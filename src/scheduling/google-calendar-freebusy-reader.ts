import { isProxy } from "node:util/types";
import { readGoogleJson } from "./booknow-google-http";
import { isTestCalendarId } from "./google-calendar-list-reader";

export type BookNowAvailabilityWindow = {
  timeMin: string;
  timeMax: string;
};

type BusyInterval = { start: string; end: string };
type Transport = (url: string, init: RequestInit) => Promise<Response>;

const endpoint = "https://www.googleapis.com/calendar/v3/freeBusy";
const day = 24 * 60 * 60 * 1000;

function record(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || isProxy(value)) return null;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const keys = Reflect.ownKeys(value);
  if (
    !required.every((key) => keys.includes(key)) ||
    !keys.every(
      (key) =>
        typeof key === "string" &&
        (required.includes(key) || optional.includes(key)),
    )
  )
    return null;
  const fields: [string, unknown][] = [];
  for (const key of keys as string[]) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      !descriptor?.enumerable ||
      !Object.prototype.hasOwnProperty.call(descriptor, "value")
    )
      return null;
    fields.push([key, descriptor.value]);
  }
  return Object.fromEntries(fields);
}

// Google can return UTC seconds, fractional seconds or an RFC3339 offset.
// Validate the civil timestamp before applying an offset: Date.parse alone
// can normalize a nonexistent date into a different, apparently valid day.
function instant(value: unknown): number | null {
  if (typeof value !== "string" || /\s/.test(value)) return null;
  const parts =
    /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?(Z|([+-])(\d\d):(\d\d))$/.exec(
      value,
    );
  if (!parts) return null;
  const [, civil, fraction, zone, sign, hour, minute] = parts;
  const wall = civil + "." + (fraction ?? "").padEnd(3, "0") + "Z";
  const wallMs = Date.parse(wall);
  if (!Number.isFinite(wallMs) || new Date(wallMs).toISOString() !== wall)
    return null;
  if (zone === "Z") return wallMs;
  // RFC3339 negative zero denotes an unknown local offset. Fail closed
  // rather than accepting it as a definitively reported provider offset.
  if (zone === "-00:00") return null;
  const hours = Number(hour);
  const minutes = Number(minute);
  if (hours > 23 || minutes > 59) return null;
  return wallMs - (sign === "+" ? 1 : -1) * (hours * 60 + minutes) * 60_000;
}

function copyWindow(value: unknown): BookNowAvailabilityWindow | null {
  const fields = record(value, ["timeMin", "timeMax"]);
  if (!fields) return null;
  const { timeMin, timeMax } = fields;
  if (typeof timeMin !== "string" || typeof timeMax !== "string") return null;
  const min = instant(timeMin);
  const max = instant(timeMax);
  if (
    min === null ||
    max === null ||
    new Date(min).toISOString() !== timeMin ||
    new Date(max).toISOString() !== timeMax ||
    max <= min ||
    max - min > day
  )
    return null;
  return Object.freeze({ timeMin, timeMax });
}

// The caller and response must use the same short explicit test window.
// Never silently broaden it to a whole date or another time zone.
export function isBookNowAvailabilityWindow(
  value: unknown,
): value is BookNowAvailabilityWindow {
  try {
    return copyWindow(value) !== null;
  } catch {
    return false;
  }
}

function emptyErrors(value: Record<string, unknown>) {
  return (
    !Object.prototype.hasOwnProperty.call(value, "errors") ||
    (Array.isArray(value.errors) && value.errors.length === 0)
  );
}

function verifiedBusy(
  body: unknown,
  calendarId: string,
  window: BookNowAvailabilityWindow,
): readonly BusyInterval[] | null {
  const result = record(
    body,
    ["kind", "timeMin", "timeMax", "calendars"],
    ["groups", "errors"],
  );
  const min = Date.parse(window.timeMin);
  const max = Date.parse(window.timeMax);
  if (
    !result ||
    result.kind !== "calendar#freeBusy" ||
    instant(result.timeMin) !== min ||
    instant(result.timeMax) !== max ||
    !emptyErrors(result) ||
    (Object.prototype.hasOwnProperty.call(result, "groups") &&
      record(result.groups, []) === null)
  )
    return null;

  const calendars = record(result.calendars, [calendarId]);
  const calendar =
    calendars && record(calendars[calendarId], ["busy"], ["errors"]);
  if (!calendar || !emptyErrors(calendar) || !Array.isArray(calendar.busy))
    return null;

  const busy: BusyInterval[] = [];
  for (const entry of calendar.busy as unknown[]) {
    const interval = record(entry, ["start", "end"]);
    if (!interval) return null;
    const start = instant(interval.start);
    const end = instant(interval.end);
    if (
      start === null ||
      end === null ||
      start < min ||
      end > max ||
      start >= end
    )
      return null;
    busy.push(
      Object.freeze({
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
      }),
    );
  }
  return Object.freeze(busy);
}

// Unregistered read-only query. The private authorized caller must bind the
// injected transport to the reviewed local office and exact calendar. This
// module neither chooses credentials nor uses a default fetch.
export async function readGoogleTestFreeBusy(
  calendarId: string,
  window: BookNowAvailabilityWindow,
  send: Transport,
): Promise<readonly BusyInterval[] | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    if (
      !isTestCalendarId(calendarId) ||
      /\s/.test(calendarId) ||
      typeof send !== "function" ||
      isProxy(send)
    )
      return null;
    const copied = copyWindow(window);
    if (!copied) return null;
    const requested: BookNowAvailabilityWindow = copied;

    const controller = new AbortController();
    const { signal } = controller;
    // The deadline covers the transport and decompressed response body,
    // including a transport or stream that does not cooperate with abort.
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, 8_000);
    });
    async function read() {
      const request = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...requested,
          timeZone: "UTC",
          groupExpansionMax: 1,
          calendarExpansionMax: 1,
          items: [{ id: calendarId }],
        }),
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        signal,
      } as const;
      const response = await send(endpoint, request);
      const body = await readGoogleJson(response, signal);
      return signal.aborted ? null : verifiedBusy(body, calendarId, requested);
    }
    return await Promise.race([read(), deadline]);
  } catch {
    // No provider details, request identity or failure body escape.
    return null;
  } finally {
    clearTimeout(timer);
  }
}
