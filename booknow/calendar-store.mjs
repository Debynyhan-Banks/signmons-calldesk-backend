// Private, synthetic account data. A display name or a client-supplied ID
// is never evidence that an office can write to a calendar.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { CEDAR, MAPLE, openDemoStore } from "./setup-store.mjs";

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

function fields(company, account, calendarId, version, connected) {
  const { tenantId, connectionId, ownerId } = account;
  return [
    tenantId,
    company,
    crew,
    connectionId,
    ownerId,
    calendarId,
    version,
    ...(connected === undefined ? [] : [connected]),
  ];
}

// A disconnect retires the current selection and keeps its last choice for
// display. Reconnecting always gets a fresh version, even on the same calendar.
function append(db, company, account, calendarId, connected) {
  const version = randomUUID();
  const values = fields(company, account, calendarId, version, connected);
  const write = db.prepare(`INSERT INTO calendar_bindings
    (tenantId,company,crew,connectionId,ownerId,calendarId,version,
      ${connected === undefined ? "" : "connected,"}snapshot)
    VALUES (${values.map(() => "?").join(",")},?)`);
  ensure(write.run(...values, JSON.stringify(values)).changes === 1);
  return version;
}

function verified(row, company, account, recovery) {
  const { tenantId, connectionId, ownerId } = account;
  ensure(
    row &&
      row.tenantId === tenantId &&
      row.company === company &&
      row.crew === crew &&
      row.connectionId === connectionId &&
      row.ownerId === ownerId &&
      uuid.test(row.version) &&
      (recovery
        ? row.connected === 1 || row.connected === 0
        : row.connected === undefined),
  );
  const { calendarId, version, connected } = row;
  ensure(
    row.snapshot ===
      JSON.stringify(fields(company, account, calendarId, version, connected)),
  );
  if (calendarId === null) {
    ensure(connected !== 0);
    return null;
  }
  const calendar = choice(account, calendarId);
  ensure(calendar);
  // Even a matching version cannot turn a disconnected row into a receipt.
  if (connected === 0) return null;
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

function latest(db, account) {
  // Check the newest row even if its active flag is lost. A damaged slug
  // cannot make another tenant's calendar visible.
  return db
    .prepare(
      "SELECT * FROM calendar_bindings WHERE tenantId=? ORDER BY sequence DESC LIMIT 1",
    )
    .get(account.tenantId);
}

function current(db, company, account, recovery) {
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
    ${recovery ? "connected INTEGER NOT NULL CHECK (connected IN (0,1))," : ""}
    snapshot TEXT NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS active_calendar ON calendar_bindings(tenantId) WHERE active=1`);
  let row = latest(db, account);
  if (!row) {
    // The two reviewers use separate directories. Never migrate or reinterpret
    // the earlier reviewer's saved office when starting the recovery demo.
    const hasConnectionState = db
      .prepare(
        "SELECT 1 FROM pragma_table_info('calendar_bindings') WHERE name='connected'",
      )
      .get();
    ensure(Boolean(hasConnectionState) === recovery);
    const initial = append(
      db,
      company,
      account,
      null,
      recovery ? 1 : undefined,
    );
    row = latest(db, account);
    ensure(row?.version === initial);
  }
  ensure(row.active === 1);
  const destination = verified(row, company, account, recovery);
  return {
    version: row.version,
    calendarId: row.calendarId,
    destination,
    connected: row.connected,
  };
}

function view(company, account, { version, calendarId, connected }) {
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
    ...(connected !== undefined && { connected: connected === 1 }),
  };
}

export function calendarBindings(store, context, { recovery = false } = {}) {
  return bindings(store, context, recovery, accounts);
}

// Only the disposable store opened here can see the one-calendar fixture.
// Never extend the saved offices' catalog or expose a settings or visit API.
export function openCalendarFixture(selection, calendarName) {
  const { tenantId, company, ownerId, connectionId, calendarId, timeZone } =
    selection;
  const context = { tenantId, userId: ownerId, role: "owner" };
  const account = {
    tenantId,
    ownerId,
    connectionId,
    calendars: [{ id: calendarId, name: calendarName }],
  };
  const store = openDemoStore(context, company);
  try {
    const office = bindings(
      store,
      context,
      true,
      new Map([[company, account]]),
    );
    // Simulated terms exercise the same eligibility checks as other fixtures.
    // No merchant terms, permission or Google connection are established.
    const sample = {
      ...store.read(context, company).draft,
      businessName: "Local calendar test",
      zip: "00000",
      feeCents: 0,
      timeZone,
      rule: "A",
      calendarOwner: selection.crew,
    };
    const saved = store.withOfficeLock((db) => {
      store.approveTrialLocked(context, company, sample, true);
      const { version } = office.readLocked(db, company);
      return office.writeLocked(db, company, { version, calendarId }, false);
    });
    let closed = false;
    return Object.freeze({
      selectionForCheck(slug) {
        if (closed || slug !== company) return null;
        return office.selectionForCheck(company);
      },
      disconnect() {
        if (closed || !office.selectionForCheck(company)) return;
        office.changeConnection(company, {
          action: "disconnect",
          version: saved.version,
        });
      },
      close() {
        if (closed) return;
        store.close();
        closed = true;
      },
    });
  } catch (error) {
    store.close();
    throw error;
  }
}

function bindings(store, context, recovery, catalog) {
  function officeSetup(company) {
    const { approved } = store.read(context, company);
    const account = catalog.get(company);
    if (!account || context.tenantId !== account.tenantId)
      reject(404, "NOT_FOUND");
    return { account, approved };
  }

  function office(company) {
    return officeSetup(company).account;
  }

  function selection(db, company, crewId) {
    const account = office(company);
    ensure(crewId === crew);
    return current(db, company, account, recovery);
  }

  function writeLocked(db, company, body, change) {
    ensure(db.isTransaction && (!change || recovery));
    const account = office(company);
    const disconnect = change && body?.action === "disconnect";
    const keys = ["version"];
    if (change) keys.push("action");
    if (!disconnect) keys.push("calendarId");
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(body, key)) ||
      typeof body.version !== "string" ||
      !uuid.test(body.version) ||
      (change && !disconnect && body.action !== "reconnect") ||
      (!disconnect &&
        (typeof body.calendarId !== "string" ||
          !/^[a-z][a-z0-9-]{0,63}$/.test(body.calendarId)))
    )
      reject(400, "INVALID_CALENDAR");
    if (!disconnect && !choice(account, body.calendarId))
      reject(404, "NOT_FOUND");
    const before = current(db, company, account, recovery);
    if (before.version !== body.version) reject(409, "STALE");
    if (change) {
      if (disconnect ? !before.destination : before.connected !== 0)
        reject(409, "STALE");
    } else {
      if (before.connected === 0) reject(409, "STALE");
      if (before.calendarId === body.calendarId)
        return view(company, account, before);
    }
    const calendarId = disconnect ? before.calendarId : body.calendarId;
    const connected = recovery ? Number(!disconnect) : undefined;
    const retire = db.prepare(
      "UPDATE calendar_bindings SET active=0 WHERE tenantId=? AND version=? AND active=1",
    );
    ensure(retire.run(account.tenantId, body.version).changes === 1);
    const next = append(db, company, account, calendarId, connected);
    const saved = current(db, company, account, recovery);
    ensure(
      saved.version === next &&
        saved.calendarId === calendarId &&
        saved.connected === connected,
    );
    return view(company, account, saved);
  }

  function readLocked(db, company) {
    const account = office(company);
    return view(company, account, current(db, company, account, recovery));
  }

  return {
    readLocked,
    writeLocked,
    read(company) {
      return store.withOfficeLock((db) => readLocked(db, company));
    },
    save(company, body) {
      return store.withOfficeLock((db) =>
        writeLocked(db, company, body, false),
      );
    },
    ...(recovery && {
      // Internal only. Never initialize the office's settings on a check.
      // Release the lock before any external work, then read again afterward.
      selectionForCheck(company) {
        return store.withOfficeLock((db) => {
          const { account, approved } = officeSetup(company);
          const terms = approved?.terms;
          if (
            terms?.rule !== "A" ||
            terms.calendarOwner !== crew ||
            terms.requestContact !== null ||
            terms.tradeId !== "hvac" ||
            terms.templateId !== "diagnostic-v1" ||
            terms.visitType !== "service"
          )
            return null;
          if (
            !db
              .prepare(
                "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='calendar_bindings'",
              )
              .get()
          )
            return null;
          const row = latest(db, account);
          if (!row) return null;
          ensure(row.active === 1);
          const selected = verified(row, company, account, true);
          if (!selected) return null;
          const { ownerId, connectionId, calendarId, version } = selected;
          return {
            tenantId: account.tenantId,
            company,
            crew,
            ownerId,
            connectionId,
            calendarId,
            version,
            timeZone: terms.timeZone,
          };
        });
      },
      changeConnection(company, body) {
        return store.withOfficeLock((db) =>
          writeLocked(db, company, body, true),
        );
      },
      connectionState(db, company, crewId) {
        const { connected, destination, version } = selection(
          db,
          company,
          crewId,
        );
        return { disconnected: connected === 0, destination, version };
      },
    }),
    forVisit(db, company, crewId) {
      return selection(db, company, crewId).destination;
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
      const expected = verified(row, company, account, recovery);
      ensure(expected && isDeepStrictEqual({ ...destination }, expected));
      return true;
    },
  };
}
