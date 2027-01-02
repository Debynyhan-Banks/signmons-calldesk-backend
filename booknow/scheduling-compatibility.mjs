// Run with Node 24 after the backend build. The preview and the compiled
// scheduler must both match an explicit answer, even when they share code.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { openCapacityStore } from "./capacity-store.mjs";
import { evaluatePreview, sampleApprovals } from "./eligibility-preview.mjs";
import { sampleSchedule } from "./openings.mjs";

const require = createRequire(import.meta.url);
const {
  SchedulingService,
} = require("../dist/scheduling/scheduling.service.js");
const company = "cedar-air";
const approvals = sampleApprovals(company);
const [diagnostic, maintenance] = approvals;
const { revision, terms } = diagnostic.approved;
assert.equal(terms.feeCents, 9900);
const query = {
  serviceId: diagnostic.serviceId,
  revision,
  zip: "44113",
  addressId: "cedar-home",
  propertyType: "RESIDENTIAL",
  urgency: "STANDARD",
  system: "HEATING",
};
const day = sampleSchedule();
const visit = {
  start: "2027-01-05T14:30:00.000Z",
  end: "2027-01-05T15:30:00.000Z",
};

// Recreate T30's clock and legacy candidates without a service constructor,
// credentials, a Calendar client, database access or confirmation tokens.
const scheduler = Object.create(SchedulingService.prototype);
scheduler.config = {
  schedulingEnabled: true,
  schedulingTimeZone: day.timeZone,
  schedulingMinNoticeMinutes: day.noticeMinutes,
  schedulingLookaheadDays: 1,
};
assert.deepEqual(
  scheduler
    .buildCandidates(new Date(day.now))
    .map(({ start, end }) => [start.toISOString(), end.toISOString()]),
  [
    ["2027-01-05T16:00:00.000Z", "2027-01-05T19:00:00.000Z"],
    ["2027-01-05T19:00:00.000Z", "2027-01-05T22:00:00.000Z"],
  ],
);

const home = evaluatePreview(approvals, company, "zip", {
  serviceId: query.serviceId,
  revision,
  zip: query.zip,
}).addresses.find(({ id }) => id === query.addressId);
assert.ok(home);
const input = {
  company,
  serviceId: query.serviceId,
  revision,
  terms,
  address: {
    company,
    ...home,
    zip: query.zip,
    propertyType: query.propertyType,
    verified: true,
  },
  urgency: query.urgency,
  system: query.system,
};
function check(schedule, openings) {
  const expected = {
    date: "2027-01-05",
    timeZone: "America/New_York",
    openings,
  };
  const before = structuredClone({ input, schedule });
  assert.deepEqual(scheduler.getBookNowOpenings(schedule, input), expected);
  assert.deepEqual(
    evaluatePreview(approvals, company, "openings", query, () => schedule),
    { decision: "ELIGIBLE", ...expected },
  );
  assert.deepEqual({ input, schedule }, before);
}

check(day, [visit]);
const travel = { start: "2027-01-05T15:45:00Z", end: "2027-01-05T16:00:00Z" };
check({ ...day, calendarBusy: [...day.calendarBusy, travel] }, []);
check({ ...day, workEnd: "10:59" }, []);
check({ ...day, workEnd: "11:00" }, [visit]);
check({ ...day, now: "2027-01-05T12:30:00.001Z" }, []);
check({ ...day, dailyLimit: 1 }, [visit]);
check(
  {
    ...day,
    officeWork: [{ ...day.officeWork[0], source: "online" }],
    dailyLimit: 1,
  },
  [],
);
assert.deepEqual(
  SchedulingService.prototype.getBookNowOpenings.call(
    { config: { schedulingEnabled: false } },
    day,
    input,
  ),
  { date: day.date, timeZone: day.timeZone, openings: [] },
);

// A shorter service fits two starts on the same grid.
const shorter = {
  ...input,
  serviceId: "00000000-0000-4000-8000-000000000009",
  revision: 4,
  system: "COOLING",
  terms: { ...terms, durationMinutes: 30, feeCents: 8500 },
};
const shortDay = scheduler.getBookNowOpenings(day, shorter);
assert.deepEqual(shortDay.openings, [
  { start: visit.start, end: "2027-01-05T15:00:00.000Z" },
  { start: "2027-01-05T15:00:00.000Z", end: visit.end },
]);

for (const change of [
  { serviceId: "unknown" },
  { revision: 0 },
  { urgency: "URGENT" },
  { system: "OTHER" },
  { terms: { ...terms, feeCents: -1 } },
  { terms: { ...terms, rule: "C" } },
  { terms: { ...terms, requestContact: "office" } },
  { terms: { ...terms, visitType: "estimate" } },
  { terms: { ...terms, tradeId: "pest-control" } },
  { terms: { ...terms, templateId: "hvac-tuneup-v1" } },
  { terms: { ...terms, calendarOwner: "crew-2" } },
  { terms: { ...terms, timeZone: "America/Chicago" } },
  { address: { ...input.address, verified: false } },
  { address: { ...input.address, id: "" } },
  { address: { ...input.address, label: "Unknown address" } },
  { address: { ...input.address, propertyType: "COMMERCIAL" } },
  { address: { ...input.address, company: "maple-air" } },
  { address: { ...input.address, zip: "60601" } },
])
  assert.throws(
    () => scheduler.getBookNowOpenings(day, { ...input, ...change }),
    /Schedule unavailable/,
  );

const refused = (change) =>
  evaluatePreview(approvals, company, "openings", { ...query, ...change }, () =>
    assert.fail("Unexpected schedule read"),
  );
assert.deepEqual(refused({ revision: revision + 1 }), {
  code: "REVIEW_CHANGED",
  status: 409,
});
assert.deepEqual(refused({ feeCents: 0 }), {
  code: "INVALID_ELIGIBILITY",
  status: 400,
});
assert.deepEqual(
  refused({
    serviceId: maintenance.serviceId,
    revision: maintenance.approved.revision,
  }),
  { decision: "OFFICE_REVIEW" },
);

const capacity = openCapacityStore();
try {
  const scenario = "overlap";
  const read = () => capacity.read(scenario);
  function control(action) {
    const { epoch, revision } = read();
    assert.equal(
      capacity.act(scenario, { action, epoch, revision }).code,
      "UPDATED",
    );
  }
  function claim(choice, epoch) {
    return capacity.act(scenario, { action: "claim", choice, epoch }).code;
  }
  const initial = read();
  check(capacity.schedule(), [visit]);
  assert.deepEqual(read(), initial);
  control("pause");
  check(capacity.schedule(), []);
  assert.equal(claim("first", initial.epoch), "PAUSED");
  assert.equal(read().winner, null);
  control("resume");
  // Exercise both orders with two claims based on one view. The independent
  // writer races are in capacity-store.test.mjs.
  for (const [winner, loser] of [
    ["first", "second"],
    ["second", "first"],
  ]) {
    const { epoch } = read();
    check(capacity.schedule(), [visit]);
    assert.equal(claim(winner, epoch), "CLAIMED");
    assert.equal(claim(loser, epoch), "OCCUPIED");
    assert.equal(read().winner, winner);
    const after = capacity.schedule();
    assert.equal(after.officeWork.length, 2);
    assert.equal(after.officeWork[1].end, "2027-01-05T16:00:00.000Z");
    check(after, []);
    control("reset");
  }
} finally {
  capacity.close();
}

console.log(
  "9:30–10:30 Eastern matched, travel through 11 protected. Approval, address, pause, daily limit, two claim orders and original CallDesk windows checked.",
);
