import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { createServer } from "./server.mjs";

const api = "/api/cedar-air/";
async function preview(t, initial = "2027-01-02T03:00:00Z") {
  let current = new Date(initial);
  const server = createServer({ now: () => current });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = "http://127.0.0.1:" + server.address().port;
  const get = async (path) => {
    const response = await fetch(url + api + path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  };
  const post = async (path, body, status = 200, headers = {}) => {
    const response = await fetch(url + api + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    assert.equal(response.status, status);
    return response.json();
  };
  const calendar = await get("availability");
  const available = calendar.days[0].slots.filter((s) => s.available);
  const request = {
    intent: randomUUID(),
    service: "diagnostic",
    zip: "44107",
    slot: available[0].id,
    source: "google",
  };
  return {
    url,
    get,
    post,
    request,
    calendar,
    available,
    setTime: (time) => (current = new Date(time)),
  };
}

test("seven Eastern service days start tomorrow and exclude Sundays, including DST transitions", async (t) => {
  const { calendar, get, setTime } = await preview(t);
  assert.deepEqual(
    calendar.services.map(({ id, price, duration }) => [id, price, duration]),
    [
      ["diagnostic", 99, 60],
      ["tuneup", 129, 60],
      ["air", 89, 60],
    ],
  );
  assert.equal(calendar.zips.length, 10);
  assert.deepEqual(
    calendar.days.map((d) => d.date),
    [2, 4, 5, 6, 7, 8, 9].map((day) => "2027-01-0" + day),
  );
  assert.equal(
    new Set(calendar.days.flatMap((d) => d.slots.map((s) => s.id))).size,
    42,
  );
  for (const day of calendar.days) {
    assert.deepEqual(
      day.slots.map((s) => s.time),
      ["9:00 AM", "10:00 AM", "11:00 AM", "1:00 PM", "2:00 PM", "3:00 PM"],
    );
    assert.ok(day.slots.filter((s) => s.available).length >= 4);
    assert.ok(day.slots.some((s) => !s.available));
  }
  setTime("2027-03-14T05:15:00Z");
  assert.equal((await get("availability")).days[0].date, "2027-03-15");
  setTime("2027-11-08T04:45:00Z");
  assert.equal((await get("availability")).days[0].date, "2027-11-08");
});

test("one immutable booking per intent, attribution retained, no intent in office or response", async (t) => {
  const { request, get, post, available, setTime } = await preview(t);
  const [first, replay] = await Promise.all([
    post("bookings", request),
    post("bookings", request),
  ]);
  assert.deepEqual(first, replay);
  assert.match(first.booking.reference, /^BN-[A-F0-9]{10}-000001$/);
  assert.deepEqual(first.booking, {
    reference: first.booking.reference,
    service: request.service,
    zip: request.zip,
    price: 99,
    date: "2027-01-02",
    time: available[0].time,
    source: "google",
    status: "confirmed",
  });
  assert.deepEqual(
    await post("bookings", { ...request, source: "website" }),
    first,
  );
  for (const change of [
    { service: "air" },
    { zip: "44102" },
    { slot: available[1].id },
  ]) {
    assert.deepEqual(await post("bookings", { ...request, ...change }, 409), {
      error: "INTENT_CONFLICT",
    });
  }
  const second = await post("bookings", {
    ...request,
    service: "air",
    slot: available[1].id,
    intent: randomUUID(),
    source: "direct",
  });
  assert.equal(second.booking.price, 89);
  assert.deepEqual(await get("office"), {
    bookings: [second.booking, first.booking],
  });
  setTime("2027-01-17T15:00:00Z");
  assert.deepEqual(await post("bookings", request), first);
  assert.deepEqual(
    await post("bookings", { ...request, intent: randomUUID() }, 400),
    { error: "INVALID_SLOT" },
  );
});

test("competing intents have exactly one winner and a cancellation replay cannot free its replacement", async (t) => {
  const { request, url, post, get } = await preview(t);
  const rows = [
    request,
    { ...request, service: "tuneup", source: "website", intent: randomUUID() },
  ];
  const responses = await Promise.all(
    rows.map((row) =>
      fetch(url + api + "bookings", {
        method: "POST",
        headers: { "content-type": "application/json", origin: url },
        body: JSON.stringify(row),
      }),
    ),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const winner = responses.findIndex((r) => r.ok);
  const { booking } = await responses[winner].json();
  const loser = rows[1 - winner];
  assert.deepEqual(await responses[1 - winner].json(), { error: "SLOT_TAKEN" });
  const isOpen = async () =>
    (await get("availability")).days[0].slots.find((s) => s.id === request.slot)
      .available;
  assert.equal(await isOpen(), false);
  const claim = { intent: rows[winner].intent, reference: booking.reference };
  await post("cancel", { ...claim, intent: loser.intent }, 400);
  await post("cancel", { ...claim, reference: "BN-000002" }, 400);
  assert.equal(await isOpen(), false);
  const cancelled = await post("cancel", claim);
  assert.equal(cancelled.booking.status, "cancelled");
  assert.equal(await isOpen(), true);
  const replacement = await post("bookings", loser);
  assert.notEqual(replacement.booking.reference, booking.reference);
  assert.deepEqual(await post("cancel", claim), cancelled);
  assert.deepEqual(await post("bookings", rows[winner]), cancelled);
  assert.equal(await isOpen(), false);
  assert.deepEqual(await get("office"), {
    bookings: [replacement.booking, cancelled.booking],
  });
});

test("reject unavailable slots, malformed data, unapproved fields and cross-origin requests", async (t) => {
  const { request, post, get, url, calendar } = await preview(t);
  const blocked = calendar.days[0].slots.find((s) => !s.available);
  assert.deepEqual(
    await post("bookings", { ...request, slot: blocked.id }, 409),
    { error: "SLOT_TAKEN" },
  );
  assert.deepEqual(await post("bookings", { ...request, zip: "99999" }, 400), {
    error: "OUT_OF_AREA",
  });
  for (const body of [
    { ...request, price: 1 },
    { ...request, phone: "fictional" },
    { ...request, zip: 44107 },
    { ...request, source: "other" },
    { ...request, service: "unknown" },
    { ...request, slot: [] },
    { ...request, intent: "wrong" },
    "{",
    "null",
    "[]",
    "x".repeat(1100),
    '{"service":"air",' + JSON.stringify(request).slice(1),
  ])
    assert.deepEqual(await post("bookings", body, 400), {
      error: "INVALID_REQUEST",
    });
  await post("bookings", request, 400, { "content-type": "text/plain" });
  await post("bookings", request, 403, { origin: "https://elsewhere.invalid" });
  await post("bookings", request, 403, { origin: "null" });
  assert.equal(
    (
      await fetch(url + api + "office", {
        headers: { origin: "https://elsewhere.invalid" },
      })
    ).status,
    403,
  );
  assert.deepEqual(await get("office"), { bookings: [] });
});

test("static routes stay scoped to the preview and unknown merchants have no endpoints", async (t) => {
  const { url } = await preview(t);
  const root = await fetch(url + "/", { redirect: "manual" });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get("location"), "/book/cedar-air");
  for (const path of [
    "/book/another",
    "/api/another/bookings",
    "/office/another",
    "/server.mjs",
  ]) {
    assert.equal((await fetch(url + path)).status, 404);
  }
  assert.equal(
    (await fetch(url + api + "bookings", { method: "PUT" })).status,
    405,
  );
});

test("a status lookup only reads the original intent and cannot recover a different session", async (t) => {
  const a = await preview(t);
  const intent = { intent: a.request.intent };
  assert.deepEqual(await a.post("status", intent), { booking: null });
  assert.deepEqual(await a.get("office"), { bookings: [] });
  const first = await a.post("bookings", a.request);
  assert.deepEqual(await a.post("status", intent), first);
  const b = await preview(t);
  const second = await b.post("bookings", b.request);
  assert.notEqual(second.booking.reference, first.booking.reference);
  assert.deepEqual(await b.post("status", intent), { booking: null });
  await a.post("status", a.request, 400);
  await a.post("cancel", { ...intent, reference: first.booking.reference });
  assert.equal((await a.post("status", intent)).booking.status, "cancelled");
});
