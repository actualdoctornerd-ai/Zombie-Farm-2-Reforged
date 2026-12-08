import { shardedReport } from "./sharded";

// Lethality calibration (src/raid/harness/lethality.ts): how hard each too-easy fight would
// have to hit to land inside the benchmark's casualty band.
export default shardedReport({ file: "lethality.report.ts", testTimeout: 7_200_000 });
