import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import { createSetupServer } from "./setup-preview.mjs";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";

const route = "/api/setup/cedar-air";

async function office(t, store, context) {
  const server = createSetupServer({ store, context }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  return async (path, method = "GET", body, headers = {}) => {
    const result = await fetch(origin + path, {
      method,
      headers: { origin, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.equal(result.headers.get("access-control-allow-origin"), null);
    const data = result.headers
      .get("content-type")
      ?.startsWith("application/json")
      ? await result.json()
      : await result.text();
    return { status: result.status, data, origin };
  };
}

function fixture(t) {
  const store = openSetupStore(":memory:");
  t.after(() => store.close());
  return store;
}

test("A private offer can be reopened, approved and edited without changing earlier terms", async (t) => {
  const store = fixture(t);
  const call = await office(t, store, CEDAR);
  const initial = await call(route);
  assert.equal(initial.status, 200);
  assert.equal(initial.data.approved, null);
  const draft = {
    ...initial.data.draft,
    rule: "A",
    calendarOwner: "crew-1",
    feeCents: 12550,
  };
  const save = { expectedRevision: 0, draft };
  const saved = await call(route, "PUT", save);
  assert.equal(saved.data.revision, 1);
  const approval = { expectedRevision: 1, acknowledged: true };
  assert.equal(
    (
      await call(route + "/approve", "POST", {
        ...approval,
        acknowledged: false,
      })
    ).status,
    400,
  );
  const result = await call(route + "/approve", "POST", approval);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.approved, { revision: 2, terms: draft });
  assert.equal(
    (await call(route, "PUT", { ...save, expectedRevision: 1 })).status,
    409,
  );
  assert.equal((await call(route + "/approve", "POST", approval)).status, 409);
  const edited = { ...draft, rule: "C", calendarOwner: null };
  const partial = await call(route, "PUT", {
    expectedRevision: 2,
    draft: edited,
  });
  assert.equal(partial.data.revision, 3);
  assert.equal(
    (
      await call(route + "/approve", "POST", {
        ...approval,
        expectedRevision: 3,
      })
    ).status,
    422,
  );
  assert.equal((await call(route + "/approvals/1")).status, 404);
  assert.deepEqual(
    (await call(route + "/approvals/2")).data,
    result.data.approved,
  );
  assert.deepEqual((await call(route)).data.approved, result.data.approved);
});

test("Office identity is server-owned for the page, API, approvals and historical terms", async (t) => {
  const store = fixture(t);
  const read = await office(t, store, CEDAR);
  const { draft } = (await read(route)).data;
  const save = {
    expectedRevision: 0,
    draft: { ...draft, rule: "C", requestContact: "office" },
  };
  const approve = { expectedRevision: 1, acknowledged: true };
  assert.equal((await read(route, "PUT", save)).status, 200);
  assert.equal((await read(route + "/approve", "POST", approve)).status, 200);

  for (const [ctx, status] of [
    [MAPLE, 404],
    [{ ...CEDAR, role: "dispatcher" }, 403],
    [{ ...CEDAR, impersonatedTenantId: MAPLE.tenantId }, 403],
    [null, 403],
    [undefined, 403],
  ]) {
    const call = await office(t, store, ctx);
    for (const [path, method, body] of [
      ["/setup/cedar-air"],
      [route],
      [route, "PUT", save],
      [route + "/approve", "POST", approve],
      [route + "/approvals/2"],
    ]) {
      const result = await call(path, method, body, {
        "x-tenant-id": CEDAR.tenantId,
        "x-role": "owner",
      });
      assert.equal(result.status, status);
      assert.deepEqual(Object.keys(result.data), ["code"]);
    }
  }
  assert.equal((await read(route)).data.revision, 2);
});

test("A direct link opens the office shell without exposing the API to another site", async (t) => {
  const { origin } = await (await office(t, fixture(t), CEDAR))(route);
  async function navigate(path) {
    const req = request(origin + path, {
      headers: {
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
        "sec-fetch-site": "cross-site",
      },
    });
    const response = once(req, "response");
    req.end();
    const [res] = await response;
    res.resume();
    return res.statusCode;
  }
  assert.equal(await navigate("/setup/cedar-air"), 200);
  assert.equal(await navigate("/setup/maple-air"), 404);
  assert.equal(await navigate(route), 403);
});

test("Only loopback, same-origin JSON writes to known resources reach storage", async (t) => {
  const call = await office(t, fixture(t), CEDAR);
  const { data, origin } = await call(route);
  const save = { expectedRevision: 0, draft: data.draft };
  for (const path of [
    route + "?tenantId=maple-air",
    "/setup-store.mjs",
    "/tmp/booknow-s02/setup.sqlite",
    route + "/publish",
  ]) {
    assert.equal((await call(path)).status, 404);
  }
  assert.equal((await call(route, "POST", save)).status, 405);
  assert.equal(
    (await call(route, "PUT", save, { origin: "https://invalid.example" }))
      .status,
    403,
  );
  assert.equal(
    (await call(route, "PUT", save, { "content-type": "text/plain" })).status,
    400,
  );
  for (const invalid of [
    "{",
    "x".repeat(4097),
    { ...save, role: "owner" },
    { ...save, draft: { ...save.draft, tenantId: MAPLE.tenantId } },
  ]) {
    assert.equal((await call(route, "PUT", invalid)).status, 400);
  }
  for (const headers of [{ host: "example.invalid" }, {}]) {
    const req = request(origin + route, {
      method: "PUT",
      headers: { "content-type": "application/json", ...headers },
    });
    const response = once(req, "response");
    req.end(JSON.stringify(save));
    const [res] = await response;
    res.resume();
    assert.equal(res.statusCode, 403);
  }
  assert.deepEqual((await call(route)).data, data);
});

test("Unexpected storage failures disclose no internal details or offer", async (t) => {
  const call = await office(
    t,
    {
      read() {
        throw new Error("private storage information");
      },
    },
    CEDAR,
  );
  const { status, data } = await call(route);
  assert.equal(status, 503);
  assert.deepEqual(data, { code: "SETUP_UNAVAILABLE" });
});
