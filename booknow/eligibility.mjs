import { getTemplate } from "./setup-catalog.mjs";

// Local examples only. ZIP coverage and address confirmation are separate checks.
// Keep the confirmed property type on the server, even when users edit the form.
const addresses = [
  {
    company: "cedar-air",
    zip: "44113",
    id: "cedar-home",
    label: "101 Sample Lane · Residential",
    propertyType: "RESIDENTIAL",
  },
  {
    company: "cedar-air",
    zip: "44113",
    id: "cedar-shop",
    label: "202 Sample Plaza · Commercial",
    propertyType: "COMMERCIAL",
  },
  {
    company: "cedar-air",
    zip: "44113",
    id: "cedar-managed",
    label: "303 Sample Ct #4 · Managed",
    propertyType: "MANAGED",
  },
  {
    company: "cedar-air",
    zip: "44113",
    id: "cedar-unknown",
    label: "404 Sample Way · Unconfirmed",
    propertyType: null,
  },
  {
    company: "maple-air",
    zip: "60601",
    id: "maple-home",
    label: "505 Sample Lane · Residential",
    propertyType: "RESIDENTIAL",
  },
  {
    company: "oak-valley",
    zip: "44113",
    id: "oak-home",
    label: "606 Sample Oak · Residential",
    propertyType: "RESIDENTIAL",
  },
  {
    company: "clover-pest",
    zip: "44113",
    id: "clover-home",
    label: "707 Sample Elm · Residential",
    propertyType: "RESIDENTIAL",
  },
];

// The sample crew has a narrower capability than SchedulingService allows.
// The same crew ID at another company conveys no qualification.
const crew = {
  company: "cedar-air",
  id: "crew-1",
  timeZone: "America/New_York",
  tradeId: "hvac",
  templateId: "diagnostic-v1",
};

function area(company, zip) {
  return addresses.filter(
    (item) => item.company === company && item.zip === zip,
  );
}

export function addressesFor(company, zip) {
  return area(company, zip).map(({ id, label }) => ({ id, label }));
}

function isZip(value) {
  return typeof value === "string" && /^[0-9]{5}$/.test(value);
}

export function zipDecision(company, terms, zip) {
  if (!isZip(terms?.zip)) return "ADDRESS_UNVERIFIED";
  if (!isZip(zip) || zip !== terms.zip) return "OUT_OF_AREA";
  return area(company, zip).length ? "ADDRESS_REQUIRED" : "ADDRESS_UNVERIFIED";
}

// The server supplies the latest approved terms from the selected office.
// No answer, display name or matching ZIP can assign a service to a crew.
export function checkEligibility(input) {
  const { company, terms, zip, addressId, propertyType, urgency, system } =
    input ?? {};
  if (!terms) return "TERMS_UNAVAILABLE";
  const coverage = zipDecision(company, terms, zip);
  if (coverage !== "ADDRESS_REQUIRED") return coverage;
  const address = area(company, zip).find((item) => item.id === addressId);
  if (!address?.propertyType) return "ADDRESS_UNVERIFIED";
  if (propertyType !== address.propertyType) return "PROPERTY_MISMATCH";
  if (propertyType !== "RESIDENTIAL") return "PROPERTY_UNSUPPORTED";
  if (urgency === "URGENT") return "URGENT";
  if (urgency !== "STANDARD") return "SERVICE_UNSUPPORTED";

  if (
    !getTemplate(terms.tradeId, terms.templateId) ||
    !["service", "estimate"].includes(terms.visitType) ||
    !Number.isInteger(terms.feeCents) ||
    terms.feeCents < 0 ||
    terms.feeCents > 999999 ||
    !Number.isInteger(terms.durationMinutes) ||
    terms.durationMinutes < 15 ||
    terms.durationMinutes > 480 ||
    terms.durationMinutes % 15 !== 0
  )
    return "TERMS_UNAVAILABLE";
  if (
    terms.tradeId === "hvac"
      ? !["HEATING", "COOLING"].includes(system)
      : system !== "OTHER"
  )
    return "SERVICE_UNSUPPORTED";

  if (terms.rule === "C")
    return terms.requestContact === "office" && terms.calendarOwner === null
      ? "OFFICE_REVIEW"
      : "TERMS_UNAVAILABLE";
  if (terms.rule !== "A" || terms.requestContact !== null)
    return "TERMS_UNAVAILABLE";
  if (
    terms.visitType !== "service" ||
    terms.tradeId !== crew.tradeId ||
    terms.templateId !== crew.templateId
  )
    return "SERVICE_UNSUPPORTED";
  if (
    crew.company !== company ||
    crew.id !== terms.calendarOwner ||
    crew.timeZone !== terms.timeZone
  )
    return "CREW_UNAVAILABLE";

  // Only eligibility is established. No opening, hold or booking is created.
  return "ELIGIBLE";
}
