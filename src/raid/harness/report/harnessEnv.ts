// What a report reads from its environment. The client package carries no node types on
// purpose (see node-fs.d.ts), so `process` is reached through globalThis.

const env: Record<string, string | undefined> =
  (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

/** A report's own setting (PRODGRID_DIR, SEARCH_OBJECTIVE, …). */
export function reportEnv(name: string): string | undefined {
  return env[name];
}

/** Which slice of a sharded report this run measures: tools/harness/sharded.ts runs the
 *  report file once per shard, each with its own HARNESS_SHARD. */
export function harnessShard(count: number): number {
  const shard = Number(env.HARNESS_SHARD);
  if (env.HARNESS_SHARD === undefined || env.HARNESS_SHARD === "" || !Number.isInteger(shard)
    || shard < 0 || shard >= count) {
    throw new Error(`HARNESS_SHARD must be 0..${count - 1}; run the report through its tools/harness config`);
  }
  return shard;
}
