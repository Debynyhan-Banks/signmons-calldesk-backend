// Keyboard-only rehearsal against an independent, in-memory office per clock.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "./server.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
let shots;
if (process.env.BOOKNOW_ACCESSIBILITY_SHOTS === "1") {
  const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  shots = await mkdtemp(join(scratch, "accessibility-qa-"));
  console.log(shots);
}

async function visible(locator) {
  // Radios are visually hidden. Their surrounding label shows keyboard focus.
  const box = await locator.evaluate((node) => {
    const el = node.closest(".service") ?? node;
    const doc = el.ownerDocument;
    const root = doc.documentElement;
    const { top, bottom, left, right } = el.getBoundingClientRect();
    return {
      top,
      bottom,
      left,
      right,
      width: root.clientWidth,
      height: root.clientHeight,
      overflow: root.scrollWidth - root.clientWidth,
      covered: !el.contains(
        doc.elementFromPoint((left + right) / 2, (top + bottom) / 2),
      ),
      outline: globalThis.getComputedStyle(el).outlineStyle,
    };
  });
  assert(
    box.top >= -1 &&
      box.left >= -1 &&
      box.bottom <= box.height + 1 &&
      box.right <= box.width + 1 &&
      !box.overflow &&
      !box.covered,
    locator + " " + JSON.stringify(box),
  );
  return box;
}

async function focus(page, selector) {
  const target = page.locator(selector + ":focus");
  await target.waitFor();
  const { outline } = await visible(target);
  assert.notEqual(outline, "none", selector);
}

async function key(page, selector, button = "Tab") {
  await page.keyboard.press(button);
  await focus(page, selector);
}

async function shot(page, name, fullPage = false) {
  if (shots)
    await page.screenshot({
      path: join(shots, `t27-${name}-${page.viewportSize().width}.png`),
      fullPage,
      animations: "disabled",
    });
}

async function run(
  browser,
  { width, height, switchAt, midnight, dates, dateLabel, officeDay },
) {
  let clock = Date.parse(switchAt) - 1000;
  const server = createServer({ now: () => new Date(clock) }).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const api = origin + "/api/cedar-air/";
  const timeoutCase = width === 320;
  const errors = [],
    actions = [];
  const release = Promise.withResolvers();
  let context, receipt;
  try {
    context = await browser.newContext({
      viewport: { width, height },
      timezoneId: "Asia/Tokyo",
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    context.setDefaultTimeout(5000);
    context.on("page", (page) =>
      page.on("pageerror", (e) => errors.push(e.message)),
    );
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (new URL(request.url()).origin !== origin) {
        errors.push(request.url());
        return route.abort();
      }
      if (request.method() === "GET") return route.continue();
      const action = request.url().slice(api.length);
      actions.push(action);
      // Let the server save exactly one visit. Suppress or distort its reply.
      if (action === "bookings") {
        const response = await route.fetch({ maxRedirects: 0 });
        receipt = (await response.json()).booking;
        if (timeoutCase) return;
        await release.promise;
        return route.fulfill({
          response,
          json: { booking: { ...receipt, price: 199 } },
        });
      }
      if (action === "status" && actions.length === 2) {
        const response = await route.fetch({ maxRedirects: 0 });
        const { booking } = await response.json();
        return route.fulfill({
          response,
          json: { booking: { ...booking, date: dates[1] } },
        });
      }
      return route.continue();
    });
    const page = await context.newPage();
    const el = (selector) => page.locator(selector);
    const press = (button) => page.keyboard.press(button);
    const tab = (selector) => key(page, selector);
    async function screen(title) {
      await page.getByRole("heading", { name: title, exact: true }).waitFor();
      await focus(page, "h2");
    }
    await page.goto(origin + "/book/cedar-air?source=website");
    await screen("Choose a service");
    await tab('[value="diagnostic"]');
    await key(page, '[value="tuneup"]', "ArrowDown");
    await key(page, '[value="air"]', "ArrowDown");
    await key(page, '[value="tuneup"]', "ArrowUp");
    assert(await el('[value="tuneup"]').isChecked());
    await shot(page, "keyboard");
    await tab("#example");
    await tab("#zip");
    await page.keyboard.type("00000");
    await key(page, '#zip[aria-invalid="true"]', "Enter");
    assert.equal(await el("#zip").getAttribute("aria-describedby"), "message");
    assert.match(await el("#message").innerText(), /outside.*44113/);
    await visible(el("#message"));
    await shot(page, "zip");
    await key(page, "#example", "Shift+Tab");
    await key(page, "#zip", "Space");
    assert.equal(await el("#zip").inputValue(), "44113");
    assert.equal(await el("#zip").getAttribute("aria-invalid"), null);
    await press("Enter");
    await screen("Choose a time");
    // Local Cleveland skips or repeats an hour. No change to future service days.
    for (let i = 0; i < 2; i++) {
      if (i) {
        clock += 1000;
        await page.reload();
        await screen("Choose a time");
      }
      assert.deepEqual(
        await el("[data-date]").evaluateAll((buttons) =>
          buttons.map((b) => b.dataset.date),
        ),
        dates,
      );
      assert.match(await el("#app").innerText(), /Eastern time/);
    }
    const monday = `[data-date="${dates[0]}"]`;
    const tuesday = `[data-date="${dates[1]}"]`;
    await tab(monday);
    await tab(tuesday);
    await key(page, tuesday + "[aria-pressed=true]", "Space");
    await key(page, monday, "Shift+Tab");
    await key(page, monday + "[aria-pressed=true]", "Enter");
    assert(await el("#continue").isDisabled());
    for (const date of dates.slice(1)) await tab(`[data-date="${date}"]`);
    const slot = `[data-slot="${dates[0]}-09"]`;
    await tab(slot);
    await key(page, slot + "[aria-pressed=true]", "Space");
    await shot(page, "times", true);
    for (let i = 0; i < 4; i++) await tab("[data-slot]");
    await tab("#back");
    await tab("#continue");
    await press("Enter");
    await screen("Review your visit");
    const review = await el(".summary").innerText();
    for (const term of [
      dateLabel,
      "9:00 AM Eastern",
      "44113",
      "Seasonal tune-up",
      "$129",
      "No payment today",
    ])
      assert(review.includes(term), term);
    for (const selector of ["#edit-service", "#edit-time", "#back", "#confirm"])
      await tab(selector);
    const submitted = page.waitForRequest(api + "bookings");
    await press("Enter");
    await submitted;
    await visible(el('#pending[role="status"]'));
    assert.match(await el("#pending").innerText(), /Checking booking/);
    assert.equal(await el("#app button:enabled").count(), 0);
    await shot(page, "pending");
    await press("Enter");
    release.resolve();
    await el("#retry").waitFor({ timeout: 14000 });
    await focus(page, "h2");
    assert.equal(await el("#reference").count(), 0);
    assert.deepEqual(actions, ["bookings"]);
    assert.equal(receipt.date, dates[0]);
    assert.equal(receipt.status, "confirmed");
    await shot(page, "unknown", true);

    // The booked Monday rolls off the list at midnight. Status must still
    // match the exact visit and offer an actionable retry on mismatched data.
    clock = Date.parse(midnight);
    const updated = page.waitForResponse(api + "availability");
    await page.reload();
    assert.equal((await (await updated).json()).days[0].date, dates[1]);
    await focus(page, "h2");
    await tab("#retry");
    await press("Enter");
    await el("#message").waitFor();
    assert.match(await el("#message").innerText(), /still unknown/);
    assert.match(await el("#retry").innerText(), /Check status/);
    await visible(el("#message"));
    await focus(page, "h2");
    assert.equal(await el("#reference").count(), 0);
    await tab("#retry");
    await press("Enter");
    await screen("Demo visit confirmed");
    assert.equal(await el("#reference").innerText(), receipt.reference);
    assert((await el(".summary").innerText()).includes(dateLabel));
    assert.deepEqual(actions, ["bookings", "status", "status"]);
    await shot(page, "recovered", true);
    const office = await context.newPage();
    await office.goto(origin + "/office/cedar-air");
    async function verify(status) {
      await office.locator("article ." + status).waitFor();
      await focus(office, "h2");
      assert.equal(await office.locator("article").count(), 1);
      const record = await office.locator("article").textContent();
      for (const term of [
        receipt.reference,
        officeDay,
        "9:00 AM",
        "Seasonal tune-up",
        "$129",
        "Website",
      ])
        assert(record.includes(term), term);
      assert.match(await office.locator(".lede").innerText(), /Eastern time/);
      await shot(office, "office-" + status, true);
    }
    await verify("confirmed");
    await tab("#cancel");
    await key(page, "#keep", "Enter");
    await visible(el("#message"));
    await key(page, "#cancel", "Enter");
    assert.deepEqual(actions, ["bookings", "status", "status"]);
    await key(page, "#keep", "Enter");
    await tab("#yes-cancel");
    await press("Space");
    await screen("Demo visit cancelled");
    assert.equal(await el("#reference").innerText(), receipt.reference);
    assert.match(await el(".summary").innerText(), /Nothing due/);
    await key(office, "#reload");
    await office.keyboard.press("Enter");
    await verify("cancelled");
    assert.deepEqual(actions, ["bookings", "status", "status", "cancel"]);
    assert.deepEqual(errors, []);
    console.log(
      `${width} × ${height}, ${switchAt}. Keyboard flow, ZIP error, Eastern clock change, ${timeoutCase ? "timed-out" : "wrong-price"} booking, midnight rollover, mismatched status, recovery, keep, cancel and office refresh passed.`,
    );
  } finally {
    release.resolve();
    await context?.close();
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
});
try {
  await run(browser, {
    width: 320,
    height: 256,
    switchAt: "2027-03-14T07:00:00Z",
    midnight: "2027-03-15T04:00:00Z",
    dates: [15, 16, 17, 18, 19, 20, 22].map((day) => "2027-03-" + day),
    dateLabel: "Monday, March 15",
    officeDay: "Mon, Mar 15",
  });
  await run(browser, {
    width: 1440,
    height: 900,
    switchAt: "2027-11-07T06:00:00Z",
    midnight: "2027-11-08T05:00:00Z",
    dates: ["08", "09", "10", "11", "12", "13", "15"].map(
      (day) => "2027-11-" + day,
    ),
    dateLabel: "Monday, November 8",
    officeDay: "Mon, Nov 8",
  });
} finally {
  await browser.close();
}
