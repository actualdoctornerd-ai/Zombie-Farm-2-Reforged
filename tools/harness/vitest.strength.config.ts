import { shardedReport } from "./sharded";

// The strength sweep (src/raid/harness/strengthSweep.ts): one roster pool spanning the
// whole Strength Ladder, flown against every fight at every level of play. Excluded from
// `vitest run` like the other reports and sharded to physical cores.
export default shardedReport({ file: "strength.report.ts", testTimeout: 7_200_000, alsoRun: ["markers.report.ts"] });
