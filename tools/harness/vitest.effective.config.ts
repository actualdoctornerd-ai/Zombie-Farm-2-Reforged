import { shardedReport } from "./sharded";

// Sampling pass for the effective-strength fit (src/raid/harness/effectiveStrength.ts):
// 1,500 random armies over a six-fight battery. The regression is a SEPARATE pass — see
// vitest.effectiveFit.config.ts — because it needs every shard on disk first.
export default shardedReport({ file: "effective.report.ts", testTimeout: 7_200_000 });
