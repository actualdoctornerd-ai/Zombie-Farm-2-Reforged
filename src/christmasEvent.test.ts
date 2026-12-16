import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import quests from "../public/assets/quests_reforged.json";
import plants from "../public/assets/plants.json";
import zombies from "../public/assets/zombies.json";
import placeables from "../public/assets/placeables.json";
import { CHRISTMAS_QUEST_ZOMBIES, FESTIVE_OWL_LEVEL, holidayDecorPlaced, HOLLY_CROP_KEY, HOLLY_JOLLY_QUEST_IDS } from "./christmasEvent";
import { BLITZEN_ZOMBIE_KEY, JACK_FROST_KEY, PRANCER_ZOMBIE_KEY } from "./zombie/christmasZombies";
import { CHRISTMAS_ENDS_AT, CHRISTMAS_QUEST_IDS, questInSeason } from "./decorThemes";
import { EPIC_BOSSES, epicBossAvailableInGame, epicBossById, epicBossDamage, epicBossUnlockLevel } from "./epicBoss/catalog";
import { bossForFavoriteCrop, harvestDropsEpicBossToken, isFavoriteCrop, luresEpicBoss } from "./epicBoss/favoriteCrops";
import { epicBossTokenChance } from "./epicBoss/tokens";
import { hollyTimeLeft } from "./ui/panels/hollyBoard";

type Quest = { rewardType: number; rewardItem: string; rewardItemKey: string; epicEvent: boolean; prerequisiteQuest: number;
  requirements: { notificationObject: string; notificationID: string; countTotal: number; gauge?: string }[] };
const quest = (id: string) => (quests as unknown as Record<string, Quest>)[id];

describe("the Christmas event", () => {
  beforeEach(() => { vi.useFakeTimers({ now: Date.UTC(2026, 11, 15), toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("has every quest, and its zombies are the ones the server pays", () => {
    for (const id of CHRISTMAS_QUEST_IDS) expect(quest(id), id).toBeDefined();
    for (const [id, key] of Object.entries(CHRISTMAS_QUEST_ZOMBIES)) {
      expect(quest(id)).toMatchObject({ rewardType: 5, rewardItemKey: key });
      expect((zombies as { key: string; name: string }[]).find((z) => z.key === key)!.name).toBe(quest(id).rewardItem);
    }
  });

  it("names the crop the harvest actually posts", () => {
    const name = (plants as { key: string; name: string }[]).find((p) => p.key === HOLLY_CROP_KEY)!.name;
    for (const id of CHRISTMAS_QUEST_IDS) {
      for (const r of quest(id).requirements) {
        if (r.notificationID === "kCropHarvestedNotification") expect(r.notificationObject).toBe(name);
      }
    }
  });

  it("climbs 50 / 150 / 500 / 1,000 / 2,500 / 5,000 / 10,000 / 25,000", () => {
    expect(HOLLY_JOLLY_QUEST_IDS.map((id) => quest(id).requirements[0].countTotal))
      .toEqual([50, 150, 500, 1000, 2500, 5000, 10000, 25000]);
    HOLLY_JOLLY_QUEST_IDS.slice(1).forEach((id, i) =>
      expect(quest(id).prerequisiteQuest).toBe(Number(HOLLY_JOLLY_QUEST_IDS[i])));
    expect(HOLLY_JOLLY_QUEST_IDS.every((id) => CHRISTMAS_QUEST_IDS.has(id))).toBe(true);
    // The top three rungs pay the board's three best prizes outright.
    expect(["20118", "20119", "20120"].map((id) => [quest(id).rewardItemKey, CHRISTMAS_QUEST_ZOMBIES[id]]))
      .toEqual([[BLITZEN_ZOMBIE_KEY, BLITZEN_ZOMBIE_KEY], [PRANCER_ZOMBIE_KEY, PRANCER_ZOMBIE_KEY],
        [JACK_FROST_KEY, JACK_FROST_KEY]]);
  });

  it("Festive Foul Owl hits much harder from stage 7 (owner, 2026-12-11)", () => {
    const owl = epicBossById("festive-foul-owl")!;
    const plain = { ...owl, damageMultipliers: undefined };
    const ratio = (rung: number) => Math.round(epicBossDamage(owl, rung) / epicBossDamage(plain, rung) * 100) / 100;
    expect([1, 6, 7, 12].map(ratio)).toEqual([1, 1, 1.5, 4]);
    expect(epicBossDamage(owl, 12)).toBeGreaterThan(epicBossDamage(epicBossById("foul-owl")!, 10));
  });

  it("puts Festive Foul Owl on Holly alone, never in the shop", () => {
    const owl = epicBossById("festive-foul-owl")!;
    expect(EPIC_BOSSES).not.toContain(owl);
    // Fightable (the Worker refuses a boss that is not available in game), just not for sale.
    expect(epicBossAvailableInGame(owl.id)).toBe(true);
    expect(epicBossUnlockLevel(owl)).toBe(FESTIVE_OWL_LEVEL);
    expect(bossForFavoriteCrop(HOLLY_CROP_KEY)).toBe(owl.id);
    expect(isFavoriteCrop(owl.id, HOLLY_CROP_KEY)).toBe(true);
    expect(isFavoriteCrop("foul-owl", HOLLY_CROP_KEY)).toBe(false);
  });

  it("gives Festive Foul Owl his own pet, not the regular Foul Owl's", () => {
    const festive = epicBossById("festive-foul-owl")!.loot.filter((l) => l.stageActor).map((l) => l.stageActor);
    const regular = epicBossById("foul-owl")!.loot.filter((l) => l.stageActor).map((l) => l.stageActor);
    expect(festive).toEqual(["foulowlpetSantaActor"]);
    expect(regular).toEqual(["foulowlpetActor"]);
  });

  it("brings the owl on 1 Holly harvest in 100, and pays a token on 1 in 10 while he is here", () => {
    const at = (r: number) => () => r;
    expect(luresEpicBoss(3_600_000, at(0.0099), "festive-foul-owl")).toBe(true);
    expect(luresEpicBoss(3_600_000, at(0.0101), "festive-foul-owl")).toBe(false);
    const holly = { key: HOLLY_CROP_KEY, growMs: 3_600_000, value: 160 };
    expect(harvestDropsEpicBossToken("festive-foul-owl", holly, at(0.099))).toBe(true);
    expect(harvestDropsEpicBossToken("festive-foul-owl", holly, at(0.101))).toBe(false);
    // Any other crop under the owl, and Holly under any other boss, stays on the ordinary curve.
    const potato = { key: "potato", growMs: 4 * 3_600_000, value: 160 };
    const curve = epicBossTokenChance(potato.growMs, potato.value);
    expect(harvestDropsEpicBossToken("festive-foul-owl", potato, at(curve - 1e-6))).toBe(true);
    expect(harvestDropsEpicBossToken("festive-foul-owl", potato, at(curve + 1e-6))).toBe(false);
    expect(harvestDropsEpicBossToken("foul-owl", holly, at(0.05))).toBe(false);
  });

  it("counts Christmas decor, winter decor and snowmen that are standing", () => {
    const themes = new Map((placeables as { key: string; theme?: string }[]).map((p) => [p.key, p.theme]));
    const at = (key: string, placed = true) => ({ key, placed });
    expect(holidayDecorPlaced(
      [at("xmasWreath"), at("xmasWreath"), at("igloo"), at("snowOwl"), at("xmasTree", false), at("storage01")],
      (key) => themes.get(key),
    )).toBe(4);
  });

  it("goes quiet on January 1st", () => {
    expect(questInSeason("20110")).toBe(true);
    vi.setSystemTime(CHRISTMAS_ENDS_AT);
    expect(questInSeason("20110")).toBe(false);
    expect(bossForFavoriteCrop(HOLLY_CROP_KEY)).toBeNull();
    expect(questInSeason("20001")).toBe(true);
  });

  it("words the time left", () => {
    expect(hollyTimeLeft(20 * 86_400_000)).toBe("20 days left");
    expect(hollyTimeLeft(3_600_000)).toBe("1 hour left");
    expect(hollyTimeLeft(0)).toBe("");
  });
});
