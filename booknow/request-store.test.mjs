import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { openRequestStore } from "./request-store.mjs";

const rule = { service: "tuneup", rule: "C" };
const invalid = { code: "INVALID_REQUEST" };
const makeRequest = () => ({
  intent: randomUUID(),
  service: "tuneup",
  zip: "44113",
  source: "google",
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "signmons-booknow-"));
  const filename = join(dir, "requests.sqlite");
  const stores = [];
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function open() {
    const store = openRequestStore(filename);
    stores.push(store);
    return store;
  }
  return { filename, open };
}

async function submitInNewProcess(filename, request) {
  const moduleURL = new URL("./request-store.mjs", import.meta.url);
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { openRequestStore } from ${JSON.stringify(moduleURL.href)};
    const store = openRequestStore(process.argv[1]);
    const office = store.forMerchant("cedar-air");
    office.saveRule(JSON.parse(process.argv[2]));
    console.log(JSON.stringify(office.submit(JSON.parse(process.argv[3]))));
    store.close();`,
      filename,
      JSON.stringify(rule),
      JSON.stringify(request),
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  return JSON.parse(stdout);
}

test("two processes submitting the same intent persist one unscheduled request across restart", async (t) => {
  const { filename, open } = fixture(t);
  const request = makeRequest();
  const [first, second] = await Promise.all([
    submitInNewProcess(filename, request),
    submitInNewProcess(filename, request),
  ]);
  assert.deepEqual(first, second);
  assert.match(first.reference, /^RQ-[0-9A-F]{32}$/);
  assert.deepEqual(first, {
    reference: first.reference,
    service: "tuneup",
    zip: "44113",
    source: "google",
    status: "requested",
  });
  const office = open().forMerchant("cedar-air");
  assert.deepEqual(office.getRule(), rule);
  assert.deepEqual(office.find(request.intent), first);
  assert.deepEqual(office.submit(request), first);
  assert.deepEqual(office.list(), [first]);
});

test("the same intent and service belong to independent companies", (t) => {
  const store = fixture(t).open();
  const a = store.forMerchant("cedar-air");
  const b = store.forMerchant("maple-air");
  const request = makeRequest();
  assert.equal(a.getRule(), null);
  assert.throws(() => a.submit(request), { code: "RULE_REQUIRED" });
  assert.deepEqual(a.saveRule(rule), rule);
  const first = a.submit(request);
  assert.equal(b.getRule(), null);
  assert.equal(b.find(request.intent), null);
  assert.deepEqual(b.list(), []);
  assert.throws(() => b.submit(request), { code: "RULE_REQUIRED" });
  assert.throws(() => b.saveRule({ ...rule, merchant: "cedar-air" }), invalid);
  assert.deepEqual(b.saveRule(rule), rule);
  assert.throws(
    () => b.submit({ ...request, reference: first.reference }),
    invalid,
  );
  assert.throws(() => b.submit({ ...request, merchant: "cedar-air" }), invalid);
  const second = b.submit({ ...request, source: "website" });
  assert.notEqual(first.reference, second.reference);
  assert.equal(second.source, "website");
  assert.deepEqual(b.list(), [second]);
  assert.deepEqual(a.list(), [first]);
  assert.deepEqual(a.find(request.intent), first);
  assert.deepEqual(a.getRule(), rule);
});

test("a second connection sees committed requests and cannot revise a prior intent", (t) => {
  const { open } = fixture(t);
  const writer = open().forMerchant("cedar-air");
  const other = open().forMerchant("cedar-air");
  const request = makeRequest();
  writer.saveRule(rule);
  const first = writer.submit(request);
  assert.deepEqual(other.saveRule(rule), rule);
  assert.deepEqual(other.submit(request), first);
  assert.throws(() => other.submit({ ...request, source: "direct" }), {
    code: "INTENT_CONFLICT",
  });
  assert.deepEqual(writer.find(request.intent), first);
  const next = other.submit({ ...makeRequest(), source: "direct" });
  assert.notEqual(next.reference, first.reference);
  assert.deepEqual(writer.submit(request), first);
  assert.deepEqual(other.list(), [next, first]);
  assert.deepEqual(writer.list(), [next, first]);
});

test("only the fixed rule and synthetic fields are accepted, without appointment data", (t) => {
  const store = fixture(t).open();
  for (const id of [undefined, "", "unknown", ["cedar-air"]]) {
    assert.throws(() => store.forMerchant(id), invalid);
  }
  const office = store.forMerchant("cedar-air");
  for (const input of [
    null,
    [],
    {},
    { service: "tuneup" },
    { ...rule, rule: "A" },
    { ...rule, service: "other" },
  ]) {
    assert.throws(() => office.saveRule(input), invalid);
  }
  assert.equal(office.getRule(), null);
  office.saveRule(rule);
  const request = makeRequest();
  for (const change of [
    { intent: "unknown" },
    { intent: undefined },
    { service: "air" },
    { zip: "44107" },
    { zip: 44113 },
    { source: "invalid" },
    { slot: "fictional" },
    { status: "confirmed" },
    { phone: "fictional" },
    { name: "fictional" },
    { price: "129" },
    { rule: "C" },
  ]) {
    assert.throws(() => office.submit({ ...request, ...change }), invalid);
  }
  assert.throws(() => office.find({ intent: request.intent }), invalid);
  assert.equal(office.find(request.intent), null);
  assert.deepEqual(office.list(), []);
});
