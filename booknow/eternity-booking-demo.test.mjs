import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { Server } from "node:net";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runEternityBookingDemo } from "./eternity-booking-demo.mjs";

const script = fileURLToPath(
  new URL("./eternity-booking-demo.mjs", import.meta.url),
);
const summary = Object.freeze({
  initialAvailability: "AVAILABLE",
  openings: 1,
  pendingState: "PENDING_ACCEPTANCE",
  pendingJobState: "PENDING_ACCEPTANCE",
  pendingMirrorState: "ACTIVE",
  originalReceiptRecovered: true,
  sameIdentities: true,
  rivalRefused: true,
  overlapRefused: true,
  confirmedState: "CONFIRMED",
  simulatedJobState: "ACCEPTED",
  cancelPendingState: "CANCELLATION_PENDING",
  cancelAttempts: 1,
  heldDuringCancellation: true,
  finalState: "CANCELLED",
  finalAvailability: "AVAILABLE",
  finalCanConfirm: false,
});

test("The imported private synthetic workflow review proves reconciliation and dispatch separation without a network or listener", (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => {
    assert.fail("Unexpected provider request");
  });
  const listen = t.mock.method(Server.prototype, "listen", () => {
    assert.fail("Unexpected listener");
  });
  const log = t.mock.method(console, "log", () => {
    assert.fail("Imported review must not print intermediate results");
  });
  assert.deepEqual(runEternityBookingDemo(), summary);
  assert.deepEqual(runEternityBookingDemo(), summary);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(listen.mock.callCount(), 0);
  assert.equal(log.mock.callCount(), 0);
});

test("The actual local CLI displays only deterministic fictional states, without credentials, identifiers or booking input", () => {
  const run = () =>
    spawnSync(process.execPath, [script], {
      env: {},
      encoding: "utf8",
      timeout: 10_000,
    });
  const cli = run();
  assert.equal(cli.status, 0, "Synthetic CLI did not complete");
  const text = cli.stdout;
  for (const expected of [
    "SYNTHETIC private booking review",
    "Fictional January 5, 2027: 9:30–10:30 AM Eastern",
    "Initial: AVAILABLE · 1 opening",
    "Lost reply: original receipt recovered · same identities",
    "Rival and overlapping request: refused",
    "Local booking: PENDING_ACCEPTANCE · job PENDING_ACCEPTANCE · mirror ACTIVE",
    "Explicit simulated dispatch acceptance: CONFIRMED",
    "Cancellation: CANCELLATION_PENDING · held · 1 synthetic cancellation attempt",
    "Reconciled: CANCELLED · AVAILABLE · rechecked capacity",
    "One-sample fixture exhausted; live Booking DISABLED. No Google or actual dispatch actions.",
  ])
    assert.ok(text.includes(expected), expected);
  assert.doesNotMatch(
    text,
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  );
  assert.doesNotMatch(text, /\bBN-[0-9a-f]{8}\b/i);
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
  const repeat = run();
  assert.equal(repeat.status, 0);
  assert.equal(repeat.stdout, text);
});

test("The actual CLI refuses arguments without echoing arbitrary data", () => {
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
