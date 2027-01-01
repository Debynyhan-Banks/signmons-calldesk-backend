// Two independent homeowner tabs compete on a fresh local crew day. Restart
// the loopback app with the same SQLite file and keep the winning tab open.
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

const home = "/visit-demo/cedar-air";
const office = home + "/office";
const setup = "/setup/cedar-air";
const api = "/api" + home;
const officeApi = "/api" + office;
const confirm = api + "/confirm";
const status = api + "/status";
const sessionKey = "booknow.visit.cedar-air";
const visit = {
  company: "cedar-air",
  businessName: "Cedar & Air",
  serviceName: "Heating & cooling diagnostic",
  revision: 2,
  feeCents: 9900,
  start: "2027-01-12T14:30:00.000Z",
  end: "2027-01-12T15:30:00.000Z",
  timeZone: "America/New_York",
};

function checkTimeAndFee(text) {
  assert.match(text, /\$99\b/);
  assert.match(text, /Jan(uary)?\s+12,\s+2027/i);
  assert.match(text, /9:30\s*AM.*10:30\s*AM/is);
  assert.match(text, /Eastern/i);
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
  const dir = await mkdtemp(join(tmpdir(), "booknow-visit-"));
  const visitFile = join(dir, "visit.sqlite");
  const store = openSetupStore(":memory:");
  const before = store.list(CEDAR, "cedar-air");
  let server;
  const start = async (port) => {
    server = createSetupServer({ store, context: CEDAR, visitFile }).listen(
      port,
      "127.0.0.1",
    );
    await once(server, "listening");
  };
  const stop = async () => {
    if (!server?.listening) return;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  };
  const errors = [];
  const writes = [];
  const both = Promise.withResolvers();
  try {
    await start(0);
    const port = server.address().port;
    const origin = "http://127.0.0.1:" + port;
    const pages = [setup, home, office];
    const assets = ["/setup.css", "/setup.js", "/visit.css", "/visit.js"];
    const setupReads = ["", "/catalog", "/services"].map(
      (s) => "/api" + setup + s,
    );
    await context.route("**/*", async (route) => {
      const request = route.request();
      const { origin: host, pathname, search } = new URL(request.url());
      if (host === origin && !search) {
        if (
          request.method() === "GET" &&
          request.isNavigationRequest() &&
          pages.includes(pathname)
        )
          return route.continue();
        const from = new URL(request.frame().url()).pathname;
        if (
          request.method() === "GET" &&
          (assets.includes(pathname) ||
            (from === setup && setupReads.includes(pathname)) ||
            (from === office && pathname === officeApi) ||
            (from === home && pathname === api))
        )
          return route.continue();
        if (request.method() === "POST" && from === home) {
          if (pathname === status) return route.continue();
          if (pathname === confirm) {
            // Do not let either confirmation proceed alone.
            writes.push(request.postDataJSON());
            if (writes.length === 2) both.resolve();
            await both.promise;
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
      if (!r.ok() && !(r.url() === origin + confirm && r.status() === 409))
        errors.push(r.status() + " " + r.url());
    });

    const press = async (tab, selector) => {
      const control = tab.locator(selector);
      if (mobile) await control.tap();
      else await control.press(selector === "#accepted" ? "Space" : "Enter");
    };
    async function view(tab, selector, intent) {
      await tab.locator(selector).waitFor();
      await tab.locator('#main[aria-busy="false"]').waitFor();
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
          Object.entries(globalThis.sessionStorage),
          globalThis.localStorage.length,
          await globalThis.indexedDB.databases(),
          await globalThis.caches.keys(),
        ]),
        [intent ? [[sessionKey, intent]] : [], 0, [], []],
      );
      assert.deepEqual(await context.cookies(), []);
      return tab.locator("body").innerText();
    }
    async function capture(tab, target) {
      if (!output) return;
      await tab.mouse.move(1, 1);
      await tab.screenshot({
        path: join(output, "visit-" + target + ".png"),
        fullPage: true,
        animations: "disabled",
      });
    }
    async function act(tab, path, action) {
      const [r] = await Promise.all([
        tab.waitForResponse(origin + path),
        action(),
      ]);
      assert.equal(r.headers()["cache-control"], "no-store");
      if (path !== confirm) assert.equal(r.status(), 200);
      return r;
    }

    // Open both tabs before confirming. Use the setup link on desktop.
    const first = await context.newPage();
    const empty = await act(first, officeApi, () =>
      first.goto(origin + office),
    );
    assert.deepEqual(await empty.json(), { records: null });
    await view(first, "#empty");
    const initial = await act(first, api, () => press(first, "#homeowner"));
    assert.deepEqual(await initial.json(), { visit, available: true });
    let second;
    if (!mobile) {
      const settings = await context.newPage();
      await settings.goto(origin + setup);
      await settings.locator("#businessName:enabled").waitFor();
      const link = settings.locator("#visitDemo");
      assert.equal(await link.getAttribute("href"), home);
      assert.match(await link.getAttribute("rel"), /noopener/);
      [second] = await Promise.all([
        context.waitForEvent("page"),
        press(settings, "#visitDemo"),
      ]);
      await second.waitForURL(origin + home);
      await settings.close();
    } else {
      second = await context.newPage();
      await second.goto(origin + home);
    }

    const tabs = [first, second];
    for (const tab of tabs) {
      const text = await view(tab, "#review");
      assert(text.includes(visit.businessName));
      assert(text.includes(visit.serviceName));
      assert.match(text, /101 Sample Lane/i);
      assert.match(text, /pay at (the )?visit/i);
      assert.match(text, /phone verification is simulated/i);
      assert.match(text, /parts and repairs cost extra/i);
      checkTimeAndFee(text);
      const button = tab.locator("#confirm");
      assert(!(await tab.locator("#accepted").isChecked()));
      assert(await button.isDisabled());
      if (tab === first && width === 1440) await capture(tab, width);
      await press(tab, "#accepted");
      assert(await button.isEnabled());
      await press(tab, "#accepted");
      assert(await button.isDisabled());
      await press(tab, "#accepted");
    }
    assert.deepEqual(writes, []);
    const results = await Promise.all(
      tabs.map((tab) => act(tab, confirm, () => press(tab, "#confirm"))),
    );
    assert.deepEqual(results.map((r) => r.status()).sort(), [200, 409]);
    const index = results.findIndex((r) => r.status() === 200);
    const winner = tabs[index];
    const loser = tabs[1 - index];
    for (const { intent, ...terms } of writes) {
      assert.match(
        intent,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      assert.deepEqual(terms, { revision: visit.revision, accepted: true });
    }
    assert.notEqual(writes[0].intent, writes[1].intent);
    const { intent } = results[index].request().postDataJSON();
    const { receipt } = await results[index].json();
    const { reference } = receipt;
    assert.match(reference, /^BN-[0-9A-F]{8}$/);
    assert.deepEqual(receipt, { ...visit, reference });
    assert.deepEqual(await results[1 - index].json(), { code: "OCCUPIED" });

    async function checkReceipt() {
      const text = await view(winner, "#receipt", intent);
      assert.equal(await winner.locator("#reference").innerText(), reference);
      assert(text.includes(visit.serviceName));
      assert.match(text, /no technician will be sent/i);
      checkTimeAndFee(text);
      assert(await winner.locator("#confirm").isHidden());
    }
    async function checkStatus(action) {
      const r = await act(winner, status, action);
      assert.deepEqual(r.request().postDataJSON(), { intent });
      assert.deepEqual(await r.json(), { receipt });
      await checkReceipt();
    }
    async function checkClosed(tab) {
      const text = await view(tab, "#occupied");
      assert(!text.includes(reference));
      assert(await tab.locator("#receipt").isHidden());
      assert(await tab.locator("#confirm").isHidden());
    }
    await checkClosed(loser);
    await checkReceipt();
    if (width === 390) await capture(winner, width);
    await checkStatus(() => press(winner, "#refresh"));

    const readOffice = async (action) => {
      const reply = await act(winner, officeApi, action);
      const { records } = await reply.json();
      const officeText = await view(winner, "#records", intent);
      assert(officeText.includes(visit.businessName));
      assert(officeText.includes(visit.serviceName));
      assert.equal(await winner.locator("#records li").count(), 3);
      for (const id of ["booking", "job", "event"]) {
        const text = await winner.locator("#" + id).innerText();
        assert(text.includes(reference));
        checkTimeAndFee(text);
      }
      return records;
    };
    const records = await readOffice(() => press(winner, "#office"));
    const { jobId } = records.job;
    const { eventId } = records.event;
    assert.notEqual(jobId, eventId);
    for (const id of [jobId, eventId])
      assert(typeof id === "string" && id.length > 0);
    assert.deepEqual(records, {
      booking: receipt,
      job: { ...receipt, jobId },
      event: { ...receipt, jobId, eventId },
    });
    // Show the same reference in both evidence images. We still run the
    // complete independent two-tab test at 320 px on another fresh day.
    if (width === 390 && output) {
      await winner.setViewportSize({ width: 320, height: 720 });
      await view(winner, "#records", intent);
      await capture(winner, 320);
      await winner.setViewportSize({ width, height });
    }
    await press(winner, "#identifiers summary");
    await view(winner, "#jobId", intent);
    for (const [id, value] of Object.entries({
      jobId,
      eventId,
      eventJobId: jobId,
    }))
      assert.equal(await winner.locator("#" + id).innerText(), value);
    assert.deepEqual(
      await readOffice(() => press(winner, "#refresh")),
      records,
    );
    if (!mobile) {
      // A divergent sample event must hide the earlier match. Override
      // only this one read reply and leave all three saved rows intact.
      const mismatch = structuredClone(records);
      mismatch.event.feeCents += 100;
      await winner.route(
        origin + officeApi,
        (route) =>
          route.fulfill({
            headers: { "Cache-Control": "no-store" },
            json: { records: mismatch },
          }),
        { times: 1 },
      );
      await act(winner, officeApi, () => press(winner, "#refresh"));
      const failed = await view(winner, "#error", intent);
      assert(!failed.includes(reference));
      assert(await winner.locator("#records").isHidden());
      assert.deepEqual(
        await readOffice(() => press(winner, "#refresh")),
        records,
      );
    }

    // Keep the same tab intent and origin, but reopen the server's durable store.
    await stop();
    await start(port);
    assert.deepEqual(await readOffice(() => winner.reload()), records);
    await checkStatus(() => press(winner, "#homeowner"));
    await checkStatus(() => winner.reload());
    const fresh = await context.newPage();
    const closed = await act(fresh, api, () => fresh.goto(origin + home));
    assert.deepEqual(await closed.json(), { visit, available: false });
    await checkClosed(fresh);
    const seen = await act(fresh, officeApi, () => press(fresh, "#office"));
    assert.deepEqual(await seen.json(), { records });
    await view(fresh, "#records");
    await act(fresh, api, () => press(fresh, "#homeowner"));
    await checkClosed(fresh);
    await checkClosed(loser);
    assert.deepEqual(store.list(CEDAR, "cedar-air"), before);
    assert.equal(
      writes.length,
      2,
      "Receipt and office reads must not confirm again",
    );
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px passed. Two tabs, one confirmation. Matching job, event, time, fee and reference survived restart. Reload only checked status.",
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
