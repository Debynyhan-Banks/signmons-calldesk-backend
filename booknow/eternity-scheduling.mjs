// Private synthetic G03 fixture adapter only. No HTTP entry, provider,
// credentials, saved booking, calendar operation or production connection.
import { types } from "node:util";
import { ETERNITY_TEST_SELECTION } from "./eternity-office.mjs";
import { getBookNowOpenings } from "../src/scheduling/crew-openings.ts";

const localSource = "synthetic-fixture";
const maxAge = 60_000;
const unavailable = Object.freeze({
  decision: "UNAVAILABLE",
  code: "SCHEDULE_UNAVAILABLE",
});
const selectionKeys = [...Object.keys(ETERNITY_TEST_SELECTION), "version"];
const targetKeys = [
  ...selectionKeys,
  "purpose",
  "source",
  "fixtureCalendarId",
  "fixtureDataOwner",
];
const visitKeys = [
  "company",
  "serviceId",
  "revision",
  "terms",
  "address",
  "urgency",
  "system",
];
const termKeys = [
  "rule",
  "requestContact",
  "visitType",
  "tradeId",
  "templateId",
  "feeCents",
  "durationMinutes",
  "calendarOwner",
  "timeZone",
  "zip",
];
const addressKeys = [
  "company",
  "id",
  "label",
  "zip",
  "propertyType",
  "verified",
];
const scheduleKeys = [
  "company",
  "calendarOwner",
  "timeZone",
  "date",
  "now",
  "workStart",
  "workEnd",
  "noticeMinutes",
  "travelMinutes",
  "stepMinutes",
  "dailyLimit",
  "calendarBusy",
  "officeWork",
  "protectedTime",
  "requests",
];

function requireValid(condition) {
  if (!condition) throw new Error("Schedule unavailable");
}

function plain(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !types.isProxy(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

function ownData(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  requireValid(field?.enumerable && Object.hasOwn(field, "value"));
  return field.value;
}

// Copy only data descriptors, never invoke getters, toJSON, iterators or
// custom prototypes when building the private input records.
function exactRecord(value, keys) {
  requireValid(plain(value));
  const own = Reflect.ownKeys(value);
  requireValid(
    own.length === keys.length && keys.every((key) => own.includes(key)),
  );
  return Object.fromEntries(keys.map((key) => [key, ownData(value, key)]));
}

function sameFields(a, b, keys) {
  return keys.every((key) => a[key] === b[key]);
}

function sameVisit(a, b) {
  return (
    sameFields(
      a,
      b,
      visitKeys.filter((key) => key !== "terms" && key !== "address"),
    ) &&
    sameFields(a.terms, b.terms, termKeys) &&
    sameFields(a.address, b.address, addressKeys)
  );
}

function canonicalUtc(value, milliseconds = true) {
  requireValid(
    typeof value === "string" &&
      (milliseconds
        ? /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
        : /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/
      ).test(value) &&
      !/\s/.test(value),
  );
  const timestamp = Date.parse(value);
  requireValid(
    Number.isFinite(timestamp) &&
      new Date(timestamp).toISOString() ===
        value.replace(/(T\d\d:\d\d:\d\d)Z$/, "$1.000Z"),
  );
  return timestamp;
}

function validDate(date) {
  requireValid(
    typeof date === "string" &&
      /^\d{4}-\d\d-\d\d$/.test(date) &&
      !/\s/.test(date),
  );
  canonicalUtc(date + "T00:00:00.000Z");
}

function reviewedTarget(input) {
  const target = exactRecord(input, targetKeys);
  requireValid(
    Object.entries(ETERNITY_TEST_SELECTION).every(
      ([key, value]) => target[key] === value,
    ) &&
      typeof target.version === "string" &&
      !/\s/.test(target.version) &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        target.version,
      ) &&
      target.purpose === "dedicated-test" &&
      target.source === localSource &&
      typeof target.fixtureCalendarId === "string" &&
      target.fixtureCalendarId.length <= 128 &&
      !/\s/.test(target.fixtureCalendarId) &&
      /^fixture-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(target.fixtureCalendarId) &&
      typeof target.fixtureDataOwner === "string" &&
      target.fixtureDataOwner.length <= 254 &&
      !/\s/.test(target.fixtureDataOwner) &&
      /^[a-z0-9]+(?:[._-][a-z0-9]+)*@example\.invalid$/.test(
        target.fixtureDataOwner,
      ),
  );
  return Object.freeze(target);
}

function readMethod(office) {
  requireValid(plain(office));
  const keys = Reflect.ownKeys(office);
  requireValid(
    keys.includes("selectionForCheck") &&
      keys.every((key) =>
        ["selectionForCheck", "close", "disconnect"].includes(key),
      ),
  );
  for (const key of keys) {
    const method = ownData(office, key);
    requireValid(typeof method === "function" && !types.isProxy(method));
  }
  return ownData(office, "selectionForCheck");
}

function currentSelection(office, read, target) {
  requireValid(readMethod(office) === read);
  const current = exactRecord(
    Reflect.apply(read, office, [target.company]),
    selectionKeys,
  );
  requireValid(
    readMethod(office) === read && sameFields(current, target, selectionKeys),
  );
}

function reviewedVisit(input, target) {
  const visit = exactRecord(input, visitKeys);
  const terms = exactRecord(visit.terms, termKeys);
  const address = exactRecord(visit.address, addressKeys);
  // This scope is only the fixed approved synthetic office fixture:
  // calendar-store.mjs seeds the diagnostic approval, with revision 2,
  // zero fee and ZIP 00000. No merchant terms can enter this adapter.
  // The shared scheduler retains the actual capacity computation.
  requireValid(
    visit.company === target.company &&
      visit.serviceId === "primary" &&
      visit.revision === 2 &&
      visit.urgency === "STANDARD" &&
      ["HEATING", "COOLING"].includes(visit.system) &&
      terms.rule === "A" &&
      terms.requestContact === null &&
      terms.visitType === "service" &&
      terms.tradeId === "hvac" &&
      terms.templateId === "diagnostic-v1" &&
      terms.feeCents === 0 &&
      terms.durationMinutes === 60 &&
      terms.calendarOwner === target.crew &&
      terms.timeZone === target.timeZone &&
      terms.zip === "00000" &&
      address.company === target.company &&
      address.zip === terms.zip &&
      address.propertyType === "RESIDENTIAL" &&
      address.verified === true &&
      address.label === "Fictional test property" &&
      typeof address.id === "string" &&
      address.id.length <= 128 &&
      !/\s/.test(address.id) &&
      /^fixture-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(address.id),
  );
  return Object.freeze({
    ...visit,
    terms: Object.freeze(terms),
    address: Object.freeze(address),
  });
}

function intervalList(input, work = false) {
  requireValid(
    Array.isArray(input) &&
      !types.isProxy(input) &&
      Object.getPrototypeOf(input) === Array.prototype,
  );
  const own = Reflect.ownKeys(input);
  const length = Object.getOwnPropertyDescriptor(input, "length").value;
  requireValid(own.length === length + 1 && own.includes("length"));
  const intervals = [];
  for (let index = 0; index < length; index++) {
    const row = exactRecord(
      ownData(input, String(index)),
      work ? ["source", "start", "end"] : ["start", "end"],
    );
    requireValid(
      canonicalUtc(row.start, false) < canonicalUtc(row.end, false) &&
        (!work || ["phone", "online"].includes(row.source)),
    );
    intervals.push(Object.freeze(row));
  }
  return Object.freeze(intervals);
}

function reviewedSnapshot(input, target, date, asOf, requestedAt) {
  // A mistakenly async injection must fail closed; consume only a native
  // Promise rejection (not thenable getters) to avoid an unhandled rejection.
  if (types.isPromise(input)) {
    // Only consume an ordinary same-realm native Promise. A custom
    // prototype or own constructor could invoke a species getter.
    if (
      !types.isProxy(input) &&
      Object.getPrototypeOf(input) === Promise.prototype &&
      !Object.hasOwn(input, "constructor")
    )
      Promise.prototype.then.call(input, undefined, () => {});
    throw new Error("Schedule unavailable");
  }
  const envelope = exactRecord(input, [
    "source",
    "target",
    "observedAt",
    "schedule",
  ]);
  const snapshotTarget = reviewedTarget(envelope.target);
  const observedAt = canonicalUtc(envelope.observedAt);
  requireValid(
    envelope.source === localSource &&
      sameFields(snapshotTarget, target, targetKeys) &&
      observedAt <= requestedAt &&
      requestedAt - observedAt <= maxAge,
  );
  const schedule = exactRecord(envelope.schedule, scheduleKeys);
  requireValid(
    schedule.company === target.company &&
      schedule.calendarOwner === target.crew &&
      schedule.timeZone === target.timeZone &&
      schedule.date === date &&
      schedule.now === asOf &&
      typeof schedule.workStart === "string" &&
      typeof schedule.workEnd === "string" &&
      ["noticeMinutes", "travelMinutes", "stepMinutes", "dailyLimit"].every(
        (key) => typeof schedule[key] === "number",
      ),
  );
  return Object.freeze({
    ...schedule,
    calendarBusy: intervalList(schedule.calendarBusy),
    officeWork: intervalList(schedule.officeWork, true),
    protectedTime: intervalList(schedule.protectedTime),
    requests: intervalList(schedule.requests),
  });
}

/** Project one explicitly supplied synthetic capacity snapshot, once. */
export function projectEternityOpenings(settings) {
  try {
    const {
      office,
      target: originalTarget,
      visit: originalVisit,
      date,
      asOf,
      readSnapshot,
    } = exactRecord(settings, [
      "office",
      "target",
      "visit",
      "date",
      "asOf",
      "readSnapshot",
    ]);
    requireValid(
      typeof readSnapshot === "function" && !types.isProxy(readSnapshot),
    );
    validDate(date);
    const requestedAt = canonicalUtc(asOf);
    const target = reviewedTarget(originalTarget);
    const visit = reviewedVisit(originalVisit, target);
    const read = readMethod(office);

    function stillSelected() {
      currentSelection(office, read, target);
      requireValid(
        sameFields(reviewedTarget(originalTarget), target, targetKeys) &&
          sameVisit(reviewedVisit(originalVisit, target), visit),
      );
    }

    stillSelected();
    const scope = Object.freeze({ target, date, asOf });
    const raw = readSnapshot(scope);
    // Copy and validate all snapshot data without retaining caller references.
    const schedule = reviewedSnapshot(raw, target, date, asOf, requestedAt);
    stillSelected();
    const result = getBookNowOpenings(schedule, visit);
    stillSelected();
    return Object.freeze({
      decision: result.openings.length ? "AVAILABLE" : "NO_OPENINGS",
      date: result.date,
      timeZone: result.timeZone,
      openings: Object.freeze(
        result.openings.map((row) => Object.freeze({ ...row })),
      ),
    });
  } catch {
    return unavailable;
  }
}
