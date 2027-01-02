// Two fixed loopback hosts share one setup store. Only the host chooses its
// office. Both use "primary" and the same service name intentionally.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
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
    if (mode.external) db.exec("PRAGMA application_id = 23");
    else if (mode.reschedule) db.exec("PRAGMA application_id = 22");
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
      mode,
    );
    try {
      sessions.handle(office.key, "office");
    } finally {
      sessions.close();
    }
  }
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
  const original = statSync(path, { bigint: true });
  return () => {
    const current = statSync(path, { bigint: true });
    if (current.dev !== original.dev || current.ino !== original.ino)
      reject(503, "SETUP_UNAVAILABLE");
  };
}

export function comparisonPreview(
  dir,
  company,
  context = offices.get(company)?.owner,
  { reschedule = false, external = false } = {},
) {
  if (external && !reschedule)
    throw new Error("External changes require the rescheduling example");
  const mode = { reschedule, external };
  if (!offices.has(company) || (reschedule && company !== "cedar-air"))
    reject(404, "NOT_FOUND");
  const setup = join(dir, "setup.sqlite");
  const fresh = !existsSync(setup);
  if (
    fresh &&
    [...offices].some(([slug, { rule }]) =>
      existsSync(join(dir, slug + ".sqlite." + rule.toLowerCase())),
    )
  )
    throw new Error("Missing comparison setup");
  const store = openSetupStore(setup);
  try {
    const checkSetup = watchFile(setup);
    if (fresh) seed(store, dir, mode);
    // A simpler reviewer must never bypass the external event check or
    // open a rescheduling ledger without its reminder history.
    const example = store.withOfficeLock(
      (db) => db.prepare("PRAGMA application_id").get().application_id,
    );
    if (example !== (external ? 23 : reschedule ? 22 : 0))
      throw new Error("Wrong saved office example");
    const journeyFile = join(dir, company + ".sqlite");
    const ledger = journeyFile + "." + offices.get(company).rule.toLowerCase();
    if (!journeyApproval(ledger))
      throw new Error("Missing saved comparison visit for " + company);
    const checkVisit = watchFile(ledger);
    const comparison = comparisonOffice(store, context, company, () => {
      checkSetup();
      checkVisit();
    });
    comparison.mode = mode;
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
