// Sprint 4. The original cancellation must never reach a replacement, even
// when a different tab is still showing the original confirmation prompt.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
const demo = "/cancel-demo/cedar-air";
const api = (key) => "/api" + demo + "/" + key;
const days = { open: "2027-02-16", lost: "2027-02-23", busy: "2027-03-02" };
const status = {
  CONFIRMED: "Confirmed",
  PENDING: "Cancellation pending",
  CANCELLED: "Canceled",
  REPLACED: "Replacement confirmed",
};
const referencePattern = /^BN-[0-9A-F]{8}$/;
function snapshot(data, key, state) {
  const { reference, replacement } = data;
  assert.match(reference, referencePattern);
  if (state === "REPLACED") {
    assert.match(replacement, referencePattern);
    assert.notEqual(reference, replacement);
  } else assert.equal(replacement, null);
  assert.deepEqual(data, {
    scenario: key,
    state,
    reference,
    replacement,
    attempts: state === "CONFIRMED" ? 0 : 1,
    available: state === "CANCELLED" && key !== "busy",
    visit: {
      company: "cedar-air",
      businessName: "Cedar & Air",
      serviceName: "Heating & cooling diagnostic",
      revision: 2,
      feeCents: 9900,
      timeZone: "America/New_York",
      start: days[key] + "T14:30:00.000Z",
      end: days[key] + "T15:30:00.000Z",
    },
  });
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
  context.setDefaultTimeout(6500);
  const dir = await mkdtemp(join(tmpdir(), "booknow-cancel-"));
  const cancelFile = join(dir, "visit.sqlite");
  const store = openSetupStore(":memory:");
  const before = store.list(CEDAR, "cedar-air");
  let server;
  async function start(port) {
    server = createSetupServer({ store, context: CEDAR, cancelFile }).listen(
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
  const both = Promise.withResolvers();
  const writes = [],
    errors = [];
  let conflictBody;
  let interrupted;
  try {
    await start(0);
    const port = server.address().port;
    const origin = "http://127.0.0.1:" + port;
    const restart = async () => {
      await stop();
      await start(port);
    };
    const assets = [
      "/setup.css",
      "/setup.js",
      "/visit.css",
      "/recovery.css",
      "/cancel.css",
      "/cancel.js",
    ];
    const setupReads = ["", "/catalog", "/services"].map(
      (s) => "/api" + setup + s,
    );
    const apiPaths = Object.keys(days).map(api);
    await context.route("**/*", async (route) => {
      const request = route.request();
      const { origin: host, pathname, search } = new URL(request.url());
      const get = request.method() === "GET";
      if (host === origin && !search) {
        if (
          get &&
          request.isNavigationRequest() &&
          [demo, setup].includes(pathname)
        )
          return route.continue();
        const from = new URL(request.frame().url()).pathname;
        if (
          get &&
          (assets.includes(pathname) ||
            (from === setup && setupReads.includes(pathname)))
        )
          return route.continue();
        if (from === demo && apiPaths.includes(pathname)) {
          if (get) return route.continue();
          if (request.method() === "POST") {
            const { action } = request.postDataJSON();
            writes.push([pathname, action]);
            if (action === "replace") {
              // Force both tabs to commit to their own independent submission.
              if (writes.filter(([, kind]) => kind === "replace").length === 2)
                both.resolve();
              await both.promise;
              // The app intentionally doesn't read failed response bodies.
              // Capture the losing server response before the browser drops it.
              const reply = await route.fetch({ maxRedirects: 0 });
              if (reply.status() === 409) conflictBody = await reply.json();
              return route.fulfill({ response: reply });
            }
            if (
              pathname === api("busy") &&
              action === "cancel" &&
              !interrupted
            ) {
              // The calendar and office really saved it. The browser receives
              // only part of the response and must hide the old confirmation.
              const reply = await route.fetch({ maxRedirects: 0 });
              interrupted = await reply.json();
              return route.fulfill({ response: reply, body: "{" });
            }
            return route.continue();
          }
        }
      }
      errors.push("Unexpected " + request.method() + " " + pathname);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (tab) => {
      tab.on("pageerror", (e) => errors.push(e.message));
      tab.on("console", (message) => {
        if (
          message.type() === "error" &&
          !/Failed to load resource.*409/.test(message.text())
        )
          errors.push(message.text());
      });
    });
    context.on("requestfailed", (r) => errors.push(r.method() + " failed"));
    context.on("response", (r) => {
      if (!r.ok() && !(r.url() === origin + api("open") && r.status() === 409))
        errors.push(r.status() + " " + r.url());
    });

    const page = await context.newPage();
    const at = (tab, id) => tab.locator("#" + id);
    const press = (tab, id) =>
      mobile
        ? at(tab, id).tap()
        : at(tab, id).press(id === "accepted" ? "Space" : "Enter");
    const focus = async (tab, id) =>
      assert.equal(await tab.locator(":focus").getAttribute("id"), id);
    const original = new Map();
    const intents = new Set();

    async function view(tab, key, state, data) {
      await tab
        .locator(
          '#sample[data-scenario="' +
            key +
            '"][data-state="' +
            state +
            '"][aria-busy="false"]',
        )
        .waitFor();
      assert.deepEqual(errors, []);
      assert.equal(await at(tab, key).getAttribute("aria-pressed"), "true");
      assert(
        await tab
          .locator("html")
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
        width + "px overflow",
      );
      assert.deepEqual(
        await tab.evaluate(async () => [
          globalThis.sessionStorage.length,
          globalThis.localStorage.length,
          await globalThis.indexedDB.databases(),
          await globalThis.caches.keys(),
        ]),
        [0, 0, [], []],
      );
      assert.deepEqual(await context.cookies(), []);
      if (state === "ERROR") {
        assert(await tab.getByRole("alert").isVisible());
        await focus(tab, "error");
        assert(await at(tab, "panel").isHidden());
        assert(await at(tab, "refresh").isEnabled());
        assert.doesNotMatch(
          await tab.locator("body").innerText(),
          /BN-[A-F0-9]{8}/,
        );
        return;
      }
      snapshot(data, key, state);
      if (!original.has(key)) original.set(key, data.reference);
      assert.equal(data.reference, original.get(key));
      const text = (id) => at(tab, id).innerText();
      assert.equal(await text("status"), status[state]);
      assert.equal(await at(tab, "status").getAttribute("role"), "status");
      assert.equal(await text("reference"), data.reference);
      assert.equal(await text("attempts"), String(data.attempts));
      assert.equal(await text("service"), data.visit.serviceName);
      assert.equal(
        await text("date"),
        new Intl.DateTimeFormat("en-US", {
          dateStyle: "full",
          timeZone: data.visit.timeZone,
        }).format(new Date(data.visit.start)),
      );
      assert.match(await text("time"), /9:30\s*AM.*10:30\s*AM.*Eastern/is);
      assert.match(await text("fee"), /\$99\b/);
      assert.equal(
        await text("availability"),
        state === "PENDING"
          ? "On hold"
          : state === "CANCELLED"
            ? data.available
              ? "Available"
              : "Unavailable"
            : "Booked",
      );
      assert.equal(await at(tab, "cancel").isVisible(), state === "CONFIRMED");
      assert(await at(tab, "confirm").isHidden());
      assert.equal(await at(tab, "check").isVisible(), state === "PENDING");
      if (state === "PENDING") {
        assert.match(await text("message"), /wait before booking again/i);
        assert.match(await text("officeMessage"), /holding this time/i);
      }
      assert.equal(await at(tab, "replace").isVisible(), data.available);
      if (data.available) {
        assert(
          await tab
            .getByRole("checkbox", { name: /\$99 diagnostic fee/ })
            .isVisible(),
        );
        assert(!(await at(tab, "accepted").isChecked()));
        assert(await at(tab, "replace").isDisabled());
      }
      assert.equal(
        await at(tab, "replacement").isVisible(),
        state === "REPLACED",
      );
      if (state === "REPLACED")
        assert.equal(await text("replacement"), data.replacement);
    }

    async function act(tab, key, state, trigger, action) {
      const [reply] = await Promise.all([
        tab.waitForResponse(origin + api(key)),
        trigger(),
      ]);
      const request = reply.request();
      assert.equal(request.method(), action ? "POST" : "GET");
      assert.equal(reply.headers()["cache-control"], "no-store");
      if (action) {
        const reference = original.get(key);
        const body = request.postDataJSON();
        if (action === "replace") {
          const { intent } = body;
          assert.match(
            intent,
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
          );
          assert(!intents.has(intent));
          intents.add(intent);
          assert.deepEqual(body, {
            action,
            reference,
            intent,
            revision: 2,
            accepted: true,
          });
        } else assert.deepEqual(body, { action, reference });
      }
      const conflict = action === "replace" && reply.status() === 409;
      if (conflict) {
        assert.deepEqual(conflictBody, { code: "OCCUPIED" });
        state = "ERROR";
      } else assert.equal(reply.status(), 200);
      const data = state === "ERROR" ? null : await reply.json();
      await view(tab, key, state, data);
      if (action && data) await focus(tab, "status");
      return data;
    }
    const read = (
      key,
      state,
      trigger = () => press(page, "refresh"),
      tab = page,
    ) => act(tab, key, state, trigger);
    const choose = (key, state = "CONFIRMED") =>
      read(key, state, () => press(page, key));
    const submit = (tab, key, state) =>
      act(tab, key, state, () => press(tab, "confirm"), "cancel");
    async function review(tab) {
      const count = writes.length;
      await press(tab, "cancel");
      await focus(tab, "keep");
      assert(
        await tab
          .getByRole("button", { name: "Keep visit", exact: true })
          .isVisible(),
      );
      assert(
        await tab
          .getByRole("button", { name: "Yes, cancel visit", exact: true })
          .isVisible(),
      );
      assert(
        await tab
          .locator("html")
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
      );
      assert.equal(writes.length, count);
    }
    async function agree(tab) {
      assert(await at(tab, "replace").isDisabled());
      await press(tab, "accepted");
      assert(await at(tab, "replace").isEnabled());
    }
    async function invalidRead(data) {
      await page.route(
        origin + api(data.scenario),
        (route) =>
          route.fulfill({
            headers: { "Cache-Control": "no-store" },
            json: data,
          }),
        { times: 1 },
      );
      await read(data.scenario, "ERROR");
    }
    async function capture(tab, size) {
      if (!output) return;
      await tab.mouse.move(1, 1);
      await tab.screenshot({
        path: join(output, "cancel-" + size + ".png"),
        fullPage: true,
        animations: "disabled",
      });
    }

    // Two-step confirmation must let the homeowner back out with no write.
    const booked = await read("open", "CONFIRMED", () =>
      page.goto(origin + demo),
    );
    await review(page);
    await press(page, "keep");
    await focus(page, "cancel");
    assert.deepEqual(
      await read("open", "CONFIRMED", () => page.reload()),
      booked,
    );
    assert.deepEqual(writes, []);

    const settings = await context.newPage();
    await settings.goto(origin + setup);
    const link = settings.getByRole("link", {
      name: /Cancel a Cedar & Air test visit/,
    });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), demo);
    assert.match(await link.getAttribute("rel"), /noopener/);
    const [stale] = await Promise.all([
      context.waitForEvent("page"),
      press(settings, "cancelDemo"),
    ]);
    await stale.waitForURL(origin + demo);
    await view(stale, "open", "CONFIRMED", booked);
    await settings.close();
    await review(stale);

    await review(page);
    const restored = await submit(page, "open", "CANCELLED");
    if (!mobile) await capture(page, 1440);
    await agree(page);
    await choose("lost");
    await review(page);
    // A different scenario must discard an unsubmitted cancellation and never
    // inherit the first visit's consent to a replacement.
    assert.deepEqual(await choose("open", "CANCELLED"), restored);
    assert.deepEqual(writes, [[api("open"), "cancel"]]);
    const other = await context.newPage();
    assert.deepEqual(
      await read("open", "CANCELLED", () => other.goto(origin + demo), other),
      restored,
    );
    const tabs = [page, other];
    await Promise.all(tabs.map(agree));
    const results = await Promise.all(
      tabs.map((tab) =>
        act(tab, "open", "REPLACED", () => press(tab, "replace"), "replace"),
      ),
    );
    assert.equal(results.filter(Boolean).length, 1);
    const winner = results.find(Boolean);
    assert.equal(intents.size, 2);
    // The stale confirmation prompt still names the original booking.
    assert.deepEqual(await submit(stale, "open", "REPLACED"), winner);
    await stale.close();
    await other.close();
    await restart();
    assert.deepEqual(
      await read("open", "REPLACED", () => page.reload()),
      winner,
    );
    if (!mobile) {
      if (output) {
        await page.setViewportSize({ width: 390, height: 844 });
        await view(page, "open", "REPLACED", winner);
        await capture(page, 390);
        await page.setViewportSize({ width, height });
      }
      await invalidRead({ ...winner, replacement: winner.reference });
      await invalidRead(restored);
      assert.deepEqual(await read("open", "REPLACED"), winner);
    }
    await choose("lost");
    await review(page);
    const held = await submit(page, "lost", "PENDING");
    assert.deepEqual(await read("lost", "PENDING"), held);
    if (width === 320) await capture(page, 320);
    await restart();
    assert.deepEqual(await read("lost", "PENDING", () => page.reload()), held);
    await invalidRead({ ...held, available: true });
    assert.deepEqual(await read("lost", "PENDING"), held);
    const verified = await act(
      page,
      "lost",
      "CANCELLED",
      () => press(page, "check"),
      "check",
    );
    assert(verified.available);

    await choose("busy");
    await review(page);
    await submit(page, "busy", "ERROR");
    snapshot(interrupted, "busy", "CANCELLED");
    const unavailable = await read("busy", "CANCELLED");
    assert.deepEqual(unavailable, interrupted);
    assert.match(await at(page, "officeMessage").innerText(), /travel/i);
    assert.equal(new Set([...original.values(), winner.replacement]).size, 4);
    await restart();
    assert.deepEqual(
      await read("busy", "CANCELLED", () => page.reload()),
      unavailable,
    );
    assert.deepEqual(await choose("open", "REPLACED"), winner);
    assert.deepEqual(await choose("lost", "CANCELLED"), verified);
    assert.deepEqual(writes, [
      [api("open"), "cancel"],
      [api("open"), "replace"],
      [api("open"), "replace"],
      [api("open"), "cancel"],
      [api("lost"), "cancel"],
      [api("lost"), "check"],
      [api("busy"), "cancel"],
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(store.list(CEDAR, "cedar-air"), before);
    console.log(
      width +
        "px passed. One replacement survived a stale cancellation. Missing reply held until checked. Travel conflict stayed unavailable.",
    );
  } finally {
    both.resolve();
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
    [390, 844],
    [320, 720],
  ])
    await exercise(browser, width, height);
} finally {
  await browser.close();
}
