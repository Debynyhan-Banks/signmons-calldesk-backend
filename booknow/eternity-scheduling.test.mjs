import assert from "node:assert/strict";
import test from "node:test";
import { openEternityTestOffice } from "./eternity-office.mjs";
import { projectEternityOpenings } from "./eternity-scheduling.mjs";
import { sampleSchedule } from "./openings.mjs";

const date = "2027-01-05";
const asOf = "2027-01-05T12:00:00.000Z";
const unavailable = { decision: "UNAVAILABLE", code: "SCHEDULE_UNAVAILABLE" };
const available = {
  decision: "AVAILABLE",
  date,
  timeZone: "America/New_York",
  openings: [
    { start: "2027-01-05T14:30:00.000Z", end: "2027-01-05T15:30:00.000Z" },
  ],
};
const closed = { ...available, decision: "NO_OPENINGS", openings: [] };

function setup(t) {
  const office = openEternityTestOffice();
  t.after(office.close);
  const target = {
    ...office.selectionForCheck("eternity"),
    purpose: "dedicated-test",
    source: "synthetic-fixture",
    fixtureCalendarId: "fixture-calendar-a",
    fixtureDataOwner: "fixture-owner@example.invalid",
  };
  const visit = {
    company: "eternity",
    serviceId: "primary",
    revision: 2,
    terms: {
      rule: "A",
      requestContact: null,
      visitType: "service",
      tradeId: "hvac",
      templateId: "diagnostic-v1",
      feeCents: 0,
      durationMinutes: 60,
      calendarOwner: "crew-1",
      timeZone: "America/New_York",
      zip: "00000",
    },
    address: {
      company: "eternity",
      id: "fixture-property",
      label: "Fictional test property",
      zip: "00000",
      propertyType: "RESIDENTIAL",
      verified: true,
    },
    urgency: "STANDARD",
    system: "HEATING",
  };
  // The source describes its own fixed fixture identity and day, never
  // reflects request fields to manufacture a provenance match.
  const snapshotTarget = Object.freeze({ ...target });
  const envelope = () => ({
    source: "synthetic-fixture",
    target: { ...snapshotTarget },
    observedAt: "2027-01-05T11:59:30.000Z",
    schedule: {
      ...sampleSchedule(),
      company: "eternity",
      date,
      now: asOf,
    },
  });
  const settings = {
    office,
    target,
    visit,
    date,
    asOf,
    readSnapshot: envelope,
  };
  return { office, target, visit, envelope, settings };
}

// A rejected pre-read input must never consult the snapshot source.
function before(settings, changes = {}) {
  let calls = 0;
  assert.deepEqual(
    projectEternityOpenings({
      ...settings,
      ...changes,
      readSnapshot: () => {
        calls++;
        throw new Error("Unexpected fixture read");
      },
    }),
    unavailable,
  );
  assert.equal(calls, 0);
}

function after(settings, changes, response = undefined) {
  let calls = 0;
  assert.deepEqual(
    projectEternityOpenings({
      ...settings,
      readSnapshot(scope) {
        calls++;
        return changes(response ?? settings.readSnapshot(scope), scope);
      },
    }),
    unavailable,
  );
  assert.equal(calls, 1);
}

test("one checked synthetic snapshot is projected by the shared scheduler; no cached or held slot", (t) => {
  const { settings, target, envelope, office } = setup(t);
  const before = office.selectionForCheck("eternity");
  let calls = 0;
  const source = envelope();
  const result = projectEternityOpenings({
    ...settings,
    readSnapshot(scope) {
      calls++;
      assert.deepEqual(scope, { target, date, asOf });
      assert(Object.isFrozen(scope));
      assert(Object.isFrozen(scope.target));
      assert.notEqual(scope.target, target);
      return source;
    },
  });
  assert.deepEqual(result, available);
  assert.equal(calls, 1);
  assert.deepEqual(office.selectionForCheck("eternity"), before);
  assert(Object.isFrozen(result));
  assert(Object.isFrozen(result.openings));
  assert(Object.isFrozen(result.openings[0]));

  // Unconfirmed requests consume neither quota nor capacity. Busy travel
  // actually closes the preceding opening, as the existing scheduler dictates.
  source.schedule.calendarBusy.push({
    start: "2027-01-05T15:45:00.000Z",
    end: "2027-01-05T15:46:00.000Z",
  });
  assert.deepEqual(
    projectEternityOpenings({ ...settings, readSnapshot: () => source }),
    closed,
  );
  assert.deepEqual(
    projectEternityOpenings({ ...settings, readSnapshot: () => undefined }),
    unavailable,
  );
  assert.deepEqual(projectEternityOpenings(settings), available);
});

test("fixed selection, exact fictional provenance, date and approved property bind before a read", (t) => {
  const { settings, office, target, visit } = setup(t);
  for (const key of Object.keys(target)) {
    // A syntactically valid fictional ID/owner is an independent input,
    // not derivable from the label. Other exact fixed fields must match.
    if (["fixtureCalendarId", "fixtureDataOwner"].includes(key)) continue;
    before(settings, { target: { ...target, [key]: "different" } });
  }
  for (const edits of [
    { fixtureCalendarId: "real@group.calendar.google.com" },
    { fixtureCalendarId: "fixture-Upper" },
    { fixtureCalendarId: "fixture-" },
    { fixtureCalendarId: "fixture-a\n" },
    { fixtureDataOwner: "private@example.com" },
    { fixtureDataOwner: "name@example.invalid\n" },
    { fixtureDataOwner: "name@EXAMPLE.INVALID" },
    { googleCalendarId: "fictional@group.calendar.google.com" },
    { credentialFile: "private" },
  ])
    before(settings, { target: { ...target, ...edits } });
  before(settings, {
    target: Object.fromEntries(
      Object.entries(target).filter(([key]) => key !== "version"),
    ),
  });
  for (const change of [
    { date: "2027-02-29" },
    { date: "2027-01-05\n" },
    { asOf: "2027-01-05T12:00:00Z" },
    { asOf: "2027-01-05T12:00:00.000+00:00" },
    { asOf: "2027-02-30T12:00:00.000Z" },
  ])
    before(settings, change);
  for (const change of [
    { company: "dispatch" },
    { serviceId: "foreign" },
    { revision: 1 },
    { revision: 0 },
    { revision: 3 },
    { urgency: "URGENT" },
    { system: "OTHER" },
    { terms: { ...visit.terms, rule: "C" } },
    { terms: { ...visit.terms, requestContact: "office" } },
    { terms: { ...visit.terms, visitType: "estimate" } },
    { terms: { ...visit.terms, tradeId: "tree-service" } },
    { terms: { ...visit.terms, templateId: "hvac-tuneup-v1" } },
    { terms: { ...visit.terms, feeCents: 9900 } },
    { terms: { ...visit.terms, feeCents: -1 } },
    { terms: { ...visit.terms, durationMinutes: 75 } },
    { terms: { ...visit.terms, durationMinutes: null } },
    { terms: { ...visit.terms, zip: "44113" } },
    { address: { ...visit.address, id: "unverified" } },
    { address: { ...visit.address, id: "fixture-property\n" } },
    { address: { ...visit.address, label: "" } },
    { address: { ...visit.address, label: "Unknown address" } },
    { address: { ...visit.address, label: "Other fictional property" } },
    { terms: { ...visit.terms, calendarOwner: "foreign-crew" } },
    { terms: { ...visit.terms, timeZone: "America/Denver" } },
    { address: { ...visit.address, company: "cedar-air" } },
    { address: { ...visit.address, propertyType: "COMMERCIAL" } },
    { address: { ...visit.address, verified: false } },
    { address: { ...visit.address, zip: "11111" } },
  ])
    before(settings, { visit: { ...visit, ...change } });

  const second = openEternityTestOffice();
  t.after(second.close);
  before(settings, { office: second });
  office.disconnect();
  before(settings);
});

test("every snapshot provenance field and observation window must match independently supplied target", (t) => {
  const { settings, target, envelope } = setup(t);
  for (const key of Object.keys(target))
    after(settings, (reply) => ({
      ...reply,
      target: { ...reply.target, [key]: "different" },
    }));
  // The caller's valid-looking alternative is not a source identifier
  // unless the independently built fixture agrees. Do not echo it back.
  for (const change of [
    { fixtureCalendarId: "fixture-other" },
    { fixtureDataOwner: "other@example.invalid" },
  ])
    after({ ...settings, target: { ...target, ...change } }, (reply) => reply);
  for (const changedRequest of [
    { date: "2027-01-06" },
    { asOf: "2027-01-05T12:00:00.001Z" },
  ])
    after({ ...settings, ...changedRequest }, (reply) => reply);
  for (const field of [
    { fixtureCalendarId: "fixture-other" },
    { fixtureDataOwner: "other@example.invalid" },
    { source: "provider" },
    { company: "dispatch" },
  ])
    after(settings, (reply) => ({
      ...reply,
      target: { ...reply.target, ...field },
    }));
  for (const changed of [
    { source: "provider" },
    { calendarId: "foreign" },
    { observedAt: "2027-01-05T11:58:59.999Z" },
    { observedAt: "2027-01-05T12:00:00.001Z" },
    { observedAt: "2027-01-05T11:59:30Z" },
    { observedAt: "invalid" },
  ])
    after(settings, (reply) => ({ ...reply, ...changed }));
  for (const observedAt of ["2027-01-05T11:59:00.000Z", asOf])
    assert.deepEqual(
      projectEternityOpenings({
        ...settings,
        readSnapshot: () => ({ ...envelope(), observedAt }),
      }),
      available,
    );
});

test("snapshot schedule must be complete and type-correct; errors are not checked empty days", (t) => {
  const { settings } = setup(t);
  for (const changed of [
    { company: "dispatch" },
    { calendarOwner: "foreign" },
    { timeZone: "America/Denver" },
    { date: "2027-01-06" },
    { now: "2027-01-05T11:59:59.999Z" },
    { calendarBusy: null },
    {
      calendarBusy: [
        { start: "2027-01-05T15:00:00.000Z", end: "2027-01-05T14:00:00.000Z" },
      ],
    },
    {
      officeWork: [
        {
          start: "2027-01-05T14:00:00.000Z",
          end: "2027-01-05T15:00:00.000Z",
          source: "unknown",
        },
      ],
    },
    { protectedTime: {} },
    { requests: [null] },
    { requests: [{ start: "invalid", end: "2027-01-05T15:00:00.000Z" }] },
    {
      requests: [
        { start: "2027-01-05T15:00:00.000Z", end: "2027-01-05T15:00:00.000Z" },
      ],
    },
    { noticeMinutes: "120" },
    { travelMinutes: NaN },
    { stepMinutes: 0 },
    { dailyLimit: -1 },
    { workStart: "invalid" },
    { credential: "private" },
  ])
    after(settings, (reply) => ({
      ...reply,
      schedule: { ...reply.schedule, ...changed },
    }));
  for (const field of [
    "calendarBusy",
    "officeWork",
    "protectedTime",
    "requests",
    "date",
    "now",
    "timeZone",
  ])
    after(settings, (reply) => {
      delete reply.schedule[field];
      return reply;
    });
  for (const bad of [
    null,
    undefined,
    0,
    [],
    Promise.resolve(null),
    Promise.reject(new Error("Unobserved fixture error")),
  ])
    after(settings, () => bad);
  after(settings, () => {
    throw new Error("Fictional private detail");
  });
});

test("accessors, proxies, extra and malformed nested fields never disclose or run", (t) => {
  const { settings, target, visit } = setup(t);
  let getters = 0;
  const get = () => {
    getters++;
    return "hidden";
  };
  const targetGetter = { ...target };
  Object.defineProperty(targetGetter, "fixtureCalendarId", {
    enumerable: true,
    get,
  });
  before(settings, { target: targetGetter });
  before(settings, {
    target: new Proxy(target, {
      ownKeys() {
        getters++;
        return [];
      },
    }),
  });
  before(settings, {
    target: Object.assign(Object.create({ hidden: true }), target),
  });
  before(settings, { target: { ...target, [Symbol("private")]: 1 } });
  before(settings, {
    visit: { ...visit, terms: { ...visit.terms, cardNumber: "private" } },
  });
  const property = { ...visit.address };
  Object.defineProperty(property, "label", { enumerable: true, get });
  before(settings, { visit: { ...visit, address: property } });
  after(settings, (reply) => {
    Object.defineProperty(reply, "schedule", { enumerable: true, get });
    return reply;
  });
  after(settings, (reply) => {
    Object.defineProperty(reply.schedule, "calendarBusy", {
      enumerable: true,
      get,
    });
    return reply;
  });
  after(settings, (reply) => {
    const row = reply.schedule.calendarBusy[0];
    Object.defineProperty(row, "start", { enumerable: true, get });
    return reply;
  });
  after(settings, (reply) => {
    Object.defineProperty(reply.schedule.calendarBusy, "0", {
      enumerable: true,
      get,
    });
    return reply;
  });
  after(settings, (reply) => {
    reply.schedule.calendarBusy.push({
      start: asOf,
      end: "2027-01-05T12:05:00.000Z",
      eventId: "private",
    });
    return reply;
  });
  after(settings, (reply) => {
    reply.schedule.requests = new Array(3);
    return reply;
  });
  after(settings, (reply) => {
    reply.schedule.requests.extra = "private";
    return reply;
  });
  after(settings, () =>
    Object.defineProperty({}, "then", { enumerable: true, get }),
  );
  after(settings, () =>
    Object.defineProperty(Promise.resolve(null), "constructor", { get }),
  );
  class CustomPromise extends Promise {
    static get [Symbol.species]() {
      getters++;
      return Promise;
    }
  }
  after(settings, () => CustomPromise.resolve(null));
  assert.equal(getters, 0);
});

test("disconnect, target or visit mutation, and same-method selection changes fail closed after exactly one read", (t) => {
  {
    const { settings, office } = setup(t);
    after(settings, (reply) => {
      office.disconnect();
      return reply;
    });
  }
  {
    const { settings, target } = setup(t);
    after(settings, (reply) => {
      target.fixtureCalendarId = "fixture-altered";
      return reply;
    });
  }
  {
    const { settings, visit } = setup(t);
    after(settings, (reply) => {
      visit.terms.durationMinutes = 30;
      return reply;
    });
  }
  {
    const { settings, office } = setup(t);
    const first = (company) => office.selectionForCheck(company);
    const wrapper = { selectionForCheck: first };
    after({ ...settings, office: wrapper }, (reply) => {
      wrapper.selectionForCheck = (company) => first(company);
      return reply;
    });
  }
  {
    const { settings, office } = setup(t);
    let selections = 0;
    let reads = 0;
    const wrapper = {
      selectionForCheck(company) {
        selections++;
        return selections < 3 ? office.selectionForCheck(company) : null;
      },
    };
    assert.deepEqual(
      projectEternityOpenings({
        ...settings,
        office: wrapper,
        readSnapshot(scope) {
          reads++;
          return settings.readSnapshot(scope);
        },
      }),
      unavailable,
    );
    assert.equal(selections, 3);
    assert.equal(reads, 1);
  }
});
