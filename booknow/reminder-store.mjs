// Booked local samples only. There is no address, delivery client or timer.
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { visitSample } from "./visit-sample.mjs";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const channels = ["email", "text"];

function reject(status = 400) {
  const code = status === 409 ? "STALE" : "INVALID_REMINDER";
  throw Object.assign(new Error(code), { status, code });
}

function ensure(ok) {
  if (!ok) throw new Error("Unverified reminder records");
}

function validate(plan, body) {
  const { action, version, email, text, channel, due } = body ?? {};
  const fields = ["action", "version"];
  if (action === "save") {
    fields.push("email", "text");
    if (
      typeof email !== "boolean" ||
      typeof text !== "boolean" ||
      (plan === "basic" && text)
    )
      reject();
  } else if (action === "fail" || action === "noReply") {
    fields.push("channel", "due");
    if (
      !channels.includes(channel) ||
      typeof due !== "string" ||
      !Number.isFinite(Date.parse(due)) ||
      new Date(due).toISOString() !== due
    )
      reject();
  } else if (action !== "reset" && action !== "move") reject();
  if (
    typeof version !== "string" ||
    !uuid.test(version) ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(body, key))
  )
    reject();
}

function example(week) {
  const { start, end } = visitSample(week).visit;
  return {
    start,
    end,
    due: new Date(Date.parse(start) - 24 * 60 * 60_000).toISOString(),
  };
}

// Simulated prior email permission is independent of phone verification.
function fresh(plan, due) {
  return {
    plan,
    reference: "BN-" + randomBytes(4).toString("hex").toUpperCase(),
    version: randomUUID(),
    moved: false,
    email: true,
    text: false,
    reminders: [{ channel: "email", due, state: "SCHEDULED" }],
  };
}

function summary(current, times) {
  const { start, end, due } = times[Number(current.moved)];
  const states = current.reminders
    .filter((row) => row.due === due)
    .map((row) => row.state);
  // A response for a superseded time stays in history only.
  const followUp = states.includes("FAILED")
    ? "FAILED"
    : states.includes("NO_REPLY")
      ? "NO_REPLY"
      : "NONE";
  return { ...current, status: "BOOKED", start, end, followUp };
}

function change(current, times, body) {
  if (body.version !== current.version) reject(409);
  const { action, email, text, channel } = body;
  if (action === "reset") return fresh(current.plan, times[0].due);
  if (action === "save") {
    if (email === current.email && text === current.text) return current;
    current.email = email;
    current.text = text;
  } else if (action === "move") {
    // This exercise observes a completed move. It never edits a calendar.
    if (current.moved) reject(409);
    current.moved = true;
  } else {
    const due = times[Number(current.moved)].due;
    const row = current.reminders.find(
      (item) => item.channel === channel && item.due === due,
    );
    if (body.due !== due || !current[channel] || row?.state !== "SCHEDULED")
      reject(409);
    row.state = action === "fail" ? "FAILED" : "NO_REPLY";
  }
  const due = times[Number(current.moved)].due;
  for (const row of current.reminders) {
    if (row.state === "SCHEDULED" && (row.due !== due || !current[row.channel]))
      row.state = "STOPPED";
  }
  for (const name of channels) {
    if (!current[name]) continue;
    const row = current.reminders.find(
      (item) => item.channel === name && item.due === due,
    );
    // Renewing consent cannot replay a failure or unanswered reminder.
    if (!row)
      current.reminders.push({ channel: name, due, state: "SCHEDULED" });
    else if (row.state === "STOPPED") row.state = "SCHEDULED";
  }
  current.reminders.sort(
    (a, b) => a.due.localeCompare(b.due) || a.channel.localeCompare(b.channel),
  );
  current.version = randomUUID();
  return current;
}

export function openReminderStore(filename = ":memory:") {
  const db = new DatabaseSync(filename);
  try {
    db.exec(
      "PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE",
    );
    const create = !db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table'")
      .get();
    if (create)
      db.exec(`
      CREATE TABLE reminder_visits (
        plan TEXT PRIMARY KEY CHECK (plan IN ('basic','plus')),
        reference TEXT NOT NULL UNIQUE,
        version TEXT NOT NULL UNIQUE,
        moved INTEGER NOT NULL CHECK (moved IN (0,1)),
        email INTEGER NOT NULL CHECK (email IN (0,1)),
        text INTEGER NOT NULL CHECK (text IN (0,1) AND (plan='plus' OR text=0)),
        snapshot TEXT NOT NULL
      ) STRICT;
      CREATE TABLE reminders (
        plan TEXT NOT NULL REFERENCES reminder_visits(plan),
        channel TEXT NOT NULL CHECK (channel='email' OR (channel='text' AND plan='plus')),
        due TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('SCHEDULED','STOPPED','FAILED','NO_REPLY')),
        PRIMARY KEY (plan,channel,due)
      ) STRICT;
    `);
    const store = prepare(db, create);
    db.exec("COMMIT");
    return store;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
    throw error;
  }
}

function prepare(db, create) {
  const days = new Map([
    ["basic", [example(1), example(2)]],
    ["plus", [example(3), example(4)]],
  ]);
  const visit = db.prepare("SELECT * FROM reminder_visits WHERE plan=?");
  const list = db.prepare(
    "SELECT channel,due,state FROM reminders WHERE plan=? ORDER BY due,channel",
  );
  const save = db.prepare(`INSERT INTO reminder_visits VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(plan) DO UPDATE SET reference=excluded.reference, version=excluded.version,
    moved=excluded.moved, email=excluded.email, text=excluded.text, snapshot=excluded.snapshot`);
  const schedule = db.prepare(`INSERT INTO reminders VALUES (?,?,?,?)
    ON CONFLICT(plan,channel,due) DO UPDATE SET state=excluded.state WHERE state!=excluded.state`);
  const clear = db.prepare("DELETE FROM reminders WHERE plan=?");

  function snapshot(plan) {
    const row = visit.get(plan);
    ensure(
      row && uuid.test(row.version) && /^BN-[0-9A-F]{8}$/.test(row.reference),
    );
    const result = summary(
      {
        plan,
        reference: row.reference,
        version: row.version,
        moved: Boolean(row.moved),
        email: Boolean(row.email),
        text: Boolean(row.text),
        reminders: list.all(plan).map((item) => ({ ...item })),
      },
      days.get(plan),
    );
    // Compare the independently stored choices, history and current flags.
    // A missing or damaged row cannot silently restore an opted-out channel.
    ensure(JSON.stringify(result) === row.snapshot);
    return result;
  }

  function write(current) {
    const { plan, reference, version, moved, email, text, reminders } = current;
    const expected = summary(current, days.get(plan));
    save.run(
      plan,
      reference,
      version,
      Number(moved),
      Number(email),
      Number(text),
      JSON.stringify(expected),
    );
    for (const row of reminders)
      schedule.run(plan, row.channel, row.due, row.state);
    const saved = snapshot(plan);
    ensure(isDeepStrictEqual(saved, expected));
    return saved;
  }
  if (create)
    for (const [plan, times] of days) write(fresh(plan, times[0].due));

  function transact(plan, body) {
    if (!days.has(plan)) reject();
    if (body !== undefined) validate(plan, body);
    db.exec(body === undefined ? "BEGIN" : "BEGIN IMMEDIATE");
    try {
      const current = snapshot(plan);
      const version = current.version;
      let result = current;
      if (body) {
        const next = change(current, days.get(plan), body);
        if (body.action === "reset") clear.run(plan);
        if (next.version !== version) result = write(next);
      }
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    read: (plan) => transact(plan),
    act: (plan, body) => transact(plan, body ?? null),
    close: () => db.close(),
  };
}
