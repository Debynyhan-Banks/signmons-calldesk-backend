import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { Server } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { prepareEternityLocalConnection } from "./eternity-local-connection.mjs";
import {
  ETERNITY_TEST_SELECTION,
  openEternityTestOffice,
} from "./eternity-office.mjs";

const unavailable = { message: "Calendar check unavailable" };
const client = {
  clientId: "fictional-test.apps.googleusercontent.com",
  clientSecret: "fictional-secret",
};
const callback = "http://127.0.0.1:4219/oauth2/callback";

function fixture(t) {
  // Canonical temporary root, owner-only directory and explicit private file.
  const directory = mkdtempSync(
    join(realpathSync(tmpdir()), "booknow-local-fixture-"),
  );
  chmodSync(directory, 0o700);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const credentialFile = join(directory, "synthetic.json");
  writeFileSync(
    credentialFile,
    JSON.stringify({
      web: {
        client_id: client.clientId,
        project_id: "signmons-booknow-test",
        auth_uri: "https://accounts.google.com/o/oauth2/auth",
        token_uri: "https://oauth2.googleapis.com/token",
        auth_provider_x509_cert_url:
          "https://www.googleapis.com/oauth2/v1/certs",
        client_secret: client.clientSecret,
        redirect_uris: [callback],
      },
    }),
    { mode: 0o600 },
  );
  chmodSync(credentialFile, 0o600);
  const office = openEternityTestOffice();
  t.after(office.close);
  const target = {
    ...office.selectionForCheck("eternity"),
    purpose: "dedicated-test",
    googleCalendarId: "fictional-id@group.calendar.google.com",
    dataOwner: "office@example.test",
  };
  return { office, target, credentialFile };
}

test("A valid private preparation is a frozen in-memory handoff, not consent or a listener", (t) => {
  const settings = fixture(t);
  const fetch = t.mock.method(globalThis, "fetch", () => {
    assert.fail("No network during preparation");
  });
  const listen = t.mock.method(Server.prototype, "listen", () => {
    assert.fail("No listener during preparation");
  });

  const log = t.mock.method(console, "log", () => {
    assert.fail("No secret or other output during preparation");
  });
  const handoff = prepareEternityLocalConnection(settings);
  assert.deepEqual(Object.keys(handoff), ["office", "target", "client"]);
  assert.equal(handoff.office, settings.office);
  assert.notEqual(handoff.target, settings.target);
  assert.deepEqual(handoff.target, settings.target);
  assert.deepEqual(handoff.client, client);
  assert.ok(Object.isFrozen(handoff));
  assert.ok(Object.isFrozen(handoff.target));
  assert.ok(Object.isFrozen(handoff.client));
  settings.target.googleCalendarId = "other@group.calendar.google.com";
  assert.equal(
    handoff.target.googleCalendarId,
    "fictional-id@group.calendar.google.com",
  );
  assert.equal(handoff.target.company, "eternity");
  assert.deepEqual(settings.office.selectionForCheck("eternity"), {
    ...ETERNITY_TEST_SELECTION,
    version: handoff.target.version,
  });
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(listen.mock.callCount(), 0);
  assert.equal(log.mock.callCount(), 0);
});

test("Reject invalid separately reviewed targets and unknown data fields", (t) => {
  const settings = fixture(t);
  const { target } = settings;
  const wrong = [
    { ...target, version: randomUUID() },
    { ...target, version: "malformed" },
    { ...target, version: target.version + "\n" },
    { ...target, tenantId: randomUUID() },
    { ...target, company: "cedar-air" },
    { ...target, crew: "crew-2" },
    { ...target, ownerId: "other-owner" },
    { ...target, connectionId: "other-connection" },
    { ...target, calendarId: "dispatch" },
    { ...target, timeZone: "America/Chicago" },
    { ...target, purpose: "primary" },
    { ...target, googleCalendarId: "primary" },
    { ...target, googleCalendarId: "person@example.test" },
    { ...target, googleCalendarId: "WRONG@group.calendar.google.com" },
    { ...target, googleCalendarId: target.googleCalendarId + "\n" },
    {
      ...target,
      googleCalendarId: "a".repeat(1025) + "@group.calendar.google.com",
    },
    { ...target, googleCalendarId: "https://example.test/calendar" },
    { ...target, dataOwner: "not-an-email" },
    { ...target, dataOwner: " office@example.test" },
    { ...target, dataOwner: null },
    { ...target, dataOwner: "Name <office@example.test>" },
    { ...target, unexpected: true },
    { ...target, [Symbol("extra")]: true },
    Object.create(target),
    Object.fromEntries(
      Object.entries(target).filter(([key]) => key !== "googleCalendarId"),
    ),
  ];
  const getter = { ...target };
  Object.defineProperty(getter, "dataOwner", {
    get() {
      assert.fail("Do not evaluate a getter");
    },
  });
  wrong.push(getter);
  for (const invalid of wrong)
    assert.throws(
      () => prepareEternityLocalConnection({ ...settings, target: invalid }),
      unavailable,
    );
  assert.throws(
    () => prepareEternityLocalConnection({ ...settings, port: 0 }),
    unavailable,
  );
  assert.throws(
    () => prepareEternityLocalConnection({ office: settings.office, target }),
    unavailable,
  );
});

test("Reject a different office, a disconnected office, and invalid current selection shape", (t) => {
  const settings = fixture(t);
  const other = openEternityTestOffice();
  t.after(other.close);
  assert.throws(
    () => prepareEternityLocalConnection({ ...settings, office: other }),
    unavailable,
  );
  const current = settings.office.selectionForCheck("eternity");
  for (const selection of [
    null,
    { ...current, extra: true },
    { ...current, crew: "foreign" },
  ]) {
    const office = { selectionForCheck: () => selection };
    assert.throws(
      () => prepareEternityLocalConnection({ ...settings, office }),
      unavailable,
    );
  }
  settings.office.disconnect();
  assert.throws(() => prepareEternityLocalConnection(settings), unavailable);
});

test("Recheck authoritative selection after loading the private credential; reject a changed or lost selection", (t) => {
  const settings = fixture(t);
  const selection = settings.office.selectionForCheck("eternity");
  for (const changed of [
    null,
    { ...selection, version: randomUUID() },
    { ...selection, calendarId: "dispatch" },
  ]) {
    let reads = 0;
    const office = {
      selectionForCheck(company) {
        assert.equal(company, "eternity");
        reads++;
        return reads === 1 ? selection : changed;
      },
    };
    assert.throws(
      () => prepareEternityLocalConnection({ ...settings, office }),
      unavailable,
    );
    assert.equal(reads, 2);
  }
});

test("Credential load failure does not disclose a file path or underlying error", (t) => {
  const settings = fixture(t);
  const credentialFile = join(settings.credentialFile, "missing");
  assert.throws(
    () => prepareEternityLocalConnection({ ...settings, credentialFile }),
    unavailable,
  );
});
