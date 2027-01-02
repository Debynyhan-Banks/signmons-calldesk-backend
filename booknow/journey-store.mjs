// One local approval, household and crew day per file. Both views share
// one review path. A cancellation retains the original rows and identifiers.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createVisitLedger } from "./visit-store.mjs";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const request = /^RQ-[0-9A-F]{8}$/;
const reference = /^BN-[0-9A-F]{8}$/;
const tables = ["bookings", "jobs", "calendar_events"];
const actions = new Map([
  ["verify", ["VERIFIED", "code"]],
  ["request", ["REQUESTED", "revision"]],
  ["approve", ["APPROVED", "requestId"]],
  ["confirm", ["BOOKED", "revision", "accepted"]],
  ["cancel", ["CANCELLED", "reference"]],
]);

function reject(status = 400, code = "INVALID_JOURNEY") {
  throw Object.assign(new Error(code), { status, code });
}

function ensure(ok) {
  if (!ok) throw new Error("Unverified journey");
}

function validate(view, body, path) {
  const { action, version } = body ?? {};
  const [target, ...extra] = actions.get(action) ?? [];
  const keys = ["action", "version", ...extra];
  if (
    !target ||
    !path.includes(target) ||
    (view === "office") !== (action === "approve") ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(body, key)) ||
    typeof version !== "string" ||
    !uuid.test(version) ||
    (extra.includes("revision") &&
      (!Number.isSafeInteger(body.revision) || body.revision < 1)) ||
    (action === "verify" &&
      (typeof body.code !== "string" || !/^[0-9]{6}$/.test(body.code))) ||
    (action === "approve" &&
      (typeof body.requestId !== "string" || !request.test(body.requestId))) ||
    (action === "confirm" && body.accepted !== true) ||
    (action === "cancel" &&
      (typeof body.reference !== "string" || !reference.test(body.reference)))
  )
    reject();
  return target;
}

// A later approval must not rewrite the service on an earlier receipt.
// Read only the lookup key here. The store verifies the full snapshot.
export function journeyApproval(filename) {
  if (!filename || filename === ":memory:" || !existsSync(filename))
    return null;
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=3000");
    const row = db
      .prepare("SELECT serviceId, revision FROM journey WHERE id=1")
      .get();
    ensure(row);
    return { ...row };
  } finally {
    db.close();
  }
}

export function openJourneyStore(filename = ":memory:", fixture) {
  const { rule, serviceId, visit, crew, color, exclusions, comparisonCompany } =
    fixture;
  ensure(
    (rule === "A" || rule === "C") &&
      (comparisonCompany === undefined
        ? visit.company === "cedar-air"
        : fixture.calendar &&
          serviceId === "primary" &&
          visit.company === comparisonCompany &&
          ((comparisonCompany === "cedar-air" && rule === "A") ||
            (comparisonCompany === "maple-air" && rule === "C"))) &&
      crew === "crew-1",
  );
  // Approval and household agreement must refer to the same saved request.
  const snapshot = (requestId, officeVersion, calendarVersion) =>
    JSON.stringify({
      rule,
      serviceId,
      comparisonCompany,
      visit,
      crew,
      color,
      exclusions,
      requestId,
      officeVersion,
      calendarVersion,
    });
  const db = new DatabaseSync(filename);
  try {
    db.exec(
      "PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE",
    );
    const names = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
      .all()
      .map((row) => row.name);
    if (names.length)
      ensure(
        ["journey", ...tables].every((name) => names.includes(name)) &&
          names.includes("calendar_destination") === Boolean(fixture.calendar),
      );
    const ledger = createVisitLedger(db, fixture);
    if (!names.length) {
      if (fixture.calendar)
        db.exec(`CREATE TABLE calendar_destination (
          eventId TEXT PRIMARY KEY REFERENCES calendar_events(eventId),
          company TEXT NOT NULL, crew TEXT NOT NULL,
          connectionId TEXT NOT NULL, ownerId TEXT NOT NULL,
          calendarId TEXT NOT NULL, version TEXT NOT NULL, name TEXT NOT NULL
        ) STRICT`);
      for (const table of tables)
        db.exec(
          "ALTER TABLE " +
            table +
            " ADD COLUMN state TEXT NOT NULL DEFAULT 'BOOKED' CHECK(state IN ('BOOKED','CANCELLED'))",
        );
      db.exec(`CREATE TABLE journey (
        id INTEGER PRIMARY KEY CHECK(id=1),
        serviceId TEXT NOT NULL,
        revision INTEGER NOT NULL,
        snapshot TEXT NOT NULL,
        state TEXT NOT NULL,
        version TEXT NOT NULL,
        history TEXT NOT NULL,
        requestId TEXT,
        reference TEXT REFERENCES bookings(reference),
        jobId TEXT REFERENCES jobs(jobId),
        eventId TEXT REFERENCES calendar_events(eventId)
      ) STRICT`);
      db.prepare(
        "INSERT INTO journey (id,serviceId,revision,snapshot,state,version,history) VALUES (1,?,?,?,'READY',?,'[]')",
      ).run(serviceId, visit.revision, snapshot(null), randomUUID());
    }
    const store = prepare(db, ledger, fixture, snapshot);
    db.exec("COMMIT");
    return store;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
    throw error;
  }
}

function prepare(db, ledger, fixture, snapshot) {
  const { visit, rule, serviceId, color, exclusions, isCurrent } = fixture;
  const review = rule === "A" ? "VERIFIED" : "APPROVED";
  const path = [
    "READY",
    "VERIFIED",
    ...(rule === "C" ? ["REQUESTED", "APPROVED"] : []),
    "BOOKED",
    "CANCELLED",
  ];
  const get = db.prepare("SELECT * FROM journey WHERE id=1");
  const destination =
    fixture.calendar &&
    db.prepare("SELECT * FROM calendar_destination LIMIT 2");
  const assign =
    fixture.calendar &&
    db.prepare(`INSERT INTO calendar_destination
    (eventId, company, crew, connectionId, ownerId, calendarId, version, name)
    VALUES ($eventId,$company,$crew,$connectionId,$ownerId,$calendarId,$version,$name)`);
  const refresh = db.prepare(
    "UPDATE journey SET version=?,snapshot=? WHERE id=1",
  );
  const save = db.prepare(
    `UPDATE journey SET state=?,version=?,history=?,requestId=?,snapshot=?,reference=?,jobId=?,eventId=? WHERE id=1`,
  );
  const states = tables.map((table) =>
    db.prepare("SELECT state FROM " + table),
  );
  const cancellations = tables.map((table) =>
    db.prepare(
      "UPDATE " +
        table +
        " SET state='CANCELLED' WHERE reference=? AND state='BOOKED'",
    ),
  );

  function load(control) {
    const row = get.get();
    ensure(row);
    const { version, state, requestId, reference, jobId, eventId } = row;
    const { officeVersion, calendarVersion } = JSON.parse(row.snapshot);
    ensure(
      row.serviceId === serviceId &&
        row.revision === visit.revision &&
        (officeVersion === undefined ||
          (state === review &&
            typeof officeVersion === "string" &&
            uuid.test(officeVersion))) &&
        (calendarVersion === undefined ||
          (fixture.calendar &&
            (state === review || reference) &&
            (calendarVersion === null ||
              (typeof calendarVersion === "string" &&
                uuid.test(calendarVersion))))) &&
        row.snapshot === snapshot(requestId, officeVersion, calendarVersion),
    );
    const history = JSON.parse(row.history);
    ensure(
      Array.isArray(history) &&
        history.length === path.indexOf(state) &&
        [...history, version].every(
          (id) => typeof id === "string" && uuid.test(id),
        ) &&
        new Set([...history, version]).size === history.length + 1,
    );
    const requested =
      rule === "C" && history.length >= path.indexOf("REQUESTED");
    ensure(requested ? request.test(requestId) : requestId === null);
    const records = ledger.read();
    // Compare the immutable routing decision to this event, its receipt and
    // the office's saved version. A later selection cannot move an old visit.
    let calendarName;
    if (destination) {
      const rows = destination.all();
      ensure(rows.length === Number(Boolean(records)));
      if (records) {
        const { eventId: routed, ...saved } = rows[0];
        ensure(
          routed === eventId &&
            saved.company === visit.company &&
            saved.version === calendarVersion &&
            control.verify(saved) === true,
        );
        calendarName = saved.name;
      }
    }
    if (state === "BOOKED" || state === "CANCELLED") {
      ensure(
        records &&
          records.intent === history[path.indexOf("BOOKED") - 1] &&
          records.booking.reference === reference &&
          records.job.jobId === jobId &&
          records.event.eventId === eventId &&
          states.every((query) => query.get()?.state === state),
      );
    } else
      ensure(
        !records && reference === null && jobId === null && eventId === null,
      );
    return {
      state,
      version,
      history,
      requestId,
      reference,
      records,
      officeVersion,
      calendarVersion,
      calendarName,
    };
  }

  // Bind only the final agreement to the office decision. A pause and
  // resume between visits, or a legacy review with no binding, requires
  // fresh agreement without repeating verification or office approval.
  function loadReview(control) {
    const row = load(control);
    const officeVersion = control.version;
    const calendarVersion = fixture.calendar
      ? (control.destination?.version ?? null)
      : undefined;
    if (
      row.state !== review ||
      (row.officeVersion === officeVersion &&
        row.calendarVersion === calendarVersion)
    )
      return row;
    const version = randomUUID();
    ensure(
      refresh.run(
        version,
        snapshot(row.requestId, officeVersion, calendarVersion),
      ).changes === 1,
    );
    const saved = load(control);
    ensure(
      saved.version === version &&
        saved.officeVersion === officeVersion &&
        saved.calendarVersion === calendarVersion,
    );
    return saved;
  }

  // Only the currently approved service may create work. An unverified
  // opening never qualifies, including after release of a canceled visit.
  function available() {
    try {
      return ledger.available(null) === true;
    } catch {
      return false;
    }
  }

  function apply(current, body, target, active, control) {
    const { state, history, version } = current;
    const { action } = body;
    const next = path.indexOf(target);
    if ("revision" in body && body.revision !== visit.revision)
      reject(409, "REVIEW_CHANGED");
    if (
      (action === "cancel" && body.reference !== current.reference) ||
      (action === "approve" && body.requestId !== current.requestId)
    )
      reject(409, "STALE");
    // Exact retries can only read the current outcome. In particular, a
    // late confirmation cannot revive an already canceled booking.
    if (action !== "verify" && history[next - 1] === body.version)
      return current;
    if (
      action === "confirm" &&
      !current.records &&
      (control.paused || control.disconnected)
    )
      reject(409, "PAUSED");
    if (version !== body.version || next !== history.length + 1)
      reject(409, "STALE");
    if (!active && action !== "cancel") reject(409, "REVIEW_CHANGED");
    let { requestId, records } = current;
    if (action === "verify" && body.code !== "246810")
      reject(409, "INVALID_CODE");
    if (action === "request")
      requestId = "RQ-" + randomBytes(4).toString("hex").toUpperCase();
    if (action === "confirm") {
      if (fixture.calendar && !control.destination) reject(409, "UNAVAILABLE");
      if (!available()) reject(409, "UNAVAILABLE");
      ledger.book(version, visit.revision);
      records = ledger.read();
      if (assign)
        ensure(
          assign.run({ eventId: records.event.eventId, ...control.destination })
            .changes === 1,
        );
    }
    if (action === "cancel") {
      ensure(state === "BOOKED");
      for (const cancel of cancellations)
        ensure(cancel.run(current.reference).changes === 1);
    }
    const fresh = randomUUID();
    const officeVersion = target === review ? control.version : undefined;
    const calendarVersion =
      fixture.calendar && target === review
        ? (control.destination?.version ?? null)
        : current.calendarVersion;
    ensure(
      save.run(
        target,
        fresh,
        JSON.stringify([...history, version]),
        requestId,
        snapshot(requestId, officeVersion, calendarVersion),
        records?.booking.reference ?? null,
        records?.job.jobId ?? null,
        records?.event.eventId ?? null,
      ).changes === 1,
    );
    const saved = load(control);
    ensure(
      saved.state === target &&
        saved.version === fresh &&
        saved.officeVersion === officeVersion &&
        saved.calendarVersion === calendarVersion &&
        saved.requestId === requestId,
    );
    return saved;
  }

  function present(view, row, current, control) {
    const { paused } = control;
    const { version, state, reference, requestId, records } = row;
    const result = {
      version,
      rule,
      visit: { ...visit },
      color,
      exclusions,
      state,
      reference,
      requestId,
      paused,
      available:
        !paused &&
        current &&
        (!fixture.calendar || Boolean(control.destination)) &&
        state !== "BOOKED" &&
        available(),
      current,
    };
    // Keep the reason and the account private. The manual office switch
    // and a connection outage can independently stop new confirmations.
    if (control.disconnected !== undefined)
      result.bookingSuspended = control.disconnected;
    if (view === "office" && fixture.calendar)
      result.calendarName =
        row.calendarName ?? control.destination?.name ?? null;
    if (view === "office")
      result.records = records
        ? {
            booking: { ...records.booking, state },
            job: { ...records.job, state },
            event: { ...records.event, state },
          }
        : null;
    return result;
  }

  function transact(view, body, control) {
    if (view !== "office" && view !== "homeowner") reject();
    const target = body === undefined ? null : validate(view, body, path);
    // The caller holds the office writer lock until this transaction ends.
    ensure(
      typeof control?.paused === "boolean" &&
        typeof control.version === "string" &&
        uuid.test(control.version),
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      if (control.disconnected !== undefined)
        ensure(
          fixture.calendar &&
            typeof control.disconnected === "boolean" &&
            (!control.disconnected || control.destination === null),
        );
      if (fixture.calendar && control.destination !== null)
        ensure(
          control.destination?.company === visit.company &&
            control.verify(control.destination) === true,
        );
      const row = loadReview(control);
      const current = isCurrent() === true;
      const result = present(
        view,
        target ? apply(row, body, target, current, control) : row,
        current,
        control,
      );
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    read: (view, control) => transact(view, undefined, control),
    act: (view, body, control) => transact(view, body ?? null, control),
    close: () => db.close(),
  };
}
