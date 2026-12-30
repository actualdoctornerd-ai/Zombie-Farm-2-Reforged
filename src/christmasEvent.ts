// The Christmas 2026 event (owner, 2026-12-11): Holly Berry, Festive Foul Owl, four quests and
// the Holly leaderboard. Shared by the client and the Worker. The dates live in
// decorThemes.ts; everything here switches off with them on January 1st.
import { CHRISTMAS_ENDS_AT, themeAvailable } from "./decorThemes";
import {
  BLITZEN_ZOMBIE_KEY, PRANCER_ZOMBIE_KEY, JACK_FROST_KEY, RUDOLPH_ZOMBIE_KEY,
} from "./zombie/christmasZombies";
import type { QuestDef } from "./quest/types";

export const HOLLY_CROP_KEY = "hollyberry";
export const FESTIVE_OWL_ID = "festive-foul-owl";
export const FESTIVE_OWL_LEVEL = 20;

/** Gifts sent from this day on count for Holiday Cheer (a gifts.day_bucket: whole UTC days). */
export const CHRISTMAS_START_DAY = Math.floor(Date.UTC(2026, 11, 11) / 86_400_000);

/** Tis the Season: finishing it brings Festive Foul Owl. */
export const TIS_THE_SEASON_QUEST_ID = "20110";
export const HOLIDAY_FEAR_QUEST_ID = "20111";
export const HOLIDAY_CHEER_QUEST_ID = "20112";

/** Christmas quests whose prize is a zombie. Festive Foul Owl's own two are re-earned on every
 *  visit (his catalog's questIds); the rest pay once. */
export const CHRISTMAS_QUEST_ZOMBIES: Readonly<Record<string, string>> = {
  "20100": "ZombieActorRegular3Tier5",
  "20101": "ZombieActorRegularRudolph",
  [HOLIDAY_FEAR_QUEST_ID]: "ZombieActorRegular3Tier5",
  [HOLIDAY_CHEER_QUEST_ID]: "ZombieActorLarge3Tier5",
  "20117": "ZombieActorLarge3Tier5",
};

export const christmasOn = (): boolean => themeAvailable("christmas");

/** One Holly harvest's chance of bringing Festive Foul Owl when no event is running. Flat per
 *  harvest, unlike the other bosses' plot-day rate: Holly's one-hour timer IS the event, so
 *  planting it more often is meant to work. Raised from 1/150 (owner, 2026-12-12): the owl
 *  should be easy to farm for anyone growing Holly. A 20-plot patch is a visit in ~5 hours. */
export const FESTIVE_OWL_LURE_CHANCE = 1 / 100;
/** One Holly harvest's chance of a Boss Token while Festive Foul Owl is here (owner,
 *  2026-12-12). Holly's one-hour timer sits at the bottom of the ordinary token curve
 *  (about 1 in 46 even as his favourite), so it gets its own flat rate: 20 plots of Holly
 *  pay about 2 tokens an hour. */
export const FESTIVE_OWL_TOKEN_CHANCE = 1 / 10;

/** An Epic Boss run's end: Festive Foul Owl leaves when Christmas does. */
export const epicRunEndsAt = (bossId: string, startedAt: number, durationMs: number): number =>
  bossId === FESTIVE_OWL_ID ? Math.min(startedAt + durationMs, CHRISTMAS_ENDS_AT) : startedAt + durationMs;

/** Foul Owl's own snowmen carry no theme (they are prizes, never sold) but count all the same. */
const SNOWMEN: ReadonlySet<string> = new Set(
  ["snowFarmhand", "snowLumberjack", "snowOlMcDonnell", "snowZombie", "snowOwl"]);

/** Pieces of holiday decor standing on the farm (Christmas and winter alike). */
export function holidayDecorPlaced(
  objects: Iterable<{ key: string; placed: boolean }>,
  themeOfKey: (key: string) => string | undefined,
): number {
  let n = 0;
  for (const o of objects) {
    const theme = o.placed ? themeOfKey(o.key) : undefined;
    if (theme === "christmas" || theme === "winter" || (o.placed && SNOWMEN.has(o.key))) n++;
  }
  return n;
}

/** The Holly leaderboard's places, and what each wins when the event ends (owner, widened 10x
 *  on 2026-12-11 and doubled on 2026-12-29): the top 1,000 get a Rudolph, the top 200 add
 *  Blitzen, the top 60 add Prancer, and the top 20 add Jack Frost. */
/** The Holly Jolly Christmas chain (50 → 2,500 Holly). Their quest popups carry the board. */
export const HOLLY_JOLLY_QUEST_IDS: readonly string[] = ["20113", "20114", "20115", "20116", "20117"];

/** Local farms' Holly milestones (owner, 2026-12-16). A local farm has no leaderboard, so these
 *  three rungs past the last Holly Jolly Christmas quest pay the board's top prizes outright.
 *  Client-only on purpose: they are not in quests_reforged.json, the Worker never sees them,
 *  and questWiring adds them to the quest catalog only when the farm is local. */
export const LOCAL_HOLLY_MILESTONES: readonly { id: string; holly: number; zombie: string; sprite: string }[] = [
  { id: "20130", holly: 5_000, zombie: BLITZEN_ZOMBIE_KEY, sprite: "Icon_Quest_Rudolph.png" },
  { id: "20131", holly: 7_500, zombie: PRANCER_ZOMBIE_KEY, sprite: "Icon_Quest_Rudolph.png" },
  { id: "20132", holly: 10_000, zombie: JACK_FROST_KEY, sprite: "Icon_Quest_Holly.png" },
];
const LOCAL_MILESTONE_NAMES: Readonly<Record<string, string>> = {
  [BLITZEN_ZOMBIE_KEY]: "Blitzen Zombie", [PRANCER_ZOMBIE_KEY]: "Prancer Zombie", [JACK_FROST_KEY]: "Jack Frost",
};

/** The milestone quests, cloned from the chain's last rung (`last`, quest 20117) so they keep
 *  its gauge, level and reward shape. Each follows the one before it. */
export function localHollyMilestoneQuests(last: QuestDef): Record<string, QuestDef> {
  const out: Record<string, QuestDef> = {};
  let prev = Number(last.id);
  for (const m of LOCAL_HOLLY_MILESTONES) {
    const name = LOCAL_MILESTONE_NAMES[m.zombie];
    out[m.id] = {
      ...last,
      id: m.id,
      sprite: m.sprite,
      prerequisiteQuest: prev,
      messageComplete: `${m.holly.toLocaleString("en-US")} Holly Berries! ${name} has come to join your farm.`,
      tip: `Every Holly Berry counts until New Year. Grow ${m.holly.toLocaleString("en-US")} to win ${name}.`,
      requirements: last.requirements.map((r) => ({ ...r, countTotal: m.holly })),
      rewardItem: name,
      rewardItemKey: m.zombie,
    };
    prev = Number(m.id);
  }
  return out;
}
export const HOLLY_BOARD_SIZE = 1000;
export function hollyPrizes(rank: number): string[] {
  if (!(rank >= 1 && rank <= HOLLY_BOARD_SIZE)) return [];
  return [
    RUDOLPH_ZOMBIE_KEY,
    ...(rank <= 200 ? [BLITZEN_ZOMBIE_KEY] : []),
    ...(rank <= 60 ? [PRANCER_ZOMBIE_KEY] : []),
    ...(rank <= 20 ? [JACK_FROST_KEY] : []),
  ];
}

/** Is it worth counting this account's gifts? While Holiday Cheer is open and until its five
 *  gifts are counted, so an ordinary batch reads nothing extra. Gifts count whether or not any
 *  Holly has been harvested yet: waiting for the first Holly left players who gifted first
 *  stuck at 0/5 on launch day (2026-12-11). */
export function wantsGiftCount(quests: {
  completed: readonly string[]; progress: readonly { questId: string; counts: readonly number[] }[];
}): boolean {
  if (!christmasOn() || quests.completed.includes(HOLIDAY_CHEER_QUEST_ID)) return false;
  const counts = quests.progress.find((p) => p.questId === HOLIDAY_CHEER_QUEST_ID)?.counts;
  return !!counts && (counts[1] ?? 0) < 5;
}
