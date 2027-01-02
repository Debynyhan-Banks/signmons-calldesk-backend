import { sampleApprovals } from "./eligibility-preview.mjs";
import { checkEligibility } from "./eligibility.mjs";
import { calculateOpenings, sampleSchedule } from "./openings.mjs";

const company = "cedar-air";
const home = {
  zip: "44113",
  addressId: "cedar-home",
  propertyType: "RESIDENTIAL",
  urgency: "STANDARD",
  system: "HEATING",
};
const mapleHome = { ...home, zip: "60601", addressId: "maple-home" };

function after(iso, minutes) {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString();
}

// The two comparison visits are in January. Maple's Central crew starts
// one hour later in UTC than the same local shift at Cedar.
function crewDay(records, days, extraBusy, inbox, office = company) {
  const day = sampleSchedule();
  const maple = office === "maple-air";
  if (maple) {
    day.company = office;
    day.timeZone = "America/Chicago";
  }
  const shift = (value) => after(value, days * 24 * 60 + (maple ? 60 : 0));
  day.now = shift(day.now);
  day.date = day.now.slice(0, 10);
  for (const key of ["officeWork", "calendarBusy", "protectedTime", "requests"])
    for (const item of day[key]) {
      item.start = shift(item.start);
      item.end = shift(item.end);
    }
  if (inbox) {
    // The 75-minute tune-up ends at 10:45 Eastern. Maple's 90-minute
    // diagnostic ends at 11:00 Central. Each needs 30 minutes of travel.
    day.protectedTime[0].start = maple
      ? "2027-01-21T17:30:00.000Z"
      : "2027-01-21T16:15:00.000Z";
    day.requests = [];
  }
  day.calendarBusy.push(...extraBusy);
  if (records) {
    const { job, event } = records;
    day.calendarBusy.push({ start: event.start, end: event.end });
    day.officeWork.push({
      source: "online",
      start: job.start,
      end: after(job.end, day.travelMinutes),
    });
  }
  return day;
}

const officeDays = 23;

function approvedService(inbox) {
  return sampleApprovals(company).find(
    (row) =>
      row.company === company &&
      (inbox
        ? row.approved.terms.templateId === "hvac-tuneup-v1"
        : row.serviceId === "primary"),
  )?.approved;
}

// The phone job already occupies this crew's morning. Its dispatch block
// includes travel, while the office shows the on-site time only.
export function dayFixtures() {
  const { visit } = visitSample("day");
  const day = crewDay(null, officeDays, [], false);
  const phone = day.officeWork.find((item) => item.source === "phone");
  const { terms } = approvedService(true);
  if (checkEligibility({ company, terms, ...home }) !== "OFFICE_REVIEW")
    throw new Error("Unverified office request");
  return {
    existing: {
      ...visit,
      reference: "BN-A1000001",
      customer: "Jordan M.",
      source: phone.source,
      start: phone.start,
      end: after(phone.end, -day.travelMinutes),
    },
    waiting: {
      reference: "RQ-301",
      customer: "Sam T.",
      source: "website",
      serviceName: terms.serviceName,
      feeCents: terms.feeCents,
      contact: "Maya Chen",
      due: day.date + "T22:00:00.000Z",
    },
  };
}

export function visitSample(sample) {
  const inbox = sample === "inbox";
  if (
    !inbox &&
    sample !== "day" &&
    (!Number.isInteger(sample) || sample < 1 || sample > 9)
  )
    throw new Error("Unknown sample day");
  const days = inbox ? 16 : sample === "day" ? officeDays : sample * 7;
  return approvedVisit(approvedService(inbox), days, inbox);
}

// Reuse the same address, crew, travel allowance and availability checks for
// a service approved through the local editor. Each rule has one fixture day.
export function journeyVisit(approval, office = company) {
  const inbox = approval.terms.rule === "C";
  if (office !== company && !(office === "maple-air" && inbox))
    throw new Error("Unknown journey office");
  return approvedVisit(approval, inbox ? 16 : 7, inbox, office);
}

// Rebuild the later crew day from the same saved terms and address. This
// runs eligibility and travel checks again when the homeowner accepts.
export function rescheduleVisit(approval) {
  if (approval.terms.rule !== "A")
    throw new Error("Only the direct diagnostic can move");
  return approvedVisit(approval, 14, false);
}

function approvedVisit({ revision, terms }, days, inbox, office = company) {
  const { businessName, serviceName, feeCents, timeZone, durationMinutes } =
    terms;
  const maple = office === "maple-air";
  const household = maple ? mapleHome : home;
  // The office offers its crew for this request only. Keep the approved
  // service on rule C with no instant booking calendar.
  const calendarOwner = inbox ? "crew-1" : terms.calendarOwner;
  const start = after(
    "2027-01-05T14:30:00.000Z",
    days * 24 * 60 + (maple ? 60 : 0),
  );
  const visit = {
    company: office,
    businessName,
    serviceName,
    revision,
    feeCents,
    start,
    end: after(start, durationMinutes),
    timeZone,
  };

  function available(records, extraBusy = []) {
    const required = inbox ? "OFFICE_REVIEW" : "ELIGIBLE";
    if (checkEligibility({ company: office, terms, ...household }) !== required)
      throw new Error("Ineligible sample visit");
    const { openings } = calculateOpenings(
      crewDay(records, days, extraBusy, inbox, office),
      {
        company: office,
        calendarOwner,
        timeZone,
        durationMinutes,
      },
    );
    return openings.some(
      (slot) => slot.start === start && slot.end === visit.end,
    );
  }

  return { visit: Object.freeze(visit), crew: calendarOwner, available };
}
