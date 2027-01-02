// Real Chrome page zoom in a disposable profile. Assert the effective viewport
// so ignoring a changed preference can never produce a pass at the wrong zoom.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { guidedPreview } from "./guided-preview.mjs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
await mkdir(scratch, { recursive: true, mode: 0o700 });
const shots =
  process.env.BOOKNOW_ACCESSIBILITY_SHOTS === "1" &&
  (await mkdtemp(join(scratch, "guided-access-qa-")));
if (shots) console.log(shots);
const path = "/guided-demo/cedar-air";
const api = "/api" + path;

async function exercise(zoom) {
  const dir = await mkdtemp(join(scratch, "guided-access-test-"));
  const profile = join(dir, "browser");
  const server = guidedPreview(dir);
  let context;
  const release = Promise.withResolvers();
  let saved;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    await mkdir(join(profile, "Default"), { recursive: true });
    await writeFile(
      join(profile, "Default", "Preferences"),
      JSON.stringify({
        partition: {
          default_zoom_level: { x: Math.log(zoom) / Math.log(1.2) },
        },
      }),
    );
    context = await chromium.launchPersistentContext(profile, {
      headless: true,
      executablePath: process.env.CHROME_PATH || chromium.executablePath(),
      viewport: { width: 1280, height: 1024 },
      timezoneId: "America/Los_Angeles",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    context.setDefaultTimeout(5000);
    const page = context.pages()[0];
    const errors = [],
      writes = [],
      recovery = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const slow = zoom === 4;
    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const routePath = url.pathname;
      if (
        url.origin !== origin ||
        url.search ||
        ![
          path,
          api,
          api + "/approve",
          api + "/office",
          api + "/homeowner",
          "/guided.css",
          "/guided.js",
        ].includes(routePath)
      ) {
        errors.push(req.url());
        return route.abort();
      }
      if (req.method() === "GET") {
        if (writes.includes("confirm")) recovery.push(routePath);
        return route.continue();
      }
      const action =
        req.method() === "PUT"
          ? "save"
          : (req.postDataJSON().action ?? "approve");
      writes.push(action);
      if (slow && writes.length === 1) await release.promise;
      if (slow && action === "confirm") {
        // Deliver the write but leave the browser waiting for its real timeout.
        const response = await route.fetch({ maxRedirects: 0 });
        saved = await response.json();
        return;
      }
      return route.continue();
    });
    const el = (id) => page.locator("#" + id);
    const press = (key) => page.keyboard.press(key);
    async function shot(name) {
      if (!shots || !slow) return;
      // Capture the composited viewport without a clip in unzoomed coordinates.
      const session = await context.newCDPSession(page);
      const { data } = await session.send("Page.captureScreenshot");
      await session.detach();
      await writeFile(join(shots, name + ".png"), Buffer.from(data, "base64"));
    }
    async function visible(id) {
      const report = await el(id).evaluate((node) => {
        const { top, bottom, left, right } = node.getBoundingClientRect();
        const doc = node.ownerDocument;
        const hit = doc.elementFromPoint((left + right) / 2, top + 2);
        return {
          top,
          bottom,
          left,
          right,
          width: doc.documentElement.clientWidth,
          height: doc.documentElement.clientHeight,
          overflow:
            doc.documentElement.scrollWidth - doc.documentElement.clientWidth,
          covered: !node.contains(hit),
        };
      });
      assert(
        report.top >= 0 &&
          report.left >= 0 &&
          report.bottom <= report.height + 1 &&
          report.right <= report.width + 1 &&
          !report.overflow &&
          !report.covered,
        id + " " + JSON.stringify(report),
      );
    }
    async function focused(id, timeout = 5000) {
      await page.locator("#" + id + ":focus").waitFor({ timeout });
      await visible(id);
    }
    async function tab(id, reverse = false) {
      await press(reverse ? "Shift+Tab" : "Tab");
      await focused(id);
    }
    async function step(title) {
      await page.getByRole("heading", { name: title, exact: true }).waitFor();
      await focused("heading");
    }
    async function busy(message) {
      await el("pending").waitFor();
      assert.equal(await el("pending").getAttribute("role"), "status");
      assert.match(await el("pending").innerText(), message);
      await visible("pending");
      for (const id of ["preview", "edit", "saveExit", "next", "confirm"])
        assert(await el(id).isDisabled(), id);
      await press("Enter");
    }
    await page.goto(origin + path);
    assert.deepEqual(
      await page.evaluate(() => [
        globalThis.innerWidth,
        globalThis.innerHeight,
        globalThis.devicePixelRatio,
      ]),
      [1280 / zoom, 1024 / zoom, zoom],
    );
    await step("Your business");
    await tab("businessName");
    await press("Enter");
    await focused("businessName");
    await visible("problem");
    await tab("businessExample");
    await press("Space");
    await focused("businessName");
    await tab("saveExit", true);
    await tab("preview", true);
    await press("Enter");
    assert(await el("homeowner").isVisible());
    await visible("previewTitle");
    assert.equal(await el("wordmark").innerText(), "Cedar & Air");
    await tab("edit", true);
    await press("Enter");
    assert(await el("editor").isVisible());
    await visible("heading");
    await tab("preview");
    await tab("saveExit");
    const saving = page.waitForRequest((req) => req.method() === "PUT");
    await press("Space");
    await saving;
    if (slow) {
      await busy(/Saving/);
      assert.deepEqual(writes, ["save"]);
      release.resolve();
    }
    await focused("exitTitle");
    await tab("resume");
    await press("Enter");
    await step("Describe the visit");
    await tab("serviceExample");
    await press("Space");
    for (const id of ["serviceName", "serviceDescription", "exclusions", "fee"])
      await tab(id);
    await press("ControlOrMeta+a");
    await page.keyboard.type("118.");
    await press("Enter");
    await focused("fee");
    assert.equal(await el("fee").getAttribute("aria-describedby"), "problem");
    assert.match(await el("problem").innerText(), /99\.50/);
    await visible("problem");
    await shot("t27-fee");
    await page.keyboard.type("50");
    await tab("payAtVisit");
    await press("Space");
    await tab("back");
    await press("Enter");
    await step("Your business");
    await tab("businessName");
    await press("Enter");
    await step("Describe the visit");
    assert.equal(await el("fee").inputValue(), "118.50");
    await tab("serviceExample");
    for (const id of ["serviceName", "serviceDescription", "exclusions", "fee"])
      await tab(id);
    await press("Enter");
    await step("Choose a crew");
    await tab("crew");
    await press("Space");
    await tab("back");
    await tab("next");
    await press("Enter");
    await step("Review your setup");
    assert.match(await el("summaryFee").innerText(), /118\.50/);
    await tab("acknowledge");
    await press("Space");
    await tab("approve");
    await press("Enter");
    await step("Try the homeowner view");
    await tab("code");
    await page.keyboard.type("246810");
    await press("Enter");
    await step("Confirm as the homeowner");
    await tab("accepted");
    await press("Space");
    await tab("confirm");
    await press("Enter");
    if (slow) {
      await busy(/Confirming/);
      await shot("t27-confirming");
      await focused("error", 14000);
      assert.match(await el("warning").innerText(), /Refresh/);
      await visible("refresh");
      await shot("t27-refresh");
      await tab("refresh");
      await press("Enter");
    }
    await step("Test visit confirmed");
    const reference = await el("reference").innerText();
    assert.match(reference, /^BN-[0-9A-F]{8}$/);
    if (slow) assert.equal(saved.reference, reference);
    await tab("checkOffice");
    await press("Space");
    await step("Office records match");
    assert.deepEqual(
      await page.locator("#records dd").allTextContents(),
      Array(3).fill(reference),
    );
    assert.deepEqual(writes, [
      "save",
      "save",
      "save",
      "save",
      "approve",
      "verify",
      "confirm",
    ]);
    assert.deepEqual(
      recovery,
      slow ? [api, api + "/homeowner", api + "/office"] : [api + "/office"],
    );
    assert.deepEqual(errors, []);
    console.log(
      zoom * 100 +
        "% Chrome zoom, " +
        1280 / zoom +
        " × " +
        1024 / zoom +
        " CSS px. Keyboard setup, correction, preview, resume and office match passed." +
        (slow
          ? " Delayed save and timed-out confirmation recovered with reads only."
          : ""),
    );
  } finally {
    release.resolve();
    await context?.close();
    if (server.listening) {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
    await rm(dir, { force: true, recursive: true });
  }
}
for (const zoom of [4, 2]) await exercise(zoom);
