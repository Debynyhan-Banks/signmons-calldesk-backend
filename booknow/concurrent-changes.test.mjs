import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import { externalPreview } from "./external-preview.mjs";

async function withServer(dir, run) {
  const server = externalPreview(dir).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  async function call(view, body) {
    const response = await fetch(
      origin + "/api/company-demo/cedar-air/" + view,
      {
        method: body ? "POST" : "GET",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      },
    );
    return { status: response.status, data: await response.json() };
  }
  async function ok(view, body) {
    const { status, data } = await call(view, body);
    assert.equal(status, 200);
    return data;
  }
  try {
    return await run({ server, call, ok });
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
}

// Separate HTTP servers, event loops and SQLite connections share one visit.
// Each writer reads the original receipt. Hold all four POSTs at entry to
// the request handler so a slow worker cannot miss the race.
if (!isMainThread) {
  const { dir, gate, index, change, before } = workerData;
  const result = await withServer(dir, async ({ server, ok, call }) => {
    assert.deepEqual(await ok(change.view), before);
    server.prependOnceListener("request", () => {
      parentPort.postMessage("waiting");
      assert.notEqual(Atomics.wait(gate, index, 0, 10000), "timed-out");
    });
    return call(change.view, change.body);
  });
  parentPort.postMessage(result);
}

async function race(dir, visits, changes, first) {
  const gate = new Int32Array(new SharedArrayBuffer(4 * changes.length));
  const workers = changes.map(
    (change, index) =>
      new Worker(new URL(import.meta.url), {
        workerData: { dir, gate, index, change, before: visits[change.view] },
      }),
  );
  const receive = async (worker) =>
    (await once(worker, "message", { signal: AbortSignal.timeout(15000) }))[0];
  function release(index) {
    Atomics.store(gate, index, 1);
    Atomics.notify(gate, index);
  }
  try {
    for (const state of await Promise.all(workers.map(receive)))
      assert.equal(state, "waiting");
    // One free race plus each possible outcome independently of scheduling.
    const replies = workers.map(async (worker, index) => {
      const response = await receive(worker);
      if (index === first) {
        assert.equal(response.status, 200);
        for (const i of workers.keys()) if (i !== first) release(i);
      }
      return response;
    });
    if (first === null) for (const i of workers.keys()) release(i);
    else release(first);
    return await Promise.all(replies);
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}

async function reserve({ ok }) {
  const ready = await ok("homeowner");
  const verified = await ok("homeowner", {
    action: "verify",
    version: ready.version,
    code: "246810",
  });
  const homeowner = await ok("homeowner", {
    action: "confirm",
    version: verified.version,
    revision: verified.visit.revision,
    accepted: true,
  });
  const office = await ok("office");
  assert.equal(homeowner.state, "BOOKED");
  assert.equal(homeowner.visit.start, "2027-01-12T14:30:00.000Z");
  assert.equal(homeowner.move.alternative.start, "2027-01-19T14:30:00.000Z");
  assert.equal(office.version, homeowner.version);
  return { homeowner, office };
}

function requests({ version, reference, visit, move }, action) {
  const key = { version, reference };
  const reschedule = {
    view: "homeowner",
    body: {
      ...key,
      action: "move",
      revision: visit.revision,
      accepted: true,
      code: "246810",
      start: move.alternative.start,
      officeVersion: move.officeVersion,
      calendarVersion: move.calendarVersion,
    },
  };
  // Two tabs accepted the same offered time for one household.
  return [
    reschedule,
    reschedule,
    { view: "office", body: { ...key, action } },
    { view: "homeowner", body: { ...key, action: "cancel" } },
  ];
}

function checkLedger(dir, original, final, action) {
  const moved = final.state === "BOOKED";
  const cancelled = final.state === "CANCELLED";
  const saved = cancelled ? "CANCELLED" : "BOOKED";
  const time = moved
    ? original.move.alternative
    : {
        start: original.visit.start,
        end: original.visit.end,
      };
  const { reference, records } = original;
  const { eventId, jobId } = records.event;
  const db = new DatabaseSync(join(dir, "cedar-air.sqlite.a"), {
    readOnly: true,
  });
  try {
    const rows = (sql) =>
      db
        .prepare(sql)
        .all()
        .map((row) => ({ ...row }));
    for (const [key, table] of [
      ["booking", "bookings"],
      ["job", "jobs"],
      ["event", "calendar_events"],
    ]) {
      assert.deepEqual(final.records[key], {
        ...records[key],
        ...time,
        state: saved,
      });
      assert.deepEqual(
        rows("SELECT reference, jobId, start, end, state, crew FROM " + table),
        [{ reference, jobId, ...time, state: saved, crew: "crew-1" }],
      );
    }
    const removed =
      cancelled || (final.state === "REVIEW" && action === "deleteEvent");
    const observed = removed
      ? { start: null, end: null }
      : moved
        ? time
        : {
            start: "2027-01-12T15:30:00.000Z",
            end: "2027-01-12T16:30:00.000Z",
          };
    assert.deepEqual(
      rows(
        "SELECT reference, jobId, eventId, calendarId, version, deleted, start, end FROM external_events",
      ),
      [
        {
          reference,
          jobId,
          eventId,
          calendarId: "cedar-main",
          version: final.version,
          deleted: Number(removed),
          ...observed,
        },
      ],
    );
    const reminders = [{ due: "2027-01-11T14:30:00.000Z", state: "STOPPED" }];
    if (moved)
      reminders.push({ due: "2027-01-18T14:30:00.000Z", state: "SCHEDULED" });
    assert.deepEqual(
      rows("SELECT reference, due, state FROM visit_reminders ORDER BY due"),
      reminders.map((row) => ({ reference, ...row })),
    );
  } finally {
    db.close();
  }
}

async function exercise(t, action, first) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-concurrent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = await withServer(dir, reserve);
  const changes = requests(before.homeowner, action);
  const replies = await race(dir, before, changes, first);

  // All writers have closed. Verify both views and replay every old request
  // against a new server, including the cancellation for the original time.
  await withServer(dir, async ({ call, ok }) => {
    const home = await ok("homeowner");
    const office = await ok("office");
    assert.equal(home.reference, before.homeowner.reference);
    assert.equal(office.reference, home.reference);
    assert.notEqual(home.version, before.homeowner.version);
    assert.equal(office.version, home.version);
    assert.equal(office.state, home.state);
    const stale = { status: 409, data: { code: "STALE" } };
    const receipt = { status: 200, data: home };
    if (home.state === "BOOKED") {
      assert.deepEqual(replies, [receipt, receipt, stale, stale]);
      assert.equal(home.visit.start, before.homeowner.move.alternative.start);
      assert.equal(office.external.status, "MATCHED");
      assert.equal(home.move.alternative, null);
      assert.equal(home.available, false);
      assert.equal(home.move.reminder.due, "2027-01-18T14:30:00.000Z");
    } else if (home.state === "CANCELLED") {
      assert.deepEqual(replies, [stale, stale, stale, receipt]);
      assert.equal(home.move.reminder, null);
      assert.equal(home.available, true);
      assert.equal(office.external, null);
    } else {
      const held = { status: 409, data: { code: "CALENDAR_REVIEW" } };
      assert.deepEqual(replies, [
        held,
        held,
        { status: 200, data: office },
        held,
      ]);
      assert.deepEqual(home, {
        state: "REVIEW",
        version: office.version,
        reference: office.reference,
        notice: null,
      });
      assert.equal(
        office.external.status,
        action === "editEvent" ? "EDITED" : "DELETED",
      );
    }
    checkLedger(dir, before.office, office, action);
    for (const [i, { view, body }] of changes.entries()) {
      assert.deepEqual(
        await call(view, body),
        view === "office" ? stale : replies[i],
      );
    }
    assert.deepEqual(await ok("office"), office);
    assert.deepEqual(await ok("homeowner"), home);
  });
}

if (isMainThread) {
  for (const [name, action, first] of [
    ["simultaneous release", "editEvent", null],
    ["move first", "editEvent", 0],
    ["office edit first", "editEvent", 2],
    ["office deletion first", "deleteEvent", 2],
    ["cancellation first", "deleteEvent", 3],
  ])
    test(
      "Two moves, an office change and a cancellation agree after restart: " +
        name,
      (t) => exercise(t, action, first),
    );
}
