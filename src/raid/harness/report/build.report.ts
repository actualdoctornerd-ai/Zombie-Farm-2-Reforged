// The best-builds sweep, one shard per run. See ../bestBuilds.ts.
// tools/harness/sharded.ts runs this file once per shard, in parallel, each with its own
// HARNESS_SHARD.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUILD_SHARDS, runBuildShard } from "../bestBuilds";
import { harnessShard } from "./harnessEnv";

const SHARD = harnessShard(BUILD_SHARDS);

describe("best builds", () => {
  it(`measures shard ${SHARD}`, () => {
    const rows = runBuildShard(SHARD, BUILD_SHARDS);
    mkdirSync("tmp/builds", { recursive: true });
    writeFileSync(`tmp/builds/shard${SHARD}.json`, JSON.stringify(rows));
    expect(rows.length).toBeGreaterThan(0);
  }, 7_200_000);
});
