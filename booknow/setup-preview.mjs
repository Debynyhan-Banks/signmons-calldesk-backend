// Loopback fixture only. The process supplies the office identity for every request.
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CEDAR, isServiceId, openSetupStore } from "./setup-store.mjs";
import { trades } from "./setup-catalog.mjs";
import { getQuestions } from "./setup-questions.mjs";
import { sampleSchedule } from "./openings.mjs";
import {
  evaluatePreview,
  isDemoCompany,
  sampleApprovals,
} from "./eligibility-preview.mjs";

const questions = Object.fromEntries(
  trades.flatMap(({ templates }) =>
    templates.map(({ id }) => [id, getQuestions(id)]),
  ),
);

const assets = new Map([
  ["/eligibility.css", ["eligibility.css", "text/css"]],
  ["/eligibility.js", ["eligibility.js", "text/javascript"]],
  ["/setup.css", ["setup.css", "text/css"]],
  ["/setup.js", ["setup.js", "text/javascript"]],
]);
// The original offer keeps its existing address. Extra offers have exactly
// one address each, including their approval actions and immutable history.
const collection = /^\/api\/setup\/([a-z-]+)\/(catalog|services)$/;
const eligibility =
  /^\/api\/(eligibility|eligibility-demo)\/([a-z-]+)(?:\/(zip|check|openings))?$/;
const offer =
  /^\/api\/setup\/([a-z-]+)(?:\/services\/([a-f0-9-]+))?(?:\/(approve)|\/approvals\/([1-9][0-9]*))?$/;

function json(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

async function asset(res, name, type) {
  const data = await readFile(new URL(name, import.meta.url));
  res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
  res.end(data);
}

async function input(req) {
  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
      req.headers["content-type"] ?? "",
    ) ||
    req.headers["content-encoding"]
  )
    return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    return null;
  }
}

export function createSetupServer({
  store,
  context,
  readSchedule = sampleSchedule,
}) {
  const samples = new Map();
  function demoOffers(company) {
    // Cedar's local owner hosts the review. A demo slug never grants access
    // to another office, and cached examples still require the owner check.
    store.read(context, "cedar-air");
    if (!isDemoCompany(company)) return null;
    if (!samples.has(company)) samples.set(company, sampleApprovals(company));
    return samples.get(company);
  }
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:",
    );
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const host = "127.0.0.1:" + req.socket.localPort;
    const origin = req.headers.origin;
    const get = req.method === "GET";
    // Allow the owner to open a direct review link. Data still requires the local origin.
    const page =
      get &&
      /^\/(setup|eligibility|eligibility-demo)\/([a-z-]+)$/.exec(req.url);
    const navigation =
      page &&
      req.headers["sec-fetch-mode"] === "navigate" &&
      req.headers["sec-fetch-dest"] === "document";
    if (
      req.headers.host !== host ||
      ((!get || origin !== undefined) && origin !== "http://" + host) ||
      (!navigation &&
        req.headers["sec-fetch-site"] &&
        !["same-origin", "none"].includes(req.headers["sec-fetch-site"]))
    ) {
      return json(res, 403, { code: "FORBIDDEN" });
    }
    try {
      if (get && assets.has(req.url))
        return await asset(res, ...assets.get(req.url));
      if (page) {
        const [, mode, company] = page;
        if (mode === "eligibility-demo") {
          if (!demoOffers(company))
            return json(res, 404, { code: "NOT_FOUND" });
        } else store.read(context, company);
        return await asset(
          res,
          mode === "setup" ? "setup.html" : "eligibility.html",
          "text/html",
        );
      }
      const preview = eligibility.exec(req.url);
      if (preview) {
        const [, mode, company, step] = preview;
        if (req.method !== (step ? "POST" : "GET"))
          return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        const body = step ? await input(req) : null;
        const states =
          mode === "eligibility-demo"
            ? demoOffers(company)
            : store.list(context, company);
        if (!states) return json(res, 404, { code: "NOT_FOUND" });
        const result = evaluatePreview(
          states,
          company,
          step,
          body,
          readSchedule,
        );
        if (result.code) return json(res, result.status, { code: result.code });
        return json(res, 200, result);
      }
      const index = collection.exec(req.url);
      if (index) {
        if (!get) return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
        if (index[2] === "services")
          return json(res, 200, { services: store.list(context, index[1]) });
        store.read(context, index[1]);
        return json(res, 200, { trades, questions });
      }
      const match = offer.exec(req.url);
      if (!match) return json(res, 404, { code: "NOT_FOUND" });
      const [, company, serviceId = "primary", approve, revision] = match;
      if (!isServiceId(serviceId)) return json(res, 404, { code: "NOT_FOUND" });
      if (get && !approve) {
        const result = revision
          ? store.readApproval(context, company, Number(revision), serviceId)
          : store.read(context, company, serviceId);
        return json(res, 200, result);
      }
      if (revision || req.method !== (approve ? "POST" : "PUT"))
        return json(res, 405, { code: "METHOD_NOT_ALLOWED" });
      const body = await input(req);
      if (!body) return json(res, 400, { code: "INVALID_SETUP" });
      const result = approve
        ? store.approve(context, company, body, serviceId)
        : store.save(context, company, body, serviceId);
      return json(res, 200, result);
    } catch (error) {
      if ([400, 403, 404, 409, 422].includes(error?.status))
        return json(res, error.status, { code: error.code });
      return json(res, 503, { code: "SETUP_UNAVAILABLE" });
    }
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const dir = new URL("../tmp/booknow-s02/", import.meta.url);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = openSetupStore(fileURLToPath(new URL("setup.sqlite", dir)));
  const server = createSetupServer({ store, context: CEDAR });
  server.on("close", () => store.close());
  server.listen(4189, "127.0.0.1", () =>
    console.log("Local BookNow setup at http://127.0.0.1:4189/setup/cedar-air"),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
