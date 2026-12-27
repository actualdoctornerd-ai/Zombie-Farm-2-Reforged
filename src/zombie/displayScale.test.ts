import { describe, expect, it } from "vitest";
import zombies from "../../public/assets/zombies.json";
import models from "../../public/assets/zombie/models.json";
import {
  zombieFarmScale,
  zombieRaidHeightScale,
} from "./displayScale";

describe("zombie display sizing", () => {
  it("keeps Regular and Headless bodies on the same scale", () => {
    expect(zombieFarmScale("Regular", "Green", "ZombieActorRegularTier1")).toBe(0.9);
    expect(zombieFarmScale("Headless", "Green", "ZombieActorHeadlessTier1")).toBe(0.9);
  });

  // Use the catalog class as well as the group. Zomviking is a Special, but
  // Zanta and the scarecrow are also Large Specials with Regular-sized rigs.
  const rigs: Record<string, { scale: number }> = models;
  const families = ["Regular", "Female", "Small", "Large"];
  const amazon = "ZombieActorGirlTier3";
  it("keeps Amazombie at the Girl display size despite her larger model metadata", () => {
    const { group, className } = zombies.find(z => z.key === amazon)!;
    expect(zombieFarmScale(group, className, amazon)).toBe(0.8);
    expect(zombieRaidHeightScale(group, className, amazon, 82, 82)).toBeCloseTo(0.8 / 0.9);
  });
  it.each(zombies.filter(z => families.includes(z.group) && rigs[z.key] && z.key !== amazon))(
    "preserves the prepared scale of $key on the farm and in raids", ({ group, className, key }) => {
      expect(zombieFarmScale(group, className, key)).toBeCloseTo(rigs[key].scale);
      expect(zombieRaidHeightScale(group, className, key, 82, 82))
        .toBeCloseTo(rigs[key].scale / rigs.ZombieActorRegularTier1.scale);
    }
  );

  it("steps female, garden, and small families down in order", () => {
    const female = zombieFarmScale("Female", "Green", "ZombieActorGirlTier1");
    const garden = zombieFarmScale("Garden", "Green", "ZombieActorGardenTier1");
    const small = zombieFarmScale("Small", "Green", "ZombieActorSmallTier1");
    expect(0.9).toBeGreaterThan(female);
    expect(female).toBeGreaterThan(garden);
    expect(garden).toBeGreaterThan(small);
  });

  it("defaults named specials to regular size while retaining known small transformations", () => {
    expect(zombieFarmScale("Female", "Special", "ZombieActorZomBetty")).toBe(0.9);
    expect(zombieFarmScale("Small", "Special", "ZombieActorSmallTier5")).toBe(0.6);
    // A Small-GROUP special is a Mini and takes the Mini scale by default (Proto Zombie,
    // Zombug, Zombozo); every other family's specials stay at Regular size.
    expect(zombieFarmScale("Small", "Special", "ZombieActorProto")).toBe(0.6);
    expect(zombieFarmScale("Large", "Special", "ZombieActorMerZombie")).toBe(0.9);
    expect(zombieFarmScale("Headless", "Special", "ZombieActorZombieBot")).toBe(0.9);
    expect(zombieRaidHeightScale("Garden", "Green", "ZombieActorGardenTier1", 70, 70))
      .toBeCloseTo(0.7 / 0.9);
  });

  it("uses each Headless rig's real farm silhouette instead of a family-wide guess", () => {
    const regularHeight = 82.18;
    expect(zombieRaidHeightScale(
      "Headless", "Green", "ZombieActorHeadlessTier1", 38.66, regularHeight,
    )).toBeCloseTo(38.66 / regularHeight);
    expect(zombieRaidHeightScale(
      "Headless", "Special", "ZombieActorHeadlessTier5", 77.8, regularHeight,
    )).toBeCloseTo((0.8 / 0.9) * (77.8 / regularHeight));
  });

  it("carries every farm family size into raids relative to the regular baseline", () => {
    const cases = [
      ["Regular", "Green", "ZombieActorRegularTier1"],
      ["Large", "Green", "ZombieActorLargeTier1"],
      ["Headless", "Green", "ZombieActorHeadlessTier1"],
      ["Female", "Green", "ZombieActorGirlTier1"],
      ["Garden", "Green", "ZombieActorGardenTier1"],
      ["Small", "Green", "ZombieActorSmallTier1"],
      ["Small", "Special", "ZombieActorSmallTier5"],
      ["Girl", "Special", "ZombieActorGirlTier5"],
      ["Headless", "Special", "ZombieActorHeadlessTier5"],
    ] as const;

    for (const [group, className, key] of cases) {
      const nativeHeight = group === "Headless" ? 40 : 80;
      expect(zombieRaidHeightScale(group, className, key, nativeHeight, 80))
        .toBeCloseTo((zombieFarmScale(group, className, key) / 0.9) * (nativeHeight / 80));
    }
  });
});
