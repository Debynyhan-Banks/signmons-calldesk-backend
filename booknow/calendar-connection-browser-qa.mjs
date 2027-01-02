// Run after the backend build. Only the loopback server receives browser
// requests. Intercept its sign-in redirect before the browser can follow it.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { startEternityCalendarCheck } from "./eternity-calendar.mjs";
import {
  openEternityTestOffice,
  ETERNITY_TEST_SELECTION,
} from "./eternity-office.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const require = createRequire(import.meta.url);
const {
  startBookNowCalendarConnection,
} = require("../dist/scheduling/booknow-calendar-connect.js");
const shots = process.env.BOOKNOW_CONNECT_SHOTS;
const selection = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  company: "cedar-air",
  crew: "crew-1",
  ownerId: "cedar-calendar-owner",
  connectionId: "cedar-connection",
  calendarId: "cedar-main",
  version: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  timeZone: "America/New_York",
};
const target = {
  ...selection,
  purpose: "dedicated-test",
  googleCalendarId: "test123@group.calendar.google.com",
  dataOwner: "office@example.test",
};
const endpoints = [
  "https://oauth2.googleapis.com/token",
  "https://openidconnect.googleapis.com/v1/userinfo",
  "https://www.googleapis.com/calendar/v3/users/me/calendarList/test123%40group.calendar.google.com?fields=kind,id,dataOwner,accessRole,timeZone,primary,deleted",
];
const cases = [
  ["match", "MATCHED", "Test calendar matched", 3],
  ["cancel", "CANCELLED", "Check cancelled", 0],
  ["stale", "STALE", "Calendar selection changed", 3],
  ["wrong-account", "UNAVAILABLE", "Check unavailable", 2],
];

async function exercise(
  browser,
  [size, width, height],
  [name, outcome, heading, count],
  pilot,
) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(7000);
  const calls = [];
  let current = selection;
  const office = pilot
    ? openEternityTestOffice()
    : {
        selectionForCheck(company) {
          return company === selection.company ? current : null;
        },
        disconnect() {
          current = null;
        },
      };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(url);
    if (url === endpoints[0])
      return Response.json({
        access_token: "fictional-access",
        token_type: "Bearer",
        scope:
          "openid email https://www.googleapis.com/auth/calendar.calendarlist.readonly",
        expires_in: 3600,
      });
    if (url === endpoints[1])
      return Response.json({
        sub: "fictional-sub",
        email:
          name === "wrong-account" ? "other@example.test" : target.dataOwner,
        email_verified: true,
      });
    if (url !== endpoints[2]) throw new Error("Unexpected provider request");
    if (name === "stale") office.disconnect();
    return Response.json({
      kind: "calendar#calendarListEntry",
      id: target.googleCalendarId,
      dataOwner: target.dataOwner,
      accessRole: "owner",
      timeZone: target.timeZone,
    });
  };

  let run;
  try {
    const client = {
      clientId: "12345-fictional.apps.googleusercontent.com",
      clientSecret: "fictional-secret",
    };
    run = pilot
      ? await startEternityCalendarCheck({
          office,
          client,
          target: {
            ...ETERNITY_TEST_SELECTION,
            version: office.selectionForCheck("eternity").version,
            googleCalendarId: target.googleCalendarId,
            dataOwner: target.dataOwner,
            purpose: "dedicated-test",
          },
        })
      : await startBookNowCalendarConnection({
          port: 0,
          client,
          office,
          target,
        });
    const { origin } = new URL(run.url);
    if (pilot) assert.equal(origin, "http://127.0.0.1:4219");
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const result = new URL("./result", run.url).href;
    const cancel = name === "cancel";
    const post = cancel ? new URL("./cancel", run.url).href : run.url;
    const errors = [];
    let posts = 0;
    await context.route("**/*", async (route) => {
      const request = route.request();
      if (new URL(request.url()).origin === origin) {
        if (request.method() === "GET") return route.continue();
        if (
          request.method() === "POST" &&
          request.url() === post &&
          !request.postData()
        ) {
          posts++;
          const response = await route.fetch({ maxRedirects: 0 });
          assert.equal(response.status(), 303);
          const headers = response.headers();
          const redirect = new URL(headers.location, origin);
          if (cancel) {
            assert.equal(redirect.href, result);
            return route.fulfill({ response });
          }
          assert.equal(
            redirect.origin + redirect.pathname,
            "https://accounts.google.com/o/oauth2/v2/auth",
          );
          const callback = new URL("/oauth2/callback", origin);
          assert.equal(
            redirect.searchParams.get("redirect_uri"),
            callback.href,
          );
          const state = redirect.searchParams.get("state");
          assert.ok(state);
          callback.searchParams.set("state", state);
          callback.searchParams.set("code", "fictional-code");
          return route.fulfill({
            response,
            headers: { ...headers, location: callback.href },
          });
        }
      }
      errors.push("Unexpected browser request");
      return route.abort();
    });
    await context.routeWebSocket("**/*", (socket) => {
      errors.push("Unexpected WebSocket");
      return socket.close();
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));

    async function screen(title, shot) {
      await page
        .getByRole("heading", { level: 1, name: title, exact: true })
        .waitFor();
      assert.equal(await page.evaluate(() => globalThis.innerWidth), width);
      assert(
        await page
          .locator("html, main, .office, h1, p, button")
          .evaluateAll((nodes) =>
            nodes.every((node) => node.scrollWidth <= node.clientWidth + 1),
          ),
        width + "px overflow",
      );
      assert.doesNotMatch(
        await page.content(),
        /fictional-|@example\.test|@group\.calendar|cedar-air|eternity-test-owner|eternity-test-connection|dispatch/i,
      );
      const label = page.locator(".office");
      assert.equal(await label.count(), pilot ? 1 : 0);
      if (pilot) {
        assert.equal(
          await label.locator("strong").innerText(),
          "Eternity-BookNow Test",
        );
        assert.equal(
          await label.locator("span").innerText(),
          "Crew 1 · Eastern time",
        );
      }
      assert.deepEqual(errors, []);
      if (shots && shot)
        await page.screenshot({
          path: join(
            shots,
            (pilot ? "eternity-" : "") + size + "-" + shot + ".png",
          ),
          fullPage: true,
        });
    }

    await page.goto(run.url);
    await screen("Check the test calendar", name === "match" ? "start" : null);
    assert.equal(await page.getByRole("button").count(), 2);
    const button = page.getByRole("button", {
      name: cancel ? "Cancel" : "Continue to Google",
      exact: true,
    });
    const box = await button.boundingBox();
    assert(box && box.height >= 44 && box.width >= 44);
    if (mobile) await button.tap();
    else {
      await page.keyboard.press("Tab");
      if (cancel) await page.keyboard.press("Tab");
      assert(await button.evaluate((el) => el.matches(":focus-visible")));
      await page.keyboard.press("Enter");
    }
    await page.waitForURL(result);
    await screen(heading, name);
    assert.equal(await page.locator("form, button").count(), 0);
    assert.equal(posts, 1);
    assert.deepEqual(await run.result, { outcome });
    assert.deepEqual(calls, endpoints.slice(0, count));
  } finally {
    run?.close();
    if (pilot) office.close();
    globalThis.fetch = originalFetch;
    await context.close();
  }
}

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH,
  args: [
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--disable-background-networking",
  ],
});
try {
  for (const viewport of [
    ["desktop", 1440, 900],
    ["mobile", 390, 844],
    ["small", 320, 720],
  ]) {
    for (const pilot of [false, true]) {
      for (const scenario of cases)
        await exercise(browser, viewport, scenario, pilot);
    }
    console.log(
      viewport[1] +
        "px passed for Cedar and Eternity. Match, cancellation, stale selection and wrong account with simulated Google replies.",
    );
  }
} finally {
  await browser.close();
}
