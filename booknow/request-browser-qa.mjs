// Disposable, loopback-only browser replay. No production provider or data.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openRequestStore } from "./request-store.mjs";
import { createServer } from "./server.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
});
async function exercise(width, height) {
  const dir = await mkdtemp(join(tmpdir(), "signmons-s01-"));
  const filename = join(dir, "requests.sqlite");
  const touch = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(6000);
  let server, requestStore;
  async function start(port) {
    requestStore = openRequestStore(filename);
    server = createServer({ requestStore }).listen(port, "127.0.0.1");
    await once(server, "listening");
  }
  async function stop() {
    if (server?.listening) {
      const stopped = once(server, "close");
      server.close();
      server.closeAllConnections();
      await stopped;
    }
    requestStore?.close();
    requestStore = undefined;
  }
  try {
    await start(0);
    const port = server.address().port;
    const origin = "http://127.0.0.1:" + port;
    const errors = [],
      writes = [];
    let dropReply = width === 390;
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) {
        errors.push("Non-local request");
        return route.abort();
      }
      if (url.pathname === "/api/requests" && request.method() === "POST") {
        writes.push(request.postDataJSON().intent);
        if (dropReply) {
          dropReply = false;
          const committed = await route.fetch({ maxRedirects: 0 });
          assert.equal(committed.status(), 200);
          return route.abort();
        }
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    const send = page.locator("#send-request");
    const press = async (selector) => {
      const button = page.locator(selector);
      if (touch) await button.tap();
      else {
        await button.focus();
        await page.keyboard.press("Enter");
      }
    };
    const verify = async () => {
      await page.locator("#receipt").waitFor({ state: "visible" });
      assert.match(
        await page.locator("#receipt").innerText(),
        /Request received\. No time is reserved\./,
      );
      const ref = await page.locator("#reference").innerText();
      assert.match(ref, /^RQ-[0-9A-F]{32}$/);
      assert.equal(await page.locator("#requests li").count(), 1);
      assert.ok((await page.locator("#requests li").innerText()).includes(ref));
      const fits = await page
        .locator("html")
        .evaluate((el) => el.scrollWidth <= el.clientWidth);
      assert.ok(fits, "Page exceeds viewport");
      return ref;
    };
    await page.goto(origin + "/requests");
    await page.locator("#save-rule:enabled").waitFor();
    assert.equal(await send.isDisabled(), true);
    await press("#save-rule");
    await page.locator("#send-request:enabled").waitFor();
    await press("#send-request");
    if (width === 390) {
      await page.getByRole("alert").filter({ hasText: "Refresh" }).waitFor();
      assert.equal(await page.locator("#receipt").isVisible(), false);
      await press("#refresh");
    }
    const ref = await verify();
    await stop();
    await start(port);
    await page.reload();
    assert.equal(await verify(), ref);
    assert.equal(writes.length, 1, "Recovery must be read-only");
    const replay = page.waitForResponse(
      (r) => r.url() === origin + "/api/requests/status",
    );
    await press("#send-request");
    await replay;
    await page.locator("#refresh:enabled").waitFor();
    assert.equal(await verify(), ref);
    assert.deepEqual(writes, [writes[0], writes[0]]);
    assert.equal(requestStore.forMerchant("cedar-air").list().length, 1);
    assert.deepEqual(requestStore.forMerchant("maple-air").list(), []);
    assert.deepEqual(errors, []);
    if (process.env.BOOKNOW_S01_CAPTURE === "1") {
      const capture = join(
        await mkdtemp(join(tmpdir(), "signmons-s01-review-")),
        "request-" + width + ".png",
      );
      await page.mouse.move(1, 1);
      await page.keyboard.press("Tab");
      await page.screenshot({ path: capture, fullPage: true });
      console.log(capture);
    }
    console.log(
      width +
        "px: rule, request, restart, read-only recovery and replay passed" +
        (width === 390 ? " including lost reply" : ""),
    );
  } finally {
    await context.close();
    await stop();
    await rm(dir, { recursive: true, force: true });
  }
}
try {
  await exercise(1440, 900);
  await exercise(390, 844);
  await exercise(320, 640);
} finally {
  await browser.close();
}
