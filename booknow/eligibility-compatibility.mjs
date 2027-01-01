// Run after the backend build. Compare the pure scheduling and ZIP predicates
// without constructing application services or contacting a provider.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";
import { trades } from "./setup-catalog.mjs";
import { evaluatePreview } from "./eligibility-preview.mjs";
const require = createRequire(import.meta.url);
const {
  SchedulingService,
} = require("../dist/scheduling/scheduling.service.js");
const {
  localZipCoverage,
} = require("../dist/communications/local-address.service.js");
const isInstant = (job, enabled = true) =>
  SchedulingService.prototype.isInstantBookingEligible.call(
    { config: { schedulingEnabled: enabled } },
    job,
  );
const calls = {};
let checks = 0,
  versions = 0;
for (const [company, actor] of [
  ["cedar-air", CEDAR],
  ["maple-air", MAPLE],
]) {
  const db = openSetupStore(":memory:");
  try {
    const { draft: base } = db.read(actor, company);
    const areas = [
      {
        status: "ACTIVE",
        type: "ZIP",
        definition: { postalCodes: [base.zip] },
      },
    ];
    assert.equal(localZipCoverage(areas, base.zip), "FIXTURE_IN_AREA");
    assert.equal(localZipCoverage(areas, "00000"), "OUT_OF_AREA");
    assert.equal(localZipCoverage([], base.zip), "UNKNOWN");
    let rev = 0;
    for (const trade of trades) {
      for (const t of trade.templates) {
        for (const [visitType, rule] of [
          ["service", "A"],
          ["service", "C"],
          ["estimate", "C"],
        ]) {
          const serviceId = "primary";
          const pair = { tradeId: trade.id, templateId: t.id };
          const draft = {
            ...base,
            ...pair,
            visitType,
            rule,
            serviceName: t.name,
            serviceDescription: t.description,
            exclusions: t.exclusions,
            durationMinutes: t.durationMinutes,
            calendarOwner: rule === "A" ? "crew-1" : null,
            requestContact: rule === "C" ? "office" : null,
          };
          const saved = db.save(actor, company, {
            serviceId,
            expectedRevision: rev,
            draft,
          });
          const current = db.approve(actor, company, {
            serviceId,
            expectedRevision: saved.revision,
            ...pair,
            acknowledged: true,
          });
          rev = current.revision;
          versions++;
          const entries = db.list(actor, company);
          const info = { serviceId, revision: rev, zip: base.zip };
          const lookup = evaluatePreview(entries, company, "zip", info);
          assert.equal(lookup.decision, "ADDRESS_REQUIRED");
          for (const { id: addressId, label } of lookup.addresses)
            for (const propertyType of ["RESIDENTIAL", "COMMERCIAL", "MANAGED"])
              for (const urgency of ["STANDARD", "URGENT"])
                for (const system of ["HEATING", "COOLING", "OTHER"]) {
                  const { decision } = evaluatePreview(
                    entries,
                    company,
                    "check",
                    { ...info, propertyType, urgency, addressId, system },
                  );
                  calls[decision] = (calls[decision] ?? 0) + 1;
                  const home =
                    addressId.endsWith("-home") &&
                    propertyType === "RESIDENTIAL" &&
                    urgency === "STANDARD";
                  const supported =
                    home &&
                    (trade.id === "hvac"
                      ? system !== "OTHER"
                      : system === "OTHER");
                  const eligible =
                    supported &&
                    rule === "A" &&
                    company === "cedar-air" &&
                    t.id === "diagnostic-v1";
                  const office = supported && rule === "C";
                  assert.equal(decision === "ELIGIBLE", eligible);
                  assert.equal(decision === "OFFICE_REVIEW", office);
                  const job = {
                    propertyType,
                    address: addressId.endsWith("-home")
                      ? label
                      : "Unknown address",
                    serviceIntent:
                      t.id === "diagnostic-v1"
                        ? "DIAGNOSTIC"
                        : t.id === "hvac-tuneup-v1"
                          ? "MAINTENANCE"
                          : "OTHER",
                    urgency,
                    issueCategory: system,
                  };
                  assert.equal(
                    isInstant(job),
                    supported && t.id === "diagnostic-v1",
                  );
                  assert.equal(isInstant(job, false), false);
                  checks++;
                }
          assert.deepEqual(db.list(actor, company), entries);
        }
      }
    }
  } finally {
    db.close();
  }
}
assert.equal(calls.ELIGIBLE, 2);
assert.equal(calls.OFFICE_REVIEW, 96);
console.log({ checks, versions, calls });
