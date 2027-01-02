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
  const dir = fileURLToPath(
    new URL("../tmp/booknow-s08/external/", import.meta.url),
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const server = externalPreview(dir);
  server.listen(4197, "127.0.0.1", () =>
    console.log(
      "Local BookNow preview at http://127.0.0.1:4197/company-demo/cedar-air/homeowner",
    ),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
