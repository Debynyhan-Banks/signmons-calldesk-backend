// Private service drafts for fictional businesses. This preview never publishes.
import { DatabaseSync } from "node:sqlite";
import { getTemplate } from "./setup-catalog.mjs";
import { getQuestions } from "./setup-questions.mjs";

export const CEDAR = Object.freeze({
  tenantId: "11111111-1111-4111-8111-111111111111",
  userId: "cedar-owner",
  role: "owner",
});
export const MAPLE = Object.freeze({
  tenantId: "22222222-2222-4222-8222-222222222222",
  userId: "maple-owner",
  role: "owner",
});

const legacyDiagnostic = { tradeId: "hvac", templateId: "diagnostic-v1" };
const legacySample = {
  businessName: "Cedar & Air",
  color: "#176650",
  zip: "44113",
  timeZone: "America/New_York",
  feeCents: 9900,
  durationMinutes: 60,
  exclusions: "Repairs are quoted separately.",
  rule: null,
  calendarOwner: null,
  requestContact: null,
};
const templateSample = { ...legacySample, ...legacyDiagnostic };
const namedSample = withTemplateText(templateSample);
const sample = withVisitDefaults(namedSample);
const zones = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
];

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

export function isServiceId(value) {
  return (
    value === "primary" ||
    (typeof value === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        value,
      ))
  );
}

function nameKey(value) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

// Same trusted context boundary as OrganizationProfileService. The server
// supplies this fixture independently of the route, headers and request body.
function authorize(context, slug) {
  if (
    typeof context?.userId !== "string" ||
    !context.userId.trim() ||
    typeof context.tenantId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      context.tenantId,
    ) ||
    typeof context.role !== "string" ||
    !["owner", "admin"].includes(context.role.trim().toLowerCase()) ||
    context.impersonatedTenantId
  )
    reject(403, "FORBIDDEN");
  if (typeof slug !== "string") reject(404, "NOT_FOUND");
}

function exact(input, fields) {
  return (
    input !== null &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    Object.keys(input).length === fields.length &&
    fields.every((key) => Object.hasOwn(input, key))
  );
}

function text(value, limit) {
  return (
    typeof value === "string" &&
    value.trim() &&
    value.length <= limit &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}

function validTemplate({ tradeId, templateId }) {
  return (
    typeof tradeId === "string" &&
    typeof templateId === "string" &&
    getTemplate(tradeId, templateId) !== undefined
  );
}

function withTemplateText(draft) {
  const service = getTemplate(draft.tradeId, draft.templateId);
  if (!service) reject(503, "SETUP_UNAVAILABLE");
  return {
    ...draft,
    serviceName: service.name,
    serviceDescription: service.description,
  };
}

function withVisitDefaults(draft) {
  return { ...draft, visitType: "service", questionIds: [] };
}

// Save only a selection of versioned questions in their display order.
// Typing an answer in the private preview never changes the service.
function validQuestions({ templateId, questionIds }) {
  if (!Array.isArray(questionIds) || questionIds.length > 2) return false;
  const questions = getQuestions(templateId);
  let previous = -1;
  for (const id of questionIds) {
    const index = questions.findIndex((question) => question.id === id);
    if (index <= previous) return false;
    previous = index;
  }
  return true;
}

function validDraft(d) {
  return (
    exact(d, Object.keys(sample)) &&
    validTemplate(d) &&
    validQuestions(d) &&
    (d.visitType === "service" ||
      (d.visitType === "estimate" && d.rule === "C")) &&
    text(d.serviceName, 80) &&
    text(d.serviceDescription, 240) &&
    text(d.businessName, 60) &&
    text(d.exclusions, 160) &&
    typeof d.color === "string" &&
    /^#[0-9a-f]{6}$/i.test(d.color) &&
    typeof d.zip === "string" &&
    /^[0-9]{5}$/.test(d.zip) &&
    zones.includes(d.timeZone) &&
    Number.isInteger(d.feeCents) &&
    d.feeCents >= 0 &&
    d.feeCents <= 999999 &&
    Number.isInteger(d.durationMinutes) &&
    d.durationMinutes >= 15 &&
    d.durationMinutes <= 480 &&
    d.durationMinutes % 15 === 0 &&
    [null, "A", "C"].includes(d.rule) &&
    (d.calendarOwner === null ||
      (d.rule === "A" && d.calendarOwner === "crew-1")) &&
    (d.requestContact === null ||
      (d.rule === "C" && d.requestContact === "office"))
  );
}

function complete(d) {
  return (
    (d.rule === "A" && d.calendarOwner === "crew-1") ||
    (d.rule === "C" && d.requestContact === "office")
  );
}

function storedTerms(json, approved, serviceId) {
  let terms = JSON.parse(json);
  // Older single-offer rows lacked either the IDs or the editable text.
  // Interpret only their exact shapes, never rewrite the approved snapshots.
  if (serviceId === "primary") {
    if (exact(terms, Object.keys(legacySample)))
      terms = { ...terms, ...legacyDiagnostic };
    if (exact(terms, Object.keys(templateSample)))
      terms = withTemplateText(terms);
  }
  // T06.2 named services existed in both histories before intake was added.
  if (exact(terms, Object.keys(namedSample))) terms = withVisitDefaults(terms);
  if (!validDraft(terms) || (approved && !complete(terms)))
    reject(503, "SETUP_UNAVAILABLE");
  return terms;
}

export function openSetupStore(filename) {
  return initializeStore(filename, [
    [CEDAR, "cedar-air", sample],
    [
      MAPLE,
      "maple-air",
      {
        ...sample,
        businessName: "Maple Air",
        color: "#92420e",
        zip: "60601",
        timeZone: "America/Chicago",
        feeCents: 12500,
        durationMinutes: 90,
        exclusions: "Parts and repairs are extra.",
      },
    ],
  ]);
}

// A demo gets a disposable database with only its own fixture identity.
// This entry point cannot add a company to a saved office.
export function openDemoStore(owner, company) {
  return initializeStore(":memory:", [[owner, company, sample]]);
}

function initializeStore(filename, fixtures) {
  const db = new DatabaseSync(filename);
  try {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS setup_companies (
        tenant_id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'INACTIVE'))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS setup_revisions (
        tenant_id TEXT NOT NULL REFERENCES setup_companies(tenant_id),
        revision INTEGER NOT NULL CHECK (revision >= 0),
        terms TEXT NOT NULL CHECK (json_valid(terms)),
        approved INTEGER NOT NULL CHECK (approved IN (0, 1)),
        actor_id TEXT NOT NULL,
        PRIMARY KEY (tenant_id, revision)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS setup_service_revisions (
        sequence INTEGER PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES setup_companies(tenant_id),
        service_id TEXT NOT NULL CHECK (service_id <> 'primary'),
        revision INTEGER NOT NULL CHECK (revision > 0),
        terms TEXT NOT NULL CHECK (json_valid(terms)),
        approved INTEGER NOT NULL CHECK (approved IN (0, 1)),
        actor_id TEXT NOT NULL,
        UNIQUE (tenant_id, service_id, revision)
      ) STRICT;
    `);
    const company =
      db.prepare(`INSERT INTO setup_companies VALUES (?, ?, 'ACTIVE')
      ON CONFLICT (tenant_id) DO NOTHING`);
    const initial =
      db.prepare(`INSERT INTO setup_revisions VALUES (?, 0, ?, 0, 'sample')
      ON CONFLICT (tenant_id, revision) DO NOTHING`);
    for (const [owner, slug, draft] of fixtures) {
      company.run(owner.tenantId, slug);
      initial.run(owner.tenantId, JSON.stringify(draft));
    }
    return prepareStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

function prepareStore(db) {
  // Keep the original table and references for the first service. Both sources
  // share one company boundary and one read snapshot, even across connections.
  const history = `
    WITH office AS (
      SELECT tenant_id FROM setup_companies
      WHERE tenant_id = ? AND slug = ? AND status = 'ACTIVE'
    ), history AS (
      SELECT 'primary' AS serviceId, 0 AS sequence, revision, terms, approved
      FROM setup_revisions JOIN office USING (tenant_id)
      UNION ALL
      SELECT service_id, sequence, revision, terms, approved
      FROM setup_service_revisions JOIN office USING (tenant_id)
    )`;
  const current = db.prepare(`${history}, latest AS (
      SELECT serviceId, MIN(sequence) AS firstSaved, MAX(revision) AS revision,
        MAX(revision) FILTER (WHERE approved = 1) AS approvedRevision
      FROM history GROUP BY serviceId
    )
    SELECT l.serviceId, l.revision, r.terms, l.approvedRevision, a.terms AS approvedTerms
    FROM latest l
    JOIN history r ON r.serviceId = l.serviceId AND r.revision = l.revision
    LEFT JOIN history a ON a.serviceId = l.serviceId AND a.revision = l.approvedRevision
    ORDER BY l.firstSaved`);
  const prior = db.prepare(`${history}
    SELECT terms FROM history WHERE serviceId = ? AND revision = ? AND approved = 1`);
  const appendPrimary = db.prepare(`INSERT INTO setup_revisions
    (tenant_id, revision, terms, approved, actor_id) VALUES (?, ?, ?, ?, ?)`);
  const appendService = db.prepare(`INSERT INTO setup_service_revisions
    (tenant_id, service_id, revision, terms, approved, actor_id) VALUES (?, ?, ?, ?, ?, ?)`);

  function list(context, company) {
    authorize(context, company);
    const rows = current.all(context.tenantId, company);
    if (!rows.length) reject(404, "NOT_FOUND");
    return rows.map(
      ({ serviceId, revision, terms, approvedRevision, approvedTerms }) => {
        if (!isServiceId(serviceId)) reject(503, "SETUP_UNAVAILABLE");
        return {
          company,
          serviceId,
          revision,
          draft: storedTerms(terms, false, serviceId),
          approved:
            approvedRevision === null
              ? null
              : {
                  revision: approvedRevision,
                  terms: storedTerms(approvedTerms, true, serviceId),
                },
        };
      },
    );
  }

  function read(context, company, serviceId = "primary") {
    const state = list(context, company).find(
      (item) => item.serviceId === serviceId,
    );
    if (!state) reject(404, "NOT_FOUND");
    return state;
  }

  function readApproval(context, company, revision, serviceId = "primary") {
    authorize(context, company);
    if (
      !isServiceId(serviceId) ||
      !Number.isSafeInteger(revision) ||
      revision < 1
    )
      reject(404, "NOT_FOUND");
    const row = prior.get(context.tenantId, company, serviceId, revision);
    if (!row) reject(404, "NOT_FOUND");
    return { revision, terms: storedTerms(row.terms, true, serviceId) };
  }

  function withOfficeLock(run) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  function writeLocked(
    context,
    company,
    body,
    approving,
    serviceId = "primary",
  ) {
    // Check versions and names under one writer lock. A name stays reserved
    // while the old approved version is current, even after a draft rename.
    if (!db.isTransaction) reject(503, "SETUP_UNAVAILABLE");
    const services = list(context, company);
    const fields = approving
      ? [
          "serviceId",
          "expectedRevision",
          "acknowledged",
          "tradeId",
          "templateId",
        ]
      : ["serviceId", "expectedRevision", "draft"];
    if (
      !exact(body, fields) ||
      !isServiceId(serviceId) ||
      serviceId !== body.serviceId ||
      !Number.isSafeInteger(body.expectedRevision) ||
      body.expectedRevision < 0 ||
      (approving
        ? body.acknowledged !== true || !validTemplate(body)
        : !validDraft(body.draft))
    )
      reject(400, "INVALID_SETUP");
    const state = services.find((item) => item.serviceId === serviceId);
    if (
      !state &&
      (approving || body.expectedRevision !== 0 || serviceId === "primary")
    )
      reject(404, "NOT_FOUND");
    if (
      (state?.revision ?? 0) !== body.expectedRevision ||
      (approving &&
        (body.tradeId !== state.draft.tradeId ||
          body.templateId !== state.draft.templateId))
    )
      reject(409, "STALE_REVISION");
    if (approving && state.approved?.revision === state.revision)
      reject(409, "ALREADY_APPROVED");
    if (approving && (!state.revision || !complete(state.draft)))
      reject(422, "TERMS_REQUIRED");
    const terms = approving
      ? state.draft
      : {
          ...body.draft,
          businessName: body.draft.businessName.trim(),
          serviceName: body.draft.serviceName.trim(),
          serviceDescription: body.draft.serviceDescription.trim(),
          exclusions: body.draft.exclusions.trim(),
        };
    const key = nameKey(terms.serviceName);
    if (
      services.some(
        (item) =>
          item.serviceId !== serviceId &&
          (nameKey(item.draft.serviceName) === key ||
            (item.approved &&
              nameKey(item.approved.terms.serviceName) === key)),
      )
    )
      reject(409, "DUPLICATE_NAME");

    const values = [
      body.expectedRevision + 1,
      JSON.stringify(terms),
      Number(approving),
      context.userId,
    ];
    const result =
      serviceId === "primary"
        ? appendPrimary.run(context.tenantId, ...values)
        : appendService.run(context.tenantId, serviceId, ...values);
    if (result.changes !== 1) reject(503, "SETUP_UNAVAILABLE");
    return read(context, company, serviceId);
  }

  return {
    list,
    read,
    readApproval,
    // The shared office day lives alongside the approved services. Acquire
    // this lock before any journey file and keep it through the visit commit.
    withOfficeLock,
    // Complete a blank office's first service inside its guided draft
    // transaction. Both revisions still go through the normal editor checks.
    approveTrialLocked(context, company, draft, acknowledged) {
      const serviceId = "primary";
      const save = { serviceId, expectedRevision: 0, draft };
      const approve = {
        serviceId,
        expectedRevision: 1,
        acknowledged,
        tradeId: draft.tradeId,
        templateId: draft.templateId,
      };
      writeLocked(context, company, save, false);
      return writeLocked(context, company, approve, true);
    },
    save: (context, company, body, serviceId) =>
      withOfficeLock(() =>
        writeLocked(context, company, body, false, serviceId),
      ),
    approve: (context, company, body, serviceId) =>
      withOfficeLock(() =>
        writeLocked(context, company, body, true, serviceId),
      ),
    close: () => db.close(),
  };
}
