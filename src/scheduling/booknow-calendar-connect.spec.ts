import {
  BOOKNOW_CALENDAR_CALLBACK,
  startBookNowCalendarConnection,
} from "./booknow-calendar-connect";

const local = globalThis.fetch;
type Run = Awaited<ReturnType<typeof startBookNowCalendarConnection>>;
function settings(company = "cedar-air") {
  const selection = {
    tenantId: "11111111-1111-4111-8111-111111111111",
    company,
    crew: "crew-1",
    ownerId: "cedar-calendar-owner",
    connectionId: "cedar-connection",
    calendarId: "cedar-main",
    version: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    timeZone: "America/New_York",
  };
  return {
    port: 0,
    office: { selectionForCheck: jest.fn(() => selection) },
    target: {
      ...selection,
      purpose: "dedicated-test" as const,
      dataOwner: "office@example.test",
      googleCalendarId: "onlytest@group.calendar.google.com",
    },
    client: {
      clientId: "example.apps.googleusercontent.com",
      clientSecret: "sample-secret",
    },
  };
}

describe("BookNow operator calendar connection", () => {
  let run: Run;
  let origin: string;
  let input: ReturnType<typeof settings>;

  async function visit(path: string, init: RequestInit = {}) {
    const url = new URL(path, run.url);
    expect(url.origin).toBe(origin);
    // A fresh operator can immediately reuse 4219. Do not pool across listeners.
    const headers = new Headers(init.headers);
    headers.set("connection", "close");
    return local(url, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(3000),
    });
  }
  async function post(path = "./start") {
    return visit(path, { method: "POST", headers: { origin } });
  }
  async function login() {
    const response = await post();
    expect(response.status).toBe(303);
    const login = new URL(response.headers.get("location")!);
    expect(login.origin).toBe("https://accounts.google.com");
    expect(login.searchParams.getAll("redirect_uri")).toEqual([
      origin + "/oauth2/callback",
    ]);
    return "/oauth2/callback?state=" + login.searchParams.get("state")!;
  }
  async function outcome(response: Response, value: string) {
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      new URL("./result", run.url).pathname,
    );
    const page = await visit("./result");
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(await page.text()).not.toMatch(
      /sample-secret|example\.test|onlytest|private-code|provider-error/,
    );
    await expect(run.result).resolves.toEqual({ outcome: value });
  }
  beforeEach(async () => {
    jest
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("provider-error"));
    input = settings();
    run = await startBookNowCalendarConnection(input);
    origin = new URL(run.url).origin;
  });
  afterEach(() => {
    run.close();
    jest.restoreAllMocks();
  });

  it("refuses to listen without a fixed test target, valid port and web client", async () => {
    for (const invalid of [
      settings("eternity"),
      settings("unrecognized"),
      { ...input, port: 4200 },
      { ...input, port: 65536 },
      { ...input, calendarName: "Eternity-BookNow Test" as const },
      { ...input, client: { ...input.client, clientSecret: " " } },
      { ...input, client: { ...input.client, clientId: "wrong" } },
      { ...input, target: { ...input.target, googleCalendarId: "primary" } },
      { ...input, target: { ...input.target, company: "other" } },
    ])
      await expect(startBookNowCalendarConnection(invalid)).rejects.toThrow(
        "Calendar check unavailable",
      );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("uses the exact fixed web callback for both consent and exchange", async () => {
    const expected = "http://127.0.0.1:4219/oauth2/callback";
    expect(BOOKNOW_CALENDAR_CALLBACK).toBe(expected);
    const { office, target, client } = settings("eternity");
    run.close();
    run = await startBookNowCalendarConnection({ office, target, client });
    origin = new URL(run.url).origin;
    expect(origin).toBe("http://127.0.0.1:4219");
    const callback = await login();
    expect((await visit(callback.replace("/oauth2/", "/wrong/"))).status).toBe(
      404,
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
    await outcome(await visit(callback + "&code=private-code"), "UNAVAILABLE");
    const requests = jest.mocked(globalThis.fetch).mock.calls;
    expect(requests).toHaveLength(1);
    const [[url, init]] = requests;
    expect(url).toBe("https://oauth2.googleapis.com/token");
    if (typeof init?.body !== "string") throw new Error("Expected form data");
    expect(new URLSearchParams(init.body).getAll("redirect_uri")).toEqual([
      expected,
    ]);
  });
  it("refuses a second fixed listener without falling back or disturbing the first", async () => {
    const { office, target, client } = settings("eternity");
    run.close();
    run = await startBookNowCalendarConnection({ office, target, client });
    origin = new URL(run.url).origin;
    expect(origin).toBe("http://127.0.0.1:4219");
    await expect(
      startBookNowCalendarConnection({ office, target, client, port: 4219 }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
    await outcome(await post("./cancel"), "CANCELLED");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("will not display the pilot label for an unrelated selection on the operator port", async () => {
    const { office, target, client } = settings("eternity");
    await expect(
      startBookNowCalendarConnection({
        office,
        target,
        client,
        calendarName: "Eternity-BookNow Test",
      }),
    ).rejects.toThrow("Calendar check unavailable");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("only serves the private path and requires an empty same-origin form", async () => {
    expect((await visit("/")).status).toBe(404);
    expect((await visit("./result")).status).toBe(404);
    expect((await visit("?target=other")).status).toBe(404);
    expect((await visit(run.url, { method: "POST" })).status).toBe(403);
    expect(
      (
        await visit(run.url, {
          method: "POST",
          headers: { origin: "https://elsewhere.example" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await visit(run.url, {
          method: "POST",
          headers: { origin },
          body: "target=other",
        })
      ).status,
    ).toBe(400);
    const page = await visit(run.url);
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    expect(await page.text()).toContain("Continue to Google");
    await outcome(await post("./cancel"), "CANCELLED");
    expect((await post()).status).toBe(404);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it.each([
    ["error=access_denied", "CANCELLED"],
    ["error=access_denied&code=private-code", "UNAVAILABLE"],
    ["code=private-code&code=second", "UNAVAILABLE"],
    ["code=%20", "UNAVAILABLE"],
    ["scope=openid", "UNAVAILABLE"],
  ])(
    "consumes valid state on %s without exchanging a code",
    async (query, value) => {
      const callback = await login();
      expect((await post()).status).toBe(404);
      expect(
        (await visit(callback + "&state=wrong&code=private-code")).status,
      ).toBe(400);
      await outcome(await visit(callback + "&" + query), value);
      expect((await visit(callback + "&code=private-code")).status).toBe(404);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );
  it("rejects a replaced target before the first request", async () => {
    const callback = await login();
    input.target.googleCalendarId = "other@group.calendar.google.com";
    await outcome(await visit(callback + "&code=private-code"), "STALE");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("fails closed if the office read throws before redirect", async () => {
    input.office.selectionForCheck.mockImplementation(() => {
      throw new Error("provider-error");
    });
    await outcome(await post(), "UNAVAILABLE");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("drops an exchange error and cannot retry the callback", async () => {
    const callback = (await login()) + "&code=private-code";
    await outcome(await visit(callback), "UNAVAILABLE");
    expect((await visit(callback)).status).toBe(404);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
  it("cancels an unfinished check when the office closes the listener", async () => {
    await login();
    run.close();
    await expect(run.result).resolves.toEqual({ outcome: "CANCELLED" });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
