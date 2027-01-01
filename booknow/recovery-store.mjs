// T11 is a loopback exercise. The office and calendar use independent
// connections and files. Never enlist a calendar insert in the office commit.
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { visitSample } from "./visit-sample.mjs";

const weeks = new Map([
  ["timeout", 2],
  ["changed", 3],
  ["save", 4],
  ["unknown", 5],
]);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ref = /^BN-[0-9A-F]{8}$/;

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

function validate(body) {
  const start = body?.action === "start";
  const keys = start
    ? ["action", "intent", "revision", "accepted"]
    : ["action", "reference"];
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(body, key)) ||
    (start
      ? typeof body.intent !== "string" ||
        !uuid.test(body.intent) ||
        !Number.isSafeInteger(body.revision) ||
        body.revision < 1 ||
        body.accepted !== true
      : body.action !== "check" ||
        typeof body.reference !== "string" ||
        !ref.test(body.reference))
  )
    reject(400, "INVALID_RECOVERY");
}

function verify(ok) {
  if (!ok) throw new Error("Unverified recovery records");
}

function transaction(db, begin, fn) {
  db.exec(begin);
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

// Keep an independent copy of the agreed terms and identifiers in each
// record. A reference alone cannot establish that two visits match.
const fields = `
  scenario TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  company TEXT NOT NULL,
  businessName TEXT NOT NULL,
  serviceName TEXT NOT NULL,
  revision INTEGER NOT NULL,
  feeCents INTEGER NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  timeZone TEXT NOT NULL,
  crew TEXT NOT NULL,
  jobId TEXT NOT NULL UNIQUE,
  eventId TEXT NOT NULL UNIQUE`;
const values = `$scenario,$reference,$company,$businessName,$serviceName,
  $revision,$feeCents,$start,$end,$timeZone,$crew,$jobId,$eventId`;

function matches(row, expected) {
  return (
    row && Object.entries(expected).every(([key, value]) => row[key] === value)
  );
}

export function openRecoveryStore(filename = ":memory:") {
  const office = new DatabaseSync(filename);
  let calendar;
  function close() {
    calendar?.close();
    office.close();
  }
  try {
    calendar = new DatabaseSync(
      filename === ":memory:" ? filename : filename + ".calendar",
    );
    office.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS bookings (
        ${fields},
        intent TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK (state IN ('PENDING','CONFIRMED')),
        attempts INTEGER NOT NULL CHECK (attempts IN (0,1)),
        checks INTEGER NOT NULL CHECK (checks>=0),
        UNIQUE (company, crew, start)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS jobs (
        ${fields},
        FOREIGN KEY (reference) REFERENCES bookings(reference)
      ) STRICT;`);
    calendar.exec(`
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS calendar_events (
        ${fields},
        UNIQUE (company, crew, start)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS calendar_busy (
        scenario TEXT PRIMARY KEY, start TEXT NOT NULL, end TEXT NOT NULL
      ) STRICT;`);
    return prepareStore(office, calendar, close);
  } catch (error) {
    close();
    throw error;
  }
}

function prepareStore(office, calendar, close) {
  const samples = new Map();
  function sample(scenario) {
    if (!weeks.has(scenario)) reject(404, "NOT_FOUND");
    if (!samples.has(scenario))
      samples.set(scenario, visitSample(weeks.get(scenario)));
    return samples.get(scenario);
  }
  const bookings = office.prepare("SELECT * FROM bookings WHERE scenario=?");
  const byIntent = office.prepare(
    "SELECT scenario FROM bookings WHERE intent=?",
  );
  const jobs = office.prepare("SELECT * FROM jobs WHERE scenario=?");
  const hold = office.prepare(
    `INSERT INTO bookings VALUES (${values},$intent,'PENDING',0,0)`,
  );
  // Count the authorization before crossing the calendar boundary. A crash
  // or refused insert spends the one attempt just like a missing reply.
  const authorizeCreate = office.prepare(
    `UPDATE bookings SET attempts=attempts+1
     WHERE scenario=? AND intent=? AND state='PENDING' AND attempts=0`,
  );
  const checked = office.prepare(
    "UPDATE bookings SET checks=checks+1 WHERE scenario=?",
  );
  const dispatch = office.prepare(`INSERT INTO jobs VALUES (${values})`);
  const confirm = office.prepare(
    "UPDATE bookings SET state='CONFIRMED' WHERE scenario=?",
  );
  const events = calendar.prepare(
    "SELECT * FROM calendar_events WHERE scenario=?",
  );
  const busy = calendar.prepare(
    "SELECT start,end FROM calendar_busy WHERE scenario=?",
  );
  const block = calendar.prepare("INSERT INTO calendar_busy VALUES (?,?,?)");
  const create = calendar.prepare(
    `INSERT INTO calendar_events VALUES (${values})`,
  );

  function load(scenario) {
    const { visit, crew } = sample(scenario);
    const booking = bookings.get(scenario);
    const job = jobs.get(scenario);
    if (!booking) {
      verify(!job && !events.get(scenario));
      return null;
    }
    const { intent, reference, jobId, eventId, state, attempts, checks } =
      booking;
    const expected = { ...visit, crew, scenario, reference, jobId, eventId };
    verify(
      matches(booking, expected) &&
        uuid.test(intent) &&
        ref.test(reference) &&
        uuid.test(jobId) &&
        uuid.test(eventId) &&
        jobId !== eventId &&
        attempts === 1 &&
        Number.isSafeInteger(checks) &&
        checks >= 0,
    );
    if (state === "CONFIRMED") verify(checks > 0 && matches(job, expected));
    else verify(state === "PENDING" && !job);
    return { expected, booking };
  }

  // This substitute can accept an event then lose its reply. The unknown
  // exercise also withholds the later lookup result from the office.
  function verifiedEvent(expected) {
    const { scenario } = expected;
    try {
      return transaction(calendar, "BEGIN", () => {
        const event = events.get(scenario);
        if (scenario === "unknown") return false;
        return (
          matches(event, expected) &&
          sample(scenario).available(null, busy.all(scenario))
        );
      });
    } catch {
      // An unreadable calendar cannot prove either success or absence.
      return false;
    }
  }

  function read(scenario) {
    const { visit, available } = sample(scenario);
    return transaction(office, "BEGIN", () => {
      const current = load(scenario);
      const row = current?.booking;
      const state =
        row?.state ??
        (available(null, busy.all(scenario)) ? "READY" : "UNAVAILABLE");
      const confirmed = state === "CONFIRMED";
      if (confirmed) verify(verifiedEvent(current.expected));
      return {
        scenario,
        visit: { ...visit },
        state,
        reference: row?.reference ?? null,
        held: Boolean(row),
        attempts: row?.attempts ?? 0,
        checks: row?.checks ?? 0,
        jobId: confirmed ? row.jobId : null,
        eventId: confirmed ? row.eventId : null,
      };
    });
  }

  function finalize(expected, simulateFailure) {
    dispatch.run(expected);
    // Exercise a real SQLite abort after the job insert. Rollback removes
    // both that job and the temporary trigger, leaving the prior hold intact.
    if (simulateFailure)
      office.exec(`
      CREATE TEMP TRIGGER interrupt_save BEFORE UPDATE OF state ON bookings
      BEGIN SELECT RAISE(ABORT,'Simulated final save failure'); END;`);
    confirm.run(expected.scenario);
    verify(load(expected.scenario).booking.state === "CONFIRMED");
  }

  function start(scenario, { intent, revision }) {
    const { visit, crew, available } = sample(scenario);
    const reserved = transaction(office, "BEGIN IMMEDIATE", () => {
      if (revision !== visit.revision) reject(409, "REVIEW_CHANGED");
      const current = load(scenario);
      if (current) {
        if (intent !== current.booking.intent) reject(409, "OCCUPIED");
        return null;
      }
      if (byIntent.get(intent)) reject(409, "STALE");
      // A dispatch block appeared after the initial availability review.
      if (scenario === "changed" && !busy.get(scenario))
        block.run(scenario, visit.start, visit.end);
      if (!available(null, busy.all(scenario))) return null;
      verify(scenario !== "changed");
      const expected = {
        ...visit,
        scenario,
        crew,
        reference: "BN-" + randomBytes(4).toString("hex").toUpperCase(),
        jobId: randomUUID(),
        eventId: randomUUID(),
      };
      hold.run({ ...expected, intent });
      verify(authorizeCreate.run(scenario, intent).changes === 1);
      verify(matches(load(scenario).booking, { ...expected, intent }));
      return expected;
    });
    // Only the caller that committed the initial hold can issue this write.
    // Neither a new process nor a repeated submission can take this path.
    if (!reserved) return;
    try {
      // The independent calendar commits before either failure is simulated.
      // A lost response ends the call without supplying an event to the office.
      create.run(reserved);
      if (scenario === "timeout" || scenario === "unknown") return;
      transaction(office, "BEGIN IMMEDIATE", () => {
        const current = load(scenario);
        if (
          current.booking.state === "PENDING" &&
          matches(current.booking, reserved) &&
          verifiedEvent(reserved)
        )
          finalize(reserved, scenario === "save");
      });
    } catch {
      // A failed insert or finalization proves nothing about the other
      // database. Read the durable office state below, never retry the event.
    }
  }

  function check(scenario, reference) {
    transaction(office, "BEGIN IMMEDIATE", () => {
      const current = load(scenario);
      if (current?.booking.reference !== reference) reject(409, "STALE");
      if (current.booking.state === "CONFIRMED") return;
      checked.run(scenario);
      if (verifiedEvent(current.expected)) finalize(current.expected, false);
    });
  }

  return {
    read,
    act(scenario, body) {
      sample(scenario);
      validate(body);
      if (body.action === "start") start(scenario, body);
      else check(scenario, body.reference);
      return read(scenario);
    },
    close,
  };
}
