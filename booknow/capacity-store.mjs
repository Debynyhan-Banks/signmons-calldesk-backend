// Two independent days for the synthetic Cedar crew. Only the server can
// choose visit lengths, start times, work sources and dispatch protections.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { sampleApprovals } from "./eligibility-preview.mjs";
import { openingVisit } from "./opening-visit.mjs";
import { calculateOpenings, sampleSchedule } from "./openings.mjs";
import { createVisitLedger } from "./visit-store.mjs";

const scenarios = ["overlap", "limit"];
const controls = ["pause", "resume", "block", "unblock", "reset"];

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

function ensure(ok) {
  if (!ok) throw new Error("Unverified crew day");
}

function validId(value) {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value,
    )
  );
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
    !validId(body.epoch) ||
    (claim
      ? !["first", "second"].includes(body.choice)
      : !controls.includes(body.action) ||
        !Number.isSafeInteger(body.revision) ||
        body.revision < 0)
  )
    reject(400, "INVALID_ACTION");
}

function validateConfirmation(body) {
  const keys = ["intent", "revision", "accepted", "epoch", "dayRevision"];
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(body, key)) ||
    !validId(body.intent) ||
    !validId(body.epoch) ||
    body.accepted !== true ||
    !Number.isSafeInteger(body.revision) ||
    body.revision < 1 ||
    !Number.isSafeInteger(body.dayRevision) ||
    body.dayRevision < 0
  )
    reject(400, "INVALID_VISIT");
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

export function openCapacityStore(
  filename = ":memory:",
  readApprovals = () => sampleApprovals("cedar-air"),
) {
  const db = new DatabaseSync(filename);
  try {
    db.exec(
      "PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE",
    );
    // The visit ledger belongs to this disposable crew day only. Refuse a
    // different exercise's database or a partially missing set of tables.
    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
      .all()
      .map(({ name }) => name);
    const required = [
      "capacity_days",
      "capacity_claims",
      "capacity_confirmations",
      "bookings",
      "jobs",
      "calendar_events",
    ];
    const fresh = tables.length === 0;
    if (!fresh) ensure(required.every((name) => tables.includes(name)));
    db.exec(`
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
    if (fresh) {
      const seed = db.prepare(
        "INSERT INTO capacity_days (scenario,epoch) VALUES (?,?)",
      );
      for (const scenario of scenarios) seed.run(scenario, randomUUID());
    }
    const store = prepareStore(db, readApprovals);
    db.exec("COMMIT");
    return store;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
    throw error;
  }
}

function prepareStore(db, readApprovals) {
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

  const sample = openingVisit(
    readApprovals,
    () => project(load("overlap").row).day,
  );
  const ledger = createVisitLedger(db, sample);
  // A capacity-only exercise can have a winner without a booking. An actual
  // confirmation binds the winning claim and the exact review to its receipt.
  db.exec(`CREATE TABLE IF NOT EXISTS capacity_confirmations (
    scenario TEXT PRIMARY KEY CHECK (scenario='overlap'),
    choice TEXT NOT NULL CHECK (choice='first'),
    epoch TEXT NOT NULL,
    dayRevision INTEGER NOT NULL CHECK (dayRevision >= 0),
    intent TEXT NOT NULL REFERENCES bookings(intent),
    reference TEXT NOT NULL REFERENCES bookings(reference),
    FOREIGN KEY (scenario,choice) REFERENCES capacity_claims(scenario,choice)
  ) STRICT`);
  const link = db.prepare(`INSERT INTO capacity_confirmations
    VALUES ('overlap','first',?,?,?,?)`);
  const linked = db.prepare("SELECT * FROM capacity_confirmations");
  const remove = [
    "capacity_confirmations",
    "calendar_events",
    "jobs",
    "bookings",
  ].map((table) => db.prepare(`DELETE FROM ${table} WHERE reference=?`));

  function load(scenario) {
    if (!scenarios.includes(scenario)) reject(404, "NOT_FOUND");
    const rows = select.all(scenario);
    // Either sample admits at most one winner. Never hide inconsistent data.
    ensure(rows.length === 1);
    const [row] = rows;
    ensure(validId(row.epoch) && Number.isSafeInteger(row.revision));
    if (scenario !== "overlap") return { row };
    const records = ledger.read();
    const confirmation = linked.get();
    ensure(Boolean(records) === Boolean(confirmation));
    if (records)
      ensure(
        row.winner === "first" &&
          !row.blocked &&
          confirmation.epoch === row.epoch &&
          confirmation.dayRevision < row.revision &&
          confirmation.intent === records.intent &&
          confirmation.reference === records.booking.reference,
      );
    return { row, records, confirmation };
  }

  function apply({ row, records }, body) {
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
      // Reset belongs to the selected fixture only. A stale reset cannot
      // delete a newly confirmed visit or affect another demo's ledger.
      if (records)
        for (const statement of remove)
          ensure(statement.run(records.booking.reference).changes === 1);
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

  function transact(scenario, begin, action) {
    db.exec(begin);
    try {
      const result = action(load(scenario));
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  function confirm(body) {
    validateConfirmation(body);
    const { intent, revision, epoch, dayRevision } = body;
    return transact(
      "overlap",
      "BEGIN IMMEDIATE",
      ({ row, records, confirmation }) => {
        if (epoch !== row.epoch) reject(409, "STALE");
        if (revision !== ledger.visit.revision) reject(409, "REVIEW_CHANGED");
        // A lost reply can be recovered even after pause. Only the exact
        // earlier review can return this result without a fresh decision.
        if (records?.intent === intent) {
          if (dayRevision !== confirmation.dayRevision) reject(409, "STALE");
          return records.booking;
        }
        if (row.winner || row.blocked) reject(409, "OCCUPIED");
        if (row.paused) reject(409, "PAUSED");
        if (dayRevision !== row.revision) reject(409, "STALE");
        // The ledger rechecks the current approval and the full trip against
        // the locked schedule before the claim itself makes the time busy.
        const receipt = ledger.book(intent, revision);
        claim.run("overlap", "first");
        save.run(row.paused, row.blocked, "overlap");
        link.run(epoch, dayRevision, intent, receipt.reference);
        const saved = load("overlap");
        ensure(
          saved.row.epoch === epoch &&
            saved.row.revision === dayRevision + 1 &&
            !saved.row.paused &&
            saved.confirmation?.dayRevision === dayRevision &&
            saved.records?.intent === intent &&
            saved.records.booking.reference === receipt.reference,
        );
        return saved.records.booking;
      },
    );
  }

  return {
    read: (scenario) => transact(scenario, "BEGIN", ({ row }) => snapshot(row)),
    schedule: () => transact("overlap", "BEGIN", ({ row }) => project(row).day),
    act(scenario, body) {
      if (!scenarios.includes(scenario)) reject(404, "NOT_FOUND");
      validate(body);
      return transact(scenario, "BEGIN IMMEDIATE", (current) => {
        const code = apply(current, body);
        const state = snapshot(load(scenario).row);
        return { code, state };
      });
    },
    review: () =>
      transact("overlap", "BEGIN", ({ row, records }) => ({
        visit: { ...ledger.visit },
        available: ledger.available(records),
        epoch: row.epoch,
        dayRevision: row.revision,
      })),
    confirm,
    status(intent) {
      if (!validId(intent)) reject(400, "INVALID_VISIT");
      return transact("overlap", "BEGIN", ({ records }) =>
        records?.intent === intent ? records.booking : null,
      );
    },
    office: () =>
      transact("overlap", "BEGIN", ({ records }) => {
        if (!records) return null;
        const { booking, job, event } = records;
        return { booking, job, event };
      }),
    close: () => db.close(),
  };
}
