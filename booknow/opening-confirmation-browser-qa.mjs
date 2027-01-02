// Exercise the shared Cedar opening on a disposable, loopback-only server.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSetupServer } from "./setup-preview.mjs";
import { CEDAR, openSetupStore } from "./setup-store.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const search = "/eligibility-demo/cedar-air";
const visit = search + "/visit";
const calendar = "/capacity-demo/cedar-air";
let shots;
if (process.env.BOOKNOW_CONFIRM_SHOTS === "1") {
  const tmp = fileURLToPath(new URL("../tmp/", import.meta.url));
  await mkdir(tmp, { recursive: true, mode: 0o700 });
  shots = await mkdtemp(join(tmp, "confirm-qa-"));
  console.log(shots);
}

async function exercise(browser, width, height) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: "block",
    reducedMotion: "reduce",
    timezoneId: "America/Los_Angeles",
  });
  context.setDefaultTimeout(7000);
  const store = openSetupStore(":memory:");
  const server = createSetupServer({ store, context: CEDAR });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  try {
    const errors = [];
    const confirmations = [];
    let loseNextReply = false;
    let recovered = 0;
    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin || url.search) {
        errors.push(url.pathname);
        return route.abort();
      }
      if (url.pathname === "/api" + visit + "/status") recovered++;
      if (url.pathname === "/api" + visit + "/confirm") {
        confirmations.push(req.postDataJSON());
        if (loseNextReply) {
          loseNextReply = false;
          // The write completed. Drop only its reply before it reaches the tab.
          const reply = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
          if (reply.status() !== 200)
            errors.push("No booking before lost reply");
          return route.abort("failed");
        }
      }
      return route.continue();
    });
    await context.routeWebSocket("**/*", (ws) => {
      errors.push("Unexpected socket");
      return ws.close();
    });
    context.on("page", (page) => {
      page.on("pageerror", (error) => errors.push(error.message));
    });
    const customer = await context.newPage();
    const crew = await context.newPage();
    async function capture(name, page = customer) {
      if (shots)
        await page.screenshot({
          path: join(shots, "g02-" + name + "-" + width + ".png"),
          fullPage: true,
          animations: "disabled",
        });
    }
    const click = async (page, id) => {
      const field = page.locator("#" + id + ":not(:disabled)");
      await field.waitFor();
      if (mobile) await field.tap();
      else await field.press(id === "accepted" ? "Space" : "Enter");
    };
    const checkView = async (page, selector) => {
      await page.locator(selector).waitFor();
      assert.deepEqual(errors, []);
      assert(
        await page
          .locator("html")
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
        width + "px overflow in " + selector,
      );
    };
    async function searchFor(system, open) {
      await customer.goto(origin + search);
      await customer.locator("#zip:enabled").fill("44113");
      await click(customer, "checkZip");
      for (const [field, value] of [
        ["addressId", "cedar-home"],
        ["propertyType", "RESIDENTIAL"],
        ["system", system],
        ["urgency", "STANDARD"],
      ])
        await customer.locator("#" + field).selectOption(value);
      await click(customer, "check");
      await click(customer, "checkOpenings");
      await checkView(customer, "#openingSummary");
      assert.equal(
        await customer.locator("#openings li").count(),
        Number(open),
      );
      assert.equal(
        await customer.locator("#reviewOpening").isVisible(),
        open && system === "HEATING",
      );
    }
    const review = async () => {
      await checkView(customer, "#review");
      assert(await customer.locator("#confirm").isDisabled());
      assert(!(await customer.locator("#accepted").isChecked()));
      const terms = await customer.locator("#summary").innerText();
      assert.match(terms, /January 5, 2027/);
      assert.match(terms, /9:30\s*AM.*10:30\s*AM Eastern/);
      assert.match(terms, /\$99\b/);
    };
    const submit = async () => {
      await click(customer, "accepted");
      await click(customer, "confirm:enabled");
    };
    const day = (state) => checkView(crew, '#day[aria-busy="false"]' + state);

    await searchFor("COOLING", true);
    await searchFor("HEATING", true);
    await capture("opening");
    await click(customer, "reviewOpening");
    await review();
    await capture("review");
    await crew.goto(origin + calendar);
    await day('[data-winner=""]');
    await click(crew, "pause");
    await day('[data-paused="true"]');
    await submit();
    await checkView(customer, "#error");
    assert.match(await customer.locator("#error").innerText(), /paused/i);

    await click(crew, "pause");
    await day('[data-paused="false"]');
    await click(customer, "refresh");
    await review();
    loseNextReply = true;
    await submit();
    await checkView(customer, "#error");
    assert.match(await customer.locator("#error").innerText(), /check status/i);
    assert(await customer.locator("#receipt").isHidden());
    await click(customer, "refresh");
    await checkView(customer, "#receipt");
    const reference = await customer.locator("#reference").innerText();
    assert.match(reference, /^BN-[0-9A-F]{8}$/);
    await capture("receipt");
    await customer.reload();
    await checkView(customer, "#receipt");
    assert.equal(await customer.locator("#reference").innerText(), reference);
    assert.equal(recovered, 2);
    assert.equal(confirmations.length, 2);
    assert.notEqual(confirmations[0].intent, confirmations[1].intent);
    assert(confirmations[1].dayRevision > confirmations[0].dayRevision);

    await click(customer, "office");
    await checkView(customer, "#records");
    await capture("records");
    for (const id of ["booking", "job", "event"]) {
      const text = await customer.locator("#" + id).innerText();
      assert(text.includes(reference));
      assert.match(text, /\$99\b/);
      assert.match(text, /January 5, 2027/);
      assert.match(text, /9:30\s*AM.*10:30\s*AM Eastern/);
    }
    assert.equal(
      await customer.locator("#jobId").textContent(),
      await customer.locator("#eventJobId").textContent(),
    );
    await click(crew, "refresh");
    await day('[data-winner="first"]');
    await capture("crew", crew);
    assert.match(
      await crew.locator("#timeline").innerText(),
      /travel until 11:00\s*AM/i,
    );
    assert.equal(
      await crew.locator("#visitRecords").getAttribute("href"),
      visit + "/office",
    );
    await searchFor("HEATING", false);
    await click(crew, "reset");
    await day('[data-winner=""]');
    await searchFor("HEATING", true);
    await click(customer, "reviewOpening");
    await checkView(customer, "#newSample");
    await click(customer, "newSample");
    await review();
    await click(crew, "second");
    await day('[data-winner="second"]');
    await submit();
    await checkView(customer, "#occupied");
    await click(customer, "office");
    await checkView(customer, "#empty");
    assert.equal(confirmations.length, 3);
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px passed. Heating only, pause, lost reply, status, office match, reset, competing phone job.",
    );
  } finally {
    await context.close();
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    store.close();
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
