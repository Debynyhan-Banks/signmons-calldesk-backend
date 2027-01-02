import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { operations } from "./operations.mjs";
import { openOperations } from "./operations-preview.mjs";

const actions = [
  "misroute",
  "pause",
  "escalate",
  "acknowledge",
  "rollback",
  "verify",
  "resume",
];
const stages = [
  "ready",
  "alert",
  "paused",
  "escalated",
  "acknowledged",
  "restored",
  "verified",
  "resolved",
];
const events = ["detected", ...stages.slice(2)];

test("the operator can only follow the reviewed order, once per version", async (t) => {
  const run = await openOperations();
  t.after(async () => {
    await run.close();
    assert(!existsSync(run.dir));
  });
  const { origin, port } = new URL(run.url);
  const api = origin + "/api/operations";
  const read = async () => {
    const res = await fetch(api);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return res.json();
  };
  const post = (data, headers = { origin }, type = "application/json") =>
    fetch(api, {
      method: "POST",
      headers: { "content-type": type, ...headers },
      body: JSON.stringify(data),
    });
  await assert.rejects(openOperations(Number(port)), { code: "EADDRINUSE" });
  for (const route of [
    "/api/operations?office=maple",
    "/operations.mjs",
    "/api/calendar-demo/cedar-air",
    "/api/company-demo/maple-air/office",
  ])
    assert.equal((await fetch(origin + route)).status, 404);
  assert.equal(
    (await fetch(api, { method: "DELETE", headers: { origin } })).status,
    405,
  );
  const initial = await read();
  const command = { action: "misroute", version: initial.version };
  for (const headers of [
    {},
    { origin: "null" },
    { origin: "http://127.0.0.1:9999" },
    { origin, "sec-fetch-site": "cross-site" },
  ])
    assert.equal((await post(command, headers)).status, 403);
  for (const data of [
    null,
    [command],
    { ...command, contact: "private" },
    { ...command, action: "other" },
    { ...command, version: "x".repeat(513) },
  ]) {
    const res = await post(data);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { code: "INVALID_ACTION" });
  }
  assert.equal((await post(command, { origin }, "text/plain")).status, 400);
  let current = initial;
  const versions = new Set();
  for (const [i, stage] of stages.entries()) {
    const { version } = current;
    assert(!versions.has(version));
    versions.add(version);
    assert.deepEqual(current, {
      stage,
      version,
      calendar: i >= 1 && i <= 4 ? "cedar-overflow" : "cedar-main",
      paused: i >= 2 && i <= 6,
      visit: "matched",
      request: "preserved",
      trail: events.slice(0, i),
    });
    for (const action of actions.filter((a) => a !== actions[i]))
      assert.equal((await post({ action, version })).status, 409);
    assert.deepEqual(await read(), current);
    if (!actions[i]) break;
    const request = { action: actions[i], version };
    const pair = await Promise.all([post(request), post(request)]);
    assert.deepEqual(pair.map((r) => r.status).sort(), [200, 409]);
    current = await pair.find((r) => r.ok).json();
    assert.equal(
      (await post({ action: actions[i + 1] ?? "resume", version })).status,
      409,
    );
  }
});

function exercise() {
  const settings = { calendar: "cedar-main", paused: false };
  const writes = [];
  let fault;
  const change = (action, delta) => () => {
    writes.push(action);
    if (fault === "ignore") return;
    Object.assign(settings, delta);
    if (fault === "lost") throw new Error("Private detail");
  };
  const handle = operations({
    inspect() {
      if (fault === "unavailable") throw new Error("Private detail");
      return { ...settings };
    },
    misroute: change("misroute", { calendar: "cedar-overflow" }),
    pause: change("pause", { paused: true }),
    rollback: change("rollback", { calendar: "cedar-main" }),
    resume: change("resume", { paused: false }),
  });
  return {
    handle,
    settings,
    writes,
    fail(value) {
      fault = value;
    },
  };
}
const unavailable = { status: 503, body: { code: "CHECK_OFFICES" } };

test("a lost office reply needs fresh evidence before any more actions", async () => {
  const run = exercise();
  const before = (await run.handle()).body;
  const request = { action: "misroute", version: before.version };
  run.fail("ignore");
  assert.deepEqual(await run.handle(request), unavailable);
  assert.deepEqual((await run.handle()).body, before);
  run.fail("lost");
  assert.deepEqual(await run.handle(request), unavailable);
  run.fail("unavailable");
  assert.deepEqual(await run.handle(), unavailable);
  assert.deepEqual(await run.handle(request), {
    status: 409,
    body: { code: "CHECK_STATUS" },
  });
  run.fail();
  const alert = (await run.handle()).body;
  assert.equal(alert.stage, "alert");
  assert.notEqual(alert.version, before.version);
  alert.trail.push("resolved");
  assert.deepEqual((await run.handle()).body.trail, ["detected"]);
  assert.deepEqual(run.writes, ["misroute", "misroute"]);
});

test("an office mismatch after verification prevents reopening and hides prior claims", async () => {
  const run = exercise();
  let state = (await run.handle()).body;
  for (const action of actions.slice(0, -1))
    state = (await run.handle({ action, version: state.version })).body;
  assert.equal(state.stage, "verified");
  run.settings.calendar = "cedar-overflow";
  assert.deepEqual(
    await run.handle({ action: "resume", version: state.version }),
    unavailable,
  );
  assert.deepEqual(await run.handle(), unavailable);
  assert.deepEqual(run.writes, ["misroute", "pause", "rollback"]);
  assert(run.settings.paused);
});
