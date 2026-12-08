import { fileURLToPath } from "node:url";
import { defineConfig, type ViteUserConfig } from "vitest/config";

/** One per physical core. Measured on a 6C/12T laptop: six shards run the difficulty
 *  report at ~48 fights/s wall clock, twelve at ~30, because hyperthread pairs contend
 *  for the same core. */
export const HARNESS_SHARDS = 6;

/**
 * A sharded report: ONE report file, run as HARNESS_SHARDS vitest projects side by side.
 * Each project sets `HARNESS_SHARD` (read with `harnessShard()` from
 * src/raid/harness/report/shard.ts), so the file measures its slice and writes
 * `tmp/<report>/shard<N>.json` for the table script to merge. `alsoRun` files run once,
 * in their own project, alongside the shards.
 */
export function shardedReport(opts: { file: string; testTimeout: number; alsoRun?: string[] }): ViteUserConfig {
  const projects = Array.from({ length: HARNESS_SHARDS }, (_, i) => ({
    extends: true as const,
    test: {
      name: `shard${i}`,
      include: [`src/raid/harness/report/${opts.file}`],
      env: { HARNESS_SHARD: String(i) },
    },
  }));
  if (opts.alsoRun?.length) {
    projects.push({
      extends: true as const,
      test: {
        name: "once",
        include: opts.alsoRun.map((f) => `src/raid/harness/report/${f}`),
        env: { HARNESS_SHARD: "" },
      },
    });
  }
  return defineConfig({
    root: fileURLToPath(new URL("../..", import.meta.url)),
    test: {
      maxWorkers: HARNESS_SHARDS,
      testTimeout: opts.testTimeout,
      projects,
    },
  });
}
