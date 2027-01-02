// Private setup, one fresh office per viewport. Real browser interactions,
// no provider. Compare the office match to an independent read of the files.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { guidedPreview } from "./guided-preview.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
await mkdir(scratch, { recursive: true, mode: 0o700 });
const shots =
  process.env.BOOKNOW_GUIDED_SHOTS === "1" &&
  (await mkdtemp(join(scratch, "guided-qa-")));
if (shots) console.log(shots);

const path = "/guided-demo/cedar-air";
const api = "/api" + path;
const home = api + "/homeowner";
const office = api + "/office";
const draft = {
  businessName: "Cedar Valley Heating",
  color: "#234979",
  serviceName: "Heating system diagnostic",
  serviceDescription:
    "A technician checks one furnace and explains the findings.",
  exclusions: "Repairs and parts are quoted separately.",
  fee: "118.50",
};
const visit = {
  company: "cedar-air",
  businessName: draft.businessName,
  serviceName: draft.serviceName,
  feeCents: 11850,
  revision: 2,
  timeZone: "America/New_York",
  start: "2027-01-12T14:30:00.000Z",
  end: "2027-01-12T15:30:00.000Z",
};

function readRows(dir, file, sql) {
  const db = new DatabaseSync(join(dir, file), { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

function approved(dir) {
  return readRows(
    dir,
    "setup.sqlite",
    "SELECT revision, terms FROM setup_revisions WHERE approved = 1",
  );
}

function checkBooking(dir, saved, match) {
  const { reference, version } = saved;
  assert.match(reference, /^BN-[0-9A-F]{8}$/);
  assert.equal(saved.state, "BOOKED");
  assert.deepEqual(saved.visit, visit);
  assert.equal(Object.hasOwn(saved, "records"), false);
  const { records, source, matched, ...receipt } = match;
  assert.deepEqual(receipt, saved);
  assert.equal(source, "Website (sample)");
  assert.equal(matched, true);
  const file = "visit.sqlite.a";
  const only = (table) => {
    const rows = readRows(dir, file, "SELECT * FROM " + table);
    assert.equal(rows.length, 1, table);
    return rows[0];
  };
  const row = only("journey");
  const { jobId, eventId } = row;
  assert.equal(row.serviceId, "primary");
  assert.equal(row.revision, visit.revision);
  assert.equal(row.reference, reference);
  assert.equal(row.version, version);
  assert.equal(row.state, "BOOKED");
  assert(jobId && eventId && jobId !== eventId);
  const booking = { ...visit, reference, state: "BOOKED" };
  const job = { ...booking, jobId };
  assert.deepEqual(records, { booking, job, event: { ...job, eventId } });
  for (const table of ["bookings", "jobs", "calendar_events"]) {
    const record = only(table);
    assert.equal(record.crew, "crew-1");
    if (table !== "jobs") assert.equal(record.eventId, eventId);
    for (const [key, value] of Object.entries(job))
      assert.equal(record[key], value, key);
  }
}

async function exercise(browser, width, height) {
  const touch = width < 600;
  const dir = await mkdtemp(join(scratch, "guided-test-"));
  let server, origin, context, page;
  let loseConfirm = false,
    missing,
    saved,
    corrupt = false,
    match;
  const errors = [],
    writes = [];
  const field = (id) => page.locator("#" + id);
  const read = (id) => field(id).innerText();
  const ready = (id) => field(id).waitFor();
  async function network(route) {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method(),
      routePath = url.pathname;
    if (url.origin === origin && !url.search) {
      if (method === "GET") {
        if (routePath === office) {
          const response = await route.fetch({ maxRedirects: 0 });
          assert.equal(response.status(), 200);
          match = await response.json();
          if (corrupt) {
            corrupt = false;
            const changed = structuredClone(match);
            changed.records.job.feeCents++;
            return route.fulfill({ response, json: changed });
          }
          return route.fulfill({ response });
        }
        if ([path, "/guided.css", "/guided.js", api, home].includes(routePath))
          return route.continue();
      }
      if (
        (method === "PUT" && routePath === api) ||
        (method === "POST" &&
          (routePath === api + "/approve" || routePath === home))
      ) {
        const body = req.postDataJSON();
        const kind =
          routePath === home
            ? body.action
            : method === "PUT"
              ? "save"
              : "approve";
        writes.push(kind);
        if (loseConfirm && kind === "confirm") {
          loseConfirm = false;
          missing = req;
          const response = await route.fetch({ maxRedirects: 0 });
          assert.equal(response.status(), 200);
          saved = await response.json();
          return route.abort();
        }
        return route.continue();
      }
    }
    errors.push("Unexpected " + method + " " + req.url());
    return route.abort();
  }

  async function stop() {
    await context?.close();
    if (server?.listening) {
      const done = once(server, "close");
      server.close();
      server.closeAllConnections();
      await done;
    }
  }

  async function start() {
    server = guidedPreview(dir).listen(0, "127.0.0.1");
    await once(server, "listening");
    origin = "http://127.0.0.1:" + server.address().port;
    context = await browser.newContext({
      viewport: { width, height },
      isMobile: touch,
      hasTouch: touch,
      timezoneId: "America/Los_Angeles",
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    context.setDefaultTimeout(6000);
    await context.route("**/*", network);
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("requestfailed", (r) => {
      if (r !== missing) errors.push(r.url());
    });
    context.on("response", (r) => {
      if (!r.ok() || r.headers()["cache-control"] !== "no-store")
        errors.push([r.status(), r.url()]);
    });
    page = await context.newPage();
    page.on("pageerror", (err) => errors.push(err.message));
    await page.goto(origin + path);
  }

  // Walk actual Tab order. On touch layouts, use tap for the actions.
  async function focus(id) {
    const el = field(id);
    await el.waitFor();
    for (let i = 0; i < 32; i++) {
      if (await el.evaluate((e) => e === e.ownerDocument.activeElement)) return;
      await page.keyboard.press("Tab");
    }
    assert.fail("Unreachable by keyboard: " + id);
  }
  async function press(id, toggle = false) {
    if (touch) return field(id).tap();
    await focus(id);
    await page.keyboard.press(toggle ? "Space" : "Enter");
  }
  async function type(id, value = draft[id]) {
    if (touch || id === "color") await field(id).fill(value);
    else {
      await focus(id);
      await page.keyboard.type(value);
    }
    assert.equal(await field(id).inputValue(), value);
  }
  async function checkScreen(name) {
    assert.deepEqual(errors, []);
    assert.equal(page.url(), origin + path);
    assert.equal(
      await page.getByRole("button", { name: /publish|go live/i }).count(),
      0,
    );
    assert.deepEqual(
      await page
        // Phone steps use connecting lines that span adjacent list items.
        .locator("html,main,section,h1,h2,h3,label,button,p,#steps")
        .evaluateAll((nodes) =>
          nodes
            .filter(
              (el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1,
            )
            .map((el) => el.id || el.tagName),
        ),
      [],
      width + "px " + name,
    );
    if (!shots || ![390, 1440].includes(width)) return;
    await page.mouse.move(1, 1);
    await page.screenshot({
      path: join(shots, "guided-" + name + "-" + width + ".png"),
      fullPage: true,
      animations: "disabled",
    });
  }
  async function checkTerms(id) {
    const contents = await read(id);
    for (const value of [
      draft.businessName,
      draft.serviceName,
      draft.serviceDescription,
      draft.exclusions,
      "$118.50",
      "44113",
    ])
      assert(contents.includes(value), id + " missing " + value);
  }
  async function preview() {
    const mobile = await field("preview").isVisible();
    if (touch) assert(mobile);
    const count = writes.length;
    if (mobile) await press("preview");
    await ready("homeowner");
    await checkTerms("homeowner");
    assert.equal(
      await field("homeowner")
        .locator(".hero")
        .evaluate((el) => globalThis.getComputedStyle(el).backgroundColor),
      "rgb(35, 73, 121)",
    );
    assert.match(await read("previewRule"), /pay at.*visit/i);
    assert.equal(
      await field("homeowner").locator("a,button,form,input").count(),
      0,
    );
    await checkScreen("preview");
    if (mobile) await press("edit");
    assert.equal(writes.length, count);
  }

  try {
    await start();
    await ready("businessName");
    assert.equal(await field("businessName").inputValue(), "");
    const [initial] = readRows(
      dir,
      "setup.sqlite",
      "SELECT draft FROM guided_revisions WHERE revision=0",
    );
    assert.deepEqual(
      Object.values(JSON.parse(initial.draft)),
      Array(8).fill(""),
    );
    assert.deepEqual(approved(dir), []);
    await checkScreen("blank");
    await type("businessName");
    await type("color");
    await press("next");
    await ready("serviceName");
    for (const id of ["serviceName", "serviceDescription", "fee", "exclusions"])
      assert.equal(await field(id).inputValue(), "");
    assert.equal(await field("payAtVisit").isChecked(), false);
    await type("serviceName");
    await type("serviceDescription");
    await type("fee", "118.");
    await press("saveExit");
    await ready("resume");
    assert.equal(await field("workspace").isVisible(), false);
    await checkScreen("exit");
    await press("resume");
    await ready("serviceName");
    assert.equal(
      await field("serviceDescription").inputValue(),
      draft.serviceDescription,
    );

    // Fresh profile, new port and server. No reliance on autofill or tab state.
    await stop();
    await start();
    await ready("serviceName");
    for (const id of ["serviceName", "serviceDescription"])
      assert.equal(await field(id).inputValue(), draft[id]);
    assert.equal(await field("fee").inputValue(), "118.");
    await checkScreen("resumed");
    await press("back");
    await ready("businessName");
    for (const id of ["businessName", "color"])
      assert.equal(await field(id).inputValue(), draft[id]);
    await press("next");
    await ready("serviceName");
    await type("exclusions");
    const previous = writes.length;
    await press("next");
    await ready("problem");
    assert.equal(await page.locator(":focus").getAttribute("id"), "fee");
    assert.equal(writes.length, previous);
    if (!touch) await page.keyboard.press("ControlOrMeta+A");
    await type("fee");
    await press("payAtVisit", true);
    await preview();
    await press("next");
    await ready("crew");
    assert.equal(await field("crew").isChecked(), false);
    await press("crew", true);
    await checkScreen("schedule");
    await press("next");
    await ready("acknowledge");
    assert(await field("approve").isDisabled());
    assert.deepEqual(approved(dir), []);
    await checkTerms("summary");
    assert.match(
      await read("summary"),
      /January 12, 2027.*9:30–10:30 a\.m\. Eastern/,
    );
    await checkScreen("review");
    await press("acknowledge", true);
    await press("approve");
    await ready("code");
    const rows = approved(dir);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].revision, visit.revision);
    const { fee, ...text } = draft;
    assert.deepEqual(JSON.parse(rows[0].terms), {
      ...text,
      feeCents: Number(fee) * 100,
      zip: "44113",
      timeZone: visit.timeZone,
      durationMinutes: 60,
      rule: "A",
      calendarOwner: "crew-1",
      requestContact: null,
      tradeId: "hvac",
      templateId: "diagnostic-v1",
      visitType: "service",
      questionIds: [],
    });
    await type("code", "246810");
    await press("verify");
    await ready("accepted");
    assert(await field("confirm").isDisabled());
    assert.match(await read("agreementText"), /\$118\.50/);
    await press("accepted", true);

    // Save a real local test booking but lose the acknowledgement on the
    // first and third layouts. A new read must recover without a second POST.
    loseConfirm = width === 1440 || width === 390;
    if (loseConfirm) {
      await press("confirm");
      await ready("refresh");
      assert(await field("officeMatch").isHidden());
      assert(await field("reference").isHidden());
      await checkScreen("uncertain");
      await press("refresh");
    } else {
      const [reply] = await Promise.all([
        page.waitForResponse(
          (r) => r.url() === origin + home && r.request().method() === "POST",
        ),
        press("confirm"),
      ]);
      saved = await reply.json();
    }
    await ready("checkOffice");
    assert.equal(await read("reference"), saved.reference);
    assert(await field("officeMatch").isHidden());
    await checkScreen("booked");
    const tamper = !missing;
    corrupt = tamper;
    await press("checkOffice");
    if (tamper) {
      await ready("refresh");
      assert(await field("officeMatch").isHidden());
      await press("refresh");
    }
    await ready("officeMatch");
    checkBooking(dir, saved, match);
    assert.match(await read("officeMatch"), /Website \(sample\)/);
    assert.match(await read("records"), /booking.*job.*event/is);
    assert((await read("records")).includes(saved.reference));
    await checkScreen("office");
    await stop();
    await start();
    await ready("checkOffice");
    assert.equal(await read("reference"), saved.reference);
    await press("checkOffice");
    await ready("officeMatch");
    checkBooking(dir, saved, match);
    assert.deepEqual(
      writes.filter((k) => k !== "save"),
      ["approve", "verify", "confirm"],
    );
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (touch ? "touch" : "keyboard") +
        " passed. Blank, partial save, resume and private office match after restart. " +
        (missing
          ? "Lost confirmation recovered by GET."
          : "Wrong fee withheld, fresh read matched."),
    );
  } catch (error) {
    console.error({
      width,
      writes,
      errors,
      screen: await page
        ?.locator("main")
        .innerText()
        .catch(() => "Not loaded"),
    });
    throw error;
  } finally {
    await stop();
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
