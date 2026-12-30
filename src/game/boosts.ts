// Consumable boosts: buying them into the inventory, using them (insta-grow, power
// harvests, gift zombies) and the gift limits.
import { msg as trMsg, t as tr } from "../i18n";
import { BoostDef, ZombieDef, type GameAssets } from "../assets";
import { Field, type HarvestResult } from "../Field";
import { WalkController } from "../WalkController";
import { ZombieField } from "../zombie/ZombieField";
import type { OwnedZombie } from "../zombie/types";
import { parseReceivedZombie } from "../zombie/receivedReward";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import { EconomyClient } from "../net/economy";
import { QuestBus, QuestEvent } from "../quest/events";
import { tileCenter } from "../iso";
import { harvestXp, plowXp } from "../farmRewards";
import { getInstaHarvestZombies } from "../prefs";
import { MAX_BOOST_BUY_COUNT } from "../net/protocol";
import { BASE } from "../base";
import { TutorialController } from "../tutorial/TutorialController";
import { createGrowMany } from "./growMany";
import type { InstaGrowTarget } from "../instaGrowStroke";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface BoostsDeps {
  readonly assets: GameAssets;
  readonly audio: AudioManager;
  readonly boostCatalog: Map<string, BoostDef>;
  readonly economy: EconomyClient | null;
  readonly field: Field;
  readonly floatText: (x: number, y: number, msg: string, delay?: number) => void;
  readonly grantEarnedZombie: (key: string) => OwnedZombie | null;
  readonly hud: Hud;
  readonly offlineHarvestMutation: (key: string, context: { cropKeys: string[]; guaranteed: boolean; }) => number | undefined;
  readonly onCropHarvested: (crop: { key: string; growMs: number; value: number; }, x: number, y: number) => boolean;
  readonly onlineFarm: boolean;
  readonly popHarvestIcon: (result: HarvestResult, x: number, y: number) => void;
  readonly questBus: QuestBus;
  readonly saveManager: SaveManager;
  readonly state: GameState;
  readonly tutorial: TutorialController | null;
  readonly unitSubjectAliasesOf: (unit: { getData(): { key: string; mutation: number; }; } | { key: string; mutation: number; } | null | undefined) => readonly string[];
  readonly walk: WalkController;
  readonly zombieDefs: Map<string, ZombieDef>;
  readonly zombieHarvestFailsLocally: (zombieKey: string) => boolean;
  readonly zombies: ZombieField;
}

export function createBoosts(deps: BoostsDeps) {

  // ---- consumable boosts: buy (into inventory) + use (apply farm effect) ----
  // Gift vouchers are "1 per farm": you can't buy/use one once you already own
  // that zombie OR already hold an (unused) voucher granting it. The check is keyed
  // by the RESULTING zombie, so ordinary and pink Cupid use independent one-copy
  // limits while duplicate vouchers for the same exact actor still share a limit.
  // A copy waiting in Received counts as owned (it just hasn't taken its Mausoleum
  // slot yet), so a full farm can't be used to redeem a second voucher for the same
  // unique. The server applies the same rule to `power.use`.
  const ownsGiftZombie = (giftKey: string) =>
    !!giftKey && (
      deps.zombies.roster().some((z) => z.key === giftKey) ||
      deps.state.received.some((entry) => parseReceivedZombie(entry)?.key === giftKey)
    );
  const holdsGiftVoucher = (giftKey: string) =>
    !!giftKey &&
    deps.assets.boosts.some(
      (b) => b.effect === "gift" && b.giftZombieKey === giftKey && deps.state.boostCount(b.key) > 0
    );
  const giftLimitReached = (boostKey: string) => {
    const gk = deps.boostCatalog.get(boostKey)?.giftZombieKey ?? "";
    return !!gk && (ownsGiftZombie(gk) || holdsGiftVoucher(gk));
  };
  deps.hud.giftLimitReached = giftLimitReached;

  function onlineGameplayBlocked(): boolean {
    return deps.onlineFarm && !!deps.economy && !deps.economy.available;
  }

  deps.hud.onBuyBoost = (def, qty = 1) => {
    if (onlineGameplayBlocked()) return 0;
    if (deps.tutorial && !deps.tutorial.allowsBoostPurchase()) return 0;
    if (def.effect === "gift" && giftLimitReached(def.key)) return 0; // 1 per farm
    if (def.effect === "gift") qty = 1; // a voucher run makes no sense — 1 per farm
    // The run is trimmed to what the balance covers right now, so one that moved
    // underneath the confirm dialog (harvests landing, the farmer spending)
    // shortens rather than overdrafts. Returns how many packs were actually paid for.
    qty = Math.min(qty, MAX_BOOST_BUY_COUNT);
    if (deps.state.onInventory) {
      // ONLINE: ONE command for the whole run — the server prices the boost (exact
      // catalog cost), debits currency and grants perPurchase × count atomically.
      // A pack per command would spend the Worker's per-minute command budget.
      const funds = def.brainsNeeded ? deps.state.brains : deps.state.gold;
      const count = def.cost > 0 ? Math.min(qty, Math.floor(funds / def.cost)) : qty;
      if (count < 1) return 0;
      const optimistic = def.brainsNeeded
        ? { count: def.perPurchase * count, brains: -def.cost * count }
        : { count: def.perPurchase * count, gold: -def.cost * count };
      deps.state.onInventory({ type: "buy", key: def.key, qty: count }, optimistic);
      deps.audio.play("buy");
      return count;
    }
    let bought = 0;
    for (let i = 0; i < qty; i++) {
      const paid = def.brainsNeeded ? deps.state.spendBrains(def.cost) : deps.state.spendGold(def.cost);
      if (!paid) break;
      deps.state.addBoost(def.key, def.perPurchase); // a purchase grants `perPurchase` uses
      bought++;
    }
    if (bought > 0) deps.audio.play("buy"); // once per run, not per pack
    return bought;
  };
  deps.hud.onUseBoost = (def) => {
    if (onlineGameplayBlocked()) return;
    if (deps.state.boostCount(def.key) <= 0) return;
    giftUnitId = null;
    powerGold = 0;
    powerXp = 0;
    if (!applyBoost(def)) return; // only consume if it did something
    // ONLINE: the server owns the count — decrement there (optimistic + reconcile).
    // A gift voucher redeems into a zombie, so it also carries the spawned unit's id:
    // the server consumes the voucher and files that unit in the roster atomically.
    if (deps.state.onInventory) {
      const action = giftUnitId
        ? { type: "use" as const, key: def.key, unitId: giftUnitId }
        : powerUnitIds.length
          ? { type: "use" as const, key: def.key, localZombieHarvests: powerUnitIds }
        : growTarget
          ? { type: "use" as const, key: def.key, oc: growTarget.oc, or: growTarget.or }
          : { type: "use" as const, key: def.key };
      deps.state.onInventory(def.effect === "harvest" && powerSkipZombies
        ? { ...action, skipZombies: true } : action, { count: -1, gold: powerGold, xp: powerXp });
    } else deps.state.useBoost(def.key);
    giftUnitId = null;
    powerUnitIds = [];
    growTarget = null;
    powerGold = 0;
    powerXp = 0;
    powerSkipZombies = false;
  };
  deps.hud.canUseBoost = (def) =>
    def.effect !== "plow" ||
    deps.field.serialize().some((plot) => plot.state === "dirt" || plot.state === "hole");

  // The speed-grow (Insta-Grow) boost, exposed so the HUD can render the equippable
  // Grow tool (icon + live count) and the growing-crop info window can offer it.
  // Returns the boost def + a live count getter, or null if the catalog has no
  // grow boost.
  const GROW_BOOST_KEY = "insta_grow";
  const growBoostDef = () => deps.boostCatalog.get(GROW_BOOST_KEY) ?? null;
  deps.hud.getSpeedGrowBoost = () => {
    const def = growBoostDef();
    if (!def) return null;
    return { name: def.name, icon: `${BASE}assets/boosts/${def.icon}`, count: () => deps.state.boostCount(def.key) };
  };

  deps.hud.growAll = createGrowMany(deps, GROW_BOOST_KEY, onlineGameplayBlocked);

  /** The eligible Insta-Grow target beneath one world point. Resolve the 4x4 plot to
   * its origin so crossing several of its tiles during a drag still spends one use. */
  const instaGrowTargetAtWorld = (
    col: number, row: number, wx: number, wy: number,
  ): InstaGrowTarget | null => {
    const objectId = deps.field.objectAtPoint(wx, wy);
    const selectedPot = objectId && deps.field.objectDefOf(objectId)?.zombiePot
      ? deps.zombies.potFor(objectId)
      : null;
    if (objectId && selectedPot?.busy && !selectedPot.ready)
      return { kind: "pot", instanceId: objectId };
    const origin = deps.field.plotOriginAt(col, row);
    const crop = origin ? deps.field.cropInfoAt(origin.oc, origin.or) : null;
    return origin && crop && !crop.ripe && !crop.noInstaGrow ? { kind: "crop", ...origin } : null;
  };

  // Ripen exactly one resolved crop or active Zombie Pot and spend one use. A stale
  // target is ignored, which makes backtracking and state changes during a stroke safe.
  // When the last use is spent the tool auto-unequips back to the select tool.
  const applyInstaGrowTarget = (target: InstaGrowTarget): boolean => {
    const def = growBoostDef();
    if (!def) return false;
    if (deps.state.boostCount(def.key) <= 0) { deps.hud.setMode("walk"); return false; }
    if (target.kind === "pot" && deps.zombies.finishCombineNow(target.instanceId)) {
      if (deps.state.onInventory) deps.state.onInventory({ type: "use", key: def.key, target: "zombie_pot" }, { count: -1 });
      else deps.state.useBoost(def.key);
      deps.audio.play("instaGrow");
      const p = deps.field.objectWorkPoint(target.instanceId);
      if (p) deps.floatText(p.x, p.y - 48, tr("Ready!"));
      deps.saveManager.save();
      if (deps.state.boostCount(def.key) <= 0) deps.hud.setMode("walk");
      return true;
    }
    if (target.kind !== "crop") return false;
    const grown = deps.field.growCropAt(target.oc, target.or);
    if (!grown) return false; // no longer growing -> keep tool equipped
    if (deps.state.onInventory) deps.state.onInventory({ type: "use", key: def.key, oc: grown.oc, or: grown.or }, { count: -1 });
    else deps.state.useBoost(def.key);
    deps.audio.play("instaGrow");
    const c = deps.field.plotCenterOf(grown.oc, grown.or);
    deps.floatText(c.x, c.y, tr("Grew!"));
    if (deps.state.boostCount(def.key) <= 0) deps.hud.setMode("walk"); // used up -> unequip
    return true;
  };

  const tryInstaGrow = (col: number, row: number, wx: number, wy: number): boolean => {
    const target = instaGrowTargetAtWorld(col, row, wx, wy);
    return target ? applyInstaGrowTarget(target) : false;
  };

  // Set by applyBoost when a GIFT voucher spawns its zombie: the new unit's id, which
  // onUseBoost sends with the voucher `use` so the server can grant that same unit.
  // Null for every other boost effect.
  let giftUnitId: string | null = null;
  let powerUnitIds: { id: string; oc: number; or: number }[] = [];
  let growTarget: { oc: number; or: number } | null = null;
  // ONLINE: what a farm-wide power (Insta-Harvest / Insta-Plow) just paid out, summed
  // over every plot and tree it hit. The server owns these rewards, but sending them as
  // the power command's optimistic delta keeps the top-bar counters rising with the
  // per-plot popups instead of a beat later, on reconcile.
  let powerGold = 0;
  let powerXp = 0;
  // The Insta-Harvest just applied left zombie crops alone (the Settings switch).
  // Sent with the power command so the server's sweep skips them too.
  let powerSkipZombies = false;

  // Apply a farm-usable boost's effect. Returns true if it actually did anything
  // (so a no-op — e.g. Insta-Harvest with nothing ripe — doesn't waste the boost).
  const applyBoost = (def: BoostDef): boolean => {
    const c = tileCenter(deps.walk.tile.col, deps.walk.tile.row); // float near the farmer
    if (def.effect === "grow") {
      const grown = deps.field.growSomeCrops(def.amount || 1); // single-use: grows one crop
      growTarget = grown[0] ?? null;
      if (grown.length) { deps.audio.play("instaGrow"); deps.floatText(c.x, c.y, trMsg`Grew ${grown.length}!`); }
      return grown.length > 0;
    }
    if (def.effect === "harvest") {
      let harvested = 0;
      powerSkipZombies = !getInstaHarvestZombies();
      // Insta-Harvest is one atomic action: snapshot every zombie's neighbours so
      // harvesting a ripe adjacent vegetable earlier in this loop cannot erase it.
      const mutationContexts = new Map(deps.field.ripePlots().filter((plot) => plot.isZombie)
        .map((plot) => [`${plot.oc}:${plot.or}`, deps.field.zombieMutationContextAt(plot.oc, plot.or)]));
      for (const pl of deps.field.ripePlots()) {
        if (pl.isZombie && (powerSkipZombies || !deps.zombies.canHarvestZombie())) continue;
        const r = deps.field.harvestAt(pl.oc, pl.or);
        if (!r) continue;
        // Life Force: a zombie above the farm's level can fail to grow (offline roll; the
        // server rolls it online). The crop is spent and pays its XP, but nothing spawns.
        const failed = !!r.zombieKey && deps.zombieHarvestFailsLocally(r.zombieKey);
        deps.state.recordHarvest(r.key, !!r.zombieKey && !failed);
        const cropCenter = deps.field.plotCenterOf(pl.oc, pl.or);
        if (!failed) deps.popHarvestIcon(r, cropCenter.x, cropCenter.y);
        // Every plot pays exactly what harvesting it by hand would (see JobSystem):
        // farmer-adjusted gold for a vegetable, XP for both kinds.
        const gold = r.zombieKey ? 0 : deps.state.farmerHarvestGold(r.sell, r.fertilized);
        const xp = harvestXp(r.xp, deps.field.hasPlowFree());
        let harvestAliases: readonly string[] = [];
        if (deps.state.onFarm) {
          if (r.zombieKey) {
            const context = mutationContexts.get(`${pl.oc}:${pl.or}`) ?? r.mutationContext!;
            const unit = deps.zombies.spawnVerified(r.zombieKey, pl.oc + 1, pl.or + 1,
              deps.offlineHarvestMutation(r.zombieKey, context));
            if (!unit) continue;
            harvestAliases = deps.unitSubjectAliasesOf(unit);
            powerUnitIds.push({ id: unit.id, oc: pl.oc, or: pl.or });
          }
          // The server receives one semantic power command from onUseBoost below;
          // individual optimistic harvests must not become commands. Their totals
          // ride along as that command's optimistic delta so the counters move now.
        } else {
          if (gold) deps.state.addGold(gold);
          deps.state.addXp(xp);
          if (r.zombieKey && !failed) {
            const context = mutationContexts.get(`${pl.oc}:${pl.or}`) ?? r.mutationContext!;
            // spawnVerified, not spawn: the army may be full with the Mausoleum still
            // open (canHarvestZombie above passes on either), and plain spawn would
            // return null there — silently deleting a zombie whose crop is now spent.
            harvestAliases = deps.unitSubjectAliasesOf(
              deps.zombies.spawnVerified(r.zombieKey, pl.oc + 1, pl.or + 1,
                deps.offlineHarvestMutation(r.zombieKey, context))
            );
          }
        }
        powerGold += gold;
        powerXp += xp;
        if (!failed) {
          deps.questBus.post(
            r.isZombie ? QuestEvent.ZombieHarvested : QuestEvent.CropHarvested,
            r.name, 1, harvestAliases
          );
        }
        // Same hook the farmer's own harvests use, so an Insta-Harvest can lure a boss
        // too. The first plot to hit takes it: every later roll in this sweep sees an
        // event already running and stops.
        const bossToken = !r.isZombie && deps.onCropHarvested(
          { key: r.key, growMs: r.growMs, value: r.sell }, cropCenter.x, cropCenter.y
        );
        // Each plot pops its OWN reward numbers, in this one frame, so the farm
        // reads as having been harvested all at once (as the original game did).
        if (r.zombieKey) {
          deps.floatText(cropCenter.x, cropCenter.y, trMsg`+${xp}xp`);
          if (failed) deps.floatText(cropCenter.x, cropCenter.y, tr("It didn't make it!"), 0.42);
        } else {
          deps.floatText(cropCenter.x, cropCenter.y, trMsg`+${gold}g${r.fertilized ? " ×2" : ""}`);
          if (xp) deps.floatText(cropCenter.x, cropCenter.y, trMsg`+${xp}xp`, 0.42);
          if (bossToken) deps.floatText(cropCenter.x, cropCenter.y, tr("+1 Boss Token!"), xp ? 0.84 : 0.42);
        }
        harvested++;
      }
      // Trees are part of the same immediate, farm-wide activation. Online, the
      // single power command below awards them authoritatively; locally we mirror
      // the normal tree harvest's gold, quest event, and regrow timer.
      for (const id of deps.field.ripeTreeIds()) {
        const treeDef = deps.field.objectDefOf(id);
        const treeAt = deps.field.objectWorkPoint(id);
        const baseGold = deps.field.harvestObject(id);
        if (!treeDef || baseGold === null) continue;
        deps.state.recordTreeHarvest();
        const gold = deps.state.farmerHarvestGold(baseGold);
        if (!deps.state.onFarm) deps.state.addGold(gold);
        powerGold += gold;
        deps.questBus.post(QuestEvent.CropHarvested, treeDef.name);
        if (treeAt) deps.floatText(treeAt.x, treeAt.y, trMsg`+${gold}g`);
        harvested++;
      }
      if (harvested) deps.floatText(c.x, c.y, trMsg`Harvested ${harvested}!`);
      return harvested > 0;
    }
    if (def.effect === "plow") {
      const plowed = deps.field.replowSpent();
      const xp = plowXp(deps.field.hasPlowFree());
      // The boost replaces only the gold cost: its XP matches the same plots being
      // plowed manually. Online the server credits it authoritatively; the total
      // rides along as the power command's optimistic delta (see onUseBoost).
      if (plowed.length && !deps.state.onInventory) deps.state.addXp(xp * plowed.length);
      powerXp += xp * plowed.length;
      for (const pl of plowed) {
        deps.state.recordPlowed();
        deps.questBus.post(QuestEvent.SoilPlowed, "Plow");
        deps.questBus.post(QuestEvent.NewSoilPlowed, "Plow");
        // Same as harvest: every plot shows its own reward in this one frame.
        const at = deps.field.plotCenterOf(pl.oc, pl.or);
        deps.floatText(at.x, at.y, tr("Plowed!"));
        if (xp) deps.floatText(at.x, at.y, trMsg`+${xp}xp`, 0.42);
      }
      if (plowed.length) deps.floatText(c.x, c.y, trMsg`Plowed ${plowed.length}!`);
      return plowed.length > 0;
    }
    if (def.effect === "gift") {
      if (!def.giftZombieKey) return false;
      // 1 per farm: don't spawn a duplicate of a gift zombie you already own.
      if (ownsGiftZombie(def.giftZombieKey)) { deps.floatText(c.x, c.y, trMsg`Already have ${tr(def.name)}!`); return false; }
      if (!deps.zombieDefs.has(def.giftZombieKey)) return false;
      // ONLINE, the voucher `use` grants this unit server-side, so spawn it verified
      // (no onGrant) and hand its id to onUseBoost to send. A full active farm files
      // the award in Received instead — the server does exactly the same, and reports
      // no created id for it, so `giftUnitId` must stay null on that path.
      // The server re-checks the catalog key, voucher count, and 1-per-farm rule.
      const unit = deps.grantEarnedZombie(def.giftZombieKey);
      giftUnitId = unit?.id ?? null;
      deps.floatText(c.x, c.y, unit ? trMsg`Got ${tr(def.name)}!` : trMsg`${tr(def.name)} sent to Received!`);
      return true;
    }
    // concentration / dice are spent on the Invade screens, not on the farm.
    deps.floatText(c.x, c.y, tr("Used during invasions"));
    return false;
  };

  return { onlineGameplayBlocked, GROW_BOOST_KEY, growBoostDef, instaGrowTargetAtWorld, applyInstaGrowTarget, tryInstaGrow };
}
