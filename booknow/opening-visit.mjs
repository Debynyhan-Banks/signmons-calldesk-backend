// The review page describes one specific, fictional Cedar household. Nothing
// in the URL, browser storage or confirmation body supplies its booking terms.
import { isDeepStrictEqual } from "node:util";
import { evaluatePreview, sampleApprovals } from "./eligibility-preview.mjs";

const company = "cedar-air";
const query = {
  serviceId: "primary",
  revision: 2,
  zip: "44113",
  addressId: "cedar-home",
  propertyType: "RESIDENTIAL",
  urgency: "STANDARD",
  system: "HEATING",
};
const start = "2027-01-05T14:30:00.000Z";
const end = "2027-01-05T15:30:00.000Z";

function primary(states) {
  const matches = states.filter(
    (row) => row.company === company && row.serviceId === query.serviceId,
  );
  return matches.length === 1 ? matches[0].approved : null;
}

// Compare with the original fixture, never with a new price or duration
// captured by a caller when a store is reopened.
let original;
function unchanged(states) {
  original ??= primary(sampleApprovals(company));
  return isDeepStrictEqual(primary(states), original);
}

function matchesTime(result) {
  return (
    result.decision === "ELIGIBLE" &&
    result.date === start.slice(0, 10) &&
    result.timeZone === "America/New_York" &&
    result.openings.length === 1 &&
    result.openings[0].start === start &&
    result.openings[0].end === end
  );
}

export function canReviewOpening(states, body, result) {
  return (
    isDeepStrictEqual(body, query) && unchanged(states) && matchesTime(result)
  );
}

export function openingVisit(readApprovals, readSchedule) {
  original ??= primary(sampleApprovals(company));
  const { revision, terms } = original;
  const { businessName, serviceName, timeZone, feeCents, calendarOwner } =
    terms;
  if (
    revision !== query.revision ||
    feeCents !== 9900 ||
    terms.durationMinutes !== 60 ||
    calendarOwner !== "crew-1" ||
    timeZone !== "America/New_York"
  )
    throw new Error("Unexpected opening terms");
  const visit = Object.freeze({
    company,
    businessName,
    serviceName,
    revision,
    feeCents,
    start,
    end,
    timeZone,
  });

  function available(prior) {
    if (prior) return false;
    const states = readApprovals();
    if (!unchanged(states))
      throw Object.assign(new Error("Approval changed"), {
        status: 409,
        code: "REVIEW_CHANGED",
      });
    // Re-run the actual eligibility and openings read under the writer lock.
    // Missing capacity must never look like a verified empty day.
    const result = evaluatePreview(
      states,
      company,
      "openings",
      query,
      readSchedule,
    );
    if (result.decision !== "ELIGIBLE")
      throw new Error("Unverified crew opening");
    return matchesTime(result);
  }

  return { visit, crew: calendarOwner, available };
}
