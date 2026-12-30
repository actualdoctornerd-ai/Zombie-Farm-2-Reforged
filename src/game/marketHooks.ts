// The Market's purchase handlers: buying objects to place, the shed's look, building
// upgrades (shed, Mausoleum), Farm Size and ground climates.
import { msg as trMsg, t as tr } from "../i18n";
import { ensureObjectTextures, PlaceableDef, placeablePurchaseLimit, objectTint, type GameAssets } from "../assets";
import { accountEndlessBestTier } from "../raid/endlessPerks";
import { objectSkinOptions, resolveObjectSkin } from "../objectSkins";
import { Field } from "../Field";
import { ZombieField } from "../zombie/ZombieField";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import { EconomyClient } from "../net/economy";
import { QuestBus, QuestEvent } from "../quest/events";
import { QuestSystem } from "../quest/QuestSystem";
import { tileCenter } from "../iso";
import { buyXp } from "../economy";
import { BASE } from "../base";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface MarketHooksDeps {
  readonly assets: GameAssets;
  readonly audio: AudioManager;
  readonly clampCamera: () => void;
  readonly economy: EconomyClient | null;
  readonly field: Field;
  readonly floatText: (x: number, y: number, msg: string, delay?: number) => void;
  readonly hud: Hud;
  readonly objectAliases: ReadonlyMap<string, readonly string[]>;
  readonly onlineGameplayBlocked: () => boolean;
  readonly placeCatalog: Map<string, PlaceableDef>;
  readonly questBus: QuestBus;
  readonly quests: QuestSystem;
  receiving: number | null;
  readonly refreshShedCap: () => void;
  retrieving: { key: string; instanceId: string } | null;
  readonly saveManager: SaveManager;
  readonly showPurchaseXp: (xp: number, at?: { x: number; y: number; }) => void;
  readonly state: GameState;
  readonly syncWorldToFarm: () => void;
  readonly visiting: boolean;
  readonly zombies: ZombieField;
}

export function createMarketHooks(deps: MarketHooksDeps) {

  // ---- object buy / place / move ----
  // The Market offers only the NEXT shed above the current tier; report the placed
  // shed's capacity (0 = none) so it can filter to that single card.
  deps.hud.getShedSlots = () => {
    const id = deps.field.shedId();
    return id ? deps.field.objectDefOf(id)?.storageSlots ?? 0 : 0;
  };
  // The shed's look, which an upgrade otherwise takes away for good. Every tier at
  // or below the placed one is offered: the Market only ever sells the NEXT shed up,
  // so that set is exactly the sheds this farm has owned (see objectSkins).
  deps.hud.getShedAppearance = () => {
    if (deps.visiting) return null; // a visitor is looking at someone else's shed
    const id = deps.field.shedId();
    const def = id ? deps.field.objectDefOf(id) : null;
    if (!id || !def) return null;
    const options = objectSkinOptions(def, deps.placeCatalog.values());
    if (!options.length) return null;
    return {
      options: options.map((o) => ({
        key: o.key, name: o.name, portrait: `${BASE}assets/objects/${o.sprite}`,
        tint: objectTint(o.color), slots: o.storageSlots ?? 0,
      })),
      current: deps.field.objectSkinOf(id)?.key ?? def.key,
      realName: def.name,
      slots: def.storageSlots ?? 0,
    };
  };
  deps.hud.onPickShedAppearance = async (key) => {
    const id = deps.field.shedId();
    const def = id ? deps.field.objectDefOf(id) : null;
    if (!id || !def) return;
    const skin = resolveObjectSkin(def, key, deps.placeCatalog.values());
    // The chosen art is almost never the one already in the atlas — objects load
    // lazily, and the whole point of this list is the tiers that are no longer on
    // the farm. Load before applying or the shed draws empty.
    if (skin) await ensureObjectTextures(deps.assets, skin);
    if (!deps.field.setObjectSkin(id, skin)) return;
    deps.audio.play("place");
    deps.saveManager.save();
  };
  deps.hud.objectLimitReached = (def) => {
    const limit = placeablePurchaseLimit(def);
    if (limit === undefined) return false;
    const placed = deps.field.objectKeyCounts()[def.key] ?? 0;
    const stored = deps.state.storedItems.find((item) => item.key === def.key)?.count ?? 0;
    return placed + stored >= limit;
  };
  // Colored graves gate planting their zombie class (Blue/Red/Silver).
  deps.hud.hasGrave = (color) => deps.field.hasGrave(color);
  // Lets crop cards quote the harvest XP the Plowing Monolith actually pays out.
  deps.hud.hasPlowFree = () => deps.field.hasPlowFree();

  // ---- Farm Size upgrade (Market → Upgrade tab) ----
  // Buying an expansion grows the field (origin stays at 0,0 so nothing on the farm
  // moves) and re-fits the backdrop/foliage/camera to the new size. Sizes are bought
  // in order (30 → 40 → 50 → 60 → 70). Each tier has a gold card and a brains card;
  // buying either grows the farm, so the other currency's card then reads as owned.
  deps.hud.setUpgrades(deps.assets.upgrades.mapSize);
  deps.hud.getMapSize = () => deps.field.w;
  deps.hud.isQuestComplete = (id) => deps.quests.isCompleted(id);
  deps.hud.questTitle = (id) => deps.assets.quests[id]?.title;
  deps.hud.onBuyUpgrade = async (size, currency) => {
    if (deps.onlineGameplayBlocked()) return false;
    const up = deps.assets.upgrades.mapSize.find((u) => u.size === size);
    if (!up || size <= deps.field.w || deps.state.level < up.level) return false;
    // Endless's farm size is for sale only past its tier (the Worker refuses it too).
    if (up.endlessTier && accountEndlessBestTier() < up.endlessTier) return false;
    // A quest's farm size (Omni-Farmer's 90x90) only once that quest is done; ditto.
    if (up.quest && !deps.quests.isCompleted(up.quest)) return false;
    // Enforce sequential purchase: only the immediate next tier is buyable.
    const nextSize = Math.min(
      ...deps.assets.upgrades.mapSize.filter((u) => u.size > deps.field.w).map((u) => u.size)
    );
    if (size !== nextSize) return false;
    const cost = currency === "brains" ? up.brains : up.gold;
    // ONLINE: the server owns the farm size — it prices + debits the upgrade (and can
    // reject it). Wait for settlement before changing the playable boundary.
    if (deps.economy) {
      const funds = currency === "brains" ? deps.state.brains : deps.state.gold;
      if (funds < cost) return false;
      if (!deps.economy.submitShopSize(size, currency, cost)) return false;
      try { await deps.economy.settleBeforeDependency(); } catch { return false; }
      if (deps.field.w !== size) return false;
    } else if (!(currency === "brains" ? deps.state.spendBrains(up.brains) : deps.state.spendGold(up.gold))) {
      return false; // offline: insufficient funds in the chosen currency
    } else {
      deps.field.resize(size, size);
      deps.syncWorldToFarm();
      deps.clampCamera();
    }
    deps.audio.play("buy");
    deps.saveManager.save(); // persist the new size (server owns it; blob is an offline cache)
    deps.hud.showToast(trMsg`Farm expanded to ${size}×${size}!`);
    deps.questBus.post(QuestEvent.ItemBought, up.name);
    return true;
  };

  // ---- Ground/climate skins (Market → Upgrade → Ground) ----
  // Buying a skin charges gold, repaints the farm, and records ownership so it can
  // be re-applied for free later. Grassy is the free default (always owned).
  deps.hud.setClimates(deps.assets.upgrades.climate);
  deps.hud.getClimate = () => deps.field.climate;
  deps.hud.ownsClimate = (terrain) => deps.state.ownsClimate(terrain);
  deps.hud.onBuyClimate = async (c) => {
    if (deps.onlineGameplayBlocked()) return false;
    if (deps.state.ownsClimate(c.terrain) || c.terrain === "grass") return false;
    if (deps.state.level < c.level) return false;
    // ONLINE: the server owns the climate set — it prices + debits the skin (and can
    // reject it). Wait for settlement before applying or saving the presentation.
    if (deps.economy) {
      if (deps.state.gold < c.gold) return false;
      if (!deps.economy.submitShopClimate(c.terrain, c.gold)) return false;
      try { await deps.economy.settleBeforeDependency(); } catch { return false; }
      if (!deps.state.ownsClimate(c.terrain)) return false;
    } else if (!deps.state.spendGold(c.gold)) {
      return false;
    } else {
      deps.state.addOwnedClimate(c.terrain);
    }
    deps.field.setClimate(c.terrain);
    deps.saveManager.save();
    deps.hud.showToast(trMsg`${tr(c.name)} applied!`);
    deps.questBus.post(QuestEvent.ItemBought, c.name);
    deps.audio.play("buy");
    return true;
  };
  deps.hud.onApplyClimate = (c) => {
    if (!deps.state.ownsClimate(c.terrain) && c.terrain !== "grass") return;
    deps.field.setClimate(c.terrain);
    deps.saveManager.save();
    deps.audio.play("menuClick");
  };

  // Upgrade an already-placed building (storage shed / Mausoleum) to a bigger tier
  // IN PLACE (no re-placement): charge, swap its type/sprite, and raise its capacity.
  const upgradeBuilding = (def: PlaceableDef, id: string | null) => {
    if (deps.onlineGameplayBlocked()) return;
    if (!id) return;
    if (deps.state.level < def.level) return;
    const xp = buyXp(def.cost, def.xp, !!def.brainsNeeded, def.category);
    // Server-owned upgrade (online, priced): the server charges the new shed's full
    // price, swaps the ownership record, and grants the xp. The old shed is given up
    // with no refund — same as the local path. A legacy shed the server doesn't know
    // is rejected, and the optimistic debit reconciles away.
    const from = deps.field.objectDefOf(id);
    const serverObject = !!deps.economy && !!from && def.cost > 0;
    if (serverObject) {
      const have = def.brainsNeeded ? deps.state.brains : deps.state.gold;
      if (have < def.cost) return; // optimistic affordability; server re-checks
      deps.economy!.submitObject(
        { type: "upgrade", fromKey: from!.key, toKey: def.key, instanceId: id },
        def.brainsNeeded ? { brains: -def.cost, xp } : { gold: -def.cost, xp }
      );
    } else {
      const paid = def.brainsNeeded ? deps.state.spendBrains(def.cost) : deps.state.spendGold(def.cost);
      if (!paid) return;
      deps.state.addXp(xp);
    }
    deps.audio.play("buy");
    deps.field.replaceObjectDef(id, def);
    if (def.storageSlots) deps.refreshShedCap(); // the shed IS the capacity — derived, so read it back
    deps.saveManager.save();
    const o = deps.field.objectOriginOf(id);
    if (o) {
      const c = tileCenter(o.oc, o.or);
      deps.floatText(c.x, c.y, trMsg`-${def.cost}${def.brainsNeeded ? tr("b") : tr("g")}`);
      deps.showPurchaseXp(xp, c);
    }
    deps.questBus.post(QuestEvent.ItemBought, def.name, 1, deps.objectAliases.get(def.key) ?? []);
  };

  // Buying an object from the market: load its sprite(s) (lazy). A shed or Mausoleum
  // with one already placed UPGRADES it in place; otherwise enter placement. Fruit
  // trees have a second (growing) frame to preload.
  deps.hud.onBuy = async (def) => {
    if (deps.onlineGameplayBlocked()) return;
    if (deps.hud.objectLimitReached?.(def)) return;
    // A purchase is never a free placement. Dropping both armings here covers the
    // one case the def check in onModeChange cannot see: buying the SAME key that a
    // pending retrieve holds, where the tap would spend the shed copy and hand the
    // player their purchase for nothing.
    deps.retrieving = null;
    deps.receiving = null;
    await ensureObjectTextures(deps.assets, def);
    if (def.storageSlots && deps.field.shedId()) upgradeBuilding(def, deps.field.shedId()); // upgrade, don't place
    // A placed Mausoleum upgrades in place too; a lower/equal tier is a no-op.
    else if (def.zombieStorage && deps.field.mausoleumId()) {
      if ((def.zombieSlots ?? 0) > deps.zombies.mausoleumTierSlots) upgradeBuilding(def, deps.field.mausoleumId());
    }
    else if (def.zombiePatch && deps.field.patchId()) return; // only one Zombie Patch
    else if (def.graveColor && deps.field.hasGrave(def.graveColor)) return; // already own this grave
    else deps.hud.setPlacing(def);
  };

  return { upgradeBuilding };
}
