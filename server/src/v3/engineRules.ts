// The rules every gameplay command shares: the catalog lookups, capacity and ownership
// checks, harvest rewards, quest events and periodic quests, and the refusal shape.
// Split out of engine.ts, which keeps the command dispatch.

import type { BalanceProjection, CommandResult, FarmPlotProjection, GameplayProjection, QuestProjection, RosterUnitProjection } from "../../../src/net/protocol";
import plantRows from "../../../public/assets/plants.json";
import zombieRows from "../../../public/assets/zombies.json";
import farmerRows from "../../../public/assets/farmer.json";
import petRows from "../../../public/assets/pets/catalog.json";
import objectRows from "../../../public/assets/placeables.json";
import { boostKeyForName, MAX_STACK } from "../boostCatalog";
import { cropEcon } from "../catalog";
import { dropEcon } from "../raidLootCatalog";
import { XP_THRESHOLDS, levelForXp } from "../levels";
import { BASE_SHED_SLOTS, lifeForceKeysOf, lifeForceOf } from "../objectCatalog";
import { cropMutationChance, farmLifeForce, fertilizedCropPayout, harvestFails, lifeForceLevel, zombieHarvestTier } from "../../../src/lifeForce";
import { QUEST_DEFINITIONS, QUEST_REWARD } from "../questCatalog";
import { MAX_FARM_SIZE } from "../shopCatalog";
import { endlessPerksFor } from "../../../src/raid/endlessPerks";
import { zombieCropEcon } from "../zombieCropCatalog";
import { activeBonusHeadId, farmerGold } from "../../../src/farmer";
import { resolveCropMutations, plotsTouch } from "../../../src/zombie/cropMutations";
import { createCombineRandom, selectCombineSpecies } from "../../../src/zombie/combineSpecies";
import { harvestXp } from "../../../src/farmRewards";
import placeableRows from "../../../public/assets/placeables.json";
import type { EpicBossDef } from "../../../src/epicBoss/types";
import { christmasOn, epicRunEndsAt, holidayDecorPlaced, HOLLY_CROP_KEY } from "../../../src/christmasEvent";
import { FESTIVE_FOUL_OWL, epicBossById, epicBossHp, epicBossUnlockLevel } from "../../../src/epicBoss/catalog";
import { bossForFavoriteCrop, luresEpicBoss } from "../../../src/epicBoss/favoriteCrops";
import { reopenEpicQuests } from "../../../src/epicBoss/rewards";
import { questSubjectMatches } from "../../../src/quest/matching";
import { almanacZombieCount, applyGauges, hasGauges, requirementsMet, uniquePlacedItems, type QuestGauges } from "../../../src/quest/questProgress";
import { almanacSpeciesTest } from "../../../src/quest/omniFarmer";
import { refreshPeriodicState, xpToNextLevel } from "../../../src/quest/periodic/generate";
import type { PeriodicQuestState } from "../../../src/quest/periodic/types";
import { objectQuestAliases } from "../../../src/quest/objectVariants";
import { questInSeason } from "../../../src/decorThemes";
import { combineSubject, combineSubjectAliases, mutantSubjectIndex, unitQuestSubjects, unitSubjectAliases } from "../../../src/quest/mutantSubjects";
import { encodeReceivedZombie, parseReceivedZombie } from "../../../src/zombie/receivedReward";

/** How many objects one farm may own — placed AND stored, decor included (the name
 *  predates decor going through the same document). Raised 512 -> 1024 on 2026-09-22, 1024 -> 1224 on 2026-11-30.
 *
 *  Everything that has to move with this number reads it rather than repeating it:
 *  the presentation blob's object-layout bound and its byte ceiling (see
 *  MAX_PRESENTATION_BYTES in server/src/index.ts) and the graveyard read in db.ts.
 *  What does NOT scale automatically is client paint order — src/depthSort.ts runs an
 *  O(n^2) toposort over the whole entity layer on any frame a footprint moves — so a
 *  further raise wants a frame-time measurement on a fully decorated farm first. */
export const MAX_FUNCTIONAL_OBJECTS = 1224;

/** The only shape a CLIENT-proposed object instance id may take. Every path that lets
 *  the client name an object it is creating runs its id through this; anything else is
 *  replaced with a server-minted one. Ids reach other players through farm visits and
 *  are used as keys throughout the client, so the document must never carry an
 *  arbitrary 128-character string just because a command field was typed `string`. */
export const CLIENT_INSTANCE_ID = /^[A-Za-z0-9_-]{1,80}$/;
/** How many UNENSHRINED fallen zombies an account keeps. Oldest are dropped, so the
 *  losses a player is most likely to still want a statue for survive. Zombies already
 *  standing on one are never counted or dropped — a memorial is permanent, and the
 *  cap exists to bound a list nobody is looking at, not to erase a monument.
 *  Mirrored by MAX_REMEMBERED_FALLEN on the client. */
export const MEMORIAL_GRAVEYARD_CAP = 60;
/** SQL literal that empties a spent fight config, for interpolation into an UPDATE
 *  that is already setting `finished_at`. The pinned config of a raid or Epic Boss
 *  encounter is by far the largest thing this server stores — ~14 KB a session, and
 *  56% of the whole database at beta volume — but it is read exactly once, by the
 *  finish path, and only while `finished_at IS NULL`: a settled session answers from
 *  `result_json`, and an already-finished one answers 409. Neither reads it again, so
 *  every path that finishes a session drops it in the same statement. That makes the
 *  30-day purge a backstop rather than the only thing bounding these tables.
 *
 *  Clearing it can only ever race with a live read, and that fails closed: `{}` parses
 *  but does not survive the playerUnits/enemyUnits shape check, so the session closes
 *  as `bad_session_config` instead of settling on an empty fight.
 *
 *  NOT for pvp_sessions_v3 — a PvP config outlives its fight on purpose, so the
 *  defender can re-simulate the attack on their farm (see migration 0055). */
export const CONFIG_SPENT = "'{}'";
export const PLOT_SIZE = 4;
/** How many plots the LARGEST farm on the ladder holds — plots are PLOT_SIZE square
 *  and may not overlap, so a size-N farm fits floor(N / PLOT_SIZE) of them per side.
 *
 *  DERIVED, never a literal. It used to be hard-coded at 225, which was exactly right
 *  for the 60x60 farm that was then the top tier and became a trap the moment 70x70
 *  was added: the farm grew, the cap did not, and the last 64 plots of a 1,250,000-gold
 *  upgrade could never be plowed — every attempt rejected `farm_full` and rolled back.
 *  `validCoord` already keeps a plot inside the account's OWN farm, so this is the
 *  ceiling across every farm size rather than a per-account limit. */
export const MAX_FARM_PLOTS = Math.floor(MAX_FARM_SIZE / PLOT_SIZE) ** 2;
export const GROW_GRACE_MS_V3 = 15_000;
export const PLOW_COST_V3 = 10;

interface ObjectRule {
  name: string;
  /** Base tile this row recolours (see quest/objectVariants). */
  variantOf?: string;
  /** Seasonal label; absent = evergreen (see src/decorThemes). */
  theme?: string;
  category: string;
  armyMax: number;
  storageSlots: number;
  zombieSlots: number; // Mausoleum zombie-storage capacity (0 for everything else)
  growMs: number;
  harvestValue: number;
  zombiePot?: boolean;
}

interface NamedRule { name: string }
interface ZombieRule extends NamedRule {
  key: string;
  mutation?: number;
  rewardOnly?: boolean;
  tier?: number;
  category?: string;
  group?: string;
  className?: string;
}

export const plantNames = new Map((plantRows as (NamedRule & { key: string })[]).map((r) => [r.key, r.name]));
const zombieRules = zombieRows as ZombieRule[];
export const zombieNames = new Map(zombieRules.map((r) => [r.key, r.name]));
const isAlmanacSpecies = almanacSpeciesTest(zombieRules);

/** The gauge readings (src/quest/questProgress.ts) for this account as it stands.
 *  `almanacDiscovered` is the presentation blob's `almanac.discovered` — client-authored,
 *  the only place the Almanac lives (see server/src/index.ts). It trails the roster by one
 *  presentation save, so the species in the roster are counted alongside it. Trusting it here is a
 *  deliberate, bounded choice: a forged Almanac can only skip one objective of a quest
 *  whose reward is the RIGHT to buy land at full price, on the forger's own farm. */
export function questGaugesOf(
  state: MutableGameplayState, almanacDiscovered: unknown, giftsSent?: number
): QuestGauges {
  return {
    hollyHarvested: state.hollyHarvested ?? 0,
    giftsSent,
    holidayDecorPlaced: holidayDecorPlaced(
      state.objects.objects.map((o) => ({ key: o.catalogKey, placed: o.status === "placed" })),
      (key) => decorThemes.get(key),
    ),
    uniqueItemsPlaced: uniquePlacedItems(state.objects.objects.map((o) => ({
      key: o.catalogKey, placed: o.status === "placed",
    }))),
    almanacZombies: almanacZombieCount(
      almanacDiscovered, isAlmanacSpecies, state.roster.map((unit) => unit.key)),
  };
}
const decorThemes = new Map((placeableRows as Array<{ key: string; theme?: string }>).map((p) => [p.key, p.theme]));
const zombieMutations = new Map(zombieRules.map((r) => [r.key, r.mutation ?? 0]));
const zombieRuleByKey = new Map(zombieRules.map((r) => [r.key, r]));
// Mutation bit -> Market mutant species name, so a zombie that grew its mutation in
// the field still satisfies the quests that name the bought mutant (quest 55/56).
export const mutantSubjects = mutantSubjectIndex(zombieRules);

/** Every quest identity of a roster unit: its species name plus each mutant species
 *  its carried mutations make it equivalent to. */
function unitSubjects(unit: { key: string; mutation?: number }): string[] {
  return unitQuestSubjects(
    zombieNames.get(unit.key) ?? unit.key,
    unit.mutation ?? 0,
    mutantSubjects
  );
}

/** The Zombie Pot's "combined" event. Its subject is the two parents' species names
 *  sorted and joined; the aliases cover every pairing their mutations also stand for,
 *  so quest 56 accepts two field-mutated Regular Zombies as a Carrot + Tomato pair. */
export function combinerCombined(
  a: { key: string; mutation?: number },
  b: { key: string; mutation?: number }
): QuestEvent {
  const [subjectsA, subjectsB] = [unitSubjects(a), unitSubjects(b)];
  return {
    type: "kCombinerCombinedNotification",
    subject: combineSubject(subjectsA[0], subjectsB[0]),
    aliases: combineSubjectAliases(subjectsA, subjectsB),
  };
}

/** Coloured graves this farm has placed. They gate the matched-pair colour ladder
 *  (Green -> Blue -> Red) exactly as they gate planting that class on the client, so
 *  the authoritative result can never award a colour the player has not unlocked. */
const COLOR_GRAVE_KEYS = {
  Blue: "gravestoneBlue",
  Red: "gravestoneRed",
  Silver: "gravestoneSilver",
  Obsidian: "gravestoneObsidian",
} as const;

function hasColorGrave(
  state: MutableGameplayState,
  color: "Blue" | "Red" | "Silver" | "Obsidian"
): boolean {
  const key = COLOR_GRAVE_KEYS[color];
  return state.objects.objects.some(
    (object) => object.status === "placed" && object.catalogKey === key
  );
}

/** Use the same slot-1 species, permanent-special, colour-ladder and rare-promotion
 * rules as the timed client Zombie Pot. `legacy` is a job started before this pot
 * recorded its slot 1 (see selectCombineSpecies). */
export function combinedSpecies(
  state: MutableGameplayState,
  a: RosterUnitProjection,
  b: RosterUnitProjection,
  playerLevel: number,
  legacy = false
): string | null {
  const ar = zombieRuleByKey.get(a.key);
  const br = zombieRuleByKey.get(b.key);
  return selectCombineSpecies(
    {
      key: a.key, tier: ar?.tier, group: ar?.group, className: ar?.className,
      isMutant: ar?.category === "mutant", isSpecial: ar?.category === "special",
    },
    {
      key: b.key, tier: br?.tier, group: br?.group, className: br?.className,
      isMutant: br?.category === "mutant", isSpecial: br?.category === "special",
    },
    playerLevel,
    createCombineRandom(a.id, b.id),
    (color) => hasColorGrave(state, color),
    legacy
  );
}

/** Catalog mutation guaranteed by a market-mutant species (0 for ordinary units). */
export function zombieDefaultMutation(key: string): number {
  return zombieMutations.get(key) ?? 0;
}
export const objectRules = new Map(
  (objectRows as (ObjectRule & { key: string })[]).map((r) => [r.key, {
    ...r,
    zombiePot: r.key === "zombieCombiner",
  }])
);
/** Recolour siblings a bought object also answers to, so "buy a Fence" counts a
 *  Blue Fence. Must match the client's own map or the two disagree on progress. */
export const objectAliases = objectQuestAliases(objectRows as (ObjectRule & { key: string })[]);
/** The Mausoleum upgrade ladder, cheapest tier first. Each tier is its own catalog
 *  key worth five more zombie slots, and its price is the INCREMENTAL cost of that
 *  step — so the ladder must be climbed one rung at a time (see object.upgrade) or
 *  the later tiers would be reachable for a fraction of their intended cost. */
const mausoleumTiers = [...objectRules.entries()]
  .filter(([, rule]) => (rule.zombieSlots ?? 0) > 0)
  .map(([key, rule]) => ({ key, slots: rule.zombieSlots }))
  .sort((a, b) => a.slots - b.slots);
/** Slots of the only Mausoleum tier that can be BOUGHT (the rest are upgrades). */
export const baseMausoleumSlots = mausoleumTiers[0]?.slots ?? 0;
/** The tier that follows a building with `slots` capacity (undefined at the top). */
export const nextMausoleumTier = (slots: number) => mausoleumTiers.find((tier) => tier.slots > slots);
/** The shed ladder, smallest first, read from the catalog so that a change to what a rung
 *  holds cannot leave the one-rung rule behind. */
const shedTiers = [...objectRules.entries()]
  .filter(([, rule]) => (rule.storageSlots ?? 0) > 0)
  .map(([key, rule]) => ({ key, slots: rule.storageSlots ?? 0 }))
  .sort((a, b) => a.slots - b.slots);
/** The Zombie Warehouse's capacity: the sheds above it are its expansion ladder. */
export const WAREHOUSE_SLOTS = objectRules.get("storage09")?.storageSlots ?? 0;
/** The shed one rung above a building with `slots` capacity (undefined at the top). */
export const nextShedTier = (slots: number) => shedTiers.find((tier) => tier.slots > slots);

/** The Memorial Statue: the one functional object bought in quantity, sellable, and
 *  able to hold a fallen zombie. Keyed off the catalog so the rule follows the item
 *  rather than being spelled out at every site that has to know about it. */
export const isMemorial = (catalogKey: string) => catalogKey === "memorialStatue";

/** Take whoever stands on statue `instanceId` back off it. Returns false when the
 *  plinth was already bare, which is what makes memorial.clear reject a no-op.
 *
 *  `now` stamps `releasedAt`, which is what the graveyard's cap orders by from here
 *  on: a player enshrines a memorable — and so usually OLD — loss, and ranking it by
 *  `diedAt` on the way back would drop it straight off the end of a busy farm's list.
 *  It rejoins at the top and ages out behind the next MEMORIAL_GRAVEYARD_CAP losses. */
export function releaseMemorial(
  state: MutableGameplayState, instanceId: string, now: number
): boolean {
  const occupant = (state.fallen ?? []).find((f) => f.memorialObjectId === instanceId);
  if (!occupant) return false;
  occupant.memorialObjectId = undefined;
  occupant.releasedAt = now;
  return true;
}

/** Trim a client-supplied memorial name to the same rule the roster uses (24 code
 *  points, no control characters). Returns null when nothing usable is left, which
 *  keeps whatever name the row already had. */
export function memorialName(raw: string | undefined): string | null {
  if (typeof raw !== "string") return null;
  // Filtered by code point rather than by regex so the source carries no literal
  // control characters of its own.
  const printable = [...raw].filter((ch) => {
    const code = ch.charCodeAt(0);
    return code >= 0x20 && code !== 0x7f;
  }).join("").replace(/\s+/g, " ").trim();
  const cleaned = [...printable].slice(0, 24).join("");
  return cleaned || null;
}

export const farmerHeads = new Map(farmerRows.heads.map((head) => [head.id, head]));
/** The head supplying bonuses: the pinned one, else whichever is being worn. */
export const bonusHeadOf = (state: { farmerHeadId: number; farmerBonusHeadId?: number | null }) =>
  activeBonusHeadId(state.farmerHeadId, state.farmerBonusHeadId);
export const freeFarmerHeads = farmerRows.heads.filter((head) => !head.cost).map((head) => head.id);
export const pets = new Map(petRows.pets.map((pet) => [pet.key, pet]));

export interface MutableGameplayState extends GameplayProjection {}

export interface EngineOptions {
  /** Gifts this account has sent during the Christmas event (Holiday Cheer), when the caller
   *  looked it up. Absent leaves the quest's last count alone. */
  giftsSent?: number;
  now: number;
  random?: () => number;
  id?: () => string;
  /** Seeds the daily/weekly quest roll, so two farms are not handed the same board on
   *  the same day. Optional only so the many unit tests that drive the engine directly
   *  need not invent one — every real call site passes the account id. */
  accountId?: string;
  /** The Almanac discovery map (presentation `almanac.discovered`), read lazily for the
   *  Omni-Farmer gauge. Absent → no Almanac entries. */
  almanacDiscovered?: () => unknown;
}

export interface EngineResult {
  state: MutableGameplayState;
  results: CommandResult[];
  questChanges: { questId: string; counts: number[]; completed: boolean }[];
  createdZombieIds: string[];
  farmChanged: boolean;
  objectChanged: boolean;
  questChanged: boolean;
  periodicChanged: boolean;
  balanceBefore: BalanceProjection;
}

/** `aliases` are extra subjects this same event answers to (mutation identities);
 *  they never add a second increment. See src/quest/mutantSubjects. */
export interface QuestEvent { type: string; subject: string; aliases?: string[] }

export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export const plotKey = (oc: number, or: number): string => `${oc}:${or}`;
// Client plots are free-placed 4x4 footprints; their origin is not grid-snapped to a
// multiple of four. Only integer coordinates and containment within the farm matter.
export const validCoord = (n: number, size: number): boolean =>
  Number.isInteger(n) && n >= 0 && n + PLOT_SIZE <= size;

export function overlapsExistingPlot(
  plots: Record<string, FarmPlotProjection>,
  oc: number,
  or: number
): boolean {
  return Object.keys(plots).some((key) => {
    const [otherC, otherR] = key.split(":").map(Number);
    if (otherC === oc && otherR === or) return false;
    return oc < otherC + PLOT_SIZE && oc + PLOT_SIZE > otherC &&
      or < otherR + PLOT_SIZE && or + PLOT_SIZE > otherR;
  });
}

export function isRipe(plot: Extract<FarmPlotProjection, { state: "planted" }>, now: number): boolean {
  return now - plot.plantedAt >= Math.max(0, plot.growMs - GROW_GRACE_MS_V3);
}

/** How many ITEMS the account's shed holds. Derived from the placed shed's tier, with
 *  the free starter Shabby Shed as the floor — the same rule the client's own cap uses
 *  (see `itemCap` in main.ts), so this can only ever refuse what the client refuses.
 *
 *  A shed cannot itself be put away (`object.status` rejects any storageSlots object),
 *  so "placed" and "owned" are the same set here; reading the tier rather than a stored
 *  number is what stops an edited client declaring its own capacity. */
export function shedCapacity(state: MutableGameplayState): number {
  let cap = BASE_SHED_SLOTS;
  for (const obj of state.objects.objects) {
    if (obj.status !== "placed") continue;
    cap = Math.max(cap, objectRules.get(obj.catalogKey)?.storageSlots ?? 0);
  }
  // Endless Tier 5's +16 (raid/endlessPerks.ts), on top of whatever shed stands.
  return cap + endlessPerksFor(state.endlessBestTier ?? 0).shedSlots;
}

/** Items currently occupying shed slots (stacked counts, all keys). */
export const storedItemTotal = (state: MutableGameplayState): number =>
  Object.values(state.storage.stored).reduce((total, count) => total + Math.max(0, count), 0);

export function placedCapacity(state: MutableGameplayState): { army: number; storage: number } {
  let army = state.zombieMax;
  let storage = 0;
  for (const obj of state.objects.objects) {
    if (obj.status !== "placed") continue;
    const rule = objectRules.get(obj.catalogKey);
    army += rule?.armyMax ?? 0;
    // Zombie storage comes from the placed Mausoleum's TIER (each upgrade tier is a
    // separate catalog key worth five more slots); only one can be placed.
    storage = Math.max(storage, rule?.zombieSlots ?? 0);
  }
  // Endless Tier 4's +8 widens the Mausoleum that stands; with none placed there is still
  // no crypt to put a zombie in (see the crypt capacity invariant).
  if (storage > 0) storage += endlessPerksFor(state.endlessBestTier ?? 0).cryptSlots;
  return { army, storage };
}

/** A unit reserved inside a Zombie Pot occupies NEITHER the farm nor the Mausoleum.
 *
 * combine_start flips both parents to `stored` with a `pot:<id>` lock — deliberately,
 * to free their army slots — and the rows survive only so collection can derive and
 * validate the child (they are deleted the moment it is collected). The client hides
 * them outright: main.ts filters `pot:` locks out of the roster it reconciles, so they
 * appear in no count the player can see, and nothing in the UI can reach them to free
 * a slot.
 *
 * Counting them as crypt occupants therefore made the Mausoleum read FULL to the
 * server and roomy to the player: every claim the client allowed came straight back
 * as `storage_full` and the reward snapped into Received again — an unbreakable loop
 * with no visible cause, two hidden slots per running pot. Occupancy means units the
 * player can see and act on. */
export const reservedInPot = (unit: RosterUnitProjection): boolean =>
  unit.lockedByRaid?.startsWith("pot:") ?? false;
export const activeUnits = (state: MutableGameplayState): number =>
  state.roster.filter((unit) => !unit.stored && !reservedInPot(unit)).length;
export const storedUnits = (state: MutableGameplayState): number =>
  state.roster.filter((unit) => unit.stored && !reservedInPot(unit)).length;

/** Does the account already hold this species? A unique award waiting in Received
 * counts as owned, so a second voucher cannot mint a duplicate in the window before
 * the first copy is claimed into the Mausoleum. */
export function ownsZombieKey(state: MutableGameplayState, key: string): boolean {
  if (state.roster.some((unit) => unit.key === key)) return true;
  return Object.entries(state.storage.received).some(
    ([name, count]) => count > 0 && parseReceivedZombie(name)?.key === key
  );
}

/** Place a zombie awarded by a non-harvest system. A full active farm sends the
 * unique unit to Received; claiming it later consumes a real Mausoleum slot.
 * Returns true when the unit entered the roster under `id` — a Received award has
 * no roster row yet, so its id must not be reported as created. */
export function addAwardedZombie(state: MutableGameplayState, key: string, id: string): boolean {
  const cap = placedCapacity(state);
  const active = activeUnits(state);
  if (active >= cap.army) {
    const marker = encodeReceivedZombie({ id, key, mutation: zombieDefaultMutation(key), invasions: 0 });
    state.storage.received[marker] = 1;
    return false;
  }
  state.roster.push({
    id,
    key,
    mutation: zombieDefaultMutation(key),
    invasions: 0,
    stored: false,
  });
  return true;
}

export function hasPlowingMonolith(state: MutableGameplayState): boolean {
  return state.objects.objects.some(
    (object) => object.status === "placed" && object.catalogKey === "monolithPlowing"
  );
}

/** The farm's Life Force level, derived from the objects PLACED on it (stored ones do not
 *  count). The server reads its own object list, never a client-supplied number. */
function placedLifeForceLevel(state: MutableGameplayState): number {
  return lifeForceLevel(farmLifeForce(lifeForceKeysOf(state.objects.objects), lifeForceOf));
}

export function hasMutationMonolith(state: MutableGameplayState): boolean {
  return state.objects.objects.some(
    (object) => object.status === "placed" && object.catalogKey === "monolithMutation"
  );
}

/** Every plot touching this 4x4 plot — edge or corner. Plot origins are free-placed
 *  (see `validCoord` above), so this is a footprint test rather than a lookup of the
 *  eight lattice-aligned neighbours; a plot laid down flush but off-lattice mutates
 *  its neighbour exactly like an aligned one. Crop age is deliberately ignored. */
export function adjacentCropKeys(
  plots: Record<string, FarmPlotProjection>,
  oc: number,
  or: number
): string[] {
  const keys: string[] = [];
  for (const [key, plot] of Object.entries(plots)) {
    const [otherC, otherR] = key.split(":").map(Number);
    if (!plotsTouch(oc, or, otherC, otherR, PLOT_SIZE)) continue;
    if (plot.state === "planted" && !plot.zombie) keys.push(plot.cropKey);
  }
  return keys;
}

/** Roll a just-harvested crop for an Epic Boss LURE: the rare chance that this crop's
 *  favourite boss (src/epicBoss/favoriteCrops.ts) turns up and starts its own event,
 *  free, when none is running.
 *
 *  UNLIKE the Boss Token roll two functions down, this one is the SERVER'S. A token is
 *  worth a single brain, which is why the client is allowed to mint its own and merely
 *  report them; a lure is worth the boss's whole activation price AND reopens its prize
 *  quest chain, signature zombie included. That is squarely the kind of grant this
 *  project keeps on the authoritative side, and the roll costs nothing extra here — the
 *  harvest is already being replayed and grow-gated against the server's own clock.
 *
 *  The gates are the same three the market card enforces, in the order that makes the
 *  cheapest check first: no event already running, the crop is somebody's favourite,
 *  and that somebody is unlocked at this account's level. A locked boss's crop is a
 *  silent no-op rather than a fallback to some other boss — which boss you might draw
 *  is supposed to be the player's planting decision, not the game's consolation prize.
 *
 *  Returns whether an event was started; the caller uses it only to stop rolling. */
export function maybeLureEpicBoss(
  state: MutableGameplayState, cropKey: string, options: Required<EngineOptions>
): boolean {
  const run = state.epicBoss;
  if (run && !run.completedAt && run.expiresAt > options.now) return false;
  const def = epicBossById(bossForFavoriteCrop(cropKey));
  if (!def || levelForXp(state.balance.xp) < epicBossUnlockLevel(def)) return false;
  const econ = cropEcon(cropKey);
  if (!econ || !luresEpicBoss(econ.growMs, options.random, def.id)) return false;
  startFreeEpicBoss(state, def, cropKey, options);
  return true;
}

/** Tis the Season's Festive Foul Owl, once the Epic Boss slot is free. */
export function maybeStartOwedFestiveOwl(
  state: MutableGameplayState, options: Required<EngineOptions>
): void {
  if (!state.festiveOwlOwed) return;
  const run = state.epicBoss;
  if (run && !run.completedAt && run.expiresAt > options.now) return;
  delete state.festiveOwlOwed;
  if (christmasOn()) startFreeEpicBoss(state, FESTIVE_FOUL_OWL, HOLLY_CROP_KEY, options);
}

function startFreeEpicBoss(
  state: MutableGameplayState, def: EpicBossDef, cropKey: string, options: Required<EngineOptions>
): void {
  const hp = epicBossHp(def, 1);
  state.epicBoss = {
    runId: options.id(), bossId: def.id, activatedAt: options.now,
    expiresAt: epicRunEndsAt(def.id, options.now, def.durationMs), level: 1, maxHp: hp, currentHp: hp,
    encounterStartedAt: 0, retryReadyAt: 0, tokenCount: 0, completedAt: 0,
    attackOrder: [],
    // What the client announces on: a run carrying a crop is one the player never
    // asked for. A bought run leaves this unset (v3/epicBoss.ts activate).
    startedCrop: cropKey,
  };
  // Exactly what a paid activation does, and for the same reason — a new run re-offers
  // this boss's chain so its prizes are earnable again. Skipped when nothing of this
  // boss's was ever finished, which is what reopenEpicQuests returning null means.
  const reopened = reopenEpicQuests(state.quests, def.questIds);
  if (reopened) {
    state.quests.completed = reopened.completed;
    state.quests.progress = reopened.progress;
  }
}

export function rewardHarvest(
  state: MutableGameplayState,
  key: string,
  plot: Extract<FarmPlotProjection, { state: "planted" }>,
  makeId: () => string,
  created: string[],
  random: () => number,
  mutationCropKeys: readonly string[] = []
): { ok: true; event: QuestEvent; failed?: true } | { ok: false; error: string } {
  if (plot.zombie) {
    // A grown zombie enters the active army first, then an available Mausoleum.
    // If both are full, the ripe crop remains planted.
    const cap = placedCapacity(state);
    const active = activeUnits(state);
    const stored = storedUnits(state);
    if (active >= cap.army && stored >= cap.storage) {
      return { ok: false, error: "capacity_full" };
    }
    // Life Force: a zombie whose colour tier is above the farm's level can fail to grow,
    // 20% for each level short. The harvest still goes through (the crop is spent and pays
    // its XP) but no zombie is made, so the plot has to be replowed and replanted. A farm
    // with no zombies at all is exempt, which covers the tutorial's first zombie.
    const rule = zombieRuleByKey.get(key);
    if (state.roster.length > 0 &&
        harvestFails(zombieHarvestTier(rule ?? {}), placedLifeForceLevel(state), random)) {
      state.balance.xp += harvestXp(zombieCropEcon(key)?.xp ?? 0, hasPlowingMonolith(state));
      return {
        ok: true,
        failed: true,
        // Not a kCropHarvestedZombieNotification: nothing was grown, so "harvest a
        // zombie" objectives must not count it.
        event: { type: "kZombieHarvestFailedNotification", subject: zombieNames.get(key) ?? key },
      };
    }
    const id = makeId();
    // The tutorial's first zombie always takes the mutation of the crop planted beside it
    // (Tim has the player plant a carrot there). One-shot: a farm that has grown its first
    // zombie never gets it again, and an account created before the tutorial rework has the
    // flag off from the start.
    const tutorialMutation = state.tutorialMutation === true;
    if (tutorialMutation) state.tutorialMutation = false;
    const mutation = resolveCropMutations(zombieDefaultMutation(key), mutationCropKeys, {
      guaranteed: hasMutationMonolith(state) || tutorialMutation,
      headless: rule?.group === "Headless",
      chancePerCrop: cropMutationChance(placedLifeForceLevel(state)),
      random,
    });
    state.roster.push({ id, key, mutation, invasions: 0, stored: active >= cap.army });
    created.push(id);
    state.balance.xp += harvestXp(zombieCropEcon(key)?.xp ?? 0, hasPlowingMonolith(state));
    return {
      ok: true,
      event: {
        type: "kCropHarvestedZombieNotification",
        subject: zombieNames.get(key) ?? key,
        // A crop-adjacency mutation makes this unit the Market mutant's equal, so the
        // "Harvest a Tomato Zombie" objective counts a home-grown Tomatohead too.
        aliases: unitSubjectAliases(zombieNames.get(key) ?? key, mutation, mutantSubjects),
      },
    };
  }
  const harvestValue = plot.fertilized
    ? fertilizedCropPayout(plot.sell * 2, placedLifeForceLevel(state))
    : plot.sell;
  if (key === HOLLY_CROP_KEY && christmasOn()) state.hollyHarvested = (state.hollyHarvested ?? 0) + 1;
  state.balance.gold += farmerGold(harvestValue, bonusHeadOf(state));
  state.balance.xp += harvestXp(plot.xp, hasPlowingMonolith(state));
  // Boss Tokens are NOT rolled here. The client rolls them at the moment it harvests
  // and reports the result with `epicBoss.token`; see that command and the note on it
  // in protocol.ts for why the authoritative roll was given up.
  return { ok: true, event: { type: "kCropHarvestedNotification", subject: plantNames.get(key) ?? key } };
}

/** Where a quest's Item reward lands. Boost names stack into the boost inventory; a
 * decor/placeable name lands in Received by NAME, exactly like a raid loot drop, so
 * the existing `storage.claim` command turns it into an owned object.
 *
 * An unrecognised name grants nothing rather than inventing an item — several
 * catalog quests still name original-game content this reimplementation has no
 * entry for (see docs/mechanics/QUEST_ITEM_REWARDS.md). Trophy drops with no `tile`
 * (e.g. Rusty Fragment) are still recorded: they are collectibles, not claimables. */
function grantQuestItem(
  name: string,
  sinks: { inventory?: Record<string, number>; received?: Record<string, number> }
): void {
  if (!name) return;
  const boostKey = boostKeyForName(name);
  if (boostKey) {
    if (!sinks.inventory) return;
    sinks.inventory[boostKey] = Math.min(MAX_STACK, (sinks.inventory[boostKey] ?? 0) + 1);
    return;
  }
  const drop = dropEcon(name);
  // A currency drop is paid as currency by its own reward type, never as an item.
  if (!drop || drop.brains || drop.gold) return;
  if (!sinks.received) return;
  sinks.received[name] = (sinks.received[name] ?? 0) + 1;
}

export function applyQuestEvents(
  balance: BalanceProjection,
  quests: QuestProjection,
  events: QuestEvent[],
  options: {
    includeEpic?: boolean;
    epicQuestIds?: ReadonlySet<string>;
    /** Item-reward sinks. Omitted (as in unit tests that only assert progress),
     *  Item rewards stay dormant instead of being granted into nothing. */
    inventory?: Record<string, number>;
    storage?: { received: Record<string, number>; stored: Record<string, number> };
    /** Live gauge readings. Read lazily — only once a quest with a gauge is eligible —
     *  because the Almanac half parses the presentation blob. Absent (raids, Epic Boss,
     *  unit tests), gauge objectives keep their last stored reading. */
    gauges?: () => QuestGauges;
  } = {}
): { questId: string; counts: number[]; completed: boolean }[] {
  if (!events.length && !options.gauges) return [];
  const completed = new Set(quests.completed);
  const progress = new Map(quests.progress.map((p) => [p.questId, [...p.counts]]));
  const changed = new Set<string>();
  let gaugeReadings: QuestGauges | undefined;

  for (const [id, def] of Object.entries(QUEST_DEFINITIONS)) {
    if (completed.has(id) || def.seasonal || !questInSeason(id) ||
        (def.epicEvent && (!options.includeEpic || (options.epicQuestIds && !options.epicQuestIds.has(id))))) continue;
    if (def.levelRequired > levelForXp(balance.xp)) continue;
    if (def.prerequisiteQuest >= 0 && !completed.has(String(def.prerequisiteQuest))) continue;
    const gauged = !!options.gauges && hasGauges(def);
    // A batch with no events still re-reads the gauges (an object stored or placed
    // moves one without any notification), but leaves every other quest untouched.
    if (!events.length && !gauged) continue;
    const counts = progress.get(id) ?? def.requirements.map(() => 0);
    if (gauged && applyGauges(def, counts, (gaugeReadings ??= options.gauges!()))) changed.add(id);
    for (const event of events) {
      def.requirements.forEach((req, index) => {
        if (req.notificationID !== event.type) return;
        // An empty object is the quest format's wildcard (for example, "plant any
        // crop"). Match named subjects case-insensitively, like the client engine.
        if (!questSubjectMatches(req.notificationObject, event.subject, event.aliases)) return;
        const next = Math.min(req.countTotal, (counts[index] ?? 0) + 1);
        if (next !== counts[index]) {
          counts[index] = next;
          changed.add(id);
        }
      });
    }
    progress.set(id, counts);
    if (!requirementsMet(def, counts)) continue;
    completed.add(id);
    changed.add(id);
    // Currency and item rewards are catalog-authoritative. Zombie rewards remain
    // dormant here: every type-5 quest is an epic-boss quest, and those resolve
    // through epicQuestZombieReward so the unit lands in the authoritative roster.
    if (def.rewardType === QUEST_REWARD.Xp) balance.xp += def.rewardValue;
    else if (def.rewardType === QUEST_REWARD.Gold) balance.gold += def.rewardValue;
    else if (def.rewardType === QUEST_REWARD.Brains) balance.brains += def.rewardValue;
    else if (def.rewardType === QUEST_REWARD.Item) {
      grantQuestItem(def.rewardItemKey, {
        inventory: options.inventory,
        received: options.storage?.received,
      });
    }
    // Paid ON TOP of whichever branch above ran. Only the Reforged achievements carry
    // one; every imported quest has it at zero.
    if (def.rewardBrains) balance.brains += def.rewardBrains;
    // Extra items, likewise on top (Omni-Farmer's Green Flower Ticket).
    for (const name of def.rewardItems ?? []) {
      grantQuestItem(name, { inventory: options.inventory, received: options.storage?.received });
    }
  }

  quests.completed = [...completed];
  quests.progress = [...progress].map(([questId, counts]) => ({ questId, counts }));
  return [...changed].map((questId) => ({
    questId,
    counts: progress.get(questId) ?? [],
    completed: completed.has(questId),
  }));
}

/** The daily/weekly document, materialised on first touch. It is optional on the
 *  projection (a Worker predating the feature omits it), so everything that reaches for
 *  it goes through here rather than assuming it exists. */
export function periodicStateOf(state: MutableGameplayState): PeriodicQuestState {
  if (!state.periodicQuests) state.periodicQuests = { version: 0, daily: null, weekly: null };
  return state.periodicQuests;
}

/** Roll the daily/weekly sets forward to `now` at the player's current level, which is
 *  what generates a new day's quests and discards an unclaimed old day's. Returns true
 *  if a set was replaced. */
export function refreshPeriodic(
  state: MutableGameplayState,
  accountId: string,
  now: number
): boolean {
  const level = levelForXp(state.balance.xp);
  return refreshPeriodicState(periodicStateOf(state), {
    accountId,
    level,
    xpToNext: xpToNextLevel(level, XP_THRESHOLDS),
    now,
  });
}

export function reject(sequence: number, error: string): CommandResult {
  return { sequence, status: "rejected", error };
}
