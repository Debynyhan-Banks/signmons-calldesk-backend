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

// These eight fictional Tuesdays share an approved diagnostic, availability
// policy and Eastern standard time. Each week is an independent exercise.
function crewDay(records, weeks, extraBusy) {
  const day = sampleSchedule();
  const nextWeek = (value) => after(value, weeks * 7 * 24 * 60);
  day.now = nextWeek(day.now);
  day.date = day.now.slice(0, 10);
  for (const key of ["officeWork", "calendarBusy", "protectedTime", "requests"])
    for (const item of day[key]) {
      item.start = nextWeek(item.start);
      item.end = nextWeek(item.end);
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

export function visitSample(weeks) {
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 8)
    throw new Error("Unknown sample day");
  const approval = sampleApprovals(company).find(
    (row) => row.company === company && row.serviceId === "primary",
  )?.approved;
  const { revision, terms } = approval;
  const {
    businessName,
    serviceName,
    feeCents,
    timeZone,
    calendarOwner,
    durationMinutes,
  } = terms;
  const start = after("2027-01-05T14:30:00.000Z", weeks * 7 * 24 * 60);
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
    if (checkEligibility({ company, terms, ...home }) !== "ELIGIBLE")
      throw new Error("Ineligible sample visit");
    const { openings } = calculateOpenings(crewDay(records, weeks, extraBusy), {
      company,
      calendarOwner,
      timeZone,
      durationMinutes,
    });
    return openings.some(
      (slot) => slot.start === start && slot.end === visit.end,
    );
  }

  return { visit: Object.freeze(visit), crew: calendarOwner, available };
}
