import { BASE } from "../base";
import { REINDEER_KEYS, ZANTA_KEYS } from "./christmasZombies";
import { accountEndlessPerks } from "../raid/endlessPerks";
// Presentation metadata for the zombie detail card, using the AUTHENTIC game art
// (tools/prep_zombie_detail.py) and the AUTHENTIC text pulled from the game binary.
//
// Abilities in ZF2 are NOT stored in the extractable asset data — they're assigned
// by compiled logic. The real structure (user-confirmed 2026-07-07) is a fixed
// 6-groups × 4-tiers matrix (GROUP_ABILITIES below): each zombie GROUP has ONE
// ability per tier, and a unit shows the abilities for tiers 1..(its colour-class
// rank) — Green=t1, Blue=t1-2, Red=t1-3, Silver/Combined=t1-4. A tier's ability is
// usable once that tier's invasion boss is beaten (else a padlock). This is NOT
// random and a zombie never has more than 4 abilities (Small has none below t3, so
// mini abilities only appear on Red-and-up). Every one of the 22 ability icons is
// used exactly once across the matrix.

const ZD = BASE + "assets/ui/zdetail/";
const AB = BASE + "assets/ui/ability/";

// Shared chrome (backgrounds / frames).
export const STAT_TILE = `${ZD}stat_tile.png`; // purple rounded tile behind a glyph
export const VALUE_FILL = `${ZD}value_fill.png`; // black value-box body (repeat-x)
export const VALUE_END = `${ZD}value_end.png`; // black value-box right cap
export const ABILITY_FRAME = `${ZD}ability_frame.png`; // brown ability tile frame
// The Mausoleum's mutation board framed each mutation icon in this; the card's
// Mutations row reuses it (tools/prep_mutation_icons.py).
export const MUTATION_FRAME = `${ZD}mutation_frame.png`;
 // the "?" placeholder glyph

export interface StatMeta {
  key: "str" | "dex" | "con" | "focus";
  label: string; // tooltip title
  desc: string; // tooltip body (exact game text)
  icon: string; // white glyph on the purple tile
}

// fist = damage, wing = speed, heart = life, crosshair = focus (matches the game).
// Descriptions are verbatim from the game binary.
export const STATS: StatMeta[] = [
  { key: "str", label: "Damage", desc: "How much damage the zombie inflicts.", icon: `${ZD}stat_damage.png` },
  // Speed's shipped line ("How fast the zombie is") hides half of what dex does: it
  // sets BOTH the advance speed and the attack interval (deriveAttackIntervalMs), so a
  // high-Speed zombie swings more often as well as walking sooner. Spelled out here.
  { key: "dex", label: "Speed", desc: "How fast the zombie moves and how quickly it attacks.", icon: `${ZD}stat_speed.png` },
  { key: "con", label: "Life", desc: "How much damage the zombie can take.", icon: `${ZD}stat_life.png` },
  { key: "focus", label: "Focus", desc: "How distracted the zombie is.", icon: `${ZD}stat_focus.png` },
];

// ---------------------------------------------------------------------------
// Stat DISPLAY normalization — GROUND TRUTH (user-verified 2026-07-17).
// ---------------------------------------------------------------------------
// The detail card never shows a zombie's raw str/con/dex. Each is rendered as a
// 0–100 bar = raw / (the strongest BASE tier-5 zombie's value for that stat) × 100,
// rounded. The three denominators are exactly the per-stat maxima across the six
// standard group tier-5s (Large wins Damage/Power, Headless wins Life, Small wins
// Speed). Verified to reproduce the game's shown Power/Speed/Life for Zombarian,
// Zombee, Zombielocks, Zombelly Dancer and the Flytrap zombie — all 20 values exact.
// Focus is already a 0–100 stat, so it is shown as-is.
//
// IMPORTANT: these are FIXED REFERENCE CONSTANTS, deliberately NOT derived from the
// live roster. Adding a stronger zombie later must NOT rescale everyone else's shown
// numbers — the reference stays put, so existing zombies always display the same
// value. A unit stronger than the reference simply reads ABOVE 100 (NOT clamped);
// e.g. George Washington (str 30) shows 129 Power. The reference is a stable "100 =
// this specific base zombie", not a hard cap.
export const STAT_DISPLAY_MAX: Record<"str" | "con" | "dex", number> = {
  str: 23.32, // Large tier-5 (Zomviking) base str — the Damage/Power reference
  con: 29.7, //  Headless tier-5 (Bombie) base con — the Life reference
  dex: 4.4, //   Small tier-5 (Zombricaun) base dex — the Speed reference
};

/** The reference stat a value of 100 represents, or null for focus (already 0–100). */
export function statDisplayMax(key: StatMeta["key"]): number | null {
  return key === "focus" ? null : STAT_DISPLAY_MAX[key];
}

/** Convert a raw combat stat to the whole-number value shown on the card. str/con/dex
 *  are normalized against STAT_DISPLAY_MAX (100 = the reference base zombie) and can
 *  exceed 100 for above-reference units — NOT clamped. Focus is already 0–100 and only
 *  gets rounded. Species base stats can be fractional, hence the round. Pass the
 *  FULLY-RESOLVED stat (mutation/veterancy already folded in) — normalization is linear
 *  so the shown value reflects those bonuses automatically. */
export function displayStat(key: StatMeta["key"], raw: number): number {
  const max = statDisplayMax(key);
  if (max === null) return Math.round(raw);
  return Math.round((raw / max) * 100);
}

export interface AbilityMeta {
  label: string;
  effect: string; // concise summary of the original game's compiled behavior
  desc: string; // original player-facing description recovered from the game binary
  icon: string; // real ability_*.png (key === icon basename)
}

// The full 22-ability pool, keyed by its ability_*.png basename. Labels and
// descriptions are the strings shipped in ZF2R. Effects summarize the behavior
// recovered from ZF2R's ARMv7 methods and authored Attacks.json; they deliberately
// do not describe the reimplementation's current approximations. The one exception is
// a deliberate DIVERGENCE that costs the player something: Explode now destroys the
// zombie that uses it, so both explosion rows say so — a price the card must quote.
export const ABILITY_POOL: Record<string, AbilityMeta> = {
  // ---- Tier 1 (mostly passive stat buffs; the buff IS the display name) ----
  buffAllStats: { label: "+5% All Stats", effect: "+5% All Stats", desc: "Zombie is a little stronger", icon: `${AB}ability_buffAllStats.png` },
  attackSpeedBuff: { label: "+10% Speed", effect: "+10% Speed", desc: "Zombie attacks faster", icon: `${AB}ability_attackSpeedBuff.png` },
  powerBuff: { label: "+10% Damage", effect: "+10% Damage", desc: "Zombie hits harder", icon: `${AB}ability_powerBuff.png` },
  hitPointsBuff: { label: "+10% Life", effect: "+10% Life", desc: "Zombie is tougher", icon: `${AB}ability_hitPointsBuff.png` },
  heal: { label: "Heal", effect: "Heals an ally for 50% Power", desc: "Heal other zombies", icon: `${AB}ability_heal.png` },
  // ---- Tier 2 ----
  chivalry: { label: "Chivalry", effect: "+10% Damage/Life and +10% Speed to nearby Girl zombies", desc: "Girl zombies are stronger around you", icon: `${AB}ability_chivalry.png` },
  grace: { label: "Grace", effect: "+10% Damage/Life and +10% Speed to nearby Regular zombies", desc: "Regular zombies are stronger around you", icon: `${AB}ability_grace.png` },
  attachMini: { label: "Mini Buddy", effect: "One pre-deployment mini ram", desc: "Carry a mini zombie and ram the enemy (use before sending zombie)", icon: `${AB}ability_attachMini.png` },
  protect: { label: "Protect", effect: "Every other zombie takes 10% less damage", desc: "Shields the rest of your army, Headless included, but not itself. Each extra carrier blocks 10% of what still gets through", icon: `${AB}ability_protect.png` },
  tankHitPointsBuff: { label: "Fortitude", effect: "+10% Life to Headless zombies", desc: "Headless zombies are a little tougher", icon: `${AB}ability_tankHitPointsBuff.png` },
  // ---- Tier 3 ----
  laserBeam: { label: "Laser Beam", effect: "Automatic shots for 20% Power", desc: "Shoot a laser beam while you're walking!", icon: `${AB}ability_laserBeam.png` },
  stun: { label: "Random Stun", effect: "4% chance to stun for 1 second", desc: "Small chance to stun your target", icon: `${AB}ability_stun.png` },
  explode: { label: "Explode", effect: "One 10× area hit and 3-second stun; the zombie is destroyed", desc: "Zombie will explode and stun the enemy (use when fighting)", icon: `${AB}ability_explode.png` },
  bash: { label: "Bash", effect: "2.75× attack; 10-second recharge", desc: "Bashes the enemy when activated (use when fighting)", icon: `${AB}ability_bash.png` },
  turboSpeed: { label: "Turbo Walking Speed", effect: "2× walking speed", desc: "Zombie walks twice as fast", icon: `${AB}ability_turboSpeed.png` },
  ressurect: { label: "Resurrect", effect: "Revives one fallen zombie at full Life, once per fight, or when the fight ends; it returns with its one-use moves spent", desc: "Resurrect any zombie once", icon: `${AB}ability_ressurect.png` },
  // ---- Tier 4 (the ".Ver.2" upgrades of earlier abilities) ----
  zomBeam: { label: "Laser Beam Ver.2", effect: "Automatic laser at 2× the base firing rate", desc: "New and improved", icon: `${AB}ability_zomBeam.png` },
  doubleStrike: { label: "Double Strike", effect: "29% chance of a bonus strike", desc: "Small chance to hit twice", icon: `${AB}ability_doubleStrike.png` },
  explodeV2: { label: "Explode Ver.2", effect: "One 10× area hit and 3-second stun; hits bosses; the zombie is destroyed", desc: "Can hit and stun the boss (use when fighting)", icon: `${AB}ability_explodeV2.png` },
  bashV2: { label: "Smash", effect: "1.8× attack and 1-second stun; 10-second recharge", desc: "Smashes the enemy when activated (use when fighting)", icon: `${AB}ability_bashV2.png` },
  block: { label: "Block", effect: "1-second guard for all fielded zombies; 20% per blocker, up to 100%", desc: "Tap to guard all zombies in the battle area. Each active Block zombie adds 20% reduction; 12-second cooldown", icon: `${AB}ability_block.png` },
  healAOE: { label: "Heal All", effect: "50% Power to all injured zombies every 20 seconds", desc: "Heal all zombies every once in awhile", icon: `${AB}ability_healAOE.png` },
  // Green Flower Zombie (owner, 2026-12-26), in place of Heal: a Heal All that keeps coming.
  healBloom: { label: "Bloom", effect: "100% Power to all injured zombies every 3 seconds", desc: "Heal all zombies, again and again", icon: `${AB}ability_healAOE.png` },
  // ---- Prize-only (no group ladder holds these; see SPECIAL_ABILITIES) ----
  // Green Flower Zombie (owner, 2026-11-18): Resurrect with two charges. In battle it is
  // simply two Resurrects on one zombie — the strip's Resurrect count goes up by two.
  ressurectV2: { label: "Resurrect II", effect: "Revives two fallen zombies at full Life, one at a time, per fight, or when the fight ends; they return with their one-use moves spent", desc: "Resurrect any zombie, twice", icon: `${AB}ability_ressurect.png` },
  unwrapped: { label: "Unwrapped", effect: "The first time it falls, it gets back up at 50% Life; once per fight", desc: "Too stubborn to stay down", icon: `${AB}ability_ressurect.png` },
  lastLaugh: { label: "Treat", effect: "When it falls, every zombie heals 20% of its Life", desc: "Goes out with a treat for everyone", icon: `${AB}ability_healAOE.png` },
  // The Boss Zombie's three colour variants (owner, 2026-10-25): each trades both lasers
  // for a pair of its own, so the four Video Games elites play four different ways.
  rage: { label: "Rage", effect: "Below 50% Life: +25% Damage and +25% Speed", desc: "Gets angrier the more it is hurt", icon: `${AB}ability_powerBuff.png` },
  berserk: { label: "Berserk", effect: "+20% Damage; swinging costs it 5% of its own Life a second", desc: "Hits hard, hurts itself doing it", icon: `${AB}ability_bash.png` },
  shieldBar: { label: "Shield Bar", effect: "Gains a shield of 2% of its Life every second on the field, up to its full Life", desc: "A blue bar that soaks hits before its Life does", icon: `${AB}ability_protect.png` },
  support: { label: "Support", effect: "Takes 10% of every blow aimed at the front zombie", desc: "Shoulders some of the front line's punishment", icon: `${AB}ability_tankHitPointsBuff.png` },
  phase: { label: "Phase", effect: "The first time it would fall, it drops to 1 Life and can't be hurt for 3 seconds; once per fight", desc: "Blinks out of the killing blow", icon: `${AB}ability_ressurect.png` },
  teleport: { label: "Teleport", effect: "Appears at its place in the line the moment it deploys, past any wall", desc: "Skips the walk", icon: `${AB}ability_turboSpeed.png` },
  // Medusa Zombie (owner, 2026-11-05): her two looks, each spent the moment she deploys.
  stoneGaze: { label: "Stone Gaze", effect: "On deploy, turns the first enemy it sees to stone for 2 seconds", desc: "One look and they freeze", icon: `${AB}ability_stun.png` },
  // Green Flower Zombie (owner, 2026-11-11): the Omni-Farmer prize, a garden zombie that
  // can never be lost. Settled AFTER the fight (BattleSim.outcome, endless.ts), so it
  // still falls in battle — it just never stays down.
  boundlessVitality: { label: "Boundless Vitality", effect: "If it falls, it gets back up when the fight is over, between Endless floors too; it is never lost", desc: "Can't stay dead", icon: `${AB}ability_ressurect.png` },
  // The Christmas zombies (owner, 2026-12-11).
  slayRide: { label: "Slay Ride", effect: "Once per fight: rides in on his sleigh with up to 4 waiting Reindeer zombies, all deployed together", desc: "Harness the reindeer (use before sending zombie)", icon: `${AB}ability_slayRide.png` },
  naughtyList: { label: "Naughty List", effect: "+25% Damage to bosses, Epic Bosses included", desc: "He knows which bosses have been bad", icon: `${AB}ability_naughtyList.png` },
  stampede: { label: "Stampede", effect: "The first 5 hits after deploying do triple damage", desc: "Charges in antlers first", icon: `${AB}ability_stampede.png` },
  herd: { label: "Herd", effect: "+10% Damage for each other Reindeer zombie deployed", desc: "Stronger together", icon: `${AB}ability_herd.png` },
  petrify: { label: "Petrify", effect: "On deploy, turns a boss on its perch to stone for 5 seconds; a boss can't be frozen again for 20 seconds", desc: "Stops the boss in its tracks", icon: `${AB}ability_block.png` },
};

// ---------------------------------------------------------------------------
// Ability tiers (t1-t4) — the REAL game structure (user-supplied, 2026-07-06)
// ---------------------------------------------------------------------------
// A zombie shows its group's ability for slots 1..(its colour-class rank): Green=1,
// Blue=1-2, Red=1-3, Silver/"Combined"+ = 1-4. Which ability a unit gets in each slot is
// fixed by its group (GROUP_ABILITIES), not random. A slot works from the farm's Life Force
// level (slot k from level k, lifeForce.ts abilitySlotUnlocked); a locked slot shows a
// padlock naming the Life Force it needs. This REPLACED the original "beat the tier's
// invasion boss" gate (ruleset 70) — TIER_BOSS below is now only the tier's boss name.

/** Which invasion boss must be beaten (its raid won) to unlock a tier's pool. */
export const TIER_BOSS: Record<number, string> = {
  1: "Old McDonnell",
  2: "the Lawyers",
  3: "the Pirates",
  4: "the Ninjas",
};

/** Highest ability tier that exists (Silver/"Combined" zombies see all of these). */
export const MAX_ABILITY_TIER = 4;

/** ABILITY_POOL keys grouped by tier. Every pool key appears exactly once. */
export const ABILITY_TIER: Record<number, string[]> = {
  1: ["buffAllStats", "attackSpeedBuff", "powerBuff", "hitPointsBuff", "heal", "healBloom"],
  2: ["chivalry", "grace", "attachMini", "protect", "tankHitPointsBuff", "boundlessVitality", "slayRide"],
  3: ["laserBeam", "stun", "explode", "bash", "turboSpeed", "ressurect", "unwrapped", "rage", "shieldBar", "teleport", "stampede"],
  4: ["zomBeam", "doubleStrike", "explodeV2", "bashV2", "block", "healAOE", "lastLaugh", "berserk", "support", "phase", "ressurectV2", "naughtyList", "herd"],
};

/** The tier an ability belongs to (0 if it isn't assigned to any tier). */
export function abilityTierOf(key: string): number {
  for (let t = 1; t <= MAX_ABILITY_TIER; t++) {
    if (ABILITY_TIER[t].includes(key)) return t;
  }
  return 0;
}

// Each zombie GROUP's ability per tier (index 0 = t1 … index 3 = t4). A unit shows
// the abilities for tiers 1..(its colour-class rank), so it never has more than 4.
// `null` = the group has no ability at that tier (Small only gains one at t3/t4, so
// mini abilities appear on Red-and-up). Every ABILITY_POOL key is used exactly once.
export const GROUP_ABILITIES: Record<string, (string | null)[]> = {
  //         t1               t2                  t3            t4
  Regular:  ["buffAllStats",  "chivalry",         "laserBeam",  "zomBeam"],
  Female:   ["attackSpeedBuff", "grace",          "stun",       "doubleStrike"],
  Headless: ["hitPointsBuff", "protect",          "turboSpeed", "block"],
  Large:    ["powerBuff",     "attachMini",       "bash",       "bashV2"],
  Garden:   ["heal",          "tankHitPointsBuff", "ressurect", "healAOE"],
  Small:    [null,            null,               "explode",    "explodeV2"],
};

/** The ability key a group has at `tier` (1..4), or null if it has none there. */
export function groupAbilityAt(group: string, tier: number): string | null {
  return GROUP_ABILITIES[group]?.[tier - 1] ?? null;
}

// Named unique zombies override their group's ability set. The Crazy zombie
// (user-confirmed 2026-07-07) carries +5% All Stats, Chivalry, Random Stun, and
// Double Strike — one per tier (t1..t4), gated by those tiers' bosses.
//
// The five invasion/epic PAIRS below were reclassed by the owner on 2026-09-08. Each
// pair takes its new group's ladder with ONE slot swapped, so the card, the unlock gate
// and the sim all read the same four keys:
//   - Dr. Zombie / Omega Dr. Zombie are GARDEN healers whose tier-3 move is Laser Beam
//     Ver.2 instead of Resurrect. It is a TIER-4 ability sitting in the tier-3 slot, so
//     it opens with that SLOT, at Life Force level 3 (the gate is the slot, not the
//     ability's own tier, abilityTierOf). In the sim a
//     Garden fires its laser from the support station while it heals, but only while
//     another zombie is ahead of it (BattleSim.zombieAhead) — see replay.ts v50.
//   - Zombie Bot / Omega Zombie Bot are HEADLESS with Laser Beam in place of Turbo.
//   - MerZombie / Poseidon are LARGE (brutes) with Random Stun in place of Bash.
//   - Ninjombie / Master Ninjombie stay REGULAR with Turbo Walking Speed and Double
//     Strike in place of the two lasers.
//   - Proto Zombie / Zombug are Minis (group Small) with the Small ladder's empty tiers
//     1-2, but Resurrect (tier 3) and Smash (tier 4) in place of the two Explodes — the
//     ONLY Resurrect outside the Garden family, which is why BattleSim.canResurrect keys
//     off the ability rather than the body (v51).
export const SPECIAL_ABILITIES: Record<string, (string | null)[]> = {
  //                          t1                t2                   t3            t4
  ZombieActorRegularCrazy:   ["buffAllStats",   "chivalry",          "stun",       "doubleStrike"],
  ZombieActorDrZombie:       ["heal",           "tankHitPointsBuff", "zomBeam",    "healAOE"],
  ZombieActorOmegaDrZombie:  ["heal",           "tankHitPointsBuff", "zomBeam",    "healAOE"],
  ZombieActorZombieBot:      ["hitPointsBuff",  "protect",           "laserBeam",  "block"],
  ZombieActorOmegaZombieBot: ["hitPointsBuff",  "protect",           "laserBeam",  "block"],
  ZombieActorMerZombie:      ["powerBuff",      "attachMini",        "stun",       "bashV2"],
  ZombieActorPoseidon:       ["powerBuff",      "attachMini",        "stun",       "bashV2"],
  ZombieActorNinjombie:      ["buffAllStats",   "chivalry",          "turboSpeed", "doubleStrike"],
  ZombieActorMasterNinjombie:["buffAllStats",   "chivalry",          "turboSpeed", "doubleStrike"],
  ZombieActorProto:          [null,             null,                "ressurect",  "bashV2"],
  ZombieActorZombug:         [null,             null,                "ressurect",  "bashV2"],
  // Green Flower Zombie (owner, 2026-11-11; reworked 2026-11-18 after "too weak" reports):
  // Bloom, Boundless Vitality, Fortitude (the Headless aura) and Resurrect II in place of the
  // Garden ladder's Resurrect + Heal All. Boundless Vitality stays in slot 2 — owner ruling
  // 2026-11-11 that it keeps the Life Force level-2 gate. Stats are unchanged (owner).
  // 2026-12-26: Bloom (every injured zombie, every few seconds) replaces the single Heal.
  ZombieActorGardenTier3GreenFlower: ["healBloom", "boundlessVitality", "tankHitPointsBuff", "ressurectV2"],

  // ---- The 2026-09-24 reshuffle (docs/ABILITY_IDEAS.md) --------------------------
  // Fifteen prize zombies are group Regular and so ran the IDENTICAL stock ladder
  // (buffAllStats / chivalry / laserBeam / zomBeam) — mechanically the same zombie in
  // different art. Each entry below moves ONE scarce ability onto a body that cannot
  // normally hold it, which is what the 50-51 reclass did and what players liked.
  //
  // The gate is the SLOT (Life Force level k opens slot k), not the ability's own tier
  // (abilityTierOf), so a tier-2 ability parked in the tier-3 slot opens with slot 3.
  // Slots open in order, so no card can show a padlock ladder that runs backwards;
  // `specialAbilities.test.ts` pins that for the whole table.
  //
  //   - Captain / Admiral are a LINE COMMANDER: a plain body carrying four stacking
  //     support auras and no attack ability of its own. All four are tier-2, so they
  //     unlock together at the Lawyers rather than laddering — this zombie arrives
  //     fully formed. Note Protect does not shield its own carrier (protectReduction),
  //     and that Large/Small/Garden can only ever receive the Protect half: all three
  //     stat auras are hard-keyed to Regular/Female/Headless in refreshTeamAuras.
  //   - Old McZombie trades BOTH lasers for a Headless aura and the army heal. Stats
  //     are deliberately UNCHANGED. There is no dead window: stock it would gain its
  //     first laser at the Pirates, whereas Fortitude lands at the Lawyers — strictly
  //     earlier — so the damage loss and the support gain arrive together.
  //   - Forest Zombie is the first non-Garden single-target healer. `heal` is tier 1,
  //     so it works from Old McDonnell onward, and it eases the all-Garden deadlock by
  //     being a healer that is also a fighter. Its nominal HP/s is high (45 a cast on
  //     the 2.0/dex attack cadence) but its UPTIME is not: see the gap rule in
  //     BattleSim.healSuppressed — a Garden never fights and so heals ~always, while
  //     this one only heals in the gaps and on its walk-in.
  //   - Brock Coley keeps its glass-cannon stat line (str 46 / con 8) and swaps both
  //     lasers for the same Headless aura plus Bash. Sustained damage for burst.
  //     Rocky Rhino pays it at BOTH rung 5 and rung 10, so a player can hold two.
  //   - Zastronaut / Cozmonaut swap the walking laser for Turbo. Both are tier 3, so
  //     the unlock is unchanged. Turbo also beats boss throws: leadVelocity caps how
  //     far a throw leads its target, so a fast zombie outruns the shot.
  ZombieActorCaptain:        ["grace",          "chivalry",          "tankHitPointsBuff", "protect"],
  ZombieActorAdmiral:        ["grace",          "chivalry",          "tankHitPointsBuff", "protect"],
  ZombieActorOldMcZombie:    ["buffAllStats",   "chivalry",          "tankHitPointsBuff", "healAOE"],
  ZombieActorForest:         ["heal",           "grace",             "stun",       "doubleStrike"],
  ZombieActorBrockColey:     ["buffAllStats",   "chivalry",          "tankHitPointsBuff", "bash"],
  ZombieActorZastronaut:     ["buffAllStats",   "chivalry",          "turboSpeed", "zomBeam"],
  ZombieActorZosmonaut:      ["buffAllStats",   "chivalry",          "turboSpeed", "zomBeam"],
  // ---- Halloween's prizes (owner, 2026-10-24) -------------------------------------
  //   - JackoZombie is a Regular that carries a Mini's Explode Ver.2 (it hits the boss)
  //     and TREAT (key `lastLaugh`): whenever it falls — blown up by its own fuse included — every
  //     zombie heals 20% of its Life. Exploding is a planned sacrifice that pays twice.
  //   - Zcarecrow is a brute that guards the line: Block (a Headless move) in place of
  //     Bash, keeping Mini Buddy and the stunning Smash.
  //   - The Mummy (elite prize) is UNWRAPPED: the first killing blow of a fight leaves it
  //     standing at 50% Life, once. Random Stun takes the other laser's slot.
  ZombieActorRegular2Tier5:  ["buffAllStats",   "chivalry",          "explodeV2",  "lastLaugh"],
  ZombieActorLarge2Tier5:    ["powerBuff",      "attachMini",        "block",      "bashV2"],
  ZombieActorMummy:          ["buffAllStats",   "chivalry",          "unwrapped",  "stun"],
  // ---- The Boss Zombie's colour variants (owner, 2026-10-25) ------------------------
  // Each is an uncommon roll of the Boss Zombie's own drop (zombieDrops.ts) and a
  // sidegrade of the Vagabond, so each keeps the stock t1-t2 and swaps BOTH lasers:
  //   - Omega (red) is a glass cannon: Rage below half Life, and Berserk, whose swings
  //     cost it its own Life — which is what drives it into Rage. Without a healer it
  //     kills itself.
  //   - Mega (blue) is a tank in a Regular body: a Shield Bar that refills on the field
  //     and Support, which takes a tenth of every blow aimed at the front zombie.
  //   - Secret (silver) is fast and slippery: Teleport skips the walk in (and the walls on
  //     it), and Phase cheats one death.
  ZombieActorRegularOmegaBoss:  ["buffAllStats", "chivalry",          "rage",       "berserk"],
  ZombieActorRegularMegaBoss:   ["buffAllStats", "chivalry",          "shieldBar",  "support"],
  ZombieActorRegularSecretBoss: ["buffAllStats", "chivalry",          "teleport",   "phase"],
  // ---- Medusa Zombie (owner, 2026-11-05): a Girl Zombie whose stare does the work ------
  // Stone Gaze takes Random Stun's slot (it is her stun, sure instead of 4%) and Petrify
  // takes Double Strike's, so the boss freeze is her capstone at Life Force 4.
  ZombieActorMedusa:            ["attackSpeedBuff", "grace",          "stoneGaze",  "petrify"],
  // ---- Christmas (owner, 2026-12-11) ------------------------------------------------
  // Zanta is the one you bring ONE of: he carries the Reindeer in (Slay Ride takes Mini
  // Buddy's slot) and hunts the boss. The Reindeer family trades both lasers for a charge
  // (Stampede) and a reason to field several (Herd). The recolours share their kit exactly;
  // only their stats differ.
  ...Object.fromEntries(ZANTA_KEYS.map((key) => [key, ["powerBuff", "slayRide", "bash", "naughtyList"]])),
  ...Object.fromEntries(REINDEER_KEYS.map((key) => [key, ["buffAllStats", "chivalry", "stampede", "herd"]])),
};

/** The ability a specific unit has at `tier`: a named-unique override if any,
 *  else its group's ability. Key may be undefined (falls back to the group). */
export function unitAbilityAt(key: string | undefined, group: string, tier: number): string | null {
  const special = key ? SPECIAL_ABILITIES[key] : undefined;
  return special ? special[tier - 1] ?? null : groupAbilityAt(group, tier);
}

// Veterancy: a zombie ranks up each invasion it SURVIVES — a 6-rung ladder
// (user-confirmed 2026-07-07): Newbie (base) → Veteran 1..4 → Master, one rank per
// battle so Master is reached at the 5th. Each rung grants +5% to all stats
// (Master = +25%).
//
// `survivals` is the OwnedZombie.invasions counter, which the raid code increments
// only for units that live through a battle — so invasions == survived invasions
// today. When permanent casualties + a separate participation counter land, key
// this off the survivals count specifically.
// "Legend" is above the ladder every account has: clearing Endless Tier 7 opens it
// (raid/endlessPerks.ts), so an account's own ceiling is MAX_VET_RANK + its perk.
export const VET_RANKS = ["Newbie", "Veteran 1", "Veteran 2", "Veteran 3", "Veteran 4", "Master", "Legend"];
export const MAX_VET_RANK = 5; // Master: the ceiling every account has
// Battles (survived invasions) required to REACH each rank — one per battle.
export const VET_THRESHOLDS = [0, 1, 2, 3, 4, 5, 6];

/** The signed-in account's veterancy ceiling (client display). Fights pass their own. */
export function accountMaxVetRank(): number {
  return MAX_VET_RANK + accountEndlessPerks().vetRanks;
}
/** Per-rank stat bonus (+5% of base per rank). */
export const VET_STAT_STEP = 0.05;

/** Rank level from survived-invasion count (highest rank whose threshold is met), up to
 *  `maxRank`: Master (5) for most accounts, Legend (6) past Endless Tier 7. Display reads
 *  the signed-in account's ceiling; a fight passes the fighting account's explicitly. */
export function veterancyLevel(survivals: number, maxRank = accountMaxVetRank()): number {
  let level = 0;
  for (let i = 0; i < VET_THRESHOLDS.length && i <= maxRank; i++) {
    if (survivals >= VET_THRESHOLDS[i]) level = i;
  }
  return level;
}

/** Rank name for a survived-invasion count. */
export function veterancy(survivals: number, maxRank = accountMaxVetRank()): string {
  return VET_RANKS[veterancyLevel(survivals, maxRank)];
}

/** All-stats multiplier from veterancy (1.0 at Newbie … 1.25 at Master, 1.30 at Legend). */
export function veterancyMultiplier(survivals: number, maxRank = accountMaxVetRank()): number {
  return 1 + VET_STAT_STEP * veterancyLevel(survivals, maxRank);
}
