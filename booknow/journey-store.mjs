// One local approval, household and appointment per file. Both views share
// one review path. A cancellation retains the original rows and identifiers.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { createVisitLedger } from "./visit-store.mjs";
import { prepareReschedule } from "./reschedule-store.mjs";
import { prepareExternal } from "./external-store.mjs";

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
  [
    "move",
    [
      "BOOKED",
      "revision",
      "accepted",
      "code",
      "reference",
      "start",
      "officeVersion",
      "calendarVersion",
    ],
  ],
  ["cancel", ["CANCELLED", "reference"]],
  ["editEvent", ["REVIEW", "reference"]],
  ["deleteEvent", ["REVIEW", "reference"]],
]);

function reject(status = 400, code = "INVALID_JOURNEY") {
  throw Object.assign(new Error(code), { status, code });
}

function ensure(ok) {
  if (!ok) throw new Error("Unverified journey");
}

function validate(view, body, path, moves, provider) {
  const { action, version } = body ?? {};
  const [target, ...extra] = actions.get(action) ?? [];
  const keys = ["action", "version", ...extra];
  if (
    !target ||
    (target === "REVIEW" ? !provider : !path.includes(target)) ||
    (view === "office") !== (action === "approve" || target === "REVIEW") ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(body, key)) ||
    typeof version !== "string" ||
    !uuid.test(version) ||
    (extra.includes("revision") &&
      (!Number.isSafeInteger(body.revision) || body.revision < 1)) ||
    (extra.includes("code") &&
      (typeof body.code !== "string" || !/^[0-9]{6}$/.test(body.code))) ||
    (action === "approve" &&
      (typeof body.requestId !== "string" || !request.test(body.requestId))) ||
    (extra.includes("accepted") && body.accepted !== true) ||
    (action === "move" &&
      (!moves ||
        typeof body.start !== "string" ||
        typeof body.officeVersion !== "string" ||
        !uuid.test(body.officeVersion) ||
        typeof body.calendarVersion !== "string" ||
        !uuid.test(body.calendarVersion))) ||
    (extra.includes("reference") &&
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
  const external = fixture.external === true;
  ensure(
    (!external ||
      (fixture.reschedule &&
        comparisonCompany === "cedar-air" &&
        rule === "A")) &&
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
  const snapshot = (requestId, officeVersion, calendarVersion, moved) =>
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
      alternative: fixture.reschedule?.visit,
      external: external || undefined,
      moved,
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
          names.includes("external_events") === external &&
          names.includes("visit_reminders") === Boolean(fixture.reschedule) &&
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
    const moves =
      fixture.reschedule &&
      prepareReschedule(db, fixture, tables, !names.length);
    const provider = external && prepareExternal(db, !names.length);
    const store = prepare(db, ledger, fixture, snapshot, moves, provider);
    db.exec("COMMIT");
    return store;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
    throw error;
  }
}

function prepare(db, ledger, fixture, snapshot, moves, provider) {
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
    const { officeVersion, calendarVersion, moved } = JSON.parse(row.snapshot);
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
        (moved === undefined || (moves && reference && moved)) &&
        row.snapshot ===
          snapshot(requestId, officeVersion, calendarVersion, moved),
    );
    const history = JSON.parse(row.history);
    ensure(Array.isArray(history) && history.length === path.indexOf(state));
    const versions = [...history, version];
    if (moved) versions.push(moved.version);
    ensure(
      versions.every((id) => typeof id === "string" && uuid.test(id)) &&
        new Set(versions).size === versions.length,
    );
    const requested =
      rule === "C" && history.length >= path.indexOf("REQUESTED");
    ensure(requested ? request.test(requestId) : requestId === null);
    const records = moved ? moves.read() : ledger.read();
    // Compare the immutable routing decision to this event, its receipt and
    // the office's saved version. A later selection cannot move an old visit.
    let calendar;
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
        calendar = saved;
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
    const external = provider ? provider.compare(row, records, calendar) : null;
    const held = external !== null && external.status !== "MATCHED";
    const reminder = moves?.verify(row, moved, calendar, control, held);
    return {
      state,
      version,
      history,
      requestId,
      reference,
      records,
      officeVersion,
      calendarVersion,
      calendar,
      moved,
      reminder,
      external,
      held,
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
  function available(moved) {
    try {
      return (moved ? fixture.reschedule : ledger).available(null) === true;
    } catch {
      return false;
    }
  }

  // This models an outside edit to the original calendar. It must not use
  // the currently selected destination or rewrite any local appointment.
  function simulate(current, body, control) {
    const editing = body.action === "editEvent";
    if (
      current.state !== "BOOKED" ||
      body.version !== current.version ||
      body.reference !== current.reference ||
      current.external.status === "DELETED" ||
      (editing && current.held)
    )
      reject(409, "STALE");
    const version = randomUUID();
    provider.simulate(current, version, editing);
    if (!current.held) moves.stop(current.records.booking);
    ensure(
      db.prepare("UPDATE journey SET version=? WHERE id=1").run(version)
        .changes === 1,
    );
    const saved = load(control);
    ensure(
      saved.external?.status === (editing ? "EDITED" : "DELETED") &&
        isDeepStrictEqual(saved, {
          ...current,
          version,
          held: true,
          reminder: null,
          external: saved.external,
        }),
    );
    return saved;
  }

  function apply(current, body, target, active, control) {
    if (target === "REVIEW") return simulate(current, body, control);
    if (current.held) reject(409, "CALENDAR_REVIEW");
    const { state, history, version } = current;
    const { action } = body;
    const next = path.indexOf(target);
    if ("revision" in body && body.revision !== visit.revision)
      reject(409, "REVIEW_CHANGED");
    if (
      ("reference" in body && body.reference !== current.reference) ||
      (action === "approve" && body.requestId !== current.requestId)
    )
      reject(409, "STALE");
    // Exact retries can only read the current outcome. In particular, a
    // late confirmation cannot revive an already canceled booking.
    const moving = action === "move";
    if (moving) {
      if (body.code !== "246810") reject(409, "INVALID_CODE");
      if (body.start !== fixture.reschedule.visit.start) reject(409, "STALE");
      if (current.moved) {
        const prior = current.moved;
        if (
          prior.version !== body.version ||
          prior.officeVersion !== body.officeVersion ||
          prior.calendarVersion !== body.calendarVersion
        )
          reject(409, "STALE");
        return current;
      }
    } else if (action !== "verify" && history[next - 1] === body.version)
      return current;
    if (
      action === "confirm" &&
      !current.records &&
      (control.paused || control.disconnected)
    )
      reject(409, "PAUSED");
    if (
      version !== body.version ||
      (moving ? state !== "BOOKED" : next !== history.length + 1)
    )
      reject(409, "STALE");
    if (!active && action !== "cancel") reject(409, "REVIEW_CHANGED");
    let { requestId, records, moved } = current;
    const fresh = randomUUID();
    if (action === "verify" && body.code !== "246810")
      reject(409, "INVALID_CODE");
    if (action === "request")
      requestId = "RQ-" + randomBytes(4).toString("hex").toUpperCase();
    if (action === "confirm") {
      if (fixture.calendar && !control.destination) reject(409, "UNAVAILABLE");
      if (!available()) reject(409, "UNAVAILABLE");
      ledger.book(version, visit.revision);
      records = ledger.read();
      moves?.schedule(records.booking);
      if (assign)
        ensure(
          assign.run({ eventId: records.event.eventId, ...control.destination })
            .changes === 1,
        );
      if (provider) provider.create(records.event, control.destination, fresh);
    }
    if (moving) {
      if (control.paused || control.disconnected) reject(409, "PAUSED");
      if (
        body.officeVersion !== control.version ||
        body.calendarVersion !== control.destination?.version
      )
        reject(409, "STALE");
      if (!moves.canMove(current, control)) reject(409, "UNAVAILABLE");
      moves.replace(records.booking);
      if (provider) provider.replace(current, fresh, fixture.reschedule.visit);
      moved = {
        version,
        officeVersion: body.officeVersion,
        calendarVersion: body.calendarVersion,
      };
    }
    if (action === "cancel") {
      ensure(state === "BOOKED");
      moves?.stop(records.booking);
      if (provider) provider.replace(current, fresh, null);
      for (const cancel of cancellations)
        ensure(cancel.run(current.reference).changes === 1);
    }
    // A move stays BOOKED. Keep the original confirm intent and
    // record its consumed move version separately for exact replay.
    const nextHistory = JSON.stringify(
      moving ? history : [...history, version],
    );
    const officeVersion = target === review ? control.version : undefined;
    const calendarVersion =
      fixture.calendar && target === review
        ? (control.destination?.version ?? null)
        : current.calendarVersion;
    ensure(
      save.run(
        target,
        fresh,
        nextHistory,
        requestId,
        snapshot(requestId, officeVersion, calendarVersion, moved),
        records?.booking.reference ?? null,
        records?.job.jobId ?? null,
        records?.event.eventId ?? null,
      ).changes === 1,
    );
    const saved = load(control);
    ensure(
      saved.state === target &&
        !saved.held &&
        saved.version === fresh &&
        JSON.stringify(saved.history) === nextHistory &&
        JSON.stringify(saved.moved) === JSON.stringify(moved) &&
        saved.reference === (records?.booking.reference ?? null) &&
        saved.records?.job.jobId === records?.job.jobId &&
        saved.records?.event.eventId === records?.event.eventId &&
        saved.officeVersion === officeVersion &&
        saved.calendarVersion === calendarVersion &&
        saved.requestId === requestId,
    );
    return saved;
  }

  function present(view, row, current, control) {
    const { paused } = control;
    const { version, state, reference, requestId, records } = row;
    const officeRecords =
      view === "office" && records
        ? {
            booking: { ...records.booking, state },
            job: { ...records.job, state },
            event: { ...records.event, state },
          }
        : null;
    if (row.held) {
      const pending = { state: "REVIEW", version, reference };
      if (view === "office")
        return {
          ...pending,
          calendarName: row.calendar.name,
          records: officeRecords,
          external: row.external,
        };
      return pending;
    }
    const result = {
      version,
      rule,
      visit: { ...(row.moved ? fixture.reschedule.visit : visit) },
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
        available(row.moved),
      current,
    };
    if (moves) result.move = moves.view(row, current, control);
    // Keep the reason and the account private. The manual office switch
    // and a connection outage can independently stop new confirmations.
    if (control.disconnected !== undefined)
      result.bookingSuspended = control.disconnected;
    if (view === "office" && fixture.calendar)
      result.calendarName =
        row.calendar?.name ?? control.destination?.name ?? null;
    if (view === "office") {
      result.records = officeRecords;
      if (provider) result.external = row.external;
    }
    return result;
  }

  function transact(view, body, control) {
    if (view !== "office" && view !== "homeowner") reject();
    const target =
      body === undefined ? null : validate(view, body, path, moves, provider);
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
