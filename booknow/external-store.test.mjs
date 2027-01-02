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
const held = { status: 409, code: "CALENDAR_REVIEW" };
const event = (action, { version, reference }) => ({
  action,
  version,
  reference,
});
const remove = (row) => event("deleteEvent", row);
const edit = (row) => event("editEvent", row);
const cancel = (row) => event("cancel", row);

function fixture(t, external = true) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-external-"));
  const file = join(dir, "cedar-air.sqlite.a");
  const source = {
    ...visitSample(1),
    reschedule: visitSample(2),
    external,
    calendar: true,
    comparisonCompany: "cedar-air",
    serviceId: "primary",
    rule: "A",
    color: "#176650",
    exclusions: "Repairs are quoted separately.",
    isCurrent: () => true,
  };
  const original = {
    company: "cedar-air",
    crew: "crew-1",
    connectionId: "cedar-connection",
    ownerId: "cedar-calendar-owner",
    calendarId: "cedar-main",
    version: randomUUID(),
    name: "Cedar service visits",
  };
  const control = {
    version: randomUUID(),
    paused: false,
    disconnected: false,
    destination: original,
    verify(saved) {
      assert.deepEqual(saved, original);
      return true;
    },
  };
  let store = openJourneyStore(file, source);
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const route = (view) => (body) =>
    body ? store.act(view, body, control) : store.read(view, control);
  const home = route("homeowner");
  const office = route("office");
  const ready = home();
  assert(!Object.hasOwn(ready, "external"));
  if (external) assert.equal(office().external, null);
  const verified = home({
    action: "verify",
    code: "246810",
    version: ready.version,
  });
  const confirm = {
    action: "confirm",
    version: verified.version,
    accepted: true,
    revision: verified.visit.revision,
  };
  function move(row) {
    return {
      action: "move",
      version: row.version,
      reference: row.reference,
      code: "246810",
      accepted: true,
      revision: row.visit.revision,
      start: row.move.alternative.start,
      officeVersion: row.move.officeVersion,
      calendarVersion: row.move.calendarVersion,
    };
  }
  function stored() {
    const rows = (table) =>
      db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all();
    return {
      local: [
        "bookings",
        "jobs",
        "calendar_events",
        "calendar_destination",
      ].map(rows),
      reminders: rows("visit_reminders"),
      journey: rows("journey"),
      events: rows("external_events"),
    };
  }
  return {
    db,
    home,
    office,
    file,
    source,
    control,
    confirm,
    move,
    stored,
    restart() {
      store.close();
      store = openJourneyStore(file, source);
    },
  };
}

test("a lost edit response preserves the local booking and only the office can compare the later event", (t) => {
  const { home, office, db, control, stored, restart, confirm, move } =
    fixture(t);
  const booked = home(confirm);
  const before = office();
  assert.deepEqual(before.external, {
    status: "MATCHED",
    start: booked.visit.start,
    end: booked.visit.end,
  });
  const saved = stored();
  control.paused = true;
  control.disconnected = true;
  control.destination = null;
  office(edit(before));
  restart();
  const changed = office();
  assert.notEqual(changed.version, before.version);
  const pending = {
    state: "REVIEW",
    version: changed.version,
    reference: booked.reference,
  };
  assert.deepEqual(home(), pending);
  assert.deepEqual(changed, {
    ...pending,
    calendarName: before.calendarName,
    records: before.records,
    external: {
      status: "EDITED",
      start: "2027-01-12T15:30:00.000Z",
      end: "2027-01-12T16:30:00.000Z",
    },
  });
  const after = stored();
  assert.deepEqual(after.local, saved.local);
  assert.equal(after.reminders.length, 1);
  assert.equal(after.reminders[0].state, "STOPPED");
  assert.equal(after.journey[0].state, "BOOKED");
  assert.equal(after.events[0].calendarId, "cedar-main");
  assert.equal(after.events[0].start, changed.external.start);
  assert.equal(after.events[0].version, changed.version);
  for (const body of [move(booked), cancel(booked), cancel(changed), confirm])
    assert.throws(() => home(body), held);
  for (const body of [edit(booked), remove(booked), edit(changed)])
    assert.throws(() => office(body), stale);
  assert.deepEqual(office(), changed);
  assert.deepEqual(stored(), after);
  const deleted = office(remove(changed));
  assert.notEqual(deleted.version, changed.version);
  assert.deepEqual(deleted.external, {
    status: "DELETED",
    start: null,
    end: null,
  });
  assert.deepEqual(deleted.records, before.records);
  assert.deepEqual(home(), { ...pending, version: deleted.version });
  assert.equal(
    db.prepare("SELECT deleted FROM external_events").get().deleted,
    1,
  );
  assert.deepEqual(stored().local, after.local);
  assert.deepEqual(stored().reminders, after.reminders);
});

test("a missing calendar event differs from a canceled visit, including after a move and restart", (t) => {
  for (const moved of [false, true]) {
    const { home, office, stored, restart, confirm, move } = fixture(t);
    const booked = home(confirm);
    const payload = move(booked);
    if (moved) home(payload);
    const before = office();
    assert.equal(before.external.status, "MATCHED");
    assert.equal(
      before.external.start,
      moved ? payload.start : booked.visit.start,
    );
    if (moved) assert.throws(() => office(remove(booked)), stale);
    const original = stored();
    const deleted = office(remove(before));
    restart();
    assert.deepEqual(office(), deleted);
    assert.deepEqual(deleted.records, before.records);
    assert.deepEqual(deleted.external, {
      status: "DELETED",
      start: null,
      end: null,
    });
    assert.deepEqual(home(), {
      state: "REVIEW",
      reference: booked.reference,
      version: deleted.version,
    });
    const after = stored();
    assert.deepEqual(after.local, original.local);
    assert.equal(after.reminders.length, moved ? 2 : 1);
    assert(after.reminders.every((row) => row.state === "STOPPED"));
    assert.equal(after.events[0].deleted, 1);
    for (const body of [remove(before), remove(deleted), edit(deleted)])
      assert.throws(() => office(body), stale);
    for (const body of [payload, confirm, cancel(before)])
      assert.throws(() => home(body), held);
    assert.deepEqual(stored(), after);
  }
});

test("the office must supply the exact booked reference and version and no replacement values", (t) => {
  const { home, office, confirm, stored } = fixture(t);
  const fake = event("editEvent", {
    reference: "BN-ABCDE123",
    version: home().version,
  });
  assert.throws(() => office(fake), stale);
  const booked = home(confirm);
  const change = edit(booked);
  const before = stored();
  assert.throws(() => home(change), invalid);
  for (const patch of [
    { reference: null },
    { version: [] },
    { start: booked.visit.start },
    { company: "maple-air" },
    { action: "restoreEvent" },
  ]) {
    assert.throws(() => office({ ...change, ...patch }), invalid);
  }
  assert.throws(() => office({ ...change, version: randomUUID() }), stale);
  assert.throws(
    () =>
      office({
        ...change,
        reference:
          booked.reference === "BN-00000000" ? "BN-11111111" : "BN-00000000",
      }),
    stale,
  );
  assert.deepEqual(stored(), before);
  const canceled = home(cancel(booked));
  assert.equal(canceled.state, "CANCELLED");
  assert.equal(office().external, null);
  assert.equal(stored().events[0].deleted, 1);
  assert.throws(() => office(edit(canceled)), stale);
  assert.throws(() => office(remove(canceled)), stale);
  assert.deepEqual(home(confirm), canceled);
});

test("lost or inconsistent observations cannot verify a time or be silently rewritten", (t) => {
  const { db, office, home, confirm, stored } = fixture(t);
  const booked = home(confirm);
  db.exec("CREATE TABLE original AS SELECT * FROM external_events");
  for (const change of [
    "DELETE FROM external_events",
    ...[
      "company",
      "ownerId",
      "connectionId",
      "crew",
      "calendarId",
      "calendarVersion",
      "version",
      "start",
      "end",
    ].map((field) => "UPDATE external_events SET " + field + "='wrong'"),
    "UPDATE external_events SET start=NULL,end=NULL,deleted=1",
  ]) {
    db.exec(change);
    const before = stored();
    assert.throws(office, /Unverified/);
    assert.throws(home, /Unverified/);
    assert.throws(() => home(confirm), /Unverified/);
    assert.throws(() => office(edit(booked)), /Unverified/);
    assert.deepEqual(stored(), before);
    db.exec(
      "DELETE FROM external_events; INSERT INTO external_events SELECT * FROM original",
    );
    assert.deepEqual(home(), booked);
  }
});

test("suppressed or damaged external writes roll back the full operation and reminder", (t) => {
  const { home, office, confirm, move, stored, db } = fixture(t);
  function interrupt(statement, act) {
    const before = stored();
    db.exec("CREATE TRIGGER interrupt " + statement);
    assert.throws(act, /Unverified/);
    db.exec("DROP TRIGGER interrupt");
    assert.deepEqual(stored(), before);
  }
  const ignore = " BEGIN SELECT RAISE(IGNORE); END";
  interrupt("BEFORE INSERT ON external_events" + ignore, () => home(confirm));
  const booked = home(confirm);
  for (const body of [move(booked), cancel(booked)]) {
    interrupt("BEFORE UPDATE ON external_events" + ignore, () => home(body));
  }
  for (const sql of [
    "BEFORE UPDATE ON external_events" + ignore,
    "BEFORE UPDATE ON visit_reminders" + ignore,
    "BEFORE UPDATE ON journey" + ignore,
    "AFTER UPDATE ON journey BEGIN UPDATE external_events SET calendarId='other'; END",
    "AFTER UPDATE ON journey BEGIN UPDATE jobs SET start='changed'; END",
    "AFTER UPDATE ON journey BEGIN UPDATE visit_reminders SET state='SCHEDULED'; END",
    "AFTER UPDATE ON journey BEGIN UPDATE external_events SET start=NULL,end=NULL,deleted=1; END",
  ])
    interrupt(sql, () => office(edit(booked)));
  assert.deepEqual(home(), booked);
});

test("legacy and external examples never migrate or adopt one another's ledger", (t) => {
  for (const external of [false, true]) {
    const { home, office, confirm, file, db, source } = fixture(t, external);
    assert.throws(
      () => openJourneyStore(file, { ...source, external: !external }),
      /Unverified/,
    );
    const booked = home(confirm);
    if (!external) {
      assert(!Object.hasOwn(office(), "external"));
      assert.throws(() => office(edit(booked)), invalid);
    } else {
      db.exec("DROP TABLE external_events");
      assert.throws(() => openJourneyStore(file, source), /Unverified/);
      assert.equal(
        db
          .prepare(
            "SELECT count(*) AS n FROM sqlite_schema WHERE name='external_events'",
          )
          .get().n,
        0,
      );
    }
  }
});
