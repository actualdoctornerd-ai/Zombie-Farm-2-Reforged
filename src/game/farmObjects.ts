// Placed objects on the farm: carrying, placing, moving, rotating, storing and removing
// them, the object actions sheet and the Memorial Statue. Selling, Received items and
// saved layouts live in src/game/farm/.
import { msg as trMsg, t as tr } from "../i18n";
import { canMirrorObject, turnCount, turnFlip, PlaceableDef, ZombieDef, zombiePortrait, objectTint, type GameAssets } from "../assets";
import { MAX_ZOMBIE_POTS, noRoomForAnother } from "../placementLimit";
import { Field, objectFootprint, OBJECT_WASH_MOVE } from "../Field";
import { storeBlock, storeBlockLabel, storeBlockMessage } from "../storeRules";
import { Actor } from "../Actor";
import { WalkController } from "../WalkController";
import { ZombieField } from "../zombie/ZombieField";
import { fallenToInfo } from "../zombie/memorial";
import { GameState } from "../GameState";
import { takeStoredObject } from "../storedObjectOwnership";
import { Hud, type Mode } from "../hud";
import { JobSystem } from "../JobSystem";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import { EconomyClient } from "../net/economy";
import { QuestBus, QuestEvent } from "../quest/events";
import { tileCenter } from "../iso";
import { buyXp, sellBack } from "../economy";
import { BASE } from "../base";
import { TutorialController } from "../tutorial/TutorialController";
import type { HarvestTarget } from "../harvestStroke";
import { withFarmerBonuses } from "../zombie/statDisplay";
import { createLayoutHooks } from "./farm/layoutHooks";
import { createObjectSales } from "./farm/objectSales";
import { createReceivedItems } from "./farm/receivedItems";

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

  // receivedItems.ts: Received items and the shed's retrieve button: listing what the farm has been given,
  const { receivedDef } = createReceivedItems(deps, {
    get canStore() { return canStore; },
  });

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
      if (def) deps.hud.showToast(tr("Your shed is full."));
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
    deps.hud.showToast(trMsg`The ${tr(def.name)}'s sign would read backwards, so it can't be turned.`);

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
      deps.hud.showToast(trMsg`You can place at most ${MAX_ZOMBIE_POTS} Zombie Pots.`);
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
    deps.floatText(c.x, c.y, trMsg`-${cost}${useBrains ? tr("b") : tr("g")}`);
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
        deps.hud.showToast(trMsg`${tr(def.name)} packed away in your shed.`);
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
      deps.hud.showToast(tr("Only bare tilled plots can be moved."));
      return;
    }
    deps.carryingPlot = plot;
    deps.field.setObjectHighlight(null, OBJECT_WASH_MOVE);
    deps.field.setPlotMoveCursor(col, row, plot.oc, plot.or);
  };

  // objectSales.ts: Selling objects: a placed object, items in the shed, and Received items, one at a time
  const { sellRefund, canSellObject, sellObject } = createObjectSales(deps, {
    get receivedDef() { return receivedDef; },
  });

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

  // layoutHooks.ts: Saved farm layouts (Storage, then Farm Layouts): loading one by moving objects between
  createLayoutHooks(deps, {
    get objectStoreRefusal() { return objectStoreRefusal; },
    get storeObject() { return storeObject; },
  });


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
          deps.hud.showToast(tr("No room to turn that — move it somewhere clearer first."));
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
      trMsg`Sell ${tr(def.name)}?`,
      trMsg`Sell this statue for ${refund} gold?`
      + (occupant
        ? trMsg` ${occupant.name} is not lost with it — they return to the graveyard and can be enshrined on another statue.`
        : ""),
      trMsg`Sell +${refund}g`,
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
        trMsg`Sell ${tr(d.name)}?`,
        trMsg`The Remove tool will permanently sell this item for ${refund} gold. This cannot be undone.`
        + (occupant ? trMsg` ${occupant.name} returns to the graveyard and can be enshrined again.` : ""),
        trMsg`Sell +${refund}g`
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
          tr("Remove this plot?"),
          trMsg`Remove this plot and discard the ${tr(crop.name)} growing on it? You will receive no refund.`,
          tr("Remove Plot")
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
        deps.hud.showToast(tr("No room to turn that — move it somewhere clearer first."));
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
      if (wp) deps.floatText(wp.x, wp.y - 24, napping ? tr("Zzz…") : tr("Awake!"));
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
    if (d.group !== "Headless") deps.floatText(wp.x, wp.y - 44, tr("Brains…"));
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
    deps.floatText(deps.actor.container.x, deps.actor.container.y - 70, deps.lanternOn ? tr("Lantern on") : tr("Lantern off"));
    return true;
  };

  return { receivedDef, cancelCarry, rotateCurrent, canStoreObject, openObjectActionsFor, performEditTap, openMemorialFor, interactWithObject, inspectZombie, tapFarmer };
}
