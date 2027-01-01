import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openReminderStore } from "./reminder-store.mjs";

const invalid = { status: 400, code: "INVALID_REMINDER" };
const stale = { status: 409, code: "STALE" };
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const basicDue = "2027-01-11T14:30:00.000Z";
const plusDue = "2027-01-25T14:30:00.000Z";
const movedDue = "2027-02-01T14:30:00.000Z";
const reminder = (channel, due, state = "SCHEDULED") => ({
  channel,
  due,
  state,
});
const choose = (email, text) => ({ action: "save", email, text });
const outcome = (action, channel, due) => ({ action, channel, due });
const move = { action: "move" };
const reset = { action: "reset" };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-reminder-"));
  const file = join(dir, "reminder.sqlite");
  let store = openReminderStore(file);
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    db,
    read: (plan) => store.read(plan),
    act: (plan, body) => store.act(plan, body),
    apply: ({ plan, version }, body) => store.act(plan, { ...body, version }),
    restart() {
      store.close();
      store = openReminderStore(file);
    },
  };
}

test("verified visits start with a sample email preference only and no delivery mechanism", (t) => {
  const { read, db, restart } = fixture(t);
  const basic = read("basic"),
    plus = read("plus");
  assert.notEqual(basic.reference, plus.reference);
  assert.notEqual(basic.version, plus.version);
  for (const [row, plan, day, due] of [
    [basic, "basic", "12", basicDue],
    [plus, "plus", "26", plusDue],
  ]) {
    assert.match(row.reference, /^BN-[0-9A-F]{8}$/);
    assert.match(row.version, uuid);
    assert.deepEqual(row, {
      plan,
      reference: row.reference,
      version: row.version,
      start: "2027-01-" + day + "T14:30:00.000Z",
      end: "2027-01-" + day + "T15:30:00.000Z",
      moved: false,
      email: true,
      text: false,
      status: "BOOKED",
      followUp: "NONE",
      reminders: [reminder("email", due)],
    });
  }
  assert.deepEqual(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
      )
      .all()
      .map((row) => row.name),
    ["reminder_visits", "reminders"],
  );
  restart();
  assert.deepEqual(read("basic"), basic);
  assert.deepEqual(read("plus"), plus);
});

test("only exact scoped actions, checkboxes and due times can affect the selected visit", (t) => {
  const { read, act, apply } = fixture(t);
  const basic = read("basic"),
    plus = read("plus");
  const body = { ...choose(true, true), version: plus.version };
  for (const plan of ["Basic", "", null, ["plus"], {}, undefined]) {
    assert.throws(() => read(plan), invalid);
    assert.throws(() => act(plan, body), invalid);
  }
  for (const bad of [
    null,
    undefined,
    [],
    {},
    { ...body, version: "old" },
    { ...body, version: [plus.version] },
    { ...body, text: "false" },
    { ...body, email: 1 },
    { ...body, plan: "basic" },
    { ...body, phone: "fictional" },
    { ...body, reference: plus.reference },
    { ...body, action: "reset" },
    { action: "save", version: plus.version, email: true },
    { action: "send", version: plus.version },
    { action: "move", version: plus.version, start: plus.start },
    { ...outcome("fail", "voice", plusDue), version: plus.version },
    { ...outcome("noReply", "email", null), version: plus.version },
    { ...outcome("noReply", "email", "2027-01-25"), version: plus.version },
    {
      ...outcome("noReply", "email", "2027-02-30T14:30:00.000Z"),
      version: plus.version,
    },
  ])
    assert.throws(() => act("plus", bad), invalid);
  assert.throws(() => apply(basic, choose(true, true)), invalid);
  assert.throws(() => apply(plus, outcome("fail", "text", plusDue)), stale);
  assert.throws(
    () => apply(plus, outcome("noReply", "email", basicDue)),
    stale,
  );
  assert.throws(() => act("plus", { ...move, version: basic.version }), stale);
  assert.throws(() => act("plus", { ...body, version: randomUUID() }), stale);
  assert.deepEqual(read("basic"), basic);
  assert.deepEqual(read("plus"), plus);
});

test("opting out stops one channel and re-enabling it cannot replay the old action", (t) => {
  const { read, apply, restart } = fixture(t);
  const before = read("plus");
  assert.deepEqual(apply(before, choose(true, false)), before);
  const both = apply(before, choose(true, true));
  assert.notEqual(both.version, before.version);
  const event = outcome("fail", "text", plusDue);
  const stopped = apply(both, choose(true, false));
  assert.deepEqual(stopped.reminders, [
    reminder("email", plusDue),
    reminder("text", plusDue, "STOPPED"),
  ]);
  restart();
  assert.deepEqual(read("plus"), stopped);
  assert.throws(() => apply(both, event), stale);
  assert.throws(() => apply(stopped, event), stale);
  const renewed = apply(stopped, choose(true, true));
  assert.notEqual(renewed.version, both.version);
  assert.throws(() => apply(both, event), stale);
  assert.deepEqual(read("plus"), { ...both, version: renewed.version });
  assert.equal(apply(renewed, event).followUp, "FAILED");
});

test("a moved visit keeps its reference and retires both original reminders exactly once", (t) => {
  const { read, apply, restart } = fixture(t);
  const before = apply(read("plus"), choose(true, true));
  const moved = apply(before, move);
  assert.deepEqual(moved, {
    ...before,
    version: moved.version,
    moved: true,
    start: "2027-02-02T14:30:00.000Z",
    end: "2027-02-02T15:30:00.000Z",
    reminders: [
      reminder("email", plusDue, "STOPPED"),
      reminder("text", plusDue, "STOPPED"),
      reminder("email", movedDue),
      reminder("text", movedDue),
    ],
  });
  restart();
  assert.throws(() => apply(before, move), stale);
  assert.throws(() => apply(moved, move), stale);
  for (const channel of ["email", "text"])
    assert.throws(
      () => apply(moved, outcome("noReply", channel, plusDue)),
      stale,
    );
  assert.deepEqual(read("plus"), moved);
});

test("an opt-out survives a time change even with no reminders and later consent applies to the new date only", (t) => {
  const { read, apply, restart } = fixture(t);
  const off = apply(read("basic"), choose(false, false));
  const moved = apply(off, move);
  assert.equal(moved.start, "2027-01-19T14:30:00.000Z");
  assert.deepEqual(moved.reminders, [reminder("email", basicDue, "STOPPED")]);
  restart();
  const on = apply(read("basic"), choose(true, false));
  assert.deepEqual(on.reminders, [
    ...moved.reminders,
    reminder("email", "2027-01-18T14:30:00.000Z"),
  ]);
  assert.equal(on.reference, off.reference);
});

test("failed delivery and no reply flag a booked visit without auto-retry or canceling it", (t) => {
  const { read, apply, restart } = fixture(t);
  const both = apply(read("plus"), choose(true, true));
  const noReply = outcome("noReply", "email", plusDue);
  const noAnswer = apply(both, noReply);
  assert.equal(noAnswer.followUp, "NO_REPLY");
  assert.equal(noAnswer.status, "BOOKED");
  assert.equal(noAnswer.reference, both.reference);
  assert.throws(() => apply(noAnswer, noReply), stale);
  const fail = outcome("fail", "text", plusDue);
  const failed = apply(noAnswer, fail);
  assert.deepEqual(failed, {
    ...both,
    version: failed.version,
    followUp: "FAILED",
    reminders: [
      reminder("email", plusDue, "NO_REPLY"),
      reminder("text", plusDue, "FAILED"),
    ],
  });
  const off = apply(failed, choose(false, false));
  assert.equal(off.followUp, "FAILED");
  const enabled = apply(off, choose(false, true));
  restart();
  assert.deepEqual(read("plus"), {
    ...failed,
    email: false,
    version: enabled.version,
  });
  assert.throws(() => apply(enabled, fail), stale);
  const moved = apply(enabled, move);
  assert.equal(moved.followUp, "NONE");
  assert.deepEqual(moved.reminders, [
    ...failed.reminders,
    reminder("text", movedDue),
  ]);
  assert.equal(moved.reference, both.reference);
  assert.equal(moved.status, "BOOKED");
});

test("a new example replaces only the selected sample and invalidates old actions through restart", (t) => {
  const { read, apply, restart } = fixture(t);
  const first = read("plus");
  const moved = apply(apply(first, choose(true, true)), move);
  const basic = apply(read("basic"), outcome("noReply", "email", basicDue));
  const fresh = apply(moved, reset);
  assert.notEqual(first.reference, fresh.reference);
  assert.notEqual(first.version, fresh.version);
  restart();
  assert.deepEqual(read("plus"), {
    ...first,
    reference: fresh.reference,
    version: fresh.version,
  });
  assert.throws(() => apply(moved, reset), stale);
  assert.throws(() => apply(first, choose(true, true)), stale);
  assert.deepEqual(read("basic"), basic);
});

test("a partial reminder or preference write rolls back together with the visit time", (t) => {
  const { db, read, apply, restart } = fixture(t);
  const both = apply(read("plus"), choose(true, true));
  for (const trigger of [
    "BEFORE UPDATE ON reminder_visits BEGIN SELECT RAISE(IGNORE); END;",
    "BEFORE UPDATE ON reminders BEGIN SELECT RAISE(IGNORE); END;",
    "BEFORE INSERT ON reminders WHEN NEW.channel='text' BEGIN SELECT RAISE(ABORT,'Interrupted'); END;",
  ]) {
    db.exec("CREATE TRIGGER interrupt " + trigger);
    assert.throws(() => apply(both, move), /Unverified|Interrupted/);
    db.exec("DROP TRIGGER interrupt");
    restart();
    assert.deepEqual(read("plus"), both);
  }
  assert.equal(apply(both, move).moved, true);
});

test("inconsistent rows and missing visits cannot silently regain permission after restart", (t) => {
  for (const change of [
    "UPDATE reminder_visits SET text=1 WHERE plan='plus'",
    "UPDATE reminder_visits SET snapshot='{}' WHERE plan='plus'",
    "UPDATE reminders SET state='FAILED' WHERE plan='plus'",
    "UPDATE reminders SET due='unrecognized' WHERE plan='plus'",
    "DELETE FROM reminders WHERE plan='plus'",
    "DELETE FROM reminders WHERE plan='plus'; DELETE FROM reminder_visits WHERE plan='plus'",
  ]) {
    const { db, read, apply, restart } = fixture(t);
    const before = read("plus");
    const basic = read("basic");
    db.exec(change);
    restart();
    assert.throws(() => read("plus"), /Unverified/);
    assert.throws(() => apply(before, reset), /Unverified/);
    assert.deepEqual(read("basic"), basic);
  }
});
