// The strength sweep, one shard per run. See ../strengthSweep.ts.
// tools/harness/sharded.ts runs this file once per shard, in parallel, each with its own
// HARNESS_SHARD.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runStrengthShard, STRENGTH_SHARDS } from "../strengthSweep";
import { harnessShard } from "./harnessEnv";

const SHARD = harnessShard(STRENGTH_SHARDS);

describe("strength sweep", () => {
  it(`measures shard ${SHARD}`, () => {
    const rows = runStrengthShard(SHARD, STRENGTH_SHARDS);
    mkdirSync("tmp/strength", { recursive: true });
    writeFileSync(`tmp/strength/shard${SHARD}.json`, JSON.stringify(rows, null, 1));
    expect(rows.length).toBeGreaterThan(0);
  }, 7_200_000);
});
