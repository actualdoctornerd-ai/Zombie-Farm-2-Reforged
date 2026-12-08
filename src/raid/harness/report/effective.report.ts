// The effective-strength sample, one shard per run. See ../effectiveStrength.ts.
// tools/harness/sharded.ts runs this file once per shard, in parallel, each with its own
// HARNESS_SHARD.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EFFECTIVE_SHARDS, runEffectiveShard } from "../effectiveStrength";
import { harnessShard } from "./harnessEnv";

const SHARD = harnessShard(EFFECTIVE_SHARDS);

describe("effective strength", () => {
  it(`flies shard ${SHARD}`, () => {
    const rows = runEffectiveShard(SHARD, EFFECTIVE_SHARDS);
    mkdirSync("tmp/effective", { recursive: true });
    writeFileSync(`tmp/effective/shard${SHARD}.json`, JSON.stringify(rows));
    expect(rows.length).toBeGreaterThan(0);
  }, 7_200_000);
});
