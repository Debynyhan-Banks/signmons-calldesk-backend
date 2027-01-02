// A single private synthetic lifecycle in an internally owned memory DB.
// The shared visit ledger supplies every booking, synthetic job and mirror;
// companion state records explicit operator acceptance/cancellation proofs.
// No live calendar, credential, provider, public route or persisted store.
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual, types } from "node:util";
import { createVisitLedger } from "./visit-store.mjs";
import { projectEternityOpenings } from "./eternity-scheduling.mjs";

const slot = Object.freeze({
  start: "2027-01-05T14:30:00.000Z",
  end: "2027-01-05T15:30:00.000Z",
});
const date = "2027-01-05";
const zone = "America/New_York";
const revision = 2;
const fixture = Object.freeze({
  visit: Object.freeze({
    company: "eternity",
    businessName: "Fictional Eternity test office",
    serviceName: "Fictional HVAC diagnostic",
    revision,
    feeCents: 0,
    ...slot,
    timeZone: zone,
  }),
  crew: "crew-1",
  available: (prior) => prior === null,
});
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const refPattern = /^BN-[0-9A-F]{8}$/;

class WorkflowError extends Error {
  constructor(code, status = code === "INVALID_REQUEST" ? 400 : 409) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function reject(code = "WORKFLOW_UNAVAILABLE") {
  throw new WorkflowError(code);
}

function ensure(ok) {
  if (!ok) reject();
}

function plain(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !types.isProxy(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

function ownValue(value, key) {
  const field = Object.getOwnPropertyDescriptor(value, key);
  ensure(field?.enumerable && Object.hasOwn(field, "value"));
  return field.value;
}

function exactRecord(input, keys) {
  ensure(plain(input));
  const own = Reflect.ownKeys(input);
  ensure(own.length === keys.length && keys.every((key) => own.includes(key)));
  return Object.fromEntries(keys.map((key) => [key, ownValue(input, key)]));
}

// Only target and visit plain-data fields are copied. The reader and office
// are explicit trusted local references; the exact projector remains the
// authority on fixture terms, identity and snapshot provenance.
function copyData(input) {
  if (input === null || ["string", "number", "boolean"].includes(typeof input))
    return input;
  ensure(plain(input));
  const keys = Reflect.ownKeys(input);
  ensure(keys.every((key) => typeof key === "string"));
  return Object.freeze(
    Object.fromEntries(
      keys.map((key) => [key, copyData(ownValue(input, key))]),
    ),
  );
}

function copySettings(input) {
  const settings = exactRecord(input, [
    "office",
    "target",
    "visit",
    "date",
    "asOf",
    "readSnapshot",
  ]);
  ensure(
    plain(settings.office) &&
      typeof settings.readSnapshot === "function" &&
      !types.isProxy(settings.readSnapshot) &&
      settings.date === date &&
      typeof settings.asOf === "string",
  );
  return Object.freeze({
    ...settings,
    target: copyData(settings.target),
    visit: copyData(settings.visit),
  });
}

function officeReader(office) {
  const read = ownValue(office, "selectionForCheck");
  ensure(typeof read === "function" && !types.isProxy(read));
  return read;
}

function sameSettings(a, b) {
  return (
    a.office === b.office &&
    a.readSnapshot === b.readSnapshot &&
    a.date === b.date &&
    a.asOf === b.asOf &&
    isDeepStrictEqual(a.target, b.target) &&
    isDeepStrictEqual(a.visit, b.visit)
  );
}

function validIntent(intent) {
  return typeof intent === "string" && !/\s/.test(intent) && uuid.test(intent);
}

function validReference(reference) {
  return (
    typeof reference === "string" &&
    !/\s/.test(reference) &&
    refPattern.test(reference)
  );
}

function confirmation(input) {
  let item;
  try {
    item = exactRecord(input, [
      "intent",
      "revision",
      "accepted",
      "start",
      "end",
    ]);
  } catch {
    reject("INVALID_REQUEST");
  }
  if (
    !validIntent(item.intent) ||
    !Number.isSafeInteger(item.revision) ||
    item.accepted !== true ||
    item.start !== slot.start ||
    item.end !== slot.end
  )
    reject("INVALID_REQUEST");
  if (item.revision !== revision) reject("STALE");
  return item;
}

// The shared ledger independently reads and verifies all three immutable
// snapshots. The local companion state may never make a missing row look
// available or change its reference/job/event association.
export function openEternityBookingWorkflow(settings) {
  let db;
  try {
    const pinned = copySettings(settings);
    const read = officeReader(pinned.office);
    db = new DatabaseSync(":memory:");
    const ledger = createVisitLedger(db, fixture);
    db.exec(`
      CREATE TABLE eternity_fixture_state (
        reference TEXT PRIMARY KEY REFERENCES bookings(reference),
        jobId TEXT NOT NULL UNIQUE REFERENCES jobs(jobId),
        bookingState TEXT NOT NULL,
        jobState TEXT NOT NULL,
        cancelAttempts INTEGER NOT NULL,
        CHECK (
          (bookingState = 'PENDING_ACCEPTANCE' AND jobState = 'PENDING_ACCEPTANCE'
            AND cancelAttempts = 0)
          OR (bookingState = 'CONFIRMED' AND jobState = 'ACCEPTED'
            AND cancelAttempts = 0)
          OR (bookingState = 'CANCELLATION_PENDING'
            AND jobState IN ('PENDING_ACCEPTANCE','ACCEPTED')
            AND cancelAttempts = 1)
          OR (bookingState = 'CANCELLED' AND jobState = 'CANCELLED'
            AND cancelAttempts = 1)
        )
      ) STRICT;
      CREATE TABLE eternity_fixture_mirror (
        reference TEXT PRIMARY KEY REFERENCES calendar_events(reference),
        jobId TEXT NOT NULL UNIQUE REFERENCES jobs(jobId),
        eventId TEXT NOT NULL UNIQUE REFERENCES calendar_events(eventId),
        mirrorState TEXT NOT NULL CHECK (mirrorState IN ('ACTIVE','CANCELLED'))
      ) STRICT
    `);
    const states = db.prepare("SELECT * FROM eternity_fixture_state LIMIT 2");
    const mirrors = db.prepare("SELECT * FROM eternity_fixture_mirror LIMIT 2");
    const insert = db.prepare(`
      INSERT INTO eternity_fixture_state
      VALUES (?, ?, 'PENDING_ACCEPTANCE', 'PENDING_ACCEPTANCE', 0)
    `);
    const insertMirror = db.prepare(`
      INSERT INTO eternity_fixture_mirror VALUES (?, ?, ?, 'ACTIVE')
    `);
    const update = db.prepare(`
      UPDATE eternity_fixture_state
      SET bookingState=?,jobState=?,cancelAttempts=?
      WHERE reference=? AND jobId=? AND bookingState=? AND jobState=? AND cancelAttempts=?
    `);
    const cancelMirror = db.prepare(`
      UPDATE eternity_fixture_mirror SET mirrorState='CANCELLED'
      WHERE reference=? AND jobId=? AND eventId=? AND mirrorState='ACTIVE'
    `);
    let closed = false;
    let busy = false;
    const noCapacity = Object.freeze({
      availability: "UNAVAILABLE",
      openings: Object.freeze([]),
    });

    function stillPinned() {
      ensure(
        sameSettings(copySettings(settings), pinned) &&
          officeReader(pinned.office) === read,
      );
    }

    function capacity() {
      try {
        stillPinned();
        const result = projectEternityOpenings(pinned);
        stillPinned();
        if (
          !["AVAILABLE", "NO_OPENINGS"].includes(result.decision) ||
          result.date !== date ||
          result.timeZone !== zone
        )
          return noCapacity;
        const open = result.openings.some(
          (item) => item.start === slot.start && item.end === slot.end,
        );
        return open
          ? { availability: "AVAILABLE", openings: [{ ...slot }] }
          : { availability: "NO_OPENINGS", openings: [] };
      } catch {
        return noCapacity;
      }
    }

    function requireOpening() {
      const current = capacity();
      if (current.availability === "UNAVAILABLE")
        reject("SCHEDULE_UNAVAILABLE");
      if (current.availability !== "AVAILABLE") reject("OCCUPIED");
    }

    function verified() {
      const rows = ledger.read();
      const lifecycle = states.all();
      const mirrorRows = mirrors.all();
      if (!rows && lifecycle.length === 0 && mirrorRows.length === 0)
        return null;
      ensure(rows && lifecycle.length === 1 && mirrorRows.length === 1);
      const state = lifecycle[0],
        mirror = mirrorRows[0];
      ensure(
        state.reference === rows.booking.reference &&
          state.reference === rows.job.reference &&
          state.reference === rows.event.reference &&
          state.jobId === rows.job.jobId &&
          state.jobId === rows.event.jobId &&
          mirror.reference === rows.event.reference &&
          mirror.jobId === rows.event.jobId &&
          mirror.eventId === rows.event.eventId &&
          ((state.bookingState === "PENDING_ACCEPTANCE" &&
            state.jobState === "PENDING_ACCEPTANCE" &&
            mirror.mirrorState === "ACTIVE" &&
            state.cancelAttempts === 0) ||
            (state.bookingState === "CONFIRMED" &&
              state.jobState === "ACCEPTED" &&
              mirror.mirrorState === "ACTIVE" &&
              state.cancelAttempts === 0) ||
            (state.bookingState === "CANCELLATION_PENDING" &&
              ["PENDING_ACCEPTANCE", "ACCEPTED"].includes(state.jobState) &&
              mirror.mirrorState === "CANCELLED" &&
              state.cancelAttempts === 1) ||
            (state.bookingState === "CANCELLED" &&
              state.jobState === "CANCELLED" &&
              mirror.mirrorState === "CANCELLED" &&
              state.cancelAttempts === 1)),
      );
      return { rows, state, mirror };
    }

    function receipt(current) {
      return Object.freeze({
        reference: current.rows.booking.reference,
        start: current.rows.booking.start,
        end: current.rows.booking.end,
        timeZone: current.rows.booking.timeZone,
        revision: current.rows.booking.revision,
        state: current.state.bookingState,
      });
    }

    function matching(reference) {
      const current = verified();
      if (!current || current.state.reference !== reference) reject("STALE");
      return current;
    }

    function transition(
      current,
      bookingState,
      jobState,
      mirrorState,
      cancelAttempts,
    ) {
      const { state, mirror } = current;
      if (mirrorState !== mirror.mirrorState) {
        ensure(mirror.mirrorState === "ACTIVE" && mirrorState === "CANCELLED");
        const mirrored = cancelMirror.run(
          mirror.reference,
          mirror.jobId,
          mirror.eventId,
        );
        ensure(mirrored.changes === 1);
      }
      const saved = update.run(
        bookingState,
        jobState,
        cancelAttempts,
        state.reference,
        state.jobId,
        state.bookingState,
        state.jobState,
        state.cancelAttempts,
      );
      ensure(saved.changes === 1);
      const next = matching(state.reference);
      ensure(
        next.state.bookingState === bookingState &&
          next.state.jobState === jobState &&
          next.mirror.mirrorState === mirrorState &&
          next.state.cancelAttempts === cancelAttempts,
      );
      return receipt(next);
    }

    function transaction(begin, action) {
      if (closed || busy) reject();
      busy = true;
      try {
        db.exec(begin);
        const result = action();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          if (db.isTransaction) db.exec("ROLLBACK");
        } catch {
          // An uncertain local rollback must retire the workflow.
          closed = true;
          try {
            db.close();
          } catch {
            // Retire even if the disposable database's close also fails.
          }
          reject();
        }
        if (error instanceof WorkflowError) throw error;
        reject();
      } finally {
        busy = false;
      }
    }
    const write = (action) => transaction("BEGIN IMMEDIATE", action);
    const readOnly = (action) => transaction("BEGIN", action);

    return Object.freeze({
      review() {
        return readOnly(() => {
          const current = verified();
          const bookingStatus = current?.state.bookingState ?? "NONE";
          if (current && bookingStatus !== "CANCELLED")
            return {
              availability: "HELD",
              openings: [],
              canConfirm: false,
              bookingStatus,
            };
          const result = capacity();
          return {
            ...result,
            canConfirm:
              bookingStatus === "NONE" && result.availability === "AVAILABLE",
            bookingStatus,
          };
        });
      },
      confirm(input) {
        const item = confirmation(input);
        return write(() => {
          const prior = verified();
          if (prior?.rows.intent === item.intent) return receipt(prior);
          if (prior) reject("OCCUPIED");
          // The write lock precedes the fresh office-bound capacity check.
          requireOpening();
          const booked = ledger.book(item.intent, item.revision);
          const rows = ledger.read();
          ensure(
            rows?.booking.reference === booked.reference &&
              rows.intent === item.intent,
          );
          const saved = insert.run(rows.booking.reference, rows.job.jobId);
          const mirrored = insertMirror.run(
            rows.event.reference,
            rows.event.jobId,
            rows.event.eventId,
          );
          ensure(saved.changes === 1 && mirrored.changes === 1);
          const current = matching(rows.booking.reference);
          ensure(current.state.bookingState === "PENDING_ACCEPTANCE");
          return receipt(current);
        });
      },
      status(intent) {
        if (!validIntent(intent)) reject("INVALID_REQUEST");
        return readOnly(() => {
          const current = verified();
          return current?.rows.intent === intent ? receipt(current) : null;
        });
      },
      office() {
        return readOnly(() => {
          const current = verified();
          if (!current) return null;
          const { rows, state, mirror } = current;
          return {
            booking: receipt(current),
            job: {
              reference: rows.job.reference,
              jobId: rows.job.jobId,
              state: state.jobState,
            },
            mirror: {
              reference: rows.event.reference,
              jobId: rows.event.jobId,
              eventId: rows.event.eventId,
              state: mirror.mirrorState,
            },
            cancelAttempts: state.cancelAttempts,
          };
        });
      },
      accept(reference) {
        if (!validReference(reference)) reject("INVALID_REQUEST");
        return write(() => {
          const current = matching(reference);
          if (current.state.bookingState === "CONFIRMED")
            return receipt(current);
          if (current.state.bookingState !== "PENDING_ACCEPTANCE")
            reject("STALE");
          requireOpening();
          return transition(current, "CONFIRMED", "ACCEPTED", "ACTIVE", 0);
        });
      },
      cancel(reference) {
        if (!validReference(reference)) reject("INVALID_REQUEST");
        return write(() => {
          const current = matching(reference);
          if (
            ["CANCELLATION_PENDING", "CANCELLED"].includes(
              current.state.bookingState,
            )
          )
            return receipt(current);
          ensure(
            ["CONFIRMED", "PENDING_ACCEPTANCE"].includes(
              current.state.bookingState,
            ) &&
              current.mirror.mirrorState === "ACTIVE" &&
              current.state.cancelAttempts === 0,
          );
          // The exact mirror cancellation is only a local synthetic result.
          // Keep the job's prior state and booking hold until reconciliation.
          return transition(
            current,
            "CANCELLATION_PENDING",
            current.state.jobState,
            "CANCELLED",
            1,
          );
        });
      },
      reconcileCancellation(reference) {
        if (!validReference(reference)) reject("INVALID_REQUEST");
        return write(() => {
          const current = matching(reference);
          if (current.state.bookingState === "CANCELLED")
            return receipt(current);
          if (current.state.bookingState !== "CANCELLATION_PENDING")
            reject("STALE");
          ensure(
            current.mirror.mirrorState === "CANCELLED" &&
              current.state.cancelAttempts === 1,
          );
          // Readback already matched the independent ledger rows and
          // companion state, including the exact mirror and job IDs.
          return transition(current, "CANCELLED", "CANCELLED", "CANCELLED", 1);
        });
      },
      close() {
        if (closed) return;
        if (busy) reject();
        closed = true;
        try {
          db.close();
        } catch {
          reject();
        }
      },
    });
  } catch {
    try {
      db?.close();
    } catch {
      // Preserve the generic failure; no underlying store details escape.
    }
    reject();
  }
}
