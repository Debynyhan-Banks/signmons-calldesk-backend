import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openCapacityStore } from "./capacity-store.mjs";
import { sampleApprovals } from "./eligibility-preview.mjs";
import { sampleSchedule } from "./openings.mjs";
import { createSetupServer } from "./setup-preview.mjs";
import { CEDAR, openSetupStore } from "./setup-store.mjs";

const visit = {
  company: "cedar-air",
  businessName: "Cedar & Air",
  serviceName: "Heating & cooling diagnostic",
  revision: 2,
  feeCents: 9900,
  start: "2027-01-05T14:30:00.000Z",
  end: "2027-01-05T15:30:00.000Z",
  timeZone: "America/New_York",
};
const conflict = (code) => ({ status: 409, code });
const submit = ({ epoch, dayRevision }) => ({
  epoch,
  dayRevision,
  intent: randomUUID(),
  revision: visit.revision,
  accepted: true,
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-opening-"));
  const file = join(dir, "crew.sqlite");
  const store = openCapacityStore(file);
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { file, store, db };
}

// Check committed state independently of both the public receipt and the
// office projection. The synthetic calendar must carry the matching job ID.
function verifyRows(db, records, intent) {
  const { booking, job, event } = records;
  const { jobId, eventId } = event;
  assert.match(booking.reference, /^BN-[A-F0-9]{8}$/);
  assert.deepEqual(booking, { ...visit, reference: booking.reference });
  assert.deepEqual(job, { ...booking, jobId });
  assert.deepEqual(event, { ...job, eventId });
  assert.notEqual(jobId, eventId);
  for (const [table, row] of [
    ["bookings", { ...booking, intent, jobId, eventId }],
    ["jobs", job],
    ["calendar_events", event],
  ]) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all();
    assert.equal(rows.length, 1);
    assert.deepEqual({ ...rows[0] }, { ...row, crew: "crew-1" });
  }
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
}

// Separate processes read the same opening before either can submit.
async function compete(file, review, bodies) {
  const module = new URL("./capacity-store.mjs", import.meta.url);
  const program = `
    import { openCapacityStore } from ${JSON.stringify(module.href)};
    const store = openCapacityStore(process.argv[1]);
    process.once("message", body => {
      try {
        process.send(body.action ? store.act("overlap", body) : store.confirm(body));
      } catch (error) {
        if (error.status !== 409) throw error;
        process.send({ status: error.status, code: error.code });
      } finally {
        store.close();
        process.disconnect();
      }
    });
    process.send(store.review());`;
  const workers = bodies.map((body) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", program, file],
      {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
        timeout: 10000,
      },
    );
    const exit = once(child, "exit");
    const receive = () =>
      Promise.race([
        once(child, "message").then(([result]) => result),
        exit.then(() => {
          throw new Error("Writer stopped before replying");
        }),
      ]);
    return { child, body, exit, receive, ready: receive() };
  });
  try {
    const initial = await Promise.all(workers.map(({ ready }) => ready));
    assert.deepEqual(initial, [review, review]);
    return await Promise.all(
      workers.map(async ({ child, body, exit, receive }) => {
        const result = receive();
        child.send(body);
        const value = await result;
        assert.deepEqual(await exit, [0, null]);
        return value;
      }),
    );
  } finally {
    for (const { child } of workers) if (child.exitCode === null) child.kill();
    await Promise.allSettled(workers.map(({ exit }) => exit));
  }
}

for (const rival of ["another homeowner", "a phone claim"]) {
  test(`one crew slot survives a race with ${rival}`, async (t) => {
    const { file, store, db } = fixture(t);
    const review = store.review();
    assert.equal(review.available, true);
    assert.deepEqual(review.visit, visit);
    const phone = rival === "a phone claim";
    const bodies = [
      submit(review),
      phone
        ? { action: "claim", choice: "second", epoch: review.epoch }
        : submit(review),
    ];
    const results = await compete(file, review, bodies);
    const day = store.read("overlap");
    assert.equal(day.revision, 1);
    assert.equal(store.review().available, false);
    assert.equal(store.schedule().officeWork.length, 2);
    assert.equal(
      store.schedule().officeWork[1].end,
      "2027-01-05T16:00:00.000Z",
    );
    if (phone && day.winner === "second") {
      assert.deepEqual(results[0], conflict("OCCUPIED"));
      assert.equal(results[1].code, "CLAIMED");
      assert.equal(store.office(), null);
      assert.equal(store.status(bodies[0].intent), null);
      return;
    }
    assert.equal(day.winner, "first");
    const winner = results.findIndex((result) => result.reference);
    assert.notEqual(winner, -1);
    const loser = 1 - winner;
    assert.equal(results[loser].code, "OCCUPIED");
    if (!phone) assert.equal(store.status(bodies[loser].intent), null);
    const records = store.office();
    assert.deepEqual(results[winner], records.booking);
    assert.deepEqual(store.confirm(bodies[winner]), records.booking);
    assert.deepEqual(store.read("overlap"), day);
    verifyRows(db, records, bodies[winner].intent);
  });
}

test("pause, resume, block and reset invalidate old agreements without losing the other day", (t) => {
  const { store } = fixture(t);
  const change = (action, scenario = "overlap") => {
    const { epoch, revision } = store.read(scenario);
    assert.equal(
      store.act(scenario, { epoch, revision, action }).code,
      "UPDATED",
    );
  };
  const first = submit(store.review());
  change("pause");
  assert.throws(() => store.confirm(first), conflict("PAUSED"));
  change("resume");
  assert.throws(() => store.confirm(first), conflict("STALE"));
  change("block");
  assert.equal(store.review().available, false);
  assert.throws(() => store.confirm(submit(store.review())), { status: 409 });
  assert.equal(store.office(), null);
  change("unblock");
  const fresh = submit(store.review());
  const receipt = store.confirm(fresh);
  change("pause");
  change("reset", "limit");
  assert.throws(
    () => store.confirm({ ...fresh, dayRevision: 0 }),
    conflict("STALE"),
  );
  assert.deepEqual(store.status(fresh.intent), receipt);
  assert.deepEqual(store.confirm(fresh), receipt);
  change("reset");
  assert.notEqual(store.review().epoch, first.epoch);
  assert.equal(store.status(fresh.intent), null);
  assert.throws(() => store.confirm(fresh), conflict("STALE"));
  assert.throws(() => store.confirm(first), conflict("STALE"));
  assert.deepEqual(store.schedule(), sampleSchedule());
  const late = submit(store.review());
  const phone = { epoch: late.epoch, action: "claim", choice: "second" };
  assert.equal(store.act("overlap", phone).code, "CLAIMED");
  assert.throws(() => store.confirm(late), conflict("OCCUPIED"));
  assert.equal(store.office(), null);
});

test("confirmation rereads the approved fee and revision, preserving an earlier receipt", (t) => {
  const approvals = sampleApprovals(visit.company);
  const store = openCapacityStore(":memory:", () => approvals);
  t.after(store.close);
  const request = submit(store.review());
  const { approved } = approvals[0];
  approved.revision++;
  assert.throws(() => store.confirm(request), conflict("REVIEW_CHANGED"));
  approved.revision--;
  approved.terms.feeCents++;
  assert.throws(() => store.confirm(request), conflict("REVIEW_CHANGED"));
  assert.equal(store.office(), null);
  assert.deepEqual(store.schedule(), sampleSchedule());
  approved.terms.feeCents--;
  const receipt = store.confirm(request);
  approved.revision++;
  approved.terms.feeCents++;
  assert.deepEqual(store.status(request.intent), receipt);
  assert.deepEqual(store.confirm(request), receipt);
  assert.equal(receipt.feeCents, 9900);
});

test("a mismatched job after the claim rolls back the entire day and visit", (t) => {
  const { store, db, file } = fixture(t);
  const before = store.review();
  const body = submit(before);
  db.exec(`CREATE TRIGGER drift AFTER INSERT ON capacity_claims
    BEGIN UPDATE jobs SET feeCents=1; END`);
  assert.throws(() => store.confirm(body));
  assert.deepEqual(store.review(), before);
  assert.equal(store.read("overlap").winner, null);
  assert.equal(store.office(), null);
  db.exec("DROP TRIGGER drift");
  const receipt = store.confirm(body);
  const reopened = openCapacityStore(file);
  try {
    assert.deepEqual(reopened.status(body.intent), receipt);
    assert.deepEqual(reopened.confirm(body), receipt);
    const { epoch, revision } = reopened.read("overlap");
    db.exec(`CREATE TRIGGER stop_reset BEFORE DELETE ON capacity_claims
      BEGIN SELECT RAISE(ABORT, 'reset interrupted'); END`);
    assert.throws(
      () => reopened.act("overlap", { action: "reset", epoch, revision }),
      /reset interrupted/,
    );
    assert.deepEqual(reopened.status(body.intent), receipt);
    verifyRows(db, reopened.office(), body.intent);
  } finally {
    reopened.close();
  }
  db.exec("DELETE FROM calendar_events");
  assert.throws(() => store.status(body.intent));
  assert.throws(() => store.office());
  assert.throws(() => store.confirm(body));
  assert.throws(() => store.review());
});

const demo = "/api/eligibility-demo/cedar-air";
const reviewPath = demo + "/visit";
const capacity = "/api/capacity-demo/cedar-air/overlap";
const home = {
  serviceId: "primary",
  revision: 2,
  zip: "44113",
  addressId: "cedar-home",
  propertyType: "RESIDENTIAL",
  urgency: "STANDARD",
  system: "HEATING",
};

async function local(t, options) {
  const store = openSetupStore(":memory:");
  const server = createSetupServer({
    store,
    context: CEDAR,
    ...options,
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  return async (path, body, status = 200, marker = null) => {
    const result = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
    });
    assert.equal(result.status, status, path);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.equal(result.headers.get("BookNow-Opening-Review"), marker);
    return result.json();
  };
}

test("the offered interval, confirmed receipt and office agree after the caller discards the reply", async (t) => {
  const call = await local(t);
  const crew = () => call(capacity, undefined, 200, "1");
  const prior = await crew();
  const offer = await call(demo + "/openings", home, 200, "1");
  assert.deepEqual(offer.openings, [{ start: visit.start, end: visit.end }]);
  await call(demo + "/openings", { ...home, system: "COOLING" });
  const review = await call(reviewPath);
  assert.deepEqual(review, {
    visit,
    available: true,
    epoch: prior.epoch,
    dayRevision: prior.revision,
  });
  const body = submit(review);
  const confirm = reviewPath + "/confirm";
  const status = reviewPath + "/status";
  for (const bad of [
    { intent: body.intent, revision: 2, accepted: true },
    { ...body, accepted: false },
    { ...body, dayRevision: -1 },
    { ...body, epoch: "invalid" },
    { ...body, intent: null },
    { ...body, feeCents: 1 },
    { ...body, start: visit.start },
    { ...body, company: visit.company },
  ])
    assert.deepEqual(await call(confirm, bad, 400), { code: "INVALID_VISIT" });
  await call(status, body, 400);
  await call(confirm, undefined, 405);
  await call(confirm, { ...body, revision: 3 }, 409);
  assert.deepEqual(await crew(), prior);
  assert.deepEqual(await call(reviewPath + "/office"), { records: null });
  await call(confirm, body);
  const { receipt } = await call(status, { intent: body.intent });
  assert.deepEqual(receipt, { ...visit, reference: receipt.reference });
  const { records } = await call(reviewPath + "/office");
  assert.deepEqual(records.booking, receipt);
  assert.deepEqual(records.job, { ...receipt, jobId: records.event.jobId });
  assert.deepEqual(records.event, {
    ...records.job,
    eventId: records.event.eventId,
  });
  assert.deepEqual(await call(status, { intent: randomUUID() }), {
    receipt: null,
  });
  assert.deepEqual(await call(confirm, body), { receipt });
  assert.deepEqual((await call(demo + "/openings", home)).openings, []);
  assert.equal((await crew()).winner, "first");
  assert.equal((await call("/api/visit-demo/cedar-air")).available, true);
});

test("other schedule sources, shared journeys and unrelated offices cannot enter the shared visit", async (t) => {
  for (const options of [
    { readSchedule: sampleSchedule },
    { readDayCapacity: () => false },
    { journeyFile: ":memory:" },
  ]) {
    const custom = await local(t, options);
    await custom(demo + "/openings", home);
    await custom(capacity);
    for (const path of [reviewPath, reviewPath + "/office"]) {
      await custom(path, undefined, 404);
      await custom(path.slice(4), undefined, 404);
    }
    await custom(reviewPath + "/confirm", {}, 404);
    await custom(reviewPath + "/status", {}, 404);
  }
  const normal = await local(t);
  await normal("/api/eligibility/cedar-air/visit", undefined, 404);
  await normal("/api/eligibility-demo/maple-air/visit", undefined, 404);
  const other = await local(t, { context: { ...CEDAR, role: "viewer" } });
  await other(reviewPath, undefined, 403);
  await other(reviewPath + "/confirm", {}, 403);
});
