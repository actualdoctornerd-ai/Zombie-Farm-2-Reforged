// The cohort sweep, one shard per run. See ../cohortReport.ts.
// tools/harness/sharded.ts runs this file once per shard, in parallel, each with its own
// HARNESS_SHARD.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runCohortShard, COHORT_SHARDS } from "../cohortReport";
import { harnessShard } from "./harnessEnv";

const SHARD = harnessShard(COHORT_SHARDS);

describe("cohort sweep", () => {
  it(`measures shard ${SHARD}`, () => {
    const rows = runCohortShard(SHARD, COHORT_SHARDS);
    mkdirSync("tmp/cohorts", { recursive: true });
    writeFileSync(`tmp/cohorts/shard${SHARD}.json`, JSON.stringify(rows, null, 1));
    expect(rows.length).toBeGreaterThan(0);
  }, 7_200_000);
});
