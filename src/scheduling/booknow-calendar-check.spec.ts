import {
  type BookNowCalendarConnection,
  checkBookNowCalendar,
} from "./booknow-calendar-check";
import type { BookNowCalendarTarget } from "./booknow-calendar-binding";

function fixture() {
  const selection = {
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
    googleCalendarId: "test123@group.calendar.google.com",
    dataOwner: "operator@example.invalid",
  };
  const metadata = {
    kind: "calendar#calendarListEntry",
    id: target.googleCalendarId,
    dataOwner: target.dataOwner,
    timeZone: target.timeZone,
    accessRole: "owner",
  };
  const read = jest.fn(() => selection);
  const send = jest.fn(() => Promise.resolve(Response.json(metadata)));
  const connection: BookNowCalendarConnection = { ...selection, send };
  const check = () => checkBookNowCalendar(target, read, connection);
  return { check, target, selection, read, send, connection };
}

describe("BookNow calendar metadata check", () => {
  it("returns only the verdict and checks the office twice around one request", async () => {
    const { check, read, send } = fixture();
    await expect(check()).resolves.toEqual({ outcome: "MATCHED" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
    const [first, last] = read.mock.invocationCallOrder;
    expect(first).toBeLessThan(send.mock.invocationCallOrder[0]);
    expect(last).toBeGreaterThan(send.mock.invocationCallOrder[0]);
  });

  it("skips the lookup when the target, selection or transport is unsuitable", async () => {
    for (const change of [
      ({ target }: ReturnType<typeof fixture>) => {
        target.googleCalendarId = "primary";
      },
      ({ connection }: ReturnType<typeof fixture>) => {
        connection.tenantId = "different";
      },
      ({ selection }: ReturnType<typeof fixture>) => {
        selection.timeZone = "America/Chicago";
      },
    ]) {
      const f = fixture();
      change(f);
      await expect(f.check()).resolves.toEqual({ outcome: "INELIGIBLE" });
      expect(f.send).not.toHaveBeenCalled();
    }
  });

  it("rejects changes to the target or connection while awaiting a response", async () => {
    const changes: ((f: ReturnType<typeof fixture>) => void)[] = [
      ({ target }) => {
        target.dataOwner = "other@example.invalid";
      },
      ({ target }) => {
        target.googleCalendarId = "other@group.calendar.google.com";
      },
      ({ connection }) => {
        connection.ownerId = "other";
      },
      ({ connection }) => {
        connection.send = () => Promise.resolve(Response.json({}));
      },
      ({ selection, target }) => {
        selection.version = target.version =
          "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      },
    ];
    for (const change of changes) {
      const f = fixture();
      const result = f.check();
      change(f);
      await expect(result).resolves.toEqual({ outcome: "STALE" });
      expect(f.send).toHaveBeenCalledTimes(1);
    }
  });

  it("withholds provider replies and office errors and never retries", async () => {
    const { check, read, send, selection } = fixture();
    send.mockResolvedValueOnce(Response.json({ private: "sample" }));
    await expect(check()).resolves.toEqual({ outcome: "MISMATCH" });
    send.mockRejectedValueOnce(new Error("private details"));
    await expect(check()).resolves.toEqual({ outcome: "UNAVAILABLE" });
    read.mockReturnValueOnce(selection).mockImplementationOnce(() => {
      throw new Error("private details");
    });
    await expect(check()).resolves.toEqual({ outcome: "UNAVAILABLE" });
    expect(send).toHaveBeenCalledTimes(3);
  });
});
