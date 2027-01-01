// Loopback exercise for a single fictional household. The sample code is
// displayed on the page. No phone number, message or code is persisted.
import { DatabaseSync } from "node:sqlite";
import { createVisitLedger } from "./visit-store.mjs";

const sampleCode = "246810";
const attempts = 3;
const intentPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

function validate(body) {
  const action = body?.action;
  const keys = ["action", "intent"];
  if (action === "verify") keys.push("code");
  if (action === "confirm") keys.push("accepted", "revision", "reminders");
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !["status", "start", "help", "verify", "confirm"].includes(action) ||
    Object.keys(body).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(body, key)) ||
    typeof body.intent !== "string" ||
    !intentPattern.test(body.intent) ||
    (action === "verify" &&
      (typeof body.code !== "string" || !/^[0-9]{6}$/.test(body.code))) ||
    (action === "confirm" &&
      (body.accepted !== true ||
        typeof body.reminders !== "boolean" ||
        !Number.isSafeInteger(body.revision) ||
        body.revision < 1))
  )
    reject(400, "INVALID_CONTACT");
}

function ensure(ok) {
  if (!ok) throw new Error("Unverified contact records");
}

export function openContactStore(filename = ":memory:") {
  const db = new DatabaseSync(filename);
  try {
    db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;");
    const ledger = createVisitLedger(db, 9);
    db.exec(`
      CREATE TABLE IF NOT EXISTS contacts (
        intent TEXT PRIMARY KEY,
        state TEXT NOT NULL CHECK (state IN ('CODE','LOCKED','VERIFIED','ASSISTED','CONFIRMED')),
        remaining INTEGER NOT NULL,
        reference TEXT UNIQUE REFERENCES bookings(reference),
        reminders INTEGER CHECK (reminders IN (0,1)),
        CHECK ((state='CODE' AND remaining BETWEEN 1 AND ${attempts})
          OR (state!='CODE' AND remaining=0)),
        CHECK ((state='CONFIRMED')=(reference IS NOT NULL)),
        CHECK ((state='CONFIRMED')=(reminders IS NOT NULL))
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS one_confirmation ON contacts(state) WHERE state='CONFIRMED';
    `);
    return prepare(db, ledger);
  } catch (error) {
    db.close();
    throw error;
  }
}

function prepare(db, { visit, read, book }) {
  const find = db.prepare("SELECT * FROM contacts WHERE intent=?");
  const owner = db.prepare("SELECT * FROM contacts WHERE state='CONFIRMED'");
  const save =
    db.prepare(`INSERT INTO contacts(intent,state,remaining,reference,reminders)
    VALUES (?,?,?,?,?) ON CONFLICT(intent) DO UPDATE SET state=excluded.state,
    remaining=excluded.remaining,reference=excluded.reference,reminders=excluded.reminders`);

  function snapshot(intent) {
    // The visit and choice must agree even for a different tab. Missing
    // evidence never reopens the sample or discloses someone else's choice.
    const records = read();
    const winner = owner.get();
    if (records) {
      ensure(
        winner?.intent === records.intent &&
          winner.reference === records.booking.reference &&
          (winner.reminders === 0 || winner.reminders === 1) &&
          winner.remaining === 0,
      );
      if (records.intent !== intent)
        return {
          visit,
          state: "OCCUPIED",
          remaining: 0,
          reference: null,
          reminders: null,
        };
    } else ensure(!winner);
    const row = find.get(intent);
    if (!row)
      return {
        visit,
        state: "READY",
        remaining: attempts,
        reference: null,
        reminders: null,
      };
    const { state, remaining, reference, reminders } = row;
    return {
      visit,
      state,
      remaining,
      reference,
      reminders: reminders === null ? null : Boolean(reminders),
    };
  }

  function apply(body) {
    const { intent, action } = body;
    const current = snapshot(intent);
    const { state, remaining } = current;
    if (action === "status") return current;
    if (state === "OCCUPIED") reject(409, "OCCUPIED");

    function record(next, left = 0, reference = null, reminders = null) {
      save.run(
        intent,
        next,
        left,
        reference,
        reminders === null ? null : Number(reminders),
      );
      const saved = snapshot(intent);
      ensure(
        saved.state === next &&
          saved.remaining === left &&
          saved.reference === reference &&
          saved.reminders === reminders,
      );
      return saved;
    }

    if (action === "start")
      return state === "READY" ? record("CODE", attempts) : current;
    if (action === "help") {
      if (state === "CONFIRMED") reject(409, "STALE");
      return state === "ASSISTED" ? current : record("ASSISTED");
    }
    if (action === "verify") {
      if (state !== "CODE") reject(409, "STALE");
      if (body.code === sampleCode) return record("VERIFIED");
      return remaining === 1 ? record("LOCKED") : record("CODE", remaining - 1);
    }

    if (body.revision !== visit.revision) reject(409, "REVIEW_CHANGED");
    if (state === "CONFIRMED") {
      if (current.reminders !== body.reminders) reject(409, "STALE");
      return current;
    }
    if (state !== "VERIFIED") reject(409, "NOT_VERIFIED");
    const receipt = book(intent, body.revision);
    return record("CONFIRMED", 0, receipt.reference, body.reminders);
  }

  return {
    act(body) {
      validate(body);
      // Serialize attempts. Commit the choice only with the verified
      // booking, job and calendar event in this same local transaction.
      db.exec(body.action === "status" ? "BEGIN" : "BEGIN IMMEDIATE");
      try {
        const result = apply(body);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    },
    close: () => db.close(),
  };
}
