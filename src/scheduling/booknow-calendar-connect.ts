import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  matchesCalendarSelection,
  type BookNowCalendarSelection,
  type BookNowCalendarTarget,
} from "./booknow-calendar-binding";
import { checkBookNowCalendar } from "./booknow-calendar-check";
import { renderCalendarPage } from "./booknow-calendar-page";
import { beginGoogleCalendarConsent } from "./booknow-google-oauth";
import {
  googleTestCalendarUrl,
  isTestCalendarId,
} from "./google-calendar-list-reader";

const loopback = "127.0.0.1";
const operatorPort = 4219;
const callback = "/oauth2/callback";
export const BOOKNOW_CALENDAR_CALLBACK = `http://${loopback}:${operatorPort}${callback}`;

type Settings = {
  target: BookNowCalendarTarget;
  office: {
    selectionForCheck(company: string): BookNowCalendarSelection | null;
  };
  client: { clientId: string; clientSecret: string };
  // Only the fixed pilot profile may display a local calendar label.
  calendarName?: "Eternity-BookNow Test";
  // Omit for the operator. Only disposable QA offices may request port zero.
  port?: number;
};
type Outcome =
  | Awaited<ReturnType<typeof checkBookNowCalendar>>["outcome"]
  | "CANCELLED";
type Consent = Awaited<ReturnType<typeof beginGoogleCalendarConsent>>;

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
    ...(location && { location }),
  });
  res.end(html);
}

// Called by a trusted office process only. The caller owns both the independently
// reviewed target and the authoritative read. No HTTP input may supply either.
export async function startBookNowCalendarConnection(settings: Settings) {
  const { port = operatorPort, office, calendarName } = settings;
  const client = { ...settings.client };
  const target = { ...settings.target };
  const current = () => office.selectionForCheck(target.company);
  function selected() {
    const reviewed = settings.target;
    return (
      settings.office === office &&
      settings.client.clientId === client.clientId &&
      settings.client.clientSecret === client.clientSecret &&
      matchesCalendarSelection(target, current()) &&
      matchesCalendarSelection(target, reviewed) &&
      reviewed.purpose === target.purpose &&
      reviewed.dataOwner === target.dataOwner &&
      reviewed.googleCalendarId === target.googleCalendarId
    );
  }
  const disposable =
    port === 0 &&
    (target.company === "cedar-air" || target.company === "maple-air");
  if (
    (port !== operatorPort && !disposable) ||
    (calendarName !== undefined &&
      (calendarName !== "Eternity-BookNow Test" ||
        target.company !== "eternity" ||
        target.calendarId !== "eternity-booknow-test" ||
        target.crew !== "crew-1" ||
        target.timeZone !== "America/New_York")) ||
    !/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(client.clientId) ||
    typeof client.clientSecret !== "string" ||
    !client.clientSecret.trim() ||
    !isTestCalendarId(target.googleCalendarId) ||
    !selected()
  )
    throw new Error("Calendar check unavailable");

  const root = "/check/" + randomBytes(24).toString("base64url");
  const start = root + "/start";
  const resultPath = root + "/result";
  const controller = new AbortController();
  let phase: "ready" | "waiting" | "checking" | "done" = "ready";
  let consent: Consent | undefined;
  let verdict: Outcome | undefined;
  let finish!: (value: { outcome: Outcome }) => void;
  const result = new Promise<{ outcome: Outcome }>((resolve) => {
    finish = resolve;
  });
  let timer: NodeJS.Timeout | undefined;
  const server = createServer({ maxHeaderSize: 16384 }, (req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) reply(res, 503);
      close();
    });
  });

  function close() {
    clearTimeout(timer);
    controller.abort();
    consent = undefined;
    phase = "done";
    if (!verdict) finish({ outcome: "CANCELLED" });
    server.close();
    server.closeAllConnections();
  }

  function complete(res: ServerResponse, outcome: Outcome) {
    if (controller.signal.aborted) return;
    phase = "done";
    consent = undefined;
    verdict = outcome;
    clearTimeout(timer);
    timer = setTimeout(close, 60_000);
    timer.unref();
    finish({ outcome });
    // Remove the authorization code and state before showing any result.
    reply(res, 303, "", resultPath);
  }

  async function verify(
    code: string,
    grant: Consent,
    signal: AbortSignal,
  ): Promise<Outcome> {
    if (!selected()) return "STALE";
    const token = await grant.exchange(code, target.dataOwner, signal);
    if (!token || signal.aborted) return "UNAVAILABLE";
    if (!selected()) return "STALE";

    const { tenantId, ownerId, connectionId } = target;
    const entry = googleTestCalendarUrl(target.googleCalendarId);
    const checked = await checkBookNowCalendar(target, current, {
      tenantId,
      ownerId,
      connectionId,
      send(url, init) {
        if (
          url !== entry ||
          init.method !== "GET" ||
          !init.signal ||
          signal.aborted
        )
          throw new Error("Invalid calendar request");
        const request = {
          method: "GET",
          redirect: "error",
          cache: "no-store",
          credentials: "omit",
          signal: AbortSignal.any([signal, init.signal]),
          headers: { Authorization: `Bearer ${token}` },
        } as const;
        return fetch(entry, request);
      },
    });
    if (signal.aborted) return "UNAVAILABLE";
    return checked.outcome === "INELIGIBLE" || !selected()
      ? "STALE"
      : checked.outcome;
  }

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
      return reply(res, 200, renderCalendarPage(verdict, calendarName));

    if (phase === "ready" && req.method === "GET" && path === start)
      return reply(res, 200, renderCalendarPage("START", calendarName));
    if (
      phase === "ready" &&
      req.method === "POST" &&
      (path === start || path === root + "/cancel")
    ) {
      if (req.headers.origin !== origin) return reply(res, 403);
      if (path !== start) return complete(res, "CANCELLED");
      phase = "checking";
      try {
        if (!selected()) return complete(res, "STALE");
        consent = await beginGoogleCalendarConsent(
          client,
          disposable ? origin + callback : BOOKNOW_CALENDAR_CALLBACK,
        );
      } catch {
        return complete(res, "UNAVAILABLE");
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
      return complete(
        res,
        query.get("error") === "access_denied" && !codes.length
          ? "CANCELLED"
          : "UNAVAILABLE",
      );
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(20_000),
    ]);
    const deadline = new Promise<Outcome>((resolve) => {
      signal.addEventListener("abort", () => resolve("UNAVAILABLE"), {
        once: true,
      });
    });
    try {
      complete(
        res,
        await Promise.race([verify(codes[0], grant, signal), deadline]),
      );
    } catch {
      complete(res, "UNAVAILABLE");
    }
  }

  let origin = "";
  // A busy operator port must fail here, never redirect to an unregistered port.
  server.listen(port, loopback);
  await once(server, "listening");
  server.on("error", close);
  const address = server.address();
  if (
    !address ||
    typeof address === "string" ||
    address.address !== loopback ||
    (!disposable && address.port !== operatorPort)
  ) {
    close();
    throw new Error("Calendar check unavailable");
  }
  origin = `http://${loopback}:${address.port}`;
  timer = setTimeout(close, 5 * 60_000);
  return { url: origin + start, result, close };
}
