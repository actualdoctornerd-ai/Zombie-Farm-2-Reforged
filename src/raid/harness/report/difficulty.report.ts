// The difficulty report, one shard per run. See ../report.ts.
// tools/harness/sharded.ts runs this file once per shard, in parallel, each with its own
// HARNESS_SHARD.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runShard, SHARDS, REPORT_SEEDS } from "../report";
import { harnessShard } from "./harnessEnv";

const SHARD = harnessShard(SHARDS);

describe("difficulty report", () => {
  it(`measures shard ${SHARD}`, () => {
    const rows = runShard(SHARD, SHARDS, REPORT_SEEDS);
    mkdirSync("tmp/difficulty", { recursive: true });
    writeFileSync(`tmp/difficulty/shard${SHARD}.json`, JSON.stringify(rows, null, 1));
    expect(rows.length).toBeGreaterThan(0);
  }, 3_600_000);
});
