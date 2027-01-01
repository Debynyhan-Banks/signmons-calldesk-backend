import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openInboxStore } from "./inbox-store.mjs";

const invalid = { status: 400, code: "INVALID_INBOX" };
const changed = { status: 409, code: "REVIEW_CHANGED" };
const occupied = { status: 409, code: "OCCUPIED" };
const visit = {
  company: "cedar-air",
  businessName: "Cedar & Air",
  serviceName: "Seasonal tune-up",
  revision: 2,
  feeCents: 12900,
  start: "2027-01-21T14:30:00.000Z",
  end: "2027-01-21T15:45:00.000Z",
  timeZone: "America/New_York",
};
const first = { action: "approve", id: "RQ-101" };
const second = { action: "approve", id: "RQ-102" };

function confirm({ id, offer }) {
  return { action: "confirm", id, offer, agreed: true };
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-inbox-"));
  const file = join(dir, "inbox.sqlite");
  let store = openInboxStore(file);
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function restart() {
    store.close();
    store = openInboxStore(file);
  }
  function verifyRows(expected = []) {
    for (const table of [
      "bookings",
      "jobs",
      "calendar_events",
      "inbox_approvals WHERE agreed=1",
    ])
      assert.deepEqual(
        db
          .prepare("SELECT reference FROM " + table)
          .all()
          .map((row) => row.reference),
        expected,
      );
  }
  return {
    db,
    restart,
    verifyRows,
    read: () => store.read(),
    act: (body) => store.act(body),
  };
}

test("two verified Tuesday requests get one office contact and a Wednesday deadline, without calendar work", (t) => {
  const { db, read, act, verifyRows, restart } = fixture(t);
  const initial = {
    serviceName: visit.serviceName,
    available: true,
    requests: [
      {
        id: first.id,
        customer: "Alex R.",
        received: "2027-01-19T15:00:00.000Z",
      },
      {
        id: second.id,
        customer: "Sam T.",
        received: "2027-01-19T16:00:00.000Z",
      },
    ].map((request) => ({
      ...request,
      contact: "Maya Chen",
      due: "2027-01-20T22:00:00.000Z",
      status: "REQUESTED",
      offer: null,
      reference: null,
    })),
  };
  assert.deepEqual(read(), initial);
  assert.deepEqual(db.prepare("SELECT * FROM inbox_approvals").all(), []);
  verifyRows();
  for (const body of [
    null,
    {},
    [first],
    { ...first, action: "book" },
    { ...first, id: "RQ-103" },
    { ...first, id: [first.id] },
    { ...first, due: "later" },
    { ...first, contact: "other" },
    { ...first, company: "maple-air" },
    { ...first, agreed: true },
  ])
    assert.throws(() => act(body), invalid);
  assert.throws(
    () =>
      act(confirm({ id: first.id, offer: { ...visit, intent: randomUUID() } })),
    changed,
  );
  assert.deepEqual(read(), initial);
  act(second);
  const approved = act(first);
  assert.notEqual(
    approved.requests[0].offer.intent,
    approved.requests[1].offer.intent,
  );
  for (const [index, row] of approved.requests.entries()) {
    assert.match(row.offer.intent, /^[0-9a-f-]{36}$/);
    assert.deepEqual(row, {
      ...initial.requests[index],
      status: "APPROVED",
      offer: { ...visit, intent: row.offer.intent },
    });
  }
  assert.equal(approved.available, true);
  restart();
  assert.deepEqual(read(), approved);
  assert.deepEqual(act(first), approved);
  assert.deepEqual(act(second), approved);
  verifyRows();
});

test("the customer must agree to this household's exact approved offer", (t) => {
  const { act, read, verifyRows } = fixture(t);
  act(first);
  const approved = act(second);
  const [alex, sam] = approved.requests;
  const body = confirm(alex);
  const { offer } = body;
  for (const agreed of [null, undefined, false, 1, "true"])
    assert.throws(() => act({ ...body, agreed }), invalid);
  for (const malformed of [
    { action: "confirm", id: first.id, offer },
    { ...body, reminders: true },
    { ...body, offer: null },
    { ...body, offer: { ...offer, crew: "crew-1" } },
    { ...body, offer: { ...offer, feeCents: "12900" } },
    { ...body, offer: { ...offer, intent: [offer.intent] } },
    { ...body, offer: { ...offer, intent: "new" } },
  ])
    assert.throws(() => act(malformed), invalid);
  for (const patch of [
    { company: "maple-air" },
    { businessName: "Other" },
    { serviceName: "Diagnostic" },
    { revision: 1 },
    { feeCents: 9900 },
    { start: visit.end },
    { end: visit.start },
    { timeZone: "UTC" },
    { intent: sam.offer.intent },
    { intent: randomUUID() },
  ])
    assert.throws(
      () => act({ ...body, offer: { ...offer, ...patch } }),
      changed,
    );
  assert.throws(() => act({ ...body, id: second.id }), changed);
  assert.deepEqual(read(), approved);
  verifyRows();
});

test("only one agreed request takes the opening and reloads and retries keep the same receipt", (t) => {
  const { db, act, read, restart, verifyRows } = fixture(t);
  act(first);
  const approved = act(second);
  const [alex, sam] = approved.requests;
  const saved = act(confirm(sam));
  const { reference } = saved.requests[1];
  assert.match(reference, /^BN-[0-9A-F]{8}$/);
  assert.deepEqual(saved, {
    ...approved,
    available: false,
    requests: [alex, { ...sam, status: "BOOKED", reference }],
  });
  restart();
  assert.deepEqual(read(), saved);
  assert.deepEqual(act(second), saved);
  assert.deepEqual(act(confirm(sam)), saved);
  assert.throws(() => act({ ...confirm(sam), offer: alex.offer }), changed);
  assert.throws(() => act(confirm(alex)), occupied);
  assert.deepEqual(read(), saved);
  assert.equal(
    db.prepare("SELECT id FROM inbox_approvals WHERE agreed=1").get().id,
    sam.id,
  );
  assert.equal(
    db.prepare("SELECT intent FROM bookings").get().intent,
    sam.offer.intent,
  );
  verifyRows([reference]);
});

test("an office approval can still be reviewed separately after another request books", (t) => {
  const { act, read, verifyRows } = fixture(t);
  const alex = act(first).requests[0];
  const booked = act(confirm(alex)).requests[0];
  const result = act(second);
  assert.equal(result.available, false);
  assert.deepEqual(result.requests[0], booked);
  assert.equal(result.requests[1].status, "APPROVED");
  assert.throws(() => act(confirm(result.requests[1])), occupied);
  assert.deepEqual(read(), result);
  verifyRows([booked.reference]);
});

test("an interrupted event, missing agreement or changed approval rolls back all booking rows", (t) => {
  const { db, act, read, restart, verifyRows } = fixture(t);
  const approved = act(first);
  const body = confirm(approved.requests[0]);
  for (const trigger of [
    "BEFORE INSERT ON calendar_events BEGIN SELECT RAISE(ABORT,'Interrupted'); END;",
    "BEFORE UPDATE ON inbox_approvals BEGIN SELECT RAISE(IGNORE); END;",
    "AFTER UPDATE ON inbox_approvals BEGIN UPDATE inbox_approvals SET snapshot='{}'; END;",
  ]) {
    db.exec("CREATE TRIGGER interrupt " + trigger);
    assert.throws(() => act(body), /Interrupted|Unverified/);
    restart();
    assert.deepEqual(read(), approved);
    verifyRows();
    db.exec("DROP TRIGGER interrupt");
  }
  assert.equal(act(body).requests[0].status, "BOOKED");
});

test("a changed approval snapshot stops confirmation before scheduling", (t) => {
  const { db, act, read, restart, verifyRows } = fixture(t);
  const body = confirm(act(first).requests[0]);
  db.exec(
    "UPDATE inbox_approvals SET snapshot=replace(snapshot,'12900','9900')",
  );
  restart();
  assert.throws(read, /Unverified/);
  assert.throws(() => act(body), /Unverified/);
  verifyRows();
});

test("a broken link between approval, agreement and booked records blocks both reads and writes", (t) => {
  for (const change of [
    "DELETE FROM inbox_approvals",
    "UPDATE inbox_approvals SET id='RQ-102'",
    "UPDATE inbox_approvals SET agreed=0,reference=NULL",
    "UPDATE inbox_approvals SET reference='BN-WRONG'",
    "UPDATE inbox_approvals SET snapshot='{}'",
    "UPDATE jobs SET feeCents=9900",
    "DELETE FROM calendar_events; DELETE FROM jobs; DELETE FROM bookings",
  ]) {
    const { db, act, read, restart } = fixture(t);
    const body = confirm(act(first).requests[0]);
    act(body);
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec(change);
    restart();
    assert.throws(read, /Unverified/);
    assert.throws(() => act(body), /Unverified/);
    assert.throws(() => act(second), /Unverified/);
  }
});
