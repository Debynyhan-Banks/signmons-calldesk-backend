// Race the actual office controls and recheck the homeowner view on a
// disposable loopback server. No browser may contact a different origin.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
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

const office = "/capacity-demo/cedar-air";
const customer = "/eligibility-demo/cedar-air";
const setup = "/setup/cedar-air";
const api = (scenario) => "/api" + office + "/" + scenario;
const days = [api("overlap"), api("limit")];
const pages = [office, customer, setup];
const setupReads = ["", "/catalog", "/services"].map(
  (suffix) => "/api" + setup + suffix,
);
const assets = [
  "/setup.js",
  "/setup.css",
  "/capacity.js",
  "/capacity.css",
  "/eligibility.js",
  "/eligibility.css",
];
const checks = ["/zip", "/check", "/openings"].map(
  (suffix) => "/api" + customer + suffix,
);

async function exercise(browser, width, height) {
  const store = openSetupStore(":memory:");
  const saved = store.list(CEDAR, "cedar-air");
  const server = createSetupServer({ store, context: CEDAR }).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    timezoneId: "America/Los_Angeles",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(5000);
  const errors = [];
  const requests = [];
  const responses = [];
  let gate;
  let loseNextReply = false;
  await context.route("**/*", async (route) => {
    const request = route.request();
    const { origin: host, pathname, search } = new URL(request.url());
    if (host === origin && !search) {
      if (
        request.method() === "GET" &&
        ((request.isNavigationRequest() && pages.includes(pathname)) ||
          assets.includes(pathname) ||
          days.includes(pathname) ||
          setupReads.includes(pathname) ||
          pathname === "/api" + customer)
      )
        return route.continue();
      if (request.method() === "POST") {
        if (checks.includes(pathname)) return route.continue();
        if (days.includes(pathname)) {
          requests.push({ pathname, body: request.postDataJSON() });
          // The second claim must start before the first reply arrives.
          if (gate) await gate();
          if (loseNextReply) {
            loseNextReply = false;
            const result = await route.fetch({ maxRedirects: 0 });
            if (result.status() !== 200)
              errors.push(
                "Simulated lost reply did not follow a committed change",
              );
            return route.fulfill({
              status: 503,
              json: { code: "SETUP_UNAVAILABLE" },
            });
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
  context.on("page", (page) => {
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        !/Failed to load resource.*(409|503)/.test(message.text())
      )
        errors.push(message.text());
    });
  });
  context.on("requestfailed", (request) =>
    errors.push(request.method() + " failed"),
  );
  context.on("response", (response) => {
    if (
      response.request().method() === "POST" &&
      days.includes(new URL(response.url()).pathname)
    )
      responses.push(response);
    else if (!response.ok())
      errors.push(response.status() + " " + response.url());
  });

  const page = await context.newPage();
  const press = async (id, tab = page) => {
    const button = tab.locator("#" + id + ":not(:disabled)");
    await button.waitFor();
    if (mobile) await button.tap();
    else await button.press("Enter");
  };
  const checkPage = async (tab) => {
    assert.deepEqual(errors, []);
    assert(!new URL(tab.url()).search);
    assert(
      await tab
        .locator("html")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
      width + "px overflow",
    );
    assert.deepEqual(
      await tab.evaluate(async () => [
        globalThis.localStorage.length,
        globalThis.sessionStorage.length,
        await globalThis.indexedDB.databases(),
        await globalThis.caches.keys(),
      ]),
      [0, 0, [], []],
    );
    assert.deepEqual(await context.cookies(), []);
  };
  const capture = async () => {
    if (!output) return;
    await page.mouse.move(1, 1);
    await page.screenshot({
      fullPage: true,
      animations: "disabled",
      path: join(output, "capacity-" + width + ".png"),
    });
  };
  // Observe the post-action read, so status and both proposals are checked
  // against the same day that the server returned, independent of response order.
  const load = async (scenario, doAction, tab = page) => {
    const [reply] = await Promise.all([
      tab.waitForResponse(
        (r) =>
          r.url() === origin + api(scenario) && r.request().method() === "GET",
      ),
      doAction(),
    ]);
    assert.equal(reply.status(), 200);
    assert.equal(reply.headers()["cache-control"], "no-store");
    const state = await reply.json();
    assert.equal(state.scenario, scenario);
    await tab
      .locator('#day[aria-busy="false"][data-scenario="' + scenario + '"]')
      .waitFor();
    for (const key of ["winner", "paused", "blocked"])
      assert.equal(
        await tab.locator("#day").getAttribute("data-" + key),
        String(state[key] ?? ""),
        key,
      );
    assert.equal(
      await tab.locator("#" + scenario).getAttribute("aria-pressed"),
      "true",
    );
    assert(await tab.locator("#error").isHidden());
    assert.match(
      await tab.locator("#date").innerText(),
      scenario === "overlap"
        ? /Tuesday, January 5, 2027/
        : /Wednesday, January 6, 2027/,
    );
    assert.match(
      await tab.locator("#timeline").innerText(),
      /existing phone visit/i,
    );
    assert.match(await tab.locator("#timeline").innerText(), /dispatch/i);
    assert.equal(
      await tab.locator("#runBoth").isEnabled(),
      state.choices.every((c) => c.reason === null),
    );
    for (const choice of state.choices) {
      const available = !choice.reason && !state.winner;
      assert.equal(await tab.locator("#" + choice.id).isEnabled(), available);
      assert(
        (await tab.locator("#reason-" + choice.id).innerText()).trim().length,
      );
    }
    await checkPage(tab);
    return state;
  };
  const act = async (before, id, code = "UPDATED", tab = page) => {
    const action =
      id === "pause" && before.paused
        ? "resume"
        : id === "block" && before.blocked
          ? "unblock"
          : id;
    const claim = id === "first" || id === "second";
    const index = requests.length;
    const state = await load(before.scenario, () => press(id, tab), tab);
    assert.deepEqual(requests.slice(index), [
      {
        pathname: api(before.scenario),
        body: claim
          ? { action: "claim", choice: id, epoch: before.epoch }
          : { action, revision: before.revision, epoch: before.epoch },
      },
    ]);
    const [reply] = responses.slice(index);
    assert.equal(
      reply.status(),
      ["CLAIMED", "UPDATED"].includes(code) ? 200 : 409,
    );
    assert.deepEqual(await reply.json(), { code, state });
    return state;
  };
  const race = async (scenario, denial) => {
    const before = await load(scenario, () =>
      scenario === "overlap" ? page.goto(origin + office) : press(scenario),
    );
    assert.equal(before.winner, null);
    assert.deepEqual(
      before.choices.map((c) => c.reason),
      [null, null],
    );
    assert.deepEqual(
      before.choices.map((c) => c.source),
      ["online", scenario === "limit" ? "online" : "phone"],
    );
    assert.match(await page.locator("body").innerText(), /Eastern/i);
    assert.match(
      await page.locator("#time-first").innerText(),
      /9:30\s*AM.*10:30\s*AM/i,
    );
    assert.match(
      await page.locator("#time-second").innerText(),
      scenario === "overlap"
        ? /10:00\s*AM.*10:30\s*AM/i
        : /12:00\s*PM.*1:00\s*PM/i,
    );
    assert.match(
      await page.locator("#travel-second").innerText(),
      scenario === "overlap" ? /11:00\s*AM/i : /1:30\s*PM/i,
    );
    if (width === 1440 && scenario === "overlap") await capture();

    const index = requests.length;
    const both = Promise.withResolvers();
    gate = async () => {
      if (requests.length === index + 2) both.resolve();
      await both.promise;
    };
    let state;
    try {
      state = await load(scenario, () => press("runBoth"));
    } finally {
      both.resolve();
      gate = undefined;
    }
    assert.deepEqual(
      requests
        .slice(index)
        .sort((a, b) => a.body.choice.localeCompare(b.body.choice)),
      ["first", "second"].map((choice) => ({
        pathname: api(scenario),
        body: { action: "claim", choice, epoch: before.epoch },
      })),
    );
    const results = await Promise.all(
      responses.slice(index).map(async (r) => {
        const { code, state: result } = await r.json();
        assert.equal(r.status(), code === "CLAIMED" ? 200 : 409);
        assert.equal(r.headers()["cache-control"], "no-store");
        assert.equal(
          r.request().postDataJSON().choice === state.winner,
          code === "CLAIMED",
        );
        assert.deepEqual(result, state);
        return code;
      }),
    );
    assert.deepEqual(results.sort(), ["CLAIMED", denial]);
    assert(["first", "second"].includes(state.winner));
    const other = state.winner === "first" ? "second" : "first";
    assert.equal(state.choices.find((c) => c.id === other).reason, denial);
    assert(await page.locator("#status:focus").isVisible());
    assert.match(
      await page.locator("#reason-" + state.winner).innerText(),
      /uses this time/i,
    );
    assert.match(
      await page.locator("#reason-" + other).innerText(),
      scenario === "overlap" ? /taken/i : /limit/i,
    );
    assert(await page.locator("#runBoth").isDisabled());
    if (
      (width === 390 && scenario === "overlap") ||
      (width === 320 && scenario === "limit")
    )
      await capture();
    return state;
  };
  try {
    const winner = await race("overlap", "OCCUPIED");
    assert.deepEqual(await load("overlap", () => page.reload()), winner);
    assert.deepEqual(await act(winner, "block", "CONFLICT"), winner);
    assert.match(await page.locator("#status").innerText(), /conflict/i);
    const paused = await act(winner, "pause");
    assert(paused.paused);
    assert.equal(paused.winner, winner.winner);
    const resumed = await act(paused, "pause");
    assert.equal(resumed.paused, false);
    assert.equal(resumed.winner, winner.winner);

    const cap = await race("limit", "LIMIT");
    const tuesday = await load("overlap", () => press("overlap"));
    assert.deepEqual(tuesday, resumed);
    const clean = await act(tuesday, "reset");
    assert.notEqual(clean.epoch, tuesday.epoch);
    assert.equal(clean.winner, null);
    const blocked = await act(clean, "block");
    assert(blocked.blocked);
    assert.deepEqual(
      blocked.choices.map((c) => c.reason),
      ["BLOCKED", "BLOCKED"],
    );
    const free = await act(blocked, "block");
    assert.equal(free.blocked, false);
    assert.deepEqual(
      free.choices.map((c) => c.reason),
      [null, null],
    );
    const phoneOnly = await act(free, "pause");
    assert.deepEqual(
      phoneOnly.choices.map((c) => c.reason),
      ["PAUSED", null],
    );
    const phone = await act(phoneOnly, "second", "CLAIMED");
    assert.equal(phone.winner, "second");
    assert.equal((await act(phone, "pause")).winner, "second");
    assert.deepEqual(await load("limit", () => press("limit")), cap);
    console.log(
      width +
        "px passed. Both races chose one winner. Pause, conflicting block, reload, reset and independent days preserved existing work.",
    );
    if (mobile) return;

    const active = await load("overlap", () => press("overlap"));
    const fresh = await act(active, "reset");
    const settings = await context.newPage();
    await settings.goto(origin + setup);
    await settings.locator("#businessName:enabled").waitFor();
    const link = settings.locator("#capacityDemo");
    assert.equal(await link.getAttribute("href"), office);
    assert.match(await link.getAttribute("rel"), /noopener/);
    await checkPage(settings);
    const [other] = await Promise.all([
      context.waitForEvent("page"),
      press("capacityDemo", settings),
    ]);
    await other.waitForURL(origin + office);
    await other
      .locator('#day[data-scenario="overlap"][aria-busy="false"]')
      .waitFor();
    await settings.close();
    assert.deepEqual(
      await load("overlap", () => press("refresh", other), other),
      fresh,
    );
    const replacement = await act(fresh, "reset");
    assert.deepEqual(await act(fresh, "first", "STALE", other), replacement);
    assert.match(
      await other.locator("#status").innerText(),
      /schedule changed/i,
    );
    const taken = await act(replacement, "first", "CLAIMED");
    assert.deepEqual(await act(replacement, "pause", "STALE", other), taken);
    await other.close();

    const [home] = await Promise.all([
      context.waitForEvent("page"),
      press("homeowner"),
    ]);
    await home.waitForURL(origin + customer);
    await home.locator("#zip:enabled").fill("44113");
    await press("checkZip", home);
    for (const [id, value] of Object.entries({
      addressId: "cedar-home",
      propertyType: "RESIDENTIAL",
      system: "HEATING",
      urgency: "STANDARD",
    }))
      await home.locator("#" + id).selectOption(value);
    await press("check", home);
    const recheck = async (available) => {
      await press("checkOpenings", home);
      await home.locator("#openingSummary").waitFor();
      assert.equal(
        await home.locator("#openings li").count(),
        available ? 1 : 0,
      );
      if (available)
        assert.match(await home.locator("#openings").innerText(), /9:30\s*AM/i);
      await checkPage(home);
    };
    await recheck(false);
    const reset = await act(taken, "reset");
    await recheck(true);
    const officePaused = await act(reset, "pause");
    await recheck(false);
    const officeResumed = await act(officePaused, "pause");
    await recheck(true);
    const officeBlocked = await act(officeResumed, "block");
    await recheck(false);
    const available = await act(officeBlocked, "block");
    await recheck(true);
    const officeVisit = await act(available, "second", "CLAIMED");
    assert.equal(officeVisit.winner, "second");
    await recheck(false);
    await home.close();

    // Simulate losing the result after a real local write, then refresh.
    const before = requests.length;
    loseNextReply = true;
    await press("pause");
    await page.locator("#error").waitFor();
    assert(await page.locator("#pause").isDisabled());
    const recovered = await load("overlap", () => press("refresh"));
    assert.equal(requests.length, before + 1);
    assert(recovered.paused);
    assert.equal(recovered.winner, "second");
    console.log(
      "Setup link, stale office tabs, homeowner rechecks and recovery without a duplicate action passed.",
    );
  } finally {
    await context.close();
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    assert.deepEqual(store.list(CEDAR, "cedar-air"), saved);
    store.close();
    assert.deepEqual(errors, []);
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
