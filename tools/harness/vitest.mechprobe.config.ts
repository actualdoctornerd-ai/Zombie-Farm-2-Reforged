import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
// SCRATCH: dual-invasion mechanic probe.
export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  test: { include: ["src/raid/harness/report/mechProbe.report.ts"], testTimeout: 3_600_000 },
});
