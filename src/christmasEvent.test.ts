import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import quests from "../public/assets/quests_reforged.json";
import plants from "../public/assets/plants.json";
import zombies from "../public/assets/zombies.json";
import placeables from "../public/assets/placeables.json";
import {
  CHRISTMAS_QUEST_ZOMBIES, FESTIVE_OWL_LEVEL, holidayDecorPlaced, HOLLY_CROP_KEY, LOCAL_HOLLY_MILESTONES,
  localHollyMilestoneQuests,
} from "./christmasEvent";
import { GameState } from "./GameState";
import { QuestBus } from "./quest/events";
import { QuestSystem } from "./quest/QuestSystem";
import type { QuestDef } from "./quest/types";
import { BLITZEN_ZOMBIE_KEY, JACK_FROST_KEY, PRANCER_ZOMBIE_KEY } from "./zombie/christmasZombies";
import { CHRISTMAS_QUEST_IDS as SERVER_SEES } from "./decorThemes";
import { CHRISTMAS_ENDS_AT, CHRISTMAS_QUEST_IDS, questInSeason } from "./decorThemes";
import { EPIC_BOSSES, epicBossAvailableInGame, epicBossById, epicBossDamage, epicBossUnlockLevel } from "./epicBoss/catalog";
import { bossForFavoriteCrop, harvestDropsEpicBossToken, isFavoriteCrop, luresEpicBoss } from "./epicBoss/favoriteCrops";
import { epicBossTokenChance } from "./epicBoss/tokens";
import { hollyTimeLeft } from "./ui/panels/hollyBoard";

type Quest = { rewardType: number; rewardItem: string; rewardItemKey: string; epicEvent: boolean;
  requirements: { notificationObject: string; notificationID: string; countTotal: number; gauge?: string }[] };
const quest = (id: string) => (quests as unknown as Record<string, Quest>)[id];
/** The local farms' Holly milestones live in code, not in quests_reforged.json. */
const LOCAL_ONLY: ReadonlySet<string> = new Set(LOCAL_HOLLY_MILESTONES.map((m) => m.id));
const sharedChristmasIds = () => [...SERVER_SEES].filter((id) => !LOCAL_ONLY.has(id));

describe("the Christmas event", () => {
  beforeEach(() => { vi.useFakeTimers({ now: Date.UTC(2026, 11, 15), toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("has every quest, and its zombies are the ones the server pays", () => {
    for (const id of sharedChristmasIds()) expect(quest(id), id).toBeDefined();
    for (const [id, key] of Object.entries(CHRISTMAS_QUEST_ZOMBIES)) {
      expect(quest(id)).toMatchObject({ rewardType: 5, rewardItemKey: key });
      expect((zombies as { key: string; name: string }[]).find((z) => z.key === key)!.name).toBe(quest(id).rewardItem);
    }
  });

  it("names the crop the harvest actually posts", () => {
    const name = (plants as { key: string; name: string }[]).find((p) => p.key === HOLLY_CROP_KEY)!.name;
    for (const id of sharedChristmasIds()) {
      for (const r of quest(id).requirements) {
        if (r.notificationID === "kCropHarvestedNotification") expect(r.notificationObject).toBe(name);
      }
    }
  });

  it("climbs 50 / 150 / 500 / 1,000 / 2,500", () => {
    expect(["20113", "20114", "20115", "20116", "20117"].map((id) => quest(id).requirements[0].countTotal))
      .toEqual([50, 150, 500, 1000, 2500]);
  });

  it("gives local farms Blitzen at 5,000 Holly, Prancer at 7,500 and Jack Frost at 10,000", () => {
    const all = quests as unknown as Record<string, QuestDef>;
    const local = localHollyMilestoneQuests(all["20117"]);
    // Never in the shared catalog, so the Worker cannot pay them online.
    for (const id of LOCAL_ONLY) {
      expect(all[id], id).toBeUndefined();
      expect(CHRISTMAS_QUEST_ZOMBIES[id], id).toBeUndefined();
      expect(CHRISTMAS_QUEST_IDS.has(id), id).toBe(true); // ...but they leave with Christmas
    }
    expect(Object.values(local).map((q) => [q.prerequisiteQuest, q.requirements[0].countTotal, q.rewardItemKey]))
      .toEqual([[20117, 5000, BLITZEN_ZOMBIE_KEY], [20130, 7500, PRANCER_ZOMBIE_KEY], [20131, 10000, JACK_FROST_KEY]]);
    for (const q of Object.values(local)) {
      expect(q).toMatchObject({ rewardType: 5, requirements: [{ gauge: "hollyHarvested" }] });
      expect((zombies as { key: string; name: string }[]).find((z) => z.key === q.rewardItemKey)!.name).toBe(q.rewardItem);
    }

    // A local farm that has grown 10,000 Holly walks the whole chain and is paid all three.
    const state = new GameState();
    state.xp = 1e9;
    const grantZombie = vi.fn();
    const chain = ["20113", "20114", "20115", "20116", "20117"];
    const system = new QuestSystem(
      new Map([...chain.map((id) => [id, all[id]] as const), ...Object.entries(local)]), state, new QuestBus(), {
        authoritative: false, grantReward: () => false, grantItem: vi.fn(), grantZombie,
        completed: vi.fn(), render: vi.fn(), gauges: () => ({ hollyHarvested: 10_000, giftsSent: 5 }),
      });
    system.restore();
    system.refreshGauges();
    expect(grantZombie.mock.calls.map(([key]) => key)).toEqual(expect.arrayContaining(
      [BLITZEN_ZOMBIE_KEY, PRANCER_ZOMBIE_KEY, JACK_FROST_KEY]));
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
