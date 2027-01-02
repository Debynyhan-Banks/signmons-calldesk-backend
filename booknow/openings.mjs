// A complete synthetic crew day, including a clock for reproducible checks.
// Existing work includes travel. The request is just a preferred time.
export function sampleSchedule() {
  return {
    company: "cedar-air",
    calendarOwner: "crew-1",
    timeZone: "America/New_York",
    date: "2027-01-05",
    now: "2027-01-05T12:00:00.000Z",
    workStart: "08:00",
    workEnd: "12:00",
    noticeMinutes: 120,
    travelMinutes: 30,
    stepMinutes: 30,
    dailyLimit: 2,
    calendarBusy: [
      { start: "2027-01-05T13:00:00.000Z", end: "2027-01-05T14:00:00.000Z" },
    ],
    officeWork: [
      {
        source: "phone",
        start: "2027-01-05T13:00:00.000Z",
        end: "2027-01-05T14:30:00.000Z",
      },
    ],
    protectedTime: [
      { start: "2027-01-05T16:00:00.000Z", end: "2027-01-05T17:00:00.000Z" },
    ],
    requests: [
      { start: "2027-01-05T14:30:00.000Z", end: "2027-01-05T15:30:00.000Z" },
    ],
  };
}

export { calculateOpenings } from "../src/scheduling/crew-openings.ts";
