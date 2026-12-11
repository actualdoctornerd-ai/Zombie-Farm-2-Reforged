import { describe, expect, it } from "vitest";
import zombieRows from "../../public/assets/zombies.json";
import boostRows from "../../public/assets/boosts.json";
import specialFrames from "../../public/assets/zombie/special_frames.json";
import specialModels from "../../public/assets/zombie/special_models.json";
import { purchasableZombies, type BoostDef, type ZombieDef } from "../assets";

const zombies = zombieRows as ZombieDef[];
const boosts = boostRows as BoostDef[];

describe("complete special-zombie roster", () => {
  it("has a unique catalog key for every zombie", () => {
    expect(new Set(zombies.map((zombie) => zombie.key)).size).toBe(zombies.length);
  });

  it("implements every recovered named special with its dedicated art", () => {
    // 40 recovered named actors, plus the Video Game Zombie — a flipbook rig on the
    // dedicated sheet (see videoGameZombie.test.ts for its own rules) —
    // plus the Boss Zombie, its palette swap (DERIVED_FLIPBOOK_ZOMBIES) —
    // plus the Cozmonaut, a DERIVED recolour of the Zastronaut with no recovered
    // source of its own (tools/prep_assets.py DERIVED_SPECIAL_ZOMBIES), plus the
    // Zombozo, CUT from the Circus clown's enemy art (CUT_SPECIAL_ZOMBIES), plus the Boss
    // Zombie's three colour variants (Omega, Mega, Secret), palette swaps like it.
    // And the six Christmas zombies recoloured from the
    // Zanta and Reindeer rigs (tools/christmas_zombies.py).
    // The Obsidian tier also draws from the dedicated sheet, but it is six ORDINARY
    // gravestone zombies, not specials; obsidianTier.test.ts holds its rules.
    const named = zombies.filter((zombie) => zombie.specialSprite && zombie.className !== "Obsidian");
    expect(named).toHaveLength(52);
    expect(new Set(named.map((zombie) => zombie.key)).size).toBe(52);
    expect(named.every((zombie) => zombie.category === "special")).toBe(true);
    expect(named.every((zombie) => zombie.key in specialModels)).toBe(true);
    for (const zombie of named) {
      const model = specialModels[zombie.key as keyof typeof specialModels] as {
        floatingHead?: boolean; complete?: boolean; neck: { x: number; y: number };
        parts: Array<{ file: string; group: string }>;
      };
      expect(model.parts.length).toBeGreaterThan(0);
      expect(model.parts.every((part) => `${zombie.key}:${part.file}` in specialFrames)).toBe(true);
      const hasDedicatedHead = model.parts.some((part) => part.file === "Head.png");
      if (!model.floatingHead && !model.complete && !hasDedicatedHead) {
        expect(model.neck).toEqual({ x: 7, y: -36 });
      }
      for (const part of model.parts.filter((entry) =>
        entry.file === "Hat.png" || entry.file === "Features3.png")) {
        expect(part.group).toBe("head");
      }
    }
    // The Zombozo is a Mini: it names the Small skeleton so it wears the Mini's face.
    expect((specialModels as Record<string, { base?: string }>).ZombieActorZombozo.base)
      .toBe("ZombieActorSmallTier1");
  });

  it("exposes exactly the five permanent plantable specials", () => {
    const plantableSpecials = purchasableZombies(zombies)
      .filter((zombie) => zombie.category === "special");
    expect(plantableSpecials.map((zombie) => zombie.name).sort()).toEqual([
      "Bombie", "Crazy Zombie", "Cupid Zombie", "Dapper Zombie", "Granny Zombie",
    ]);
    expect(plantableSpecials.every((zombie) =>
      zombie.cost === 5 && zombie.level === 20 && zombie.brainsNeeded === true
    )).toBe(true);
  });

  it("keeps all Epic rewards out of the plantable Market", () => {
    const market = new Set(purchasableZombies(zombies).map((zombie) => zombie.key));
    const rewards = zombies.filter((zombie) => zombie.rewardOnly);
    expect(rewards).toHaveLength(15);
    expect(rewards.every((zombie) => !market.has(zombie.key))).toBe(true);
  });

  it("does not expose zombie purchases as consumable powers", () => {
    expect(boosts.filter((boost) => boost.effect === "gift")).toEqual([]);
  });
});
