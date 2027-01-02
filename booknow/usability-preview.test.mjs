import assert from "node:assert/strict";
import test from "node:test";
import { openRehearsal } from "./usability-preview.mjs";

test("the printable kit is read only and cannot serve or collect trial records", async (t) => {
  const run = await openRehearsal();
  t.after(run.close);
  const { review } = run;
  for (const name of [
    "usability-review.html",
    "usability-guide.html",
    "usability-review.css",
  ]) {
    const page = await fetch(new URL(name, review));
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.match(
      page.headers.get("content-security-policy"),
      /form-action 'none'/,
    );
    assert.doesNotMatch(
      await page.text(),
      /<(?:script|input|textarea|form|iframe)\b/i,
    );
  }
  for (const path of [
    "/api/cedar-air/office",
    "/api/guided-demo/cedar-air",
    "/results",
    "/usability-review.html?results=1",
  ])
    assert.equal((await fetch(new URL(path, review))).status, 404);
  for (const method of ["POST", "PUT", "DELETE"])
    assert.equal((await fetch(review, { method })).status, 405);
});

test("a competing household cannot occupy the dispatcher's schedule or prefill private setup", async (t) => {
  const run = await openRehearsal();
  t.after(run.close);
  const { homeowner, office, receipt, owner } = run;
  const origins = [homeowner, office, owner, run.review].map(
    (url) => new URL(url).origin,
  );
  assert.equal(new Set(origins).size, 4);
  assert.ok(origins.every((origin) => origin.startsWith("http://127.0.0.1:")));
  assert.equal(new URL(receipt).origin, new URL(office).origin);
  for (const link of [receipt, homeowner])
    assert.equal(new URL(link).search, "?source=website");
  const api = (url, name) => new URL("/api/cedar-air/" + name, url);
  const available = async (url) =>
    (await (await fetch(api(url, "availability"))).json()).days[0];
  const first = await available(homeowner);
  assert.equal(first.date, "2027-01-12");
  const slot = first.slots.find((s) => s.available).id;
  const write = await fetch(api(homeowner, "bookings"), {
    method: "POST",
    headers: { origin: origins[0], "content-type": "application/json" },
    body: JSON.stringify({
      service: "diagnostic",
      slot,
      source: "website",
      zip: "44113",
      intent: crypto.randomUUID(),
    }),
  });
  assert.equal(write.status, 200);
  assert.equal(
    (await available(homeowner)).slots.find((s) => s.id === slot).available,
    false,
  );
  assert.deepEqual(await available(office), first);
  assert.deepEqual(
    (await (await fetch(api(office, "office"))).json()).bookings,
    [],
  );
  const setup = await (
    await fetch(new URL("/api/guided-demo/cedar-air", owner))
  ).json();
  assert.equal(setup.revision, 0);
  assert.equal(setup.approved, false);
  assert.ok(Object.values(setup.draft).every((s) => s === ""));
});

test("stopping the rehearsal closes every local endpoint", async () => {
  const run = await openRehearsal();
  await run.close();
  for (const url of [run.review, run.owner, run.homeowner, run.office])
    await assert.rejects(fetch(url), TypeError);
});
