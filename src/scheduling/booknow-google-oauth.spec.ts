import { createHash } from "node:crypto";
import { beginGoogleCalendarConsent } from "./booknow-google-oauth";

const client = { clientId: "example-web", clientSecret: "synthetic-secret" };
const redirect = "http://127.0.0.1:4210/callback";
const start = () => beginGoogleCalendarConsent(client, redirect);
const code = "example/code+with=reserved&characters";
const email = "office@example.invalid";
const user = { email, email_verified: true, sub: "example-subject" };
const list = "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
const grant = {
  token_type: "Bearer",
  access_token: "example-access",
  expires_in: 3600,
  scope: `openid email ${list}`,
};
const signal = new AbortController().signal;

describe("BookNow Google web consent", () => {
  let send: jest.SpiedFunction<typeof fetch>;
  beforeEach(() => {
    send = jest
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected request"));
  });
  afterEach(() => jest.restoreAllMocks());

  it("uses fresh state and PKCE, no account hints and only online read access", async () => {
    const first = await start();
    const second = await start();
    expect(send).not.toHaveBeenCalled();
    expect(first.state).toMatch(/^[\w-]{43}$/);
    expect(first.state).not.toBe(second.state);
    const { origin, pathname, searchParams } = new URL(first.url);
    expect(origin + pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(Object.fromEntries(searchParams)).toEqual({
      client_id: client.clientId,
      redirect_uri: redirect,
      response_type: "code",
      access_type: "online",
      include_granted_scopes: "false",
      prompt: "select_account",
      scope: grant.scope,
      state: first.state,
      code_challenge_method: "S256",
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
    });
    expect(searchParams.get("code_challenge")).not.toBe(
      new URL(second.url).searchParams.get("code_challenge"),
    );
  });

  it.each([
    grant.scope,
    `${list} https://www.googleapis.com/auth/userinfo.email openid`,
  ])(
    "exchanges once and checks the verified account using the granted bearer for %s",
    async (scope) => {
      send
        .mockResolvedValueOnce(Response.json({ ...grant, scope }))
        .mockResolvedValueOnce(Response.json(user));
      const { exchange, url } = await start();
      const first = exchange(code, email, signal);
      await expect(exchange(code, email, signal)).resolves.toBeNull();
      await expect(first).resolves.toBe(grant.access_token);
      expect(send).toHaveBeenCalledTimes(2);
      const [[tokenUrl, post], [userUrl, get]] = send.mock.calls;
      expect(tokenUrl).toBe("https://oauth2.googleapis.com/token");
      expect(post).toMatchObject({ method: "POST", redirect: "error", signal });
      expect(new Headers(post?.headers).get("content-type")).toBe(
        "application/x-www-form-urlencoded",
      );
      if (typeof post?.body !== "string") throw new Error("Expected a form");
      const fields = new URLSearchParams(post.body);
      expect(Object.fromEntries(fields)).toEqual({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        redirect_uri: redirect,
        code,
        grant_type: "authorization_code",
        code_verifier: expect.stringMatching(/^[\w.~-]{43,128}$/),
      });
      const challenge = createHash("sha256")
        .update(fields.get("code_verifier") ?? "")
        .digest("base64url");
      expect(new URL(url).searchParams.get("code_challenge")).toBe(challenge);
      expect(userUrl).toBe("https://openidconnect.googleapis.com/v1/userinfo");
      expect(get).toMatchObject({ method: "GET", redirect: "error", signal });
      expect(new Headers(get?.headers).get("authorization")).toBe(
        `Bearer ${grant.access_token}`,
      );
      expect(get?.body).toBeUndefined();
    },
  );

  it.each([
    { scope: undefined },
    { scope: `openid ${list}` },
    { scope: `email ${list}` },
    { scope: "openid email" },
    { scope: `${grant.scope} https://www.googleapis.com/auth/calendar.events` },
    { scope: `${grant.scope} email` },
    { refresh_token: "unexpected" },
    { token_type: "Basic" },
    { access_token: "bad\nvalue" },
    { access_token: "" },
    { expires_in: 0 },
    { error: "invalid_grant" },
  ])("stops before UserInfo on a bad grant %#", async (change) => {
    const { exchange } = await start();
    send.mockResolvedValueOnce(Response.json({ ...grant, ...change }));
    await expect(exchange(code, email, signal)).resolves.toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    { email: email.toUpperCase() },
    { email: "other@example.invalid" },
    { email_verified: false },
    { email_verified: "true" },
    { sub: " " },
    { sub: undefined },
    { sub: 123 },
    { error: "denied" },
  ])(
    "requires UserInfo even if an id_token claims an account match %#",
    async (change) => {
      const { exchange } = await start();
      const claims = Buffer.from(JSON.stringify(user)).toString("base64url");
      send
        .mockResolvedValueOnce(
          Response.json({ ...grant, id_token: `e30.${claims}.` }),
        )
        .mockResolvedValueOnce(Response.json({ ...user, ...change }));
      await expect(exchange(code, email, signal)).resolves.toBeNull();
      expect(send).toHaveBeenCalledTimes(2);
    },
  );

  it("never retries failed or canceled exchanges", async () => {
    const canceled = await start();
    await expect(
      canceled.exchange(code, email, AbortSignal.abort()),
    ).resolves.toBeNull();
    await expect(canceled.exchange(code, email, signal)).resolves.toBeNull();
    expect(send).not.toHaveBeenCalled();
    const { exchange } = await start();
    send.mockRejectedValueOnce(new Error("private provider details"));
    await expect(exchange(code, email, signal)).resolves.toBeNull();
    await expect(exchange(code, email, signal)).resolves.toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
