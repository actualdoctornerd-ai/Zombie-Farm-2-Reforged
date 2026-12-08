// The monotonicity check, one shard per run. See ../monotonicity.ts.
// tools/harness/sharded.ts runs this file once per shard, in parallel, each with its own
// HARNESS_SHARD.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MONOTONIC_SHARDS, runMonotonicShard } from "../monotonicity";
import { harnessShard } from "./harnessEnv";

const SHARD = harnessShard(MONOTONIC_SHARDS);

describe("monotonicity", () => {
  it(`checks shard ${SHARD}`, () => {
    const rows = runMonotonicShard(SHARD, MONOTONIC_SHARDS);
    mkdirSync("tmp/monotonic", { recursive: true });
    writeFileSync(`tmp/monotonic/shard${SHARD}.json`, JSON.stringify(rows));
    expect(rows.length).toBeGreaterThan(0);
  }, 7_200_000);
});
