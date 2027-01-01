import assert from "node:assert/strict";
import test from "node:test";
import { calculateOpenings, sampleSchedule } from "./openings.mjs";

const visit = {
  company: "cedar-air",
  calendarOwner: "crew-1",
  timeZone: "America/New_York",
  durationMinutes: 60,
};
const expected = {
  date: "2027-01-05",
  timeZone: visit.timeZone,
  openings: [
    { start: "2027-01-05T14:30:00.000Z", end: "2027-01-05T15:30:00.000Z" },
  ],
};

function starts(day = {}, terms = {}) {
  const result = calculateOpenings(
    { ...sampleSchedule(), ...day },
    { ...visit, ...terms },
  );
  return result.openings.map(({ start }) => start.slice(11, 16));
}

test("Tuesday offers 9:30 Eastern once and exposes only the on-site visit", () => {
  const schedule = sampleSchedule();
  assert.deepEqual(calculateOpenings(schedule, visit), expected);
  assert.deepEqual(calculateOpenings(schedule, visit), expected);
  assert.deepEqual(schedule, sampleSchedule());
  assert.deepEqual(schedule.requests, expected.openings);
  assert.deepEqual(starts({ requests: [] }), ["14:30"]);
  schedule.officeWork.push({ ...schedule.requests[0], source: "phone" });
  assert.deepEqual(calculateOpenings(schedule, visit), {
    ...expected,
    openings: [],
  });
  assert.deepEqual(starts(), ["14:30"]);
});

test("office work and calendar events block independently, protected time is never sold", () => {
  assert.deepEqual(starts({ officeWork: [] }), ["14:00", "14:30"]);
  assert.deepEqual(starts({ calendarBusy: [] }), ["14:30"]);
  assert.deepEqual(starts({ protectedTime: [] }), ["14:30", "15:00", "15:30"]);
  assert.deepEqual(starts({ workStart: "10:00" }), []);
  assert.deepEqual(starts({ workEnd: "10:59" }), []);
  assert.deepEqual(starts({ workEnd: "11:00" }), ["14:30"]);
});

test("the entire visit plus travel must fit and touching boundaries are allowed", () => {
  assert.deepEqual(starts({}, { durationMinutes: 75 }), []);
  assert.deepEqual(starts({ travelMinutes: 31 }), []);
  assert.deepEqual(starts({ travelMinutes: 0 }), ["14:30", "15:00"]);
  assert.deepEqual(starts({ stepMinutes: 15 }, { durationMinutes: 45 }), [
    "14:30",
    "14:45",
  ]);
  for (const period of [
    { start: "2027-01-05T14:00:00Z", end: "2027-01-05T14:30:00.001Z" },
    { start: "2027-01-05T15:00:00Z", end: "2027-01-05T15:01:00Z" },
    { start: "2027-01-05T15:59:59.999Z", end: "2027-01-05T16:02:00Z" },
    { start: "2027-01-04T23:30:00Z", end: "2027-01-06T01:00:00Z" },
  ])
    assert.deepEqual(starts({ calendarBusy: [period] }), []);
  assert.deepEqual(
    starts({
      calendarBusy: [
        { start: "2027-01-05T14:00:00Z", end: "2027-01-05T14:30:00Z" },
        { start: "2027-01-05T16:00:00Z", end: "2027-01-05T16:20:00Z" },
      ],
    }),
    ["14:30"],
  );
});

test("minimum notice is measured in elapsed time, with equality allowed", () => {
  assert.deepEqual(starts({ now: "2027-01-05T12:30:00Z" }), ["14:30"]);
  assert.deepEqual(starts({ now: "2027-01-05T12:30:00.001Z" }), []);
  assert.deepEqual(starts({ noticeMinutes: 151 }), []);
  assert.deepEqual(starts({ now: "2027-01-06T00:00:00Z" }), []);
});

test("only online work starting on the local date counts against the ceiling", () => {
  const day = sampleSchedule();
  day.dailyLimit = 1;
  assert.deepEqual(starts(day), ["14:30"]);
  day.officeWork.push({
    source: "online",
    start: "2027-01-05T03:00:00Z",
    end: "2027-01-05T04:00:00Z",
  });
  assert.deepEqual(starts(day), ["14:30"]);
  day.officeWork.push({
    source: "online",
    start: "2027-01-06T03:00:00Z",
    end: "2027-01-06T04:00:00Z",
  });
  assert.deepEqual(starts(day), []);
  assert.deepEqual(starts({ ...day, dailyLimit: 2 }), ["14:30"]);
});

function clearDay(date) {
  return {
    date,
    calendarBusy: [],
    protectedTime: [],
    officeWork: [],
    requests: [],
    workStart: "09:30",
    workEnd: "11:00",
  };
}

test("local hours shift in UTC at both daylight saving boundaries", () => {
  for (const [date, utcStart] of [
    ["2027-03-13", "14:30"],
    ["2027-03-14", "13:30"],
    ["2027-11-06", "13:30"],
    ["2027-11-07", "14:30"],
  ])
    assert.deepEqual(starts(clearDay(date)), [utcStart]);
  const timeZone = "America/Los_Angeles";
  assert.deepEqual(
    starts({ ...clearDay("2027-07-06"), timeZone }, { timeZone }),
    ["16:30"],
  );
});

test("missing, repeated and clock-crossing local visits are never offered", () => {
  const spring = {
    ...clearDay("2027-03-14"),
    workStart: "00:00",
    workEnd: "04:00",
    travelMinutes: 0,
  };
  const fall = { ...spring, date: "2027-11-07" };
  assert.deepEqual(starts(spring, { durationMinutes: 30 }), [
    "05:00",
    "05:30",
    "06:00",
    "07:00",
    "07:30",
  ]);
  assert.deepEqual(starts(fall, { durationMinutes: 30 }), [
    "04:00",
    "07:00",
    "07:30",
    "08:00",
    "08:30",
  ]);
  assert.deepEqual(starts(spring, { durationMinutes: 90 }), ["05:00"]);
  assert.deepEqual(starts(fall, { durationMinutes: 90 }), ["07:00", "07:30"]);
  assert.throws(() => starts({ ...spring, workStart: "02:30" }));
  assert.throws(() => starts({ ...fall, workEnd: "01:00" }));
});

test("unavailable, inconsistent or malformed inputs never look like a checked day", () => {
  for (const edits of [
    { company: "maple-air" },
    { calendarOwner: "other" },
    { timeZone: "America/Denver" },
    { now: "2027-01-05T07:00:00" },
    { date: "2027-02-29" },
    { date: "invalid" },
    { noticeMinutes: -5 },
    { travelMinutes: 0.5 },
    { stepMinutes: 0 },
    { dailyLimit: null },
    { workStart: "12:00" },
    { workEnd: "12:60" },
    { workEnd: "02:00" },
    { calendarBusy: null },
    { officeWork: undefined },
    { protectedTime: {} },
    { calendarBusy: [{ start: "2027-01-05", end: "2027-01-06" }] },
    {
      calendarBusy: [
        { start: "2027-02-30T13:00:00Z", end: "2027-03-10T13:00:00Z" },
      ],
    },
    { officeWork: [{ ...expected.openings[0], source: "unknown" }] },
    {
      protectedTime: [
        { start: "2027-01-05T14:00:00Z", end: "2027-01-05T13:59:59Z" },
      ],
    },
    { dailyLimit: 0, calendarBusy: [null] },
  ])
    assert.throws(() => starts(edits));
  for (const durationMinutes of [0, 20, 481, "60", null, NaN])
    assert.throws(() => starts({}, { durationMinutes }));
  assert.throws(() => starts({ timeZone: "invalid" }, { timeZone: "invalid" }));
  assert.throws(() => calculateOpenings(undefined, visit));
});
