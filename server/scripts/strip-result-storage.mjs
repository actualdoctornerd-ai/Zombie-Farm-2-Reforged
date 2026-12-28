#!/usr/bin/env node
// Frees the space that filled the production database on 2026-12-28: every settled
// invasion and Epic Boss fight had stored a full copy of the player's shed in result_json
// (see src/v3/settledResult.ts). This removes ONLY that `storage` copy from OLD, FINISHED
// rows. No row is deleted, and the player's real shed (gameplay_documents_v3) is not touched.
//
// Works on a full database: it frees pages before it needs any. Safe to stop and re-run;
// rows already done are skipped. Newest rows first, because they are the largest.
//
// Dry run: node scripts/strip-result-storage.mjs            (prints the plan, one read)
// Apply:   node scripts/strip-result-storage.mjs --apply
// Options: --batch 200 (rows per statement)  --db <name> --env <env> (default: production)

import { spawnSync } from "node:child_process";

const arg = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
};
const APPLY = process.argv.includes("--apply");
const DB = arg("--db", "zombiefarm");
const ENV = arg("--env", "production");
const BATCH = Math.max(1, Math.trunc(Number(arg("--batch", "200"))) || 200);
const STATEMENTS_PER_CALL = 5;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

function run(sql) {
  const args = ["wrangler", "d1", "execute", DB, ...(ENV ? ["--env", ENV] : []), "--remote", "--json", "--command", `"${sql}"`];
  const out = spawnSync("npx", args, { encoding: "utf8", shell: true, maxBuffer: 1 << 26 });
  const text = (out.stdout ?? "").replace(/\x1b\[[0-9;]*m/g, "");
  const at = text.search(/^\[/m);
  if (out.status !== 0 || at < 0) throw new Error((text + (out.stderr ?? "")).slice(0, 600));
  return JSON.parse(text.slice(at));
}
/** The database is overloaded while it is full, so a refused call is retried, slower each time. */
async function retry(sql) {
  for (let attempt = 1; ; attempt++) {
    try { return run(sql); } catch (error) {
      if (attempt === 6) throw error;
      console.log(`  retry ${attempt}: ${/"text": "([^"]*D1[^"]*)"/.exec(error.message)?.[1] ?? error.message.slice(0, 160)}`);
      await wait(3000 * attempt);
    }
  }
}

// An hour leaves every plausible finish retry alone; a day for Epic Bosses, because a client
// on the old Worker reads `storage` off a repeated Epic Boss finish without checking for it.
const HOUR = 3_600_000;
const now = Date.now();
for (const { table, before } of [
  { table: "raid_sessions_v3", before: now - HOUR },
  { table: "epic_boss_sessions_v3", before: now - 24 * HOUR },
]) {
  const [{ results: [{ lo, hi }] }] = await retry(
    `SELECT (SELECT min(rowid) FROM ${table}) lo, (SELECT max(rowid) FROM ${table}) hi`);
  if (hi == null) { console.log(`${table}: empty`); continue; }
  console.log(`${table}: rowids ${lo}..${hi}, about ${Math.ceil((hi - lo + 1) / BATCH)} statements`);
  if (!APPLY) continue;
  let done = 0;
  for (let top = hi; top >= lo;) {
    const statements = [];
    for (let i = 0; i < STATEMENTS_PER_CALL && top >= lo; i++, top -= BATCH) {
      statements.push(`UPDATE ${table} SET result_json = json_remove(result_json, '$.storage') ` +
        `WHERE rowid BETWEEN ${top - BATCH + 1} AND ${top} AND finished_at IS NOT NULL AND finished_at < ${before} ` +
        `AND json_valid(result_json) AND json_type(result_json, '$.storage') IS NOT NULL`);
    }
    const results = await retry(statements.join("; "));
    done += results.reduce((sum, r) => sum + (r.meta?.changes ?? 0), 0);
    console.log(`${table}: down to rowid ${Math.max(lo, top + 1)}, ${done} rows stripped`);
  }
}
console.log(APPLY ? "done" : "dry run only; add --apply to do it");
