// One launcher and one shared setup per viewport. Open both companies from
// the review page, then compare the browser with the two saved visit ledgers.
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { openFullJourney } from "./full-journey-preview.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
let shots;
if (process.env.BOOKNOW_FULL_SHOTS === "1") {
  const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  shots = await mkdtemp(join(scratch, "full-qa-"));
  console.log(shots);
}
const field = (page, id) => page.locator("#" + id);
const read = (page, id) => field(page, id).innerText();

function verifyLedgers(dir, requestId, booking, day, canceled = false) {
  const maple = new DatabaseSync(join(dir, "maple-air.sqlite.c"), {
    readOnly: true,
  });
  try {
    const saved = maple.prepare("SELECT * FROM journey").get();
    assert.equal(saved.requestId, requestId);
    assert.equal(saved.state, "APPROVED");
    assert.equal(saved.reference, null);
    for (const table of [
      "bookings",
      "jobs",
      "calendar_events",
      "calendar_destination",
    ])
      assert.equal(
        maple.prepare("SELECT COUNT(*) AS n FROM " + table).get().n,
        0,
        table,
      );
  } finally {
    maple.close();
  }
  const cedar = new DatabaseSync(join(dir, "cedar-air.sqlite.a"), {
    readOnly: true,
  });
  try {
    const { reference, jobId, eventId } = booking;
    const start = "2027-01-" + day + "T14:30:00.000Z";
    const state = canceled ? "CANCELLED" : "BOOKED";
    for (const table of ["bookings", "jobs", "calendar_events"]) {
      const rows = cedar.prepare("SELECT * FROM " + table).all();
      assert.equal(rows.length, 1, table);
      const [row] = rows;
      for (const [key, value] of Object.entries({
        company: "cedar-air",
        start,
        state,
        reference,
        jobId,
        feeCents: 9900,
      }))
        assert.equal(row[key], value, table + "." + key);
      if (table !== "jobs") assert.equal(row.eventId, eventId);
    }
    const external = cedar.prepare("SELECT * FROM external_events").all();
    assert.equal(external.length, 1);
    assert.equal(external[0].eventId, eventId);
    assert.equal(external[0].calendarId, "cedar-main");
    assert.equal(external[0].deleted, Number(canceled));
    assert.equal(external[0].start, canceled ? null : start);
    const reminders = cedar
      .prepare("SELECT due FROM visit_reminders WHERE state='SCHEDULED'")
      .all();
    assert.deepEqual(
      reminders.map((r) => r.due),
      canceled ? [] : ["2027-01-" + (day - 1) + "T14:30:00.000Z"],
    );
  } finally {
    cedar.close();
  }
}

async function exercise(browser, width, height) {
  const touch = width < 600;
  const run = await openFullJourney();
  const { cedar, maple, review, dir } = run;
  const landing = new URL(review).origin;
  const errors = [],
    writes = [];
  let context;
  try {
    context = await browser.newContext({
      viewport: { width, height },
      isMobile: touch,
      hasTouch: touch,
      timezoneId: "America/Los_Angeles",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    context.setDefaultTimeout(6000);
    const sites = new Map([
      [landing, "review"],
      [cedar, "cedar"],
      [maple, "maple"],
    ]);
    assert.equal(sites.size, 3);
    await context.route("**/*", (route) => {
      const request = route.request();
      const { origin, pathname, search } = new URL(request.url());
      const site = sites.get(origin);
      if (site && !search) {
        if (request.method() === "GET") return route.continue();
        if (
          site !== "review" &&
          request.method() === "POST" &&
          pathname.startsWith("/api/")
        ) {
          writes.push(site + " " + request.postDataJSON().action);
          return route.continue();
        }
      }
      errors.push(request.url());
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected socket");
      return socket.close();
    });
    context.on("page", (page) =>
      page.on("pageerror", (e) => errors.push(e.message)),
    );
    context.on("requestfailed", (req) => errors.push(req.url()));
    context.on("response", (res) => {
      if (!res.ok() || res.headers()["cache-control"] !== "no-store")
        errors.push(res.url());
    });

    const guide = await context.newPage();
    await guide.goto(review);
    async function layout(page) {
      assert.deepEqual(
        await page
          .locator("html,main,section,h1,h2,h3,form,p,button,li,dd,nav,a,label")
          .evaluateAll((els) =>
            els
              .filter(
                (el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1,
              )
              .map((el) => el.id || el.tagName),
          ),
        [],
        width + "px overflow " + page.url(),
      );
      assert.deepEqual(errors, []);
    }
    async function capture(page, name) {
      if (shots && [1440, 390].includes(width))
        await page.screenshot({
          path: join(shots, "t28-" + name + "-" + width + ".png"),
          fullPage: true,
          animations: "disabled",
        });
    }
    async function focus(page, id) {
      for (let n = 0; n < 24; n++) {
        if (await page.locator("#" + id + ":focus").count()) return;
        await page.keyboard.press("Tab");
      }
      assert.fail("Unreachable by keyboard " + id);
    }
    async function press(page, id) {
      const control = field(page, id);
      await control.waitFor();
      assert(await control.isEnabled(), id);
      if (touch) return control.tap();
      await focus(page, id);
      if (!["code", "moveCode"].includes(id))
        await page.keyboard.press(
          ["accepted", "moveAccepted"].includes(id) ? "Space" : "Enter",
        );
    }
    async function code(page, id = "code") {
      await press(page, id);
      await page.keyboard.type("246810");
    }
    async function check(page, state, data) {
      await page.locator('main[aria-busy="false"]').waitFor();
      assert.equal(
        await field(page, "main").getAttribute("data-state"),
        state,
        await page.locator("body").innerText(),
      );
      const { origin, pathname } = new URL(page.url());
      const isCedar = origin === cedar;
      const other = isCedar
        ? /Maple|Robin Vale|\b60601\b|\$125\b|Central|Chicago|RQ-[A-F0-9]{8}/i
        : /Cedar|Casey Reed|\b44113\b|\$99\b|Eastern|New_York|BN-[A-F0-9]{8}/i;
      assert.doesNotMatch(await page.locator("body").innerText(), other);
      assert.doesNotMatch(JSON.stringify(data), other);
      assert.equal(
        await read(page, "brand"),
        isCedar ? "Cedar & Air" : "Maple Air",
      );
      await layout(page);
      if (pathname.startsWith("/calendar-demo/")) {
        const prefix = sites.get(origin);
        assert.equal(data.company, prefix + "-air");
        assert.equal(data.owner, isCedar ? "Casey Reed" : "Robin Vale");
        assert.equal(
          data.connection,
          isCedar ? "Cedar office" : "Maple office",
        );
        assert.deepEqual(
          data.calendars.map((c) => c.id),
          [prefix + "-main", prefix + "-overflow"],
        );
        assert.equal(
          data.calendarId,
          isCedar ? "cedar-main" : "maple-overflow",
        );
        assert.equal(data.connected, state === "SAVED");
        assert.equal(data.paused, false);
        assert.equal(
          await read(page, "current"),
          isCedar ? "Cedar service visits" : "Maple overflow",
        );
        return;
      }
      assert.equal(data.state, state);
      assert.equal(data.visit.company, sites.get(origin) + "-air");
      assert.equal(data.visit.serviceName, "Heating & cooling diagnostic");
      assert.equal(data.rule, isCedar ? "A" : "C");
      assert.equal(data.visit.feeCents, isCedar ? 9900 : 12500);
      assert.equal(await read(page, "fee"), isCedar ? "$99" : "$125");
      assert.equal(
        await read(page, "location"),
        "Sample home · " + (isCedar ? "44113" : "60601"),
      );
      if (data.notice) assert.equal(await read(page, "notice"), data.notice);
      if (pathname.endsWith("/homeowner"))
        assert.doesNotMatch(
          JSON.stringify(data),
          /records|jobId|eventId|calendarName|ownerId|connectionId|calendarId/,
        );
      if (!isCedar) {
        assert.equal(data.reference, null);
        assert(!data.records && !data.move && !data.external);
        for (const id of [
          "records",
          "receipt",
          "reminder",
          "simulation",
          "changeTime",
          "cancel",
        ])
          assert(await field(page, id).isHidden(), id);
        if (data.requestId) assert.match(data.notice, /No time is reserved/);
      }
    }

    async function open(site, role, state) {
      const id = site + "-" + role;
      const route =
        role === "settings"
          ? "/calendar-demo/" + site + "-air"
          : "/company-demo/" + site + "-air/" + role;
      const origin = run[site];
      assert.equal(await field(guide, id).getAttribute("href"), origin + route);
      const [page, response] = await Promise.all([
        context.waitForEvent("page"),
        context.waitForEvent(
          "response",
          (res) => res.url() === origin + "/api" + route,
        ),
        press(guide, id),
      ]);
      await page.waitForURL(origin + route);
      const data = await response.json();
      await check(page, state, data);
      return { page, data };
    }
    async function act(page, id, state) {
      const { origin, pathname } = new URL(page.url());
      const [response] = await Promise.all([
        page.waitForResponse(origin + "/api" + pathname),
        press(page, id),
      ]);
      assert.equal(
        response.request().method(),
        id === "refresh" ? "GET" : "POST",
      );
      const data = await response.json();
      await check(page, state, data);
      return data;
    }
    await layout(guide);
    assert.equal(await guide.locator("a").count(), 6);
    await capture(guide, "review");
    const left = await open("cedar", "settings", "SAVED");
    const right = await open("maple", "settings", "SAVED");
    const offline = await act(right.page, "disconnect", "DISCONNECTED");
    assert.notEqual(offline.version, right.data.version);
    assert(await field(right.page, "save").isDisabled());
    assert.equal(await right.page.locator("input:checked").count(), 0);
    await capture(right.page, "disconnected");
    const request = await open("maple", "homeowner", "READY");
    assert(request.data.bookingSuspended);
    await code(request.page);
    await act(request.page, "verify", "VERIFIED");
    const sent = await act(request.page, "request", "REQUESTED");
    assert.match(sent.requestId, /^RQ-[A-F0-9]{8}$/);
    const inbox = await open("maple", "office", "REQUESTED");
    assert.equal(inbox.data.requestId, sent.requestId);
    const approved = await act(inbox.page, "approve", "APPROVED");
    assert.equal(approved.requestId, sent.requestId);
    assert.equal(approved.records, null);
    assert(approved.bookingSuspended && !approved.available);
    await capture(inbox.page, "approved");
    const waiting = await act(request.page, "refresh", "APPROVED");
    assert.equal(waiting.notice, approved.notice);
    assert.equal(await read(request.page, "status"), "Online booking paused");
    assert(await field(request.page, "schedule").isHidden());
    assert(await field(request.page, "confirm").isHidden());

    const home = await open("cedar", "homeowner", "READY");
    await code(home.page);
    await act(home.page, "verify", "VERIFIED");
    assert(await field(home.page, "request").isHidden());
    assert(await field(home.page, "confirm").isDisabled());
    await press(home.page, "accepted");
    const visit = await act(home.page, "confirm", "BOOKED");
    assert.match(visit.reference, /^BN-[A-F0-9]{8}$/);
    assert.equal(visit.requestId, null);
    const desk = await open("cedar", "office", "BOOKED");
    const original = desk.data.records.event;
    assert.equal(visit.reference, original.reference);
    assert.equal(desk.data.notice, visit.notice);
    assert.equal(await read(desk.page, "calendarName"), "Cedar service visits");
    verifyLedgers(dir, sent.requestId, original, 12);
    await capture(home.page, "booked");

    // The existing office tab must update both times without a manual reload.
    await press(home.page, "changeTime");
    assert.match(await read(home.page, "newTime"), /January 19, 2027/);
    assert(await field(home.page, "confirmMove").isDisabled());
    await code(home.page, "moveCode");
    await press(home.page, "moveAccepted");
    const moved = await act(home.page, "confirmMove", "BOOKED");
    assert.equal(moved.reference, original.reference);
    assert.equal(moved.move.alternative, null);
    assert.match(moved.notice, /Jan 19, 2027.*9:30 AM Eastern/);
    assert(await field(home.page, "changeTime").isHidden());
    await desk.page
      .locator("#status")
      .filter({ hasText: "New time confirmed" })
      .waitFor();
    await capture(home.page, "moved");
    async function records(state) {
      const current = await act(desk.page, "refresh", state);
      for (const item of Object.values(current.records)) {
        assert.equal(item.reference, original.reference);
        assert.equal(item.state, state);
        assert.equal(item.start, "2027-01-19T14:30:00.000Z");
      }
      assert.equal(current.records.event.eventId, original.eventId);
      assert.equal(current.records.job.jobId, original.jobId);
      assert.deepEqual(
        await desk.page.locator("#records li strong").allInnerTexts(),
        Array(3).fill(original.reference),
      );
      verifyLedgers(dir, sent.requestId, original, 19, state === "CANCELLED");
    }
    await records("BOOKED");
    await capture(desk.page, "moved-office");
    assert.deepEqual(await act(inbox.page, "refresh", "APPROVED"), approved);
    await press(home.page, "cancel");
    assert.match(
      await read(home.page, "question"),
      /January 19, 2027 at 9:30 AM Eastern/,
    );
    const closed = await act(home.page, "confirmCancel", "CANCELLED");
    assert.equal(closed.reference, original.reference);
    assert.equal(closed.move.reminder, null);
    assert.match(closed.notice, /No payment is due/);
    await desk.page.locator('#main[data-state="CANCELLED"]').waitFor();
    await records("CANCELLED");
    await capture(desk.page, "canceled");
    assert.deepEqual(await act(inbox.page, "refresh", "APPROVED"), approved);
    assert.deepEqual(await act(left.page, "refresh", "SAVED"), left.data);
    assert.deepEqual(await act(right.page, "refresh", "DISCONNECTED"), offline);
    if (touch) await field(right.page, "calendar-overflow").tap();
    else {
      await focus(right.page, "calendar-main");
      await right.page.keyboard.press("ArrowDown");
    }
    assert(await field(right.page, "calendar-overflow").isChecked());
    const online = await act(right.page, "save", "SAVED");
    assert.notEqual(online.version, offline.version);
    assert.equal(online.officeVersion, offline.officeVersion);
    const offer = await act(request.page, "refresh", "APPROVED");
    assert(offer.available && !offer.bookingSuspended);
    assert.equal(offer.requestId, sent.requestId);
    assert.equal(
      await read(request.page, "time"),
      "9:30 AM – 11:00 AM Central",
    );
    assert(await field(request.page, "confirm").isVisible());
    assert(await field(request.page, "confirm").isDisabled());
    assert(!(await field(request.page, "accepted").isChecked()));
    const unchanged = await act(inbox.page, "refresh", "APPROVED");
    assert.equal(unchanged.requestId, sent.requestId);
    assert.equal(unchanged.records, null);
    assert.equal(unchanged.calendarName, "Maple overflow");
    await capture(request.page, "offered");
    await capture(inbox.page, "reconnected");
    await records("CANCELLED");
    assert.deepEqual(writes, [
      "maple disconnect",
      "maple verify",
      "maple request",
      "maple approve",
      "cedar verify",
      "cedar confirm",
      "cedar move",
      "cedar cancel",
      "maple reconnect",
    ]);
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (touch ? "touch" : "keyboard") +
        " passed. One request stayed unscheduled through reconnection. One booking moved then canceled. Both offices and saved ledgers matched.",
    );
  } finally {
    await context?.close();
    await run.close();
  }
}
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH,
});
try {
  for (const [width, height] of [
    [1440, 900],
    [768, 1024],
    [390, 844],
    [320, 720],
  ])
    await exercise(browser, width, height);
} finally {
  await browser.close();
}
