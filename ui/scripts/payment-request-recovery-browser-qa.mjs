// Local fixture only: no provider, credential, customer, or database access.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright"
);
const root = resolve(fileURLToPath(new URL("../out/", import.meta.url)));
const jobId = "20000000-0000-4000-8000-000000000002";
const tenantId = "10000000-0000-4000-8000-000000000001";
const now = "2026-10-20T10:00:00.000Z";
const expiresAt = "2026-10-20T11:00:00.000Z";
const checkoutUrl = "https://checkout.stripe.com/c/pay/local-fixture";
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".txt": "text/plain",
  ".woff2": "font/woff2",
};
const summary = {
  calendarSyncPending: false,
  jobId,
  reference: "P07TEST1",
  queue: "NEW_REQUEST",
  serviceCategory: "HVAC repair",
  urgency: "STANDARD",
  status: "CREATED",
  technicianStatus: null,
  serviceWindowStart: null,
  serviceWindowEnd: null,
  timezone: "America/New_York",
  assignedTechnician: null,
  paymentGate: {
    required: true,
    state: "LOCKED",
    paymentStatus: "NOT_REQUESTED",
    amountTotalCents: 12500,
    currency: "usd",
    reasonCode: "PAYMENT_REQUIRED",
    label: "Payment is required before dispatch",
  },
  createdAt: now,
  updatedAt: now,
};
const detail = {
  ...summary,
  recommendation: null,
  routing: {
    version: "routing-v1",
    jobId,
    timeScope: "BUSINESS_HOURS",
    postalCode: null,
    covered: true,
    matchedRule: null,
    requirements: { requireAvailable: false, requireOnCall: false },
    reasonCodes: [],
    reasons: [],
    escalationPath: [],
  },
  candidates: [],
  assignmentHistory: [],
  customerBooking: {
    state: "AWAITING_RESPONSE",
    label: "Awaiting response",
    updatedAt: null,
    events: [],
  },
};

const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  const path = resolve(
    root,
    `.${pathname === "/" ? "/index.html" : extname(pathname) ? pathname : `${pathname}.html`}`,
  );
  if (!path.startsWith(`${root}/`)) return res.writeHead(403).end();
  try {
    const body = await readFile(path);
    res
      .writeHead(200, {
        "Content-Type": types[extname(path)] ?? "application/octet-stream",
      })
      .end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
const results = [];
try {
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.CHROME_PATH ??
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  });
  for (const viewport of [
    { name: "desktop", width: 1440, height: 1000 },
    { name: "mobile", width: 390, height: 844 },
  ]) {
    const page = await browser.newPage({ viewport });
    const errors = [];
    const expectedSyntheticFailures = [];
    const requestKeys = [];
    let active = false;
    let expired = false;
    let createAttempts = 0;
    let recoverAttempts = 0;
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        message.text().includes("503 (Service Unavailable)")
      )
        expectedSyntheticFailures.push(message.text());
      else if (message.type() === "error") errors.push(message.text());
    });
    await page.route("http://localhost:3000/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const json = (value, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify(value),
        });
      if (request.method() === "GET" && path === "/jobs/dispatch-board")
        return json([summary]);
      if (
        request.method() === "GET" &&
        path === `/jobs/dispatch-board/${jobId}`
      )
        return json(detail);
      if (
        request.method() === "GET" &&
        path === `/jobs/${jobId}/payment-request`
      )
        return json({
          paymentRequestId:
            active || expired ? "30000000-0000-4000-8000-000000000003" : null,
          status: active || expired ? "PENDING" : "NOT_REQUESTED",
          amountTotalCents: active || expired ? 12500 : null,
          currency: active || expired ? "usd" : null,
          requestedAt: active || expired ? now : null,
          checkoutExpiresAt: active || expired ? expiresAt : null,
          requestActive: active,
        });
      if (
        request.method() === "GET" &&
        path === `/jobs/${jobId}/payment-events`
      )
        return json([]);
      if (
        request.method() === "POST" &&
        path === `/jobs/${jobId}/payment-requests`
      ) {
        createAttempts += 1;
        requestKeys.push(request.headers()["idempotency-key"]);
        if (createAttempts === 1)
          return json({ message: "Synthetic lost response" }, 503);
        active = true;
        expired = false;
        if (createAttempts === 3)
          return json({ message: "Synthetic accepted but response lost" }, 503);
        return json({
          paymentRequestId: "30000000-0000-4000-8000-000000000003",
          status: "PENDING",
          amountTotalCents: 12500,
          currency: "usd",
          requestedAt: now,
          checkoutExpiresAt: expiresAt,
          requestActive: true,
          checkoutUrl,
        });
      }
      if (
        request.method() === "POST" &&
        path === `/jobs/${jobId}/payment-request/recover`
      ) {
        recoverAttempts += 1;
        if (recoverAttempts === 1)
          return json({ message: "Synthetic recovery unavailable" }, 503);
        return json({
          status: "payment_checkout",
          checkoutUrl,
          checkoutExpiresAt: expiresAt,
        });
      }
      return json(
        { message: `Unexpected fixture request ${request.method()} ${path}` },
        500,
      );
    });

    await page.goto(`${origin}/app/dispatch`, { waitUntil: "networkidle" });
    const create = page.getByRole("button", { name: "Create payment request" });
    if ((await create.count()) === 0) {
      await page
        .getByLabel("Firebase operator ID token")
        .fill("synthetic-browser-fixture-token");
      await page.getByRole("button", { name: "Connect" }).click();
      await create.waitFor();
    }
    await create.click();
    await page
      .getByRole("alert")
      .filter({ hasText: "Synthetic lost response" })
      .waitFor();
    await create.click();
    await page.getByRole("link", { name: "Open test checkout" }).waitFor();
    assert.equal(createAttempts, 2);
    assert.equal(requestKeys.length, 2);
    assert.match(requestKeys[0], /^[0-9a-f-]{36}$/i);
    assert.equal(requestKeys[1], requestKeys[0]);

    const recover = page.getByRole("button", {
      name: "Recover active payment request",
    });
    const replace = page.getByRole("button", {
      name: "Create replacement request",
    });
    const reload = async (button) => {
      await page.reload({ waitUntil: "networkidle" });
      if (await page.getByLabel("Firebase operator ID token").count()) {
        await page
          .getByLabel("Firebase operator ID token")
          .fill("synthetic-browser-fixture-token");
        await page.getByRole("button", { name: "Connect" }).click();
      }
      await button.waitFor();
    };
    // Lose a response after the server commits, then recover after reload.
    active = false;
    expired = true;
    await reload(replace);
    await replace.click();
    await page
      .getByRole("alert")
      .filter({ hasText: "Synthetic accepted but response lost" })
      .waitFor();
    assert.notEqual(requestKeys[2], requestKeys[1]);
    const pendingKey = () =>
      page.evaluate((id) => {
        const key = Object.keys(sessionStorage).find(
          (k) =>
            k.startsWith("signmons:payment-request:") && k.endsWith(`:${id}`),
        );
        return key ? sessionStorage.getItem(key) : null;
      }, jobId);
    await reload(recover);
    assert.equal(await pendingKey(), requestKeys[2]);
    await recover.click();
    await page
      .getByRole("alert")
      .filter({ hasText: "Synthetic recovery unavailable" })
      .waitFor();
    assert.equal(await pendingKey(), requestKeys[2]);
    await recover.click();
    const recovered = page.getByRole("link", { name: "Open test checkout" });
    await recovered.waitFor();
    assert.equal(await recovered.getAttribute("href"), checkoutUrl);
    assert.equal(recoverAttempts, 2);
    assert.equal(await pendingKey(), null);
    active = false;
    expired = true;
    await reload(replace);
    await replace.click();
    await recovered.waitFor();
    assert.equal(createAttempts, 4);
    assert.match(requestKeys[3], /^[0-9a-f-]{36}$/i);
    assert.notEqual(requestKeys[3], requestKeys[2]);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
    assert.deepEqual(errors, []);
    assert.equal(expectedSyntheticFailures.length, 3);
    results.push({
      viewport: viewport.name,
      stableRetry: true,
      activeRecovery: true,
      failedRecoveryPreservesKey: true,
      replacementUsesNewKey: true,
      horizontalOverflow: false,
      errors: 0,
      expectedSyntheticFailures: 3,
    });
    await page.close();
  }
  console.log(JSON.stringify({ result: "PASS", results }));
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
