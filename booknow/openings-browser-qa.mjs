// Private loopback QA. The browser can read approved offers and check them,
// but only the test harness can edit the disposable schedule and approvals.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { sampleSchedule } from "./openings.mjs";
import { createSetupServer } from "./setup-preview.mjs";
import { CEDAR, openSetupStore } from "./setup-store.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const output = process.env.BOOKNOW_QA_DIR;
if (output) {
  let path = resolve(output);
  while (!existsSync(path)) path = dirname(path);
  for (let dir = realpathSync(path); dir !== dirname(dir); dir = dirname(dir))
    assert(!existsSync(join(dir, ".git")), "Keep screenshots outside Git");
  await mkdir(output, { recursive: true });
}

const company = "cedar-air";
const demo = "/eligibility-demo/" + company;
const privatePage = "/eligibility/" + company;
const store = openSetupStore(":memory:");
let schedule = sampleSchedule();
const server = createSetupServer({
  store,
  context: CEDAR,
  readSchedule: () => schedule,
}).listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;

function approveDuration(durationMinutes) {
  const { draft, revision } = store.read(CEDAR, company);
  const saved = store.save(CEDAR, company, {
    serviceId: "primary",
    expectedRevision: revision,
    draft: { ...draft, rule: "A", calendarOwner: "crew-1", durationMinutes },
  });
  store.approve(CEDAR, company, {
    serviceId: "primary",
    expectedRevision: saved.revision,
    tradeId: "hvac",
    templateId: "diagnostic-v1",
    acknowledged: true,
  });
}

async function exercise(browser, width, height) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    // A Pacific device must still show the service location's Eastern time.
    timezoneId: "America/Los_Angeles",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(5000);
  const page = await context.newPage();
  const errors = [];
  const posts = [];
  let malformed = false;
  let inspectPending;
  await context.route("**/*", async (route) => {
    const request = route.request();
    const { origin: host, pathname, search } = new URL(request.url());
    const active = new URL(page.url()).pathname;
    const api = "/api" + active;
    const pages = [demo, privatePage];
    if (host === origin && !search) {
      if (
        request.method() === "GET" &&
        ((request.isNavigationRequest() && pages.includes(pathname)) ||
          ["/eligibility.css", "/eligibility.js"].includes(pathname) ||
          (pages.includes(active) && pathname === api))
      )
        return route.continue();
      if (
        request.method() === "POST" &&
        pages.includes(active) &&
        [api + "/zip", api + "/check", api + "/openings"].includes(pathname)
      ) {
        posts.push({ pathname, body: request.postDataJSON() });
        if (inspectPending && pathname === api + "/openings") {
          try {
            await inspectPending();
          } catch (error) {
            errors.push(error.message);
          }
          inspectPending = undefined;
        }
        if (malformed && pathname === api + "/openings") {
          // A reversed interval in an otherwise plausible reply cannot be offered.
          return route.fulfill({
            json: {
              decision: "ELIGIBLE",
              date: "2027-01-05",
              timeZone: "America/New_York",
              openings: [
                {
                  start: "2027-01-05T14:30:00.000Z",
                  end: "2027-01-05T13:30:00.000Z",
                },
              ],
            },
          });
        }
        return route.continue();
      }
    }
    errors.push("Unexpected " + request.method() + " " + pathname);
    return route.abort();
  });
  await context.routeWebSocket("**/*", (socket) => {
    errors.push("Unexpected WebSocket");
    return socket.close();
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("requestfailed", (request) =>
    errors.push(request.method() + " failed"),
  );
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !/Failed to load resource.*(409|503)/.test(message.text())
    )
      errors.push(message.text());
  });

  const field = (id) => page.locator("#" + id);
  const press = (id) => (mobile ? field(id).tap() : field(id).press("Enter"));
  const opening = field("openings li");
  const noTimes = async () => {
    assert.equal(await opening.count(), 0);
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /\b\d{1,2}:\d{2}\b/,
    );
  };
  const fits = async () => {
    assert.deepEqual(errors, []);
    assert(!new URL(page.url()).search);
    assert(
      await page
        .locator("html")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
      width + "px overflow",
    );
    assert.equal(
      await page
        .getByRole("button", { name: /\b(book|reserve|confirm)\b/i })
        .count(),
      0,
    );
  };
  const noStorage = async () => {
    assert.deepEqual(
      await page.evaluate(async () => [
        globalThis.localStorage.length,
        globalThis.sessionStorage.length,
        await globalThis.indexedDB.databases(),
        await globalThis.caches.keys(),
      ]),
      [0, 0, [], []],
    );
    assert.deepEqual(await context.cookies(), []);
  };
  const qualify = async (path = demo, decision = "ELIGIBLE") => {
    await page.goto(origin + path);
    await field("zip:enabled").waitFor();
    const before = posts.length;
    if (decision === "OFFICE_REVIEW")
      await field("service").selectOption({ label: "Seasonal tune-up" });
    await field("zip").fill("44113");
    await press("checkZip");
    await field("addressId").selectOption("cedar-home");
    await field("propertyType").selectOption("RESIDENTIAL");
    await field("system").selectOption(
      decision === "SERVICE_UNSUPPORTED" ? "OTHER" : "HEATING",
    );
    await field("urgency").selectOption("STANDARD");
    await press("check");
    await field('result[data-decision="' + decision + '"]').waitFor();
    assert.deepEqual(
      posts.slice(before).map((post) => post.pathname),
      ["/api" + path + "/zip", "/api" + path + "/check"],
    );
    assert.equal(
      await field("checkOpenings").isVisible(),
      decision === "ELIGIBLE",
    );
    await noTimes();
    await fits();
  };
  const check = async (status = 200) => {
    await field("checkOpenings:enabled").waitFor();
    const prior = posts.findLast((post) => post.pathname.endsWith("/check"));
    const pathname = prior.pathname.replace(/\/check$/, "/openings");
    const before = posts.length;
    const [response] = await Promise.all([
      page.waitForResponse(origin + pathname),
      press("checkOpenings"),
    ]);
    assert.equal(response.status(), status);
    assert.deepEqual(posts.slice(before), [{ pathname, body: prior.body }]);
    if (!malformed)
      assert.equal(response.headers()["cache-control"], "no-store");
    if (status !== 200 || malformed) {
      await field("reload").waitFor();
      assert(await field("error").isVisible());
      assert(await field("availability").isHidden());
      await noTimes();
    }
    await fits();
  };
  const summary = async (end = "30") => {
    await field("openingSummary").waitFor();
    assert(await field("outcome:focus").isVisible());
    assert.match(
      await field("openingDate").innerText(),
      /Tuesday, January 5, 2027/i,
    );
    const text = await field("availability").innerText();
    assert.match(text, /Eastern time/i);
    assert.match(text, /no time is reserved/i);
    assert.equal(await opening.count(), 1);
    assert.match(await opening.innerText(), /9:30\s*AM/i);
    assert.match(
      await opening.innerText(),
      new RegExp("10:" + end + "\\s*AM", "i"),
    );
    assert.deepEqual(
      await opening
        .locator("time")
        .evaluateAll((items) => items.map((item) => item.dateTime)),
      ["2027-01-05T14:30:00.000Z", "2027-01-05T15:" + end + ":00.000Z"],
    );
    assert.equal(await opening.locator("button,a,input").count(), 0);
    await noStorage();
    await fits();
  };
  try {
    const saved = store.list(CEDAR, company);
    const initial = structuredClone(schedule);
    await qualify();
    await check();
    await summary();
    if (output) {
      await page.mouse.move(1, 1);
      await page.screenshot({
        fullPage: true,
        animations: "disabled",
        path: join(output, "openings-" + width + ".png"),
      });
    }
    assert.deepEqual(schedule, initial);
    // Occupy only the travel tail. Rechecking must retire the displayed time.
    schedule.calendarBusy.push({
      start: "2027-01-05T15:45:00.000Z",
      end: "2027-01-05T16:00:00.000Z",
    });
    // Hold only this request until the pending state has been checked.
    inspectPending = async () => {
      await noTimes();
      assert(await field("waiting").isVisible());
      for (const control of ["checkOpenings", "edit", "change"])
        assert(
          await field(control).isDisabled(),
          control + " enabled while checking",
        );
    };
    await check();
    assert.equal(inspectPending, undefined);
    await field("outcome")
      .filter({ hasText: /no sample openings/i })
      .waitFor();
    await noTimes();
    assert(await field("checkOpenings").isEnabled());
    schedule = sampleSchedule();
    await check();
    await summary();
    await press("edit");
    await field("addressId").waitFor();
    await noTimes();
    assert(await field("checkOpenings").isHidden());
    await press("check");
    await check();
    await summary();
    await page.reload();
    await field("zip:enabled").waitFor();
    await noTimes();
    assert(await field("checkOpenings").isHidden());
    await qualify(demo, "OFFICE_REVIEW");
    await qualify(demo, "SERVICE_UNSUPPORTED");
    assert.deepEqual(store.list(CEDAR, company), saved);
    assert.deepEqual(schedule, initial);
    await noStorage();
    console.log(
      width +
        "px passed. Only Tuesday 9:30 to 10:30 Eastern appeared. Travel conflict, recheck, edits, reload and unsupported visits verified.",
    );
    if (mobile) return;

    // A longer shift on a daylight-saving date exposes a second opening.
    // The browser stays in Pacific time and the crew stays in Eastern time.
    schedule = {
      ...sampleSchedule(),
      date: "2027-03-16",
      now: "2027-03-16T11:30:00.000Z",
      workEnd: "13:30",
      calendarBusy: [],
      officeWork: [],
      requests: [],
      protectedTime: [
        { start: "2027-03-16T15:00:00.000Z", end: "2027-03-16T16:00:00.000Z" },
      ],
    };
    await qualify();
    await check();
    await opening.nth(1).waitFor();
    assert.match(
      await field("openingDate").innerText(),
      /Tuesday, March 16, 2027/i,
    );
    assert.equal(await opening.count(), 2);
    assert.match(await opening.first().innerText(), /9:30\s*AM.*10:30\s*AM/is);
    assert.match(await opening.last().innerText(), /12:00\s*PM.*1:00\s*PM/is);
    assert.deepEqual(
      await opening
        .locator("time")
        .evaluateAll((items) => items.map((item) => item.dateTime)),
      [
        "2027-03-16T13:30:00.000Z",
        "2027-03-16T14:30:00.000Z",
        "2027-03-16T16:00:00.000Z",
        "2027-03-16T17:00:00.000Z",
      ],
    );
    await fits();
    schedule = sampleSchedule();

    await qualify();
    await check();
    await summary();
    schedule.calendarBusy = null;
    await check(503);
    schedule = sampleSchedule();
    await qualify();
    await check();
    await summary();
    malformed = true;
    await check();
    malformed = false;
    approveDuration(60);
    await qualify(privatePage);
    await check();
    await summary();
    approveDuration(45);
    const revised = store.list(CEDAR, company);
    await check(409);
    assert.match(await field("error").innerText(), /changed/i);
    await press("reload");
    await field("time").filter({ hasText: "45 min" }).waitFor();
    await qualify(privatePage);
    await check();
    await summary("15");
    assert.deepEqual(store.list(CEDAR, company), revised);
    assert.deepEqual(schedule, initial);
    console.log(
      "Two windows on a daylight-saving date matched Eastern time. Missing calendar data, malformed reply and superseded approval cleared prior times. The new 45-minute visit ends at 10:15 Eastern.",
    );
  } finally {
    await context.close();
    assert.deepEqual(errors, []);
  }
}

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH,
  });
  for (const [width, height] of [
    [390, 844],
    [320, 720],
    [1440, 900],
  ])
    await exercise(browser, width, height);
} finally {
  await browser?.close();
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
  store.close();
}
