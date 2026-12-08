import { canMirrorObject, turnCount, turnFlip, ensureObjectTextures, PlaceableDef, ZombieDef, zombiePortrait, raidRewardImage, objectTint, canSellPlaceable } from "../assets";
import { MAX_ZOMBIE_POTS, noRoomForAnother } from "../placementLimit";
import { Field, objectFootprint, OBJECT_WASH_MOVE } from "../Field";
import { storeBlock, storeBlockLabel, storeBlockMessage } from "../storeRules";
import { Actor } from "../Actor";
import { WalkController } from "../WalkController";
import { ZombieField } from "../zombie/ZombieField";
import { parseReceivedZombie } from "../zombie/receivedReward";
import { fallenToInfo } from "../zombie/memorial";
import { GameState } from "../GameState";
import { takeStoredObject } from "../storedObjectOwnership";
import { describeStoredSale, planStoredSale } from "../shedBulkSell";
import { Hud, ReceivedView, type Mode } from "../hud";
import { JobSystem } from "../JobSystem";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import * as profiles from "../save/profiles";
import * as api from "../net/api";
import { EconomyClient } from "../net/economy";
import { QuestBus, QuestEvent } from "../quest/events";
import { tileCenter } from "../iso";
import { buyXp, sellBack } from "../economy";
import { awardedSellValue } from "../awardSellValue";
import { BASE } from "../base";
import { TutorialController } from "../tutorial/TutorialController";
import type { HarvestTarget } from "../harvestStroke";
import { captureLayout, cleanLayoutName, isLayout, layoutsSynced, loadLayouts, markLayoutsSynced, MAX_LAYOUTS, planLayout, saveLayouts, type LayoutItem, type PlacedNow, type SavedLayout } from "../farmLayouts";
import { withFarmerBonuses } from "../zombie/statDisplay";
import type { GameAssets } from "../assets";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface FarmObjectsDeps {
  activePotId: string | null;
  readonly actor: Actor;
  readonly assets: GameAssets;
  readonly audio: AudioManager;
  carrying: { id: string; def: PlaceableDef; turn: number } | null;
  carryingPlot: { oc: number; or: number } | null;
  readonly economy: EconomyClient | null;
  readonly enqueueHarvestTarget: (target: HarvestTarget) => boolean;
  readonly field: Field;
  readonly floatText: (x: number, y: number, msg: string, delay?: number) => void;
  readonly hud: Hud;
  readonly isNight: boolean;
  readonly jobs: JobSystem;
  readonly lanternOn: boolean;
  readonly lanternTapEnabled: boolean;
  readonly objectAliases: ReadonlyMap<string, readonly string[]>;
  readonly objectPurchases: Map<string, { cost: number; currency: "gold" | "brains"; }>;
  readonly onlineFarm: boolean;
  readonly onlineGameplayBlocked: () => boolean;
  readonly placeByName: Map<string, PlaceableDef>;
  readonly placeCatalog: Map<string, PlaceableDef>;
  placeTurn: number;
  readonly questBus: QuestBus;
  receiving: number | null;
  readonly refreshArmyCap: () => void;
  readonly refreshShedCap: () => void;
  retrieving: { key: string; instanceId: string } | null;
  readonly saveManager: SaveManager;
  readonly setLantern: (on: boolean) => void;
  readonly showPurchaseXp: (xp: number, at?: { x: number; y: number; }) => void;
  readonly state: GameState;
  readonly storedInstanceId: (key: string) => string | undefined;
  readonly storedInstanceIds: (key: string) => readonly string[];
  readonly storedObjectIds: Map<string, string[]>;
  readonly tryInstaGrow: (col: number, row: number, wx: number, wy: number) => boolean;
  readonly tutorial: TutorialController;
  readonly visiting: boolean;
  readonly walk: WalkController;
  readonly zombieDefs: Map<string, ZombieDef>;
  readonly zombies: ZombieField;
}

export function createFarmObjects(deps: FarmObjectsDeps) {
  deps.hud.onRetrieveItem = async (key) => {
    if (deps.onlineGameplayBlocked()) return;
    const def = deps.placeCatalog.get(key);
    if (!def) return;
    // Resolve the copy being taken out BEFORE entering placement: a shed slot with
    // no identity behind it would otherwise flick placement mode on and straight
    // back off, which reads as the panel closing and nothing happening.
    const instanceId = deps.storedInstanceId(key);
    if (!instanceId) {
      deps.hud.showToast("That item is no longer in your shed.");
      return;
    }
    await ensureObjectTextures(deps.assets, def);
    deps.hud.setPlacing(def); // enter placement mode (fires onModeChange first)
    deps.retrieving = { key, instanceId }; // ...then arm retrieval so onModeChange doesn't clear it
  };

  // ---- Received rewards: resolve the raw key list into displayable cards ----
  // Entries are heterogeneous strings: boost names, a brains-currency drop, and
  // decorations. A decoration resolves to a placeable by display name, or (when
  // the placeable's name differs from the reward's) via the drop's `tile` key —
  // so nearly every loot/reward decor can now be placed. Anything that still
  // resolves to no placeable (e.g. the Rusty Fragment key-piece) is a trophy.
  const receivedDef = (entry: string): PlaceableDef | undefined =>
    deps.placeByName.get(entry) ?? deps.placeCatalog.get(deps.assets.drops[entry]?.tile ?? "");
  const receivedViews = (): ReceivedView[] =>
    deps.state.received.map((entry, index): ReceivedView => {
      const zombie = parseReceivedZombie(entry);
      if (zombie) {
        const def = deps.zombieDefs.get(zombie.key);
        return {
          index, name: def?.name ?? "Zombie reward", icon: zombiePortrait(zombie.key),
          kind: "zombie",
          // Names the destination the claim will actually pick (see onClaimReceived).
          actionLabel: deps.zombies.canAdd() ? "Deploy to farm" : "Store in Mausoleum",
        };
      }
      const boost = deps.assets.boosts.find((b) => b.name === entry);
      if (boost)
        return { index, name: entry, icon: `${BASE}assets/boosts/${boost.icon}`, kind: "boost", actionLabel: "Claim" };
      const drop = deps.assets.drops[entry];
      if (drop?.brains)
        return { index, name: entry, icon: BASE + "assets/ui/topbar_brain_icon.png", kind: "brains", actionLabel: "Claim" };
      const pdef = receivedDef(entry);
      const dropArt = raidRewardImage(deps.assets, entry);
      if (pdef)
        return {
          index, name: entry, icon: dropArt || `${BASE}assets/objects/${pdef.sprite}`,
          // Only the catalog sprite carries the def's tint; a loot atlas image is
          // already coloured and must not be multiplied again.
          tint: dropArt ? undefined : objectTint(pdef.color),
          kind: "placeable", actionLabel: "Place",
          sellable: pdef.category !== "functional",
          // Asked of the def rather than of a placed object, because there is no
          // object yet — same rule, one step earlier (see canStore).
          storable: canStore(pdef),
        };
      return { index, name: entry, icon: dropArt, kind: "trophy", actionLabel: "" };
    });
  deps.hud.getReceived = receivedViews;

  // Claim a boost/currency reward: apply its effect, then remove it from Received.
  deps.hud.onClaimReceived = (index) => {
    if (deps.onlineGameplayBlocked()) return;
    const entry = deps.state.received[index];
    if (entry == null) return;
    const zombie = parseReceivedZombie(entry);
    if (zombie) {
      // Deploy onto the farm whenever the army has room, and fall back to the
      // Mausoleum only when it does not — mirrors the Worker's storage.claim, so both
      // sides agree on where the unit lands (client zombieMax already carries the
      // placed army bonus online). A full crypt must not strand an earned reward
      // while there is a free army slot standing empty.
      const deploy = deps.zombies.canAdd();
      if (!deploy && !deps.field.mausoleumId()) { deps.hud.showToast("Place a Mausoleum before claiming this zombie."); return; }
      if (!deploy && deps.zombies.mausoleumFull) { deps.hud.showToast("Make room in the Mausoleum first."); return; }
      if (deps.economy && !deps.economy.submitStorageClaim(entry, {})) return;
      // The Almanac counted this species when the reward was EARNED; claiming only
      // moves it, so counting again here would inflate the lifetime tally.
      deps.zombies.grantReward(zombie.key, deps.walk.tile.col, deps.walk.tile.row, zombie.id, !deploy,
        { recordDiscovery: false });
      deps.state.takeReceivedAt(index);
      deps.saveManager.flushCritical();
      return;
    }
    const boost = deps.assets.boosts.find((b) => b.name === entry);
    if (boost) {
      // ONLINE: atomically consume Received into the server-owned boost inventory.
      // OFFLINE: the local save owns both buckets.
      if (deps.economy) {
        if (!deps.economy.submitStorageClaim(entry, { inventoryKey: boost.key })) return;
      } else deps.state.addBoost(boost.key);
      deps.state.takeReceivedAt(index);
      return;
    }
    const drop = deps.assets.drops[entry];
    if (drop?.brains) {
      const amt = parseInt(entry, 10);
      if (deps.economy) {
        // The v3 server deliberately refuses legacy premium-currency entries.
        if (!deps.economy.submitStorageClaim(entry, {})) return;
      } else if (amt > 0) deps.state.addBrains(amt);
      deps.state.takeReceivedAt(index);
    }
  };
  deps.hud.onPlaceReceived = async (index) => {
    if (deps.onlineGameplayBlocked()) return;
    const entry = deps.state.received[index];
    const def = entry ? receivedDef(entry) : undefined;
    if (!def) return;
    await ensureObjectTextures(deps.assets, def);
    deps.hud.setPlacing(def);
    deps.receiving = index; // arm after setPlacing so onModeChange doesn't clear it
  };

  // Shelve a decoration reward without ever putting it on the farm. The two-step
  // place-then-store dance it replaces also meant finding somewhere to drop an object
  // you did not want out, which on a full farm could be nowhere at all.
  deps.hud.onStoreReceived = (index) => {
    if (deps.onlineGameplayBlocked()) return false;
    const entry = deps.state.received[index];
    const def = entry ? receivedDef(entry) : undefined;
    // Re-checked here rather than trusted from the card: the shed can fill up between
    // the panel rendering and the tap (a second reward stored, a reconcile landing).
    if (!entry || !def || !canStore(def)) {
      if (def) deps.hud.showToast("Your shed is full.");
      return false;
    }
    if (deps.economy) {
      // Claim into an authoritative object and shelve it in the same ordered batch —
      // the same two-command shape the direct sale uses, so the object exists only
      // long enough to be filed. The shed count then arrives with the reconcile.
      const instanceId = `reward-store-${crypto.randomUUID()}`;
      if (!deps.economy.submitStorageClaim(entry, { localObjectId: instanceId })) return false;
      deps.economy.submitObjectStatus(instanceId, "stored");
    } else if (!deps.state.storeItem(def.key)) return false; // offline: the save owns the shed
    deps.state.takeReceivedAt(index);
    deps.audio.play("menuClick");
    return true;
  };
  const cancelCarry = () => {
    deps.carrying = null;
    deps.carryingPlot = null;
    deps.hud.refreshHeldTool(); // the Store slot stops offering "Turn"
    deps.field.setObjectHighlight(null); // drop any "this drop shelves it" wash on the shed
    deps.field.hideObjectCursor();
    deps.field.hideCursor();
  };

  // The Rotate tool is context-sensitive: while placing it spins the ghost, while
  // carrying (Move) it spins the carried object, and otherwise it toggles a
  // standalone rotate mode (tap any placed object to flip it). This keeps a single
  // button meaning "rotate whatever I'm working with" in every situation.
  /** Say why an object refuses to turn. See `canMirrorObject`: turning is a mirror, and
   *  a mirrored sign reads backwards, so art with writing on it does not turn at all. */
  const sayCannotRotate = (def: PlaceableDef) =>
    deps.hud.showToast(`The ${def.name}'s sign would read backwards, so it can't be turned.`);

  const rotateCurrent = () => {
    if (deps.hud.mode === "place" && deps.hud.placing) {
      if (!canMirrorObject(deps.hud.placing)) { sayCannotRotate(deps.hud.placing); return; }
      deps.placeTurn = (deps.placeTurn + 1) % turnCount(deps.hud.placing);
      deps.field.setGhostTurn(deps.placeTurn);
    } else if (deps.hud.mode === "move" && deps.carrying) {
      if (!canMirrorObject(deps.carrying.def)) { sayCannotRotate(deps.carrying.def); return; }
      deps.carrying.turn = (deps.carrying.turn + 1) % turnCount(deps.carrying.def);
      deps.field.setGhostTurn(deps.carrying.turn);
    } else {
      deps.hud.setMode("rotate");
    }
  };
  deps.hud.onRotateTool = rotateCurrent;
  deps.hud.isHoldingObject = () =>
    (deps.hud.mode === "place" && !!deps.hud.placing) || (deps.hud.mode === "move" && !!deps.carrying);

  // Place the selected object at the pointer tile if the footprint is valid,
  // unlocked, and affordable. Stays in placement mode to place several — except
  // for an item whose last allowed copy this was (see the exit below).
  const tryPlaceObject = (col: number, row: number) => {
    const def = deps.hud.placing;
    if (!def) return;
    if (!deps.retrieving && deps.receiving === null && deps.hud.objectLimitReached?.(def)) return;
    if (def.zombiePot && deps.field.zombiePotCount() >= MAX_ZOMBIE_POTS) {
      deps.hud.showToast(`You can place at most ${MAX_ZOMBIE_POTS} Zombie Pots.`);
      return;
    }
    if (noRoomForAnother(def, deps.field)) return;
    const placeFlip = turnFlip(def, deps.placeTurn);
    const { oc, or } = deps.field.resolveObjectOrigin(def, col, row, placeFlip);
    if (!deps.field.canPlaceObject(oc, or, def, undefined, placeFlip)) return;
    // Retrieving a stored item: already owned, so it's free and places just one.
    if (deps.retrieving) {
      const selected = deps.retrieving;
      if (!takeStoredObject(deps.state, deps.storedObjectIds, selected)) {
        deps.retrieving = null;
        deps.hud.setPlacing(null);
        return;
      }
      deps.field.placeObject(def, oc, or, selected.instanceId, undefined, deps.placeTurn);
      deps.audio.play("place");
      deps.refreshArmyCap(); // re-apply functional effect
      deps.economy?.submitObjectStatus(selected.instanceId, "placed");
      deps.retrieving = null;
      deps.hud.setPlacing(null); // one at a time
      return;
    }
    // Placing a Received reward: also free, consumed from the Received bucket.
    if (deps.receiving !== null) {
      const receivedIndex = deps.receiving;
      const itemName = deps.state.received[receivedIndex];
      // Resolve the reward BEFORE putting anything down, and check it is still the one
      // this placement was armed for. The arming is an INDEX, and claiming or selling
      // another reward re-indexes the bucket underneath it — so it can come to point at
      // a different entry, or past the end entirely. Placing first left that object
      // standing on the farm owned by nobody and paid for by nobody: a Zombie Monolith
      // stranded that way never got the +4, and storing it later took away four slots
      // the cap had never been given.
      if (!itemName || receivedDef(itemName)?.key !== def.key) {
        deps.receiving = null;
        deps.hud.setPlacing(null);
        return;
      }
      const placedId = deps.field.placeObject(def, oc, or, undefined, undefined, deps.placeTurn);
      if (!placedId) return;
      if (deps.economy && !deps.economy.submitStorageClaim(itemName, { localObjectId: placedId })) {
        deps.field.removeObject(placedId);
        return;
      }
      deps.audio.play("place");
      deps.refreshArmyCap();
      deps.state.takeReceivedAt(receivedIndex);
      deps.receiving = null;
      deps.hud.setPlacing(null); // one at a time
      return;
    }
    if (deps.state.level < def.level) return;
    // The Zombie Pot costs 500 GOLD for the first, then a flat 3 BRAINS for every
    // one after — permanently, even if the player sells it (see zombiePotBought).
    const potBought = !!def.zombiePot && deps.state.zombiePotBought;
    const cost = def.zombiePot ? (potBought ? 3 : 500) : def.cost;
    const useBrains = def.zombiePot ? potBought : def.brainsNeeded;
    const xp = buyXp(cost, def.xp, useBrains, def.category);
    // Server-owned object buy: the server debits the exact price, records ownership,
    // and persists the dynamic first/subsequent Zombie Pot pricing flag.
    const serverObject = !!deps.economy && cost > 0;
    if (serverObject) {
      const have = useBrains ? deps.state.brains : deps.state.gold;
      if (have < cost) return; // optimistic affordability; server re-checks
    } else {
      const paid = useBrains ? deps.state.spendBrains(cost) : deps.state.spendGold(cost);
      if (!paid) return;
      deps.state.addXp(xp);
    }
    if (def.zombiePot) deps.state.markZombiePotBought(); // next pot is 3 brains forever
    const placedId = deps.field.placeObject(def, oc, or, undefined, undefined, deps.placeTurn);
    if (def.zombiePot && placedId) {
      deps.objectPurchases.set(placedId, { cost, currency: useBrains ? "brains" : "gold" });
    }
    if (serverObject && placedId) {
      deps.economy!.submitObject(
        { type: "buy", key: def.key, instanceId: placedId },
        useBrains ? { brains: -cost, xp } : { gold: -cost, xp }
      );
      // Persist its layout immediately and promptly settle ownership so a reload
      // cannot strand a newly placed functional object between the two projections.
      deps.saveManager.flushCritical();
      void deps.economy!.settleBeforeDependency().then(() => deps.saveManager.flushCritical()).catch(() => {});
    }
    deps.audio.play("place");
    deps.refreshArmyCap(); // functional effect — no-ops when the placement did not land
    if (def.storageSlots && placedId) deps.refreshShedCap(); // shed capacity
    const c = tileCenter(col, row);
    deps.floatText(c.x, c.y, `-${cost}${useBrains ? "b" : "g"}`);
    deps.showPurchaseXp(xp, c);
    deps.questBus.post(QuestEvent.ItemBought, def.name, 1, deps.objectAliases.get(def.key) ?? []);
    // That may have been the last copy the player is allowed: a Blue Grave, a
    // monolith, the third Zombie Pot. Leave placement mode rather than trail a
    // ghost of something no further tap could ever put down.
    if (deps.hud.objectLimitReached?.(def) || noRoomForAnother(def, deps.field)) deps.hud.setPlacing(null);
  };

  // Move tool: first tap lifts the object under the pointer; next valid tap drops
  // it. Invalid drop keeps it carried; right-click / tool-switch cancels.
  const handleMoveTap = (col: number, row: number, wx: number, wy: number) => {
    if (deps.carrying) {
      const { id, def } = deps.carrying;
      // Dropping a carried item ONTO the shed shelves it, which is the gesture
      // players reach for first and the only one that works on a farm with nowhere
      // left to put the thing down. Same hit test a tap uses, so "on the shed" means
      // what it looks like. Carrying the shed itself is just a move.
      const shed = deps.field.shedId();
      const onShed = !!shed && shed !== id &&
        deps.field.objectAtPoint(wx, wy, id) === shed;
      if (onShed && canStoreObject(id, def) && storeObject(id)) {
        cancelCarry(); // only once the object is really off the farm
        deps.hud.showToast(`${def.name} packed away in your shed.`);
        return;
      }
      const { oc, or } = deps.field.resolveObjectOrigin(
        def, col, row, turnFlip(def, deps.carrying.turn));
      if (deps.field.moveObject(id, oc, or, deps.carrying.turn)) { cancelCarry(); return; }
      // Aimed at the shed, refused by it, and with no room behind it either — a tall
      // sprite covers free ground, so the move is still tried first. Nothing at all
      // happened, so say why the shed would not take it rather than eating the tap.
      const block = onShed ? objectStoreRefusal(id, def) : null;
      if (block) deps.hud.showToast(storeBlockMessage(block, def.name));
      return;
    }
    if (deps.carryingPlot) {
      const from = deps.carryingPlot;
      const { oc, or } = deps.field.plotOriginFor(col, row);
      if (!deps.field.movePlot(from.oc, from.or, oc, or)) return; // blocked: keep holding it
      // The farmer may be walking to the tile this plot just left.
      deps.jobs.cancelAtTile(from.oc, from.or);
      // Layout is client-owned, but WHICH plot exists where is not: without this the
      // next reconcile would put the plot back where the server still thinks it is.
      if (deps.state.onFarm) deps.state.onFarm({ type: "move", oc: from.oc, or: from.or, toOc: oc, toOr: or }, {});
      deps.audio.play("place");
      deps.saveManager.save();
      cancelCarry();
      return;
    }
    // Nothing in hand: pick up whatever is under the tap. An object wins over the
    // plot beneath it, matching every other tool's hit order.
    const id = deps.field.objectAtPoint(wx, wy);
    const def = id ? deps.field.objectDefOf(id) : null;
    if (id && def) {
      deps.carrying = { id, def, turn: deps.field.objectTurnOf(id) };
      deps.hud.refreshHeldTool();
      deps.field.setObjectHighlight(null, OBJECT_WASH_MOVE);
      deps.field.setObjectCursor(def, col, row, id, deps.carrying.turn);
      return;
    }
    const plot = deps.field.plotOriginAt(col, row);
    if (!plot) return;
    if (!deps.field.canMovePlot(plot.oc, plot.or)) {
      // Say why rather than silently ignoring the tap — an unresponsive plot reads
      // as a broken tool.
      deps.hud.showToast("Only bare tilled plots can be moved.");
      return;
    }
    deps.carryingPlot = plot;
    deps.field.setObjectHighlight(null, OBJECT_WASH_MOVE);
    deps.field.setPlotMoveCursor(col, row, plot.oc, plot.or);
  };

  // Gold paid when selling a placed object. Brain prices convert at 1,000g each.
  // An award-only invasion prize has no price to derive a refund from (cost 0, which
  // floors at one gold), so its authored value wins — see raidDropValue.ts. The
  // server prices the same sale from its own copy of that table.
  const sellRefund = (def: PlaceableDef) =>
    awardedSellValue(def.key) ?? sellBack(def.cost, !!def.brainsNeeded);

  /** Functional items are permanent — except the Memorial Statue, which is bought
   *  in quantity and has to be reversible: a player who buys ten and wants two back
   *  otherwise has no way out. Its occupant is handed back to the graveyard by
   *  Field.onMemorialReleased, so a sale costs the plinth and nothing else. */
  const canSellObject = (def: PlaceableDef) => canSellPlaceable(def);

  // Sell a placed object for a refund (used by the Remove tool + object popup).
  const sellObject = (id: string) => {
    if (deps.onlineGameplayBlocked()) return;
    const def = deps.field.objectDefOf(id);
    if (def && !canSellObject(def)) return;
    const o = deps.field.objectOriginOf(id);
    deps.field.removeObject(id);
    if (!def || !o) return;
    deps.audio.play("sell");
    deps.refreshArmyCap(); // reverse functional effect
    const purchase = deps.objectPurchases.get(id);
    const boughtWithBrains = purchase ? purchase.currency === "brains" : !!def.brainsNeeded;
    const refund = purchase ? sellBack(purchase.cost, boughtWithBrains) : sellRefund(def);
    // Every online object sale must reach the ownership service, including free
    // raid/quest rewards claimed from Received. Otherwise the client removes the
    // object only from its layout and reconciliation restores the still-owned copy.
    // A legacy object the server doesn't know is rejected and its optimistic credit
    // is dropped, while its local layout removal remains saved.
    const serverObject = !!deps.economy;
    if (serverObject) {
      deps.economy!.submitObject({ type: "refund", key: def.key, instanceId: id }, { gold: refund });
    } else {
      deps.state.addGold(refund);
    }
    const c = tileCenter(o.oc, o.or);
    deps.objectPurchases.delete(id);
    deps.floatText(c.x, c.y, `+${refund}g`);
  };

  /** Gold ONE stored copy pays. Priced from what that exact copy cost — two Hedges
   *  in the same shed are not worth the same when one was a brain purchase and the
   *  other an award-only raid prize. */
  const storedRefund = (key: string, instanceId: string): number => {
    const def = deps.placeCatalog.get(key);
    if (!def) return 0;
    const purchase = deps.objectPurchases.get(instanceId);
    const boughtWithBrains = purchase ? purchase.currency === "brains" : !!def.brainsNeeded;
    return purchase ? sellBack(purchase.cost, boughtWithBrains) : sellRefund(def);
  };

  /** Resolve selected shed slots into the copies a sale may actually consume.
   *  Anything unsellable is dropped here rather than trusted from the panel, so a
   *  selection that went stale (a Pot shelved into the grid mid-select) can't talk
   *  the sale into a permanent item. */
  const planShedSale = (keys: string[]) => planStoredSale(
    keys.filter((key) => {
      const def = deps.placeCatalog.get(key);
      return !!def && canSellObject(def);
    }),
    deps.storedInstanceIds,
    storedRefund,
  );

  /** Consume one resolved copy: shed projections, placement arming, the purchase
   *  record, and the refund itself. False when that copy was already gone. */
  const sellStoredLot = (lot: { key: string; instanceId: string; refund: number }): boolean => {
    if (!takeStoredObject(deps.state, deps.storedObjectIds, lot)) return false;
    // Selling the copy that is armed for placement would otherwise leave the
    // cursor holding an object the shed no longer has.
    if (deps.retrieving?.instanceId === lot.instanceId) {
      deps.retrieving = null;
      deps.hud.setPlacing(null);
    }
    deps.objectPurchases.delete(lot.instanceId);
    if (deps.economy) {
      deps.economy.submitObject({ type: "refund", key: lot.key, instanceId: lot.instanceId }, { gold: lot.refund });
    } else deps.state.addGold(lot.refund);
    return true;
  };

  deps.hud.onSellStoredItem = async (key) => {
    if (deps.onlineGameplayBlocked()) return false;
    const def = deps.placeCatalog.get(key);
    const instanceId = deps.storedInstanceId(key);
    // A shelved Memorial Statue is always a bare plinth (its occupant went back to
    // the graveyard when it was stored), so selling it from here frees nothing.
    if (!def || !canSellObject(def)) return false;
    if (!instanceId) {
      deps.hud.showToast("That item is no longer in your shed.");
      return false;
    }
    const refund = storedRefund(key, instanceId);
    if (!await deps.hud.confirmInGame(
      `Sell ${def.name}?`,
      `Sell this stored item for ${refund} gold? This cannot be undone.`,
      `Sell +${refund}g`,
    )) return false;
    if (!sellStoredLot({ key, instanceId, refund })) return false;
    deps.audio.play("sell");
    return true;
  };

  // The multi-select sale behind Storage -> Items -> Sell Multiple. Priced and
  // confirmed as ONE act (one dialog, one toast) but submitted as one refund per
  // copy, because that is what the object service owns: even a full 208-slot shed
  // is split into sendable batches by the command queue, so nothing here needs a
  // bulk command.
  deps.hud.getStoredSellTotal = (keys) => planShedSale(keys).gold;
  deps.hud.onSellStoredItems = async (keys) => {
    if (deps.onlineGameplayBlocked()) return null;
    const plan = planShedSale(keys);
    if (!plan.lots.length) {
      deps.hud.showToast("Those items are no longer in your shed.");
      return null;
    }
    const what = describeStoredSale(plan.lots, (key) => deps.placeCatalog.get(key)?.name ?? key);
    if (!await deps.hud.confirmInGame(
      `Sell ${plan.lots.length} stored item${plan.lots.length === 1 ? "" : "s"}?`,
      `${what} — for ${plan.gold.toLocaleString()} gold. This cannot be undone.`,
      `Sell +${plan.gold.toLocaleString()}g`,
    )) return null;
    // Each copy is re-checked against the shed as it is consumed — the dialog was
    // open long enough for a reconcile or another panel to move things — and a copy
    // that has gone is skipped rather than refunded out of nothing.
    let gold = 0;
    let sold = 0;
    for (const lot of plan.lots) {
      if (!sellStoredLot(lot)) continue;
      gold += lot.refund;
      sold++;
    }
    if (!sold) {
      deps.hud.showToast("Those items are no longer in your shed.");
      return null;
    }
    deps.audio.play("sell");
    const short = plan.lots.length - sold + plan.missing;
    deps.hud.showToast(
      `Sold ${sold} item${sold === 1 ? "" : "s"} for ${gold.toLocaleString()} gold.` +
      (short ? ` ${short} ${short === 1 ? "was" : "were"} no longer in your shed.` : "")
    );
    return gold;
  };

  deps.hud.onSellReceived = async (index) => {
    if (deps.onlineGameplayBlocked()) return false;
    const entry = deps.state.received[index];
    const def = entry ? receivedDef(entry) : undefined;
    if (!entry || !def || def.category === "functional") return false;
    const refund = sellRefund(def);
    if (!await deps.hud.confirmInGame(
      `Sell ${def.name}?`,
      `Sell this reward directly from Received for ${refund} gold? This cannot be undone.`,
      `Sell +${refund}g`,
    )) return false;
    if (deps.economy) {
      // One command, and deliberately not the claim-then-refund pair this used to be.
      // That pair minted an object between the two commands, so a farm at the object
      // cap had its claim refused ("object limit") and the refund behind it rolled back
      // as a dependency ("no longer available") — the reward could then neither be
      // placed nor sold, on exactly the full farm that needed to shed one.
      if (!deps.economy.submitStorageRefund(entry, refund)) return false;
    } else deps.state.addGold(refund);
    deps.state.takeReceivedAt(index);
    deps.audio.play("sell");
    return true;
  };

  // The multi-select sale behind Storage -> Received -> Sell Multiple. Same shape as
  // the shed's: one price, one confirm, one toast, but one refund per reward (the
  // same single `storage.refund` command a lone sale uses).
  const receivedSaleLots = (indices: number[]) => {
    const lots: { index: number; entry: string; refund: number }[] = [];
    for (const index of new Set(indices)) {
      const entry = deps.state.received[index];
      const def = entry ? receivedDef(entry) : undefined;
      if (!entry || !def || def.category === "functional") continue;
      lots.push({ index, entry, refund: sellRefund(def) });
    }
    return lots;
  };
  deps.hud.getReceivedSellTotal = (indices) => receivedSaleLots(indices).reduce((a, l) => a + l.refund, 0);
  deps.hud.onSellReceivedMany = async (indices) => {
    if (deps.onlineGameplayBlocked()) return null;
    const lots = receivedSaleLots(indices);
    if (!lots.length) {
      deps.hud.showToast("Those rewards are no longer in Received.");
      return null;
    }
    const total = lots.reduce((a, l) => a + l.refund, 0);
    const tally = new Map<string, number>();
    for (const l of lots) tally.set(l.entry, (tally.get(l.entry) ?? 0) + 1);
    const what = [...tally].map(([name, n]) => (n > 1 ? `${n} × ${name}` : name)).join(", ");
    if (!await deps.hud.confirmInGame(
      `Sell ${lots.length} reward${lots.length === 1 ? "" : "s"}?`,
      `${what} — for ${total.toLocaleString()} gold. This cannot be undone.`,
      `Sell +${total.toLocaleString()}g`,
    )) return null;
    // Highest index first so each removal leaves the lower ones where they were, and
    // each is re-checked against the bucket (the dialog was open long enough for it
    // to move); a reward that has gone is skipped rather than refunded.
    let gold = 0;
    let sold = 0;
    for (const lot of [...lots].sort((a, b) => b.index - a.index)) {
      if (deps.state.received[lot.index] !== lot.entry) continue;
      if (deps.economy) {
        if (!deps.economy.submitStorageRefund(lot.entry, lot.refund)) continue;
      } else deps.state.addGold(lot.refund);
      deps.state.takeReceivedAt(lot.index);
      gold += lot.refund;
      sold++;
    }
    if (!sold) {
      deps.hud.showToast("Those rewards could not be sold.");
      return null;
    }
    deps.audio.play("sell");
    const short = lots.length - sold;
    deps.hud.showToast(
      `Sold ${sold} reward${sold === 1 ? "" : "s"} for ${gold.toLocaleString()} gold.` +
      (short ? ` ${short} could not be sold.` : "")
    );
    return gold;
  };

  // Store a placed object in the shed (returns it to inventory for free re-placing
  // later). Reverses any functional effect; the shed must have a free slot.
  const storeObject = (id: string): boolean => {
    if (deps.onlineGameplayBlocked()) return false;
    const def = deps.field.objectDefOf(id);
    if (!def) return false;
    if (!canStoreObject(id, def)) return false;
    if (!deps.state.storeItem(def.key)) return false; // shed full
    deps.field.removeObject(id);
    deps.refreshArmyCap(); // reverse functional effect — derived, so it reads the farm AFTER
    const storedIds = deps.storedObjectIds.get(def.key) ?? [];
    storedIds.push(id);
    deps.storedObjectIds.set(def.key, storedIds);
    deps.economy?.submitObjectStatus(id, "stored");
    deps.audio.play("place"); // both ways in (the action sheet, a drop on the shed) sound alike
    // The shed holds a key and a count, not an open panel: a Pot that was the
    // combiner's subject is no longer on the farm to be the subject of anything.
    if (deps.activePotId === id) deps.activePotId = null;
    return true;
  };

  // Why the shed refuses something, or null when it takes it. See storeRules.ts:
  // a Memorial Statue goes in as a bare plinth (its occupant returns to the
  // graveyard via Field.onMemorialReleased), a Mausoleum never goes in at all, and a
  // Zombie Pot goes in only when there is no combine inside it.
  const shedSpace = () => ({ used: deps.state.storedItemTotal(), cap: deps.state.storageItemCap });

  /** Asked of a DEF alone, for something not on the farm yet (a Received reward). */
  const storeRefusal = (def: PlaceableDef) => storeBlock(def, shedSpace());
  const canStore = (def: PlaceableDef) => storeRefusal(def) === null;

  /** A Zombie Pot with a combine in it (running or finished-but-uncollected). */
  const potInUse = (id: string, def: PlaceableDef) =>
    !!def.zombiePot && deps.zombies.potFor(id).busy;

  /** The same question for a copy standing on the farm, which can additionally be
   *  in the middle of something. */
  const objectStoreRefusal = (id: string, def: PlaceableDef) =>
    storeBlock(def, shedSpace(), { potInUse: potInUse(id, def) });
  const canStoreObject = (id: string, def: PlaceableDef) =>
    objectStoreRefusal(id, def) === null;

  // ---- saved farm layouts (Storage → Farm Layouts; rules in farmLayouts.ts) ----
  // A load is only shed moves: off-layout objects are stored, the layout's own come
  // back out. Interleaved — after each store, everything that now fits is placed —
  // so the shed never has to hold the whole farm at once. Every move goes through
  // storeObject / takeStoredObject, the same doors the Store button and the shed use,
  // so a load can only ever move objects the farm owns between the farm and the shed.
  const layoutFarmId = () =>
    deps.onlineFarm ? `online:${api.getSession()?.accountId ?? "anon"}` : `local:${profiles.activeSaveKey()}`;
  const placedForLayout = (): PlacedNow[] => deps.field.serializeObjects().flatMap((o) => {
    const def = deps.field.objectDefOf(o.id);
    if (!def) return [];
    const block = objectStoreRefusal(o.id, def);
    // An enshrined statue stays put: shelving it would send its zombie back to the
    // graveyard, which a layout swap should never do behind the player's back.
    const fixed = block === "holds" || block === "potInUse" ||
      (!!def.memorial && !!deps.field.memorialOccupant(o.id));
    return [{ id: o.id, key: def.key, oc: o.oc, or: o.or, turn: deps.field.objectTurnOf(o.id), fixed }];
  });
  const isFixedLayoutKey = (key: string) => {
    const def = deps.placeCatalog.get(key);
    return !def || !!def.storageSlots || !!def.zombieStorage;
  };
  const planFor = (layout: SavedLayout) => planLayout(
    layout.items, placedForLayout(),
    Object.fromEntries(deps.state.storedItems.map((i) => [i.key, i.count])),
    deps.state.storedItemTotal(), isFixedLayoutKey,
  );
  const footprintTiles = (item: LayoutItem): { col: number; row: number }[] => {
    const def = deps.placeCatalog.get(item.key);
    if (!def) return [];
    const fp = objectFootprint(def, turnFlip(def, item.turn));
    const tiles: { col: number; row: number }[] = [];
    for (let r = item.or; r < item.or + fp.h; r++)
      for (let c = item.oc; c < item.oc + fp.w; c++) tiles.push({ col: c, row: r });
    return tiles;
  };
  const layoutTargetsOverlap = (id: string, targets: readonly LayoutItem[]) => {
    const o = deps.field.objectOriginOf(id);
    const def = deps.field.objectDefOf(id);
    if (!o || !def) return false;
    const fp = objectFootprint(def, turnFlip(def, deps.field.objectTurnOf(id)));
    return targets.some((t) => footprintTiles(t).some(({ col, row }) =>
      col >= o.oc && col < o.oc + fp.w && row >= o.or && row < o.or + fp.h));
  };
  /** Put one layout entry down from the shed, if a copy is there and its spot is free.
   *  The object goes down FIRST and only then leaves the shed's books; a placement
   *  that fails takes nothing out, and one whose shed copy has gone is taken back up.
   *  Either way the object ends up in exactly one place. */
  const placeLayoutItem = (item: LayoutItem): boolean => {
    const def = deps.placeCatalog.get(item.key);
    if (!def) return false;
    const ids = deps.storedInstanceIds(item.key);
    const instanceId = item.id && ids.includes(item.id) ? item.id : ids[0];
    if (!instanceId) return false;
    if (!deps.field.canPlaceObject(item.oc, item.or, def, undefined, turnFlip(def, item.turn))) return false;
    const placedId = deps.field.placeObject(def, item.oc, item.or, instanceId, undefined, item.turn);
    if (!placedId) return false;
    if (!takeStoredObject(deps.state, deps.storedObjectIds, { key: item.key, instanceId })) {
      deps.field.removeObject(placedId);
      return false;
    }
    deps.economy?.submitObjectStatus(instanceId, "placed");
    return true;
  };
  let layoutLoading = false;
  const loadFarmLayout = async (layout: SavedLayout): Promise<string> => {
    if (layoutLoading) return "A layout is already loading.";
    if (deps.onlineGameplayBlocked()) return "Can't change the farm right now.";
    layoutLoading = true;
    try {
      deps.hud.setMode("walk"); // drop anything in hand or armed for placement first
      // Art first: an object placed before its texture has loaded stands there
      // invisible until the next reload.
      const defs = [...new Set(layout.items.map((i) => i.key))]
        .map((key) => deps.placeCatalog.get(key)).filter((d): d is PlaceableDef => !!d);
      await Promise.all(defs.map((def) => ensureObjectTextures(deps.assets, def).catch(() => undefined)));
      // Planned AFTER the await, against the farm as it is now.
      const plan = planFor(layout);
      if (plan.shedAfter > deps.state.storageItemCap) return "Not enough shed room for that swap.";
      const pending = plan.place.slice();
      // Shelve what is in the way of the layout first, so its spots open soonest.
      const toStore = plan.store.slice().sort((a, b) =>
        Number(layoutTargetsOverlap(b, pending)) - Number(layoutTargetsOverlap(a, pending)));
      let stored = 0;
      let placed = 0;
      const placeWhatFits = () => {
        for (let i = 0; i < pending.length; ) {
          if (placeLayoutItem(pending[i])) { pending.splice(i, 1); placed++; }
          else i++;
        }
      };
      placeWhatFits();
      while (toStore.length) {
        const id = toStore.shift()!;
        if (storeObject(id)) stored++;
        else if (deps.state.storedItemTotal() >= deps.state.storageItemCap) break; // shed full: stop
        placeWhatFits();
      }
      placeWhatFits();
      deps.refreshArmyCap();
      deps.audio.play("place");
      deps.saveManager.save();
      // What did not go down stays safely in the shed. Say why: a plot standing on
      // its spot (plots stay where they are), or something else in the way.
      const onPlot = pending.filter((item) =>
        footprintTiles(item).some(({ col, row }) => !!deps.field.plotOriginAt(col, row))).length;
      const blocked = pending.length - onPlot;
      const skipped = plan.missing.length + plan.stuck.length;
      return `Loaded "${layout.name}": ${placed} placed, ${stored} stored` +
        (onPlot ? ` · ${onPlot} left in the shed — a plot covers their spot` : "") +
        (blocked ? ` · ${blocked} left in the shed — something else is in the way` +
          (toStore.length ? " (the shed filled up)" : "") : "") +
        (skipped ? ` · ${skipped} skipped (no longer owned, or can't move)` : "") + ".";
    } finally {
      layoutLoading = false;
    }
  };

  // The list itself. Online the server holds it (GET/PUT /farm-layouts) so every device
  // shares one list; this device keeps a copy that stands in when the server can't be
  // reached. Every write re-reads the server's list first and edits THAT, so a layout
  // saved on another device since this panel opened is not overwritten.
  let layoutCache: SavedLayout[] = [];
  const fetchLayouts = async (): Promise<{ list: SavedLayout[]; server: boolean }> => {
    const farmId = layoutFarmId();
    const local = loadLayouts(farmId);
    if (!deps.onlineFarm) return { list: local, server: false };
    try {
      const remote = (await api.farmLayoutsGet()).layouts.filter(isLayout);
      if (!layoutsSynced(farmId)) {
        // First contact: hand over what this device saved on its own, merged by id.
        const merged = [...remote, ...local.filter((l) => !remote.some((r) => r.id === l.id))]
          .slice(0, MAX_LAYOUTS);
        if (merged.length !== remote.length) await api.farmLayoutsPut(merged);
        markLayoutsSynced(farmId);
        saveLayouts(farmId, merged);
        return { list: merged, server: true };
      }
      saveLayouts(farmId, remote);
      return { list: remote, server: true };
    } catch {
      return { list: local, server: false };
    }
  };
  /** Apply `edit` to the freshest list and store it. Returns an error, or null. */
  const writeLayouts = async (edit: (list: SavedLayout[]) => SavedLayout[] | string): Promise<string | null> => {
    const farmId = layoutFarmId();
    const { list, server } = await fetchLayouts();
    const next = edit(list.slice());
    if (typeof next === "string") return next;
    layoutCache = next;
    const kept = saveLayouts(farmId, next);
    if (!deps.onlineFarm) return kept ? null : "This device refused to save the layout.";
    if (!server) return "Couldn't reach the server — saved on this device only for now.";
    try {
      await api.farmLayoutsPut(next);
      return null;
    } catch {
      return "Couldn't reach the server — saved on this device only for now.";
    }
  };
  if (!deps.visiting) deps.hud.farmLayouts = {
    sync: async () => {
      const { list, server } = await fetchLayouts();
      layoutCache = list;
      return deps.onlineFarm && !server ? "Showing this device's copy — the server can't be reached." : null;
    },
    list: () => layoutCache.map((l) =>
      ({ id: l.id, name: l.name, savedAt: l.savedAt, count: l.items.length })),
    placedCount: () => deps.field.serializeObjects().length,
    preview: (id) => {
      const layout = layoutCache.find((l) => l.id === id);
      if (!layout) return null;
      const p = planFor(layout);
      return { keep: p.keep.length, store: p.store.length, place: p.place.length,
        missing: p.missing.length, stuck: p.stuck.length,
        shedAfter: p.shedAfter, shedCap: deps.state.storageItemCap };
    },
    save: (name, replaceId) => {
      const items = captureLayout(placedForLayout());
      return writeLayouts((layouts) => {
        const clean = cleanLayoutName(name) || `Layout ${layouts.length + 1}`;
        const entry: SavedLayout = { id: replaceId ?? crypto.randomUUID(), name: clean, savedAt: Date.now(), items };
        const at = replaceId ? layouts.findIndex((l) => l.id === replaceId) : -1;
        if (at >= 0) layouts[at] = entry;
        else if (layouts.length >= MAX_LAYOUTS) return `You can keep ${MAX_LAYOUTS} layouts — overwrite or delete one.`;
        else layouts.push(entry);
        return layouts;
      });
    },
    load: async (id) => {
      const layout = layoutCache.find((l) => l.id === id);
      return layout ? loadFarmLayout(layout) : "That layout is gone.";
    },
    remove: async (id) => {
      const err = await writeLayouts((layouts) => layouts.filter((l) => l.id !== id));
      if (err) deps.hud.showToast(err);
    },
  };


  // The Move / Rotate / Store / Sell sheet for a placed object. Both entry points
  // (desktop tap and touch long-press) go through here so every object reachable
  // from one is reachable from the other.
  const openObjectActionsFor = (oid: string, def: PlaceableDef) => {
    deps.hud.openObjectActions({
      name: def.name,
      portrait: `${BASE}assets/objects/${def.sprite}`,
      tint: objectTint(def.color), // monoliths share one sprite, coloured per def
      canStore: canStoreObject(oid, def),
      storeBlockedLabel: (() => {
        const block = objectStoreRefusal(oid, def);
        return block ? storeBlockLabel(block) : undefined;
      })(),
      canSell: canSellObject(def),
      sellRefund: sellRefund(def),
      sellBrains: false,
      lifeForce: def.lifeForce,
      // The pen's own collection, which used to be all a tap on it could reach.
      ...(def.petPen
        ? { manageLabel: "Pets", onManage: () => deps.hud.openStorage("Pets",
          Math.max(0, deps.field.petPens().findIndex((pen) => pen.id === oid))) }
        : {}),
      onMove: () => {
        deps.hud.setMode("move"); // fires onModeChange (clears carry) FIRST...
        deps.carrying = { id: oid, def, turn: deps.field.objectTurnOf(oid) }; // ...then pick up this object
        deps.hud.refreshHeldTool();
        const o = deps.field.objectOriginOf(oid);
        // Aim the ghost at the tile the object is already centered on, in the
        // orientation it is standing in — a turned object's footprint is transposed.
        const fp = objectFootprint(def, turnFlip(def, deps.carrying.turn));
        if (o) deps.field.setObjectCursor(def, o.oc + Math.floor((fp.w - 1) / 2),
          o.or + Math.floor((fp.h - 1) / 2), oid, deps.carrying.turn);
      },
      onRotate: () => {
        if (!canMirrorObject(def)) { sayCannotRotate(def); return; }
        if (!deps.field.flipObject(oid)) {
          deps.hud.showToast("No room to turn that — move it somewhere clearer first.");
          return;
        }
        deps.saveManager.save();
      },
      onStore: () => void storeObject(oid),
      // The sheet sells decor on one tap, which is fine for a 50-gold daisy. A
      // Memorial Statue is a 3,000-gold object that may be carrying somebody, so it
      // asks first — and says where that somebody goes.
      onSell: def.memorial ? () => void confirmSellMemorial(oid, def) : () => sellObject(oid),
    });
  };

  /** Confirm-then-sell for a Memorial Statue. The occupant is not destroyed: it goes
   *  back to the graveyard (Field.onMemorialReleased), so this only costs the plinth. */
  const confirmSellMemorial = async (oid: string, def: PlaceableDef) => {
    const occupant = deps.field.memorialOccupant(oid);
    const refund = sellRefund(def);
    const confirmed = await deps.hud.confirmInGame(
      `Sell ${def.name}?`,
      `Sell this statue for ${refund} gold?`
      + (occupant
        ? ` ${occupant.name} is not lost with it — they return to the graveyard and can be enshrined on another statue.`
        : ""),
      `Sell +${refund}g`,
    );
    // The farm may have changed while the confirmation was open.
    if (confirmed && deps.field.objectDefOf(oid) === def) sellObject(oid);
  };

  // Remove tool: a placed OBJECT sells back for a 50% refund; any plot is cleared
  // to bare ground for no money. A planted crop forfeits its cost and reward.
  const tryRemove = async (col: number, row: number, wx: number, wy: number) => {
    const id = deps.field.objectAtPoint(wx, wy);
    if (id) {
      const d = deps.field.objectDefOf(id);
      if (!d || !canSellObject(d)) return;
      const purchase = deps.objectPurchases.get(id);
      const boughtWithBrains = purchase ? purchase.currency === "brains" : !!d.brainsNeeded;
      const refund = purchase ? sellBack(purchase.cost, boughtWithBrains) : sellRefund(d);
      // Selling a memorial does not destroy who it remembered — say so, or the
      // warning reads as "this deletes your dead zombie" and nobody ever taps it.
      const occupant = d.memorial ? deps.field.memorialOccupant(id) : null;
      const confirmed = await deps.hud.confirmInGame(
        `Sell ${d.name}?`,
        `The Remove tool will permanently sell this item for ${refund} gold. This cannot be undone.`
        + (occupant ? ` ${occupant.name} returns to the graveyard and can be enshrined again.` : ""),
        `Sell +${refund}g`
      );
      // The farm may have changed while the confirmation was open.
      if (!confirmed || deps.field.objectDefOf(id) !== d) return;
      sellObject(id);
      return;
    }
    const origin = deps.field.plotOriginAt(col, row);
    if (origin) {
      const crop = deps.field.cropInfoAt(col, row);
      // Bare plowed soil holds nothing of value (the seed is only paid for when the
      // farmer actually plants), so removing it is a plain tap — no confirmation.
      if (crop) {
        const confirmed = await deps.hud.confirmInGame(
          "Remove this plot?",
          `Remove this plot and discard the ${crop.name} growing on it? You will receive no refund.`,
          "Remove Plot"
        );
        const current = deps.field.plotOriginAt(col, row);
        if (!confirmed || !current || current.oc !== origin.oc || current.or !== origin.or) return;
      }
      deps.jobs.cancelAtTile(col, row); // drop any queued job on this plot first
      deps.field.removePlot(col, row); // plot (and any crop) -> bare ground, no refund
      if (deps.state.onFarm) deps.state.onFarm({ type: "remove", oc: origin.oc, or: origin.or }, {});
      deps.audio.play("sell");
      deps.saveManager.save();
    }
  };

  // These edit actions are immediate for a mouse, but touch calls this only after
  // finger-up confirms the gesture was a tap (rather than the start of a pinch).
  const performEditTap = (mode: Mode, col: number, row: number, wx: number, wy: number) => {
    if (mode === "place") tryPlaceObject(col, row);
    else if (mode === "move") handleMoveTap(col, row, wx, wy);
    else if (mode === "remove") void tryRemove(col, row, wx, wy);
    else if (mode === "instagrow") deps.tryInstaGrow(col, row, wx, wy);
    else if (mode === "store") {
      // Store tool: one tap shelves whatever object is under it. Plots are not
      // objects and stay put; anything the shed refuses says why.
      const id = deps.field.objectAtPoint(wx, wy);
      const storeDef = id ? deps.field.objectDefOf(id) : null;
      if (!id || !storeDef) return;
      const block = objectStoreRefusal(id, storeDef);
      if (block) { deps.hud.showToast(storeBlockMessage(block, storeDef.name)); return; }
      if (storeObject(id)) {
        deps.field.setObjectHighlight(null);
        deps.saveManager.save();
      }
    }
    else if (mode === "rotate") {
      const id = deps.field.objectAtPoint(wx, wy);
      if (!id) return;
      const rotateDef = deps.field.objectDefOf(id);
      if (rotateDef && !canMirrorObject(rotateDef)) { sayCannotRotate(rotateDef); return; }
      // A long object turns across the diagonal it was lying on, so the tiles it
      // needs change: say why nothing happened instead of eating the tap.
      if (!deps.field.flipObject(id)) {
        deps.hud.showToast("No room to turn that — move it somewhere clearer first.");
        return;
      }
      deps.audio.play("place");
      deps.saveManager.save();
    }
  };

  /** Tap a Memorial Statue: show who it remembers, or pick someone to remember.
   *  Enshrining moves the snapshot out of the graveyard and onto the statue, so the
   *  same zombie can never stand on two plinths. */
  const openMemorialFor = (objId: string, objDef: PlaceableDef) => {
    deps.hud.openMemorial({
      occupant: deps.field.memorialOccupant(objId),
      fallen: deps.state.fallenZombies,
      cardOf: (fallen) => fallenToInfo(fallen, deps.zombieDefs.get(fallen.key), zombiePortrait(fallen.key)),
      onObjectOptions: () => openObjectActionsFor(objId, objDef),
      onEnshrine: (fallenId) => {
        const claimed = deps.state.claimFallen(fallenId);
        if (!claimed) return false;
        if (!deps.field.setMemorialOccupant(objId, claimed)) {
          deps.state.releaseFallen(claimed); // the statue vanished under the open panel
          return false;
        }
        // ONLINE the graveyard and every statue's occupant are server-owned, because
        // a friend visiting this farm renders the memorial from the authoritative
        // object projection. The name rides along: it is the one client-authored
        // field, exactly as it is for a living unit.
        deps.economy?.submitMemorial({ type: "memorial.enshrine", instanceId: objId,
          unitId: claimed.id, ...(claimed.name ? { name: claimed.name } : {}) });
        deps.audio.play("place");
        deps.saveManager.save();
        return true;
      },
      onClear: () => {
        const occupant = deps.field.memorialOccupant(objId);
        if (!occupant) return;
        deps.field.setMemorialOccupant(objId, null);
        deps.state.releaseFallen(occupant);
        deps.economy?.submitMemorial({ type: "memorial.clear", instanceId: objId });
        deps.saveManager.save();
      },
    });
  };

  const interactWithObject = (objId: string, objDef: PlaceableDef): boolean => {
    if (objDef.tapSound) deps.audio.tap(objDef.tapSound);
    deps.field.triggerObjectAnimation(objId); // tap-played decor (Parrot, Taiko Drum, …)
    if (objDef.storageSlots) deps.hud.openStorage();
    else if (objDef.memorial) openMemorialFor(objId, objDef);
    else if (objDef.zombieStorage) deps.hud.openMausoleum();
    else if (objDef.zombiePatch) {
      const napping = deps.zombies.toggleGather(deps.field.patchRestTiles());
      const wp = deps.field.objectWorkPoint(objId);
      deps.saveManager.flushCritical();
      if (wp) deps.floatText(wp.x, wp.y - 24, napping ? "Zzz…" : "Awake!");
    } else if (objDef.zombiePot) {
      deps.activePotId = objId;
      deps.hud.openCombiner();
    } else if (deps.field.isObjectReady(objId)) {
      deps.enqueueHarvestTarget({ kind: "tree", instanceId: objId });
    } else {
      openObjectActionsFor(objId, objDef);
    }
    return true;
  };

  const inspectZombie = (zu: NonNullable<ReturnType<typeof deps.zombies.pick>>) => {
    deps.zombies.select(zu);
    const d = zu.getData();
    const wp = zu.worldPos;
    // A Headless zombie has nothing to say it with: no bark (audio.brain already
    // returns null for the group) and no "Brains…" bubble either. The info panel is
    // the tap's feedback for those.
    if (d.group !== "Headless") deps.floatText(wp.x, wp.y - 44, "Brains…");
    deps.audio.brain(d.group, d.key);
    deps.hud.openZombieInfo(withFarmerBonuses({
      name: d.name, typeName: d.typeName, key: d.key, group: d.group,
      className: d.className, classColor: d.classColor,
      str: d.str, dex: d.dex, con: d.con, focus: d.focus, mutation: d.mutation,
      invasions: d.invasions,
      portrait: zombiePortrait(d.key), color: d.color,
      // Friend-farm visits are inspect-only, so omit action-bearing unit IDs.
      id: deps.visiting ? undefined : d.id, stored: false,
    }, deps.hud.farmerStatMults()));
  };

  /** Tap the farmer to switch his lantern on or off. Returns whether the tap landed.
   *
   *  Only meaningful after dark, so during the day the tap is left to fall through to
   *  whatever is under him — a farmer standing on a ripe plot must not swallow the
   *  harvest. Visiting is read-only, and the tutorial owns the farm outright while it
   *  runs, so both sit this out.
   *
   *  On MOUSE this resolves just after the zombie pick, ahead of the tile. On TOUCH it
   *  is the last resort, the same deal a zombie gets: a finger covers the plot behind
   *  him, so the plot keeps the tap and the farmer is only reachable on open ground.
   *  Settings carries the same switch for anyone who would rather not chase him, and
   *  a second Settings toggle disarms this tap entirely for anyone who keeps hitting
   *  it by accident. */
  const tapFarmer = (wx: number, wy: number): boolean => {
    if (!deps.lanternTapEnabled || !deps.isNight || deps.visiting || deps.tutorial.active) return false;
    if (!deps.actor.containsPoint(wx, wy)) return false;
    deps.setLantern(!deps.lanternOn);
    deps.audio.play("menuClick");
    deps.floatText(deps.actor.container.x, deps.actor.container.y - 70, deps.lanternOn ? "Lantern on" : "Lantern off");
    return true;
  };

  return { receivedDef, cancelCarry, rotateCurrent, canStoreObject, openObjectActionsFor, performEditTap, openMemorialFor, interactWithObject, inspectZombie, tapFarmer };
}
