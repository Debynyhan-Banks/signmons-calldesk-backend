// Compare the office and household to the saved booking and a separate
// simulated calendar. No provider calls or real inboxes are involved.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { externalPreview } from "./external-preview.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
await mkdir(scratch, { recursive: true, mode: 0o700 });
const shots =
  process.env.BOOKNOW_EXTERNAL_SHOTS === "1" &&
  (await mkdtemp(join(scratch, "external-qa-")));
if (shots) console.log(shots);

const home = "/company-demo/cedar-air/homeowner";
const office = "/company-demo/cedar-air/office";
const field = (page, id) => page.locator("#" + id);
const read = (page, id) => field(page, id).innerText();
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function observed(day, status) {
  const prefix = "2027-01-" + day + "T";
  if (status === "DELETED") return { status, start: null, end: null };
  const hour = status === "EDITED" ? 15 : 14;
  return {
    status,
    start: prefix + hour + ":30:00.000Z",
    end: prefix + (hour + 1) + ":30:00.000Z",
  };
}

// The sample calendar is the only event that changes during the simulation.
// Check every copy independently, including after the server is replaced.
function checkSaved(dir, original, current, day) {
  const db = new DatabaseSync(join(dir, "cedar-air.sqlite.a"), {
    readOnly: true,
  });
  try {
    function only(table) {
      const rows = db.prepare("SELECT * FROM " + table).all();
      assert.equal(rows.length, 1, table);
      return rows[0];
    }
    const { reference, records } = original;
    const { eventId, jobId } = records.event;
    const journey = only("journey");
    assert.equal(journey.state, "BOOKED");
    assert.equal(journey.reference, reference);
    assert.equal(journey.jobId, jobId);
    assert.equal(journey.eventId, eventId);
    assert.equal(journey.version, current.version);
    for (const [table, record] of [
      ["bookings", records.booking],
      ["jobs", records.job],
      ["calendar_events", records.event],
    ]) {
      const saved = only(table);
      for (const [key, value] of Object.entries({
        ...record,
        jobId,
        crew: "crew-1",
      }))
        assert.equal(saved[key], value, table + "." + key);
      if (table !== "jobs") assert.equal(saved.eventId, eventId);
    }
    const dest = only("calendar_destination");
    const provider = only("external_events");
    const { status, start, end } = current.external;
    const expected = {
      reference,
      eventId,
      jobId,
      company: "cedar-air",
      crew: "crew-1",
      calendarId: "cedar-main",
      connectionId: dest.connectionId,
      ownerId: dest.ownerId,
      calendarVersion: dest.version,
      version: current.version,
      start,
      end,
      deleted: Number(status === "DELETED"),
    };
    assert.equal(dest.version, original.move.calendarVersion);
    assert.equal(dest.eventId, eventId);
    assert.equal(dest.calendarId, "cedar-main");
    for (const [key, val] of Object.entries(expected))
      assert.equal(provider[key], val, "external_events." + key);
    const reminders = db
      .prepare(
        "SELECT reference,channel,due,state FROM visit_reminders ORDER BY due",
      )
      .all();
    assert.deepEqual(
      reminders.map((r) => ({ ...r })),
      (day === 19 ? [11, 18] : [11]).map((d) => ({
        reference,
        channel: "email",
        due: "2027-01-" + d + "T14:30:00.000Z",
        state: d === day - 1 && status === "MATCHED" ? "SCHEDULED" : "STOPPED",
      })),
    );
  } finally {
    db.close();
  }
}

async function screen(page, state) {
  await page.locator('main[aria-busy="false"]').waitFor();
  assert.equal(
    await field(page, "main").getAttribute("data-state"),
    state,
    await page.locator("body").innerText(),
  );
  const clipped = await page
    .locator(
      "html,main,section,aside,form,h1,h2,h3,p,nav,button,label,dd,a,li,strong",
    )
    .evaluateAll((nodes) =>
      nodes
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.id || el.tagName),
    );
  assert.deepEqual(clipped, [], page.viewportSize().width + "px overflow");
}
async function noConfirmation(page) {
  for (const id of [
    "summary",
    "schedule",
    "noticePreview",
    "reminder",
    "records",
    "receipt",
    "confirm",
    "changeTime",
    "cancel",
    "confirmCancel",
    "confirmMove",
    "editEvent",
  ])
    assert(await field(page, id).isHidden(), id);
  assert.doesNotMatch(
    await page.locator("body").innerText(),
    /test visit confirmed|new time confirmed|sample customer notice|pay at visit|test visit canceled/i,
  );
}

async function exercise(browser, width, height) {
  const touch = width < 600;
  const day = width === 768 || width === 320 ? 19 : 12;
  const dir = await mkdtemp(join(scratch, "external-test-"));
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: touch,
    hasTouch: touch,
    timezoneId: "America/Los_Angeles",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(6500);
  let server, origin;
  async function start() {
    server = externalPreview(dir).listen(0, "127.0.0.1");
    await once(server, "listening");
    origin = "http://127.0.0.1:" + server.address().port;
  }
  async function stop() {
    if (!server?.listening) return;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  const writes = [],
    errors = [];
  let lost, committed;
  async function capture(page, name) {
    if (!shots || ![1440, 390].includes(width)) return;
    await page.mouse.move(1, 1);
    await page.screenshot({
      path: join(shots, "external-" + name + "-" + width + ".png"),
      fullPage: true,
      animations: "disabled",
    });
  }
  async function press(page, id) {
    const control = field(page, id);
    await control.waitFor();
    assert(await control.isEnabled(), id);
    if (touch) return control.tap();
    for (let i = 0; i < 28; i++) {
      if (await page.locator("#" + id + ":focus").count()) {
        if (!["code", "moveCode"].includes(id))
          await page.keyboard.press(
            ["accepted", "moveAccepted"].includes(id) ? "Space" : "Enter",
          );
        return;
      }
      await page.keyboard.press("Tab");
    }
    assert.fail("Not keyboard reachable " + id);
  }
  async function readResult(page, path, state, trigger, method = "GET") {
    const [response] = await Promise.all([
      page.waitForResponse(origin + "/api" + path),
      trigger(),
    ]);
    assert.equal(response.status(), 200);
    assert.equal(response.request().method(), method);
    assert.equal(response.headers()["cache-control"], "no-store");
    assert.equal(response.headers()["booknow-calendar-demo"], "1");
    const data = await response.json();
    await screen(page, state);
    assert.equal(data.state, state);
    assert.match(data.version, uuid);
    return data;
  }
  function act(page, path, state, id) {
    return readResult(
      page,
      path,
      state,
      () => (id ? press(page, id) : page.goto(origin + path)),
      !id || id === "refresh" ? "GET" : "POST",
    );
  }
  async function agree(page, move = false) {
    await press(page, move ? "moveCode" : "code");
    await page.keyboard.type("246810");
    if (!move) await act(page, home, "VERIFIED", "verify");
    await press(page, move ? "moveAccepted" : "accepted");
    return act(page, home, "BOOKED", move ? "confirmMove" : "confirm");
  }
  async function inspect(page, desk, officeData, homeData, original, status) {
    const deleted = status === "DELETED";
    const { version, reference } = officeData;
    const shared = { state: "REVIEW", version, reference, notice: null };
    assert.equal(reference, original.reference);
    assert.notEqual(version, original.version);
    assert.deepEqual(homeData, shared);
    assert.deepEqual(officeData, {
      ...shared,
      records: original.records,
      calendarName: original.calendarName,
      external: observed(day, status),
    });
    for (const tab of [page, desk]) {
      await noConfirmation(tab);
      assert(await field(tab, "calendarReview").isVisible());
      assert.equal(await read(tab, "reviewReference"), original.reference);
      assert.equal(
        await field(tab, "calendarComparison").isVisible(),
        tab === desk,
      );
      assert.equal(
        await field(tab, "deleteEvent").isVisible(),
        tab === desk && !deleted,
      );
    }
    assert.match(await read(page, "reviewStatus"), /needs review/i);
    assert.match(
      await read(page, "reviewMessage"),
      /contact the office.*reference.*don.t book again/is,
    );
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /January|Jan \d|\d:\d\d|\$99|service visits|calendar|deleted|edited|sample email/i,
    );
    assert.match(
      await read(desk, "reviewStatus"),
      deleted ? /calendar event deleted/i : /calendar time changed/i,
    );
    assert.match(
      await read(desk, "reviewMessage"),
      /hold.*reminder.*stopped/is,
    );
    assert.match(await read(desk, "reviewCalendar"), /Cedar service visits/);
    const local = "Tuesday, January " + day + ", 2027 ";
    assert.equal(
      (await read(desk, "jobTime")).replace(/\s+/g, " "),
      local + "9:30 AM – 10:30 AM Eastern",
    );
    assert.equal(
      (await read(desk, "externalTime")).replace(/\s+/g, " "),
      deleted ? "Event deleted" : local + "10:30 AM – 11:30 AM Eastern",
    );
    checkSaved(dir, original, officeData, day);
    assert.deepEqual(errors, []);
  }
  async function restart(officeData, homeData, original) {
    for (const tab of context.pages()) await tab.close();
    await stop();
    await start();
    const page = await context.newPage();
    const desk = await context.newPage();
    const restored = await act(desk, office, "REVIEW");
    const masked = await act(page, home, "REVIEW");
    assert.deepEqual(restored, officeData);
    assert.deepEqual(masked, homeData);
    await inspect(
      page,
      desk,
      restored,
      masked,
      original,
      officeData.external.status,
    );
    return { page, desk };
  }

  try {
    await start();
    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === origin && !url.search) {
        if (req.method() === "GET") return route.continue();
        if (
          req.method() === "POST" &&
          ["/api" + home, "/api" + office].includes(url.pathname)
        ) {
          const body = req.postDataJSON();
          writes.push(body);
          if (body.action === "editEvent" && day === 12 && !lost) {
            lost = req;
            // Commit on the local server and lose only the browser response.
            const result = await route.fetch({ maxRedirects: 0 });
            committed = { status: result.status(), data: await result.json() };
            return route.abort();
          }
          return route.continue();
        }
      }
      errors.push("Unexpected " + req.method() + " " + url.pathname);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (tab) =>
      tab.on("pageerror", (e) => errors.push(e.message)),
    );
    context.on("requestfailed", (req) => {
      if (req !== lost) errors.push(req.url());
    });

    let page = await context.newPage();
    await act(page, home, "READY");
    let booked = await agree(page);
    if (day === 19) {
      await press(page, "changeTime");
      booked = await agree(page, true);
    }
    assert.equal(booked.move.moved, day === 19);
    assert.equal(Object.hasOwn(booked, "external"), false);
    assert.match(booked.reference, /^BN-[0-9A-F]{8}$/);
    for (const id of ["editEvent", "deleteEvent", "calendarReview"])
      assert(await field(page, id).isHidden(), id);

    let desk = await context.newPage();
    const original = await act(desk, office, "BOOKED");
    const { reference, records, version } = original;
    assert.equal(original.reference, booked.reference);
    assert.equal(original.version, booked.version);
    assert.equal(original.calendarName, "Cedar service visits");
    assert.deepEqual(original.external, observed(day, "MATCHED"));
    for (const receipt of Object.values(records)) {
      assert.equal(receipt.start, original.external.start);
      assert.equal(receipt.end, original.external.end);
      assert.equal(receipt.state, "BOOKED");
      assert.equal(receipt.reference, reference);
    }
    assert(await field(desk, "records").isVisible());
    assert(await field(desk, "deleteEvent").isVisible());
    assert(await field(desk, "editEvent").isVisible());
    checkSaved(dir, original, original, day);
    await capture(desk, "matched");

    // A missing edit response cannot leave the earlier confirmation on either screen.
    // The already open household should re-read without operator intervention.
    const [alert, result] = await Promise.all([
      readResult(page, home, "REVIEW", () => undefined),
      day === 12
        ? press(desk, "editEvent")
        : act(desk, office, "REVIEW", "editEvent"),
    ]);
    assert.deepEqual(writes.at(-1), {
      action: "editEvent",
      reference,
      version,
    });
    if (day === 12) {
      await field(desk, "error").waitFor();
      await screen(desk, "ERROR");
      assert.equal(committed?.status, 200);
      assert.match(
        await read(desk, "warning"),
        /don.t submit it again.*refresh/is,
      );
      await noConfirmation(desk);
      assert(await field(desk, "deleteEvent").isHidden());
      await capture(desk, "missing");
    } else {
      await inspect(page, desk, result, alert, original, "EDITED");
    }
    const edited = await act(desk, office, "REVIEW", "refresh");
    assert.deepEqual(edited, day === 12 ? committed.data : result);
    await inspect(page, desk, edited, alert, original, "EDITED");
    assert.deepEqual(await act(page, home, "REVIEW", "refresh"), alert);
    await capture(desk, "edited");
    await capture(page, "homeowner");

    // The discrepancy persists across restart. Deletion of the same external
    // event must not cancel the retained booking or send another reminder.
    ({ page, desk } = await restart(edited, alert, original));
    const [updated, deleted] = await Promise.all([
      readResult(page, home, "REVIEW", () => undefined),
      act(desk, office, "REVIEW", "deleteEvent"),
    ]);
    assert.notEqual(deleted.version, edited.version);
    assert.deepEqual(writes.at(-1), {
      action: "deleteEvent",
      reference,
      version: edited.version,
    });
    await inspect(page, desk, deleted, updated, original, "DELETED");
    await capture(desk, "deleted");
    assert.deepEqual(await act(desk, office, "REVIEW", "refresh"), deleted);
    assert.deepEqual(await act(page, home, "REVIEW", "refresh"), updated);
    await restart(deleted, updated, original);
    assert.deepEqual(
      writes.map((body) => body.action),
      [
        "verify",
        "confirm",
        ...(day === 19 ? ["move"] : []),
        "editEvent",
        "deleteEvent",
      ],
    );
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (touch ? "touch" : "keyboard") +
        " passed. Jan " +
        day +
        " edit and deletion surfaced in office. Open homeowner updated automatically. " +
        (day === 12
          ? "Lost reply recovered by GET. "
          : "Rescheduled time protected. ") +
        "Local records retained and email stopped across two restarts.",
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
