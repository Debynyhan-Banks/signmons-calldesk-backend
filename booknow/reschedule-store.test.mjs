import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openJourneyStore } from "./journey-store.mjs";
import { visitSample } from "./visit-sample.mjs";

const invalid = { status: 400, code: "INVALID_JOURNEY" };
const stale = { status: 409, code: "STALE" };
const changed = { status: 409, code: "REVIEW_CHANGED" };
const unavailable = { status: 409, code: "UNAVAILABLE" };
const paused = { status: 409, code: "PAUSED" };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-move-"));
  const file = join(dir, "cedar-air.sqlite.a");
  const later = visitSample(2);
  const signals = { current: true, busy: [] };
  const source = {
    ...visitSample(1),
    comparisonCompany: "cedar-air",
    calendar: true,
    serviceId: "primary",
    rule: "A",
    color: "#176650",
    exclusions: "Repairs are quoted separately.",
    isCurrent: () => signals.current,
    reschedule: {
      ...later,
      available(records) {
        if (signals.busy instanceof Error) throw signals.busy;
        return later.available(records, signals.busy);
      },
    },
  };
  const saved = new Map();
  const control = {
    paused: false,
    version: randomUUID(),
    disconnected: false,
    verify(destination) {
      assert.deepEqual(destination, saved.get(destination.version));
      return true;
    },
  };
  function select(id = "cedar-main") {
    const destination = {
      company: "cedar-air",
      crew: "crew-1",
      connectionId: "cedar-connection",
      ownerId: "cedar-calendar-owner",
      calendarId: id,
      version: randomUUID(),
      name: id === "cedar-main" ? "Cedar service visits" : "Cedar overflow",
    };
    saved.set(destination.version, destination);
    control.destination = destination;
    control.disconnected = false;
  }
  select();
  let store = openJourneyStore(file, source);
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = (view, body) =>
    body ? store.act(view, body, control) : store.read(view, control);
  const home = (body) => call("homeowner", body);
  const office = (body) => call("office", body);
  const ready = home();
  assert.equal(ready.move.reminder, null);
  const review = home({
    action: "verify",
    version: ready.version,
    code: "246810",
  });
  assert.equal(review.move.alternative, null);
  const confirm = {
    action: "confirm",
    version: review.version,
    revision: review.visit.revision,
    accepted: true,
  };
  const booked = home(confirm);
  return {
    source,
    control,
    select,
    signals,
    db,
    file,
    home,
    office,
    confirm,
    booked,
    start: move(booked),
    restart() {
      store.close();
      store = openJourneyStore(file, source);
    },
  };
}

function move({ version, visit, reference, move }) {
  return {
    action: "move",
    reference,
    version,
    revision: visit.revision,
    start: move.alternative?.start,
    accepted: true,
    code: "246810",
    officeVersion: move.officeVersion,
    calendarVersion: move.calendarVersion,
  };
}

const cancel = ({ version, reference }) => ({
  action: "cancel",
  version,
  reference,
});

test("one lost move reply preserves every identifier and a single scheduled email across restart and exact retries", (t) => {
  const { home, office, booked, confirm, start, restart, db } = fixture(t);
  const old = office();
  assert.deepEqual(booked.move.reminder, {
    channel: "email",
    due: "2027-01-11T14:30:00.000Z",
    state: "SCHEDULED",
  });
  home(start);
  restart();
  const moved = home();
  assert.equal(moved.reference, booked.reference);
  assert.notEqual(moved.version, booked.version);
  assert.equal(moved.move.moved, true);
  assert.equal(moved.move.alternative, null);
  assert.deepEqual(moved.visit, {
    ...booked.visit,
    ...booked.move.alternative,
  });
  assert.deepEqual(moved.move.reminder, {
    ...booked.move.reminder,
    due: "2027-01-18T14:30:00.000Z",
  });
  for (const [key, row] of Object.entries(office().records))
    assert.deepEqual(row, { ...old.records[key], ...booked.move.alternative });
  const before = db.prepare("SELECT * FROM visit_reminders ORDER BY due").all();
  assert.deepEqual(
    before.map((row) => ({ ...row })),
    [
      {
        reference: booked.reference,
        ...booked.move.reminder,
        state: "STOPPED",
      },
      { reference: booked.reference, ...moved.move.reminder },
    ],
  );
  assert.throws(() => home(cancel(booked)), stale);
  for (const patch of [
    { version: moved.version },
    { officeVersion: randomUUID() },
    { calendarVersion: randomUUID() },
  ])
    assert.throws(() => home({ ...start, ...patch }), stale);
  assert.deepEqual(home(start), moved);
  assert.deepEqual(home(confirm), moved);
  assert.deepEqual(
    db.prepare("SELECT * FROM visit_reminders ORDER BY due").all(),
    before,
  );
  const canceled = home(cancel(moved));
  assert.equal(canceled.state, "CANCELLED");
  assert.equal(canceled.move.reminder, null);
  assert.equal(canceled.move.moved, true);
  assert.equal(canceled.visit.start, moved.visit.start);
  restart();
  for (const body of [cancel(moved), start, confirm])
    assert.deepEqual(home(body), canceled);
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM visit_reminders WHERE state='STOPPED'",
      )
      .get().n,
    2,
  );
});

test("a move needs the matching household, renewed agreement and exact approved offer", (t) => {
  const { home, office, start, booked, signals, source, file } = fixture(t);
  assert.throws(() => office(start), invalid);
  for (const patch of [
    { accepted: false },
    { code: 246810 },
    { start: null },
    { calendarId: "cedar-main" },
    { feeCents: 1 },
    { version: "" },
    { calendarVersion: null },
    { reference: [] },
  ])
    assert.throws(() => home({ ...start, ...patch }), invalid);
  assert.throws(() => home({ ...start, code: "000000" }), {
    status: 409,
    code: "INVALID_CODE",
  });
  assert.throws(
    () => home({ ...start, revision: start.revision + 1 }),
    changed,
  );
  for (const patch of [
    {
      reference:
        booked.reference === "BN-FFFFFFFF" ? "BN-11111111" : "BN-FFFFFFFF",
    },
    { start: booked.visit.start },
    { version: randomUUID() },
  ])
    assert.throws(() => home({ ...start, ...patch }), stale);
  signals.current = false;
  assert.equal(home().move.alternative, null);
  assert.throws(() => home(start), changed);
  signals.current = true;
  assert.throws(
    () => openJourneyStore(file, { ...source, reschedule: undefined }),
    /Unverified/,
  );
  const altered = {
    ...source.reschedule,
    visit: { ...source.reschedule.visit, feeCents: 12000 },
  };
  assert.throws(
    () => openJourneyStore(file, { ...source, reschedule: altered }),
    /Unverified/,
  );
  assert.deepEqual(home(), booked);
});

test("a last-minute conflict in travel time or uncertain eligibility preserves the original visit and reminder", (t) => {
  const { home, office, signals, start, booked } = fixture(t);
  const before = office();
  for (const busy of [
    [{ start: "2027-01-19T15:59:00.000Z", end: "2027-01-19T16:01:00.000Z" }],
    new Error("eligibility unavailable"),
  ]) {
    signals.busy = busy;
    assert.throws(() => home(start), unavailable);
    assert.equal(home().move.alternative, null);
    assert.deepEqual(office().records, before.records);
    assert.deepEqual(home().move.reminder, booked.move.reminder);
  }
  signals.busy = [];
  assert.deepEqual(home(), booked);
});

test("pause, disconnect and destination changes never transfer an event or authorize an older agreement", (t) => {
  const { home, control, select, booked, start } = fixture(t);
  control.paused = true;
  assert.throws(() => home(start), paused);
  assert.equal(home().move.alternative, null);
  control.paused = false;
  control.version = randomUUID();
  assert.throws(() => home(start), stale);
  const refreshed = move(home());
  control.disconnected = true;
  control.destination = null;
  assert.throws(() => home(refreshed), paused);
  select("cedar-overflow");
  assert.equal(home().move.alternative, null);
  assert.throws(
    () => home({ ...refreshed, calendarVersion: control.destination.version }),
    unavailable,
  );
  select();
  assert.throws(() => home(refreshed), stale);
  assert.equal(home().reference, booked.reference);
  const next = home(move(home()));
  assert.equal(next.move.moved, true);
  select("cedar-overflow");
  assert.equal(home().visit.start, next.visit.start);
});

test("an interrupted or corrupt change rolls back the appointment, event and both reminders together", (t) => {
  const { db, home, office, start } = fixture(t);
  const before = office();
  for (const interrupt of [
    "BEFORE UPDATE ON visit_reminders BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE UPDATE ON jobs BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE UPDATE ON calendar_events BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE INSERT ON visit_reminders BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE UPDATE ON journey BEGIN SELECT RAISE(IGNORE); END",
    "AFTER UPDATE ON journey BEGIN UPDATE visit_reminders SET due='bad' WHERE state='SCHEDULED'; END",
    "AFTER UPDATE ON journey BEGIN UPDATE calendar_events SET start='bad'; END",
  ]) {
    db.exec("CREATE TRIGGER interrupt " + interrupt);
    assert.throws(() => home(start), /Unverified/);
    db.exec("DROP TRIGGER interrupt");
    assert.deepEqual(office(), before);
  }
  home(start);
  db.exec("DELETE FROM visit_reminders WHERE state='STOPPED'");
  assert.throws(home, /Unverified/);
  assert.throws(office, /Unverified/);
  assert.throws(() => home(start), /Unverified/);
});
