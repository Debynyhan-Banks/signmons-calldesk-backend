import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { guidedStore } from "./guided-store.mjs";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";

const completed = {
  businessName: "  Lake & Pine HVAC ",
  color: "#a115d2",
  serviceName: "Furnace diagnostic",
  serviceDescription: "We check the system and explain the findings.",
  exclusions: "Parts and repairs are separate.",
  fee: "119.50",
  rule: "A",
  calendarOwner: "crew-1",
};
const save = (expectedRevision, draft = completed) => ({
  expectedRevision,
  draft,
});
const approve = (expectedRevision) => ({
  expectedRevision,
  acknowledged: true,
});
const invalid = { status: 400, code: "INVALID_SETUP" };
const stale = { status: 409, code: "STALE_REVISION" };
const frozen = { status: 409, code: "ALREADY_APPROVED" };
const incomplete = { status: 422, code: "TERMS_REQUIRED" };
const unavailable = { status: 503, code: "SETUP_UNAVAILABLE" };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-guided-"));
  const file = join(dir, "setup.sqlite");
  const stores = new Set();
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function open(context = CEDAR, fresh = false) {
    const store = openSetupStore(file);
    stores.add(store);
    const setup = guidedStore(store, context, { fresh });
    const primary = () => store.read(CEDAR, "cedar-air");
    const checked = () => store.withOfficeLock(setup.checkLocked);
    const alter = (sql) => store.withOfficeLock((db) => db.exec(sql));
    const close = () => {
      stores.delete(store);
      store.close();
    };
    return { store, setup, primary, checked, alter, close };
  }
  return { ...open(CEDAR, true), open };
}

test("a blank office resumes every field at the first unfinished step without creating a service approval", (t) => {
  const initial = fixture(t);
  const { draft } = initial.setup.read();
  assert.deepEqual(Object.keys(draft).sort(), Object.keys(completed).sort());
  assert(Object.values(draft).every((s) => s === ""));
  assert.deepEqual(initial.setup.read(), {
    revision: 0,
    step: 1,
    approved: false,
    draft,
  });
  assert.throws(initial.checked, { status: 409, code: "SETUP_REQUIRED" });
  initial.close();
  let revision = 0;
  for (const [patch, step] of [
    [{ businessName: "   " }, 1],
    [{ fee: "119." }, 2],
    [{ rule: "" }, 2],
    [{ calendarOwner: "" }, 3],
    [{}, 4],
  ]) {
    const { setup, primary, close } = initial.open();
    const input = { ...completed, ...patch };
    const saved = setup.save(save(revision, input));
    assert.deepEqual(saved, {
      revision: ++revision,
      step,
      draft: input,
      approved: false,
    });
    if (step !== 4)
      assert.throws(() => setup.approve(approve(revision)), incomplete);
    assert.equal(primary().approved, null);
    assert.equal(primary().revision, 0);
    close();
    const resumed = initial.open();
    assert.deepEqual(resumed.setup.read(), saved);
    resumed.close();
  }
});

test("only the current saved draft can become the immutable primary offer", (t) => {
  const first = fixture(t);
  const admin = { ...CEDAR, role: "admin", userId: "cedar-admin" };
  const second = first.open(admin);
  first.setup.save(save(0, { ...completed, fee: "200" }));
  assert.throws(() => second.setup.save(save(0)), stale);
  second.setup.save(save(1));
  assert.throws(() => first.setup.approve(approve(1)), stale);
  const result = second.setup.approve(approve(2));
  assert.deepEqual(result, {
    revision: 3,
    step: 4,
    approved: true,
    draft: completed,
  });
  assert.deepEqual(first.checked(), result);
  assert.throws(() => first.setup.save(save(3)), frozen);
  assert.throws(() => first.setup.approve(approve(3)), frozen);
  assert.throws(() => second.setup.approve(approve(2)), stale);
  first.close();
  second.close();

  const { checked, primary, store } = first.open();
  assert.deepEqual(checked(), result);
  const { fee, ...fields } = completed;
  const expected = {
    ...fields,
    businessName: fields.businessName.trim(),
    feeCents: 11950,
    zip: "44113",
    timeZone: "America/New_York",
    requestContact: null,
    durationMinutes: 60,
    tradeId: "hvac",
    templateId: "diagnostic-v1",
    visitType: "service",
    questionIds: [],
  };
  assert.equal(fee, "119.50");
  assert.deepEqual(primary().approved, { revision: 2, terms: expected });
  assert.deepEqual(
    store.readApproval(CEDAR, "cedar-air", 2),
    primary().approved,
  );
  assert.equal(store.read(MAPLE, "maple-air").approved, null);
  const history = store.withOfficeLock((db) =>
    db
      .prepare(
        "SELECT draft,actor_id FROM guided_revisions WHERE revision>0 ORDER BY revision",
      )
      .all(),
  );
  assert.deepEqual(
    history.map((r) => [JSON.parse(r.draft).fee, r.actor_id]),
    [
      ["200", CEDAR.userId],
      ["119.50", admin.userId],
      ["119.50", admin.userId],
    ],
  );
});

test("every access rechecks the active owner or admin, including on the locked journey path", (t) => {
  const { open, setup, alter } = fixture(t);
  const context = { ...CEDAR };
  const other = open(context);
  setup.save(save(0));
  function denied(status) {
    for (const call of [
      other.setup.read,
      other.checked,
      () => other.setup.approve(approve(1)),
      () => other.setup.save(save(1)),
    ])
      assert.throws(call, { status });
  }
  context.role = "viewer";
  denied(403);
  Object.assign(context, MAPLE);
  denied(404);
  Object.assign(context, CEDAR);
  setup.approve(approve(1));
  assert.equal(other.checked().approved, true);
  alter("UPDATE setup_companies SET status='INACTIVE' WHERE slug='cedar-air'");
  denied(404);
});

test("a draft cannot supply a step, tenant, approval, publishing option or unsupported terms", (t) => {
  const { setup } = fixture(t);
  for (const patch of [
    { step: 4 },
    { tenantId: MAPLE.tenantId },
    { published: true },
    { approved: true },
    { zip: "44113" },
    { rule: "B" },
    { calendarOwner: "crew-2" },
    { color: "#fff" },
    { serviceName: "line\nbreak" },
    { serviceDescription: "s".repeat(241) },
    { fee: 0 },
    { fee: "1".repeat(17) },
    { businessName: null },
    { exclusions: undefined },
  ]) {
    assert.throws(
      () => setup.save(save(0, { ...completed, ...patch })),
      invalid,
    );
  }
  for (const body of [
    null,
    {},
    save(-1),
    save("0"),
    { ...save(0), publish: true },
  ])
    assert.throws(() => setup.save(body), invalid);
  setup.save(save(0));
  for (const body of [
    null,
    {},
    save(1),
    { ...approve(1), acknowledged: 1 },
    { ...approve(1), fee: "10" },
    { ...approve(1), publish: true },
  ])
    assert.throws(() => setup.approve(body), invalid);
  assert.equal(setup.read().revision, 1);
  assert.equal(setup.read().approved, false);
});

test("partial fees are resumable, approval preserves exact cents and applies the default color", (t) => {
  for (const [fee, cents] of [
    ["0", 0],
    ["12.3", 1230],
    ["1.01", 101],
    ["9999.99", 999999],
  ]) {
    const { setup, primary } = fixture(t);
    let revision = 0;
    for (const part of ["", "$1", "1.", "-1", "1.222", "1e3", "10000"]) {
      assert.equal(
        setup.save(save(revision++, { ...completed, fee: part })).step,
        2,
      );
      assert.throws(() => setup.approve(approve(revision)), incomplete);
    }
    setup.save(save(revision++, { ...completed, fee, color: "" }));
    setup.approve(approve(revision));
    assert.equal(primary().approved.terms.color, "#176650");
    assert.equal(primary().approved.terms.feeCents, cents);
  }
});

test("a failed write or readback rolls back both histories and leaves the original draft available", (t) => {
  const { setup, primary, alter } = fixture(t);
  const draft = setup.save(save(0));
  for (const fault of [
    "BEFORE INSERT ON setup_revisions WHEN NEW.approved=0 BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE INSERT ON setup_revisions WHEN NEW.approved=1 BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE UPDATE ON guided_head BEGIN SELECT RAISE(IGNORE); END",
    "AFTER UPDATE ON guided_head BEGIN UPDATE setup_revisions SET terms=json_set(terms,'$.feeCents',1) WHERE approved=1; END",
  ]) {
    alter("CREATE TRIGGER interrupt " + fault);
    assert.throws(() => setup.approve(approve(1)), unavailable);
    assert.equal(primary().revision, 0);
    assert.deepEqual(setup.read(), draft);
    alter("DROP TRIGGER interrupt");
  }
  assert.equal(setup.approve(approve(1)).approved, true);
});

test("lost or divergent saved state never silently restores an earlier draft or permits trial access", (t) => {
  for (const damage of [
    "DELETE FROM guided_head",
    "UPDATE guided_head SET revision=0",
    "UPDATE guided_revisions SET draft='{}' WHERE revision=1",
  ]) {
    const { setup, open, alter, close } = fixture(t);
    setup.save(save(0));
    alter(damage);
    close();
    const retry = open();
    assert.throws(retry.setup.read, unavailable);
    assert.throws(() => retry.setup.save(save(0)), unavailable);
    assert.throws(retry.checked, unavailable);
  }
  for (const damage of [
    "UPDATE guided_revisions SET draft=json_set(draft,'$.fee','83') WHERE approved=1",
    "DELETE FROM setup_revisions WHERE revision=1",
    "DELETE FROM guided_revisions WHERE revision=1",
  ]) {
    const { setup, checked, alter } = fixture(t);
    setup.save(save(0));
    setup.approve(approve(1));
    alter(damage);
    assert.throws(checked, unavailable);
  }
});
