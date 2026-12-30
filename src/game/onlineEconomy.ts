// Starting the online economy (an online farm only, never while visiting): the
// EconomyClient, the sync badge, and applying the server's authoritative projections to
// the field, roster, caps and HUD.
import { msg as trMsg, t as tr } from "../i18n";
import { ensureObjectTexture, objectAnimFiles, objectSpriteFiles, PlaceableDef, ZombieDef, zombiePortrait, type GameAssets } from "../assets";
import { armyCapacityOf } from "../armyCapacity";
import { shedCapacityOf } from "../shedCapacity";
import { accountEndlessPerks } from "../raid/endlessPerks";
import { Field, CropConfig, savedTurn } from "../Field";
import { WalkController } from "../WalkController";
import { ZombieField } from "../zombie/ZombieField";
import { makeOwned } from "../zombie/types";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { JobSystem } from "../JobSystem";
import { SaveManager } from "../save/SaveManager";
import * as api from "../net/api";
import { EconomyClient } from "../net/economy";
import { QuestSystem } from "../quest/QuestSystem";
import { PeriodicQuestSystem } from "../quest/periodic/PeriodicQuestSystem";
import { tileCenter } from "../iso";
import { TutorialController } from "../tutorial/TutorialController";
import { reconcileTutorialCompletion } from "../tutorial/steps";
import { promptReload } from "../pwa";
import { crumb } from "../breadcrumbs";
import { rehomeObjects, type OrphanObject } from "./rehomeObjects";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface OnlineEconomyDeps {
  readonly assets: GameAssets;
  readonly catalog: Map<string, CropConfig>;
  readonly clampCamera: () => void;
  economy: EconomyClient | null;
  readonly field: Field;
  readonly floatText: (x: number, y: number, msg: string, delay?: number) => void;
  readonly hud: Hud;
  readonly jobs: JobSystem;
  readonly objectPurchases: Map<string, { cost: number; currency: "gold" | "brains"; }>;
  readonly onlineFarm: boolean;
  readonly periodicQuests: PeriodicQuestSystem;
  readonly placeCatalog: Map<string, PlaceableDef>;
  readonly quests: QuestSystem;
  readonly recordPause: (reason: string) => void;
  readonly refreshArmyCap: () => void;
  readonly refreshLifeForce: () => void;
  refreshPlayStatus: (() => void) | null;
  readonly saveManager: SaveManager;
  serverArmyBase: number;
  readonly state: GameState;
  readonly storedObjectIds: Map<string, string[]>;
  readonly syncWorldToFarm: () => void;
  readonly tutorial: TutorialController | null;
  readonly visiting: boolean;
  readonly walk: WalkController;
  readonly zombieDefs: Map<string, ZombieDef>;
  readonly zombies: ZombieField;
}

export function createOnlineEconomy(deps: OnlineEconomyDeps) {
  if (!deps.visiting && deps.onlineFarm) {
    let authoritativeObjectIds = new Set<string>();
    const acct = api.getSession()?.accountId ?? "anon";
    deps.economy = new EconomyClient(deps.state, acct, { requireReady: true });
    deps.economy.onAuthoritativeSettled = (serverTime) => {
      // Let synchronous projection listeners finish rebuilding Field/Zombie state
      // before serializing the read-only reconnect snapshot.
      queueMicrotask(() => {
        deps.saveManager.reconcileObjectLayouts(authoritativeObjectIds);
        deps.saveManager.save();
        deps.saveManager.cacheAuthoritativeSnapshot(serverTime);
      });
    };
    // Two things can still be waiting: batched commands in the outbox, and plots the
    // farmer has queued but not reached (those become commands only on arrival). The
    // badge reads SAVING for the first, WORKING for the second, and SYNCED only when
    // both are empty — a player leaving on WORKING now knows the rest of the field is
    // planted on their next visit, not tonight. Refreshed only while gameplay is
    // available so it never paints over RECONNECTING.
    let outboxPending = 0;
    deps.refreshPlayStatus = () => {
      if (!deps.economy?.available) return;
      const work = deps.jobs.pendingWork;
      deps.hud.setPlayStatus(
        "online",
        outboxPending > 0 ? "saving" : work > 0 ? "working" : "synced",
        outboxPending > 0 ? outboxPending : work,
      );
    };
    // The invasion dot needs the bootstrap's `social.lastInvadedAt`. Wired here, beside
    // the other economy callbacks and well before `economy.start()`, because boot fires
    // its social pulls independently — nothing downstream may assume one order.
    deps.economy.onBootstrapped = () => deps.hud.refreshSocialBadges();
    deps.economy.onPendingChange = (pending) => {
      outboxPending = pending;
      if (deps.economy?.available) deps.refreshPlayStatus?.();
      else deps.hud.setPlayStatus("online", pending > 0 ? "saving" : "synced", pending);
    };
    // The sync badge is a button: a press sends the waiting batch immediately. A press
    // while one is already on the wire is ignored, so it cannot be spammed into extra
    // requests; the badge itself is the feedback (SAVING (n) → SYNCED as it lands).
    deps.hud.onSyncRequested = () => {
      const outcome = deps.economy!.syncNow();
      if (outcome === "idle") deps.hud.showToast(tr("Everything is synced."));
      else if (outcome === "paused") deps.hud.showToast(tr("Reconnecting to your farm…"));
    };
    // This tab's JS and the deployed Worker disagree about the raid ruleset, so every
    // invasion would be refused at /raid/start. Tell the player up front — the fix is a
    // reload, and finding that out before committing an army is far better than after.
    deps.economy.onRulesetSkew = (serverVersion, clientVersion) => {
      console.warn("[raid] ruleset skew", { serverVersion, clientVersion });
      promptReload("The game has updated. Reload to keep raiding.");
    };
    deps.state.canMutateOnline = () => deps.economy!.available;
    deps.state.onMoney = (currency, delta, reason) => deps.economy!.record(currency, delta, reason);
    // Veggie plant/harvest go through the server's EXACT economics engine instead of
    // mutating gold/xp locally (JobSystem checks state.onFarm).
    deps.state.onFarm = (action, optimistic) => deps.economy!.submitFarm(action, optimistic);
    // Boost buy/use/grant go through the server-owned inventory (the presence of this
    // hook is what tells the game "boosts are server-owned"); counts reconcile like
    // currency, so the blob's boost list becomes an ignored cache.
    deps.state.onInventory = (action, optimistic) => deps.economy!.submitInventory(action, optimistic);
    deps.state.onTreeHarvest = (instanceId, gold) => deps.economy!.submitTreeHarvest([instanceId], gold);
    // Reconciliation also adopts fertilization from another/restored client. A crop
    // rolled here is already marked, so markFertilized prevents duplicate FX.
    deps.economy.onCropFertilized = (oc, or) => {
      if (deps.field.markFertilized(oc, or)) {
        deps.zombies.animateFertilize(oc, or);
        const c = tileCenter(oc, or);
        deps.floatText(c.x, c.y - 18, tr("Fertilized!"));
      }
    };
    deps.economy.onFarmState = (farmState) => {
      const authoritative = [
        ...farmState.plowed.map((p) => ({ oc: p.oc, or: p.pr, state: "plowed" as const })),
        ...(farmState.spent ?? []).map((p) => ({
          oc: p.oc,
          or: p.pr,
          state: p.zombie ? "hole" as const : "dirt" as const,
        })),
        ...farmState.crops.map((p) => ({
          oc: p.oc,
          or: p.pr,
          state: "planted" as const,
          crop: {
            key: p.crop_key,
            isZombie: deps.zombieDefs.has(p.crop_key),
            plantedAt: p.planted_at,
            growMs: p.grow_ms,
            fertilized: !!p.fertilized,
          },
        })),
      ];
      const occupied = new Set(authoritative.map((p) => `${p.oc}:${p.or}`));
      const presentation = deps.field.serialize().filter(
        (p) => (p.state === "dirt" || p.state === "hole") && !occupied.has(`${p.oc}:${p.or}`)
      );
      deps.field.reconcilePlots([...presentation, ...authoritative], (key) => deps.catalog.get(key));
    };
    let objectReconcileGeneration = 0;
    /** Server objects the farm has no room to re-home — warned about once each, so a
     *  full farm does not repeat the same toast on every reconcile. */
    const rehomeWarned = new Set<string>();
    deps.economy.onObjectState = async (objects, aliases, baseZombieMax, rejectedLocalIds) => {
      authoritativeObjectIds = new Set(objects.map((object) => object.instanceId));
      const generation = ++objectReconcileGeneration;
      for (const id of rejectedLocalIds) deps.field.removeObject(id);

      // The purchase + shed projections read only `objects`, never the field, so run
      // them BEFORE the texture-loading loop below. Anything after that loop is skipped
      // whenever a newer reconcile supersedes this one, and the shed must not be left
      // reading empty just because an object swapped catalog keys (a shed upgrade).
      deps.objectPurchases.clear();
      for (const object of objects) {
        if (object.purchaseCost === undefined || object.purchaseCurrency === undefined) continue;
        deps.objectPurchases.set(object.instanceId, { cost: object.purchaseCost, currency: object.purchaseCurrency });
      }

      deps.storedObjectIds.clear();
      for (const object of objects) {
        if (object.status !== "stored") continue;
        const ids = deps.storedObjectIds.get(object.catalogKey) ?? [];
        ids.push(object.instanceId);
        deps.storedObjectIds.set(object.catalogKey, ids);
      }
      deps.state.syncObjectStorage(Object.fromEntries([...deps.storedObjectIds].map(([key, ids]) => [key, ids.length])));

      // Load every texture this pass can need BEFORE touching the field. This loop used
      // to await mid-iteration, which let a newer pass supersede it half-applied and made
      // the alias map unusable at exactly the point it was still needed. With the awaits
      // hoisted, everything below is synchronous and cannot interleave.
      const sprites = new Set<string>();
      for (const object of objects) {
        if (object.status !== "placed") continue;
        const def = deps.placeCatalog.get(object.catalogKey);
        if (!def) continue;
        for (const file of objectSpriteFiles(def)) sprites.add(file);
      }
      await Promise.allSettled([...sprites].map((sprite) => ensureObjectTexture(deps.assets, sprite)));
      if (generation !== objectReconcileGeneration) return false; // superseded: keep the aliases
      // A sprite whose download failed would otherwise be placed as an EMPTY texture: an
      // invisible object still holding its tiles against every future placement. Skip it
      // and let the next reconcile retry the download.
      const textureReady = (def: PlaceableDef) => {
        const optional = new Set(objectAnimFiles(def)); // motion, not the object
        return objectSpriteFiles(def).every((file) => optional.has(file) || !!deps.assets.objects[file]);
      };

      const current = new Map(deps.field.serializeObjects().map((object) => [object.id, object]));
      /** Local objects already adopted by a server object in this pass. */
      const claimedSources = new Set<string>();
      /** Placed server objects that no local object is holding a position for. */
      const orphans: OrphanObject[] = [];

      for (const object of objects) {
        const localId = aliases[object.instanceId];
        const source = current.get(object.instanceId) ?? (localId ? current.get(localId) : undefined);
        // `current` is a snapshot, so it keeps resolving a local object after that
        // object has been renamed to a server instance id. Two server objects aliased to
        // the SAME local id would therefore both be placed on its tile — stacking, and
        // displacing whatever legitimately stood there (this is how a Zombie Pot could
        // vanish from the farm while the server still owned it). One claim per local
        // object: a loser is skipped, and a reload rebuilds it from the server list.
        if (source && claimedSources.has(source.id)) continue;
        if (object.status !== "placed") {
          if (current.has(object.instanceId)) deps.field.removeObject(object.instanceId);
          if (localId && current.has(localId)) deps.field.removeObject(localId);
          continue;
        }
        const direct = current.get(object.instanceId);
        if (direct?.key === object.catalogKey) {
          claimedSources.add(direct.id); // already itself: no other object may adopt it
          if (object.readyAt !== undefined) deps.field.syncObjectReadyAt(object.instanceId, object.readyAt);
          continue;
        }
        const def = deps.placeCatalog.get(object.catalogKey);
        if (!def || !textureReady(def)) continue;
        if (!source) {
          orphans.push({ instanceId: object.instanceId, def, readyAt: object.readyAt });
          continue;
        }
        claimedSources.add(source.id);
        deps.field.removeObject(source.id);
        if (!deps.field.placeObject(def, source.oc, source.or, object.instanceId, object.readyAt,
          savedTurn(def, source))) {
          // Its remembered tile is taken (a stale layout entry can collide with a live
          // object). Re-home it below rather than let it fall off the farm.
          orphans.push({ instanceId: object.instanceId, def, readyAt: object.readyAt, near: source });
        }
      }

      // Anything the server still owns as placed but that nothing on the farm holds a
      // position for is otherwise unreachable forever: the presentation layout is written
      // from the field, so an object missing from the field is missing from the next save
      // too. Give it a real tile so it becomes visible, movable, and persisted again.
      //
      // This runs even when the farm is otherwise empty. Gameplay objects and the
      // presentation blob arrive in the SAME bootstrap response, so "no positions at all"
      // cannot mean a half-loaded save — it means those positions are genuinely gone, and
      // a real tile beats an invisible object the player has already paid for.
      const { moved, noRoom } = rehomeObjects(
        deps.field, orphans, (id) => deps.saveManager.savedObjectLayout(id),
        { commandsPending: deps.economy!.commandsPending, catalog: deps.placeCatalog.values() },
      );
      for (const orphan of noRoom) {
        if (rehomeWarned.has(orphan.instanceId)) continue;
        rehomeWarned.add(orphan.instanceId);
        deps.hud.showToast(trMsg`No room to put your ${tr(orphan.def.name)} back — clear a space and it will reappear.`);
      }
      const homelessIds = new Set(noRoom.map((orphan) => orphan.instanceId));
      for (const orphan of orphans) if (!homelessIds.has(orphan.instanceId)) rehomeWarned.delete(orphan.instanceId);
      // Persist the recovered positions immediately: a reload before the next autosave
      // would drop them straight back into the state this just repaired.
      if (moved) {
        crumb("farm:rehomed", `${moved} of ${orphans.length} objects had no usable saved spot`);
        deps.saveManager.flushCritical();
      }

      // The server's own base wins from here on, so an offline-default client and an
      // account whose base the server later changes agree on what the objects add to.
      deps.serverArmyBase = baseZombieMax;
      const placed = [...deps.field.placedKeys()];
      deps.state.syncCapacities(
        armyCapacityOf(deps.serverArmyBase, placed, (key) => deps.placeCatalog.get(key)?.armyMax),
        shedCapacityOf(placed, (key) => deps.placeCatalog.get(key)?.storageSlots) + accountEndlessPerks().shedSlots,
      );
      deps.refreshLifeForce();
      return true; // aliases consumed — EconomyClient may drop them
    };
    deps.economy.onRosterState = (roster, aliases, settled) => {
      const pots = deps.zombies.reconcileServerPots(roster, settled);
      for (const pot of pots.live) {
        deps.economy!.restoreCombineParents(pot.potId, pot.parentAId, pot.parentBId, pot.playerLevel);
      }
      if (pots.retired.length) {
        // The job was a local fiction: the server holds no reservation for it, so its
        // parents are ordinary roster units again and the reconcile below will show
        // them. Persist immediately so a reload cannot resurrect the phantom Pot.
        deps.hud.showToast(pots.retired.length > 1
          ? tr("Some Zombie Pot combines could not be confirmed — those zombies are back on your farm.")
          : tr("That Zombie Pot combine could not be confirmed — your zombies are back on your farm."));
        deps.saveManager.flushCritical();
      }
      const hidden = new Set(deps.zombies.pendingPotParents().flatMap((pot) => [pot.parentAId, pot.parentBId]));
      deps.zombies.reconcileServerRoster(roster.filter((unit) => !hidden.has(unit.id)), aliases);
    };
    deps.economy.onRaidRevival = (offer, brains) => {
      const current = new Map(deps.zombies.roster().map((zombie) => [zombie.id, zombie]));
      const casualties = offer.zombies.flatMap((snapshot) => {
        const cached = current.get(snapshot.id);
        if (cached) return [{ ...cached }];
        const def = deps.zombieDefs.get(snapshot.key);
        return def ? [makeOwned(
          snapshot.id,
          def,
          deps.walk.tile.col,
          deps.walk.tile.row,
          snapshot.invasions,
          snapshot.mutation
        )] : [];
      });
      const views = casualties.map((zombie) => ({
        id: zombie.id,
        key: zombie.key,
        name: zombie.name,
        typeName: zombie.typeName,
        portrait: zombiePortrait(zombie.key),
        mutation: zombie.mutation,
        color: zombie.color,
      }));
      deps.hud.openZombieRevival(views, brains, async (reviveIds) => {
        const revived = await deps.economy!.resolveRaidRevival(offer.sessionId, reviveIds);
        const accepted = new Set(revived.revivedIds);
        deps.zombies.reviveCasualties(casualties.filter((zombie) => accepted.has(zombie.id)));
        deps.saveManager.save();
        return true;
      });
    };
    // Server-owned roster: seed the shadow from the current units, then report every
    // post-load create (grant) / casualty + combined parent (casualty), and route a
    // SELL through the server (it prices + credits it, rejecting a unit it doesn't own
    // — so a fabricated zombie can't be cashed out). Seed + go-live before wiring the
    // hooks so restoring the save doesn't re-emit grants.
    void deps.economy.syncRoster(deps.zombies.seedData());
    deps.zombies.onGrant = (u) => deps.economy!.submitRoster({ type: "grant", unitId: u.id, key: u.key, mutation: u.mutation, invasions: u.invasions });
    deps.zombies.onCasualty = (ids) => deps.economy!.submitRoster({ type: "casualty", unitIds: ids });
    // Combine goes through its own server ops so the result is validated against the two
    // parents (a combine can't fabricate an arbitrary expensive result).
    deps.zombies.onCombineStart = (potId, parentAId, parentBId) =>
      deps.economy!.submitRoster({ type: "combineStart", potId, parentAId, parentBId, playerLevel: deps.state.level });
    deps.zombies.onCombineCollect = (potId, unitId, key, mutation, stored) =>
      deps.economy!.submitRoster({ type: "combineCollect", potId, unitId, key, mutation, stored });
    for (const pot of deps.zombies.pendingPotParents()) {
      deps.economy.restoreCombineParents(pot.potId, pot.parentAId, pot.parentBId, pot.playerLevel);
    }
    deps.zombies.setRosterLive();
    deps.state.onRosterSell = (unitId, value) => deps.economy!.submitRoster({ type: "sell", unitId }, { gold: value });
    // Server-owned placeable objects: seed the ownership counts from the currently-placed
    // objects (one-time, so already-placed placeables stay refundable), then buy/refund
    // route through the server at their call sites (object buy + sellObject).
    void deps.economy.syncObjects(deps.field.objectKeyCounts());
    // Server-owned soil: import this save's already-plowed plots (one-time). Without it
    // the server would reject planting on soil this client shows as tilled — and won't
    // let the player re-till, since re-tilling only applies to harvested dirt/holes.
    void deps.economy.syncFarm(deps.field.plowedPlotOrigins());
    // Server-owned farm size + climate skins: adopt the authoritative values (a resize
    // reverts a rejected purchase; a save-edited larger farm shrinks to the server's).
    deps.economy.onShopState = (size, climates) => {
      if (size !== deps.field.w) {
        deps.field.resizeAuthoritative(size, size);
        deps.syncWorldToFarm();
        deps.clampCamera();
      }
      deps.state.ownedClimates = ["grass", ...climates.filter((t) => t !== "grass")];
    };
    deps.economy.onFarmerState = (headIds, equippedHeadId, bonusHeadId) =>
      deps.state.syncFarmerOwnership(headIds, deps.assets.farmer, equippedHeadId, bonusHeadId);
    deps.economy.onPetState = (ownedPets, activePet, penPets) => deps.state.syncPetOwnership(ownedPets, activePet, penPets);
    deps.economy.onQuestState = (serverState) => deps.quests.restoreAuthoritative(serverState);
    deps.economy.onQuestChanges = (changes, settled) => deps.quests.applyAuthoritativeChanges(changes, settled);
    deps.economy.onPeriodicQuestState = (serverState) => deps.periodicQuests.adoptAuthoritative(serverState);
    deps.economy.onTutorialState = (rewarded) => {
      if (!rewarded) return;
      deps.state.setTutorial(reconcileTutorialCompletion(deps.state.tutorial, true));
      deps.tutorial?.completeFromAuthority();
    };
    // The reason is the only thing that distinguishes "the network blipped" from a
    // lease, protocol or envelope problem that will never clear on its own. It used
    // to be dropped on the floor, so a paused farm looked identical whatever caused
    // it and every player report read as "my internet is fine". Keep it in the toast
    // and on the console so a screenshot names the branch.
    deps.economy.onGameplayUnavailable = (reason) => {
      deps.hud.setPlayStatus("online", "reconnecting");
      deps.hud.showToast(trMsg`Online gameplay paused (${reason}) — reconnecting to your farm.`);
      console.warn(`[zf] gameplay paused: ${reason} | ${deps.economy?.unavailableReason}`);
      // Also into the diagnostics buffer, which is what Settings > Diagnostics > Copy
      // hands to a bug report. The console line above is gone the moment the tab is
      // closed, and a player reporting "gameplay paused" is usually reporting it after
      // a reload — so the branch that caused it was the one thing the report could
      // never carry. Deduped in recordPause: several paths pause in quick succession.
      deps.recordPause(reason);
    };
    const showWriterLock = () => {
      deps.saveManager.setOnlineWritable(false);
      deps.hud.showWriterLock(async () => {
        if (!await deps.economy!.takeOver()) return false;
        window.location.reload();
        return true;
      });
    };
    deps.economy.onWriterReplaced = showWriterLock;
    deps.economy.onWriterOwned = () => {
      deps.saveManager.setOnlineWritable(true);
      deps.saveManager.restoreOnlineJobs();
    };
    deps.economy.onWriterAvailable = () => {
      deps.hud.setPlayStatus("online", "synced");
      deps.hud.hideWriterLock();
    };
    // At most one such reload a minute, across page loads: if booting fresh ever fails to
    // catch up, playing on from this copy beats a page that reloads forever.
    const STALE_RELOAD_KEY = "zf2r.staleReloadAt";
    const reloadedJustNow = () => {
      try { return Date.now() - Number(sessionStorage.getItem(STALE_RELOAD_KEY) ?? 0) < 60_000; }
      catch { return false; }
    };
    deps.economy.isPresentationStale = (version, data) =>
      deps.saveManager.isPresentationBehind(version, data) && !reloadedJustNow();
    deps.economy.onStaleResume = () => {
      // Never write from this stale farm: hold saves, then boot fresh from the server.
      // Pending gameplay commands persist in the command queue and resend after the reload.
      deps.saveManager.setOnlineWritable(false);
      crumb("farm:stale-reload");
      try { sessionStorage.setItem(STALE_RELOAD_KEY, String(Date.now())); } catch { /* private mode */ }
      window.location.reload();
    };
    deps.economy.onCommandRejected = (command, error) => {
      // A refused Boss Token grant means the event it belonged to has just ended, and
      // the run projection already carries the correction. There is nothing the player
      // could have done differently, so it passes without a rollback toast.
      if (command?.type === "epicBoss.token") return;
      // A refused board request is the periodic system's to settle (it either already
      // holds the server's board or takes its own down) — never a rollback toast.
      if (command?.type === "quest.periodic_author") {
        deps.periodicQuests.authorRefused(command.scope, error);
        return;
      }
      if (command?.type === "roster.combine_start") {
        deps.zombies.cancelCombine(command.potId);
        deps.saveManager.flushCritical();
      }
      if (command?.type === "roster.combine" && command.potId &&
          deps.zombies.rollbackCombineCollection(command.potId)) {
        deps.economy!.restoreCombineParents(
          command.potId,
          command.parentAId,
          command.parentBId,
          command.playerLevel,
        );
        deps.saveManager.flushCritical();
      }
      // A refused purchase has to take the object back off the farm. tryPlaceObject
      // places optimistically and the object reconcile only ever ADDS what the server
      // owns, so a rejected buy used to leave a phantom behind: paid for by nobody,
      // granted no XP, and still sellable — which is how "I couldn't afford a second
      // one but it let me keep placing them" turned into free decor. Reverse it here,
      // the same way sellObject does, and let the reconcile recompute capacities.
      if (command?.type === "object.buy" && command.clientInstanceId) {
        const id = command.clientInstanceId;
        const def = deps.field.objectDefOf(id);
        if (def) {
          deps.field.removeObject(id);
          deps.refreshArmyCap();
          deps.objectPurchases.delete(id);
          deps.saveManager.flushCritical();
        }
      }
      const subject = command?.type.startsWith("roster.") ? "Zombie action"
        : command?.type.startsWith("object.") ? "Object action"
        : command?.type.startsWith("storage.") ? "Reward action"
        : command?.type.startsWith("farm.") ? "Farm action"
        : command?.type.startsWith("power.") ? "Boost action" : "Action";
      const reason: Record<string, string> = {
        not_owned: "the item is no longer available", capacity_full: "capacity is full",
        none_owned: "the reward is no longer available", stack_full: "the inventory stack is full",
        army_full: "the farm is full", storage_full: "storage is full",
        // Both the per-item limit (one of most functional buildings, three Pots) and
        // the farm-wide object cap come back under this one error, so the wording has
        // to cover both without claiming which.
        object_limit: "the farm already holds as many of those as it can",
        shed_full: "the shed is full",
        not_grown: "the crop is not ready", nothing_planted: "the crop changed",
        not_plowed: "the soil is no longer plowed", plot_occupied: "the plot already contains a crop",
        insufficient: "there are not enough funds", no_effect: "the game state changed",
        prior_command_failed: "an earlier related action failed",
      };
      deps.hud.showToast(trMsg`${subject} was rolled back: ${reason[error] ?? error.replace(/_/g, " ")}.`);
    };
    // A drag-paint stroke travels as ONE command, so a stroke the server only partly
    // accepted has no per-plot rejection to report. Summarise it instead — otherwise the
    // plots that did not take just quietly vanish on the next reconcile, which is the
    // whole class of bug this reporting exists to prevent.
    deps.economy.onBulkFarmPartial = (plots, error) => {
      const reason: Record<string, string> = {
        insufficient: "there was not enough gold", locked: "the crop is not unlocked yet",
        not_plowed: "the soil was no longer plowed", plot_occupied: "something was already growing",
        already_plowed: "the soil was already plowed", plot_overlap: "the ground was taken",
        farm_full: "the farm has no room for more plots", bad_coord: "the plots were off the farm",
        none_owned: "there was not enough Insta-Grow", no_effect: "there was nothing left to grow",
      };
      deps.hud.showToast(
        trMsg`${plots} plot${plots === 1 ? "" : tr("s")} skipped: ${reason[error] ?? error.replace(/_/g, " ")}.`
      );
    };
    // The server rolled the Life Force harvest and some zombies did not grow. The client
    // showed each one optimistically, so unbook what the harvest counted and say why; the
    // roster reconcile that follows removes the spawned unit.
    deps.economy.onZombieHarvestFailed = (failed) => {
      for (const item of failed) {
        const unit = deps.zombies.roster().find((u) => u.id === item.id);
        if (unit) deps.state.unrecordZombieGrown(unit.key);
        const at = deps.field.plotCenterOf(item.oc, item.or);
        deps.floatText(at.x, at.y, tr("It didn't make it!"), 0.42);
      }
      deps.hud.showToast(
        failed.length === 1
          ? tr("A zombie didn't make it. Raise your Life Force to protect your harvests.")
          : trMsg`${failed.length} zombies didn't make it. Raise your Life Force to protect your harvests.`
      );
    };
    void deps.economy.start();
    // Seed the shop state from the save, then adopt server truth (once, after load).
    void deps.economy.syncShop(deps.field.w, deps.state.ownedClimates);
  }
}
