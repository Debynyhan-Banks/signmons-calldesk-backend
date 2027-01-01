// Local-only smoke test. Point PLAYWRIGHT_MODULE at an installed Playwright
// entrypoint when it isn't installed in this checkout. Screenshots are opt-in.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createServer } from "./server.mjs";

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

async function run(browser, width, height, touch) {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const errors = [];
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile: touch,
      hasTouch: touch,
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    context.setDefaultTimeout(5000);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      errors.push("Blocked non-preview request");
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("WebSocket not allowed");
      return socket.close();
    });
    context.on("page", (page) =>
      page.on("pageerror", (error) => errors.push(error.message)),
    );
    context.on("requestfailed", () => errors.push("Request failed"));
    context.on("response", (res) => {
      if (!res.ok())
        errors.push("HTTP " + res.status() + " " + new URL(res.url()).pathname);
    });
    context.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    async function check(page, stage) {
      assert.deepEqual(errors, []);
      assert(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
        `${width}px ${stage} overflow`,
      );
      if (output)
        await page.screenshot({
          path: join(output, `${width}-${stage}.png`),
          fullPage: true,
          animations: "disabled",
        });
    }

    const page = await context.newPage();
    const mutations = [];
    page.on("request", (request) => {
      const route = new URL(request.url()).pathname.split("/").pop();
      if (["bookings", "cancel"].includes(route)) mutations.push(route);
      if (route === "office") errors.push("Customer accessed the office list");
    });
    const click = (selector) => {
      const locator = page.locator(selector).first();
      return touch ? locator.tap() : locator.click();
    };
    await page.goto(origin + "/book/cedar-air?source=google");
    await page.locator("#zip").waitFor();
    assert.equal(page.url(), origin + "/book/cedar-air");
    assert.match(await page.locator("#services").innerText(), /\$129/);
    assert(await page.locator(".demo").isVisible());
    await check(page, "service");
    await click('label:has(input[value="tuneup"])');
    await page.locator("#zip").fill("00000");
    await click("#continue");
    assert.match(await page.locator("#message").innerText(), /outside.*44113/);
    await check(page, "outside");
    await click("#example");
    await click("#continue");
    await click('[data-date][aria-pressed="false"]');
    assert(await page.locator("#continue").isDisabled());
    await check(page, "time");
    const available = "[data-slot]:not(:disabled)";
    await click(available);
    await click("#continue");
    await click("#edit-time");
    await click(available + '[aria-pressed="false"]');
    const chosen = page.locator('[data-slot][aria-pressed="true"]');
    const time = await chosen.textContent();
    const slot = await chosen.getAttribute("data-slot");
    await click("#continue");
    const review = await page.locator(".summary").innerText();
    for (const term of [
      "Seasonal tune-up",
      "44113",
      time,
      "$129",
      "No payment today",
    ])
      assert(review.includes(term), "Missing review term: " + term);
    await check(page, "review");
    // The server accepted the appointment, but its reply was unreadable.
    await page.route(
      "**/api/cedar-air/bookings",
      async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: "{",
        });
      },
      { times: 1 },
    );
    await click("#confirm");
    await page.locator("#retry").waitFor();
    assert.equal(await page.locator("#reference").count(), 0);
    await page.reload();
    await click("#retry");
    const ref = await page.locator("#reference").textContent();
    assert.match(ref, /^BN-.+/);
    const office = await context.newPage();
    await office.goto(origin + "/office/cedar-air");
    async function result(status) {
      await page
        .getByRole("heading", { name: "Demo visit " + status, exact: true })
        .waitFor();
      assert.equal(await page.locator("#reference").textContent(), ref);
      assert.equal(
        await page.locator("#cancel").isVisible(),
        status === "confirmed",
      );
      await check(page, status);
      await office.locator("article ." + status).waitFor();
      assert.equal(await office.locator("article").count(), 1);
      const record = await office.locator("article").textContent();
      for (const term of [
        ref,
        "Google link",
        time,
        "44113",
        "$129",
        "Seasonal tune-up",
      ])
        assert(record.includes(term), "Missing office term: " + term);
      await check(office, "office-" + status);
      const response = await context.request.get(
        origin + "/api/cedar-air/availability",
        { maxRedirects: 0 },
      );
      const { days } = await response.json();
      assert.equal(
        days.flatMap((day) => day.slots).find((s) => s.id === slot).available,
        status === "cancelled",
      );
    }
    await result("confirmed");
    await page.reload();
    await office.reload();
    await result("confirmed");
    await click("#cancel");
    await click("#yes-cancel");
    await page.getByRole("heading", { name: "Demo visit cancelled" }).waitFor();
    await office.reload();
    await result("cancelled");
    await page.reload();
    await result("cancelled");
    assert.deepEqual(mutations, ["bookings", "cancel"]);
    assert.match(await page.locator(".summary").innerText(), /Nothing due/);
    await context.close();
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (touch ? "touch" : "desktop") +
        ": ZIP recovery, edited review, booking, office, reload and cancellation passed",
    );
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
});
try {
  await run(browser, 1440, 900, false);
  await run(browser, 390, 844, true);
  await run(browser, 320, 640, true);
} finally {
  await browser.close();
}
