// Contact verification and reminder choice are separate decisions. All data
// and HTTP traffic stay inside a disposable preview for each test.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

const setup = "/setup/cedar-air";
const demo = "/contact-demo/cedar-air";
const api = "/api" + demo;
const sessionKey = "booknow.contact.cedar-air";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const visit = {
  company: "cedar-air",
  businessName: "Cedar & Air",
  serviceName: "Heating & cooling diagnostic",
  revision: 2,
  feeCents: 9900,
  timeZone: "America/New_York",
  start: "2027-03-09T14:30:00.000Z",
  end: "2027-03-09T15:30:00.000Z",
};

// Check the backing rows independently of what the page reports. In
// particular a verified phone alone must not book or save a reminder choice.
function records(file, receipt = null) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT intent,state,reference,reminders FROM contacts WHERE reference IS NOT NULL OR reminders IS NOT NULL",
      )
      .all();
    assert.deepEqual(
      rows.map((row) => ({ ...row })),
      receipt
        ? [
            {
              ...receipt,
              state: "CONFIRMED",
              reminders: Number(receipt.reminders),
            },
          ]
        : [],
    );
    for (const table of ["bookings", "jobs", "calendar_events"])
      assert.deepEqual(
        db
          .prepare("SELECT reference FROM " + table)
          .all()
          .map((row) => row.reference),
        receipt ? [receipt.reference] : [],
      );
  } finally {
    db.close();
  }
}

async function exercise(browser, width, height, reminders) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    timezoneId: "America/Los_Angeles",
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(6000);
  const dir = await mkdtemp(join(tmpdir(), "booknow-contact-"));
  const contactFile = join(dir, "contact.sqlite");
  const store = openSetupStore(":memory:");
  const before = store.list(CEDAR, "cedar-air");
  let server;
  async function start(port) {
    server = createSetupServer({ store, context: CEDAR, contactFile }).listen(
      port,
      "127.0.0.1",
    );
    await once(server, "listening");
  }
  async function stop() {
    if (!server?.listening) return;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  try {
    await start(0);
    const port = server.address().port;
    const origin = "http://127.0.0.1:" + port;
    const restart = async () => {
      await stop();
      await start(port);
    };
    const assets = [
      "/visit.css",
      "/contact.css",
      "/contact.js",
      "/setup.css",
      "/setup.js",
    ];
    const setupReads = ["", "/catalog", "/services"].map(
      (s) => "/api" + setup + s,
    );
    const errors = [],
      actions = [];
    let saved, conflict;
    await context.route("**/*", async (route) => {
      const req = route.request(),
        { origin: host, pathname, search } = new URL(req.url());
      if (host === origin && !search) {
        if (
          req.method() === "GET" &&
          (assets.includes(pathname) ||
            [setup, demo].includes(pathname) ||
            setupReads.includes(pathname))
        )
          return route.continue();
        if (
          req.method() === "POST" &&
          pathname === api &&
          req.frame().url() === origin + demo
        ) {
          const { action } = req.postDataJSON();
          actions.push(action);
          if (action !== "confirm") return route.continue();
          const reply = await route.fetch({ maxRedirects: 0 });
          if (reply.status() === 409) conflict = await reply.json();
          else if (!saved) {
            saved = await reply.json();
            // Drop the successful reply in the default-off case. Only a
            // read should be needed to recover it after a server restart.
            if (!reminders)
              return route.fulfill({ response: reply, body: "{" });
          }
          return route.fulfill({ response: reply });
        }
      }
      errors.push("Unexpected request " + pathname);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (tab) => {
      tab.on("pageerror", (error) => errors.push(error.message));
      tab.on("console", (m) => {
        if (
          m.type() === "error" &&
          !/Failed to load resource.*409/.test(m.text())
        )
          errors.push(m.text());
      });
    });
    context.on("requestfailed", (r) => errors.push(r.method() + " failed"));
    context.on("response", (r) => {
      if (!r.ok() && !(r.url() === origin + api && r.status() === 409))
        errors.push(r.url() + " " + r.status());
    });
    const at = (tab, id) => tab.locator("#" + id);
    const press = (tab, id) =>
      mobile
        ? at(tab, id).tap()
        : at(tab, id).press(
            ["accepted", "reminders"].includes(id) ? "Space" : "Enter",
          );
    const focus = async (tab, id) =>
      assert.equal(await tab.locator(":focus").getAttribute("id"), id);
    const snapshot = async (tab, state) => {
      await tab
        .locator('#sample[data-state="' + state + '"][aria-busy="false"]')
        .waitFor();
      assert.deepEqual(errors, []);
      assert(
        await tab
          .locator("html")
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
        width + "px overflow",
      );
      assert.deepEqual(await context.cookies(), []);
      const [session, ...rest] = await tab.evaluate(async () => [
        { ...globalThis.sessionStorage },
        globalThis.localStorage.length,
        await globalThis.indexedDB.databases(),
        await globalThis.caches.keys(),
      ]);
      assert.deepEqual(rest, [0, [], []]);
      assert.deepEqual(Object.keys(session), [sessionKey]);
      assert.match(session[sessionKey], uuid);
      const body = await tab.locator("body").innerText();
      if (state !== "CONFIRMED") assert.doesNotMatch(body, /BN-[0-9A-F]{8}/);
      if (state === "ERROR") {
        await focus(tab, "error");
        assert(await tab.getByRole("alert").isVisible());
        assert(await at(tab, "check").isEnabled());
        assert(await at(tab, "summary").isHidden());
      } else {
        assert.equal(await at(tab, "status").getAttribute("role"), "status");
        assert.equal(await at(tab, "code").isVisible(), state === "CODE");
        assert.equal(
          await at(tab, "confirm").isVisible(),
          state === "VERIFIED",
        );
        assert.equal(
          await at(tab, "reminders").isVisible(),
          state === "VERIFIED",
        );
        if (state === "ASSISTED") {
          assert.match(body, /no request was sent/i);
          assert(await at(tab, "restart").isEnabled());
        }
        if (state === "VERIFIED") {
          assert.equal(await at(tab, "choice").innerText(), "Off");
          assert(
            await tab
              .getByRole("checkbox", { name: /Text me a reminder.*optional/i })
              .isVisible(),
          );
          assert(
            await tab
              .getByRole("checkbox", { name: /\$99 diagnostic fee/i })
              .isVisible(),
          );
          for (const id of ["accepted", "reminders"])
            assert(!(await at(tab, id).isChecked()));
          assert(await at(tab, "confirm").isDisabled());
          assert.match(body, /\$99\b/);
          assert.match(body, /Mar(ch)?\s+9,\s+2027/i);
          assert.match(body, /9:30\s*AM.*10:30\s*AM.*Eastern/is);
        }
        if (state === "CONFIRMED") {
          assert.equal(await at(tab, "reference").innerText(), saved.reference);
          assert.equal(
            await at(tab, "choice").innerText(),
            reminders ? "On" : "Off",
          );
        }
      }
      return session[sessionKey];
    };

    async function step(
      tab,
      state,
      trigger,
      body = { action: "status" },
      remaining = state === "READY" ? 3 : 0,
    ) {
      const [reply] = await Promise.all([
        tab.waitForResponse(origin + api),
        trigger(),
      ]);
      const intent = await snapshot(tab, state);
      assert.deepEqual(reply.request().postDataJSON(), { intent, ...body });
      assert.equal(reply.headers()["cache-control"], "no-store");
      if (state === "ERROR") {
        assert.equal(
          reply.status(),
          body.action === "confirm" && conflict ? 409 : 200,
        );
        return intent;
      }
      assert.equal(reply.status(), 200);
      const confirmed = state === "CONFIRMED";
      assert.deepEqual(await reply.json(), {
        visit,
        state,
        remaining,
        reference: confirmed ? saved.reference : null,
        reminders: confirmed ? reminders : null,
      });
      if (state === "CODE")
        assert.match(
          await at(tab, "attempts").innerText(),
          new RegExp(String(remaining)),
        );
      if (body.action !== "status")
        await focus(tab, state === "CODE" ? "code" : "status");
      return intent;
    }
    const codeStep = (tab, code, state, remaining = 0) =>
      step(
        tab,
        state,
        async () => {
          await at(tab, "code").fill(code);
          await press(tab, "verify");
        },
        { action: "verify", code },
        remaining,
      );
    const requestCode = (tab) =>
      step(tab, "CODE", () => press(tab, "start"), { action: "start" }, 3);
    const askForHelp = (tab) =>
      step(tab, "ASSISTED", () => press(tab, "help"), { action: "help" });
    const reload = (tab, state, remaining) =>
      step(tab, state, () => tab.reload(), undefined, remaining);
    const openTab = (tab) => step(tab, "READY", () => tab.goto(origin + demo));
    const confirm = (tab, choice, state) =>
      step(tab, state, () => press(tab, "confirm"), {
        action: "confirm",
        revision: 2,
        accepted: true,
        reminders: choice,
      });
    async function capture(tab, size) {
      if (!output || reminders || width !== size) return;
      await tab.mouse.move(1, 1);
      await tab.screenshot({
        path: join(output, "contact-" + size + ".png"),
        fullPage: true,
        animations: "disabled",
      });
    }

    // Follow the actual setup link. A request for phone help may not create
    // a booking, even after several failed entries.
    const settings = await context.newPage();
    await settings.goto(origin + setup);
    const link = settings.getByRole("link", {
      name: /Try a Cedar & Air phone check/,
    });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), demo);
    assert.match(await link.getAttribute("rel"), /noopener/);
    const [page] = await Promise.all([
      context.waitForEvent("page"),
      press(settings, "contactDemo"),
    ]);
    await page.waitForURL(origin + demo);
    const first = await snapshot(page, "READY");
    assert.deepEqual(actions, ["status"]);
    await settings.close();
    const fresh = () => step(page, "READY", () => press(page, "restart"));
    if (!reminders) {
      assert.equal(await askForHelp(page), first);
      records(contactFile);
      const next = await fresh();
      assert.notEqual(next, first);
      assert.equal(await requestCode(page), next);
      assert.equal(await at(page, "code").getAttribute("inputmode"), "numeric");
      assert.match(await at(page, "mock").innerText(), /246\s*810/);
      await capture(page, 1440);
      const count = actions.length;
      await at(page, "code").fill("0101");
      await press(page, "verify");
      await at(page, "invalid").waitFor();
      assert.equal(actions.length, count);
      await codeStep(page, "000001", "CODE", 2);
      assert.equal(await reload(page, "CODE", 2), next);
      await codeStep(page, "111111", "CODE", 1);
      await codeStep(page, "121212", "LOCKED");
      await restart();
      assert.equal(await reload(page, "LOCKED"), next);
      assert.equal(await at(page, "status").innerText(), "No attempts left");
      assert.equal(await askForHelp(page), next);
      assert.equal(await at(page, "status").innerText(), "Get help by phone");
      assert.notEqual(await fresh(), next);
      records(contactFile);
    }

    const intent = await requestCode(page);
    await codeStep(page, "246810", "VERIFIED");
    assert.equal(await at(page, "status").innerText(), "Phone verified");
    await capture(page, 390);
    // A reminder preference alone cannot submit a booking. Even the choice
    // itself remains unsaved until explicit confirmation at the reviewed fee.
    await press(page, "reminders");
    assert(await at(page, "reminders").isChecked());
    assert(await at(page, "confirm").isDisabled());
    records(contactFile);
    assert.equal(await reload(page, "VERIFIED"), intent);
    if (reminders) await press(page, "reminders");
    await press(page, "accepted");
    assert(await at(page, "confirm").isEnabled());
    assert.equal(await at(page, "reminders").isChecked(), reminders);
    const stale = await context.newPage();
    const staleIntent = await openTab(stale);
    assert.notEqual(staleIntent, intent);
    await requestCode(stale);
    await codeStep(stale, "246810", "VERIFIED");
    await press(stale, "accepted");
    if (!reminders) await press(stale, "reminders");
    records(contactFile);
    assert(!actions.includes("confirm"));

    const index = actions.length;
    assert.equal(
      await confirm(page, reminders, reminders ? "CONFIRMED" : "ERROR"),
      intent,
    );
    assert.match(saved.reference, /^BN-[0-9A-F]{8}$/);
    assert.deepEqual(saved, {
      visit,
      state: "CONFIRMED",
      remaining: 0,
      reference: saved.reference,
      reminders,
    });
    const receipt = { intent, reference: saved.reference, reminders };
    records(contactFile, receipt);
    await restart();
    const check = (tab, state) => step(tab, state, () => press(tab, "check"));
    assert.equal(await check(page, "CONFIRMED"), intent);
    assert.equal(await reload(page, "CONFIRMED"), intent);
    await capture(page, 320);
    assert.deepEqual(actions.slice(index), ["confirm", "status", "status"]);
    // A pre-verified tab sees no winning reference or reminder preference.
    await confirm(stale, !reminders, "ERROR");
    assert.deepEqual(conflict, { code: "OCCUPIED" });
    assert.equal(await check(stale, "OCCUPIED"), staleIntent);
    assert.equal(await at(stale, "status").innerText(), "Time unavailable");
    await stale.close();
    assert.deepEqual(actions.slice(index), [
      "confirm",
      "status",
      "status",
      "confirm",
      "status",
    ]);
    assert.equal(await check(page, "CONFIRMED"), intent);
    if (!mobile) {
      // A changed response cannot override the previously saved decision,
      // even if its reference and HTTP status still look like a receipt.
      for (const changed of [
        { ...saved, reminders: !reminders },
        { ...saved, state: "VERIFIED", reference: null },
      ]) {
        await page.route(
          origin + api,
          (route) =>
            route.fulfill({
              headers: { "Cache-Control": "no-store" },
              json: changed,
            }),
          { times: 1 },
        );
        assert.equal(await check(page, "ERROR"), intent);
        assert.equal(await check(page, "CONFIRMED"), intent);
      }
      // Exercise the type check on a fresh read without a prior receipt.
      // An array can coerce to a valid state name in an object key lookup.
      await page.route(
        origin + api,
        (route) =>
          route.fulfill({
            headers: { "Cache-Control": "no-store" },
            json: {
              ...saved,
              state: ["VERIFIED"],
              reference: null,
              reminders: null,
            },
          }),
        { times: 1 },
      );
      assert.equal(await reload(page, "ERROR"), intent);
      assert.equal(await check(page, "CONFIRMED"), intent);
    }
    records(contactFile, receipt);
    assert.deepEqual(store.list(CEDAR, "cedar-air"), before);
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (reminders ? "opt-in" : "default off, help, lock and lost reply") +
        " passed. One visit after restart and stale submission.",
    );
  } finally {
    await context.close();
    await stop();
    store.close();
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
    [390, 844],
    [320, 720],
  ]) {
    await exercise(browser, width, height, false);
    await exercise(browser, width, height, true);
  }
} finally {
  await browser.close();
}
