import {
  type BookNowCalendarSelection,
  type BookNowCalendarTarget,
  matchesCalendarMetadata,
  matchesCalendarSelection,
} from "./booknow-calendar-binding";

const selection: BookNowCalendarSelection = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  company: "cedar-air",
  crew: "crew-1",
  ownerId: "cedar-calendar-owner",
  connectionId: "cedar-connection",
  calendarId: "cedar-main",
  version: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  timeZone: "America/New_York",
};
const target: BookNowCalendarTarget = {
  ...selection,
  purpose: "dedicated-test",
  googleCalendarId: "cedar-test@group.calendar.google.com",
  dataOwner: "test-office@example.com",
};
const entry = {
  kind: "calendar#calendarListEntry",
  id: target.googleCalendarId,
  dataOwner: target.dataOwner,
  timeZone: target.timeZone,
  accessRole: "writer",
};

describe("BookNow dedicated test calendar", () => {
  it("requires the same current office, crew, connection and saved selection", () => {
    expect(matchesCalendarSelection(target, selection)).toBe(true);
    expect(matchesCalendarSelection(target, null)).toBe(false);
    for (const change of [
      { tenantId: "22222222-2222-4222-8222-222222222222" },
      { company: "maple-air" },
      { crew: "crew-2" },
      { ownerId: "maple-calendar-owner" },
      { connectionId: "maple-connection" },
      { calendarId: "cedar-overflow" },
      { calendarId: target.googleCalendarId },
      { version: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
      { timeZone: "America/Chicago" },
    ])
      expect(
        matchesCalendarSelection(target, { ...selection, ...change }),
      ).toBe(false);
  });

  it("rejects matching but incomplete or malformed inputs before metadata can qualify", () => {
    for (const change of [
      { purpose: "production" },
      { tenantId: "not-a-tenant" },
      { version: "aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa" },
      { company: "" },
      { ownerId: null },
      { connectionId: " " },
      { crew: "crew-1 " },
      { calendarId: " cedar-main" },
      { googleCalendarId: "" },
      { dataOwner: "test-office" },
      { dataOwner: " test-office@example.com" },
      { timeZone: "UTC" },
    ]) {
      const invalid = { ...target, ...change } as BookNowCalendarTarget;
      expect(matchesCalendarSelection(invalid, invalid)).toBe(false);
      expect(
        matchesCalendarMetadata(invalid, {
          ...entry,
          id: invalid.googleCalendarId,
          timeZone: invalid.timeZone,
          dataOwner: invalid.dataOwner,
        }),
      ).toBe(false);
    }
  });

  it("accepts only matching secondary entries with access to private events", () => {
    expect(matchesCalendarMetadata(target, entry)).toBe(true);
    expect(
      matchesCalendarMetadata(target, {
        ...entry,
        accessRole: "owner",
        primary: false,
        deleted: false,
      }),
    ).toBe(true);
    for (const accessRole of [
      "reader",
      "writerWithoutPrivateAccess",
      "freeBusyReader",
      "",
      null,
    ])
      expect(matchesCalendarMetadata(target, { ...entry, accessRole })).toBe(
        false,
      );
  });

  it("does not infer data ownership, identity or status from other fields", () => {
    for (const body of [
      null,
      "calendar#calendarListEntry",
      [entry],
      {},
      { ...entry, kind: "calendar#calendar" },
      { ...entry, id: "primary" },
      { ...entry, id: selection.calendarId },
      { ...entry, dataOwner: "other@example.com", accessRole: "owner" },
      { ...entry, dataOwner: undefined, accessRole: "owner" },
      { ...entry, timeZone: "America/Denver" },
      { ...entry, primary: true },
      { ...entry, primary: "false" },
      { ...entry, primary: null },
      { ...entry, deleted: true },
      { ...entry, deleted: 0 },
      { ...entry, deleted: undefined },
    ])
      expect(matchesCalendarMetadata(target, body)).toBe(false);
  });
});
