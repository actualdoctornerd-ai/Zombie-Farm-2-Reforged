import { describe, expect, it } from "vitest";
import zombieRows from "../../public/assets/zombies.json";
import type { ZombieDef } from "../assets";
import { BattleSim } from "./BattleSim";
import type { CombatUnit } from "./types";
import { unitAbilityAt } from "../zombie/traits";
import { CHARGE_X, SLAY_RIDE_STUN_MS_PER_REINDEER, SLEIGH_FOCUS_MULT, STAMPEDE_HITS, STAMPEDE_MULT } from "./sim/constants";
import { herdMult } from "./sim/combat";
import {
  CHRISTMAS_ZOMBIE_KEYS, REINDEER_KEYS, REINDEER_ZOMBIE_KEY, RUDOLPH_ZOMBIE_KEY, ZANTA_KEYS, ZANTA_ZOMBIE_KEY,
} from "../zombie/christmasZombies";

// The Christmas zombies (owner, 2026-12-11): Slay Ride, Naughty List, Stampede and Herd.

function unit(over: Partial<CombatUnit> & Pick<CombatUnit, "id" | "sourceKey" | "team">): CombatUnit {
  return {
    name: over.id, str: 5, dex: 3, con: 30, focus: 100, hp: 3000, maxHp: 3000,
    attackCooldownMs: 1000, attacks: [{ name: "", frequency: 1, mult: 1 }],
    isBoss: false, alive: true, isGarden: false, isHeadless: false, abilities: [],
    ...over,
  };
}
const foe = (over: Partial<CombatUnit> = {}) => unit({
  id: "foe", sourceKey: "FarmStageActorFarmhand", team: "enemy", str: 0, hp: 1e6, maxHp: 1e6, con: 1e4, ...over,
});
const deer = (id: string, over: Partial<CombatUnit> = {}) =>
  unit({ id, sourceKey: REINDEER_ZOMBIE_KEY, team: "player", group: "Regular", ...over });
const zanta = (id = "zanta", over: Partial<CombatUnit> = {}) => unit({
  id, sourceKey: ZANTA_ZOMBIE_KEY, team: "player", group: "Large", dex: 1.3, abilities: ["slayRide"], ...over,
});
const at = (sim: BattleSim, id: string) => sim.players.find((p) => p.id === id)!;
const run = (sim: BattleSim, until: () => boolean, max = 4000) => {
  for (let i = 0; i < max && !until(); i++) {
    const b = sim.chargingBubble();
    if (b) sim.popBubble(b.id);
    if (!sim.step(50)) break;
  }
  return until();
};

const defs = zombieRows as ZombieDef[];
const def = (key: string) => defs.find((z) => z.key === key)!;
const ladder = (key: string, group: string) => [1, 2, 3, 4].map((t) => unitAbilityAt(key, group, t));

describe("Christmas zombies: catalog", () => {
  it("every one exists as a hidden special of the right class, with its kit", () => {
    for (const key of CHRISTMAS_ZOMBIE_KEYS) {
      expect(def(key), key).toMatchObject({ category: "special", className: "Special", marketHidden: true });
    }
    for (const key of REINDEER_KEYS) {
      expect(def(key).group, key).toBe("Regular");
      expect(ladder(key, "Regular")).toEqual(["buffAllStats", "chivalry", "stampede", "herd"]);
    }
    for (const key of ZANTA_KEYS) {
      expect(def(key).group, key).toBe("Large");
      expect(ladder(key, "Large")).toEqual(["powerBuff", "slayRide", "bash", "naughtyList"]);
    }
  });

  it("Zanta competes with the top prizes but does not top them, and Rudolph beats a Reindeer", () => {
    const mutated = (z: ZombieDef) => Math.sqrt(500 * (z.str + 9) * (z.dex + 2) * (z.con + 9));
    const top = mutated(def("ZombieActorVagabond"));
    for (const key of ZANTA_KEYS) {
      expect(mutated(def(key)) / top, key).toBeGreaterThan(0.85);
      expect(mutated(def(key)) / top, key).toBeLessThan(1);
    }
    expect(mutated(def(RUDOLPH_ZOMBIE_KEY))).toBeGreaterThan(mutated(def(REINDEER_ZOMBIE_KEY)));
    // Tankier than a normal Regular: more Life than its Damage, and more than the Vagabond.
    expect(def(REINDEER_ZOMBIE_KEY).con).toBeGreaterThan(def("ZombieActorVagabond").con);
  });
});

describe("Slay Ride", () => {
  it("deploys Zanta and four reindeer on one tick, the reindeer ahead of him", () => {
    const sim = new BattleSim([zanta(), ...[1, 2, 3, 4, 5].map((n) => deer(`d${n}`))], [foe()]);
    expect(sim.activate("slayRide")).toBe(true);
    expect(sim.activate("slayRide")).toBe(false); // once per fight
    expect(run(sim, () => at(sim, "zanta").state === "advance")).toBe(true);
    for (const id of ["d1", "d2", "d3", "d4"]) {
      const d = at(sim, id);
      expect(d.state, id).toBe("advance");
      expect(d.sleighing, id).toBe(true);
      expect(d.formOrder, id).toBeLessThan(at(sim, "zanta").formOrder);
      expect(d.x, id).toBeGreaterThan(CHARGE_X + 20); // lined up in front of the sleigh
    }
    // Four, not five: the fifth waits its ordinary turn.
    expect(["waiting", "charging"]).toContain(at(sim, "d5").state);
    expect(run(sim, () => sim.players.slice(0, 5).every((p) => !p.sleighing))).toBe(true);
  });

  it("Zanta's focus bar takes twice as long with a sleigh harnessed, and the usual time without", () => {
    const ticksToOut = (sleigh: boolean) => {
      const sim = new BattleSim([zanta(), deer("d1")], [foe()]);
      if (sleigh) expect(sim.activate("slayRide")).toBe(true);
      let t = 0;
      while (at(sim, "zanta").state !== "advance" && t < 4000) {
        const b = sim.chargingBubble();
        if (b) sim.popBubble(b.id);
        sim.step(50);
        t++;
      }
      return { t, chargeMs: sim.focusChargeMs };
    };
    const plain = ticksToOut(false), sleigh = ticksToOut(true);
    expect(sleigh.chargeMs).toBe(plain.chargeMs);
    expect((sleigh.t - plain.t) * 50).toBeGreaterThanOrEqual(SLEIGH_FOCUS_MULT * plain.chargeMs - plain.chargeMs - 100);
    expect((sleigh.t - plain.t) * 50).toBeLessThanOrEqual(SLEIGH_FOCUS_MULT * plain.chargeMs - plain.chargeMs + 100);
  });

  it("the harnessed reindeer wait for Zanta, however far back he is", () => {
    const sim = new BattleSim([deer("d1"), deer("d2"), unit({ id: "plain", sourceKey: "ZombieActorRegularTier1", team: "player" }), zanta()], [foe()]);
    sim.step(50); // d1 is already stepping out when the sleigh is called
    expect(at(sim, "d1").state).toBe("charging");
    sim.activate("slayRide");
    expect(run(sim, () => at(sim, "plain").state === "advance")).toBe(true);
    expect(at(sim, "d1").state).toBe("waiting");
    expect(run(sim, () => at(sim, "d1").state === "advance")).toBe(true);
    expect(at(sim, "zanta").state).toBe("advance");
  });

  it("offers no button without a reindeer to pull, or once he is out", () => {
    const alone = new BattleSim([zanta()], [foe()]);
    expect(alone.activatedStatus()[0]).toMatchObject({ key: "slayRide", ready: 0, present: false });
    const out = new BattleSim([zanta(), deer("d1")], [foe()]);
    run(out, () => at(out, "zanta").state === "advance");
    expect(out.activate("slayRide")).toBe(false);
  });

  it("two Zantas each take a team of their own", () => {
    const sim = new BattleSim([zanta("z1"), zanta("z2"), ...[1, 2, 3, 4, 5, 6].map((n) => deer(`d${n}`))], [foe()]);
    expect(sim.activate("slayRide")).toBe(true);
    expect(sim.activate("slayRide")).toBe(true);
    const led = (id: string) => sim.players.filter((p) => p.sleighLeadId === id).length;
    expect([led("z1"), led("z2")]).toEqual([4, 2]);
    expect(run(sim, () => at(sim, "z2").state === "advance")).toBe(true);
    expect(sim.players.every((p) => !p.sleighLeadId)).toBe(true);
  });

  it("the sleigh blows up on what it crashes into, a second of stun per reindeer, once per ride", () => {
    const ride = (reindeer: number, sled = true) => {
      const sim = new BattleSim([zanta(), ...Array.from({ length: reindeer }, (_, n) => deer(`d${n}`))], [foe()]);
      if (sled) sim.activate("slayRide");
      const stuns: number[] = [];
      let prev = 0, topSpeed = 0;
      for (let i = 0; i < 1200; i++) {
        const b = sim.chargingBubble();
        if (b) sim.popBubble(b.id);
        const x = at(sim, "zanta").x;
        sim.step(50);
        if (at(sim, "zanta").sleighing) topSpeed = Math.max(topSpeed, (at(sim, "zanta").x - x) / 0.05);
        const now = sim.enemies[0].stunMs;
        if (now > prev) stuns.push(now); // a stun landed (or was topped up)
        prev = now;
      }
      const blasts = sim.units.reduce((n, p) => n + p.explodeFxSeq, 0);
      return { stuns, blasts, topSpeed, dead: sim.players.filter((p) => !p.alive).length };
    };
    const four = ride(4), two = ride(2);
    expect(four.stuns).toHaveLength(1);
    expect(four.stuns[0]).toBeGreaterThan(4 * SLAY_RIDE_STUN_MS_PER_REINDEER - 100);
    expect(two.stuns[0]).toBeGreaterThan(2 * SLAY_RIDE_STUN_MS_PER_REINDEER - 100);
    expect(two.stuns[0]).toBeLessThanOrEqual(2 * SLAY_RIDE_STUN_MS_PER_REINDEER);
    expect([four.blasts, four.dead]).toEqual([1, 0]); // one fireball, and nobody goes up with it
    expect(four.topSpeed).toBeGreaterThan(two.topSpeed); // a bigger team pulls faster
    expect(ride(4, false)).toMatchObject({ stuns: [], blasts: 0 }); // walking in does nothing
  });

  it("the blast is every rider's Explode at once: 10x each one's hit, Naughty List too, bosses included", () => {
    const sim = new BattleSim([zanta("zanta", { abilities: ["slayRide", "naughtyList"] }), deer("d1", { str: 20 }), deer("d2")], [foe({ isBoss: true })]);
    sim.activate("slayRide");
    const before = sim.enemies.map((e) => e.hp);
    expect(run(sim, () => sim.enemies[0].stunMs > 0)).toBe(true);
    const lost = sim.enemies.map((e, i) => before[i] - e.hp);
    const blast = 10 * (at(sim, "d1").damage + at(sim, "d2").damage + at(sim, "zanta").damage * 1.25);
    for (const l of lost) {
      expect(l).toBeGreaterThanOrEqual(blast - 1);
      expect(l).toBeLessThan(blast * 1.5); // the blast, plus at most a swing or two
    }
  });

  it("after the crash the team walks on into its proper places in the line", () => {
    const sim = new BattleSim([zanta(), ...[1, 2, 3, 4].map((n) => deer(`d${n}`))], [foe()]);
    sim.activate("slayRide");
    expect(run(sim, () => sim.enemies[0].stunMs > 0)).toBe(true);
    for (let i = 0; i < 60; i++) sim.step(50); // three seconds on
    for (const p of sim.players) {
      expect(p.sleighing, p.id).toBe(false);
      expect(Math.hypot(p.x - p.slotX, p.y - p.slotY), p.id).toBeLessThan(3);
    }
  });

  it("survives a checkpoint mid-ride", () => {
    const make = () => new BattleSim([zanta(), deer("d1"), deer("d2")], [foe()]);
    const a = make();
    a.activate("slayRide");
    for (let i = 0; i < 10; i++) a.step(50);
    const b = make();
    b.restore(JSON.parse(JSON.stringify(a.snapshot())));
    for (let i = 0; i < 400; i++) { a.step(50); b.step(50); }
    expect(b.units.map((u) => [u.id, u.x, u.hp, u.state])).toEqual(a.units.map((u) => [u.id, u.x, u.hp, u.state]));
  });
});

describe("Naughty List, Stampede and Herd", () => {
  /** Every damage number one zombie lands on the foe, in order. */
  const hits = (players: CombatUnit[], enemy: CombatUnit, n = 3) => {
    const sim = new BattleSim(players, [enemy]);
    const out: number[] = [];
    let last = 0;
    run(sim, () => {
      const taken = sim.enemies[0].damageFxTaken;
      if (taken > last) out.push(Math.round(taken - last));
      last = taken;
      return out.length >= n;
    });
    return out;
  };

  it("Stampede triples the first five hits, then stops", () => {
    const plain = hits([deer("d")], foe(), 1)[0];
    const out = hits([deer("d", { abilities: ["stampede"] })], foe(), STAMPEDE_HITS + 2);
    expect(out.slice(0, STAMPEDE_HITS)).toEqual(Array(STAMPEDE_HITS).fill(plain * STAMPEDE_MULT));
    expect(out.slice(STAMPEDE_HITS)).toEqual([plain, plain]);
  });

  it("the reindeer hit softer than they started (Stampede carries their opening)", () => {
    expect([REINDEER_ZOMBIE_KEY, RUDOLPH_ZOMBIE_KEY, "ZombieActorRegularBlitzen", "ZombieActorRegularPrancer"]
      .map((k) => def(k).str)).toEqual([11.5, 13, 13.7, 14.4]);
    expect(def(ZANTA_ZOMBIE_KEY).str).toBe(49.5);
  });

  it("Naughty List adds a quarter against a boss and nothing against its wave", () => {
    const plain = hits([zanta("z", { abilities: [] })], foe({ isBoss: true }))[0];
    expect(hits([zanta("z", { abilities: ["naughtyList"] })], foe({ isBoss: true }))[0]).toBe(Math.round(plain * 1.25));
    expect(hits([zanta("z", { abilities: ["naughtyList"] })], foe())[0]).toBe(hits([zanta("z", { abilities: [] })], foe())[0]);
  });

  it("Naughty List reaches an Epic Boss", () => {
    const boss = foe({ isBoss: true, sourceKey: "EpicBoss:festive-foul-owl" });
    const plain = hits([zanta("z", { abilities: [] })], boss)[0];
    expect(hits([zanta("z", { abilities: ["naughtyList"] })], boss)[0]).toBe(Math.round(plain * 1.25));
  });

  it("Herd counts every OTHER reindeer out on the field, Rudolph included", () => {
    const sim = new BattleSim([
      deer("d1", { abilities: ["herd"] }), deer("d2"), deer("r", { sourceKey: RUDOLPH_ZOMBIE_KEY }),
      zanta("z", { abilities: [] }), deer("queued"),
    ], [foe()]);
    const d1 = at(sim, "d1");
    expect(herdMult(sim, d1)).toBe(1); // nobody is out yet
    run(sim, () => at(sim, "z").state === "fight" || at(sim, "z").state === "advance");
    expect(herdMult(sim, d1)).toBeCloseTo(1.2);
    at(sim, "d2").alive = false;
    expect(herdMult(sim, d1)).toBeCloseTo(1.1);
  });
});
