// One isolated Cedar appointment. The calendar substitute participates in
// this local transaction. An external calendar would not share that guarantee.
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { visitSample } from "./visit-sample.mjs";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

function validateIntent(intent) {
  if (typeof intent !== "string" || !uuid.test(intent))
    reject(400, "INVALID_VISIT");
}

function requireMatch(condition) {
  if (!condition) throw new Error("Unverified sample visit");
}

// Persist a separate snapshot in each record so divergence is detectable.
// The office IDs link the booking to its own job and calendar entry.
const fields = `
  reference TEXT PRIMARY KEY,
  company TEXT NOT NULL,
  businessName TEXT NOT NULL,
  serviceName TEXT NOT NULL,
  revision INTEGER NOT NULL,
  feeCents INTEGER NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  timeZone TEXT NOT NULL,
  crew TEXT NOT NULL,
  jobId TEXT NOT NULL UNIQUE`;
const values = `$reference,$company,$businessName,$serviceName,$revision,
  $feeCents,$start,$end,$timeZone,$crew,$jobId`;
const columns = values.replaceAll("$", "");

// The caller owns the transaction. This lets a verified contact choice and
// the matching appointment, job and calendar entry commit or roll back together.
export function createVisitLedger(db, sample) {
  db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS bookings (
        ${fields},
        intent TEXT NOT NULL UNIQUE,
        eventId TEXT NOT NULL UNIQUE,
        UNIQUE (company, crew, start)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS jobs (
        ${fields},
        FOREIGN KEY (reference) REFERENCES bookings(reference)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS calendar_events (
        ${fields},
        eventId TEXT NOT NULL UNIQUE,
        FOREIGN KEY (reference) REFERENCES bookings(reference),
        FOREIGN KEY (jobId) REFERENCES jobs(jobId)
      ) STRICT;
    `);
  // The journey uses the saved service approval from its own setup editor.
  const {
    visit,
    crew: calendarOwner,
    available,
  } = typeof sample === "object" ? sample : visitSample(sample);
  const { revision } = visit;

  const bookings = db.prepare("SELECT * FROM bookings LIMIT 2");
  const jobs = db.prepare("SELECT * FROM jobs LIMIT 2");
  const events = db.prepare("SELECT * FROM calendar_events LIMIT 2");
  const bookRow = db.prepare(
    `INSERT INTO bookings (${columns},intent,eventId) VALUES (${values},$intent,$eventId)`,
  );
  const dispatch = db.prepare(
    `INSERT INTO jobs (${columns}) VALUES (${values})`,
  );
  const schedule = db.prepare(
    `INSERT INTO calendar_events (${columns},eventId) VALUES (${values},$eventId)`,
  );

  // Copy the values from their own verified rows. Keep internal identifiers
  // out of the homeowner receipt.
  const publicFields = [...Object.keys(visit), "reference"];
  function receipt(row) {
    return Object.fromEntries(publicFields.map((key) => [key, row[key]]));
  }

  function read() {
    // This fixture has only one possible visit. An inner join alone could
    // silently treat a missing row as an unclaimed opening.
    const groups = [bookings.all(), jobs.all(), events.all()];
    if (groups.every((rows) => !rows.length)) return null;
    requireMatch(groups.every((rows) => rows.length === 1));
    const [[booking], [job], [event]] = groups;
    const { intent, reference, jobId, eventId } = booking;
    requireMatch(
      uuid.test(intent) &&
        /^BN-[0-9A-F]{8}$/.test(reference) &&
        uuid.test(jobId) &&
        uuid.test(eventId) &&
        jobId !== eventId &&
        event.eventId === eventId,
    );
    const snapshot = { ...visit, reference, crew: calendarOwner, jobId };
    for (const row of [booking, job, event])
      for (const [field, value] of Object.entries(snapshot))
        requireMatch(row[field] === value);

    return {
      intent,
      booking: receipt(booking),
      job: { ...receipt(job), jobId: job.jobId },
      event: { ...receipt(event), jobId: event.jobId, eventId: event.eventId },
    };
  }

  function book(intent, reviewedRevision) {
    validateIntent(intent);
    if (!Number.isSafeInteger(reviewedRevision) || reviewedRevision < 1)
      reject(400, "INVALID_VISIT");
    requireMatch(db.isTransaction);
    const prior = read();
    if (reviewedRevision !== revision) reject(409, "REVIEW_CHANGED");
    if (prior?.intent === intent) return prior.booking;
    if (!available(prior)) reject(409, "OCCUPIED");
    const reference = "BN-" + randomBytes(4).toString("hex").toUpperCase();
    const jobId = randomUUID(),
      eventId = randomUUID();
    const row = { ...visit, reference, crew: calendarOwner, jobId };
    bookRow.run({ ...row, intent, eventId });
    dispatch.run(row);
    schedule.run({ ...row, eventId });
    const saved = read();
    requireMatch(
      saved?.intent === intent &&
        saved.booking.reference === reference &&
        saved.job.jobId === jobId &&
        saved.event.eventId === eventId,
    );
    return saved.booking;
  }

  return { visit, available, read, book };
}

export function openVisitStore(filename = ":memory:") {
  const db = new DatabaseSync(filename);
  try {
    const ledger = createVisitLedger(db, 1);
    return prepareStore(db, ledger);
  } catch (error) {
    db.close();
    throw error;
  }
}

function prepareStore(db, { visit, available, read, book }) {
  // The writer lock precedes the availability check. Readers also need a
  // single snapshot across the three independent queries.
  function transaction(begin, action) {
    db.exec(begin);
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    review: () =>
      transaction("BEGIN", () => ({
        visit: { ...visit },
        available: available(read()),
      })),
    confirm: (intent, revision) =>
      transaction("BEGIN IMMEDIATE", () => book(intent, revision)),
    status(intent) {
      validateIntent(intent);
      return transaction("BEGIN", () => {
        const records = read();
        return records?.intent === intent ? records.booking : null;
      });
    },
    office: () =>
      transaction("BEGIN", () => {
        const records = read();
        if (!records) return null;
        const { booking, job, event } = records;
        return { booking, job, event };
      }),
    close: () => db.close(),
  };
}
