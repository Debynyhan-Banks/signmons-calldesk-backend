// One private service offer per fictional business. This preview never publishes.
import { DatabaseSync } from "node:sqlite";
import { getTemplate } from "./setup-catalog.mjs";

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
const sample = { ...legacySample, ...legacyDiagnostic };
const zones = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
];

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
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

function validDraft(d) {
  return (
    exact(d, Object.keys(sample)) &&
    validTemplate(d) &&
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

function storedTerms(json, approved) {
  const stored = JSON.parse(json);
  // Only Sprint 2's exact record shape implied the fixed HVAC diagnostic.
  // Never rewrite that history or infer a template for incoming edits.
  const terms = exact(stored, Object.keys(legacySample))
    ? { ...stored, ...legacyDiagnostic }
    : stored;
  if (!validDraft(terms) || (approved && !complete(terms)))
    reject(503, "SETUP_UNAVAILABLE");
  return terms;
}

export function openSetupStore(filename) {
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
    `);
    const company =
      db.prepare(`INSERT INTO setup_companies VALUES (?, ?, 'ACTIVE')
      ON CONFLICT (tenant_id) DO NOTHING`);
    const initial =
      db.prepare(`INSERT INTO setup_revisions VALUES (?, 0, ?, 0, 'sample')
      ON CONFLICT (tenant_id, revision) DO NOTHING`);
    company.run(CEDAR.tenantId, "cedar-air");
    company.run(MAPLE.tenantId, "maple-air");
    initial.run(CEDAR.tenantId, JSON.stringify(sample));
    initial.run(
      MAPLE.tenantId,
      JSON.stringify({
        ...sample,
        businessName: "Maple Air",
        color: "#92420e",
        zip: "60601",
        timeZone: "America/Chicago",
        feeCents: 12500,
        durationMinutes: 90,
        exclusions: "Parts and repairs are extra.",
      }),
    );
    return prepareStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

function prepareStore(db) {
  // Fetch the draft and last approval from a single consistent snapshot.
  const current = db.prepare(`
    SELECT r.revision, r.terms, a.revision AS approvedRevision, a.terms AS approvedTerms
    FROM setup_companies c
    JOIN setup_revisions r ON r.tenant_id = c.tenant_id
    LEFT JOIN setup_revisions a ON a.tenant_id = c.tenant_id
      AND a.revision = (SELECT max(revision) FROM setup_revisions
        WHERE tenant_id = c.tenant_id AND approved = 1)
    WHERE c.tenant_id = ? AND c.slug = ? AND c.status = 'ACTIVE'
    ORDER BY r.revision DESC LIMIT 1`);
  const prior = db.prepare(`
    SELECT r.terms FROM setup_companies c JOIN setup_revisions r ON r.tenant_id = c.tenant_id
    WHERE c.tenant_id = ? AND c.slug = ? AND c.status = 'ACTIVE'
      AND r.revision = ? AND r.approved = 1`);
  const append = db.prepare(`INSERT INTO setup_revisions
    (tenant_id, revision, terms, approved, actor_id) VALUES (?, ?, ?, ?, ?)`);

  function read(context, company) {
    authorize(context, company);
    const row = current.get(context.tenantId, company);
    if (!row) reject(404, "NOT_FOUND");
    return {
      company,
      revision: row.revision,
      draft: storedTerms(row.terms, false),
      approved:
        row.approvedRevision === null
          ? null
          : {
              revision: row.approvedRevision,
              terms: storedTerms(row.approvedTerms, true),
            },
    };
  }

  function readApproval(context, company, revision) {
    authorize(context, company);
    if (!Number.isSafeInteger(revision) || revision < 1)
      reject(404, "NOT_FOUND");
    const row = prior.get(context.tenantId, company, revision);
    if (!row) reject(404, "NOT_FOUND");
    return { revision, terms: storedTerms(row.terms, true) };
  }

  function write(context, company, body, approving) {
    // Serialize all writers before checking the revision. Approval only
    // copies the saved terms, never an alternative supplied by the caller.
    db.exec("BEGIN IMMEDIATE");
    try {
      const state = read(context, company);
      const fields = approving
        ? ["expectedRevision", "acknowledged", "tradeId", "templateId"]
        : ["expectedRevision", "draft"];
      if (
        !exact(body, fields) ||
        !Number.isSafeInteger(body.expectedRevision) ||
        body.expectedRevision < 0 ||
        (approving
          ? body.acknowledged !== true || !validTemplate(body)
          : !validDraft(body.draft))
      )
        reject(400, "INVALID_SETUP");
      if (
        state.revision !== body.expectedRevision ||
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
            exclusions: body.draft.exclusions.trim(),
          };
      append.run(
        context.tenantId,
        state.revision + 1,
        JSON.stringify(terms),
        Number(approving),
        context.userId,
      );
      const result = read(context, company);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    read,
    readApproval,
    save: (context, company, body) => write(context, company, body, false),
    approve: (context, company, body) => write(context, company, body, true),
    close: () => db.close(),
  };
}
