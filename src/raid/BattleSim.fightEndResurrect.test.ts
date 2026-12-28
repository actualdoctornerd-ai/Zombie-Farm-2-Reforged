// Ruleset 98 (owner, 2026-12-26): when a fight ends, every living zombie with a Resurrect
// still banked spends it on whoever is down, even if the fight was over before it deployed.
import { describe, expect, it } from "vitest";
import { BattleSim, type SimUnit } from "./BattleSim";
import type { CombatUnit } from "./types";

function unit(over: Partial<CombatUnit> & Pick<CombatUnit, "id">): CombatUnit {
  return {
    sourceKey: "ZombieActorRegularTier1", team: "player", name: over.id,
    str: 5, dex: 5, con: 30, focus: 100, hp: 3000, maxHp: 3000, attackCooldownMs: 1000,
    attacks: [{ name: "", frequency: 1, mult: 1 }],
    isBoss: false, alive: true, isGarden: false, isHeadless: false, abilities: [], ...over,
  };
}
const medic = (id: string, abilities = ["ressurect"]) =>
  unit({ id, sourceKey: "ZombieActorGardenTier3", group: "Garden", isGarden: true, abilities });

function fight(...players: CombatUnit[]) {
  const sim = new BattleSim(players, [unit({ id: "enemy", team: "enemy", sourceKey: "FarmStageActorFarmhand" })], null, true);
  const get = (id: string): SimUnit => sim.units.find((u) => u.id === id)!;
  const kill = (id: string) => sim.dealDamage(get(id), get(id).maxHp * 10, get(id).team === "enemy");
  /** The last enemy falls and the tick that notices it runs. */
  const win = () => { kill("enemy"); sim.step(50); expect(sim.finished).toBe(true); return sim.outcome(); };
  return { sim, get, kill, win };
}

describe("Resurrect when the fight ends (v98)", () => {
  it("a healer still queued at the back saves a zombie that fell", () => {
    const f = fight(unit({ id: "a" }), medic("h"));
    f.kill("a");
    f.sim.step(50);
    expect(f.get("a").alive).toBe(false); // still down while the fight is on
    const out = f.win();
    expect(out).toMatchObject({ win: true, losses: [] });
    expect(out.survivors).toContain("a");
    expect(out.feats?.resurrections).toHaveLength(1);
    expect(f.get("a").hp).toBe(f.get("a").maxHp);
  });

  it("saves a zombie that falls on the deciding tick itself", () => {
    const f = fight(unit({ id: "a" }), medic("h"));
    f.get("h").state = "advance";
    f.get("a").state = "advance";
    f.get("a").hp = 1;
    f.get("a").burnMs = 5000; // the burn lands after this tick's Resurrect poll
    expect(f.win().losses).toEqual([]);
    expect(f.get("h").resurrectUsed).toBe(true);
    expect(f.get("a").reviveFxSeq).toBe(1);
  });

  it("spends only what is banked, latest to fall first", () => {
    const f = fight(unit({ id: "a" }), unit({ id: "b" }), unit({ id: "c" }), medic("h", ["ressurectV2"]));
    for (const id of ["a", "b", "c"]) f.kill(id);
    expect(f.win().losses).toEqual(["a"]);
    // They do not march out stacked on one spot.
    expect(f.get("b").x).not.toBe(f.get("c").x);
  });

  it("does nothing for a spent or fallen healer, and a revived healer cannot pay it on", () => {
    const spent = fight(unit({ id: "a" }), medic("h"));
    spent.get("h").resurrectUsed = true;
    spent.kill("a");
    expect(spent.win().losses).toEqual(["a"]);

    const down = fight(unit({ id: "a" }), unit({ id: "b" }), medic("h"));
    down.kill("a");
    down.kill("h");
    expect(down.win().losses).toEqual(["a", "h"]);

    const chain = fight(unit({ id: "a" }), medic("h1"), medic("h2"));
    chain.kill("a");
    chain.kill("h2");
    expect(chain.win().losses).toEqual(["a"]); // h1 raises h2, which comes back spent
  });

  it("never wastes a revive on a zombie that gets up by itself", () => {
    const f = fight(unit({ id: "a" }), unit({ id: "bv", abilities: ["boundlessVitality"] }), medic("h"));
    f.kill("a");
    f.kill("bv");
    expect(f.win().losses).toEqual([]);
  });

  it("does not turn a wipe into anything else", () => {
    const f = fight(unit({ id: "a" }), medic("h"));
    f.kill("a");
    f.kill("h");
    f.sim.step(50);
    expect(f.sim.finished).toBe(true);
    expect(f.sim.outcome()).toMatchObject({ win: false, survivors: [] });
  });

  it("does not fire on a retreat, which leaves the fight unfinished", () => {
    const f = fight(unit({ id: "a" }), medic("h"));
    f.kill("a");
    f.sim.step(50);
    f.sim.prepareArmyExit();
    expect(f.sim.outcome().losses).toEqual(["a"]);
  });
});
