// The office identity is fixed by this loopback process. No setup links,
// public pages, provider connections or other trial actions are mounted.
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CEDAR, openSetupStore } from "./setup-store.mjs";
import { guidedStore } from "./guided-store.mjs";
import { sharedDay } from "./day-store.mjs";
import { journeySessions } from "./journey.mjs";
import { createSetupServer } from "./setup-preview.mjs";

const page = "/guided-demo/cedar-air";
const api = "/api" + page;
const pages = new Map([
  [page, ["guided.html", "text/html"]],
  ["/guided.js", ["guided.js", "text/javascript"]],
  ["/guided.css", ["guided.css", "text/css"]],
]);

function reject(status, code) {
  throw Object.assign(new Error(code), { status, code });
}
function ensure(ok) {
  if (!ok) reject(503, "SETUP_UNAVAILABLE");
}
function identity(file) {
  const { dev, ino } = statSync(file, { bigint: true });
  return dev + "/" + ino;
}

function trial(store, context, drafts, base, day) {
  const file = base + ".a";
  // Only a read may create the ledger. Pin it before allowing any action.
  // A file left between initialization and pinning requires inspection.
  let cached;
  const office = {
    control(db) {
      drafts.checkLocked(db);
      const row = db
        .prepare("SELECT ledger FROM guided_trial WHERE id=1")
        .get();
      ensure(row);
      if (row.ledger === null) ensure(!cached && !existsSync(file));
      else {
        ensure(
          row.ledger === identity(file) && (!cached || cached === row.ledger),
        );
      }
      return day.control(db);
    },
  };
  const sessions = journeySessions(store, context, base, () => office);
  return {
    handle(view, body) {
      if (!cached) {
        sessions.handle("a", "homeowner");
        cached = identity(file);
        store.withOfficeLock((db) => {
          drafts.checkLocked(db);
          db.prepare(
            "UPDATE guided_trial SET ledger=? WHERE id=1 AND ledger IS NULL",
          ).run(cached);
          ensure(
            db.prepare("SELECT ledger FROM guided_trial WHERE id=1").get()
              ?.ledger === cached,
          );
        });
      }
      const result = sessions.handle("a", view, body);
      if (view === "homeowner") return result;
      if (result.state !== "BOOKED" || !result.current || !result.records)
        reject(409, "NOT_BOOKED");
      return { ...result, matched: true, source: "Website (sample)" };
    },
    close: () => sessions.close(),
  };
}

export function guidedPreview(dir, context = CEDAR) {
  const file = join(dir, "setup.sqlite");
  const base = join(dir, "visit.sqlite");
  const fresh = !existsSync(file);
  if (fresh) ensure(!existsSync(base + ".a"));
  else {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      ensure(
        db.prepare("PRAGMA application_id").get().application_id === 25 &&
          db.prepare("PRAGMA user_version").get().user_version === 1 &&
          db
            .prepare(
              `SELECT 1 FROM setup_companies JOIN setup_revisions USING(tenant_id)
          WHERE tenant_id=? AND slug='cedar-air' AND revision=0 AND approved=0`,
            )
            .get(CEDAR.tenantId),
      );
    } finally {
      db.close();
    }
  }
  const store = openSetupStore(file);
  try {
    const original = identity(file);
    const drafts = guidedStore(store, context, { fresh });
    const day = sharedDay(store, CEDAR);
    if (fresh)
      store.withOfficeLock((db) =>
        db.exec(`PRAGMA application_id=25;
      CREATE TABLE guided_trial(id INTEGER PRIMARY KEY CHECK(id=1),ledger TEXT) STRICT;
      INSERT INTO guided_trial VALUES (1,NULL)`),
      );
    const visits = trial(store, context, drafts, base, day);
    function authorize() {
      ensure(identity(file) === original);
      return drafts.read();
    }
    function request(url, method, body) {
      const state = authorize();
      switch (url) {
        case api:
          if (method === "GET") return state;
          if (method === "PUT") return drafts.save(body);
          break;
        case api + "/approve":
          if (method === "POST") return drafts.approve(body);
          break;
        case api + "/homeowner":
          if (method === "GET") return visits.handle("homeowner");
          if (method === "POST") {
            if (!["verify", "confirm"].includes(body?.action))
              reject(400, "INVALID_ACTION");
            return visits.handle("homeowner", body);
          }
          break;
        case api + "/office":
          if (method === "GET") return visits.handle("office");
          break;
        default:
          reject(404, "NOT_FOUND");
      }
      reject(405, "METHOD_NOT_ALLOWED");
    }
    const server = createSetupServer({
      store,
      context,
      guided: { page, pages, authorize, request },
    });
    server.once("close", () => {
      visits.close();
      store.close();
    });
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
    new URL("../tmp/booknow-s09/guided/", import.meta.url),
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const server = guidedPreview(dir);
  server.listen(4199, "127.0.0.1", () =>
    console.log("Local BookNow setup at http://127.0.0.1:4199" + page),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
