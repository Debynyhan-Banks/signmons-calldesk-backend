import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openContactStore } from "./contact-store.mjs";
import { visitSample } from "./visit-sample.mjs";

const { visit } = visitSample(9);
const invalid = { status: 400, code: "INVALID_CONTACT" };
const blocked = { status: 409, code: "NOT_VERIFIED" };
const stale = { status: 409, code: "STALE" };
const occupied = { status: 409, code: "OCCUPIED" };
const status = { action: "status" };
const start = { action: "start" };
const help = { action: "help" };
const correct = { action: "verify", code: "246810" };
const wrong = { action: "verify", code: "012345" };
const confirm = {
  action: "confirm",
  accepted: true,
  revision: 2,
  reminders: false,
};
const optIn = { ...confirm, reminders: true };

function snapshot(state, remaining = 0) {
  return { visit, state, remaining, reference: null, reminders: null };
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-contact-"));
  const file = join(dir, "contact.sqlite");
  let store = openContactStore(file);
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function tab(intent = randomUUID()) {
    return (body) => store.act({ ...body, intent });
  }
  function restart() {
    store.close();
    store = openContactStore(file);
  }
  function empty() {
    for (const name of ["bookings", "jobs", "calendar_events"])
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM " + name).get().n, 0);
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM contacts WHERE reminders IS NOT NULL OR reference IS NOT NULL",
        )
        .get().n,
      0,
    );
  }
  return { tab, db, empty, restart, submit: (body) => store.act(body) };
}

test("status never creates a contact, and malformed or unsolicited input never advances a check", (t) => {
  const { tab, db, empty, submit } = fixture(t);
  const act = tab();
  assert.deepEqual(act(status), snapshot("READY", 3));
  const id = randomUUID();
  for (const body of [null, [start], start, { intent: id }])
    assert.throws(() => submit(body), invalid);
  for (const input of [
    undefined,
    null,
    "",
    1,
    id.toUpperCase().replace(/^./, "A"),
    [id],
    id + "\n",
  ]) {
    assert.throws(() => submit({ ...start, intent: input }), invalid);
  }
  assert.throws(() => act(correct), stale);
  for (const body of [
    {},
    { action: "reset" },
    { ...start, phone: "sample" },
    { ...start, reminders: true },
    { ...status, state: "VERIFIED" },
    { ...help, company: "maple-air" },
    { ...start, serviceId: "other" },
  ])
    assert.throws(() => act(body), invalid);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contacts").get().n, 0);
  act(start);
  for (const code of [
    undefined,
    246810,
    [correct.code],
    "",
    "12345",
    "1234567",
    "１２３４５６",
    "246810 ",
    "246810\n",
  ])
    assert.throws(() => act({ ...correct, code }), invalid);
  assert.throws(() => act({ ...correct, reminders: false }), invalid);
  assert.deepEqual(act(status), snapshot("CODE", 3));
  empty();
});

test("three failed attempts survive restarts, repeated starts and an attempted late success", (t) => {
  const { tab, empty, restart } = fixture(t);
  const act = tab();
  assert.throws(() => act(confirm), blocked);
  assert.deepEqual(act(start), snapshot("CODE", 3));
  for (const left of [2, 1, 0]) {
    const after = snapshot(left ? "CODE" : "LOCKED", left);
    assert.deepEqual(act(wrong), after);
    restart();
    assert.deepEqual(act(status), after);
    assert.deepEqual(act(start), after);
    assert.throws(() => act(optIn), blocked);
    empty();
  }
  assert.throws(() => act(correct), stale);
  assert.deepEqual(act(help), snapshot("ASSISTED"));
  assert.throws(() => act(confirm), blocked);
  empty();
});

test("choosing office help ends a self-service attempt without a reminder or booking", (t) => {
  const { tab, restart, empty } = fixture(t);
  for (const actions of [[], [start], [start, wrong], [start, correct]]) {
    const act = tab();
    actions.forEach(act);
    assert.deepEqual(act(help), snapshot("ASSISTED"));
    restart();
    assert.deepEqual(act(help), snapshot("ASSISTED"));
    assert.deepEqual(act(start), snapshot("ASSISTED"));
    assert.throws(() => act(correct), stale);
    assert.throws(() => act(optIn), blocked);
    empty();
  }
});

test("success on the third attempt still requires the current fee agreement and explicit reminder choice", (t) => {
  const { tab, db, empty, restart } = fixture(t);
  const act = tab();
  act(start);
  act(wrong);
  act(wrong);
  assert.deepEqual(act(correct), snapshot("VERIFIED"));
  assert.deepEqual(act(start), snapshot("VERIFIED"));
  assert.throws(() => act(correct), stale);
  assert.throws(() => act({ ...confirm, revision: 1 }), {
    status: 409,
    code: "REVIEW_CHANGED",
  });
  for (const body of [
    { action: "confirm", accepted: true, revision: 2 },
    { ...confirm, accepted: false },
    { ...confirm, accepted: "true" },
    { ...confirm, revision: "2" },
    { ...confirm, revision: 0 },
    { ...confirm, reminders: null },
    { ...confirm, reminders: 0 },
    { ...confirm, reminders: "yes" },
    { ...confirm, code: correct.code },
    { ...confirm, feeCents: 0 },
    { ...confirm, verified: true },
  ])
    assert.throws(() => act(body), invalid);
  empty();
  restart();
  assert.deepEqual(act(status), snapshot("VERIFIED"));
  assert.deepEqual(
    db
      .prepare("PRAGMA table_info(contacts)")
      .all()
      .map((c) => c.name),
    ["intent", "state", "remaining", "reference", "reminders"],
  );
  const row = db.prepare("SELECT * FROM contacts").get();
  assert.equal(row.reminders, null);
  assert.equal(row.reference, null);
  assert.equal(row.state, "VERIFIED");
  empty();
});

for (const reminders of [false, true]) {
  test(
    "reminders " +
      (reminders ? "accepted" : "declined") +
      " persist only for the matching booking, including after replay",
    (t) => {
      const { tab, db, empty, restart } = fixture(t);
      const intent = randomUUID();
      const act = tab(intent),
        other = tab();
      const body = { ...confirm, reminders };
      act(start);
      act(correct);
      other(start);
      assert.throws(() => other(confirm), blocked);
      other(correct);
      empty();
      const saved = act(body);
      assert.match(saved.reference, /^BN-[0-9A-F]{8}$/);
      assert.deepEqual(saved, {
        ...snapshot("CONFIRMED"),
        reference: saved.reference,
        reminders,
      });
      restart();
      assert.deepEqual(act(status), saved);
      assert.deepEqual(act(body), saved);
      assert.throws(() => act({ ...body, reminders: !reminders }), stale);
      assert.throws(() => act(help), stale);
      assert.throws(() => other(body), occupied);
      assert.deepEqual(other(status), snapshot("OCCUPIED"));
      assert.deepEqual(tab()(status), snapshot("OCCUPIED"));
      assert.deepEqual(act(status), saved);
      const rows = db
        .prepare("SELECT * FROM contacts WHERE reminders IS NOT NULL")
        .all();
      assert.deepEqual(
        rows.map((r) => ({ ...r })),
        [
          {
            intent,
            state: "CONFIRMED",
            remaining: 0,
            reference: saved.reference,
            reminders: Number(reminders),
          },
        ],
      );
      for (const table of ["bookings", "jobs", "calendar_events"])
        assert.deepEqual(
          db
            .prepare("SELECT reference FROM " + table)
            .all()
            .map((r) => r.reference),
          [saved.reference],
        );
    },
  );
}

test("a failed calendar insert or reminder save rolls the entire booking back", (t) => {
  const { tab, db, empty, restart } = fixture(t);
  const act = tab();
  act(start);
  act(correct);
  for (const trigger of [
    "BEFORE INSERT ON calendar_events",
    "BEFORE UPDATE ON contacts WHEN NEW.state='CONFIRMED'",
  ]) {
    db.exec(
      `CREATE TRIGGER refuse ${trigger} BEGIN SELECT RAISE(ABORT,'Interrupted'); END;`,
    );
    assert.throws(() => act(optIn), /Interrupted/);
    restart();
    assert.deepEqual(act(status), snapshot("VERIFIED"));
    empty();
    db.exec("DROP TRIGGER refuse");
  }
  db.exec(
    "CREATE TRIGGER change_choice AFTER UPDATE ON contacts WHEN NEW.state='CONFIRMED' BEGIN UPDATE contacts SET reminders=1; END;",
  );
  assert.throws(() => act(confirm), /Unverified/);
  empty();
  db.exec("DROP TRIGGER change_choice");
  assert.equal(act(confirm).reminders, false);
});

test("a missing or mismatched contact, booking or event blocks both receipts and rebooking", (t) => {
  for (const change of [
    "DELETE FROM contacts",
    "UPDATE contacts SET intent='" + randomUUID() + "'",
    "UPDATE calendar_events SET feeCents=1",
    "DELETE FROM calendar_events; DELETE FROM jobs; DELETE FROM bookings",
  ]) {
    const { tab, restart, db } = fixture(t);
    const act = tab();
    act(start);
    act(correct);
    act(confirm);
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec(change);
    restart();
    assert.throws(() => act(status), /Unverified/);
    assert.throws(() => act(confirm), /Unverified/);
    assert.throws(() => tab()(start), /Unverified/);
  }
});
