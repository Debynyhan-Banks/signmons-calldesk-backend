import { randomBytes } from "node:crypto";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import { types } from "node:util";
import type { BookNowAvailabilityConnection } from "./booknow-availability-check";
import { fetchGoogleJson } from "./booknow-google-http";
import {
  isBookNowAvailabilityWindow,
  type BookNowAvailabilityWindow,
} from "./google-calendar-freebusy-reader";
import {
  googleTestCalendarUrl,
  isTestCalendarId,
} from "./google-calendar-list-reader";

const scopes = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.freebusy",
];
const callback = "http://127.0.0.1:4219/oauth2/callback";
const timeMin = "2027-01-05T13:00:00.000Z";
const timeMax = "2027-01-05T17:00:00.000Z";
const freeBusyUrl = "https://www.googleapis.com/calendar/v3/freeBusy";

function unavailable(): Error {
  return new Error("Availability unavailable");
}

function exactGrant(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const normalized = value
    .split(" ")
    .map((name) =>
      name === "https://www.googleapis.com/auth/userinfo.email"
        ? "email"
        : name,
    );
  return (
    normalized.length === scopes.length &&
    scopes.every((scope) => normalized.includes(scope))
  );
}

function ownData(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || types.isProxy(value)) return null;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  if (Reflect.ownKeys(value).length !== keys.length) return null;
  const fields: [string, unknown][] = [];
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) return null;
    fields.push([key, descriptor.value]);
  }
  return Object.fromEntries(fields);
}

export type BookNowAvailabilityConsentFailureStage =
  | "CONSENT_INPUT"
  | "TOKEN_EXCHANGE"
  | "GRANT_VALIDATION"
  | "IDENTITY_READ"
  | "IDENTITY_VALIDATION"
  | "CONSENT_DEADLINE";

type GrantedAvailability = {
  identity: BookNowAvailabilityConnection["identity"];
  grantedScopes: string;
  createSend(
    calendarId: string,
    window: BookNowAvailabilityWindow,
  ): BookNowAvailabilityConnection["send"];
};

// This separate private consent path is limited to the attended availability
// proof. The caller independently verifies the target and callback state.
export async function beginGoogleAvailabilityConsent(
  { clientId, clientSecret }: { clientId: string; clientSecret: string },
  redirectUri: string,
) {
  if (redirectUri !== callback) throw unavailable();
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
    onFailure?: (stage: BookNowAvailabilityConsentFailureStage) => void,
  ): Promise<GrantedAvailability | null> {
    // A private operator may record one fixed terminal stage, never an
    // upstream error, identity, token, authorization code or response body.
    function failed(stage: BookNowAvailabilityConsentFailureStage): null {
      try {
        onFailure?.(stage);
      } catch {
        // Observer failure cannot propagate or turn failure into access.
      }
      return null;
    }
    if (used) return failed("CONSENT_INPUT");
    used = true;
    let stage: BookNowAvailabilityConsentFailureStage = "CONSENT_INPUT";
    let timer: NodeJS.Timeout | undefined;
    let abortSignal: AbortSignal | undefined;
    let abortListener: (() => void) | undefined;
    try {
      if (signal.aborted || !code.trim() || !expectedEmail.trim())
        return failed(stage);
      const controller = new AbortController();
      const bounded = AbortSignal.any([signal, controller.signal]);
      abortSignal = bounded;
      const deadline = new Promise<null>((resolve) => {
        abortListener = () => resolve(null);
        bounded.addEventListener("abort", abortListener, { once: true });
        timer = setTimeout(() => controller.abort(), 8000);
      });
      async function obtain(): Promise<GrantedAvailability | null> {
        stage = "TOKEN_EXCHANGE";
        const grant = await fetchGoogleJson(
          "https://oauth2.googleapis.com/token",
          {
            method: "POST",
            signal: bounded,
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
        stage = "GRANT_VALIDATION";
        const token = grant.access_token;
        if (
          bounded.aborted ||
          "error" in grant ||
          "refresh_token" in grant ||
          grant.token_type !== "Bearer" ||
          typeof token !== "string" ||
          /\s/.test(token) ||
          !/^[A-Za-z0-9._~+/-]+=*$/.test(token) ||
          typeof grant.expires_in !== "number" ||
          !Number.isSafeInteger(grant.expires_in) ||
          grant.expires_in <= 0 ||
          !exactGrant(grant.scope)
        )
          return null;
        stage = "IDENTITY_READ";
        const user = await fetchGoogleJson(
          "https://openidconnect.googleapis.com/v1/userinfo",
          {
            method: "GET",
            signal: bounded,
            headers: { Authorization: `Bearer ${token}` },
          },
        );
        stage = "IDENTITY_VALIDATION";
        if (
          bounded.aborted ||
          "error" in user ||
          user.email_verified !== true ||
          user.email !== expectedEmail ||
          typeof user.sub !== "string" ||
          !user.sub ||
          /[^!-~]/.test(user.sub)
        )
          return null;
        const identity = Object.freeze({
          email: expectedEmail,
          emailVerified: true as const,
          subject: user.sub,
        });
        const bearer = token;
        let created = false;
        function createSend(
          calendarId: string,
          window: BookNowAvailabilityWindow,
        ): BookNowAvailabilityConnection["send"] {
          if (created) throw unavailable();
          created = true;
          if (
            bounded.aborted ||
            !isTestCalendarId(calendarId) ||
            /\s/.test(calendarId) ||
            !isBookNowAvailabilityWindow(window) ||
            window.timeMin !== timeMin ||
            window.timeMax !== timeMax
          )
            throw unavailable();
          const metadata = googleTestCalendarUrl(calendarId);
          const body = JSON.stringify({
            timeMin,
            timeMax,
            timeZone: "UTC",
            groupExpansionMax: 1,
            calendarExpansionMax: 1,
            items: [{ id: calendarId }],
          });
          let phase: "metadata" | "busy" | "closed" | "in-flight" = "metadata";
          return async (requestUrl, init) => {
            const next = phase;
            phase =
              next === "metadata" || next === "busy" ? "in-flight" : "closed";
            try {
              if (bounded.aborted || (next !== "metadata" && next !== "busy"))
                throw unavailable();
              const fields = ownData(
                init,
                next === "metadata"
                  ? ["method", "redirect", "cache", "signal"]
                  : [
                      "method",
                      "redirect",
                      "cache",
                      "signal",
                      "headers",
                      "body",
                      "credentials",
                    ],
              );
              if (
                !fields ||
                fields.redirect !== "error" ||
                fields.cache !== "no-store" ||
                !(fields.signal instanceof AbortSignal) ||
                fields.signal.aborted
              )
                throw unavailable();
              if (next === "metadata") {
                if (requestUrl !== metadata || fields.method !== "GET")
                  throw unavailable();
              } else {
                const headers = ownData(fields.headers, ["Content-Type"]);
                if (
                  requestUrl !== freeBusyUrl ||
                  fields.method !== "POST" ||
                  fields.body !== body ||
                  fields.credentials !== "omit" ||
                  headers?.["Content-Type"] !== "application/json"
                )
                  throw unavailable();
              }
              const requestSignal = AbortSignal.any([bounded, fields.signal]);
              const request = {
                method: next === "metadata" ? "GET" : "POST",
                redirect: "error",
                cache: "no-store",
                credentials: "omit",
                signal: requestSignal,
                headers: new Headers(
                  next === "metadata"
                    ? [["Authorization", `Bearer ${bearer}`]]
                    : [
                        ["Authorization", `Bearer ${bearer}`],
                        ["Content-Type", "application/json"],
                      ],
                ),
                ...(next === "busy" ? { body } : {}),
              } as const;
              const response = await fetch(requestUrl, request);
              if (
                phase !== "in-flight" ||
                requestSignal.aborted ||
                response.status !== 200 ||
                response.redirected
              ) {
                void response.body?.cancel().catch(() => undefined);
                throw unavailable();
              }
              // The independent guard validates all metadata fields before
              // asking this transport to make its second and final request.
              phase = next === "metadata" ? "busy" : "closed";
              return response;
            } catch {
              phase = "closed";
              throw unavailable();
            }
          };
        }
        return Object.freeze({
          identity,
          grantedScopes: grant.scope,
          createSend,
        });
      }
      const access = await Promise.race([obtain(), deadline]);
      // Only this terminal path reports. Late transport responses cannot
      // publish or replace the stage selected by the bounded race.
      if (bounded.aborted) return failed("CONSENT_DEADLINE");
      return access ?? failed(stage);
    } catch {
      return failed(abortSignal?.aborted ? "CONSENT_DEADLINE" : stage);
    } finally {
      clearTimeout(timer);
      if (abortSignal && abortListener)
        abortSignal.removeEventListener("abort", abortListener);
    }
  }
  return { url, state, exchange };
}
