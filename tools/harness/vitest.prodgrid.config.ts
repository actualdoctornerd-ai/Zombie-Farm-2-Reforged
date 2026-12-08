import { shardedReport } from "./sharded";

// The prod grid (src/raid/harness/prodGrid.ts): every invasion flown by real prod
// parties, bucketed by the level the account held. Excluded from `vitest run` like the
// other reports and sharded to physical cores.
export default shardedReport({ file: "prod.report.ts", testTimeout: 14_400_000 });
