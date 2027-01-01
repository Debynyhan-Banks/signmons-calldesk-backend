// Read-only adapter for private setup. The demo has its own disposable approvals.
// Neither route can expose a draft, accept a street address or reserve time.
import { getTemplate } from "./setup-catalog.mjs";
import { CEDAR, isServiceId, openSetupStore } from "./setup-store.mjs";
import { addressesFor, checkEligibility, zipDecision } from "./eligibility.mjs";

const zipKeys = ["serviceId", "revision", "zip"];
const detailKeys = [
  ...zipKeys,
  "addressId",
  "propertyType",
  "urgency",
  "system",
];

function validInput(body, step) {
  const keys = step === "zip" ? zipKeys : detailKeys;
  return (
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    Object.keys(body).length === keys.length &&
    keys.every((key) => Object.hasOwn(body, key)) &&
    isServiceId(body.serviceId) &&
    Number.isSafeInteger(body.revision) &&
    body.revision > 0 &&
    typeof body.zip === "string" &&
    /^[0-9]{5}$/.test(body.zip) &&
    (step === "zip" ||
      (typeof body.addressId === "string" &&
        /^[a-z-]{1,40}$/.test(body.addressId) &&
        ["RESIDENTIAL", "COMMERCIAL", "MANAGED"].includes(body.propertyType) &&
        ["STANDARD", "URGENT"].includes(body.urgency) &&
        ["HEATING", "COOLING", "OTHER"].includes(body.system)))
  );
}

function publicOffer({ serviceId, approved: { revision, terms } }) {
  const {
    businessName,
    color,
    serviceName,
    serviceDescription,
    exclusions,
    feeCents,
    durationMinutes,
    rule,
    visitType,
    tradeId,
    templateId,
  } = terms;
  return {
    serviceId,
    revision,
    businessName,
    color,
    serviceName,
    serviceDescription,
    exclusions,
    feeCents,
    durationMinutes,
    rule,
    visitType,
    tradeId,
    templateId,
  };
}

// Read the latest approvals again after the request body arrives. A changing
// draft does not replace an approval. A new approval requires fresh review.
export function evaluatePreview(states, company, step, body) {
  const approved = states.filter(
    (state) => state.company === company && state.approved,
  );
  if (!step) return { offers: approved.map(publicOffer) };
  if (!validInput(body, step))
    return { code: "INVALID_ELIGIBILITY", status: 400 };
  const { serviceId, revision, zip, addressId, propertyType, urgency, system } =
    body;
  const current = approved.find(
    (state) => state.serviceId === serviceId,
  )?.approved;
  if (!current || current.revision !== revision)
    return { code: "REVIEW_CHANGED", status: 409 };
  const { terms } = current;
  if (step === "zip") {
    const decision = zipDecision(company, terms, zip);
    return decision === "ADDRESS_REQUIRED"
      ? { decision, addresses: addressesFor(company, zip) }
      : { decision };
  }
  return {
    decision: checkEligibility({
      company,
      terms,
      zip,
      addressId,
      propertyType,
      urgency,
      system,
    }),
  };
}

// Seed through the same save and approval code as the editor, then close the
// temporary database. Never insert examples in the office's saved records.
export function sampleApprovals() {
  const office = openSetupStore(":memory:");
  const company = "cedar-air";
  try {
    const base = office.read(CEDAR, company).draft;
    const examples = [
      ["hvac", "diagnostic-v1", 9900, "service", "A"],
      ["hvac", "hvac-tuneup-v1", 12900, "service", "C"],
      ["tree-service", "tree-assessment-v1", 6500, "estimate", "C"],
      ["pest-control", "pest-inspection-v1", 8500, "service", "A"],
    ];
    for (const [
      index,
      [tradeId, templateId, feeCents, visitType, rule],
    ] of examples.entries()) {
      const serviceId =
        index === 0
          ? "primary"
          : "00000000-0000-4000-8000-00000000000" + (index + 1);
      const template = getTemplate(tradeId, templateId);
      const draft = {
        ...base,
        tradeId,
        templateId,
        visitType,
        rule,
        feeCents,
        serviceName: template.name,
        serviceDescription: template.description,
        durationMinutes: template.durationMinutes,
        exclusions: template.exclusions,
        calendarOwner: rule === "A" ? "crew-1" : null,
        requestContact: rule === "C" ? "office" : null,
      };
      const saved = office.save(
        CEDAR,
        company,
        { serviceId, expectedRevision: 0, draft },
        serviceId,
      );
      office.approve(
        CEDAR,
        company,
        {
          serviceId,
          expectedRevision: saved.revision,
          tradeId,
          templateId,
          acknowledged: true,
        },
        serviceId,
      );
    }
    return office.list(CEDAR, company);
  } finally {
    office.close();
  }
}
