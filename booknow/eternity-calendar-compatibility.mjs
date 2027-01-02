// Node 24, after the backend build. Only the fixed loopback listener receives
// real HTTP. Never follow a Google redirect or read a saved office.
import assert from "node:assert/strict";
import { startEternityCalendarCheck } from "./eternity-calendar.mjs";
import {
  ETERNITY_TEST_SELECTION,
  openEternityTestOffice,
} from "./eternity-office.mjs";

const localFetch = globalThis.fetch;
const origin = "http://127.0.0.1:4219";
const redirect = origin + "/oauth2/callback";
const client = {
  clientId: "fictional-test.apps.googleusercontent.com",
  clientSecret: "fictional-secret",
};
const dataOwner = "office@example.test";
const googleCalendarId = "test123@group.calendar.google.com";
const code = "fictional-code";
const token = "fictional-token";
const endpoints = [
  "https://oauth2.googleapis.com/token",
  "https://openidconnect.googleapis.com/v1/userinfo",
  "https://www.googleapis.com/calendar/v3/users/me/calendarList/test123%40group.calendar.google.com?fields=kind,id,dataOwner,accessRole,timeZone,primary,deleted",
];

const office = openEternityTestOffice();
const current = () => office.selectionForCheck("eternity");
const requests = [];
let disconnectDuringRead = false;
globalThis.fetch = async (url, init) => {
  requests.push(new Request(url, init));
  if (url === endpoints[0])
    return Response.json({
      access_token: token,
      token_type: "Bearer",
      scope:
        "openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly",
      expires_in: 3600,
    });
  if (url === endpoints[1])
    return Response.json({
      sub: "fictional-office",
      email: dataOwner,
      email_verified: true,
    });
  if (url !== endpoints[2]) throw new Error("Unexpected provider request");
  if (disconnectDuringRead) office.disconnect();
  return Response.json({
    kind: "calendar#calendarListEntry",
    id: googleCalendarId,
    dataOwner,
    accessRole: "owner",
    timeZone: "America/New_York",
  });
};

function refused(reader, target, expected) {
  return assert.rejects(async () => {
    const unexpected = await startEternityCalendarCheck({
      office: reader,
      target,
      client,
    });
    unexpected.close();
  }, expected);
}

async function check(target, outcome) {
  const run = await startEternityCalendarCheck({ office, target, client });
  try {
    async function visit(path, status, method = "GET") {
      const url = new URL(path, origin);
      assert.equal(url.origin, origin);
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
        target.version,
      ])
        assert.ok(!output.includes(value));
      return response.headers.get("location");
    }

    if (outcome === "MATCHED") {
      await refused(office, target, { code: "EADDRINUSE" });
    }
    await visit(run.url, 200);
    const login = new URL(await visit(run.url, 303, "POST"));
    assert.equal(
      login.origin + login.pathname,
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    assert.deepEqual(login.searchParams.getAll("redirect_uri"), [redirect]);
    assert.equal(requests.length, 0);
    const state = login.searchParams.get("state");
    assert.ok(state);
    const callback = redirect + "?" + new URLSearchParams({ code, state });
    const result = await visit(callback, 303);
    assert.equal(result, new URL("./result", run.url).pathname);
    await visit(result, 200);
    await visit(callback, 404);
    assert.deepEqual(await run.result, { outcome });
    assert.deepEqual(
      requests.map((request) => request.url),
      endpoints,
    );
    const exchange = new URLSearchParams(await requests[0].text());
    assert.deepEqual(exchange.getAll("redirect_uri"), [redirect]);
    assert.equal(exchange.get("code"), code);
    requests.length = 0;
  } finally {
    run.close();
  }
}

try {
  const selection = { ...ETERNITY_TEST_SELECTION, version: current().version };
  assert.deepEqual(current(), selection);
  assert.equal(selection.calendarId, "eternity-booknow-test");
  const target = {
    ...selection,
    purpose: "dedicated-test",
    googleCalendarId,
    dataOwner,
  };
  await check(target, "MATCHED");
  assert.deepEqual(current(), selection);

  const other = openEternityTestOffice();
  try {
    assert.notEqual(
      other.selectionForCheck("eternity").version,
      selection.version,
    );
    await refused(other, target);
    await refused(office, { ...target, calendarId: "cedar-main" });
  } finally {
    other.close();
  }
  assert.equal(requests.length, 0);
  disconnectDuringRead = true;
  await check(target, "STALE");
  assert.equal(current(), null);
  console.log(
    "Eternity test office passed. Fixed callback, occupied port, changed selection and disconnect verified with simulated Google replies.",
  );
} finally {
  globalThis.fetch = localFetch;
  office.close();
}
