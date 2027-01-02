import { createHash } from "node:crypto";
import {
  beginGoogleAvailabilityConsent,
  type BookNowAvailabilityConsentFailureStage,
} from "./booknow-availability-oauth";
import {
  googleTestCalendarUrl,
  readGoogleTestCalendar,
} from "./google-calendar-list-reader";
import { readGoogleTestFreeBusy } from "./google-calendar-freebusy-reader";

const client = { clientId: "fictional-web", clientSecret: "fictional-secret" };
const callback = "http://127.0.0.1:4219/oauth2/callback";
const id = "fictional@group.calendar.google.com";
const window = {
  timeMin: "2027-01-05T13:00:00.000Z",
  timeMax: "2027-01-05T17:00:00.000Z",
};
const email = "fixture@example.invalid";
const review = { email, email_verified: true, sub: "fictional-subject" };
const scopes =
  "openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.freebusy";
const grant = {
  scope: scopes,
  token_type: "Bearer",
  access_token: "fictional-token",
  expires_in: 3600,
};
const endpoint = "https://www.googleapis.com/calendar/v3/freeBusy";
const metaInit = () =>
  ({
    method: "GET",
    redirect: "error",
    cache: "no-store",
    signal: new AbortController().signal,
  }) as const;
const busyInit = () =>
  ({
    ...metaInit(),
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...window,
      timeZone: "UTC",
      groupExpansionMax: 1,
      calendarExpansionMax: 1,
      items: [{ id }],
    }),
  }) as const;
describe("Private BookNow availability consent", () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    fetchMock = jest
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("mock unavailable"));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
  const start = () => beginGoogleAvailabilityConsent(client, callback);
  async function approved(signal = new AbortController().signal) {
    fetchMock
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(Response.json(review));
    const attempt = await start();
    const result = await attempt.exchange("fictional-code", email, signal);
    if (!result) throw new Error("Synthetic grant rejected");
    return result;
  }
  it("requests only the exact online proof scopes with fresh state and PKCE", async () => {
    const first = await start();
    const second = await start();
    const url = new URL(first.url);
    expect(url.origin + url.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: client.clientId,
      redirect_uri: callback,
      response_type: "code",
      access_type: "online",
      include_granted_scopes: "false",
      prompt: "select_account",
      scope: scopes,
      state: first.state,
      code_challenge_method: "S256",
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
    });
    expect(first.state).not.toBe(second.state);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(Response.json(review));
    const success = jest.fn<void, [BookNowAvailabilityConsentFailureStage]>();
    const replay = jest.fn<void, [BookNowAvailabilityConsentFailureStage]>();
    const pending = first.exchange(
      "fictional-code",
      email,
      new AbortController().signal,
      success,
    );
    await expect(
      first.exchange(
        "fictional-code",
        email,
        new AbortController().signal,
        replay,
      ),
    ).resolves.toBeNull();
    expect(replay.mock.calls).toEqual([["CONSENT_INPUT"]]);
    const result = await pending;
    expect(success).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      identity: { email, emailVerified: true, subject: review.sub },
      grantedScopes: scopes,
    });
    expect(Object.keys(result!)).toEqual([
      "identity",
      "grantedScopes",
      "createSend",
    ]);
    expect(JSON.stringify(result)).not.toContain(grant.access_token);
    const formBody = fetchMock.mock.calls[0][1]?.body;
    if (typeof formBody !== "string") throw new Error("Expected form");
    const form = new URLSearchParams(formBody);
    expect(
      createHash("sha256")
        .update(form.get("code_verifier")!)
        .digest("base64url"),
    ).toBe(url.searchParams.get("code_challenge"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await expect(
      beginGoogleAvailabilityConsent(client, "http://127.0.0.1:4219/other"),
    ).rejects.toThrow("Availability unavailable");
  });
  it("uses one bearer for the verified exact metadata then exact checked availability read", async () => {
    const { createSend } = await approved();
    const send = createSend(id, window);
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ kind: "calendar#calendarListEntry" }),
      )
      .mockResolvedValueOnce(
        Response.json({
          kind: "calendar#freeBusy",
          ...window,
          calendars: { [id]: { busy: [] } },
        }),
      );
    await expect(readGoogleTestCalendar(id, send)).resolves.toEqual({
      kind: "calendar#calendarListEntry",
    });
    await expect(readGoogleTestFreeBusy(id, window, send)).resolves.toEqual([]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://oauth2.googleapis.com/token",
      "https://openidconnect.googleapis.com/v1/userinfo",
      googleTestCalendarUrl(id),
      endpoint,
    ]);
    for (const [, init] of fetchMock.mock.calls.slice(1)) {
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer fictional-token",
      );
      expect(init).toMatchObject({
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
      });
    }
    expect(fetchMock.mock.calls[3][1]?.body).toBe(busyInit().body);
    await expect(send(endpoint, busyInit())).rejects.toThrow(
      "Availability unavailable",
    );
    expect(() => createSend(id, window)).toThrow("Availability unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
  it("rejects extra/missing grants and unverified account before calendar transport", async () => {
    for (const invalid of [
      {
        ...grant,
        scope: scopes
          .replace(" calendar", " wrong")
          .replace("https://www.googleapis.com/auth/calendar.freebusy", ""),
      },
      { ...grant, scope: scopes + " email" },
      {
        ...grant,
        scope: scopes + " https://www.googleapis.com/auth/calendar.events",
      },
      { ...grant, refresh_token: "fictional" },
      { ...grant, access_token: "fictional-token\n" },
    ]) {
      fetchMock.mockClear().mockResolvedValueOnce(Response.json(invalid));
      const { exchange } = await start();
      const report = jest.fn<void, [BookNowAvailabilityConsentFailureStage]>();
      await expect(
        exchange("fictional-code", email, new AbortController().signal, report),
      ).resolves.toBeNull();
      expect(report.mock.calls).toEqual([["GRANT_VALIDATION"]]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
    for (const bad of [
      { ...review, email: "other@example.invalid" },
      { ...review, email_verified: false },
      { ...review, sub: "fictional\n" },
    ]) {
      fetchMock
        .mockClear()
        .mockResolvedValueOnce(Response.json(grant))
        .mockResolvedValueOnce(Response.json(bad));
      const { exchange } = await start();
      const report = jest.fn<void, [BookNowAvailabilityConsentFailureStage]>();
      await expect(
        exchange("fictional-code", email, new AbortController().signal, report),
      ).resolves.toBeNull();
      expect(report.mock.calls).toEqual([["IDENTITY_VALIDATION"]]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  });
  it("rejects foreign calendar requests, premature POST, changed methods and extra headers before fetch", async () => {
    for (const [url, init] of [
      [endpoint, busyInit()],
      [googleTestCalendarUrl("other@group.calendar.google.com"), metaInit()],
      [googleTestCalendarUrl(id), { ...metaInit(), method: "DELETE" }],
      [
        googleTestCalendarUrl(id),
        { ...metaInit(), headers: { Authorization: "other" } },
      ],
    ] as const) {
      fetchMock.mockClear();
      const { createSend } = await approved();
      const send = createSend(id, window);
      await expect(send(url, init)).rejects.toThrow("Availability unavailable");
      await expect(send(googleTestCalendarUrl(id), metaInit())).rejects.toThrow(
        "Availability unavailable",
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  });
  it("rejects any other proof window and modified FreeBusy body", async () => {
    const { createSend } = await approved();
    expect(() =>
      createSend(id, { ...window, timeMax: "2027-01-05T18:00:00.000Z" }),
    ).toThrow("Availability unavailable");
    expect(() => createSend(id, window)).toThrow("Availability unavailable");
    for (const body of [
      busyInit().body.replace(id, "other@group.calendar.google.com"),
      busyInit().body.replace(window.timeMax, "2027-01-05T18:00:00.000Z"),
    ]) {
      fetchMock.mockClear();
      const send = (await approved()).createSend(id, window);
      fetchMock.mockResolvedValueOnce(Response.json({}));
      await send(googleTestCalendarUrl(id), metaInit());
      await expect(send(endpoint, { ...busyInit(), body })).rejects.toThrow(
        "Availability unavailable",
      );
      expect(fetchMock).toHaveBeenCalledTimes(3);
    }
  });
  it("closes on failed, aborted or concurrent metadata attempts and never retries", async () => {
    const send = (await approved()).createSend(id, window);
    let resolve!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    const pending = send(googleTestCalendarUrl(id), metaInit());
    await expect(send(endpoint, busyInit())).rejects.toThrow(
      "Availability unavailable",
    );
    resolve(Response.json({}));
    await expect(pending).rejects.toThrow("Availability unavailable");
    await expect(send(endpoint, busyInit())).rejects.toThrow(
      "Availability unavailable",
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const controller = new AbortController();
    const aborted = (await approved(controller.signal)).createSend(id, window);
    controller.abort();
    await expect(
      aborted(googleTestCalendarUrl(id), metaInit()),
    ).rejects.toThrow("Availability unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
  it("bounds a stalled token exchange and discards late replies", async () => {
    const { exchange } = await start();
    jest.useFakeTimers();
    let resolve!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    const report = jest.fn<void, [BookNowAvailabilityConsentFailureStage]>();
    const pending = exchange(
      "fictional-code",
      email,
      new AbortController().signal,
      report,
    );
    await jest.advanceTimersByTimeAsync(8000);
    await expect(pending).resolves.toBeNull();
    expect(report.mock.calls).toEqual([["CONSENT_DEADLINE"]]);
    resolve(Response.json(grant));
    await jest.advanceTimersByTimeAsync(1);
    expect(report.mock.calls).toEqual([["CONSENT_DEADLINE"]]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(
      exchange("fictional-code", email, new AbortController().signal),
    ).resolves.toBeNull();
  });

  it("reports input rejection and swallows a throwing private observer without accessing the provider", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    for (const [code, owner, signal] of [
      [" ", email, new AbortController().signal],
      ["fictional-code", " ", new AbortController().signal],
      ["fictional-code", email, preAborted.signal],
    ] as const) {
      const { exchange } = await start();
      const report = jest.fn<void, [BookNowAvailabilityConsentFailureStage]>(
        () => {
          throw new Error("fictional private observer detail");
        },
      );
      await expect(exchange(code, owner, signal, report)).resolves.toBeNull();
      expect(report.mock.calls).toEqual([["CONSENT_INPUT"]]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports only the exact failed transport stage for token and identity reads", async () => {
    for (const stage of ["TOKEN_EXCHANGE", "IDENTITY_READ"] as const) {
      for (const response of [
        new Response("fictional private failure", { status: 403 }),
        new Response("{"),
        new Response(null),
        null,
      ]) {
        fetchMock.mockClear();
        if (stage === "IDENTITY_READ")
          fetchMock.mockResolvedValueOnce(Response.json(grant));
        if (response) fetchMock.mockResolvedValueOnce(response);
        else
          fetchMock.mockRejectedValueOnce(
            new Error("fictional private transport error"),
          );
        const { exchange } = await start();
        const report = jest.fn<
          void,
          [BookNowAvailabilityConsentFailureStage]
        >();
        await expect(
          exchange(
            "fictional-code",
            email,
            new AbortController().signal,
            report,
          ),
        ).resolves.toBeNull();
        expect(report.mock.calls).toEqual([[stage]]);
        expect(fetchMock).toHaveBeenCalledTimes(
          stage === "IDENTITY_READ" ? 2 : 1,
        );
      }
    }
  });

  it("reports an identity deadline once and ignores subsequent responses", async () => {
    const { exchange } = await start();
    jest.useFakeTimers();
    let release!: (response: Response) => void;
    fetchMock
      .mockResolvedValueOnce(Response.json(grant))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      );
    const report = jest.fn<void, [BookNowAvailabilityConsentFailureStage]>();
    const pending = exchange(
      "fictional-code",
      email,
      new AbortController().signal,
      report,
    );
    await jest.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(7999);
    await expect(pending).resolves.toBeNull();
    expect(report.mock.calls).toEqual([["CONSENT_DEADLINE"]]);
    release(Response.json(review));
    await jest.advanceTimersByTimeAsync(1);
    expect(report.mock.calls).toEqual([["CONSENT_DEADLINE"]]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports an in-flight caller cancellation once, even when the transport ignores abort", async () => {
    const controller = new AbortController();
    const { exchange } = await start();
    let release!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const report = jest.fn<void, [BookNowAvailabilityConsentFailureStage]>();
    const pending = exchange(
      "fictional-code",
      email,
      controller.signal,
      report,
    );
    controller.abort();
    await expect(pending).resolves.toBeNull();
    expect(report.mock.calls).toEqual([["CONSENT_DEADLINE"]]);
    release(Response.json(grant));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(report.mock.calls).toEqual([["CONSENT_DEADLINE"]]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
