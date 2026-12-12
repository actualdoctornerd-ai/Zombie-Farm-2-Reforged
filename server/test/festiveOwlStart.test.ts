// Launch-day regression (2026-12-11): Festive Foul Owl carried `availableInGame: false`, so the
// Worker answered every attempt to fight him with `boss_unavailable`. He must be fightable —
// and still never buyable, since he comes only from Holly and the Christmas quests.
import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { activate, start } from "../src/v3/epicBoss";
import { RAID_RULESET_VERSION } from "../../src/raid/replay";
import { FESTIVE_FOUL_OWL, epicBossAvailableInGame, epicBossHp } from "../../src/epicBoss/catalog";

class Statement {
  constructor(readonly sql: string, private readonly rows: Record<string, unknown>) {}
  bind() { return this; }
  async first<T>() {
    const table = Object.keys(this.rows).find((n) => !n.startsWith("__") && this.sql.includes(n));
    return (table ? this.rows[table] : null) as T;
  }
  async all<T>() {
    return { results: (this.sql.includes("roster_v3") ? this.rows.__roster : []) as T[] };
  }
  async run() { return { meta: { changes: 1 } }; }
}
const fakeDb = (rows: Record<string, unknown>) => {
  const batched: Statement[][] = [];
  return {
    batched,
    db: {
      prepare: (sql: string) => new Statement(sql, rows),
      batch: async (st: Statement[]) => { batched.push(st); return st.map(() => ({ meta: { changes: 1 } })); },
    } as unknown as D1Database,
  };
};

const NOW = 10_000;
const owlRun = {
  account_id: "acct", run_id: "run", boss_id: FESTIVE_FOUL_OWL.id, activated_at: 0,
  expires_at: NOW + 86_400_000, level: 1, max_hp: epicBossHp(FESTIVE_FOUL_OWL, 1),
  current_hp: epicBossHp(FESTIVE_FOUL_OWL, 1), encounter_started_at: 0, retry_ready_at: 0,
  token_count: 2, completed_at: 0, attack_order_json: "[]", started_crop: "hollyberry",
};

describe("Festive Foul Owl on the Worker", () => {
  it("is a boss the game can fight", () => {
    expect(epicBossAvailableInGame(FESTIVE_FOUL_OWL.id)).toBe(true);
  });

  it("starts a fight with a Boss Token", async () => {
    const { db, batched } = fakeDb({
      epic_boss_runs_v3: owlRun,
      raid_sessions_v3: null,
      epic_boss_sessions_v3: null,
      balances: { gold: 0, brains: 0, xp: 20_500 },
      gameplay_documents_v3: { current_json: JSON.stringify({ inventory: {}, storage: { received: {}, stored: {} }, ownedPets: [], zombieMax: 16 }) },
      object_documents_v3: { current_json: "[]" },
      __roster: [{ unit_id: "z1", zombie_key: "ZombieActorRegular3Tier5", mutation: 0, invasions: 0 }],
    });
    const res = await start(db, "acct", ["z1"], "token", NOW, RAID_RULESET_VERSION, false);
    expect(res.body.error).toBeUndefined();
    expect(res.status).toBe(200);
    expect(batched.flat().some((s) => s.sql.includes("INSERT INTO epic_boss_sessions_v3"))).toBe(true);
  });

  it("still cannot be bought from the Epic Boss shop", async () => {
    const { db, batched } = fakeDb({
      balances: { gold: 0, brains: 10_000, xp: 218_000 },
      epic_boss_runs_v3: null,
      quest_documents_v3: { version: 1, current_json: JSON.stringify({ completed: [], progress: [] }) },
    });
    const res = await activate(db, "acct", "run-new", FESTIVE_FOUL_OWL.id, NOW);
    expect(res).toMatchObject({ status: 404, body: { error: "boss_unavailable" } });
    expect(batched).toHaveLength(0);
  });
});
