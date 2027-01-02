// Rehearse fictional tasks only. Nothing here times or scores a person.
import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openRehearsal } from "./usability-preview.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
let shots;
if (process.env.BOOKNOW_USABILITY_SHOTS === "1") {
  const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  shots = await mkdtemp(join(scratch, "usability-qa-"));
  console.log(shots);
}

const service = "Heating & cooling diagnostic";
const bookingPath = "/api/cedar-air/bookings";

async function includes(locator, ...terms) {
  const contents = await locator.innerText();
  for (const term of terms)
    assert(contents.includes(term), "Missing " + term + " in " + contents);
}

async function exercise(browser, width, height, touch) {
  const demo = await openRehearsal();
  const contexts = [],
    errors = [];
  const origin = (url) => new URL(url).origin;
  async function open(url) {
    const host = new URL(url);
    assert.equal(host.protocol, "http:");
    assert.equal(host.hostname, "127.0.0.1");
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile: touch,
      hasTouch: touch,
      timezoneId: "America/Los_Angeles",
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    contexts.push(context);
    context.setDefaultTimeout(8000);
    await context.route("**/*", (route) => {
      const target = new URL(route.request().url());
      if (target.origin === host.origin) return route.continue();
      errors.push("Unexpected origin");
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (page) =>
      page.on("pageerror", (err) => errors.push(err.message)),
    );
    context.on("requestfailed", (r) => errors.push(r.url()));
    context.on("response", (r) => {
      if (
        !r.ok() &&
        !(
          r.url() === origin(demo.homeowner) + bookingPath && r.status() === 409
        )
      )
        errors.push([r.status(), r.url()]);
    });
    const page = await context.newPage();
    await page.goto(url);
    return page;
  }
  async function press(page, selector) {
    const el = page.locator(selector).first();
    await (touch ? el.tap() : el.click());
  }
  async function check(page, name) {
    assert.deepEqual(errors, []);
    assert(
      await page
        .locator("html")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
      name + " overflow",
    );
    if (shots)
      await page.screenshot({
        path: join(shots, `usability-${name}-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
  }
  async function times(url, outside = false) {
    const page = await open(url);
    await press(page, 'label:has(input[value="diagnostic"])');
    const zip = page.locator("#zip");
    if (outside) {
      await zip.fill("00000");
      await press(page, "#continue");
      assert.match(
        await page.locator("#message").innerText(),
        /outside.*44113/,
      );
      assert.equal(await page.locator("[data-slot]").count(), 0);
    }
    await zip.fill("44113");
    await press(page, "#continue");
    await includes(page.locator(".lede"), service, "$99 at visit");
    return page;
  }
  async function review(page) {
    await press(page, "[data-slot]:enabled");
    const chosen = page.locator('[data-slot][aria-pressed="true"]');
    const slot = await chosen.getAttribute("data-slot");
    const time = await chosen.innerText();
    const date = await page
      .locator('[data-date][aria-pressed="true"]')
      .getAttribute("aria-label");
    await press(page, "#continue");
    await includes(
      page.locator(".summary"),
      date,
      time,
      service,
      "$99",
      "No payment today",
    );
    return { slot, time, date };
  }
  async function confirm(page, choice, conflict = false) {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === origin(page.url()) + bookingPath),
      press(page, "#confirm"),
    ]);
    const body = response.request().postDataJSON();
    assert.equal(body.slot, choice.slot);
    assert.equal(body.source, "website");
    const result = await response.json();
    if (conflict) {
      assert.equal(response.status(), 409);
      assert.equal(result.error, "SLOT_TAKEN");
      return { body };
    }
    assert.equal(response.status(), 200);
    const receipt = result.booking;
    assert.deepEqual(receipt, {
      reference: receipt.reference,
      status: "confirmed",
      source: "website",
      zip: "44113",
      service: "diagnostic",
      price: 99,
      time: choice.time,
      date: choice.slot.slice(0, 10),
    });
    await page.getByRole("heading", { name: "Demo visit confirmed" }).waitFor();
    assert.match(receipt.reference, /^BN-/);
    assert.equal(
      await page.locator("#reference").innerText(),
      receipt.reference,
    );
    await includes(
      page.locator(".summary"),
      service,
      "44113",
      choice.date,
      "Arrival at " + choice.time + " Eastern",
      "60 minutes",
      "Repairs quoted separately",
      "Due at visit",
      "$99",
      "No payment today",
    );
    return { body, receipt };
  }

  async function materials() {
    const kit = await open(demo.review);
    const controls = "input,textarea,select,form,script,[contenteditable]";
    assert.equal(await kit.locator(controls).count(), 0);
    await check(kit, "kit");
    const prompts = await kit.locator(".prompt").allInnerTexts();
    assert.equal(prompts.length, 3);
    for (const [i, id] of ["homeowner", "office", "owner", "notes"].entries()) {
      await press(kit, 'a[href="#' + id + '"]');
      await kit.locator("#" + id + ":target").waitFor();
      assert.equal(
        await kit.locator("article:visible").count(),
        i === 3 ? 0 : 1,
      );
      assert.equal(await kit.locator("nav:visible,aside:visible").count(), 0);
      if (i < 3) {
        assert.equal(
          await kit.locator(".prompt:visible").innerText(),
          prompts[i],
        );
        assert.equal(await kit.locator("#notes").isVisible(), false);
        if (id === "owner")
          await includes(
            kit.locator("#owner"),
            "Blue",
            "$129",
            "44113",
            "Crew 1",
          );
      } else {
        await includes(
          kit.locator("#notes"),
          "Consent confirmed",
          "First action",
          "Elapsed seconds",
          "Eligible or excluded",
          "Leave blank",
        );
      }
      await check(kit, id + "-card");
      await press(kit, ".return");
    }
    await press(kit, "nav a.primary");
    await kit.locator("#guide").waitFor();
    assert.equal(await kit.locator(controls).count(), 0);
    assert.deepEqual(
      (await kit.locator("blockquote").allInnerTexts()).slice(1),
      prompts,
    );
    await press(kit, 'a[href="#close"]');
    await includes(
      kit.locator("#guide"),
      "zero critical failures",
      "ten minutes",
      "5 of 5 offices",
      "separate approval",
    );
    await check(kit, "guide");
  }

  async function homeowner() {
    const first = await times(demo.homeowner, true);
    const original = await review(first);
    // A second household takes that time with a distinct booking intent.
    const other = await times(demo.homeowner);
    const same = await review(other);
    assert.deepEqual(same, original);
    const taken = await confirm(other, same);
    const rejected = await confirm(first, original, true);
    assert.notEqual(rejected.body.intent, taken.body.intent);
    await first.getByText(/no longer available/).waitFor();
    assert.equal(await first.locator("#reference").count(), 0);
    assert(await first.locator(`[data-slot="${original.slot}"]`).isDisabled());
    assert(await first.locator("#continue").isDisabled());
    await check(first, "taken");
    const next = await review(first);
    assert.notEqual(next.slot, original.slot);
    const saved = await confirm(first, next);
    assert.equal(saved.body.intent, rejected.body.intent);
    assert.notEqual(saved.receipt.reference, taken.receipt.reference);
  }
  async function office() {
    const desk = await open(demo.office);
    await desk.getByText(/No demo appointments yet/).waitFor();
    const page = await times(demo.receipt);
    const choice = await review(page);
    // A same-origin popup inherits the review tab's sessionStorage just
    // like duplicating that tab. Verify both real POSTs match exactly.
    const [retry] = await Promise.all([
      page.waitForEvent("popup"),
      page.evaluate(() => {
        globalThis.open(globalThis.location.href, "_blank");
      }),
    ]);
    await retry.locator("#confirm").waitFor();
    const saved = await confirm(page, choice);
    assert.deepEqual(await confirm(retry, choice), saved);
    const ref = saved.receipt.reference;
    const officeDate = new Date(
      saved.receipt.date + "T12:00:00Z",
    ).toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "America/New_York",
    });
    async function inspect(status) {
      await press(desk, "#reload");
      await desk.locator("article ." + status).waitFor();
      const record = desk.locator("article");
      assert.equal(await record.count(), 1);
      assert.equal(await record.locator(".row b").textContent(), status);
      assert.deepEqual(
        await desk.locator(".counts b").allTextContents(),
        status === "confirmed" ? ["1", "0", "0"] : ["0", "0", "1"],
      );
      await includes(
        record,
        ref,
        service,
        officeDate + " · " + choice.time,
        "44113",
        status === "confirmed" ? "$99 at visit" : "$99 visit fee waived",
        "Website",
      );
      await check(desk, status);
      const fresh = await times(demo.receipt);
      assert.equal(
        await fresh.locator(`[data-slot="${choice.slot}"]`).isEnabled(),
        status === "cancelled",
      );
    }
    await inspect("confirmed");
    await press(page, "#cancel");
    await press(page, "#yes-cancel");
    await page.getByRole("heading", { name: "Demo visit cancelled" }).waitFor();
    assert.equal(await page.locator("#reference").innerText(), ref);
    await includes(page.locator(".summary"), "Nothing due");
    await inspect("cancelled");
  }
  async function owner() {
    const page = await open(demo.owner);
    const field = (id) => page.locator("#" + id);
    const act = (id) => press(page, "#" + id);
    assert.equal(await field("businessName").inputValue(), "");
    await act("businessExample");
    await field("color").fill("#234979");
    await act("next");
    await act("serviceExample");
    await field("fee").fill("129");
    await act("payAtVisit");
    await act("next");
    await act("crew");
    await act("next");
    await field("acknowledge").waitFor();
    const terms = [
      "Cedar & Air",
      service,
      "checks one system",
      "Repairs are quoted separately.",
      "44113",
      "60 minutes",
      "$129",
      "Pay at visit",
      "9:30–10:30 a.m. Eastern",
    ];
    await includes(field("summary"), ...terms);
    if (touch) await act("preview");
    await field("homeowner").waitFor();
    await includes(field("homeowner"), ...terms);
    assert.equal(
      await page
        .locator(".hero")
        .evaluate((el) => globalThis.getComputedStyle(el).backgroundColor),
      "rgb(35, 73, 121)",
    );
    if (touch) await act("edit");
    assert(await field("approve").isDisabled());
    await act("acknowledge");
    await act("approve");
    await field("code").fill("246810");
    await act("verify");
    await field("accepted").waitFor();
    await includes(field("agreementText"), "$129");
    await act("accepted");
    await act("confirm");
    await field("checkOffice").waitFor();
    const ref = await field("reference").innerText();
    assert.match(ref, /^BN-[0-9A-F]{8}$/);
    await act("checkOffice");
    await field("officeMatch").waitFor();
    await includes(field("summary"), ...terms);
    await includes(field("officeMatch"), "Website (sample)", "Crew 1");
    assert.deepEqual(await field("records").locator("dt").allTextContents(), [
      "Booking",
      "Job",
      "Calendar event",
    ]);
    assert.deepEqual(await field("records").locator("dd").allTextContents(), [
      ref,
      ref,
      ref,
    ]);
    await check(page, "matched");
  }

  try {
    assert.equal(origin(demo.receipt), origin(demo.office));
    assert.equal(
      new Set(
        [demo.review, demo.owner, demo.office, demo.homeowner].map(origin),
      ).size,
      4,
    );
    await materials();
    await owner();
    await homeowner();
    await office();
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (touch ? "touch" : "desktop") +
        " synthetic rehearsal passed. Branded setup matched, ZIP and taken time recovered, one office visit after retry, cancelled time reopened.",
    );
  } finally {
    try {
      await Promise.all(contexts.map((c) => c.close()));
    } finally {
      await demo.close();
    }
  }
}

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH,
});
try {
  await exercise(browser, 1440, 900, false);
  await exercise(browser, 390, 844, true);
} finally {
  await browser.close();
}
