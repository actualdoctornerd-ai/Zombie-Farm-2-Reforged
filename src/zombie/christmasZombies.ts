// The Christmas event's zombies, by key. The one list every system reads: the ability ladders
// (traits.ts), Slay Ride and Herd in the battle sim, the Almanac, the Black Market's level
// gate and the Holly rewards.
export const REINDEER_ZOMBIE_KEY = "ZombieActorRegular3Tier5";
export const RUDOLPH_ZOMBIE_KEY = "ZombieActorRegularRudolph";
/** Holly leaderboard, top 10. */
export const BLITZEN_ZOMBIE_KEY = "ZombieActorRegularBlitzen";
/** Holly leaderboard, top 3. */
export const PRANCER_ZOMBIE_KEY = "ZombieActorRegularPrancer";
export const ZANTA_ZOMBIE_KEY = "ZombieActorLarge3Tier5";
/** Holly leaderboard, first place. Zanta's rig and kit, dressed in ice. */
export const JACK_FROST_KEY = "ZombieActorLargeJackFrost";

/** Everything that pulls the sleigh and counts toward Herd. */
export const REINDEER_KEYS: readonly string[] = [
  REINDEER_ZOMBIE_KEY, RUDOLPH_ZOMBIE_KEY, BLITZEN_ZOMBIE_KEY, PRANCER_ZOMBIE_KEY,
];
export const ZANTA_KEYS: readonly string[] = [ZANTA_ZOMBIE_KEY, JACK_FROST_KEY];
export const CHRISTMAS_ZOMBIE_KEYS: readonly string[] = [...REINDEER_KEYS, ...ZANTA_KEYS];

export function isReindeer(key: string): boolean {
  return REINDEER_KEYS.includes(key);
}

/** How each is come by, for the Almanac. */
export const CHRISTMAS_ZOMBIE_HINTS: Readonly<Record<string, string>> = {
  [REINDEER_ZOMBIE_KEY]: "Beat tier 6 of Festive Foul Owl during the Christmas event.",
  [RUDOLPH_ZOMBIE_KEY]: "Beat tier 12 of Festive Foul Owl during the Christmas event, or finish in the top 1,000 of the Holly leaderboard.",
  [ZANTA_ZOMBIE_KEY]: "Earned from the Christmas event's quests.",
  [BLITZEN_ZOMBIE_KEY]: "Finish in the top 200 of the Holly leaderboard.",
  [PRANCER_ZOMBIE_KEY]: "Finish in the top 60 of the Holly leaderboard.",
  [JACK_FROST_KEY]: "Finish in the top 20 of the Holly leaderboard.",
};
