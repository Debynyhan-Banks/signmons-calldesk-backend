import { types } from "node:util";
import {
  matchesCalendarSelection,
  type BookNowCalendarSelection,
  type BookNowCalendarTarget,
} from "./booknow-calendar-binding";
import {
  checkBookNowCalendar,
  type BookNowCalendarConnection,
} from "./booknow-calendar-check";
import {
  isBookNowAvailabilityWindow,
  readGoogleTestFreeBusy,
  type BookNowAvailabilityWindow,
} from "./google-calendar-freebusy-reader";
import { isTestCalendarId } from "./google-calendar-list-reader";

export type BookNowAvailabilityConnection = BookNowCalendarConnection & {
  identity: { email: string; emailVerified: true; subject: string };
  grantedScopes: string;
};

export type BookNowAvailabilityCheckFailureStage =
  | "INITIAL_SELECTION"
  | "SELECTION_CHANGED"
  | "METADATA_CHECK"
  | "FREEBUSY_CHECK"
  | "CHECK_FAILURE";

export type BookNowAvailabilityResult =
  | {
      outcome: "VERIFIED";
      window: BookNowAvailabilityWindow;
      busy: readonly { start: string; end: string }[];
    }
  | {
      outcome: "INELIGIBLE" | "UNAVAILABLE" | "STALE" | "MISMATCH";
      failureStage: BookNowAvailabilityCheckFailureStage;
    };

const selectionKeys = [
  "tenantId",
  "company",
  "crew",
  "ownerId",
  "connectionId",
  "calendarId",
  "version",
  "timeZone",
] as const;
const targetKeys = [
  ...selectionKeys,
  "purpose",
  "googleCalendarId",
  "dataOwner",
] as const;
const connectionKeys = [
  "tenantId",
  "ownerId",
  "connectionId",
  "send",
  "identity",
  "grantedScopes",
] as const;
const identityKeys = ["email", "emailVerified", "subject"] as const;
const windowKeys = ["timeMin", "timeMax"] as const;
const expectedScopes = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.freebusy",
];

function ownData<T>(value: unknown, keys: readonly string[]): T | null {
  if (!value || typeof value !== "object" || types.isProxy(value)) return null;
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).length !== keys.length) return null;
  const copy: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(descriptors, key)
      ?.value as PropertyDescriptor | undefined;
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor))
      return null;
    copy[key] = descriptor.value as unknown;
  }
  return Object.freeze(copy) as T;
}

function exactGrant(scope: unknown): boolean {
  if (typeof scope !== "string") return false;
  const granted = scope
    .split(" ")
    .map((name) =>
      name === "https://www.googleapis.com/auth/userinfo.email"
        ? "email"
        : name,
    );
  return (
    granted.length === expectedScopes.length &&
    expectedScopes.every((name) => granted.includes(name))
  );
}

function sameFields<T extends object>(
  a: T | null,
  b: T,
  keys: readonly (keyof T)[],
): boolean {
  return a !== null && keys.every((key) => a[key] === b[key]);
}

// Private and unregistered: the caller independently supplies the reviewed test
// target, verified identity/grant evidence and authoritative office selection.
export async function checkBookNowAvailability(
  target: BookNowCalendarTarget,
  current: () => BookNowCalendarSelection | null,
  connection: BookNowAvailabilityConnection,
  window: BookNowAvailabilityWindow,
): Promise<BookNowAvailabilityResult> {
  try {
    const expected = ownData<BookNowCalendarTarget>(target, targetKeys);
    const bound = ownData<BookNowAvailabilityConnection>(
      connection,
      connectionKeys,
    );
    const interval = ownData<BookNowAvailabilityWindow>(window, windowKeys);
    const identity = ownData<BookNowAvailabilityConnection["identity"]>(
      bound?.identity,
      identityKeys,
    );
    if (
      !expected ||
      !bound ||
      !interval ||
      !identity ||
      !isTestCalendarId(expected.googleCalendarId) ||
      !isBookNowAvailabilityWindow(interval) ||
      !exactGrant(bound.grantedScopes) ||
      typeof bound.send !== "function" ||
      types.isProxy(bound.send) ||
      typeof current !== "function" ||
      types.isProxy(current) ||
      identity.email !== expected.dataOwner ||
      identity.emailVerified !== true ||
      typeof identity.subject !== "string" ||
      identity.subject.length === 0 ||
      /[^!-~]/.test(identity.subject) ||
      bound.tenantId !== expected.tenantId ||
      bound.ownerId !== expected.ownerId ||
      bound.connectionId !== expected.connectionId
    )
      return { outcome: "INELIGIBLE", failureStage: "INITIAL_SELECTION" };

    let stale = false;
    function selectedNow(): BookNowCalendarSelection | null {
      if (stale) return null;
      const selected = ownData<BookNowCalendarSelection>(
        current(),
        selectionKeys,
      );
      const freshConnection = ownData<BookNowAvailabilityConnection>(
        connection,
        connectionKeys,
      );
      const freshIdentity = ownData<BookNowAvailabilityConnection["identity"]>(
        freshConnection?.identity,
        identityKeys,
      );
      stale = !(
        matchesCalendarSelection(expected!, selected) &&
        sameFields(
          ownData<BookNowCalendarTarget>(target, targetKeys),
          expected!,
          targetKeys,
        ) &&
        sameFields(freshConnection, bound!, connectionKeys) &&
        sameFields(freshIdentity, identity!, identityKeys) &&
        sameFields(
          ownData<BookNowAvailabilityWindow>(window, windowKeys),
          interval!,
          windowKeys,
        )
      );
      return stale ? null : selected;
    }

    if (!selectedNow())
      return { outcome: "INELIGIBLE", failureStage: "INITIAL_SELECTION" };
    const transport: BookNowCalendarConnection = Object.freeze({
      tenantId: bound.tenantId,
      ownerId: bound.ownerId,
      connectionId: bound.connectionId,
      send: (url: string, init: RequestInit) => {
        if (!selectedNow())
          return Promise.reject(new Error("Availability unavailable"));
        return Reflect.apply(bound.send, connection, [url, init]);
      },
    });
    const metadata = await checkBookNowCalendar(
      expected,
      selectedNow,
      transport,
    );
    if (!selectedNow())
      return { outcome: "STALE", failureStage: "SELECTION_CHANGED" };
    if (metadata.outcome !== "MATCHED")
      return { outcome: metadata.outcome, failureStage: "METADATA_CHECK" };
    const busy = await readGoogleTestFreeBusy(
      expected.googleCalendarId,
      interval,
      transport.send,
    );
    if (!selectedNow())
      return { outcome: "STALE", failureStage: "SELECTION_CHANGED" };
    if (busy === null)
      return { outcome: "UNAVAILABLE", failureStage: "FREEBUSY_CHECK" };
    return {
      outcome: "VERIFIED",
      window: { timeMin: interval.timeMin, timeMax: interval.timeMax },
      busy,
    };
  } catch {
    return { outcome: "UNAVAILABLE", failureStage: "CHECK_FAILURE" };
  }
}
