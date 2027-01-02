import {
  type BookNowAvailabilityWindow,
  isBookNowAvailabilityWindow,
  readGoogleTestFreeBusy,
} from "./google-calendar-freebusy-reader";

describe("BookNow Google FreeBusy read", () => {
  const id = "fixture_test-1@group.calendar.google.com";
  const other = "fixture_other@group.calendar.google.com";
  const window: BookNowAvailabilityWindow = {
    timeMin: "2027-01-05T13:00:00.000Z",
    timeMax: "2027-01-05T17:00:00.000Z",
  };
  const expected = {
    kind: "calendar#freeBusy",
    timeMin: window.timeMin,
    timeMax: window.timeMax,
    calendars: { [id]: { busy: [] } },
  };
  const sendResponse = (body: unknown) =>
    jest.fn().mockResolvedValue(Response.json(body));

  it("issues one exact read-only POST for the reviewed calendar and explicit window", async () => {
    const send = sendResponse(expected);
    const result = await readGoogleTestFreeBusy(id, window, send);
    expect(result).toEqual([]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      "https://www.googleapis.com/calendar/v3/freeBusy",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...window,
          timeZone: "UTC",
          groupExpansionMax: 1,
          calendarExpansionMax: 1,
          items: [{ id }],
        }),
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("normalizes valid provider instants, exact boundaries and checked-empty errors without returning provider metadata", async () => {
    const busy = [
      { start: "2027-01-05T08:00:00-05:00", end: "2027-01-05T14:00:00Z" },
      {
        start: "2027-01-05T14:00:00.1Z",
        end: "2027-01-05T14:45:00.01Z",
      },
      {
        start: "2027-01-05T16:30:00.000Z",
        end: "2027-01-05T18:00:00+01:00",
      },
    ];
    const send = sendResponse({
      ...expected,
      timeMin: "2027-01-05T08:00:00-05:00",
      timeMax: "2027-01-05T17:00:00Z",
      groups: {},
      errors: [],
      calendars: { [id]: { busy, errors: [] } },
    });
    const normalized = await readGoogleTestFreeBusy(id, window, send);
    expect(normalized).toEqual([
      { start: window.timeMin, end: "2027-01-05T14:00:00.000Z" },
      {
        start: "2027-01-05T14:00:00.100Z",
        end: "2027-01-05T14:45:00.010Z",
      },
      { start: "2027-01-05T16:30:00.000Z", end: window.timeMax },
    ]);
    expect(Object.isFrozen(normalized)).toBe(true);
    expect(normalized?.every(Object.isFrozen)).toBe(true);
    expect(JSON.stringify(normalized)).not.toContain(id);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(
      readGoogleTestFreeBusy(
        id,
        window,
        sendResponse({
          ...expected,
          groups: {},
          calendars: { [id]: { busy: [], errors: [] } },
        }),
      ),
    ).resolves.toEqual([]);
  });

  it("pins a defensive copy of the exact window before invoking transport", async () => {
    const mutable = { ...window };
    const send = jest
      .fn<Promise<Response>, [string, RequestInit]>()
      .mockImplementation(() => {
        mutable.timeMin = "2027-01-05T14:00:00.000Z";
        return Promise.resolve(Response.json(expected));
      });
    await expect(readGoogleTestFreeBusy(id, mutable, send)).resolves.toEqual(
      [],
    );
    const body = send.mock.calls[0][1].body;
    if (typeof body !== "string") throw new Error("Expected request JSON");
    expect(JSON.parse(body)).toMatchObject(window);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("rejects bad IDs and strict input windows without any transport call", async () => {
    const send = jest.fn();
    let getters = 0;
    const getter = Object.defineProperty({ ...window }, "timeMin", {
      enumerable: true,
      get() {
        getters++;
        return window.timeMin;
      },
    });
    const proxy = new Proxy(window, {
      ownKeys() {
        getters++;
        return [];
      },
    });
    for (const bad of [
      null,
      [],
      undefined,
      {},
      { timeMin: window.timeMin },
      { ...window, calendarId: id },
      { ...window, [Symbol("private")]: true },
      { ...window, timeMax: window.timeMin },
      { ...window, timeMax: "2027-01-05T12:00:00.000Z" },
      { ...window, timeMax: "2027-01-06T13:00:00.001Z" },
      { ...window, timeMin: "2027-01-05T13:00:00Z" },
      { ...window, timeMin: "2027-01-05T08:00:00.000-05:00" },
      { ...window, timeMin: window.timeMin + "\n" },
      {
        timeMin: "2027-02-29T13:00:00.000Z",
        timeMax: "2027-03-01T14:00:00.000Z",
      },
      { timeMin: "2027-01-05T13:00:60.000Z", timeMax: window.timeMax },
      { timeMin: 1, timeMax: window.timeMax },
      getter,
      proxy,
      Object.create(window),
    ]) {
      expect(isBookNowAvailabilityWindow(bad)).toBe(false);
      await expect(
        readGoogleTestFreeBusy(id, bad as BookNowAvailabilityWindow, send),
      ).resolves.toBeNull();
    }
    expect(getters).toBe(0);
    for (const bad of [
      "",
      "primary",
      "owner@example.invalid",
      id + "\n",
      id + "\r",
      id + "\t",
      id + " ",
      " " + id,
      id.toUpperCase(),
      "../" + id,
      "%2F" + id,
      id + "?fields=*",
      id + ".invalid",
      "a".repeat(1024) + id,
      [id],
    ])
      await expect(
        readGoogleTestFreeBusy(bad as string, window, send),
      ).resolves.toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(isBookNowAvailabilityWindow(window)).toBe(true);
    expect(
      isBookNowAvailabilityWindow({
        timeMin: window.timeMin,
        timeMax: "2027-01-06T13:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      isBookNowAvailabilityWindow(Object.assign(Object.create(null), window)),
    ).toBe(true);
  });

  it("rejects response errors, foreign calendars, groups, mismatched window and extra response fields", async () => {
    for (const body of [
      {},
      { ...expected, kind: "calendar#events" },
      { ...expected, timeMin: "2027-01-05T13:00:00.001Z" },
      { ...expected, timeMin: "2027-01-05T13:00:00-00:00" },
      { ...expected, timeMax: "2027-01-05T17:00:01Z" },
      { ...expected, timeMax: "2027-01-05T17:00:00.000Z\n" },
      { ...expected, privateDetail: "synthetic" },
      { ...expected, error: { message: "private detail" } },
      { ...expected, errors: [{ reason: "internalError" }] },
      { ...expected, errors: null },
      { ...expected, errors: {} },
      { ...expected, groups: { "foreign-group": {} } },
      { ...expected, groups: [] },
      { ...expected, groups: null },
      { ...expected, calendars: null },
      { ...expected, calendars: {} },
      { ...expected, calendars: { [other]: { busy: [] } } },
      {
        ...expected,
        calendars: { ...expected.calendars, [other]: { busy: [] } },
      },
      { ...expected, calendars: { [id]: null } },
      { ...expected, calendars: { [id]: { errors: [] } } },
      { ...expected, calendars: { [id]: { busy: null } } },
      {
        ...expected,
        calendars: { [id]: { busy: [], privateDetail: "synthetic" } },
      },
      {
        ...expected,
        calendars: { [id]: { busy: [], errors: [{ reason: "notFound" }] } },
      },
      {
        ...expected,
        calendars: {
          [id]: { busy: [], errors: [{ reason: "futureUnknown" }] },
        },
      },
      { ...expected, calendars: { [id]: { busy: [], errors: {} } } },
      { ...expected, calendars: { [id]: { busy: [], errors: null } } },
    ]) {
      const send = sendResponse(body);
      await expect(
        readGoogleTestFreeBusy(id, window, send),
      ).resolves.toBeNull();
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects every malformed or out-of-window busy interval, without silently returning an empty or partial result", async () => {
    const valid = { start: window.timeMin, end: "2027-01-05T14:00:00.000Z" };
    for (const bad of [
      null,
      {},
      [],
      { start: valid.start },
      { ...valid, summary: "private detail" },
      { ...valid, start: "2027-01-05T12:59:59.999Z" },
      { ...valid, end: "2027-01-05T17:00:00.001Z" },
      { ...valid, start: valid.end },
      { ...valid, start: window.timeMax },
      { ...valid, start: "2027-02-30T13:00:00Z" },
      { ...valid, start: "2027-01-05T24:00:00Z" },
      { ...valid, start: "2027-01-05T13:00:60Z" },
      { ...valid, start: "2027-01-05T13:00:00" },
      { ...valid, start: "2027-01-05T13:00:00.0001Z" },
      { ...valid, start: "2027-01-05T13:00:00+24:00" },
      { ...valid, start: "2027-01-05T13:00:00-00:00" },
      { ...valid, start: "2027-01-05T13:00:00-05:60" },
      { ...valid, start: "2027-01-05T08:00:00-0500" },
      { ...valid, start: valid.start + "\n" },
      { ...valid, end: 1 },
    ]) {
      const send = sendResponse({
        ...expected,
        calendars: { [id]: { busy: [valid, bad] } },
      });
      await expect(
        readGoogleTestFreeBusy(id, window, send),
      ).resolves.toBeNull();
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it("fails closed on non-200 replies, redirects, malformed JSON and transport rejection without retries", async () => {
    for (const status of [201, 206, 302, 400, 401, 403, 404, 410, 429, 500]) {
      const send = jest
        .fn()
        .mockResolvedValue(Response.json(expected, { status }));
      await expect(
        readGoogleTestFreeBusy(id, window, send),
      ).resolves.toBeNull();
      expect(send).toHaveBeenCalledTimes(1);
    }
    const redirected = Object.defineProperty(
      Response.json(expected),
      "redirected",
      {
        value: true,
      },
    );
    for (const response of [
      redirected,
      new Response(""),
      new Response("{"),
      new Response("null"),
      new Response("[]"),
      new Response('"unexpected"'),
      new Response(null),
    ]) {
      const send = jest.fn().mockResolvedValue(response);
      await expect(
        readGoogleTestFreeBusy(id, window, send),
      ).resolves.toBeNull();
      expect(send).toHaveBeenCalledTimes(1);
    }
    const reject = jest
      .fn()
      .mockRejectedValue(new Error("fictional private provider detail"));
    await expect(
      readGoogleTestFreeBusy(id, window, reject),
    ).resolves.toBeNull();
    expect(reject).toHaveBeenCalledTimes(1);
  });

  it("uses the bounded decompressed body reader and rejects oversized or invalid UTF-8 responses", async () => {
    const data = JSON.stringify(expected);
    const limit = 16 * 1024;
    const send = jest
      .fn()
      .mockResolvedValueOnce(new Response(data.padEnd(limit)))
      .mockResolvedValueOnce(new Response(data.padEnd(limit + 1)))
      .mockResolvedValueOnce(
        new Response(data.padEnd(limit + 1), {
          headers: { "Content-Encoding": "gzip", "Content-Length": "42" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(Buffer.concat([Buffer.from(data), Buffer.from([0xff])])),
      );
    await expect(readGoogleTestFreeBusy(id, window, send)).resolves.toEqual([]);
    for (let i = 0; i < 3; i++)
      await expect(
        readGoogleTestFreeBusy(id, window, send),
      ).resolves.toBeNull();
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("bounds a stalled connection and stalled body on one eight-second deadline, ignoring late response", async () => {
    jest.useFakeTimers();
    try {
      let late!: (response: Response) => void;
      const connection = new Promise<Response>((resolve) => {
        late = resolve;
      });
      const send = jest
        .fn<Promise<Response>, [string, RequestInit]>()
        .mockReturnValue(connection);
      const waiting = readGoogleTestFreeBusy(id, window, send);
      await jest.advanceTimersByTimeAsync(8_000);
      await expect(waiting).resolves.toBeNull();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][1].signal?.aborted).toBe(true);
      late(Response.json(expected));
      await jest.advanceTimersByTimeAsync(1);
      await expect(waiting).resolves.toBeNull();

      const cancel = jest.fn();
      const body = jest
        .fn<Promise<Response>, [string, RequestInit]>()
        .mockResolvedValue(new Response(new ReadableStream({ cancel })));
      const stall = readGoogleTestFreeBusy(id, window, body);
      await jest.advanceTimersByTimeAsync(8_000);
      await expect(stall).resolves.toBeNull();
      expect(body).toHaveBeenCalledTimes(1);
      expect(body.mock.calls[0][1].signal?.aborted).toBe(true);
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
