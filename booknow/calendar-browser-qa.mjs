// Run a private calendar review with two office tabs. Never use a saved
// office, an external calendar or any state from the previous viewport.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { journeyPreview } from "./journey-preview.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const settings = "/calendar-demo/cedar-air";
const api = "/api" + settings;
const homeowner = "/journey-demo/cedar-air/a/homeowner";
const office = "/journey-demo/cedar-air/a/office";
const day = "/day-demo/cedar-air/office";
const field = (tab, id) => tab.locator("#" + id);
const radio = (tab, id) =>
  tab.locator('input[name="calendarId"][value="' + id + '"]');
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const main = { id: "cedar-main", name: "Cedar service visits" };
const overflow = { id: "cedar-overflow", name: "Cedar overflow" };

function checkBinding(dir, selection) {
  const db = new DatabaseSync(join(dir, "setup.sqlite"), { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT tenantId,company,crew,connectionId,ownerId,calendarId,version FROM calendar_bindings WHERE active=1",
      )
      .all();
    assert.deepEqual(
      rows.map((row) => ({ ...row })),
      [
        {
          tenantId: "11111111-1111-4111-8111-111111111111",
          company: "cedar-air",
          crew: "crew-1",
          connectionId: "cedar-connection",
          ownerId: "cedar-calendar-owner",
          calendarId: selection.calendarId,
          version: selection.version,
        },
      ],
    );
  } finally {
    db.close();
  }
}

// Compare the committed destination directly to the office choice that
// preceded confirmation, even after a later edit changes that choice.
function inspect(dir, selection, receipt) {
  const db = new DatabaseSync(join(dir, "visit.sqlite.a"), { readOnly: true });
  try {
    const rows = [
      "bookings",
      "jobs",
      "calendar_events",
      "calendar_destination",
    ].map((table) => {
      const found = db.prepare("SELECT * FROM " + table).all();
      assert.equal(found.length, receipt ? 1 : 0, table);
      return { ...found[0] };
    });
    if (!receipt) return;
    const [booking, job, event, destination] = rows;
    assert.equal(event.reference, receipt);
    assert.equal(job.reference, receipt);
    assert.equal(booking.reference, receipt);
    assert.equal(job.jobId, event.jobId);
    assert.equal(booking.eventId, event.eventId);
    assert.match(event.eventId, uuid);
    assert.deepEqual(destination, {
      eventId: event.eventId,
      company: "cedar-air",
      crew: "crew-1",
      connectionId: "cedar-connection",
      ownerId: "cedar-calendar-owner",
      calendarId: selection.calendarId,
      version: selection.version,
      name: overflow.name,
    });
    return event.eventId;
  } finally {
    db.close();
  }
}

async function exercise(browser, width, height) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(6000);
  const dir = await mkdtemp(join(tmpdir(), "booknow-calendar-"));
  let server;
  async function start(port) {
    server = journeyPreview(dir, { calendar: true }).listen(port, "127.0.0.1");
    await once(server, "listening");
  }
  async function stop() {
    if (!server?.listening) return;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  try {
    await start(0);
    const port = server.address().port;
    const origin = "http://127.0.0.1:" + port;
    const errors = [],
      writes = [];
    let loseReply = false;
    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname;
      if (url.origin === origin && !url.search) {
        if (req.method() === "GET") return route.continue();
        if (path === api && req.method() === "PUT") {
          writes.push(req.postDataJSON());
          if (!loseReply) return route.continue();
          loseReply = false;
          const response = await route.fetch({ maxRedirects: 0 });
          return route.fulfill({ response, body: "{" });
        }
        if (path === "/api" + homeowner && req.method() === "POST")
          return route.continue();
      }
      errors.push("Unexpected request " + path);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected websocket");
      return socket.close();
    });
    context.on("page", (tab) =>
      tab.on("pageerror", (err) => errors.push(err.message)),
    );
    context.on("requestfailed", (req) => errors.push(req.url()));
    context.on("response", (reply) => {
      if (!reply.url().startsWith(origin + "/api/")) return;
      if (reply.headers()["cache-control"] !== "no-store")
        errors.push("Cacheable private reply");
    });
    async function screen(tab, state) {
      await tab.locator('main[aria-busy="false"]').waitFor();
      assert.equal(
        await field(tab, "main").getAttribute("data-state"),
        state,
        await tab.locator("body").innerText(),
      );
      assert.deepEqual(
        await tab
          .locator("html, main, h1, p, button, label, a, fieldset")
          .evaluateAll((nodes) =>
            nodes
              .filter(
                (el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1,
              )
              .map((el) => el.id || el.tagName),
          ),
        [],
        width + "px overflow",
      );
      assert.deepEqual(errors, []);
    }
    async function focus(tab, selector) {
      for (let i = 0; i < 30; i++) {
        if (await tab.locator(selector + ":focus").count()) return;
        await tab.keyboard.press("Tab");
      }
      assert.fail("Unreachable by keyboard: " + selector);
    }
    async function press(tab, id) {
      const button = field(tab, id);
      await button.waitFor();
      assert(await button.isEnabled());
      if (mobile) return button.tap();
      await focus(tab, "#" + id);
      await tab.keyboard.press(id === "accepted" ? "Space" : "Enter");
    }
    async function choose(tab, choice) {
      if (mobile) await radio(tab, choice.id).tap();
      else {
        await focus(tab, 'input[name="calendarId"]');
        await tab.keyboard.press(
          (await radio(tab, choice.id).evaluate(
            (el) => el === el.ownerDocument.activeElement,
          ))
            ? "Space"
            : "ArrowDown",
        );
      }
      await screen(tab, "DIRTY");
      assert(await radio(tab, choice.id).isChecked());
      assert(await field(tab, "save").isEnabled());
      assert(await field(tab, "homeowner").isHidden());
    }
    async function submit(tab, id, state, status = 200) {
      const url = origin + "/api" + new URL(tab.url()).pathname;
      const [reply] = await Promise.all([
        tab.waitForResponse(url),
        press(tab, id),
      ]);
      assert.equal(reply.status(), status);
      await screen(tab, state);
      return reply;
    }
    async function summary(tab, choice) {
      await screen(tab, choice ? "SAVED" : "EMPTY");
      assert.equal(await tab.title(), "Crew calendar | Cedar & Air");
      assert.equal(await tab.locator("h1").innerText(), "Crew calendar");
      for (const [id, label] of Object.entries({
        brand: "Cedar & Air",
        crew: "Crew 1",
        owner: "Casey Reed",
        connection: "Cedar office",
      }))
        assert.equal(await field(tab, id).innerText(), label);
      assert.doesNotMatch(
        await tab.locator("body").innerText(),
        /maple|Robin Vale/i,
      );
      assert.equal(await tab.getByRole("radio").count(), 2);
      for (const { id, name } of [main, overflow]) {
        assert(await tab.getByRole("radio", { name }).isVisible());
        assert.equal(await radio(tab, id).isChecked(), choice?.id === id);
      }
      assert(await field(tab, "save").isDisabled());
      assert.equal(
        await field(tab, "current").innerText(),
        choice?.name ?? "No calendar selected",
      );
      for (const [id, path] of [
        ["homeowner", homeowner],
        ["office", office],
      ]) {
        assert.equal(await field(tab, id).isVisible(), Boolean(choice));
        if (choice)
          assert.equal(await field(tab, id).getAttribute("href"), path);
      }
    }
    async function open() {
      const tab = await context.newPage();
      const [reply] = await Promise.all([
        tab.waitForResponse(origin + api),
        tab.goto(origin + settings),
      ]);
      await summary(tab);
      const initial = await reply.json();
      assert.match(initial.version, uuid);
      assert.equal(initial.calendarId, null);
      assert.deepEqual(initial.calendars, [main, overflow]);
      return { tab, initial };
    }
    const { tab, initial } = await open();
    const other = await open();
    assert.deepEqual(other.initial, initial);
    const older = other.tab;
    // Even a well-formed reply for a different office must never be shown.
    // This stub contains only fictional data and cannot change the store.
    await older.route(
      origin + api,
      (route) =>
        route.fulfill({
          status: 200,
          headers: { "Cache-Control": "no-store" },
          json: {
            ...initial,
            company: "maple-air",
            businessName: "Maple Air",
            connection: "Maple office",
            owner: "Robin Vale",
            calendars: [
              { id: "maple-main", name: "Maple service visits" },
              { id: "maple-overflow", name: "Maple overflow" },
            ],
            calendarId: "maple-main",
          },
        }),
      { times: 1 },
    );
    await submit(older, "refresh", "ERROR");
    assert.doesNotMatch(
      await older.locator("body").innerText(),
      /maple|Robin Vale/i,
    );
    assert(await field(older, "save").isHidden());
    await submit(older, "refresh", "EMPTY");
    await summary(older);
    // The crew id already exists in the approved offer. It alone must
    // never advertise an appointment before the calendar is assigned.
    const before = await context.newPage();
    const [unbound] = await Promise.all([
      before.waitForResponse(origin + "/api" + homeowner),
      before.goto(origin + homeowner),
    ]);
    await screen(before, "READY");
    assert.equal((await unbound.json()).available, false);
    assert(await field(before, "schedule").isHidden());
    assert(await field(before, "confirm").isHidden());
    inspect(dir);
    await before.close();
    await choose(older, overflow);
    await choose(tab, main);
    assert.deepEqual(writes, []);
    checkBinding(dir, initial);
    const saved = await (await submit(tab, "save", "SAVED")).json();
    assert.notEqual(saved.version, initial.version);
    assert.equal(saved.calendarId, main.id);
    assert(await tab.locator("#status:focus").count());
    await summary(tab, main);
    // Reject an old change and force a read if a successful edit loses
    // its reply. Neither case may trigger an automatic retry.
    const conflict = await submit(older, "save", "ERROR", 409);
    assert.deepEqual(await conflict.json(), { code: "STALE" });
    checkBinding(dir, saved);
    for (const lost of [false, true]) {
      if (lost) {
        await choose(older, overflow);
        loseReply = true;
        await submit(older, "save", "ERROR");
      }
      assert(await older.locator("#error:focus").count());
      assert.match(await field(older, "error").innerText(), /refresh/i);
      assert(await field(older, "save").isHidden());
      await submit(older, "refresh", "SAVED");
      await summary(older, lost ? overflow : main);
    }
    assert.deepEqual(writes, [
      { version: initial.version, calendarId: main.id },
      { version: initial.version, calendarId: overflow.id },
      { version: saved.version, calendarId: overflow.id },
    ]);
    await stop();
    await start(port);
    const chosen = await (await submit(tab, "refresh", "SAVED")).json();
    await summary(tab, overflow);
    assert.equal(chosen.calendarId, overflow.id);
    assert.match(chosen.version, uuid);
    assert.notEqual(chosen.version, saved.version);
    checkBinding(dir, chosen);

    await press(tab, "homeowner");
    await tab.waitForURL(origin + homeowner);
    await screen(tab, "READY");
    await field(tab, "code").fill("246810");
    await submit(tab, "verify", "VERIFIED");
    await press(tab, "accepted");
    inspect(dir);
    const booked = await (await submit(tab, "confirm", "BOOKED")).json();
    assert.match(booked.reference, /^BN-[A-F0-9]{8}$/);
    const eventId = inspect(dir, chosen, booked.reference);
    assert.doesNotMatch(
      JSON.stringify(booked),
      /cedar-overflow|Cedar overflow|Casey Reed|calendarName|calendarId|ownerId|connectionId/,
    );

    // Changing the active calendar alone must never move a booked event.
    await choose(older, main);
    const edited = await (await submit(older, "save", "SAVED")).json();
    assert.equal(edited.calendarId, main.id);
    await summary(older, main);
    assert.equal(writes.length, 4);
    await stop();
    await start(port);
    const [result] = await Promise.all([
      older.waitForResponse(origin + "/api" + office),
      press(older, "office"),
    ]);
    await older.waitForURL(origin + office);
    await screen(older, "BOOKED");
    const record = await result.json();
    checkBinding(dir, edited);
    assert.equal(record.calendarName, overflow.name);
    assert.equal(record.records.event.eventId, eventId);
    assert.equal(record.reference, booked.reference);
    assert.equal(await field(older, "calendarName").innerText(), overflow.name);
    assert.equal(
      await field(older, "calendarSetup").getAttribute("href"),
      settings,
    );
    assert.equal(inspect(dir, chosen, booked.reference), eventId);
    // The calendar preview must direct reviewers to the joined journeys.
    // A standalone demo could otherwise show an unrelated confirmation.
    const links = (page) =>
      page
        .locator("a[href]:visible")
        .evaluateAll((anchors) =>
          anchors.map((a) => a.getAttribute("href")).sort(),
        );
    const setup = await context.newPage();
    // A failed first read gives the UI no way to know which preview it is
    // serving. It must not fall back to links to independent test visits.
    for (const [path, read] of [
      ["/setup/cedar-air", "/api/setup/cedar-air/catalog"],
      [day, "/api" + day],
    ]) {
      await setup.route(
        origin + read,
        (route) =>
          route.fulfill({
            status: 503,
            headers: { "Cache-Control": "no-store" },
            json: { code: "SETUP_UNAVAILABLE" },
          }),
        { times: 1 },
      );
      await setup.goto(origin + path);
      await field(setup, "error").waitFor();
      const shown = await links(setup);
      assert.deepEqual(
        shown.filter((href) => href !== day),
        [],
        path,
      );
    }
    await setup.goto(origin + "/setup/cedar-air");
    await field(setup, "calendarDemo").waitFor();
    assert.deepEqual(await links(setup), [settings, day, homeowner].sort());
    for (const [id, path] of [
      ["calendarDemo", settings],
      ["dayDemo", day],
    ]) {
      const [page] = await Promise.all([
        context.waitForEvent("page"),
        mobile ? field(setup, id).tap() : field(setup, id).click(),
      ]);
      await page.waitForURL(origin + path);
      if (path === day) {
        await screen(page, "UNAVAILABLE");
        assert.deepEqual(
          await links(page),
          [office, "/journey-demo/cedar-air/c/office", settings].sort(),
        );
        await press(page, "switch");
        await page.waitForURL(origin + settings);
      }
      await summary(page, main);
      await page.close();
    }
    for (const path of [
      "/day-demo/cedar-air/homeowner",
      "/api/day-demo/cedar-air/homeowner",
      "/visit-demo/cedar-air",
      "/api/visit-demo/cedar-air",
      "/inbox-demo/cedar-air",
      "/api/inbox-demo/cedar-air",
    ]) {
      const response = await context.request.get(origin + path, {
        maxRedirects: 0,
      });
      assert.equal(response.status(), 404, path);
    }
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (mobile ? "touch" : "keyboard") +
        " passed. Explicit choice, stale edit, missing reply, restart, booking, original event destination and office links.",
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
