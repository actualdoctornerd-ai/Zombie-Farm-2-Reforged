import { shardedReport } from "./sharded";

// The cohort sweep (src/raid/harness/cohortReport.ts): hundreds of sampled armies per
// cohort, flown against every fight. Excluded from `vitest run` like the difficulty
// report and sharded to physical cores.
export default shardedReport({ file: "cohort.report.ts", testTimeout: 7_200_000 });
