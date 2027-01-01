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

function after(iso, minutes) {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString();
}

// Each example is an independent crew day during Eastern standard time.
function crewDay(records, days, extraBusy, inbox) {
  const day = sampleSchedule();
  const shift = (value) => after(value, days * 24 * 60);
  day.now = shift(day.now);
  day.date = day.now.slice(0, 10);
  for (const key of ["officeWork", "calendarBusy", "protectedTime", "requests"])
    for (const item of day[key]) {
      item.start = shift(item.start);
      item.end = shift(item.end);
    }
  if (inbox) {
    // Thursday's office offers a 75-minute tune-up and 30 minutes of travel
    // before protected time at 11:15. No request is itself a calendar block.
    day.protectedTime[0].start = "2027-01-21T16:15:00.000Z";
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

export function visitSample(sample) {
  const inbox = sample === "inbox";
  if (!inbox && (!Number.isInteger(sample) || sample < 1 || sample > 9))
    throw new Error("Unknown sample day");
  const days = inbox ? 16 : sample * 7;
  const approval = sampleApprovals(company).find(
    (row) =>
      row.company === company &&
      (inbox
        ? row.approved.terms.templateId === "hvac-tuneup-v1"
        : row.serviceId === "primary"),
  )?.approved;
  const { revision, terms } = approval;
  const { businessName, serviceName, feeCents, timeZone, durationMinutes } =
    terms;
  // The office offers its crew for this request only. Keep the approved
  // service on rule C with no instant booking calendar.
  const calendarOwner = inbox ? "crew-1" : terms.calendarOwner;
  const start = after("2027-01-05T14:30:00.000Z", days * 24 * 60);
  const visit = {
    company,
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
    if (checkEligibility({ company, terms, ...home }) !== required)
      throw new Error("Ineligible sample visit");
    const { openings } = calculateOpenings(
      crewDay(records, days, extraBusy, inbox),
      {
        company,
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
