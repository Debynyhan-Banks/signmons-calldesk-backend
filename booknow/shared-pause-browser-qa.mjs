// Exercise both local review screens against one disposable office. Leave
// agreements checked in old tabs until after the office changes its decision.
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
const day = "/day-demo/cedar-air/office";
const journey = (key, view = "homeowner") =>
  "/journey-demo/cedar-air/" + key + "/" + view;
const field = (page, id) => page.locator("#" + id);

// Inspect all three tables independently, including after a rejected submit.
function checkRows(dir, key, requestId, reference = null, state = "BOOKED") {
  const db = new DatabaseSync(join(dir, "visit.sqlite." + key), {
    readOnly: true,
  });
  try {
    const row = db
      .prepare("SELECT requestId, reference, state FROM journey")
      .get();
    assert.equal(row.requestId, requestId);
    assert.equal(row.reference, reference);
    assert.equal(
      row.state,
      reference ? state : key === "a" ? "VERIFIED" : "APPROVED",
    );
    for (const table of ["bookings", "jobs", "calendar_events"]) {
      const rows = db.prepare("SELECT reference, state FROM " + table).all();
      assert.deepEqual(
        rows.map((r) => ({ ...r })),
        reference ? [{ reference, state }] : [],
        table,
      );
    }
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
    timezoneId: "America/Los_Angeles",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(6000);
  const dir = await mkdtemp(join(tmpdir(), "booknow-shared-pause-"));
  let server;
  async function start(port) {
    server = journeyPreview(dir).listen(port, "127.0.0.1");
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
    const errors = [];
    await context.route("**/*", (route) => {
      const req = route.request();
      if (
        new URL(req.url()).origin === origin &&
        ["GET", "POST"].includes(req.method())
      )
        return route.continue();
      errors.push("Unexpected request");
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (page) =>
      page.on("pageerror", (error) => errors.push(error.message)),
    );
    context.on("requestfailed", (req) => errors.push(req.url() + " failed"));

    async function press(page, id) {
      const control = field(page, id);
      await control.waitFor();
      assert(await control.isEnabled(), id);
      if (mobile) return control.tap();
      for (let i = 0; i < 32; i++) {
        if (
          await control.evaluate((el) => el === el.ownerDocument.activeElement)
        )
          return page.keyboard.press(id === "accepted" ? "Space" : "Enter");
        await page.keyboard.press("Tab");
      }
      assert.fail("Unreachable by keyboard: " + id);
    }

    async function screen(page, state) {
      await page.locator('main[aria-busy="false"]').waitFor();
      assert.equal(
        await field(page, "main").getAttribute("data-state"),
        state,
        await page.locator("body").innerText(),
      );
      assert.deepEqual(
        await page
          .locator("html, main, section, nav, button, h2, p, a")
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

    async function open(path, state) {
      const page = await context.newPage();
      await page.goto(origin + path);
      await screen(page, state);
      return page;
    }

    async function submit(page, id, state, conflict) {
      const url = origin + "/api" + new URL(page.url()).pathname;
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.url() === url &&
            r.request().method() === (id === "refresh" ? "GET" : "POST"),
        ),
        press(page, id),
      ]);
      assert.equal(response.status(), conflict ? 409 : 200, id);
      const body = await response.json();
      await screen(page, state);
      if (conflict) {
        assert.equal(body.code, conflict);
        const error = field(page, "error");
        assert(
          (await error.isVisible()) &&
            (await error.evaluate(
              (el) => el === el.ownerDocument.activeElement,
            )),
        );
        assert.match(
          await error.innerText(),
          conflict === "PAUSED" ? /paused/i : /out of date/i,
        );
        assert.match(await error.innerText(), /refresh/i);
        assert(await field(page, "confirm").isHidden());
      } else assert.equal(body.state, state);
      return body;
    }

    async function agree(page) {
      assert(await field(page, "schedule").isVisible());
      assert(!(await field(page, "accepted").isChecked()));
      assert(await field(page, "confirm").isDisabled());
      await press(page, "accepted");
      assert(await field(page, "confirm").isEnabled());
    }

    const reviews = [];
    // Prepare C first so its approval drill cannot invalidate A's review.
    for (const key of ["c", "a"]) {
      const page = await open(journey(key), "READY");
      assert(await field(page, "pauseControl").isHidden());
      await field(page, "code").fill("246810");
      await submit(page, "verify", "VERIFIED");
      const state = key === "a" ? "VERIFIED" : "APPROVED";
      let requestId = null;
      if (key === "c") {
        ({ requestId } = await submit(page, "request", "REQUESTED"));
        assert.match(requestId, /^RQ-[0-9A-F]{8}$/);
        const office = await open(journey(key, "office"), "REQUESTED");
        // A request is unscheduled. The office can still approve it during
        // a pause without creating an appointment or offering a time.
        const controls = await open(day, "OPEN");
        await submit(controls, "toggle", "PAUSED");
        await submit(office, "refresh", "REQUESTED");
        assert(await field(office, "pauseNote").isVisible());
        assert.equal(await field(office, "requestId").innerText(), requestId);
        await submit(office, "approve", "APPROVED");
        await submit(page, "refresh", state);
        for (const tab of [office, page]) {
          assert.match(await field(tab, "status").innerText(), /paused/i);
          assert(await field(tab, "schedule").isHidden());
          assert(await field(tab, "confirm").isHidden());
        }
        checkRows(dir, key, requestId);
        await submit(controls, "toggle", "OPEN");
        await controls.close();
        await office.close();
        await submit(page, "refresh", state);
      }
      const stale = await open(journey(key), state);
      await agree(page);
      await agree(stale);
      reviews.push({ page, stale, key, state, requestId });
    }

    const desk = await open(journey("c", "office"), "APPROVED");
    await press(desk, "pauseControl");
    await desk.waitForURL(origin + day);
    await screen(desk, "OPEN");
    for (const { key } of reviews)
      assert(
        await desk
          .locator('#journeys a[href="' + journey(key, "office") + '"]')
          .isVisible(),
      );
    const schedule = () => desk.locator("#visits, #requests").allInnerTexts();
    const before = await schedule();
    assert.match(before.join(" "), /BN-A1000001/);
    assert.match(before.join(" "), /RQ-301/);
    async function toggle(paused) {
      const result = await submit(desk, "toggle", paused ? "PAUSED" : "OPEN");
      assert.equal(result.shared, true);
      assert.equal(result.paused, paused);
      assert.equal(
        await field(desk, "mode").innerText(),
        paused ? "Paused" : "On",
      );
      assert.match(await field(desk, "impact").innerText(), /both services/i);
      assert.deepEqual(await schedule(), before);
    }

    // Keep both customers' checked reviews untouched across the restart.
    // Each second tab also stays untouched through the subsequent resume.
    await toggle(true);
    await stop();
    await start(port);
    await submit(desk, "refresh", "PAUSED");
    for (const { page, key, state, requestId } of reviews) {
      await submit(page, "confirm", "ERROR", "PAUSED");
      const result = await submit(page, "refresh", state);
      assert.equal(result.paused, true);
      assert.equal(result.available, false);
      assert.match(await field(page, "status").innerText(), /paused/i);
      assert(await field(page, "pauseControl").isHidden());
      if (requestId)
        assert.equal(await field(page, "requestId").innerText(), requestId);
      for (const id of ["review", "schedule", "receipt"])
        assert(await field(page, id).isHidden());
      checkRows(dir, key, requestId);
      const office = await open(journey(key, "office"), state);
      assert.match(await field(office, "pauseControl").innerText(), /paused/i);
      assert.equal(
        await field(office, "pauseControl").getAttribute("href"),
        day,
      );
      assert(await field(office, "schedule").isHidden());
      assert(await field(office, "records").isHidden());
      await office.close();
    }
    await toggle(false);
    for (const { page, stale, key, state, requestId } of reviews) {
      await submit(stale, "confirm", "ERROR", "STALE");
      checkRows(dir, key, requestId);
      const result = await submit(page, "refresh", state);
      assert.equal(result.paused, false);
      assert.equal(result.available, true);
      assert.equal(result.requestId, requestId);
      await agree(page);
      const { reference } = await submit(page, "confirm", "BOOKED");
      assert.match(reference, /^BN-[0-9A-F]{8}$/);
      assert.equal(await field(page, "reference").innerText(), reference);
      checkRows(dir, key, requestId, reference);
    }

    // A second pause cannot hide or cancel confirmed visits. The homeowner
    // can still cancel one, and the other keeps its three original rows.
    await toggle(true);
    for (const { page, key, requestId } of reviews.toReversed()) {
      const reference = await field(page, "reference").innerText();
      const saved = await submit(page, "refresh", "BOOKED");
      assert.equal(saved.paused, true);
      assert.equal(saved.reference, reference);
      assert(await field(page, "cancel").isVisible());
      if (key === "a") {
        await press(page, "cancel");
        assert.match(await field(page, "impact").innerText(), /paused/i);
        await submit(page, "confirmCancel", "CANCELLED");
      }
      checkRows(
        dir,
        key,
        requestId,
        reference,
        key === "a" ? "CANCELLED" : "BOOKED",
      );
    }
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (mobile ? "touch" : "keyboard") +
        " passed. Shared pause, restart, blocked A and C, stale reviews, fresh agreements and cancellation.",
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
