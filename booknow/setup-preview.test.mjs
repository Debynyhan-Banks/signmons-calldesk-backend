import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createSetupServer } from "./setup-preview.mjs";
import { sampleSchedule } from "./openings.mjs";
import { visitSample } from "./visit-sample.mjs";
import { openRequestStore } from "./request-store.mjs";
import { getTemplate } from "./setup-catalog.mjs";
import { getQuestions } from "./setup-questions.mjs";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";

const route = "/api/setup/cedar-air";
const hvac = { tradeId: "hvac", templateId: "diagnostic-v1" };
const primary = "primary";
const second = "b0881999-cbd7-4dba-9c26-7e10a451fecd";
const services = route + "/services";
const detail = services + "/" + second;
const eligibility = "/api/eligibility/cedar-air";
const demo = "/api/eligibility-demo/cedar-air";
const treeDemo = "/api/eligibility-demo/oak-valley";
const pestDemo = "/api/eligibility-demo/clover-pest";
const capacity = "/api/capacity-demo/cedar-air/";
const visit = "/api/visit-demo/cedar-air";
const recovery = "/api/recovery-demo/cedar-air/";
const cancellation = "/api/cancel-demo/cedar-air/";
const contact = "/api/contact-demo/cedar-air";
const inbox = "/api/inbox-demo/cedar-air";
const reminder = "/api/reminder-demo/cedar-air/";
const officeDay = "/api/day-demo/cedar-air/office";
const homeDay = "/api/day-demo/cedar-air/homeowner";
const confirmVisit = (intent) => ({ intent, revision: 2, accepted: true });
const startRecovery = () => ({
  action: "start",
  ...confirmVisit(randomUUID()),
});
const house = {
  serviceId: primary,
  revision: 2,
  zip: "44113",
  addressId: "cedar-home",
  propertyType: "RESIDENTIAL",
  urgency: "STANDARD",
  system: "COOLING",
};

async function office(t, store, context, readSchedule, readDayCapacity) {
  const server = createSetupServer({
    store,
    context,
    readSchedule,
    readDayCapacity,
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return client(server.address().port);
}

function client(port) {
  const origin = "http://127.0.0.1:" + port;
  return async (path, method = "GET", body, headers = {}) => {
    const result = await fetch(origin + path, {
      method,
      headers: { origin, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.equal(result.headers.get("access-control-allow-origin"), null);
    const data = result.headers
      .get("content-type")
      ?.startsWith("application/json")
      ? await result.json()
      : await result.text();
    return { status: result.status, data, origin };
  };
}

function fixture(t) {
  const store = openSetupStore(":memory:");
  t.after(() => store.close());
  return store;
}

test("A private offer can be reopened, approved and edited without changing earlier terms", async (t) => {
  const store = fixture(t);
  const call = await office(t, store, CEDAR);
  const initial = await call(route);
  assert.equal(initial.status, 200);
  assert.equal(initial.data.approved, null);
  const draft = {
    ...initial.data.draft,
    rule: "A",
    calendarOwner: "crew-1",
    feeCents: 12550,
  };
  const save = { serviceId: primary, expectedRevision: 0, draft };
  const saved = await call(route, "PUT", save);
  assert.equal(saved.data.revision, 1);
  const approval = {
    serviceId: primary,
    expectedRevision: 1,
    acknowledged: true,
    ...hvac,
  };
  assert.equal(
    (
      await call(route + "/approve", "POST", {
        ...approval,
        acknowledged: false,
      })
    ).status,
    400,
  );
  const result = await call(route + "/approve", "POST", approval);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.approved, { revision: 2, terms: draft });
  assert.equal(
    (await call(route, "PUT", { ...save, expectedRevision: 1 })).status,
    409,
  );
  assert.equal((await call(route + "/approve", "POST", approval)).status, 409);
  const edited = { ...draft, rule: "C", calendarOwner: null };
  const partial = await call(route, "PUT", {
    serviceId: primary,
    expectedRevision: 2,
    draft: edited,
  });
  assert.equal(partial.data.revision, 3);
  assert.equal(
    (
      await call(route + "/approve", "POST", {
        ...approval,
        expectedRevision: 3,
      })
    ).status,
    422,
  );
  assert.equal((await call(route + "/approvals/1")).status, 404);
  assert.deepEqual(
    (await call(route + "/approvals/2")).data,
    result.data.approved,
  );
  assert.deepEqual((await call(route)).data.approved, result.data.approved);
});

test("Office identity is server-owned for the page, API, approvals and historical terms", async (t) => {
  const store = fixture(t);
  const read = await office(t, store, CEDAR);
  const { draft } = (await read(route)).data;
  const save = {
    serviceId: primary,
    expectedRevision: 0,
    draft: { ...draft, rule: "C", requestContact: "office" },
  };
  const approve = {
    serviceId: primary,
    expectedRevision: 1,
    acknowledged: true,
    ...hvac,
  };
  assert.equal((await read(route, "PUT", save)).status, 200);
  assert.equal((await read(route + "/approve", "POST", approve)).status, 200);

  for (const [ctx, status] of [
    [MAPLE, 404],
    [{ ...CEDAR, role: "dispatcher" }, 403],
    [{ ...CEDAR, impersonatedTenantId: MAPLE.tenantId }, 403],
    [null, 403],
    [undefined, 403],
  ]) {
    const call = await office(t, store, ctx);
    for (const [path, method, body] of [
      ["/setup/cedar-air"],
      ["/capacity-demo/cedar-air"],
      ["/visit-demo/cedar-air"],
      ["/visit-demo/cedar-air/office"],
      ["/recovery-demo/cedar-air"],
      ["/cancel-demo/cedar-air"],
      ["/contact-demo/cedar-air"],
      ["/inbox-demo/cedar-air"],
      ["/reminder-demo/cedar-air"],
      ["/day-demo/cedar-air/office"],
      ["/day-demo/cedar-air/homeowner"],
      [officeDay],
      [homeDay],
      [officeDay, "POST", { action: "pause", version: randomUUID() }],
      [
        homeDay,
        "POST",
        {
          action: "confirm",
          version: randomUUID(),
          revision: 2,
          accepted: true,
        },
      ],
      [reminder + "basic"],
      [reminder + "plus", "POST", { action: "reset", version: randomUUID() }],
      [inbox],
      [inbox, "POST", { action: "approve", id: "RQ-101" }],
      [inbox, "POST", { action: "confirm", id: "RQ-101" }],
      [contact, "POST", { action: "status", intent: randomUUID() }],
      [contact, "POST", { action: "start", intent: randomUUID() }],
      [cancellation + "open"],
      [
        cancellation + "lost",
        "POST",
        { action: "cancel", reference: "BN-00000001" },
      ],
      [recovery + "timeout"],
      [recovery + "save", "POST", startRecovery()],
      [
        recovery + "unknown",
        "POST",
        { action: "check", reference: "BN-01234567" },
      ],
      [visit],
      [visit + "/office"],
      [visit + "/status", "POST", { intent: randomUUID() }],
      [visit + "/confirm", "POST", confirmVisit(randomUUID())],
      [capacity + "overlap"],
      [capacity + "limit", "POST", { action: "pause" }],
      ["/eligibility/cedar-air"],
      ["/eligibility-demo/cedar-air"],
      ["/eligibility-demo/oak-valley"],
      ["/eligibility-demo/clover-pest"],
      [eligibility],
      [demo],
      [treeDemo],
      [pestDemo],
      [
        treeDemo + "/zip",
        "POST",
        { serviceId: primary, revision: 2, zip: "44113" },
      ],
      [pestDemo + "/check", "POST", house],
      [
        eligibility + "/zip",
        "POST",
        { serviceId: primary, revision: 2, zip: "44113" },
      ],
      [demo + "/check", "POST", house],
      [demo + "/openings", "POST", house],
      [eligibility + "/openings", "POST", house],
      [route],
      [route + "/catalog"],
      [services],
      [detail],
      [detail, "PUT", { ...save, serviceId: second }],
      [detail + "/approve", "POST", { ...approve, serviceId: second }],
      [detail + "/approvals/2"],
      [route, "PUT", save],
      [route + "/approve", "POST", approve],
      [route + "/approvals/2"],
    ]) {
      const result = await call(path, method, body, {
        "x-tenant-id": CEDAR.tenantId,
        "x-role": "owner",
      });
      assert.equal(result.status, status);
      assert.deepEqual(Object.keys(result.data), ["code"]);
    }
  }
  assert.equal((await read(route)).data.revision, 2);
});

test("A direct link opens the office shell without exposing the API to another site", async (t) => {
  const { origin } = await (await office(t, fixture(t), CEDAR))(route);
  async function navigate(path) {
    const req = request(origin + path, {
      headers: {
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
        "sec-fetch-site": "cross-site",
      },
    });
    const response = once(req, "response");
    req.end();
    const [res] = await response;
    res.resume();
    return res.statusCode;
  }
  assert.equal(await navigate("/setup/cedar-air"), 200);
  assert.equal(await navigate("/eligibility/cedar-air"), 200);
  assert.equal(await navigate("/eligibility-demo/cedar-air"), 200);
  assert.equal(await navigate("/visit-demo/cedar-air"), 200);
  assert.equal(await navigate("/visit-demo/cedar-air/office"), 200);
  assert.equal(await navigate(visit + "/office"), 403);
  assert.equal(await navigate("/recovery-demo/cedar-air"), 200);
  assert.equal(await navigate(recovery + "timeout"), 403);
  assert.equal(await navigate("/cancel-demo/cedar-air"), 200);
  assert.equal(await navigate("/contact-demo/cedar-air"), 200);
  assert.equal(await navigate(contact), 403);
  assert.equal(await navigate("/inbox-demo/cedar-air"), 200);
  assert.equal(await navigate(inbox), 403);
  assert.equal(await navigate("/reminder-demo/cedar-air"), 200);
  assert.equal(await navigate(reminder + "basic"), 403);
  for (const endpoint of [officeDay, homeDay]) {
    assert.equal(await navigate(endpoint.slice(4)), 200);
    assert.equal(await navigate(endpoint), 403);
  }
  assert.equal(await navigate(cancellation + "open"), 403);
  assert.equal(await navigate(eligibility), 403);
  assert.equal(await navigate("/setup/maple-air"), 404);
  assert.equal(await navigate(route), 403);
});

test("Only loopback, same-origin JSON writes to known resources reach storage", async (t) => {
  const call = await office(t, fixture(t), CEDAR);
  const { data, origin } = await call(route);
  const save = { serviceId: primary, expectedRevision: 0, draft: data.draft };
  for (const path of [
    route + "?tenantId=maple-air",
    "/setup-store.mjs",
    "/tmp/booknow-s02/setup.sqlite",
    route + "/publish",
  ]) {
    assert.equal((await call(path)).status, 404);
  }
  assert.equal((await call(route, "POST", save)).status, 405);
  assert.equal(
    (await call(route, "PUT", save, { origin: "https://invalid.example" }))
      .status,
    403,
  );
  assert.equal(
    (await call(route, "PUT", save, { "content-type": "text/plain" })).status,
    400,
  );
  for (const invalid of [
    "{",
    "x".repeat(4097),
    { ...save, role: "owner" },
    { ...save, draft: { ...save.draft, tenantId: MAPLE.tenantId } },
  ]) {
    assert.equal((await call(route, "PUT", invalid)).status, 400);
  }
  for (const headers of [{ host: "example.invalid" }, {}]) {
    const req = request(origin + route, {
      method: "PUT",
      headers: { "content-type": "application/json", ...headers },
    });
    const response = once(req, "response");
    req.end(JSON.stringify(save));
    const [res] = await response;
    res.resume();
    assert.equal(res.statusCode, 403);
  }
  assert.deepEqual((await call(route)).data, data);
});

test("Eligibility checks only latest approved terms and rechecks the revision and ZIP on each step", async (t) => {
  const store = fixture(t);
  const call = await office(t, store, CEDAR);
  const offer = (await call(route)).data;
  const draft = { ...offer.draft, rule: "A", calendarOwner: "crew-1" };
  const save = (expectedRevision, draft) =>
    call(route, "PUT", { serviceId: primary, expectedRevision, draft });
  const approve = (expectedRevision) =>
    call(route + "/approve", "POST", {
      serviceId: primary,
      expectedRevision,
      acknowledged: true,
      ...hvac,
    });
  await save(0, draft);
  const zip = { serviceId: primary, revision: 2, zip: house.zip };
  assert.deepEqual((await call(eligibility)).data, { offers: [] });
  assert.equal((await call(eligibility + "/check", "POST", house)).status, 409);
  await approve(1);
  const {
    data: { offers },
  } = await call(eligibility);
  assert.equal(offers.length, 1);
  assert.deepEqual(Object.keys(offers[0]).sort(), [
    "businessName",
    "color",
    "durationMinutes",
    "exclusions",
    "feeCents",
    "revision",
    "rule",
    "serviceDescription",
    "serviceId",
    "serviceName",
    "templateId",
    "tradeId",
    "visitType",
  ]);
  assert.equal(offers[0].feeCents, 9900);
  const outside = await call(eligibility + "/zip", "POST", {
    ...zip,
    zip: "44107",
  });
  assert.deepEqual(outside.data, { decision: "OUT_OF_AREA" });
  const inside = await call(eligibility + "/zip", "POST", zip);
  assert.equal(inside.data.decision, "ADDRESS_REQUIRED");
  assert(inside.data.addresses.some((a) => a.id === house.addressId));
  const check = (edits = {}) =>
    call(eligibility + "/check", "POST", { ...house, ...edits });
  assert.deepEqual((await check({ zip: "44107" })).data, outside.data);
  assert.deepEqual((await check({ addressId: "maple-home" })).data, {
    decision: "ADDRESS_UNVERIFIED",
  });
  await save(2, {
    ...draft,
    feeCents: 11100,
    serviceName: "Unapproved edit",
    rule: "C",
    calendarOwner: null,
    requestContact: "office",
  });
  assert.deepEqual((await call(eligibility)).data, { offers });
  assert.deepEqual((await check()).data, { decision: "ELIGIBLE" });
  const openings = () => call(eligibility + "/openings", "POST", house);
  assert.deepEqual((await openings()).data, tuesday);
  await approve(3);
  const snapshot = store.list(CEDAR, "cedar-air");
  for (const stale of [
    await check(),
    await openings(),
    await call(eligibility + "/zip", "POST", zip),
  ]) {
    assert.equal(stale.status, 409);
    assert.deepEqual(stale.data, { code: "REVIEW_CHANGED" });
  }
  assert.deepEqual((await check({ revision: 4 })).data, {
    decision: "OFFICE_REVIEW",
  });
  assert.deepEqual(
    (await call(eligibility + "/openings", "POST", { ...house, revision: 4 }))
      .data,
    { decision: "OFFICE_REVIEW" },
  );
  assert.deepEqual(store.list(CEDAR, "cedar-air"), snapshot);
});

const tuesday = {
  decision: "ELIGIBLE",
  date: "2027-01-05",
  timeZone: "America/New_York",
  openings: [
    { start: "2027-01-05T14:30:00.000Z", end: "2027-01-05T15:30:00.000Z" },
  ],
};

test("Openings use a fresh crew day, never hold time and distinguish closed from unknown", async (t) => {
  const store = fixture(t);
  const initial = store.list(CEDAR, "cedar-air");
  const day = sampleSchedule();
  const before = structuredClone(day);
  let reads = 0;
  const call = await office(t, store, CEDAR, (company, crew) => {
    reads++;
    assert.equal(company, "cedar-air");
    assert.equal(crew, "crew-1");
    return day;
  });
  const openings = () => call(demo + "/openings", "POST", house);
  assert.deepEqual((await call(demo + "/check", "POST", house)).data, {
    decision: "ELIGIBLE",
  });
  assert.equal(reads, 0);
  assert.deepEqual((await openings()).data, tuesday);
  assert.deepEqual((await openings()).data, tuesday);
  assert.deepEqual(day, before);
  day.requests = [];
  assert.deepEqual((await openings()).data, tuesday);
  // Only the crew's travel interval is now busy.
  day.calendarBusy.push({
    start: "2027-01-05T15:45:00.000Z",
    end: "2027-01-05T15:46:00.000Z",
  });
  assert.deepEqual((await openings()).data, { ...tuesday, openings: [] });
  day.calendarBusy = null;
  const unavailable = await openings();
  assert.equal(unavailable.status, 503);
  assert.deepEqual(unavailable.data, { code: "SCHEDULE_UNAVAILABLE" });
  day.calendarBusy = before.calendarBusy;
  assert.deepEqual((await openings()).data, tuesday);
  assert.equal(reads, 6);
  assert.deepEqual(store.list(CEDAR, "cedar-air"), initial);
});

test("A submitted office request stays unscheduled and leaves Tuesday open", async (t) => {
  const inbox = openRequestStore(":memory:");
  t.after(() => inbox.close());
  const cedar = inbox.forMerchant("cedar-air");
  cedar.saveRule({ service: "tuneup", rule: "C" });
  const call = await office(t, fixture(t), CEDAR, () => ({
    ...sampleSchedule(),
    requests: cedar.list(),
  }));
  const openings = () => call(demo + "/openings", "POST", house);
  assert.deepEqual((await openings()).data, tuesday);
  const receipt = cedar.submit({
    intent: second,
    service: "tuneup",
    zip: "44113",
    source: "direct",
  });
  assert.equal(receipt.status, "requested");
  assert.deepEqual((await openings()).data, tuesday);
  assert.deepEqual(cedar.list(), [receipt]);
});

test("Only a current eligible offer may read the crew schedule", async (t) => {
  let reads = 0;
  const call = await office(t, fixture(t), CEDAR, () => {
    reads++;
    return sampleSchedule();
  });
  const path = demo + "/openings";
  assert.equal((await call(path)).status, 405);
  assert.equal((await call(path, "PUT", house)).status, 405);
  assert.equal(
    (await call(path, "POST", house, { origin: "https://example.invalid" }))
      .status,
    403,
  );
  assert.equal(
    (await call(eligibility + "/openings", "POST", house)).status,
    409,
  );
  assert.equal(
    (await call(path, "POST", { ...house, revision: 4 })).status,
    409,
  );
  for (const extra of [
    { calendarOwner: "crew-1" },
    { durationMinutes: 15 },
    { date: tuesday.date },
    { decision: "ELIGIBLE" },
    { now: "07:00" },
    { openings: [] },
    { timeZone: tuesday.timeZone },
    { zip: "4411" },
  ]) {
    const result = await call(path, "POST", { ...house, ...extra });
    assert.equal(result.status, 400);
    assert.deepEqual(result.data, { code: "INVALID_ELIGIBILITY" });
  }
  for (const [extra, decision] of [
    [{ addressId: "oak-home" }, "ADDRESS_UNVERIFIED"],
    [{ zip: "44107" }, "OUT_OF_AREA"],
    [{ urgency: "URGENT" }, "URGENT"],
    [{ system: "OTHER" }, "SERVICE_UNSUPPORTED"],
  ]) {
    assert.deepEqual((await call(path, "POST", { ...house, ...extra })).data, {
      decision,
    });
  }
  assert.equal(reads, 0);
});

test("The private approved on-site duration controls the fit independently of the demo", async (t) => {
  const call = await office(t, fixture(t), CEDAR);
  const { draft } = (await call(route)).data;
  for (const [i, durationMinutes] of [45, 75].entries()) {
    const revision = (i + 1) * 2;
    assert.equal(
      (
        await call(route, "PUT", {
          serviceId: primary,
          expectedRevision: revision - 2,
          draft: {
            ...draft,
            rule: "A",
            calendarOwner: "crew-1",
            durationMinutes,
          },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call(route + "/approve", "POST", {
          serviceId: primary,
          expectedRevision: revision - 1,
          acknowledged: true,
          ...hvac,
        })
      ).status,
      200,
    );
    const res = await call(eligibility + "/openings", "POST", {
      ...house,
      revision,
    });
    assert.deepEqual(res.data, {
      ...tuesday,
      openings:
        i === 0
          ? [{ ...tuesday.openings[0], end: "2027-01-05T15:15:00.000Z" }]
          : [],
    });
    assert.deepEqual(
      (await call(demo + "/openings", "POST", house)).data,
      tuesday,
    );
  }
});

function control({ epoch, revision }, action) {
  return { epoch, revision, action };
}

function attempt({ epoch }, choice) {
  return { epoch, action: "claim", choice };
}

test("Only consent to the reviewed visit can create a booking in the Cedar sample", async (t) => {
  const setup = fixture(t);
  const call = await office(t, setup, CEDAR);
  const saved = setup.list(CEDAR, "cedar-air");
  const prior = (await call(capacity + "overlap")).data;
  const { visit: terms, available } = (await call(visit)).data;
  assert.equal(available, true);
  assert.deepEqual(terms, {
    company: "cedar-air",
    businessName: "Cedar & Air",
    serviceName: "Heating & cooling diagnostic",
    revision: 2,
    start: "2027-01-12T14:30:00.000Z",
    end: "2027-01-12T15:30:00.000Z",
    feeCents: 9900,
    timeZone: "America/New_York",
  });
  for (const path of [
    "/api/visit-demo/maple-air",
    "/visit-demo/oak-valley/office",
    visit + "/reset",
    visit + "/confirm?company=maple-air",
    "/visit-store.mjs",
    "/tmp/booknow-s04/test-visit.sqlite",
  ])
    assert.equal((await call(path)).status, 404);
  const submit = visit + "/confirm",
    lookup = visit + "/status";
  const intent = randomUUID(),
    body = confirmVisit(intent);
  assert.equal((await call(submit)).status, 405);
  assert.equal((await call(lookup)).status, 405);
  assert.equal((await call(visit + "/office", "POST", body)).status, 405);
  assert.equal(
    (await call(submit, "POST", body, { origin: "https://example.invalid" }))
      .status,
    403,
  );
  assert.equal(
    (await call(submit, "POST", body, { "content-type": "text/plain" })).status,
    400,
  );
  for (const data of [
    "{",
    null,
    {},
    [body],
    { intent, revision: 2 },
    { ...body, accepted: false },
    { ...body, accepted: "true" },
    { ...body, intent: "another" },
    { ...body, revision: "2" },
    { ...body, revision: 0 },
    { ...body, company: "maple-air" },
    { ...body, feeCents: 100 },
    { ...body, start: terms.start },
    { ...body, serviceId: "primary" },
    { ...body, phone: "sample" },
    { ...body, address: "sample" },
    { ...body, calendarOwner: "crew-1" },
  ]) {
    const result = await call(submit, "POST", data);
    assert.equal(result.status, 400);
    assert.deepEqual(result.data, { code: "INVALID_VISIT" });
  }
  assert.equal((await call(lookup, "POST", body)).status, 400);
  const changed = await call(submit, "POST", { ...body, revision: 1 });
  assert.equal(changed.status, 409);
  assert.deepEqual(changed.data, { code: "REVIEW_CHANGED" });
  assert.deepEqual((await call(lookup, "POST", { intent })).data, {
    receipt: null,
  });
  assert.deepEqual((await call(visit + "/office")).data, { records: null });
  const result = await call(submit, "POST", body);
  assert.equal(result.status, 200);
  const { reference } = result.data.receipt;
  assert.match(reference, /^BN-[0-9A-F]{8}$/);
  assert.deepEqual(result.data, { receipt: { ...terms, reference } });
  assert.deepEqual((await call(visit)).data, {
    visit: terms,
    available: false,
  });
  assert.deepEqual((await call(capacity + "overlap")).data, prior);
  assert.deepEqual(
    (await call(demo + "/openings", "POST", house)).data,
    tuesday,
  );
  assert.deepEqual(setup.list(CEDAR, "cedar-air"), saved);
  await call(capacity + "overlap", "POST", control(prior, "reset"));
  assert.deepEqual((await call(lookup, "POST", { intent })).data, result.data);
});

// Independent processes share only disposable test databases. The journey
// additionally shares its approved service history across both processes.
async function visitHost(file, journey) {
  const preview = new URL("./setup-preview.mjs", import.meta.url);
  const setup = new URL("./setup-store.mjs", import.meta.url);
  const runner = new URL("./journey-preview.mjs", import.meta.url);
  const program = journey
    ? `
    import { journeyPreview } from ${JSON.stringify(runner.href)};
    import { dirname } from "node:path";
    const server = journeyPreview(dirname(process.argv[1]),{calendar:${journey === "calendar" || journey === "disconnect"}, recovery:${journey === "disconnect"}});
    process.once("disconnect",()=>server.close());
    server.listen(0,"127.0.0.1",()=>process.send(server.address().port));`
    : `import { createSetupServer } from ${JSON.stringify(preview.href)};
    import { CEDAR, openSetupStore } from ${JSON.stringify(setup.href)};
    const store=openSetupStore(":memory:");
    const server=createSetupServer({store,context:CEDAR,
      visitFile:process.argv[1],recoveryFile:process.argv[1]+".recovery",
      cancelFile:process.argv[1]+".cancel",contactFile:process.argv[1]+".contact",
      inboxFile:process.argv[1]+".inbox",reminderFile:process.argv[1]+".reminder",
      dayFile:process.argv[1]+".day"});
    process.once("disconnect",()=>server.close(()=>store.close()));
    server.listen(0,"127.0.0.1",()=>process.send(server.address().port));`;
  const child = spawn(
    process.execPath,
    ["--input-type=module", "-e", program, file],
    {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      timeout: 15000,
    },
  );
  const exit = once(child, "exit");
  const [port] = await Promise.race([
    once(child, "message"),
    exit.then(() => {
      throw new Error("Test visit host exited before startup");
    }),
  ]);
  return {
    call: client(port),
    async close() {
      if (child.connected) child.disconnect();
      assert.deepEqual(await exit, [0, null]);
    },
  };
}

function visitProcesses(t, journey = false) {
  const dir = mkdtempSync(join(tmpdir(), "booknow-visit-host-"));
  const file = join(dir, "visit.sqlite");
  const running = [];
  t.after(async () => {
    try {
      await Promise.all(running.map((host) => host.close()));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  return {
    file,
    async open() {
      const host = await visitHost(file, journey);
      running.push(host);
      return host;
    },
    async stop() {
      await Promise.all(running.map((host) => host.close()));
      running.length = 0;
    },
  };
}

test("Independent HTTP processes compete, restart and replay one matching visit, job and event", async (t) => {
  const { file, open, stop } = visitProcesses(t);
  const left = await open();
  const right = await open();
  const hosts = [left, right],
    intents = [randomUUID(), randomUUID()];
  const terms = (await left.call(visit)).data;
  assert(terms.available);
  assert.deepEqual((await right.call(visit)).data, terms);
  const results = await Promise.all(
    hosts.map(({ call }, i) =>
      call(visit + "/confirm", "POST", confirmVisit(intents[i])),
    ),
  );
  const winner = results.findIndex((r) => r.status === 200);
  assert.notEqual(winner, -1);
  const other = 1 - winner;
  assert.equal(results[other].status, 409);
  assert.deepEqual(results[other].data, { code: "OCCUPIED" });
  const { receipt } = results[winner].data;
  const records = (await hosts[other].call(visit + "/office")).data.records;
  const { jobId } = records.job;
  const { eventId } = records.event;
  assert(jobId && eventId && jobId !== eventId);
  assert.deepEqual(records, {
    booking: receipt,
    job: { ...receipt, jobId },
    event: { ...receipt, jobId, eventId },
  });
  assert.deepEqual(receipt, { ...terms.visit, reference: receipt.reference });
  await stop();
  const restarted = await open();
  const { call } = restarted;
  assert.deepEqual(
    (await call(visit + "/status", "POST", { intent: intents[winner] })).data,
    { receipt },
  );
  assert.deepEqual(
    (await call(visit + "/status", "POST", { intent: intents[other] })).data,
    { receipt: null },
  );
  const replay = await call(
    visit + "/confirm",
    "POST",
    confirmVisit(intents[winner]),
  );
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.data, { receipt });
  assert.equal(
    (await call(visit + "/confirm", "POST", confirmVisit(intents[other])))
      .status,
    409,
  );
  assert.deepEqual((await call(visit + "/office")).data, { records });
  assert.deepEqual((await call(visit)).data, { ...terms, available: false });
  // Verify physical rows independently of the HTTP serializer. A drifted
  // substitute must not yield a second opening or an unverified receipt.
  const check = new DatabaseSync(file);
  try {
    for (const table of ["bookings", "jobs", "calendar_events"]) {
      const rows = check
        .prepare(
          `SELECT company, reference, jobId, start, end, feeCents FROM ${table}`,
        )
        .all();
      assert.equal(rows.length, 1);
      const { company, reference, start, end, feeCents } = receipt;
      assert.deepEqual(
        { ...rows[0] },
        { company, reference, jobId, start, end, feeCents },
      );
    }
    check.exec("UPDATE calendar_events SET feeCents = 1");
    for (const [path, method, body] of [
      [visit],
      [visit + "/office"],
      [visit + "/status", "POST", { intent: intents[winner] }],
      [visit + "/confirm", "POST", confirmVisit(intents[winner])],
      [visit + "/confirm", "POST", confirmVisit(intents[other])],
    ]) {
      const response = await call(path, method, body);
      assert.equal(response.status, 503);
      assert.deepEqual(response.data, { code: "SETUP_UNAVAILABLE" });
    }
  } finally {
    check.close();
  }
});

test("Each sample visit day checks eligibility and travel", () => {
  for (const invalid of [0, 1.5, 10, "2"])
    assert.throws(() => visitSample(invalid));
  for (const [index, date] of [
    "01-12",
    "01-19",
    "01-26",
    "02-02",
    "02-09",
    "02-16",
    "02-23",
    "03-02",
    "03-09",
  ].entries()) {
    const { visit: offer, crew, available } = visitSample(index + 1);
    const base = "2027-" + date + "T";
    assert.equal(offer.start, base + "14:30:00.000Z");
    assert.equal(offer.end, base + "15:30:00.000Z");
    assert.equal(crew, "crew-1");
    assert.equal(offer.feeCents, 9900);
    assert(available(null));
    const busy = (start) => [
      { start: base + start + ":00.000Z", end: base + "16:15:00.000Z" },
    ];
    assert(!available(null, busy("15:59")));
    assert(available(null, busy("16:00")));
    assert(!available({ job: offer, event: offer }));
  }
});

test("The recovery API accepts only reviewed sample visits and checks for their own references", async (t) => {
  const store = fixture(t);
  const call = await office(t, store, CEDAR);
  const path = recovery + "timeout",
    body = startRecovery();
  const saved = store.list(CEDAR, "cedar-air");
  const prior = (await call(visit)).data;
  const fresh = (await call(path)).data;
  assert.equal(fresh.state, "READY");
  for (const url of [
    "/recovery-demo/maple-air",
    "/api/recovery-demo/oak-valley/save",
    recovery + "other",
    path + "?force=true",
    "/recovery-store.mjs",
    "/tmp/booknow-s04/recovery.sqlite.calendar",
  ])
    assert.equal((await call(url)).status, 404);
  assert.equal((await call(path, "PUT", body)).status, 405);
  assert.equal(
    (await call(path, "POST", body, { origin: "https://example.invalid" }))
      .status,
    403,
  );
  assert.equal(
    (await call(path, "POST", body, { "content-type": "text/plain" })).status,
    400,
  );
  for (const data of [
    "{",
    null,
    [],
    {},
    { action: "reset" },
    { action: "check" },
    { action: "check", reference: "pending" },
    { ...body, action: "cancel" },
    { ...body, accepted: false },
    { ...body, accepted: 1 },
    { ...body, revision: "2" },
    { ...body, intent: "invalid" },
    { ...body, feeCents: 10 },
    { ...body, company: "maple-air" },
    { ...body, scenario: "changed" },
    { ...body, phone: "sample" },
    { ...body, state: "CONFIRMED" },
    { ...body, jobId: randomUUID() },
    { ...body, eventId: randomUUID() },
  ]) {
    const invalid = await call(path, "POST", data);
    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.data, { code: "INVALID_RECOVERY" });
  }
  assert.equal(
    (await call(path, "POST", { ...body, revision: 1 })).status,
    409,
  );
  assert.deepEqual((await call(path)).data, fresh);
  const { data: pending } = await call(path, "POST", body);
  assert.equal(pending.state, "PENDING");
  const check = { action: "check", reference: pending.reference };
  assert.equal((await call(recovery + "save", "POST", check)).status, 409);
  assert.equal(
    (await call(path, "POST", { ...check, accepted: true })).status,
    400,
  );
  assert.equal(
    (
      await call(path, "POST", {
        ...check,
        reference:
          pending.reference === "BN-00000000" ? "BN-00000001" : "BN-00000000",
      })
    ).status,
    409,
  );
  assert.deepEqual((await call(path)).data, pending);
  assert.deepEqual((await call(visit)).data, prior);
  assert.deepEqual((await call(visit + "/office")).data, { records: null });
  assert.deepEqual(store.list(CEDAR, "cedar-air"), saved);
});

function recoveryRows(file, scenario) {
  return scenarioRows(file + ".recovery", scenario);
}

function scenarioRows(path, scenario) {
  const read = (name, tables) => {
    const db = new DatabaseSync(name, { readOnly: true });
    try {
      return tables.map((table) =>
        db.prepare(`SELECT * FROM ${table} WHERE scenario=?`).all(scenario),
      );
    } finally {
      db.close();
    }
  };
  const [bookings, jobs] = read(path, ["bookings", "jobs"]);
  const [events, busy] = read(path + ".calendar", [
    "calendar_events",
    "calendar_busy",
  ]);
  return { bookings, jobs, events, busy };
}

test("Calendar and office commit independently. Restart and competing checks never insert twice", async (t) => {
  const { open, file, stop } = visitProcesses(t);
  const hosts = [await open(), await open()];
  const { call } = hosts[0];
  const pending = new Map();
  await call(recovery + "timeout");
  // An independent observer counts actual insert attempts, even when a
  // second call would otherwise disappear behind the table's unique key.
  const audit = new DatabaseSync(file + ".recovery.calendar");
  try {
    audit.exec(`CREATE TABLE observed_writes (scenario TEXT NOT NULL);
      CREATE TRIGGER observe BEFORE INSERT ON calendar_events BEGIN
        INSERT INTO observed_writes VALUES (NEW.scenario);
        SELECT RAISE(IGNORE) WHERE EXISTS (
          SELECT 1 FROM calendar_events WHERE scenario=NEW.scenario
        );
      END;`);
  } finally {
    audit.close();
  }
  for (const day of ["timeout", "save", "unknown", "changed"]) {
    const path = recovery + day;
    for (const host of hosts)
      assert.equal((await host.call(path)).data.state, "READY");
    const actions = [startRecovery(), startRecovery()];
    const results = await Promise.all(
      hosts.map((h, i) => h.call(path, "POST", actions[i])),
    );
    const rows = recoveryRows(file, day);
    if (day === "changed") {
      for (const r of results) {
        assert.equal(r.status, 200);
        assert.equal(r.data.state, "UNAVAILABLE");
        assert.equal(r.data.held, false);
        assert.equal(r.data.reference, null);
      }
      assert.equal(rows.busy.length, 1);
      assert.deepEqual(
        [rows.bookings.length, rows.jobs.length, rows.events.length],
        [0, 0, 0],
      );
      assert.equal((await call(path)).data.state, "UNAVAILABLE");
      assert.equal((await call(path)).data.attempts, 0);
      continue;
    }
    const winner = results.findIndex((r) => r.status === 200);
    assert.notEqual(winner, -1);
    assert.equal(results[1 - winner].status, 409);
    assert.deepEqual(results[1 - winner].data, { code: "OCCUPIED" });
    const before = results[winner].data;
    assert.deepEqual(before, {
      scenario: day,
      visit: before.visit,
      state: "PENDING",
      held: true,
      attempts: 1,
      checks: 0,
      reference: before.reference,
      jobId: null,
      eventId: null,
    });
    assert.match(before.reference, /^BN-[0-9A-F]{8}$/);
    assert.deepEqual(
      [rows.bookings.length, rows.jobs.length, rows.events.length],
      [1, 0, 1],
    );
    assert.equal(rows.bookings[0].state, "PENDING");
    assert.equal(rows.events[0].reference, before.reference);
    assert.deepEqual((await call(path, "POST", actions[winner])).data, before);
    pending.set(day, { before, body: actions[winner], event: rows.events[0] });
  }
  await stop();
  const readers = [await open(), await open()];
  for (const [day, { before, body, event }] of pending) {
    const path = recovery + day;
    for (const h of readers)
      assert.deepEqual((await h.call(path)).data, before);
    assert.equal(
      (await readers[0].call(path, "POST", startRecovery())).status,
      409,
    );
    const checks = await Promise.all(
      readers.map((h) =>
        h.call(path, "POST", { action: "check", reference: before.reference }),
      ),
    );
    for (const r of checks) assert.equal(r.status, 200);
    const { data: after } = await readers[0].call(path);
    const rows = recoveryRows(file, day);
    assert.equal(rows.bookings.length, 1);
    assert.deepEqual(rows.events, [event]);
    assert.equal(after.attempts, 1);
    assert.equal(after.reference, before.reference);
    assert.equal(after.held, true);
    if (day === "unknown") {
      assert.deepEqual(after, { ...before, checks: 2 });
      assert.equal(rows.jobs.length, 0);
      assert.equal(rows.bookings[0].state, "PENDING");
    } else {
      assert.deepEqual(after, {
        ...before,
        state: "CONFIRMED",
        checks: 1,
        jobId: event.jobId,
        eventId: event.eventId,
      });
      assert.equal(rows.jobs.length, 1);
      for (const k of [
        "reference",
        "jobId",
        "eventId",
        "company",
        "feeCents",
        "start",
        "end",
      ])
        assert.equal(rows.jobs[0][k], event[k]);
    }
    assert.deepEqual((await readers[1].call(path, "POST", body)).data, after);
    assert.equal(
      (await readers[0].call(path, "POST", startRecovery())).status,
      409,
    );
  }
  await stop();
  const final = await open();
  assert.equal(
    (await final.call(recovery + "changed")).data.state,
    "UNAVAILABLE",
  );
  assert.equal((await final.call(recovery + "unknown")).data.state, "PENDING");
  for (const day of ["timeout", "save"])
    assert.equal((await final.call(recovery + day)).data.state, "CONFIRMED");
  const calendar = new DatabaseSync(file + ".recovery.calendar", {
    readOnly: true,
  });
  try {
    const observed = calendar
      .prepare("SELECT scenario FROM observed_writes ORDER BY scenario")
      .all();
    assert.deepEqual(
      observed.map((row) => row.scenario),
      ["save", "timeout", "unknown"],
    );
  } finally {
    calendar.close();
  }
});

test("Late work during travel keeps an otherwise matching visit pending across restart", async (t) => {
  const { open, file, stop } = visitProcesses(t);
  const { call } = await open();
  const path = recovery + "timeout",
    start = startRecovery();
  const { data: pending } = await call(path, "POST", start);
  const check = { action: "check", reference: pending.reference };
  const db = new DatabaseSync(file + ".recovery.calendar");
  try {
    db.prepare(
      "INSERT INTO calendar_busy (scenario, start, end) VALUES (?, ?, ?)",
    ).run("timeout", "2027-01-19T15:59:00.000Z", "2027-01-19T16:15:00.000Z");
  } finally {
    db.close();
  }
  const { data: held } = await call(path, "POST", check);
  assert.deepEqual(held, { ...pending, checks: 1 });
  await stop();
  const restarted = await open();
  assert.deepEqual((await restarted.call(path)).data, held);
  assert.deepEqual((await restarted.call(path, "POST", start)).data, held);
  const rows = recoveryRows(file, "timeout");
  assert.deepEqual(
    [rows.bookings.length, rows.jobs.length, rows.events.length],
    [1, 0, 1],
  );
  assert.equal(rows.bookings[0].state, "PENDING");
});

const replaceVisit = (reference) => ({
  action: "replace",
  reference,
  ...confirmVisit(randomUUID()),
});

test("A Cedar cancellation applies to one original reference only", async (t) => {
  const setup = fixture(t);
  const call = await office(t, setup, CEDAR);
  const path = cancellation + "open";
  const before = setup.list(CEDAR, "cedar-air");
  const other = await call(recovery + "timeout", "POST", startRecovery());
  const prior = await call(
    visit + "/confirm",
    "POST",
    confirmVisit(randomUUID()),
  );
  const first = await call(path);
  const { reference } = first.data;
  const cancel = { action: "cancel", reference };
  const replacement = replaceVisit(reference);
  for (const wrong of [
    "/cancel-demo/maple-air",
    "/api/cancel-demo/oak-valley/open",
    cancellation + "other",
    path + "?reference=" + reference,
    "/cancel-store.mjs",
    "/tmp/booknow-s04/cancel.sqlite",
  ])
    assert.equal((await call(wrong)).status, 404);
  assert.equal((await call(path, "DELETE")).status, 405);
  assert.equal(
    (await call(path, "POST", cancel, { origin: "https://example.invalid" }))
      .status,
    403,
  );
  assert.equal(
    (await call(path, "POST", cancel, { "content-type": "text/plain" })).status,
    400,
  );
  for (const body of [
    "{",
    null,
    [],
    {},
    { action: "reset", reference },
    { action: "cancel" },
    { ...cancel, reference: [reference] },
    { ...cancel, company: "maple-air" },
    { ...cancel, scenario: "lost" },
    { ...cancel, available: true },
    { ...cancel, eventId: randomUUID() },
    { ...replacement, feeCents: 1 },
    { ...replacement, accepted: false },
    { ...replacement, accepted: "true" },
    { ...replacement, intent: 7 },
    { ...replacement, revision: "2" },
  ]) {
    const response = await call(path, "POST", body);
    assert.equal(response.status, 400);
    assert.deepEqual(response.data, { code: "INVALID_CANCEL" });
  }
  for (const wrong of [
    other.data.reference,
    prior.data.receipt.reference,
    (await call(cancellation + "busy")).data.reference,
  ]) {
    assert.equal(
      (await call(path, "POST", { ...cancel, reference: wrong })).status,
      409,
    );
  }
  assert.equal((await call(path, "POST", replacement)).status, 409);
  assert.deepEqual(await call(path), first);
  assert.equal((await call(path, "POST", cancel)).data.state, "CANCELLED");
  const stale = await call(path, "POST", { ...replacement, revision: 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, "REVIEW_CHANGED");
  assert.equal((await call(path)).data.available, true);
  assert.deepEqual((await call(recovery + "timeout")).data, other.data);
  assert.deepEqual(
    (await call(visit + "/office")).data.records.booking,
    prior.data.receipt,
  );
  assert.deepEqual(setup.list(CEDAR, "cedar-air"), before);
});

test("Competing offices cancel once, share one opening and cannot cancel its replacement", async (t) => {
  const { file, open, stop } = visitProcesses(t);
  const dbPath = file + ".cancel";
  const path = cancellation + "open";
  const hosts = [await open(), await open()];
  const [{ data: first }, { data: second }] = await Promise.all(
    hosts.map((h) => h.call(path)),
  );
  assert.deepEqual(first, second);
  assert.equal(first.state, "CONFIRMED");
  const { reference } = first;
  const cancel = { action: "cancel", reference };
  const before = scenarioRows(dbPath, "open");
  const untouched = scenarioRows(dbPath, "lost");
  const audit = new DatabaseSync(dbPath + ".calendar");
  try {
    audit.exec(`CREATE TABLE transitions (reference TEXT, prior TEXT, current TEXT);
      CREATE TRIGGER observe AFTER UPDATE OF state ON calendar_events BEGIN
      INSERT INTO transitions VALUES(NEW.reference, OLD.state, NEW.state); END;`);
  } finally {
    audit.close();
  }
  const results = await Promise.all(
    hosts.map((h) => h.call(path, "POST", cancel)),
  );
  assert(results.some((r) => r.data.state === "CANCELLED"));
  for (const r of results) {
    assert.equal(r.status, 200);
    assert.equal(r.data.reference, reference);
    assert.equal(r.data.attempts, 1);
    assert(["CANCELLED", "PENDING"].includes(r.data.state));
  }
  await stop();
  const readers = [await open(), await open()];
  for (const h of readers)
    assert.deepEqual((await h.call(path)).data, {
      ...first,
      state: "CANCELLED",
      available: true,
      attempts: 1,
    });
  const intents = readers.map(() => replaceVisit(reference));
  const bookings = await Promise.all(
    readers.map((h, i) => h.call(path, "POST", intents[i])),
  );
  const winner = bookings.findIndex((r) => r.status === 200);
  assert.notEqual(winner, -1);
  assert.equal(bookings[1 - winner].status, 409);
  assert.equal(bookings[1 - winner].data.code, "OCCUPIED");
  const saved = bookings[winner].data;
  assert.match(saved.replacement, /^BN-[0-9A-F]{8}$/);
  assert.notEqual(saved.replacement, reference);
  assert.deepEqual(saved, {
    ...first,
    state: "REPLACED",
    available: false,
    attempts: 1,
    replacement: saved.replacement,
  });
  const after = scenarioRows(dbPath, "open");
  for (const table of ["bookings", "jobs", "events"]) {
    assert.equal(after[table].length, 2);
    const original = after[table].find((r) => r.reference === reference);
    const active = after[table].find((r) => r.reference === saved.replacement);
    assert.deepEqual(
      { ...original },
      {
        ...before[table][0],
        state: "CANCELLED",
        ...(table === "bookings" ? { attempts: 1 } : {}),
      },
    );
    assert.equal(active.state, "CONFIRMED");
    for (const [key, value] of Object.entries(first.visit))
      assert.equal(active[key], value);
    for (const key of ["eventId", "jobId"]) {
      assert.notEqual(active[key], original[key]);
      assert.equal(
        active[key],
        after.bookings.find((r) => r.reference === saved.replacement)[key],
      );
    }
  }
  await stop();
  const { call } = await open();
  for (const replay of [
    cancel,
    { ...cancel, action: "check" },
    intents[winner],
  ]) {
    assert.deepEqual((await call(path, "POST", replay)).data, saved);
  }
  assert.equal(
    (await call(path, "POST", { ...cancel, reference: saved.replacement }))
      .status,
    409,
  );
  assert.deepEqual((await call(path)).data, saved);
  assert.deepEqual(scenarioRows(dbPath, "open"), after);
  assert.deepEqual(scenarioRows(dbPath, "lost"), untouched);
  const calendar = new DatabaseSync(dbPath + ".calendar", { readOnly: true });
  try {
    const records = calendar.prepare("SELECT * FROM transitions").all();
    assert.deepEqual(
      records.map((row) => ({ ...row })),
      [{ reference, prior: "CONFIRMED", current: "CANCELLED" }],
    );
  } finally {
    calendar.close();
  }
});

test("A lost cancellation reply holds through restart. New travel work prevents reopening", async (t) => {
  const { file, open, stop } = visitProcesses(t);
  const path = cancellation + "lost";
  const office = await open();
  const { data: first } = await office.call(path);
  const { reference } = first;
  const cancel = { action: "cancel", reference };
  const expected = { ...first, state: "PENDING", attempts: 1 };
  assert.deepEqual((await office.call(path, "POST", cancel)).data, expected);
  const pending = scenarioRows(file + ".cancel", "lost");
  assert.equal(pending.jobs[0].state, "CONFIRMED");
  assert.equal(pending.events[0].state, "CANCELLED");
  assert.equal(pending.bookings[0].state, "PENDING");
  await stop();
  const { call } = await open();
  assert.deepEqual((await call(path)).data, expected);
  assert.deepEqual((await call(path, "POST", cancel)).data, expected);
  assert.equal((await call(path, "POST", replaceVisit(reference))).status, 409);
  assert.deepEqual(scenarioRows(file + ".cancel", "lost"), pending);
  const check = { action: "check", reference };
  const restored = { ...expected, state: "CANCELLED", available: true };
  assert.deepEqual((await call(path, "POST", check)).data, restored);
  const busy = cancellation + "busy";
  const { data: next } = await call(busy);
  const conflict = await call(busy, "POST", {
    action: "cancel",
    reference: next.reference,
  });
  assert.deepEqual(conflict.data, {
    ...next,
    state: "CANCELLED",
    attempts: 1,
    available: false,
  });
  const { busy: blocks } = scenarioRows(file + ".cancel", "busy");
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].start, "2027-03-02T15:59:00.000Z");
  assert.equal(
    (await call(busy, "POST", replaceVisit(next.reference))).status,
    409,
  );
  await stop();
  const final = await open();
  assert.deepEqual((await final.call(busy)).data, conflict.data);
  assert.deepEqual((await final.call(path)).data, restored);
});

function agreeToDay({ version, visit }) {
  return {
    action: "confirm",
    version,
    revision: visit.revision,
    accepted: true,
  };
}

function addedToday(file) {
  return savedVisitRows(file + ".day");
}

function savedVisitRows(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return ["bookings", "jobs", "calendar_events"].map((table) =>
      db
        .prepare("SELECT * FROM " + table)
        .all()
        .map((row) => ({ ...row })),
    );
  } finally {
    db.close();
  }
}

const startPath = "/api/journey-demo/cedar-air/";
const pathA = startPath + "a/homeowner";
const pathC = startPath + "c/homeowner";
const officeC = startPath + "c/office";
const verifyPath = ({ version }) => ({
  action: "verify",
  version,
  code: "246810",
});
const confirmPath = ({ version, visit }) => ({
  action: "confirm",
  version,
  revision: visit.revision,
  accepted: true,
});
const cancelPath = ({ version, reference }) => ({
  action: "cancel",
  version,
  reference,
});

async function approvePrice(call, feeCents) {
  const {
    data: { draft, revision },
  } = await call(route);
  const saved = await call(route, "PUT", {
    expectedRevision: revision,
    serviceId: primary,
    draft: { ...draft, feeCents },
  });
  assert.equal(saved.status, 200);
  return {
    serviceId: primary,
    expectedRevision: saved.data.revision,
    acknowledged: true,
    ...hvac,
  };
}

test("Journey requires an enabled Cedar office and a single eligible approval", async (t) => {
  const store = fixture(t);
  const context = { ...CEDAR };
  const server = createSetupServer({
    store,
    context,
    journeyFile: ":memory:",
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = client(server.address().port);
  const earlier = await office(t, store, CEDAR);
  assert.equal((await earlier(pathA)).status, 404);
  assert.equal((await earlier(pathA.slice(4))).status, 404);
  assert.equal((await call(pathA)).data.code, "SETUP_REQUIRED");
  const draft = {
    ...store.read(CEDAR, "cedar-air").draft,
    rule: "A",
    calendarOwner: "crew-1",
  };
  function add(id, name) {
    store.save(
      CEDAR,
      "cedar-air",
      {
        serviceId: id,
        expectedRevision: 0,
        draft: { ...draft, serviceName: name },
      },
      id,
    );
    store.approve(
      CEDAR,
      "cedar-air",
      { serviceId: id, expectedRevision: 1, acknowledged: true, ...hvac },
      id,
    );
  }
  add(primary, "Heating review");
  const before = (await call(pathA)).data;
  assert.equal(before.visit.serviceName, "Heating review");
  assert.equal(before.current, true);
  assert.equal((await call(pathC)).data.code, "SETUP_REQUIRED");
  assert.equal((await call(pathA, "DELETE")).status, 405);
  assert.equal((await call(pathA + "?other")).status, 404);
  assert.equal(
    (await call(pathA.replace("cedar-air", "maple-air"))).status,
    404,
  );
  assert.equal(
    (
      await call(pathA, "POST", verifyPath(before), {
        origin: "https://example.invalid",
      })
    ).status,
    403,
  );
  for (const body of [
    "{",
    null,
    [],
    { ...verifyPath(before), feeCents: 1 },
    { ...verifyPath(before), phone: "sample" },
  ])
    assert.equal((await call(pathA, "POST", body)).status, 400);
  Object.assign(context, MAPLE);
  for (const path of [pathA, pathA.slice(4), officeC]) {
    assert.equal((await call(path)).status, 404);
  }
  assert.equal((await call(pathA, "POST", verifyPath(before))).status, 404);
  Object.assign(context, CEDAR, { role: "viewer" });
  assert.equal((await call(pathA)).status, 403);
  Object.assign(context, CEDAR);
  assert.deepEqual((await call(pathA)).data, before);
  add(second, "Other heating review");
  assert.equal((await call(pathA)).data.current, false);
  assert.equal(
    (await call(pathA, "POST", verifyPath(before))).data.code,
    "REVIEW_CHANGED",
  );
});

test("Journey pins the approval, ignores drafts and refuses a superseded review after restart", async (t) => {
  const { open, stop } = visitProcesses(t, true);
  const { call } = await open();
  const ready = (await call(pathA)).data;
  assert.equal(ready.visit.feeCents, 9900);
  const verified = (await call(pathA, "POST", verifyPath(ready))).data;
  const change = await approvePrice(call, 10850);
  assert.deepEqual((await call(pathA)).data, verified);
  assert.equal((await call(route + "/approve", "POST", change)).status, 200);
  const stale = await call(pathA, "POST", confirmPath(verified));
  assert.equal(stale.data.code, "REVIEW_CHANGED");
  await stop();
  const second = await open();
  const row = (await second.call(startPath + "a/office")).data;
  assert.equal(row.current, false);
  assert.equal(row.available, false);
  assert.equal(row.records, null);
  assert.deepEqual(row.visit, ready.visit);
  assert.equal(
    (await second.call(pathA, "POST", confirmPath(verified))).status,
    409,
  );
  assert.equal((await second.call(pathC)).data.current, true);
});

test("Journey concurrent A submissions and cancellation retries preserve one original reference and price", async (t) => {
  const { open, stop } = visitProcesses(t, true);
  const left = await open(),
    right = await open();
  const ready = (await left.call(pathA)).data;
  assert.deepEqual((await right.call(pathA)).data, ready);
  const verified = (await left.call(pathA, "POST", verifyPath(ready))).data;
  const confirm = confirmPath(verified);
  const together = async (body) => {
    const [a, b] = await Promise.all(
      [left, right].map((h) => h.call(pathA, "POST", body)),
    );
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.deepEqual(a.data, b.data);
    assert(!Object.hasOwn(a.data, "records"));
    return a.data;
  };
  const booked = await together(confirm);
  assert.equal(booked.state, "BOOKED");
  const initial = (await right.call(startPath + "a/office")).data.records;
  const change = await approvePrice(left.call, 12650);
  assert.equal(
    (await right.call(route + "/approve", "POST", change)).status,
    200,
  );
  const cancelled = await together(cancelPath(booked));
  assert.equal(cancelled.current, false);
  assert.equal(cancelled.available, false);
  assert.equal(cancelled.state, "CANCELLED");
  assert.equal(cancelled.reference, booked.reference);
  await stop();
  const { call } = await open();
  assert.deepEqual((await call(pathA, "POST", confirm)).data, cancelled);
  const { records } = (await call(startPath + "a/office")).data;
  for (const k of ["booking", "job", "event"]) {
    assert.equal(initial[k].reference, booked.reference);
    assert.equal(initial[k].feeCents, 9900);
    assert.equal(initial[k].state, "BOOKED");
    assert.deepEqual(records[k], { ...initial[k], state: "CANCELLED" });
  }
});

test("Journey concurrent C retries cannot skip approval or hold time and resolve to one visit", async (t) => {
  const { open, stop } = visitProcesses(t, true);
  const left = await open(),
    right = await open();
  const both = async (path, body) => {
    const [a, b] = await Promise.all(
      [left, right].map((h) => h.call(path, "POST", body)),
    );
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.deepEqual(a.data, b.data);
    return a.data;
  };
  const initial = (await left.call(pathC)).data;
  const verified = (await right.call(pathC, "POST", verifyPath(initial))).data;
  assert.equal(
    (await left.call(pathC, "POST", confirmPath(verified))).status,
    409,
  );
  const request = {
    action: "request",
    version: verified.version,
    revision: verified.visit.revision,
  };
  const requested = await both(pathC, request);
  const { requestId, version } = requested;
  assert.equal(requested.state, "REQUESTED");
  assert.equal(
    (await right.call(pathC, "POST", confirmPath(requested))).status,
    409,
  );
  const approve = { action: "approve", version, requestId };
  assert.equal((await left.call(pathC, "POST", approve)).status, 400);
  const approved = await both(officeC, approve);
  assert.equal(approved.state, "APPROVED");
  assert.equal(approved.records, null);
  assert.equal(approved.available, true);
  const confirm = confirmPath(approved);
  const booked = await both(pathC, confirm);
  assert.equal(booked.state, "BOOKED");
  const saved = (await left.call(officeC)).data;
  assert.equal(saved.requestId, requestId);
  assert.equal(saved.records.job.jobId, saved.records.event.jobId);
  assert.equal(saved.records.event.reference, booked.reference);
  assert.equal(saved.records.booking.feeCents, 12900);
  assert.equal((await right.call(pathA)).data.state, "READY");
  await stop();
  const { call } = await open();
  assert.deepEqual((await call(pathC, "POST", request)).data, booked);
  assert.deepEqual((await call(officeC, "POST", approve)).data, saved);
  assert.deepEqual((await call(pathC, "POST", confirm)).data, booked);
});

async function requestReview(call) {
  const start = (await call(pathC)).data;
  const verified = (await call(pathC, "POST", verifyPath(start))).data;
  const pending = (
    await call(pathC, "POST", {
      action: "request",
      version: verified.version,
      revision: verified.visit.revision,
    })
  ).data;
  const result = await call(officeC, "POST", {
    action: "approve",
    version: pending.version,
    requestId: pending.requestId,
  });
  assert.equal(result.data.state, "APPROVED");
  return result.data;
}

async function changeBooking(call, action, { version, calendarVersion }) {
  const result = await call(officeDay, "POST", {
    action,
    version,
    ...(action === "resume" && calendarVersion && { calendarVersion }),
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.shared, true);
  assert.equal(result.data.paused, action === "pause");
  return result.data;
}

const calendarPath = "/api/calendar-demo/cedar-air";
async function selectCalendar(call, { version }, calendarId) {
  const reply = await call(calendarPath, "PUT", { version, calendarId });
  assert.equal(reply.status, 200);
  assert.equal(reply.data.calendarId, calendarId);
  return reply.data;
}

test("Calendar endpoints honor the current office even after another company saves its selection", async (t) => {
  const store = openSetupStore(":memory:");
  const context = { ...MAPLE, role: "admin" };
  const server = createSetupServer({ store, context, calendar: true }).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  const call = client(server.address().port);
  const maple = "/api/calendar-demo/maple-air";
  const body = {
    version: (await call(maple)).data.version,
    calendarId: "maple-main",
  };
  const saved = await call(maple, "PUT", body);
  assert.equal(saved.data.calendarId, "maple-main");
  assert.doesNotMatch(JSON.stringify(saved.data), /cedar/i);
  Object.assign(context, CEDAR);
  for (const result of [
    await call(maple),
    await call("/calendar-demo/maple-air"),
    await call(maple, "PUT", body),
  ]) {
    assert.equal(result.status, 404);
    assert.deepEqual(result.data, { code: "NOT_FOUND" });
  }
  const original = (await call(calendarPath)).data;
  assert.equal(original.calendarId, null);
  assert.doesNotMatch(JSON.stringify(original), /maple/i);
  const own = { version: original.version, calendarId: "cedar-main" };
  assert.equal(
    (await call(calendarPath, "PUT", { ...own, calendarId: "maple-main" }))
      .status,
    404,
  );
  assert.equal(
    (
      await call(calendarPath, "PUT", {
        ...own,
        ownerId: "maple-calendar-owner",
      })
    ).status,
    400,
  );
  assert.deepEqual((await call(calendarPath)).data, original);
  context.role = "viewer";
  assert.equal((await call(calendarPath)).status, 403);
  assert.equal((await call(calendarPath, "PUT", own)).status, 403);
  Object.assign(context, MAPLE);
  assert.deepEqual((await call(maple)).data, saved.data);
});

test("Calendar changes invalidate both open journeys without moving a single confirmed or cancelled event", async (t) => {
  const { file, open, stop } = visitProcesses(t, "calendar");
  const { call } = await open();
  const desk = (await open()).call;
  const initial = (await desk(calendarPath)).data;
  const a = (await call(pathA, "POST", verifyPath((await call(pathA)).data)))
    .data;
  const c = await requestReview(call);
  const paths = [pathA, pathC];
  for (const [path, row] of [
    [pathA, a],
    [pathC, c],
  ]) {
    assert.equal(row.available, false);
    assert.equal(
      (await call(path, "POST", confirmPath(row))).data.code,
      "UNAVAILABLE",
    );
  }
  assert.equal((await call(homeDay)).status, 404);
  const first = await selectCalendar(desk, initial, "cedar-main");
  assert.equal((await call(pathC, "POST", confirmPath(c))).data.code, "STALE");
  const reviews = await Promise.all(
    paths.map(async (path) => confirmPath((await call(path)).data)),
  );
  const next = await selectCalendar(desk, first, "cedar-overflow");
  const back = await selectCalendar(desk, next, "cedar-main");
  assert.notEqual(first.version, back.version);
  const before = (await desk(officeDay)).data;
  for (const [i, path] of paths.entries()) {
    assert.equal((await call(path, "POST", reviews[i])).data.code, "STALE");
    assert.deepEqual(savedVisitRows(file + (i ? ".c" : ".a")), [[], [], []]);
    reviews[i] = confirmPath((await call(path)).data);
  }
  const paused = await changeBooking(desk, "pause", before);
  for (const [i, path] of paths.entries())
    assert.equal((await call(path, "POST", reviews[i])).data.code, "PAUSED");
  await changeBooking(desk, "resume", paused);
  const confirm = confirmPath((await call(pathC)).data);
  const booked = (await call(pathC, "POST", confirm)).data;
  assert.equal(booked.state, "BOOKED");
  await selectCalendar(desk, back, "cedar-overflow");
  const other = (
    await call(pathA, "POST", confirmPath((await call(pathA)).data))
  ).data;
  assert.equal(other.state, "BOOKED");
  await stop();
  const restart = (await open()).call;
  assert.equal(
    (await restart(startPath + "a/office")).data.calendarName,
    "Cedar overflow",
  );
  assert.equal(
    (await restart(officeC)).data.calendarName,
    "Cedar service visits",
  );
  assert.deepEqual((await restart(pathC, "POST", confirm)).data, booked);
  const cancelled = (await restart(pathC, "POST", cancelPath(booked))).data;
  assert.equal(cancelled.state, "CANCELLED");
  assert.equal(
    (await restart(officeC)).data.calendarName,
    "Cedar service visits",
  );
  assert.doesNotMatch(
    JSON.stringify([booked, cancelled, other]),
    /calendar|cedar-main|cedar-overflow|Casey Reed/i,
  );
  for (const suffix of [".a", ".c"])
    assert.deepEqual(
      savedVisitRows(file + suffix).map((rows) => rows.length),
      [1, 1, 1],
    );
});

test("Calendar routing failure rolls back the appointment and a mismatched owner blocks readback on restart", async (t) => {
  const { file, open, stop } = visitProcesses(t, "calendar");
  const { call } = await open();
  await selectCalendar(call, (await call(calendarPath)).data, "cedar-main");
  const a = (await call(pathA, "POST", verifyPath((await call(pathA)).data)))
    .data;
  const name = file + ".a";
  const db = new DatabaseSync(name);
  try {
    db.exec(
      "CREATE TRIGGER fail_route BEFORE INSERT ON calendar_destination BEGIN SELECT RAISE(ABORT,'unavailable'); END",
    );
    assert.equal((await call(pathA, "POST", confirmPath(a))).status, 503);
    assert.deepEqual(savedVisitRows(name), [[], [], []]);
    db.exec("DROP TRIGGER fail_route");
    assert.equal(
      (await call(pathA, "POST", confirmPath(a))).data.state,
      "BOOKED",
    );
    await stop();
    assert.equal(
      db
        .prepare(
          "UPDATE calendar_destination SET ownerId='maple-calendar-owner'",
        )
        .run().changes,
      1,
    );
  } finally {
    db.close();
  }
  const restart = (await open()).call;
  for (const path of [pathA, startPath + "a/office"]) {
    const result = await restart(path);
    assert.equal(result.status, 503);
    assert.doesNotMatch(JSON.stringify(result.data), /maple|cedar/i);
  }
  assert.equal((await restart(calendarPath)).data.calendarId, "cedar-main");
});

async function disconnectCalendar(call, { version, calendarId }) {
  const reply = await call(calendarPath, "POST", {
    action: "disconnect",
    version,
  });
  assert.equal(reply.status, 200);
  assert.equal(reply.data.connected, false);
  assert.equal(reply.data.calendarId, calendarId);
  assert.notEqual(reply.data.version, version);
  return reply.data;
}

const reconnectCalendar = (call, { version }, calendarId) =>
  call(calendarPath, "POST", { version, action: "reconnect", calendarId });

test("Disconnect stops old reviews, allows request intake, and a reconnect never clears a manual pause", async (t) => {
  const { open, stop, file } = visitProcesses(t, "disconnect");
  const { call } = await open();
  const desk = (await open()).call;
  assert.equal((await desk(officeDay)).data.calendarState, "unselected");
  const selected = await selectCalendar(
    desk,
    (await desk(calendarPath)).data,
    "cedar-main",
  );
  const first = (
    await call(pathA, "POST", verifyPath((await call(pathA)).data))
  ).data;
  const offline = await disconnectCalendar(desk, selected);
  assert.equal(
    (await call(pathA, "POST", confirmPath(first))).data.code,
    "PAUSED",
  );
  const waiting = await requestReview(call);
  assert.equal(waiting.state, "APPROVED");
  assert.equal(waiting.available, false);
  assert.equal(waiting.records, null);
  const paths = [pathA, pathC];
  const previous = [first, waiting].map(confirmPath);
  await stop();
  const restart = (await open()).call;
  assert.deepEqual((await restart(calendarPath)).data, offline);
  const day = (await restart(officeDay)).data;
  assert.equal(day.calendarState, "disconnected");
  assert.equal(day.paused, false);
  const held = await changeBooking(restart, "pause", day);
  const cleared = await changeBooking(restart, "resume", held);
  assert.equal(cleared.calendarState, "disconnected");
  for (const [i, path] of paths.entries()) {
    const row = (await restart(path)).data;
    assert.equal(row.bookingSuspended, true);
    assert.equal(row.available, false);
    assert.equal(row.reference, null);
    assert.equal(row.paused, false);
    assert.doesNotMatch(
      JSON.stringify(row),
      /calendar|cedar-main|Casey Reed|connectionId|ownerId/i,
    );
    assert.equal(
      (await restart(path, "POST", previous[i])).data.code,
      "PAUSED",
    );
    assert.deepEqual(savedVisitRows(file + (i ? ".c" : ".a")), [[], [], []]);
  }
  const beforeReconnect = await changeBooking(restart, "pause", cleared);
  const recovered = await reconnectCalendar(restart, offline, "cedar-overflow");
  assert.equal(recovered.status, 200);
  assert.equal(recovered.data.connected, true);
  const resume = { action: "resume", version: beforeReconnect.version };
  assert.equal((await restart(officeDay, "POST", resume)).status, 400);
  assert.equal(
    (
      await restart(officeDay, "POST", {
        ...resume,
        calendarVersion: beforeReconnect.calendarVersion,
      })
    ).data.code,
    "STALE",
  );
  const stillPaused = (await restart(officeDay)).data;
  assert.equal(stillPaused.calendarState, "ready");
  assert.equal(stillPaused.paused, true);
  for (const path of paths) {
    const review = (await restart(path)).data;
    assert.equal(review.bookingSuspended, false);
    assert.equal(review.available, false);
    assert.equal(
      (await restart(path, "POST", confirmPath(review))).data.code,
      "PAUSED",
    );
  }
  await changeBooking(restart, "resume", stillPaused);
  for (const [i, path] of paths.entries()) {
    assert.equal((await restart(path, "POST", previous[i])).data.code, "STALE");
    const fresh = (await restart(path)).data;
    assert.equal(fresh.available, true);
    if (i) assert.equal(fresh.requestId, waiting.requestId);
    const confirmation = (await restart(path, "POST", confirmPath(fresh))).data;
    assert.equal(confirmation.state, "BOOKED");
    assert.equal(
      (await restart(path.replace("homeowner", "office"))).data.calendarName,
      "Cedar overflow",
    );
  }
});

test("Reconnect checks ownership and version on competing writers. Even an unseen outage to the same calendar requires agreement again", async (t) => {
  const { open, file } = visitProcesses(t, "disconnect");
  const { call } = await open();
  const other = (await open()).call;
  const selected = await selectCalendar(
    call,
    (await call(calendarPath)).data,
    "cedar-main",
  );
  const reviews = [
    (await call(pathA, "POST", verifyPath((await call(pathA)).data))).data,
    await requestReview(other),
  ];
  const offline = await disconnectCalendar(call, selected);
  assert.equal(
    (await reconnectCalendar(other, offline, "maple-main")).status,
    404,
  );
  assert.equal(
    (await reconnectCalendar(other, selected, selected.calendarId)).status,
    409,
  );
  assert.equal(
    (
      await other(calendarPath, "PUT", {
        version: offline.version,
        calendarId: "cedar-overflow",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await other(calendarPath, "POST", {
        version: offline.version,
        action: "reconnect",
        calendarId: "cedar-main",
        ownerId: "maple-calendar-owner",
      })
    ).status,
    400,
  );
  assert.deepEqual((await call(calendarPath)).data, offline);
  const results = await Promise.all(
    [call, other].map((send) =>
      reconnectCalendar(send, offline, selected.calendarId),
    ),
  );
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
  const ready = results.find(({ status }) => status === 200).data;
  assert.notEqual(ready.version, selected.version);
  assert.deepEqual((await other(calendarPath)).data, ready);
  for (const [i, path] of [pathA, pathC].entries()) {
    const attempt = await call(path, "POST", confirmPath(reviews[i]));
    assert.equal(attempt.data.code, "STALE");
    assert.deepEqual(savedVisitRows(file + (i ? ".c" : ".a")), [[], [], []]);
    const fresh = (await other(path)).data;
    assert.notEqual(fresh.version, reviews[i].version);
    assert.equal(fresh.state, reviews[i].state);
  }
});

test("A racing disconnect and confirmation leave either one original visit or no visit, with safe offline replay and cancellation", async (t) => {
  const { open, stop, file } = visitProcesses(t, "disconnect");
  const { call } = await open();
  const other = (await open()).call;
  const selected = await selectCalendar(
    call,
    (await call(calendarPath)).data,
    "cedar-main",
  );
  const old = confirmPath(
    (await call(pathA, "POST", verifyPath((await call(pathA)).data))).data,
  );
  const [attempt, offline] = await Promise.all([
    call(pathA, "POST", old),
    disconnectCalendar(other, selected),
  ]);
  assert([200, 409].includes(attempt.status));
  let agreement = old;
  let booked = attempt.data;
  if (attempt.status === 409) {
    assert.equal(attempt.data.code, "PAUSED");
    assert.deepEqual(savedVisitRows(file + ".a"), [[], [], []]);
    const connected = await reconnectCalendar(call, offline, "cedar-main");
    assert.equal(connected.status, 200);
    agreement = confirmPath((await call(pathA)).data);
    booked = (await call(pathA, "POST", agreement)).data;
    await disconnectCalendar(other, connected.data);
  }
  assert.equal(booked.state, "BOOKED");
  const original = savedVisitRows(file + ".a");
  assert.deepEqual(
    original.map((rows) => rows.length),
    [1, 1, 1],
  );
  await stop();
  const restart = (await open()).call;
  const replay = (await restart(pathA, "POST", agreement)).data;
  assert.equal(replay.reference, booked.reference);
  assert.equal(replay.bookingSuspended, true);
  assert.deepEqual(savedVisitRows(file + ".a"), original);
  const cancel = cancelPath(replay);
  const cancelled = (await restart(pathA, "POST", cancel)).data;
  assert.equal(cancelled.state, "CANCELLED");
  assert.equal(cancelled.available, false);
  assert.deepEqual((await restart(pathA, "POST", cancel)).data, cancelled);
  const off = (await restart(calendarPath)).data;
  assert.equal(
    (await reconnectCalendar(restart, off, "cedar-overflow")).status,
    200,
  );
  const office = (await restart(startPath + "a/office")).data;
  assert.equal(office.calendarName, "Cedar service visits");
  assert.equal(office.records.event.eventId, original[2][0].eventId);
  assert.equal(office.records.event.state, "CANCELLED");
  assert.equal(office.reference, booked.reference);
});

test("One office blocks all three open reviews across processes and restart, including an unseen pause and resume", async (t) => {
  const { file, open, stop } = visitProcesses(t, true);
  const desk = await open();
  const { call } = await open();
  const before = (await desk.call(officeDay)).data;
  const day = (await call(homeDay)).data;
  assert(!Object.hasOwn(day, "shared"));
  const a = (await call(pathA, "POST", verifyPath((await call(pathA)).data)))
    .data;
  const c = await requestReview(call);
  const reviews = [
    [pathA, confirmPath(a)],
    [pathC, confirmPath(c)],
    [homeDay, agreeToDay(day)],
  ];
  const rejectAll = async (send, code) => {
    const results = await Promise.all(
      reviews.map(([path, body]) => send(path, "POST", body)),
    );
    for (const result of results) {
      assert.equal(result.status, 409);
      assert.deepEqual(result.data, { code });
    }
    for (const name of [
      file + ".a",
      file + ".c",
      join(dirname(file), "setup.sqlite"),
    ])
      assert.deepEqual(savedVisitRows(name), [[], [], []]);
  };
  const paused = await changeBooking(desk.call, "pause", before);
  await rejectAll(call, "PAUSED");
  await stop();
  const restart = await open();
  assert.deepEqual((await restart.call(officeDay)).data, paused);
  await rejectAll(restart.call, "PAUSED");
  const resumed = await changeBooking(restart.call, "resume", paused);
  assert.deepEqual(resumed.visits, before.visits);
  assert.deepEqual(resumed.requests, before.requests);
  await rejectAll(restart.call, "STALE");
  const fresh = (await restart.call(pathC)).data;
  assert.equal(fresh.requestId, c.requestId);
  assert.equal(fresh.state, "APPROVED");
  const again = await changeBooking(restart.call, "pause", resumed);
  await changeBooking(restart.call, "resume", again);
  // No journey read while paused. The original agreement is still invalid.
  assert.equal(
    (await restart.call(pathC, "POST", confirmPath(fresh))).data.code,
    "STALE",
  );
  const updated = (await restart.call(pathC)).data;
  assert.notEqual(updated.version, fresh.version);
  assert.equal(
    (await restart.call(pathC, "POST", confirmPath(updated))).data.state,
    "BOOKED",
  );
});

test("An unrelated day booking preserves both reviews. A real pause protects the booked day and rejects changed terms on resume", async (t) => {
  const { open, stop } = visitProcesses(t, true);
  const { call } = await open();
  const a = (await call(pathA, "POST", verifyPath((await call(pathA)).data)))
    .data;
  const c = await requestReview(call);
  const booked = (
    await call(homeDay, "POST", agreeToDay((await call(homeDay)).data))
  ).data;
  assert.equal(booked.state, "BOOKED");
  assert.deepEqual((await call(pathA)).data, a);
  assert.deepEqual((await call(officeC)).data, c);
  const pause = await changeBooking(call, "pause", booked);
  assert.equal(pause.state, "BOOKED");
  const change = await approvePrice(call, 11500);
  assert.equal((await call(route + "/approve", "POST", change)).status, 200);
  await stop();
  const next = await open();
  assert.equal(
    (await next.call(pathC, "POST", confirmPath(c))).data.code,
    "PAUSED",
  );
  const resume = await changeBooking(next.call, "resume", pause);
  assert.equal(resume.reference, booked.reference);
  assert.equal(
    (await next.call(pathC, "POST", confirmPath(c))).data.code,
    "STALE",
  );
  const changed = (await next.call(pathA)).data;
  assert.equal(changed.current, false);
  assert.equal(changed.available, false);
  assert.equal(
    (await next.call(pathA, "POST", confirmPath(changed))).data.code,
    "REVIEW_CHANGED",
  );
  assert.equal((await next.call(officeC)).data.records, null);
});

test("A racing pause orders both processes. Only a booking committed first may replay and cancel during pause", async (t) => {
  const { file, open } = visitProcesses(t, true);
  const desk = await open(),
    home = await open();
  const review = await requestReview(home.call);
  const confirm = confirmPath(review);
  const day = (await desk.call(officeDay)).data;
  const [paused, attempt] = await Promise.all([
    changeBooking(desk.call, "pause", day),
    home.call(pathC, "POST", confirm),
  ]);
  assert.equal(paused.paused, true);
  const retry = await desk.call(pathC, "POST", confirm);
  if (attempt.status === 409) {
    assert.equal(attempt.data.code, "PAUSED");
    assert.equal(retry.data.code, "PAUSED");
    assert.deepEqual(savedVisitRows(file + ".c"), [[], [], []]);
  } else {
    assert.equal(attempt.status, 200);
    assert.equal(attempt.data.state, "BOOKED");
    assert.deepEqual(retry.data, { ...attempt.data, paused: true });
    const canceled = (await home.call(pathC, "POST", cancelPath(attempt.data)))
      .data;
    assert.equal(canceled.state, "CANCELLED");
    assert.equal(canceled.reference, attempt.data.reference);
    assert.deepEqual((await desk.call(pathC, "POST", confirm)).data, canceled);
  }
  assert.deepEqual((await home.call(officeDay)).data, paused);
});

test("Missing office controls after a pause cannot initialize a new open office", async (t) => {
  const { file, open, stop } = visitProcesses(t, true);
  const { call } = await open();
  const review = await requestReview(call);
  await changeBooking(call, "pause", (await call(officeDay)).data);
  await stop();
  const db = new DatabaseSync(join(dirname(file), "setup.sqlite"));
  try {
    db.exec(
      "DROP TABLE office_day; DROP TABLE calendar_events; DROP TABLE jobs; DROP TABLE bookings",
    );
  } finally {
    db.close();
  }
  const next = await open();
  for (const args of [
    [officeDay],
    [pathA],
    [officeC],
    [pathC, "POST", confirmPath(review)],
  ]) {
    const result = await next.call(...args);
    assert.equal(result.status, 503);
    assert.deepEqual(result.data, { code: "SETUP_UNAVAILABLE" });
  }
  assert.deepEqual(savedVisitRows(file + ".c"), [[], [], []]);
});

test("Office day keeps the phone visit and website request private and rejects wrong actions or service revisions", async (t) => {
  const store = fixture(t);
  const call = await office(t, store, CEDAR);
  const before = store.list(CEDAR, "cedar-air");
  const officeState = (await call(officeDay)).data;
  const home = (await call(homeDay)).data;
  const { visits, requests, paused, ...review } = officeState;
  assert.deepEqual(review, home);
  assert.deepEqual(home, {
    version: officeState.version,
    state: "OPEN",
    visit: visitSample("day").visit,
    reference: null,
  });
  assert.equal(paused, false);
  assert.deepEqual(visits, [
    {
      ...home.visit,
      customer: "Jordan M.",
      reference: "BN-A1000001",
      source: "phone",
      start: "2027-01-28T13:00:00.000Z",
      end: "2027-01-28T14:00:00.000Z",
    },
  ]);
  assert.deepEqual(requests, [
    {
      reference: "RQ-301",
      customer: "Sam T.",
      source: "website",
      serviceName: "Seasonal tune-up",
      feeCents: 12900,
      contact: "Maya Chen",
      due: "2027-01-28T22:00:00.000Z",
    },
  ]);
  const confirm = agreeToDay(home);
  const pause = { action: "pause", version: home.version };
  for (const path of [
    "/day-demo/maple-air/office",
    "/api/day-demo/maple-air/homeowner",
    officeDay + "?office=cedar-air",
    homeDay + "/confirm",
    "/day-store.mjs",
    "/tmp/booknow-s06/day.sqlite",
  ])
    assert.equal((await call(path)).status, 404);
  for (const [path, body] of [
    [officeDay, pause],
    [homeDay, confirm],
  ]) {
    assert.equal((await call(path, "PUT", body)).status, 405);
    assert.equal(
      (await call(path, "POST", body, { origin: "https://example.invalid" }))
        .status,
      403,
    );
    assert.equal(
      (await call(path, "POST", body, { "content-type": "text/plain" })).status,
      400,
    );
    for (const invalid of [
      "{",
      { ...body, company: "maple-air" },
      { ...body, source: "direct" },
      { ...body, feeCents: 0 },
      { ...body, customer: "Other" },
      path === homeDay ? pause : confirm,
    ])
      assert.deepEqual((await call(path, "POST", invalid)).data, {
        code: "INVALID_DAY",
      });
  }
  assert.equal(
    (await call(homeDay, "POST", { ...confirm, accepted: false })).status,
    400,
  );
  for (const revision of [1, 3]) {
    const result = await call(homeDay, "POST", { ...confirm, revision });
    assert.equal(result.status, 409);
    assert.deepEqual(result.data, { code: "REVIEW_CHANGED" });
  }
  assert.deepEqual((await call(officeDay)).data, officeState);
  assert.equal((await call(homeDay, "POST", confirm)).status, 200);
  assert.equal((await call(visit)).data.available, true);
  assert.equal((await call(capacity + "overlap")).data.revision, 0);
  assert.deepEqual(store.list(CEDAR, "cedar-air"), before);
});

test("Office day rechecks capacity at confirmation and blocks missing information without losing the phone visit", async (t) => {
  let capacityAvailable = true;
  const call = await office(t, fixture(t), CEDAR, undefined, () => {
    if (capacityAvailable === "offline") throw new Error("Offline");
    return capacityAvailable;
  });
  const initial = (await call(officeDay)).data;
  const confirm = agreeToDay((await call(homeDay)).data);
  for (const value of [false, undefined, null, 1, "offline"]) {
    capacityAvailable = value;
    const result = await call(homeDay, "POST", confirm);
    assert.equal(result.status, 409);
    assert.deepEqual(result.data, { code: "UNAVAILABLE" });
    assert.equal((await call(homeDay)).data.state, "UNAVAILABLE");
    assert.deepEqual((await call(officeDay)).data, {
      ...initial,
      state: "UNAVAILABLE",
    });
  }
  capacityAvailable = true;
  const done = (await call(homeDay, "POST", confirm)).data;
  assert.equal(done.state, "BOOKED");
  capacityAvailable = false;
  assert.deepEqual((await call(homeDay)).data, done);
  assert.deepEqual((await call(officeDay)).data.requests, initial.requests);
});

test("Office day pause survives restart and two processes confirm only one matching job and calendar event", async (t) => {
  const { file, open, stop } = visitProcesses(t);
  const [home, officeHost] = await Promise.all([open(), open()]);
  const initial = (await officeHost.call(officeDay)).data;
  const stale = agreeToDay((await home.call(homeDay)).data);
  const pause = { action: "pause", version: initial.version };
  const paused = (await officeHost.call(officeDay, "POST", pause)).data;
  assert.equal(paused.paused, true);
  assert.equal(paused.state, "PAUSED");
  assert.deepEqual(paused.visits, initial.visits);
  assert.deepEqual(paused.requests, initial.requests);
  assert.equal((await home.call(homeDay)).data.state, "PAUSED");
  assert.deepEqual((await home.call(homeDay, "POST", stale)).data, {
    code: "PAUSED",
  });
  await stop();
  assert.deepEqual(addedToday(file), [[], [], []]);
  const hosts = await Promise.all([open(), open()]);
  const call = hosts[0].call;
  assert.deepEqual((await call(officeDay)).data, paused);
  const resumed = (
    await call(officeDay, "POST", { action: "resume", version: paused.version })
  ).data;
  assert.equal(resumed.state, "OPEN");
  assert.deepEqual((await call(officeDay, "POST", pause)).data, {
    code: "STALE",
  });
  assert.deepEqual((await call(homeDay, "POST", stale)).data, {
    code: "STALE",
  });
  const accepted = agreeToDay(resumed);
  const responses = await Promise.all(
    hosts.map((h) => h.call(homeDay, "POST", accepted)),
  );
  assert.deepEqual(
    responses.map((r) => r.status),
    [200, 200],
  );
  const booked = responses[0].data;
  assert.deepEqual(responses[1].data, booked);
  assert.equal(booked.state, "BOOKED");
  assert.match(booked.reference, /^BN-[A-F0-9]{8}$/);
  const officeView = (await call(officeDay)).data;
  const { visits, requests, paused: isPaused, ...shared } = officeView;
  assert.deepEqual(shared, booked);
  assert.equal(isPaused, false);
  assert.deepEqual(visits, [
    ...initial.visits,
    {
      ...booked.visit,
      reference: booked.reference,
      customer: "Alex R.",
      source: "google",
    },
  ]);
  assert.deepEqual(requests, initial.requests);
  const pausedAgain = (
    await call(officeDay, "POST", {
      action: "pause",
      version: officeView.version,
    })
  ).data;
  assert.equal(pausedAgain.paused, true);
  assert.deepEqual(pausedAgain.visits, visits);
  assert.deepEqual(pausedAgain.requests, requests);
  await stop();
  const records = addedToday(file);
  for (const rows of records) {
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.reference, booked.reference);
    assert.equal(row.jobId, records[1][0].jobId);
    assert.equal(row.crew, "crew-1");
    for (const [key, value] of Object.entries(booked.visit))
      assert.equal(row[key], value);
  }
  assert.equal(records[0][0].eventId, records[2][0].eventId);
  const { call: after } = await open();
  assert.deepEqual((await after(officeDay)).data, pausedAgain);
  const receipt = (await after(homeDay)).data;
  assert.equal(receipt.state, "BOOKED");
  assert.equal(receipt.reference, booked.reference);
  assert.deepEqual((await after(homeDay, "POST", accepted)).data, receipt);
  assert.deepEqual(addedToday(file), records);
});

test("Office day serializes a racing pause and confirmation before either can overwrite the other", async (t) => {
  const { file, open, stop } = visitProcesses(t);
  const [a, b] = await Promise.all([open(), open()]);
  const before = (await a.call(officeDay)).data;
  const [pause, confirm] = await Promise.all([
    a.call(officeDay, "POST", { action: "pause", version: before.version }),
    b.call(homeDay, "POST", agreeToDay(before)),
  ]);
  assert.deepEqual([pause.status, confirm.status].sort(), [200, 409]);
  const won = pause.status === 200;
  assert.equal(
    won ? confirm.data.code : pause.data.code,
    won ? "PAUSED" : "STALE",
  );
  const saved = (await a.call(officeDay)).data;
  assert.equal(saved.paused, won);
  assert.equal(saved.state, won ? "PAUSED" : "BOOKED");
  assert.equal(saved.visits.length, won ? 1 : 2);
  assert.deepEqual(saved.requests, before.requests);
  assert.deepEqual(saved.visits[0], before.visits[0]);
  await stop();
  assert(addedToday(file).every((rows) => rows.length === (won ? 0 : 1)));
});

test("Reminder choices stay within the selected Cedar example and never change booking records", async (t) => {
  const setup = fixture(t);
  const call = await office(t, setup, CEDAR);
  const before = setup.list(CEDAR, "cedar-air");
  for (const path of [
    "/reminder-demo/maple-air",
    "/api/reminder-demo/maple-air/basic",
    reminder,
    reminder + "basic?plan=plus",
    reminder + "other",
    "/reminder-store.mjs",
    "/tmp/booknow-s05/reminder.sqlite",
  ])
    assert.equal((await call(path)).status, 404);
  const basic = reminder + "basic",
    plus = reminder + "plus";
  const first = (await call(basic)).data;
  const other = (await call(plus)).data;
  assert.notEqual(first.reference, other.reference);
  for (const item of [first, other]) {
    assert.equal(item.status, "BOOKED");
    assert.equal(item.text, false);
    assert.equal(item.email, true);
    assert.equal(item.followUp, "NONE");
    assert.deepEqual(item.reminders, [
      {
        channel: "email",
        state: "SCHEDULED",
        due: new Date(Date.parse(item.start) - 86400000).toISOString(),
      },
    ]);
  }
  const change = {
    action: "save",
    version: first.version,
    email: false,
    text: false,
  };
  assert.equal((await call(basic, "PUT", change)).status, 405);
  assert.equal(
    (await call(basic, "POST", change, { origin: "https://example.invalid" }))
      .status,
    403,
  );
  assert.equal(
    (await call(basic, "POST", change, { "content-type": "text/plain" }))
      .status,
    400,
  );
  for (const bad of [
    "{",
    { ...change, text: true },
    { ...change, plan: "plus" },
    { ...change, contact: "sample" },
    { ...change, company: "maple-air" },
    { ...change, reference: other.reference },
    { ...change, action: "send" },
  ])
    assert.deepEqual((await call(basic, "POST", bad)).data, {
      code: "INVALID_REMINDER",
    });
  assert.deepEqual((await call(plus, "POST", change)).data, { code: "STALE" });
  assert.deepEqual((await call(basic)).data, first);
  const saved = (await call(basic, "POST", change)).data;
  assert.equal(saved.reminders[0].state, "STOPPED");
  assert.equal(saved.reference, first.reference);
  assert.deepEqual((await call(plus)).data, other);
  assert.deepEqual(setup.list(CEDAR, "cedar-air"), before);
  assert.equal((await call(visit)).data.available, true);
  assert.equal(
    (await call(contact, "POST", contactActions().status)).data.state,
    "READY",
  );
  assert(
    (await call(inbox)).data.requests.every(
      (row) => row.status === "REQUESTED",
    ),
  );
});

function reminderRows(file) {
  const db = new DatabaseSync(file + ".reminder", { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT channel,due,state FROM reminders WHERE plan='plus' ORDER BY due,channel",
      )
      .all();
    const record = db
      .prepare(
        "SELECT reference,version,email,text,moved FROM reminder_visits WHERE plan='plus'",
      )
      .get();
    return { record: { ...record }, rows: rows.map((row) => ({ ...row })) };
  } finally {
    db.close();
  }
}

test("Two reminder processes cannot restore opted-out texts or apply an old result to a moved visit", async (t) => {
  const { file, open, stop } = visitProcesses(t);
  const [a, b] = await Promise.all([open(), open()]);
  const path = reminder + "plus";
  const read = async (host) => (await host.call(path)).data;
  const post = (host, body) => host.call(path, "POST", body);
  const stale = async (host, body) => {
    const result = await post(host, body);
    assert.equal(result.status, 409);
    assert.deepEqual(result.data, { code: "STALE" });
  };
  const initial = await read(a);
  const optIn = {
    action: "save",
    version: initial.version,
    email: true,
    text: true,
  };
  const accepted = (await post(a, optIn)).data;
  assert.deepEqual(await read(b), accepted);
  const oldText = {
    action: "noReply",
    version: accepted.version,
    channel: "text",
    due: accepted.reminders[1].due,
  };
  const stopped = (
    await post(b, { ...optIn, version: accepted.version, text: false })
  ).data;
  await stale(a, optIn);
  await stale(a, { ...optIn, version: accepted.version, email: false });
  await stale(a, oldText);
  await stale(a, { ...oldText, version: stopped.version });
  assert.deepEqual(await read(a), stopped);
  assert.deepEqual(
    stopped.reminders.map((r) => r.state),
    ["SCHEDULED", "STOPPED"],
  );
  const move = { action: "move", version: stopped.version };
  const raced = await Promise.all([post(a, move), post(b, move)]);
  assert.deepEqual(raced.map((r) => r.status).sort(), [200, 409]);
  const moved = raced.find((r) => r.status === 200).data;
  assert.equal(moved.reference, initial.reference);
  assert.equal(moved.status, "BOOKED");
  assert.equal(moved.start, "2027-02-02T14:30:00.000Z");
  assert.deepEqual(moved.reminders, [
    { channel: "email", due: "2027-01-25T14:30:00.000Z", state: "STOPPED" },
    { channel: "text", due: "2027-01-25T14:30:00.000Z", state: "STOPPED" },
    { channel: "email", due: "2027-02-01T14:30:00.000Z", state: "SCHEDULED" },
  ]);
  await stale(b, { ...oldText, channel: "email", version: moved.version });
  const noReply = {
    ...oldText,
    channel: "email",
    version: moved.version,
    due: moved.reminders[2].due,
  };
  const flagged = (await post(a, noReply)).data;
  assert.equal(flagged.followUp, "NO_REPLY");
  assert.equal(flagged.status, "BOOKED");
  assert.equal(flagged.reference, initial.reference);
  await stop();
  const expected = {
    record: {
      reference: flagged.reference,
      version: flagged.version,
      email: 1,
      text: 0,
      moved: 1,
    },
    rows: flagged.reminders,
  };
  assert.deepEqual(reminderRows(file), expected);
  const host = await open();
  assert.deepEqual(await read(host), flagged);
  await stale(host, noReply);
  assert.deepEqual(reminderRows(file), expected);
});

test("Competing reminder outcomes persist once and an older tab cannot edit a replacement example", async (t) => {
  const { open, stop } = visitProcesses(t);
  const [a, b] = await Promise.all([open(), open()]);
  const path = reminder + "basic";
  const initial = (await a.call(path)).data;
  const event = {
    version: initial.version,
    channel: "email",
    due: initial.reminders[0].due,
  };
  const outcomes = await Promise.all([
    a.call(path, "POST", { ...event, action: "fail" }),
    b.call(path, "POST", { ...event, action: "noReply" }),
  ]);
  assert.deepEqual(outcomes.map((r) => r.status).sort(), [200, 409]);
  const winner = outcomes.findIndex((r) => r.status === 200);
  const state = outcomes[winner].data;
  assert.equal(state.followUp, winner === 0 ? "FAILED" : "NO_REPLY");
  assert.equal(state.reminders[0].state, state.followUp);
  assert.equal(state.reference, initial.reference);
  assert.equal(state.status, "BOOKED");
  await stop();
  const { call } = await open();
  assert.deepEqual((await call(path)).data, state);
  const reset = { action: "reset", version: state.version };
  const fresh = (await call(path, "POST", reset)).data;
  assert.notEqual(fresh.reference, state.reference);
  assert.equal(fresh.followUp, "NONE");
  assert.equal((await call(path, "POST", reset)).status, 409);
  assert.equal(
    (await call(path, "POST", { ...event, action: "fail" })).status,
    409,
  );
  assert.deepEqual((await call(path)).data, fresh);
});

test("Office review uses the approved tune-up and includes the last minute of travel", () => {
  const { visit: offer, crew, available } = visitSample("inbox");
  assert.deepEqual(offer, {
    company: "cedar-air",
    businessName: "Cedar & Air",
    serviceName: "Seasonal tune-up",
    revision: 2,
    feeCents: 12900,
    start: "2027-01-21T14:30:00.000Z",
    end: "2027-01-21T15:45:00.000Z",
    timeZone: "America/New_York",
  });
  assert.equal(crew, "crew-1");
  assert(available(null));
  const conflict = (minutes) => [
    {
      start: "2027-01-21T16:" + minutes + ":00.000Z",
      end: "2027-01-21T16:30:00.000Z",
    },
  ];
  assert(!available(null, conflict("14")));
  assert(available(null, conflict("15")));
});

test("The Cedar inbox accepts only a local request, its own offer and an explicit agreement", async (t) => {
  const setup = fixture(t);
  const call = await office(t, setup, CEDAR);
  const saved = setup.list(CEDAR, "cedar-air");
  for (const path of [
    "/inbox-demo/maple-air",
    "/api/inbox-demo/oak-valley",
    inbox + "?id=RQ-101",
    inbox + "/confirm",
    "/inbox-store.mjs",
    "/tmp/booknow-s05/inbox.sqlite",
  ])
    assert.equal((await call(path)).status, 404);
  const post = (body, headers) => call(inbox, "POST", body, headers);
  const approve = { action: "approve", id: "RQ-101" };
  const before = (await call(inbox)).data;
  assert.equal((await call(inbox, "PUT", approve)).status, 405);
  assert.equal(
    (await post(approve, { origin: "https://example.invalid" })).status,
    403,
  );
  assert.equal(
    (await post(approve, { "content-type": "text/plain" })).status,
    400,
  );
  for (const body of [
    { ...approve, contact: "Other" },
    { ...approve, company: "maple-air" },
    { ...approve, agreed: true },
    { ...approve, id: "RQ-103" },
    "{",
  ])
    assert.equal((await post(body)).status, 400);
  assert.deepEqual((await call(inbox)).data, before);
  const accepted = (await post(approve)).data;
  const { offer } = accepted.requests[0];
  const confirm = { action: "confirm", id: approve.id, offer, agreed: true };
  assert.equal((await post({ ...confirm, agreed: false })).status, 400);
  for (const body of [
    { ...confirm, id: "RQ-102" },
    { ...confirm, offer: { ...offer, feeCents: 9900 } },
    { ...confirm, offer: { ...offer, start: visitSample(9).visit.start } },
  ])
    assert.deepEqual((await post(body)).data, { code: "REVIEW_CHANGED" });
  assert.deepEqual((await call(inbox)).data, accepted);
  assert.equal((await post(confirm)).status, 200);
  assert.deepEqual(setup.list(CEDAR, "cedar-air"), saved);
  assert.equal((await call(visit)).data.available, true);
  assert.equal(
    (await call(contact, "POST", contactActions().status)).data.state,
    "READY",
  );
});

function inboxRecords(file) {
  const db = new DatabaseSync(file + ".inbox", { readOnly: true });
  try {
    return Object.fromEntries(
      ["inbox_approvals", "bookings", "jobs", "calendar_events"].map((name) => [
        name,
        db.prepare("SELECT * FROM " + name + " ORDER BY rowid").all(),
      ]),
    );
  } finally {
    db.close();
  }
}

test("Two inbox processes approve without claiming time, then compete for one agreed visit across restart", async (t) => {
  const { file, open, stop } = visitProcesses(t);
  const hosts = await Promise.all([open(), open()]);
  const initial = (await hosts[0].call(inbox)).data;
  const empty = { bookings: [], jobs: [], calendar_events: [] };
  assert.deepEqual(inboxRecords(file), { inbox_approvals: [], ...empty });
  assert.equal(initial.available, true);
  assert.deepEqual(
    initial.requests.map(({ id, contact, due, status }) => [
      id,
      contact,
      due,
      status,
    ]),
    ["RQ-101", "RQ-102"].map((id) => [
      id,
      "Maya Chen",
      "2027-01-20T22:00:00.000Z",
      "REQUESTED",
    ]),
  );
  const compete = (bodies) =>
    Promise.all(hosts.map(({ call }, i) => call(inbox, "POST", bodies[i])));
  const approvals = initial.requests.map(({ id }) => ({
    id,
    action: "approve",
  }));
  for (const reply of await compete(approvals)) {
    assert.equal(reply.status, 200);
    assert.equal(reply.data.available, true);
  }
  const approved = (await hosts[1].call(inbox)).data;
  assert(
    approved.requests.every(
      (row) => row.status === "APPROVED" && !row.reference,
    ),
  );
  const { inbox_approvals: rows, ...calendar } = inboxRecords(file);
  assert.equal(rows.length, 2);
  assert(rows.every((row) => !row.agreed && !row.reference));
  assert.deepEqual(calendar, empty);
  const bodies = approved.requests.map(({ id, offer }) => ({
    action: "confirm",
    id,
    offer,
    agreed: true,
  }));
  assert.notEqual(bodies[0].offer.intent, bodies[1].offer.intent);
  const crossed = { ...bodies[0], offer: bodies[1].offer };
  assert.equal((await hosts[0].call(inbox, "POST", crossed)).status, 409);
  const results = await compete(bodies);
  const winner = results.findIndex((r) => r.status === 200);
  assert.notEqual(winner, -1);
  assert.equal(results[1 - winner].status, 409);
  assert.deepEqual(results[1 - winner].data, { code: "OCCUPIED" });
  const final = results[winner].data;
  assert.equal(final.available, false);
  assert.deepEqual(final.requests[1 - winner], approved.requests[1 - winner]);
  const { reference, id, status, offer } = final.requests[winner];
  assert.equal(status, "BOOKED");
  assert.match(reference, /^BN-[0-9A-F]{8}$/);
  await stop();
  const persisted = inboxRecords(file);
  const { inbox_approvals, bookings, jobs, calendar_events } = persisted;
  assert.deepEqual(
    inbox_approvals
      .filter((row) => row.agreed)
      .map((row) => [row.id, row.reference, row.intent]),
    [[id, reference, offer.intent]],
  );
  for (const group of [bookings, jobs, calendar_events]) {
    assert.equal(group.length, 1);
    assert.equal(group[0].reference, reference);
    assert.equal(group[0].jobId, jobs[0].jobId);
    assert.equal(group[0].serviceName, "Seasonal tune-up");
    assert.equal(group[0].start, offer.start);
  }
  assert.equal(bookings[0].eventId, calendar_events[0].eventId);
  assert.equal(bookings[0].intent, offer.intent);
  const { call } = await open();
  assert.deepEqual((await call(inbox)).data, final);
  for (const body of [approvals[winner], bodies[winner]])
    assert.deepEqual((await call(inbox, "POST", body)).data, final);
  assert.equal((await call(inbox, "POST", bodies[1 - winner])).status, 409);
  assert.deepEqual(inboxRecords(file), persisted);
});

function contactActions(intent = randomUUID()) {
  return {
    status: { action: "status", intent },
    start: { action: "start", intent },
    help: { action: "help", intent },
    verify: { action: "verify", intent, code: "246810" },
    confirm: { action: "confirm", ...confirmVisit(intent), reminders: false },
  };
}

function contactRows(file) {
  const db = new DatabaseSync(file + ".contact", { readOnly: true });
  try {
    return Object.fromEntries(
      ["contacts", "bookings", "jobs", "calendar_events"].map((name) => [
        name,
        db.prepare("SELECT * FROM " + name + " ORDER BY rowid").all(),
      ]),
    );
  } finally {
    db.close();
  }
}

test("The phone check only accepts the fictional offer and cannot use another demo's confirmation", async (t) => {
  const setup = fixture(t);
  const call = await office(t, setup, CEDAR);
  const { status, start, verify, confirm } = contactActions();
  const saved = setup.list(CEDAR, "cedar-air");
  const submit = (body) => call(contact, "POST", body);
  const prior = await call(
    visit + "/confirm",
    "POST",
    confirmVisit(start.intent),
  );
  assert.equal(prior.status, 200);
  assert.equal((await call(contact)).status, 405);
  for (const path of [
    "/contact-demo/maple-air",
    "/api/contact-demo/oak-valley",
    contact + "/confirm",
    contact + "?code=246810",
    "/contact-store.mjs",
    "/tmp/booknow-s05/contact.sqlite",
  ])
    assert.equal((await call(path)).status, 404);
  assert.equal(
    (await call(contact, "POST", start, { origin: "https://example.invalid" }))
      .status,
    403,
  );
  assert.equal(
    (await call(contact, "POST", start, { "content-type": "text/plain" }))
      .status,
    400,
  );
  const before = await submit(status);
  assert.deepEqual(before.data, {
    visit: visitSample(9).visit,
    state: "READY",
    remaining: 3,
    reference: null,
    reminders: null,
  });
  for (const body of [
    "{",
    null,
    {},
    [start],
    { ...status, intent: "" },
    { ...start, phone: "sample" },
    { ...start, verified: true },
    { ...start, reminders: true },
    { ...verify, code: 246810 },
    { ...verify, code: " 246810" },
    { ...verify, code: "12345" },
    { ...verify, code: "1234567" },
    { ...verify, reminders: true },
    { ...confirm, accepted: false },
    { ...confirm, reminders: "false" },
    { ...confirm, feeCents: 1 },
    { ...confirm, company: "maple-air" },
    { ...confirm, verified: true },
    { ...confirm, code: "246810" },
    { action: "confirm", ...confirmVisit(start.intent) },
  ]) {
    const response = await submit(body);
    assert.equal(response.status, 400);
    assert.deepEqual(response.data, { code: "INVALID_CONTACT" });
  }
  assert.deepEqual(await submit(status), before);
  assert.equal((await submit(confirm)).data.code, "NOT_VERIFIED");
  await submit(start);
  const verified = await submit(verify);
  assert.equal(verified.data.state, "VERIFIED");
  assert.equal(verified.data.reminders, null);
  assert.equal(
    (await submit({ ...confirm, revision: 1 })).data.code,
    "REVIEW_CHANGED",
  );
  assert.deepEqual(await submit(status), verified);
  assert.deepEqual(
    (await call(visit + "/office")).data.records.booking,
    prior.data.receipt,
  );
  assert.deepEqual(setup.list(CEDAR, "cedar-air"), saved);
});

test("Failed code checks and office assistance cannot take a time, including after restart", async (t) => {
  const { file, open, stop } = visitProcesses(t);
  const { call } = await open();
  const a = contactActions();
  const post = (body) => call(contact, "POST", body);
  assert.equal((await post(a.status)).data.state, "READY");
  assert.deepEqual(contactRows(file), {
    contacts: [],
    bookings: [],
    jobs: [],
    calendar_events: [],
  });
  await post(a.start);
  for (const remaining of [2, 1, 0]) {
    const { data } = await post({ ...a.verify, code: "000000" });
    assert.deepEqual(data, {
      visit: visitSample(9).visit,
      state: remaining ? "CODE" : "LOCKED",
      remaining,
      reference: null,
      reminders: null,
    });
    assert.deepEqual((await post(a.start)).data, data);
    assert.equal((await post({ ...a.confirm, reminders: true })).status, 409);
  }
  await stop();
  const office = await open();
  const after = (body) => office.call(contact, "POST", body);
  assert.equal((await after(a.status)).data.state, "LOCKED");
  assert.equal((await after(a.verify)).status, 409);
  for (const user of [a, contactActions()]) {
    assert.equal((await after(user.help)).data.state, "ASSISTED");
    assert.equal((await after(user.confirm)).data.code, "NOT_VERIFIED");
    assert.equal((await after(user.verify)).status, 409);
  }
  const rows = contactRows(file);
  assert.deepEqual(
    rows.contacts.map((row) => [row.state, row.reference, row.reminders]),
    [
      ["ASSISTED", null, null],
      ["ASSISTED", null, null],
    ],
  );
  for (const table of ["bookings", "jobs", "calendar_events"])
    assert.equal(rows[table].length, 0);
  assert.equal((await after(contactActions().status)).data.state, "READY");
});

test("Two verified contacts compete. A reminder choice and one matching visit survive replay and restart", async (t) => {
  const { open, stop, file } = visitProcesses(t);
  const hosts = [await open(), await open()];
  const attempts = [contactActions(), contactActions()];
  attempts[1].confirm.reminders = true;
  for (const [i, host] of hosts.entries()) {
    const a = attempts[i];
    assert.equal(
      (await host.call(contact, "POST", a.start)).data.state,
      "CODE",
    );
    const checked = await host.call(contact, "POST", a.verify);
    assert.equal(checked.data.state, "VERIFIED");
    assert.equal(checked.data.reminders, null);
  }
  const before = contactRows(file);
  assert.equal(before.contacts.length, 2);
  assert(
    before.contacts.every(
      (row) => row.reminders === null && row.reference === null,
    ),
  );
  assert.equal(
    before.bookings.length + before.calendar_events.length + before.jobs.length,
    0,
  );
  const results = await Promise.all(
    hosts.map((h, i) => h.call(contact, "POST", attempts[i].confirm)),
  );
  const winner = results.findIndex((r) => r.status === 200);
  assert.notEqual(winner, -1);
  const other = 1 - winner;
  assert.equal(results[other].status, 409);
  assert.deepEqual(results[other].data, { code: "OCCUPIED" });
  const saved = results[winner].data;
  const a = attempts[winner],
    choice = a.confirm.reminders;
  assert.match(saved.reference, /^BN-[0-9A-F]{8}$/);
  assert.deepEqual(saved, {
    visit: visitSample(9).visit,
    state: "CONFIRMED",
    reference: saved.reference,
    remaining: 0,
    reminders: choice,
  });
  await stop();
  const { call } = await open();
  for (const body of [a.status, a.confirm])
    assert.deepEqual((await call(contact, "POST", body)).data, saved);
  assert.equal(
    (await call(contact, "POST", { ...a.confirm, reminders: !choice })).status,
    409,
  );
  assert.deepEqual((await call(contact, "POST", attempts[other].status)).data, {
    visit: saved.visit,
    state: "OCCUPIED",
    reference: null,
    reminders: null,
    remaining: 0,
  });
  const rows = contactRows(file);
  assert.deepEqual(
    rows.contacts.map((r) => r.reminders),
    choice ? [null, 1] : [0, null],
  );
  assert.equal(rows.contacts[winner].reference, saved.reference);
  for (const table of ["bookings", "jobs", "calendar_events"]) {
    assert.equal(rows[table].length, 1);
    const [row] = rows[table];
    assert.equal(row.reference, saved.reference);
    assert.equal(row.jobId, rows.bookings[0].jobId);
    for (const [k, v] of Object.entries(saved.visit)) assert.equal(row[k], v);
  }
  assert.equal(rows.calendar_events[0].eventId, rows.bookings[0].eventId);
  assert.equal(rows.bookings[0].intent, a.confirm.intent);
});

test("The Cedar office and homeowner demo share the same crew day without changing private services", async (t) => {
  const store = fixture(t);
  const call = await office(t, store, CEDAR);
  const { draft } = (await call(route)).data;
  assert.equal(
    (
      await call(route, "PUT", {
        serviceId: primary,
        expectedRevision: 0,
        draft: {
          ...draft,
          rule: "A",
          calendarOwner: "crew-1",
          durationMinutes: 60,
        },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(route + "/approve", "POST", {
        serviceId: primary,
        expectedRevision: 1,
        acknowledged: true,
        ...hvac,
      })
    ).status,
    200,
  );
  const saved = store.list(CEDAR, "cedar-air");
  const day = capacity + "overlap";
  const open = async (base = demo) =>
    (await call(base + "/openings", "POST", house)).data;
  const closed = { ...tuesday, openings: [] };
  assert.equal((await call("/capacity-demo/cedar-air")).status, 200);
  const start = (await call(day)).data;
  assert.deepEqual(await open(), tuesday);
  const paused = await call(day, "POST", control(start, "pause"));
  assert.equal(paused.status, 200);
  assert.equal(paused.data.state.paused, true);
  assert.deepEqual(await open(), closed);
  assert.deepEqual(await open(eligibility), tuesday);
  const online = await call(day, "POST", attempt(start, "first"));
  assert.equal(online.status, 409);
  assert.equal(online.data.code, "PAUSED");
  const phone = await call(day, "POST", attempt(start, "second"));
  assert.equal(phone.status, 200);
  assert.equal(phone.data.state.winner, "second");
  const resumed = await call(day, "POST", control(phone.data.state, "resume"));
  assert.deepEqual(await open(), closed);
  assert.equal(resumed.data.state.winner, "second");
  const failed = await call(day, "POST", control(resumed.data.state, "block"));
  assert.equal(failed.status, 409);
  assert.equal(failed.data.code, "CONFLICT");
  assert.deepEqual(failed.data.state, resumed.data.state);
  const reset = await call(day, "POST", control(resumed.data.state, "reset"));
  assert.equal(reset.status, 200);
  assert.notEqual(reset.data.state.epoch, start.epoch);
  assert.deepEqual(await open(), tuesday);
  const stale = await call(day, "POST", attempt(start, "first"));
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, "STALE");
  const block = await call(day, "POST", control(reset.data.state, "block"));
  assert.equal(block.data.state.blocked, true);
  assert.deepEqual(await open(), closed);
  const release = await call(day, "POST", control(block.data.state, "unblock"));
  assert.equal(release.data.state.blocked, false);
  assert.deepEqual(await open(), tuesday);
  assert.deepEqual(store.list(CEDAR, "cedar-air"), saved);
});

test("Two HTTP contenders see a single winner and the days stay independent", async (t) => {
  const call = await office(t, fixture(t), CEDAR);
  for (const [scenario, reason] of [
    ["overlap", "OCCUPIED"],
    ["limit", "LIMIT"],
  ]) {
    const path = capacity + scenario;
    const initial = (await call(path)).data;
    assert.equal(initial.winner, null);
    assert.deepEqual(
      initial.choices.map((c) => c.reason),
      [null, null],
    );
    const results = await Promise.all(
      initial.choices.map(({ id }) => call(path, "POST", attempt(initial, id))),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const success = results.findIndex((r) => r.status === 200);
    assert.equal(results[success].data.code, "CLAIMED");
    assert.equal(results[1 - success].data.code, reason);
    const state = (await call(path)).data;
    assert.equal(state.winner, initial.choices[success].id);
    assert.equal(state.revision, initial.revision + 1);
    assert.deepEqual(results[1 - success].data.state, state);
    const oldReset = await call(path, "POST", control(initial, "reset"));
    assert.equal(oldReset.status, 409);
    assert.equal(oldReset.data.code, "STALE");
    assert.deepEqual((await call(path)).data, state);
    assert.deepEqual((await call(demo + "/openings", "POST", house)).data, {
      ...tuesday,
      openings: [],
    });
  }
  const wed = capacity + "limit";
  const tues = capacity + "overlap";
  const winner = (await call(wed)).data;
  const reset = await call(
    tues,
    "POST",
    control((await call(tues)).data, "reset"),
  );
  assert.equal(reset.data.state.winner, null);
  assert.deepEqual((await call(wed)).data, winner);
  assert.deepEqual(
    (await call(demo + "/openings", "POST", house)).data,
    tuesday,
  );
});

test("The capacity demo accepts only office actions on a fixed company and day", async (t) => {
  const call = await office(t, fixture(t), CEDAR);
  const day = capacity + "overlap";
  const state = (await call(day)).data;
  const body = attempt(state, "first");
  for (const path of [
    "/capacity-demo/maple-air",
    "/api/capacity-demo/oak-valley/overlap",
    capacity + "other",
    day + "?choice=first",
    "/capacity-store.mjs",
  ]) {
    assert.equal((await call(path)).status, 404);
  }
  assert.equal((await call(day, "PUT", body)).status, 405);
  for (const input of [
    "{",
    null,
    {},
    { ...body, start: "09:30" },
    { ...body, durationMinutes: 15 },
    { ...body, company: "maple-air" },
    { ...body, source: "phone" },
    { ...body, dailyLimit: 0 },
    { ...body, choice: "other" },
    control(state, "cancel"),
  ]) {
    const invalid = await call(day, "POST", input);
    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.data, { code: "INVALID_ACTION" });
  }
  assert.equal(
    (await call(day, "POST", body, { origin: "https://example.invalid" }))
      .status,
    403,
  );
  assert.equal(
    (await call(day, "POST", body, { "content-type": "text/plain" })).status,
    400,
  );
  assert.deepEqual((await call(day)).data, state);
});

test("Each demo has its own approved menu, addresses and decisions, even when the office approves a different service", async (t) => {
  const store = fixture(t);
  const call = await office(t, store, CEDAR);
  const examples = [
    {
      path: demo,
      businessName: "Cedar & Air",
      trade: "hvac",
      color: "#176650",
      addresses: ["cedar-home", "cedar-shop", "cedar-managed", "cedar-unknown"],
      menu: [
        ["diagnostic-v1", 9900, "ELIGIBLE"],
        ["hvac-tuneup-v1", 12900, "OFFICE_REVIEW"],
      ],
    },
    {
      path: treeDemo,
      businessName: "Oak Valley Tree Care",
      trade: "tree-service",
      color: "#774425",
      addresses: ["oak-home"],
      menu: [["tree-assessment-v1", 6500, "OFFICE_REVIEW"]],
    },
    {
      path: pestDemo,
      businessName: "Clover Pest Care",
      trade: "pest-control",
      color: "#254889",
      addresses: ["clover-home"],
      menu: [["pest-inspection-v1", 8500, "SERVICE_UNSUPPORTED"]],
    },
  ];
  const original = new Map();
  for (const {
    path,
    businessName,
    trade,
    color,
    addresses,
    menu,
  } of examples) {
    assert.equal((await call(path.slice(4))).status, 200);
    const { data } = await call(path);
    original.set(path, data);
    assert.equal(data.offers.length, menu.length);
    for (const [index, offer] of data.offers.entries()) {
      const [templateId, feeCents, decision] = menu[index];
      assert.equal(offer.businessName, businessName);
      assert.equal(offer.tradeId, trade);
      assert.equal(offer.color, color);
      assert.equal(offer.templateId, templateId);
      assert.equal(offer.feeCents, feeCents);
      const zip = { serviceId: offer.serviceId, revision: 2, zip: house.zip };
      const lookup = await call(path + "/zip", "POST", zip);
      assert.deepEqual(
        lookup.data.addresses.map(({ id }) => id),
        addresses,
      );
      const check = {
        ...house,
        ...zip,
        addressId: addresses[0],
        system: trade === "hvac" ? "HEATING" : "OTHER",
      };
      assert.deepEqual((await call(path + "/check", "POST", check)).data, {
        decision,
      });
      assert.deepEqual(
        (await call(path + "/openings", "POST", check)).data,
        decision === "ELIGIBLE" ? tuesday : { decision },
      );
      for (const other of examples) {
        if (other.path === path) continue;
        for (const [step, body] of [
          ["zip", zip],
          ["check", check],
          ["openings", check],
        ]) {
          const foreign = await call(other.path + "/" + step, "POST", body);
          assert.equal(foreign.status, 409);
          assert.deepEqual(foreign.data, { code: "REVIEW_CHANGED" });
        }
        assert.deepEqual(
          (
            await call(path + "/check", "POST", {
              ...check,
              addressId: other.addresses[0],
            })
          ).data,
          { decision: "ADDRESS_UNVERIFIED" },
        );
      }
    }
  }
  assert.deepEqual((await call(eligibility)).data, { offers: [] });
  const draft = {
    ...(await call(route)).data.draft,
    businessName: "Private Office",
    serviceName: "Private visit",
    feeCents: 5000,
    rule: "C",
    requestContact: "office",
  };
  assert.equal(
    (
      await call(route, "PUT", {
        serviceId: primary,
        expectedRevision: 0,
        draft,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(route + "/approve", "POST", {
        serviceId: primary,
        expectedRevision: 1,
        acknowledged: true,
        ...hvac,
      })
    ).status,
    200,
  );
  const privateOffers = (await call(eligibility)).data.offers;
  assert.deepEqual(
    privateOffers.map((o) => o.businessName),
    ["Private Office"],
  );
  assert.deepEqual((await call(eligibility + "/check", "POST", house)).data, {
    decision: "OFFICE_REVIEW",
  });
  for (const [path, expected] of original)
    assert.deepEqual((await call(path)).data, expected);
  assert.deepEqual((await call(demo + "/check", "POST", house)).data, {
    decision: "ELIGIBLE",
  });
});

test("A cached demo still requires the local host office on every request", async (t) => {
  const context = { ...CEDAR };
  const call = await office(t, fixture(t), context);
  const {
    data: {
      offers: [tree],
    },
  } = await call(treeDemo);
  const zip = {
    serviceId: tree.serviceId,
    revision: tree.revision,
    zip: house.zip,
  };
  context.role = "dispatcher";
  for (const result of [
    await call("/eligibility-demo/oak-valley"),
    await call(treeDemo),
    await call(treeDemo + "/zip", "POST", zip),
    await call(treeDemo + "/check", "POST", {
      ...house,
      ...zip,
      addressId: "oak-home",
      system: "OTHER",
    }),
  ]) {
    assert.equal(result.status, 403);
    assert.deepEqual(result.data, { code: "FORBIDDEN" });
  }
});

test("A demonstration never creates a new office or falls back to Cedar for unknown names", async (t) => {
  const call = await office(t, fixture(t), CEDAR);
  for (const company of ["clover-pest", "oak-valley"]) {
    assert.equal((await call("/api/eligibility-demo/" + company)).status, 200);
    for (const base of [
      "/api/setup/",
      "/setup/",
      "/eligibility/",
      "/api/eligibility/",
    ]) {
      assert.equal((await call(base + company)).status, 404);
    }
  }
  for (const company of ["maple-air", "unknown", "constructor"]) {
    const path = "/eligibility-demo/" + company;
    assert.equal((await call(path)).status, 404);
    assert.equal((await call("/api" + path)).status, 404);
    assert.equal(
      (await call("/api" + path + "/check", "POST", house)).status,
      404,
    );
  }
});

test("Sample eligibility is isolated, read-only and accepts no private details or caller-selected terms", async (t) => {
  const store = fixture(t);
  const call = await office(t, store, CEDAR);
  const empty = store.list(CEDAR, "cedar-air");
  await call(demo);
  for (const extra of [
    { serviceId: null },
    { revision: true },
    { zip: 44113 },
    { zip: "44113-9999" },
    { propertyType: null },
    { urgency: ["STANDARD"] },
    { system: "" },
    { addressId: "101 Sample Lane" },
    { phone: "demo" },
    { booking: true },
    { terms: {} },
    { feeCents: 0 },
    { calendarOwner: "crew-1" },
    { company: "maple-air" },
  ]) {
    const result = await call(demo + "/check", "POST", { ...house, ...extra });
    assert.equal(result.status, 400);
    assert.deepEqual(result.data, { code: "INVALID_ELIGIBILITY" });
  }
  assert.equal((await call(demo + "/zip", "POST", house)).status, 400);
  assert.equal((await call(demo + "/check", "GET")).status, 405);
  assert.equal((await call(demo + "/check", "PUT", house)).status, 405);
  assert.equal(
    (
      await call(demo + "/check", "POST", house, {
        origin: "https://example.invalid",
      })
    ).status,
    403,
  );
  assert.equal((await call("/api/eligibility-demo/maple-air")).status, 404);
  assert.equal((await call("/eligibility.mjs")).status, 404);
  assert.deepEqual((await call(eligibility)).data, { offers: [] });
  assert.deepEqual(store.list(CEDAR, "cedar-air"), empty);
});

test("Every private catalog choice can be saved and approved under its own trade", async (t) => {
  const call = await office(t, fixture(t), CEDAR);
  const {
    data: { trades, questions },
    status,
  } = await call(route + "/catalog");
  assert.equal(status, 200);
  assert.equal((await call(route + "/catalog", "PUT", {})).status, 405);
  assert.equal((await call("/setup-catalog.mjs")).status, 404);
  assert.equal((await call("/setup-questions.mjs")).status, 404);
  const expected = [
    "hvac",
    "pest-control",
    "tree-service",
    "plumbing",
    "electrical",
    "landscaping",
    "roofing",
    "house-cleaning",
    "appliance-repair",
    "garage-doors",
    "pressure-washing",
  ];
  assert.deepEqual(trades.map((item) => item.id).sort(), expected.sort());
  const ids = new Set();
  const seenQuestions = new Set();
  assert.deepEqual(getQuestions("unknown"), []);
  const snapshots = [];
  let state = (await call(route)).data;
  for (const trade of trades) {
    assert.ok(trade.label.trim());
    assert.equal(trade.templates.length, 2);
    for (const template of trade.templates) {
      const pair = { tradeId: trade.id, templateId: template.id };
      assert.ok(!ids.has(template.id));
      ids.add(template.id);
      assert.match(template.id, /-v1$/);
      assert.ok(template.name.trim() && template.description.trim());
      assert.deepEqual(Object.keys(template).sort(), [
        "description",
        "durationMinutes",
        "exclusions",
        "id",
        "name",
      ]);
      assert.deepEqual(getTemplate(trade.id, template.id), template);
      const prompts = questions[template.id];
      assert.deepEqual(prompts, getQuestions(template.id));
      assert.equal(prompts.length, 2);
      for (const { id, label, options } of prompts) {
        assert.match(id, /^[a-z-]+-v1$/);
        assert(!seenQuestions.has(id));
        seenQuestions.add(id);
        assert.match(label, /\?$/);
        assert(options.length >= 3 && options.length <= 6);
        assert(
          options.every((value) => typeof value === "string" && value.trim()),
        );
        assert.equal(options.at(-1), "Not sure");
        assert.equal(new Set(options).size, options.length);
      }
      const draft = {
        ...state.draft,
        ...pair,
        serviceName: template.name,
        serviceDescription: template.description,
        questionIds: prompts.map(({ id }) => id),
        durationMinutes: template.durationMinutes,
        exclusions: template.exclusions,
        feeCents: 12500,
        rule: "C",
        requestContact: "office",
      };
      const saved = await call(route, "PUT", {
        serviceId: primary,
        expectedRevision: state.revision,
        draft,
      });
      assert.equal(saved.status, 200);
      assert.deepEqual(saved.data.draft, draft);
      assert.deepEqual(saved.data.approved, state.approved);
      const result = await call(route + "/approve", "POST", {
        ...pair,
        serviceId: primary,
        expectedRevision: saved.data.revision,
        acknowledged: true,
      });
      assert.equal(result.status, 200);
      state = result.data;
      assert.deepEqual(state.approved, {
        revision: state.revision,
        terms: draft,
      });
      snapshots.push(state.approved);
    }
  }
  assert.deepEqual(new Set(Object.keys(questions)), ids);
  assert.equal(seenQuestions.size, 44);
  for (const snapshot of snapshots) {
    assert.deepEqual(
      (await call(route + "/approvals/" + snapshot.revision)).data,
      snapshot,
    );
  }
});

test("An estimate requires office review and retains its questions without accepting answers", async (t) => {
  const store = fixture(t);
  const call = await office(t, store, CEDAR);
  const initial = (await call(route)).data;
  const { trades, questions } = (await call(route + "/catalog")).data;
  const trade = trades.find((item) => item.id === "tree-service");
  const tree = trade.templates.find((item) => item.id === "tree-assessment-v1");
  const pair = { tradeId: trade.id, templateId: tree.id };
  const questionIds = questions[tree.id].map((item) => item.id);
  const estimate = {
    ...initial.draft,
    ...pair,
    serviceName: tree.name,
    serviceDescription: tree.description,
    exclusions: tree.exclusions,
    feeCents: 0,
    durationMinutes: tree.durationMinutes,
    rule: "C",
    requestContact: "office",
    visitType: "estimate",
    questionIds,
  };
  const put = (draft, expectedRevision = 0) =>
    call(detail, "PUT", { serviceId: second, expectedRevision, draft });
  const approve = (expectedRevision) =>
    call(detail + "/approve", "POST", {
      serviceId: second,
      expectedRevision,
      acknowledged: true,
      ...pair,
    });
  for (const extra of [
    { visitType: "job" },
    { rule: "A", calendarOwner: "crew-1", requestContact: null },
    { rule: null, requestContact: null },
    { answers: ["1 tree", "Backyard"] },
    { questionIds: ["pest-kind-v1"] },
    { questionIds: [questionIds[0], questionIds[0]] },
    { questionIds: undefined },
    { visitType: undefined },
  ])
    assert.equal((await put({ ...estimate, ...extra })).status, 400);
  assert.deepEqual((await call(services)).data.services, [initial]);
  assert.equal((await put({ ...estimate, requestContact: null })).status, 200);
  assert.equal((await approve(1)).status, 422);
  assert.equal((await put(estimate, 1)).status, 200);
  const approved = (await approve(2)).data.approved;
  assert.deepEqual(approved, { revision: 3, terms: estimate });
  const edit = { ...estimate, questionIds: [questionIds[1]], feeCents: 6500 };
  assert.equal((await put(edit, 3)).status, 200);
  assert.equal((await approve(3)).status, 409);
  assert.deepEqual((await approve(4)).data.approved.terms, edit);
  assert.deepEqual((await call(detail + "/approvals/3")).data, approved);
  assert.deepEqual((await call(route)).data, initial);
});

test("An old client or a mismatched template cannot replace or approve a different offer", async (t) => {
  const call = await office(t, fixture(t), CEDAR);
  const draft = (await call(route)).data.draft;
  const pest = { tradeId: "pest-control", templateId: "pest-inspection-v1" };
  const saved = await call(route, "PUT", {
    serviceId: primary,
    expectedRevision: 0,
    draft: { ...draft, ...pest, rule: "C", requestContact: "office" },
  });
  assert.equal(saved.status, 200);
  const legacy = { ...draft };
  delete legacy.tradeId;
  delete legacy.templateId;
  for (const edit of [
    legacy,
    { ...draft, tradeId: pest.tradeId },
    { ...draft, description: "unreviewed" },
  ]) {
    assert.equal(
      (
        await call(route, "PUT", {
          serviceId: primary,
          expectedRevision: 1,
          draft: edit,
        })
      ).status,
      400,
    );
  }
  const confirmation = {
    serviceId: primary,
    expectedRevision: 1,
    acknowledged: true,
  };
  for (const [pair, status] of [
    [{}, 400],
    [hvac, 409],
    [{ ...pest, templateId: "tree-assessment-v1" }, 400],
  ]) {
    assert.equal(
      (await call(route + "/approve", "POST", { ...confirmation, ...pair }))
        .status,
      status,
    );
  }
  assert.deepEqual((await call(route)).data, saved.data);
});

test("Two offers can share a template and revision without sharing price, rule or approval", async (t) => {
  const store = fixture(t);
  const call = await office(t, store, CEDAR);
  const other = await office(t, store, MAPLE);
  const original = (await call(route)).data;
  assert.equal(original.serviceId, primary);
  assert.deepEqual((await call(services)).data, { services: [original] });
  const regular = {
    ...original.draft,
    serviceName: "Weekday visit",
    serviceDescription: "One unit during business hours.",
    rule: "A",
    calendarOwner: "crew-1",
    feeCents: 9500,
  };
  const priority = {
    ...original.draft,
    serviceName: "After-hours visit",
    serviceDescription: "The office will confirm a time.",
    rule: "C",
    requestContact: "office",
    feeCents: 14950,
  };
  const save = (serviceId, draft, expectedRevision = 0) => ({
    serviceId,
    draft,
    expectedRevision,
  });
  const accept = (serviceId, expectedRevision = 1) => ({
    ...hvac,
    serviceId,
    expectedRevision,
    acknowledged: true,
  });
  const item = save(second, priority);
  assert.equal((await call(route, "PUT", save(primary, regular))).status, 200);
  assert.equal((await call(detail, "PUT", item)).status, 200);
  assert.equal((await call(detail, "PUT", item)).status, 409);
  assert.equal(
    (await call(detail + "/approve", "POST", accept(primary))).status,
    400,
  );
  assert.equal(
    (await call(route + "/approve", "POST", accept(second))).status,
    400,
  );
  const a = (await call(route + "/approve", "POST", accept(primary))).data;
  const b = (await call(detail + "/approve", "POST", accept(second))).data;
  assert.equal(a.revision, 2);
  assert.equal(b.revision, 2);
  assert.deepEqual((await call(services)).data.services, [a, b]);
  const adjusted = {
    ...priority,
    feeCents: 17500,
    serviceName: "Weekend assessment",
  };
  const edited = await call(detail, "PUT", save(second, adjusted, 2));
  assert.equal(edited.data.revision, 3);
  assert.deepEqual(edited.data.approved, b.approved);
  assert.deepEqual((await call(route)).data, a);
  assert.equal(
    (await call(detail + "/approve", "POST", accept(second, 2))).status,
    409,
  );
  const latest = await call(detail + "/approve", "POST", accept(second, 3));
  assert.deepEqual(latest.data.approved, { revision: 4, terms: adjusted });
  assert.deepEqual((await call(detail + "/approvals/2")).data, {
    revision: 2,
    terms: priority,
  });
  assert.deepEqual((await call(route + "/approvals/2")).data, {
    revision: 2,
    terms: regular,
  });
  assert.equal((await call(route + "/approvals/4")).status, 404);
  assert.deepEqual((await call(services)).data.services, [a, latest.data]);
  const foreign = "/api/setup/maple-air/services";
  assert.equal((await other(foreign)).data.services.length, 1);
  assert.equal((await other(foreign + "/" + second)).status, 404);
  assert.equal(
    (await other(foreign + "/" + second + "/approvals/2")).status,
    404,
  );
  assert.equal((await other(services)).status, 404);
});

test("Create is bound to a new service ID and a unique service name", async (t) => {
  const call = await office(t, fixture(t), CEDAR);
  const original = (await call(route)).data;
  const input = {
    expectedRevision: 0,
    serviceId: second,
    draft: { ...original.draft, serviceName: "Custom service" },
  };
  assert.equal((await call(services, "POST", input)).status, 405);
  for (const id of [
    "primary",
    "bogus",
    "abc",
    second.toUpperCase(),
    second + "?company=maple-air",
    second + "/catalog",
  ]) {
    assert.equal((await call(services + "/" + id, "PUT", input)).status, 404);
  }
  for (const [path, body] of [
    [route, input],
    [detail, { ...input, serviceId: primary }],
    [route, { expectedRevision: 0, draft: original.draft }],
    [detail, { ...input, draft: { ...input.draft, serviceName: "  " } }],
    [
      detail,
      {
        ...input,
        draft: { ...input.draft, serviceDescription: "x".repeat(241) },
      },
    ],
  ])
    assert.equal((await call(path, "PUT", body)).status, 400);
  assert.equal(
    (await call(detail, "PUT", input, { origin: "https://invalid.example" }))
      .status,
    403,
  );
  const duplicate = await call(detail, "PUT", {
    ...input,
    draft: {
      ...input.draft,
      serviceName: original.draft.serviceName.toUpperCase(),
    },
  });
  assert.equal(duplicate.status, 409);
  assert.deepEqual(duplicate.data, { code: "DUPLICATE_NAME" });
  assert.deepEqual((await call(services)).data.services, [original]);
  assert.equal((await call(detail, "PUT", input)).status, 200);
  assert.equal((await call(services)).data.services.length, 2);
});

test("Unexpected storage failures disclose no internal details or offer", async (t) => {
  const call = await office(
    t,
    {
      read() {
        throw new Error("private storage information");
      },
    },
    CEDAR,
  );
  const { status, data } = await call(route);
  assert.equal(status, 503);
  assert.deepEqual(data, { code: "SETUP_UNAVAILABLE" });
});
