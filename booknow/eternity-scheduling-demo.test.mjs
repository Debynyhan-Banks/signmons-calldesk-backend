import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { Server } from "node:net";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runEternitySchedulingDemo } from "./eternity-scheduling-demo.mjs";

const script = fileURLToPath(
  new URL("./eternity-scheduling-demo.mjs", import.meta.url),
);
const expected = {
  start: "2027-01-05T14:30:00.000Z",
  end: "2027-01-05T15:30:00.000Z",
};

test("The private synthetic review projects exactly one slot and distinguishes checked travel contention", (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => {
    assert.fail("Unexpected provider request");
  });
  const listen = t.mock.method(Server.prototype, "listen", () => {
    assert.fail("Unexpected listener");
  });
  const log = t.mock.method(console, "log", () => {
    assert.fail("Imported demo must not print intermediate results");
  });
  const open = runEternitySchedulingDemo();
  assert.deepEqual(open, {
    decision: "AVAILABLE",
    date: "2027-01-05",
    timeZone: "America/New_York",
    openings: [expected],
  });

  const busy = runEternitySchedulingDemo("travel-busy");
  assert.deepEqual(busy, {
    decision: "NO_OPENINGS",
    date: "2027-01-05",
    timeZone: "America/New_York",
    openings: [],
  });

  for (const scenario of ["missing", "failed", "foreign", "stale"]) {
    const result = runEternitySchedulingDemo(scenario);
    assert.equal(result.decision, "UNAVAILABLE");
    assert.deepEqual(result, {
      decision: "UNAVAILABLE",
      code: "SCHEDULE_UNAVAILABLE",
    });
  }
  assert.deepEqual(runEternitySchedulingDemo(), open);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(listen.mock.callCount(), 0);
  assert.equal(log.mock.callCount(), 0);
  assert.throws(() => runEternitySchedulingDemo("arbitrary"));
});

test("The actual local CLI displays known fictional outcomes without private inputs or provider credentials", () => {
  const cli = spawnSync(process.execPath, [script], {
    env: {},
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(cli.status, 0, "Synthetic CLI did not complete");
  const text = cli.stdout;
  for (const expected of [
    "SYNTHETIC private scheduling review",
    "Fictional day: January 5, 2027",
    "available: AVAILABLE · 9:30 AM – 10:30 AM Eastern",
    "travel-busy: NO_OPENINGS · checked busy",
    "missing: UNAVAILABLE · capacity not verified",
    "failed: UNAVAILABLE · capacity not verified",
    "foreign: UNAVAILABLE · capacity not verified",
    "stale: UNAVAILABLE · capacity not verified",
    "Booking DISABLED · no Google access or real office schedule.",
  ])
    assert.ok(text.includes(expected), expected);
  for (const never of [
    "example.invalid",
    "fixture-calendar-a",
    "fixture-property",
    "eternity-test-connection",
    "eternity-test-owner",
    "eternity-booknow-test",
    "client_secret",
    "googleusercontent.com",
    "@group.calendar.google.com",
    "http://",
    "00000",
    "Fictional test property",
  ])
    assert.ok(!text.includes(never));
  const repeat = spawnSync(process.execPath, [script], {
    env: {},
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(repeat.status, 0);
  assert.equal(repeat.stdout, text);
});

test("The actual CLI refuses arguments without echoing their value", () => {
  const arbitrary = "NOT_A_REAL_SECRET_DO_NOT_ECHO";
  const cli = spawnSync(process.execPath, [script, arbitrary], {
    env: {},
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(cli.status, 2);
  assert.equal(cli.stdout, "");
  assert.match(cli.stderr, /No arguments accepted for the synthetic review\./);
  assert.ok(!cli.stderr.includes(arbitrary));
});
