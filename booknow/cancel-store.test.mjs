import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { openCancelStore } from "./cancel-store.mjs";

const cancel = ({ reference }) => ({ action: "cancel", reference });
const check = ({ reference }) => ({ action: "check", reference });
const replace = ({ reference }) => ({
  action: "replace",
  reference,
  accepted: true,
  revision: 2,
  intent: randomUUID(),
});
const occupied = { status: 409, code: "OCCUPIED" };
const stale = { status: 409, code: "STALE" };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-cancel-"));
  const file = join(dir, "office.sqlite");
  const handles = [];
  t.after(() => {
    for (const handle of handles) handle.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function open() {
    const store = openCancelStore(file);
    handles.push(store);
    return store;
  }
  const store = open();
  const office = new DatabaseSync(file),
    calendar = new DatabaseSync(file + ".calendar");
  handles.push(office, calendar);
  return { store, file, open, office, calendar };
}

function row(db, table, scenario) {
  return {
    ...db.prepare(`SELECT * FROM ${table} WHERE scenario=?`).get(scenario),
  };
}

test("a check cannot cancel, and replacement consent and intent are specific to one visit", (t) => {
  const { store, open } = fixture(t);
  const original = store.read("open"),
    other = store.read("lost");
  const body = replace(original);
  assert.deepEqual(store.act("open", check(original)), original);
  assert.throws(() => store.act("unknown", cancel(original)), { status: 404 });
  for (const input of [
    null,
    [],
    { ...cancel(original), jobId: randomUUID() },
    { action: "check", reference: [original.reference] },
    { ...body, accepted: 1 },
    { ...body, revision: 2.5 },
    { ...body, intent: "invalid" },
    { ...body, intent: [body.intent] },
    { ...body, price: 0 },
  ])
    assert.throws(() => store.act("open", input), {
      status: 400,
      code: "INVALID_CANCEL",
    });
  assert.throws(() => store.act("open", cancel(other)), stale);
  assert.throws(() => store.act("open", body), occupied);
  assert.deepEqual(store.read("open"), original);
  store.act("open", cancel(original));
  assert.throws(() => store.act("open", { ...body, revision: 1 }), {
    status: 409,
    code: "REVIEW_CHANGED",
  });
  const saved = store.act("open", body);
  assert.equal(saved.state, "REPLACED");
  assert.throws(
    () => store.act("open", cancel({ reference: saved.replacement })),
    stale,
  );
  store.act("lost", cancel(other));
  assert.equal(store.act("lost", check(other)).available, true);
  assert.throws(
    () => store.act("lost", { ...body, reference: other.reference }),
    stale,
  );
  assert.deepEqual(open().act("open", body), saved);
});

test("divergent or missing calendar evidence never retires the job or permits replacement", (t) => {
  const { store, open, office, calendar } = fixture(t);
  const original = store.read("lost");
  const pending = store.act("lost", cancel(original));
  const event = row(calendar, "calendar_events", "lost");
  assert.equal(event.state, "CANCELLED");
  const reopened = open();
  for (const change of [
    "SET state='CONFIRMED'",
    "SET eventId='other'",
    "SET jobId='other'",
    "SET company='other'",
    "SET reference='BN-INVALID'",
    "SET crew='crew-2'",
    "SET start=end",
    "SET end=start",
    "SET revision=revision+1",
    "SET serviceName='Other'",
    "SET feeCents=1",
    "SET timeZone='UTC'",
    "delete",
  ]) {
    const sql =
      change === "delete"
        ? "DELETE FROM calendar_events"
        : "UPDATE calendar_events " + change;
    calendar.exec(sql + " WHERE scenario='lost'");
    assert.deepEqual(reopened.act("lost", check(original)), pending);
    assert.deepEqual(store.act("lost", cancel(original)), pending);
    assert.throws(() => store.act("lost", replace(original)), occupied);
    assert.equal(row(office, "jobs", "lost").state, "CONFIRMED");
    const values = Object.values(event);
    calendar
      .prepare(
        `INSERT OR REPLACE INTO calendar_events VALUES (${values.map(() => "?").join(",")})`,
      )
      .run(...values);
  }
  assert.equal(reopened.act("lost", check(original)).available, true);
  calendar.exec("DELETE FROM calendar_events WHERE scenario='lost'");
  assert.throws(() => open().read("lost"), /Unverified/);
  assert.throws(() => store.act("lost", replace(original)), /Unverified/);
});

test("a failed hold or mismatched office job cannot reach the calendar", (t) => {
  const { store, office, calendar } = fixture(t);
  const original = store.read("open");
  office.exec(`CREATE TRIGGER refuse BEFORE UPDATE OF attempts ON bookings
    BEGIN SELECT RAISE(ABORT,'Hold failed'); END;`);
  assert.throws(() => store.act("open", cancel(original)), /Hold failed/);
  assert.deepEqual(store.read("open"), original);
  office.exec(
    "DROP TRIGGER refuse; UPDATE jobs SET feeCents=1 WHERE scenario='open'",
  );
  assert.throws(() => store.act("open", cancel(original)), /Unverified/);
  assert.equal(row(office, "bookings", "open").attempts, 0);
  assert.equal(row(calendar, "calendar_events", "open").state, "CONFIRMED");
});

test("a refused event change leaves a durable hold even when the calendar later accepts writes", (t) => {
  const { store, open, calendar } = fixture(t);
  const original = store.read("open");
  calendar.exec(`CREATE TRIGGER refuse BEFORE UPDATE ON calendar_events
    BEGIN SELECT RAISE(ABORT,'Calendar unavailable'); END;`);
  const pending = store.act("open", cancel(original));
  assert.deepEqual(pending, { ...original, state: "PENDING", attempts: 1 });
  calendar.exec("DROP TRIGGER refuse");
  const reopened = open();
  for (const action of [cancel(original), check(original)])
    assert.deepEqual(reopened.act("open", action), pending);
  assert.throws(() => reopened.act("open", replace(original)), occupied);
  assert.equal(row(calendar, "calendar_events", "open").state, "CONFIRMED");
});

test("a failed office release preserves the calendar result and rolls back the job change", (t) => {
  const { store, open, office, calendar } = fixture(t);
  const original = store.read("open");
  office.exec(`CREATE TRIGGER refuse BEFORE UPDATE ON bookings WHEN NEW.state='CANCELLED'
    BEGIN SELECT RAISE(ABORT,'Release failed'); END;`);
  assert.throws(() => store.act("open", cancel(original)), /Release failed/);
  assert.equal(row(calendar, "calendar_events", "open").state, "CANCELLED");
  assert.equal(row(office, "jobs", "open").state, "CONFIRMED");
  office.exec("DROP TRIGGER refuse");
  const again = open();
  assert.deepEqual(again.act("open", cancel(original)), {
    ...original,
    state: "PENDING",
    attempts: 1,
  });
  assert.equal(again.act("open", check(original)).available, true);
  assert.equal(row(office, "jobs", "open").state, "CANCELLED");
});

test("a stale opening is recalculated under the writer lock, including the last minute of travel", (t) => {
  const { store, open, calendar } = fixture(t);
  const original = store.read("open");
  const restored = store.act("open", cancel(original));
  assert.equal(restored.available, true);
  const block = {
    scenario: "open",
    start: "2027-02-16T15:59:00.000Z",
    end: "2027-02-16T16:15:00.000Z",
  };
  calendar
    .prepare("INSERT INTO calendar_busy VALUES ($scenario,$start,$end)")
    .run(block);
  assert.throws(() => store.act("open", replace(original)), occupied);
  assert.deepEqual(open().act("open", cancel(original)), {
    ...restored,
    available: false,
  });
  assert.deepEqual(row(calendar, "calendar_busy", "open"), block);
  calendar.exec("UPDATE calendar_busy SET start='2027-02-16T16:00:00.000Z'");
  assert.deepEqual(store.read("open"), restored);
});

test("a failed replacement rolls back its job and booking, preserving original cancellation", (t) => {
  const { store, open, calendar, office } = fixture(t);
  const first = store.read("open");
  const restored = store.act("open", cancel(first));
  const body = replace(first);
  calendar.exec(`CREATE TRIGGER refuse BEFORE INSERT ON calendar_events
    BEGIN SELECT RAISE(ABORT,'Event unavailable'); END;`);
  assert.throws(() => store.act("open", body), /Event unavailable/);
  assert.deepEqual(open().read("open"), restored);
  assert.equal(
    office.prepare("SELECT count(*) AS n FROM jobs WHERE scenario='open'").get()
      .n,
    1,
  );
  calendar.exec("DROP TRIGGER refuse");
  const saved = store.act("open", body);
  assert.equal(saved.state, "REPLACED");
  calendar.exec(
    "UPDATE calendar_events SET start=end WHERE scenario='open' AND state='CONFIRMED'",
  );
  assert.throws(() => store.act("open", cancel(first)), /Unverified/);
  assert.throws(() => store.act("open", body), /Unverified/);
});

test("concurrent checks and identical replacement requests each yield a single consistent result", async (t) => {
  const { file, store, office, calendar } = fixture(t);
  const original = store.read("lost");
  const pending = store.act("lost", cancel(original));
  const source = `import {parentPort as port,workerData} from "node:worker_threads";
    import {openCancelStore} from ${JSON.stringify(new URL("./cancel-store.mjs", import.meta.url).href)};
    const db=openCancelStore(workerData);
    port.on("message",body=>port.postMessage(db.act("lost",body)));
    port.postMessage(db.read("lost"));`;
  const workers = Array.from(
    { length: 2 },
    () =>
      new Worker(
        new URL("data:text/javascript," + encodeURIComponent(source)),
        { workerData: file },
      ),
  );
  const both = async (body) => {
    const responses = workers.map((w) =>
      once(w, "message", { signal: AbortSignal.timeout(8000) }),
    );
    if (body) for (const w of workers) w.postMessage(body);
    const [[one], [two]] = await Promise.all(responses);
    assert.deepEqual(one, two);
    return one;
  };
  try {
    assert.deepEqual(await both(), pending);
    const verified = await both(check(original));
    assert.equal(verified.available, true);
    const saved = await both(replace(original));
    assert.equal(saved.state, "REPLACED");
    assert.deepEqual(await both(cancel(original)), saved);
    for (const [db, table] of [
      [office, "bookings"],
      [office, "jobs"],
      [calendar, "calendar_events"],
    ]) {
      const rows = db
        .prepare(
          `SELECT reference,state FROM ${table} WHERE scenario='lost' ORDER BY rowid`,
        )
        .all();
      assert.deepEqual(
        rows.map((r) => ({ ...r })),
        [
          { reference: original.reference, state: "CANCELLED" },
          { reference: saved.replacement, state: "CONFIRMED" },
        ],
      );
    }
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
});
