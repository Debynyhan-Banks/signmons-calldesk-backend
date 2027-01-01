// Test the complete reminder flow on loopback with one disposable SQLite file
// per size. The allowlist below also catches accidental message requests.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

const setup = "/setup/cedar-air";
const demo = "/reminder-demo/cedar-air";
const api = (plan) => "/api" + demo + "/" + plan;
const scheduled = "SCHEDULED",
  stopped = "STOPPED";

// Dates are deliberately independent of the sample scheduler. The user is
// in a different time zone from the crew and the test crosses a month.
const email = (day, state = scheduled) => ({
  channel: "email",
  due: "2027-" + day + "T14:30:00.000Z",
  state,
});
const text = (day, state = scheduled) => ({
  ...email(day, state),
  channel: "text",
});
const basic = {
  plan: "basic",
  email: true,
  text: false,
  moved: false,
  reminders: [email("01-11")],
  followUp: "NONE",
};
const plus = { ...basic, plan: "plus", reminders: [email("01-25")] };
const enabled = {
  ...plus,
  text: true,
  reminders: [email("01-25"), text("01-25")],
};
const history = [email("01-25", stopped), text("01-25", stopped)];
const moved = {
  ...enabled,
  moved: true,
  reminders: [...history, email("02-01"), text("02-01")],
};

function records(file, plan) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db
      .prepare(
        "SELECT reference, version, email, text, moved FROM reminder_visits WHERE plan=?",
      )
      .get(plan);
    const reminders = db
      .prepare(
        "SELECT channel,due,state FROM reminders WHERE plan=? ORDER BY due,channel",
      )
      .all(plan);
    return {
      ...row,
      plan,
      email: !!row.email,
      text: !!row.text,
      moved: !!row.moved,
      reminders: reminders.map((r) => ({ ...r })),
    };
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
  const dir = await mkdtemp(join(tmpdir(), "booknow-reminder-"));
  const reminderFile = join(dir, "reminder.sqlite");
  const store = openSetupStore(":memory:");
  const before = store.list(CEDAR, "cedar-air");
  let server;
  async function start(port) {
    server = createSetupServer({ store, context: CEDAR, reminderFile }).listen(
      port,
      "127.0.0.1",
    );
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
    const reads = [
      demo,
      setup,
      "/reminder.js",
      "/reminder.css",
      "/visit.css",
      "/setup.css",
      "/setup.js",
      ...["", "/catalog", "/services"].map((s) => "/api" + setup + s),
    ];
    const errors = [],
      writes = [];
    const isAPI = (url) =>
      [origin + api("basic"), origin + api("plus")].includes(url);
    let loseReply = false,
      lastWrite;
    const expected = [];
    await context.route("**/*", async (route) => {
      const req = route.request();
      const { origin: host, pathname, search } = new URL(req.url());
      if (
        host === origin &&
        !search &&
        req.method() === "GET" &&
        reads.includes(pathname)
      )
        return route.continue();
      if (req.frame().url() === origin + demo && isAPI(req.url())) {
        if (req.method() === "GET") return route.continue();
        if (req.method() === "POST") {
          writes.push({ path: pathname, body: req.postDataJSON() });
          // The page need not consume the body on HTTP 409. Read it
          // before Chromium can discard it, then pass the reply through.
          const response = await route.fetch({ maxRedirects: 0 });
          lastWrite = await response.json();
          if (loseReply) {
            loseReply = false;
            return route.fulfill({ response, body: "{" });
          }
          return route.fulfill({ response });
        }
      }
      errors.push("Unexpected " + req.method() + " " + pathname);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (tab) => {
      tab.on("pageerror", (e) => errors.push(e.message));
      tab.on("console", (m) => {
        if (
          m.type() === "error" &&
          !/Failed to load resource.*409/.test(m.text())
        )
          errors.push(m.text());
      });
    });
    context.on("requestfailed", (r) => errors.push(r.method() + " failed"));
    context.on("response", (r) => {
      if (!r.ok() && !(isAPI(r.url()) && r.status() === 409))
        errors.push(r.status() + " " + r.url());
      if (isAPI(r.url()) && r.headers()["cache-control"] !== "no-store")
        errors.push("Missing no-store");
    });

    const press = (locator) =>
      mobile ? locator.tap() : locator.press("Enter");
    const focused = async (locator) =>
      assert(
        await locator.evaluate((el) => el === el.ownerDocument.activeElement),
        locator.toString() + " should have focus",
      );
    async function screen(tab, size) {
      assert.deepEqual(errors, []);
      assert.equal(tab.url(), origin + demo);
      // Check the content containers separately to catch clipping inside main.
      assert.deepEqual(
        await tab
          .locator(
            "html, header, main, h1, #reminders, li, label, section, nav, button, form",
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
      assert.deepEqual(await context.cookies(), []);
      assert.deepEqual(
        await tab.evaluate(async () => [
          globalThis.localStorage.length,
          globalThis.sessionStorage.length,
          await globalThis.indexedDB.databases(),
          await globalThis.caches.keys(),
        ]),
        [0, 0, [], []],
      );
      if (output && size === width) {
        await tab.mouse.move(1, 1);
        await tab.screenshot({
          path: join(output, "reminder-" + size + ".png"),
          fullPage: true,
          animations: "disabled",
        });
      }
      return tab.locator("body").innerText();
    }

    const get = (tab, id) => tab.locator("#" + id);
    const toggle = (tab, id) =>
      mobile ? get(tab, id).tap() : get(tab, id).press("Space");
    const settled = (tab) => tab.locator('main[aria-busy="false"]').waitFor();
    async function errorView(tab) {
      const alert = tab.getByRole("alert");
      await alert.waitFor();
      await focused(alert);
      assert(await get(tab, "refresh").isEnabled());
      for (const id of ["save", "reset", "move", "reference"])
        assert(await get(tab, id).isHidden());
      await screen(tab);
    }
    async function verify(tab, state, size) {
      await settled(tab);
      const { plan, moved, email, text, reminders, followUp } = state;
      const saved = records(reminderFile, plan);
      const { reference, version } = saved;
      assert.match(reference, /^BN-[A-F0-9]{8}$/);
      assert.deepEqual(saved, {
        reference,
        version,
        plan,
        moved,
        email,
        text,
        reminders,
      });
      const visit =
        plan === "basic"
          ? moved
            ? "January 19"
            : "January 12"
          : moved
            ? "February 2"
            : "January 26";
      assert.equal(await get(tab, "reference").innerText(), reference);
      assert.equal(
        await get(tab, "date").innerText(),
        "Tuesday, " + visit + ", 2027",
      );
      assert.match(
        await get(tab, "time").innerText(),
        /9:30\s*AM.*10:30\s*AM.*Eastern/i,
      );
      assert.match(await get(tab, "booking").innerText(), /Booked/i);
      assert.equal(await get(tab, plan).getAttribute("aria-pressed"), "true");
      assert.equal(await get(tab, "email").isChecked(), email);
      assert.equal(await get(tab, "text").isVisible(), plan === "plus");
      if (plan === "plus")
        assert.equal(await get(tab, "text").isChecked(), text);
      assert(await get(tab, "save").isDisabled());
      assert.equal(await get(tab, "move").isVisible(), !moved);
      const rows = tab.locator("#reminders > li");
      assert.equal(await rows.count(), reminders.length);
      for (const { channel, due, state } of reminders) {
        const row = rows.and(
          tab.locator(
            '[data-channel="' + channel + '"][data-due="' + due + '"]',
          ),
        );
        assert.equal(await row.getAttribute("data-state"), state);
        const line = await row.innerText();
        assert.match(line, new RegExp(channel, "i"));
        assert.match(line, new RegExp(state.replace("_", " "), "i"));
        const date = new Date(due).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          timeZone: "America/New_York",
        });
        assert(line.includes(date), line);
        assert.match(line, /9:30\s*AM Eastern/i);
        assert.equal(
          await row.locator("button:visible").count(),
          state === scheduled ? 2 : 0,
        );
      }
      assert.equal(await get(tab, "followUp").isVisible(), followUp !== "NONE");
      if (followUp !== "NONE") {
        const flag = await get(tab, "followUp").innerText();
        assert.match(flag, /office follow.up/i);
        assert.match(
          flag,
          followUp === "FAILED" ? /delivery failed/i : /no reply/i,
        );
        assert.match(flag, /stays booked/i);
      }
      assert.deepEqual(writes, expected);
      await screen(tab, size);
      return saved;
    }
    const settings = await context.newPage();
    await settings.goto(origin + setup);
    const link = get(settings, "reminderDemo");
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), demo);
    assert.match(await link.getAttribute("rel"), /noopener/);
    const [page] = await Promise.all([
      context.waitForEvent("page"),
      press(link),
    ]);
    await page.waitForURL(origin + demo);
    const original = await verify(page, basic, 1440);
    await settings.close();

    async function command(tab, snapshot, fields, status = 200) {
      const path = api(snapshot.plan);
      const body = { ...fields, version: snapshot.version };
      expected.push({ path, body });
      const button = fields.channel
        ? tab.locator(
            '#reminders [data-channel="' +
              fields.channel +
              '"][data-state="SCHEDULED"] .' +
              fields.action,
          )
        : get(tab, fields.action);
      const [response] = await Promise.all([
        tab.waitForResponse(origin + path),
        press(button),
      ]);
      assert.equal(response.status(), status);
      await settled(tab);
      assert.deepEqual(writes, expected);
      return lastWrite;
    }
    async function mutate(snapshot, fields, next, size) {
      const reply = await command(page, snapshot, fields);
      await focused(get(page, "result"));
      const saved = await verify(page, next, size);
      assert.notEqual(snapshot.version, saved.version);
      assert.equal(
        saved.reference === snapshot.reference,
        fields.action !== "reset",
      );
      assert.equal(reply.version, saved.version);
      assert.equal(reply.status, "BOOKED");
      assert.equal(reply.followUp, next.followUp);
      assert.deepEqual(reply.reminders, next.reminders);
      return saved;
    }
    async function choose(tab, plan) {
      await Promise.all([
        tab.waitForResponse(origin + api(plan)),
        press(get(tab, plan)),
      ]);
      await settled(tab);
      await focused(get(tab, plan));
    }
    const preferences = (text, email = true) => ({
      action: "save",
      email,
      text,
    });
    const outcome = (action, { channel, due }) => ({ action, due, channel });

    // Basic can decline email without gaining SMS access. A dirty form
    // cannot leak unsaved preferences into the other plan.
    await toggle(page, "email");
    assert(await get(page, "plus").isDisabled());
    await press(get(page, "discard"));
    await verify(page, basic);
    await toggle(page, "email");
    const paused = {
      ...basic,
      email: false,
      reminders: [email("01-11", stopped)],
    };
    const off = await mutate(original, preferences(false, false), paused);
    await page.reload();
    await verify(page, paused);

    await choose(page, "plus");
    const initial = await verify(page, plus);
    assert.notEqual(initial.reference, off.reference);
    await toggle(page, "text");
    if (!mobile) {
      await page.keyboard.press("Tab");
      await focused(get(page, "save"));
    }
    const active = await mutate(initial, preferences(true), enabled, 390);

    // A second tab attempts to report a text failure after opt-out.
    const stale = await context.newPage();
    await stale.goto(origin + demo);
    await verify(stale, paused);
    await choose(stale, "plus");
    await verify(stale, enabled);
    await toggle(page, "text");
    const optedOut = {
      ...plus,
      reminders: [email("01-25"), text("01-25", stopped)],
    };
    const stoppedText = await mutate(active, preferences(false), optedOut);
    const conflict = await command(
      stale,
      active,
      outcome("fail", text("01-25")),
      409,
    );
    assert.deepEqual(conflict, { code: "STALE" });
    await errorView(stale);
    await press(get(stale, "refresh"));
    await verify(stale, optedOut);
    await stale.close();

    // Explicit opt-in and then a change of time must retire both old jobs.
    await toggle(page, "text");
    const restored = await mutate(stoppedText, preferences(true), enabled);
    const afterMove = await mutate(restored, { action: "move" }, moved);
    const missing = {
      ...moved,
      followUp: "NO_REPLY",
      reminders: [...history, email("02-01"), text("02-01", "NO_REPLY")],
    };
    const flagged = await mutate(
      afterMove,
      outcome("noReply", text("02-01")),
      missing,
      320,
    );

    // Corrupt the response after the write. The only recovery should be
    // a read. A restart must keep the visit and both terminal outcomes.
    loseReply = true;
    const failed = {
      ...moved,
      followUp: "FAILED",
      reminders: [
        ...history,
        email("02-01", "FAILED"),
        text("02-01", "NO_REPLY"),
      ],
    };
    await command(page, flagged, outcome("fail", email("02-01")));
    await errorView(page);
    await stop();
    await start(port);
    await press(get(page, "refresh"));
    await get(page, "result").waitFor();
    await focused(get(page, "result"));
    const recovered = await verify(page, failed);
    assert.equal(recovered.reference, active.reference);
    assert.notEqual(recovered.version, flagged.version);
    assert.deepEqual(records(reminderFile, "basic"), off);
    assert.match(await get(page, "followUp").innerText(), /no reply/i);
    // An impossible read must not surface a scheduled reminder, even
    // when the response reports success.
    await page.route(
      origin + api("plus"),
      (route) =>
        route.fulfill({
          headers: { "Cache-Control": "no-store" },
          json: {
            ...lastWrite,
            reminders: [text("01-25"), ...lastWrite.reminders],
          },
        }),
      { times: 1 },
    );
    await press(get(page, "refresh"));
    await errorView(page);
    await choose(page, "basic");
    await verify(page, paused);
    await choose(page, "plus");
    await verify(page, failed);

    // A fresh Plus example should have no text permission or old outcome.
    await mutate(recovered, { action: "reset" }, plus);
    await choose(page, "basic");
    await verify(page, paused);
    assert.deepEqual(store.list(CEDAR, "cedar-air"), before);
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px passed. Email and text preferences, stale tab, move, no reply, lost failure response, restart and reset. No messages.",
    );
  } finally {
    await context.close();
    await stop();
    store.close();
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
