// One local kit, no participant inputs. Each scenario gets a clean schedule.
// A and B use the original in-memory example. C never opens the owner's 4199 files.
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { guidedPreview } from "./guided-preview.mjs";
import { createServer } from "./server.mjs";

const kit = "/usability-review.html";
const files = new Map([
  [kit, "text/html"],
  ["/usability-review.css", "text/css"],
  ["/usability-guide.html", "text/html"],
]);
function reviewServer() {
  return httpServer(async (req, res) => {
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
    const type = files.get(req.url);
    if (!type) return res.writeHead(404).end();
    try {
      const data = await readFile(new URL("." + req.url, import.meta.url));
      res
        .writeHead(200, { "Content-Type": type + "; charset=utf-8" })
        .end(data);
    } catch {
      res.writeHead(503).end();
    }
  });
}

async function listen(server, port = 0) {
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

export async function openRehearsal() {
  const scratch = fileURLToPath(new URL("../tmp/", import.meta.url));
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(scratch, "usability-test-"));
  const servers = [];
  async function start(server) {
    servers.push(server);
    return listen(server);
  }
  async function close() {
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
    // Monday evening in Cleveland. A rehearsal never depends on today's date.
    const now = () => new Date("2027-01-12T01:00:00Z");
    const path = "/book/cedar-air?source=website";
    const homeowner = (await start(createServer({ now }))) + path;
    const desk = await start(createServer({ now }));
    const owner = (await start(guidedPreview(dir))) + "/guided-demo/cedar-air";
    const review = (await start(reviewServer())) + kit;
    return {
      homeowner,
      receipt: desk + path,
      office: desk + "/office/cedar-air",
      owner,
      review,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let stop;
  if (process.argv[2] === "--review") {
    const server = reviewServer();
    console.log("Review kit", (await listen(server, 4200)) + kit);
    stop = () => server.close();
  } else {
    const run = await openRehearsal();
    console.log(
      "Fictional rehearsal only. Use fresh tabs. Stop with Ctrl+C to discard.",
    );
    console.log("Review kit", run.review);
    console.log("A homeowner", run.homeowner);
    console.log("B receipt", run.receipt);
    console.log("B office", run.office);
    console.log("C owner", run.owner);
    stop = run.close;
  }
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, stop);
}
