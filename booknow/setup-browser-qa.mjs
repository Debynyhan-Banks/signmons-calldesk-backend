// One disposable office fixture shared across desktop, phone and stale-tab checks.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { trades } from "./setup-catalog.mjs";
import { createSetupServer } from "./setup-preview.mjs";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";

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

async function openOffice(browser, errors, origin, company, width, height) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: mobile,
    isMobile: mobile,
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(6000);
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin)
      return route.continue();
    errors.push("Non-preview request");
    return route.abort();
  });
  await context.routeWebSocket("**/*", (socket) => {
    errors.push("Unexpected WebSocket");
    return socket.close();
  });
  const page = await context.newPage();
  const failed = [];
  const writes = [];
  page.on("request", (r) => {
    if (r.method() !== "GET")
      writes.push(r.method() + " " + new URL(r.url()).pathname);
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("requestfailed", (r) =>
    failed.push([r.method(), new URL(r.url()).pathname, "aborted"]),
  );
  page.on("console", (event) => {
    if (
      event.type() === "error" &&
      !/409 \(Conflict\)|net::ERR_FAILED/.test(event.text())
    )
      errors.push(event.text());
  });
  page.on("response", (r) => {
    if (!r.ok())
      failed.push([
        r.request().method(),
        new URL(r.url()).pathname,
        r.status(),
      ]);
  });

  const field = (id) => page.locator("#" + id);
  const ready = async () => {
    await field("businessName:enabled").waitFor();
    assert.ok(await field("businessName").inputValue());
    await fits();
  };
  const fits = async () => {
    assert(
      await page
        .locator("html")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
      width + "px overflow",
    );
  };
  const press = async (id, toggle = false) => {
    if (mobile) {
      const target = toggle
        ? page.locator('label[for="' + id + '"]')
        : field(id);
      await target.tap();
    } else await field(id).press(toggle ? "Space" : "Enter");
  };
  const status = (message) =>
    field("status").filter({ hasText: message }).waitFor();
  const save = async () => {
    await press("save");
    await status("Draft saved");
  };
  const reload = async (serviceId = "primary") => {
    const path =
      "/api/setup/" +
      company +
      (serviceId === "primary" ? "" : "/services/" + serviceId);
    await Promise.all([
      page.waitForResponse(
        (r) => r.url() === origin + path && r.status() === 200,
      ),
      press("reload"),
    ]);
    await ready();
  };
  const blocked = async () => {
    assert.equal(await field("approve").isDisabled(), true);
    assert.equal(await field("acknowledged").isEnabled(), false);
  };
  const approve = async () => {
    assert(await field("approve").isDisabled());
    await press("acknowledged", true);
    await press("approve");
    await status("Version approved");
  };
  const preview = async (terms, capture = false, prefix = "setup") => {
    if (mobile) await press("showPreview");
    await field("preview").waitFor();
    await fits();
    assert(await field("previewAction").isDisabled());
    const detail = await field("previewDetail").innerText();
    if (terms.rule === "C") assert.match(detail, /No time is reserved/i);
    if (terms.rule === "A") assert.match(detail, /Pay at your visit/i);
    const currency = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: terms.feeCents % 100 ? 2 : 0,
    });
    const trade = trades.find((entry) => entry.id === terms.tradeId);
    const service = trade.templates.find(
      (entry) => entry.id === terms.templateId,
    );
    assert.ok(service);
    const displayed = {
      Trade: trade.label,
      Service: terms.serviceName,
      Description: terms.serviceDescription,
      Name: terms.businessName,
      Fee: currency.format(terms.feeCents / 100),
      Duration: terms.durationMinutes + " min",
      Zip: terms.zip,
      Zone: {
        "America/New_York": "Eastern time",
        "America/Chicago": "Central time",
      }[terms.timeZone],
      Exclusions: terms.exclusions,
      Rule:
        { A: "Pay at visit", C: "Office review" }[terms.rule] ?? "Rule pending",
    };
    for (const [key, value] of Object.entries(displayed)) {
      const part = field("preview" + key);
      assert(await part.isVisible(), key + " hidden");
      assert.equal((await part.textContent()).trim(), value, key);
    }
    const brand = await field("preview").evaluate((el) =>
      el.style.getPropertyValue("--brand"),
    );
    assert.equal(brand.trim().toLowerCase(), terms.color);
    assert.doesNotMatch(
      await field("preview").innerText(),
      /crew-1|calendar owner|request contact/i,
    );
    if (output && capture) {
      await page.locator("header").scrollIntoViewIfNeeded();
      if (mobile) await page.touchscreen.tap(1, 1);
      await page.mouse.move(1, 1);
      await page.screenshot({
        path: join(output, prefix + "-" + width + ".png"),
        fullPage: true,
        animations: "disabled",
      });
    }
    if (mobile) await press("edit");
  };
  await page.goto(origin + "/setup/" + company);
  await ready();
  return {
    field,
    press,
    save,
    blocked,
    approve,
    preview,
    failed,
    writes,
    ready,
    reload,
    page,
  };
}

async function checkSetup({ store, start, open }) {
  const origin = await start(CEDAR);
  const read = () => store.read(CEDAR, "cedar-air");
  const desk = await open(origin, "cedar-air", 1440, 900);
  await desk.preview(read().draft);
  await desk.blocked();
  const draft = {
    tradeId: "hvac",
    templateId: "diagnostic-v1",
    visitType: "service",
    questionIds: [],
    serviceName: "Heating & cooling diagnostic",
    serviceDescription:
      "A technician checks one system and explains the findings.",
    businessName: "Lakeview Heating & Air",
    color: "#13586d",
    zip: "53202",
    timeZone: "America/Chicago",
    feeCents: 11950,
    durationMinutes: 75,
    exclusions: "Parts and repairs require a separate quote.",
    rule: null,
    calendarOwner: null,
    requestContact: null,
  };
  for (const key of [
    "businessName",
    "color",
    "zip",
    "durationMinutes",
    "exclusions",
  ])
    await desk.field(key).fill(String(draft[key]));
  await desk.field("fee").fill("119.50");
  await desk.field("timeZone").selectOption(draft.timeZone);
  await desk.save();
  await desk.blocked();
  assert.deepEqual(read().draft, draft);
  assert.equal(read().approved, null);
  await desk.preview(draft);

  await desk.press("pay", true);
  await desk.save();
  await desk.blocked();
  await desk.field("calendarOwner").selectOption("crew-1");
  await desk.save();
  const pay = { ...draft, rule: "A", calendarOwner: "crew-1" };
  const phone = await open(origin, "cedar-air", 390, 844);
  await phone.preview(pay);
  await phone.field("fee").fill("25");
  await phone.blocked();
  await desk.press("acknowledged", true);
  assert(await desk.field("approve").isEnabled());
  await desk.field("fee").fill("119.501");
  await desk.blocked();
  assert.equal(await desk.field("acknowledged").isChecked(), false);
  await desk.field("fee").fill("119.50");
  await desk.approve();
  const approved = read();
  assert.deepEqual(approved.approved.terms, pay);
  await desk.preview(pay, true);
  await phone.press("save");
  await phone.field("error").waitFor();
  assert.match(await phone.field("error").innerText(), /out of date/i);
  assert.deepEqual(phone.failed, [["PUT", "/api/setup/cedar-air", 409]]);
  assert(await phone.field("save").isDisabled());
  assert(await phone.field("showPreview").isDisabled());
  assert(await phone.field("preview").isHidden());
  assert.deepEqual(read(), approved);
  await phone.reload();
  assert.equal(Number(await phone.field("fee").inputValue()), 119.5);
  await phone.preview(pay, true);
  console.log(
    "1440px and 390px passed with matching pay-at-visit terms and stale-tab recovery.",
  );

  const narrow = await open(origin, "cedar-air", 320, 640);
  await narrow.press("review", true);
  await narrow.field("fee").fill("89");
  await narrow.save();
  await narrow.blocked();
  assert.equal(read().draft.calendarOwner, null);
  assert.deepEqual(read().approved, approved.approved);
  await narrow.field("requestContact").selectOption("office");
  await narrow.save();
  await narrow.page.reload();
  await narrow.ready();
  await narrow.approve();
  const review = {
    ...draft,
    rule: "C",
    requestContact: "office",
    feeCents: 8900,
  };
  assert.deepEqual(read().approved.terms, review);
  await narrow.preview(review, true);
  assert.deepEqual(
    store.readApproval(CEDAR, "cedar-air", approved.revision),
    approved.approved,
  );
  console.log(
    "320px passed with office review, required contact, reload and earlier terms retained.",
  );

  const mapleOrigin = await start(MAPLE);
  const maple = await open(mapleOrigin, "maple-air", 390, 844);
  const other = store.read(MAPLE, "maple-air");
  assert.equal(other.revision, 0);
  assert.equal(other.draft.businessName, "Maple Air");
  await maple.preview(other.draft);
  assert.doesNotMatch(
    await maple.page.locator("body").textContent(),
    /Cedar|Lakeview/,
  );
  // Commit one edit, then lose the reply. The office must recover by reading.
  await maple.field("fee").fill("130");
  let committed;
  await maple.page.route(
    mapleOrigin + "/api/setup/maple-air",
    async (route) => {
      assert.equal(route.request().method(), "PUT");
      committed = await route.fetch({ maxRedirects: 0 });
      return route.abort();
    },
    { times: 1 },
  );
  await maple.press("save");
  await maple.field("error").waitFor();
  assert.equal(committed.status(), 200);
  assert.match(await maple.field("error").innerText(), /verify this draft/i);
  assert(await maple.field("save").isDisabled());
  assert(await maple.field("showPreview").isDisabled());
  await maple.reload();
  const resumed = store.read(MAPLE, "maple-air");
  assert.equal(resumed.revision, 1);
  assert.deepEqual(resumed.draft, { ...other.draft, feeCents: 13000 });
  await maple.preview(resumed.draft);
  assert.deepEqual(maple.failed, [["PUT", "/api/setup/maple-air", "aborted"]]);
  for (const office of [desk, narrow]) assert.deepEqual(office.failed, []);
  const save = "PUT /api/setup/cedar-air";
  const approve = "POST /api/setup/cedar-air/approve";
  assert.deepEqual(desk.writes, [save, save, save, approve]);
  assert.deepEqual(phone.writes, [save]);
  assert.deepEqual(narrow.writes, [save, save, approve]);
  assert.deepEqual(maple.writes, ["PUT /api/setup/maple-air"]);
  console.log(
    "Second office kept a separate brand and recovered a lost save reply with one write. Only expected local requests observed.",
  );
}

// Each replay gets its own disposable company database and guarded browser.
export async function runSetupQA(check) {
  const dir = await mkdtemp(join(tmpdir(), "booknow-s02-"));
  const servers = [];
  const errors = [];
  let store, browser;
  async function start(context) {
    const server = createSetupServer({ store, context }).listen(0, "127.0.0.1");
    servers.push(server);
    await once(server, "listening");
    return "http://127.0.0.1:" + server.address().port;
  }
  try {
    store = openSetupStore(join(dir, "office.sqlite"));
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH,
    });
    await check({ store, start, open: openOffice.bind(null, browser, errors) });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    for (const server of servers) {
      if (!server.listening) continue;
      const stopped = once(server, "close");
      server.close();
      server.closeAllConnections();
      await stopped;
    }
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await runSetupQA(checkSetup);
}
