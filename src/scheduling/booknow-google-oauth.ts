import { randomBytes } from "node:crypto";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import { fetchGoogleJson } from "./booknow-google-http";

const calendarList =
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
const scopes = ["openid", "email", calendarList];

function exactGrant(scope: unknown) {
  if (typeof scope !== "string") return false;
  const granted = scope
    .split(" ")
    .map((name) =>
      name === "https://www.googleapis.com/auth/userinfo.email"
        ? "email"
        : name,
    );
  return (
    granted.length === scopes.length &&
    scopes.every((name) => granted.includes(name))
  );
}

// The caller supplies a fixed web callback and checks state and selection before exchange.
export async function beginGoogleCalendarConsent(
  { clientId, clientSecret }: { clientId: string; clientSecret: string },
  redirectUri: string,
) {
  const client = new OAuth2Client({ clientId, redirectUri });
  const { codeVerifier, codeChallenge } =
    await client.generateCodeVerifierAsync();
  const state = randomBytes(32).toString("base64url");
  const url = client.generateAuthUrl({
    access_type: "online",
    include_granted_scopes: false,
    prompt: "select_account",
    scope: scopes,
    code_challenge_method: CodeChallengeMethod.S256,
    code_challenge: codeChallenge,
    state,
  });

  let used = false;
  async function exchange(
    code: string,
    expectedEmail: string,
    signal: AbortSignal,
  ): Promise<string | null> {
    if (used) return null;
    used = true;
    try {
      if (signal.aborted || !code.trim() || !expectedEmail.trim()) return null;
      // Use the bounded transport instead of the SDK's retrying token request.
      const grant = await fetchGoogleJson(
        "https://oauth2.googleapis.com/token",
        {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirectUri,
            grant_type: "authorization_code",
            code_verifier: codeVerifier,
            code,
          }).toString(),
        },
      );
      const token = grant.access_token;
      if (
        signal.aborted ||
        "error" in grant ||
        "refresh_token" in grant ||
        grant.token_type !== "Bearer" ||
        typeof token !== "string" ||
        !/^[A-Za-z0-9._~+/-]+=*$/.test(token) ||
        typeof grant.expires_in !== "number" ||
        !Number.isSafeInteger(grant.expires_in) ||
        grant.expires_in <= 0 ||
        !exactGrant(grant.scope)
      )
        return null;

      // Only UserInfo for this bearer establishes the account. Ignore id_token.
      const user = await fetchGoogleJson(
        "https://openidconnect.googleapis.com/v1/userinfo",
        {
          method: "GET",
          signal,
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (
        signal.aborted ||
        "error" in user ||
        user.email_verified !== true ||
        user.email !== expectedEmail ||
        typeof user.sub !== "string" ||
        !/^[!-~]+$/.test(user.sub)
      )
        return null;
      return token;
    } catch {
      return null;
    }
  }
  return { url, state, exchange };
}
