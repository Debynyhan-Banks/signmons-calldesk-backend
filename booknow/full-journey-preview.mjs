// The review page only links to the two office origins. No form, API, or
// process on the review origin can choose the office for a visit.
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { comparisonPreview } from "./comparison-preview.mjs";

const page = "/full-journey.html";
const sheet = "/full-journey.css";
async function guide(cedar, maple) {
  const load = (name) => readFile(new URL("." + name, import.meta.url), "utf8");
  const html = (await load(page))
    .replaceAll("{{cedar}}", cedar)
    .replaceAll("{{maple}}", maple);
  const css = await load(sheet);
  return createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; style-src 'self'; img-src data:",
    );
    if (req.headers.host !== "127.0.0.1:" + req.socket.localPort)
      return res.writeHead(403).end();
    if (req.method !== "GET") return res.writeHead(405).end();
    if (req.url !== page && req.url !== sheet) return res.writeHead(404).end();
    const style = req.url === sheet;
    res.setHeader(
      "Content-Type",
      (style ? "text/css" : "text/html") + "; charset=utf-8",
    );
    res.end(style ? css : html);
  });
}

export async function openFullJourney(port = 0) {
  const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(scratch, "full-journey-"));
  const servers = [];
  async function start(server, number = 0) {
    servers.push(server);
    server.listen(number, "127.0.0.1");
    await once(server, "listening");
    return "http://127.0.0.1:" + server.address().port;
  }
  let closing;
  function close() {
    return (closing ??= discard());
  }
  async function discard() {
    await Promise.all(
      servers.splice(0).map(async (server) => {
        const done = once(server, "close");
        server.close();
        server.closeAllConnections();
        await done;
      }),
    );
    await rm(dir, { recursive: true, force: true });
  }
  try {
    const office = (company) =>
      start(comparisonPreview(dir, company, undefined, { fullJourney: true }));
    const cedar = await office("cedar-air");
    const maple = await office("maple-air");
    const review = (await start(await guide(cedar, maple), port)) + page;
    return { dir, review, cedar, maple, close };
  } catch (error) {
    await close();
    throw error;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const run = await openFullJourney(4201);
  console.log("Local BookNow walkthrough", run.review);
  console.log(
    "Fictional examples only. Close the tabs and press Ctrl+C to discard this run.",
  );
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, run.close);
}
