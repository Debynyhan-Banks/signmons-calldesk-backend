import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openDayStore } from "./day-store.mjs";

const invalid = { status: 400, code: "INVALID_DAY" };
const stale = { status: 409, code: "STALE" };
const changed = { status: 409, code: "REVIEW_CHANGED" };
const unavailable = { status: 409, code: "UNAVAILABLE" };
const service = {
  company: "cedar-air",
  businessName: "Cedar & Air",
  serviceName: "Heating & cooling diagnostic",
  revision: 2,
  feeCents: 9900,
  timeZone: "America/New_York",
};
const slot = {
  ...service,
  start: "2027-01-28T14:30:00.000Z",
  end: "2027-01-28T15:30:00.000Z",
};
const phone = {
  ...service,
  start: "2027-01-28T13:00:00.000Z",
  end: "2027-01-28T14:00:00.000Z",
  reference: "BN-A1000001",
  customer: "Jordan M.",
  source: "phone",
};
const waiting = {
  reference: "RQ-301",
  customer: "Sam T.",
  source: "website",
  serviceName: "Seasonal tune-up",
  feeCents: 12900,
  contact: "Maya Chen",
  due: "2027-01-28T22:00:00.000Z",
};
const agree = ({ version, visit }) => ({
  action: "confirm",
  version,
  revision: visit.revision,
  accepted: true,
});

function fixture(t, readCapacity) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-office-day-"));
  const file = join(dir, "day.sqlite");
  let store = openDayStore(file, readCapacity);
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    file,
    db,
    restart() {
      store.close();
      store = openDayStore(file, readCapacity);
    },
    office: () => store.read("office"),
    homeowner: () => store.read("homeowner"),
    control: (action, { version }) => store.act("office", { action, version }),
    confirm: (body) => store.act("homeowner", body),
    checkRows(reference) {
      for (const table of ["bookings", "jobs", "calendar_events"]) {
        const rows = db.prepare("SELECT * FROM " + table).all();
        assert.equal(rows.length, reference ? 1 : 0);
        for (const row of rows) {
          for (const [key, value] of Object.entries({
            ...slot,
            reference,
            crew: "crew-1",
          }))
            assert.equal(row[key], value);
        }
      }
    },
  };
}

test("Cedar shows phone work and a separate unscheduled request. Only the reviewed opening is public", (t) => {
  const { office, homeowner, restart, checkRows } = fixture(t);
  const opening = homeowner();
  assert.deepEqual(opening, {
    version: opening.version,
    state: "OPEN",
    visit: slot,
    reference: null,
  });
  const today = {
    ...opening,
    paused: false,
    visits: [phone],
    requests: [waiting],
  };
  assert.deepEqual(office(), today);
  const copy = office();
  copy.visits[0].reference = "changed";
  copy.requests[0].customer = "changed";
  copy.visit.feeCents = 0;
  assert.deepEqual(office(), today);
  restart();
  assert.deepEqual(office(), today);
  assert.deepEqual(homeowner(), opening);
  checkRows();
});

test("each role takes only the intended action, version and reviewed terms", (t) => {
  const { read, act, close } = openDayStore();
  t.after(close);
  const before = read("office");
  const pause = { action: "pause", version: before.version };
  const valid = agree(before);
  for (const view of ["maple-air", "cedar-air", "owner", ["office"], null]) {
    assert.throws(() => read(view), invalid);
    assert.throws(() => act(view, pause), invalid);
  }
  for (const body of [
    undefined,
    null,
    [],
    "pause",
    {},
    valid,
    { ...pause, version: 0 },
    { ...pause, action: "reset" },
    { ...pause, action: "confirm" },
    { ...pause, company: "cedar-air" },
  ])
    assert.throws(() => act("office", body), invalid);
  for (const body of [
    undefined,
    null,
    [],
    {},
    pause,
    { ...valid, version: "" },
    { ...valid, accepted: false },
    { ...valid, accepted: 1 },
    { ...valid, revision: "2" },
    { ...valid, revision: 1.5 },
    { ...valid, revision: 0 },
    { ...valid, action: "resume" },
    { ...valid, feeCents: 0 },
    { ...valid, customer: "Jordan M." },
    { ...valid, source: "direct" },
    { ...valid, intent: randomUUID() },
    { ...valid, company: "maple-air" },
    { ...valid, start: phone.start },
    { ...valid, available: true },
  ]) {
    assert.throws(() => act("homeowner", body), invalid);
  }
  assert.throws(() => act("homeowner", { ...valid, revision: 1 }), changed);
  assert.throws(
    () => act("homeowner", { ...valid, version: randomUUID() }),
    stale,
  );
  assert.deepEqual(read("office"), before);
});

test("pause survives restart. Resume never revives an older review", (t) => {
  const { office, homeowner, control, confirm, restart, checkRows } =
    fixture(t);
  const first = office();
  const paused = control("pause", first);
  assert.notEqual(paused.version, first.version);
  assert.deepEqual(paused, {
    ...first,
    paused: true,
    state: "PAUSED",
    version: paused.version,
  });
  restart();
  assert.deepEqual(office(), paused);
  assert.deepEqual(control("pause", paused), paused);
  assert.equal(homeowner().state, "PAUSED");
  assert.throws(() => confirm(agree(first)), { status: 409, code: "PAUSED" });
  assert.throws(() => control("resume", first), stale);
  const resumed = control("resume", paused);
  assert.notEqual(resumed.version, first.version);
  assert.notEqual(resumed.version, paused.version);
  assert.deepEqual(resumed, { ...first, version: resumed.version });
  assert.deepEqual(control("resume", resumed), resumed);
  assert.throws(() => confirm(agree(first)), stale);
  assert.throws(() => confirm(agree(paused)), stale);
  assert.throws(() => control("pause", paused), stale);
  checkRows();
  assert.equal(confirm(agree(resumed)).state, "BOOKED");
});

test("missing or uncertain capacity at confirmation leaves the day unbooked", (t) => {
  let signal = true;
  const { office, homeowner, confirm, restart, checkRows } = fixture(t, () => {
    if (signal instanceof Error) throw signal;
    return signal;
  });
  const prior = homeowner();
  assert.equal(prior.state, "OPEN");
  for (signal of [
    false,
    undefined,
    null,
    1,
    "true",
    {},
    new Error("No schedule"),
  ]) {
    assert.throws(() => confirm(agree(prior)), unavailable);
    assert.equal(office().state, "UNAVAILABLE");
    assert.deepEqual(homeowner(), { ...prior, state: "UNAVAILABLE" });
    checkRows();
  }
  restart();
  assert.equal(office().state, "UNAVAILABLE");
  signal = true;
  const saved = confirm(agree(homeowner()));
  signal = false;
  assert.deepEqual(confirm(agree(prior)), saved);
  assert.deepEqual(homeowner(), saved);
  checkRows(saved.reference);
});

test("one homeowner receipt survives competing tabs, later controls and replay", (t) => {
  const { db, file, office, homeowner, confirm, control, restart, checkRows } =
    fixture(t);
  const initial = office();
  const other = openDayStore(file);
  t.after(other.close);
  const body = agree(other.read("homeowner"));
  const saved = confirm(body);
  assert.equal(saved.state, "BOOKED");
  assert.notEqual(saved.version, initial.version);
  assert.match(saved.reference, /^BN-[A-F0-9]{8}$/);
  assert.deepEqual(saved, {
    state: "BOOKED",
    visit: slot,
    reference: saved.reference,
    version: saved.version,
  });
  const newVisit = {
    ...slot,
    reference: saved.reference,
    customer: "Alex R.",
    source: "google",
  };
  const booked = {
    ...saved,
    paused: false,
    visits: [phone, newVisit],
    requests: [waiting],
  };
  assert.deepEqual(other.read("office"), booked);
  assert.deepEqual(other.act("homeowner", body), saved);
  assert.throws(() => control("pause", initial), stale);
  assert.throws(() => confirm(agree(saved)), stale);
  const paused = control("pause", saved);
  assert.deepEqual(paused, {
    ...booked,
    paused: true,
    version: paused.version,
  });
  restart();
  assert.deepEqual(office(), paused);
  assert.deepEqual(confirm(body), { ...saved, version: paused.version });
  assert.deepEqual(homeowner(), confirm(body));
  assert.throws(() => confirm({ ...body, revision: 1 }), changed);
  assert.deepEqual(control("resume", paused).visits, booked.visits);
  const [{ intent, jobId, eventId }] = db
    .prepare("SELECT * FROM bookings")
    .all();
  assert.equal(intent, initial.version);
  assert.equal(jobId, db.prepare("SELECT jobId FROM jobs").get().jobId);
  assert.deepEqual(
    { ...db.prepare("SELECT jobId,eventId FROM calendar_events").get() },
    { jobId, eventId },
  );
  checkRows(saved.reference);
});

test("interrupted ledger and control updates roll back under the office lock", (t) => {
  const { office, db, confirm, restart, checkRows } = fixture(t);
  const before = office();
  for (const trigger of [
    "BEFORE INSERT ON calendar_events BEGIN SELECT RAISE(ABORT,'Interrupted'); END;",
    "BEFORE UPDATE ON office_day BEGIN SELECT RAISE(IGNORE); END;",
    "AFTER UPDATE ON office_day BEGIN UPDATE office_day SET snapshot='{}'; END;",
  ]) {
    db.exec("CREATE TRIGGER interrupt " + trigger);
    assert.throws(() => confirm(agree(before)), /Interrupted|Unverified/);
    restart();
    assert.deepEqual(office(), before);
    checkRows();
    db.exec("DROP TRIGGER interrupt");
  }
  checkRows(confirm(agree(before)).reference);
});

test("a changed office control or missing record cannot reopen a paused day", (t) => {
  for (const change of [
    "UPDATE office_day SET paused=0",
    "DELETE FROM office_day",
  ]) {
    const { office, homeowner, db, control, confirm, restart } = fixture(t);
    const paused = control("pause", office());
    db.exec(change);
    restart();
    assert.throws(office, /Unverified/);
    assert.throws(homeowner, /Unverified/);
    assert.throws(() => confirm(agree(paused)), /Unverified/);
  }
});

test("a missing office or ledger table prevents reopening the file as a fresh day", (t) => {
  for (const table of ["office_day", "calendar_events"]) {
    const { db, file } = fixture(t);
    db.exec("DROP TABLE " + table);
    assert.throws(() => openDayStore(file), /Unverified/);
  }
});

test("broken receipt links and changed job data block replay and both views", (t) => {
  for (const change of [
    "DELETE FROM office_day",
    "UPDATE office_day SET confirmedVersion=NULL, reference=NULL",
    "UPDATE bookings SET intent='" + randomUUID() + "'",
    "UPDATE jobs SET feeCents=1",
    "DELETE FROM calendar_events; DELETE FROM jobs; DELETE FROM bookings",
  ]) {
    const { office, db, homeowner, confirm, control, restart } = fixture(t);
    const body = agree(homeowner());
    const saved = confirm(body);
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec(change);
    restart();
    assert.throws(office, /Unverified/);
    assert.throws(homeowner, /Unverified/);
    assert.throws(() => confirm(body), /Unverified/);
    assert.throws(() => control("pause", saved), /Unverified/);
  }
});
