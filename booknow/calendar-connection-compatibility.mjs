// Node 24, after the backend build. The browser side uses real loopback HTTP.
// Never follow the Google redirect. Every provider reply is fictional.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { calendarBindings } from "./calendar-store.mjs";
import { CEDAR, openSetupStore } from "./setup-store.mjs";

const require = createRequire(import.meta.url);
const localFetch = globalThis.fetch;
const store = openSetupStore(":memory:");
const company = "cedar-air";
const office = calendarBindings(store, CEDAR, { recovery: true });
const current = () => office.selectionForCheck(company);
const select = (calendarId) =>
  office.save(company, { version: office.read(company).version, calendarId });
const changes = () =>
  store.withOfficeLock((db) =>
    db
      .prepare(
        "SELECT total_changes(), schema_version FROM pragma_schema_version",
      )
      .get(),
  );
const client = {
  clientId: "12345-fictional.apps.googleusercontent.com",
  clientSecret: "fictional-secret",
};
const owner = "office@example.test";
const calendarId = "test123@group.calendar.google.com";
const listScope =
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
const endpoints = [
  "https://oauth2.googleapis.com/token",
  "https://openidconnect.googleapis.com/v1/userinfo",
  "https://www.googleapis.com/calendar/v3/users/me/calendarList/test123%40group.calendar.google.com?fields=kind,id,dataOwner,accessRole,timeZone,primary,deleted",
];
const states = new Set();
const headings = {
  MATCHED: "Test calendar matched",
  MISMATCH: "Calendar details differ",
  UNAVAILABLE: "Check unavailable",
  STALE: "Calendar selection changed",
};

async function check(outcome, scenario = {}) {
  const { email = owner, dataOwner = owner, count = 3 } = scenario;
  const target = {
    ...current(),
    purpose: "dedicated-test",
    googleCalendarId: calendarId,
    dataOwner: owner,
  };
  const calls = [];
  const token = "fictional-access-" + states.size;
  globalThis.fetch = async (url, init) => {
    const request = new Request(url, init);
    calls.push(request);
    if (request.url === endpoints[0])
      return Response.json({
        access_token: token,
        token_type: "Bearer",
        scope: `openid https://www.googleapis.com/auth/userinfo.email ${listScope}`,
        expires_in: 3600,
      });
    if (request.url === endpoints[1])
      return Response.json({
        sub: "fictional-sub",
        email,
        email_verified: true,
      });
    if (request.url === endpoints[2]) {
      scenario.duringRead?.();
      return Response.json({
        kind: "calendar#calendarListEntry",
        id: calendarId,
        dataOwner,
        timeZone: "America/New_York",
        accessRole: "owner",
      });
    }
    throw new Error("Unexpected provider request");
  };
  const {
    startBookNowCalendarConnection,
  } = require("../dist/scheduling/booknow-calendar-connect.js");
  const run = await startBookNowCalendarConnection({
    target,
    office,
    client,
    port: 0,
  });
  try {
    const { origin } = new URL(run.url);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const pages = [];
    async function visit(path, status, options) {
      const url = new URL(path, origin);
      assert.equal(url.origin, origin);
      const reply = await localFetch(url, {
        ...options,
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(reply.status, status);
      assert.equal(reply.headers.get("cache-control"), "no-store");
      const body = await reply.text();
      pages.push([...reply.headers], body);
      return status === 303 ? reply.headers.get("location") : body;
    }

    assert.match(
      await visit(run.url, 200),
      /<h1>Check the test calendar<\/h1>/,
    );
    const login = new URL(
      await visit(run.url, 303, { method: "POST", headers: { origin } }),
    );
    assert.equal(
      login.origin + login.pathname,
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    const params = login.searchParams;
    const redirect = origin + "/oauth2/callback";
    const state = params.get("state");
    assert.match(state, /^[\w-]{43}$/);
    assert.ok(!states.has(state));
    states.add(state);
    assert.equal(params.get("redirect_uri"), redirect);
    assert.equal(params.get("client_id"), client.clientId);
    assert.equal(params.get("access_type"), "online");
    assert.equal(params.get("include_granted_scopes"), "false");
    assert.equal(params.get("prompt"), "select_account");
    assert.deepEqual(params.getAll("scope"), [`openid email ${listScope}`]);
    assert.equal(params.get("code_challenge_method"), "S256");
    await visit(redirect + "?code=unrelated&state=other", 400);
    assert.equal(calls.length, 0);

    scenario.beforeExchange?.();
    const code = "fictional-code";
    const callback = redirect + "?" + new URLSearchParams({ code, state });
    const resultPath = await visit(callback, 303);
    assert.ok(!resultPath.includes(state));
    await visit(callback, 404);
    const page = await visit(resultPath, 200);
    assert.ok(page.includes(`<h1>${headings[outcome]}</h1>`));
    assert.deepEqual(await run.result, { outcome });

    // Assert outside the stub. The adapter must contain transport errors.
    assert.deepEqual(
      calls.map((request) => request.url),
      endpoints.slice(0, count),
    );
    const output = JSON.stringify(pages);
    for (const value of [
      token,
      code,
      client.clientSecret,
      owner,
      calendarId,
      target.version,
    ])
      assert.ok(!output.includes(value));
    if (!count) return;
    const [exchange, ...reads] = calls;
    assert.equal(exchange.method, "POST");
    const body = new URLSearchParams(await exchange.text());
    const verifier = body.get("code_verifier");
    assert.match(verifier, /^[\w.~-]{43,128}$/);
    assert.ok(!output.includes(verifier));
    assert.equal(
      createHash("sha256").update(verifier).digest("base64url"),
      params.get("code_challenge"),
    );
    assert.equal(body.get("client_id"), client.clientId);
    assert.equal(body.get("client_secret"), client.clientSecret);
    assert.equal(body.get("code"), code);
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.equal(body.get("redirect_uri"), redirect);
    for (const request of calls) assert.equal(request.redirect, "error");
    for (const request of reads) {
      assert.equal(request.method, "GET");
      assert.equal(request.headers.get("authorization"), "Bearer " + token);
    }
  } finally {
    run.close();
  }
}

try {
  const draft = {
    ...store.read(CEDAR, company).draft,
    rule: "A",
    calendarOwner: "crew-1",
  };
  store.withOfficeLock(() =>
    store.approveTrialLocked(CEDAR, company, draft, true),
  );
  select("cedar-main");
  const before = changes();
  const selection = current();
  await check("MATCHED");
  await check("UNAVAILABLE", { email: "other@example.test", count: 2 });
  await check("MISMATCH", { dataOwner: "other@example.test" });
  assert.deepEqual(current(), selection);
  assert.deepEqual(changes(), before);

  await check("STALE", {
    duringRead() {
      select("cedar-overflow");
      select("cedar-main");
    },
  });
  assert.equal(current().calendarId, selection.calendarId);
  assert.notEqual(current().version, selection.version);
  await check("STALE", {
    count: 0,
    beforeExchange() {
      office.changeConnection(company, {
        version: current().version,
        action: "disconnect",
      });
    },
  });
  assert.equal(current(), null);
  console.log(
    "Calendar connection checks passed using a fictional office and simulated Google replies.",
  );
} finally {
  globalThis.fetch = localFetch;
  store.close();
}
