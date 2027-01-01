// Synthetic crew days only. Restart the preview with its independent office
// and calendar files, then read the same held visits before any recovery.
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
const demo = "/recovery-demo/cedar-air";
const pathFor = (scenario) => "/api" + demo + "/" + scenario;
const days = {
  timeout: "2027-01-19",
  changed: "2027-01-26",
  save: "2027-02-02",
  unknown: "2027-02-09",
};
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function verifySnapshot(data, scenario, state, checks) {
  const day = days[scenario];
  const held = ["PENDING", "CONFIRMED"].includes(state);
  const { reference, jobId, eventId } = data;
  if (held) assert.match(reference, /^BN-[0-9A-F]{8}$/);
  if (state === "CONFIRMED") {
    assert.match(jobId, uuid);
    assert.match(eventId, uuid);
    assert.notEqual(jobId, eventId);
  }
  assert.deepEqual(data, {
    scenario,
    state,
    checks,
    held,
    attempts: held ? 1 : 0,
    reference: held ? reference : null,
    jobId: state === "CONFIRMED" ? jobId : null,
    eventId: state === "CONFIRMED" ? eventId : null,
    visit: {
      company: "cedar-air",
      businessName: "Cedar & Air",
      serviceName: "Heating & cooling diagnostic",
      revision: 2,
      feeCents: 9900,
      start: day + "T14:30:00.000Z",
      end: day + "T15:30:00.000Z",
      timeZone: "America/New_York",
    },
  });
}

async function exercise(browser, width, height) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: mobile,
    isMobile: mobile,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    timezoneId: "America/Los_Angeles",
  });
  context.setDefaultTimeout(6000);
  const dir = await mkdtemp(join(tmpdir(), "booknow-recovery-"));
  const recoveryFile = join(dir, "office.sqlite");
  const store = openSetupStore(":memory:");
  const before = store.list(CEDAR, "cedar-air");
  let server;
  async function start(port) {
    server = createSetupServer({ store, context: CEDAR, recoveryFile }).listen(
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
  const errors = [],
    actions = [],
    intents = new Set();
  try {
    await start(0);
    const port = server.address().port;
    const origin = "http://127.0.0.1:" + port;
    const assets = [
      "/setup.css",
      "/setup.js",
      "/visit.css",
      "/recovery.css",
      "/recovery.js",
    ];
    const setupReads = ["", "/catalog", "/services"].map(
      (s) => "/api" + setup + s,
    );
    const api = Object.keys(days).map(pathFor);
    let interrupted;
    let conflictBody;
    await context.route("**/*", async (route) => {
      const req = route.request();
      const { origin: host, pathname, search } = new URL(req.url());
      const method = req.method();
      if (host === origin && !search) {
        if (
          method === "GET" &&
          req.isNavigationRequest() &&
          [demo, setup].includes(pathname)
        )
          return route.continue();
        const from = new URL(req.frame().url()).pathname;
        if (
          method === "GET" &&
          (assets.includes(pathname) ||
            (from === setup && setupReads.includes(pathname)))
        )
          return route.continue();
        if (from === demo && api.includes(pathname)) {
          if (method === "GET") return route.continue();
          if (method === "POST") {
            const body = req.postDataJSON();
            actions.push([pathname, body.action]);
            // The UI deliberately ignores a 409 body. Inspect the actual
            // reply before forwarding it to the stale tab.
            if (
              !mobile &&
              pathname === pathFor("timeout") &&
              body.action === "start" &&
              actions.length === 2
            ) {
              const reply = await route.fetch({ maxRedirects: 0 });
              conflictBody = await reply.json();
              return route.fulfill({ response: reply });
            }
            // One successful POST followed by a truncated browser response.
            // Observe recovery from a read, without sending that POST again.
            if (
              !mobile &&
              pathname === pathFor("save") &&
              body.action === "start" &&
              !interrupted
            ) {
              const reply = await route.fetch({ maxRedirects: 0 });
              interrupted = await reply.json();
              return route.fulfill({ response: reply, body: "{" });
            }
            return route.continue();
          }
        }
      }
      errors.push("Unexpected " + method + " " + pathname);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (s) => {
      errors.push("Unexpected socket");
      return s.close();
    });
    context.on("page", (page) => {
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (msg) => {
        if (
          msg.type() === "error" &&
          !/Failed to load resource.*409/.test(msg.text())
        )
          errors.push(msg.text());
      });
    });
    context.on("requestfailed", (r) => errors.push(r.method() + " failed"));
    context.on("response", (r) => {
      if (
        !r.ok() &&
        !(r.url() === origin + pathFor("timeout") && r.status() === 409)
      )
        errors.push(r.status() + " " + r.url());
    });
    const page = await context.newPage();
    async function press(tab, id) {
      const control = tab.locator("#" + id);
      if (mobile) await control.tap();
      else await control.press(id === "accepted" ? "Space" : "Enter");
    }
    async function view(tab, scenario, state) {
      await tab
        .locator(
          `#sample[data-scenario="${scenario}"][data-state="${state}"][aria-busy="false"]`,
        )
        .waitFor({ state: "attached" });
      assert.deepEqual(errors, []);
      assert.equal(
        await tab.locator("#" + scenario).getAttribute("aria-pressed"),
        "true",
      );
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
      const text = await tab.locator("body").innerText();
      if (state === "ERROR") {
        assert(await tab.locator("#error").isVisible());
        assert(await tab.locator("#panel").isHidden());
        assert(await tab.locator("#refresh").isEnabled());
        assert.doesNotMatch(text, /BN-[A-F0-9]{8}/);
      } else {
        assert(await tab.locator("#error").isHidden());
        assert(text.includes("Cedar & Air"));
        assert.match(text, /\$99\b/);
        assert.match(text, /9:30\s*AM.*10:30\s*AM/is);
        assert.match(text, /Eastern/i);
        assert.match(
          await tab.locator("#status").innerText(),
          new RegExp(state, "i"),
        );
      }
      assert.equal(await tab.locator("#start").isVisible(), state === "READY");
      assert.equal(
        await tab.locator("#check").isVisible(),
        state === "PENDING",
      );
      assert.equal(
        await tab.locator("#identifiers").isVisible(),
        state === "CONFIRMED",
      );
      return text;
    }
    async function capture(size) {
      if (!output) return;
      await page.mouse.move(1, 1);
      await page.screenshot({
        path: join(output, "recovery-" + size + ".png"),
        fullPage: true,
        animations: "disabled",
      });
    }

    async function act(
      tab,
      scenario,
      action,
      trigger,
      state,
      checks = 0,
      conflict = false,
    ) {
      const url = origin + pathFor(scenario);
      const [reply] = await Promise.all([tab.waitForResponse(url), trigger()]);
      const request = reply.request();
      assert.equal(request.method(), action ? "POST" : "GET");
      assert.equal(reply.headers()["cache-control"], "no-store");
      assert.equal(reply.status(), conflict ? 409 : 200);
      if (action === "start") {
        const { intent, ...body } = request.postDataJSON();
        assert.match(intent, uuid);
        assert(!intents.has(intent));
        intents.add(intent);
        assert.deepEqual(body, { action, revision: 2, accepted: true });
      }
      const text = await view(tab, scenario, state);
      if (conflict) {
        assert.deepEqual(conflictBody, { code: "OCCUPIED" });
        return;
      }
      if (state === "ERROR") return;
      const data = await reply.json();
      verifySnapshot(data, scenario, state, checks);
      if (action === "check")
        assert.deepEqual(request.postDataJSON(), {
          action,
          reference: data.reference,
        });
      if (data.reference) assert(text.includes(data.reference));
      else assert.doesNotMatch(text, /BN-[A-F0-9]{8}/);
      assert.equal(
        await tab.locator("#service").innerText(),
        data.visit.serviceName,
      );
      assert.equal(
        await tab.locator("#held").innerText(),
        data.held ? "Yes" : "No",
      );
      assert.equal(
        await tab.locator("#date").innerText(),
        new Intl.DateTimeFormat("en-US", {
          dateStyle: "full",
          timeZone: data.visit.timeZone,
        }).format(new Date(data.visit.start)),
      );
      const customer = await tab.locator("#customer").innerText();
      if (state === "PENDING") {
        assert.match(customer, /don.t book again/i);
        assert.match(customer, /on hold/i);
      }
      if (state === "UNAVAILABLE")
        assert.match(customer, /no visit was booked/i);
      if (state === "CONFIRMED") assert.match(customer, /confirmed/i);
      else
        assert.doesNotMatch(
          customer,
          /^(?:your )?(?:test )?visit (?:is )?confirmed/i,
        );
      for (const key of ["checks", "attempts"])
        assert.equal(
          (await tab.locator("#" + key).innerText()).trim(),
          String(data[key]),
        );
      return data;
    }
    const read = (
      scenario,
      state,
      checks = 0,
      trigger = () => press(page, "refresh"),
      tab = page,
    ) => act(tab, scenario, null, trigger, state, checks);
    const choose = (scenario, state = "READY", checks = 0) =>
      read(scenario, state, checks, () => press(page, scenario));
    async function accept(tab) {
      assert(!(await tab.locator("#accepted").isChecked()));
      assert(await tab.locator("#start").isDisabled());
      await press(tab, "accepted");
      assert(await tab.locator("#start").isEnabled());
    }
    async function begin(scenario, state = "PENDING") {
      await accept(page);
      return act(page, scenario, "start", () => press(page, "start"), state);
    }
    async function check(pending, state) {
      const { scenario, reference, checks } = pending;
      const result = await act(
        page,
        scenario,
        "check",
        () => press(page, "check"),
        state,
        checks + 1,
      );
      assert.equal(result.reference, reference);
      return result;
    }

    await read("timeout", "READY", 0, () => page.goto(origin + demo));
    // Re-selecting a sample must not transfer the previous fee agreement.
    await accept(page);
    await choose("save");
    assert(await page.locator("#start").isDisabled());
    await choose("timeout");
    let stale;
    if (!mobile) {
      const settings = await context.newPage();
      await settings.goto(origin + setup);
      await settings.locator("#businessName:enabled").waitFor();
      const link = settings.locator("#recoveryDemo");
      assert.equal(await link.getAttribute("href"), demo);
      assert.match(await link.getAttribute("rel"), /noopener/);
      [stale] = await Promise.all([
        context.waitForEvent("page"),
        press(settings, "recoveryDemo"),
      ]);
      await stale.waitForURL(origin + demo);
      await view(stale, "timeout", "READY");
      await settings.close();
      await accept(stale);
    }

    const pending = await begin("timeout");
    if (stale) {
      await capture(1440);
      await act(
        stale,
        "timeout",
        "start",
        () => press(stale, "start"),
        "ERROR",
        0,
        true,
      );
      assert.deepEqual(
        await read(
          "timeout",
          "PENDING",
          0,
          () => press(stale, "refresh"),
          stale,
        ),
        pending,
      );
    }
    // A plain refresh after reopening the database must never finish a hold.
    await stop();
    await start(port);
    assert.deepEqual(
      await read("timeout", "PENDING", 0, () => page.reload()),
      pending,
    );
    const completed = await check(pending, "CONFIRMED");
    if (stale) {
      if (output) {
        await page.setViewportSize({ width: 390, height: 844 });
        await view(page, "timeout", "CONFIRMED");
        await capture(390);
        await page.setViewportSize({ width, height });
      }
      assert.deepEqual(
        await read(
          "timeout",
          "CONFIRMED",
          1,
          () => press(stale, "refresh"),
          stale,
        ),
        completed,
      );
      await stale.close();
      await press(page, "identifiers summary");
      for (const id of ["jobId", "eventId"])
        assert.equal(await page.locator("#" + id).innerText(), completed[id]);
      // One malformed read cannot preserve or invent a confirmation.
      await page.route(
        origin + pathFor("timeout"),
        (route) =>
          route.fulfill({
            headers: { "Cache-Control": "no-store" },
            json: { ...completed, eventId: completed.jobId },
          }),
        { times: 1 },
      );
      await read("timeout", "ERROR");
    }
    assert.deepEqual(await read("timeout", "CONFIRMED", 1), completed);

    await choose("changed");
    const unavailable = await begin("changed", "UNAVAILABLE");
    assert.deepEqual(await read("changed", "UNAVAILABLE"), unavailable);

    await choose("save");
    const failed = await begin("save", mobile ? "PENDING" : "ERROR");
    if (!mobile) verifySnapshot(interrupted, "save", "PENDING", 0);
    const held = await read("save", "PENDING");
    assert.deepEqual(held, mobile ? failed : interrupted);
    const saved = await check(held, "CONFIRMED");
    assert.notEqual(saved.reference, completed.reference);

    await choose("unknown");
    const unknown = await begin("unknown");
    const unchecked = await check(unknown, "PENDING");
    if (width === 320) await capture(320);
    await stop();
    await start(port);
    assert.deepEqual(
      await read("unknown", "PENDING", 1, () => page.reload()),
      unchecked,
    );
    const again = await check(unchecked, "PENDING");
    assert.deepEqual(again, { ...unknown, checks: 2 });

    assert.deepEqual(await choose("timeout", "CONFIRMED", 1), completed);
    assert.deepEqual(await choose("changed", "UNAVAILABLE"), unavailable);
    assert.deepEqual(await choose("save", "CONFIRMED", 1), saved);
    assert.deepEqual(await choose("unknown", "PENDING", 2), again);
    assert.deepEqual(actions, [
      [pathFor("timeout"), "start"],
      ...(!mobile ? [[pathFor("timeout"), "start"]] : []),
      [pathFor("timeout"), "check"],
      [pathFor("changed"), "start"],
      [pathFor("save"), "start"],
      [pathFor("save"), "check"],
      [pathFor("unknown"), "start"],
      [pathFor("unknown"), "check"],
      [pathFor("unknown"), "check"],
    ]);
    assert.deepEqual(store.list(CEDAR, "cedar-air"), before);
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px passed. Two reconciliations, one conflict with no create, one pending hold after repeated checks and restart.",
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
    [390, 844],
    [320, 720],
  ])
    await exercise(browser, width, height);
} finally {
  await browser.close();
}
