import assert from "node:assert/strict";
import { once } from "node:events";
import {
  copyFileSync,
  mkdtempSync,
  rmSync,
  renameSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { comparisonPreview } from "./comparison-preview.mjs";
import { reschedulePreview } from "./reschedule-preview.mjs";
import { externalPreview } from "./external-preview.mjs";
import { rescheduleVisit } from "./visit-sample.mjs";
import { sampleApprovals } from "./eligibility-preview.mjs";
import { CEDAR, MAPLE } from "./setup-store.mjs";

const cedar = "cedar-air",
  maple = "maple-air";
const visit = (company, view = "homeowner") =>
  "/api/company-demo/" + company + "/" + view;
const calendar = (company) => "/api/calendar-demo/" + company;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-companies-"));
  const servers = new Set();
  async function stop() {
    for (const server of servers) {
      const done = once(server, "close");
      server.close();
      await done;
    }
    servers.clear();
  }
  t.after(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });
  async function open(company, context) {
    const server = (
      company === "external"
        ? externalPreview(dir, context)
        : company === "reschedule"
          ? reschedulePreview(dir, context)
          : comparisonPreview(dir, company, context)
    ).listen(0, "127.0.0.1");
    servers.add(server);
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    return async (path, body, status = 200, method = body ? "POST" : "GET") => {
      const response = await fetch(origin + path, {
        method,
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, status, method + " " + path);
      assert.equal(response.headers.get("cache-control"), "no-store");
      if ([customer, desk].includes(path) && status === 200)
        assert.equal(
          response.headers.get("booknow-calendar-demo"),
          company === "external" ? "1" : null,
        );
      return response.json();
    };
  }
  function alter(sql) {
    const db = new DatabaseSync(join(dir, "setup.sqlite"));
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  }
  return { dir, open, stop, alter };
}

const verify = ({ version }) => ({ version, action: "verify", code: "246810" });
const confirm = ({ version, visit }) => ({
  version,
  action: "confirm",
  revision: visit.revision,
  accepted: true,
});
const pause = ({ version, officeVersion }, action = "pause") => ({
  action,
  version,
  officeVersion,
});

test("Paired office identity is checked for every request including cached visits and settings", async (t) => {
  const { open } = fixture(t);
  const context = { ...CEDAR };
  const call = await open(cedar, context);
  const neighbor = await open(maple);
  const own = await call(visit(cedar));
  const other = await neighbor(visit(maple));
  const settings = await call(calendar(cedar));
  assert.equal(own.visit.serviceName, other.visit.serviceName);
  assert.equal(own.visit.revision, other.visit.revision);
  assert.equal(own.notice, null);
  for (const path of [
    calendar(maple),
    visit(maple),
    visit(maple, "office"),
    "/api/day-demo/cedar-air/office",
    "/api/journey-demo/cedar-air/a/homeowner",
    "/api/setup/cedar-air",
    "/api/setup/maple-air",
  ]) {
    assert.deepEqual(await call(path, undefined, 404), { code: "NOT_FOUND" });
    assert.deepEqual(await call(path, verify(other), 404), {
      code: "NOT_FOUND",
    });
  }
  await call(visit(cedar), verify(other), 409);
  await call(visit(cedar), { ...verify(own), company: maple }, 400);
  await call(
    calendar(cedar),
    { calendarId: "maple-main", version: settings.version },
    404,
    "PUT",
  );
  for (const revoked of [
    { role: "viewer" },
    { impersonatedTenantId: MAPLE.tenantId },
    { ...MAPLE },
  ]) {
    Object.assign(context, CEDAR, { impersonatedTenantId: null }, revoked);
    const status = revoked.tenantId ? 404 : 403;
    await call(visit(cedar), undefined, status);
    await call(visit(cedar, "office"), undefined, status);
    await call(visit(cedar), verify(own), status);
    await call(calendar(cedar), pause(settings), status);
    await call(calendar(cedar), undefined, status);
  }
  Object.assign(context, CEDAR);
  assert.deepEqual(await call(visit(cedar)), own);
  assert.deepEqual(await call(calendar(cedar)), settings);
  assert.deepEqual(await neighbor(visit(maple)), other);
});

test("An isolated Cedar outage leaves Maple requests, booking, notice and recovery intact", async (t) => {
  const { open, stop } = fixture(t);
  const c = await open(cedar),
    m = await open(maple);
  const left = calendar(cedar),
    right = calendar(maple);
  const a = visit(cedar),
    b = visit(maple),
    desk = visit(maple, "office");
  const hold = await c(left, pause(await c(left)));
  const off = await c(left, { action: "disconnect", version: hold.version });
  const terms = await m(b);
  assert.equal(terms.available, true);
  const checked = await m(b, verify(terms));
  await m(b, confirm(checked), 409);
  const requested = await m(b, {
    version: checked.version,
    action: "request",
    revision: checked.visit.revision,
  });
  assert.equal(requested.reference, null);
  assert.equal(
    requested.notice,
    "Maple Air · Heating & cooling diagnostic request " +
      requested.requestId +
      " received. No time is reserved.",
  );
  const approved = await m(desk, {
    action: "approve",
    version: requested.version,
    requestId: requested.requestId,
  });
  assert.equal(approved.records, null);
  assert.match(approved.notice, /approved\. No time is reserved/);
  const booked = await m(b, confirm(approved));
  assert.equal(booked.state, "BOOKED");
  for (const part of [
    "Maple Air",
    "Heating & cooling diagnostic",
    booked.reference,
    "9:30 AM Central",
    "$125",
  ])
    assert(booked.notice.includes(part), part);
  assert.doesNotMatch(
    JSON.stringify(booked),
    /Cedar|Eastern|44113|Robin Vale|maple-overflow|calendarId|officeVersion/,
  );
  const receipt = await m(desk);
  assert.equal(receipt.calendarName, "Maple overflow");
  assert.equal(receipt.notice, booked.notice);
  assert.equal(receipt.records.event.reference, booked.reference);
  const previous = await m(right);
  await stop();
  const cedarAgain = await open(cedar),
    mapleAgain = await open(maple);
  assert.deepEqual(await cedarAgain(left), off);
  const blocked = await cedarAgain(a);
  assert(blocked.bookingSuspended && blocked.paused && !blocked.available);
  const restored = await cedarAgain(left, {
    version: off.version,
    action: "reconnect",
    calendarId: "cedar-overflow",
  });
  await cedarAgain(left, pause(off, "resume"), 409);
  assert.equal((await cedarAgain(a)).paused, true);
  await cedarAgain(left, pause(restored, "resume"));
  assert.equal((await cedarAgain(a)).available, true);
  assert.deepEqual(await mapleAgain(right), previous);
  assert.deepEqual(await mapleAgain(desk), receipt);
  assert.deepEqual(await mapleAgain(b, confirm(approved)), booked);
});

test("An inconsistent office cannot commit a change or manufacture a successful pause", async (t) => {
  const { open, alter } = fixture(t);
  const call = await open(cedar),
    other = await open(maple);
  const path = calendar(cedar);
  const unchanged = await call(path),
    neighbor = await other(calendar(maple));
  alter(
    "CREATE TRIGGER skip BEFORE UPDATE ON comparison_offices BEGIN SELECT RAISE(IGNORE); END",
  );
  await call(path, pause(unchanged), 503);
  assert.deepEqual(await call(path), unchanged);
  alter(
    "DROP TRIGGER skip; CREATE TABLE original AS SELECT * FROM comparison_offices; UPDATE comparison_offices SET approval='{}' WHERE company='cedar-air'",
  );
  await call(path, { version: unchanged.version, action: "disconnect" }, 503);
  await call(visit(cedar), undefined, 503);
  assert.deepEqual(await other(calendar(maple)), neighbor);
  alter(
    "UPDATE comparison_offices SET approval=(SELECT approval FROM original WHERE company='cedar-air') WHERE company='cedar-air'",
  );
  assert.deepEqual(await call(path), unchanged);
});

test("A partial stopped copy cannot reopen a lost booking or replace its neighbor’s office", async (t) => {
  const { open, stop, dir } = fixture(t);
  const call = await open(cedar);
  const other = await open(maple);
  const path = visit(cedar);
  const ready = await call(path);
  const booked = await call(path, confirm(await call(path, verify(ready))));
  assert.equal(booked.state, "BOOKED");
  const neighbor = await other(visit(maple));
  await stop();
  const file = join(dir, "cedar-air.sqlite.a");
  renameSync(file, file + ".held");
  assert.throws(
    () => comparisonPreview(dir, cedar),
    /Missing saved comparison/,
  );
  assert.equal(existsSync(file), false);
  assert.deepEqual(await (await open(maple))(visit(maple)), neighbor);
  renameSync(file + ".held", file);
  assert.deepEqual(await (await open(cedar))(path), booked);
  await stop();
  const setup = join(dir, "setup.sqlite");
  renameSync(setup, setup + ".held");
  assert.throws(
    () => comparisonPreview(dir, maple),
    /Missing comparison setup/,
  );
  assert.equal(existsSync(setup), false);
});

const customer = visit(cedar);
const desk = visit(cedar, "office");
const settings = calendar(cedar);
async function reserve(call) {
  const verified = await call(customer, verify(await call(customer)));
  return call(customer, confirm(verified));
}
function change({ move, version, reference, visit }) {
  return {
    action: "move",
    version,
    reference,
    revision: visit.revision,
    start: move.alternative.start,
    accepted: true,
    code: "246810",
    officeVersion: move.officeVersion,
    calendarVersion: move.calendarVersion,
  };
}

test("The later day checks Cedar's approved coverage, crew, address and final minute of travel", () => {
  const approved = sampleApprovals(cedar).find(
    (row) => row.company === cedar && row.serviceId === "primary",
  ).approved;
  const { visit, available } = rescheduleVisit(approved);
  assert.equal(visit.start, "2027-01-19T14:30:00.000Z");
  assert.equal(visit.end, "2027-01-19T15:30:00.000Z");
  assert.equal(available(null), true);
  assert.equal(
    available(null, [
      { start: "2027-01-19T15:59:00.000Z", end: "2027-01-19T16:00:00.000Z" },
    ]),
    false,
  );
  assert.equal(
    available(null, [
      { start: "2027-01-19T16:00:00.000Z", end: "2027-01-19T16:01:00.000Z" },
    ]),
    true,
  );
  for (const patch of [{ zip: "60601" }, { calendarOwner: "other" }]) {
    const other = rescheduleVisit({
      ...approved,
      terms: { ...approved.terms, ...patch },
    });
    assert.throws(() => other.available(null), /Ineligible/);
  }
});

test("A reviewed move cannot change identity, cross offices, bypass a pause or silently switch calendars", async (t) => {
  const { open, stop, dir } = fixture(t);
  const context = { ...CEDAR };
  const call = await open("reschedule", context);
  const booked = await reserve(call);
  const body = change(booked);
  const original = await call(desk);
  assert.equal(original.move.reminder.due, "2027-01-11T14:30:00.000Z");
  await call(visit(maple), body, 404);
  await call(desk, body, 400);
  await call(customer, { ...body, code: "000000" }, 409);
  await call(customer, { ...body, revision: body.revision + 1 }, 409);
  await call(
    customer,
    {
      ...body,
      reference:
        "BN-" + (body.reference === "BN-00000000" ? "11111111" : "00000000"),
    },
    409,
  );
  await call(customer, { ...body, feeCents: 0 }, 400);
  context.role = "viewer";
  await call(customer, body, 403);
  Object.assign(context, CEDAR);
  assert.deepEqual(await call(desk), original);
  const hold = await call(settings, pause(await call(settings)));
  await call(customer, body, 409);
  assert.equal((await call(customer)).move.alternative, null);
  await call(settings, pause(hold, "resume"));
  await call(customer, body, 409);
  const next = change(await call(customer));
  const offline = await call(settings, {
    action: "disconnect",
    version: next.calendarVersion,
  });
  await call(customer, next, 409);
  assert.equal((await call(customer)).move.alternative, null);
  const different = await call(settings, {
    action: "reconnect",
    version: offline.version,
    calendarId: "cedar-overflow",
  });
  assert.equal((await call(customer)).move.alternative, null);
  await call(customer, { ...next, calendarVersion: different.version }, 409);
  await call(
    settings,
    { version: different.version, calendarId: "cedar-main" },
    200,
    "PUT",
  );
  await call(customer, next, 409);
  const fresh = await call(customer);
  assert.deepEqual(fresh.visit, booked.visit);
  assert.deepEqual(fresh.move.reminder, booked.move.reminder);
  assert.deepEqual((await call(desk)).records, original.records);
  const move = change(fresh);
  const moved = await call(customer, move);
  assert.equal(moved.reference, booked.reference);
  assert.equal(moved.visit.start, move.start);
  assert.equal(moved.move.reminder.due, "2027-01-18T14:30:00.000Z");
  assert.match(moved.notice, /Jan 19, 2027/);
  assert.doesNotMatch(
    JSON.stringify(moved),
    /jobId|eventId|246810|calendarId|ownerId/,
  );
  await stop();
  assert.throws(() => comparisonPreview(dir, cedar), /Wrong saved office/);
  const reopened = await open("reschedule");
  assert.deepEqual(await reopened(customer, move), moved);
  const now = await reopened(desk);
  assert.equal(now.calendarName, original.calendarName);
  for (const [key, record] of Object.entries(now.records)) {
    assert.deepEqual(record, {
      ...original.records[key],
      start: move.start,
      end: moved.visit.end,
    });
  }
  const cancelled = await reopened(customer, {
    action: "cancel",
    reference: moved.reference,
    version: moved.version,
  });
  assert.equal(cancelled.move.reminder, null);
  assert.deepEqual(await reopened(customer, move), cancelled);
});

test("A changed approval or a missing ledger never turns a booked visit into a new opening", async (t) => {
  const { open, stop, dir, alter } = fixture(t);
  const call = await open("reschedule");
  const booked = await reserve(call);
  alter(
    "CREATE TABLE backup AS SELECT * FROM comparison_offices; UPDATE comparison_offices SET approval='{}'",
  );
  await call(customer, change(booked), 503);
  alter("UPDATE comparison_offices SET approval=(SELECT approval FROM backup)");
  assert.deepEqual(await call(customer), booked);
  await stop();
  const file = join(dir, "cedar-air.sqlite.a");
  renameSync(file, file + ".held");
  assert.throws(() => reschedulePreview(dir), /Missing saved comparison/);
  assert.equal(existsSync(file), false);
  renameSync(file + ".held", file);
  assert.deepEqual(await (await open("reschedule"))(customer), booked);
  const original = fixture(t);
  const legacy = await original.open(cedar);
  const before = await reserve(legacy);
  assert.equal(Object.hasOwn(before, "move"), false);
  await legacy(customer, change(booked), 400);
  await original.stop();
  assert.throws(() => reschedulePreview(original.dir), /Wrong saved office/);
  assert.deepEqual(await (await original.open(cedar))(customer), before);
});

const simulate = ({ version, reference }, action = "editEvent") => ({
  action,
  version,
  reference,
});
const pending = ({ version, reference }) => ({
  state: "REVIEW",
  version,
  reference,
  notice: null,
});

test("Only the matching office can simulate an external change, including after a cached read", async (t) => {
  const { open, stop, dir } = fixture(t);
  const context = { ...CEDAR };
  const call = await open("external", context);
  assert.equal((await call(desk)).external, null);
  const booked = await reserve(call);
  assert.equal(Object.hasOwn(booked, "external"), false);
  const original = await call(desk);
  const { start, end } = booked.visit;
  assert.deepEqual(original.external, { status: "MATCHED", start, end });
  const edit = simulate(original);
  await call(customer, edit, 400);
  await call(visit(maple, "office"), edit, 404);
  await call(desk, { ...edit, calendarId: "cedar-main" }, 400);
  await call(desk, { ...edit, start }, 400);
  await call(
    desk,
    {
      ...edit,
      reference:
        edit.reference === "BN-12345678" ? "BN-12345679" : "BN-12345678",
    },
    409,
  );
  context.role = "viewer";
  await call(desk, edit, 403);
  Object.assign(context, MAPLE);
  await call(desk, edit, 404);
  Object.assign(context, CEDAR);
  assert.deepEqual(await call(desk), original);
  await stop();
  assert.throws(() => reschedulePreview(dir), /Wrong saved office/);
  assert.throws(() => comparisonPreview(dir, cedar), /Wrong saved office/);
  const old = fixture(t);
  const legacy = await old.open("reschedule");
  const previous = await reserve(legacy);
  await legacy(desk, simulate(previous), 400);
  await old.stop();
  assert.throws(() => externalPreview(old.dir), /Wrong saved office/);
  assert.deepEqual(await (await old.open("reschedule"))(customer), previous);
});

test("Outside edits follow the original calendar and never confirm a stale move or cancel", async (t) => {
  const { open, stop } = fixture(t);
  const call = await open("external");
  const booked = await reserve(call);
  const original = await call(desk);
  const other = await call(
    settings,
    { version: booked.move.calendarVersion, calendarId: "cedar-overflow" },
    200,
    "PUT",
  );
  const held = await call(settings, pause(other));
  const offline = await call(settings, {
    action: "disconnect",
    version: held.version,
  });
  const edited = await call(desk, simulate(original));
  assert.notEqual(edited.version, booked.version);
  assert.deepEqual(edited, {
    ...pending(edited),
    reference: booked.reference,
    records: original.records,
    calendarName: "Cedar service visits",
    external: {
      status: "EDITED",
      start: "2027-01-12T15:30:00.000Z",
      end: "2027-01-12T16:30:00.000Z",
    },
  });
  assert.deepEqual(await call(customer), pending(edited));
  assert.deepEqual(await call(desk), edited);
  assert.deepEqual(await call(settings), offline);
  for (const body of [
    change(booked),
    { action: "cancel", reference: booked.reference, version: booked.version },
    confirm(booked),
  ]) {
    assert.deepEqual(await call(customer, body, 409), {
      code: "CALENDAR_REVIEW",
    });
  }
  const reconnect = await call(settings, {
    action: "reconnect",
    version: offline.version,
    calendarId: "cedar-main",
  });
  await call(settings, pause(reconnect, "resume"));
  assert.deepEqual(await call(desk), edited);
  await call(desk, simulate(original, "deleteEvent"), 409);
  const deleted = await call(desk, simulate(edited, "deleteEvent"));
  assert.notEqual(deleted.version, edited.version);
  assert.deepEqual(deleted, {
    ...edited,
    version: deleted.version,
    external: { status: "DELETED", start: null, end: null },
  });
  await stop();
  const again = await open("external");
  assert.deepEqual(await again(customer), pending(deleted));
  assert.deepEqual(await again(desk), deleted);
});

test("Deleting a moved event cannot release the visit or replay its confirmation after restart", async (t) => {
  const { open, stop, dir } = fixture(t);
  const call = await open("external");
  const verified = await call(customer, verify(await call(customer)));
  const booked = await call(customer, confirm(verified));
  const moved = await call(customer, change(booked));
  const original = await call(desk);
  assert.deepEqual(original.external, {
    status: "MATCHED",
    start: moved.visit.start,
    end: moved.visit.end,
  });
  await call(desk, simulate(booked), 409);
  const deleted = await call(desk, simulate(original, "deleteEvent"));
  assert.equal(deleted.external.status, "DELETED");
  assert.deepEqual(deleted.records, original.records);
  await stop();
  const again = await open("external");
  for (const body of [
    confirm(verified),
    change(booked),
    { action: "cancel", reference: moved.reference, version: deleted.version },
  ]) {
    assert.deepEqual(await again(customer, body, 409), {
      code: "CALENDAR_REVIEW",
    });
  }
  assert.deepEqual(await again(customer), pending(deleted));
  assert.deepEqual(await again(desk), deleted);
  await stop();
  const ledger = join(dir, "cedar-air.sqlite.a");
  renameSync(ledger, ledger + ".held");
  assert.throws(() => externalPreview(dir), /Missing saved comparison/);
  assert(!existsSync(ledger));
  renameSync(ledger + ".held", ledger);
  assert.deepEqual(await (await open("external"))(desk), deleted);
});

test("An office pause protects a moved visit from an older cancellation and keeps the canceled time closed", async (t) => {
  const { open, stop } = fixture(t);
  const first = await open("external");
  const booked = await reserve(first);
  const office = await open("external");
  const before = await office(desk);
  const move = change(booked);
  const cancel = ({ reference, version }) => ({
    action: "cancel",
    reference,
    version,
  });

  // An office decision changes independently of the visit version.
  const held = await office(settings, pause(await office(settings)));
  assert.deepEqual(await first(customer, move, 409), { code: "PAUSED" });
  assert.deepEqual((await office(desk)).records, before.records);
  await office(settings, pause(held, "resume"));
  assert.deepEqual(await first(customer, move, 409), { code: "STALE" });
  const fresh = await first(customer);
  assert.equal(fresh.version, booked.version);
  assert.deepEqual(fresh.move.reminder, booked.move.reminder);

  // Move before the next pause. Only an agreement on this date can cancel it.
  const accepted = change(fresh);
  const moved = await first(customer, accepted);
  await office(settings, pause(await office(settings)));
  assert.deepEqual(await first(customer, cancel(booked), 409), {
    code: "STALE",
  });
  const current = await office(desk);
  assert.equal(current.paused, true);
  assert.equal(current.records.job.jobId, before.records.job.jobId);
  assert.equal(current.records.job.start, accepted.start);
  assert.equal(current.external.start, accepted.start);
  assert.equal(current.move.reminder.due, "2027-01-18T14:30:00.000Z");
  const canceled = await first(customer, cancel(moved));
  assert.equal(canceled.state, "CANCELLED");
  assert.equal(canceled.available, false);
  assert.equal(canceled.move.reminder, null);
  await stop();
  const reopened = await open("external");
  assert.deepEqual(await reopened(customer, accepted), canceled);
  assert.deepEqual(await reopened(customer, cancel(moved)), canceled);
  const final = await reopened(desk);
  assert.equal(final.records.event.eventId, before.records.event.eventId);
  assert.equal(final.records.event.state, "CANCELLED");
  assert.equal(final.external, null);
  assert.equal(final.move.reminder, null);
  assert.equal(final.available, false);
});

test("Losing the review file after startup never recreates an opening or serves a cached receipt", async (t) => {
  const { open, stop, dir } = fixture(t);
  const call = await open("external");
  const booked = await reserve(call);
  const held = await call(desk, simulate(booked));
  await stop();
  const again = await open("external");
  const file = join(dir, "cedar-air.sqlite.a");
  // Both before and after the first request opens the saved visit.
  for (let n = 0; n < 2; n++) {
    renameSync(file, file + ".held");
    await again(customer, undefined, 503);
    await again(desk, undefined, 503);
    await again(desk, simulate(held, "deleteEvent"), 503);
    assert(!existsSync(file));
    copyFileSync(file + ".held", file);
    await again(customer, undefined, 503);
    await again(settings, undefined, 503);
    rmSync(file);
    renameSync(file + ".held", file);
    assert.deepEqual(await again(desk), held);
    assert.deepEqual(await again(customer), pending(held));
  }
  const setup = join(dir, "setup.sqlite");
  renameSync(setup, setup + ".held");
  await again(customer, undefined, 503);
  await again(settings, undefined, 503);
  renameSync(setup + ".held", setup);
  assert.deepEqual(await again(desk), held);
});
