// Two households can review the same proposed time. Only an explicit
// agreement and a successful recheck may create a visit for either of them.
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
const demo = "/inbox-demo/cedar-air";
const api = "/api" + demo;
const customers = { "RQ-101": "Alex R.", "RQ-102": "Sam T." };
const visit = {
  company: "cedar-air",
  businessName: "Cedar & Air",
  serviceName: "Seasonal tune-up",
  revision: 2,
  feeCents: 12900,
  timeZone: "America/New_York",
  start: "2027-01-21T14:30:00.000Z",
  end: "2027-01-21T15:45:00.000Z",
};

// Count actual records independently of the capacity flag or rendered inbox.
function checkRows(file, reference = null) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    for (const table of ["bookings", "jobs", "calendar_events"]) {
      const rows = db
        .prepare(
          "SELECT reference, company, businessName, serviceName, revision, feeCents, timeZone, start, end FROM " +
            table,
        )
        .all();
      assert.deepEqual(
        rows.map((row) => ({ ...row })),
        reference ? [{ reference, ...visit }] : [],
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
  const dir = await mkdtemp(join(tmpdir(), "booknow-inbox-"));
  const inboxFile = join(dir, "inbox.sqlite");
  const store = openSetupStore(":memory:");
  const before = store.list(CEDAR, "cedar-air");
  let server;
  async function start(port) {
    server = createSetupServer({ store, context: CEDAR, inboxFile }).listen(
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
      "/inbox.js",
      "/inbox.css",
      "/visit.css",
      "/setup.css",
      "/setup.js",
      ...["", "/catalog", "/services"].map((s) => "/api" + setup + s),
    ];
    const errors = [],
      writes = [];
    const lostReply = width === 1440;
    let saved, conflict;
    await context.route("**/*", async (route) => {
      const req = route.request();
      const { origin: host, pathname, search } = new URL(req.url());
      if (host === origin && !search) {
        if (req.method() === "GET" && reads.includes(pathname))
          return route.continue();
        if (req.frame().url() === origin + demo && pathname === api) {
          if (req.method() === "GET") return route.continue();
          if (req.method() === "POST") {
            const body = req.postDataJSON();
            writes.push(body);
            if (body.action === "approve") return route.continue();
            if (body.action === "confirm") {
              const reply = await route.fetch({ maxRedirects: 0 });
              if (reply.status() === 409) conflict = await reply.json();
              else {
                saved = await reply.json();
                // Lose the reply after the local write. Recovery must read
                // the result, never automatically repeat the agreement.
                if (lostReply)
                  return route.fulfill({ response: reply, body: "{" });
              }
              return route.fulfill({ response: reply });
            }
          }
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
      if (!r.ok() && !(r.url() === origin + api && r.status() === 409))
        errors.push(r.status() + " " + r.url());
      if (
        r.url() === origin + api &&
        r.headers()["cache-control"] !== "no-store"
      )
        errors.push("Missing no-store");
    });

    const card = (tab, id) => tab.locator("#" + id);
    const button = (target, name) => target.getByRole("button", { name });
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
            "html, header, main, h1, #requests, #summary, article, section, nav, button",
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
          path: join(output, "inbox-" + size + ".png"),
          fullPage: true,
          animations: "disabled",
        });
      }
      return tab.locator("body").innerText();
    }

    const [winner, other] =
      width === 768 ? ["RQ-102", "RQ-101"] : ["RQ-101", "RQ-102"];
    const approve = (id) => ({ action: "approve", id });
    const approvals = [approve(winner), approve(other)];
    const confirm = (id) => ({
      action: "confirm",
      id,
      offer: offers[id],
      agreed: true,
    });
    const offers = {};
    async function inbox(tab, approved, reference = null) {
      await tab.locator('main[aria-busy="false"]').waitFor();
      for (const [id, customer] of Object.entries(customers)) {
        const row = card(tab, id);
        const booked = reference && id === winner;
        const status = booked
          ? "Booked"
          : approved.includes(id)
            ? "Approved"
            : "Requested";
        await row.getByText(status, { exact: true }).waitFor();
        const text = await row.innerText();
        for (const value of [customer, id, "Maya Chen"])
          assert(text.includes(value), value + " missing");
        assert.match(text, /Jan(uary)? 20.*5:00\s*PM Eastern/is);
        if (reference) {
          assert.equal(text.includes(reference), !!booked);
          if (!booked) assert.match(text, /Time unavailable/i);
          assert.equal(
            await button(row, /Review offer|Approve request/i).count(),
            0,
          );
        } else {
          assert(
            await button(
              row,
              status === "Requested" ? /Approve request/i : /Review offer/i,
            ).isEnabled(),
          );
        }
      }
      const body = await screen(tab, approved.length === 1 ? 1440 : undefined);
      assert.match(body, /Seasonal tune-up/i);
      assert.equal(
        await tab.locator("#count").innerText(),
        "2 requests · " + (reference ? "1 booked" : "0 booked"),
      );
      assert.deepEqual(
        body.match(/BN-[0-9A-F]{8}/g) ?? [],
        reference ? [reference] : [],
      );
      if (!reference) assert.match(body, /No time held/i);
      checkRows(inboxFile, reference);
    }

    async function review(tab, id) {
      await press(button(card(tab, id), /Review offer/i));
      const check = tab.getByRole("checkbox", { name: /I agree.*\$129/i });
      const submit = button(tab, /Confirm test visit/i);
      await check.waitFor();
      await focused(tab.locator("#title"));
      assert(!(await check.isChecked()));
      assert(await submit.isDisabled());
      const text = await screen(tab, id === winner ? 390 : undefined);
      assert(text.includes(customers[id]));
      assert(!text.includes(customers[id === winner ? other : winner]));
      assert.match(text, /Jan(uary)? 21.*9:30\s*AM.*10:45\s*AM.*Eastern/is);
      assert.match(text, /\$129\b/);
      assert.match(text, /parts and repairs.*extra/is);
      if (mobile) await check.tap();
      else {
        await tab.keyboard.press("Tab");
        await focused(check);
        await tab.keyboard.press("Space");
        await tab.keyboard.press("Tab");
        await focused(submit);
      }
      assert(await check.isChecked());
      assert(await submit.isEnabled());
      return submit;
    }
    const refresh = (tab) => button(tab, /Refresh inbox/i);
    async function errorView(tab) {
      const alert = tab.getByRole("alert");
      await alert.waitFor();
      await focused(alert);
      assert(await refresh(tab).isEnabled());
      assert(await card(tab, winner).isHidden());
      assert(await button(tab, /Confirm test visit/i).isHidden());
      assert.doesNotMatch(await screen(tab), /BN-[0-9A-F]{8}/);
    }

    const settings = await context.newPage();
    await settings.goto(origin + setup);
    const link = settings.getByRole("link", {
      name: /Cedar & Air request inbox/i,
    });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), demo);
    assert.match(await link.getAttribute("rel"), /noopener/);
    const [page] = await Promise.all([
      context.waitForEvent("page"),
      press(link),
    ]);
    await page.waitForURL(origin + demo);
    await inbox(page, []);
    await settings.close();
    assert.deepEqual(writes, []);

    const approved = [];
    for (const id of [winner, other]) {
      const [reply] = await Promise.all([
        page.waitForResponse(origin + api),
        press(button(card(page, id), /Approve request/i)),
      ]);
      assert.equal(reply.status(), 200);
      const data = await reply.json();
      assert.equal(data.available, true);
      const row = data.requests.find((item) => item.id === id);
      assert.equal(row.status, "APPROVED");
      assert.equal(row.reference, null);
      assert.equal(row.due, "2027-01-20T22:00:00.000Z");
      assert.deepEqual(row.offer, { ...visit, intent: row.offer.intent });
      offers[id] = row.offer;
      approved.push(id);
      await inbox(page, approved);
      await focused(card(page, id).locator(".decision"));
    }
    assert.notEqual(offers[winner].intent, offers[other].intent);

    // An abandoned agreement must never be carried forward to a new review.
    await review(page, winner);
    await press(button(page, /Back to inbox/i));
    await inbox(page, approved);
    await page.reload();
    await inbox(page, approved);
    const submit = await review(page, winner);
    const stale = await context.newPage();
    await stale.goto(origin + demo);
    await inbox(stale, approved);
    const competing = await review(stale, other);
    assert.deepEqual(writes, approvals);
    checkRows(inboxFile);

    const [booking] = await Promise.all([
      page.waitForResponse(origin + api),
      press(submit),
    ]);
    assert.equal(booking.status(), 200);
    const booked = saved.requests.find((row) => row.id === winner);
    const { reference } = booked;
    assert.equal(saved.available, false);
    assert.equal(booked.status, "BOOKED");
    assert.match(reference, /^BN-[0-9A-F]{8}$/);
    if (lostReply) await errorView(page);
    else {
      const title = page.getByRole("heading", {
        name: /Test visit confirmed/i,
      });
      await title.waitFor();
      await focused(title);
      const text = await screen(page, 320);
      assert.deepEqual(text.match(/BN-[0-9A-F]{8}/g), [reference]);
      assert(!text.includes(customers[other]));
      await press(button(page, /Back to inbox/i));
      await inbox(page, approved, reference);
    }
    checkRows(inboxFile, reference);

    await stop();
    await start(port);
    if (lostReply) await press(refresh(page));
    else await page.reload();
    await inbox(page, approved, reference);
    assert.deepEqual(writes, [...approvals, confirm(winner)]);

    // The second tab still has an enabled button. The server must decline
    // that attempt and the UI must show which request still needs a time.
    const [late] = await Promise.all([
      stale.waitForResponse(origin + api),
      press(competing),
    ]);
    assert.equal(late.status(), 409);
    assert.deepEqual(conflict, { code: "OCCUPIED" });
    await inbox(stale, approved, reference);
    await focused(card(stale, other).locator(".decision"));
    if (!mobile) {
      // A read that contradicts the receipt cannot reopen this time.
      await page.route(
        origin + api,
        (route) =>
          route.fulfill({
            headers: { "Cache-Control": "no-store" },
            json: { ...saved, available: true },
          }),
        { times: 1 },
      );
      await page.reload();
      await errorView(page);
      await press(refresh(page));
      await inbox(page, approved, reference);
    }
    assert.deepEqual(writes, [...approvals, confirm(winner), confirm(other)]);
    assert.deepEqual(store.list(CEDAR, "cedar-air"), before);
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        winner +
        " passed. Two approvals, one booking, stale offer rejected" +
        (lostReply ? ", invalid read and lost reply recovered" : "") +
        ".",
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
