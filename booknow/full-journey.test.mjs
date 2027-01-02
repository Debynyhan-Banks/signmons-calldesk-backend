// Exercise both existing office policies in one isolated setup. No saved
// preview, provider, calendar or contact address is used by these tests.
import assert from "node:assert/strict";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { comparisonPreview } from "./comparison-preview.mjs";

const cedar = "cedar-air",
  maple = "maple-air";
const full = { fullJourney: true };
const verify = ({ version }) => ({ version, action: "verify", code: "246810" });
const confirm = ({ version, visit }) => ({
  version,
  action: "confirm",
  accepted: true,
  revision: visit.revision,
});
const cancel = ({ version, reference }) => ({
  version,
  reference,
  action: "cancel",
});

function fixture(t) {
  const root = fileURLToPath(new URL("../tmp/", import.meta.url));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(root, "full-journey-test-"));
  const servers = [];
  async function stop() {
    for (const server of servers.splice(0)) {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
  }
  t.after(async () => {
    await stop();
    rmSync(dir, { force: true, recursive: true });
  });
  async function open(company, mode = full) {
    const server = comparisonPreview(dir, company, undefined, mode).listen(
      0,
      "127.0.0.1",
    );
    servers.push(server);
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    return async (view = "homeowner", body, status = 200, slug = company) => {
      const url =
        view === "calendar"
          ? "/api/calendar-demo/" + slug
          : "/api/company-demo/" + slug + "/" + view;
      const response = await fetch(origin + url, {
        method: body ? "POST" : "GET",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
      });
      const result = await response.json();
      assert.equal(response.status, status, url + " " + JSON.stringify(result));
      assert.equal(response.headers.get("cache-control"), "no-store");
      if (status === 200 && view !== "calendar" && mode === full)
        assert.equal(
          response.headers.get("booknow-calendar-demo"),
          company === cedar ? "1" : null,
        );
      return result;
    };
  }
  return { open, stop, dir };
}

function counts(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return ["bookings", "jobs", "calendar_events"].map(
      (table) => db.prepare("SELECT count(*) AS n FROM " + table).get().n,
    );
  } finally {
    db.close();
  }
}

test("Offline Maple can take one request while Cedar books, moves and cancels a single visit", async (t) => {
  const { open, stop, dir } = fixture(t);
  // Launch request-only first. Cedar still needs the full move and calendar tables.
  const m = await open(maple),
    c = await open(cedar);
  const initial = await m("calendar");
  const offline = await m("calendar", {
    action: "disconnect",
    version: initial.version,
  });
  const ready = await m("homeowner", verify(await m()));
  assert.equal(ready.bookingSuspended, true);
  assert.equal(ready.available, false);
  const request = {
    action: "request",
    version: ready.version,
    revision: ready.visit.revision,
  };
  const pending = await m("homeowner", request);
  assert.deepEqual(await m("homeowner", request), pending);
  assert.match(pending.notice, /No time is reserved/);
  const approved = await m("office", {
    action: "approve",
    requestId: pending.requestId,
    version: pending.version,
  });
  assert.equal(approved.records, null);
  assert.deepEqual(await m("homeowner", confirm(approved), 409), {
    code: "PAUSED",
  });
  const direct = await c("homeowner", verify(await c()));
  const booking = confirm(direct);
  const booked = await c("homeowner", booking);
  const original = await c("office");
  assert.equal(original.calendarName, "Cedar service visits");
  assert.equal(original.visit.feeCents, 9900);
  const move = {
    action: "move",
    version: booked.version,
    reference: booked.reference,
    revision: booked.visit.revision,
    start: booked.move.alternative.start,
    accepted: true,
    code: "246810",
    officeVersion: booked.move.officeVersion,
    calendarVersion: booked.move.calendarVersion,
  };
  const moved = await c("homeowner", move);
  assert.equal(moved.reference, booked.reference);
  assert.equal(moved.visit.start, "2027-01-19T14:30:00.000Z");
  assert.equal(moved.move.reminder.due, "2027-01-18T14:30:00.000Z");
  assert.deepEqual(await c("homeowner", booking), moved);
  assert.deepEqual(await c("homeowner", cancel(booked), 409), {
    code: "STALE",
  });
  const changed = await c("office");
  for (const [key, record] of Object.entries(original.records))
    assert.deepEqual(changed.records[key], {
      ...record,
      start: moved.visit.start,
      end: moved.visit.end,
    });
  assert.equal(changed.external.status, "MATCHED");
  assert.equal(changed.external.start, moved.visit.start);
  assert.deepEqual(await m("office"), approved);
  assert.deepEqual(await m("calendar"), offline);
  await stop();
  const a = await open(cedar),
    b = await open(maple);
  assert.deepEqual(await a("homeowner", move), moved);
  assert.deepEqual(await b("office"), approved);
  const reconnected = await b("calendar", {
    action: "reconnect",
    version: offline.version,
    calendarId: "maple-overflow",
  });
  assert.equal(reconnected.connected, true);
  assert.deepEqual(await b("homeowner", confirm(approved), 409), {
    code: "STALE",
  });
  const restored = await b("office");
  assert.equal(restored.requestId, pending.requestId);
  assert.equal(restored.records, null);
  assert.match(restored.notice, /approved\. No time is reserved/);
  assert.deepEqual(await a("office"), changed);
  const cancelled = await a("homeowner", cancel(moved));
  assert.equal(cancelled.state, "CANCELLED");
  assert.equal(cancelled.move.reminder, null);
  assert.deepEqual(await a("homeowner", booking), cancelled);
  const closed = await a("office");
  assert.equal(closed.external, null);
  assert.equal(closed.records.event.eventId, original.records.event.eventId);
  assert.deepEqual(await b("office"), restored);
  assert.deepEqual(counts(join(dir, "cedar-air.sqlite.a")), [1, 1, 1]);
  assert.deepEqual(counts(join(dir, "maple-air.sqlite.c")), [0, 0, 0]);
});

test("Each listener exposes its own decisions and retains its own supported edits", async (t) => {
  const { open } = fixture(t);
  const c = await open(cedar),
    m = await open(maple);
  const ready = await c("homeowner", verify(await c()));
  const receipt = await c("homeowner", confirm(ready));
  const untouched = await m("office");
  assert.equal(Object.hasOwn(untouched, "move"), false);
  assert.equal(Object.hasOwn(untouched, "external"), false);
  for (const [call, other] of [
    [c, maple],
    [m, cedar],
  ])
    for (const view of ["homeowner", "office", "calendar"])
      assert.deepEqual(await call(view, undefined, 404, other), {
        code: "NOT_FOUND",
      });
  const event = { ...cancel(receipt), action: "editEvent" };
  await m("office", event, 400);
  await m(
    "homeowner",
    {
      ...confirm(receipt),
      action: "move",
      reference: receipt.reference,
      code: "246810",
      start: receipt.move.alternative.start,
      officeVersion: receipt.move.officeVersion,
      calendarVersion: receipt.move.calendarVersion,
    },
    400,
  );
  await m("homeowner", cancel(receipt), 409);
  const held = await c("office", event);
  assert.equal(held.external.status, "EDITED");
  assert.deepEqual(await c(), {
    state: "REVIEW",
    reference: receipt.reference,
    version: held.version,
    notice: null,
  });
  assert.deepEqual(await c("homeowner", cancel(receipt), 409), {
    code: "CALENDAR_REVIEW",
  });
  assert.deepEqual(await m("office"), untouched);
});

test("An incompatible preview cannot open a saved full journey or be converted into one", async (t) => {
  const run = fixture(t);
  const cedarOffice = await run.open(cedar);
  const original = await cedarOffice("office");
  await run.stop();
  for (const mode of [
    {},
    { reschedule: true },
    { reschedule: true, external: true },
  ]) {
    assert.throws(
      () => comparisonPreview(run.dir, cedar, undefined, mode),
      /Wrong saved office/,
    );
    const legacy = fixture(t);
    await legacy.open(cedar, mode);
    await legacy.stop();
    assert.throws(
      () => comparisonPreview(legacy.dir, cedar, undefined, full),
      /Wrong saved office/,
    );
  }
  assert.throws(
    () =>
      comparisonPreview(run.dir, cedar, undefined, {
        ...full,
        reschedule: true,
      }),
    /Choose one/,
  );
  assert.deepEqual(await (await run.open(cedar))("office"), original);
});

test("A replaced or missing visit file cannot reopen a time even on restart", async (t) => {
  const run = fixture(t);
  const a = await run.open(cedar),
    b = await run.open(maple);
  const booked = await a(
    "homeowner",
    confirm(await a("homeowner", verify(await a()))),
  );
  const untouched = await b("office");
  await run.stop();
  const other = fixture(t);
  await other.open(cedar);
  await other.stop();
  const ledger = join(run.dir, "cedar-air.sqlite.a");
  renameSync(ledger, ledger + ".held");
  assert.throws(
    () => comparisonPreview(run.dir, cedar, undefined, full),
    /Missing saved comparison/,
  );
  assert(!existsSync(ledger));
  renameSync(join(other.dir, "cedar-air.sqlite.a"), ledger);
  assert.throws(
    () => comparisonPreview(run.dir, cedar, undefined, full),
    /Wrong saved visit/,
  );
  assert.deepEqual(await (await run.open(maple))("office"), untouched);
  renameSync(ledger + ".held", ledger);
  assert.deepEqual(await (await run.open(cedar))(), booked);
});
