import {
  googleTestCalendarUrl,
  isTestCalendarId,
  readGoogleTestCalendar,
} from "./google-calendar-list-reader";

describe("BookNow Google CalendarList read", () => {
  const id = "cedar_test-1@group.calendar.google.com";
  const entry = {
    kind: "calendar#calendarListEntry",
    id,
    dataOwner: "office@example.invalid",
    accessRole: "writer",
    timeZone: "America/New_York",
  };

  it("requests just the saved calendar and the fields for verification", async () => {
    const url =
      "https://www.googleapis.com/calendar/v3/users/me/calendarList/cedar_test-1%40group.calendar.google.com?fields=kind,id,dataOwner,accessRole,timeZone,primary,deleted";
    expect(googleTestCalendarUrl(id)).toBe(url);
    const send = jest.fn().mockResolvedValue(Response.json(entry));
    await expect(readGoogleTestCalendar(id, send)).resolves.toEqual(entry);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(url, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: expect.any(AbortSignal),
    });
  });

  it("never calls transport for aliases, personal calendars or ambiguous targets", async () => {
    const send = jest.fn();
    expect(isTestCalendarId([id])).toBe(false);
    for (const value of [
      "",
      "primary",
      "office@example.invalid",
      "@group.calendar.google.com",
      " " + id,
      "../" + id,
      "%2F" + id,
      id.toUpperCase(),
      id + ".invalid",
      id + "\n",
      id + "?fields=*",
      "a".repeat(1024) + id,
    ]) {
      expect(() => googleTestCalendarUrl(value)).toThrow(
        "Invalid test calendar",
      );
      await expect(readGoogleTestCalendar(value, send)).resolves.toBeNull();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("ignores non-200 replies, malformed JSON and transport errors without retries", async () => {
    for (const status of [201, 206, 302, 401, 403, 404, 410, 429, 500]) {
      const response = Response.json(entry, { status });
      const send = jest.fn().mockResolvedValue(response);
      await expect(readGoogleTestCalendar(id, send)).resolves.toBeNull();
      expect(send).toHaveBeenCalledTimes(1);
    }
    for (const body of ["", "{", "null", "[]", '"unexpected"']) {
      const send = jest.fn().mockResolvedValue(new Response(body));
      await expect(readGoogleTestCalendar(id, send)).resolves.toBeNull();
    }
    const send = jest.fn().mockRejectedValue(new Error("private details"));
    await expect(readGoogleTestCalendar(id, send)).resolves.toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("refuses oversized or invalid UTF-8 even inside otherwise valid entries", async () => {
    const data = JSON.stringify(entry);
    const limit = 16 * 1024;
    const send = jest
      .fn()
      .mockResolvedValueOnce(new Response(data.padEnd(limit)))
      .mockResolvedValueOnce(new Response(data.padEnd(limit + 1)))
      .mockResolvedValueOnce(
        new Response(
          Buffer.concat([
            Buffer.from(data.slice(0, -1) + ',"extra":"'),
            Buffer.from([0xff]),
            Buffer.from('"}'),
          ]),
        ),
      );
    await expect(readGoogleTestCalendar(id, send)).resolves.toEqual(entry);
    await expect(readGoogleTestCalendar(id, send)).resolves.toBeNull();
    await expect(readGoogleTestCalendar(id, send)).resolves.toBeNull();
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("abandons an unresponsive connection and a stalled body on the same deadline", async () => {
    jest.useFakeTimers();
    try {
      for (const waitingForBody of [false, true]) {
        const cancel = jest.fn();
        const send = jest
          .fn<Promise<Response>, [string, RequestInit]>()
          .mockReturnValue(
            waitingForBody
              ? Promise.resolve(new Response(new ReadableStream({ cancel })))
              : new Promise<Response>(() => {}),
          );
        const result = readGoogleTestCalendar(id, send);
        await jest.advanceTimersByTimeAsync(8_000);
        await expect(result).resolves.toBeNull();
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][1].signal?.aborted).toBe(true);
        if (waitingForBody) expect(cancel).toHaveBeenCalledTimes(1);
      }
    } finally {
      jest.useRealTimers();
    }
  });
});
