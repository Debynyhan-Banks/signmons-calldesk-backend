// One new Cedar booking per viewport. Drop only the response to a real, local
// reschedule. Compare the browser, dispatcher and independent SQLite reads.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { reschedulePreview } from "./reschedule-preview.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
await mkdir(scratch, { recursive: true, mode: 0o700 });
const shots =
  process.env.BOOKNOW_MOVE_SHOTS === "1" &&
  (await mkdtemp(join(scratch, "move-qa-")));
if (shots) console.log(shots);

const home = "/company-demo/cedar-air/homeowner";
const office = "/company-demo/cedar-air/office";
const settings = "/calendar-demo/cedar-air";
const interval = "9:30 AM – 10:30 AM Eastern";
const first = {
  start: "2027-01-12T14:30:00.000Z",
  end: "2027-01-12T15:30:00.000Z",
};
const next = {
  start: "2027-01-19T14:30:00.000Z",
  end: "2027-01-19T15:30:00.000Z",
};
const due = (moved) =>
  moved ? "2027-01-18T14:30:00.000Z" : "2027-01-11T14:30:00.000Z";
const field = (page, id) => page.locator("#" + id);
const read = (page, id) => field(page, id).innerText();

function checkLedger(dir, original, moved) {
  const db = new DatabaseSync(join(dir, "cedar-air.sqlite.a"), {
    readOnly: true,
  });
  try {
    const only = (table) => {
      const rows = db.prepare("SELECT * FROM " + table).all();
      assert.equal(rows.length, 1, table);
      return rows[0];
    };
    const { reference, records } = original;
    const { eventId, jobId } = records.event;
    const journey = only("journey");
    assert.equal(journey.reference, reference);
    assert.equal(journey.state, "BOOKED");
    assert.equal(journey.eventId, eventId);
    assert.equal(journey.jobId, jobId);
    for (const table of ["bookings", "jobs", "calendar_events"]) {
      const row = only(table);
      const expected = {
        ...records.booking,
        ...(moved ? next : first),
        jobId,
        crew: "crew-1",
      };
      for (const [key, value] of Object.entries(expected))
        assert.equal(row[key], value, table + "." + key);
      if (table !== "jobs") assert.equal(row.eventId, eventId);
    }
    const route = only("calendar_destination");
    assert.equal(route.eventId, eventId);
    assert.equal(route.calendarId, "cedar-main");
    assert.equal(route.version, original.move.calendarVersion);
    const reminders = db
      .prepare(
        "SELECT reference, channel, due, state FROM visit_reminders ORDER BY due",
      )
      .all();
    const scheduled = {
      reference,
      channel: "email",
      due: due(moved),
      state: "SCHEDULED",
    };
    assert.deepEqual(
      reminders.map((r) => ({ ...r })),
      moved
        ? [{ ...scheduled, due: due(false), state: "STOPPED" }, scheduled]
        : [scheduled],
    );
  } finally {
    db.close();
  }
}

async function exercise(browser, width, height) {
  const touch = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: touch,
    hasTouch: touch,
    // Local times must follow Cedar, regardless of the phone's timezone.
    timezoneId: "America/Los_Angeles",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(6000);
  const dir = await mkdtemp(join(scratch, "move-test-"));
  let server, origin;
  async function start() {
    server = reschedulePreview(dir).listen(0, "127.0.0.1");
    await once(server, "listening");
    origin = "http://127.0.0.1:" + server.address().port;
  }
  async function stop() {
    if (!server?.listening) return;
    const done = once(server, "close");
    server.close();
    server.closeAllConnections();
    await done;
  }

  const errors = [],
    writes = [];
  let drop = false,
    dropped,
    committed;
  async function screen(page, state) {
    await page.locator('main[aria-busy="false"]').waitFor();
    assert.equal(
      await field(page, "main").getAttribute("data-state"),
      state,
      await page.locator("body").innerText(),
    );
    assert.deepEqual(
      await page
        .locator(
          "html, main, section, form, h1, h2, p, nav, button, label, dd, a, li",
        )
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
  async function press(page, id) {
    const control = field(page, id);
    await control.waitFor();
    assert(await control.isEnabled(), id);
    if (touch) return control.tap();
    for (let i = 0; i < 24; i++) {
      if (await page.locator("#" + id + ":focus").count()) {
        if (id !== "code" && id !== "moveCode")
          await page.keyboard.press(
            ["accepted", "moveAccepted"].includes(id) ? "Space" : "Enter",
          );
        return;
      }
      await page.keyboard.press("Tab");
    }
    assert.fail("Not reachable by keyboard " + id);
  }
  async function typeCode(page, id) {
    await press(page, id);
    await page.keyboard.type("246810");
  }
  async function act(page, path, state, id) {
    const [response] = await Promise.all([
      page.waitForResponse(origin + "/api" + path),
      id ? press(page, id) : page.goto(origin + path),
    ]);
    assert.equal(
      response.request().method(),
      !id || id === "refresh" ? "GET" : "POST",
    );
    assert.equal(response.headers()["cache-control"], "no-store");
    assert.equal(response.status(), state === "ERROR" ? 409 : 200);
    const data = await response.json();
    await screen(page, state);
    return data;
  }
  async function capture(page, name) {
    if (!shots || ![1440, 390].includes(width)) return;
    await page.mouse.move(1, 1);
    await page.screenshot({
      path: join(shots, "move-" + name + "-" + width + ".png"),
      fullPage: true,
      animations: "disabled",
    });
  }

  async function receipt(page, data, original, moved) {
    const day = moved ? 19 : 12;
    const atOffice = page.url() === origin + office;
    const visit = { ...original.visit, ...(moved ? next : first) };
    assert.equal(data.state, "BOOKED");
    assert.equal(data.reference, original.reference);
    assert.deepEqual(data.visit, visit);
    assert.equal(data.move.moved, moved);
    assert.deepEqual(data.move.alternative, moved || data.paused ? null : next);
    assert.deepEqual(data.move.reminder, {
      channel: "email",
      due: due(moved),
      state: "SCHEDULED",
    });
    assert.equal(await read(page, "reference"), original.reference);
    assert.equal(
      await read(page, "date"),
      "Tuesday, January " + day + ", 2027",
    );
    assert.equal(await read(page, "time"), interval);
    assert.equal(await read(page, "fee"), "$99");
    assert.equal(
      await read(page, "reminderDue"),
      "Monday, January " + (day - 1) + ", 2027 at 9:30 AM Eastern",
    );
    assert.match(await read(page, "reminder"), /no email will be sent/i);
    assert(await field(page, "reminder").isVisible());
    assert.equal(await read(page, "notice"), data.notice);
    assert(data.notice.includes("Jan " + day + ", 2027"));
    assert(data.notice.includes(original.reference));
    assert.match(data.notice, /9:30 AM Eastern.*\$99/);
    assert.match(await read(page, "noticePreview"), /not sent/i);
    assert.equal(
      await field(page, "changeTime").isVisible(),
      !atOffice && !moved && !data.paused,
    );
    if (moved) assert.equal(await read(page, "status"), "New time confirmed");
    if (atOffice) {
      assert.equal(await read(page, "calendarName"), "Cedar service visits");
      for (const key of ["booking", "job", "event"])
        assert.deepEqual(data.records[key], {
          ...original.records[key],
          ...visit,
        });
      assert.deepEqual(
        await page.locator("#records li strong").allInnerTexts(),
        Array(3).fill(original.reference),
      );
      assert.deepEqual(
        await page.locator("#records li p").allInnerTexts(),
        Array(3).fill("Jan " + day + ", 2027 · " + interval + " · $99"),
      );
    } else
      assert.doesNotMatch(
        JSON.stringify(data),
        /records|jobId|eventId|calendarId|calendarName|ownerId|connectionId/,
      );
    checkLedger(dir, original, moved);
  }
  async function review(page) {
    await press(page, "changeTime");
    await screen(page, "BOOKED");
    assert(await field(page, "moveReview").isVisible());
    for (const [id, day] of [
      ["currentTime", 12],
      ["newTime", 19],
    ])
      assert.equal(
        (await read(page, id)).replace(/\s+/g, " "),
        "Tuesday, January " + day + ", 2027 " + interval,
      );
    assert.match(await read(page, "moveAgreement"), /\$99/);
    assert.equal(await field(page, "moveCode").inputValue(), "");
    assert(!(await field(page, "moveAccepted").isChecked()));
    assert(await field(page, "confirmMove").isDisabled());
    assert(await field(page, "cancel").isHidden());
  }

  try {
    await start();
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin && !url.search) {
        if (request.method() === "GET") return route.continue();
        if (
          request.method() === "POST" &&
          ["/api" + home, "/api" + settings].includes(url.pathname)
        ) {
          const data = request.postDataJSON();
          writes.push(data);
          if (drop && data.action === "move") {
            drop = false;
            dropped = request;
            const reply = await route.fetch({ maxRedirects: 0 });
            committed = { status: reply.status(), data: await reply.json() };
            return route.abort();
          }
          return route.continue();
        }
      }
      errors.push("Unexpected request " + url.pathname);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (page) =>
      page.on("pageerror", (e) => errors.push(e.message)),
    );
    context.on("requestfailed", (req) => {
      if (req !== dropped) errors.push(req.url());
    });

    const page = await context.newPage();
    const initial = await act(page, home, "READY");
    assert.equal(initial.move.reminder, null);
    assert.equal(initial.move.alternative, null);
    assert.equal(initial.visit.feeCents, 9900);
    assert.equal(initial.visit.start, first.start);
    await typeCode(page, "code");
    await act(page, home, "VERIFIED", "verify");
    await press(page, "accepted");
    const booked = await act(page, home, "BOOKED", "confirm");
    assert.match(booked.reference, /^BN-[A-F0-9]{8}$/);
    const desk = await context.newPage();
    const original = await act(desk, office, "BOOKED");
    await receipt(page, booked, original, false);
    await receipt(desk, original, original, false);

    // A review, including an abandoned agreement, must leave all records alone.
    await review(page);
    await capture(page, "review");
    await press(page, "moveAccepted");
    await press(page, "confirmMove");
    assert(await field(page, "moveInvalid").isVisible());
    await typeCode(page, "moveCode");
    await press(page, "keepTime");
    await receipt(page, booked, original, false);
    assert.deepEqual(
      writes.map((w) => w.action),
      ["verify", "confirm"],
    );

    // Pause while the homeowner has a time open in another tab.
    await review(page);
    await typeCode(page, "moveCode");
    await press(page, "moveAccepted");
    const calendar = await context.newPage();
    await act(calendar, settings, "SAVED");
    assert((await act(calendar, settings, "SAVED", "officeToggle")).paused);
    const conflict = await act(page, home, "ERROR", "confirmMove");
    assert(["PAUSED", "STALE"].includes(conflict.code));
    const held = await act(page, home, "BOOKED", "refresh");
    assert(held.paused);
    await receipt(page, held, original, false);
    assert(await field(page, "moveUnavailable").isVisible());
    assert.equal(
      (await act(calendar, settings, "SAVED", "officeToggle")).paused,
      false,
    );
    const reopened = await act(page, home, "BOOKED", "refresh");
    assert.notEqual(reopened.move.officeVersion, booked.move.officeVersion);
    await receipt(page, reopened, original, false);

    // The server must finish before the simulated network failure. Recover
    // the answer from a fresh read, never from another change request.
    await review(page);
    await typeCode(page, "moveCode");
    await press(page, "moveAccepted");
    checkLedger(dir, original, false);
    drop = true;
    await press(page, "confirmMove");
    await field(page, "error").waitFor();
    await screen(page, "ERROR");
    assert.equal(committed?.status, 200);
    assert.match(
      await read(page, "warning"),
      /don.t submit it again.*refresh/i,
    );
    assert(await field(page, "summary").isHidden());
    assert(await field(page, "moveReview").isHidden());
    await capture(page, "missing");
    checkLedger(dir, original, true);
    assert.deepEqual(
      writes.map((w) => w.action),
      ["verify", "confirm", "pause", "move", "resume", "move"],
    );
    assert.deepEqual(writes.at(-1), {
      action: "move",
      version: reopened.version,
      officeVersion: reopened.move.officeVersion,
      calendarVersion: reopened.move.calendarVersion,
      reference: original.reference,
      revision: original.visit.revision,
      start: next.start,
      accepted: true,
      code: "246810",
    });
    const changed = await act(page, home, "BOOKED", "refresh");
    assert.deepEqual(changed, committed.data);
    assert.notEqual(changed.version, booked.version);
    await receipt(page, changed, original, true);
    await capture(page, "confirmed");
    const dispatched = await act(desk, office, "BOOKED", "refresh");
    await receipt(desk, dispatched, original, true);
    assert.equal(dispatched.notice, changed.notice);
    await capture(desk, "office");

    for (const tab of context.pages()) await tab.close();
    await stop();
    await start();
    for (const [path, expected] of [
      [home, changed],
      [office, dispatched],
    ]) {
      const tab = await context.newPage();
      const restored = await act(tab, path, "BOOKED");
      assert.deepEqual(restored, expected);
      await receipt(tab, restored, original, true);
    }
    assert.equal(writes.length, 6);
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (touch ? "touch" : "keyboard") +
        " passed. Kept and paused visits unchanged. Lost reply recovered by GET. One time, one active email reminder and matching IDs survived restart.",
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
