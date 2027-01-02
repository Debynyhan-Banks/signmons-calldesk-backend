import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { calendarBindings } from "./calendar-store.mjs";
import { journeySessions } from "./journey.mjs";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";
import { journeyVisit } from "./visit-sample.mjs";

const cedar = "cedar-air";
const maple = "maple-air";
const missing = { status: 404, code: "NOT_FOUND" };
const unavailable = { status: 409, code: "SETUP_REQUIRED" };
const stale = { status: 409, code: "STALE" };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-pair-"));
  const opened = new Set();
  t.after(() => {
    for (const office of opened) office.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function open(company) {
    const direct = company === cedar;
    const context = { ...(direct ? CEDAR : MAPLE) };
    const store = openSetupStore(join(dir, "setup.sqlite"));
    const key = direct ? "a" : "c";
    const base = join(dir, company);
    const bindings = calendarBindings(store, context, { recovery: true });
    const decision = randomUUID();
    const sampleDay = () => ({
      control(db) {
        assert(db.isTransaction);
        return { paused: false, version: decision };
      },
    });
    const sessions = journeySessions(
      store,
      context,
      base,
      sampleDay,
      bindings,
      company,
    );
    const office = {
      file: base + "." + key,
      context,
      customer: (body) => sessions.handle(key, "homeowner", body),
      staff: (body) => sessions.handle(key, "office", body),
      wrongKey: () => sessions.handle(direct ? "c" : "a", "homeowner"),
      approve(changes = {}) {
        const { draft, revision } = store.read(context, company);
        const saved = store.save(context, company, {
          serviceId: "primary",
          expectedRevision: revision,
          draft: {
            ...draft,
            rule: key.toUpperCase(),
            calendarOwner: direct ? "crew-1" : null,
            requestContact: direct ? null : "office",
            ...changes,
          },
        });
        return store.approve(context, company, {
          serviceId: "primary",
          expectedRevision: saved.revision,
          acknowledged: true,
          tradeId: "hvac",
          templateId: "diagnostic-v1",
        }).approved;
      },
      select(calendarId) {
        return bindings.save(company, {
          version: bindings.read(company).version,
          calendarId,
        });
      },
      close() {
        sessions.close();
        store.close();
        opened.delete(office);
      },
    };
    opened.add(office);
    return office;
  }
  return open;
}

function verify(office) {
  return office.customer({
    action: "verify",
    version: office.customer().version,
    code: "246810",
  });
}

function confirm({ version, visit }) {
  return {
    action: "confirm",
    version,
    revision: visit.revision,
    accepted: true,
  };
}

function mapleReview(office) {
  const verified = verify(office);
  assert.throws(() => office.customer(confirm(verified)), stale);
  const request = office.customer({
    action: "request",
    version: verified.version,
    revision: verified.visit.revision,
  });
  assert.equal(request.reference, null);
  const review = office.staff({
    action: "approve",
    requestId: request.requestId,
    version: request.version,
  });
  assert.equal(review.state, "APPROVED");
  assert.equal(review.records, null);
  return review;
}

test("Maple checks its own address, zone and full 30 minutes of travel before offering the diagnostic", (t) => {
  const open = fixture(t);
  const approval = open(maple).approve();
  const { visit, available } = journeyVisit(approval, maple);
  assert.equal(visit.company, maple);
  assert.equal(visit.timeZone, "America/Chicago");
  assert.equal(visit.start, "2027-01-21T15:30:00.000Z");
  assert.equal(visit.end, "2027-01-21T17:00:00.000Z");
  assert(available(null));
  const end = "2027-01-21T17:31:00.000Z";
  assert.equal(
    available(null, [{ start: "2027-01-21T17:29:00.000Z", end }]),
    false,
  );
  assert.equal(
    available(null, [{ start: "2027-01-21T17:30:00.000Z", end }]),
    true,
  );
  for (const changed of [{ zip: "44113" }, { timeZone: "America/New_York" }]) {
    const bad = journeyVisit(
      { ...approval, terms: { ...approval.terms, ...changed } },
      maple,
    );
    assert.throws(() => bad.available(null));
  }
  assert.throws(() => journeyVisit(open(cedar).approve(), maple));
});

test("A comparison rechecks its trusted office and approved primary rule before opening or changing either visit", (t) => {
  const open = fixture(t);
  const a = open(cedar),
    c = open(maple);
  a.approve();
  c.approve({ rule: "A", calendarOwner: "crew-1", requestContact: null });
  assert.throws(c.customer, unavailable);
  c.approve();
  for (const office of [a, c]) assert.throws(office.wrongKey, missing);
  const before = c.customer();
  const body = { action: "verify", version: before.version, code: "246810" };
  const other = a.staff();
  Object.assign(c.context, CEDAR);
  assert.throws(c.staff, missing);
  assert.throws(() => c.customer(body), missing);
  Object.assign(c.context, MAPLE, { role: "viewer" });
  assert.throws(() => c.customer(body), { status: 403, code: "FORBIDDEN" });
  Object.assign(c.context, MAPLE);
  assert.deepEqual(c.customer(), before);
  assert.deepEqual(a.staff(), other);
});

test("Identical primary service names and revision numbers retain separate terms, destinations and receipts after restart", (t) => {
  const open = fixture(t);
  const a = open(cedar),
    c = open(maple);
  a.approve();
  c.approve();
  a.select("cedar-main");
  c.select("maple-overflow");
  const first = verify(a),
    second = mapleReview(c);
  assert.equal(first.visit.serviceName, second.visit.serviceName);
  assert.equal(first.visit.revision, second.visit.revision);
  assert.notEqual(first.color, second.color);
  assert.notEqual(first.exclusions, second.exclusions);
  assert.throws(() => a.customer(confirm(second)), stale);
  assert.throws(() => c.customer(confirm(first)), stale);
  a.customer(confirm(first));
  c.customer(confirm(second));
  const one = a.staff(),
    two = c.staff();
  assert.equal(one.calendarName, "Cedar service visits");
  assert.equal(two.calendarName, "Maple overflow");
  assert.equal(one.records.event.feeCents, 9900);
  assert.equal(two.records.event.feeCents, 12500);
  assert.notEqual(one.records.event.eventId, two.records.event.eventId);
  c.select("maple-main");
  c.approve({ feeCents: 13200 });
  a.close();
  c.close();
  const left = open(cedar),
    right = open(maple);
  assert.deepEqual(left.staff(), one);
  assert.deepEqual(right.staff(), { ...two, current: false });
  assert.throws(
    () =>
      right.customer({
        action: "cancel",
        version: two.version,
        reference: one.reference,
      }),
    stale,
  );
  right.customer({
    action: "cancel",
    version: two.version,
    reference: two.reference,
  });
  assert.equal(right.staff().calendarName, "Maple overflow");
  assert.equal(right.staff().records.event.state, "CANCELLED");
  assert.deepEqual(left.staff(), one);
});

test("A foreign event destination or an entire misplaced visit file stops readback without altering the other company", (t) => {
  const open = fixture(t);
  const a = open(cedar),
    c = open(maple);
  a.approve();
  c.approve();
  a.select("cedar-main");
  c.select("maple-main");
  a.customer(confirm(verify(a)));
  c.customer(confirm(mapleReview(c)));
  const original = a.staff();
  c.close();
  const db = new DatabaseSync(c.file);
  try {
    db.exec("UPDATE calendar_destination SET company='cedar-air'");
  } finally {
    db.close();
  }
  const damaged = open(maple);
  assert.throws(damaged.staff, /Unverified journey/);
  assert.throws(damaged.customer, /Unverified journey/);
  damaged.close();
  a.close();
  copyFileSync(a.file, c.file);
  const mixed = open(maple);
  assert.throws(mixed.customer, /Unverified journey/);
  assert.throws(mixed.staff, /Unverified journey/);
  assert.deepEqual(open(cedar).staff(), original);
});
