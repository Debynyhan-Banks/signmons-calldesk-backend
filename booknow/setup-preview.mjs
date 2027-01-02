// Loopback fixture only. The process supplies the office identity for every request.
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CEDAR, isServiceId, openSetupStore } from "./setup-store.mjs";
import { trades } from "./setup-catalog.mjs";
import { getQuestions } from "./setup-questions.mjs";
import { sampleSchedule } from "./openings.mjs";
import { openCapacityStore } from "./capacity-store.mjs";
import { canReviewOpening } from "./opening-visit.mjs";
import { openVisitStore } from "./visit-store.mjs";
import { openRecoveryStore } from "./recovery-store.mjs";
import { openCancelStore } from "./cancel-store.mjs";
import { openContactStore } from "./contact-store.mjs";
import { openInboxStore } from "./inbox-store.mjs";
import { openReminderStore } from "./reminder-store.mjs";
import { openDayStore, sharedDay } from "./day-store.mjs";
import { journeySessions } from "./journey.mjs";
import { calendarBindings } from "./calendar-store.mjs";
import {
  evaluatePreview,
  isDemoCompany,
  sampleApprovals,
} from "./eligibility-preview.mjs";

const questions = Object.fromEntries(
  trades.flatMap(({ templates }) =>
    templates.map(({ id }) => [id, getQuestions(id)]),
  ),
);

const assets = new Map([
  ["/calendar.css", ["calendar.css", "text/css"]],
  ["/calendar.js", ["calendar.js", "text/javascript"]],
  ["/journey.css", ["journey.css", "text/css"]],
  ["/journey.js", ["journey.js", "text/javascript"]],
  ["/day.css", ["day.css", "text/css"]],
  ["/day.js", ["day.js", "text/javascript"]],
  ["/reminder.css", ["reminder.css", "text/css"]],
  ["/reminder.js", ["reminder.js", "text/javascript"]],
  ["/inbox.css", ["inbox.css", "text/css"]],
  ["/inbox.js", ["inbox.js", "text/javascript"]],
  ["/contact.css", ["contact.css", "text/css"]],
  ["/contact.js", ["contact.js", "text/javascript"]],
  ["/cancel.css", ["cancel.css", "text/css"]],
  ["/cancel.js", ["cancel.js", "text/javascript"]],
  ["/recovery.css", ["recovery.css", "text/css"]],
  ["/recovery.js", ["recovery.js", "text/javascript"]],
  ["/visit.css", ["visit.css", "text/css"]],
  ["/visit.js", ["visit.js", "text/javascript"]],
  ["/capacity.css", ["capacity.css", "text/css"]],
  ["/capacity.js", ["capacity.js", "text/javascript"]],
  ["/eligibility.css", ["eligibility.css", "text/css"]],
  ["/eligibility.js", ["eligibility.js", "text/javascript"]],
  ["/setup.css", ["setup.css", "text/css"]],
  ["/setup.js", ["setup.js", "text/javascript"]],
]);
// The original offer keeps its existing address. Extra offers have exactly
// one address each, including their approval actions and immutable history.
const collection = /^\/api\/setup\/([a-z-]+)\/(catalog|services)$/;
const capacityRoute = /^\/api\/capacity-demo\/cedar-air\/(overlap|limit)$/;
const cedarPages = new Map([
  ["/visit-demo/cedar-air", "visit.html"],
  ["/visit-demo/cedar-air/office", "visit.html"],
  ["/recovery-demo/cedar-air", "recovery.html"],
  ["/cancel-demo/cedar-air", "cancel.html"],
  ["/contact-demo/cedar-air", "contact.html"],
  ["/inbox-demo/cedar-air", "inbox.html"],
  ["/reminder-demo/cedar-air", "reminder.html"],
  ["/day-demo/cedar-air/office", "day.html"],
  ["/day-demo/cedar-air/homeowner", "day.html"],
]);
const dayRoute = /^\/api\/day-demo\/cedar-air\/(office|homeowner)$/;
const calendarRoute = /^(\/api)?\/calendar-demo\/(cedar-air|maple-air)$/;
const comparisonRoute =
  /^(\/api)?\/company-demo\/(cedar-air|maple-air)\/(office|homeowner)$/;
const journeyRoute =
  /^(\/api)?\/journey-demo\/cedar-air\/(a|c)\/(office|homeowner)$/;
const reminderRoute = /^\/api\/reminder-demo\/cedar-air\/(basic|plus)$/;
const recoveryRoute =
  /^\/api\/recovery-demo\/cedar-air\/(timeout|changed|save|unknown)$/;
const cancelRoute = /^\/api\/cancel-demo\/cedar-air\/(open|lost|busy)$/;
const visitRoute =
  /^\/api\/visit-demo\/cedar-air(?:\/(office|confirm|status))?$/;
const openingPage = "/eligibility-demo/cedar-air/visit";
const openingRoute =
  /^\/api\/eligibility-demo\/cedar-air\/visit(?:\/(office|confirm|status))?$/;
const eligibility =
  /^\/api\/(eligibility|eligibility-demo)\/([a-z-]+)(?:\/(zip|check|openings))?$/;
const offer =
  /^\/api\/setup\/([a-z-]+)(?:\/services\/([a-f0-9-]+))?(?:\/(approve)|\/approvals\/([1-9][0-9]*))?$/;

function json(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

async function asset(res, name, type) {
  const data = await readFile(new URL(name, import.meta.url));
  res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
  res.end(data);
}

async function input(req) {
  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
      req.headers["content-type"] ?? "",
    ) ||
    req.headers["content-encoding"]
  )
    return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    return null;
  }
}

function validVisitRequest(body, action) {
  // The visit store validates the intent format for both operations.
  if (!body || typeof body.intent !== "string") return false;
  const count = Object.keys(body).length;
  if (action === "status") return count === 1;
  return (
    count === 3 &&
    body.accepted === true &&
    Number.isSafeInteger(body.revision) &&
    body.revision > 0
  );
}

export function createSetupServer({
  store,
  context,
  readSchedule,
  visitFile,
  recoveryFile,
  cancelFile,
  contactFile,
  inboxFile,
  reminderFile,
  dayFile,
  journeyFile,
  comparison,
  guided,
  recovery: connectionRecovery = false,
  calendar = connectionRecovery,
  readDayCapacity,
}) {
  if (connectionRecovery && !calendar)
    throw new Error("Calendar settings required");
  const bindings = calendar
    ? calendarBindings(store, context, { recovery: connectionRecovery })
    : null;
  function calendarState(db) {
    const { disconnected, destination, version } = bindings.connectionState(
      db,
      "cedar-air",
      "crew-1",
    );
    return {
      calendarState: disconnected
        ? "disconnected"
        : destination
          ? "ready"
          : "unselected",
      calendarVersion: version,
    };
  }
  const samples = new Map();
  // The overlap fixture owns its own pause. Never attach its confirmation
  // to a journey, a different office control or an injected schedule.
  const sharedOpening =
    !journeyFile &&
    !readSchedule &&
    !readDayCapacity &&
    !bindings &&
    !guided &&
    !comparison;
  // Only Cedar's fictional office and the matching homeowner demo share
  // these days. Private offers and all saved setup data stay independent.
  let capacity;
  const officeDay = () =>
    (capacity ??= openCapacityStore(":memory:", () => demoOffers("cedar-air")));
  const demoDay = () => officeDay().schedule();
  // The test visit has its own day, database and lifecycle. A T09 sample
  // reset must never reopen a confirmed time or remove a durable record.
  let visits;
  const testVisits = () => (visits ??= openVisitStore(visitFile));
  let recovery;
  const officeRecovery = () => (recovery ??= openRecoveryStore(recoveryFile));
  let cancellations;
  const cancelVisits = () => (cancellations ??= openCancelStore(cancelFile));
  let contacts;
  let inbox;
  let reminders;
  let day;
  const sampleDay = () =>
    (day ??= journeyFile
      ? sharedDay(
          store,
          context,
          calendar ? () => false : readDayCapacity,
          connectionRecovery ? calendarState : undefined,
        )
      : openDayStore(dayFile, readDayCapacity));
  const journeys =
    journeyFile &&
    journeySessions(
      store,
      context,
      journeyFile,
      comparison ? () => comparison : sampleDay,
      bindings,
      comparison?.company,
      comparison?.mode,
    );
  const sampleReminders = () => (reminders ??= openReminderStore(reminderFile));
  const scenarios = [
    [recoveryRoute, officeRecovery, "INVALID_RECOVERY"],
    [cancelRoute, cancelVisits, "INVALID_CANCEL"],
    [reminderRoute, sampleReminders, "INVALID_REMINDER"],
    [dayRoute, sampleDay, "INVALID_DAY"],
  ];
  function demoOffers(company) {
    // Cedar's local owner hosts the review. A demo slug never grants access
    // to another office, and cached examples still require the owner check.
    store.read(context, "cedar-air");
    if (!isDemoCompany(company)) return null;
    if (!samples.has(company)) samples.set(company, sampleApprovals(company));
    return samples.get(company);
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:",
    );
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const host = "127.0.0.1:" + req.socket.localPort;
    const origin = req.headers.origin;
    const get = req.method === "GET";
    // Allow the owner to open a direct review link. Data still requires the local origin.
    const page =
      get &&
      /^\/(setup|eligibility|eligibility-demo|capacity-demo)\/([a-z-]+)$/.exec(
        req.url,
      );
    const journey = journeys && journeyRoute.exec(req.url);
    const paired = comparison && comparisonRoute.exec(req.url);
    const settings = bindings && calendarRoute.exec(req.url);
    const calendarPage = get && settings && !settings[1];
    const reviewPage =
      sharedOpening &&
      (req.url === openingPage || req.url === openingPage + "/office");
    const cedarPage =
      get &&
      (reviewPage
        ? "visit.html"
        : journey && !journey[1]
          ? "journey.html"
          : cedarPages.get(req.url));
    const navigation =
      (page ||
        cedarPage ||
        calendarPage ||
        (get && paired && !paired[1]) ||
        (get && guided && req.url === guided.page)) &&
      req.headers["sec-fetch-mode"] === "navigate" &&
      req.headers["sec-fetch-dest"] === "document";
    if (
      req.headers.host !== host ||
      ((!get || origin !== undefined) && origin !== "http://" + host) ||
      (!navigation &&
        req.headers["sec-fetch-site"] &&
        !["same-origin", "none"].includes(req.headers["sec-fetch-site"]))
    ) {
      return json(res, 403, { code: "FORBIDDEN" });
    }
    try {
      // The private guided trial has its own allowlist. None of the other
      // demos, settings or approval routes are reachable on this listener.
      if (guided) {
        if (get && guided.pages.has(req.url)) {
          guided.authorize();
          return await asset(res, ...guided.pages.get(req.url));
        }
        const body = get ? undefined : await input(req);
        return json(res, 200, guided.request(req.url, req.method, body));
      }
      if (get && assets.has(req.url))
        return await asset(res, ...assets.get(req.url));
      if (comparison) {
        const match = paired || settings;
        if (!match || match[2] !== comparison.company)
          return json(res, 404, { code: "NOT_FOUND" });
        store.read(context, comparison.company);
        // Gate review controls on the server's example, never a path supplied
        // by the browser. The office must see a checked calendar result.
        if (paired && comparison.mode?.external)
          res.setHeader("BookNow-Calendar-Demo", "1");
        if (!match[1]) {
          if (!get) return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
          return await asset(
            res,
            paired ? "journey.html" : "calendar.html",
            "text/html",
          );
        }
        if (
          !get &&
          req.method !== "POST" &&
          !(settings && req.method === "PUT")
        )
          return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        const body = get ? undefined : await input(req);
        if (settings)
          return json(res, 200, comparison.calendar(req.method, body));
        const result = journeys.handle(comparison.key, paired[3], body);
        return json(res, 200, { ...result, notice: comparison.notice(result) });
      }
      if (calendarPage) {
        store.read(context, settings[2]);
        return await asset(res, "calendar.html", "text/html");
      }
      if (settings?.[1]) {
        const company = settings[2];
        if (req.method === "POST" && connectionRecovery)
          return json(
            res,
            200,
            bindings.changeConnection(company, await input(req)),
          );
        if (!get && req.method !== "PUT")
          return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        return json(
          res,
          200,
          get
            ? bindings.read(company)
            : bindings.save(company, await input(req)),
        );
      }
      // The calendar reviewer only accepts visits through the two complete
      // journeys. The separate day retains its office pause control.
      if (
        bindings &&
        !journey &&
        req.url !== "/day-demo/cedar-air/office" &&
        req.url !== "/api/day-demo/cedar-air/office" &&
        !offer.test(req.url) &&
        !collection.test(req.url) &&
        !/^\/setup\/(cedar-air|maple-air)$/.test(req.url)
      )
        return json(res, 404, { code: "NOT_FOUND" });
      if (cedarPage) {
        store.read(context, "cedar-air");
        return await asset(res, cedarPage, "text/html");
      }
      if (journey?.[1]) {
        if (!get && req.method !== "POST")
          return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        const body = get ? undefined : await input(req);
        const result = journeys.handle(journey[2], journey[3], body);
        return json(res, 200, result);
      }
      if (req.url === "/api/inbox-demo/cedar-air") {
        if (!get && req.method !== "POST")
          return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        const body = get ? null : await input(req);
        store.read(context, "cedar-air");
        if (!get && !body) return json(res, 400, { code: "INVALID_INBOX" });
        inbox ??= openInboxStore(inboxFile);
        return json(res, 200, get ? inbox.read() : inbox.act(body));
      }
      if (req.url === "/api/contact-demo/cedar-air") {
        if (req.method !== "POST")
          return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        const body = await input(req);
        store.read(context, "cedar-air");
        if (!body) return json(res, 400, { code: "INVALID_CONTACT" });
        contacts ??= openContactStore(contactFile);
        return json(res, 200, contacts.act(body));
      }
      for (const [route, sample, code] of scenarios) {
        const scenario = route.exec(req.url)?.[1];
        if (!scenario) continue;
        if (!get && req.method !== "POST")
          return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        const body = get ? null : await input(req);
        store.read(context, "cedar-air");
        if (!get && !body) return json(res, 400, { code });
        const result = get
          ? sample().read(scenario)
          : sample().act(scenario, body);
        if (bindings && route === dayRoute) result.calendarSetup = true;
        return json(res, 200, result);
      }
      const opening = sharedOpening && openingRoute.exec(req.url);
      const visitMatch = opening || visitRoute.exec(req.url);
      if (visitMatch) {
        const action = visitMatch[1];
        const post = action === "confirm" || action === "status";
        if (req.method !== (post ? "POST" : "GET"))
          return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        const body = post ? await input(req) : null;
        store.read(context, "cedar-air");
        const ledger = opening ? officeDay() : testVisits();
        if (!action) return json(res, 200, ledger.review());
        if (action === "office")
          return json(res, 200, { records: ledger.office() });
        if (opening && action === "confirm")
          return json(res, 200, { receipt: ledger.confirm(body) });
        if (!validVisitRequest(body, action))
          return json(res, 400, { code: "INVALID_VISIT" });
        const receipt =
          action === "status"
            ? ledger.status(body.intent)
            : ledger.confirm(body.intent, body.revision);
        return json(res, 200, { receipt });
      }
      if (page) {
        const [, mode, company] = page;
        if (mode === "capacity-demo") {
          if (company !== "cedar-air")
            return json(res, 404, { code: "NOT_FOUND" });
          store.read(context, company);
          return await asset(res, "capacity.html", "text/html");
        }
        if (mode === "eligibility-demo") {
          if (!demoOffers(company))
            return json(res, 404, { code: "NOT_FOUND" });
        } else store.read(context, company);
        return await asset(
          res,
          mode === "setup" ? "setup.html" : "eligibility.html",
          "text/html",
        );
      }
      const capacityMatch = capacityRoute.exec(req.url);
      if (capacityMatch) {
        if (!get && req.method !== "POST")
          return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        const body = get ? null : await input(req);
        store.read(context, "cedar-air");
        const scenario = capacityMatch[1];
        if (get) {
          const day = officeDay().read(scenario);
          if (scenario === "overlap" && sharedOpening)
            res.setHeader("BookNow-Opening-Review", "1");
          return json(res, 200, day);
        }
        if (!body) return json(res, 400, { code: "INVALID_ACTION" });
        const result = officeDay().act(scenario, body);
        const success = ["CLAIMED", "UPDATED"].includes(result.code);
        return json(res, success ? 200 : 409, result);
      }
      const preview = eligibility.exec(req.url);
      if (preview) {
        const [, mode, company, step] = preview;
        if (req.method !== (step ? "POST" : "GET"))
          return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        const body = step ? await input(req) : null;
        const states =
          mode === "eligibility-demo"
            ? demoOffers(company)
            : store.list(context, company);
        if (!states) return json(res, 404, { code: "NOT_FOUND" });
        const result = evaluatePreview(
          states,
          company,
          step,
          body,
          readSchedule ??
            (mode === "eligibility-demo" && company === "cedar-air"
              ? demoDay
              : sampleSchedule),
        );
        if (result.code) return json(res, result.status, { code: result.code });
        if (
          sharedOpening &&
          mode === "eligibility-demo" &&
          company === "cedar-air" &&
          step === "openings" &&
          canReviewOpening(states, body, result)
        )
          res.setHeader("BookNow-Opening-Review", "1");
        return json(res, 200, result);
      }
      const index = collection.exec(req.url);
      if (index) {
        if (!get) return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        if (index[2] === "services")
          return json(res, 200, { services: store.list(context, index[1]) });
        store.read(context, index[1]);
        return json(res, 200, {
          trades,
          questions,
          ...(bindings && { calendar: true }),
          ...(journeys && index[1] === "cedar-air" ? { journey: true } : {}),
        });
      }
      const match = offer.exec(req.url);
      if (!match) return json(res, 404, { code: "NOT_FOUND" });
      const [, company, serviceId = "primary", approve, revision] = match;
      if (!isServiceId(serviceId)) return json(res, 404, { code: "NOT_FOUND" });
      if (get && !approve) {
        const result = revision
          ? store.readApproval(context, company, Number(revision), serviceId)
          : store.read(context, company, serviceId);
        return json(res, 200, result);
      }
      if (revision || req.method !== (approve ? "POST" : "PUT"))
        return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
      const body = await input(req);
      if (!body) return json(res, 400, { code: "INVALID_SETUP" });
      const result = approve
        ? store.approve(context, company, body, serviceId)
        : store.save(context, company, body, serviceId);
      return json(res, 200, result);
    } catch (error) {
      if ([400, 403, 404, 405, 409, 422].includes(error?.status))
        return json(res, error.status, { code: error.code });
      return json(res, 503, { code: "SETUP_UNAVAILABLE" });
    }
  });
  server.once("close", () => {
    for (const demo of [
      capacity,
      visits,
      recovery,
      cancellations,
      contacts,
      inbox,
      reminders,
      // Shared days borrow the setup connection, which the caller closes.
      journeys ? undefined : day,
      journeys,
    ])
      demo?.close();
  });
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const dir = new URL("../tmp/booknow-s02/", import.meta.url);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = openSetupStore(fileURLToPath(new URL("setup.sqlite", dir)));
  const visitDir = new URL("../tmp/booknow-s04/", import.meta.url);
  mkdirSync(visitDir, { recursive: true, mode: 0o700 });
  const contactDir = new URL("../tmp/booknow-s05/", import.meta.url);
  mkdirSync(contactDir, { recursive: true, mode: 0o700 });
  const dayDir = new URL("../tmp/booknow-s06/", import.meta.url);
  mkdirSync(dayDir, { recursive: true, mode: 0o700 });
  const server = createSetupServer({
    store,
    context: CEDAR,
    visitFile: fileURLToPath(new URL("test-visit.sqlite", visitDir)),
    recoveryFile: fileURLToPath(new URL("recovery.sqlite", visitDir)),
    cancelFile: fileURLToPath(new URL("cancel.sqlite", visitDir)),
    contactFile: fileURLToPath(new URL("contact.sqlite", contactDir)),
    inboxFile: fileURLToPath(new URL("inbox.sqlite", contactDir)),
    reminderFile: fileURLToPath(new URL("reminder.sqlite", contactDir)),
    dayFile: fileURLToPath(new URL("day.sqlite", dayDir)),
  });
  server.on("close", () => store.close());
  server.listen(4189, "127.0.0.1", () =>
    console.log("Local BookNow setup at http://127.0.0.1:4189/setup/cedar-air"),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
