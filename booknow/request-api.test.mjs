import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "./server.mjs";
import { openRequestStore } from "./request-store.mjs";

const api = "/api/requests";
const rule = { service: "tuneup", rule: "C" };
const sample = () => ({
  intent: randomUUID(),
  service: "tuneup",
  zip: "44113",
  source: "direct",
});

async function serve(t, filename, merchant) {
  const requestStore = filename && openRequestStore(filename);
  const server = createServer({
    merchant,
    requestStore,
    now: () => new Date("2027-01-01T17:00:00Z"),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    const stopped = once(server, "close");
    server.close();
    server.closeAllConnections();
    await stopped;
    requestStore?.close();
  };
  t.after(close);
  const origin = "http://127.0.0.1:" + server.address().port;
  async function http(path, body, status = 200, headers = {}) {
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin, "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  }
  return { http, close };
}

test("replay after server restart preserves the rule and receipt without reserving a visit", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "signmons-request-api-"));
  const file = join(dir, "test.sqlite");
  // Register cleanup even if an assertion stops the test before the restart.
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { http, close } = await serve(t, file, "cedar-air");
  const booking = await serve(t);
  const availability = () => booking.http("/api/cedar-air/availability");
  const before = await availability();
  const body = sample();
  assert.deepEqual(await http(api, body, 409), { error: "RULE_REQUIRED" });
  assert.deepEqual(await http(api + "/rule", rule), { rule });
  const [first, duplicate] = await Promise.all([
    http(api, body),
    http(api, body),
  ]);
  assert.deepEqual(first, duplicate);
  assert.equal(first.request.status, "requested");
  assert.ok(!JSON.stringify(first).includes(body.intent));
  await close();
  const a = await serve(t, file, "cedar-air");
  const b = await serve(t, file, "maple-air");
  assert.deepEqual(
    await a.http(api + "/status", { intent: body.intent }),
    first,
  );
  assert.deepEqual(await a.http(api, body), first);
  assert.deepEqual(await a.http(api, { ...body, source: "google" }, 409), {
    error: "INTENT_CONFLICT",
  });
  assert.deepEqual(await b.http(api), {
    merchant: "maple-air",
    rule: null,
    requests: [],
  });
  assert.deepEqual(await b.http(api + "/status", { intent: body.intent }), {
    request: null,
  });
  await b.http(api + "?merchant=cedar-air", undefined, 404);
  await b.http(api + "/rule", rule);
  await b.http(api, { ...body, merchant: "cedar-air" }, 400);
  await b.http(api, { ...body, reference: first.request.reference }, 400);
  const other = await b.http(api, { ...body, source: "website" });
  assert.notEqual(other.request.reference, first.request.reference);
  assert.deepEqual(await a.http(api), {
    merchant: "cedar-air",
    rule,
    requests: [first.request],
  });
  assert.deepEqual(await b.http(api), {
    merchant: "maple-air",
    rule,
    requests: [other.request],
  });
  await a.http("/api/cedar-air/bookings", body, 404);
  await booking.http(api, body, 404);
  assert.deepEqual(await availability(), before);
  assert.deepEqual(await booking.http("/api/cedar-air/office"), {
    bookings: [],
  });
});

test("request mode refuses invalid rules, booking fields and cross-origin changes", async (t) => {
  const { http } = await serve(t, ":memory:", "cedar-air");
  const body = sample();
  for (const invalid of [
    { ...rule, rule: "A" },
    { ...rule, rule: "B" },
    { ...rule, merchant: "maple-air" },
    '{"service":"tuneup","rule":"A","rule":"C"}',
  ]) {
    await http(api + "/rule", invalid, 400);
  }
  assert.equal((await http(api)).rule, null);
  await http(api + "/rule", rule);
  await http(api, body, 403, { origin: "https://example.invalid" });
  await http(api, body, 400, { "Content-Type": "text/plain" });
  await http(api + "/status", { intent: "invalid" }, 400);
  for (const change of [
    { slot: "morning" },
    { zip: "00000" },
    { intent: "not-an-id" },
    { name: "sample" },
    { phone: "sample" },
    { source: "other" },
    { service: "air" },
    { service: "x".repeat(1200) },
  ])
    await http(api, { ...body, ...change }, 400);
  assert.deepEqual((await http(api)).requests, []);
});
