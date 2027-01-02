// Private disposable scheduling review only. No account or credential inputs,
// listener, provider, booking, or shared sample office. All times are fictional.
import { pathToFileURL } from "node:url";
import { openEternityTestOffice } from "./eternity-office.mjs";
import { projectEternityOpenings } from "./eternity-scheduling.mjs";
import { sampleSchedule } from "./openings.mjs";

const date = "2027-01-05";
const asOf = "2027-01-05T12:00:00.000Z";
const observed = "2027-01-05T11:59:30.000Z";
const scenarios = Object.freeze([
  "available",
  "travel-busy",
  "missing",
  "failed",
  "foreign",
  "stale",
]);

function syntheticReviewedTarget(selection) {
  // The independently reviewed fixture identifiers are explicit fictional
  // values. Do not derive a provider destination from the local label.
  return Object.freeze({
    ...selection,
    purpose: "dedicated-test",
    source: "synthetic-fixture",
    fixtureCalendarId: "fixture-calendar-a",
    fixtureDataOwner: "calendar-owner@example.invalid",
  });
}

function syntheticVisit(selection) {
  return Object.freeze({
    company: selection.company,
    serviceId: "primary",
    revision: 2,
    terms: Object.freeze({
      rule: "A",
      requestContact: null,
      visitType: "service",
      tradeId: "hvac",
      templateId: "diagnostic-v1",
      feeCents: 0,
      durationMinutes: 60,
      calendarOwner: selection.crew,
      timeZone: selection.timeZone,
      zip: "00000",
    }),
    address: Object.freeze({
      company: selection.company,
      id: "fixture-property",
      label: "Fictional test property",
      zip: "00000",
      propertyType: "RESIDENTIAL",
      verified: true,
    }),
    urgency: "STANDARD",
    system: "HEATING",
  });
}

function syntheticDay(selection, scenario) {
  // Explicitly adapt a known fictional complete day, never a live or saved
  // office. The only candidate fits from 9:30 to 10:30 Eastern and releases
  // the crew at 11. A one-minute busy block during travel removes it.
  const schedule = {
    ...sampleSchedule(),
    company: selection.company,
    calendarOwner: selection.crew,
    timeZone: selection.timeZone,
    date,
    now: asOf,
  };
  if (scenario === "travel-busy") {
    schedule.calendarBusy.push({
      start: "2027-01-05T15:45:00.000Z",
      end: "2027-01-05T15:46:00.000Z",
    });
  }
  for (const field of [
    "calendarBusy",
    "officeWork",
    "protectedTime",
    "requests",
  ]) {
    schedule[field] = Object.freeze(
      schedule[field].map((interval) => Object.freeze(interval)),
    );
  }
  return Object.freeze(schedule);
}

export function runEternitySchedulingDemo(scenario = "available") {
  if (!scenarios.includes(scenario))
    throw new Error("Unknown fictional scenario");

  const office = openEternityTestOffice();
  try {
    const selection = office.selectionForCheck("eternity");
    if (!selection) throw new Error("Fictional office unavailable");
    const target = syntheticReviewedTarget(selection);
    // The snapshot fixture owns a separate target value; it never copies
    // its claimed binding out of the reader's request.
    const snapshotTarget = Object.freeze({
      ...syntheticReviewedTarget(selection),
      ...(scenario === "foreign" && {
        fixtureCalendarId: "fixture-calendar-b",
      }),
    });
    const schedule = syntheticDay(selection, scenario);
    return projectEternityOpenings({
      office,
      target,
      visit: syntheticVisit(selection),
      date,
      asOf,
      readSnapshot() {
        if (scenario === "missing") return null;
        if (scenario === "failed") throw new Error("Fictional source failed");
        return Object.freeze({
          source: "synthetic-fixture",
          target: snapshotTarget,
          observedAt:
            scenario === "stale" ? "2027-01-05T11:58:59.000Z" : observed,
          schedule,
        });
      },
    });
  } finally {
    office.close();
  }
}

function display(result) {
  // Only present calculated times or a known safe result label; never print
  // the snapshot, reviewed target, private office or raw error.
  if (result.decision === "AVAILABLE") {
    const format = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      minute: "2-digit",
    });
    return (
      "AVAILABLE · " +
      result.openings
        .map(
          ({ start, end }) =>
            format.format(new Date(start)) +
            " – " +
            format.format(new Date(end)) +
            " Eastern",
        )
        .join(", ")
    );
  }
  if (result.decision === "NO_OPENINGS") return "NO_OPENINGS · checked busy";
  if (result.decision === "UNAVAILABLE")
    return "UNAVAILABLE · capacity not verified";
  throw new Error("Fictional result unavailable");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 2) {
    console.error("No arguments accepted for the synthetic review.");
    process.exitCode = 2;
  } else {
    try {
      console.log(
        [
          "Signmons BookNow · SYNTHETIC private scheduling review",
          "Fictional day: January 5, 2027 · Eastern",
          ...scenarios.map(
            (scenario) =>
              scenario + ": " + display(runEternitySchedulingDemo(scenario)),
          ),
          "Booking DISABLED · no Google access or real office schedule.",
        ].join("\n"),
      );
    } catch {
      console.error(
        "Synthetic scheduling review unavailable. Booking DISABLED.",
      );
      process.exitCode = 1;
    }
  }
}
