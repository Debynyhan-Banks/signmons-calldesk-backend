import { isEmail } from "class-validator";

// A saved office selection names a logical calendar. Only the server's
// separately reviewed test target associates it with a Google calendar.
export type BookNowCalendarSelection = {
  tenantId: string;
  company: string;
  crew: string;
  ownerId: string;
  connectionId: string;
  calendarId: string;
  version: string;
  timeZone: string;
};

export type BookNowCalendarTarget = BookNowCalendarSelection & {
  purpose: "dedicated-test";
  googleCalendarId: string;
  dataOwner: string;
};

const tenantId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const version =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const serviceZones = new Set([
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
]);

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/\s/.test(value);
}

function validTarget(target: BookNowCalendarTarget): boolean {
  return (
    target?.purpose === "dedicated-test" &&
    !Array.isArray(target) &&
    identifier(target.tenantId) &&
    tenantId.test(target.tenantId) &&
    identifier(target.company) &&
    identifier(target.crew) &&
    identifier(target.ownerId) &&
    identifier(target.connectionId) &&
    identifier(target.calendarId) &&
    identifier(target.version) &&
    version.test(target.version) &&
    serviceZones.has(target.timeZone) &&
    identifier(target.googleCalendarId) &&
    identifier(target.dataOwner) &&
    isEmail(target.dataOwner, { allow_utf8_local_part: false })
  );
}

export function matchesCalendarSelection(
  target: BookNowCalendarTarget,
  current: BookNowCalendarSelection | null,
): boolean {
  return (
    validTarget(target) &&
    current != null &&
    !Array.isArray(current) &&
    current.tenantId === target.tenantId &&
    current.company === target.company &&
    current.crew === target.crew &&
    current.ownerId === target.ownerId &&
    current.connectionId === target.connectionId &&
    current.calendarId === target.calendarId &&
    current.version === target.version &&
    current.timeZone === target.timeZone
  );
}

// CalendarList.get distinguishes the data owner of a secondary calendar
// from the current user's role. Both must match the test requirements.
export function matchesCalendarMetadata(
  target: BookNowCalendarTarget,
  body: unknown,
): boolean {
  if (
    !validTarget(target) ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  )
    return false;
  const entry = body as Record<string, unknown>;
  return (
    entry.kind === "calendar#calendarListEntry" &&
    entry.id === target.googleCalendarId &&
    entry.dataOwner === target.dataOwner &&
    entry.timeZone === target.timeZone &&
    (entry.accessRole === "owner" || entry.accessRole === "writer") &&
    (!("primary" in entry) || entry.primary === false) &&
    (!("deleted" in entry) || entry.deleted === false)
  );
}
