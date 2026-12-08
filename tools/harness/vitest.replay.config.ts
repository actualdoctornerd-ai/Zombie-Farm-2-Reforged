import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Dedicated, non-contended CPU gate. The ordinary suite runs files in parallel, which
// makes wall-clock microbenchmarks measure scheduler contention rather than verifier CPU.
export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  test: {
    include: ["src/raid/replay.test.ts"],
    fileParallelism: false,
    maxWorkers: 1,
    env: { REPLAY_BENCH: "1" },
  },
});
