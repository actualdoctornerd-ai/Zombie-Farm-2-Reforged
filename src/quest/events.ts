// A tiny notification bus mirroring the game's NSNotificationCenter-style events.
// Gameplay code posts events (plow/plant/harvest/buy/…); the QuestSystem subscribes
// and advances quest objectives. Kept generic so any future system (raids, social,
// mutations) can post its own notifications without touching this file.

/** Canonical quest notification IDs (from Quests.plist requirements). Farm ones
 *  have live emitters today; the rest are posted once their systems exist. */
export const QuestEvent = {
  SoilPlowed: "kSoilPlowedNotification",
  NewSoilPlowed: "kNewSoilPlowedNotification",
  CropPlanted: "kCropPlantedNotification",
  CropHarvested: "kCropHarvestedNotification",
  ZombieHarvested: "kCropHarvestedZombieNotification",
  ItemBought: "kItemBoughtNotification",
  CombinerCombined: "kCombinerCombinedNotification",
  /** PROMOTION only: the Pot produced a species neither parent was. The imported
   *  "Combine for a <silver>" quests are written against exactly that meaning — a
   *  re-cook that hands slot 1's own species back must not close them — so this event
   *  deliberately does NOT fire for an ordinary combine. Use CombinerCollected for
   *  "collect N zombies from the Pot". */
  CombinerHarvested: "kCombinerHarvestedNotification",
  /** EVERY successful collection from the Zombie Pot, whether the child was a
   *  promotion or not, and whether it went to the farm or straight to the Mausoleum.
   *  The destination is a placement choice; the combine happened either way. */
  CombinerCollected: "kCombinerCollectedNotification",
  // Raid / social / epic — no emitters yet (quests using these stay dormant):
  InvasionSuccessful: "kInvasionSuccessfulNotification",
  InvasionPerfectGame: "kInvasionPerfectGameNotification",
  // Elite invasions (the Brain Ticket ladder). Subject is the raid name, exactly as
  // the two above, so an elite quest can be written for one raid or for any.
  EliteInvasionSuccessful: "kEliteInvasionSuccessfulNotification",
  ElitePerfectGame: "kElitePerfectGameNotification",
  // Combat TECHNIQUE, derived from the fight's RaidFeats (see raid/types). Subject is
  // the ability's display name ("Explosion", "Smash"), so one event covers every
  // "defeat X with Y" quest instead of needing an id per ability.
  EnemyDefeatedByAbility: "kEnemyDefeatedByAbilityNotification",
  BossDefeatedByAbility: "kBossDefeatedByAbilityNotification",
  /** A zombie brought back mid-invasion. Aliased to "Exploded Mini" when the revived
   *  unit was the one that had just blown itself up. */
  ZombieResurrected: "kZombieResurrectedNotification",
  EpicStageEnemyDefeated: "kEpicStageEnemyDefeatedNotification",
  /** Posted beside EpicStageEnemyDefeated for Festive Foul Owl alone. Subject: the level. */
  FestiveOwlDefeated: "kFestiveOwlDefeatedNotification",
  EpicBossEpicItemWon: "kEpicBossEpicItemWonNotification",
  LootItemWon: "kLootItemWonNotification",
  StageActorDefeated: "kStageActorDefeated",
  PhotoTaken: "kPhotoTakenNotification",
  SocialDidVisit: "kSocialManagerDidVisit",
  SocialDidFinishTag: "kSocialManagerDidFinishTag",
  SocialDidGiftBrain: "kSocialManagerDidGiftBrain",
} as const;

type Handler = (
  notificationID: string,
  object: string,
  n: number,
  aliases: readonly string[]
) => void;

export class QuestBus {
  private handlers = new Set<Handler>();

  /** Subscribe to every posted event. Returns an unsubscribe fn. */
  subscribe(fn: Handler): () => void {
    this.handlers.add(fn);
    return () => this.handlers.delete(fn);
  }

  /**
   * Post a game event. `object` is the specific subject (crop/zombie/item name);
   * pass "" when there's no subject. `n` is the increment (default 1).
   *
   * `aliases` are additional subjects the SAME event also answers to — used so a
   * field-mutated zombie counts for the Market mutant's quest without posting a
   * second event that wildcard requirements would count twice (quest/mutantSubjects).
   */
  post(notificationID: string, object = "", n = 1, aliases: readonly string[] = []) {
    for (const fn of this.handlers) fn(notificationID, object, n, aliases);
  }
}
