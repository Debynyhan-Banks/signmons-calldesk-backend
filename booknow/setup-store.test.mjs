import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";

const cedar = "cedar-air";
const maple = "maple-air";
const admin = { ...CEDAR, userId: "cedar-admin", role: " ADMIN " };
const invalid = { status: 400, code: "INVALID_SETUP" };
const unavailable = { status: 404, code: "NOT_FOUND" };
const stale = { status: 409, code: "STALE_REVISION" };
const incomplete = { status: 422, code: "TERMS_REQUIRED" };
const ruleA = { rule: "A", calendarOwner: "crew-1", requestContact: null };
const ruleC = { rule: "C", calendarOwner: null, requestContact: "office" };
const approval = (expectedRevision) => ({
  expectedRevision,
  acknowledged: true,
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "signmons-setup-"));
  const filename = join(dir, "setup.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return filename;
}

test("only a synthetic owner or admin in the active company can access draft and approval records", (t) => {
  const filename = fixture(t);
  const store = openSetupStore(filename);
  const draft = { ...store.read(CEDAR, cedar).draft, ...ruleA };
  store.save(CEDAR, cedar, { expectedRevision: 0, draft });
  const approved = store.approve(admin, cedar, approval(1));
  assert.deepEqual(approved, store.read(CEDAR, cedar));

  function denied(context, error) {
    assert.throws(() => store.read(context, cedar), error);
    assert.throws(() => store.readApproval(context, cedar, 2), error);
    assert.throws(
      () => store.save(context, cedar, { expectedRevision: 2, draft }),
      error,
    );
    assert.throws(() => store.approve(context, cedar, approval(2)), error);
  }
  for (const context of [
    undefined,
    null,
    {},
    { ...CEDAR, userId: " " },
    { ...CEDAR, userId: 5 },
    { ...CEDAR, role: "dispatcher" },
    { ...CEDAR, role: ["admin"] },
    { ...CEDAR, tenantId: "invalid" },
    { ...CEDAR, impersonatedTenantId: CEDAR.tenantId },
  ])
    denied(context, { status: 403, code: "FORBIDDEN" });
  denied(MAPLE, unavailable);
  denied(
    { ...CEDAR, tenantId: "33333333-3333-4333-8333-333333333333" },
    unavailable,
  );
  assert.deepEqual(store.read(CEDAR, cedar), approved);

  const db = new DatabaseSync(filename);
  db.prepare(
    "UPDATE setup_companies SET status = 'INACTIVE' WHERE tenant_id = ?",
  ).run(CEDAR.tenantId);
  db.close();
  denied(CEDAR, unavailable);
  store.close();
  const reopened = openSetupStore(filename);
  assert.throws(() => reopened.read(CEDAR, cedar), unavailable);
  assert.equal(reopened.read(MAPLE, maple).revision, 0);
  reopened.close();
});

test("two companies with the same revision numbers resume only their own terms", (t) => {
  const store = openSetupStore(fixture(t));
  t.after(() => store.close());
  const a = store.read(CEDAR, cedar);
  const b = store.read(MAPLE, maple);
  assert.notEqual(a.draft.businessName, b.draft.businessName);
  const cedarDraft = { ...a.draft, ...ruleA };
  const mapleDraft = { ...b.draft, ...ruleC };
  store.save(CEDAR, cedar, { expectedRevision: 0, draft: cedarDraft });
  store.approve(CEDAR, cedar, approval(1));
  assert.deepEqual(store.read(MAPLE, maple), b);
  assert.throws(() => store.readApproval(MAPLE, maple, 2), unavailable);
  store.save(MAPLE, maple, { expectedRevision: 0, draft: mapleDraft });
  store.approve(MAPLE, maple, approval(1));
  for (const [actor, company, draft] of [
    [CEDAR, cedar, cedarDraft],
    [MAPLE, maple, mapleDraft],
  ]) {
    assert.deepEqual(store.read(actor, company), {
      company,
      revision: 2,
      draft,
      approved: { revision: 2, terms: draft },
    });
    assert.deepEqual(store.readApproval(actor, company, 2), {
      revision: 2,
      terms: draft,
    });
    assert.throws(() => store.readApproval(actor, company, 1), unavailable);
  }
});

test("stale writes on two independent connections cannot replace an approval or approve a newer edit", (t) => {
  const filename = fixture(t);
  const writer = openSetupStore(filename);
  const other = openSetupStore(filename);
  t.after(() => {
    writer.close();
    other.close();
  });
  const draft = { ...other.read(admin, cedar).draft, ...ruleA };
  const saved = writer.save(CEDAR, cedar, { expectedRevision: 0, draft });
  assert.deepEqual(other.read(admin, cedar), saved);
  const result = writer.approve(CEDAR, cedar, approval(1));
  const edit = { ...draft, feeCents: 15000 };
  assert.throws(
    () => other.save(admin, cedar, { expectedRevision: 1, draft: edit }),
    stale,
  );
  assert.throws(() => other.approve(admin, cedar, approval(1)), stale);
  assert.throws(() => other.approve(admin, cedar, approval(2)), {
    status: 409,
    code: "ALREADY_APPROVED",
  });
  assert.deepEqual(other.read(admin, cedar), result);
  const newer = other.save(admin, cedar, { expectedRevision: 2, draft: edit });
  assert.throws(() => writer.approve(CEDAR, cedar, approval(2)), stale);
  assert.deepEqual(writer.read(CEDAR, cedar), newer);
  assert.deepEqual(newer.approved, result.approved);
});

test("an existing synthetic visit pinned to the original approved revision retains those terms after edits, reapproval and restart", (t) => {
  const filename = fixture(t);
  const store = openSetupStore(filename);
  const original = { ...store.read(CEDAR, cedar).draft, ...ruleA };
  store.save(CEDAR, cedar, { expectedRevision: 0, draft: original });
  const first = store.approve(CEDAR, cedar, approval(1));
  // This is only a fixture reference. No jobs or appointments are created.
  const visit = {
    company: first.company,
    offerRevision: first.approved.revision,
  };
  first.approved.terms.feeCents = 1;
  const replacement = {
    ...ruleC,
    businessName: "  Cedar Services  ",
    color: "#abcdef",
    zip: "02110",
    timeZone: "America/Denver",
    durationMinutes: 45,
    feeCents: 18950,
    exclusions: "  Parts excluded.  ",
  };
  const saved = store.save(CEDAR, cedar, {
    expectedRevision: 2,
    draft: replacement,
  });
  const updated = {
    ...replacement,
    businessName: "Cedar Services",
    exclusions: "Parts excluded.",
  };
  assert.deepEqual(saved.draft, updated);
  assert.deepEqual(saved.approved, { revision: 2, terms: original });
  store.close();

  const next = openSetupStore(filename);
  assert.deepEqual(next.read(admin, cedar), saved);
  next.approve(admin, cedar, approval(3));
  next.close();

  const reopened = openSetupStore(filename);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.read(CEDAR, cedar).approved, {
    revision: 4,
    terms: updated,
  });
  assert.deepEqual(
    reopened.readApproval(CEDAR, visit.company, visit.offerRevision),
    { revision: 2, terms: original },
  );
  assert.throws(() => reopened.readApproval(CEDAR, cedar, 3), unavailable);
});

test("an unset rule, missing calendar or missing contact can be resumed but never approved", (t) => {
  const store = openSetupStore(fixture(t));
  t.after(() => store.close());
  const initial = store.read(CEDAR, cedar);
  assert.equal(initial.draft.rule, null);
  assert.throws(() => store.approve(CEDAR, cedar, approval(0)), incomplete);
  let revision = 0;
  for (const rule of [null, "A", "C"]) {
    const draft = { ...initial.draft, rule };
    const saved = store.save(CEDAR, cedar, {
      expectedRevision: revision,
      draft,
    });
    revision++;
    assert.deepEqual(saved, {
      company: cedar,
      revision,
      draft,
      approved: null,
    });
    assert.throws(
      () => store.approve(CEDAR, cedar, approval(revision)),
      incomplete,
    );
    assert.deepEqual(store.read(CEDAR, cedar), saved);
  }
});

test("only exact plain company, fee, duration and rule fields can be saved, and approval cannot smuggle changed terms", (t) => {
  const store = openSetupStore(fixture(t));
  t.after(() => store.close());
  const original = store.read(CEDAR, cedar);
  const { draft } = original;
  const valid = { expectedRevision: 0, draft };
  for (const input of [
    null,
    [],
    {},
    { draft },
    { ...valid, expectedRevision: "0" },
    { ...valid, expectedRevision: -1 },
    { ...valid, company: maple },
    { ...valid, role: "owner" },
    { ...valid, draft: null },
    { ...valid, draft: [] },
    { ...valid, draft: {} },
  ])
    assert.throws(() => store.save(CEDAR, cedar, input), invalid);
  for (const fields of [
    { businessName: " " },
    { businessName: "x".repeat(61) },
    { businessName: "x\ny" },
    { color: "red" },
    { color: ["#aaaaaa"] },
    { zip: "4411" },
    { zip: 44113 },
    { timeZone: "UTC" },
    { feeCents: -1 },
    { feeCents: 1.5 },
    { feeCents: 1000000 },
    { durationMinutes: 0 },
    { durationMinutes: 17 },
    { durationMinutes: 495 },
    { exclusions: "x".repeat(161) },
    { exclusions: "" },
    { rule: "B" },
    { calendarOwner: "crew-1" },
    { requestContact: "office" },
    { ...ruleA, calendarOwner: "maple" },
    { ...ruleC, requestContact: "owner" },
    { ...ruleA, requestContact: "office" },
    { ...ruleC, calendarOwner: "crew-1" },
    { published: true },
    { customer: "example" },
    { appointment: "example" },
  ])
    assert.throws(
      () =>
        store.save(CEDAR, cedar, {
          expectedRevision: 0,
          draft: { ...draft, ...fields },
        }),
      invalid,
    );
  assert.deepEqual(store.read(CEDAR, cedar), original);
  const saved = store.save(CEDAR, cedar, {
    expectedRevision: 0,
    draft: { ...draft, ...ruleA },
  });
  for (const body of [
    { expectedRevision: 1 },
    { expectedRevision: 1, acknowledged: false },
    { ...approval(1), draft },
    { ...approval(1), tenantId: MAPLE.tenantId },
  ])
    assert.throws(() => store.approve(CEDAR, cedar, body), invalid);
  assert.deepEqual(store.read(CEDAR, cedar), saved);
});
