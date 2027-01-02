// Isolated, local event comparison. No Google client or provider credentials.
import { mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { comparisonPreview } from "./comparison-preview.mjs";

export function externalPreview(dir, context) {
  return comparisonPreview(dir, "cedar-air", context, {
    reschedule: true,
    external: true,
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // Keep the concurrency walkthrough independent of the saved T23 example.
  const concurrent = process.argv[2] === "--concurrent";
  const port = concurrent ? 4198 : 4197;
  const example = concurrent ? "concurrent" : "external";
  const dir = fileURLToPath(
    new URL("../tmp/booknow-s08/" + example + "/", import.meta.url),
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const server = externalPreview(dir);
  server.listen(port, "127.0.0.1", () =>
    console.log(
      `Local BookNow preview at http://127.0.0.1:${port}/company-demo/cedar-air/homeowner`,
    ),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
