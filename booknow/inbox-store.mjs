// Two preverified, fictional Cedar requests. The next business day for
// this Tuesday is Wednesday. The browser cannot choose a contact or deadline.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { createVisitLedger } from "./visit-store.mjs";

const requests = [
  { id: "RQ-101", customer: "Alex R.", received: "2027-01-19T15:00:00.000Z" },
  { id: "RQ-102", customer: "Sam T.", received: "2027-01-19T16:00:00.000Z" },
].map((request) => ({
  ...request,
  contact: "Maya Chen",
  due: "2027-01-20T22:00:00.000Z",
}));

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

function ensure(ok) {
  if (!ok) throw new Error("Unverified inbox records");
}

function exact(input, keys) {
  return (
    input !== null &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    Object.keys(input).length === keys.length &&
    keys.every((key) => Object.hasOwn(input, key))
  );
}

function validate(body, visit) {
  const confirming = body?.action === "confirm";
  const keys = confirming
    ? ["action", "id", "offer", "agreed"]
    : ["action", "id"];
  if (
    !exact(body, keys) ||
    (!confirming && body.action !== "approve") ||
    !requests.some(({ id }) => id === body.id)
  )
    reject(400, "INVALID_INBOX");

  if (!confirming) return;
  const { offer } = body;
  const fields = Object.keys(visit);
  if (
    body.agreed !== true ||
    !exact(offer, [...fields, "intent"]) ||
    typeof offer.intent !== "string" ||
    !uuid.test(offer.intent) ||
    !fields.every((key) =>
      typeof visit[key] === "number"
        ? Number.isSafeInteger(offer[key])
        : typeof offer[key] === "string",
    )
  )
    reject(400, "INVALID_INBOX");
}

export function openInboxStore(filename = ":memory:") {
  const db = new DatabaseSync(filename);
  try {
    const ledger = createVisitLedger(db, "inbox");
    db.exec(`
      CREATE TABLE IF NOT EXISTS inbox_approvals (
        id TEXT PRIMARY KEY CHECK (id IN ('RQ-101','RQ-102')),
        intent TEXT NOT NULL UNIQUE,
        snapshot TEXT NOT NULL,
        agreed INTEGER NOT NULL DEFAULT 0 CHECK (agreed IN (0,1)),
        reference TEXT UNIQUE REFERENCES bookings(reference),
        CHECK ((agreed=1)=(reference IS NOT NULL))
      ) STRICT;
    `);
    return prepare(db, ledger);
  } catch (error) {
    db.close();
    throw error;
  }
}

function prepare(db, { visit, read, available, book }) {
  const list = db.prepare("SELECT * FROM inbox_approvals");
  const approve = db.prepare(
    "INSERT INTO inbox_approvals (id,intent,snapshot) VALUES (?,?,?)",
  );
  const agree = db.prepare(
    "UPDATE inbox_approvals SET agreed=1,reference=? WHERE id=? AND intent=? AND agreed=0",
  );

  function snapshot() {
    const records = read();
    const rows = list.all();
    // The ledger has at most one opening. A partial agreement or a booking
    // without its matching approval must never reopen it.
    ensure(rows.every((row) => requests.some(({ id }) => row.id === id)));
    ensure(rows.filter((row) => row.agreed === 1).length === (records ? 1 : 0));
    const inbox = requests.map((request) => {
      const row = rows.find(({ id }) => id === request.id);
      if (!row)
        return {
          ...request,
          status: "REQUESTED",
          offer: null,
          reference: null,
        };
      const { intent, agreed, reference } = row;
      const offer = { ...visit, intent };
      ensure(
        uuid.test(intent) &&
          row.snapshot === JSON.stringify({ ...request, offer }) &&
          ((agreed === 0 && reference === null) ||
            (agreed === 1 &&
              records?.intent === intent &&
              records.booking.reference === reference)),
      );
      return {
        ...request,
        status: agreed ? "BOOKED" : "APPROVED",
        offer,
        reference,
      };
    });
    return {
      requests: inbox,
      available: available(records),
      serviceName: visit.serviceName,
    };
  }

  function apply(body) {
    const current = snapshot();
    const { id } = body;
    const row = current.requests.find((request) => request.id === id);
    if (body.action === "approve") {
      if (row.offer) return current;
      const offer = { ...visit, intent: randomUUID() };
      const request = requests.find((request) => request.id === id);
      approve.run(id, offer.intent, JSON.stringify({ ...request, offer }));
      row.offer = offer;
      row.status = "APPROVED";
    } else {
      if (!isDeepStrictEqual(row.offer, body.offer))
        reject(409, "REVIEW_CHANGED");
      if (row.status === "BOOKED") return current;
      const { intent, revision } = row.offer;
      const { reference } = book(intent, revision);
      agree.run(reference, id, intent);
      row.reference = reference;
      row.status = "BOOKED";
      current.available = false;
    }
    const saved = snapshot();
    ensure(isDeepStrictEqual(saved, current));
    return saved;
  }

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
    read: () => transaction("BEGIN", snapshot),
    act(body) {
      validate(body, visit);
      // Lock before reading the approval and rechecking the crew. The
      // agreement, booking, job and local calendar result commit together.
      return transaction("BEGIN IMMEDIATE", () => apply(body));
    },
    close: () => db.close(),
  };
}
