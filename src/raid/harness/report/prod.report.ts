// The prod grid, one shard per run. See ../prodGrid.ts.
// tools/harness/sharded.ts runs this file once per shard, in parallel, each with its own
// HARNESS_SHARD.
import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadProdPools, runProdShard, PROD_SHARDS } from "../prodGrid";
import { harnessShard, reportEnv } from "./harnessEnv";

const SHARD = harnessShard(PROD_SHARDS);

describe("prod grid", () => {
  it(`measures shard ${SHARD}`, async () => {
    await loadProdPools();
    const rows = runProdShard(SHARD, PROD_SHARDS);
    const dir = reportEnv("PRODGRID_DIR") ?? "tmp/prodgrid";
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/shard${SHARD}.json`, JSON.stringify(rows, null, 1));
    expect(rows.length).toBeGreaterThan(0);
  }, 14_400_000);
});
