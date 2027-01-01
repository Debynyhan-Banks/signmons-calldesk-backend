import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openVisitStore } from "./visit-store.mjs";

const visit = {
  company: "cedar-air",
  businessName: "Cedar & Air",
  serviceName: "Heating & cooling diagnostic",
  revision: 2,
  feeCents: 9900,
  start: "2027-01-12T14:30:00.000Z",
  end: "2027-01-12T15:30:00.000Z",
  timeZone: "America/New_York",
};
const available = { visit, available: true };
const invalid = { status: 400, code: "INVALID_VISIT" };
const stale = { status: 409, code: "REVIEW_CHANGED" };
const occupied = { status: 409, code: "OCCUPIED" };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-t10-"));
  const file = join(dir, "test.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return file;
}

// Check physical rows through a separate SQLite connection. No office
// projection or in-process cache can stand in for these three reads.
function checkRows(file, intent, records) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const { booking, job, event } = records;
    const { jobId, eventId } = event;
    assert.match(booking.reference, /^BN-[A-F0-9]{8}$/);
    assert.deepEqual(booking, { ...visit, reference: booking.reference });
    assert.deepEqual(job, { ...booking, jobId });
    assert.deepEqual(event, { ...job, eventId });
    assert.notEqual(jobId, eventId);
    for (const [name, expected] of [
      ["bookings", { ...booking, intent, jobId, eventId }],
      ["jobs", job],
      ["calendar_events", event],
    ]) {
      const rows = db.prepare(`SELECT * FROM ${name}`).all();
      assert.equal(rows.length, 1);
      assert.deepEqual({ ...rows[0] }, { ...expected, crew: "crew-1" });
    }
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
}

test("reviews preserve the opening, stale terms and malformed intents cannot claim it", (t) => {
  const store = openVisitStore();
  t.after(store.close);
  const intent = randomUUID();
  assert.deepEqual(store.review(), available);
  for (const id of [null, undefined, "cedar-air", [intent], intent + " "]) {
    assert.throws(() => store.status(id), invalid);
    assert.throws(() => store.confirm(id, 2), invalid);
  }
  for (const revision of [0, 2.5, "2", null, undefined])
    assert.throws(() => store.confirm(intent, revision), invalid);
  assert.throws(() => store.confirm(intent, 1), stale);
  assert.equal(store.office(), null);
  assert.equal(store.status(intent), null);
  assert.deepEqual(store.review(), available);
});

test("every replay reads one verified receipt and keeps identifiers out of customer data", (t) => {
  const file = fixture(t);
  const store = openVisitStore(file);
  t.after(store.close);
  const intent = randomUUID(),
    other = randomUUID();
  const edited = store.review();
  edited.visit.feeCents = 1;
  const receipt = store.confirm(intent, 2);
  const records = store.office();
  checkRows(file, intent, records);
  assert.deepEqual(records.booking, receipt);
  assert.deepEqual(store.review(), { visit, available: false });
  assert.deepEqual(store.status(intent), receipt);
  assert.equal(store.status(other), null);
  assert.throws(() => store.confirm(other, 2), occupied);
  assert.throws(() => store.confirm(intent, 3), stale);
  assert.deepEqual(store.confirm(intent, 2), receipt);
  assert.deepEqual(store.office(), records);
  checkRows(file, intent, records);
});

// Start each contender in a new process. Both must read the same free
// opening before either receives its intent and may try to commit.
const loadStore = `
  import { openVisitStore } from ${JSON.stringify(new URL("./visit-store.mjs", import.meta.url).href)};
  const store = openVisitStore(process.argv[1]);`;
const worker =
  loadStore +
  `
  process.once("message", intent => {
    let result;
    try {
      result = store.confirm(intent, 2);
    } catch (e) {
      if (e.status !== 409) throw e;
      result = { status: e.status, code: e.code };
    }
    const records = store.office();
    store.close();
    process.send({ result, records });
    process.disconnect();
  });
  process.send(store.review());`;

async function race(file, intents) {
  const children = intents.map(() => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", worker, file],
      {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
        timeout: 10000,
      },
    );
    const exited = once(child, "exit");
    function receive() {
      return Promise.race([
        once(child, "message").then(([value]) => value),
        exited.then(() => {
          throw new Error("Visit writer stopped before reporting");
        }),
      ]);
    }
    return { child, exited, receive, ready: receive() };
  });
  try {
    const reviews = await Promise.all(children.map(({ ready }) => ready));
    assert.deepEqual(reviews, [available, available]);
    return await Promise.all(
      children.map(async ({ child, exited, receive }, index) => {
        const reply = receive();
        child.send(intents[index]);
        const value = await reply;
        assert.deepEqual(await exited, [0, null]);
        return value;
      }),
    );
  } finally {
    for (const { child } of children) if (child.exitCode === null) child.kill();
    await Promise.allSettled(children.map(({ exited }) => exited));
  }
}

for (const same of [false, true]) {
  test(`two processes submitting ${same ? "the same intent" : "different intents"} leave exactly one visit, job and event after restart`, async (t) => {
    const file = fixture(t);
    const intent = randomUUID();
    const intents = [intent, same ? intent : randomUUID()];
    const results = await race(file, intents);
    const { records } = results[0];
    assert.deepEqual(results[1].records, records);
    const winner = results.findIndex(({ result }) => result.reference);
    assert.notEqual(winner, -1);
    assert.deepEqual(results[winner].result, records.booking);
    assert.deepEqual(
      results[1 - winner].result,
      same ? records.booking : occupied,
    );
    const id = intents[winner];
    checkRows(file, id, records);

    // Both writers are gone. A third process opens the file and repeats the
    // original submission. It must reuse all three original identities.
    const restart =
      loadStore +
      `
      const intent = process.argv[2];
      const status = store.status(intent);
      const receipt = store.confirm(intent, 2);
      console.log(JSON.stringify({status, receipt, records:store.office(), review:store.review()}));
      store.close();`;
    const readback = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", restart, file, id],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.deepEqual(JSON.parse(readback), {
      status: records.booking,
      receipt: records.booking,
      records,
      review: { visit, available: false },
    });
    checkRows(file, id, records);
  });
}

test("a mismatched event during confirmation is detected before commit", (t) => {
  const file = fixture(t);
  const store = openVisitStore(file);
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    store.close();
  });
  db.exec(`CREATE TRIGGER wrong_time AFTER INSERT ON calendar_events
           BEGIN UPDATE calendar_events SET start='2027-01-12T14:31:00.000Z'; END;`);
  assert.throws(
    () => store.confirm(randomUUID(), 2),
    /Unverified sample visit/,
  );
  assert.equal(store.office(), null);
  assert.deepEqual(store.review(), available);
});

test("missing or divergent records cannot be replayed, advertised as free or shown as confirmed", (t) => {
  for (const mutation of [
    "UPDATE bookings SET company='maple-air'",
    "UPDATE jobs SET crew='crew-2'",
    "UPDATE jobs SET feeCents=2400",
    "UPDATE calendar_events SET end='2027-01-12T15:00:00.000Z'",
    "UPDATE calendar_events SET eventId='44444444-4444-4444-8444-444444444444'",
    "DELETE FROM calendar_events",
  ]) {
    const file = fixture(t);
    const store = openVisitStore(file);
    const db = new DatabaseSync(file);
    try {
      const id = randomUUID();
      store.confirm(id, 2);
      db.exec(mutation);
      assert.throws(() => store.status(id), /Unverified sample visit/);
      assert.throws(() => store.office(), /Unverified sample visit/);
      assert.throws(() => store.review(), /Unverified sample visit/);
      assert.throws(() => store.confirm(id, 2), /Unverified sample visit/);
      assert.throws(
        () => store.confirm(randomUUID(), 2),
        /Unverified sample visit/,
      );
    } finally {
      db.close();
      store.close();
    }
  }
});
