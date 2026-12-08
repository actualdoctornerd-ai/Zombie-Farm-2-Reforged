// The catalogs the farm reads by key: crops (the HUD's plant and zombie cards), zombies,
// placeable objects and boosts, plus the quest subject aliases a unit or a Pot combine counts as.
import { PlaceableDef, BoostDef, SEED_FILE, ZombieDef, zombiePortrait, ZOMBIE_STAGES, purchasableZombies, type GameAssets } from "../assets";
import { cropMutationChance, harvestFails, zombieHarvestTier } from "../lifeForce";
import { CARROT, CropConfig } from "../Field";
import { ZombieField } from "../zombie/ZombieField";
import { GameState } from "../GameState";
import { Hud, graveNeededFor } from "../hud";
import { objectQuestAliases } from "../quest/objectVariants";
import { cropUnlockOf, cropUnlocked } from "../cropUnlocks";
import { BASE } from "../base";
import { TutorialController } from "../tutorial/TutorialController";
import { mutationMarketDescription } from "../zombie/statDisplay";
import {
  combineSubject, combineSubjectAliases, mutantSubjectIndex, unitQuestSubjects,
  unitSubjectAliases,
} from "../quest/mutantSubjects";
import { resolveCropMutations } from "../zombie/cropMutations";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface CatalogsDeps {
  readonly assets: GameAssets;
  readonly fmtTime: (ms: number) => string;
  readonly hud: Hud;
  readonly state: GameState;
  readonly tutorial: TutorialController | null;
  readonly zombies: ZombieField;
}

export function createCatalogs(deps: CatalogsDeps) {
  // Catalog: crop key -> config, shared by the picker (hud) and save/load (to
  // rebuild planted crops from their saved key). Seed it with the quick-plant CARROT.
  const catalog = new Map<string, CropConfig>();
  catalog.set(CARROT.key, CARROT);
  const plantCards = deps.assets.plants.map((p) => {
    const cfg: CropConfig = {
      key: p.key, name: p.name, stages: [SEED_FILE, p.stage1, p.stage2],
      growMs: p.growMs, cost: p.cost, sell: p.sell, xp: p.xp,
      unlockLevel: p.level, harvestIcon: p.icon,
    };
    catalog.set(cfg.key, cfg);
    // Prize crops (src/cropUnlocks.ts) are opened by clearing a dual-invasion tier.
    const need = cropUnlockOf(p.key);
    const raidName = need ? deps.assets.raids.find((r) => r.id === need.raidId)?.name : undefined;
    return {
      name: p.name, cost: p.cost, sell: p.sell, timeLabel: deps.fmtTime(p.growMs),
      level: p.level, seasonal: p.seasonal,
      ...(need ? { tierUnlock: {
        hint: `Clear ${raidName ?? `Invasion ${need.raidId}`} T${need.tier}`,
        met: () => cropUnlocked(p.key, deps.state.raidTiers),
      } } : {}),
      portrait: `${BASE}assets/crop-icons/${p.icon}`, cfg,
    };
  });
  // Zombie type catalog by key, so a harvested zombie crop can look up its full
  // def (stats + taxonomy) to spawn the matching owned unit.
  const zombieDefs = new Map<string, ZombieDef>();
  for (const z of deps.assets.zombies) zombieDefs.set(z.key, z);
  // Mutation bit -> Market mutant species name. A zombie that grew its mutation next
  // to crops answers to the bought mutant's name for quest purposes (quest 55/56).
  const mutantSubjects = mutantSubjectIndex(deps.assets.zombies);
  /** The extra quest subjects an owned unit's mutations make it equivalent to.
   *  Spawns hand back either the live actor or a stored record, so read whichever. */
  const unitSubjectAliasesOf = (
    unit: { getData(): { key: string; mutation: number } } | { key: string; mutation: number } | null | undefined
  ): readonly string[] => {
    if (!unit) return [];
    const data = "getData" in unit ? unit.getData() : unit;
    return unitSubjectAliases(
      zombieDefs.get(data.key)?.name ?? data.key, data.mutation ?? 0, mutantSubjects
    );
  };
  /** The Zombie Pot's "combined" subject plus every pairing the parents' mutations
   *  also stand for, so quest 56 accepts two field-mutated Regular Zombies. */
  const combinedPotSubjects = (pot: { keyA: string; keyB: string; maskA: number; maskB: number }) => {
    const subjectsOf = (key: string, mask: number) =>
      unitQuestSubjects(zombieDefs.get(key)?.name ?? "", mask, mutantSubjects).filter(Boolean);
    const a = subjectsOf(pot.keyA, pot.maskA);
    const b = subjectsOf(pot.keyB, pot.maskB);
    return { subject: combineSubject(a[0] ?? "", b[0] ?? ""), aliases: combineSubjectAliases(a, b) };
  };
  /** Life Force: does this zombie crop fail to grow a zombie? OFFLINE only; online the
   *  server rolls it and reports failures back (economy.onZombieHarvestFailed). A farm with
   *  no zombies yet never fails, which covers the tutorial's first zombie. */
  const zombieHarvestFailsLocally = (zombieKey: string): boolean => {
    if (deps.state.onFarm || deps.zombies.total === 0) return false;
    return harvestFails(zombieHarvestTier(zombieDefs.get(zombieKey) ?? {}), deps.state.lifeForceLevel, Math.random);
  };
  const offlineHarvestMutation = (key: string, context: { cropKeys: string[]; guaranteed: boolean }): number | undefined => {
    if (deps.state.onFarm) return undefined; // online mutation rolls are server-owned
    const def = zombieDefs.get(key);
    if (!def) return undefined;
    return resolveCropMutations(def.mutation ?? 0, context.cropKeys, {
      // The tutorial's first zombie always takes the carrot planted beside it.
      guaranteed: context.guaranteed || !!deps.tutorial?.guaranteesMutation(),
      headless: def.group === "Headless",
      chancePerCrop: cropMutationChance(deps.state.lifeForceLevel),
    });
  };
  const allZombieCards = deps.assets.zombies.map((z) => {
    const cfg: CropConfig = {
      key: z.key, name: z.name,
      // Zombie crop growth: wooden cross -> hand -> clawing up -> risen (thumb up).
      stages: ZOMBIE_STAGES,
      growMs: z.growMs, cost: z.cost, brainsNeeded: z.brainsNeeded, sell: 0, xp: z.xp,
      unlockLevel: z.level, isZombie: true, isMutant: z.category === "mutant",
      unlockGrave: graveNeededFor(z.className) ?? undefined, // Blue/Red/Silver graves gate planting
      ...(z.ticket ? { ticket: z.ticket } : {}),
      ...(z.noInstaGrow ? { noInstaGrow: true } : {}),
    };
    catalog.set(cfg.key, cfg);
    return {
      name: z.name, cost: z.cost, brains: z.brainsNeeded, timeLabel: deps.fmtTime(z.growMs), level: z.level,
      category: z.category,
      // Catalog stats are pre-mutation (makeOwned folds the bonus in), so this is the
      // exact displayed gain the grown unit's stat tile will show.
      description: mutationMarketDescription(z, z.mutation ?? 0),
      portrait: zombiePortrait(z.key), // per-type composited portrait
      zombie: {
        group: z.group, className: z.className, classColor: z.classColor,
        str: z.str, dex: z.dex, con: z.con, focus: z.focus, mutation: z.mutation ?? 0,
      },
      cfg,
    };
  });
  const purchasableZombieKeys = new Set(purchasableZombies(deps.assets.zombies).map((zombie) => zombie.key));
  // Ticket zombies (the Green Flower) ride along; the HUD lists one only while a ticket
  // is free (hud.ticketsFree, wired once the JobSystem exists).
  const zombieCards = allZombieCards.filter((card) => purchasableZombieKeys.has(card.cfg.key) || !!card.cfg.ticket);
  deps.hud.setCatalog(plantCards, zombieCards);
  deps.hud.setBlackMarketCatalog(allZombieCards);

  // Placeable-object catalog: key -> def, for the buy menu and save/load. Apply
  // the same debug grow-scaling to fruit-tree regrow timers as crops use.
  const placeCatalog = new Map<string, PlaceableDef>();
  const placeByName = new Map<string, PlaceableDef>();
  for (const o of deps.assets.placeables) {
    placeCatalog.set(o.key, o);
    // Loot/quest rewards are keyed by display name. A recolour family repeats a
    // name (both Fence Gate states are "Fence Gate"), so the FIRST row wins and a
    // variant never displaces the base a reward looks up.
    if (!placeByName.has(o.name)) placeByName.set(o.name, o);
  }
  // "Buy a Fence" counts the Blue Fence the player actually bought.
  const objectAliases = objectQuestAliases(deps.assets.placeables);
  deps.hud.setPlaceables(
    deps.assets.placeables.map((o) => ({
      name: o.name, cost: o.cost, level: o.level, brainsNeeded: o.brainsNeeded,
      category: o.category, portrait: `${BASE}assets/objects/${o.sprite}`, def: o,
    }))
  );

  // Consumable boosts (Market Boosts tab + the boost inventory in Storage).
  const boostCatalog = new Map<string, BoostDef>();

  return { catalog, zombieDefs, unitSubjectAliasesOf, combinedPotSubjects, zombieHarvestFailsLocally, offlineHarvestMutation, placeCatalog, placeByName, objectAliases, boostCatalog };
}
