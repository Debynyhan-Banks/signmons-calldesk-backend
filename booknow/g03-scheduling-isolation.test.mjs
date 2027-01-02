// Local-only G03 evidence: exercise the existing synthetic HTTP entry point.
// No provider transport, actual credential, calendar ID or production store.
import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { openEternityTestOffice } from "./eternity-office.mjs";
import { isDemoCompany, sampleApprovals } from "./eligibility-preview.mjs";
import { sampleSchedule } from "./openings.mjs";
import { CEDAR, openSetupStore } from "./setup-store.mjs";
import { createSetupServer } from "./setup-preview.mjs";
import { createServer } from "./server.mjs";

const home = {
  serviceId: "primary",
  revision: 2,
  zip: "44113",
  addressId: "cedar-home",
  propertyType: "RESIDENTIAL",
  urgency: "STANDARD",
  system: "HEATING",
};
const cedar = "/api/eligibility-demo/cedar-air/openings";
const available = {
  decision: "ELIGIBLE",
  date: "2027-01-05",
  timeZone: "America/New_York",
  openings: [
    { start: "2027-01-05T14:30:00.000Z", end: "2027-01-05T15:30:00.000Z" },
  ],
};
const closed = { ...available, openings: [] };
const unavailable = { status: 503, data: { code: "SCHEDULE_UNAVAILABLE" } };

async function office(t, readSchedule) {
  const store = openSetupStore(":memory:");
  const server = createSetupServer({ store, context: CEDAR, readSchedule });
  t.after(() => store.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const done = once(server, "close");
    server.close();
    server.closeAllConnections();
    await done;
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  async function call(path, body) {
    const reply = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(reply.headers.get("cache-control"), "no-store");
    return { status: reply.status, data: await reply.json() };
  }
  return { store, call };
}

test("a known busy day and missing, malformed, foreign or failed capacity never share the same response", async (t) => {
  let input = sampleSchedule;
  let reads = 0;
  const { call, store } = await office(t, (company, crew) => {
    assert.equal(company, "cedar-air");
    assert.equal(crew, "crew-1");
    reads++;
    return input();
  });
  const initial = store.list(CEDAR, "cedar-air");
  const check = () => call(cedar, home);

  assert.deepEqual(await check(), { status: 200, data: available });
  input = () => ({
    ...sampleSchedule(),
    calendarBusy: [
      // Only the protected travel interval is occupied.
      { start: "2027-01-05T15:45:00.000Z", end: "2027-01-05T15:46:00.000Z" },
    ],
  });
  assert.deepEqual(await check(), { status: 200, data: closed });

  const faults = [
    () => null,
    () => undefined,
    () => {
      throw new Error("Fictional private provider failure");
    },
    () => Promise.resolve(sampleSchedule()),
    () => ({ ...sampleSchedule(), company: "eternity" }),
    () => ({ ...sampleSchedule(), company: "dispatch" }),
    () => ({ ...sampleSchedule(), calendarOwner: "another-crew" }),
    () => ({ ...sampleSchedule(), timeZone: "America/Chicago" }),
    () => ({ ...sampleSchedule(), calendarBusy: null }),
    () => ({ ...sampleSchedule(), calendarBusy: undefined }),
    () => ({
      ...sampleSchedule(),
      calendarBusy: [{ start: "invalid", end: "2027-01-05T16:00:00.000Z" }],
    }),
    () => ({
      ...sampleSchedule(),
      calendarBusy: [
        { start: "2027-01-05T15:45:00.000Z", end: "2027-01-05T15:45:00.000Z" },
      ],
    }),
    () => ({ ...sampleSchedule(), protectedTime: undefined }),
    () => ({ ...sampleSchedule(), officeWork: undefined }),
    () => ({
      ...sampleSchedule(),
      officeWork: [
        {
          start: "2027-01-05T15:00:00.000Z",
          end: "2027-01-05T15:30:00.000Z",
          source: "unknown",
        },
      ],
    }),
  ];
  for (const failure of faults) {
    input = failure;
    assert.deepEqual(await check(), unavailable);
  }
  // The endpoint never substitutes the last known slot for unknown data.
  // A later truly checked day can be offered again in this synthetic route.
  input = sampleSchedule;
  assert.deepEqual(await check(), { status: 200, data: available });
  assert.equal(reads, faults.length + 3);
  assert.deepEqual(store.list(CEDAR, "cedar-air"), initial);
});

test("the private Eternity selection cannot enter the ordinary office, availability or booking previews", async (t) => {
  const privateOffice = openEternityTestOffice();
  const second = openEternityTestOffice();
  t.after(privateOffice.close);
  t.after(second.close);
  const privateSelection = privateOffice.selectionForCheck("eternity");
  const secondSelection = second.selectionForCheck("eternity");

  assert.notEqual(privateSelection.version, secondSelection.version);
  assert.equal(privateOffice.selectionForCheck("dispatch"), null);
  assert.equal(privateOffice.selectionForCheck("cedar-air"), null);
  assert.equal(isDemoCompany("eternity"), false);
  assert.deepEqual(sampleApprovals("eternity"), []);
  assert.throws(
    () => createServer({ merchant: "eternity" }),
    /Unknown preview/,
  );

  let reads = 0;
  const { call, store } = await office(t, () => {
    reads++;
    return sampleSchedule();
  });
  const before = store.list(CEDAR, "cedar-air");
  for (const company of ["eternity", "dispatch"]) {
    for (const route of [
      "/api/setup/" + company,
      "/api/calendar-demo/" + company,
      "/api/eligibility/" + company,
      "/api/eligibility-demo/" + company,
    ]) {
      assert.deepEqual(await call(route), {
        status: 404,
        data: { code: "NOT_FOUND" },
      });
    }
    for (const mode of ["eligibility", "eligibility-demo"]) {
      assert.deepEqual(
        await call("/api/" + mode + "/" + company + "/openings", home),
        { status: 404, data: { code: "NOT_FOUND" } },
      );
    }
  }
  // The customer cannot attach private fixture binding fields to the public
  // preview request to establish calendar authority.
  for (const foreign of [
    { calendarId: privateSelection.calendarId },
    { connectionId: privateSelection.connectionId },
    { calendarVersion: privateSelection.version },
    { officeVersion: secondSelection.version },
    { googleCalendarId: "fictional-unrelated@group.calendar.google.com" },
  ])
    assert.deepEqual(await call(cedar, { ...home, ...foreign }), {
      status: 400,
      data: { code: "INVALID_ELIGIBILITY" },
    });
  assert.equal(reads, 0);
  assert.deepEqual(await call(cedar, home), { status: 200, data: available });
  assert.equal(reads, 1);
  assert.deepEqual(
    privateOffice.selectionForCheck("eternity"),
    privateSelection,
  );
  privateOffice.disconnect();
  assert.equal(privateOffice.selectionForCheck("eternity"), null);
  assert.deepEqual(second.selectionForCheck("eternity"), secondSelection);
  assert.deepEqual(store.list(CEDAR, "cedar-air"), before);
});
