import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, renameSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { comparisonPreview } from "./comparison-preview.mjs";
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
    const server = comparisonPreview(dir, company, context).listen(
      0,
      "127.0.0.1",
    );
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
