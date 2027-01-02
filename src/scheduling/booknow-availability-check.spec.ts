import {
  checkBookNowAvailability,
  type BookNowAvailabilityConnection,
} from "./booknow-availability-check";
import type { BookNowCalendarTarget } from "./booknow-calendar-binding";
import { googleTestCalendarUrl } from "./google-calendar-list-reader";

const scopes =
  "openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.freebusy";
function fixture() {
  const selection = {
    tenantId: "11111111-1111-4111-8111-111111111111",
    company: "eternity",
    crew: "crew-1",
    ownerId: "fixture-owner",
    connectionId: "fixture-connection",
    calendarId: "eternity-booknow-test",
    version: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    timeZone: "America/New_York",
  };
  const target: BookNowCalendarTarget = {
    ...selection,
    purpose: "dedicated-test",
    googleCalendarId: "fixture-test@group.calendar.google.com",
    dataOwner: "fixture@example.invalid",
  };
  const window = {
    timeMin: "2027-01-05T14:00:00.000Z",
    timeMax: "2027-01-05T20:00:00.000Z",
  };
  const metadata = {
    kind: "calendar#calendarListEntry",
    id: target.googleCalendarId,
    dataOwner: target.dataOwner,
    timeZone: target.timeZone,
    accessRole: "owner",
  };
  const busy = [
    { start: "2027-01-05T15:00:00.000Z", end: "2027-01-05T16:00:00.000Z" },
  ];
  function reply(intervals = busy) {
    return Response.json({
      kind: "calendar#freeBusy",
      timeMin: window.timeMin,
      timeMax: window.timeMax,
      calendars: { [target.googleCalendarId]: { busy: intervals } },
    });
  }
  const read = jest.fn(() => selection);
  const send = jest.fn((url: string, init: RequestInit) =>
    Promise.resolve(
      init.method === "GET" &&
        url === googleTestCalendarUrl(target.googleCalendarId)
        ? Response.json(metadata)
        : reply(),
    ),
  );
  const connection: BookNowAvailabilityConnection = {
    tenantId: selection.tenantId,
    ownerId: selection.ownerId,
    connectionId: selection.connectionId,
    send,
    identity: {
      email: target.dataOwner,
      emailVerified: true,
      subject: "fixture-subject",
    },
    grantedScopes: scopes,
  };
  const check = () =>
    checkBookNowAvailability(target, read, connection, window);
  return {
    selection,
    target,
    window,
    metadata,
    busy,
    reply,
    read,
    send,
    connection,
    check,
  };
}

describe("BookNow guarded test availability", () => {
  it("performs fresh exact metadata then exactly one bounded availability read, distinguishing empty from busy", async () => {
    for (const empty of [false, true]) {
      const f = fixture();
      f.connection.grantedScopes = scopes.replace(
        " email ",
        " https://www.googleapis.com/auth/userinfo.email ",
      );
      if (empty)
        f.send
          .mockResolvedValueOnce(Response.json(f.metadata))
          .mockResolvedValueOnce(f.reply([]));
      await expect(f.check()).resolves.toEqual({
        outcome: "VERIFIED",
        window: f.window,
        busy: empty ? [] : f.busy,
      });
      expect(f.send).toHaveBeenCalledTimes(2);
      expect(f.send.mock.calls[0]).toEqual([
        googleTestCalendarUrl(f.target.googleCalendarId),
        expect.objectContaining({
          method: "GET",
          redirect: "error",
          cache: "no-store",
        }),
      ]);
      expect(f.send.mock.calls[1]).toEqual([
        "https://www.googleapis.com/calendar/v3/freeBusy",
        expect.objectContaining({
          method: "POST",
          redirect: "error",
          cache: "no-store",
          body: JSON.stringify({
            ...f.window,
            timeZone: "UTC",
            groupExpansionMax: 1,
            calendarExpansionMax: 1,
            items: [{ id: f.target.googleCalendarId }],
          }),
        }),
      ]);
    }
  });
  it("refuses invalid authority, shape, target, selection, grant or window without a request", async () => {
    const changes: ((f: ReturnType<typeof fixture>) => void)[] = [
      (f) => {
        f.connection.identity.email = "foreign@example.invalid";
      },
      (f) => {
        Object.assign(f.connection.identity, { emailVerified: false });
      },
      (f) => {
        f.connection.identity.subject = "\n";
      },
      (f) => {
        f.connection.grantedScopes = scopes + " email";
      },
      (f) => {
        f.connection.grantedScopes =
          scopes + " https://www.googleapis.com/auth/calendar";
      },
      (f) => {
        f.connection.grantedScopes = "openid email";
      },
      (f) => {
        Object.assign(f.connection, { refresh_token: "fictional" });
      },
      (f) => {
        Object.assign(f.target, { other: "fictional" });
      },
      (f) => {
        Object.assign(f.selection, { other: "fictional" });
      },
      (f) => {
        f.selection.version = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      },
      (f) => {
        f.target.googleCalendarId = "primary";
      },
      (f) => {
        f.window.timeMax = f.window.timeMin;
      },
      (f) => {
        f.window.timeMax = "2027-01-07T20:00:00.000Z";
      },
      (f) => {
        Object.defineProperty(f.target, "dataOwner", {
          get: () => {
            throw new Error("getter must not run");
          },
        });
      },
      (f) => {
        f.connection.identity = new Proxy(f.connection.identity, {
          get: () => {
            throw new Error("proxy must not run");
          },
        });
      },
      (f) => {
        Object.defineProperty(f.window, "timeMin", {
          get: () => {
            throw new Error("getter must not run");
          },
        });
      },
    ];
    for (const change of changes) {
      const f = fixture();
      change(f);
      await expect(f.check()).resolves.toEqual({
        outcome: "INELIGIBLE",
        failureStage: "INITIAL_SELECTION",
      });
      expect(f.send).not.toHaveBeenCalled();
    }
  });
  it("never requests availability after metadata mismatch or unavailable metadata", async () => {
    for (const [response, outcome] of [
      [Response.json({ private: "fictional" }), "MISMATCH"],
      [new Response("", { status: 503 }), "UNAVAILABLE"],
    ] as const) {
      const f = fixture();
      f.send.mockResolvedValueOnce(response);
      await expect(f.check()).resolves.toEqual({
        outcome,
        failureStage: "METADATA_CHECK",
      });
      expect(f.send).toHaveBeenCalledTimes(1);
    }
  });
  it("withholds calendar errors and private upstream failures as generic unavailable", async () => {
    const f = fixture();
    f.send
      .mockResolvedValueOnce(Response.json(f.metadata))
      .mockResolvedValueOnce(
        Response.json({
          kind: "calendar#freeBusy",
          timeMin: f.window.timeMin,
          timeMax: f.window.timeMax,
          calendars: {
            [f.target.googleCalendarId]: {
              busy: [],
              errors: [{ domain: "fictional", reason: "notFound" }],
            },
          },
        }),
      );
    await expect(f.check()).resolves.toEqual({
      outcome: "UNAVAILABLE",
      failureStage: "FREEBUSY_CHECK",
    });
    expect(f.send).toHaveBeenCalledTimes(2);
  });
  it("fails closed on changes across either request, never exposing stale busy intervals", async () => {
    const changes: ((f: ReturnType<typeof fixture>) => void)[] = [
      (f) => {
        f.selection.version = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      },
      (f) => {
        f.target.googleCalendarId = "other@group.calendar.google.com";
      },
      (f) => {
        f.window.timeMax = "2027-01-05T19:00:00.000Z";
      },
      (f) => {
        f.connection.ownerId = "other";
      },
      (f) => {
        f.connection.identity.subject = "other";
      },
      (f) => {
        f.connection.grantedScopes = scopes + " email";
      },
      (f) => {
        f.connection.send = () => Promise.resolve(Response.json({}));
      },
    ];
    for (const phase of [1, 2])
      for (const change of changes) {
        const f = fixture();
        let release!: (response: Response) => void;
        let started!: () => void;
        const waiting = new Promise<void>((resolve) => {
          started = resolve;
        });
        if (phase === 2)
          f.send.mockResolvedValueOnce(Response.json(f.metadata));
        f.send.mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              release = resolve;
              started();
            }),
        );
        const result = f.check();
        await waiting;
        const response = phase === 1 ? Response.json(f.metadata) : f.reply();
        change(f);
        release(response);
        await expect(result).resolves.toEqual({
          outcome: "STALE",
          failureStage: "SELECTION_CHANGED",
        });
        expect(f.send).toHaveBeenCalledTimes(phase);
      }
  });
  it("withholds a late availability reply even when the mock transport ignores abort", async () => {
    jest.useFakeTimers();
    try {
      const f = fixture();
      let release!: (response: Response) => void;
      f.send.mockResolvedValueOnce(Response.json(f.metadata));
      f.send.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      );
      const result = f.check();
      await jest.advanceTimersByTimeAsync(8_000);
      await expect(result).resolves.toEqual({
        outcome: "UNAVAILABLE",
        failureStage: "FREEBUSY_CHECK",
      });
      expect(f.send).toHaveBeenCalledTimes(2);
      expect(f.send.mock.calls[1][1].signal?.aborted).toBe(true);
      release(f.reply());
      await jest.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toEqual({
        outcome: "UNAVAILABLE",
        failureStage: "FREEBUSY_CHECK",
      });
      expect(f.send).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
  it("classifies an unexpected trusted selection read failure without exposing details", async () => {
    const f = fixture();
    f.read.mockImplementationOnce(() => {
      throw new Error("fictional private failure");
    });
    await expect(f.check()).resolves.toEqual({
      outcome: "UNAVAILABLE",
      failureStage: "CHECK_FAILURE",
    });
    expect(f.send).not.toHaveBeenCalled();
  });
  it("times out without a second read or stale positive response", async () => {
    jest.useFakeTimers();
    try {
      const f = fixture();
      f.send.mockImplementationOnce(() => new Promise<Response>(() => {}));
      const result = f.check();
      await jest.advanceTimersByTimeAsync(8_000);
      await expect(result).resolves.toEqual({
        outcome: "UNAVAILABLE",
        failureStage: "METADATA_CHECK",
      });
      expect(f.send).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
