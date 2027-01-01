// A complete synthetic crew day, including a clock for reproducible checks.
// Existing work includes travel. The request is just a preferred time.
export function sampleSchedule() {
  return {
    company: "cedar-air",
    calendarOwner: "crew-1",
    timeZone: "America/New_York",
    date: "2027-01-05",
    now: "2027-01-05T12:00:00.000Z",
    workStart: "08:00",
    workEnd: "12:00",
    noticeMinutes: 120,
    travelMinutes: 30,
    stepMinutes: 30,
    dailyLimit: 2,
    calendarBusy: [
      { start: "2027-01-05T13:00:00.000Z", end: "2027-01-05T14:00:00.000Z" },
    ],
    officeWork: [
      {
        source: "phone",
        start: "2027-01-05T13:00:00.000Z",
        end: "2027-01-05T14:30:00.000Z",
      },
    ],
    protectedTime: [
      { start: "2027-01-05T16:00:00.000Z", end: "2027-01-05T17:00:00.000Z" },
    ],
    requests: [
      { start: "2027-01-05T14:30:00.000Z", end: "2027-01-05T15:30:00.000Z" },
    ],
  };
}

const minute = 60_000;
function requireValid(valid) {
  if (!valid) throw new Error("Schedule unavailable");
}

function instant(value) {
  requireValid(typeof value === "string");
  const ms = Date.parse(value);
  requireValid(
    Number.isFinite(ms) &&
      new Date(ms).toISOString() ===
        value.replace(/(T\d\d:\d\d:\d\d)Z$/, "$1.000Z"),
  );
  return ms;
}

function clockMinutes(value) {
  requireValid(
    typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value),
  );
  const [hour, minutes] = value.split(":").map(Number);
  return hour * 60 + minutes;
}

// Enumerate the offsets on either side of the local day in the four US
// setup zones. Round-trip every wall time so we never guess between repeated
// hours or shift nonexistent times into another booking window.
function crewClock(date, timeZone) {
  requireValid(
    [
      "America/New_York",
      "America/Chicago",
      "America/Denver",
      "America/Los_Angeles",
    ].includes(timeZone),
  );
  requireValid(typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date));
  const base = instant(date + "T00:00:00Z");
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  function local(ms) {
    const parts = Object.fromEntries(
      formatter.formatToParts(ms).map(({ type, value }) => [type, value]),
    );
    return (
      parts.year +
      "-" +
      parts.month +
      "-" +
      parts.day +
      "T" +
      parts.hour +
      ":" +
      parts.minute
    );
  }
  function wall(ms) {
    return Date.parse(local(ms) + ":00Z");
  }
  const offsets = [
    ...new Set([base, base + 36 * 60 * minute].map((ms) => wall(ms) - ms)),
  ];
  return {
    sameDay: (ms) => local(ms).slice(0, 10) === date,
    resolve(minutes) {
      const desired = base + minutes * minute;
      const matches = offsets
        .map((offset) => desired - offset)
        .filter((ms) => wall(ms) === desired);
      return matches.length === 1 ? matches[0] : null;
    },
  };
}

// Read-only projection after the current approval has passed eligibility.
// Every busy interval is half-open and belongs to this one crew snapshot.
export function calculateOpenings(schedule, visit) {
  const {
    company,
    calendarOwner,
    timeZone,
    date,
    noticeMinutes,
    travelMinutes,
    stepMinutes,
    dailyLimit,
  } = schedule;
  const { durationMinutes } = visit;
  requireValid(
    typeof company === "string" &&
      company.trim() &&
      company === visit.company &&
      typeof calendarOwner === "string" &&
      calendarOwner.trim() &&
      calendarOwner === visit.calendarOwner &&
      timeZone === visit.timeZone &&
      Number.isInteger(durationMinutes) &&
      durationMinutes >= 15 &&
      durationMinutes <= 480 &&
      durationMinutes % 15 === 0 &&
      [noticeMinutes, travelMinutes, stepMinutes, dailyLimit].every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      ) &&
      stepMinutes > 0,
  );
  const earliest = instant(schedule.now) + noticeMinutes * minute;
  const startMinute = clockMinutes(schedule.workStart);
  const endMinute = clockMinutes(schedule.workEnd);
  const clock = crewClock(date, timeZone);
  requireValid(
    Number.isSafeInteger(earliest) &&
      startMinute < endMinute &&
      clock.resolve(startMinute) !== null &&
      clock.resolve(endMinute) !== null,
  );

  const blocked = [];
  let onlineVisits = 0;
  for (const key of ["calendarBusy", "protectedTime", "officeWork"]) {
    requireValid(Array.isArray(schedule[key]));
    for (const item of schedule[key]) {
      const start = instant(item.start);
      const end = instant(item.end);
      requireValid(start < end);
      if (key === "officeWork") {
        requireValid(["phone", "online"].includes(item.source));
        if (item.source === "online" && clock.sameDay(start)) onlineVisits++;
      }
      blocked.push({ start, end });
    }
  }
  const result = { date, timeZone, openings: [] };
  if (onlineVisits >= dailyLimit) return result;

  const total = durationMinutes + travelMinutes;
  for (let at = startMinute; at + total <= endMinute; at += stepMinutes) {
    const start = clock.resolve(at);
    if (start === null || start < earliest) continue;
    const end = start + durationMinutes * minute;
    const freeAt = start + total * minute;
    // A clock transition must not change the advertised length of the visit.
    if (
      clock.resolve(at + durationMinutes) !== end ||
      clock.resolve(at + total) !== freeAt
    )
      continue;
    if (blocked.some((period) => start < period.end && freeAt > period.start))
      continue;
    result.openings.push({
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
    });
  }
  return result;
}
