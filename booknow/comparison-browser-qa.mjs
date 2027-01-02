// Use the same browser and setup database for two different trusted offices.
// Every viewport gets two new loopback hosts and disposable sample records.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { comparisonPreview } from "./comparison-preview.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const service = "Heating & cooling diagnostic";
const cedar = {
  company: "cedar-air",
  name: "Cedar & Air",
  color: "#176650",
  zip: "44113",
  rule: "A",
  fee: 99,
  minutes: 60,
  zone: "America/New_York",
  interval: "9:30 AM – 10:30 AM Eastern",
  start: "2027-01-12T14:30:00.000Z",
  calendarId: "cedar-main",
  calendarName: "Cedar service visits",
  foreign: /Maple|Robin Vale|\b60601\b|\$125\b|Central|Chicago/i,
};
const maple = {
  company: "maple-air",
  name: "Maple Air",
  color: "#92420e",
  zip: "60601",
  rule: "C",
  fee: 125,
  minutes: 90,
  zone: "America/Chicago",
  interval: "9:30 AM – 11:00 AM Central",
  start: "2027-01-21T15:30:00.000Z",
  calendarId: "maple-overflow",
  calendarName: "Maple overflow",
  foreign: /Cedar|Casey Reed|\b44113\b|\$99\b|Eastern|New_York/i,
};
const companies = [cedar, maple];
const path = (office, view) =>
  view === "settings"
    ? "/calendar-demo/" + office.company
    : "/company-demo/" + office.company + "/" + view;
const field = (page, id) => page.locator("#" + id);
const read = (page, id) => field(page, id).innerText();

// Resolve the approval and active calendar through the same stored tenant.
function checkSettings(dir, office, binding) {
  const db = new DatabaseSync(join(dir, "setup.sqlite"), { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT r.terms, b.company, b.version, b.calendarId, b.connected
      FROM setup_companies c JOIN setup_revisions r ON r.tenant_id=c.tenant_id
      JOIN calendar_bindings b ON b.tenantId=c.tenant_id
      WHERE c.slug=? AND r.approved=1 AND b.active=1
      ORDER BY r.revision DESC LIMIT 1`,
      )
      .get(office.company);
    const terms = JSON.parse(rows.terms);
    assert.equal(terms.serviceName, service);
    assert.equal(terms.rule, office.rule);
    assert.equal(terms.businessName, office.name);
    assert.equal(terms.color, office.color);
    assert.equal(terms.zip, office.zip);
    assert.equal(terms.durationMinutes, office.minutes);
    assert.equal(terms.feeCents, office.fee * 100);
    assert.equal(terms.timeZone, office.zone);
    assert.equal(rows.company, office.company);
    assert.equal(rows.version, binding.version);
    assert.equal(rows.calendarId, office.calendarId);
    assert.equal(rows.connected, Number(binding.connected));
  } finally {
    db.close();
  }
}

// Independently verify the actual records and their source.
function checkLedger(dir, office, review, binding) {
  const db = new DatabaseSync(
    join(dir, office.company + ".sqlite." + office.rule.toLowerCase()),
    { readOnly: true },
  );
  try {
    const journey = db.prepare("SELECT * FROM journey").get();
    assert.equal(journey.serviceId, "primary");
    assert.equal(journey.requestId, review.requestId);
    assert.equal(journey.reference, review.reference);
    assert.equal(journey.state, review.state);
    const snapshot = JSON.parse(journey.snapshot);
    assert.equal(snapshot.rule, office.rule);
    assert.equal(snapshot.color, office.color);
    assert.deepEqual(snapshot.visit, review.visit);
    for (const table of [
      "bookings",
      "jobs",
      "calendar_events",
      "calendar_destination",
    ]) {
      const rows = db.prepare("SELECT * FROM " + table).all();
      assert.equal(rows.length, review.reference ? 1 : 0, table);
      if (!rows.length) continue;
      const [record] = rows;
      if (table === "calendar_destination") {
        const prefix = office.company.split("-")[0];
        assert.deepEqual(
          { ...record },
          {
            eventId: journey.eventId,
            company: office.company,
            crew: "crew-1",
            connectionId: prefix + "-connection",
            ownerId: prefix + "-calendar-owner",
            calendarId: office.calendarId,
            version: binding.version,
            name: office.calendarName,
          },
        );
      } else {
        for (const [key, value] of Object.entries(review.visit))
          assert.equal(record[key], value, key);
        assert.equal(record.reference, review.reference);
        assert.equal(record.jobId, journey.jobId);
        assert.equal(record.state, review.state);
        if (table !== "jobs") assert.equal(record.eventId, journey.eventId);
      }
    }
    if (review.reference)
      assert.equal(review.records.event.eventId, journey.eventId);
  } finally {
    db.close();
  }
}

async function exercise(browser, width, height) {
  const mobile = width < 600;
  const dir = await mkdtemp(join(tmpdir(), "booknow-companies-"));
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(6000);
  const hosts = new Map();
  const errors = [];
  async function start() {
    for (const company of companies) {
      const server = comparisonPreview(dir, company.company);
      hosts.set(company, server);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
    }
  }
  async function stop() {
    for (const server of hosts.values()) {
      if (!server.listening) continue;
      const done = once(server, "close");
      server.close();
      server.closeAllConnections();
      await done;
    }
    hosts.clear();
  }
  const origin = (office) =>
    "http://127.0.0.1:" + hosts.get(office).address().port;
  async function restart() {
    for (const page of context.pages()) await page.close();
    await stop();
    await start();
  }
  try {
    await start();
    await context.route("**/*", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const office = companies.find(
        (company) => origin(company) === url.origin,
      );
      if (
        office &&
        !url.search &&
        !office.foreign.test(url.pathname) &&
        (request.method() === "GET" ||
          (request.method() === "POST" &&
            ["settings", "office", "homeowner"].some(
              (view) => url.pathname === "/api" + path(office, view),
            )))
      )
        return route.continue();
      errors.push("Unexpected request " + url.pathname);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (page) =>
      page.on("pageerror", (err) => errors.push(err.message)),
    );
    context.on("requestfailed", (req) => errors.push(req.url()));

    async function focus(page, selector) {
      for (let i = 0; i < 24; i++) {
        if (await page.locator(selector + ":focus").count()) return;
        await page.keyboard.press("Tab");
      }
      assert.fail("Keyboard cannot reach " + selector);
    }
    async function press(page, id) {
      const control = field(page, id);
      await control.waitFor();
      assert(await control.isEnabled(), id);
      if (mobile) return control.tap();
      await focus(page, "#" + id);
      await page.keyboard.press(id === "accepted" ? "Space" : "Enter");
    }

    async function screen(page, office, view, state, response) {
      const where = path(office, view);
      assert.equal(page.url(), origin(office) + where);
      assert.equal(response.url(), origin(office) + "/api" + where);
      assert.equal(response.status(), 200, where);
      assert.equal(response.headers()["cache-control"], "no-store");
      const data = await response.json();
      await page.locator('main[aria-busy="false"]').waitFor();
      const text = await page.locator("body").innerText();
      assert.equal(
        await field(page, "main").getAttribute("data-state"),
        state,
        text,
      );
      assert.equal(await read(page, "brand"), office.name);
      assert((await page.title()).includes(office.name));
      assert.doesNotMatch(text, office.foreign);
      assert.doesNotMatch(JSON.stringify(data), office.foreign);
      assert.deepEqual(
        await page
          .locator("html, main, h1, h2, p, nav, button, label, a, li")
          .evaluateAll((nodes) =>
            nodes
              .filter(
                (node) =>
                  node.clientWidth && node.scrollWidth > node.clientWidth + 1,
              )
              .map((node) => node.id || node.tagName),
          ),
        [],
        width + "px overflow",
      );
      assert.deepEqual(errors, []);
      if (view === "settings") {
        checkSettings(dir, office, data);
        assert.equal(typeof data.paused, "boolean");
        assert.equal(
          await read(page, "officeToggle"),
          data.connected
            ? data.paused
              ? "Resume online booking"
              : "Pause online booking"
            : data.paused
              ? "Clear office pause"
              : "Keep paused after setup",
        );
        assert.equal(data.company, office.company);
        assert.equal(data.connected, state === "SAVED");
        assert.equal(data.calendarId, office.calendarId);
        assert.equal(await read(page, "current"), office.calendarName);
        for (const target of ["office", "homeowner"])
          assert.equal(
            await field(page, target).getAttribute("href"),
            path(office, target),
          );
        return data;
      }
      assert.equal(data.state, state);
      assert.equal(data.rule, office.rule);
      assert.equal(data.visit.company, office.company);
      assert.equal(data.visit.serviceName, service);
      assert.equal(data.visit.businessName, office.name);
      assert.equal(data.visit.feeCents, office.fee * 100);
      assert.equal(data.visit.start, office.start);
      assert.equal(data.visit.timeZone, office.zone);
      assert.equal(
        Date.parse(data.visit.end) - Date.parse(data.visit.start),
        office.minutes * 60000,
      );
      assert.equal(data.color, office.color);
      assert.equal(
        await page
          .locator("html")
          .evaluate((el) => el.style.getPropertyValue("--brand").trim()),
        office.color,
      );
      assert((await read(page, "location")).includes(office.zip));
      assert.equal(await read(page, "service"), service);
      if (state === "READY")
        assert.match(
          await read(page, "method"),
          office === cedar
            ? /book after phone verification/i
            : /office approval required/i,
        );
      assert.equal(await read(page, "fee"), "$" + office.fee);
      assert(
        (await read(page, "duration")).includes(office.minutes + " minutes"),
      );
      for (const id of ["pauseControl", "setup", "a", "c"])
        assert(await field(page, id).isHidden(), id);
      const timed =
        Boolean(data.reference) ||
        (data.available && (office.rule === "A" || state === "APPROVED"));
      assert.equal(await field(page, "schedule").isVisible(), timed);
      if (timed) {
        assert.equal(await read(page, "time"), office.interval);
        assert.equal(
          await read(page, "date"),
          office === maple
            ? "Thursday, January 21, 2027"
            : "Tuesday, January 12, 2027",
        );
      }
      if (view === "homeowner") {
        assert(await field(page, "calendarSetup").isHidden());
        assert.doesNotMatch(
          text,
          /Casey Reed|Robin Vale|Cedar service visits|Maple overflow/i,
        );
        assert.doesNotMatch(
          JSON.stringify(data),
          /ownerId|calendarName|calendarId|connectionId|records|jobId|eventId/,
        );
      } else {
        assert.equal(
          await field(page, "calendarSetup").getAttribute("href"),
          path(office, "settings"),
        );
        if (data.reference) {
          assert.equal(await read(page, "calendarName"), office.calendarName);
          assert.deepEqual(
            await page.locator("#records li strong").allInnerTexts(),
            Array(3).fill(data.reference),
          );
          assert.deepEqual(
            await page.locator("#records li p").allInnerTexts(),
            Array(3).fill(office.interval + " · $" + office.fee),
          );
          for (const record of Object.values(data.records)) {
            assert.equal(record.company, office.company);
            assert.equal(record.reference, data.reference);
            assert.equal(record.state, state);
          }
        } else assert.equal(data.records, null);
      }
      if (!data.requestId && !data.reference) {
        assert.equal(data.notice, null);
        assert(await field(page, "notice").isHidden());
      } else {
        assert(await field(page, "notice").isVisible());
        assert.equal(await read(page, "notice"), data.notice);
        assert.match(await read(page, "noticePreview"), /not sent/i);
        if (state === "BOOKED") {
          assert(data.notice.includes("$" + office.fee));
          assert(
            data.notice.includes(office === cedar ? "Eastern" : "Central"),
          );
        } else if (state === "CANCELLED")
          assert.match(data.notice, /canceled/i);
        else assert.match(data.notice, /no time is reserved/i);
        for (const term of [
          office.name,
          service,
          data.reference ?? data.requestId,
        ])
          assert(data.notice.includes(term), term);
      }
      return data;
    }

    async function open(office, view, state) {
      const page = await context.newPage();
      const data = await act(page, office, view, state, () =>
        page.goto(origin(office) + path(office, view)),
      );
      return { page, data };
    }
    async function act(page, office, view, state, input) {
      const [response] = await Promise.all([
        page.waitForResponse(origin(office) + "/api" + path(office, view)),
        typeof input === "string" ? press(page, input) : input(),
      ]);
      return screen(page, office, view, state, response);
    }
    async function confirm(page, office) {
      assert(!(await field(page, "accepted").isChecked()));
      assert(await field(page, "confirm").isDisabled());
      await press(page, "accepted");
      return act(page, office, "homeowner", "BOOKED", "confirm");
    }

    async function denied(office, other, booking, binding) {
      const base = origin(office);
      for (const view of ["office", "homeowner", "settings"]) {
        const foreign = path(other, view);
        const payload =
          view === "settings"
            ? { action: "disconnect", version: binding.version }
            : view === "homeowner"
              ? {
                  action: "cancel",
                  reference: booking.reference,
                  version: booking.version,
                }
              : {
                  action: "approve",
                  requestId: booking.requestId,
                  version: booking.version,
                };
        for (const [route, data] of [
          [foreign],
          ["/api" + foreign],
          ["/api" + foreign, payload],
        ]) {
          const response = await context.request.fetch(base + route, {
            method: data ? "POST" : "GET",
            headers: { origin: base },
            data,
          });
          assert.equal(response.status(), 404, office.company + " " + route);
          assert.deepEqual(await response.json(), { code: "NOT_FOUND" });
        }
      }
    }

    const a = await open(cedar, "homeowner", "READY");
    const c = await open(maple, "homeowner", "READY");
    assert.equal(a.data.visit.serviceName, c.data.visit.serviceName);
    assert.notEqual(a.data.version, c.data.version);
    for (const [page, company] of [
      [a.page, cedar],
      [c.page, maple],
    ]) {
      await field(page, "code").fill("246810");
      await act(page, company, "homeowner", "VERIFIED", "verify");
    }
    assert(await field(a.page, "request").isHidden());
    assert(await field(a.page, "review").isVisible());
    assert(await field(c.page, "review").isHidden());
    const requested = await act(
      c.page,
      maple,
      "homeowner",
      "REQUESTED",
      "request",
    );
    assert.match(requested.requestId, /^RQ-[A-F0-9]{8}$/);
    assert.equal(requested.reference, null);
    checkLedger(dir, maple, requested);
    // Hold Maple's destination offline while Cedar completes a booking.
    const left = await open(cedar, "settings", "SAVED");
    const right = await open(maple, "settings", "SAVED");
    const paused = await act(
      right.page,
      maple,
      "settings",
      "SAVED",
      "officeToggle",
    );
    assert(paused.paused);
    const disconnected = await act(
      right.page,
      maple,
      "settings",
      "DISCONNECTED",
      "disconnect",
    );
    const pending = await act(c.page, maple, "office", "REQUESTED", "switch");
    assert.equal(pending.notice, requested.notice);
    const approved = await act(c.page, maple, "office", "APPROVED", "approve");
    assert.equal(approved.requestId, requested.requestId);
    assert.equal(approved.bookingSuspended, true);
    assert.equal(approved.paused, true);
    assert.equal(approved.available, false);
    assert.notEqual(approved.notice, pending.notice);
    assert.equal(approved.reference, null);
    checkLedger(dir, maple, approved);
    const first = await confirm(a.page, cedar);
    assert.equal(first.paused, false);
    assert.equal(first.bookingSuspended, false);
    assert.match(first.reference, /^BN-[A-F0-9]{8}$/);
    assert.equal(first.requestId, null);
    const cedarOffice = await act(a.page, cedar, "office", "BOOKED", "switch");
    assert.equal(cedarOffice.notice, first.notice);
    checkLedger(dir, cedar, cedarOffice, left.data);

    await restart();
    const offline = await open(maple, "settings", "DISCONNECTED");
    assert.deepEqual(offline.data, disconnected);
    assert.deepEqual((await open(maple, "office", "APPROVED")).data, approved);
    assert.deepEqual((await open(cedar, "office", "BOOKED")).data, cedarOffice);
    const selector = 'input[name="calendarId"]';
    const overflow = offline.page.locator(
      selector + '[value="maple-overflow"]',
    );
    if (mobile) await overflow.tap();
    else {
      await focus(offline.page, selector);
      await offline.page.keyboard.press("ArrowDown");
    }
    assert(await overflow.isChecked());
    const connected = await act(
      offline.page,
      maple,
      "settings",
      "SAVED",
      "save",
    );
    assert.notEqual(connected.version, right.data.version);
    assert(connected.paused);
    const held = await open(maple, "homeowner", "APPROVED");
    assert.equal(held.data.available, false);
    assert.equal(held.data.bookingSuspended, false);
    const recovered = await act(
      offline.page,
      maple,
      "settings",
      "SAVED",
      "officeToggle",
    );
    assert.equal(recovered.paused, false);
    const ready = await act(
      offline.page,
      maple,
      "homeowner",
      "APPROVED",
      "homeowner",
    );
    assert.equal(ready.requestId, requested.requestId);
    assert.equal(ready.available, true);
    const second = await confirm(offline.page, maple);
    assert.equal(second.requestId, requested.requestId);
    assert.match(second.reference, /^BN-[A-F0-9]{8}$/);
    assert.notEqual(second.reference, first.reference);
    const mapleOffice = await act(
      offline.page,
      maple,
      "office",
      "BOOKED",
      "switch",
    );
    assert.equal(mapleOffice.notice, second.notice);
    checkLedger(dir, maple, mapleOffice, recovered);
    for (const id of ["jobId", "eventId"])
      assert.notEqual(
        mapleOffice.records.event[id],
        cedarOffice.records.event[id],
      );

    // Another host cannot even read the other office, let alone cancel its
    // completed visit or alter its connection with an otherwise valid version.
    await denied(cedar, maple, second, recovered);
    await denied(maple, cedar, first, left.data);
    await restart();
    for (const [office, record, binding] of [
      [cedar, cedarOffice, left.data],
      [maple, mapleOffice, recovered],
    ]) {
      const saved = await open(office, "office", "BOOKED");
      assert.deepEqual(saved.data, record);
      checkLedger(dir, office, saved.data, binding);
      assert.deepEqual(
        await act(saved.page, office, "settings", "SAVED", "calendarSetup"),
        binding,
      );
      assert.deepEqual(
        await act(saved.page, office, "office", "BOOKED", "office"),
        record,
      );
    }

    const home = await open(cedar, "homeowner", "BOOKED");
    assert.deepEqual(home.data, first);
    // A mismatched notice must be rejected before it appears on screen.
    const url = origin(cedar) + "/api" + path(cedar, "homeowner");
    await home.page.route(
      url,
      (route) => route.fulfill({ json: { ...first, notice: second.notice } }),
      { times: 1 },
    );
    await press(home.page, "refresh");
    await home.page.locator('#main[data-state="ERROR"]').waitFor();
    assert(await field(home.page, "noticePreview").isHidden());
    assert.doesNotMatch(
      await home.page.locator("body").innerText(),
      cedar.foreign,
    );
    assert.deepEqual(
      await act(home.page, cedar, "homeowner", "BOOKED", "refresh"),
      first,
    );
    await press(home.page, "cancel");
    const cancelled = await act(
      home.page,
      cedar,
      "homeowner",
      "CANCELLED",
      "confirmCancel",
    );
    assert.equal(cancelled.reference, first.reference);
    assert.notEqual(cancelled.notice, first.notice);
    const closed = await act(home.page, cedar, "office", "CANCELLED", "switch");
    assert.equal(closed.notice, cancelled.notice);
    checkLedger(dir, cedar, closed, left.data);
    const unchanged = await open(maple, "office", "BOOKED");
    assert.deepEqual(unchanged.data, mapleOffice);
    assert.deepEqual((await open(maple, "homeowner", "BOOKED")).data, second);
    checkLedger(dir, maple, unchanged.data, recovered);
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (mobile ? "touch" : "keyboard") +
        " passed. Same service, different rules, notices, independent receipts, two restarts and foreign reads and edits refused.",
    );
  } finally {
    await context.close();
    await stop();
    await rm(dir, { recursive: true, force: true });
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
