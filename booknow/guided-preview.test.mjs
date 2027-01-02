import assert from "node:assert/strict";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { guidedPreview } from "./guided-preview.mjs";
import { sharedDay } from "./day-store.mjs";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";

const page = "/guided-demo/cedar-air";
const api = "/api" + page;
const approve = api + "/approve",
  home = api + "/homeowner",
  office = api + "/office";
const draft = {
  businessName: "Lakeview Air",
  color: "#113355",
  serviceName: "Furnace visit",
  serviceDescription: "Inspection and findings",
  exclusions: "No parts",
  fee: "0",
  rule: "A",
  calendarOwner: "crew-1",
};
const accept = { expectedRevision: 1, acknowledged: true };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "guided-http-"));
  const setup = join(dir, "setup.sqlite"),
    file = join(dir, "visit.sqlite.a");
  const servers = new Set();
  async function stop() {
    for (const server of servers) {
      const closed = once(server, "close");
      server.close();
      await closed;
    }
    servers.clear();
  }
  t.after(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });
  async function open(context) {
    const server = guidedPreview(dir, context).listen(0, "127.0.0.1");
    servers.add(server);
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    return async (
      path,
      body,
      status = 200,
      method = body ? (path === api ? "PUT" : "POST") : "GET",
      headers = {},
    ) => {
      const response = await fetch(origin + path, {
        method,
        headers: { origin, "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, status, method + " " + path);
      assert.equal(response.headers.get("cache-control"), "no-store");
      return response.json();
    };
  }
  async function ready(context) {
    const http = await open(context);
    await http(api, { expectedRevision: 0, draft });
    await http(approve, accept);
    const { version } = await http(home);
    const verified = await http(home, {
      version,
      action: "verify",
      code: "246810",
    });
    return {
      http,
      confirm: {
        version: verified.version,
        action: "confirm",
        accepted: true,
        revision: 2,
      },
    };
  }
  function change(filename, sql) {
    const db = new DatabaseSync(filename);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  }
  return { dir, setup, file, stop, open, ready, change };
}

test("private setup allows only its own routes, origin, draft and approval", async (t) => {
  const f = fixture(t);
  const http = await f.open();
  for (const path of [
    "/setup/cedar-air",
    "/api/setup/cedar-air",
    api + "/publish",
    "/guided-demo/maple-air",
    api + "?publish=1",
    "/api/journey-demo/cedar-air/a/homeowner",
  ])
    await http(path, undefined, 404);
  await http(api, { expectedRevision: 0, draft }, 403, "PUT", {
    origin: "https://example.invalid",
  });
  await http(api, { expectedRevision: 0, draft }, 400, "PUT", {
    "content-type": "text/plain",
  });
  await http(api, { expectedRevision: 0, draft }, 405, "POST");
  await http(office, {}, 405);
  const blank = await http(api);
  assert.equal(blank.step, 1);
  assert.ok(Object.values(blank.draft).every((v) => v === ""));
  await http(approve, { ...accept, expectedRevision: 0 }, 422);
  const save = await http(api, { expectedRevision: 0, draft });
  assert.equal(save.approved, false);
  await http(approve, { ...accept, expectedRevision: 0 }, 409);
  await http(approve, { ...accept, acknowledged: false }, 400);
  for (const path of [home, office])
    assert.equal((await http(path, undefined, 409)).code, "SETUP_REQUIRED");
  assert.equal(existsSync(f.file), false);
  assert.equal((await http(approve, accept)).approved, true);
  await http(api, { expectedRevision: 2, draft }, 409);
  const { version } = await http(home);
  await http(home, { action: "cancel", version }, 400);
  await http(home, { action: "verify", code: "111111", version }, 409);
  await http(office, undefined, 409);
  assert.equal((await http(home)).state, "READY");
});

test("two listeners confirm the same free visit once and recover the same receipt after restart", async (t) => {
  const f = fixture(t);
  const { http, confirm } = await f.ready();
  const second = await f.open();
  await second(home, { ...confirm, accepted: false }, 400);
  await second(home, { ...confirm, revision: 1 }, 409);
  const [a, b] = await Promise.all([
    http(home, confirm),
    second(home, confirm),
  ]);
  assert.deepEqual(a, b);
  assert.equal(a.visit.feeCents, 0);
  assert.equal(a.state, "BOOKED");
  assert.equal(Object.hasOwn(a, "records"), false);
  await f.stop();
  const again = await f.open();
  assert.deepEqual(await again(home, confirm), a);
  const result = await again(office);
  assert.equal(result.matched, true);
  for (const row of Object.values(result.records))
    assert.equal(row.reference, a.reference);
  f.change(f.file, "UPDATE jobs SET feeCents=1");
  for (const path of [home, office]) await again(path, undefined, 503);
});

test("role, company, status and the earlier approved draft are checked even for cached visits", async (t) => {
  const f = fixture(t);
  const actor = { ...CEDAR };
  const { http, confirm } = await f.ready(actor);
  actor.role = "viewer";
  for (const path of [page, "/guided.js", api, home, office])
    await http(path, undefined, 403);
  await http(home, confirm, 403);
  Object.assign(actor, MAPLE);
  await http(home, confirm, 404);
  Object.assign(actor, CEDAR);
  f.change(
    f.setup,
    "UPDATE setup_companies SET status='INACTIVE' WHERE slug='cedar-air'",
  );
  await http(home, confirm, 404);
  f.change(
    f.setup,
    "UPDATE setup_companies SET status='ACTIVE' WHERE slug='cedar-air'",
  );
  assert.equal((await http(home)).state, "VERIFIED");
  f.change(f.setup, "UPDATE guided_revisions SET draft='{}' WHERE revision=1");
  await http(home, confirm, 503);
  await http(api, undefined, 503);
});

test("an interrupted setup or a missing or replaced visit cannot initialize another booking", async (t) => {
  const f = fixture(t);
  const { http, confirm } = await f.ready();
  await http(home, confirm);
  renameSync(f.file, f.file + ".saved");
  await http(home, undefined, 503);
  await f.stop();
  const again = await f.open();
  await again(home, undefined, 503);
  assert.equal(existsSync(f.file), false);
  copyFileSync(f.file + ".saved", f.file);
  await again(office, undefined, 503);
  await f.stop();
  renameSync(f.setup, f.setup + ".saved");
  assert.throws(() => guidedPreview(f.dir), { code: "SETUP_UNAVAILABLE" });
  assert.equal(existsSync(f.setup), false);
});

test("an office pause blocks confirmation and resuming requires fresh agreement", async (t) => {
  const f = fixture(t);
  const { http, confirm } = await f.ready();
  const store = openSetupStore(f.setup);
  try {
    const day = sharedDay(store, CEDAR);
    const pause = (action) =>
      day.act("office", { action, version: day.read("office").version });
    pause("pause");
    assert.equal((await http(home, confirm, 409)).code, "PAUSED");
    await http(office, undefined, 409);
    pause("resume");
    assert.equal((await http(home, confirm, 409)).code, "STALE");
    const review = await http(home);
    assert.equal(review.state, "VERIFIED");
    assert.notEqual(review.version, confirm.version);
    assert.equal(
      (await http(home, { ...confirm, version: review.version })).state,
      "BOOKED",
    );
  } finally {
    store.close();
  }
});

test("a different example cannot be opened as a blank guided trial", (t) => {
  const f = fixture(t);
  openSetupStore(f.setup).close();
  assert.throws(() => guidedPreview(f.dir), { code: "SETUP_UNAVAILABLE" });
  assert.equal(existsSync(f.file), false);
});
