// A disposable Cedar office day per width. Test the two views together and
// compare each API result to the screen and the stored visit, job and event.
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
const office = "/day-demo/cedar-air/office";
const homeowner = "/day-demo/cedar-air/homeowner";
const visit = {
  company: "cedar-air",
  businessName: "Cedar & Air",
  serviceName: "Heating & cooling diagnostic",
  revision: 2,
  feeCents: 9900,
  start: "2027-01-28T14:30:00.000Z",
  end: "2027-01-28T15:30:00.000Z",
  timeZone: "America/New_York",
};
const existing = {
  ...visit,
  reference: "BN-A1000001",
  source: "phone",
  customer: "Jordan M.",
  start: "2027-01-28T13:00:00.000Z",
  end: "2027-01-28T14:00:00.000Z",
};
const waiting = {
  reference: "RQ-301",
  source: "website",
  customer: "Sam T.",
  serviceName: "Seasonal tune-up",
  feeCents: 12900,
  contact: "Maya Chen",
  due: "2027-01-28T22:00:00.000Z",
};
const id = (tab, name) => tab.locator("#" + name);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// The phone visit and waiting request are part of the fixed day. Only the
// new online visit creates a booking, dispatch job and calendar record.
function records(file, paused, booked) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const [day] = db.prepare("SELECT * FROM office_day").all();
    assert.equal(day.company, visit.company);
    assert.equal(day.paused, Number(paused));
    assert.match(day.version, uuid);
    const tables = ["bookings", "jobs", "calendar_events"].map((table) => {
      const rows = db.prepare("SELECT * FROM " + table).all();
      assert.equal(rows.length, Number(booked), table);
      return rows[0];
    });
    if (booked) {
      const [booking, job, event] = tables;
      assert.match(day.reference, /^BN-[A-F0-9]{8}$/);
      assert.notEqual(day.reference, existing.reference);
      assert.match(job.jobId, uuid);
      assert.match(event.eventId, uuid);
      assert.equal(event.eventId, booking.eventId);
      assert.equal(booking.intent, day.confirmedVersion);
      for (const row of tables) {
        for (const [key, value] of Object.entries(visit))
          assert.equal(row[key], value, key);
        assert.equal(row.reference, day.reference);
        assert.equal(row.crew, "crew-1");
        assert.equal(row.jobId, job.jobId);
      }
    } else {
      assert.equal(day.reference, null);
      assert.equal(day.confirmedVersion, null);
    }
    return day;
  } finally {
    db.close();
  }
}

async function exercise(browser, width, height) {
  const touch = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    timezoneId: "America/Los_Angeles",
    isMobile: touch,
    hasTouch: touch,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(6000);
  const dir = await mkdtemp(join(tmpdir(), "booknow-office-day-"));
  const dayFile = join(dir, "day.sqlite");
  const store = openSetupStore(":memory:");
  const before = store.list(CEDAR, "cedar-air");
  let server,
    capacity = true;
  async function start(port) {
    server = createSetupServer({
      store,
      context: CEDAR,
      dayFile,
      readDayCapacity: () => capacity,
    }).listen(port, "127.0.0.1");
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
    const pages = [office, homeowner];
    const reads = [
      ...pages,
      setup,
      "/day.css",
      "/day.js",
      "/visit.css",
      "/setup.css",
      "/setup.js",
      ...["", "/catalog", "/services"].map((s) => "/api" + setup + s),
    ];
    const expected = [],
      writes = [],
      errors = [];
    const api = (path) => origin + "/api" + path;
    const isAPI = (url) => pages.some((path) => url === api(path));
    const replies = new Map();
    let corruptReply = false;
    await context.route("**/*", async (route) => {
      const req = route.request(),
        { origin: host, pathname, search } = new URL(req.url());
      if (
        host === origin &&
        !search &&
        req.method() === "GET" &&
        reads.includes(pathname)
      )
        return route.continue();
      const path = pages.find(
        (p) => api(p) === req.url() && req.frame().url() === origin + p,
      );
      if (path && ["GET", "POST"].includes(req.method())) {
        if (req.method() === "POST")
          writes.push({ path, body: req.postDataJSON() });
        const response = await route.fetch({ maxRedirects: 0 });
        replies.set(req.frame().page(), await response.json());
        if (corruptReply && req.method() === "POST") {
          corruptReply = false;
          return route.fulfill({ response, body: "{" });
        }
        return route.fulfill({ response });
      }
      errors.push("Unexpected " + req.method() + " " + pathname);
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (tab) => {
      tab.on("pageerror", (e) => errors.push(e.message));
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
      if (!r.ok() && !(isAPI(r.url()) && r.status() === 409))
        errors.push(r.status() + " " + r.url());
      if (isAPI(r.url()) && r.headers()["cache-control"] !== "no-store")
        errors.push("Missing no-store");
    });

    const press = (locator) => (touch ? locator.tap() : locator.press("Enter"));
    const focused = async (locator) =>
      assert(
        await locator.evaluate((el) => el === el.ownerDocument.activeElement),
        locator.toString() + " should have focus",
      );
    const settled = (tab) => tab.locator('main[aria-busy="false"]').waitFor();

    async function screen(tab, path, state, size) {
      await settled(tab);
      assert.equal(tab.url(), origin + path);
      assert.equal(await id(tab, "main").getAttribute("data-state"), state);
      assert.deepEqual(writes, expected);
      assert.deepEqual(errors, []);
      assert.deepEqual(
        await tab
          .locator(
            "html,header,main,nav,form,article,section,h1,h2,h3,button,label,dl",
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
        await tab.evaluate(async () => [
          globalThis.localStorage.length,
          globalThis.sessionStorage.length,
          await globalThis.indexedDB.databases(),
          await globalThis.caches.keys(),
        ]),
        [0, 0, [], []],
      );
      if (output && size === width) {
        await tab.mouse.move(1, 1);
        await tab.screenshot({
          path: join(output, "day-" + size + ".png"),
          fullPage: true,
          animations: "disabled",
        });
      }
      const text = await tab.locator("body").innerText();
      assert.match(text, /Thursday, January 28, 2027/);
      if (state === "ERROR") {
        await focused(tab.getByRole("alert"));
        assert(await id(tab, "refresh").isEnabled());
        for (const name of [
          "toggle",
          "confirm",
          "receipt",
          "visits",
          "requests",
        ])
          assert(await id(tab, name).isHidden());
        assert.doesNotMatch(text, /BN-[A-F0-9]{8}/);
      }
      return text;
    }

    const time = /9:30\s*AM.*10:30\s*AM/i;
    async function verify(tab, path, state, paused = false, size) {
      const text = await screen(tab, path, state, size);
      const booked = state === "BOOKED";
      const { version, reference } = records(dayFile, paused, booked);
      const result = { version, state, visit, reference };
      const link = id(tab, "switch");
      assert.equal(
        await link.getAttribute("href"),
        path === office ? homeowner : office,
      );
      if (path === office) {
        result.paused = paused;
        result.visits = [existing];
        if (booked)
          result.visits.push({
            ...visit,
            reference,
            source: "google",
            customer: "Alex R.",
          });
        result.requests = [waiting];
        assert.match(
          await id(tab, "toggle").innerText(),
          paused ? /Resume online booking/i : /Pause online booking/i,
        );
        assert.equal(
          await id(tab, "toggle").getAttribute("aria-describedby"),
          "impact",
        );
        assert((await id(tab, "impact").innerText()).length > 10);
        const visits = tab.locator("#visits article");
        assert.equal(await visits.count(), booked ? 2 : 1);
        assert.match(
          await id(tab, "bookedCount").innerText(),
          booked ? /2/ : /1/,
        );
        for (const [i, row] of result.visits.entries()) {
          const line = await visits.nth(i).innerText();
          for (const value of [
            row.customer,
            row.reference,
            "$99",
            visit.serviceName,
          ])
            assert(line.includes(value), line);
          assert.match(line, i ? time : /8:00\s*AM.*9:00\s*AM/i);
          assert.match(line, i ? /Google/i : /Phone/i);
        }
        assert.equal(await tab.locator("#requests article").count(), 1);
        const pending = await id(tab, "requests").innerText();
        for (const value of [
          waiting.reference,
          waiting.customer,
          waiting.serviceName,
          waiting.contact,
          "$129",
        ])
          assert(pending.includes(value), pending);
        assert.match(pending, /website/i);
        assert.match(pending, /5:00\s*PM/i);
        assert.match(text, /no time reserved/i);
        assert.equal(
          await id(tab, "count").innerText(),
          {
            OPEN: "1 opening",
            PAUSED: "Online booking paused",
            UNAVAILABLE: "Availability unknown",
            BOOKED: "0 openings",
          }[state],
        );
        if (state === "OPEN") {
          assert.match(await id(tab, "slot").innerText(), time);
          assert.match(await id(tab, "slot").innerText(), /\$99/);
          assert.match(
            await id(tab, "impact").innerText(),
            /visits and requests stay/i,
          );
        }
      } else {
        assert.doesNotMatch(
          text,
          /Jordan M\.|Sam T\.|Maya Chen|BN-A1000001|RQ-301|\$129/,
        );
        assert(await id(tab, "office").isHidden());
        assert.equal(
          await id(tab, "outcome").innerText(),
          {
            OPEN: "One opening",
            PAUSED: "Online booking paused",
            UNAVAILABLE: "Availability unknown",
            BOOKED: "Test visit confirmed",
          }[state],
        );
        assert.equal(await id(tab, "review").isVisible(), state === "OPEN");
        assert.equal(await id(tab, "receipt").isVisible(), booked);
        if (booked)
          assert.equal(await id(tab, "reference").innerText(), reference);
        if (state === "OPEN" || booked) {
          assert.match(text, time);
          assert.match(text, /Eastern/i);
          assert(text.includes(visit.serviceName));
          assert.match(text, /\$99/);
          assert.match(text, /parts and repairs cost extra/i);
        }
        if (state === "OPEN") {
          assert(!(await id(tab, "accepted").isChecked()));
          assert(await id(tab, "confirm").isDisabled());
        }
      }
      assert.deepEqual(replies.get(tab), result);
      return version;
    }

    async function command(tab, path, button, body, code = null) {
      if (body) expected.push({ path, body });
      const [response] = await Promise.all([
        tab.waitForResponse(api(path)),
        press(id(tab, button)),
      ]);
      assert.equal(response.status(), code ? 409 : 200);
      assert.equal(response.request().method(), body ? "POST" : "GET");
      await settled(tab);
      assert.deepEqual(writes, expected);
      if (code) assert.deepEqual(replies.get(tab), { code });
    }
    async function refresh(tab, path, state, paused = false) {
      await command(tab, path, "refresh");
      await focused(id(tab, "result"));
      return verify(tab, path, state, paused);
    }
    async function change(tab, action, version, state) {
      await command(tab, office, "toggle", { action, version });
      await focused(id(tab, "result"));
      const next = await verify(tab, office, state, action === "pause");
      assert.notEqual(next, version);
      return next;
    }
    async function agree(tab) {
      const fee = id(tab, "accepted");
      if (touch) await fee.tap();
      else {
        await fee.press("Space");
        await tab.keyboard.press("Tab");
        await focused(id(tab, "confirm"));
      }
      assert(await fee.isChecked());
      assert(await id(tab, "confirm").isEnabled());
    }
    const confirmation = (version) => ({
      action: "confirm",
      version,
      revision: visit.revision,
      accepted: true,
    });

    const setupTab = await context.newPage();
    await setupTab.goto(origin + setup);
    const link = id(setupTab, "dayDemo");
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), office);
    assert.match(await link.getAttribute("rel"), /noopener/);
    const [desk] = await Promise.all([
      context.waitForEvent("page"),
      press(link),
    ]);
    await desk.waitForURL(origin + office);
    const initial = await verify(desk, office, "OPEN", false, 1440);
    await setupTab.close();
    const home = await context.newPage();
    await home.goto(origin + office);
    assert.equal(await verify(home, office, "OPEN"), initial);
    await press(id(home, "switch"));
    await home.waitForURL(origin + homeowner);
    assert.equal(await verify(home, homeowner, "OPEN", false, 390), initial);

    // Pausing after fee agreement must block confirmation in the older tab.
    await agree(home);
    const paused = await change(desk, "pause", initial, "PAUSED");
    await command(home, homeowner, "confirm", confirmation(initial), "PAUSED");
    await screen(home, homeowner, "ERROR");
    assert.match(await id(home, "error").innerText(), /paused/i);
    assert.equal(await refresh(home, homeowner, "PAUSED", true), paused);
    const version = await change(desk, "resume", paused, "OPEN");
    assert.equal(await refresh(home, homeowner, "OPEN"), version);

    // A late capacity loss must close the opening without changing records.
    await agree(home);
    capacity = false;
    await command(
      home,
      homeowner,
      "confirm",
      confirmation(version),
      "UNAVAILABLE",
    );
    await screen(home, homeowner, "ERROR");
    assert.equal(await refresh(home, homeowner, "UNAVAILABLE"), version);
    assert.equal(await refresh(desk, office, "UNAVAILABLE"), version);
    capacity = true;
    assert.equal(await refresh(desk, office, "OPEN"), version);

    // Replace one read with stale service terms. There must be no fee
    // checkbox or confirmation action until the current service is read.
    await home.route(
      api(homeowner),
      (route) =>
        route.fulfill({
          headers: { "Cache-Control": "no-store" },
          json: {
            version,
            visit: { ...visit, revision: 1 },
            state: "OPEN",
            reference: null,
          },
        }),
      { times: 1 },
    );
    await command(home, homeowner, "refresh");
    await screen(home, homeowner, "ERROR");
    assert.equal(await refresh(home, homeowner, "OPEN"), version);
    await agree(home);
    const lostReply = width === 390;
    corruptReply = lostReply;
    await command(home, homeowner, "confirm", confirmation(version));
    if (lostReply) await screen(home, homeowner, "ERROR");
    else {
      await focused(id(home, "result"));
      await verify(home, homeowner, "BOOKED");
    }
    const saved = records(dayFile, false, true);
    assert.equal(saved.confirmedVersion, version);
    assert.notEqual(saved.version, version);
    const receipt = replies.get(home);
    assert.equal(receipt.reference, saved.reference);
    await stop();
    await start(port);
    assert.equal(await refresh(home, homeowner, "BOOKED"), saved.version);
    assert.deepEqual(replies.get(home), receipt);

    // The old office tab must refresh first. The same visit survives
    // subsequent changes to the pause switch and the return to the office.
    await command(
      desk,
      office,
      "toggle",
      { action: "pause", version },
      "STALE",
    );
    await screen(desk, office, "ERROR");
    assert.equal(await refresh(desk, office, "BOOKED"), saved.version);
    const afterPause = await change(desk, "pause", saved.version, "BOOKED");
    assert.equal(await refresh(home, homeowner, "BOOKED", true), afterPause);
    assert.equal(await id(home, "reference").innerText(), saved.reference);
    const afterResume = await change(desk, "resume", afterPause, "BOOKED");
    await press(id(home, "switch"));
    await home.waitForURL(origin + office);
    assert.equal(await verify(home, office, "BOOKED", false, 320), afterResume);
    assert.equal(replies.get(home).reference, saved.reference);
    assert.deepEqual(store.list(CEDAR, "cedar-air"), before);
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px passed. Matched office and homeowner with one new job and event. Pause, capacity loss, stale terms, restart and stale office edit" +
        (lostReply ? ", lost reply" : "") +
        ".",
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
    [768, 1024],
    [390, 844],
    [320, 720],
  ])
    await exercise(browser, width, height);
} finally {
  await browser.close();
}
