import { readGoogleJson } from "./booknow-google-http";

// BookNow test calendars must have an explicit secondary calendar ID.
// The caller must also match the saved office and the actual Google entry.
export function isTestCalendarId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 1024 &&
    /^[a-z0-9][a-z0-9_-]*@group\.calendar\.google\.com$/.test(value)
  );
}

export function googleTestCalendarUrl(calendarId: string): string {
  if (!isTestCalendarId(calendarId)) throw new Error("Invalid test calendar");
  return (
    "https://www.googleapis.com/calendar/v3/users/me/calendarList/" +
    encodeURIComponent(calendarId) +
    "?fields=kind,id,dataOwner,accessRole,timeZone,primary,deleted"
  );
}

// Unregistered. Only the caller's office-bound transport can perform a read.
export async function readGoogleTestCalendar(
  calendarId: string,
  send: (url: string, init: RequestInit) => Promise<Response>,
): Promise<unknown> {
  const controller = new AbortController();
  const { signal } = controller;
  // Bound both connection setup and the body read, even if the transport
  // ignores cancellation. A late reply cannot establish the binding.
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, 8_000);
  });
  async function read() {
    const init = {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal,
    } as const;
    const response = await send(googleTestCalendarUrl(calendarId), init);
    return readGoogleJson(response, signal);
  }
  try {
    return await Promise.race([read(), deadline]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
