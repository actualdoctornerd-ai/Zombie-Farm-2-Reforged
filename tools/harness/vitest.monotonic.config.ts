import { shardedReport } from "./sharded";

// Does a better army do better? (src/raid/harness/monotonicity.ts) Every roster in the pool
// against every fight, as a rank correlation. Excluded from `vitest run` like the other
// reports.
export default shardedReport({ file: "monotonic.report.ts", testTimeout: 7_200_000 });
