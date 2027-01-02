// One server-selected office and one preverified sample household.
// Existing phone work and the waiting request are fixed parts of this day.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { dayFixtures } from "./visit-sample.mjs";
import { createVisitLedger } from "./visit-store.mjs";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const online = { customer: "Alex R.", source: "google" };

function reject(status = 400, code = "INVALID_DAY") {
  throw Object.assign(new Error(code), { status, code });
}

function ensure(ok) {
  if (!ok) throw new Error("Unverified office day");
}

function validate(view, body, needsCalendar) {
  const homeowner = view === "homeowner";
  const keys = homeowner
    ? ["action", "version", "revision", "accepted"]
    : ["action", "version"];
  if (needsCalendar) keys.push("calendarVersion");
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(body, key)) ||
    typeof body.version !== "string" ||
    !uuid.test(body.version) ||
    (needsCalendar &&
      (typeof body.calendarVersion !== "string" ||
        !uuid.test(body.calendarVersion))) ||
    (homeowner
      ? body.action !== "confirm" ||
        !Number.isSafeInteger(body.revision) ||
        body.revision < 1 ||
        body.accepted !== true
      : !["pause", "resume"].includes(body.action))
  )
    reject();
}

export function openDayStore(filename = ":memory:", readCapacity = () => true) {
  const db = new DatabaseSync(filename);
  try {
    db.exec(
      "PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE",
    );
    const store = prepareDay(db, readCapacity, false);
    db.exec("COMMIT");
    return { ...store, close: () => db.close() };
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
    throw error;
  }
}

// The setup store owns this connection and its lifetime. An older reviewer
// has only setup tables. Record initialization atomically so that loss of a
// control or ledger can never silently initialize an open office on restart.
export function sharedDay(
  store,
  context,
  readCapacity = () => true,
  calendarState,
) {
  return store.withOfficeLock((db) => {
    store.read(context, "cedar-air");
    return prepareDay(db, readCapacity, true, calendarState);
  });
}

function prepareDay(db, readCapacity, shared, calendarState) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map(({ name }) => name);
  const required = ["office_day", "bookings", "jobs", "calendar_events"];
  let fresh = tables.length === 0;
  if (shared) {
    const { user_version } = db.prepare("PRAGMA user_version").get();
    ensure(tables.includes("setup_companies") && [0, 1].includes(user_version));
    fresh = user_version === 0;
    if (fresh) {
      ensure(!required.some((name) => tables.includes(name)));
      db.exec("PRAGMA user_version=1");
    }
  }
  // A missing control or ledger table must never be treated as a fresh day.
  if (!fresh) ensure(required.every((name) => tables.includes(name)));
  const ledger = createVisitLedger(db, "day");
  if (fresh)
    db.exec(`
      CREATE TABLE office_day (
        company TEXT PRIMARY KEY CHECK (company = 'cedar-air'),
        version TEXT NOT NULL,
        paused INTEGER NOT NULL CHECK (paused IN (0,1)),
        confirmedVersion TEXT REFERENCES bookings(intent),
        reference TEXT REFERENCES bookings(reference),
        snapshot TEXT NOT NULL,
        CHECK ((confirmedVersion IS NULL) = (reference IS NULL))
      ) STRICT;
    `);
  return prepare(db, ledger, readCapacity, fresh, shared, calendarState);
}

function prepare(db, ledger, readCapacity, fresh, shared, calendarState) {
  const { visit } = ledger;
  const { existing, waiting } = dayFixtures();
  const load = db.prepare("SELECT * FROM office_day WHERE company=?");
  const write = db.prepare(`INSERT INTO office_day VALUES (?,?,?,?,?,?)
    ON CONFLICT(company) DO UPDATE SET version=excluded.version,paused=excluded.paused,
    confirmedVersion=excluded.confirmedVersion,reference=excluded.reference,snapshot=excluded.snapshot`);

  function snapshot(version, paused, confirmedVersion, reference, decision) {
    return JSON.stringify({
      version,
      paused,
      confirmedVersion,
      reference,
      visit,
      existing,
      waiting,
      online,
      decision,
    });
  }

  function current() {
    const row = load.get(visit.company);
    ensure(row && uuid.test(row.version));
    const { version, paused, confirmedVersion, reference } = row;
    const decision = shared ? JSON.parse(row.snapshot).decision : undefined;
    // Booking the separate January 28 opening changes its own review, but
    // must not invalidate agreements for either of the other crew days.
    if (shared)
      ensure(
        decision === version ||
          (confirmedVersion && decision === confirmedVersion && !paused),
      );
    ensure(
      row.snapshot ===
        snapshot(version, paused, confirmedVersion, reference, decision),
    );
    const records = ledger.read();
    ensure(
      confirmedVersion === (records?.intent ?? null) &&
        reference === (records?.booking.reference ?? null) &&
        reference !== existing.reference,
    );
    return {
      version,
      paused,
      decision,
      confirmedVersion,
      reference,
      booking: records?.booking,
    };
  }

  function save(paused, confirmedVersion, reference, previousDecision) {
    const version = randomUUID();
    const decision = shared ? (previousDecision ?? version) : undefined;
    const value = snapshot(
      version,
      paused,
      confirmedVersion,
      reference,
      decision,
    );
    write.run(
      visit.company,
      version,
      paused,
      confirmedVersion,
      reference,
      value,
    );
    const saved = current();
    ensure(
      saved.version === version &&
        saved.decision === decision &&
        saved.paused === paused &&
        saved.confirmedVersion === confirmedVersion &&
        saved.reference === reference,
    );
    return saved;
  }

  if (fresh) save(0, null, null);

  function available() {
    try {
      // The server's capacity signal can only restrict the crew calculation.
      return readCapacity() === true && ledger.available(null) === true;
    } catch {
      return false;
    }
  }

  function apply(day, body) {
    const { version, action, revision } = body;
    if (action !== "confirm") {
      if (version !== day.version) reject(409, "STALE");
      const paused = Number(action === "pause");
      return paused === day.paused
        ? day
        : save(paused, day.confirmedVersion, day.reference);
    }
    if (revision !== visit.revision) reject(409, "REVIEW_CHANGED");
    // Only the reviewed version that won can replay a lost receipt.
    if (day.confirmedVersion === version) return day;
    if (day.booking) reject(409, "STALE");
    if (day.paused) reject(409, "PAUSED");
    if (version !== day.version) reject(409, "STALE");
    if (!available()) reject(409, "UNAVAILABLE");
    const booking = ledger.book(version, revision);
    return save(0, version, booking.reference, day.decision);
  }

  function present(view, day, connection) {
    const state = day.booking
      ? "BOOKED"
      : day.paused
        ? "PAUSED"
        : available()
          ? "OPEN"
          : "UNAVAILABLE";
    const result = {
      version: day.version,
      state,
      visit: { ...visit },
      reference: day.reference,
    };
    if (view === "office") {
      if (shared) result.shared = true;
      if (connection) Object.assign(result, connection);
      result.paused = Boolean(day.paused);
      result.visits = [{ ...existing }];
      if (day.booking) result.visits.push({ ...day.booking, ...online });
      result.requests = [{ ...waiting }];
    }
    return result;
  }

  function transact(view, body) {
    if (view !== "office" && view !== "homeowner") reject();
    const resume =
      calendarState && view === "office" && body?.action === "resume";
    if (body !== undefined) validate(view, body, resume);
    // Both office controls and customer agreements check the current version
    // under the same writer lock as the visit, job and calendar rows.
    db.exec(body === undefined && !calendarState ? "BEGIN" : "BEGIN IMMEDIATE");
    try {
      const day = current();
      // Clearing the pause on an old offline screen could reopen bookings
      // if a second office just restored access. Always allow a fresh pause.
      const connection = calendarState?.(db);
      if (resume && connection.calendarVersion !== body.calendarVersion)
        reject(409, "STALE");
      const response = present(
        view,
        body === undefined ? day : apply(day, body),
        connection,
      );
      db.exec("COMMIT");
      return response;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    read: (view) => transact(view),
    act: (view, body) => transact(view, body ?? null),
    control() {
      ensure(shared && db.isTransaction);
      const { paused, decision } = current();
      return { paused: Boolean(paused), version: decision };
    },
  };
}
