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
  const { rule, serviceId, visit, crew, color, exclusions } = fixture;
  ensure(
    (rule === "A" || rule === "C") &&
      visit.company === "cedar-air" &&
      crew === "crew-1",
  );
  // Approval and household agreement must refer to the same saved request.
  const snapshot = (requestId) =>
    JSON.stringify({
      rule,
      serviceId,
      visit,
      crew,
      color,
      exclusions,
      requestId,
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
      ensure(["journey", ...tables].every((name) => names.includes(name)));
    const ledger = createVisitLedger(db, fixture);
    if (!names.length) {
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
  const path = [
    "READY",
    "VERIFIED",
    ...(rule === "C" ? ["REQUESTED", "APPROVED"] : []),
    "BOOKED",
    "CANCELLED",
  ];
  const get = db.prepare("SELECT * FROM journey WHERE id=1");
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

  function load() {
    const row = get.get();
    ensure(
      row &&
        row.serviceId === serviceId &&
        row.revision === visit.revision &&
        row.snapshot === snapshot(row.requestId),
    );
    const history = JSON.parse(row.history);
    const { version, state, requestId, reference, jobId, eventId } = row;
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
    return { state, version, history, requestId, reference, records };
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

  function apply(current, body, target, active) {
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
    if (version !== body.version || next !== history.length + 1)
      reject(409, "STALE");
    if (!active && action !== "cancel") reject(409, "REVIEW_CHANGED");
    let { requestId, records } = current;
    if (action === "verify" && body.code !== "246810")
      reject(409, "INVALID_CODE");
    if (action === "request")
      requestId = "RQ-" + randomBytes(4).toString("hex").toUpperCase();
    if (action === "confirm") {
      if (!available()) reject(409, "UNAVAILABLE");
      ledger.book(version, visit.revision);
      records = ledger.read();
    }
    if (action === "cancel") {
      ensure(state === "BOOKED");
      for (const cancel of cancellations)
        ensure(cancel.run(current.reference).changes === 1);
    }
    const fresh = randomUUID();
    ensure(
      save.run(
        target,
        fresh,
        JSON.stringify([...history, version]),
        requestId,
        snapshot(requestId),
        records?.booking.reference ?? null,
        records?.job.jobId ?? null,
        records?.event.eventId ?? null,
      ).changes === 1,
    );
    const saved = load();
    ensure(
      saved.state === target &&
        saved.version === fresh &&
        saved.requestId === requestId,
    );
    return saved;
  }

  function present(view, row, current) {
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
      available: current && state !== "BOOKED" && available(),
      current,
    };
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

  function transact(view, body) {
    if (view !== "office" && view !== "homeowner") reject();
    const target = body === undefined ? null : validate(view, body, path);
    db.exec(target ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const row = load();
      const current = isCurrent() === true;
      const result = present(
        view,
        target ? apply(row, body, target, current) : row,
        current,
      );
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    read: (view) => transact(view),
    act: (view, body) => transact(view, body ?? null),
    close: () => db.close(),
  };
}
