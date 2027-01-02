// Use a separate pair of disposable SQLite office ledgers at each viewport.
// The browser only gets an operator summary. Check the underlying rows here.
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { openOperations } from "./operations-preview.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
let shots;
if (process.env.BOOKNOW_OPS_SHOTS === "1") {
  const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  shots = await mkdtemp(join(scratch, "ops-qa-"));
  console.log(shots);
}

const steps = [
  ["ready", "misroute", /switch.*overflow/i],
  ["alert", "pause", /pause.*Cedar/i],
  ["paused", "escalate", /escalate.*backup/i],
  ["escalated", "acknowledge", /acknowledge.*backup/i],
  ["acknowledged", "rollback", /restore.*Cedar/i],
  ["restored", "verify", /verify.*offices/i],
  ["verified", "resume", /resume.*Cedar/i],
  ["resolved"],
];
const trail = ["detected", ...steps.slice(2).map(([stage]) => stage)];
const privateData =
  /Casey Reed|Robin Vale|@[a-z]|\b(?:BN|RQ)-[0-9a-f]{8}\b|\b(?:44113|60601|246810)\b|\$[0-9]|2027-01-|(?:cedar|maple)-(?:connection|calendar-owner)|crew-1|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i;

function rows(dir, file, tables) {
  const db = new DatabaseSync(join(dir, file), { readOnly: true });
  try {
    return Object.fromEntries(
      tables.map((table) => [
        table,
        db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all(),
      ]),
    );
  } finally {
    db.close();
  }
}

function ledgers(dir) {
  const tables = [
    "journey",
    "bookings",
    "jobs",
    "calendar_events",
    "calendar_destination",
  ];
  return {
    cedar: rows(dir, "cedar-air.sqlite.a", [
      ...tables,
      "external_events",
      "visit_reminders",
    ]),
    maple: rows(dir, "maple-air.sqlite.c", tables),
  };
}

function checkOffices(dir) {
  const original = ledgers(dir);
  const { cedar, maple } = original;
  assert.equal(cedar.journey.length, 1);
  const [visit] = cedar.journey;
  assert.equal(visit.state, "BOOKED");
  assert.match(visit.reference, /^BN-[A-F0-9]{8}$/);
  for (const table of [
    "bookings",
    "jobs",
    "calendar_events",
    "external_events",
  ]) {
    const [row] = cedar[table];
    assert.equal(cedar[table].length, 1);
    assert.equal(row.reference, visit.reference);
    assert.equal(row.jobId, visit.jobId);
    if (table !== "jobs") assert.equal(row.eventId, visit.eventId);
    assert.equal(row.start, "2027-01-12T14:30:00.000Z");
    if (table !== "external_events") {
      assert.equal(row.state, "BOOKED");
      assert.equal(row.feeCents, 9900);
    }
  }
  assert.equal(cedar.external_events[0].deleted, 0);
  assert.equal(cedar.external_events[0].calendarId, "cedar-main");
  assert.equal(cedar.calendar_destination.length, 1);
  assert.equal(cedar.calendar_destination[0].eventId, visit.eventId);
  assert.equal(cedar.calendar_destination[0].calendarId, "cedar-main");
  assert.equal(cedar.visit_reminders.length, 1);
  assert.equal(cedar.visit_reminders[0].reference, visit.reference);
  assert.equal(cedar.visit_reminders[0].state, "SCHEDULED");
  assert.equal(cedar.visit_reminders[0].due, "2027-01-11T14:30:00.000Z");
  assert.equal(maple.journey[0].state, "APPROVED");
  assert.match(maple.journey[0].requestId, /^RQ-[A-F0-9]{8}$/);
  assert.equal(maple.journey[0].reference, null);
  for (const [table, records] of Object.entries(maple))
    assert.equal(records.length, table === "journey" ? 1 : 0, table);

  const setup = () =>
    rows(dir, "setup.sqlite", ["comparison_offices", "calendar_bindings"]);
  const forMaple = (row) => row.company === "maple-air";
  const initial = setup();
  return (calendar, paused, changes) => {
    assert.deepEqual(ledgers(dir), original);
    const { comparison_offices: offices, calendar_bindings: bindings } =
      setup();
    assert.deepEqual(
      offices.filter(forMaple),
      initial.comparison_offices.filter(forMaple),
    );
    assert.deepEqual(
      bindings.filter(forMaple),
      initial.calendar_bindings.filter(forMaple),
    );
    assert.equal(bindings.length, initial.calendar_bindings.length + changes);
    const active = bindings.filter((row) => row.active && row.connected);
    assert.deepEqual(active.map((row) => row.calendarId).sort(), [
      calendar,
      "maple-overflow",
    ]);
    assert.equal(offices.find(forMaple).paused, 0);
    assert.equal(
      offices.find((row) => row.company === "cedar-air").paused,
      Number(paused),
    );
  };
}

async function exercise(browser, width, height, loseReply) {
  const touch = width < 600;
  const run = await openOperations();
  let context;
  try {
    const { dir, url } = run;
    const checkSaved = checkOffices(dir);
    const origin = new URL(url).origin;
    const api = origin + "/api/operations";
    const allowed = [
      url,
      origin + "/operations.css",
      origin + "/operations.js",
    ];
    const errors = [],
      calls = [],
      expected = [];
    let lost, saved, currentVersion;
    context = await browser.newContext({
      viewport: { width, height },
      isMobile: touch,
      hasTouch: touch,
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    context.setDefaultTimeout(6000);
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected socket");
      return socket.close();
    });
    await context.route("**/*", async (route) => {
      const req = route.request();
      const get = req.method() === "GET";
      if (get && allowed.includes(req.url())) return route.continue();
      if (req.url() !== api || (!get && req.method() !== "POST")) {
        errors.push(req.url());
        return route.abort();
      }
      const body = get ? null : req.postDataJSON();
      const action = get ? "read" : body.action;
      if (
        !get &&
        (Object.keys(body).length !== 2 || body.version !== currentVersion)
      )
        errors.push("Unexpected action payload");
      calls.push(action);
      if (loseReply && action === "rollback" && !lost) {
        // The office has already saved the change before its reply is lost.
        lost = req;
        saved = await route.fetch({ maxRedirects: 0 });
        return route.abort();
      }
      return route.continue();
    });
    context.on("requestfailed", (req) => {
      if (req !== lost) errors.push(req.url());
    });
    context.on("response", (response) => {
      if (!response.ok() || response.headers()["cache-control"] !== "no-store")
        errors.push(response.url());
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    const field = (id) => page.locator("#" + id);
    async function activate(id) {
      const button = field(id);
      assert((await button.isVisible()) && (await button.isEnabled()), id);
      if (touch) return button.tap();
      for (let i = 0; i < 5; i++) {
        if (await page.locator("#" + id + ":focus").count())
          return page.keyboard.press("Enter");
        await page.keyboard.press("Tab");
      }
      assert.fail("Unreachable by keyboard: " + id);
    }
    async function view(stage) {
      await page.locator('#main[data-stage="' + stage + '"]').waitFor();
      if (stage !== "ready")
        await page
          .locator((stage === "error" ? "#error" : "#title") + ":focus")
          .waitFor();
      assert.doesNotMatch(await page.locator("body").innerHTML(), privateData);
      assert.deepEqual(
        await page
          .locator("html,main,section,h1,h2,h3,p,button,li,dd,article")
          .evaluateAll((nodes) =>
            nodes
              .filter(
                (el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1,
              )
              .map((el) => el.id || el.tagName),
          ),
        [],
        width + "px overflow at " + stage,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(calls, expected);
      if (
        shots &&
        loseReply &&
        ["alert", "escalated", "error", "resolved"].includes(stage)
      )
        await page.screenshot({
          path: join(shots, "t29-" + stage + "-" + width + ".png"),
          fullPage: true,
          animations: "disabled",
        });
    }

    let reply = page.waitForResponse(api);
    expected.push("read");
    await page.goto(url);
    for (const [index, [stage, action, label]] of steps.entries()) {
      const paused = index >= 2 && index < 7;
      const calendar =
        index >= 1 && index < 5 ? "cedar-overflow" : "cedar-main";
      const changes = index >= 5 ? 2 : index > 0 ? 1 : 0;
      if (loseReply && stage === "restored") {
        await view("error");
        for (const id of ["next", "records", "support"])
          assert(await field(id).isHidden(), id);
        assert.match(
          await field("hint").innerText(),
          /refresh.*check.*offices/i,
        );
        assert(saved.ok());
        checkSaved(calendar, paused, changes);
        expected.push("read");
        reply = page.waitForResponse(api);
        await activate("refresh");
      }
      const summary = await (await reply).json();
      if (loseReply && stage === "restored")
        assert.deepEqual(summary, await saved.json());
      const { version, ...data } = summary;
      assert.match(version, /^[a-f0-9-]{36}$/);
      assert.notEqual(version, currentVersion);
      currentVersion = version;
      assert.deepEqual(data, {
        stage,
        calendar,
        paused,
        visit: "matched",
        request: "preserved",
        trail: trail.slice(0, index),
      });
      await view(stage);
      checkSaved(calendar, paused, changes);
      assert.match(await field("cedar").innerText(), /1 confirmed visit/i);
      assert.match(
        await field("maple").innerText(),
        /1 approved request.*no time reserved/is,
      );
      if (stage === "alert") {
        const alert = await field("step").innerText();
        assert.match(alert, /wrong calendar.*primary support/is);
        assert.doesNotMatch(alert, /Maple|approved request/i);
      }
      if (stage === "escalated")
        assert.match(
          await field("trail").innerText(),
          /primary.*missed.*backup.*assigned/is,
        );
      if (stage === "acknowledged")
        assert.match(
          await field("trail").innerText(),
          /backup support acknowledged/i,
        );
      assert.equal(
        await field("calendar").innerText(),
        calendar === "cedar-main" ? "Cedar service visits" : "Cedar overflow",
      );
      assert.equal(
        await field("bookings").innerText(),
        paused ? "Paused" : "Open",
      );
      assert.equal(await page.locator("#trail li").count(), index);
      if (!action) {
        assert(await field("next").isHidden());
        break;
      }
      assert.match(await field("next").innerText(), label);
      expected.push(action);
      if (!loseReply || action !== "rollback")
        reply = page.waitForResponse(api);
      await activate("next");
    }
    console.log(
      width +
        "px " +
        (touch ? "touch" : "keyboard") +
        " passed. One Cedar pause, backup acknowledgement, rollback " +
        (loseReply ? "recovered by read" : "confirmed") +
        ", verification and resume. Both saved ledgers unchanged.",
    );
  } finally {
    try {
      await context?.close();
    } finally {
      await run.close();
    }
  }
}

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH,
});
try {
  for (const [width, height, loseReply] of [
    [1440, 900, false],
    [768, 1024, false],
    [390, 844, false],
    [320, 720, false],
    [1440, 900, true],
    [390, 844, true],
  ])
    await exercise(browser, width, height, loseReply);
} finally {
  await browser.close();
}
