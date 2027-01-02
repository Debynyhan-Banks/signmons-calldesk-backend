// Run with Node 24 after the backend build. Both offices and the transport
// are fictional. Only the real locked selection and compiled checker run.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { calendarBindings } from "./calendar-store.mjs";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";

const require = createRequire(import.meta.url);
const {
  checkBookNowCalendar,
} = require("../dist/scheduling/booknow-calendar-check.js");
const store = openSetupStore(":memory:");
const company = "cedar-air";
const cedar = calendarBindings(store, CEDAR, { recovery: true });
const maple = calendarBindings(store, MAPLE, { recovery: true });
const current = () => cedar.selectionForCheck(company);
const changes = () =>
  store.withOfficeLock((db) =>
    db
      .prepare(
        "SELECT total_changes() AS writes, schema_version FROM pragma_schema_version",
      )
      .get(),
  );
const choose = (calendarId) =>
  cedar.save(company, { version: cedar.read(company).version, calendarId });

function approve(owner, slug) {
  const draft = {
    ...store.read(owner, slug).draft,
    rule: "A",
    calendarOwner: "crew-1",
  };
  store.withOfficeLock(() =>
    store.approveTrialLocked(owner, slug, draft, true),
  );
}

try {
  approve(CEDAR, company);
  approve(MAPLE, "maple-air");
  const uninitialized = changes();
  assert.equal(current(), null);
  assert.deepEqual(changes(), uninitialized);
  const { version } = choose("cedar-main");
  maple.save("maple-air", {
    version: maple.read("maple-air").version,
    calendarId: "maple-main",
  });
  const selection = {
    tenantId: CEDAR.tenantId,
    company,
    crew: "crew-1",
    ownerId: "cedar-calendar-owner",
    connectionId: "cedar-connection",
    calendarId: "cedar-main",
    version,
    timeZone: "America/New_York",
  };
  assert.deepEqual(current(), selection);
  const foreign = maple.selectionForCheck("maple-air");
  assert.equal(foreign.tenantId, MAPLE.tenantId);
  assert.equal(foreign.timeZone, "America/Chicago");
  const target = {
    ...selection,
    purpose: "dedicated-test",
    googleCalendarId: "test123@group.calendar.google.com",
    dataOwner: "operator@example.invalid",
  };
  const metadata = {
    kind: "calendar#calendarListEntry",
    id: target.googleCalendarId,
    dataOwner: target.dataOwner,
    timeZone: selection.timeZone,
    accessRole: "writer",
  };

  // Observe calls outside the injected transport, since transport errors
  // (including a thrown assertion) must be contained by the checker.
  async function check(
    outcome,
    {
      calls = 1,
      reviewed = target,
      read = current,
      connection = {},
      reply = () => Response.json(metadata),
    } = {},
  ) {
    const requests = [];
    const result = await checkBookNowCalendar(reviewed, read, {
      tenantId: selection.tenantId,
      ownerId: selection.ownerId,
      connectionId: selection.connectionId,
      ...connection,
      async send(url, init) {
        requests.push({ url, init });
        return reply();
      },
    });
    assert.equal(requests.length, calls);
    assert.deepEqual(result, { outcome });
    if (calls) {
      const [{ url, init }] = requests;
      assert.equal(
        url,
        "https://www.googleapis.com/calendar/v3/users/me/calendarList/test123%40group.calendar.google.com?fields=kind,id,dataOwner,accessRole,timeZone,primary,deleted",
      );
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "error");
      assert.equal(init.body, undefined);
    }
  }

  const before = changes();
  await check("MATCHED");
  for (const key of ["tenantId", "ownerId", "connectionId"]) {
    await check("INELIGIBLE", {
      calls: 0,
      connection: { [key]: foreign[key] },
    });
  }
  await check("INELIGIBLE", {
    calls: 0,
    read: () => maple.selectionForCheck("maple-air"),
  });
  await check("INELIGIBLE", { calls: 0, reviewed: { ...target, ...foreign } });
  await check("UNAVAILABLE", {
    calls: 0,
    read: () => cedar.selectionForCheck("maple-air"),
  });
  await check("MISMATCH", {
    reply: () =>
      Response.json({ ...metadata, dataOwner: "other@example.invalid" }),
  });
  await check("UNAVAILABLE", {
    reply: () => Response.json(metadata, { status: 403 }),
  });
  await check("UNAVAILABLE", {
    reply: () => {
      throw new Error("synthetic failure");
    },
  });
  assert.deepEqual(current(), selection);
  assert.deepEqual(changes(), before);

  // The office can change while the read is pending. Returning to the
  // original calendar still requires a new review of its new version.
  await check("STALE", {
    reply: () => {
      choose("cedar-overflow");
      return Response.json(metadata);
    },
  });
  assert.equal(current().calendarId, "cedar-overflow");
  await check("INELIGIBLE", { calls: 0 });
  choose("cedar-main");
  await check("INELIGIBLE", { calls: 0 });
  const refreshed = { ...target, ...current() };
  await check("STALE", {
    reviewed: refreshed,
    reply: () => {
      choose("cedar-overflow");
      choose("cedar-main");
      return Response.json(metadata);
    },
  });
  assert.equal(current().calendarId, "cedar-main");
  assert.notEqual(current().version, refreshed.version);
  const latest = { ...target, ...current() };
  await check("STALE", {
    reviewed: latest,
    reply: () => {
      cedar.changeConnection(company, {
        version: latest.version,
        action: "disconnect",
      });
      return Response.json(metadata);
    },
  });
  assert.equal(current(), null);
  await check("INELIGIBLE", { calls: 0, reviewed: latest });
  assert.deepEqual(maple.selectionForCheck("maple-air"), foreign);
  console.log(
    "Calendar binding checks passed using in-memory offices and synthetic responses.",
  );
} finally {
  store.close();
}
