import {
  BOOKNOW_AVAILABILITY_CALLBACK,
  BOOKNOW_AVAILABILITY_WINDOW,
  startBookNowAvailabilityConnection,
} from "./booknow-availability-connect";
import * as oauth from "./booknow-availability-oauth";
import { googleTestCalendarUrl } from "./google-calendar-list-reader";

const localFetch = globalThis.fetch;
const scope =
  "openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.freebusy";
function fixture(disposable = false) {
  const selection = {
    tenantId: "c2a46944-a707-49c6-b544-6d4d6fb509e5",
    company: disposable ? "cedar-air" : "eternity",
    crew: "crew-1",
    ownerId: "eternity-test-owner",
    connectionId: "eternity-test-connection",
    calendarId: "eternity-booknow-test",
    timeZone: "America/New_York",
    version: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  };
  const target = {
    ...selection,
    purpose: "dedicated-test" as const,
    googleCalendarId: "fixture-test@group.calendar.google.com",
    dataOwner: "fixture@example.invalid",
  };
  const client = {
    clientId: "fictional.apps.googleusercontent.com",
    clientSecret: "fictional-private-secret",
  };
  const window = { ...BOOKNOW_AVAILABILITY_WINDOW };
  const settings = {
    office: { selectionForCheck: jest.fn(() => selection) },
    target,
    client,
    window,
    port: disposable ? 0 : 4219,
  };
  const metadata = {
    kind: "calendar#calendarListEntry",
    id: target.googleCalendarId,
    dataOwner: target.dataOwner,
    timeZone: target.timeZone,
    accessRole: "owner",
  };
  const busy = [
    { start: "2027-01-05T14:00:00.000Z", end: "2027-01-05T14:30:00.000Z" },
  ];
  const response = (intervals = busy) =>
    Response.json({
      kind: "calendar#freeBusy",
      ...window,
      calendars: { [target.googleCalendarId]: { busy: intervals } },
    });
  return {
    settings,
    selection,
    target,
    client,
    window,
    metadata,
    busy,
    response,
  };
}

describe("Private BookNow availability operator", () => {
  let run:
    | Awaited<ReturnType<typeof startBookNowAvailabilityConnection>>
    | undefined;
  let f: ReturnType<typeof fixture>;
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  let origin: string;
  async function visit(path: string, init: RequestInit = {}) {
    if (!run) throw new Error("Run missing");
    const url = new URL(path, run.url);
    expect(url.origin).toBe(origin);
    const headers = new Headers(init.headers);
    headers.set("connection", "close");
    return localFetch(url, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(3000),
    });
  }
  function post(path = "./start") {
    return visit(path, { method: "POST", headers: { origin } });
  }
  async function start(disposable = false) {
    f = fixture(disposable);
    run = await startBookNowAvailabilityConnection(f.settings);
    origin = new URL(run.url).origin;
  }
  async function login() {
    const response = await post();
    expect(response.status).toBe(303);
    const url = new URL(response.headers.get("location")!);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("redirect_uri")).toBe(
      origin + "/oauth2/callback",
    );
    return "/oauth2/callback?state=" + url.searchParams.get("state");
  }
  async function outcome(response: Response, expected: unknown) {
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      new URL("./result", run!.url).pathname,
    );
    const page = await visit("./result");
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).not.toMatch(
      /fixture@example|fixture-test@|fictional-private|fictional-token|private-code|2027-01-05T14:/,
    );
    expect(html).toContain("Booking remains disabled");
    await expect(run!.result).resolves.toEqual(expected);
    return html;
  }
  function mockSuccessfulProvider(empty = false) {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          access_token: "fictional-token",
          token_type: "Bearer",
          expires_in: 3600,
          scope,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          email: f.target.dataOwner,
          email_verified: true,
          sub: "fictional-subject",
        }),
      )
      .mockResolvedValueOnce(Response.json(f.metadata))
      .mockResolvedValueOnce(f.response(empty ? [] : f.busy));
  }
  beforeEach(() => {
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("fictional-provider-error"));
  });
  afterEach(() => {
    run?.close();
    run = undefined;
    jest.restoreAllMocks();
  });

  it("refuses unsuitable ports, profiles, windows or unbound reviewed targets before a request", async () => {
    for (const settings of [
      { ...fixture().settings, port: 0 },
      { ...fixture(true).settings, port: 4219 },
      { ...fixture().settings, port: 4200 },
      {
        ...fixture().settings,
        window: {
          timeMin: "2027-01-05T13:00:00.000Z",
          timeMax: "2027-01-05T18:00:00.000Z",
        },
      },
      {
        ...fixture().settings,
        target: { ...fixture().target, googleCalendarId: "primary" },
      },
      {
        ...fixture().settings,
        target: { ...fixture().target, other: "fixture" },
      },
      {
        ...fixture().settings,
        client: { clientId: "wrong", clientSecret: "fixture" },
      },
    ])
      await expect(
        startBookNowAvailabilityConnection(settings),
      ).rejects.toThrow("Availability check unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("serves only private same-origin empty form and one fixed consent, exposes count only", async () => {
    await start();
    expect(BOOKNOW_AVAILABILITY_CALLBACK).toBe(
      "http://127.0.0.1:4219/oauth2/callback",
    );
    expect(origin).toBe("http://127.0.0.1:4219");
    expect((await visit("/")).status).toBe(404);
    expect((await visit("./result")).status).toBe(404);
    expect((await visit("?target=other")).status).toBe(404);
    expect((await visit("./start", { method: "POST" })).status).toBe(403);
    expect(
      (
        await visit("./start", {
          method: "POST",
          headers: { origin },
          body: "window=other",
        })
      ).status,
    ).toBe(400);
    const page = await visit("./start");
    expect(await page.text()).toMatch(/January 5, 2027 · 8 AM–noon Eastern/);
    expect(page.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(fetchMock).not.toHaveBeenCalled();
    const callback = await login();
    expect((await post()).status).toBe(404);
    expect(
      (await visit(callback + "&state=wrong&code=private-code")).status,
    ).toBe(400);
    mockSuccessfulProvider();
    expect(
      await outcome(await visit(callback + "&code=private-code"), {
        outcome: "VERIFIED",
        intervalCount: 1,
      }),
    ).toContain("Verified busy interval count");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://oauth2.googleapis.com/token",
      "https://openidconnect.googleapis.com/v1/userinfo",
      googleTestCalendarUrl(f.target.googleCalendarId),
      "https://www.googleapis.com/calendar/v3/freeBusy",
    ]);
    expect((await visit(callback + "&code=private-code")).status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
  it("distinguishes verified zero from unavailable and refuses fixed-port fallback", async () => {
    await start();
    await expect(
      startBookNowAvailabilityConnection(f.settings),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
    const callback = await login();
    mockSuccessfulProvider(true);
    await outcome(await visit(callback + "&code=private-code"), {
      outcome: "VERIFIED",
      intervalCount: 0,
    });
  });
  it("stops on changed selection after owner initiation and never exchanges", async () => {
    await start();
    const callback = await login();
    f.selection.version = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await outcome(await visit(callback + "&code=private-code"), {
      outcome: "STALE",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("consumes deny and malformed callbacks without a provider exchange", async () => {
    for (const query of [
      "error=access_denied",
      "code=private-code&code=other",
      "code=private-code&target=other",
    ]) {
      await start();
      const callback = await login();
      await outcome(await visit(callback + "&" + query), {
        outcome: query.startsWith("error") ? "CANCELLED" : "UNAVAILABLE",
      });
      expect((await visit(callback + "&code=private-code")).status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
      run!.close();
      run = undefined;
    }
  });
  it("stops on mismatched metadata and never reads availability", async () => {
    await start();
    const callback = await login();
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          access_token: "fictional-token",
          token_type: "Bearer",
          expires_in: 3600,
          scope,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          email: f.target.dataOwner,
          email_verified: true,
          sub: "fictional-subject",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ ...f.metadata, timeZone: "America/Chicago" }),
      );
    await outcome(await visit(callback + "&code=private-code"), {
      outcome: "MISMATCH",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it("uses a disposable loopback only for explicit mocked consent and supports cancellation", async () => {
    const mock = jest
      .spyOn(oauth, "beginGoogleAvailabilityConsent")
      .mockImplementation((_client, redirectUri) =>
        Promise.resolve({
          url:
            "https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=" +
            encodeURIComponent(redirectUri) +
            "&state=fixture-state",
          state: "fixture-state",
          exchange: jest.fn(() => Promise.resolve(null)),
        }),
      );
    await start(true);
    expect((await visit("./start")).status).toBe(200);
    await login();
    await outcome(
      await visit("/oauth2/callback?state=fixture-state&code=private-code"),
      { outcome: "UNAVAILABLE" },
    );
    expect(mock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("cancels before consent and releases the listener", async () => {
    await start(true);
    await outcome(await post("./cancel"), { outcome: "CANCELLED" });
    expect(fetchMock).not.toHaveBeenCalled();
    run!.close();
    await expect(visit("./result")).rejects.toThrow();
  });
});
