import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { types } from "node:util";
import {
  matchesCalendarSelection,
  type BookNowCalendarSelection,
  type BookNowCalendarTarget,
} from "./booknow-calendar-binding";
import {
  checkBookNowAvailability,
  type BookNowAvailabilityResult,
  type BookNowAvailabilityCheckFailureStage,
} from "./booknow-availability-check";
import {
  beginGoogleAvailabilityConsent,
  type BookNowAvailabilityConsentFailureStage,
} from "./booknow-availability-oauth";
import { isTestCalendarId } from "./google-calendar-list-reader";
import {
  isBookNowAvailabilityWindow,
  type BookNowAvailabilityWindow,
} from "./google-calendar-freebusy-reader";

const loopback = "127.0.0.1";
const operatorPort = 4219;
const callback = "/oauth2/callback";
export const BOOKNOW_AVAILABILITY_CALLBACK = `http://${loopback}:${operatorPort}${callback}`;
export const BOOKNOW_AVAILABILITY_WINDOW = Object.freeze({
  timeMin: "2027-01-05T13:00:00.000Z",
  timeMax: "2027-01-05T17:00:00.000Z",
});
const fixedOffice = {
  tenantId: "c2a46944-a707-49c6-b544-6d4d6fb509e5",
  company: "eternity",
  crew: "crew-1",
  ownerId: "eternity-test-owner",
  connectionId: "eternity-test-connection",
  calendarId: "eternity-booknow-test",
  timeZone: "America/New_York",
} as const;
const selectionKeys = [
  "tenantId",
  "company",
  "crew",
  "ownerId",
  "connectionId",
  "calendarId",
  "version",
  "timeZone",
] as const;
const targetKeys = [
  ...selectionKeys,
  "purpose",
  "googleCalendarId",
  "dataOwner",
] as const;
const clientKeys = ["clientId", "clientSecret"] as const;
const windowKeys = ["timeMin", "timeMax"] as const;
type Settings = {
  target: BookNowCalendarTarget;
  office: {
    selectionForCheck: (company: string) => BookNowCalendarSelection | null;
  };
  client: { clientId: string; clientSecret: string };
  window: BookNowAvailabilityWindow;
  port?: number;
};
export type BookNowAvailabilityOperatorFailureStage =
  | BookNowAvailabilityCheckFailureStage
  | BookNowAvailabilityConsentFailureStage
  | "CONSENT_START"
  | "CANCELLED_BEFORE_START"
  | "CALLBACK_REJECTED"
  | "CALLBACK_DENIED"
  | "CALLBACK_UNAVAILABLE"
  | "OPERATION_DEADLINE"
  | "OPERATOR_CLOSED"
  | "LISTENER_DEADLINE"
  | "TRANSPORT_SETUP";

const consentFailures: readonly BookNowAvailabilityConsentFailureStage[] = [
  "CONSENT_INPUT",
  "TOKEN_EXCHANGE",
  "GRANT_VALIDATION",
  "IDENTITY_READ",
  "IDENTITY_VALIDATION",
  "CONSENT_DEADLINE",
];

export type BookNowAvailabilityOperatorResult =
  | { outcome: "VERIFIED"; intervalCount: number }
  | {
      outcome:
        | Exclude<BookNowAvailabilityResult["outcome"], "VERIFIED">
        | "CANCELLED";
      failureStage: BookNowAvailabilityOperatorFailureStage;
    };
type Consent = Awaited<ReturnType<typeof beginGoogleAvailabilityConsent>>;
type PageStage = BookNowAvailabilityOperatorResult | { outcome: "START" };

function copyExact<T extends object>(
  value: unknown,
  keys: readonly (keyof T)[],
): T | null {
  if (!value || typeof value !== "object" || types.isProxy(value)) return null;
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) return null;
  if (Reflect.ownKeys(value).length !== keys.length) return null;
  const pairs = keys.map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable && "value" in descriptor
      ? ([key, descriptor.value as unknown] as const)
      : null;
  });
  if (pairs.some((pair) => pair === null)) return null;
  return Object.freeze(
    Object.fromEntries(pairs.filter((pair) => pair !== null)),
  ) as T;
}
function same<T extends object>(
  a: T | null,
  b: T,
  keys: readonly (keyof T)[],
): boolean {
  return a !== null && keys.every((key) => a[key] === b[key]);
}
function reply(
  res: ServerResponse,
  status: number,
  html = "",
  location?: string,
) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": status === 200 ? "same-origin" : "no-referrer",
    "Content-Security-Policy":
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com",
    "X-Content-Type-Options": "nosniff",
    ...(location && { Location: location }),
  });
  res.end(html);
}
function render(stage: PageStage, disposable: boolean): string {
  const titles = {
    START: "Check test calendar availability",
    VERIFIED: "Test availability checked",
    STALE: "Calendar selection changed",
    MISMATCH: "Calendar details differ",
    UNAVAILABLE: "Availability check unavailable",
    INELIGIBLE: "Calendar not ready",
    CANCELLED: "Availability check cancelled",
  } as const;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${titles[stage.outcome]} | Signmons BookNow</title><style>
*{box-sizing:border-box}body{margin:0;padding:clamp(1rem,9vh,6rem) .75rem;background:#f5f6ee;color:#153930;font:1rem/1.55 system-ui,sans-serif}main{max-width:35rem;margin:auto;background:white;border:1px solid #d5e2d9;border-radius:1.25rem;overflow:hidden}header{background:#103d33;color:white;padding:1.25rem 1.5rem;font:600 1.4rem Georgia,serif}section{padding:clamp(1.125rem,5vw,2.25rem)}h1{font-size:clamp(1.6rem,5vw,2rem);line-height:1.15;margin-top:0}.scope{padding:.8rem 1rem;border-left:3px solid #418264;background:#f0f6f1}.actions{display:grid;grid-template-columns:2fr 1fr;gap:.8rem}button{width:100%;min-height:3rem;border:1px solid #709587;border-radius:.7rem;background:white;color:#12533f;font:inherit;font-weight:650;cursor:pointer}form:first-child button{background:#12634f;color:white}button:focus-visible{outline:3px solid #995311;outline-offset:4px}@media(max-width:28rem){.actions{grid-template-columns:1fr}}
</style></head><body><main><header>Signmons BookNow</header><section><h1>${titles[stage.outcome]}</h1><p><strong>${disposable ? "Fictional QA calendar" : "Eternity-BookNow Test"}</strong><br>January 5, 2027 · 8 AM–noon Eastern</p>
${stage.outcome === "START" ? `<p>Use the reviewed Google account. Google asks for identity and email, read-only calendar-list details, and the additional availability-only permission for calendars you own. BookNow checks details and busy time for only the selected test calendar in this four-hour window.</p><p class="scope"><strong>One-time, read-only check.</strong> No event details, writes, appointments or booking activation. BookNow does not keep access; Google may retain your permission until it is removed.</p><div class="actions"><form method="post"><button type="submit">Continue to Google</button></form><form method="post" action="./cancel"><button type="submit">Cancel</button></form></div>` : `<p>${stage.outcome === "VERIFIED" ? `Verified busy interval count: <strong>${stage.intervalCount}</strong>. This is not a booking or proof of crew availability.` : "No availability result was verified."}</p><p>Booking remains disabled. You can close this tab.</p>`}</section></main></body></html>`;
}

// Private attended operator. No HTTP input chooses a target, interval or transport.
export async function startBookNowAvailabilityConnection(settings: Settings) {
  const { port = operatorPort, office } = settings;
  const target = copyExact<BookNowCalendarTarget>(settings.target, targetKeys);
  const client = copyExact<Settings["client"]>(settings.client, clientKeys);
  const window = copyExact<BookNowAvailabilityWindow>(
    settings.window,
    windowKeys,
  );
  const read = office?.selectionForCheck;
  if (
    !target ||
    !client ||
    !window ||
    !office ||
    typeof read !== "function" ||
    types.isProxy(read) ||
    typeof client.clientId !== "string" ||
    /\s/.test(client.clientId) ||
    !/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(client.clientId) ||
    typeof client.clientSecret !== "string" ||
    !client.clientSecret.trim() ||
    !isTestCalendarId(target.googleCalendarId) ||
    !isBookNowAvailabilityWindow(window) ||
    !same(window, BOOKNOW_AVAILABILITY_WINDOW, windowKeys)
  )
    throw new Error("Availability check unavailable");
  const disposable =
    port === 0 &&
    (target.company === "cedar-air" || target.company === "maple-air");
  if (
    !disposable &&
    (port !== operatorPort ||
      !Object.entries(fixedOffice).every(
        ([key, value]) => target[key as keyof typeof fixedOffice] === value,
      ))
  )
    throw new Error("Availability check unavailable");

  let stale = false;
  const selectedNow = (): BookNowCalendarSelection | null => {
    if (
      stale ||
      settings.office !== office ||
      office.selectionForCheck !== read
    ) {
      stale = true;
      return null;
    }
    const current = copyExact<BookNowCalendarSelection>(
      Reflect.apply(read, office, [target.company]),
      selectionKeys,
    );
    stale = !(
      settings.office === office &&
      office.selectionForCheck === read &&
      (settings.port ?? operatorPort) === port &&
      same(
        copyExact<BookNowCalendarTarget>(settings.target, targetKeys),
        target,
        targetKeys,
      ) &&
      same(
        copyExact<Settings["client"]>(settings.client, clientKeys),
        client,
        clientKeys,
      ) &&
      same(
        copyExact<BookNowAvailabilityWindow>(settings.window, windowKeys),
        window,
        windowKeys,
      ) &&
      matchesCalendarSelection(target, current)
    );
    return stale ? null : current;
  };
  if (!selectedNow()) throw new Error("Availability check unavailable");

  const root = "/availability/" + randomBytes(24).toString("base64url");
  const start = root + "/start";
  const resultPath = root + "/result";
  const controller = new AbortController();
  let phase: "ready" | "waiting" | "checking" | "done" = "ready";
  let consent: Consent | undefined;
  let verdict: BookNowAvailabilityOperatorResult | undefined;
  let finish!: (value: BookNowAvailabilityOperatorResult) => void;
  const result = new Promise<BookNowAvailabilityOperatorResult>((resolve) => {
    finish = resolve;
  });
  let timer: NodeJS.Timeout | undefined;
  const server = createServer({ maxHeaderSize: 16384 }, (req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) reply(res, 503);
      close();
    });
  });
  function close(
    failureStage: "OPERATOR_CLOSED" | "LISTENER_DEADLINE" = "OPERATOR_CLOSED",
  ) {
    clearTimeout(timer);
    controller.abort();
    consent = undefined;
    phase = "done";
    if (!verdict) finish({ outcome: "CANCELLED", failureStage });
    server.close();
    server.closeAllConnections();
  }
  function complete(
    res: ServerResponse,
    value: BookNowAvailabilityOperatorResult,
  ) {
    if (controller.signal.aborted) return;
    phase = "done";
    consent = undefined;
    verdict = Object.freeze(value);
    clearTimeout(timer);
    timer = setTimeout(() => close(), 60_000);
    timer.unref();
    finish(verdict);
    reply(res, 303, "", resultPath);
  }
  async function verify(
    code: string,
    grant: Consent,
    signal: AbortSignal,
  ): Promise<BookNowAvailabilityOperatorResult> {
    if (!selectedNow())
      return { outcome: "STALE", failureStage: "SELECTION_CHANGED" };
    let consentFailure: BookNowAvailabilityConsentFailureStage | undefined;
    const access = await grant.exchange(
      code,
      target!.dataOwner,
      signal,
      (stage) => {
        if (!consentFailure && consentFailures.includes(stage))
          consentFailure = stage;
      },
    );
    if (signal.aborted)
      return { outcome: "UNAVAILABLE", failureStage: "OPERATION_DEADLINE" };
    if (!access)
      return {
        outcome: "UNAVAILABLE",
        failureStage: consentFailure ?? "CHECK_FAILURE",
      };
    if (!selectedNow())
      return { outcome: "STALE", failureStage: "SELECTION_CHANGED" };
    let send;
    try {
      send = access.createSend(target!.googleCalendarId, window!);
    } catch {
      return { outcome: "UNAVAILABLE", failureStage: "TRANSPORT_SETUP" };
    }
    const checked = await checkBookNowAvailability(
      target!,
      selectedNow,
      {
        tenantId: target!.tenantId,
        ownerId: target!.ownerId,
        connectionId: target!.connectionId,
        identity: access.identity,
        grantedScopes: access.grantedScopes,
        send,
      },
      window!,
    );
    if (signal.aborted)
      return { outcome: "UNAVAILABLE", failureStage: "OPERATION_DEADLINE" };
    if (!selectedNow())
      return { outcome: "STALE", failureStage: "SELECTION_CHANGED" };
    if (checked.outcome === "INELIGIBLE")
      return { outcome: "STALE", failureStage: checked.failureStage };
    return checked.outcome === "VERIFIED"
      ? { outcome: "VERIFIED", intervalCount: checked.busy.length }
      : { outcome: checked.outcome, failureStage: checked.failureStage };
  }
  let origin = "";
  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (
      !origin ||
      req.headers.host !== origin.slice("http://".length) ||
      req.headers["transfer-encoding"] ||
      Number(req.headers["content-length"] ?? 0) !== 0
    )
      return reply(res, 400);
    const path = req.url ?? "";
    if (req.method === "GET" && path === resultPath && verdict)
      return reply(res, 200, render(verdict, disposable));
    if (phase === "ready" && req.method === "GET" && path === start)
      return reply(res, 200, render({ outcome: "START" }, disposable));
    if (
      phase === "ready" &&
      req.method === "POST" &&
      (path === start || path === root + "/cancel")
    ) {
      if (req.headers.origin !== origin) return reply(res, 403);
      if (path !== start)
        return complete(res, {
          outcome: "CANCELLED",
          failureStage: "CANCELLED_BEFORE_START",
        });
      phase = "checking";
      try {
        if (!selectedNow())
          return complete(res, {
            outcome: "STALE",
            failureStage: "SELECTION_CHANGED",
          });
        consent = await beginGoogleAvailabilityConsent(
          client!,
          disposable ? origin + callback : BOOKNOW_AVAILABILITY_CALLBACK,
        );
        if (!selectedNow())
          return complete(res, {
            outcome: "STALE",
            failureStage: "SELECTION_CHANGED",
          });
      } catch {
        return complete(res, {
          outcome: "UNAVAILABLE",
          failureStage: "CONSENT_START",
        });
      }
      if (controller.signal.aborted) return;
      phase = "waiting";
      return reply(res, 303, "", consent.url);
    }
    if (
      phase !== "waiting" ||
      !consent ||
      req.method !== "GET" ||
      !path.startsWith(callback + "?")
    )
      return reply(res, 404);
    const query = new URLSearchParams(path.slice(callback.length + 1));
    if (
      query.getAll("state").length !== 1 ||
      query.get("state") !== consent.state
    )
      return reply(res, 400);
    const grant = consent;
    phase = "checking";
    consent = undefined;
    const codes = query.getAll("code");
    if (query.has("error") || codes.length !== 1 || !codes[0].trim())
      return complete(res, {
        outcome:
          query.get("error") === "access_denied" && !codes.length
            ? "CANCELLED"
            : "UNAVAILABLE",
        failureStage:
          query.getAll("error").length === 1 && !codes.length
            ? query.get("error") === "access_denied"
              ? "CALLBACK_DENIED"
              : "CALLBACK_UNAVAILABLE"
            : "CALLBACK_REJECTED",
      });
    // Actual Google callbacks may include observational scope/authuser/prompt keys.
    // Only state and code are passed to the exchange; caller settings are never taken from the URL.
    if (
      [...query.keys()].some(
        (key) =>
          !["state", "code", "scope", "authuser", "prompt", "hd"].includes(key),
      )
    )
      return complete(res, {
        outcome: "UNAVAILABLE",
        failureStage: "CALLBACK_REJECTED",
      });
    const operation = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      operation.signal,
      AbortSignal.timeout(45_000),
    ]);
    const deadline = new Promise<BookNowAvailabilityOperatorResult>(
      (resolve) => {
        signal.addEventListener(
          "abort",
          () =>
            resolve({
              outcome: "UNAVAILABLE",
              failureStage: "OPERATION_DEADLINE",
            }),
          { once: true },
        );
      },
    );
    try {
      complete(
        res,
        await Promise.race([verify(codes[0], grant, signal), deadline]),
      );
    } catch {
      complete(res, { outcome: "UNAVAILABLE", failureStage: "CHECK_FAILURE" });
    } finally {
      operation.abort();
    }
  }

  server.listen(port, loopback);
  await once(server, "listening");
  server.on("error", () => close());
  const address = server.address();
  if (
    !address ||
    typeof address === "string" ||
    address.address !== loopback ||
    (!disposable && address.port !== operatorPort)
  ) {
    close();
    throw new Error("Availability check unavailable");
  }
  origin = `http://${loopback}:${address.port}`;
  timer = setTimeout(() => close("LISTENER_DEADLINE"), 5 * 60_000);
  return { url: origin + start, result, close: () => close() };
}
