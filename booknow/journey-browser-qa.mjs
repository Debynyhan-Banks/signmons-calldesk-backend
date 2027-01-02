// One disposable office per viewport. Start with the actual private editor,
// then compare both journey screens against independent SQLite reads.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

const company = "cedar-air";
const setup = "/setup/" + company;
const routeFor = (rule, office = false) =>
  "/journey-demo/" +
  company +
  "/" +
  rule.toLowerCase() +
  (office ? "/office" : "/homeowner");
const id = (page, name) => page.locator("#" + name);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// No service APIs or joins here. A missing record, a duplicate, a wrong
// linkage or a partially cancelled visit must fail the walkthrough.
function inspect(file, serviceId, visit, reply, intent) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const { state, version, requestId } = reply;
    const [journey] = db.prepare("SELECT * FROM journey").all();
    assert.equal(journey.serviceId, serviceId);
    assert.equal(journey.revision, visit.revision);
    assert.equal(journey.state, state);
    assert.equal(journey.requestId, requestId);
    assert.equal(journey.reference, reply.reference);
    assert.equal(journey.version, version);
    const issued = state === "BOOKED" || state === "CANCELLED";
    const rows = ["bookings", "jobs", "calendar_events"].map((table) => {
      const found = db.prepare("SELECT * FROM " + table).all();
      assert.equal(found.length, Number(issued), table + " count at " + state);
      return found[0];
    });
    if (!issued) {
      assert.equal(journey.jobId, null);
      assert.equal(journey.eventId, null);
      return null;
    }
    const [b, j, e] = rows;
    assert.equal(journey.jobId, j.jobId);
    assert.equal(journey.eventId, e.eventId);
    const { reference } = b;
    assert.match(reference, /^BN-[A-F0-9]{8}$/);
    assert.match(j.jobId, uuid);
    assert.match(e.eventId, uuid);
    assert.notEqual(j.jobId, e.eventId);
    assert.equal(b.eventId, e.eventId);
    assert.equal(b.intent, intent);
    const booking = { ...visit, reference, state };
    const job = { ...booking, jobId: j.jobId };
    for (const row of rows) {
      for (const [key, value] of Object.entries(job))
        assert.equal(row[key], value, key);
      assert.equal(row.crew, "crew-1");
    }
    return { booking, job, event: { ...job, eventId: e.eventId } };
  } finally {
    db.close();
  }
}

async function focus(page, name) {
  const target = id(page, name);
  await target.waitFor();
  // Tab through the actual controls. Direct locator.press would bypass a
  // broken tab order or an inaccessible control.
  for (let i = 0; i < 50; i++) {
    if (await target.evaluate((el) => el === el.ownerDocument.activeElement))
      return;
    await page.keyboard.press("Tab");
  }
  assert.fail("Unreachable by keyboard: " + name);
}

async function press(page, name, toggle = false) {
  if (page.viewportSize().width < 600) return id(page, name).tap();
  await focus(page, name);
  await page.keyboard.press(toggle ? "Space" : "Enter");
}

async function configure(page, store, custom) {
  const field = (name) => id(page, name);
  const mobile = page.viewportSize().width < 600;
  const key = (value) => page.keyboard.press(value);
  async function set(name, value) {
    if (mobile) return field(name).fill(value);
    await focus(page, name);
    await key("ControlOrMeta+A");
    await page.keyboard.type(value);
    assert.equal(await field(name).inputValue(), value);
  }
  async function choose(name, value) {
    if (mobile) return field(name).selectOption(value);
    await focus(page, name);
    await page.keyboard.type(
      await field(name)
        .locator('option[value="' + value + '"]')
        .innerText(),
    );
    assert.equal(await field(name).inputValue(), value);
  }
  const businessName = custom ? "Cedar & Air North" : "Cedar & Air";
  const color = custom ? "#204578" : "#176650";
  await field("businessName:enabled").waitFor();
  if (custom) {
    await set("businessName", businessName);
    await field("color").fill(color);
  }
  for (const rule of ["A", "C"]) {
    const request = rule === "C";
    if (request) {
      await press(page, "addService");
      await choose("templateId", "hvac-tuneup-v1");
    }
    const feeCents = (request ? 12900 : 9900) + (custom ? 1250 : 0);
    if (request || custom) await set("fee", String(feeCents / 100));
    if (custom) await set("exclusions", "Parts require a separate quote.");
    if (request && !mobile) {
      await focus(page, "pay");
      await key("ArrowRight");
    } else await press(page, request ? "review" : "pay", true);
    assert(await field(request ? "review" : "pay").isChecked());
    if (request) await choose("requestContact", "office");
    else await choose("calendarOwner", "crew-1");
    await press(page, "save");
    await field("status").filter({ hasText: "Draft saved" }).waitFor();
    assert(await field("approve").isDisabled());
    await press(page, "acknowledged", true);
    await press(page, "approve");
    await field("status").filter({ hasText: "Version approved" }).waitFor();
    const offer = store
      .list(CEDAR, company)
      .find((s) => s.approved?.terms.rule === rule);
    const { approved, draft } = offer;
    assert.equal(approved.revision, 2);
    assert.deepEqual(approved.terms, draft);
    assert.equal(draft.businessName, businessName);
    assert.equal(draft.color, color);
    assert.equal(draft.feeCents, feeCents);
    assert.equal(draft.durationMinutes, request ? 75 : 60);
    assert.equal(
      draft.templateId,
      request ? "hvac-tuneup-v1" : "diagnostic-v1",
    );
    assert.equal(draft.timeZone, "America/New_York");
    assert.equal(draft.zip, "44113");
    assert.equal(draft.calendarOwner, request ? null : "crew-1");
    assert.equal(draft.requestContact, request ? "office" : null);
    if (custom)
      assert.equal(draft.exclusions, "Parts require a separate quote.");
  }
}

async function exercise(browser, width, height) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    timezoneId: "America/Los_Angeles",
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(6000);
  const dir = await mkdtemp(join(tmpdir(), "booknow-journey-"));
  const journeyFile = join(dir, "journey");
  let server, store;
  async function start(port) {
    store = openSetupStore(join(dir, "setup.sqlite"));
    server = createSetupServer({ store, context: CEDAR, journeyFile }).listen(
      port,
      "127.0.0.1",
    );
    await once(server, "listening");
  }
  async function stop() {
    if (server?.listening) {
      const done = once(server, "close");
      server.close();
      server.closeAllConnections();
      await done;
    }
    store?.close();
  }
  try {
    await start(0);
    const port = server.address().port,
      origin = "http://127.0.0.1:" + port;
    const other = store.list(MAPLE, "maple-air");
    const errors = [],
      writes = [],
      expected = [];
    const api = (path) => origin + "/api" + path;
    const views = ["A", "C"].flatMap((rule) => [
      routeFor(rule),
      routeFor(rule, true),
    ]);
    const reads = [
      setup,
      ...views,
      "/setup.css",
      "/setup.js",
      "/journey.css",
      "/journey.js",
      "/visit.css",
      "/day.css",
    ];
    let reply,
      loseReply = false;
    await context.route("**/*", async (route) => {
      const req = route.request();
      const { pathname, search, origin: host } = new URL(req.url());
      if (host === origin && !search) {
        if (req.method() === "GET" && reads.includes(pathname))
          return route.continue();
        if (pathname.startsWith("/api" + setup)) {
          if (req.method() !== "GET") writes.push([req.method(), pathname]);
          return route.continue();
        }
        const view = views.find(
          (path) =>
            api(path) === req.url() && req.frame().url() === origin + path,
        );
        if (view && ["GET", "POST"].includes(req.method())) {
          const post = req.method() === "POST";
          if (post) writes.push([view, req.postDataJSON()]);
          const response = await route.fetch({ maxRedirects: 0 });
          reply = await response.json();
          if (post && loseReply) {
            loseReply = false;
            return route.fulfill({ response, body: "{" });
          }
          return route.fulfill({ response });
        }
      }
      errors.push("Unexpected " + req.method() + " " + pathname);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (page) => {
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text());
      });
    });
    context.on("requestfailed", (r) => errors.push(r.url() + " failed"));
    context.on("response", (r) => {
      if (!r.ok()) errors.push(r.url() + " " + r.status());
      if (
        r.url().startsWith(origin + "/api/") &&
        r.headers()["cache-control"] !== "no-store"
      )
        errors.push("Missing no-store");
    });

    const editor = await context.newPage();
    await editor.goto(origin + setup);
    await configure(editor, store, width === 768);
    const offers = store.list(CEDAR, company);
    assert.equal(offers.length, 2);
    const service = offers.find((row) => row.serviceId !== "primary").serviceId;
    assert.match(service, uuid);
    for (const path of [
      "/api" + setup,
      "/api" + setup + "/services/" + service,
    ])
      expected.push(["PUT", path], ["POST", path + "/approve"]);
    assert.deepEqual(writes, expected);
    const link = id(editor, "journeyDemo");
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), routeFor("A"));
    assert.match(await link.getAttribute("rel"), /noopener/);
    const [page] = await Promise.all([
      context.waitForEvent("page"),
      press(editor, "journeyDemo"),
    ]);
    await editor.close();
    const field = (name) => id(page, name);
    const go = (name) => press(page, name);
    const settled = () => page.locator('main[aria-busy="false"]').waitFor();

    async function screen(path, state) {
      await page.waitForURL(origin + path);
      await settled();
      assert.equal(await field("main").getAttribute("data-state"), state);
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, expected);
      assert.deepEqual(
        await page
          .locator(
            "html,header,main,nav,form,article,section,h1,h2,h3,button,label,li",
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
        await page.evaluate(async () => [
          globalThis.localStorage.length,
          globalThis.sessionStorage.length,
          await globalThis.indexedDB.databases(),
          await globalThis.caches.keys(),
        ]),
        [0, 0, [], []],
      );
    }

    async function capture(size) {
      if (!output || width !== size) return;
      await page.mouse.move(1, 1);
      await page.screenshot({
        path: join(output, "journey-" + width + ".png"),
        fullPage: true,
        animations: "disabled",
      });
    }

    async function pathFor(rule) {
      const c = rule === "C";
      const {
        serviceId,
        approved: { revision, terms },
      } = offers.find((row) => row.approved.terms.rule === rule);
      const {
        businessName,
        serviceName,
        feeCents,
        timeZone,
        color,
        exclusions,
      } = terms;
      const visit = {
        company,
        businessName,
        serviceName,
        revision,
        feeCents,
        timeZone,
        start: c ? "2027-01-21T14:30:00.000Z" : "2027-01-12T14:30:00.000Z",
        end: c ? "2027-01-21T15:45:00.000Z" : "2027-01-12T15:30:00.000Z",
      };
      const file = journeyFile + "." + rule.toLowerCase();
      let office = false,
        requestId = null,
        intent,
        receipt;
      const path = () => routeFor(rule, office);
      async function verify(state) {
        await screen(path(), state);
        assert.equal(reply.state, state);
        const records = inspect(file, serviceId, visit, reply, intent);
        const { version } = reply;
        assert.match(version, uuid);
        const reference = records?.booking.reference ?? null;
        if (state === "REQUESTED") {
          assert.match(reply.requestId, /^RQ-[A-F0-9]{8}$/);
          requestId ??= reply.requestId;
        }
        assert.deepEqual(reply, {
          version,
          rule,
          visit,
          color,
          exclusions,
          state,
          reference,
          requestId,
          available: state !== "BOOKED",
          paused: false,
          current: true,
          ...(office ? { records } : {}),
        });
        assert.equal(await field("brand").innerText(), businessName);
        assert.equal(await field("service").innerText(), serviceName);
        assert.equal(
          await field("fee").innerText(),
          "$" + (feeCents / 100).toFixed(feeCents % 100 ? 2 : 0),
        );
        assert.equal(
          await page
            .locator("html")
            .evaluate((el) => el.style.getPropertyValue("--brand")),
          color,
        );
        assert.equal(
          await field(rule.toLowerCase()).getAttribute("aria-current"),
          "page",
        );
        assert.equal(
          await field("switch").getAttribute("href"),
          routeFor(rule, !office),
        );
        const text = await page.locator("body").innerText();
        assert.equal(await field("source").isVisible(), office);
        if (office)
          assert.match(
            await field("source").innerText(),
            /website \(sample\)/i,
          );
        assert.equal(await field("exclusions").innerText(), exclusions);
        if (state === "CANCELLED") {
          assert.match(text, /no payment is due/i);
          assert.match(text, /time is available again/i);
        }
        const showTime = !c || state === "APPROVED" || !!records;
        if (showTime) {
          assert.match(
            text,
            c ? /Thursday, January 21, 2027/ : /Tuesday, January 12, 2027/,
          );
          assert.match(
            text,
            c
              ? /9:30\s*AM.*10:45\s*AM.*Eastern/i
              : /9:30\s*AM.*10:30\s*AM.*Eastern/i,
          );
        } else assert.doesNotMatch(text, /9:30|10:45|January 21/);
        if (requestId)
          assert((await field("requestId").innerText()).includes(requestId));
        if (["REQUESTED", "APPROVED"].includes(state))
          assert.match(text, /no time is reserved/i);
        if (records) {
          assert((await field("reference").innerText()).includes(reference));
          assert.match(
            text,
            state === "BOOKED" ? /booked|confirmed/i : /cancelled|canceled/i,
          );
          if (!receipt) receipt = records;
          for (const key of ["booking", "job", "event"])
            assert.deepEqual(records[key], { ...receipt[key], state });
        } else assert.doesNotMatch(text, /BN-[A-F0-9]{8}/);
        const items = page.locator("#records li:visible");
        assert.equal(await items.count(), office && records ? 3 : 0);
        if (office && records) {
          for (const [i, label] of [
            "Booking",
            "Job",
            "Calendar event",
          ].entries()) {
            const line = await items.nth(i).innerText();
            assert(line.includes(label) && line.includes(reference), line);
            assert.match(
              line,
              state === "BOOKED" ? /booked/i : /cancelled|canceled/i,
            );
          }
        }
        const review =
          !office && (c ? state === "APPROVED" : state === "VERIFIED");
        assert.equal(await field("confirm").isVisible(), review);
        if (review) {
          assert(
            (await field("agreement").innerText()).includes(
              await field("fee").innerText(),
            ),
          );
          assert(!(await field("accepted").isChecked()));
          assert(await field("confirm").isDisabled());
        }
        assert.equal(
          await field("approve").isVisible(),
          office && state === "REQUESTED",
        );
        assert.equal(
          await field("request").isVisible(),
          !office && c && state === "VERIFIED",
        );
        assert.equal(
          await field("cancel").isVisible(),
          !office && state === "BOOKED",
        );
      }

      async function switchTo(state) {
        office = !office;
        await go("switch");
        await verify(state);
      }

      async function command(button, action, attrs, state, lose = false) {
        const body = { action, version: reply.version, ...attrs };
        const url = api(path());
        expected.push([path(), body]);
        loseReply = lose;
        const [res] = await Promise.all([
          page.waitForResponse(url),
          go(button),
        ]);
        assert.equal(res.status(), 200);
        assert.equal(res.request().method(), "POST");
        await screen(path(), lose ? "ERROR" : state);
        assert.notEqual(reply.version, body.version);
        if (lose) {
          assert(!loseReply);
          assert(
            await field("error").evaluate(
              (el) => el === el.ownerDocument.activeElement,
            ),
          );
          assert(await field("confirm").isHidden());
          assert(await field("cancel").isHidden());
          assert(await field("reference").isHidden());
          assert(await field("refresh").isEnabled());
        } else {
          await verify(state);
          assert(
            await field("status").evaluate(
              (el) => el === el.ownerDocument.activeElement,
            ),
          );
        }
        return body;
      }

      async function restart(state) {
        const original = reply;
        await stop();
        await start(port);
        const [res] = await Promise.all([
          page.waitForResponse(api(path())),
          go("refresh"),
        ]);
        assert.equal(res.request().method(), "GET");
        await verify(state);
        assert.deepEqual(reply, original);
      }

      // Deliberately replay an exact POST separately. The browser itself
      // must only read after a damaged reply and never resubmit silently.
      async function retry(body) {
        const res = await fetch(api(path()), {
          method: "POST",
          redirect: "error",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), reply);
        await verify(reply.state);
      }

      if (c) await go("c");
      await verify("READY");
      const code = "246810";
      assert.equal(await field("example").innerText(), code);
      if (mobile) {
        await field("code").tap();
        await field("code").fill(code);
      } else {
        await focus(page, "code");
        await page.keyboard.type(code);
      }
      await command("verify", "verify", { code }, "VERIFIED");
      if (c) {
        const request = await command(
          "request",
          "request",
          { revision },
          "REQUESTED",
        );
        await retry(request);
        await capture(390);
        await switchTo("REQUESTED");
        const approval = await command(
          "approve",
          "approve",
          { requestId },
          "APPROVED",
        );
        await retry(approval);
        await switchTo("APPROVED");
      } else await capture(320);
      await press(page, "accepted", true);
      assert(await field("accepted").isChecked());
      assert(await field("confirm").isEnabled());
      intent = reply.version;
      const confirm = await command(
        "confirm",
        "confirm",
        { revision, accepted: true },
        "BOOKED",
        width === 390,
      );
      await restart("BOOKED");
      await retry(confirm);
      await switchTo("BOOKED");
      if (!c) await capture(1440);
      await switchTo("BOOKED");
      await go("cancel");
      await field("keep").waitFor();
      assert(
        await field("keep").evaluate(
          (el) => el === el.ownerDocument.activeElement,
        ),
      );
      await go("keep");
      await verify("BOOKED");
      await go("cancel");
      const cancel = await command(
        "confirmCancel",
        "cancel",
        { reference: receipt.booking.reference },
        "CANCELLED",
        width === 320,
      );
      await restart("CANCELLED");
      await retry(cancel);
      await retry(confirm);
      await switchTo("CANCELLED");
      await switchTo("CANCELLED");
      return reply;
    }
    const a = await pathFor("A");
    const c = await pathFor("C");
    assert.notEqual(a.reference, c.reference);
    await go("a");
    await screen(routeFor("A"), "CANCELLED");
    assert.deepEqual(reply, a);
    assert.deepEqual(store.list(CEDAR, company), offers);
    assert.deepEqual(store.list(MAPLE, "maple-air"), other);
    console.log(
      width +
        "px " +
        (mobile ? "touch" : "keyboard") +
        " passed. Approved setup, A and C, retries, restarts, matching booked and cancelled rows." +
        (width === 390
          ? " Lost confirmation replies."
          : width === 320
            ? " Lost cancellation replies."
            : ""),
    );
  } finally {
    await context.close();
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
