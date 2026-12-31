// Omni-Farmer: the level-44 quest whose completion puts the 90x90 farm up for sale
// (owner, 2026-11-11). The quest's own objectives live in quests_reforged.json; this
// file holds the facts the Market (client) and shop.size (Worker) both gate on, and the
// species its Almanac objective counts.
//
// KEEP IN SYNC with QUEST_SIZE_TIERS in tools/reforge_economy.py (the tier's `quest`),
// pinned by quest/omniFarmer.test.ts.
export const OMNI_FARMER_QUEST_ID = "20018";
export const OMNI_FARMER_EXPANSION_SIZE = 90;
/** The zombie the quest's Green Flower Ticket plants (public/assets/zombies.json `ticket`). */
export const OMNI_FARMER_PRIZE_ZOMBIE = "ZombieActorGardenTier3GreenFlower";

/** Is the Omni-Farmer farm size open to this account? */
export const omniFarmerUnlocked = (completedQuestIds: Iterable<string>): boolean => {
  for (const id of completedQuestIds) if (id === OMNI_FARMER_QUEST_ID) return true;
  return false;
};

/** Which zombies count toward Omni-Farmer's "discover 50 zombies" objective: every species
 *  the Zombie Almanac lists, so the quest and the Almanac's own "N discovered" always read
 *  the same number (player report, 2026-12-30: Zombie Pot specials and the Christmas zombies
 *  showed as discovered in one and were skipped by the other). Only the mutant gravestone
 *  species stay out, exactly as almanacEntries (zombie/almanac.ts) leaves them out. */
export interface AlmanacSpeciesRow {
  key: string;
  category?: string;
}

/** Build the test once from the zombie catalog (zombies.json rows). */
export function almanacSpeciesTest(rows: readonly AlmanacSpeciesRow[]): (key: string) => boolean {
  const listed = new Set(rows.filter((row) => row.category !== "mutant").map((row) => row.key));
  return (key) => listed.has(key);
}
