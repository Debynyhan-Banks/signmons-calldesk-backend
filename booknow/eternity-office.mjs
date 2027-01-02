import { openCalendarFixture } from "./calendar-store.mjs";

// Local identifiers only. The label does not supply a Google ID or prove ownership.
export const ETERNITY_TEST_CALENDAR_NAME = "Eternity-BookNow Test";
export const ETERNITY_TEST_SELECTION = Object.freeze({
  tenantId: "c2a46944-a707-49c6-b544-6d4d6fb509e5",
  company: "eternity",
  crew: "crew-1",
  ownerId: "eternity-test-owner",
  connectionId: "eternity-test-connection",
  calendarId: "eternity-booknow-test",
  timeZone: "America/New_York",
});

export function openEternityTestOffice() {
  return openCalendarFixture(
    ETERNITY_TEST_SELECTION,
    ETERNITY_TEST_CALENDAR_NAME,
  );
}
