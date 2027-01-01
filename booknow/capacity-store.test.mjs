import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openCapacityStore } from "./capacity-store.mjs";
import { calculateOpenings, sampleSchedule } from "./openings.mjs";

const claim = ({ epoch }, choice) => ({ epoch, action: "claim", choice });
const control = ({ epoch, revision }, action) => ({ epoch, revision, action });
const visit = {
  company: "cedar-air",
  calendarOwner: "crew-1",
  timeZone: "America/New_York",
  durationMinutes: 60,
};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-crew-"));
  const filename = join(dir, "crew.sqlite");
  const stores = [];
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function open() {
    const store = openCapacityStore(filename);
    stores.push(store);
    return store;
  }
  return { filename, open };
}

// Each process has its own SQLite connection and waits for the same initial
// snapshot to be observed by both contenders before either may write.
async function compete(filename, initial, actions) {
  const url = new URL("./capacity-store.mjs", import.meta.url);
  const program = `import { openCapacityStore } from ${JSON.stringify(url.href)};
    const store = openCapacityStore(process.argv[1]);
    const day = process.argv[2];
    process.once("message", action => {
      process.send(store.act(day,action));
      store.close();
      process.disconnect();
    });
    process.send(store.read(day));`;
  const jobs = actions.map((action) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", program, filename, initial.scenario],
      {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
        timeout: 10000,
      },
    );
    const exit = once(child, "exit");
    function message() {
      return Promise.race([
        once(child, "message"),
        exit.then(([code, signal]) => {
          throw new Error(
            "Capacity writer exited before reply: " + (signal ?? code),
          );
        }),
      ]);
    }
    return { child, action, message, ready: message(), exit };
  });
  try {
    const snapshots = await Promise.all(jobs.map((job) => job.ready));
    for (const [snapshot] of snapshots) assert.deepEqual(snapshot, initial);
    const results = jobs.map(async ({ child, action, message, exit }) => {
      const reply = message();
      child.send(action);
      const [result] = await reply;
      assert.deepEqual(await exit, [0, null]);
      return result;
    });
    return await Promise.all(results);
  } finally {
    for (const { child } of jobs) if (child.exitCode === null) child.kill();
    await Promise.allSettled(jobs.map((job) => job.exit));
  }
}

for (const [scenario, loser] of [
  ["overlap", "OCCUPIED"],
  ["limit", "LIMIT"],
]) {
  test(`independent writers on ${scenario} commit exactly one choice and report ${loser}`, async (t) => {
    const { filename, open } = fixture(t);
    const store = open();
    const initial = store.read(scenario);
    assert.deepEqual(
      initial.choices.map((c) => c.reason),
      [null, null],
    );
    const [a, b] = initial.choices;
    if (scenario === "overlap") {
      assert.equal(a.source, "online");
      assert.equal(b.source, "phone");
      assert.ok(a.start < b.start && b.start < a.end);
      assert.equal(Date.parse(a.end) - Date.parse(a.start), 3600000);
      assert.equal(Date.parse(b.end) - Date.parse(b.start), 1800000);
    } else {
      assert.equal(a.source, "online");
      assert.equal(b.source, "online");
      assert.ok(Date.parse(a.end) + 1800000 < Date.parse(b.start));
    }
    const results = await compete(filename, initial, [
      claim(initial, "first"),
      claim(initial, "second"),
    ]);
    assert.deepEqual(results.map((r) => r.code).sort(), ["CLAIMED", loser]);
    const final = open().read(scenario);
    assert.equal(
      final.winner,
      initial.choices[results.findIndex((r) => r.code === "CLAIMED")].id,
    );
    assert.equal(final.revision, 1);
    for (const result of results) assert.deepEqual(result.state, final);
    assert.deepEqual(store.act(scenario, claim(initial, final.winner)), {
      code: "OCCUPIED",
      state: final,
    });
    assert.deepEqual(store.act(scenario, control(initial, "reset")), {
      code: "STALE",
      state: final,
    });
  });
}

for (const [action, decline] of [
  ["pause", "PAUSED"],
  ["block", "BLOCKED"],
  ["reset", "STALE"],
]) {
  test(`a concurrent ${action} cannot remove an accepted visit`, async (t) => {
    const { filename, open } = fixture(t);
    const store = open();
    const initial = store.read("overlap");
    const [online, office] = await compete(filename, initial, [
      claim(initial, "first"),
      control(initial, action),
    ]);
    const final = store.read("overlap");
    if (online.code === "CLAIMED") {
      assert.equal(office.code, "STALE");
      assert.equal(final.winner, "first");
      assert.equal(store.schedule().officeWork.length, 2);
    } else {
      assert.equal(office.code, "UPDATED");
      assert.equal(online.code, decline);
      assert.equal(final.winner, null);
      assert.deepEqual(
        store.schedule().officeWork,
        sampleSchedule().officeWork,
      );
    }
    assert.deepEqual(office.state, final);
    assert.deepEqual(online.state, final);
  });
}

test("failed revision writes roll back both new claims and resets", (t) => {
  const { filename, open } = fixture(t);
  const writer = open(),
    reader = open();
  const initial = reader.read("overlap");
  const fault = new DatabaseSync(filename);
  function interrupt(body) {
    fault.exec(`CREATE TRIGGER interrupt_write BEFORE UPDATE ON capacity_days
      BEGIN SELECT RAISE(ABORT,'interrupted update'); END;`);
    assert.throws(() => writer.act("overlap", body), /interrupted update/);
    fault.exec("DROP TRIGGER interrupt_write");
  }
  try {
    interrupt(claim(initial, "first"));
    assert.deepEqual(reader.read("overlap"), initial);
    assert.deepEqual(reader.schedule(), sampleSchedule());
    const result = writer.act("overlap", claim(initial, "second"));
    assert.equal(result.code, "CLAIMED");
    interrupt(control(result.state, "reset"));
    assert.deepEqual(reader.read("overlap"), result.state);
    assert.equal(reader.schedule().officeWork.length, 2);
  } finally {
    fault.close();
  }
});

test("a pause stops online claims but still allows phone work, including travel", (t) => {
  const { open } = fixture(t);
  const owner = open(),
    other = open();
  const initial = owner.read("overlap");
  const pause = owner.act("overlap", control(initial, "pause"));
  assert.equal(pause.code, "UPDATED");
  assert.deepEqual(
    pause.state.choices.map((c) => c.reason),
    ["PAUSED", null],
  );
  assert.deepEqual(calculateOpenings(owner.schedule(), visit).openings, []);
  assert.equal(other.act("overlap", claim(initial, "first")).code, "PAUSED");
  const phone = other.act("overlap", claim(initial, "second"));
  assert.equal(phone.code, "CLAIMED");
  assert.equal(
    owner.act("overlap", control(pause.state, "resume")).code,
    "STALE",
  );
  const resumed = owner.act("overlap", control(phone.state, "resume")).state;
  assert.equal(resumed.paused, false);
  assert.deepEqual(owner.act("overlap", control(resumed, "block")), {
    code: "CONFLICT",
    state: resumed,
  });
  assert.deepEqual(owner.schedule().officeWork, [
    ...sampleSchedule().officeWork,
    {
      source: "phone",
      start: "2027-01-05T15:00:00.000Z",
      end: "2027-01-05T16:00:00.000Z",
    },
  ]);
  assert.deepEqual(calculateOpenings(owner.schedule(), visit).openings, []);
  assert.deepEqual(other.schedule().requests, sampleSchedule().requests);
});

test("blocking and pausing are independent, preserve existing work and reset only the chosen day", (t) => {
  const store = openCapacityStore();
  t.after(() => store.close());
  const tue = store.read("overlap"),
    wed = store.read("limit");
  assert.deepEqual(store.schedule(), sampleSchedule());
  assert.equal(store.act("overlap", claim(wed, "first")).code, "STALE");
  const blocked = store.act("overlap", control(tue, "block")).state;
  assert.deepEqual(
    blocked.choices.map((c) => c.reason),
    ["BLOCKED", "BLOCKED"],
  );
  assert.deepEqual(store.schedule().officeWork, sampleSchedule().officeWork);
  for (const id of ["first", "second"])
    assert.equal(store.act("overlap", claim(tue, id)).code, "BLOCKED");
  assert.deepEqual(calculateOpenings(store.schedule(), visit).openings, []);
  const free = store.act("overlap", control(blocked, "unblock")).state;
  assert.deepEqual(store.schedule(), sampleSchedule());
  const first = store.act("overlap", claim(free, "first")).state;
  assert.equal(first.winner, "first");
  assert.equal(store.schedule().officeWork[1].end, "2027-01-05T16:00:00.000Z");
  assert.deepEqual(store.act("overlap", control(first, "block")), {
    code: "CONFLICT",
    state: first,
  });
  assert.deepEqual(store.read("limit"), wed);
  const next = store.act("limit", claim(wed, "second")).state;
  assert.equal(next.winner, "second");
  const restricted = store.act("limit", control(next, "block")).state;
  assert.equal(restricted.blocked, true);
  const paused = store.act("limit", control(restricted, "pause")).state;
  assert.equal(paused.winner, "second");
  assert.deepEqual(
    paused.choices.map((c) => c.reason),
    ["BLOCKED", "OCCUPIED"],
  );
  const restored = store.act("limit", control(paused, "unblock")).state;
  assert.equal(restored.paused, true);
  const open = store.act("limit", control(restored, "resume")).state;
  assert.deepEqual(store.act("limit", claim(wed, "first")), {
    code: "LIMIT",
    state: open,
  });
  const reset = store.act("overlap", control(first, "reset")).state;
  assert.notEqual(reset.epoch, tue.epoch);
  assert.deepEqual(reset, { ...tue, epoch: reset.epoch });
  assert.deepEqual(store.schedule(), sampleSchedule());
  assert.equal(store.act("overlap", claim(tue, "second")).code, "STALE");
  assert.equal(store.act("overlap", control(tue, "pause")).code, "STALE");
  assert.deepEqual(store.read("limit"), open);
});

test("staggered unequal visits and one minute of travel overlap conflict in either order", () => {
  const day = {
    ...sampleSchedule(),
    protectedTime: [],
    stepMinutes: 1,
    workEnd: "13:30",
  };
  const early = {
    start: "2027-01-05T14:30:00.000Z",
    durationMinutes: 60,
    source: "online",
  };
  const later = {
    start: "2027-01-05T15:00:00.000Z",
    durationMinutes: 45,
    source: "phone",
  };
  const fits = (work, item) =>
    calculateOpenings(work, {
      ...visit,
      durationMinutes: item.durationMinutes,
    }).openings.some((o) => o.start === item.start);
  const occupied = ({ source, start, durationMinutes }) => ({
    ...day,
    officeWork: [
      ...day.officeWork,
      {
        source,
        start,
        end: new Date(
          Date.parse(start) + (durationMinutes + day.travelMinutes) * 60000,
        ).toISOString(),
      },
    ],
  });
  for (const second of [
    later,
    { ...later, start: "2027-01-05T15:59:00.000Z" },
  ]) {
    for (const [first, next] of [
      [early, second],
      [second, early],
    ]) {
      assert.equal(fits(day, first), true);
      assert.equal(fits(day, next), true);
      assert.equal(fits(occupied(first), next), false);
    }
  }
  assert.equal(
    fits(occupied(early), { ...later, start: "2027-01-05T16:00:00.000Z" }),
    true,
  );
});

test("fixed choices only accept a matching epoch and strict action shape", (t) => {
  const store = openCapacityStore();
  t.after(() => store.close());
  const saved = store.read("overlap"),
    request = claim(saved, "first");
  for (const scenario of ["unknown", ["limit"], null, "constructor"]) {
    assert.throws(() => store.read(scenario), {
      status: 404,
      code: "NOT_FOUND",
    });
    assert.throws(() => store.act(scenario, request), {
      status: 404,
      code: "NOT_FOUND",
    });
  }
  for (const body of [
    null,
    {},
    [],
    { ...request, choice: "third" },
    { ...request, epoch: 42 },
    { ...request, source: "phone" },
    { ...request, revision: 0 },
    { ...request, company: "maple-air" },
    { ...request, start: "09:30" },
    control(saved, "cancel"),
    { ...control(saved, "reset"), revision: "0" },
    { ...control(saved, "pause"), revision: -1 },
  ])
    assert.throws(() => store.act("overlap", body), {
      status: 400,
      code: "INVALID_ACTION",
    });
  assert.deepEqual(store.read("overlap"), saved);
});
