// BookNow test calendars must have an explicit secondary calendar ID.
// The caller must also match the saved office and the actual Google entry.
export function isTestCalendarId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 1024 &&
    /^[a-z0-9][a-z0-9_-]*@group\.calendar\.google\.com$/.test(value)
  );
}

// Unregistered. Only the caller's office-bound transport can perform a read.
export async function readGoogleTestCalendar(
  calendarId: string,
  send: (url: string, init: RequestInit) => Promise<Response>,
): Promise<unknown> {
  if (!isTestCalendarId(calendarId)) return null;
  const url =
    "https://www.googleapis.com/calendar/v3/users/me/calendarList/" +
    encodeURIComponent(calendarId) +
    "?fields=kind,id,dataOwner,accessRole,timeZone,primary,deleted";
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
    const response = await send(url, init);
    if (signal.aborted || response.status !== 200 || response.redirected) {
      await response.body?.cancel();
      return null;
    }
    const entry: unknown = await response.json();
    return entry && typeof entry === "object" && !Array.isArray(entry)
      ? entry
      : null;
  }
  try {
    return await Promise.race([read(), deadline]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
