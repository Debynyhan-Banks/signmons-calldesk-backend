// Local synthetic exercise. The page receives only the operator summary.
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { openOperationsOffices } from "./operations-offices.mjs";
import { operations } from "./operations.mjs";

const page = "/operations.html";
const files = new Map([
  [page, "text/html"],
  ["/operations.css", "text/css"],
  ["/operations.js", "text/javascript"],
]);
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
    if (size > 512) return null;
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

function operatorServer(handle) {
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    function json(status, body) {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
      });
      res.end(JSON.stringify(body));
    }
    const host = "127.0.0.1:" + req.socket.localPort;
    const get = req.method === "GET";
    const origin = req.headers.origin;
    const site = req.headers["sec-fetch-site"];
    const navigation =
      get &&
      req.url === page &&
      req.headers["sec-fetch-mode"] === "navigate" &&
      req.headers["sec-fetch-dest"] === "document";
    if (
      req.headers.host !== host ||
      ((!get || origin !== undefined) && origin !== "http://" + host) ||
      (!navigation && site && !["none", "same-origin"].includes(site))
    )
      return json(403, { code: "FORBIDDEN" });
    try {
      if (get && files.has(req.url)) {
        const data = await readFile(new URL("." + req.url, import.meta.url));
        res.writeHead(200, {
          "Content-Type": files.get(req.url) + "; charset=utf-8",
        });
        return res.end(data);
      }
      if (req.url !== "/api/operations")
        return json(404, { code: "NOT_FOUND" });
      if (!get && req.method !== "POST")
        return json(405, { code: "METHOD_NOT_ALLOWED" });
      const { status, body } = await handle(get ? undefined : await input(req));
      return json(status, body);
    } catch {
      return json(503, { code: "CHECK_OFFICES" });
    }
  });
}

export async function openOperations(port = 0) {
  const offices = await openOperationsOffices();
  const handle = operations(offices);
  const server = operatorServer(handle);
  let closing;
  async function discard() {
    if (server.listening) {
      const done = once(server, "close");
      server.close();
      server.closeAllConnections();
      await done;
    }
    await offices.close();
  }
  const close = () => (closing ??= discard());
  try {
    if ((await handle()).status !== 200)
      throw new Error("Unverified sample offices");
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    return {
      dir: offices.dir,
      url: "http://127.0.0.1:" + server.address().port + page,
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
  const run = await openOperations(4202);
  console.log("Local BookNow operations rehearsal", run.url);
  console.log("Fictional records only. Press Ctrl+C to discard this run.");
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, run.close);
}
