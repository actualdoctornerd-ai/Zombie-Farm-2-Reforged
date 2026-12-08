// The mechanic-price sweep, one shard per run. See ../mechanicPrice.ts.
// tools/harness/sharded.ts runs this file once per shard, in parallel, each with its own
// HARNESS_SHARD.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MECHANIC_SHARDS, runMechanicShard } from "../mechanicPrice";
import { harnessShard } from "./harnessEnv";

const SHARD = harnessShard(MECHANIC_SHARDS);

describe("mechanic price", () => {
  it(`measures shard ${SHARD}`, () => {
    const rows = runMechanicShard(SHARD, MECHANIC_SHARDS);
    mkdirSync("tmp/mechanics", { recursive: true });
    writeFileSync(`tmp/mechanics/shard${SHARD}.json`, JSON.stringify(rows));
    expect(rows.length).toBeGreaterThan(0);
  }, 7_200_000);
});
