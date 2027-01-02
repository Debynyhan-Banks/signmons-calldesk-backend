import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { calendarBindings } from "./calendar-store.mjs";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";

const cedar = "cedar-air",
  maple = "maple-air";
const admin = { ...CEDAR, role: " ADMIN ", userId: "cedar-admin" };
const missing = { status: 404, code: "NOT_FOUND" };
const denied = { status: 403, code: "FORBIDDEN" };
const stale = { status: 409, code: "STALE" };
const bad = { status: 400, code: "INVALID_CALENDAR" };
const unverified = { status: 503, code: "SETUP_UNAVAILABLE" };
const main = ({ version }) => ({ version, calendarId: "cedar-main" });
const overflow = ({ version }) => ({ version, calendarId: "cedar-overflow" });

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-bindings-"));
  const file = join(dir, "setup.sqlite");
  const opened = new Set();
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    for (const store of opened) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function open(context = CEDAR, company = cedar) {
    const store = openSetupStore(file);
    opened.add(store);
    const api = calendarBindings(store, context);
    return {
      read: () => api.read(company),
      save: (body) => api.save(company, body),
      visit: (crew = "crew-1") =>
        store.withOfficeLock((db) => api.forVisit(db, company, crew)),
      verify: (old, crew = "crew-1") =>
        store.withOfficeLock((db) =>
          api.verifyDestination(db, company, crew, old),
        ),
      close() {
        store.close();
        opened.delete(store);
      },
    };
  }
  return { open, db };
}

test("A fresh office has no destination. Only its owner and admins can select one and read it after restart", (t) => {
  const { open, db } = fixture(t);
  const context = { ...CEDAR };
  const office = open(context);
  assert.equal(office.visit(), null);
  const fresh = office.read();
  assert.deepEqual(fresh, {
    company: cedar,
    businessName: "Cedar & Air",
    crew: "Crew 1",
    owner: "Casey Reed",
    connection: "Cedar office",
    calendars: [
      { id: "cedar-main", name: "Cedar service visits" },
      { id: "cedar-overflow", name: "Cedar overflow" },
    ],
    calendarId: null,
    version: fresh.version,
  });
  const saved = office.save(main(fresh));
  assert.notEqual(saved.version, fresh.version);
  assert.deepEqual(office.save(main(saved)), saved);
  const destination = office.visit();
  assert.deepEqual(destination, {
    company: cedar,
    crew: "crew-1",
    connectionId: "cedar-connection",
    ownerId: "cedar-calendar-owner",
    calendarId: "cedar-main",
    version: saved.version,
    name: "Cedar service visits",
  });
  context.role = "viewer";
  assert.throws(() => office.read(), denied);
  assert.throws(() => office.visit(), denied);
  assert.throws(() => office.save(overflow(saved)), denied);
  assert.throws(() => office.verify(destination), denied);
  office.close();
  const second = open(admin);
  assert.deepEqual(second.read(), saved);
  assert.deepEqual(second.visit(), destination);
  assert(second.verify(destination));
  // Shared day setup owns its own initialization marker.
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 0);
  db.prepare(
    "UPDATE setup_companies SET status='INACTIVE' WHERE tenant_id=?",
  ).run(CEDAR.tenantId);
  assert.throws(() => second.read(), missing);
  assert.throws(() => second.visit(), missing);
  assert.throws(() => second.save(overflow(saved)), missing);
  assert.throws(() => second.verify(destination), missing);
});

test("A foreign office or unauthorized role cannot initialize, read, change or use a binding", (t) => {
  const { open, db } = fixture(t);
  for (const [identity, error] of [
    [MAPLE, missing],
    [{ ...CEDAR, role: "dispatcher" }, denied],
    [{ ...CEDAR, role: "viewer" }, denied],
    [{ ...CEDAR, userId: " " }, denied],
    [{ ...CEDAR, impersonatedTenantId: MAPLE.tenantId }, denied],
  ]) {
    const caller = open(identity);
    assert.throws(() => caller.read(), error);
    assert.throws(() => caller.save(main({ version: randomUUID() })), error);
    assert.throws(() => caller.visit(), error);
    assert.throws(() => caller.verify({}), error);
  }
  assert.equal(
    db
      .prepare("SELECT name FROM sqlite_schema WHERE name='calendar_bindings'")
      .get(),
    undefined,
  );
  const home = open(),
    other = open(MAPLE, maple);
  const saved = home.save(main(home.read()));
  const own = other.save({
    version: other.read().version,
    calendarId: "maple-main",
  });
  assert(!JSON.stringify(home.read()).includes("maple"));
  assert(!JSON.stringify(other.read()).includes("cedar"));
  assert.throws(() => other.save(main(own)), missing);
  assert.throws(
    () => home.save({ version: saved.version, calendarId: own.calendarId }),
    missing,
  );
  assert.throws(() => home.verify(other.visit()), unverified);
  assert.throws(() => other.verify(home.visit()), unverified);
  assert.throws(() => home.visit("crew-2"), unverified);
  assert.throws(() => home.verify(home.visit(), "crew-2"), unverified);
  assert.deepEqual(other.read(), own);
  assert.deepEqual(home.read(), saved);
});

test("Only a displayed version and an authorized ID are accepted. A returned list cannot alter the source", (t) => {
  const { open } = fixture(t);
  const office = open(),
    fresh = office.read();
  const input = main(fresh);
  const copy = office.read();
  copy.calendars[0].id = "maple-main";
  for (const body of [
    null,
    [],
    {},
    input.version,
    { version: fresh.version },
    { ...input, version: 0 },
    { ...input, version: "x" },
    { ...input, calendarId: null },
    { ...input, calendarId: ["cedar-main"] },
    { ...input, calendarId: "cedar-main " },
    { ...input, company: maple },
    { ...input, connectionId: "maple-connection" },
    { ...input, ownerId: "cedar-calendar-owner" },
    { ...input, role: "owner" },
    { ...input, crew: "crew-1" },
  ])
    assert.throws(() => office.save(body), bad);
  for (const calendarId of ["maple-main", "cedar-third", "unknown"])
    assert.throws(() => office.save({ ...input, calendarId }), missing);
  assert.equal(office.visit(), null);
  assert.deepEqual(office.read(), fresh);
});

test("Separate writers cannot overwrite a newer selection. A return to the original calendar keeps its distinct history", (t) => {
  const { open } = fixture(t);
  const owner = open(),
    editor = open(admin);
  const fresh = owner.read();
  assert.deepEqual(editor.read(), fresh);
  const initial = owner.save(main(fresh));
  const first = owner.visit();
  assert.throws(() => editor.save(overflow(fresh)), stale);
  const next = editor.save(overflow(initial));
  assert.equal(owner.visit().calendarId, "cedar-overflow");
  const last = editor.save(main(next));
  assert.notEqual(last.version, initial.version);
  assert.throws(() => owner.save(overflow(initial)), stale);
  owner.close();
  editor.close();
  const office = open();
  assert(office.verify(first));
  assert.deepEqual(office.visit(), { ...first, version: last.version });
  for (const patch of [
    { calendarId: "maple-main" },
    { company: maple },
    { ownerId: "maple-calendar-owner" },
    { connectionId: "maple-connection" },
    { name: "Cedar overflow" },
    { version: next.version },
    { version: fresh.version },
    { version: randomUUID() },
    { extra: 1 },
  ])
    assert.throws(() => office.verify({ ...first, ...patch }), unverified);
});

test("A partial update rolls back the entire change. A mismatched record cannot supply a visit destination", (t) => {
  const { open, db } = fixture(t);
  const office = open(),
    saved = office.save(main(office.read())),
    prior = office.visit();
  db.exec(
    "CREATE TRIGGER interrupt BEFORE INSERT ON calendar_bindings BEGIN SELECT RAISE(IGNORE); END",
  );
  assert.throws(() => office.save(overflow(saved)), unverified);
  db.exec("DROP TRIGGER interrupt");
  assert.deepEqual(office.read(), saved);
  assert.deepEqual(office.visit(), prior);
  for (const change of [
    "connectionId='maple-connection'",
    "ownerId='maple-calendar-owner'",
    "company='maple-air'",
    "crew='crew-2'",
    "calendarId='cedar-overflow'",
    "snapshot='{}'",
    "calendarId='maple-main',snapshot=json_set(snapshot,'$[5]','maple-main')",
  ]) {
    const before = db
      .prepare("SELECT * FROM calendar_bindings WHERE active=1")
      .get();
    db.exec("UPDATE calendar_bindings SET " + change + " WHERE active=1");
    assert.throws(() => office.read(), unverified);
    assert.throws(() => office.save(overflow(saved)), unverified);
    assert.throws(() => office.visit(), unverified);
    assert.throws(() => office.verify(prior), unverified);
    db.prepare(
      `UPDATE calendar_bindings SET company=?,crew=?,connectionId=?,ownerId=?,calendarId=?,snapshot=? WHERE active=1`,
    ).run(
      before.company,
      before.crew,
      before.connectionId,
      before.ownerId,
      before.calendarId,
      before.snapshot,
    );
  }
  db.exec("DELETE FROM calendar_bindings WHERE active=1");
  assert.throws(() => office.read(), unverified);
  assert.throws(() => office.visit(), unverified);
  assert.throws(() => office.verify(prior), unverified);
});

test("A damaged company label cannot redirect data or block the neighboring office", (t) => {
  const { open, db } = fixture(t);
  const a = open(),
    b = open(MAPLE, maple);
  const mapleBinding = b.save({
    version: b.read().version,
    calendarId: "maple-main",
  });
  const destination = b.visit();
  a.save(main(a.read()));
  db.prepare(
    "UPDATE calendar_bindings SET company=? WHERE tenantId=? AND active=1",
  ).run(maple, CEDAR.tenantId);
  assert.throws(() => a.visit(), unverified);
  assert.throws(() => a.read(), unverified);
  assert.deepEqual(b.read(), mapleBinding);
  assert.deepEqual(b.visit(), destination);
  assert(b.verify(destination));
});
