import assert from "node:assert/strict";
import test from "node:test";
import { calendarBindings } from "./calendar-store.mjs";
import {
  ETERNITY_TEST_CALENDAR_NAME,
  ETERNITY_TEST_SELECTION,
  openEternityTestOffice,
} from "./eternity-office.mjs";
import { CEDAR, MAPLE, openDemoStore, openSetupStore } from "./setup-store.mjs";

const company = "eternity";
const expected = {
  tenantId: "c2a46944-a707-49c6-b544-6d4d6fb509e5",
  company,
  crew: "crew-1",
  ownerId: "eternity-test-owner",
  connectionId: "eternity-test-connection",
  calendarId: "eternity-booknow-test",
  timeZone: "America/New_York",
};
const missing = { status: 404, code: "NOT_FOUND" };

test("The private office supplies one versioned test selection and no provider data", (t) => {
  const office = openEternityTestOffice();
  t.after(office.close);
  assert.equal(ETERNITY_TEST_CALENDAR_NAME, "Eternity-BookNow Test");
  assert(Object.isFrozen(ETERNITY_TEST_SELECTION));
  assert.deepEqual(ETERNITY_TEST_SELECTION, expected);
  assert.deepEqual(Object.keys(office).sort(), [
    "close",
    "disconnect",
    "selectionForCheck",
  ]);
  const selection = office.selectionForCheck(company);
  const { version } = selection;
  assert.match(
    version,
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  assert.deepEqual(selection, { ...expected, version });
  selection.calendarId = "other";
  assert.deepEqual(office.selectionForCheck(company), { ...expected, version });
  for (const slug of [
    "cedar-air",
    "maple-air",
    "Eternity",
    "",
    null,
    undefined,
  ])
    assert.equal(office.selectionForCheck(slug), null);
});

test("Disconnect and close retire only the current in-memory office", (t) => {
  const a = openEternityTestOffice();
  const b = openEternityTestOffice();
  t.after(a.close);
  t.after(b.close);
  const original = b.selectionForCheck(company);
  assert.notEqual(a.selectionForCheck(company).version, original.version);
  a.disconnect();
  assert.equal(a.selectionForCheck(company), null);
  a.disconnect();
  a.close();
  assert.equal(a.selectionForCheck(company), null);
  assert.deepEqual(b.selectionForCheck(company), original);
  b.close();
  assert.equal(b.selectionForCheck(company), null);
});

test("The normal calendar catalog cannot resolve the test office even with the same slug and tenant", (t) => {
  const owner = {
    tenantId: expected.tenantId,
    userId: expected.ownerId,
    role: "owner",
  };
  const demo = openDemoStore(owner, company);
  t.after(demo.close);
  for (const recovery of [true, false]) {
    const editor = calendarBindings(demo, owner, { recovery });
    assert.throws(() => editor.read(company), missing);
  }
  const normal = openSetupStore(":memory:");
  t.after(normal.close);
  for (const [context, slug] of [
    [CEDAR, "cedar-air"],
    [MAPLE, "maple-air"],
  ]) {
    const editor = calendarBindings(normal, context, { recovery: true });
    assert.throws(() => editor.selectionForCheck(company), missing);
    const before = editor.read(slug);
    assert.throws(
      () =>
        editor.save(slug, {
          version: before.version,
          calendarId: expected.calendarId,
        }),
      missing,
    );
    assert.deepEqual(editor.read(slug), before);
  }
});
