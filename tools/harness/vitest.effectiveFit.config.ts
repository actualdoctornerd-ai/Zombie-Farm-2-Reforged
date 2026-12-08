import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The regression over the sampling pass's output. One worker, no fights flown.
export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  test: {
    include: ["src/raid/harness/report/effectiveFit.report.ts"],
    testTimeout: 600_000,
  },
});
