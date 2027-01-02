import {
  type BookNowCalendarSelection,
  type BookNowCalendarTarget,
  matchesCalendarMetadata,
  matchesCalendarSelection,
} from "./booknow-calendar-binding";
import {
  isTestCalendarId,
  readGoogleTestCalendar,
} from "./google-calendar-list-reader";

export type BookNowCalendarConnection = Pick<
  BookNowCalendarSelection,
  "tenantId" | "ownerId" | "connectionId"
> & {
  send: (url: string, init: RequestInit) => Promise<Response>;
};

type Outcome = "MATCHED" | "MISMATCH" | "INELIGIBLE" | "UNAVAILABLE" | "STALE";

// Unregistered. The reviewed target and bound transport must come from the
// server independently of the current office selection. A metadata match is
// never a booking permission or a reusable receipt.
export async function checkBookNowCalendar(
  target: BookNowCalendarTarget,
  current: () => BookNowCalendarSelection | null,
  connection: BookNowCalendarConnection,
): Promise<{ outcome: Outcome }> {
  try {
    const expected = { ...target };
    const send = connection?.send;
    function stillSelected() {
      return (
        matchesCalendarSelection(expected, current()) &&
        matchesCalendarSelection(expected, target) &&
        target.purpose === expected.purpose &&
        target.googleCalendarId === expected.googleCalendarId &&
        target.dataOwner === expected.dataOwner &&
        connection.tenantId === expected.tenantId &&
        connection.ownerId === expected.ownerId &&
        connection.connectionId === expected.connectionId &&
        connection.send === send
      );
    }

    if (
      typeof send !== "function" ||
      !isTestCalendarId(expected.googleCalendarId) ||
      !stillSelected()
    )
      return { outcome: "INELIGIBLE" };

    const entry = await readGoogleTestCalendar(
      expected.googleCalendarId,
      send.bind(connection),
    );
    if (!stillSelected()) return { outcome: "STALE" };
    if (!entry) return { outcome: "UNAVAILABLE" };
    return {
      outcome: matchesCalendarMetadata(expected, entry)
        ? "MATCHED"
        : "MISMATCH",
    };
  } catch {
    return { outcome: "UNAVAILABLE" };
  }
}
