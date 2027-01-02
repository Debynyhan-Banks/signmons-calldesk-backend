// Simulate loss of one test connection while both booking paths have
// active reviews. Every viewport gets its own disposable office.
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
const day = "/day-demo/cedar-air/office";
const visit = (key, view = "homeowner") =>
  "/journey-demo/cedar-air/" + key + "/" + view;
const field = (page, id) => page.locator("#" + id);
const main = "cedar-main",
  overflow = "cedar-overflow";

// A visible confirmation alone cannot prove where the event was written.
function inspect(dir, key, requestId, receipt, binding) {
  const db = new DatabaseSync(join(dir, "visit.sqlite." + key), {
    readOnly: true,
  });
  try {
    const journey = db.prepare("SELECT * FROM journey").get();
    assert.equal(journey.requestId, requestId);
    assert.equal(journey.reference, receipt?.reference ?? null);
    for (const table of [
      "bookings",
      "jobs",
      "calendar_events",
      "calendar_destination",
    ])
      assert.equal(
        db.prepare("SELECT COUNT(*) AS n FROM " + table).get().n,
        receipt ? 1 : 0,
        table,
      );
    if (!receipt) return;
    const saved = db
      .prepare(
        `SELECT b.reference, d.* FROM bookings b
       JOIN jobs j USING (reference,jobId)
       JOIN calendar_events e USING (reference,jobId,eventId)
       JOIN calendar_destination d USING (eventId)
       WHERE b.state='BOOKED' AND j.state='BOOKED' AND e.state='BOOKED'`,
      )
      .get();
    assert.deepEqual(
      { ...saved },
      {
        reference: receipt.reference,
        eventId: journey.eventId,
        company: "cedar-air",
        crew: "crew-1",
        connectionId: "cedar-connection",
        ownerId: "cedar-calendar-owner",
        calendarId: binding.calendarId,
        version: binding.version,
        name:
          binding.calendarId === main
            ? "Cedar service visits"
            : "Cedar overflow",
      },
    );
    return saved.eventId;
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
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(6000);
  const dir = await mkdtemp(join(tmpdir(), "booknow-disconnect-"));
  let server;
  async function start(port) {
    server = journeyPreview(dir, { calendar: true, recovery: true }).listen(
      port,
      "127.0.0.1",
    );
    await once(server, "listening");
  }
  async function stop() {
    if (!server?.listening) return;
    const done = once(server, "close");
    server.close();
    server.closeAllConnections();
    await done;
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
      const { origin: target, pathname, search } = new URL(req.url());
      if (target === origin && !search) {
        if (req.method() === "GET") return route.continue();
        if (
          pathname === "/api" + settings &&
          ["POST", "PUT"].includes(req.method())
        ) {
          const data = req.postDataJSON();
          const keys = data.action
            ? data.action === "disconnect"
              ? ["action", "version"]
              : ["action", "calendarId", "version"]
            : ["calendarId", "version"];
          if (
            req.method() !== (data.action ? "POST" : "PUT") ||
            Object.keys(data).sort().join() !== keys.join()
          )
            errors.push("Unexpected calendar write fields");
          writes.push(data);
          if (!loseReply) return route.continue();
          loseReply = false;
          const response = await route.fetch({ maxRedirects: 0 });
          return route.fulfill({ response, body: "{" });
        }
        if (
          req.method() === "POST" &&
          [day, visit("a"), visit("c"), visit("c", "office")].some(
            (path) => pathname === "/api" + path,
          )
        )
          return route.continue();
      }
      errors.push("Unexpected request " + pathname);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (page) =>
      page.on("pageerror", (error) => errors.push(error.message)),
    );
    context.on("requestfailed", (req) => errors.push(req.url()));
    context.on("response", (reply) => {
      if (
        reply.url().startsWith(origin + "/api/") &&
        reply.headers()["cache-control"] !== "no-store"
      )
        errors.push("Cacheable private reply");
    });

    async function screen(page, state) {
      await page.locator('main[aria-busy="false"]').waitFor();
      assert.equal(
        await field(page, "main").getAttribute("data-state"),
        state,
        await page.locator("body").innerText(),
      );
      assert.deepEqual(
        await page
          .locator("html, main, fieldset, h1, h2, p, nav, button, label, a")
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
      if (page.url().endsWith("/homeowner")) {
        assert(await field(page, "calendarSetup").isHidden());
        assert.doesNotMatch(
          await page.locator("body").innerText(),
          /Casey Reed|Cedar (office|overflow|service visits)|cedar-(main|overflow)/i,
        );
      }
      assert.deepEqual(errors, []);
    }
    async function focus(page, selector) {
      for (let i = 0; i < 32; i++) {
        if (await page.locator(selector + ":focus").count()) return;
        await page.keyboard.press("Tab");
      }
      assert.fail("Unreachable by keyboard " + selector);
    }
    async function press(page, id) {
      const button = field(page, id);
      await button.waitFor();
      assert(await button.isEnabled(), id);
      if (mobile) return button.tap();
      await focus(page, "#" + id);
      await page.keyboard.press(id === "accepted" ? "Space" : "Enter");
    }
    async function open(path, state) {
      const page = await context.newPage();
      await page.goto(origin + path);
      await screen(page, state);
      return page;
    }
    async function follow(page, id, path, state) {
      assert.equal(await field(page, id).getAttribute("href"), path);
      await press(page, id);
      await page.waitForURL(origin + path);
      await screen(page, state);
    }
    async function submit(page, id, state, conflict) {
      const url = origin + "/api" + new URL(page.url()).pathname;
      const lost = loseReply;
      const [response] = await Promise.all([
        page.waitForResponse(url),
        press(page, id),
      ]);
      assert.equal(response.status(), conflict ? 409 : 200, id);
      await screen(page, state);
      if (state === "ERROR") {
        assert(await page.locator("#error:focus").count());
        assert.match(await field(page, "error").innerText(), /refresh/i);
      }
      if (lost) return;
      const body = await response.json();
      if (conflict) assert.deepEqual(body, { code: conflict });
      if (url.endsWith("/homeowner"))
        assert.doesNotMatch(
          JSON.stringify(body),
          /calendar(Id|Name)|ownerId|connectionId|Casey Reed|cedar-(main|overflow)|Cedar (office|overflow|service visits)/i,
        );
      return body;
    }
    async function choose(page, id) {
      const radios = 'input[name="calendarId"]';
      const option = page.locator(radios + '[value="' + id + '"]');
      if (mobile) await option.tap();
      else {
        await focus(page, radios);
        await page.keyboard.press(
          (await option.evaluate((el) => el === el.ownerDocument.activeElement))
            ? "Space"
            : "ArrowDown",
        );
      }
      await screen(page, "DIRTY");
      assert(await option.isChecked());
      assert(await field(page, "save").isEnabled());
    }
    async function agree(page) {
      assert(await field(page, "schedule").isVisible());
      assert(!(await field(page, "accepted").isChecked()));
      assert(await field(page, "confirm").isDisabled());
      await press(page, "accepted");
      assert(await field(page, "confirm").isEnabled());
    }
    async function offline(page) {
      const data = await submit(page, "refresh", "DISCONNECTED");
      assert.equal(data.connected, false);
      assert.equal(data.calendarId, main);
      assert.equal(
        await field(page, "connectionState").innerText(),
        "Disconnected",
      );
      assert.equal(
        await field(page, "current").innerText(),
        "Cedar service visits",
      );
      assert.equal(
        await page.locator('input[name="calendarId"]:checked').count(),
        0,
      );
      assert(await field(page, "save").isDisabled());
      assert.match(await field(page, "save").innerText(), /reconnect/i);
      assert.match(await field(page, "impact").innerText(), /request/i);
      assert.match(await field(page, "effect").innerText(), /office pause/i);
      assert(await page.locator("#choice:focus").count());
      return data;
    }
    async function reconnect(page, previous, id) {
      await choose(page, id);
      const saved = await submit(page, "save", "SAVED");
      assert.deepEqual(writes.at(-1), {
        version: previous.version,
        action: "reconnect",
        calendarId: id,
      });
      assert.equal(saved.connected, true);
      assert.equal(saved.calendarId, id);
      assert.notEqual(saved.version, previous.version);
      assert.equal(
        await field(page, "connectionState").innerText(),
        "Connected",
      );
      return saved;
    }
    async function suspended(page, state) {
      const data = await submit(page, "refresh", state);
      assert.equal(data.available, false);
      assert.equal(data.bookingSuspended, true);
      assert.equal(data.paused, false);
      assert.equal(data.reference, null);
      for (const id of ["confirm", "schedule", "receipt"])
        assert(await field(page, id).isHidden());
      assert.match(
        await field(page, "status").innerText(),
        /Online booking paused/i,
      );
      return data;
    }

    const admin = await open(settings, "EMPTY");
    await choose(admin, main);
    const first = await submit(admin, "save", "SAVED");
    assert.equal(first.connected, true);
    await choose(admin, overflow);
    assert(await field(admin, "disconnect").isDisabled());
    assert.deepEqual(await submit(admin, "refresh", "SAVED"), first);

    // The disconnect commits but its reply is unreadable. Refresh must
    // retrieve the new state without retrying the write or picking a default.
    loseReply = true;
    await submit(admin, "disconnect", "ERROR");
    assert(await field(admin, "save").isHidden());
    const initialLoss = await offline(admin);
    assert.deepEqual(writes.slice(1), [
      { version: first.version, action: "disconnect" },
    ]);
    const secondAdmin = await open(settings, "DISCONNECTED");
    await choose(secondAdmin, overflow);

    // A request is still a request. No time can be reserved when approving it.
    const c = await open(settings, "DISCONNECTED");
    await follow(c, "homeowner", visit("a"), "READY");
    await suspended(c, "READY");
    assert(await field(c, "verification").isHidden());
    await follow(c, "c", visit("c"), "READY");
    await field(c, "code").fill("246810");
    await submit(c, "verify", "VERIFIED");
    const { requestId } = await submit(c, "request", "REQUESTED");
    assert.match(requestId, /^RQ-[A-F0-9]{8}$/);
    const office = await open(visit("c", "office"), "REQUESTED");
    const approved = await submit(office, "approve", "APPROVED");
    assert.equal(approved.requestId, requestId);
    assert.equal(approved.available, false);
    assert.equal(
      await field(office, "calendarName").innerText(),
      "Disconnected",
    );
    assert.equal(
      await field(office, "status").innerText(),
      "Calendar disconnected",
    );
    assert.equal((await suspended(c, "APPROVED")).requestId, requestId);
    inspect(dir, "c", requestId);

    // An office pause is independent of the calendar. Reconnecting must
    // neither lift the pause nor permit another editor's stale selection.
    await follow(office, "pauseControl", day, "UNAVAILABLE");
    assert.equal(
      await field(office, "mode").innerText(),
      "Calendar disconnected",
    );
    assert.equal(
      (await submit(office, "toggle", "PAUSED")).calendarState,
      "disconnected",
    );
    assert.equal(
      await field(office, "toggle").innerText(),
      "Clear office pause",
    );
    const cleared = await submit(office, "toggle", "UNAVAILABLE");
    assert.equal(cleared.calendarState, "disconnected");
    assert.equal(cleared.paused, false);
    assert.match(await field(office, "result").innerText(), /still paused/i);
    assert.equal((await suspended(c, "APPROVED")).requestId, requestId);
    await submit(office, "toggle", "PAUSED");
    const recovered = await reconnect(admin, initialLoss, main);
    await submit(secondAdmin, "save", "ERROR", "STALE");
    assert.deepEqual(await submit(secondAdmin, "refresh", "SAVED"), recovered);
    await secondAdmin.close();
    const held = await submit(c, "refresh", "APPROVED");
    assert.equal(held.paused, true);
    assert.equal(held.bookingSuspended, false);
    assert.equal(held.available, false);
    // The control meant "clear the office pause" while disconnected.
    // A second tab has since reconnected. It would now enable bookings.
    await submit(office, "toggle", "ERROR", "STALE");
    assert.equal((await submit(c, "refresh", "APPROVED")).paused, true);
    assert.equal(
      (await submit(office, "refresh", "PAUSED")).calendarState,
      "ready",
    );
    await submit(office, "toggle", "UNAVAILABLE");
    await follow(office, "switch", settings, "SAVED");
    await office.close();

    const a = await open(visit("a"), "READY");
    await field(a, "code").fill("246810");
    await submit(a, "verify", "VERIFIED");
    await submit(c, "refresh", "APPROVED");
    const reviews = [
      { key: "a", page: a, state: "VERIFIED", request: null },
      { key: "c", page: c, state: "APPROVED", request: requestId },
    ];
    for (const review of reviews) {
      review.old = await open(visit(review.key), review.state);
      await agree(review.page);
      await agree(review.old);
    }

    // Both paths are blocked across a restart, including reviews already
    // checked in another tab. A reconnect to the same ID cannot revive them.
    const lost = await submit(admin, "disconnect", "DISCONNECTED");
    await stop();
    await start(port);
    assert.deepEqual(await offline(admin), lost);
    for (const { page, key, state, request } of reviews) {
      await submit(page, "confirm", "ERROR", "PAUSED");
      assert.equal((await suspended(page, state)).requestId, request);
      inspect(dir, key, request);
    }
    const back = await reconnect(admin, lost, main);
    assert.notEqual(back.version, recovered.version);
    for (const { page, old, key, state, request } of reviews) {
      await submit(old, "confirm", "ERROR", "STALE");
      await old.close();
      inspect(dir, key, request);
      const current = await submit(page, "refresh", state);
      assert.equal(current.requestId, request);
      assert.equal(current.available, true);
      assert.equal(current.bookingSuspended, false);
      await agree(page);
    }

    // Preserve the first event exactly. A recovery to a different calendar
    // can route only future agreements there, even after a lost reply.
    const booked = await submit(a, "confirm", "BOOKED");
    assert.match(booked.reference, /^BN-[A-F0-9]{8}$/);
    const event = inspect(dir, "a", null, booked, back);
    const again = await submit(admin, "disconnect", "DISCONNECTED");
    await stop();
    await start(port);
    assert.equal(
      (await submit(a, "refresh", "BOOKED")).reference,
      booked.reference,
    );
    const original = await open(visit("a", "office"), "BOOKED");
    assert.match(
      await field(original, "connectionNote").innerText(),
      /disconnected/i,
    );
    assert.equal(
      await field(original, "calendarName").innerText(),
      "Cedar service visits",
    );
    assert.equal(inspect(dir, "a", null, booked, back), event);
    await choose(admin, overflow);
    loseReply = true;
    await submit(admin, "save", "ERROR");
    const changed = await submit(admin, "refresh", "SAVED");
    assert.equal(changed.connected, true);
    assert.equal(changed.calendarId, overflow);
    assert.deepEqual(writes.at(-1), {
      version: again.version,
      action: "reconnect",
      calendarId: overflow,
    });
    assert.equal(writes.length, 8);
    await submit(c, "confirm", "ERROR", "STALE");
    inspect(dir, "c", requestId);
    assert.equal((await submit(c, "refresh", "APPROVED")).requestId, requestId);
    await agree(c);
    const tune = await submit(c, "confirm", "BOOKED");
    assert.notEqual(tune.reference, booked.reference);
    const newEvent = inspect(dir, "c", requestId, tune, changed);
    assert.notEqual(newEvent, event);
    const before = await submit(original, "refresh", "BOOKED");
    assert.equal(before.records.event.eventId, event);
    assert.equal(before.calendarName, "Cedar service visits");
    await follow(original, "c", visit("c", "office"), "BOOKED");
    assert.equal(
      await field(original, "calendarName").innerText(),
      "Cedar overflow",
    );
    assert.equal(
      await field(original, "reference").innerText(),
      tune.reference,
    );
    await follow(original, "calendarSetup", settings, "SAVED");
    assert.equal(
      await field(original, "current").innerText(),
      "Cedar overflow",
    );
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (mobile ? "touch" : "keyboard") +
        " passed. Lost responses, request intake, office pause, stale reviews, restart and two distinct event destinations.",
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
