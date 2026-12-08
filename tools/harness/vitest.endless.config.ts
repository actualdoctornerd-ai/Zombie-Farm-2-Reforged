import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The Endless balance report (src/raid/harness/report/endless.report.ts). Excluded from
// `vitest run` like the other reports.
export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  test: {
    include: ["src/raid/harness/report/endless.report.ts"],
    testTimeout: 3_600_000,
  },
});
