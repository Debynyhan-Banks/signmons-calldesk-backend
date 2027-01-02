// Four tabs submit the same reviewed version. Pause their actual requests
// before delivery to choose a winner and return older replies out of order.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { externalPreview } from "./external-preview.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
await mkdir(scratch, { recursive: true, mode: 0o700 });
const shots =
  process.env.BOOKNOW_CONCURRENT_SHOTS === "1" &&
  (await mkdtemp(join(scratch, "concurrent-qa-")));
if (shots) console.log(shots);

const home = "/company-demo/cedar-air/homeowner";
const office = "/company-demo/cedar-air/office";
const field = (page, id) => page.locator("#" + id);
const read = (page, id) => field(page, id).innerText();
const wait = (page, state) =>
  page.locator('main[aria-busy="false"][data-state="' + state + '"]').waitFor();

async function exercise(browser, width, height, winner) {
  const touch = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: touch,
    hasTouch: touch,
    timezoneId: "America/Los_Angeles",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(5000);
  const dir = await mkdtemp(join(scratch, "concurrent-test-"));
  const server = externalPreview(dir).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const errors = [],
    writes = [];
  let missing;
  async function capture(page, name) {
    if (!shots || winner !== "move") return;
    await page.mouse.move(1, 1);
    await page.screenshot({
      path: join(shots, "concurrent-" + name + "-" + width + ".png"),
      fullPage: true,
      animations: "disabled",
    });
  }

  async function press(page, id) {
    const control = field(page, id);
    await control.waitFor();
    assert(await control.isEnabled(), id);
    if (touch) return control.tap();
    for (let i = 0; i < 28; i++) {
      if (await page.locator("#" + id + ":focus").count()) {
        if (!["code", "moveCode"].includes(id))
          await page.keyboard.press(
            ["accepted", "moveAccepted"].includes(id) ? "Space" : "Enter",
          );
        return;
      }
      await page.keyboard.press("Tab");
    }
    assert.fail("Not keyboard reachable " + id);
  }

  async function open(path, state = "BOOKED") {
    const tab = await context.newPage();
    await tab.goto(origin + path);
    await wait(tab, state);
    return tab;
  }

  async function prepareMove(page) {
    await press(page, "changeTime");
    await press(page, "moveCode");
    await page.keyboard.type("246810");
    await press(page, "moveAccepted");
  }

  // A single route handler owns every request, including late readbacks.
  // Never layer one-shot page routes over the context's network guard.
  const holds = new Map();
  async function hold(tab, id, release) {
    const pending = Promise.withResolvers();
    const url = origin + "/api" + new URL(tab.url()).pathname;
    const method = id ? "POST" : "GET";
    assert(!holds.has(tab));
    holds.set(tab, { url, method, resolve: pending.resolve });
    await Promise.all([
      tab.waitForRequest((r) => r.url() === url && r.method() === method),
      id ? press(tab, id) : release(),
    ]);
    return pending.promise;
  }

  try {
    await context.route("**/*", (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (
        url.origin !== origin ||
        url.search ||
        !["GET", "POST"].includes(req.method())
      ) {
        errors.push(req.url());
        return route.abort();
      }
      const tab = req.frame().page();
      const target = holds.get(tab);
      if (target?.url === req.url() && target.method === req.method()) {
        holds.delete(tab);
        return target.resolve(route);
      }
      return route.continue();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    context.on("page", (tab) =>
      tab.on("pageerror", (e) => errors.push(e.message)),
    );
    context.on("request", (req) => {
      if (req.method() === "POST") writes.push(req.postDataJSON());
    });
    context.on("requestfailed", (req) => {
      if (req !== missing) errors.push(req.url());
    });

    const first = await open(home, "READY");
    await press(first, "code");
    await first.keyboard.type("246810");
    await press(first, "verify");
    await press(first, "accepted");
    await press(first, "confirm");
    await wait(first, "BOOKED");
    const reference = await read(first, "reference");
    assert.match(reference, /^BN-[0-9A-F]{8}$/);
    const [second, cancel, desk, observer] = await Promise.all([
      open(home),
      open(home),
      open(office),
      open(home),
    ]);
    const tabs = [first, second, cancel, desk, observer];
    for (const tab of tabs) {
      assert.equal(await read(tab, "reference"), reference);
      assert.match(await read(tab, "date"), /January 12,/);
    }
    await Promise.all([
      prepareMove(first),
      prepareMove(second),
      press(cancel, "cancel"),
      press(observer, "cancel"),
    ]);
    assert(await field(observer, "decision").isVisible());
    assert.match(
      await read(observer, "question"),
      /January 12, 2027 at 9:30 AM Eastern/,
    );
    const routes = await Promise.all([
      hold(first, "confirmMove"),
      hold(second, "confirmMove"),
      hold(cancel, "confirmCancel"),
      hold(desk, "editEvent"),
    ]);
    const bodies = routes.map((route) => route.request().postDataJSON());
    assert.deepEqual(
      bodies.map((b) => b.action),
      ["move", "move", "cancel", "editEvent"],
    );
    assert.deepEqual(bodies[0], bodies[1]);
    for (const body of bodies) {
      assert.equal(body.reference, reference);
      assert.equal(body.version, bodies[0].version);
    }
    const index = bodies.findIndex((b) => b.action === winner);
    const moved = winner === "move";
    const reviewing = winner === "editEvent";
    const deliver = (i) => routes[i].fetch({ maxRedirects: 0 });
    const win = await deliver(index);
    assert.equal(win.status(), 200);
    const committed = await win.json();
    assert.equal(committed.reference, reference);
    assert.notEqual(committed.version, bodies[0].version);
    assert.equal(
      committed.state,
      reviewing ? "REVIEW" : moved ? "BOOKED" : "CANCELLED",
    );
    await routes[index].fulfill({ response: win });

    // The fifth tab did not submit anything. Its old cancellation choice must
    // close, and its read must show the winner before any other reply returns.
    await field(observer, "decision").waitFor({ state: "hidden" });
    await wait(observer, committed.state);
    if (moved) {
      assert.match(await read(observer, "date"), /January 19,/);
      assert.match(await read(observer, "reminderDue"), /January 18,/);
      assert(await field(observer, "reminder").isVisible());
    }
    let late;
    for (let i = 0; i < routes.length; i++) {
      if (i === index) continue;
      const result = await deliver(i);
      if (moved && i === 1) {
        assert.equal(result.status(), 200);
        assert.deepEqual(await result.json(), committed);
        late = result;
        continue;
      }
      assert.equal(result.status(), 409);
      assert.deepEqual(await result.json(), {
        code: reviewing ? "CALENDAR_REVIEW" : "STALE",
      });
      await routes[i].fulfill({ response: result });
      await wait(tabs[i], committed.state);
    }

    if (moved) {
      await wait(desk, "BOOKED");
      await wait(observer, "BOOKED");
      assert.deepEqual(
        await desk.locator("#records li strong").allInnerTexts(),
        Array(3).fill(reference),
      );
      for (const value of await desk.locator("#records li p").allInnerTexts())
        assert.match(value, /Jan 19, 2027/);
      assert.match(await read(desk, "reminderDue"), /January 18,/);
      await capture(observer, "moved");
      await capture(desk, "office");
      await press(observer, "cancel");
      assert(await field(observer, "decision").isVisible());
      assert.match(
        await read(observer, "question"),
        /January 19, 2027 at 9:30 AM Eastern/,
      );
      await capture(observer, "review");

      // This new cancellation targets the moved visit. Drop only its reply.
      const fresh = await hold(observer, "confirmCancel");
      missing = fresh.request();
      assert.deepEqual(missing.postDataJSON(), {
        action: "cancel",
        version: committed.version,
        reference,
      });
      const answer = await fresh.fetch({ maxRedirects: 0 });
      assert.equal(answer.status(), 200);
      assert.equal((await answer.json()).state, "CANCELLED");
      await fresh.abort();
      await wait(observer, "ERROR");
      assert.match(
        await read(observer, "warning"),
        /cancellation.*don.t submit.*refresh/is,
      );
      assert(await field(observer, "summary").isHidden());
      await capture(observer, "missing");
      await wait(desk, "CANCELLED");
      await wait(first, "CANCELLED");
      await wait(cancel, "CANCELLED");
      await press(observer, "refresh");
      await wait(observer, "CANCELLED");

      // An earlier 200 must never revive a canceled visit in the second tab.
      const readback = await hold(second, null, () =>
        routes[1].fulfill({ response: late }),
      );
      assert(await field(second, "summary").isHidden());
      const latest = await readback.fetch({ maxRedirects: 0 });
      assert.equal(latest.status(), 200);
      assert.deepEqual(await latest.json(), await answer.json());
      await readback.fulfill({ response: latest });
    }

    for (const tab of tabs) {
      await wait(tab, reviewing ? "REVIEW" : "CANCELLED");
      const visible = await tab.locator("body").innerText();
      assert(visible.includes(reference));
      assert.doesNotMatch(
        visible,
        /test visit confirmed|new time confirmed|pay at visit|email reminder\s+Monday/i,
      );
      for (const id of [
        "decision",
        "moveReview",
        "reminder",
        "cancel",
        "changeTime",
        "editEvent",
      ])
        assert(await field(tab, id).isHidden(), id);
      if (reviewing) {
        if (tab === desk) {
          assert.match(await read(tab, "jobTime"), /January 12,.*9:30 AM/s);
          assert.match(
            await read(tab, "externalTime"),
            /January 12,.*10:30 AM/s,
          );
          assert.match(
            await read(tab, "reviewMessage"),
            /hold.*reminder.*stopped/is,
          );
        } else {
          assert.match(visible, /visit needs review/i);
          assert.doesNotMatch(visible, /January|\d:\d\d|\$99/i);
        }
      } else {
        assert.match(visible, /test visit canceled.*reminder.*stopped/is);
        assert.equal(
          await read(tab, "date"),
          "Tuesday, January " + (moved ? 19 : 12) + ", 2027",
        );
        assert.match(await read(tab, "notice"), /canceled.*no payment is due/i);
        if (tab === desk)
          assert.deepEqual(
            await tab.locator("#records li span").allInnerTexts(),
            Array(3).fill("Canceled"),
          );
      }
      assert.deepEqual(
        await tab
          .locator(
            "html, main, section, form, h1, h2, h3, p, button, dd, li, strong",
          )
          .evaluateAll((nodes) =>
            nodes
              .filter(
                (el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1,
              )
              .map((el) => el.id || el.tagName),
          ),
        [],
      );
    }
    await capture(second, "canceled");
    await capture(desk, "canceled-office");
    assert.deepEqual(
      writes.map((w) => w.action).sort(),
      [
        "verify",
        "confirm",
        "move",
        "move",
        "cancel",
        "editEvent",
        ...(moved ? ["cancel"] : []),
      ].sort(),
    );
    assert.equal(holds.size, 0);
    assert.deepEqual(errors, []);
    console.log(
      width +
        "px " +
        (touch ? "touch" : "keyboard") +
        " passed. Four competing writes. " +
        winner +
        " won. Five tabs agreed." +
        (moved
          ? " Late move discarded and missing cancellation reply recovered by GET."
          : ""),
    );
  } finally {
    await context.close();
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await rm(dir, { recursive: true, force: true });
  }
}

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH,
});
try {
  for (const [width, height, winner] of [
    [1440, 900, "move"],
    [768, 1024, "editEvent"],
    [390, 844, "move"],
    [320, 720, "cancel"],
  ])
    await exercise(browser, width, height, winner);
} finally {
  await browser.close();
}
