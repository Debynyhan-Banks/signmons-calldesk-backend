import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { openFullJourney } from "./full-journey-preview.mjs";

test("the local walkthrough links only to this run’s six views and never collects results", async (t) => {
  const run = await openFullJourney();
  t.after(run.close);
  const { cedar, maple, review } = run;
  const origins = [cedar, maple, new URL(review).origin];
  assert.equal(new Set(origins).size, 3);
  for (const origin of origins)
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);

  const page = await fetch(review);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.match(
    page.headers.get("content-security-policy"),
    /form-action 'none'/,
  );
  const html = await page.text();
  assert.doesNotMatch(
    html,
    /<(?:script|input|form|iframe)\b|\{\{|\b(?:RQ|BN)-[0-9A-F]{8}\b/i,
  );
  const links = [...html.matchAll(/<a\s[^>]*href="([^"]+)"/g)].map(
    ([, url]) => url,
  );
  const expected = [
    [cedar, "cedar-air"],
    [maple, "maple-air"],
  ].flatMap(([origin, slug]) => [
    origin + "/calendar-demo/" + slug,
    origin + "/company-demo/" + slug + "/office",
    origin + "/company-demo/" + slug + "/homeowner",
  ]);
  assert.deepEqual(links.sort(), expected.sort());
  for (const link of links) {
    const response = await fetch(link, { redirect: "error" });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/html/);
    await response.text();
  }
  const css = await fetch(new URL("/full-journey.css", review));
  assert.match(css.headers.get("content-type"), /^text\/css/);
  assert.equal(css.headers.get("cache-control"), "no-store");
  await css.text();
  for (const path of [
    "/api/company-demo/cedar-air/office",
    "/api/calendar-demo/maple-air",
    "/results",
    "/full-journey.html?results=1",
  ])
    assert.equal((await fetch(new URL(path, review))).status, 404);
  for (const method of ["POST", "PUT", "DELETE"])
    assert.equal((await fetch(review, { method })).status, 405);
});

test("a second launch cannot replace an active walkthrough or inherit its calendar change", async (t) => {
  const first = await openFullJourney();
  t.after(first.close);
  const port = Number(new URL(first.review).port);
  const settings = "/api/calendar-demo/maple-air";
  const read = async (run) => {
    const response = await fetch(run.maple + settings);
    assert.equal(response.status, 200);
    return response.json();
  };
  const before = await read(first);
  const result = await fetch(first.maple + settings, {
    method: "POST",
    headers: { origin: first.maple, "content-type": "application/json" },
    body: JSON.stringify({ action: "disconnect", version: before.version }),
  });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).connected, false);
  await assert.rejects(openFullJourney(port), { code: "EADDRINUSE" });
  assert.equal((await read(first)).connected, false);
  const other = await openFullJourney();
  t.after(other.close);
  assert.notEqual(first.dir, other.dir);
  assert.equal((await read(other)).connected, true);
  await first.close();
  assert.equal(existsSync(first.dir), false);
  for (const url of [
    first.review,
    first.cedar + "/api/calendar-demo/cedar-air",
    first.maple + settings,
  ])
    await assert.rejects(fetch(url), TypeError);
  assert.equal((await read(other)).connected, true);
  await other.close();
  assert.equal(existsSync(other.dir), false);
});
