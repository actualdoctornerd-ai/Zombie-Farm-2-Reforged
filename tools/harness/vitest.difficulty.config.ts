import { shardedReport } from "./sharded";

// The SLOW half of the difficulty harness (src/raid/harness/report.ts): thousands of
// real fights, producing a table rather than a pass/fail. Deliberately excluded from
// `vitest run` — the fast, relational half is `src/raid/harness/difficulty.test.ts`.
export default shardedReport({ file: "difficulty.report.ts", testTimeout: 3_600_000 });
