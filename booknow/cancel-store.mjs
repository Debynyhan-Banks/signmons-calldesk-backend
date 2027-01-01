// Local exercise only. Keep the original records after cancellation. A time
// can be reused, so it is never the identity of the visit being canceled.
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { visitSample } from "./visit-sample.mjs";

const weeks = new Map([
  ["open", 6],
  ["lost", 7],
  ["busy", 8],
]);
const ref = /^BN-[0-9A-F]{8}$/;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

function validate(body) {
  const replace = body?.action === "replace";
  const keys = replace
    ? ["action", "reference", "accepted", "revision", "intent"]
    : ["action", "reference"];
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(body, key)) ||
    typeof body.reference !== "string" ||
    !ref.test(body.reference) ||
    (replace
      ? body.accepted !== true ||
        !Number.isSafeInteger(body.revision) ||
        body.revision < 1 ||
        typeof body.intent !== "string" ||
        !uuid.test(body.intent)
      : !["cancel", "check"].includes(body.action))
  )
    reject(400, "INVALID_CANCEL");
}

function verify(ok) {
  if (!ok) throw new Error("Unverified cancellation records");
}

function matches(row, expected) {
  return (
    row && Object.entries(expected).every(([key, value]) => row[key] === value)
  );
}

function transaction(db, begin, work) {
  db.exec(begin);
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

const fields = `
  scenario TEXT NOT NULL,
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
  jobId TEXT NOT NULL UNIQUE,
  eventId TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL`;
const values = `$scenario,$reference,$company,$businessName,$serviceName,
  $revision,$feeCents,$start,$end,$timeZone,$crew,$jobId,$eventId,'CONFIRMED'`;

function insert(db, scenario, { visit, crew }, intent) {
  const record = {
    ...visit,
    crew,
    scenario,
    reference: "BN-" + randomBytes(4).toString("hex").toUpperCase(),
    jobId: randomUUID(),
    eventId: randomUUID(),
  };
  db.prepare(`INSERT INTO bookings VALUES (${values},$intent,0)`).run({
    ...record,
    intent,
  });
  db.prepare(`INSERT INTO jobs VALUES (${values})`).run(record);
  db.prepare(`INSERT INTO calendar.calendar_events VALUES (${values})`).run(
    record,
  );
  return record.reference;
}

export function openCancelStore(filename = ":memory:") {
  const db = new DatabaseSync(filename);
  try {
    db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;");
    db.prepare("ATTACH ? AS calendar").run(
      filename === ":memory:" ? filename : filename + ".calendar",
    );
    const samples = new Map(
      [...weeks].map(([key, week]) => [key, visitSample(week)]),
    );
    transaction(db, "BEGIN IMMEDIATE", () => {
      // Initialize both files once, never seed a missing row on restart.
      if (
        db
          .prepare(
            "SELECT 1 FROM main.sqlite_schema UNION ALL SELECT 1 FROM calendar.sqlite_schema",
          )
          .get()
      )
        return;
      db.exec(`
        CREATE TABLE bookings (
          ${fields},
          intent TEXT UNIQUE, attempts INTEGER NOT NULL CHECK (attempts IN (0,1)),
          UNIQUE (scenario,state)
        ) STRICT;
        CREATE UNIQUE INDEX active_time ON bookings(company,crew,start) WHERE state!='CANCELLED';
        CREATE TABLE jobs (
          ${fields},
          FOREIGN KEY (reference) REFERENCES bookings(reference)
        ) STRICT;
        CREATE TABLE calendar.calendar_events (
          ${fields}, UNIQUE (company,crew,start,state)
        ) STRICT;
        CREATE TABLE calendar.calendar_busy (
          scenario TEXT PRIMARY KEY, start TEXT NOT NULL, end TEXT NOT NULL
        ) STRICT;`);
      for (const [scenario, sample] of samples)
        insert(db, scenario, sample, null);
    });
    return prepareStore(db, samples);
  } catch (error) {
    db.close();
    throw error;
  }
}

function prepareStore(db, samples) {
  const bookings = db.prepare(
    "SELECT * FROM bookings WHERE scenario=? ORDER BY intent IS NOT NULL",
  );
  const jobs = db.prepare("SELECT * FROM jobs WHERE scenario=?");
  const events = db.prepare(
    "SELECT * FROM calendar.calendar_events WHERE scenario=?",
  );
  const busy = db.prepare(
    "SELECT start,end FROM calendar.calendar_busy WHERE scenario=?",
  );
  const byIntent = db.prepare("SELECT reference FROM bookings WHERE intent=?");
  const hold = db.prepare(
    "UPDATE bookings SET state='PENDING',attempts=1 WHERE reference=? AND state='CONFIRMED' AND intent IS NULL",
  );
  const cancelEvent = db.prepare(
    "UPDATE calendar.calendar_events SET state='CANCELLED' WHERE reference=? AND eventId=? AND state='CONFIRMED'",
  );
  const cancelJob = db.prepare(
    "UPDATE jobs SET state='CANCELLED' WHERE reference=? AND state='CONFIRMED'",
  );
  const release = db.prepare(
    "UPDATE bookings SET state='CANCELLED' WHERE reference=? AND state='PENDING'",
  );

  function load(scenario, reference) {
    const { visit, crew, available } =
      samples.get(scenario) ?? reject(404, "NOT_FOUND");
    const rows = bookings.all(scenario),
      work = jobs.all(scenario),
      entries = events.all(scenario);
    const [original, replacement] = rows;
    verify(
      original?.intent === null &&
        rows.length <= 2 &&
        work.length === rows.length &&
        ["CONFIRMED", "PENDING", "CANCELLED"].includes(original.state),
    );
    if (reference && original.reference !== reference) reject(409, "STALE");
    const pending = original.state === "PENDING";
    const cancelled = original.state === "CANCELLED";
    if (replacement)
      verify(
        cancelled &&
          scenario !== "busy" &&
          replacement.state === "CONFIRMED" &&
          uuid.test(replacement.intent),
      );
    if (!pending) verify(entries.length === rows.length);
    // An incomplete lookup cannot prove cancellation. Keep both the visit and
    // its travel allowance held until a matching canceled event is visible.
    let eventState;
    for (const row of rows) {
      const { reference, jobId, eventId, state, attempts } = row;
      const expected = { ...visit, crew, scenario, reference, jobId, eventId };
      verify(
        ref.test(reference) &&
          uuid.test(jobId) &&
          uuid.test(eventId) &&
          jobId !== eventId &&
          matches(row, expected) &&
          attempts === (state === "CONFIRMED" ? 0 : 1),
      );
      const job = work.find((item) => item.reference === reference);
      verify(
        matches(job, {
          ...expected,
          state: state === "CANCELLED" ? "CANCELLED" : "CONFIRMED",
        }),
      );
      const event = entries.find((item) => item.reference === reference);
      if (!pending) verify(matches(event, { ...expected, state }));
      else if (entries.length === 1 && matches(event, expected))
        eventState = event.state;
    }

    const free =
      cancelled && !replacement && available(null, busy.all(scenario));
    verify(scenario !== "busy" || !free);
    const result = {
      scenario,
      visit: { ...visit },
      reference: original.reference,
      state: replacement ? "REPLACED" : original.state,
      available: free,
      attempts: original.attempts,
      replacement: replacement?.reference ?? null,
    };
    return { original, replacement, eventState, result };
  }

  const write = (work) => transaction(db, "BEGIN IMMEDIATE", work);
  const read = (scenario) =>
    transaction(db, "BEGIN", () => load(scenario).result);

  function cancel(scenario, reference) {
    // Commit the one attempt before touching the calendar. Only this caller
    // can send it. A lost reply, refusal or interruption cannot grant a retry.
    const target = write(() => {
      const { original } = load(scenario, reference);
      if (original.state !== "CONFIRMED") return null;
      verify(hold.run(reference).changes === 1);
      verify(load(scenario, reference).result.state === "PENDING");
      return original;
    });
    if (!target) return false;
    try {
      write(() => {
        const { original, eventState } = load(scenario, reference);
        verify(
          original.eventId === target.eventId &&
            original.jobId === target.jobId &&
            eventState === "CONFIRMED",
        );
        verify(cancelEvent.run(reference, target.eventId).changes === 1);
        // Another appointment now overlaps the last minute of travel.
        if (scenario === "busy")
          db.prepare("INSERT INTO calendar.calendar_busy VALUES (?,?,?)").run(
            scenario,
            "2027-03-02T15:59:00.000Z",
            "2027-03-02T16:00:00.000Z",
          );
      });
      return scenario !== "lost";
    } catch {
      return false;
    }
  }

  function replace(scenario, body) {
    const { reference, intent, revision } = body;
    const { result, replacement } = load(scenario, reference);
    if (revision !== result.visit.revision) reject(409, "REVIEW_CHANGED");
    if (replacement?.intent === intent) return result;
    if (!result.available) reject(409, "OCCUPIED");
    if (byIntent.get(intent)) reject(409, "STALE");
    const added = insert(db, scenario, samples.get(scenario), intent);
    const saved = load(scenario, reference);
    verify(
      saved.result.replacement === added && saved.replacement.intent === intent,
    );
    return saved.result;
  }

  return {
    read,
    act(scenario, body) {
      if (!samples.has(scenario)) reject(404, "NOT_FOUND");
      validate(body);
      const { action, reference } = body;
      if (action === "replace") return write(() => replace(scenario, body));
      if (action === "cancel" && !cancel(scenario, reference))
        return read(scenario);
      // Read back the committed event before ending the job and hold together.
      return write(() => {
        const { eventState, result } = load(scenario, reference);
        if (eventState !== "CANCELLED") return result;
        verify(cancelJob.run(reference).changes === 1);
        verify(release.run(reference).changes === 1);
        const saved = load(scenario, reference).result;
        verify(saved.state === "CANCELLED");
        return saved;
      });
    },
    close: () => db.close(),
  };
}
