import assert from "node:assert/strict";
import test from "node:test";
import { openCapacityStore } from "./capacity-store.mjs";
import { evaluatePreview, sampleApprovals } from "./eligibility-preview.mjs";
import { sampleSchedule } from "./openings.mjs";

const office = "cedar-air";
const home = {
  serviceId: "primary",
  revision: 2,
  zip: "44113",
  addressId: "cedar-home",
  propertyType: "RESIDENTIAL",
  urgency: "STANDARD",
  system: "HEATING",
};
const offered = {
  decision: "ELIGIBLE",
  date: "2027-01-05",
  timeZone: "America/New_York",
  openings: [
    { start: "2027-01-05T14:30:00.000Z", end: "2027-01-05T15:30:00.000Z" },
  ],
};
const closed = { ...offered, openings: [] };

test("the current office approval controls the opening and only the on-site interval is public", () => {
  const [cedar] = sampleApprovals(office);
  // A different office can reuse the same local service ID and revision.
  const foreign = structuredClone(cedar);
  foreign.company = "maple-air";
  foreign.approved.terms.durationMinutes = 75;
  cedar.revision++;
  cedar.draft.durationMinutes = 75;
  cedar.draft.feeCents = 12500;
  const states = [foreign, cedar];
  const day = sampleSchedule();
  const read = () => day;
  const check = () => evaluatePreview(states, office, "openings", home, read);

  const [offer] = evaluatePreview(states, office).offers;
  assert.equal(offer.feeCents, 9900);
  assert.equal(offer.revision, home.revision);
  assert.deepEqual(check(), offered);
  day.calendarBusy.push({
    start: "2027-01-05T15:45:00.000Z",
    end: "2027-01-05T16:00:00.000Z",
  });
  assert.deepEqual(check(), closed);
  day.calendarBusy.pop();
  assert.deepEqual(check(), offered);

  cedar.approved = { revision: 4, terms: cedar.draft };
  cedar.revision = 4;
  assert.equal(evaluatePreview(states, office).offers[0].feeCents, 12500);
  assert.deepEqual(check(), { code: "REVIEW_CHANGED", status: 409 });
  assert.deepEqual(
    evaluatePreview(states, office, "openings", { ...home, revision: 4 }, read),
    closed,
  );
});

test("foreign addresses, forged terms, unsupported services and requests stop before scheduling", () => {
  const states = sampleApprovals(office);
  const [, tuneUp] = states;
  let reads = 0;
  const check = (edits = {}) =>
    evaluatePreview(states, office, "openings", { ...home, ...edits }, () => {
      reads++;
      return sampleSchedule();
    });

  for (const field of [
    { feeCents: 9900 },
    { calendarOwner: "crew-1" },
    { address: "101 Sample Lane" },
    { verified: true },
    { terms: states[0].approved.terms },
  ])
    assert.deepEqual(check(field), {
      code: "INVALID_ELIGIBILITY",
      status: 400,
    });
  assert.deepEqual(check({ addressId: "oak-home" }), {
    decision: "ADDRESS_UNVERIFIED",
  });
  const request = { serviceId: tuneUp.serviceId };
  assert.deepEqual(check(request), { decision: "OFFICE_REVIEW" });
  Object.assign(tuneUp.approved.terms, {
    rule: "A",
    requestContact: null,
    calendarOwner: "crew-1",
  });
  assert.deepEqual(check(request), { decision: "SERVICE_UNSUPPORTED" });
  states[0].approved.terms.feeCents = -1;
  assert.deepEqual(check(), { decision: "TERMS_UNAVAILABLE" });
  assert.equal(reads, 0);
});

test("an earlier opening confers no priority after pause, resume or a competing claim", (t) => {
  const capacity = openCapacityStore();
  t.after(() => capacity.close());
  const states = sampleApprovals(office);
  const check = () =>
    evaluatePreview(states, office, "openings", home, capacity.schedule);
  const control = (action) => {
    const { epoch, revision } = capacity.read("overlap");
    assert.equal(
      capacity.act("overlap", { action, epoch, revision }).code,
      "UPDATED",
    );
  };
  const { epoch, choices } = capacity.read("overlap");
  const claim = (choice) =>
    capacity.act("overlap", { action: "claim", epoch, choice }).code;

  const { start, end } = choices[0];
  assert.deepEqual(check().openings, [{ start, end }]);
  control("pause");
  assert.deepEqual(check(), closed);
  assert.equal(claim("first"), "PAUSED");
  control("resume");
  assert.deepEqual(check(), offered);
  assert.equal(claim("second"), "CLAIMED");
  assert.equal(claim("first"), "OCCUPIED");
  assert.deepEqual(check(), closed);
  assert.equal(capacity.read("overlap").winner, "second");
});
