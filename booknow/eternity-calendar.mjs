// Internal local preparation only. Running this file prints the office plan
// without starting a listener, obtaining credentials or contacting a provider.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  ETERNITY_TEST_CALENDAR_NAME,
  ETERNITY_TEST_SELECTION,
  openEternityTestOffice,
} from "./eternity-office.mjs";

const require = createRequire(import.meta.url);
const {
  BOOKNOW_CALENDAR_CALLBACK,
  startBookNowCalendarConnection,
} = require("../dist/scheduling/booknow-calendar-connect.js");

function matchesOffice(selection) {
  return Object.entries(ETERNITY_TEST_SELECTION).every(
    ([key, value]) => selection?.[key] === value,
  );
}

// Never derive the Google destination from the current row, display name
// or calendar directory. The trusted caller supplies a separate reviewed target.
export async function startEternityCalendarCheck(settings) {
  const { office, target, client } = settings;
  if (
    Object.keys(settings).some(
      (key) => !["office", "target", "client"].includes(key),
    ) ||
    !matchesOffice(target) ||
    target.purpose !== "dedicated-test"
  ) {
    throw new Error("Calendar check unavailable");
  }
  return startBookNowCalendarConnection({
    office,
    target,
    client,
    calendarName: ETERNITY_TEST_CALENDAR_NAME,
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const office = openEternityTestOffice();
  try {
    const selection = office.selectionForCheck("eternity");
    if (!matchesOffice(selection) || !selection.version)
      throw new Error("Office selection unavailable");
    console.log(
      [
        "Signmons BookNow · Local preparation only",
        "Eternity · Crew 1 · " + selection.timeZone,
        "Test calendar · " + ETERNITY_TEST_CALENDAR_NAME,
        "Callback · " + BOOKNOW_CALENDAR_CALLBACK,
        "Google access unverified. Booking disabled.",
      ].join("\n"),
    );
  } finally {
    office.close();
  }
}
