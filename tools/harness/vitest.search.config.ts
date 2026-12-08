import { shardedReport } from "./sharded";

// The build search (src/raid/harness/search.ts): an evolutionary search over the sixteen-
// slot army genome, per hard fight. Excluded from `vitest run` like the other reports.
export default shardedReport({ file: "search.report.ts", testTimeout: 7_200_000 });
