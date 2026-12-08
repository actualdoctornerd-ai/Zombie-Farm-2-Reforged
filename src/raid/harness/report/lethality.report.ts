// The lethality calibration, one shard per run. See ../lethality.ts.
// tools/harness/sharded.ts runs this file once per shard, in parallel, each with its own
// HARNESS_SHARD.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LETHALITY_SHARDS, runLethalityShard } from "../lethality";
import { harnessShard } from "./harnessEnv";

const SHARD = harnessShard(LETHALITY_SHARDS);

describe("lethality calibration", () => {
  it(`sweeps shard ${SHARD}`, () => {
    const rows = runLethalityShard(SHARD, LETHALITY_SHARDS);
    mkdirSync("tmp/lethality", { recursive: true });
    writeFileSync(`tmp/lethality/shard${SHARD}.json`, JSON.stringify(rows));
    expect(rows.length).toBeGreaterThanOrEqual(0);
  }, 7_200_000);
});
