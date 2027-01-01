import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { openRecoveryStore } from "./recovery-store.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-recovery-"));
  const file = join(dir, "office.sqlite");
  const handles = [];
  t.after(() => {
    for (const handle of handles) handle.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = () => {
    const store = openRecoveryStore(file);
    handles.push(store);
    return store;
  };
  const store = open();
  const office = new DatabaseSync(file),
    calendar = new DatabaseSync(file + ".calendar");
  handles.push(office, calendar);
  return { file, store, open, office, calendar };
}

const start = () => ({
  action: "start",
  intent: randomUUID(),
  revision: 2,
  accepted: true,
});
const check = ({ reference }) => ({ action: "check", reference });
const occupied = { status: 409, code: "OCCUPIED" };
const stale = { status: 409, code: "STALE" };

function rows(db, table) {
  return db
    .prepare(`SELECT * FROM ${table}`)
    .all()
    .map((row) => ({ ...row }));
}

test("the calendar change closes the reviewed slot without any booking, job or event", (t) => {
  const { store, open, office, calendar } = fixture(t);
  const first = store.read("changed"),
    body = start();
  assert.equal(first.state, "READY");
  const unavailable = store.act("changed", body);
  assert.deepEqual(unavailable, { ...first, state: "UNAVAILABLE" });
  assert.deepEqual(open().act("changed", start()), unavailable);
  assert.deepEqual(rows(calendar, "calendar_busy"), [
    { scenario: "changed", start: first.visit.start, end: first.visit.end },
  ]);
  assert.deepEqual(rows(office, "bookings"), []);
  assert.deepEqual(rows(office, "jobs"), []);
  assert.deepEqual(rows(calendar, "calendar_events"), []);
});

test("scope, accepted terms and intent bind the pending visit without exposing internal IDs", (t) => {
  const { store } = fixture(t);
  assert.throws(() => store.read("other"), { status: 404, code: "NOT_FOUND" });
  const body = start();
  for (const invalid of [
    null,
    [],
    { ...body, accepted: false },
    { ...body, revision: 0 },
    { ...body, intent: [body.intent] },
    { ...body, start: "09:30" },
    { ...body, action: "release" },
  ])
    assert.throws(() => store.act("timeout", invalid), {
      status: 400,
      code: "INVALID_RECOVERY",
    });
  assert.throws(() => store.act("timeout", { ...body, revision: 1 }), {
    status: 409,
    code: "REVIEW_CHANGED",
  });
  const ready = store.read("timeout");
  const pending = store.act("timeout", body);
  assert.match(pending.reference, /^BN-[0-9A-F]{8}$/);
  assert.deepEqual(pending, {
    ...ready,
    reference: pending.reference,
    state: "PENDING",
    held: true,
    attempts: 1,
  });
  assert.equal(pending.jobId, null);
  assert.equal(pending.eventId, null);
  assert(!Object.hasOwn(pending, "intent"));
  assert.throws(() => store.act("timeout", start()), occupied);
  assert.throws(() => store.act("save", body), stale);
  assert.throws(() => store.act("save", check(pending)), stale);
  assert.deepEqual(store.act("timeout", body), pending);
  assert.equal(store.read("save").state, "READY");
});

test("an unverifiable lookup never commits a job or frees the hold", (t) => {
  const { store, open, office, calendar } = fixture(t);
  const body = start();
  const pending = store.act("unknown", body);
  const event = rows(calendar, "calendar_events");
  assert.equal(event.length, 1);
  assert.equal(event[0].reference, pending.reference);
  const second = open();
  for (let checks = 1; checks <= 3; checks++) {
    const expected = {
      ...pending,
      state: "PENDING",
      attempts: 1,
      held: true,
      checks,
      jobId: null,
      eventId: null,
    };
    assert.deepEqual(second.act("unknown", check(pending)), expected);
    assert.deepEqual(store.act("unknown", body), expected);
    assert.deepEqual(second.read("unknown"), expected);
    assert.throws(() => store.act("unknown", start()), occupied);
    assert.deepEqual(rows(calendar, "calendar_events"), event);
    assert.deepEqual(rows(office, "jobs"), []);
  }
});

test("an interrupted reservation cannot reach the calendar", (t) => {
  const { store, office, calendar } = fixture(t);
  const review = store.read("timeout");
  office.exec(`CREATE TRIGGER interrupt_hold BEFORE UPDATE OF attempts ON bookings
    BEGIN SELECT RAISE(ABORT,'Reservation interrupted'); END;`);
  assert.throws(() => store.act("timeout", start()), /Reservation interrupted/);
  assert.deepEqual(store.read("timeout"), review);
  assert.deepEqual(rows(office, "bookings"), []);
  assert.deepEqual(rows(office, "jobs"), []);
  assert.deepEqual(rows(calendar, "calendar_events"), []);
});

test("an orphan calendar event prevents any new reservation or repeat create", (t) => {
  const { store, open, office, calendar } = fixture(t);
  const body = start();
  const pending = store.act("timeout", body);
  const [event] = rows(calendar, "calendar_events");
  assert.equal(event.reference, pending.reference);
  office.exec("DELETE FROM bookings");
  const restarted = open();
  assert.throws(() => restarted.read("timeout"), /Unverified/);
  for (const action of [start(), body, check(pending)])
    assert.throws(() => restarted.act("timeout", action), /Unverified/);
  assert.deepEqual(rows(office, "bookings"), []);
  assert.deepEqual(rows(office, "jobs"), []);
  assert.deepEqual(rows(calendar, "calendar_events"), [event]);
});

test("a missing insert outcome remains pending even when the calendar becomes writable", (t) => {
  const { store, open, office, calendar } = fixture(t);
  calendar.exec(`CREATE TRIGGER refuse BEFORE INSERT ON calendar_events
    BEGIN SELECT RAISE(ABORT,'Calendar unavailable'); END;`);
  const body = start();
  const pending = store.act("timeout", body);
  assert.equal(pending.state, "PENDING");
  assert(pending.held);
  assert.equal(pending.attempts, 1);
  calendar.exec("DROP TRIGGER refuse");
  const reopened = open();
  assert.deepEqual(reopened.act("timeout", body), pending);
  assert.deepEqual(reopened.act("timeout", check(pending)), {
    ...pending,
    checks: 1,
  });
  assert.throws(() => reopened.act("timeout", start()), occupied);
  assert.deepEqual(rows(office, "jobs"), []);
  assert.deepEqual(rows(calendar, "calendar_events"), []);
});

test("the failed office save preserves a separate calendar commit even if a later finalization also fails", (t) => {
  const { store, open, office, calendar } = fixture(t);
  const body = start();
  const pending = store.act("save", body);
  const [{ intent, state, checks, attempts, ...booked }] = rows(
    office,
    "bookings",
  );
  assert.deepEqual(
    { intent, state, checks, attempts },
    { intent: body.intent, state: "PENDING", checks: 0, attempts: 1 },
  );
  assert.equal(booked.reference, pending.reference);
  assert.deepEqual(rows(calendar, "calendar_events"), [booked]);
  assert.deepEqual(rows(office, "jobs"), []);
  office.exec(`CREATE TRIGGER fail_save BEFORE UPDATE OF state ON bookings
    BEGIN SELECT RAISE(ABORT,'Second failure'); END;`);
  assert.throws(() => store.act("save", check(pending)), /Second failure/);
  assert.deepEqual(store.read("save"), pending);
  assert.deepEqual(rows(office, "jobs"), []);
  office.exec("DROP TRIGGER fail_save");
  const recovered = open().act("save", check(pending));
  assert.deepEqual(recovered, {
    ...pending,
    state: "CONFIRMED",
    checks: 1,
    jobId: booked.jobId,
    eventId: booked.eventId,
  });
  assert.deepEqual(store.act("save", body), recovered);
  assert.deepEqual(store.act("save", check(pending)), recovered);
  assert.deepEqual(rows(calendar, "calendar_events"), [booked]);
  assert.deepEqual(rows(office, "jobs"), [booked]);
});

test("missing and mismatched calendar evidence cannot confirm a pending hold", (t) => {
  const { store, office, calendar } = fixture(t);
  const pending = store.act("timeout", start());
  let checks = 0;
  for (const sql of [
    "UPDATE calendar_events SET company='other'",
    "UPDATE calendar_events SET serviceName='Other service'",
    "UPDATE calendar_events SET crew='crew-2'",
    "UPDATE calendar_events SET feeCents=500",
    "UPDATE calendar_events SET revision=4",
    "UPDATE calendar_events SET jobId=eventId",
    "UPDATE calendar_events SET eventId=jobId",
    "UPDATE calendar_events SET reference='different'",
    "UPDATE calendar_events SET start='2027-01-19T14:31:00.000Z'",
    "UPDATE calendar_events SET end='2027-01-19T15:31:00.000Z'",
    "UPDATE calendar_events SET timeZone='America/Chicago'",
    "DELETE FROM calendar_events",
  ]) {
    const [original] = rows(calendar, "calendar_events");
    calendar.exec(sql);
    const decision = store.act("timeout", check(pending));
    assert.deepEqual(decision, { ...pending, checks: ++checks });
    assert.deepEqual(rows(office, "jobs"), []);
    calendar
      .prepare(
        "INSERT OR REPLACE INTO calendar_events VALUES (" +
          Object.keys(original)
            .map(() => "?")
            .join(",") +
          ")",
      )
      .run(...Object.values(original));
  }
  assert.equal(store.act("timeout", check(pending)).state, "CONFIRMED");
  calendar.exec("DELETE FROM calendar_events");
  assert.throws(() => store.read("timeout"), /Unverified/);
  assert.throws(() => store.act("timeout", check(pending)), /Unverified/);
  assert.throws(() => store.act("timeout", start()), occupied);
  assert.equal(rows(office, "jobs").length, 1);
});

// Two independent connections must observe the same pre-action snapshot
// before the parent releases either writer.
async function race(file, before, body) {
  const source = `import { parentPort as port,workerData as file } from "node:worker_threads";
    import {openRecoveryStore} from ${JSON.stringify(new URL("./recovery-store.mjs", import.meta.url).href)};
    const store=openRecoveryStore(file);
    port.once("message",body=>{
      const result=store.act("timeout",body);
      store.close();
      port.postMessage(result);
    });
    port.postMessage(store.read("timeout"));`;
  const workers = Array.from(
    { length: 2 },
    () =>
      new Worker(
        new URL("data:text/javascript," + encodeURIComponent(source)),
        { workerData: file },
      ),
  );
  try {
    const ready = await Promise.all(
      workers.map((worker) =>
        once(worker, "message", { signal: AbortSignal.timeout(8000) }),
      ),
    );
    for (const [snapshot] of ready) assert.deepEqual(snapshot, before);
    return await Promise.all(
      workers.map(async (worker) => {
        const result = once(worker, "message", {
          signal: AbortSignal.timeout(8000),
        });
        worker.postMessage(body);
        return (await result)[0];
      }),
    );
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}

test("concurrent identical starts and concurrent checks produce one confirmed job and event", async (t) => {
  const { store, file, office, calendar } = fixture(t);
  const [pending, repeat] = await race(file, store.read("timeout"), start());
  assert.deepEqual(repeat, pending);
  assert.equal(pending.state, "PENDING");
  const events = rows(calendar, "calendar_events");
  assert.equal(events.length, 1);
  assert.deepEqual(rows(office, "jobs"), []);
  const [verified, replayed] = await race(file, pending, check(pending));
  assert.deepEqual(replayed, verified);
  assert.deepEqual(verified, {
    ...pending,
    checks: 1,
    state: "CONFIRMED",
    jobId: events[0].jobId,
    eventId: events[0].eventId,
  });
  assert.deepEqual(rows(office, "jobs"), events);
  assert.deepEqual(rows(calendar, "calendar_events"), events);
  assert.equal(rows(office, "bookings").length, 1);
});
