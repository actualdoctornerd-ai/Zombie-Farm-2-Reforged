import { shardedReport } from "./sharded";

// The mechanic-price sweep (src/raid/harness/mechanicPrice.ts): leave-one-out over every
// player input, on every fight built around a mechanic. Excluded from `vitest run` like
// the other reports and sharded to physical cores.
export default shardedReport({ file: "mechanic.report.ts", testTimeout: 7_200_000 });
