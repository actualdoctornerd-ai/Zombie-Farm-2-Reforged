// The Christmas 2026 event (owner, 2026-12-11): Holly Berry, Festive Foul Owl, four quests and
// the Holly leaderboard. Shared by the client and the Worker. The dates live in
// decorThemes.ts; everything here switches off with them on January 1st.
import { CHRISTMAS_ENDS_AT, themeAvailable } from "./decorThemes";
import {
  BLITZEN_ZOMBIE_KEY, PRANCER_ZOMBIE_KEY, JACK_FROST_KEY, RUDOLPH_ZOMBIE_KEY,
} from "./zombie/christmasZombies";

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
 *  visit (his catalog's questIds); the rest pay once. The top three Holly rungs (owner,
 *  2026-12-16) put the board's prizes in reach of anyone who grows enough Holly, a local farm
 *  included, on top of the board's own end-of-event payout. */
export const CHRISTMAS_QUEST_ZOMBIES: Readonly<Record<string, string>> = {
  "20100": "ZombieActorRegular3Tier5",
  "20101": "ZombieActorRegularRudolph",
  [HOLIDAY_FEAR_QUEST_ID]: "ZombieActorRegular3Tier5",
  [HOLIDAY_CHEER_QUEST_ID]: "ZombieActorLarge3Tier5",
  "20117": "ZombieActorLarge3Tier5",
  "20118": BLITZEN_ZOMBIE_KEY, // 5,000 Holly
  "20119": PRANCER_ZOMBIE_KEY, // 10,000 Holly
  "20120": JACK_FROST_KEY, // 25,000 Holly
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
 *  on 2026-12-11): the top 500 get a Rudolph, the top 100 add Blitzen, the top 30 add Prancer,
 *  and the top 10 add Jack Frost. */
/** The Holly Jolly Christmas chain (50 → 25,000 Holly). Their quest popups carry the board. */
export const HOLLY_JOLLY_QUEST_IDS: readonly string[] = [
  "20113", "20114", "20115", "20116", "20117", "20118", "20119", "20120",
];
export const HOLLY_BOARD_SIZE = 500;
export function hollyPrizes(rank: number): string[] {
  if (!(rank >= 1 && rank <= HOLLY_BOARD_SIZE)) return [];
  return [
    RUDOLPH_ZOMBIE_KEY,
    ...(rank <= 100 ? [BLITZEN_ZOMBIE_KEY] : []),
    ...(rank <= 30 ? [PRANCER_ZOMBIE_KEY] : []),
    ...(rank <= 10 ? [JACK_FROST_KEY] : []),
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
