// The Christmas 2026 event on the server: Holly counting, the quests, Festive Foul Owl's
// arrival, the leaderboard and its New Year prizes (src/christmasEvent.ts).
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { epicRunEndsAt, hollyPrizes, wantsGiftCount } from "../../src/christmasEvent";
import { CHRISTMAS_ENDS_AT } from "../../src/decorThemes";
import { FESTIVE_FOUL_OWL } from "../../src/epicBoss/catalog";
import type { GameplayCommand } from "../../src/net/protocol";
import { applyCommandBatch, freshGameplayState, type MutableGameplayState } from "../src/v3/engine";
import { parseReceivedZombie } from "../../src/zombie/receivedReward";
import { hollyBoard, payHollyPrizes, snapshotHolly } from "../src/hollyBoard";

const NOW = Date.UTC(2026, 11, 15, 12);
const HOUR = 3_600_000;

beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });

function farm(over: Partial<MutableGameplayState> = {}): MutableGameplayState {
  const state = freshGameplayState();
  state.balance = { gold: 500_000, brains: 5, xp: 20_500 }; // level 25
  return Object.assign(state, over);
}
const decor = (n: number) => ({
  version: 0,
  objects: Array.from({ length: n }, (_, i) => ({
    instanceId: `d${i}`, catalogKey: "snowZombie", status: "placed" as const,
  })),
}) as unknown as MutableGameplayState["objects"];

/** Harvest `count` ripe Holly plots in one batch. `random` 0.5 never lures anybody. */
function reap(state: MutableGameplayState, count = 1, opts: { gifts?: number; random?: number; now?: number } = {}) {
  const now = opts.now ?? NOW;
  for (let i = 0; i < count; i++) {
    state.farm.plots[`${(i % 7) * 4}:${Math.floor(i / 7) * 4}`] = {
      state: "planted", cropKey: "hollyberry", plantedAt: now - 2 * HOUR, growMs: HOUR, sell: 160, xp: 3,
    } as never;
  }
  const commands = Object.keys(state.farm.plots).slice(0, count).map((key, i) => {
    const [oc, or] = key.split(":").map(Number);
    return { sequence: i + 1, command: { type: "farm.harvest", oc, or } as GameplayCommand };
  });
  return applyCommandBatch(state, commands, {
    now, accountId: "acct", random: () => opts.random ?? 0.5, giftsSent: opts.gifts,
  });
}
const progress = (state: MutableGameplayState, id: string) =>
  state.quests.progress.find((p) => p.questId === id)?.counts;

describe("counting Holly", () => {
  it("counts each harvest, and nothing once the event is over", () => {
    const { state } = reap(farm(), 5);
    expect(state.hollyHarvested).toBe(5);
    vi.setSystemTime(CHRISTMAS_ENDS_AT + 1);
    expect(reap(state, 3, { now: CHRISTMAS_ENDS_AT + 1 }).state.hollyHarvested).toBe(5);
  });

  it("drives Holly Jolly Christmas from the running total, one rung at a time", () => {
    let { state } = reap(farm({ hollyHarvested: 40 }), 5);
    expect(progress(state, "20113")).toEqual([45]);
    expect(progress(state, "20114")).toBeUndefined();
    const brains = state.balance.brains;
    ({ state } = reap(state, 10));
    expect(state.quests.completed).toContain("20113");
    expect(state.balance.brains).toBe(brains + 2);
    expect(progress(state, "20114")).toEqual([55]); // carried on, not from zero
  });

  it("pays the second Zanta at 2,500", () => {
    const { state, createdZombieIds } = reap(farm({
      hollyHarvested: 2499, quests: { version: 0, completed: ["20112", "20113", "20114", "20115", "20116"], progress: [] },
    }));
    expect(state.quests.completed).toContain("20117");
    expect(state.roster.map((u) => u.key)).toEqual(["ZombieActorLarge3Tier5"]);
    expect(createdZombieIds).toEqual([state.roster[0].id]);
  });
});

describe("Holiday Cheer", () => {
  it("needs fifty Holly and five gifts, and pays one Zanta", () => {
    let { state } = reap(farm({ farmSize: 70 }), 49, { gifts: 5 });
    expect(state.quests.completed).not.toContain("20112");
    ({ state } = reap(state, 1, { gifts: 4 }));
    expect(state.quests.completed).not.toContain("20112");
    ({ state } = reap(state, 1, { gifts: 5 }));
    expect(state.quests.completed).toContain("20112");
    expect(state.roster.map((u) => u.key)).toEqual(["ZombieActorLarge3Tier5"]);
    ({ state } = reap(state, 1, { gifts: 9 }));
    expect(state.roster).toHaveLength(1);
  });

  it("asks the database for gifts only while it is under way", () => {
    const at = (counts: number[], completed: string[] = []) =>
      wantsGiftCount({ completed, progress: [{ questId: "20112", counts }] });
    expect(wantsGiftCount({ completed: [], progress: [] })).toBe(false);
    expect(at([3, 0])).toBe(true);
    // No Holly harvested yet: the gifts still count (launch day left these players at 0/5).
    expect(at([0, 0])).toBe(true);
    expect(at([0, 3])).toBe(true);
    expect(at([50, 5])).toBe(false);
    expect(at([50, 5], ["20112"])).toBe(false);
    vi.setSystemTime(CHRISTMAS_ENDS_AT + 1);
    expect(at([3, 0])).toBe(false);
  });
});

describe("Festive Foul Owl", () => {
  it("arrives when Tis the Season is finished, with three pieces of decor up", () => {
    const short = reap(farm({ objects: decor(2) }), 25);
    expect(short.state.epicBoss ?? null).toBeNull();
    const { state } = reap(farm({ objects: decor(3) }), 25);
    expect(state.quests.completed).toContain("20110");
    expect(state.epicBoss).toMatchObject({ bossId: "festive-foul-owl", level: 1, startedCrop: "hollyberry" });
    expect(state.epicBoss!.expiresAt).toBe(NOW + 14 * 86_400_000);
    expect(state.festiveOwlOwed).toBeUndefined();
  });

  it("waits for another Epic Boss to leave first", () => {
    const busy = { ...reap(farm(), 1, { random: 0 }).state.epicBoss!, bossId: "dr-groundhog", expiresAt: NOW + HOUR };
    let { state } = reap(farm({ objects: decor(3), epicBoss: busy }), 25);
    expect(state.epicBoss!.bossId).toBe("dr-groundhog");
    expect(state.festiveOwlOwed).toBe(true);
    ({ state } = reap(state, 1, { now: NOW + 2 * HOUR }));
    expect(state.epicBoss!.bossId).toBe("festive-foul-owl");
  });

  it("is lured by Holly from level 20, only at Christmas, and gone by New Year", () => {
    expect(reap(farm(), 1, { random: 0 }).state.epicBoss?.bossId).toBe("festive-foul-owl");
    const low = farm();
    low.balance.xp = 500;
    expect(reap(low, 1, { random: 0 }).state.epicBoss ?? null).toBeNull();
    expect(epicRunEndsAt(FESTIVE_FOUL_OWL.id, CHRISTMAS_ENDS_AT - HOUR, FESTIVE_FOUL_OWL.durationMs)).toBe(CHRISTMAS_ENDS_AT);
    vi.setSystemTime(CHRISTMAS_ENDS_AT + 1);
    expect(reap(farm(), 1, { random: 0 }).state.epicBoss ?? null).toBeNull();
  });

  it("has twelve rungs, each tougher than the last", () => {
    expect(FESTIVE_FOUL_OWL.maxLevel).toBe(12);
    expect(FESTIVE_FOUL_OWL.multipliers).toHaveLength(12);
    expect([...FESTIVE_FOUL_OWL.multipliers].sort((a, b) => a - b)).toEqual(FESTIVE_FOUL_OWL.multipliers);
  });
});

describe("the Holly leaderboard", () => {
  function openDb(): { db: D1Database; raw: DatabaseSync } {
    const raw = new DatabaseSync(":memory:");
    raw.exec(readFileSync(fileURLToPath(new URL("../schema.sql", import.meta.url)), "utf8"));
    const statement = (sql: string, params: unknown[] = []) => ({
      sql, params,
      bind: (...bound: unknown[]) => statement(sql, bound),
      first: async () => raw.prepare(sql).get(...(params as never[])) ?? null,
      all: async () => ({ results: raw.prepare(sql).all(...(params as never[])) }),
      run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...(params as never[])).changes) } }),
    });
    const db = {
      prepare: (sql: string) => statement(sql),
      batch: async (list: ReturnType<typeof statement>[]) => {
        raw.exec("BEGIN");
        try {
          const results = list.map((s) => ({ meta: { changes: Number(raw.prepare(s.sql).run(...(s.params as never[])).changes) } }));
          raw.exec("COMMIT");
          return results;
        } catch (error) { raw.exec("ROLLBACK"); throw error; }
      },
    } as unknown as D1Database;
    return { db, raw };
  }
  const seed = (raw: DatabaseSync, counts: number[]) => {
    raw.exec("PRAGMA foreign_keys=OFF");
    const columns = raw.prepare("PRAGMA table_info(accounts)").all() as { name: string; notnull: number; dflt_value: unknown }[];
    counts.forEach((holly, i) => {
      const row: Record<string, unknown> = { id: `a${i}`, username: `Farmer ${i}` };
      for (const c of columns) if (c.notnull && c.dflt_value === null && !(c.name in row)) row[c.name] = `${c.name}${i}`;
      const names = Object.keys(row);
      raw.prepare(`INSERT INTO accounts(${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`)
        .run(...(Object.values(row) as never[]));
      raw.prepare("INSERT INTO gameplay_documents_v3(account_id,current_json,updated_at) VALUES (?,?,0)")
        .run(`a${i}`, JSON.stringify(holly ? { hollyHarvested: holly } : {}));
      raw.prepare("INSERT INTO account_runtime_v3(account_id,updated_at) VALUES (?,0)").run(`a${i}`);
      raw.prepare("INSERT INTO object_documents_v3(account_id,current_json,updated_at) VALUES (?,?,0)")
        .run(`a${i}`, JSON.stringify([{ instanceId: "m", catalogKey: "mausoleum3", status: "placed" }]));
    });
  };

  it("ranks the top 1,000 and tells the caller their own place", async () => {
    const { db, raw } = openDb();
    seed(raw, [0, ...Array.from({ length: 1001 }, (_, i) => (i + 1) * 10)]); // 1,001 growers
    const board = await hollyBoard(db, "a1", NOW);
    expect(board.entries).toHaveLength(1000);
    expect(board.entries[0]).toEqual({ rank: 1, name: "Farmer 1001", holly: 10010 });
    expect(board.me).toEqual({ rank: 1001, holly: 10 });
    expect((await hollyBoard(db, "a0", NOW)).me).toBeNull(); // grew none, so unranked
    expect((await hollyBoard(db, "a1001", NOW)).entries[0].self).toBe(true);
  });

  it("gives each place what the owner asked for (tiers widened 10x, then doubled)", () => {
    const [rudolph, blitzen, prancer, frost] = ["ZombieActorRegularRudolph", "ZombieActorRegularBlitzen",
      "ZombieActorRegularPrancer", "ZombieActorLargeJackFrost"];
    expect(hollyPrizes(1)).toEqual([rudolph, blitzen, prancer, frost]);
    expect(hollyPrizes(20)).toEqual([rudolph, blitzen, prancer, frost]);
    expect(hollyPrizes(21)).toEqual([rudolph, blitzen, prancer]);
    expect(hollyPrizes(60)).toEqual([rudolph, blitzen, prancer]);
    expect(hollyPrizes(61)).toEqual([rudolph, blitzen]);
    expect(hollyPrizes(200)).toEqual([rudolph, blitzen]);
    expect(hollyPrizes(201)).toEqual([rudolph]);
    expect(hollyPrizes(1000)).toEqual([rudolph]);
    expect(hollyPrizes(1001)).toEqual([]);
  });

  it("pays each winner once, best first, a bounded number per run, and only after the event", async () => {
    const { db, raw } = openDb();
    seed(raw, [1, ...Array.from({ length: 1001 }, (_, i) => 2000 - i)]); // 1,002 growers, a0 last
    expect(await payHollyPrizes(db, CHRISTMAS_ENDS_AT - 1)).toBeNull();
    const ids = (from: number, n: number) => Array.from({ length: n }, (_, i) => `a${from + i}`);
    const runs: string[][] = [];
    for (let hour = 0; hour < 6; hour++) {
      runs.push((await payHollyPrizes(db, CHRISTMAS_ENDS_AT + 60_000 + hour * 3_600_000))?.map((w) => w.accountId) ?? []);
    }
    expect(runs.map((r) => r.length)).toEqual([200, 200, 200, 200, 200, 0]);
    expect(runs.flat()).toEqual(ids(1, 1000));
    const won = raw.prepare("SELECT account_id, stored FROM roster_v3").all() as { account_id: string; stored: number }[];
    expect(won).toHaveLength(1000 + 200 + 60 + 20);
    expect(won.every((u) => u.stored === 1)).toBe(true);
    expect(won.some((u) => u.account_id === "a0" || u.account_id === "a1001")).toBe(false);
    expect(await payHollyPrizes(db, CHRISTMAS_ENDS_AT + 13 * 86_400_000)).toBeNull();
    expect(await payHollyPrizes(db, CHRISTMAS_ENDS_AT + 15 * 86_400_000)).toBeNull();
  });

  const crypt = (raw: DatabaseSync, id: string) => (raw.prepare(`SELECT zombie_key FROM roster_v3
    WHERE account_id = ? AND stored = 1 AND created_at > 0 ORDER BY rowid`).all(id) as { zombie_key: string }[]).map((u) => u.zombie_key);
  const core = (raw: DatabaseSync, id: string) => JSON.parse((raw.prepare(
    "SELECT current_json FROM gameplay_documents_v3 WHERE account_id = ?").get(id) as { current_json: string }).current_json);
  const waiting = (raw: DatabaseSync, id: string) =>
    Object.keys(core(raw, id).storage?.received ?? {}).flatMap((name) => parseReceivedZombie(name)?.key ?? []);
  const fill = (raw: DatabaseSync, id: string, n: number, lock: string | null = null) => {
    for (let i = 0; i < n; i++) raw.prepare(`INSERT INTO roster_v3(account_id,unit_id,zombie_key,stored,locked_by_raid,created_at)
      VALUES (?,?,'zombie',1,?,0)`).run(id, `${lock ?? "u"}${i}`, lock);
  };

  it("fills the Mausoleum's free slots and sends the overflow to Received", async () => {
    const { db, raw } = openDb();
    seed(raw, [90, 80, 70, 60, 50]); // the top 20 win four each
    const all = hollyPrizes(1);
    fill(raw, "a0", 13); // 13/15
    fill(raw, "a1", 15); // full
    raw.prepare("UPDATE gameplay_documents_v3 SET current_json = ? WHERE account_id = 'a1'").run(
      JSON.stringify({ hollyHarvested: 80, storage: { received: { "Snow Zombie": 2 }, stored: { Bench: 1 } } }));
    fill(raw, "a2", 18); // already over
    raw.prepare("UPDATE object_documents_v3 SET current_json = '[]' WHERE account_id = 'a3'").run(); // no Mausoleum
    fill(raw, "a4", 11);
    fill(raw, "a4", 2, "pot:p"); // two in a Zombie Pot take no slot
    expect(await payHollyPrizes(db, CHRISTMAS_ENDS_AT + 60_000)).toHaveLength(5);
    expect([crypt(raw, "a0"), waiting(raw, "a0")]).toEqual([all.slice(0, 2), all.slice(2)]);
    expect([crypt(raw, "a1"), waiting(raw, "a1")]).toEqual([[], all]);
    expect(core(raw, "a1")).toMatchObject({ hollyHarvested: 80, storage: { received: { "Snow Zombie": 2 }, stored: { Bench: 1 } } });
    expect([crypt(raw, "a2"), waiting(raw, "a2")]).toEqual([[], all]);
    expect([crypt(raw, "a3"), waiting(raw, "a3")]).toEqual([[], all]);
    expect([crypt(raw, "a4"), waiting(raw, "a4")]).toEqual([all, []]);
    expect(await payHollyPrizes(db, CHRISTMAS_ENDS_AT + 3_700_000)).toBeNull();
    expect(waiting(raw, "a1")).toHaveLength(4);
  });

  it("counts the Endless Mausoleum slots", async () => {
    const { db, raw } = openDb();
    seed(raw, [90]);
    fill(raw, "a0", 15);
    raw.prepare("UPDATE gameplay_documents_v3 SET current_json = ? WHERE account_id = 'a0'")
      .run(JSON.stringify({ hollyHarvested: 90, endlessBestTier: 5 }));
    await payHollyPrizes(db, CHRISTMAS_ENDS_AT + 60_000);
    expect([crypt(raw, "a0").length, waiting(raw, "a0").length]).toEqual([4, 0]);
  });

  it("leaves a player who is mid-save, or whose farm just changed, for the next run", async () => {
    const { db, raw } = openDb();
    seed(raw, [90, 80]);
    const at = CHRISTMAS_ENDS_AT + 60_000;
    raw.prepare("UPDATE account_runtime_v3 SET active_batch_id = 'op', active_batch_expires_at = ? WHERE account_id = 'a0'").run(at + 5_000);
    // a1's farm moves on between the room count and the payout.
    const batch = db.batch.bind(db);
    let moved = false;
    (db as { batch: unknown }).batch = (list: never[]) => {
      if (!moved) raw.exec("UPDATE account_runtime_v3 SET account_version = account_version + 1 WHERE account_id = 'a1'");
      moved = true;
      return batch(list);
    };
    expect(await payHollyPrizes(db, at)).toBeNull();
    expect(raw.prepare("SELECT (SELECT COUNT(*) FROM roster_v3) + (SELECT COUNT(*) FROM audit_events_v3) AS n").get()).toEqual({ n: 0 });
    expect((await payHollyPrizes(db, at + HOUR))?.map((w) => w.accountId)).toEqual(["a0", "a1"]);
    expect(crypt(raw, "a0")).toHaveLength(4);
    expect(raw.prepare("SELECT account_version AS v FROM account_runtime_v3 WHERE account_id = 'a0'").get()).toEqual({ v: 1 });
  });

  it("snapshots each recently active grower's Holly and Insta-Grow once an hour, until the event ends", async () => {
    const { db, raw } = openDb();
    seed(raw, [0, 40, 25, 7]);
    const at = CHRISTMAS_ENDS_AT - 5 * 3_600_000 + 47 * 60_000; // an hourly cron tick
    const touch = (id: string, json: object, when: number) =>
      raw.prepare("UPDATE gameplay_documents_v3 SET current_json = ?, updated_at = ? WHERE account_id = ?")
        .run(JSON.stringify(json), when, id);
    touch("a1", { hollyHarvested: 40, inventory: { insta_grow: 12 } }, at - 10 * 60_000);
    touch("a2", { hollyHarvested: 25 }, at - 30 * 60_000);
    touch("a0", { inventory: { insta_grow: 5 } }, at - 60_000); // active, but grew no Holly
    // a3 last wrote long ago: its total cannot have moved, so it gets no row.
    expect(await snapshotHolly(db, at)).toBe(2);
    expect(await snapshotHolly(db, at + 60_000)).toBe(0); // same hour again: no-op
    const rows = () => (raw.prepare("SELECT id, account_id, kind, detail_json FROM audit_events_v3 ORDER BY id").all() as
      { id: string; account_id: string; kind: string; detail_json: string }[]);
    const hour = new Date(Math.floor(at / 3_600_000) * 3_600_000).toISOString().slice(0, 13);
    expect(rows()).toEqual([
      { id: `holly2026:snap:${hour}:a1`, account_id: "a1", kind: "holly_snapshot", detail_json: JSON.stringify({ holly: 40, ig: 12 }) },
      { id: `holly2026:snap:${hour}:a2`, account_id: "a2", kind: "holly_snapshot", detail_json: JSON.stringify({ holly: 25, ig: 0 }) },
    ]);
    touch("a1", { hollyHarvested: 90, inventory: { insta_grow: 2 } }, at + 3_600_000 - 5 * 60_000);
    expect(await snapshotHolly(db, at + 3_600_000)).toBe(1); // next hour: only a1 moved
    expect(rows()).toHaveLength(3);
    touch("a1", { hollyHarvested: 95 }, CHRISTMAS_ENDS_AT + 30 * 60_000);
    expect(await snapshotHolly(db, CHRISTMAS_ENDS_AT + 47 * 60_000)).toBe(1); // the final hour still counts
    expect(await snapshotHolly(db, CHRISTMAS_ENDS_AT + 3_600_000 + 47 * 60_000)).toBeNull();
  });

  it("stays paid when the winner's account (and its audit rows) goes away", async () => {
    const { db, raw } = openDb();
    seed(raw, Array.from({ length: 12 }, (_, i) => 200 - i));
    expect(await payHollyPrizes(db, CHRISTMAS_ENDS_AT + 60_000)).toHaveLength(12);
    const before = (raw.prepare("SELECT COUNT(*) AS n FROM roster_v3").get() as { n: number }).n;
    // What deleting #1 does to the payout markers: audit rows cascade with the account. The
    // others keep their own rows, so nobody is paid twice.
    raw.prepare("DELETE FROM audit_events_v3 WHERE account_id = 'a0'").run();
    raw.prepare("DELETE FROM roster_v3 WHERE account_id = 'a0'").run();
    raw.prepare("DELETE FROM gameplay_documents_v3 WHERE account_id = 'a0'").run();
    expect(await payHollyPrizes(db, CHRISTMAS_ENDS_AT + 3_700_000)).toBeNull();
    expect((raw.prepare("SELECT COUNT(*) AS n FROM roster_v3").get() as { n: number }).n).toBe(before - 4);
  });
});
