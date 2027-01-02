// Independent local integration comparison after the backend build.
// Only the fixed loopback listener sees real HTTP. Provider fetches are
// intercepted before preparation; every entry and credential is fictional.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEternityCalendarCheck } from "./eternity-calendar.mjs";
import { prepareEternityLocalConnection } from "./eternity-local-connection.mjs";
import {
  ETERNITY_TEST_SELECTION,
  openEternityTestOffice,
} from "./eternity-office.mjs";

const origin = "http://127.0.0.1:4219";
const redirect = origin + "/oauth2/callback";
const client = {
  clientId: "fictional-local-client.apps.googleusercontent.com",
  clientSecret: "fictional-local-secret",
};
const dataOwner = "local-test-office@example.test";
const googleCalendarId = "fictional-local-calendar@group.calendar.google.com";
const code = "fictional-local-code";
const token = "fictional-local-token";
const scopes = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
];
const entries = [
  ["https://oauth2.googleapis.com/token", "POST"],
  ["https://openidconnect.googleapis.com/v1/userinfo", "GET"],
  [
    "https://www.googleapis.com/calendar/v3/users/me/calendarList/" +
      encodeURIComponent(googleCalendarId) +
      "?fields=kind,id,dataOwner,accessRole,timeZone,primary,deleted",
    "GET",
  ],
];

const credential = {
  web: {
    client_id: client.clientId,
    project_id: "signmons-booknow-test",
    auth_uri: "https://accounts.google.com/o/oauth2/auth",
    token_uri: "https://oauth2.googleapis.com/token",
    auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
    client_secret: client.clientSecret,
    redirect_uris: [redirect],
    javascript_origins: [],
  },
};

const localFetch = globalThis.fetch;
const requests = [];
let forbiddenProviderAttempt = false;
let allowProviderReplies = false;
let wrongOwner = false;
let exchangeChallenge;
globalThis.fetch = async (url, init) => {
  const request = new Request(url, init);
  const expected = entries[requests.length];
  if (
    !allowProviderReplies ||
    !expected ||
    request.url !== expected[0] ||
    request.method !== expected[1] ||
    request.redirect !== "error" ||
    request.cache !== "no-store" ||
    request.credentials !== "omit"
  ) {
    forbiddenProviderAttempt = true;
    throw new Error("Unexpected synthetic provider request");
  }
  requests.push(request);
  if (requests.length === 1) {
    const exchange = new URLSearchParams(await request.text());
    assert.ok(exchange.get("client_id") === client.clientId);
    assert.ok(exchange.get("client_secret") === client.clientSecret);
    assert.ok(exchange.get("code") === code);
    assert.ok(exchange.get("grant_type") === "authorization_code");
    assert.ok(exchange.getAll("redirect_uri").length === 1);
    assert.ok(exchange.get("redirect_uri") === redirect);
    const verifier = exchange.get("code_verifier");
    assert.ok(verifier);
    assert.ok(
      createHash("sha256").update(verifier).digest("base64url") ===
        exchangeChallenge,
    );
    return Response.json({
      access_token: token,
      token_type: "Bearer",
      scope: scopes.join(" "),
      expires_in: 3600,
    });
  }
  assert.ok(request.headers.get("authorization") === "Bearer " + token);
  if (requests.length === 2)
    return Response.json({
      sub: "fictional-local-account",
      email: wrongOwner ? "unrelated@example.test" : dataOwner,
      email_verified: true,
    });
  return Response.json({
    kind: "calendar#calendarListEntry",
    id: googleCalendarId,
    dataOwner,
    accessRole: "owner",
    timeZone: "America/New_York",
    primary: false,
    deleted: false,
  });
};

const office = openEternityTestOffice();
const temp = await mkdtemp(
  join(await realpath(tmpdir()), "booknow-synthetic-"),
);
const credentialFile = join(temp, "synthetic-web.json");
const current = () => office.selectionForCheck("eternity");
const prepare = (target, file = credentialFile, reader = office) =>
  prepareEternityLocalConnection({
    office: reader,
    target,
    credentialFile: file,
  });

async function refuse(action) {
  await assert.rejects(async () => await action());
  assert.equal(requests.length, 0);
  assert.equal(forbiddenProviderAttempt, false);
}

async function visit(path, status, method = "GET", extra = []) {
  const url = new URL(path, origin);
  // The raw fetch only reaches the local listener. Never follow a redirect.
  assert.ok(url.origin === origin);
  const response = await localFetch(url, {
    method,
    headers: { origin, connection: "close" },
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, status);
  const body = await response.text();
  const output = JSON.stringify([[...response.headers], body]);
  for (const value of [
    client.clientSecret,
    token,
    code,
    dataOwner,
    googleCalendarId,
    ...extra,
  ])
    assert.ok(!output.includes(value));
  return response.headers.get("location");
}

async function exercise(settings, expectedOutcome, expectedRequests) {
  allowProviderReplies = true;
  const run = await startEternityCalendarCheck(settings);
  try {
    const privateValues = [settings.target.version];
    await visit(run.url, 200, "GET", privateValues);
    const login = new URL(await visit(run.url, 303, "POST", privateValues));
    assert.ok(
      login.origin + login.pathname ===
        "https://accounts.google.com/o/oauth2/v2/auth",
    );
    assert.ok(login.searchParams.get("client_id") === client.clientId);
    assert.ok(login.searchParams.getAll("redirect_uri").length === 1);
    assert.ok(login.searchParams.get("redirect_uri") === redirect);
    assert.ok(login.searchParams.get("response_type") === "code");
    assert.ok(login.searchParams.get("access_type") === "online");
    assert.ok(login.searchParams.get("include_granted_scopes") === "false");
    const actualScopes = login.searchParams.get("scope")?.split(" ");
    assert.ok(actualScopes?.length === scopes.length);
    assert.ok(scopes.every((scope) => actualScopes.includes(scope)));
    assert.ok(login.searchParams.get("code_challenge_method") === "S256");
    exchangeChallenge = login.searchParams.get("code_challenge");
    assert.ok(exchangeChallenge);
    const state = login.searchParams.get("state");
    assert.ok(state);
    assert.equal(requests.length, 0);

    await visit(
      redirect + "?" + new URLSearchParams({ code, state: "wrong-state" }),
      400,
      "GET",
      privateValues,
    );
    assert.equal(requests.length, 0);
    const callback = redirect + "?" + new URLSearchParams({ code, state });
    const result = await visit(callback, 303, "GET", privateValues);
    assert.ok(result === new URL("./result", run.url).pathname);
    await visit(result, 200, "GET", privateValues);
    await visit(callback, 404, "GET", privateValues);
    assert.deepEqual(await run.result, { outcome: expectedOutcome });
    assert.equal(requests.length, expectedRequests);
    assert.equal(forbiddenProviderAttempt, false);
  } finally {
    requests.length = 0;
    allowProviderReplies = false;
    run.close();
  }
}

async function occupiedProbe() {
  const probe = createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(4219, "127.0.0.1", resolve);
  });
  return probe;
}

try {
  await chmod(temp, 0o700);
  await writeFile(credentialFile, JSON.stringify(credential), {
    mode: 0o600,
    flag: "wx",
  });
  const selection = { ...ETERNITY_TEST_SELECTION, version: current().version };
  const target = {
    ...selection,
    purpose: "dedicated-test",
    dataOwner,
    googleCalendarId,
  };
  assert.ok(current().version === selection.version);

  // Preparation must remain pure local work, even while its intended port is
  // occupied. The sentinel disables all inbound requests and is not a provider.
  const probe = await occupiedProbe();
  let settings;
  try {
    settings = await prepare(target);
    assert.ok(settings.office === office);
    assert.ok(settings.client.clientId === client.clientId);
    assert.ok(settings.client.clientSecret === client.clientSecret);
    assert.ok(settings.target.version === target.version);
    assert.ok(settings.target.googleCalendarId === googleCalendarId);
    assert.ok(settings.target.dataOwner === dataOwner);
    assert.ok(!("credentialFile" in settings));
    assert.equal(requests.length, 0);
    assert.equal(forbiddenProviderAttempt, false);

    const other = openEternityTestOffice();
    try {
      await refuse(() => prepare(target, credentialFile, other));
      await refuse(() => prepare({ ...target, version: randomUUID() }));
      await refuse(() => prepare({ ...target, calendarId: "unreviewed" }));
      await refuse(() => prepare({ ...target, googleCalendarId: "primary" }));
      await refuse(() => prepare({ ...target, dataOwner: "not-an-email" }));
      await refuse(() => prepare({ ...target, purpose: "production" }));
      const missing = join(temp, "does-not-exist");
      await refuse(() => prepare(target, missing));
      for (const web of [
        { ...credential.web, project_id: "signmons" },
        { ...credential.web, redirect_uris: [origin] },
        { ...credential.web, redirect_uris: [redirect, origin] },
        { ...credential.web, javascript_origins: [origin] },
        { ...credential.web, client_secret: "" },
      ]) {
        const invalid = join(temp, "invalid-synthetic.json");
        await writeFile(invalid, JSON.stringify({ web }), { mode: 0o600 });
        await refuse(() => prepare(target, invalid));
        await rm(invalid);
      }
    } finally {
      other.close();
    }
  } finally {
    await new Promise((resolve) => probe.close(resolve));
  }

  // Prepared settings are now consumed through the existing operator entry.
  await exercise(settings, "MATCHED", 3);
  assert.ok(current().version === target.version);
  wrongOwner = true;
  await exercise(await prepare(target), "UNAVAILABLE", 2);
  assert.ok(current().version === target.version);
  office.disconnect();
  await refuse(() => prepare(target));
  await refuse(async () => {
    const unexpected = await startEternityCalendarCheck(settings);
    unexpected.close();
  });
  assert.ok(current() === null);
  console.log(
    "Synthetic trusted-caller comparison passed: local preparation, exact OAuth and metadata flow, wrong owner, stale selection, and rejection cases.",
  );
} finally {
  globalThis.fetch = localFetch;
  office.close();
  await rm(temp, { recursive: true, force: true });
}
