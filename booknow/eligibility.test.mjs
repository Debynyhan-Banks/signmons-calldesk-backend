import assert from "node:assert/strict";
import test from "node:test";
import { addressesFor, checkEligibility, zipDecision } from "./eligibility.mjs";
import { isDemoCompany, sampleApprovals } from "./eligibility-preview.mjs";
import { trades } from "./setup-catalog.mjs";

const diagnostic = {
  zip: "44113",
  timeZone: "America/New_York",
  tradeId: "hvac",
  templateId: "diagnostic-v1",
  visitType: "service",
  rule: "A",
  requestContact: null,
  calendarOwner: "crew-1",
  feeCents: 9900,
  durationMinutes: 60,
};
const office = { rule: "C", requestContact: "office", calendarOwner: null };
const visit = {
  company: "cedar-air",
  zip: diagnostic.zip,
  addressId: "cedar-home",
  propertyType: "RESIDENTIAL",
  urgency: "STANDARD",
  system: "HEATING",
  terms: diagnostic,
};

function check(overrides, terms = {}) {
  return checkEligibility({
    ...visit,
    ...overrides,
    terms: { ...diagnostic, ...terms },
  });
}

test("demo slugs are exact and never default to Cedar or another private office", () => {
  for (const company of [
    "maple-air",
    "cedar-air ",
    "Oak-Valley",
    "constructor",
    "",
    null,
    undefined,
    ["clover-pest"],
  ]) {
    assert.equal(isDemoCompany(company), false);
    assert.deepEqual(sampleApprovals(company), []);
  }
  const [first] = sampleApprovals("cedar-air");
  first.approved.terms.businessName = "Temporary edit";
  assert.equal(
    sampleApprovals("cedar-air")[0].approved.terms.businessName,
    "Cedar & Air",
  );
});

test("each demo retains its outcomes and distinct address scope in the shared ZIP", () => {
  const homes = ["cedar-home", "oak-home", "clover-home"];
  const ids = new Set();
  for (const [company, home, expected] of [
    ["cedar-air", "cedar-home", ["ELIGIBLE", "OFFICE_REVIEW"]],
    ["oak-valley", "oak-home", ["OFFICE_REVIEW"]],
    ["clover-pest", "clover-home", ["SERVICE_UNSUPPORTED"]],
  ]) {
    assert.equal(isDemoCompany(company), true);
    const offers = sampleApprovals(company);
    assert.equal(offers.length, expected.length);
    const choices = addressesFor(company, visit.zip);
    assert.deepEqual(
      choices.filter(({ id }) => homes.includes(id)).map(({ id }) => id),
      [home],
    );
    for (const [index, offer] of offers.entries()) {
      assert.equal(offer.company, company);
      assert.equal(offer.approved.revision, 2);
      assert.ok(!ids.has(offer.serviceId));
      ids.add(offer.serviceId);
      for (const addressId of homes) {
        const input = {
          ...visit,
          company,
          addressId,
          terms: offer.approved.terms,
          system: company === "cedar-air" ? "HEATING" : "OTHER",
        };
        assert.equal(
          checkEligibility(input),
          addressId === home ? expected[index] : "ADDRESS_UNVERIFIED",
        );
      }
    }
  }
});

test("coverage requires a five-digit ZIP in the approved area, then a separate address", () => {
  assert.equal(
    zipDecision(visit.company, diagnostic, visit.zip),
    "ADDRESS_REQUIRED",
  );
  assert.equal(check({ addressId: undefined }), "ADDRESS_UNVERIFIED");
  for (const zip of [
    "44113 ",
    "44113-0000",
    "4411",
    "44114",
    44113,
    ["44113"],
    null,
  ]) {
    assert.equal(check({ zip }), "OUT_OF_AREA");
    assert.deepEqual(addressesFor(visit.company, zip), []);
  }
  assert.equal(check({ zip: "44114" }, { zip: "44114" }), "ADDRESS_UNVERIFIED");
  assert.equal(check({}, { zip: undefined }), "ADDRESS_UNVERIFIED");
  assert.equal(check({ company: "unknown" }), "ADDRESS_UNVERIFIED");
});

test("address choices are fresh, scoped to one company and expose only IDs and labels", () => {
  const choices = addressesFor(visit.company, visit.zip);
  assert.deepEqual(
    choices.map((item) => item.id),
    ["cedar-home", "cedar-shop", "cedar-managed", "cedar-unknown"],
  );
  for (const choice of choices) {
    assert.deepEqual(Object.keys(choice).sort(), ["id", "label"]);
    assert.ok(choice.label.trim());
  }
  choices[0].id = "other";
  assert.equal(addressesFor(visit.company, visit.zip)[0].id, "cedar-home");
  assert.deepEqual(addressesFor("maple-air", visit.zip), []);
  assert.deepEqual(addressesFor(visit.company, "60601"), []);
  for (const addressId of [
    "cedar-unknown",
    "maple-home",
    "missing",
    null,
    ["cedar-home"],
  ])
    assert.equal(check({ addressId }), "ADDRESS_UNVERIFIED");
});

test("the address controls property type for both booking rules", () => {
  for (const terms of [{}, office]) {
    for (const [addressId, propertyType] of [
      ["cedar-shop", "COMMERCIAL"],
      ["cedar-managed", "MANAGED"],
    ]) {
      assert.equal(check({ addressId }, terms), "PROPERTY_MISMATCH");
      assert.equal(
        check({ addressId, propertyType }, terms),
        "PROPERTY_UNSUPPORTED",
      );
    }
    assert.equal(
      check({ propertyType: "COMMERCIAL" }, terms),
      "PROPERTY_MISMATCH",
    );
    assert.equal(
      check({ propertyType: undefined }, terms),
      "PROPERTY_MISMATCH",
    );
  }
});

test("only routine residential heating and cooling diagnostics reach availability", () => {
  for (const system of ["HEATING", "COOLING"]) {
    assert.equal(check({ system }), "ELIGIBLE");
    assert.equal(check({ system }, { feeCents: 0 }), "ELIGIBLE");
  }
  for (const terms of [{}, office]) {
    assert.equal(check({ urgency: "URGENT" }, terms), "URGENT");
    for (const urgency of ["EMERGENCY", "standard", null])
      assert.equal(check({ urgency }, terms), "SERVICE_UNSUPPORTED");
    for (const system of ["OTHER", "HVAC", undefined])
      assert.equal(check({ system }, terms), "SERVICE_UNSUPPORTED");
  }
});

test("an approved office request stays distinct from an unsupported instant visit across all templates", () => {
  for (const { id: tradeId, templates } of trades) {
    const system = tradeId === "hvac" ? "COOLING" : "OTHER";
    for (const { id: templateId } of templates) {
      const terms = {
        tradeId,
        templateId,
        serviceName: "Heating & cooling diagnostic",
      };
      assert.equal(
        check({ system }, terms),
        templateId === "diagnostic-v1" ? "ELIGIBLE" : "SERVICE_UNSUPPORTED",
        templateId,
      );
      assert.equal(
        check({ system }, { ...terms, visitType: "estimate" }),
        "SERVICE_UNSUPPORTED",
      );
      for (const visitType of ["service", "estimate"]) {
        assert.equal(
          check({ system }, { ...terms, ...office, visitType }),
          "OFFICE_REVIEW",
        );
      }
      if (tradeId !== "hvac")
        assert.equal(check({}, { ...terms, ...office }), "SERVICE_UNSUPPORTED");
    }
  }
});

test("the qualified crew belongs to the service company and its time zone", () => {
  for (const calendarOwner of ["crew-2", null, undefined])
    assert.equal(check({}, { calendarOwner }), "CREW_UNAVAILABLE");
  assert.equal(check({}, { timeZone: "America/Chicago" }), "CREW_UNAVAILABLE");
  const maple = { company: "maple-air", zip: "60601", addressId: "maple-home" };
  assert.equal(check(maple, { zip: maple.zip }), "CREW_UNAVAILABLE");
  assert.equal(
    check(maple, { zip: maple.zip, timeZone: "America/Chicago" }),
    "CREW_UNAVAILABLE",
  );
  assert.equal(
    check({ ...maple, addressId: "cedar-home" }, { zip: maple.zip }),
    "ADDRESS_UNVERIFIED",
  );
});

test("missing or inconsistent terms cannot authorize a booking or infer office review", () => {
  assert.equal(checkEligibility(), "TERMS_UNAVAILABLE");
  assert.equal(
    checkEligibility({ ...visit, terms: null }),
    "TERMS_UNAVAILABLE",
  );
  for (const terms of [
    { rule: null },
    { rule: "B" },
    { requestContact: "office" },
    { ...office, requestContact: null },
    { ...office, calendarOwner: "crew-1" },
    { visitType: "unknown" },
    { templateId: "hvac" },
    { tradeId: "plumbing" },
    { feeCents: null },
    { feeCents: 99.5 },
    { feeCents: -1 },
    { feeCents: 1000000 },
    { durationMinutes: 0 },
    { durationMinutes: 31 },
    { durationMinutes: 495 },
  ])
    assert.equal(check({}, terms), "TERMS_UNAVAILABLE");
});
