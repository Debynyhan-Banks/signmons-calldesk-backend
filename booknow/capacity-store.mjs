// Two independent days for the synthetic Cedar crew. Only the server can
// choose visit lengths, start times, work sources and dispatch protections.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { calculateOpenings, sampleSchedule } from "./openings.mjs";

const scenarios = ["overlap", "limit"];
const controls = ["pause", "resume", "block", "unblock", "reset"];

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

function validate(body) {
  const claim = body?.action === "claim";
  const keys = ["action", "epoch", claim ? "choice" : "revision"];
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(body, key)) ||
    typeof body.epoch !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      body.epoch,
    ) ||
    (claim
      ? !["first", "second"].includes(body.choice)
      : !controls.includes(body.action) ||
        !Number.isSafeInteger(body.revision) ||
        body.revision < 0)
  )
    reject(400, "INVALID_ACTION");
}

const after = (start, minutes) =>
  new Date(Date.parse(start) + minutes * 60_000).toISOString();

// Both samples are in the same Eastern standard-time week. Keep the
// original phone visit, calendar, request and protected hour on each day.
function fixture(scenario) {
  const day = sampleSchedule();
  if (scenario === "limit") {
    day.date = "2027-01-06";
    day.now = after(day.now, 1440);
    day.workEnd = "13:30";
    day.dailyLimit = 1;
    for (const key of [
      "officeWork",
      "calendarBusy",
      "protectedTime",
      "requests",
    ])
      for (const item of day[key]) {
        item.start = after(item.start, 1440);
        item.end = after(item.end, 1440);
      }
  }
  const utc = (hour) => day.date + "T" + hour + ":00.000Z";
  const choices = [
    { id: "first", source: "online", start: utc("14:30"), durationMinutes: 60 },
    scenario === "overlap"
      ? {
          id: "second",
          source: "phone",
          start: utc("15:00"),
          durationMinutes: 30,
        }
      : {
          id: "second",
          source: "online",
          start: utc("17:00"),
          durationMinutes: 60,
        },
  ];
  return { day, choices, block: { start: utc("15:00"), end: utc("15:30") } };
}

function project(row) {
  const { day, choices, block } = fixture(row.scenario);
  if (row.winner) {
    const { start, source, durationMinutes } = choices.find(
      ({ id }) => id === row.winner,
    );
    day.officeWork.push({
      start,
      source,
      end: after(start, durationMinutes + day.travelMinutes),
    });
  }
  const conflicts = day.officeWork.some(
    ({ start, end }) => block.start < end && block.end > start,
  );
  if (row.blocked) day.protectedTime.push(block);
  if (row.paused) day.dailyLimit = 0;
  return { day, choices, block, conflicts };
}

function reason(
  { day, block },
  paused,
  blocked,
  { source, start, durationMinutes },
) {
  const { company, calendarOwner, timeZone } = day;
  const visit = { company, calendarOwner, timeZone, durationMinutes };
  const fits = (schedule) =>
    calculateOpenings(schedule, visit).openings.some(
      (slot) => slot.start === start,
    );

  // Phone work shares hours, occupancy and travel but never the online cap.
  if (!fits({ ...day, dailyLimit: Number.MAX_SAFE_INTEGER })) {
    if (
      blocked &&
      start < block.end &&
      after(start, durationMinutes + day.travelMinutes) > block.start
    )
      return "BLOCKED";
    return "OCCUPIED";
  }
  if (source === "phone") return null;
  if (paused) return "PAUSED";
  return fits(day) ? null : "LIMIT";
}

function snapshot(row) {
  const projection = project(row);
  const choices = projection.choices.map((choice) => ({
    id: choice.id,
    source: choice.source,
    start: choice.start,
    end: after(choice.start, choice.durationMinutes),
    reason: reason(projection, row.paused, row.blocked, choice),
  }));
  return {
    ...row,
    paused: Boolean(row.paused),
    blocked: Boolean(row.blocked),
    choices,
  };
}

export function openCapacityStore(filename = ":memory:") {
  const db = new DatabaseSync(filename);
  try {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS capacity_days (
        scenario TEXT PRIMARY KEY CHECK (scenario IN ('overlap','limit')),
        epoch TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
        paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1)),
        blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0,1))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS capacity_claims (
        scenario TEXT NOT NULL REFERENCES capacity_days(scenario),
        choice TEXT NOT NULL CHECK (choice IN ('first','second')),
        PRIMARY KEY (scenario,choice)
      ) STRICT;
    `);
    const seed = db.prepare(`INSERT INTO capacity_days (scenario,epoch)
      VALUES (?,?) ON CONFLICT (scenario) DO NOTHING`);
    for (const scenario of scenarios) seed.run(scenario, randomUUID());
    return prepareStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

function prepareStore(db) {
  const select =
    db.prepare(`SELECT d.scenario, epoch, revision, paused, blocked, choice AS winner
    FROM capacity_days d LEFT JOIN capacity_claims USING (scenario) WHERE d.scenario = ?`);
  const save =
    db.prepare(`UPDATE capacity_days SET paused=?, blocked=?, revision=revision+1
    WHERE scenario=?`);
  const claim = db.prepare("INSERT INTO capacity_claims VALUES (?,?)");
  const clear = db.prepare("DELETE FROM capacity_claims WHERE scenario=?");
  const reset =
    db.prepare(`UPDATE capacity_days SET paused=0, blocked=0, revision=0, epoch=?
    WHERE scenario=?`);

  function load(scenario) {
    if (!scenarios.includes(scenario)) reject(404, "NOT_FOUND");
    const rows = select.all(scenario);
    // Either sample admits at most one winner. Never hide inconsistent data.
    if (rows.length !== 1) throw new Error("Invalid crew day");
    return rows[0];
  }

  function apply(row, body) {
    const { scenario, epoch, revision } = row;
    if (body.epoch !== epoch) return "STALE";
    if (body.action === "claim") {
      const choice = snapshot(row).choices.find(({ id }) => id === body.choice);
      if (choice.reason) return choice.reason;
      claim.run(scenario, choice.id);
      save.run(row.paused, row.blocked, scenario);
      return "CLAIMED";
    }
    if (body.revision !== revision) return "STALE";
    if (body.action === "reset") {
      clear.run(scenario);
      reset.run(randomUUID(), scenario);
      return "UPDATED";
    }
    if (body.action === "block" && project(row).conflicts) return "CONFLICT";
    const pauses = body.action === "pause" || body.action === "resume";
    const paused = pauses ? Number(body.action === "pause") : row.paused;
    const blocked = pauses ? row.blocked : Number(body.action === "block");
    if (paused !== row.paused || blocked !== row.blocked)
      save.run(paused, blocked, scenario);
    return "UPDATED";
  }

  function act(scenario, body) {
    if (!scenarios.includes(scenario)) reject(404, "NOT_FOUND");
    validate(body);
    // Claims race against the latest crew day under one writer lock. Only
    // controls require an unchanged revision. Reset invalidates both kinds.
    db.exec("BEGIN IMMEDIATE");
    try {
      const code = apply(load(scenario), body);
      const state = snapshot(load(scenario));
      db.exec("COMMIT");
      return { code, state };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    read: (scenario) => snapshot(load(scenario)),
    schedule: () => project(load("overlap")).day,
    act,
    close: () => db.close(),
  };
}
