// Exercise the homeowner flow on loopback with disposable approved terms.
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

const company = "cedar-air";
const demo = "/eligibility-demo/" + company;
const privatePage = "/eligibility/" + company;
const hvac = {
  path: demo,
  name: "Cedar & Air",
  color: "#176650",
  trade: "hvac",
  services: [
    ["primary", "Heating & cooling diagnostic"],
    ["00000000-0000-4000-8000-000000000002", "Seasonal tune-up"],
  ],
  addresses: ["cedar-home", "cedar-shop", "cedar-managed", "cedar-unknown"],
  price: "$99",
};
const tree = {
  path: "/eligibility-demo/oak-valley",
  name: "Oak Valley Tree Care",
  color: "#774425",
  trade: "tree-service",
  services: [["00000000-0000-4000-8000-000000000003", "Tree assessment"]],
  addresses: ["oak-home"],
  price: "$65",
};
const pest = {
  path: "/eligibility-demo/clover-pest",
  name: "Clover Pest Care",
  color: "#254889",
  trade: "pest-control",
  services: [["00000000-0000-4000-8000-000000000004", "Pest inspection"]],
  addresses: ["clover-home"],
  price: "$85",
};
const pages = [demo, tree.path, pest.path, privatePage];
const sampleZip = "44113";
const sampleHome = {
  addressId: "cedar-home",
  propertyType: "RESIDENTIAL",
  urgency: "STANDARD",
  system: "HEATING",
};
const store = openSetupStore(":memory:");
const server = createSetupServer({ store, context: CEDAR }).listen(
  0,
  "127.0.0.1",
);
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;

async function exercise(browser, width, height) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(5000);
  const errors = [];
  const posts = [];
  const failures = [];
  const page = await context.newPage();
  await context.route("**/*", (route) => {
    const request = route.request();
    const { origin: host, pathname, search } = new URL(request.url());
    const method = request.method();
    if (host === origin && !search) {
      const active = new URL(page.url()).pathname;
      const api = "/api" + active;
      if (
        method === "GET" &&
        ((request.isNavigationRequest() && pages.includes(pathname)) ||
          ["/eligibility.css", "/eligibility.js"].includes(pathname) ||
          (pages.includes(active) && pathname === api))
      )
        return route.continue();
      if (
        method === "POST" &&
        pages.includes(active) &&
        [api + "/zip", api + "/check"].includes(pathname)
      ) {
        posts.push({ pathname, body: request.postDataJSON() });
        return route.continue();
      }
    }
    errors.push("Unexpected " + method + " " + pathname);
    return route.abort();
  });
  await context.routeWebSocket("**/*", (ws) => {
    errors.push("Unexpected WebSocket");
    return ws.close();
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("requestfailed", (r) => errors.push(r.method() + " failed"));
  page.on("response", (r) => {
    if (!r.ok()) failures.push([new URL(r.url()).pathname, r.status()]);
  });
  page.on("console", (m) => {
    if (m.type() === "error" && !/409 \(Conflict\)/.test(m.text()))
      errors.push(m.text());
  });

  const field = (id) => page.locator("#" + id);
  const press = (id) => (mobile ? field(id).tap() : field(id).press("Enter"));
  const fits = async () => {
    assert.deepEqual(errors, []);
    assert(
      await page
        .locator("html")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
      width + "px overflow",
    );
    assert(!new URL(page.url()).search);
  };
  const noSavedAnswers = async () => {
    assert.deepEqual(
      await page.evaluate(async () => [
        globalThis.localStorage.length,
        globalThis.sessionStorage.length,
        await globalThis.indexedDB.databases(),
        await globalThis.caches.keys(),
      ]),
      [0, 0, [], []],
    );
    assert.deepEqual(await context.cookies(), []);
  };
  const capture = async (name = "eligibility") => {
    await fits();
    if (!output) return;
    await page.mouse.move(1, 1);
    await page.screenshot({
      fullPage: true,
      animations: "disabled",
      path: join(output, name + "-" + width + ".png"),
    });
  };
  const openDemo = async (merchant, reload = false) => {
    const { path, name, color, trade, services, price } = merchant;
    if (reload) await noSavedAnswers();
    const [response] = await Promise.all([
      page.waitForResponse(origin + "/api" + path),
      reload ? page.reload() : page.goto(origin + path),
    ]);
    const { offers } = await response.json();
    assert.deepEqual(
      offers.map((offer) => [
        offer.serviceId,
        offer.serviceName,
        offer.businessName,
        offer.color,
        offer.tradeId,
      ]),
      services.map(([id, label]) => [id, label, name, color, trade]),
    );
    await field("zip:enabled").waitFor();
    assert.equal(page.url(), origin + path);
    assert((await page.title()).includes(name));
    assert(await field("brand").isVisible());
    assert.equal(await field("brand").innerText(), name);
    assert.equal(await field("mark").getAttribute("href"), "#mark-" + trade);
    assert(await field("setup").isHidden());
    assert.equal(
      await page.locator('a[href*="/eligibility-demo/"]:visible').count(),
      0,
    );
    assert.equal(
      await field("brand").evaluate((el) =>
        globalThis.getComputedStyle(el).getPropertyValue("--brand").trim(),
      ),
      color,
    );
    assert.deepEqual(
      await field("service option").evaluateAll((options) =>
        options.map((option) => [option.value, option.text]),
      ),
      services,
    );
    assert.equal(await field("service").isVisible(), services.length > 1);
    if (services.length === 1) {
      assert(await field("serviceName").isVisible());
      assert.equal(await field("serviceName").innerText(), services[0][1]);
    }
    assert.equal(await field("price").innerText(), price);
    assert(await field("sampleZip").isVisible());
    assert.equal(await field("zip").inputValue(), "");
    assert(await field("result").isHidden());
    assert(await field("addressId").isHidden());
    assert(await field("availability").isHidden());
    await fits();
  };
  const choose = async (id, value) => {
    assert(await field(id).isVisible(), id + " hidden");
    assert.equal(
      await page.getByLabel(/\S/).and(field(id)).count(),
      1,
      id + " missing label",
    );
    await field(id).selectOption(value);
  };
  const result = async (decision) => {
    await field('result[data-decision="' + decision + '"]').waitFor();
    assert.equal(
      await field("availability").isVisible(),
      decision === "ELIGIBLE",
    );
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /\b\d{1,2}:\d{2}\s*(?:am|pm)\b|booking confirmed|request (?:received|sent)/i,
    );
    await fits();
  };
  const inside = async (
    serviceId = "primary",
    revision = 2,
    addresses = hvac.addresses,
  ) => {
    assert(await field("addressId").isHidden());
    assert(await field("availability").isHidden());
    const before = posts.length;
    await field("zip").fill(sampleZip);
    await press("checkZip");
    await field("addressId").waitFor();
    assert.deepEqual(
      await field("addressId option").evaluateAll((options) =>
        options.map((option) => option.value),
      ),
      ["", ...addresses],
    );
    assert.equal(posts.length, before + 1);
    assert.deepEqual(posts.at(-1), {
      pathname: "/api" + new URL(page.url()).pathname + "/zip",
      body: { serviceId, revision, zip: sampleZip },
    });
    assert(await field("availability").isHidden());
    for (const id of Object.keys(sampleHome))
      assert.equal(await field(id).inputValue(), "");
    await fits();
  };
  const details = async (overrides = {}) => {
    const values = { ...sampleHome, ...overrides };
    for (const [id, value] of Object.entries(values)) {
      if (id === "system" && (await field(id).isHidden())) {
        assert.equal(value, "OTHER");
      } else await choose(id, value);
    }
    return values;
  };
  const check = async (decision, values) => {
    const prior = posts.findLast((post) => post.pathname.endsWith("/zip"));
    const before = posts.length;
    const labels = await field("details")
      .locator("select:enabled option:checked")
      .allTextContents();
    await press("check");
    await result(decision);
    if (decision === "OFFICE_REVIEW") {
      assert.match(await field("result").innerText(), /office review/i);
      assert.match(await field("result").innerText(), /no time is reserved/i);
    }
    const recap = await field("recap").innerText();
    for (const label of labels) assert(recap.includes(label.split(" · ")[0]));
    if (
      values.system === "OTHER" &&
      !labels.some((label) => label.startsWith("Other"))
    )
      assert.doesNotMatch(recap, /Heating|Cooling|Other or unsure/i);
    assert.equal(posts.length, before + 1);
    assert.deepEqual(posts.at(-1), {
      pathname: prior.pathname.replace(/\/zip$/, "/check"),
      body: { ...prior.body, ...values },
    });
  };

  try {
    await openDemo(hvac);
    if (width === 1440) await capture("hvac");
    assert.match(await field("terms").innerText(), /pay/i);
    await field("zip").fill("4411");
    await press("checkZip");
    await field("error").waitFor();
    assert(await field("zip:focus").isVisible());
    assert.equal(await field("zip").getAttribute("aria-invalid"), "true");
    assert.equal(posts.length, 0);
    await field("zip").fill("00000");
    await press("checkZip");
    await result("OUT_OF_AREA");
    assert(await field("addressId").isHidden());
    assert.deepEqual(posts, [
      {
        pathname: "/api" + demo + "/zip",
        body: { serviceId: "primary", revision: 2, zip: "00000" },
      },
    ]);
    await press("sampleZip");
    assert.equal(await field("zip").inputValue(), sampleZip);
    await inside();
    // A matching ZIP alone must never advance to the availability step.
    await press("check");
    await field("error").waitFor();
    assert(await field("addressId:focus").isVisible());
    assert.equal(posts.length, 2);
    assert(await field("availability").isHidden());
    const home = await details();
    if (width === 1440) await capture();
    await check("ELIGIBLE", home);
    await noSavedAnswers();
    if (width === 390) await capture();
    await press("edit");
    for (const [id, value] of Object.entries(home))
      assert.equal(await field(id).inputValue(), value);
    assert(await field("availability").isHidden());
    for (const [overrides, outcome] of [
      [
        { addressId: "cedar-shop", propertyType: "COMMERCIAL" },
        "PROPERTY_UNSUPPORTED",
      ],
      [
        { addressId: "cedar-managed", propertyType: "MANAGED" },
        "PROPERTY_UNSUPPORTED",
      ],
      [{ addressId: "cedar-unknown" }, "ADDRESS_UNVERIFIED"],
      [{ propertyType: "COMMERCIAL" }, "PROPERTY_MISMATCH"],
      [{ urgency: "URGENT" }, "URGENT"],
      [{ system: "OTHER" }, "SERVICE_UNSUPPORTED"],
    ]) {
      await check(outcome, await details(overrides));
      await press("edit");
    }
    await check("ELIGIBLE", await details({ system: "COOLING" }));
    await press("change");
    const tuneup = hvac.services[1][0];
    await choose("service", tuneup);
    assert.equal(await field("price").innerText(), "$129");
    await inside(tuneup);
    await check("OFFICE_REVIEW", await details());
    await openDemo(hvac, true);
    for (const [merchant, decision] of [
      [tree, "OFFICE_REVIEW"],
      [pest, "SERVICE_UNSUPPORTED"],
    ]) {
      await openDemo(merchant);
      if (merchant === tree && width === 390) await capture("tree");
      if (merchant === pest && width === 320) await capture("pest");
      await press("sampleZip");
      assert.equal(await field("zip").inputValue(), sampleZip);
      await inside(merchant.services[0][0], 2, merchant.addresses);
      assert(await field("system").isHidden());
      await check(
        decision,
        await details({ addressId: merchant.addresses[0], system: "OTHER" }),
      );
      if (merchant === tree) {
        assert.match(
          await field("rule").innerText(),
          /estimate visit.*work is quoted separately/i,
        );
        if (width === 320) await capture();
      }
      await press("edit");
      await press("change");
      assert(await field("service").isHidden());
      assert(await field("serviceName").isVisible());
      assert.equal(
        await field("serviceName").innerText(),
        merchant.services[0][1],
      );
      assert.equal(await field("price").innerText(), merchant.price);
      await openDemo(merchant, true);
    }
    assert.deepEqual(failures, []);
    await noSavedAnswers();
    console.log(
      width +
        "px: three distinct brands, services, addresses and reloads, ZIP correction, property, urgency, systems, estimate, tune-up and unsupported service passed.",
    );
    if (width !== 1440) return;

    // A response that contradicts the approved rule must stop both paths.
    for (const [index, decision] of [
      [0, "OFFICE_REVIEW"],
      [1, "ELIGIBLE"],
    ]) {
      await openDemo(hvac);
      await choose("service", { index });
      await inside(await field("service").inputValue());
      await details();
      await page.route(
        origin + "/api" + demo + "/check",
        (route) => route.fulfill({ json: { decision } }),
        { times: 1 },
      );
      await press("check");
      await field("reload").waitFor();
      assert(await field("error").isVisible());
      assert(await field("result").isHidden());
      assert(await field("availability").isHidden());
    }

    // Exercise the separate private preview with a real revision change in this fixture.
    await page.goto(origin + privatePage);
    await field("empty").waitFor();
    assert(await field("availability").isHidden());
    assert.equal(
      await field("setup").getAttribute("href"),
      "/setup/" + company,
    );
    const save = (revision, feeCents) =>
      store.save(CEDAR, company, {
        serviceId: "primary",
        expectedRevision: revision,
        draft: {
          ...store.read(CEDAR, company).draft,
          feeCents,
          rule: "A",
          calendarOwner: "crew-1",
        },
      });
    const approve = (revision) =>
      store.approve(CEDAR, company, {
        serviceId: "primary",
        expectedRevision: revision,
        acknowledged: true,
        tradeId: "hvac",
        templateId: "diagnostic-v1",
      });
    save(0, 11200);
    await page.reload();
    await field("empty").waitFor();
    approve(1);
    save(2, 14500);
    await page.reload();
    await field("price").filter({ hasText: "$112" }).waitFor();
    assert.equal(await field("mark").getAttribute("href"), "#home");
    assert(await field("sampleZip").isHidden());
    await inside();
    await details();
    approve(3);
    await press("check");
    await field("reload").waitFor();
    assert(await field("error").isVisible());
    assert(await field("availability").isHidden());
    assert.deepEqual(failures, [["/api" + privatePage + "/check", 409]]);
    await press("reload");
    await field("price").filter({ hasText: "$145" }).waitFor();
    await inside("primary", 4);
    await check("ELIGIBLE", await details());
    const saved = store.list(CEDAR, company);
    for (const merchant of [hvac, tree, pest]) await openDemo(merchant);
    assert.deepEqual(store.list(CEDAR, company), saved);
    assert.equal(store.read(CEDAR, company).revision, 4);
    await noSavedAnswers();
    console.log(
      "Only approved terms appeared. Reapproval invalidated stale pricing and reload restored eligibility.",
    );
  } finally {
    await context.close();
    assert.deepEqual(errors, []);
  }
}

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH,
  });
  const initial = store.list(CEDAR, company);
  for (const [width, height] of [
    [390, 844],
    [320, 720],
    [1440, 900],
  ]) {
    assert.deepEqual(store.list(CEDAR, company), initial);
    await exercise(browser, width, height);
  }
} finally {
  await browser?.close();
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
  store.close();
}
