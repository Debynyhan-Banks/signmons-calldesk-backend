// Shared server-side projection. The Node 24 preview imports this source
// directly, so keep it free of application dependencies and runtime TS syntax.
interface CrewAssignment {
  company: string;
  calendarOwner: string;
  timeZone: string;
}

interface Interval {
  start: string;
  end: string;
}

export interface CrewSchedule extends CrewAssignment {
  date: string;
  now: string;
  workStart: string;
  workEnd: string;
  noticeMinutes: number;
  travelMinutes: number;
  stepMinutes: number;
  dailyLimit: number;
  calendarBusy: readonly Interval[];
  protectedTime: readonly Interval[];
  // Existing jobs already include the crew's travel time.
  officeWork: readonly (Interval & { source: "phone" | "online" })[];
  // Unconfirmed requests consume neither capacity nor quota.
  requests?: readonly Interval[];
}

export interface CrewVisit extends CrewAssignment {
  durationMinutes: number;
}

export interface CrewOpenings {
  date: string;
  timeZone: string;
  openings: Interval[];
}

const minute = 60_000;
function requireValid(valid: unknown): asserts valid {
  if (!valid) throw new Error("Schedule unavailable");
}

// Internal projection, never an HTTP body. The caller resolves the current
// approval and the property in the selected office before reading capacity.
// Keep customer identifiers and payment data out of the schedule.
export interface ApprovedBookNowVisit {
  company: string;
  serviceId: string;
  revision: number;
  terms: {
    rule: string;
    requestContact: string | null;
    visitType: string;
    tradeId: string;
    templateId: string;
    feeCents: number;
    durationMinutes: number;
    calendarOwner: string | null;
    timeZone: string;
    zip: string;
  };
  address: {
    company: string;
    id: string;
    label: string;
    zip: string;
    propertyType: string;
    verified: boolean;
  };
  urgency: string;
  system: string;
}

const serviceKey =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Only the currently supported instant service can use this entry point.
// An approved office request has a separate customer agreement step.
export function getBookNowOpenings(
  schedule: CrewSchedule,
  visit: ApprovedBookNowVisit,
): CrewOpenings {
  const { company, serviceId, revision, terms, address, urgency, system } =
    visit;
  requireValid(
    typeof serviceId === "string" &&
      (serviceId === "primary" || serviceKey.test(serviceId)) &&
      Number.isSafeInteger(revision) &&
      revision > 0 &&
      terms.rule === "A" &&
      terms.requestContact === null &&
      terms.visitType === "service" &&
      terms.tradeId === "hvac" &&
      terms.templateId === "diagnostic-v1" &&
      Number.isSafeInteger(terms.feeCents) &&
      terms.feeCents >= 0 &&
      terms.feeCents <= 999999,
  );
  requireValid(
    address.verified === true &&
      address.company === company &&
      typeof address.id === "string" &&
      address.id.trim() &&
      typeof address.label === "string" &&
      address.label.trim() &&
      address.label.trim() !== "Unknown address" &&
      typeof address.zip === "string" &&
      /^[0-9]{5}$/.test(address.zip) &&
      address.zip === terms.zip &&
      address.propertyType === "RESIDENTIAL" &&
      urgency === "STANDARD" &&
      (system === "HEATING" || system === "COOLING"),
  );
  const { calendarOwner, timeZone, durationMinutes } = terms;
  requireValid(typeof calendarOwner === "string");
  return calculateOpenings(schedule, {
    company,
    calendarOwner,
    timeZone,
    durationMinutes,
  });
}

function instant(value: string) {
  requireValid(typeof value === "string");
  const ms = Date.parse(value);
  requireValid(
    Number.isFinite(ms) &&
      new Date(ms).toISOString() ===
        value.replace(/(T\d\d:\d\d:\d\d)Z$/, "$1.000Z"),
  );
  return ms;
}

function clockMinutes(value: string) {
  requireValid(
    typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value),
  );
  const [hour, minutes] = value.split(":").map(Number);
  return hour * 60 + minutes;
}

// Enumerate the offsets on either side of the local day in the four US
// setup zones. Round-trip every wall time so we never guess between repeated
// hours or shift nonexistent times into another booking window.
function crewClock(date: string, timeZone: string) {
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
  function local(ms: number) {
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
  function wall(ms: number) {
    return Date.parse(local(ms) + ":00Z");
  }
  const offsets = [
    ...new Set([base, base + 36 * 60 * minute].map((ms) => wall(ms) - ms)),
  ];
  return {
    sameDay: (ms: number) => local(ms).slice(0, 10) === date,
    resolve(minutes: number) {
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
export function calculateOpenings(
  schedule: CrewSchedule,
  visit: CrewVisit,
): CrewOpenings {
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

  const blocked: { start: number; end: number }[] = [];
  function block(item: Interval) {
    const start = instant(item.start);
    const end = instant(item.end);
    requireValid(start < end);
    blocked.push({ start, end });
    return start;
  }

  for (const intervals of [
    schedule.calendarBusy,
    schedule.protectedTime,
    schedule.officeWork,
  ]) {
    requireValid(Array.isArray(intervals));
  }
  for (const item of schedule.calendarBusy) block(item);
  for (const item of schedule.protectedTime) block(item);
  let onlineVisits = 0;
  for (const item of schedule.officeWork) {
    requireValid(item.source === "phone" || item.source === "online");
    const start = block(item);
    if (item.source === "online" && clock.sameDay(start)) onlineVisits++;
  }
  const result: CrewOpenings = { date, timeZone, openings: [] };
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
