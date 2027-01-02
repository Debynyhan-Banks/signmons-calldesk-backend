// Private, synthetic account data. A display name or a client-supplied ID
// is never evidence that an office can write to a calendar.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { CEDAR, MAPLE } from "./setup-store.mjs";

const crew = "crew-1";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const accounts = new Map([
  [
    "cedar-air",
    {
      tenantId: CEDAR.tenantId,
      businessName: "Cedar & Air",
      owner: "Casey Reed",
      ownerId: "cedar-calendar-owner",
      connection: "Cedar office",
      connectionId: "cedar-connection",
      calendars: [
        { id: "cedar-main", name: "Cedar service visits" },
        { id: "cedar-overflow", name: "Cedar overflow" },
      ],
    },
  ],
  [
    "maple-air",
    {
      tenantId: MAPLE.tenantId,
      businessName: "Maple Air",
      owner: "Robin Vale",
      ownerId: "maple-calendar-owner",
      connection: "Maple office",
      connectionId: "maple-connection",
      calendars: [
        { id: "maple-main", name: "Maple service visits" },
        { id: "maple-overflow", name: "Maple overflow" },
      ],
    },
  ],
]);

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

function ensure(ok) {
  if (!ok) reject(503, "SETUP_UNAVAILABLE");
}

function choice(account, id) {
  return account.calendars.find((item) => item.id === id);
}

// An event keeps the version it was booked against, even when the office
// changes its selection. Changes and visit commits share the setup writer lock.
function append(db, company, account, calendarId) {
  const { tenantId, connectionId, ownerId } = account;
  const version = randomUUID();
  const fields = [
    tenantId,
    company,
    crew,
    connectionId,
    ownerId,
    calendarId,
    version,
  ];
  const write = db.prepare(`INSERT INTO calendar_bindings
    (tenantId,company,crew,connectionId,ownerId,calendarId,version,snapshot)
    VALUES (?,?,?,?,?,?,?,?)`);
  ensure(write.run(...fields, JSON.stringify(fields)).changes === 1);
  return version;
}

function verified(row, company, account) {
  const { tenantId, connectionId, ownerId } = account;
  ensure(
    row &&
      row.tenantId === tenantId &&
      row.company === company &&
      row.crew === crew &&
      row.connectionId === connectionId &&
      row.ownerId === ownerId &&
      uuid.test(row.version),
  );
  const { calendarId, version } = row;
  ensure(
    row.snapshot ===
      JSON.stringify([
        tenantId,
        company,
        crew,
        connectionId,
        ownerId,
        calendarId,
        version,
      ]),
  );
  if (calendarId === null) return null;
  const calendar = choice(account, calendarId);
  ensure(calendar);
  return {
    company,
    crew,
    connectionId,
    ownerId,
    calendarId,
    version,
    name: calendar.name,
  };
}

function current(db, company, account) {
  ensure(db.isTransaction);
  db.exec(`CREATE TABLE IF NOT EXISTS calendar_bindings (
    sequence INTEGER PRIMARY KEY,
    tenantId TEXT NOT NULL REFERENCES setup_companies(tenant_id),
    company TEXT NOT NULL,
    crew TEXT NOT NULL,
    connectionId TEXT NOT NULL,
    ownerId TEXT NOT NULL,
    calendarId TEXT,
    version TEXT NOT NULL UNIQUE,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    snapshot TEXT NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS active_calendar ON calendar_bindings(tenantId) WHERE active=1`);
  // A mismatched slug in a damaged row cannot make that row visible to
  // another tenant. Check the latest version even if its active flag is lost.
  const last = db.prepare(
    "SELECT * FROM calendar_bindings WHERE tenantId=? ORDER BY sequence DESC LIMIT 1",
  );
  let row = last.get(account.tenantId);
  if (!row) {
    const initial = append(db, company, account, null);
    row = last.get(account.tenantId);
    ensure(row?.version === initial);
  }
  ensure(row.active === 1);
  const destination = verified(row, company, account);
  return { version: row.version, calendarId: row.calendarId, destination };
}

function view(company, account, { version, calendarId }) {
  const { businessName, owner, connection, calendars } = account;
  return {
    company,
    businessName,
    crew: "Crew 1",
    owner,
    connection,
    version,
    calendars: calendars.map((item) => ({ ...item })),
    calendarId,
  };
}

export function calendarBindings(store, context) {
  function office(company) {
    store.read(context, company);
    const account = accounts.get(company);
    if (!account || context.tenantId !== account.tenantId)
      reject(404, "NOT_FOUND");
    return account;
  }

  return {
    read(company) {
      return store.withOfficeLock((db) => {
        const account = office(company);
        return view(company, account, current(db, company, account));
      });
    },
    save(company, body) {
      return store.withOfficeLock((db) => {
        const account = office(company);
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          Object.keys(body).length !== 2 ||
          !Object.hasOwn(body, "version") ||
          !Object.hasOwn(body, "calendarId") ||
          typeof body.version !== "string" ||
          !uuid.test(body.version) ||
          typeof body.calendarId !== "string" ||
          !/^[a-z][a-z0-9-]{0,63}$/.test(body.calendarId)
        )
          reject(400, "INVALID_CALENDAR");
        const { version, calendarId } = body;
        if (!choice(account, calendarId)) reject(404, "NOT_FOUND");
        const before = current(db, company, account);
        if (before.version !== version) reject(409, "STALE");
        if (before.calendarId === calendarId)
          return view(company, account, before);
        const retire = db.prepare(
          "UPDATE calendar_bindings SET active=0 WHERE tenantId=? AND version=? AND active=1",
        );
        ensure(retire.run(account.tenantId, version).changes === 1);
        const next = append(db, company, account, calendarId);
        const saved = current(db, company, account);
        ensure(saved.version === next && saved.calendarId === calendarId);
        return view(company, account, saved);
      });
    },
    forVisit(db, company, crewId) {
      const account = office(company);
      ensure(crewId === crew);
      return current(db, company, account).destination;
    },
    verifyDestination(db, company, crewId, destination) {
      const account = office(company);
      ensure(
        db.isTransaction &&
          crewId === crew &&
          typeof destination?.version === "string" &&
          uuid.test(destination.version),
      );
      const row = db
        .prepare(
          "SELECT * FROM calendar_bindings WHERE tenantId=? AND version=?",
        )
        .get(account.tenantId, destination.version);
      const expected = verified(row, company, account);
      ensure(expected && isDeepStrictEqual({ ...destination }, expected));
      return true;
    },
  };
}
