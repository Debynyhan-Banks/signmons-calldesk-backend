// Read-only adapter for private setup. The demo has its own disposable approvals.
// Neither route can expose a draft, accept a street address or reserve time.
import { getTemplate } from "./setup-catalog.mjs";
import { CEDAR, isServiceId, openDemoStore } from "./setup-store.mjs";
import { addressesFor, checkEligibility, zipDecision } from "./eligibility.mjs";
import { getBookNowOpenings } from "../src/scheduling/crew-openings.ts";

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
export function evaluatePreview(states, company, step, body, readSchedule) {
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
  const decision = checkEligibility({
    company,
    terms,
    zip,
    addressId,
    propertyType,
    urgency,
    system,
  });
  if (step !== "openings" || decision !== "ELIGIBLE") return { decision };

  // Eligibility matched this property against the office's address list.
  // Resolve its label here before reading the approved crew's current day.
  const address = addressesFor(company, zip).find(({ id }) => id === addressId);
  if (!address) return { decision: "ADDRESS_UNVERIFIED" };
  try {
    const schedule = readSchedule(company, terms.calendarOwner);
    const { date, timeZone, openings } = getBookNowOpenings(schedule, {
      company,
      serviceId,
      revision: current.revision,
      terms,
      address: { ...address, company, zip, propertyType, verified: true },
      urgency,
      system,
    });
    return { decision, date, timeZone, openings };
  } catch {
    // Unknown capacity must never be shown as a checked, empty day.
    return { code: "SCHEDULE_UNAVAILABLE", status: 503 };
  }
}

const demos = new Map([
  [
    "cedar-air",
    {
      owner: CEDAR,
      businessName: "Cedar & Air",
      color: "#176650",
      tradeId: "hvac",
      services: [
        ["primary", "diagnostic-v1", 9900, "service", "A"],
        [
          "00000000-0000-4000-8000-000000000002",
          "hvac-tuneup-v1",
          12900,
          "service",
          "C",
        ],
      ],
    },
  ],
  [
    "oak-valley",
    {
      owner: {
        tenantId: "33333333-3333-4333-8333-333333333333",
        userId: "oak-owner",
        role: "owner",
      },
      businessName: "Oak Valley Tree Care",
      color: "#774425",
      tradeId: "tree-service",
      services: [
        [
          "00000000-0000-4000-8000-000000000003",
          "tree-assessment-v1",
          6500,
          "estimate",
          "C",
        ],
      ],
    },
  ],
  [
    "clover-pest",
    {
      owner: {
        tenantId: "44444444-4444-4444-8444-444444444444",
        userId: "clover-owner",
        role: "owner",
      },
      businessName: "Clover Pest Care",
      color: "#254889",
      tradeId: "pest-control",
      services: [
        [
          "00000000-0000-4000-8000-000000000004",
          "pest-inspection-v1",
          8500,
          "service",
          "A",
        ],
      ],
    },
  ],
]);

export function isDemoCompany(company) {
  return demos.has(company);
}

// Seed through the same save and approval code as the editor, then close the
// temporary database. Return only the requested company's approved examples.
export function sampleApprovals(company) {
  const demo = demos.get(company);
  if (!demo) return [];
  const { owner, businessName, color, tradeId, services } = demo;
  const office = openDemoStore(owner, company);
  try {
    const base = office.read(owner, company).draft;
    return services.map(
      ([serviceId, templateId, feeCents, visitType, rule]) => {
        const template = getTemplate(tradeId, templateId);
        const draft = {
          ...base,
          businessName,
          color,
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
          owner,
          company,
          { serviceId, expectedRevision: 0, draft },
          serviceId,
        );
        return office.approve(
          owner,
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
      },
    );
  } finally {
    office.close();
  }
}
