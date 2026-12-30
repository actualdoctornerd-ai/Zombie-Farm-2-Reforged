// The Zombies menu's HUD handlers: the roster, both Almanacs, renaming, storing,
// deploying, locating and selling zombies, the Mausoleum upgrade, and saved Zombie Teams.
import { msg as trMsg, t as tr } from "../i18n";
import { ensureObjectTextures, PlaceableDef, ZombieDef, zombiePortrait, type GameAssets } from "../assets";
import { Field, CropConfig } from "../Field";
import { ZombieField } from "../zombie/ZombieField";
import { almanacEntries, isEpicZombie, obtainHint } from "../zombie/almanac";
import { buildStatsView } from "../statsView";
import { mutationAlmanacEntries } from "../zombie/mutationAlmanac";
import { almanacGuide } from "../zombie/almanacGuide";
import { RAID_ZOMBIE_DROPS } from "../raid/zombieDrops";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import { EconomyClient } from "../net/economy";
import { planTeamAssembly, sanitizeTeams, settleTeamMembers } from "../zombie/teams";
import { zombieSellValue } from "../economy";
import { EPIC_BOSSES, epicBossUnlockLevel } from "../epicBoss/catalog";
import { BRAIN_TICKET_KEY } from "../raid/eliteInvasion";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface ZombieRosterHooksDeps {
  readonly assets: GameAssets;
  readonly audio: AudioManager;
  readonly catalog: Map<string, CropConfig>;
  readonly centerOn: (x: number, y: number) => void;
  readonly economy: EconomyClient | null;
  readonly field: Field;
  readonly floatText: (x: number, y: number, msg: string, delay?: number) => void;
  readonly hud: Hud;
  readonly onlineGameplayBlocked: () => boolean;
  readonly placeCatalog: Map<string, PlaceableDef>;
  readonly saveManager: SaveManager;
  readonly state: GameState;
  readonly upgradeBuilding: (def: PlaceableDef, id: string | null) => void;
  readonly zombieDefs: Map<string, ZombieDef>;
  readonly zombies: ZombieField;
}

export function createZombieRosterHooks(deps: ZombieRosterHooksDeps) {

  // ---- zombie roster (the Zombies menu) ----
  // Zombies are stored in the Mausoleum (capped at mausoleumCap slots); the army
  // cap limits only the count deployed on the farm.
  deps.hud.getRoster = () => deps.zombies.roster();
  deps.hud.isSpecialZombie = (key) => deps.zombieDefs.get(key)?.category === "special";
  // Zombie Almanac: every obtainable species with its lifetime-obtained count.
  // Base catalog stats only — deliberately no farmer/veterancy/mutation modifiers.
  const almanacSources = {
    raidNameById: (raidId: number) => deps.assets.raids.find((raid) => raid.id === raidId)?.name,
    epicBossNameByQuestId: (questId: string) =>
      EPIC_BOSSES.find((boss) => boss.questIds.includes(questId))?.name,
  };
  deps.hud.getAlmanac = () =>
    almanacEntries(deps.assets.zombies, deps.state.zombieDiscovered).map((def) => {
      // Epic Boss exclusives are flagged here; the panel groups them under "Epic".
      const epic = isEpicZombie(def);
      return {
        key: def.key,
        name: def.name,
        portrait: zombiePortrait(def.key),
        group: def.group,
        className: def.className,
        classColor: def.classColor,
        category: def.category,
        str: def.str, dex: def.dex, con: def.con, focus: def.focus,
        obtained: deps.state.zombieDiscovered[def.key] ?? 0,
        hint: obtainHint(def, almanacSources),
        ...(epic ? { epic } : {}),
      };
    });
  // The Almanac's field notes. Everything the guide cannot import for itself is
  // resolved from the loaded catalogs here — the Brain Ticket's Market listing, the
  // Epic Boss lineup, which invasions have a rare zombie, and the species names the
  // Pot's tier-5 promotions produce. Built per call so a catalog swapped at runtime
  // (a live-balance fetch) is reflected the next time the tab is opened.
  deps.hud.getAlmanacGuide = () => {
    const ticket = deps.assets.boosts.find((boost) => boost.key === BRAIN_TICKET_KEY);
    const unlockLevels = EPIC_BOSSES.map((boss) => epicBossUnlockLevel(boss));
    const brainCosts = EPIC_BOSSES.map((boss) => boss.costBrains);
    const zombieName = new Map(deps.assets.zombies.map((def) => [def.key, def.name]));
    return almanacGuide({
      brainTicket: ticket ? { cost: ticket.cost, level: ticket.level } : null,
      epic: EPIC_BOSSES.length
        ? {
            count: EPIC_BOSSES.length,
            firstLevel: Math.min(...unlockLevels),
            lastLevel: Math.max(...unlockLevels),
            minBrains: Math.min(...brainCosts),
            maxBrains: Math.max(...brainCosts),
            // Every authored event is the same length and the same ladder height; the
            // max keeps the sentence honest if a future one is longer.
            rungs: Math.max(...EPIC_BOSSES.map((boss) => boss.maxLevel)),
            days: Math.round(Math.max(...EPIC_BOSSES.map((boss) => boss.durationMs)) / 86_400_000),
          }
        : null,
      rareZombieRaids: Object.keys(RAID_ZOMBIE_DROPS)
        .map((raidId) => almanacSources.raidNameById(Number(raidId)))
        .filter((name): name is string => !!name),
      speciesName: (key) => zombieName.get(key),
    });
  };
  // The Mutation Almanac's entries. Crop names come from the plant catalog, which is
  // where the obtain hint ("Grow a zombie crop beside Tomatoes") gets its wording.
  deps.hud.getMutationAlmanac = () => {
    const cropName = new Map(deps.assets.plants.map((plant) => [plant.key, plant.name]));
    return mutationAlmanacEntries(deps.state.mutationDiscovered, { cropName: (key) => cropName.get(key) });
  };
  // The Statistics panel (Account menu). Everything is resolved HERE — crop keys
  // through the plant catalog, collection totals through the two Almanacs — so the
  // panel itself only prints rows. Built per call: it is a snapshot of the farm at
  // the moment it was opened, not a live view.
  deps.hud.getStats = () => {
    const species = almanacEntries(deps.assets.zombies, deps.state.zombieDiscovered);
    const mutations = mutationAlmanacEntries(deps.state.mutationDiscovered, { cropName: () => undefined });
    return buildStatsView({
      stats: deps.state.stats,
      now: Date.now(),
      name: deps.state.name,
      level: deps.state.level,
      xp: deps.state.xp,
      gold: deps.state.gold,
      brains: deps.state.brains,
      zombiesDeployed: deps.zombies.count,
      zombieMax: deps.state.zombieMax,
      zombiesStored: deps.zombies.storedCount,
      speciesDiscovered: species.filter((def) => (deps.state.zombieDiscovered[def.key] ?? 0) > 0).length,
      speciesTotal: species.length,
      mutationsDiscovered: mutations.filter((entry) => entry.obtained > 0).length,
      mutationsTotal: mutations.length,
      cropName: (key) => deps.catalog.get(key)?.name,
    });
  };
  deps.hud.zombiePortraitOf = (key) => zombiePortrait(key);
  deps.hud.hasMutantMonolith = () => deps.zombies.hasMutantMonolith();
  deps.hud.getMausoleumCap = () => deps.zombies.mausoleumCap;
  deps.hud.getMausoleumTierSlots = () => deps.zombies.mausoleumTierSlots;
  // The Mausoleum upgrade ladder: each tier is an ordinary catalog placeable that
  // replaces the placed one (see upgradeBuilding), so the next tier is simply the
  // cheapest authored Mausoleum with more slots than the one standing on the farm.
  const nextMausoleumTier = (): PlaceableDef | null => {
    if (!deps.field.mausoleumId()) return null;
    const cap = deps.zombies.mausoleumTierSlots; // the building's tier, not the perk-boosted cap
    return [...deps.placeCatalog.values()]
      .filter((def) => def.zombieStorage && (def.zombieSlots ?? 0) > cap)
      .sort((a, b) => (a.zombieSlots ?? 0) - (b.zombieSlots ?? 0))[0] ?? null;
  };
  deps.hud.getMausoleumUpgrade = () => {
    const def = nextMausoleumTier();
    return def
      ? { name: def.name, cost: def.cost, brains: !!def.brainsNeeded, slots: def.zombieSlots ?? 0 }
      : null;
  };
  deps.hud.onMausoleumUpgrade = async () => {
    const def = nextMausoleumTier();
    if (!def) return;
    await ensureObjectTextures(deps.assets, def);
    deps.upgradeBuilding(def, deps.field.mausoleumId());
  };
  deps.hud.canStoreZombies = () => !!deps.field.mausoleumId() && !deps.zombies.mausoleumFull;
  deps.hud.canDeployZombie = () => deps.zombies.canAdd();
  deps.hud.canTakeZombieDelivery = () => deps.zombies.canHarvestZombie();
  deps.hud.onZombieRename = (id, requested) => {
    const name = deps.zombies.rename(id, requested);
    if (name) deps.saveManager.flushCritical();
    return name;
  };
  // A just-harvested zombie takes its server id while a panel still shows the local one.
  const ownId = (id: string) => deps.economy?.authoritativeUnitId(id) ?? id;
  deps.hud.isZombieFavorite = (id) => deps.zombies.isFavorite(id) || deps.zombies.isFavorite(ownId(id));
  // Starring a whole army is a burst of taps: mark the save dirty on each and send once.
  let favoriteFlush: number | undefined;
  deps.hud.onZombieFavorite = (id, favorite) => {
    if (!deps.zombies.setFavorite(id, favorite) && !deps.zombies.setFavorite(ownId(id), favorite)) return false;
    deps.saveManager.save();
    window.clearTimeout(favoriteFlush);
    favoriteFlush = window.setTimeout(() => deps.saveManager.flushCritical(), 1500);
    return true;
  };
  deps.hud.onZombieStore = async (id) => {
    if (deps.onlineGameplayBlocked()) return;
    try { if (deps.economy) [id] = await deps.economy.settleUnitIds([id]); }
    catch { deps.hud.showToast(tr("Could not confirm that zombie. Please reconnect.")); return; }
    if (deps.field.mausoleumId() && !deps.zombies.mausoleumFull && deps.zombies.store(id)) deps.economy?.submitRosterStatus(id, true);
  };
  deps.hud.onZombieDeploy = async (id) => {
    if (deps.onlineGameplayBlocked()) return;
    try { if (deps.economy) [id] = await deps.economy.settleUnitIds([id]); }
    catch { deps.hud.showToast(tr("Could not confirm that zombie. Please reconnect.")); return; }
    if (deps.zombies.deploy(id)) deps.economy?.submitRosterStatus(id, false);
  };
  deps.hud.onZombieLocate = (id) => {
    const p = deps.zombies.selectById(id);
    if (p) deps.centerOn(p.x, p.y);
  };
  // ---- saved line-ups ("Zombie Teams", opened from the Mausoleum) ----
  deps.hud.getArmyCap = () => deps.state.zombieMax;
  deps.hud.getTeams = () => deps.state.zombieTeams;
  deps.hud.onTeamsChange = (teams) => {
    deps.state.zombieTeams = sanitizeTeams(teams);
    deps.saveManager.flushCritical(); // same path a rename takes: teams are presentation data
  };
  // Assemble a team: deploy its members, store everyone else. Deliberately built
  // out of the SAME two moves the Mausoleum's own buttons make (zombies.store /
  // zombies.deploy + submitRosterStatus), so a team can never move a zombie in a
  // way a player could not by hand — the server sees an ordinary sequence of
  // roster.status commands and validates each one itself.
  deps.hud.onTeamAssemble = async (memberIds) => {
    if (deps.onlineGameplayBlocked()) return null;
    let members = memberIds;
    let settledTeams = false;
    try {
      if (deps.economy) {
        // A harvest settled since the team was saved may have exchanged an
        // optimistic local id for the server's; rewrite the saved team too, or it
        // loses that zombie for good the moment the id it remembers stops existing.
        members = await deps.economy.settleUnitIds(memberIds);
        const settled = settleTeamMembers(deps.state.zombieTeams, (id) => deps.economy!.authoritativeUnitId(id));
        settledTeams = settled.some((team, i) => team !== deps.state.zombieTeams[i]);
        if (settledTeams) deps.state.zombieTeams = settled;
      }
    } catch {
      deps.hud.showToast(tr("Could not confirm your zombies. Please reconnect."));
      return null;
    }
    const plan = planTeamAssembly(members, deps.zombies.roster(), deps.state.zombieMax, deps.zombies.mausoleumCap);
    let stored = 0;
    let deployed = 0;
    // Preserve the planner's interleaving: with a full Mausoleum, a deploy may be the
    // move that opens the storage slot needed by the following store.
    for (const operation of plan.operations) {
      if (operation.type === "store") {
        if (deps.zombies.store(operation.id)) {
          deps.economy?.submitRosterStatus(operation.id, true);
          stored++;
        }
      } else if (deps.zombies.deploy(operation.id)) {
        deps.economy?.submitRosterStatus(operation.id, false);
        deployed++;
      }
    }
    // The team's order IS an attack order: adopt it for the Army screen so a team
    // built for one invasion also reopens with its line-up in the right sequence.
    // Only members that made it onto the farm — the screen shows deployed units.
    const onFarm = new Set(deps.zombies.roster().filter((unit) => !unit.stored).map((unit) => unit.id));
    const order = members.filter((id) => onFarm.has(id));
    if (order.length) deps.state.raidAttackOrder = order;
    // Rewritten member ids are worth a write of their own: an assembly that moved
    // nothing (the team is already standing there) still learned the real ids.
    if (stored || deployed || settledTeams) deps.saveManager.flush();
    // A move the plan asked for that the field refused (the roster shifted under
    // us — a crop finished growing mid-assembly) counts as blocked/left too, so
    // the toast can never claim more than actually happened.
    return {
      deployed, stored,
      missing: plan.missing.length,
      blocked: plan.blocked.length + (plan.deploy.length - deployed),
      left: plan.left.length + (plan.store.length - stored),
      present: plan.present.length,
      shortfall: plan.shortfall,
    };
  };
  deps.hud.zombieBaseCost = (key) => deps.zombieDefs.get(key)?.cost ?? 0;
  deps.hud.zombieCostsBrains = (key) => !!deps.zombieDefs.get(key)?.brainsNeeded;
  deps.hud.onZombieSell = async (id) => {
    if (deps.onlineGameplayBlocked()) return;
    try { if (deps.economy) [id] = await deps.economy.settleUnitIds([id]); }
    catch { deps.hud.showToast(tr("Could not confirm that zombie. Please reconnect.")); return; }
    const z = deps.zombies.roster().find((r) => r.id === id);
    if (!z) { deps.hud.showToast(tr("That zombie is no longer available.")); return; }
    const def = deps.zombieDefs.get(z.key);
    const value = zombieSellValue(def?.cost ?? 0, !!def?.brainsNeeded);
    const p = deps.zombies.selectById(id); // deployed unit's world pos (null if stored)
    if (!deps.zombies.sell(id)) return; // gone already; don't credit gold
    deps.state.recordZombieSold();
    deps.audio.play("sell");
    // ONLINE: the server owns the roster — it prices + credits the sell (and rejects a
    // unit it doesn't own, so a fabricated zombie can't be cashed out). OFFLINE: credit
    // locally as before.
    if (deps.state.onRosterSell) deps.state.onRosterSell(id, value);
    else deps.state.addGold(value);
    if (p) deps.floatText(p.x, p.y, trMsg`+${value}g`);
  };
}
