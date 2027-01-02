// Synthetic provider view. A removed event has a tombstone, so a lost
// database row can never be mistaken for evidence of a calendar deletion.
import { isDeepStrictEqual } from "node:util";

function ensure(ok) {
  if (!ok) throw new Error("Unverified external event");
}

const later = (iso) => new Date(Date.parse(iso) + 3600000).toISOString();

function identity(event, calendar) {
  const { eventId, jobId, reference } = event;
  const { company, crew, calendarId, connectionId, ownerId, version } =
    calendar;
  return {
    eventId,
    jobId,
    reference,
    company,
    crew,
    calendarId,
    connectionId,
    ownerId,
    calendarVersion: version,
  };
}

export function prepareExternal(db, fresh) {
  if (fresh)
    db.exec(`CREATE TABLE external_events (
    eventId TEXT PRIMARY KEY REFERENCES calendar_destination(eventId),
    jobId TEXT NOT NULL REFERENCES jobs(jobId),
    reference TEXT NOT NULL REFERENCES bookings(reference),
    company TEXT NOT NULL, crew TEXT NOT NULL,
    calendarId TEXT NOT NULL, connectionId TEXT NOT NULL, ownerId TEXT NOT NULL,
    calendarVersion TEXT NOT NULL, version TEXT NOT NULL,
    start TEXT, end TEXT,
    deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
    CHECK ((deleted=1 AND start IS NULL AND end IS NULL) OR
           (deleted=0 AND start IS NOT NULL AND end IS NOT NULL))
  ) STRICT`);
  const read = db.prepare("SELECT * FROM external_events LIMIT 2");
  const insert = db.prepare(`INSERT INTO external_events VALUES (
    $eventId, $jobId, $reference, $company, $crew, $calendarId,
    $connectionId, $ownerId, $calendarVersion, $version, $start, $end, 0)`);
  const update =
    db.prepare(`UPDATE external_events SET start=?,end=?,deleted=?,version=?
    WHERE eventId=? AND version=? AND deleted=0`);

  function create(event, calendar, version) {
    const { start, end } = event;
    ensure(
      db.isTransaction &&
        insert.run({ ...identity(event, calendar), start, end, version })
          .changes === 1,
    );
  }

  function replace(row, version, slot) {
    ensure(
      db.isTransaction &&
        update.run(
          slot?.start ?? null,
          slot?.end ?? null,
          Number(slot === null),
          version,
          row.records.event.eventId,
          row.version,
        ).changes === 1,
    );
  }

  // Compare the observed time with the saved job and original calendar.
  // Only the two deliberate fixture changes may produce review details.
  function compare(row, records, calendar) {
    const rows = read.all();
    ensure(rows.length === Number(Boolean(records)));
    if (!records) return null;
    const [{ start, end, deleted, version, ...saved }] = rows;
    ensure(
      version === row.version &&
        isDeepStrictEqual(saved, identity(records.event, calendar)),
    );
    if (deleted === 1) {
      ensure(start === null && end === null);
      return row.state === "CANCELLED"
        ? null
        : { status: "DELETED", start, end };
    }
    ensure(deleted === 0 && row.state === "BOOKED");
    const job = records.job;
    if (start === job.start && end === job.end)
      return { status: "MATCHED", start, end };
    ensure(start === later(job.start) && end === later(job.end));
    return { status: "EDITED", start, end };
  }

  function simulate(row, version, editing) {
    const { start, end } = row.records.job;
    replace(
      row,
      version,
      editing ? { start: later(start), end: later(end) } : null,
    );
  }

  return { create, replace, compare, simulate };
}
