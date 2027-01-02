// Partial drafts are private to this example. Only a reviewed, complete
// service can enter the setup history used by the booking journey.
import { isDeepStrictEqual } from "node:util";
import { CEDAR } from "./setup-store.mjs";

const company = "cedar-air";
const limits = {
  businessName: 60,
  color: 7,
  serviceName: 80,
  serviceDescription: 240,
  exclusions: 160,
  fee: 16,
  rule: 1,
  calendarOwner: 6,
};
const fields = Object.keys(limits);
const blank = Object.fromEntries(fields.map((name) => [name, ""]));

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

function ensure(ok) {
  if (!ok) reject(503, "SETUP_UNAVAILABLE");
}

function exact(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((name) => Object.hasOwn(value, name))
  );
}

function valid(d) {
  return (
    exact(d, fields) &&
    fields.every((key) => {
      const v = d[key];
      return (
        typeof v === "string" &&
        v.length <= limits[key] &&
        ![...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
      );
    }) &&
    (d.color === "" || /^#[a-f0-9]{6}$/i.test(d.color)) &&
    ["", "A"].includes(d.rule) &&
    ["", "crew-1"].includes(d.calendarOwner)
  );
}

// Recompute progress on every read. Save and exit can include incomplete
// inputs such as a price still being typed. No browser-supplied step.
function step(d) {
  if (!d.businessName.trim()) return 1;
  if (
    !d.serviceName.trim() ||
    !d.serviceDescription.trim() ||
    !d.exclusions.trim() ||
    !/^\d{1,4}(\.\d{1,2})?$/.test(d.fee) ||
    d.rule !== "A"
  )
    return 2;
  return d.calendarOwner === "crew-1" ? 4 : 3;
}

function terms(d) {
  const [dollars, cents = ""] = d.fee.split(".");
  return {
    businessName: d.businessName.trim(),
    color: d.color || "#176650",
    serviceName: d.serviceName.trim(),
    serviceDescription: d.serviceDescription.trim(),
    exclusions: d.exclusions.trim(),
    feeCents: Number(dollars) * 100 + Number(cents.padEnd(2, "0")),
    rule: d.rule,
    calendarOwner: d.calendarOwner,
    requestContact: null,
    tradeId: "hvac",
    templateId: "diagnostic-v1",
    durationMinutes: 60,
    zip: "44113",
    timeZone: "America/New_York",
    visitType: "service",
    questionIds: [],
  };
}

function initialize(db) {
  // A separate current revision prevents a lost latest draft from exposing
  // an older one as current. Never create either table on resume.
  db.exec(`CREATE TABLE guided_revisions (
    tenant_id TEXT NOT NULL REFERENCES setup_companies(tenant_id),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    draft TEXT NOT NULL CHECK (json_valid(draft)),
    approved INTEGER NOT NULL CHECK (approved IN (0,1)),
    actor_id TEXT NOT NULL,
    PRIMARY KEY (tenant_id, revision)
  ) STRICT;
  CREATE TABLE guided_head (
    tenant_id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    FOREIGN KEY (tenant_id, revision) REFERENCES guided_revisions(tenant_id, revision)
  ) STRICT`);
  db.prepare("INSERT INTO guided_revisions VALUES (?,0,?,0,'sample')").run(
    CEDAR.tenantId,
    JSON.stringify(blank),
  );
  db.prepare("INSERT INTO guided_head VALUES (?,0)").run(CEDAR.tenantId);
}

export function guidedStore(store, context, { fresh }) {
  ensure(typeof fresh === "boolean");
  if (fresh)
    store.withOfficeLock((db) => {
      ensure(store.read(CEDAR, company).revision === 0);
      initialize(db);
    });

  function load(db) {
    ensure(db.isTransaction);
    const services = store.list(context, company);
    const [primary] = services;
    ensure(services.length === 1 && primary.serviceId === "primary");
    const row = db
      .prepare(
        `SELECT r.* FROM guided_head h JOIN guided_revisions r
      USING (tenant_id, revision) WHERE h.tenant_id=? AND h.revision=(
        SELECT MAX(revision) FROM guided_revisions WHERE tenant_id=h.tenant_id)`,
      )
      .get(context.tenantId);
    ensure(
      row &&
        row.tenant_id === CEDAR.tenantId &&
        Number.isSafeInteger(row.revision),
    );
    const draft = JSON.parse(row.draft);
    ensure(
      valid(draft) && (row.revision !== 0 || isDeepStrictEqual(draft, blank)),
    );
    const approved = row.approved === 1;
    const state = {
      revision: row.revision,
      draft,
      approved,
      step: step(draft),
    };
    if (approved) {
      // The trial must reference the saved draft the operator reviewed.
      // Both the guided history and the service history retain that draft.
      const saved = db
        .prepare(
          `SELECT g.draft, s.terms FROM guided_revisions g
        JOIN setup_revisions s USING (tenant_id)
        WHERE g.tenant_id=? AND g.revision=? AND g.approved=0
        AND s.revision=1 AND s.approved=0`,
        )
        .get(context.tenantId, row.revision - 1);
      ensure(
        row.revision >= 2 &&
          state.step === 4 &&
          saved?.draft === row.draft &&
          primary.revision === 2 &&
          primary.approved?.revision === 2 &&
          isDeepStrictEqual(primary.approved.terms, JSON.parse(saved.terms)) &&
          isDeepStrictEqual(primary.approved.terms, terms(draft)),
      );
    } else ensure(primary.revision === 0 && !primary.approved);
    return state;
  }

  function write(body, approving) {
    return store.withOfficeLock((db) => {
      const current = load(db);
      if (
        !exact(body, [
          "expectedRevision",
          approving ? "acknowledged" : "draft",
        ]) ||
        !Number.isSafeInteger(body.expectedRevision) ||
        body.expectedRevision < 0 ||
        (approving ? body.acknowledged !== true : !valid(body.draft))
      )
        reject(400, "INVALID_SETUP");
      if (current.revision !== body.expectedRevision)
        reject(409, "STALE_REVISION");
      if (current.approved) reject(409, "ALREADY_APPROVED");
      const draft = approving ? current.draft : body.draft;
      if (approving) {
        if (current.step !== 4) reject(422, "TERMS_REQUIRED");
        store.approveTrialLocked(
          context,
          company,
          terms(draft),
          body.acknowledged,
        );
      }
      const revision = current.revision + 1;
      ensure(
        db
          .prepare("INSERT INTO guided_revisions VALUES (?,?,?,?,?)")
          .run(
            context.tenantId,
            revision,
            JSON.stringify(draft),
            Number(approving),
            context.userId,
          ).changes === 1,
      );
      ensure(
        db
          .prepare(
            "UPDATE guided_head SET revision=? WHERE tenant_id=? AND revision=?",
          )
          .run(revision, context.tenantId, current.revision).changes === 1,
      );
      const result = load(db);
      ensure(
        isDeepStrictEqual(result, {
          revision,
          draft,
          approved: approving,
          step: step(draft),
        }),
      );
      return result;
    });
  }

  return {
    read: () => store.withOfficeLock(load),
    save: (body) => write(body, false),
    approve: (body) => write(body, true),
    checkLocked(db) {
      const result = load(db);
      if (!result.approved) reject(409, "SETUP_REQUIRED");
      return result;
    },
  };
}
