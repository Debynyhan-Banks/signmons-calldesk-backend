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
const diagnostic = { tradeId: "hvac", templateId: "diagnostic-v1" };
const pest = { tradeId: "pest-control", templateId: "pest-inspection-v1" };
const tree = { tradeId: "tree-service", templateId: "tree-assessment-v1" };
const standard = { visitType: "service", questionIds: [] };
const treeQuestions = ["tree-count-v1", "tree-location-v1"];
const primary = "primary";
const second = "e1c7a329-5a28-45f6-9e7c-88741b3597a2";
const third = "aabf3215-2367-4dfb-b94a-95f520bdfd2a";
const diagnosticText = {
  serviceName: "Heating & cooling diagnostic",
  serviceDescription:
    "A technician checks one system and explains the findings.",
};
const approval = (
  expectedRevision,
  template = diagnostic,
  serviceId = primary,
) => ({
  serviceId,
  expectedRevision,
  acknowledged: true,
  ...template,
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
  store.save(CEDAR, cedar, { serviceId: primary, expectedRevision: 0, draft });
  const approved = store.approve(admin, cedar, approval(1));
  assert.deepEqual(approved, store.read(CEDAR, cedar));

  function denied(context, error) {
    assert.throws(() => store.list(context, cedar), error);
    assert.throws(() => store.read(context, cedar), error);
    assert.throws(() => store.readApproval(context, cedar, 2), error);
    assert.throws(
      () =>
        store.save(context, cedar, {
          serviceId: primary,
          expectedRevision: 2,
          draft,
        }),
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
  store.save(CEDAR, cedar, {
    serviceId: primary,
    expectedRevision: 0,
    draft: cedarDraft,
  });
  store.approve(CEDAR, cedar, approval(1));
  assert.deepEqual(store.read(MAPLE, maple), b);
  assert.throws(() => store.readApproval(MAPLE, maple, 2), unavailable);
  store.save(MAPLE, maple, {
    serviceId: primary,
    expectedRevision: 0,
    draft: mapleDraft,
  });
  store.approve(MAPLE, maple, approval(1));
  for (const [actor, company, draft] of [
    [CEDAR, cedar, cedarDraft],
    [MAPLE, maple, mapleDraft],
  ]) {
    assert.deepEqual(store.read(actor, company), {
      company,
      serviceId: primary,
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
  const saved = writer.save(CEDAR, cedar, {
    serviceId: primary,
    expectedRevision: 0,
    draft,
  });
  assert.deepEqual(other.read(admin, cedar), saved);
  const result = writer.approve(CEDAR, cedar, approval(1));
  const edit = { ...draft, feeCents: 15000 };
  assert.throws(
    () =>
      other.save(admin, cedar, {
        serviceId: primary,
        expectedRevision: 1,
        draft: edit,
      }),
    stale,
  );
  assert.throws(() => other.approve(admin, cedar, approval(1)), stale);
  assert.throws(() => other.approve(admin, cedar, approval(2)), {
    status: 409,
    code: "ALREADY_APPROVED",
  });
  assert.deepEqual(other.read(admin, cedar), result);
  const newer = other.save(admin, cedar, {
    serviceId: primary,
    expectedRevision: 2,
    draft: edit,
  });
  assert.throws(() => writer.approve(CEDAR, cedar, approval(2)), stale);
  assert.deepEqual(writer.read(CEDAR, cedar), newer);
  assert.deepEqual(newer.approved, result.approved);
});

test("an existing synthetic visit pinned to the original approved revision retains those terms after edits, reapproval and restart", (t) => {
  const filename = fixture(t);
  const store = openSetupStore(filename);
  const original = { ...store.read(CEDAR, cedar).draft, ...ruleA };
  store.save(CEDAR, cedar, {
    serviceId: primary,
    expectedRevision: 0,
    draft: original,
  });
  const first = store.approve(CEDAR, cedar, approval(1));
  // This is only a fixture reference. No jobs or appointments are created.
  const visit = {
    company: first.company,
    offerRevision: first.approved.revision,
  };
  first.approved.terms.feeCents = 1;
  const replacement = {
    ...diagnostic,
    ...diagnosticText,
    ...standard,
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
    serviceId: primary,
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
      serviceId: primary,
      expectedRevision: revision,
      draft,
    });
    revision++;
    assert.deepEqual(saved, {
      company: cedar,
      serviceId: primary,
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
  const valid = { serviceId: primary, expectedRevision: 0, draft };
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
    { serviceName: "  " },
    { serviceName: "x".repeat(81) },
    { serviceName: "a\rb" },
    { serviceDescription: null },
    { serviceDescription: "x".repeat(241) },
    { serviceDescription: " " },
    { serviceDescription: "bad\u0000name" },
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
          serviceId: primary,
          expectedRevision: 0,
          draft: { ...draft, ...fields },
        }),
      invalid,
    );
  assert.deepEqual(store.read(CEDAR, cedar), original);
  const saved = store.save(CEDAR, cedar, {
    serviceId: primary,
    expectedRevision: 0,
    draft: { ...draft, ...ruleA },
  });
  for (const body of [
    { expectedRevision: 1 },
    { expectedRevision: 1, acknowledged: true },
    { ...approval(1), acknowledged: false },
    { ...approval(1), draft },
    { ...approval(1), serviceName: "Other" },
    { ...approval(1), tenantId: MAPLE.tenantId },
  ])
    assert.throws(() => store.approve(CEDAR, cedar, body), invalid);
  assert.deepEqual(store.read(CEDAR, cedar), saved);
});

test("a trade switch requires fresh approval of the saved pair and preserves each company's history", (t) => {
  const filename = fixture(t);
  const store = openSetupStore(filename);
  const a = { ...store.read(CEDAR, cedar).draft, ...pest, ...ruleA };
  const b = { ...store.read(MAPLE, maple).draft, ...tree, ...ruleC };
  store.save(CEDAR, cedar, {
    serviceId: primary,
    expectedRevision: 0,
    draft: a,
  });
  store.save(MAPLE, maple, {
    serviceId: primary,
    expectedRevision: 0,
    draft: b,
  });
  assert.throws(() => store.approve(admin, cedar, approval(1, tree)), stale);
  const termite = { ...pest, templateId: "termite-inspection-v1" };
  assert.throws(() => store.approve(admin, cedar, approval(1, termite)), stale);
  const first = store.approve(CEDAR, cedar, approval(1, pest));
  const other = store.approve(MAPLE, maple, approval(1, tree));
  assert.deepEqual(first.approved.terms, a);
  assert.deepEqual(other.approved.terms, b);

  const changed = { ...a, ...tree, ...ruleC, feeCents: 6500 };
  const saved = store.save(admin, cedar, {
    serviceId: primary,
    expectedRevision: 2,
    draft: changed,
  });
  assert.deepEqual(saved.approved, first.approved);
  assert.throws(() => store.approve(admin, cedar, approval(1, pest)), stale);
  assert.throws(() => store.approve(admin, cedar, approval(3, pest)), stale);
  assert.throws(
    () =>
      store.approve(admin, cedar, {
        ...approval(3, tree),
        acknowledged: false,
      }),
    invalid,
  );
  assert.deepEqual(store.read(CEDAR, cedar), saved);
  store.approve(admin, cedar, approval(3, tree));
  store.close();

  const reopened = openSetupStore(filename);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.read(CEDAR, cedar).approved, {
    revision: 4,
    terms: changed,
  });
  assert.deepEqual(reopened.readApproval(CEDAR, cedar, 2), first.approved);
  assert.deepEqual(reopened.read(MAPLE, maple), other);
  assert.throws(() => reopened.readApproval(MAPLE, cedar, 2), unavailable);
});

test("both writes reject missing, malformed, unknown or mismatched trade and template identifiers", (t) => {
  const store = openSetupStore(fixture(t));
  t.after(() => store.close());
  const draft = { ...store.read(CEDAR, cedar).draft, ...ruleA };
  const saved = store.save(CEDAR, cedar, {
    serviceId: primary,
    expectedRevision: 0,
    draft,
  });
  const fields = { ...draft };
  delete fields.tradeId;
  delete fields.templateId;
  for (const pair of [
    {},
    { tradeId: diagnostic.tradeId },
    { templateId: diagnostic.templateId },
    { ...pest, templateId: tree.templateId },
    { ...diagnostic, tradeId: " HVAC " },
    { ...diagnostic, templateId: "unknown" },
    { ...diagnostic, tradeId: "unknown" },
    { ...diagnostic, tradeId: ["hvac"] },
    { ...diagnostic, templateId: ["diagnostic-v1"] },
    { ...diagnostic, templateId: null },
    { ...diagnostic, serviceLabel: "Other" },
  ]) {
    assert.throws(
      () =>
        store.save(CEDAR, cedar, {
          serviceId: primary,
          expectedRevision: 1,
          draft: { ...fields, ...pair },
        }),
      invalid,
    );
    assert.throws(
      () => store.approve(CEDAR, cedar, approval(1, pair)),
      invalid,
    );
  }
  assert.deepEqual(store.read(CEDAR, cedar), saved);
});

test("Sprint 2 saved and approved terms reopen as the original diagnostic without rewriting any history", (t) => {
  const filename = fixture(t);
  openSetupStore(filename).close();
  // Sprint 2 had no template identifiers. Use its actual JSON shape.
  const legacy = {
    businessName: "Example Heating",
    color: "#245642",
    zip: "44111",
    timeZone: "America/New_York",
    feeCents: 11950,
    durationMinutes: 75,
    exclusions: "Parts are extra.",
    ...ruleA,
  };
  const updated = { ...legacy, feeCents: 12900 };
  const db = new DatabaseSync(filename);
  t.after(() => db.close());
  const add = db.prepare("INSERT INTO setup_revisions VALUES (?, ?, ?, ?, ?)");
  add.run(CEDAR.tenantId, 1, JSON.stringify(legacy), 0, CEDAR.userId);
  add.run(CEDAR.tenantId, 2, JSON.stringify(legacy), 1, CEDAR.userId);
  add.run(CEDAR.tenantId, 3, JSON.stringify(updated), 0, CEDAR.userId);
  const history = db.prepare(
    "SELECT * FROM setup_revisions WHERE tenant_id = ? AND revision BETWEEN 1 AND 3 ORDER BY revision",
  );
  const before = history.all(CEDAR.tenantId);
  const store = openSetupStore(filename);
  const prior = {
    revision: 2,
    terms: { ...legacy, ...diagnostic, ...diagnosticText, ...standard },
  };
  assert.deepEqual(store.read(CEDAR, cedar), {
    company: cedar,
    serviceId: primary,
    revision: 3,
    draft: { ...updated, ...diagnostic, ...diagnosticText, ...standard },
    approved: prior,
  });
  assert.deepEqual(store.approve(CEDAR, cedar, approval(3)).approved.terms, {
    ...updated,
    ...diagnostic,
    ...diagnosticText,
    ...standard,
  });
  store.save(CEDAR, cedar, {
    serviceId: primary,
    expectedRevision: 4,
    draft: {
      ...updated,
      ...pest,
      ...standard,
      serviceName: "Pest check",
      serviceDescription: "Pest inspection.",
    },
  });
  store.approve(admin, cedar, approval(5, pest));
  store.close();
  const reopened = openSetupStore(filename);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.readApproval(CEDAR, cedar, 2), prior);
  assert.deepEqual(history.all(CEDAR.tenantId), before);

  // Rows with an incomplete template pair cannot be mistaken for legacy rows.
  const broken = { ...legacy, tradeId: pest.tradeId };
  add.run(CEDAR.tenantId, 7, JSON.stringify(broken), 0, CEDAR.userId);
  assert.throws(() => reopened.read(admin, cedar), {
    status: 503,
    code: "SETUP_UNAVAILABLE",
  });
});

const saveService = (store, serviceId, draft, expectedRevision = 0) =>
  store.save(CEDAR, cedar, { serviceId, expectedRevision, draft }, serviceId);
const approveService = (store, serviceId, expectedRevision) =>
  store.approve(
    admin,
    cedar,
    approval(expectedRevision, diagnostic, serviceId),
    serviceId,
  );

test("two services based on the same template keep independent names, prices, rules and history after restart", (t) => {
  const filename = fixture(t);
  const store = openSetupStore(filename);
  const base = store.read(CEDAR, cedar).draft;
  const first = {
    ...base,
    ...ruleA,
    serviceName: "Furnace visit",
    serviceDescription: "Check one furnace.",
    feeCents: 9900,
  };
  const other = {
    ...base,
    ...ruleC,
    serviceName: "Two-system inspection",
    serviceDescription: "Check two systems.",
    feeCents: 17900,
    durationMinutes: 90,
  };
  saveService(store, primary, first);
  const primaryApproved = approveService(store, primary, 1);
  const saved = saveService(store, second, {
    ...other,
    serviceName: "  Two-system inspection ",
    serviceDescription: " Check two systems. ",
  });
  assert.deepEqual(saved.draft, other);
  const secondApproved = approveService(store, second, 1);
  const pending = saveService(store, third, {
    ...base,
    serviceName: "Equipment check",
  });
  assert.deepEqual(store.list(admin, cedar), [
    primaryApproved,
    secondApproved,
    pending,
  ]);
  const revised = saveService(
    store,
    second,
    { ...other, serviceName: "Extended inspection", feeCents: 20500, ...ruleA },
    2,
  );
  assert.deepEqual(revised.approved, secondApproved.approved);
  const approved = approveService(store, second, 3);
  assert.deepEqual(approved.approved, { revision: 4, terms: revised.draft });
  store.close();
  const resumed = openSetupStore(filename);
  t.after(() => resumed.close());
  assert.deepEqual(resumed.list(admin, cedar), [
    primaryApproved,
    approved,
    pending,
  ]);
  assert.deepEqual(
    resumed.readApproval(CEDAR, cedar, 2, second),
    secondApproved.approved,
  );
  assert.deepEqual(
    resumed.readApproval(CEDAR, cedar, 2),
    primaryApproved.approved,
  );
  assert.throws(
    () => resumed.readApproval(CEDAR, cedar, 4, primary),
    unavailable,
  );
  assert.throws(
    () => resumed.readApproval(CEDAR, cedar, 1, third),
    unavailable,
  );
  saveService(resumed, primary, { ...first, feeCents: 0 }, 2);
  assert.deepEqual(resumed.read(admin, cedar, second), approved);
});

test("additional services cannot cross company boundaries, including reused IDs", (t) => {
  const filename = fixture(t);
  const store = openSetupStore(filename);
  t.after(() => store.close());
  const draft = {
    ...store.read(CEDAR, cedar).draft,
    ...ruleC,
    serviceName: "Seasonal visit",
  };
  saveService(store, second, draft);
  const original = approveService(store, second, 1);
  assert.throws(() => store.read(MAPLE, maple, second), unavailable);
  assert.throws(() => store.readApproval(MAPLE, maple, 2, second), unavailable);
  const mapleDraft = {
    ...store.read(MAPLE, maple).draft,
    ...ruleA,
    serviceName: draft.serviceName,
  };
  store.save(
    MAPLE,
    maple,
    { serviceId: second, expectedRevision: 0, draft: mapleDraft },
    second,
  );
  store.approve(MAPLE, maple, approval(1, diagnostic, second), second);
  assert.deepEqual(
    store.readApproval(MAPLE, maple, 2, second).terms,
    mapleDraft,
  );
  assert.deepEqual(store.list(CEDAR, cedar)[1], original);
  function denied(actor, error) {
    assert.throws(() => store.list(actor, cedar), error);
    assert.throws(() => store.read(actor, cedar, second), error);
    assert.throws(
      () =>
        store.save(
          actor,
          cedar,
          { serviceId: second, expectedRevision: 2, draft },
          second,
        ),
      error,
    );
    assert.throws(
      () =>
        store.approve(actor, cedar, approval(2, diagnostic, second), second),
      error,
    );
    assert.throws(() => store.readApproval(actor, cedar, 2, second), error);
  }
  denied(MAPLE, unavailable);
  denied({ ...CEDAR, role: "dispatcher" }, { status: 403, code: "FORBIDDEN" });
  const db = new DatabaseSync(filename);
  db.prepare(
    "UPDATE setup_companies SET status='INACTIVE' WHERE tenant_id=?",
  ).run(CEDAR.tenantId);
  db.close();
  denied(CEDAR, unavailable);
});

test("path, body and expected revision identify one service even when other services share a revision", (t) => {
  const filename = fixture(t);
  const one = openSetupStore(filename);
  const two = openSetupStore(filename);
  t.after(() => {
    one.close();
    two.close();
  });
  const draft = {
    ...one.read(CEDAR, cedar).draft,
    ...ruleA,
    serviceName: "Home visit",
  };
  assert.throws(() => saveService(one, second, draft, 1), unavailable);
  assert.throws(() => approveService(one, second, 0), unavailable);
  for (const id of [
    "",
    null,
    1,
    second.toUpperCase(),
    second.replace("45f6", "15f6"),
    second.replace("9e7c", "7e7c"),
  ])
    assert.throws(() => saveService(one, id, draft), invalid);
  assert.throws(
    () => one.save(CEDAR, cedar, { expectedRevision: 0, draft }),
    invalid,
  );
  saveService(one, second, draft);
  assert.throws(
    () => saveService(two, second, { ...draft, serviceName: "Other visit" }),
    stale,
  );
  saveService(two, third, { ...draft, serviceName: "Third visit" });
  assert.throws(
    () =>
      one.save(
        CEDAR,
        cedar,
        { serviceId: third, expectedRevision: 1, draft },
        second,
      ),
    invalid,
  );
  assert.throws(
    () => one.approve(CEDAR, cedar, approval(1, diagnostic, third), second),
    invalid,
  );
  const approved = approveService(one, second, 1);
  assert.throws(() => saveService(two, second, draft, 1), stale);
  assert.throws(() => approveService(two, second, 1), stale);
  approveService(two, third, 1);
  assert.deepEqual(one.read(CEDAR, cedar, second), approved);
});

test("draft and current approved names stay reserved until a replacement is approved", (t) => {
  const store = openSetupStore(fixture(t));
  t.after(() => store.close());
  const duplicate = { status: 409, code: "DUPLICATE_NAME" };
  const draft = { ...store.read(CEDAR, cedar).draft, ...ruleA };
  const first = { ...draft, serviceName: "Seasonal visit" };
  saveService(store, primary, first);
  approveService(store, primary, 1);
  saveService(store, primary, { ...draft, serviceName: "Standard visit" }, 2);
  const before = store.list(CEDAR, cedar);
  const reused = { ...draft, serviceName: "  SEASONAL   visit  " };
  assert.throws(() => saveService(store, second, reused), duplicate);
  assert.throws(
    () =>
      saveService(store, second, { ...draft, serviceName: "Standard VISIT" }),
    duplicate,
  );
  assert.deepEqual(store.list(CEDAR, cedar), before);
  approveService(store, primary, 3);
  saveService(store, second, reused);
  assert.throws(() => saveService(store, primary, first, 4), duplicate);
  assert.deepEqual(store.readApproval(CEDAR, cedar, 2).terms, first);
});

test("T06.1 template history opens as primary without changing stored rows or accepting partial new fields", (t) => {
  const filename = fixture(t);
  const setup = openSetupStore(filename);
  const old = { ...setup.read(CEDAR, cedar).draft, ...pest, ...ruleC };
  delete old.serviceName;
  delete old.serviceDescription;
  delete old.visitType;
  delete old.questionIds;
  setup.close();
  const db = new DatabaseSync(filename);
  t.after(() => db.close());
  const append = db.prepare(
    "INSERT INTO setup_revisions VALUES (?, ?, ?, ?, ?)",
  );
  append.run(CEDAR.tenantId, 1, JSON.stringify(old), 1, CEDAR.userId);
  const query = db.prepare(
    "SELECT * FROM setup_revisions ORDER BY tenant_id,revision",
  );
  const before = query.all();
  const store = openSetupStore(filename);
  t.after(() => store.close());
  const approved = store.readApproval(CEDAR, cedar, 1);
  assert.equal(approved.terms.serviceName, "Pest inspection");
  assert.match(approved.terms.serviceDescription, /signs of pests/);
  assert.deepEqual(store.read(CEDAR, cedar).draft, approved.terms);
  assert.throws(() => saveService(store, primary, old, 1), invalid);
  saveService(store, second, {
    ...approved.terms,
    serviceName: "Attic inspection",
  });
  assert.deepEqual(query.all(), before);
  append.run(
    CEDAR.tenantId,
    2,
    JSON.stringify({ ...old, serviceName: "Partial" }),
    0,
    CEDAR.userId,
  );
  assert.throws(() => store.list(CEDAR, cedar), {
    status: 503,
    code: "SETUP_UNAVAILABLE",
  });
});

test("only the chosen template’s ordered question IDs can be stored, never answers or incomplete shapes", (t) => {
  const store = openSetupStore(fixture(t));
  t.after(() => store.close());
  const initial = store.read(CEDAR, cedar);
  const offer = {
    ...initial.draft,
    ...tree,
    ...ruleA,
    questionIds: treeQuestions,
  };
  for (const fields of [
    { visitType: "job" },
    { visitType: null },
    { visitType: "estimate" },
    { visitType: "estimate", rule: null, calendarOwner: null },
    { questionIds: null },
    { questionIds: "tree-count-v1" },
    { questionIds: [["tree-count-v1"]] },
    { questionIds: [{ id: "tree-count-v1", answer: "One" }] },
    { questionIds: ["tree-count-v1", "tree-count-v1"] },
    { questionIds: [...treeQuestions, "third"] },
    { questionIds: [...treeQuestions].reverse() },
    { questionIds: ["tree-count-v1", "pest-kind-v1"] },
    { questionIds: ["unknown"] },
    { ...pest },
    { answers: ["One"] },
  ]) {
    assert.throws(
      () => saveService(store, primary, { ...offer, ...fields }),
      invalid,
    );
  }
  for (const key of ["visitType", "questionIds"]) {
    const partial = { ...offer };
    delete partial[key];
    assert.throws(() => saveService(store, primary, partial), invalid);
  }
  assert.deepEqual(store.read(CEDAR, cedar), initial);
  saveService(store, primary, offer);
  for (const fields of [
    { visitType: "estimate" },
    { questionIds: [] },
    { answers: ["One"] },
  ]) {
    assert.throws(
      () => store.approve(admin, cedar, { ...approval(1, tree), ...fields }),
      invalid,
    );
  }
  assert.equal(store.read(CEDAR, cedar).approved, null);
});

test("an estimate needs office review and a contact, with questions pinned independently across revisions and restart", (t) => {
  const filename = fixture(t);
  const store = openSetupStore(filename);
  const service = {
    ...store.read(CEDAR, cedar).draft,
    ...tree,
    ...ruleA,
    serviceName: "Tree assessment",
    questionIds: ["tree-location-v1"],
  };
  saveService(store, primary, service);
  const first = store.approve(admin, cedar, approval(1, tree));
  const estimate = {
    ...service,
    ...ruleC,
    serviceName: "Tree removal estimate",
    feeCents: 0,
    visitType: "estimate",
    questionIds: treeQuestions,
  };
  const approveEstimate = (revision) =>
    store.approve(admin, cedar, approval(revision, tree, second), second);
  saveService(store, second, { ...estimate, requestContact: null });
  assert.throws(() => approveEstimate(1), incomplete);
  saveService(store, second, estimate, 1);
  const approved = approveEstimate(2);
  assert.deepEqual(approved.approved, { revision: 3, terms: estimate });
  approved.draft.questionIds.pop();
  assert.deepEqual(approved.approved.terms, estimate);
  const edited = { ...estimate, questionIds: ["tree-count-v1"] };
  saveService(store, second, edited, 3);
  assert.throws(() => saveService(store, second, estimate, 3), stale);
  assert.throws(() => approveEstimate(3), stale);
  approveEstimate(4);
  store.close();
  const reopened = openSetupStore(filename);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.read(CEDAR, cedar), first);
  assert.deepEqual(reopened.readApproval(CEDAR, cedar, 3, second), {
    revision: 3,
    terms: estimate,
  });
  assert.deepEqual(reopened.read(CEDAR, cedar, second).approved, {
    revision: 5,
    terms: edited,
  });
  assert.throws(
    () => reopened.readApproval(MAPLE, maple, 3, second),
    unavailable,
  );
});

test("T06.2 primary and additional approvals get read-only defaults without masking partial or invalid intake", (t) => {
  const filename = fixture(t);
  const setup = openSetupStore(filename);
  const old = { ...setup.read(CEDAR, cedar).draft, ...ruleA };
  delete old.visitType;
  delete old.questionIds;
  setup.close();
  const other = { ...old, serviceName: "Second system" };
  const db = new DatabaseSync(filename);
  t.after(() => db.close());
  db.prepare("INSERT INTO setup_revisions VALUES (?, 1, ?, 1, ?)").run(
    CEDAR.tenantId,
    JSON.stringify(old),
    CEDAR.userId,
  );
  const add = db.prepare(
    "INSERT INTO setup_service_revisions VALUES (NULL, ?, ?, ?, ?, 1, ?)",
  );
  add.run(CEDAR.tenantId, second, 1, JSON.stringify(other), CEDAR.userId);
  const history = () => [
    ...db
      .prepare("SELECT * FROM setup_revisions ORDER BY tenant_id, revision")
      .all(),
    ...db
      .prepare(
        "SELECT * FROM setup_service_revisions WHERE revision = 1 ORDER BY sequence",
      )
      .all(),
  ];
  const before = history();
  const store = openSetupStore(filename);
  t.after(() => store.close());
  for (const [id, terms] of [
    [primary, old],
    [second, other],
  ]) {
    const expected = { ...terms, ...standard };
    assert.deepEqual(store.read(CEDAR, cedar, id).draft, expected);
    assert.deepEqual(store.readApproval(CEDAR, cedar, 1, id).terms, expected);
    assert.throws(() => saveService(store, id, terms, 1), invalid);
  }
  saveService(
    store,
    second,
    { ...other, ...standard, ...ruleC, visitType: "estimate" },
    1,
  );
  assert.deepEqual(history(), before);
  let revision = 2;
  for (const fields of [
    { visitType: "service" },
    { questionIds: [] },
    { visitType: "estimate", questionIds: [] },
    { visitType: "service", questionIds: treeQuestions },
  ]) {
    revision++;
    add.run(
      CEDAR.tenantId,
      second,
      revision,
      JSON.stringify({ ...other, ...fields }),
      CEDAR.userId,
    );
    assert.throws(() => store.readApproval(CEDAR, cedar, revision, second), {
      status: 503,
      code: "SETUP_UNAVAILABLE",
    });
  }
});
