// Local-only. The ignored fixture survives stopping and restarting this process.
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openRequestStore } from "./request-store.mjs";
import { createServer } from "./server.mjs";

const dir = new URL("../tmp/booknow-s01/", import.meta.url);
mkdirSync(dir, { recursive: true, mode: 0o700 });
const requestStore = openRequestStore(
  fileURLToPath(new URL("requests.sqlite", dir)),
);
const server = createServer({ requestStore });
server.on("close", () => requestStore.close());
server.listen(4188, "127.0.0.1", () =>
  console.log("Local BookNow requests at http://127.0.0.1:4188/requests"),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => server.close());
