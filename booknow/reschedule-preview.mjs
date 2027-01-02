// The reviewer shares the Cedar booking flow, never its saved files.
import { mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { comparisonPreview } from "./comparison-preview.mjs";

export function reschedulePreview(dir, context) {
  return comparisonPreview(dir, "cedar-air", context, { reschedule: true });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const dir = fileURLToPath(
    new URL("../tmp/booknow-s08/reschedule/", import.meta.url),
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const server = reschedulePreview(dir);
  server.listen(4196, "127.0.0.1", () =>
    console.log(
      "Local BookNow preview at http://127.0.0.1:4196/company-demo/cedar-air/homeowner",
    ),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
