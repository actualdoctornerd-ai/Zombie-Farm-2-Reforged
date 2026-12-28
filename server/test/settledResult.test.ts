// The shed copy in result_json filled the production database to D1's 10 GB limit on
// 2026-12-28. Nothing about it looked wrong in play, so what is stored is pinned here.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { replaySettledResult, storedResultJson } from "../src/v3/settledResult";

const root = fileURLToPath(new URL("..", import.meta.url));
const dbWith = (current: string | null) => ({
  prepare: () => ({ bind: () => ({ first: async () => (current === null ? null : { current_json: current }) }) }),
}) as unknown as D1Database;

describe("a settled fight's stored result", () => {
  it("keeps everything but the shed", () => {
    const result = { gold: 5, storage: { received: { a: 1 }, stored: {} }, outcome: { win: true } };
    expect(JSON.parse(storedResultJson(result))).toEqual({ gold: 5, outcome: { win: true } });
    expect(result.storage).toBeDefined();
  });

  it("answers a repeated finish with the account's current shed", async () => {
    const shed = { received: {}, stored: { fence: 2 } };
    const replay = await replaySettledResult(
      dbWith(JSON.stringify({ storage: shed })), "acct", '{"gold":5,"storage":{"received":{"old":1}}}', 77);
    expect(replay).toEqual({ status: 200, body: { gold: 5, storage: shed, serverTime: 77 } });
  });

  it("still answers when the save cannot be read", async () => {
    const replay = await replaySettledResult(dbWith(null), "acct", '{"gold":5}', 77);
    expect(replay).toEqual({ status: 200, body: { gold: 5, serverTime: 77 } });
  });

  it.each(["raid.ts", "epicBoss.ts"])("%s never stores a raw response", (file) => {
    const source = readFileSync(`${root}src/v3/${file}`, "utf8");
    expect(source).toMatch(/storedResultJson\(result\)/);
    expect(source).not.toMatch(/JSON\.stringify\(result\)/);
  });
});
