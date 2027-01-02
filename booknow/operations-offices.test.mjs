import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openOperationsOffices } from "./operations-offices.mjs";

const failed = { name: "Error", message: "Office check failed" };
const main = "cedar-main";
const overflow = "cedar-overflow";
const healthy = { calendar: main, paused: false };

async function example(t) {
  const run = await openOperationsOffices();
  t.after(run.close);
  return run;
}

async function calendar(origin, company, body) {
  const response = await fetch(origin + "/api/calendar-demo/" + company, {
    method: body ? "PUT" : "GET",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return response.json();
}

function records(dir, company) {
  const cedar = company === "cedar";
  const db = new DatabaseSync(
    join(dir, cedar ? "cedar-air.sqlite.a" : "maple-air.sqlite.c"),
    { readOnly: true },
  );
  try {
    const tables = [
      "bookings",
      "jobs",
      "calendar_events",
      "calendar_destination",
    ];
    if (cedar) tables.push("external_events", "visit_reminders");
    const [journey] = db.prepare("SELECT * FROM journey").all();
    assert.equal(journey.state, cedar ? "BOOKED" : "APPROVED");
    if (!cedar) {
      assert.match(journey.requestId, /^RQ-/);
      assert.equal(journey.reference, null);
    }
    const saved = { journey };
    for (const table of tables) {
      const rows = db.prepare("SELECT * FROM " + table).all();
      assert.equal(rows.length, cedar ? 1 : 0, table);
      saved[table] = rows;
    }
    return saved;
  } finally {
    db.close();
  }
}

test("only Cedar's selection and pause rotate, with one unchanged visit and one unscheduled request throughout", async (t) => {
  const run = await example(t);
  const cedar = records(run.dir, "cedar");
  const maple = records(run.dir, "maple");
  assert.equal(cedar.bookings[0].feeCents, 9900);
  assert.equal(cedar.jobs[0].jobId, cedar.bookings[0].jobId);
  assert.equal(
    cedar.external_events[0].eventId,
    cedar.calendar_events[0].eventId,
  );
  assert.equal(cedar.external_events[0].calendarId, main);
  assert.equal(cedar.visit_reminders[0].state, "SCHEDULED");
  const other = await calendar(run.maple, "maple-air");
  let prior = await calendar(run.cedar, "cedar-air");
  assert.deepEqual(await run.inspect(), healthy);
  for (const [action, selection, paused] of [
    ["misroute", overflow, false],
    ["pause", overflow, true],
    ["rollback", main, true],
    ["resume", main, false],
  ]) {
    const state = { calendar: selection, paused };
    assert.deepEqual(await run[action](), state);
    assert.deepEqual(await run.inspect(), state);
    const next = await calendar(run.cedar, "cedar-air");
    assert.equal(
      next.version === prior.version,
      prior.calendarId === selection,
    );
    assert.equal(
      next.officeVersion === prior.officeVersion,
      prior.paused === paused,
    );
    assert.deepEqual(await calendar(run.maple, "maple-air"), other);
    assert.deepEqual(records(run.dir, "cedar"), cedar);
    assert.deepEqual(records(run.dir, "maple"), maple);
    prior = next;
  }
  await run.close();
  assert.equal(existsSync(run.dir), false);
});

test("reject skips, concurrent changes, duplicate recovery and a second incident", async (t) => {
  const run = await example(t);
  await assert.rejects(run.pause(), failed);
  const write = run.misroute();
  await assert.rejects(run.misroute(), failed);
  await write;
  await assert.rejects(run.rollback(), failed);
  await run.pause();
  await assert.rejects(run.resume(), failed);
  await run.rollback();
  await assert.rejects(run.rollback(), failed);
  await run.resume();
  await assert.rejects(run.misroute(), failed);
  assert.deepEqual(await run.inspect(), healthy);
});

test("a lost committed pause reply is resolved by inspection without another write", async (t) => {
  const run = await example(t);
  await run.misroute();
  const original = globalThis.fetch;
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const response = await original(url, options);
    if (options.method !== "GET") {
      writes++;
      await response.text();
      throw new Error("private receipt");
    }
    return response;
  });
  await assert.rejects(run.pause(), failed);
  await assert.rejects(run.pause(), failed);
  assert.deepEqual(await run.inspect(), { calendar: overflow, paused: true });
  assert.equal(writes, 1);
});

test("a rejected write does not claim success or trigger an automatic retry", async (t) => {
  const run = await example(t);
  const original = globalThis.fetch;
  let writes = 0;
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (options.method !== "PUT") return original(url, options);
    writes++;
    return new Response("private details", { status: 409 });
  });
  await assert.rejects(run.misroute(), failed);
  assert.deepEqual(await run.inspect(), healthy);
  assert.equal(writes, 1);
});

test("reject changing away and back outside the rehearsal, even if the name looks right", async (t) => {
  const run = await example(t);
  const read = (body) => calendar(run.cedar, "cedar-air", body);
  const first = await read();
  const changed = await read({ version: first.version, calendarId: overflow });
  await read({ version: changed.version, calendarId: main });
  await assert.rejects(run.inspect(), failed);
  await assert.rejects(run.misroute(), failed);
});

test("Maple drift blocks reopening without refreshing its pending approval", async (t) => {
  const run = await example(t);
  await run.misroute();
  await run.pause();
  await run.rollback();
  const saved = records(run.dir, "maple");
  const { version } = await calendar(run.maple, "maple-air");
  await calendar(run.maple, "maple-air", { version, calendarId: "maple-main" });
  await assert.rejects(run.resume(), failed);
  await assert.rejects(run.inspect(), failed);
  assert.deepEqual(records(run.dir, "maple"), saved);
  assert.equal((await calendar(run.cedar, "cedar-air")).paused, true);
});

for (const [issue, sql] of [
  ["missing reminder", "DELETE FROM visit_reminders"],
  [
    "second booking",
    `INSERT INTO bookings
    SELECT 'BN-EXTRA',company,businessName,serviceName,revision,feeCents,
    '2027-01-19T14:30:00.000Z','2027-01-19T15:30:00.000Z',timeZone,crew,
    'extra-job','extra-intent','extra-event',state FROM bookings`,
  ],
]) {
  test(
    issue + " blocks rollback and leaves Cedar paused on overflow",
    async (t) => {
      const run = await example(t);
      await run.misroute();
      await run.pause();
      const db = new DatabaseSync(join(run.dir, "cedar-air.sqlite.a"));
      try {
        db.exec(sql);
      } finally {
        db.close();
      }
      await assert.rejects(run.inspect(), failed);
      await assert.rejects(run.rollback(), failed);
      const settings = await calendar(run.cedar, "cedar-air");
      assert.equal(settings.paused, true);
      assert.equal(settings.calendarId, overflow);
    },
  );
}

test("an outside event edit blocks reopening after rollback", async (t) => {
  const run = await example(t);
  await run.misroute();
  await run.pause();
  await run.rollback();
  const { reference, version } = records(run.dir, "cedar").journey;
  const changed = await fetch(
    run.cedar + "/api/company-demo/cedar-air/office",
    {
      method: "POST",
      headers: { origin: run.cedar, "content-type": "application/json" },
      body: JSON.stringify({ action: "editEvent", reference, version }),
    },
  );
  assert.equal((await changed.json()).state, "REVIEW");
  await assert.rejects(run.inspect(), failed);
  await assert.rejects(run.resume(), failed);
  const settings = await calendar(run.cedar, "cedar-air");
  assert.equal(settings.paused, true);
  assert.equal(settings.calendarId, main);
});
