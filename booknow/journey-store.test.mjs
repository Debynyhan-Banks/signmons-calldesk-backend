import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { journeyApproval, openJourneyStore } from "./journey-store.mjs";
import { visitSample } from "./visit-sample.mjs";

const invalid = { status: 400, code: "INVALID_JOURNEY" };
const stale = { status: 409, code: "STALE" };
const changed = { status: 409, code: "REVIEW_CHANGED" };
const paused = { status: 409, code: "PAUSED" };
const verify = ({ version }) => ({ version, action: "verify", code: "246810" });
const request = ({ version, visit }) => ({
  version,
  action: "request",
  revision: visit.revision,
});
const approve = ({ version, requestId }) => ({
  version,
  action: "approve",
  requestId,
});
const agree = ({ version, visit }) => ({
  version,
  action: "confirm",
  revision: visit.revision,
  accepted: true,
});
const cancel = ({ version, reference }) => ({
  version,
  action: "cancel",
  reference,
});

function fixture(t, rule = "A") {
  const dir = mkdtempSync(join(tmpdir(), "booknow-journey-"));
  const file = join(dir, rule + ".sqlite");
  assert.equal(journeyApproval(file), null);
  const sample = visitSample(rule === "A" ? 1 : "inbox");
  const signals = { current: true, free: true };
  const control = { paused: false, version: randomUUID() };
  const source = Object.freeze({
    ...sample,
    rule,
    color: "#176650",
    exclusions: "Parts cost extra.",
    serviceId: rule === "A" ? "primary" : randomUUID(),
    isCurrent: () => signals.current,
    available: (records) => {
      if (signals.free instanceof Error) throw signals.free;
      return signals.free === true ? sample.available(records) : signals.free;
    },
  });
  let store = openJourneyStore(file, source);
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const home = (body) =>
    body
      ? store.act("homeowner", body, control)
      : store.read("homeowner", control);
  const office = (body) =>
    body ? store.act("office", body, control) : store.read("office", control);
  return {
    file,
    signals,
    control,
    setPaused(paused) {
      control.paused = paused;
      control.version = randomUUID();
    },
    source,
    db,
    home,
    office,
    act: (view, body) => store.act(view, body, control),
    restart() {
      store.close();
      store = openJourneyStore(file, source);
    },
    rows() {
      return ["bookings", "jobs", "calendar_events"].map((table) =>
        db
          .prepare("SELECT * FROM " + table)
          .all()
          .map((r) => ({ ...r })),
      );
    },
  };
}

for (const rule of ["A", "C"])
  test(
    rule +
      " verifies a phone before agreement and keeps one booking, job and event through retries, restart and cancellation",
    (t) => {
      const { file, source, home, office, rows, restart, control } = fixture(
        t,
        rule,
      );
      const { color, exclusions, serviceId, visit, crew } = source;
      assert.deepEqual(journeyApproval(file), {
        serviceId,
        revision: visit.revision,
      });
      const start = home();
      const before = {
        rule,
        visit,
        color,
        exclusions,
        state: "READY",
        version: start.version,
        reference: null,
        requestId: null,
        current: true,
        paused: false,
        available: true,
      };
      assert.deepEqual(start, before);
      assert.deepEqual(office(), { ...start, records: null });
      assert.throws(() => home(agree(start)), stale);
      if (rule === "C") assert.throws(() => home(request(start)), stale);
      assert.throws(() => home({ ...verify(start), code: "012345" }), {
        status: 409,
        code: "INVALID_CODE",
      });
      assert.deepEqual(home(), start);
      let review = home(verify(start));
      assert.equal(review.state, "VERIFIED");
      assert.equal(review.available, true);
      assert.throws(() => home(verify(start)), stale);
      if (rule === "C") {
        assert.throws(() => home(agree(review)), stale);
        const send = request(review);
        const pending = home(send);
        assert.equal(pending.state, "REQUESTED");
        assert.match(pending.requestId, /^RQ-[0-9A-F]{8}$/);
        assert.equal(pending.available, true);
        assert.equal(pending.reference, null);
        assert.deepEqual(home(send), pending);
        assert.deepEqual(rows(), [[], [], []]);
        restart();
        assert.deepEqual(office(), { ...pending, records: null });
        assert.throws(() => home(agree(pending)), stale);
        const yes = approve(pending);
        assert.throws(
          () => office({ ...yes, requestId: otherId(pending.requestId) }),
          stale,
        );
        const approved = office(yes);
        assert.equal(approved.state, "APPROVED");
        assert.equal(approved.available, true);
        assert.equal(approved.records, null);
        assert.deepEqual(office(yes), approved);
        review = home();
        assert.deepEqual(approved, { ...review, records: null });
        assert.equal(review.requestId, pending.requestId);
        assert.deepEqual(home(send), review);
      }
      assert.deepEqual(rows(), [[], [], []]);
      assert.throws(() => home({ ...agree(review), revision: 1 }), changed);
      assert.throws(
        () => home({ ...agree(review), version: start.version }),
        stale,
      );
      const second = openJourneyStore(file, source);
      t.after(second.close);
      const confirm = agree(review);
      const receipt = home(confirm);
      assert.match(receipt.reference, /^BN-[A-F0-9]{8}$/);
      assert.notEqual(receipt.version, review.version);
      assert.deepEqual(receipt, {
        ...review,
        version: receipt.version,
        state: "BOOKED",
        reference: receipt.reference,
        available: false,
      });
      assert.deepEqual(second.act("homeowner", confirm, control), receipt);
      assert.throws(() => home(agree(receipt)), stale);
      assert.throws(() => home({ ...confirm, revision: 4 }), changed);
      restart();
      const desk = office();
      assert.deepEqual(home(confirm), receipt);
      const { jobId, eventId } = desk.records.event;
      const check = (saved, state) => {
        const booking = { ...visit, reference: receipt.reference, state };
        const job = { ...booking, jobId };
        const event = { ...job, eventId };
        assert.deepEqual(office(), {
          ...saved,
          records: { booking, job, event },
        });
        assert.deepEqual(rows(), [
          [{ ...event, crew, intent: confirm.version }],
          [{ ...job, crew }],
          [{ ...event, crew }],
        ]);
      };
      check(receipt, "BOOKED");
      const stop = cancel(receipt);
      assert.throws(
        () => home({ ...stop, reference: otherId(receipt.reference) }),
        stale,
      );
      assert.throws(() => home({ ...stop, version: review.version }), stale);
      const done = second.act("homeowner", stop, control);
      assert.deepEqual(done, {
        ...receipt,
        version: done.version,
        state: "CANCELLED",
        available: true,
      });
      assert.notEqual(done.version, receipt.version);
      restart();
      assert.deepEqual(home(stop), done);
      assert.deepEqual(home(confirm), done);
      assert.throws(() => home(agree(done)), stale);
      check(done, "CANCELLED");
    },
  );

function otherId(original) {
  return original.slice(0, -1) + (original.endsWith("A") ? "B" : "A");
}

for (const rule of ["A", "C"])
  test(
    rule +
      " requires fresh review after a pause and allows exact receipt retries and cancellation while paused",
    (t) => {
      const { home, office, setPaused, restart, rows, signals } = fixture(
        t,
        rule,
      );
      const verified = home(verify(home()));
      if (rule === "C") office(approve(home(request(verified))));
      const review = home();
      setPaused(true);
      restart();
      assert.throws(() => home({ ...agree(review), revision: 1 }), changed);
      assert.throws(() => home(agree(review)), paused);
      const held = home();
      assert.notEqual(held.version, review.version);
      assert.deepEqual(held, {
        ...review,
        paused: true,
        available: false,
        version: held.version,
      });
      assert.deepEqual(office(), { ...held, records: null });
      assert.throws(() => home(agree(held)), paused);
      restart();
      assert.deepEqual(home(), held);
      setPaused(false);
      for (const earlier of [review, held])
        assert.throws(() => home(agree(earlier)), stale);
      const refreshed = home();
      assert.notEqual(refreshed.version, held.version);
      assert.notEqual(refreshed.version, review.version);
      assert.deepEqual(refreshed, { ...review, version: refreshed.version });
      signals.free = false;
      const confirm = agree(refreshed);
      assert.throws(() => home(confirm), { status: 409, code: "UNAVAILABLE" });
      signals.free = true;
      signals.current = false;
      assert.throws(() => home(confirm), changed);
      assert.deepEqual(rows(), [[], [], []]);
      signals.current = true;
      const receipt = home(confirm);
      const booked = rows();
      setPaused(true);
      restart();
      assert.deepEqual(home(confirm), { ...receipt, paused: true });
      assert.deepEqual(rows(), booked);
      const canceled = home(cancel(receipt));
      assert.equal(canceled.state, "CANCELLED");
      assert.equal(canceled.available, false);
      assert.deepEqual(home(confirm), canceled);
      for (const [record] of rows()) {
        assert.equal(record.state, "CANCELLED");
        assert.equal(record.reference, receipt.reference);
      }
    },
  );

test("a pause and resume between requests invalidates an untouched review, including a legacy snapshot", (t) => {
  const { db, home, setPaused, restart, rows } = fixture(t);
  const before = home(verify(home()));
  setPaused(true);
  setPaused(false);
  restart();
  assert.throws(() => home(agree(before)), stale);
  const fresh = home();
  assert.notEqual(fresh.version, before.version);
  db.exec(
    "UPDATE journey SET snapshot=json_remove(snapshot,'$.officeVersion')",
  );
  restart();
  assert.throws(() => home(agree(fresh)), stale);
  assert.deepEqual(rows(), [[], [], []]);
  const reviewed = home();
  assert.notEqual(reviewed.version, fresh.version);
  assert.equal(home(agree(reviewed)).state, "BOOKED");
});

test("a paused office can still review requests without creating a booking", (t) => {
  const { home, office, setPaused, rows } = fixture(t, "C");
  setPaused(true);
  const sent = home(request(home(verify(home()))));
  assert.equal(sent.state, "REQUESTED");
  assert.equal(sent.available, false);
  const approved = office(approve(sent));
  assert.equal(approved.state, "APPROVED");
  assert.equal(approved.requestId, sent.requestId);
  assert.equal(approved.records, null);
  assert.throws(() => home(agree(approved)), paused);
  setPaused(false);
  assert.throws(() => home(agree(approved)), stale);
  const review = home();
  assert.equal(review.requestId, sent.requestId);
  assert.deepEqual(office(approve(sent)), { ...review, records: null });
  assert.deepEqual(rows(), [[], [], []]);
});

test("missing or inconsistent office checks fail closed and callers cannot supply their own", (t) => {
  const { file, source, home, rows, db, control } = fixture(t);
  const confirm = agree(home(verify(home())));
  const second = openJourneyStore(file, source);
  t.after(second.close);
  for (const decision of [
    undefined,
    null,
    {},
    { paused: 0, version: control.version },
    { paused: false, version: "" },
    { paused: false, version: [control.version] },
  ]) {
    assert.throws(() => second.read("office", decision), /Unverified/);
    assert.throws(
      () => second.act("homeowner", confirm, decision),
      /Unverified/,
    );
  }
  assert.throws(() => home({ ...confirm, paused: false }), invalid);
  db.exec(
    "UPDATE journey SET snapshot=json_set(snapshot,'$.officeVersion','bad')",
  );
  assert.throws(home, /Unverified/);
  assert.throws(() => home(confirm), /Unverified/);
  assert.deepEqual(rows(), [[], [], []]);
});

test("both views reject unrecognized actions, wrong roles, extra fields, missing consent and malformed inputs", (t) => {
  const { home, act, rows } = fixture(t, "C");
  const initial = home();
  const check = verify(initial);
  for (const body of [
    undefined,
    null,
    [],
    {},
    [check],
    { ...check, action: "reset" },
    { ...check, tenant: "cedar-air" },
    { ...check, phone: "sample" },
    { ...check, revision: 2 },
    { ...check, state: "VERIFIED" },
    { ...request(initial), serviceId: "primary" },
    { ...agree(initial), feeCents: 1 },
    { ...agree(initial), reminders: true },
    approve({ ...initial, requestId: "RQ-12345678" }),
  ])
    assert.throws(() => act("homeowner", body), invalid);
  for (const [key, values] of [
    ["code", [null, 246810, "１２３４５６", "246810\n", "1", ["246810"]]],
    ["version", [undefined, null, initial.version + " ", [initial.version]]],
  ])
    for (const value of values)
      assert.throws(
        () => act("homeowner", { ...check, [key]: value }),
        invalid,
      );
  for (const revision of [undefined, 0, "2", 2.4, null])
    assert.throws(
      () => act("homeowner", { ...agree(initial), revision }),
      invalid,
    );
  for (const accepted of [undefined, null, false, "true", 1])
    assert.throws(
      () => act("homeowner", { ...agree(initial), accepted }),
      invalid,
    );
  for (const event of [
    check,
    request(initial),
    agree(initial),
    cancel({ ...initial, reference: "BN-AABBCCDD" }),
  ])
    assert.throws(() => act("office", event), invalid);
  assert.throws(() => act("agent", check), invalid);
  assert.deepEqual(initial, home());
  assert.deepEqual(rows(), [[], [], []]);
  const a = fixture(t);
  assert.throws(() => a.home(request(a.home())), invalid);
  assert.throws(
    () => a.office(approve({ ...a.office(), requestId: "RQ-12345678" })),
    invalid,
  );
});

test("a superseded approval blocks new actions but preserves the original receipt and allows cancellation", (t) => {
  const { home, office, signals, restart, file, source } = fixture(t);
  const review = home(verify(home()));
  signals.current = false;
  assert.equal(home().available, false);
  assert.throws(() => home(agree(review)), changed);
  signals.current = true;
  const receipt = home(agree(review));
  signals.current = false;
  restart();
  assert.deepEqual(home(agree(review)), { ...receipt, current: false });
  assert.equal(office().records.booking.feeCents, receipt.visit.feeCents);
  const stopped = home(cancel(receipt));
  assert.equal(stopped.state, "CANCELLED");
  assert.equal(stopped.current, false);
  assert.equal(stopped.available, false);
  assert.deepEqual(journeyApproval(file), {
    serviceId: source.serviceId,
    revision: source.visit.revision,
  });
});

test("the office can review a request without reserving time, but confirmation rechecks approval and crew availability", (t) => {
  const { home, office, signals, rows } = fixture(t, "C");
  const verified = home(verify(home()));
  signals.current = false;
  assert.throws(() => home(request(verified)), changed);
  signals.current = true;
  const pending = home(request(verified));
  signals.current = false;
  assert.throws(() => office(approve(pending)), changed);
  signals.current = true;
  const review = office(approve(pending));
  for (signals.free of [
    false,
    null,
    0,
    undefined,
    "true",
    new Error("no schedule"),
  ]) {
    assert.equal(home().available, false);
    assert.throws(() => home(agree(review)), {
      status: 409,
      code: "UNAVAILABLE",
    });
    assert.deepEqual(rows(), [[], [], []]);
  }
  signals.free = true;
  const saved = home(agree(review));
  signals.free = false;
  assert.equal(home(cancel(saved)).available, false);
  assert.equal(office().records.event.state, "CANCELLED");
});

test("the original fixture identity, brand and price cannot be substituted after restart", (t) => {
  const { file, source, home, control } = fixture(t);
  const before = home();
  for (const patch of [
    { rule: "C" },
    { serviceId: randomUUID() },
    { color: "#ffffff" },
    { visit: { ...source.visit, feeCents: 1 } },
  ]) {
    const wrong = openJourneyStore(file, { ...source, ...patch });
    try {
      assert.throws(() => wrong.read("office", control), /Unverified/);
    } finally {
      wrong.close();
    }
  }
  assert.deepEqual(home(), before);
});

test("an interrupted confirmation or cancellation rolls back all three records and the journey", (t) => {
  const { db, home, office, restart, rows } = fixture(t);
  const review = home(verify(home()));
  for (const trigger of [
    "BEFORE INSERT ON calendar_events BEGIN SELECT RAISE(ABORT,'Interrupted'); END;",
    "BEFORE UPDATE ON journey BEGIN SELECT RAISE(IGNORE); END;",
  ]) {
    db.exec("CREATE TRIGGER interrupt " + trigger);
    assert.throws(() => home(agree(review)), /Unverified|Interrupted/);
    db.exec("DROP TRIGGER interrupt");
    restart();
    assert.deepEqual(rows(), [[], [], []]);
    assert.deepEqual(home(), review);
  }
  const receipt = home(agree(review));
  const saved = office();
  db.exec(
    "CREATE TRIGGER interrupt BEFORE UPDATE ON calendar_events BEGIN SELECT RAISE(IGNORE); END;",
  );
  assert.throws(() => home(cancel(receipt)), /Unverified/);
  db.exec("DROP TRIGGER interrupt");
  restart();
  assert.deepEqual(office(), saved);
  assert.equal(home(cancel(receipt)).state, "CANCELLED");
});

test("missing or mismatched records never advertise a slot or verify a receipt", (t) => {
  for (const sql of [
    "UPDATE jobs SET state='CANCELLED'",
    "UPDATE calendar_events SET feeCents=0",
    "DELETE FROM journey",
    "UPDATE journey SET history='[]'",
    "UPDATE journey SET snapshot='{}'",
    "UPDATE journey SET state='CANCELLED'",
    "PRAGMA foreign_keys=OFF; DELETE FROM calendar_events",
  ]) {
    const { db, home, office } = fixture(t);
    const confirm = agree(home(verify(home())));
    const receipt = home(confirm);
    db.exec(sql);
    for (const read of [
      home,
      office,
      () => home(confirm),
      () => home(cancel(receipt)),
    ])
      assert.throws(read, /Unverified/);
  }
});

test("a missing journey or ledger table cannot be reseeded on reopen", (t) => {
  for (const table of ["journey", "bookings", "calendar_events", "jobs"]) {
    const { db, file, source } = fixture(t);
    db.exec("PRAGMA foreign_keys=OFF; DROP TABLE " + table);
    assert.throws(() => openJourneyStore(file, source), /Unverified/);
    if (table === "journey") assert.throws(() => journeyApproval(file));
  }
});

test("a changed request reference cannot carry the original approval into a booking", (t) => {
  const { db, home, office, rows } = fixture(t, "C");
  const pending = home(request(home(verify(home()))));
  const approved = office(approve(pending));
  db.prepare("UPDATE journey SET requestId=?").run(otherId(pending.requestId));
  assert.throws(() => home(agree(approved)), /Unverified/);
  assert.throws(office, /Unverified/);
  assert.deepEqual(rows(), [[], [], []]);
});
