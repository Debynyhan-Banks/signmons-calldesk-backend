// Two fixed loopback hosts share one setup store. Only the host chooses its
// office. Both use "primary" and the same service name intentionally.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CEDAR, MAPLE, openSetupStore } from "./setup-store.mjs";
import { calendarBindings } from "./calendar-store.mjs";
import { journeySessions } from "./journey.mjs";
import { journeyApproval } from "./journey-store.mjs";
import { createSetupServer } from "./setup-preview.mjs";

const offices = new Map([
  [
    "cedar-air",
    { owner: CEDAR, rule: "A", calendarId: "cedar-main", port: 4194 },
  ],
  [
    "maple-air",
    { owner: MAPLE, rule: "C", calendarId: "maple-overflow", port: 4195 },
  ],
]);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

// The two offices share settings storage, never a visit policy. Only Cedar
// has a second time, reminder and simulated external calendar to compare.
function visitMode(mode, company) {
  if (!mode.fullJourney) return mode;
  const cedar = company === "cedar-air";
  return { reschedule: cedar, external: cedar };
}

function ledgerPath(dir, company) {
  return join(
    dir,
    company + ".sqlite." + offices.get(company).rule.toLowerCase(),
  );
}

function identity(file) {
  const { dev, ino } = statSync(file, { bigint: true });
  return dev + "/" + ino;
}

function seed(store, dir, mode) {
  const examples = [...offices].filter(
    ([company]) => !mode.reschedule || company === "cedar-air",
  );
  for (const [company, { owner, rule, calendarId }] of examples) {
    const serviceId = "primary";
    const { draft: initial } = store.read(owner, company);
    const draft = {
      ...initial,
      rule,
      calendarOwner: rule === "A" ? "crew-1" : null,
      requestContact: rule === "C" ? "office" : null,
    };
    const saved = store.save(owner, company, {
      serviceId,
      expectedRevision: 0,
      draft,
    });
    const { tradeId, templateId } = draft;
    store.approve(owner, company, {
      serviceId,
      expectedRevision: saved.revision,
      tradeId,
      templateId,
      acknowledged: true,
    });
    const settings = calendarBindings(store, owner, { recovery: true });
    settings.save(company, {
      version: settings.read(company).version,
      calendarId,
    });
  }
  // Never recreate a missing decision or reapply the defaults on restart.
  store.withOfficeLock((db) => {
    db.exec("PRAGMA application_id = " + mode.applicationId);
    db.exec(`CREATE TABLE comparison_offices(
      tenant_id TEXT PRIMARY KEY REFERENCES setup_companies(tenant_id),
      company TEXT NOT NULL UNIQUE, version TEXT NOT NULL UNIQUE,
      paused INTEGER NOT NULL CHECK(paused IN(0,1)), approval TEXT NOT NULL
    ) STRICT`);
    const insert = db.prepare(
      "INSERT INTO comparison_offices VALUES (?,?,?,0,?)",
    );
    for (const [company, { owner }] of examples)
      insert.run(
        owner.tenantId,
        company,
        randomUUID(),
        JSON.stringify(store.read(owner, company).approved),
      );
  });
  // Only bootstrap may create ledgers. A partial copy must never silently
  // reopen the time of a lost visit. Validate each office independently.
  for (const [company, { owner }] of examples) {
    const office = comparisonOffice(store, owner, company);
    const sessions = journeySessions(
      store,
      owner,
      join(dir, company + ".sqlite"),
      () => office,
      calendarBindings(store, owner, { recovery: true }),
      company,
      visitMode(mode, company),
    );
    try {
      sessions.handle(office.key, "office");
    } finally {
      sessions.close();
    }
  }
  // Bind both files in one transaction only after both first reads pass.
  // A partial initialization or a different run's ledger needs inspection.
  if (mode.fullJourney)
    store.withOfficeLock((db) => {
      db.exec(`CREATE TABLE full_journey_ledgers(
        company TEXT PRIMARY KEY REFERENCES comparison_offices(company),
        identity TEXT UNIQUE NOT NULL
      ) STRICT`);
      const bind = db.prepare("INSERT INTO full_journey_ledgers VALUES (?,?)");
      for (const [company] of examples)
        bind.run(company, identity(ledgerPath(dir, company)));
    });
}

function notice({ state, visit, reference, requestId }) {
  // During review the customer has only a reference. Neither time is safe
  // to quote and there is no confirmation or cancellation to preview.
  if (state === "REVIEW") return null;
  const label = visit.businessName + " · " + visit.serviceName;
  if (state === "REQUESTED")
    return label + " request " + requestId + " received. No time is reserved.";
  if (state === "APPROVED")
    return (
      label +
      " request " +
      requestId +
      " approved. No time is reserved until you confirm."
    );
  if (state === "CANCELLED")
    return label + " canceled. Booking " + reference + ". No payment is due.";
  if (state !== "BOOKED") return null;
  const when = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: visit.timeZone,
  }).format(new Date(visit.start));
  const zone = visit.timeZone === "America/Chicago" ? "Central" : "Eastern";
  return (
    label +
    " confirmed. Booking " +
    reference +
    ". " +
    when +
    " " +
    zone +
    ". $" +
    visit.feeCents / 100 +
    " due at the visit."
  );
}

function comparisonOffice(store, context, company, checkFiles) {
  const { owner, rule } = offices.get(company);
  const settings = calendarBindings(store, context, { recovery: true });
  function control(db) {
    checkFiles?.();
    const { approved } = store.read(context, company);
    const row = db
      .prepare(
        "SELECT * FROM comparison_offices WHERE tenant_id=? AND company=?",
      )
      .get(owner.tenantId, company);
    if (
      !row ||
      !db.isTransaction ||
      !uuid.test(row.version) ||
      !approved ||
      !db
        .prepare(
          "SELECT 1 FROM calendar_bindings WHERE tenantId=? AND company=? AND active=1",
        )
        .get(owner.tenantId, company) ||
      row.approval !== JSON.stringify(approved)
    )
      reject(503, "SETUP_UNAVAILABLE");
    return { version: row.version, paused: !!row.paused };
  }

  function officeChange(db, body, before) {
    if (
      Object.keys(body).length !== 3 ||
      typeof body.officeVersion !== "string" ||
      typeof body.version !== "string" ||
      !uuid.test(body.officeVersion) ||
      !uuid.test(body.version)
    )
      reject(400, "INVALID_CALENDAR");
    const connection = settings.connectionState(db, company, "crew-1");
    if (
      before.version !== body.officeVersion ||
      connection.version !== body.version ||
      before.paused === (body.action === "pause")
    )
      reject(409, "STALE");
    const version = randomUUID();
    const changed = db
      .prepare(
        "UPDATE comparison_offices SET paused=?,version=? WHERE tenant_id=? AND company=?",
      )
      .run(Number(!before.paused), version, owner.tenantId, company);
    const after = control(db);
    if (
      changed.changes !== 1 ||
      after.version !== version ||
      after.paused === before.paused
    )
      reject(503, "SETUP_UNAVAILABLE");
  }

  function calendar(method, body) {
    const toggle =
      method === "POST" && ["pause", "resume"].includes(body?.action);
    // Check the same approved office before and after any change. A failed
    // readback rolls back both the selection and the office decision.
    return store.withOfficeLock((db) => {
      const before = control(db);
      if (toggle) officeChange(db, body, before);
      else if (method !== "GET")
        settings.writeLocked(db, company, body, method === "POST");
      const { paused, version: officeVersion } = control(db);
      return { ...settings.readLocked(db, company), paused, officeVersion };
    });
  }
  return { company, key: rule.toLowerCase(), control, calendar, notice };
}

// These files open at different times. Losing either file before a first
// read or while a handle is cached must not reopen a previously held time.
function watchFile(path) {
  const original = identity(path);
  return () => {
    if (identity(path) !== original) reject(503, "SETUP_UNAVAILABLE");
  };
}

export function comparisonPreview(
  dir,
  company,
  context = offices.get(company)?.owner,
  { reschedule = false, external = false, fullJourney = false } = {},
) {
  if (fullJourney && (reschedule || external))
    throw new Error("Choose one office example");
  if (external && !reschedule)
    throw new Error("External changes require the rescheduling example");
  const applicationId = fullJourney ? 28 : external ? 23 : reschedule ? 22 : 0;
  const mode = { reschedule, external, fullJourney, applicationId };
  if (!offices.has(company) || (reschedule && company !== "cedar-air"))
    reject(404, "NOT_FOUND");
  const setup = join(dir, "setup.sqlite");
  const fresh = !existsSync(setup);
  if (
    fresh &&
    [...offices.keys()].some((slug) => existsSync(ledgerPath(dir, slug)))
  )
    throw new Error("Missing comparison setup");
  // Check an existing file before setup initialization can write any defaults.
  if (!fresh) {
    const db = new DatabaseSync(setup, { readOnly: true });
    try {
      // Independent preview sessions may be committing a calendar selection.
      // Use the same bounded wait as the setup and journey connections.
      db.exec("PRAGMA busy_timeout=3000");
      if (
        db.prepare("PRAGMA application_id").get().application_id !==
        applicationId
      )
        throw new Error("Wrong saved office example");
    } finally {
      db.close();
    }
  }
  const store = openSetupStore(setup);
  try {
    const checkSetup = watchFile(setup);
    if (fresh) seed(store, dir, mode);
    // A simpler reviewer must never bypass the external event check or
    // open a rescheduling ledger without its reminder history.
    const example = store.withOfficeLock(
      (db) => db.prepare("PRAGMA application_id").get().application_id,
    );
    if (example !== applicationId)
      throw new Error("Wrong saved office example");
    const journeyFile = join(dir, company + ".sqlite");
    const ledger = ledgerPath(dir, company);
    if (!journeyApproval(ledger))
      throw new Error("Missing saved comparison visit for " + company);
    const checkVisit = watchFile(ledger);
    if (fullJourney)
      store.withOfficeLock((db) => {
        const row = db
          .prepare("SELECT identity FROM full_journey_ledgers WHERE company=?")
          .get(company);
        if (row?.identity !== identity(ledger))
          throw new Error("Wrong saved visit for " + company);
      });
    const comparison = comparisonOffice(store, context, company, () => {
      checkSetup();
      checkVisit();
    });
    comparison.mode = visitMode(mode, company);
    const server = createSetupServer({
      store,
      context,
      recovery: true,
      comparison,
      journeyFile,
    });
    server.once("close", () => store.close());
    return server;
  } catch (error) {
    store.close();
    throw error;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const dir = fileURLToPath(
    new URL("../tmp/booknow-s07/comparison/", import.meta.url),
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const servers = [];
  for (const [company, { port }] of offices) {
    let server;
    try {
      server = comparisonPreview(dir, company);
    } catch {
      console.error(
        "Unable to verify saved " +
          company +
          " office. Preserve the comparison directory.",
      );
      process.exitCode = 1;
      continue;
    }
    server.once("error", () => {
      console.error(
        "Unable to listen on local port " + port + " for " + company,
      );
      process.exitCode = 1;
      server.close();
    });
    servers.push(server);
    server.listen(port, "127.0.0.1", () =>
      console.log(
        "Local BookNow preview at http://127.0.0.1:" +
          port +
          "/company-demo/" +
          company +
          "/homeowner",
      ),
    );
  }
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => servers.forEach((server) => server.close()));
}
