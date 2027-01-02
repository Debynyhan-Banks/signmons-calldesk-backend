// This reviewer has its own fictional office, separate from the saved setup
// on 4189. Only an entirely new example can receive the initial sample terms.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sampleApprovals } from "./eligibility-preview.mjs";
import { CEDAR, openSetupStore } from "./setup-store.mjs";
import { createSetupServer } from "./setup-preview.mjs";

export function journeyPreview(dir, { calendar = false } = {}) {
  const setup = join(dir, "setup.sqlite");
  const journeyFile = join(dir, "visit.sqlite");
  const fresh = !existsSync(setup);
  if (
    fresh &&
    (existsSync(journeyFile + ".a") || existsSync(journeyFile + ".c"))
  )
    throw new Error("Missing journey setup");
  const store = openSetupStore(setup);
  try {
    if (fresh) {
      const company = "cedar-air";
      for (const { serviceId, approved } of sampleApprovals(company)) {
        const draft = approved.terms;
        const saved = store.save(
          CEDAR,
          company,
          { serviceId, expectedRevision: 0, draft },
          serviceId,
        );
        store.approve(
          CEDAR,
          company,
          {
            serviceId,
            expectedRevision: saved.revision,
            tradeId: draft.tradeId,
            templateId: draft.templateId,
            acknowledged: true,
          },
          serviceId,
        );
      }
    }
    const server = createSetupServer({
      store,
      context: CEDAR,
      journeyFile,
      calendar,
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
  // Use a separate office to review the repair alongside a running T17
  // preview. Never let two versions of the server write the same records.
  const review = process.argv[2] === "--shared-pause";
  const calendar = process.argv[2] === "--calendar";
  const port = calendar ? 4192 : review ? 4191 : 4190;
  const folder = review ? "shared-pause" : "journey";
  const dir = fileURLToPath(
    new URL(
      calendar
        ? "../tmp/booknow-s07/calendar/"
        : "../tmp/booknow-s06/" + folder + "/",
      import.meta.url,
    ),
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const server = journeyPreview(dir, { calendar });
  server.listen(port, "127.0.0.1", () => {
    const path = calendar
      ? "/calendar-demo/cedar-air"
      : review
        ? "/day-demo/cedar-air/office"
        : "/journey-demo/cedar-air/a/homeowner";
    console.log("Local BookNow preview at http://127.0.0.1:" + port + path);
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
