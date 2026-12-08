// The build search, one shard per run. See ../search.ts.
// tools/harness/sharded.ts runs this file once per shard, in parallel, each with its own
// HARNESS_SHARD.
import { writeFileSync, mkdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runSearchShard, SEARCH_SHARDS } from "../search";
import { harnessShard, reportEnv } from "./harnessEnv";

const SHARD = harnessShard(SEARCH_SHARDS);

describe("build search", () => {
  it(`searches shard ${SHARD}`, () => {
    // WHICH QUESTION is picked by the environment, because the two are different runs
    // over the same machinery and neither is the default answer — see search.ts `better`.
    // "cheap" is the smallest army that still brings everybody home; "fast" is the one
    // that does it soonest. Unset means cheap, which is what the balance table reads.
    const objective = reportEnv("SEARCH_OBJECTIVE") === "fast" ? "fast" : "cheap";
    const dir = objective === "fast" ? "tmp/search-fast" : "tmp/search";
    const rows = runSearchShard(SHARD, SEARCH_SHARDS, objective);
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/shard${SHARD}.json`, JSON.stringify(rows));
    expect(rows.length).toBeGreaterThan(0);
  }, 7_200_000);
});
