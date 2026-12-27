/** Whole-actor farm scale for the ordinary zombie families.
 *
 * Match the family scales in tools/prep_zombie_models.py (scale_of). Headless
 * actors are naturally shorter because their rig omits the head; scaling their
 * remaining bounds up to a regular zombie's height makes their shoulders too big.
 */
const FAMILY_SCALE: Readonly<Record<string, number>> = {
  Regular: 0.9,
  Large: 1.15,
  Headless: 0.9,
  Female: 0.8,
  Girl: 0.8,
  Garden: 0.7,
  Small: 0.6,
};

/** Special actors normally use regular size. These transformations keep
 * their own scales, including Zomviking's full brute size. */
const SPECIAL_SCALE: Readonly<Record<string, number>> = {
  ZombieActorLargeTier5: FAMILY_SCALE.Large,
  ZombieActorGardenTier5: 0.7,
  ZombieActorSmallTier5: 0.6,
  ZombieActorGirlTier5: 0.8,
  ZombieActorHeadlessTier5: 0.8,
};

export function zombieFarmScale(group: string, className: string, key: string): number {
  if (key === "ZombieActorGirlTier3") return 1.1; // Amazombie's taller body
  if (className === "Special" || className === "Yellow") {
    // A named special keeps Regular size whatever family it fights as (a Large
    // MerZombie, a Headless Zombie Bot) — its rig was authored at that size. The one
    // exception is the MINI family: being small is what a Mini IS, so a Small-group
    // special (Proto Zombie, Zombug, the Zombozo) takes the Mini scale like the
    // Zombricaun does.
    return SPECIAL_SCALE[key] ?? (group === "Small" ? FAMILY_SCALE.Small : FAMILY_SCALE.Regular);
  }
  return FAMILY_SCALE[group] ?? FAMILY_SCALE.Regular;
}

/** Relative raid height that preserves the size seen on the farm.
 *
 * Raid actors are contain-fit to a target height, which otherwise erases the
 * naturally short bounds of a headless rig. Use the actual native rig heights
 * for that family rather than a guessed multiplier: ordinary Headless bodies
 * are less than half the height of a Regular rig, while the tier-5 Skull Head
 * is nearly full height and should not be shrunk like the genuinely headless
 * variants. Other families retain the existing authored raid sizing. */
export function zombieRaidHeightScale(
  group: string,
  className: string,
  key: string,
  nativeHeight: number,
  regularNativeHeight: number,
): number {
  const heightRatio = group === "Headless"
    ? nativeHeight / Math.max(1, regularNativeHeight)
    : 1;
  return (zombieFarmScale(group, className, key) / FAMILY_SCALE.Regular) * heightRatio;
}
