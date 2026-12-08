import { Application, Assets, Container, Graphics, Point, Sprite, Text, TextStyle, Texture, TilingSprite } from "pixi.js";
import { wheelZoomFactor } from "./wheelZoom";
// Patch Pixi's renderer to use no-eval polyfills for its shader/UBO/uniform/particle
// codegen (it otherwise uses `new Function`, which the production CSP's script-src
// blocks — no 'unsafe-eval'). Side-effect import; must run before `new Application()`.
// pixi.js lists ./lib/unsafe-eval/init.* under "sideEffects", so it survives bundling.
import "pixi.js/unsafe-eval";
import { loadAssets, ensureBackgroundTexture, ensureObjectTexture, ensureObjectTextures, PlaceableDef, BoostDef, SEED_FILE, ZombieDef, zombiePortrait, ZOMBIE_STAGES, purchasableZombies, placeablePurchaseLimit, objectTint } from "./assets";
import { surroundingsTheme } from "./surroundings";
import { armingSurvives } from "./placementArming";
import { armyCapacityOf, BASE_ARMY_MAX } from "./armyCapacity";
import { cropMutationChance, farmLifeForce, harvestFails, zombieHarvestTier } from "./lifeForce";
import { shedCapacityOf } from "./shedCapacity";
import { accountEndlessBestTier, accountEndlessPerks, onAccountEndlessPerks, setAccountEndlessBestTier } from "./raid/endlessPerks";
import { objectSkinOptions, resolveObjectSkin } from "./objectSkins";
import { Field, CARROT, CropConfig } from "./Field";
import { Actor } from "./Actor";
import { PetActor } from "./PetActor";
import { SPEED_PX, WalkController } from "./WalkController";
import { ZombieField } from "./zombie/ZombieField";
import type { OwnedZombie } from "./zombie/types";
import { encodeReceivedZombie, parseReceivedZombie } from "./zombie/receivedReward";
import { almanacEntries, isEpicZombie, obtainHint } from "./zombie/almanac";
import { buildStatsView } from "./statsView";
import { mutationAlmanacEntries } from "./zombie/mutationAlmanac";
import { almanacGuide } from "./zombie/almanacGuide";
import { RAID_ZOMBIE_DROPS } from "./raid/zombieDrops";
import { effectiveUnlockLevel } from "./raid/practice";
import { snapshotFallen } from "./zombie/memorial";
import { POT_DURATION_MS } from "./zombie/ZombiePot";
import { isCombinePromotion } from "./zombie/combineSpecies";
import { GameState } from "./GameState";
import { ensureLocalStoredIds } from "./storedObjectOwnership";
import { Hud, graveNeededFor, LevelUpUnlock, QuestCompleteView, QuestReward, type Mode } from "./hud";
import { JobSystem } from "./JobSystem";
import { AudioManager } from "./audio";
import { SaveManager } from "./save/SaveManager";
import * as profiles from "./save/profiles";
import * as api from "./net/api";
import * as auth from "./net/auth";
import { requireAuth } from "./net/gate";
import { getVisitTarget, enterVisit, exitVisit, clearVisitTarget } from "./net/visit";
import { EconomyClient } from "./net/economy";
import { epicBossRunToClient, serverTimestampToClient } from "./net/clock";
import { QuestBus, QuestEvent } from "./quest/events";
import { objectQuestAliases } from "./quest/objectVariants";
import { QuestSystem } from "./quest/QuestSystem";
import { almanacZombieCount, uniquePlacedItems } from "./quest/questProgress";
import { omniAlmanacClassifier } from "./quest/omniFarmer";
import { PeriodicQuestSystem } from "./quest/periodic/PeriodicQuestSystem";
import { QuestDef, questBonusRewardInfo, questItemRewardsInfo, questRewardInfo, questUnlockInfo } from "./quest/types";
import { RaidManager, type LootDrop } from "./raid/RaidManager";
import { RaidScene } from "./raid/RaidScene";
import { RAID_COOLDOWN_MS } from "./raid/RaidCatalog";
import { planTeamAssembly, sanitizeTeams, settleTeamMembers } from "./zombie/teams";
import {
  invasionExpiryMessage,
  invasionExpiryState,
  type InvasionExpiryState,
} from "./raid/sessionExpiry";
import { screenToGrid, tileCenter, TILE_H, TILE_W, HW, HH } from "./iso";
import { NightLayer, makeLight } from "./lighting";
import { buyXp, zombieSellValue } from "./economy";
import { farmerHeadXp } from "./farmer";
import { purchaseXpFeedback } from "./purchaseFeedback";
import { harvestXp, plowXp } from "./farmRewards";
import { cropUnlockOf, cropUnlocked } from "./cropUnlocks";
import { startAnnouncementWatcher } from "./net/announcements";
import { openAnnouncement, openAnnouncementHistory } from "./ui/panels/announcements";
import { DEFAULT_FARM_BACKGROUND, getFarmBackground, isFarmBackground, setFarmBackground, type FarmBackground, getDayNightMode, setDayNightMode, isLocalNight, type DayNightMode, getFarmerLantern, setFarmerLantern, getFarmerLanternTap, setFarmerLanternTap, getRightClickMode, zombieAppearancePrefs, setZombieBodyColorMode, setShowZombieMutations, setPrefStorageErrorHandler, getInstaHarvestZombies } from "./prefs";
import { PETS_PER_PEN, MAX_BOOST_BUY_COUNT } from "./net/protocol";
import { requestPersistentStorage } from "./storagePersistence";
import { BASE } from "./base";
import { TutorialController } from "./tutorial/TutorialController";
import { TutStep } from "./tutorial/steps";
import { TUTORIAL_GROW_BOOST, TUTORIAL_GROW_USES, TUTORIAL_PLOTS } from "./tutorial/freshFarm";
import { timUnlockNoticesFor } from "./tutorial/unlockNotices";
import { initPlatform, isMobile } from "./platform";
import { initPwa, checkForUpdate } from "./pwa";
import { initDiagnostics, recordDiagnostic } from "./diagnostics";
import { crumb } from "./breadcrumbs";
import { watchRenderer } from "./rendererDiagnostics";
import { BUILD_ID } from "./version";
import { isTouchPointer, isZombieHold, TOUCH_ZOMBIE_HOLD_MS } from "./touchInput";
import type { HarvestTarget } from "./harvestStroke";
import type { InstaGrowTarget } from "./instaGrowStroke";
import type { CancelTarget } from "./cancelStroke";
import { installGhostClickGuard } from "./ghostClick";
import { mutationMarketDescription } from "./zombie/statDisplay";
import {
  combineSubject, combineSubjectAliases, mutantSubjectIndex, unitQuestSubjects,
  unitSubjectAliases,
} from "./quest/mutantSubjects";
import { resolveCropMutations } from "./zombie/cropMutations";
import { MutationPortraits } from "./zombie/mutationPortrait";
import { configureMutationVisibilityScope } from "./zombie/mutationVisibility";
import {
  DR_GROUNDHOG,
  EPIC_BOSSES,
  epicBossById,
  epicBossUnlockLevel,
} from "./epicBoss/catalog";
import { EpicBossManager } from "./epicBoss/EpicBossManager";
import { BRAIN_TICKET_KEY } from "./raid/eliteInvasion";
import { epicZombieRewardNotes, visibleEpicBosses } from "./epicBoss/market";
import { dropsEpicBossToken } from "./epicBoss/tokens";
import {
  bossForFavoriteCrop, favoriteCropOf, isFavoriteCrop, luresEpicBoss,
} from "./epicBoss/favoriteCrops";
import { epicAsset } from "./epicBoss/lootImage";
import { offerFullscreenPrompt } from "./ui/panels/fullscreenPrompt";
import { shouldAnnounceEpicBossStart, showEpicBossStart } from "./ui/panels/epicBossStart";
import {
  openToolWheel, heldObjectName, rotateRowFor,
  type ToolWheelHandle, type ToolWheelItem,
} from "./ui/toolWheel";
import {
  choosePlayMode, getPreferredPlayMode, setPreferredPlayMode, showOnlineUnavailable,
  showLocalUnavailable, usesOnlineGameplay, type PlayMode,
} from "./playMode";
import { fetchServiceStatus, isExportOnly, OPEN_STATUS } from "./net/serviceStatus";
import { showExportOnly } from "./exportOnly";
import { createFarmScenery } from "./game/farmScenery";
import { createPointerInput } from "./game/pointerInput";
import { createFarmObjects } from "./game/farmObjects";
import { createBattleLaunch } from "./game/battleLaunch";
import { createTouchStrokes } from "./game/touchStrokes";
import { createOnlineEconomy } from "./game/onlineEconomy";

// The boot / start screen lives in index.html and paints on the first frame (no
// empty-farm flash). We report load milestones to it and, once the game is fully
// built, tell it to finish — it then shows "Click to Start" and a tap dismisses it.
const boot = (window as unknown as {
  __ZFBoot?: {
    progress(p: number): void;
    ready(onDismiss?: () => void): void;
    /** Retire the overlay because a full-screen flow other than the game takes over. */
    close(): void;
    fail(): void;
  };
}).__ZFBoot;

// Export writes the same kind of file from either farm — a plain SaveGame — and only
// Local Farm's Import reads one, so an export never travels back online. Module scope
// because the closedown export screen runs long before the Settings wiring exists.
function downloadSaveFile(raw: string, name: string): void {
  const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `zombie-farm-${name}-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

async function main() {
  // Capture crashes before anything else runs, so a failure during boot (asset load,
  // save decode, mode chooser) still lands in the diagnostics buffer. Local-only.
  initDiagnostics();
  // Ask the browser to stop treating this origin as evictable. Best-effort storage is
  // swept whole-origin under pressure — Cache Storage, localStorage and IndexedDB
  // together — and this game runtime-caches tens of megabytes of artwork, which makes it
  // a strong candidate for exactly that. An online player only notices the device-local
  // half going (settings, preferences), because the farm itself comes back from the
  // server: "my settings don't save and I never cleared anything". Fire-and-forget; the
  // answer is recorded for the diagnostics report and nothing waits on it.
  void requestPersistentStorage();
  // Detect device up front so <html data-platform> is set before the HUD's CSS
  // renders (drives the compact/desktop layout; re-evaluates on resize/rotate).
  initPlatform();
  // Local Farm and Online Farm are deliberately independent save domains. Choose
  // before touching auth so Local Farm never makes account/gameplay server calls,
  // even when this browser still has a valid Online Farm session.
  //
  // Ask the server what it currently permits BEFORE offering the choice. During the
  // beta→release closedown this is what lets the chooser say "Online Farm is closed,
  // export it" instead of sending the player through a sign-in that ends in an error.
  // It fails open, so a flaky connection never fakes a closure.
  //
  // Skipped outright for a player who has already chosen Local Farm: no service mode
  // can change anything for them, and making them wait on a network round trip — or
  // on its timeout, offline — before their own device's farm opens would be a
  // regression for the one group the closedown is meant not to touch.
  const service = getPreferredPlayMode() === "local" ? OPEN_STATUS : await fetchServiceStatus();
  const playMode: PlayMode = await choosePlayMode(auth.isOnlineAvailable(), service);
  const onlineFarm = usesOnlineGameplay(playMode);
  // The trail outlives a reload (see breadcrumbs.ts), so mark where each session begins —
  // otherwise a report reads as one continuous run across the reload the player did to
  // escape whatever they are reporting.
  crumb("boot", `${playMode} ${BUILD_ID}`);
  // Quest restoration can synchronously pay an already-satisfied Local Farm quest.
  // Its reward hook reads this binding while SaveManager is still hydrating, so the
  // binding must exist before QuestSystem is constructed (and long before the online
  // client itself can be created after hydration). Keeping the declaration beside the
  // mode decision also makes the Local Farm value unambiguously null during restore.
  // Assigned by game/onlineEconomy.ts through its deps setter, which TypeScript cannot
  // see: the cast keeps it from narrowing `economy` to null for the rest of main().
  let economy = null as EconomyClient | null;
  // Online Farm chosen while the service is read-only: sign in and load the farm, then
  // hand it over instead of entering the game (see the export handoff below).
  const exportOnlyFarm = onlineFarm && isExportOnly(service);
  initPwa(playMode);
  if (onlineFarm) {
    await auth.refreshIfSignedIn();
    await requireAuth();
  }
  configureMutationVisibilityScope(onlineFarm
    ? `online:${api.getSession()?.accountId ?? "signed-out"}`
    : `local:${profiles.activeSaveKey()}`);
  // Remote revocation (including another device taking over) is surfaced by the
  // API auth bridge. Reloading re-enters requireAuth before any game state is built.
  auth.onAuthChange(() => {
    if (onlineFarm && !auth.isSignedIn()) location.reload();
  });
  // Read-only visit: don't claim the exclusive writer lease. Nothing will be written,
  // and taking it would show the player's other device a spurious "Farm active
  // elsewhere" takeover prompt for a session that is only here to export.
  if (onlineFarm && !exportOnlyFarm) await api.prepareWriterAccess();
  boot?.progress(0.35); // signed in — start filling the plate bar
  const app = new Application();
  await app.init({
    // Viewport filler beyond the backdrop: the grass-green of the default hills.
    // Re-set per ground skin by applySurroundings (see surroundings.ts).
    background: "#67bb4e",
    resizeTo: window,
    antialias: false,
    resolution: Math.min(window.devicePixelRatio || 1, 2),
    autoDensity: true,
  });
  // The game is designed around a 60 Hz cadence; without a cap Pixi redraws the
  // whole scene at the monitor's refresh rate (165+ Hz on gaming displays), which
  // saturates the GPU and starves other applications even while the farm idles.
  app.ticker.maxFPS = 60;
  document.getElementById("app")!.appendChild(app.canvas);
  watchRenderer(app.canvas, app.renderer.name,
    (app.renderer as { gl?: WebGLRenderingContext | WebGL2RenderingContext }).gl);

  const assets = await loadAssets();
  boot?.progress(0.8); // heaviest step done — art is in
  const state = new GameState();
  let epicBoss = new EpicBossManager(DR_GROUNDHOG);
  state.seedFarmerCatalog(assets.farmer);
  const audio = new AudioManager(); // music/SFX default off (toggled in Settings)
  const hud = new Hud(state, audio, playMode);
  hud.setPlayStatus(playMode, playMode === "online" ? "reconnecting" : "synced");
  const mutationPortraits = new MutationPortraits(app.renderer, assets);
  hud.zombieMutationPortraitOf = (key, mutation, color, wanted, forceMutation) =>
    mutationPortraits.get(key, mutation, color, wanted, forceMutation);
  hud.setFarmerCatalog(assets.farmer);
  hud.setPetCatalog(assets.pets);
  // Give Android/browser Back an in-app dismissal layer. One guard entry keeps the
  // URL unchanged; if the HUD has nothing to close, the second back continues to
  // the page that preceded the game instead of trapping the player here.
  if (isMobile()) {
    const armMobileBack = () => history.pushState(
      { ...(history.state ?? {}), zfMobileBackGuard: true }, "", location.href
    );
    let leavingViaBack = false;
    armMobileBack();
    window.addEventListener("popstate", () => {
      if (leavingViaBack) return;
      if (hud.handleMobileBack()) armMobileBack();
      else {
        leavingViaBack = true;
        history.back();
      }
    });
  }

  // Build the plant/zombie picker catalog from the market data. Cards show the
  // real grow time, but actual growth is scaled down so crops finish while playing.
  const fmtTime = (ms: number) => {
    const s = ms / 1000;
    if (s < 3600) return `${Math.round(s / 60)}m`;
    if (s < 86400) return `${Math.round(s / 3600)}h`;
    return `${Math.round(s / 86400)}d`;
  };
  // Catalog: crop key -> config, shared by the picker (hud) and save/load (to
  // rebuild planted crops from their saved key). Seed it with the quick-plant CARROT.
  const catalog = new Map<string, CropConfig>();
  catalog.set(CARROT.key, CARROT);
  const plantCards = assets.plants.map((p) => {
    const cfg: CropConfig = {
      key: p.key, name: p.name, stages: [SEED_FILE, p.stage1, p.stage2],
      growMs: p.growMs, cost: p.cost, sell: p.sell, xp: p.xp,
      unlockLevel: p.level, harvestIcon: p.icon,
    };
    catalog.set(cfg.key, cfg);
    // Prize crops (src/cropUnlocks.ts) are opened by clearing a dual-invasion tier.
    const need = cropUnlockOf(p.key);
    const raidName = need ? assets.raids.find((r) => r.id === need.raidId)?.name : undefined;
    return {
      name: p.name, cost: p.cost, sell: p.sell, timeLabel: fmtTime(p.growMs),
      level: p.level, seasonal: p.seasonal,
      ...(need ? { tierUnlock: {
        hint: `Clear ${raidName ?? `Invasion ${need.raidId}`} T${need.tier}`,
        met: () => cropUnlocked(p.key, state.raidTiers),
      } } : {}),
      portrait: `${BASE}assets/crop-icons/${p.icon}`, cfg,
    };
  });
  // Zombie type catalog by key, so a harvested zombie crop can look up its full
  // def (stats + taxonomy) to spawn the matching owned unit.
  const zombieDefs = new Map<string, ZombieDef>();
  for (const z of assets.zombies) zombieDefs.set(z.key, z);
  // Mutation bit -> Market mutant species name. A zombie that grew its mutation next
  // to crops answers to the bought mutant's name for quest purposes (quest 55/56).
  const mutantSubjects = mutantSubjectIndex(assets.zombies);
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
    if (state.onFarm || zombies.total === 0) return false;
    return harvestFails(zombieHarvestTier(zombieDefs.get(zombieKey) ?? {}), state.lifeForceLevel, Math.random);
  };
  const offlineHarvestMutation = (key: string, context: { cropKeys: string[]; guaranteed: boolean }): number | undefined => {
    if (state.onFarm) return undefined; // online mutation rolls are server-owned
    const def = zombieDefs.get(key);
    if (!def) return undefined;
    return resolveCropMutations(def.mutation ?? 0, context.cropKeys, {
      // The tutorial's first zombie always takes the carrot planted beside it.
      guaranteed: context.guaranteed || !!tutorial?.guaranteesMutation(),
      headless: def.group === "Headless",
      chancePerCrop: cropMutationChance(state.lifeForceLevel),
    });
  };
  const allZombieCards = assets.zombies.map((z) => {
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
      name: z.name, cost: z.cost, brains: z.brainsNeeded, timeLabel: fmtTime(z.growMs), level: z.level,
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
  const purchasableZombieKeys = new Set(purchasableZombies(assets.zombies).map((zombie) => zombie.key));
  // Ticket zombies (the Green Flower) ride along; the HUD lists one only while a ticket
  // is free (hud.ticketsFree, wired once the JobSystem exists).
  const zombieCards = allZombieCards.filter((card) => purchasableZombieKeys.has(card.cfg.key) || !!card.cfg.ticket);
  hud.setCatalog(plantCards, zombieCards);
  hud.setBlackMarketCatalog(allZombieCards);

  // Placeable-object catalog: key -> def, for the buy menu and save/load. Apply
  // the same debug grow-scaling to fruit-tree regrow timers as crops use.
  const placeCatalog = new Map<string, PlaceableDef>();
  const placeByName = new Map<string, PlaceableDef>();
  for (const o of assets.placeables) {
    placeCatalog.set(o.key, o);
    // Loot/quest rewards are keyed by display name. A recolour family repeats a
    // name (both Fence Gate states are "Fence Gate"), so the FIRST row wins and a
    // variant never displaces the base a reward looks up.
    if (!placeByName.has(o.name)) placeByName.set(o.name, o);
  }
  // "Buy a Fence" counts the Blue Fence the player actually bought.
  const objectAliases = objectQuestAliases(assets.placeables);
  hud.setPlaceables(
    assets.placeables.map((o) => ({
      name: o.name, cost: o.cost, level: o.level, brainsNeeded: o.brainsNeeded,
      category: o.category, portrait: `${BASE}assets/objects/${o.sprite}`, def: o,
    }))
  );

  // Consumable boosts (Market Boosts tab + the boost inventory in Storage).
  const boostCatalog = new Map<string, BoostDef>();
  for (const b of assets.boosts) boostCatalog.set(b.key, b);
  hud.setBoosts(assets.boosts);

  // Level-up popup: gather everything the new level(s) opened up — invasions,
  // market items, boosts — and show the celebratory unlock screen.
  const raidImg = (f: string) => `${BASE}assets/raids/images/${f}`;
  const presentLevelUp = (from: number, to: number) => {
    const unlocks: LevelUpUnlock[] = [];
    for (const r of assets.raids) {
      const unlockAt = effectiveUnlockLevel(r);
      if (unlockAt > from && unlockAt <= to) {
        const f = r.bossPortrait || r.enemyIcon;
        unlocks.push({ icon: f ? raidImg(f) : "", name: r.name, kind: "Invasion" });
      }
    }
    for (const o of assets.placeables) {
      if (o.level > from && o.level <= to)
        unlocks.push({
          icon: `${BASE}assets/objects/${o.sprite}`, tint: objectTint(o.color),
          name: o.name, kind: "Item",
        });
    }
    for (const b of assets.boosts) {
      if (b.level > from && b.level <= to)
        unlocks.push({ icon: `${BASE}assets/boosts/${b.icon}`, name: b.name, kind: "Boost" });
    }
    if (from < 20 && to >= 20) {
      unlocks.push({
        icon: zombiePortrait("ZombieActorZomBetty"),
        name: "Special zombies can now be purchased on the Black Market",
        kind: "Black Market",
      });
    }
    // Levels that open a whole SYSTEM (the Zombie Pot, daily quests, the Black
    // Market) get a Tim Buckwheat explanation once the celebration is dismissed —
    // the popup lists what appeared; Tim says what it means. Chained off onClose
    // so he never covers the popup, and sequentially so two crossings in one jump
    // cannot stack two Tims (showTimNotice replaces rather than stacks).
    const timNotices = timUnlockNoticesFor(from, to, onlineFarm);
    hud.openLevelUp(
      { level: to, unlocks },
      timNotices.length
        ? () => {
            void (async () => {
              for (const message of timNotices) await hud.timSays(message, "Got it!");
            })();
          }
        : undefined
    );
    audio.play("levelUp");
  };

  /** A level-up earned mid-battle, held until the player is back on the farm.
   *
   *  Invasions pay XP on every win now (repeatXp.ts), not just the first clear, so any
   *  fight can cross a threshold — and the popup used to land on top of the victory
   *  panel, interrupting the result the player was still reading. It also announced
   *  something they could not verify: `.raiding` hides the whole topbar (hud.css), so
   *  the XP bar and level are invisible from the moment the battle starts until the
   *  result panel closes. Holding the celebration until the farm is back makes the
   *  reward land where the player can actually see it happen.
   *
   *  Coalesced rather than queued: two crossings in one fight (a win plus the quest it
   *  completed) become ONE popup spanning `from`..`to`, which is what the unlock list is
   *  already built to describe. A stack of popups to dismiss is not a bigger celebration.
   *
   *  This defers the PRESENTATION only. The XP itself is credited when it is earned and
   *  saved with the rest of the win — deferring the credit would put it at risk of being
   *  lost if the tab closed over the result panel, and would buy nothing the player
   *  could see. */
  let pendingLevelUp: { from: number; to: number } | null = null;
  state.onLevelUpCb = (from, to) => {
    if (raidActive) {
      pendingLevelUp = pendingLevelUp
        ? { from: Math.min(pendingLevelUp.from, from), to: Math.max(pendingLevelUp.to, to) }
        : { from, to };
      return;
    }
    presentLevelUp(from, to);
  };
  /** Show anything held back by the battle. Safe to call when nothing is pending, so
   *  every path that hands the farm back can call it unconditionally. */
  const flushLevelUps = () => {
    const pending = pendingLevelUp;
    pendingLevelUp = null;
    if (pending) presentLevelUp(pending.from, pending.to);
  };

  // World container = camera. Field + entity layer live inside it.
  const world = new Container();
  app.stage.addChild(world);

  // Static hills-and-sky backdrop. The farm's top corner (tile 0,0) sits at world
  // y=0 and the land is centered on x=0, so anchor the backdrop bottom-center and
  // lift it a few tiles above y=0 — its hill bases stay just above the top tiles,
  // never overlapping the field. It lives at the back of the world so it pans and
  // zooms with the farm.
  const BG_GAP_TILES = 3; // hill bases stay this many tiles above the top tile
  // SKY_EXTENSION. A short band of the backdrop's own top-row colour, sitting directly
  // on top of the art.
  //
  // The backdrop is 2800x560 and beyond the top of that art there is nothing but the
  // renderer's filler colour, which above a horizon reads as a hole. The camera is
  // therefore capped at the top edge of the drawn art (see cameraFloor) and this band
  // never has to be somewhere players can GO — it only has to cover the seam. The art
  // is scaled by a fractional factor to span the farm, so its top edge lands on a
  // fraction of a pixel, and coming up half a pixel short is a filler-coloured line
  // across the sky. Every shipped backdrop has a perfectly uniform top row, so a few
  // tiles of that colour overlapping the edge closes it invisibly.
  const skyExtension = new Sprite(Texture.WHITE);
  skyExtension.anchor.set(0.5, 1);
  world.addChild(skyExtension);
  const background = new Sprite(assets.background);
  background.anchor.set(0.5, 1);
  background.position.set(0, -BG_GAP_TILES * TILE_H);
  world.addChild(background);

  // GROUND FILL. Only the farm is built out of ground tiles; the land around it is
  // just the renderer's flat `filler` colour showing through. That passes unnoticed
  // while a terrain is a flat wash, and stops passing the moment one has texture —
  // the stony Sakura farm otherwise sits as a detailed diamond on an unbroken sheet
  // of pink. A theme with a `groundFill` tiles that terrain over the land instead.
  //
  // Sits directly on the backdrop's lower edge and runs down from there, so it
  // covers everything below the horizon and nothing above it. Themes without a fill
  // leave it hidden and keep the flat colour, which is all the untextured ones need.
  const groundFill = new TilingSprite({ texture: Texture.EMPTY, width: 1, height: 1 });
  groundFill.visible = false;
  world.addChild(groundFill);

  const field = new Field(assets);
  world.addChild(field.container);

  /** The army base the server last reported. Offline nothing ever reports one, so it
   *  stays at the shipped default — the same number the server derives from. */
  let serverArmyBase = BASE_ARMY_MAX;
  /** Re-reads the quest gauges; set once the QuestSystem exists (built further down). */
  let refreshQuestGauges: (() => void) | null = null;
  /** Re-derive the army cap from the objects actually standing on the farm. Every path
   *  that puts a functional object down or takes one away calls this instead of nudging
   *  the number by the def's `armyMax`: a running total only had to miss one branch to
   *  be permanently wrong offline, where no reconcile comes along to fix it (see
   *  armyCapacity.ts). Cheap and idempotent — it no-ops when nothing changed, so it is
   *  also safe to call on a placement that turned out not to land. */
  const refreshArmyCap = () => {
    state.syncArmyCapacity(armyCapacityOf(
      serverArmyBase,
      field.placedKeys(),
      (key) => placeCatalog.get(key)?.armyMax,
    ));
    refreshLifeForce(); // every place / store / sell path already lands here
    refreshQuestGauges?.(); // ...and so does the "items placed" quest gauge
  };
  /** The farm's Life Force, re-derived from the objects standing on it (lifeForce.ts).
   *  Derived like the army cap, so a placement path that forgets to announce itself
   *  can only be late, never permanently wrong. */
  const refreshLifeForce = () => {
    state.syncLifeForce(farmLifeForce(field.placedKeys(), (key) => placeCatalog.get(key)?.lifeForce ?? 0));
  };
  /** The same for the shed: re-derive its capacity from the shed actually standing on
   *  the farm rather than trusting the number the save carries (see shedCapacity.ts).
   *  Idempotent, so every path that can change which shed is placed just calls it. */
  const refreshShedCap = () => {
    state.syncShedCapacity(shedCapacityOf(
      field.placedKeys(),
      (key) => placeCatalog.get(key)?.storageSlots,
    ) + accountEndlessPerks().shedSlots); // Endless Tier 5 (raid/endlessPerks.ts)
  };
  // Clearing an Endless tier can widen the shed and the Mausoleum on the spot.
  onAccountEndlessPerks(() => refreshShedCap());

  // Placed objects (trees) and the actors share Field.entityLayer so the farmer
  // depth-sorts correctly in front of / behind trees.
  world.addChild(field.entityLayer);
  /** Extend the far strip down to a world y, emitting only the rows below what is
   *  already built.
   *
   *  The strip grows because `reachB` is viewport-shaped, and the whole point is that
   *  growing it must not touch the near band above it — that band is what the player
   *  is looking at, and rebuilding a forest on screen to add trees underneath it is
   *  work for nothing. This used to be a full `buildFoliage()` off the resize handler,
   *  which destroyed and recreated every scenery sprite in the world; since a window
   *  dragged taller grows `reachB` a few pixels at a time, that ran on essentially
   *  every resize event for the length of the drag.
   *
   *  Replaced by every buildFoliage, which owns the theme context the sweep needs, so
   *  it is a no-op until the first one has run. */
  let growFarScenery: (toY: number) => void = () => {};
  // Box the camera into the world: the view can pan/zoom to reveal the sky down to the
  // farm and the decorated grass ring around it, but no further into empty green void
  // and never above the top of the drawn backdrop. Recomputed by computeBounds()
  // whenever the farm grows OR the viewport changes shape; the reach matches the
  // foliage band so all scenery stays reachable.
  //
  // DECLARED HERE, hundreds of lines above the computeBounds() that fills them in and
  // the camera clamp that consumes them, because the scatter and the road builders
  // just below READ them. `let` has a temporal dead zone: left down beside their own
  // code, any call into buildFoliage/buildRoad that ever lands earlier in the startup
  // sequence throws `ReferenceError: reachB is not defined` — an error that names a
  // variable rather than the ordering mistake, thrown with nothing on screen to
  // explain it, and one TypeScript does not catch. The same trap is documented on
  // dressBackdrop below, which is a hoisted `function` for exactly this reason.
  // Zero is a safe reading for every one of them: it means "no room yet", so a build
  // that somehow runs this early scatters nothing instead of crashing, and the
  // syncWorldToFarm() at startup rebuilds it against real bounds moments later.
  let boundL = 0, boundR = 0, boundT = 0, boundB = 0;
  /** The lowest world y the camera can ever reach on THIS viewport: as far below the
   *  box as a fully zoomed-out view is tall (see cameraFloor). Not a pan limit — a
   *  coverage target, for the scatter and the road that have to fill down to it. */
  let reachB = 0;
  // A visit may display the friend's selection, but must never overwrite this
  // device's own preference in localStorage.
  let displayedFarmBackground: FarmBackground = getFarmBackground();
  let surroundings = surroundingsTheme(field.climate);
  // Read here rather than beside the night code that owns it: the backdrop dressing
  // below needs it, and that runs during startup well before the lighting is built.
  let dayNightMode: DayNightMode = getDayNightMode();
  let duskShown = false;

  // Farm surroundings (road, paths, skyline, foliage ring): src/game/farmScenery.ts. The getters below hand it
  // main()'s live variables; see that module's Deps interface for what it touches.
  const { sceneryLights, wantDusk, buildFoliage } = createFarmScenery({
    get assets() { return assets; },
    get background() { return background; },
    get boundB() { return boundB; },
    get boundL() { return boundL; },
    get boundR() { return boundR; },
    get dayNightMode() { return dayNightMode; },
    get displayedFarmBackground() { return displayedFarmBackground; },
    get field() { return field; },
    get growFarScenery() { return growFarScenery; }, set growFarScenery(v) { growFarScenery = v; },
    get placeCatalog() { return placeCatalog; },
    get reachB() { return reachB; },
    get surroundings() { return surroundings; },
    get world() { return world; },
  });

  const actor = new Actor(assets);
  field.entityLayer.addChild(actor.container);
  let appliedHead = -1;
  let appliedBody = -1;
  const applyFarmerAppearance = () => {
    if (appliedHead === state.farmerHeadId && appliedBody === state.farmerBodyId) return;
    const head = assets.farmer.heads.find((part) => part.id === state.farmerHeadId);
    const body = assets.farmer.bodies.find((part) => part.id === state.farmerBodyId);
    if (!head || !body) return;
    actor.setAppearance(head.part, body.id);
    appliedHead = head.id;
    appliedBody = body.id;
  };
  state.onChange(applyFarmerAppearance);
  applyFarmerAppearance();

  let petActor: PetActor | null = null;
  let appliedPet: string | null | undefined;
  let petLoadGeneration = 0;
  const applyActivePet = () => {
    if (appliedPet === state.activePet) return;
    appliedPet = state.activePet;
    const generation = ++petLoadGeneration;
    petActor?.destroy();
    petActor = null;
    if (!state.activePet) return;
    const def = assets.pets.pets.find((pet) => pet.key === state.activePet);
    if (!def) return;
    void PetActor.load(def).then((loaded) => {
      if (generation !== petLoadGeneration || state.activePet !== def.key) {
        loaded.destroy();
        return;
      }
      petActor = loaded;
      field.entityLayer.addChild(loaded.container);
      loaded.update(0, actor.container.x, actor.container.y);
    }).catch((error) => console.warn(`[pet] failed to load ${def.key}`, error));
  };
  state.onChange(applyActivePet);
  applyActivePet();

  // Each occupant remembers which pen it belongs to (its slot group, petPens.ts).
  let penPetActors: { pet: PetActor; pen: number }[] = [];
  let appliedPenPets = "";
  let penPetLoadGeneration = 0;
  const applyPenPets = () => {
    const signature = state.penPets.join("\0");
    if (signature === appliedPenPets) return;
    appliedPenPets = signature;
    const generation = ++penPetLoadGeneration;
    penPetActors.forEach(({ pet }) => pet.destroy());
    penPetActors = [];
    void Promise.all(state.penPets.flatMap((key, slot) => {
      const def = key ? assets.pets.pets.find((pet) => pet.key === key) : undefined;
      const pen = Math.floor(slot / PETS_PER_PEN);
      return def ? [PetActor.load(def).then((pet) => ({ pet, pen }))] : [];
    })).then((loaded) => {
      if (generation !== penPetLoadGeneration || state.penPets.join("\0") !== signature) {
        loaded.forEach(({ pet }) => pet.destroy());
        return;
      }
      penPetActors = loaded;
      for (const { pet } of loaded) field.entityLayer.addChild(pet.container);
    }).catch((error) => console.warn("[pet-pen] failed to load occupants", error));
  };
  state.onChange(applyPenPets);
  applyPenPets();

  const start = assets.field.start;
  const walk = new WalkController(actor, field, start.col, start.row);

  // The one head bonus that moves the farmer rather than the farm (the ninja masks,
  // +25%). Keyed off the BONUS head, not the worn one, so a pinned ninja keeps paying
  // while another head is on show — the same rule every other head bonus follows.
  let appliedSpeedHead = -1;
  const applyFarmerSpeed = () => {
    if (appliedSpeedHead === state.bonusHeadId()) return;
    appliedSpeedHead = state.bonusHeadId();
    walk.setSpeedPx(state.farmerWalkSpeedPx(SPEED_PX));
  };
  state.onChange(applyFarmerSpeed);
  applyFarmerSpeed();

  // Owned zombies (Phase 3): grown from harvested zombie crops, they wander the
  // farm (routing around objects) and can be selected to inspect their stats.
  const zombies = new ZombieField(
    assets, field, state, (key) => zombieDefs.get(key), () => audio.play("instaGrow"),
    () => walk.tile // where a unit with no saved position of its own arrives
  );
  audio.setZombieBarkSource(() => zombies.randomBrainBark());
  audio.setZombieGroupResolver((key) => zombieDefs.get(key)?.group);
  // The graveyard. Wired here (not in the online block) because both the offline
  // and the server-verified raid paths funnel their dead through removeCasualties,
  // and a Memorial Statue is a purely local, cosmetic keepsake either way.
  zombies.onFallen = (units) =>
    state.recordFallen(units.map((unit) => snapshotFallen(unit, Date.now())));
  zombies.onRevived = (ids) => state.forgetFallen(ids);
  // Selling or shelving a statue must not take its occupant with it.
  field.onMemorialReleased = (fallen) => state.releaseFallen(fallen);

  // Night lighting layer: a dark mask with the lights erased out of it (revealing
  // the daytime scene under each light — never a glare), above the farm/entities
  // but below the job labels & cursor (UI stays readable). Toggled from the HUD's
  // Developer menu for now (a real day/night cycle comes later).
  const night = new NightLayer();
  night.lights.addChild(field.objectLights); // glowing objects' lights
  night.lights.addChild(sceneryLights); // and the surroundings' own street lamps
  // Farmer lantern: two point lights (ZF2 addPlayerLight: radius 200 & 350, white).
  // Alpha here = how strongly the light carves the darkness away (reveals daytime).
  const lanternInner = makeLight(200, 0xfff0c8, 1.0);
  const lanternOuter = makeLight(350, 0xffe6b0, 0.55);
  night.lights.addChild(lanternOuter, lanternInner);
  world.addChild(night);
  let isNight = false;
  // Whether the farmer carries a lit lantern after dark. Off leaves the darkness mask
  // whole except for the placed objects' own glows — a real look, and one players asked
  // for. Toggled by tapping the farmer (see the Select tool's tap handling) and from
  // Settings; persisted, so it survives a reload.
  let lanternOn = getFarmerLantern();
  // Whether that tap-the-farmer shortcut is armed at all. Off leaves Settings as the
  // only way to switch the lantern, which is what you want if you keep flipping it by
  // accident while working the plots he is standing on.
  let lanternTapEnabled = getFarmerLanternTap();
  const setNight = (on: boolean) => {
    // A browser may preserve the JS objects while discarding their GPU render
    // target in the background. Rebuild on an off->on transition so a cold night
    // load never inherits an empty light map.
    if (on && !isNight) night.resetRenderTarget();
    isNight = on;
    night.visible = on;
    actor.setLanternVisible(on && lanternOn);
    lanternInner.visible = on && lanternOn;
    lanternOuter.visible = on && lanternOn;
    // Leave the viewport FILLER (the area beyond the hills backdrop) at its daytime
    // colour in both modes — it's the exact mid-hill colour of the current skin's
    // backdrop (surroundings.ts `filler`). At night the NightLayer's dark overlay
    // covers the whole screen, so it darkens this filler by the SAME amount as the
    // hills; they read as one continuous surface instead of the hills floating over
    // a near-black void.
  };
  const syncEnvironment = () => {
    setNight(dayNightMode === "night" || (dayNightMode === "auto" && isLocalNight()));
    // The clock can cross into or out of the dusk window while the farm is open, so
    // the horizon is re-dressed here too rather than only when the skin changes.
    if (wantDusk() !== duskShown) dressBackdrop();
  };
  hud.getNight = () => isNight;
  hud.onSetNight = (on) => setNight(on); // retained for the developer menu
  /** Turn the farmer's lantern on/off. Re-runs setNight so the lamp sprite, the two
   *  point lights and the light map all change together on the same frame. */
  const setLantern = (on: boolean) => {
    if (on === lanternOn) return;
    lanternOn = on;
    setFarmerLantern(on);
    if (isNight) night.resetRenderTarget(); // the carved holes just changed
    setNight(isNight);
  };
  hud.getFarmerLantern = () => lanternOn;
  hud.onSetFarmerLantern = setLantern;
  hud.getFarmerLanternTap = () => lanternTapEnabled;
  hud.onSetFarmerLanternTap = (on) => {
    lanternTapEnabled = on;
    setFarmerLanternTap(on);
  };
  hud.getDayNightMode = () => dayNightMode;
  hud.onSetDayNightMode = (mode) => {
    dayNightMode = mode;
    setDayNightMode(mode);
    syncEnvironment();
  };
  syncEnvironment();
  // Auto mode crosses the 7am/7pm boundary without requiring a reload.
  window.setInterval(() => {
    if (dayNightMode === "auto") syncEnvironment();
  }, 60_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      if (isNight) night.resetRenderTarget();
      if (dayNightMode === "auto") syncEnvironment();
    }
  });
  app.canvas.addEventListener("webglcontextrestored", () => {
    night.resetRenderTarget();
    syncEnvironment();
  });

  // Job labels ("Plow/Plant/Harvest" pills) and the plot cursor render above the
  // field + entities so they're never hidden behind the farmer/zombie. The plow
  // selection itself is parented with the soil inside Field.
  world.addChild(field.labelLayer);
  world.addChild(field.cursor);

  // Center camera on the starting tile (pivot = that tile center) and render the
  // farm ~2.2x bigger by default. Wheel to zoom toward the cursor.
  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 3;
  const DEFAULT_ZOOM = 1.0;
  const sc = tileCenter(start.col, start.row);
  world.pivot.set(sc.x, sc.y);
  world.scale.set(DEFAULT_ZOOM);
  const REACH = 10; // tiles of grass beyond the farm the camera may show (foliage band)
  const BG_BASE_HALF = assets.background.width / 2; // native half-width of the backdrop

  // Scale the hills/sky backdrop so it always spans the (possibly upgraded) farm. A
  // bigger farm reaches farther in world-x than the native 2800px art; without this
  // the camera clamp (bounded below by the backdrop width) would cut off the far
  // corners. Scaling keeps the horizon covering the whole field.
  const fitBackground = () => {
    const halfSpan = (field.w - 1 + 2 * REACH) * HW + 90;
    background.scale.set(Math.max(1, halfSpan / BG_BASE_HALF));
    background.position.set(0, -BG_GAP_TILES * TILE_H);
    fitSkyExtension();
  };

  /** Size the sky band sitting on the backdrop's top edge.
   *
   *  It used to be a full viewport tall, measured at MIN_ZOOM, because the camera was
   *  allowed to rise above the art and needed something up there to look at. It is not
   *  any more — `cameraFloor` pins the top of the view to the top of the drawn art — so
   *  the band is down to what the SEAM needs: the backdrop is scaled by a fractional
   *  factor to span the farm, and being half a pixel short at its top edge is a
   *  filler-coloured line across the sky. A few tiles, overlapping the art by one. */
  const SKY_SEAM_TILES = 4;
  const fitSkyExtension = () => {
    const top = background.position.y - background.height;
    skyExtension.width = background.width;
    skyExtension.height = SKY_SEAM_TILES * TILE_H;
    skyExtension.position.set(background.position.x, top + TILE_H);
    fitGroundFill();
  };

  /** Size the tiled ground to cover every bit of land the camera can reveal below the
   *  horizon — the mirror of fitSkyExtension, and generous for the same reason: it is
   *  one tiling quad, and coming up short leaves a band of bare filler along an edge.
   *
   *  `tilePosition` pins the pattern to the WORLD origin rather than to the sprite,
   *  which matters twice. A Farm Size upgrade widens the backdrop and therefore moves
   *  this sprite's left edge, and without the correction the whole ground would jump
   *  sideways under the farm. And because the emitted fill uses the same lattice phase
   *  as Field.fit, anchoring both to the origin is what makes the stones outside the
   *  fence line up with the stones inside it. */
  const fitGroundFill = () => {
    if (!groundFill.visible) return;
    const top = background.position.y;
    const left = background.position.x - background.width / 2;
    groundFill.width = background.width;
    groundFill.height = app.screen.height / MIN_ZOOM + BG_GAP_TILES * TILE_H;
    groundFill.position.set(left, top);
    // The fill is emitted on the source 48px grid but the farm draws its own tiles
    // at TILE_W (47), so without this the two patterns are 2% out and drift apart
    // the further you get from the origin. Same ratio the objects use (objectScale).
    const scale = TILE_W / assets.field.tileW;
    groundFill.tileScale.set(scale);
    const pw = groundFill.texture.width * scale;
    const ph = groundFill.texture.height * scale;
    if (pw && ph) {
      groundFill.tilePosition.set(((-left % pw) + pw) % pw, ((-top % ph) + ph) % ph);
    }
  };

  // How far out the camera may zoom. The WIDTH term stands: the world box is bounded
  // left and right by the backdrop, and past its edges there is only filler colour with
  // no sky over it, so a view wider than the box would show hills against green.
  //
  // There is deliberately no HEIGHT term. That term was the whole reason a portrait
  // phone could not zoom out: a tall, narrow viewport divided by the world's modest
  // height pinned it around 0.6 while a desktop reached 0.25 on the same farm. A view
  // taller than the box is the CLAMP's problem instead, and it solves it downward — see
  // cameraFloor.
  const minSceneZoom = () => Math.max(MIN_ZOOM, app.screen.width / (boundR - boundL));

  // The camera box itself is declared far above, with the scatter that reads it.
  const computeBounds = () => {
    const skyTopY = background.y - background.height; // world y of the sky's top edge
    const grassBoundL = -((field.w - 1 + 2 * REACH) * HW) - 90;
    boundL = Math.max(grassBoundL, -background.width / 2);
    boundR = Math.min(-grassBoundL, background.width / 2);
    boundT = skyTopY;
    boundB = (field.w - 1 + REACH + (field.h - 1 + REACH)) * HH + 60;
    // The coverage target, measured worst case over BOTH orientations rather than off
    // the viewport as it stands: the tallest view this screen can produce is its long
    // side, at the zoom its short side permits. A phone that rotates therefore needs no
    // new scenery at all — which is the point, because a rotate cannot grow the strip
    // and so cannot stall on one. What is left that can still move it is a desktop
    // window genuinely changing size, and there the width term keeps the strip empty.
    const shortSide = Math.min(app.screen.width, app.screen.height);
    const longSide = Math.max(app.screen.width, app.screen.height);
    const outZoom = Math.max(MIN_ZOOM, shortSide / (boundR - boundL));
    reachB = Math.max(boundB, boundT + longSide / outZoom);
  };

  // Re-fit the backdrop, foliage ring, and camera bounds to the current farm size.
  // Called at startup, after a save loads (its size may be larger), and after a
  // Farm Size upgrade grows the field.
  const syncWorldToFarm = () => {
    fitBackground();
    computeBounds(); // foliage now fills the world-space camera rect, so bounds first
    buildFoliage();
  };
  syncWorldToFarm();

  // Re-dress everything OUTSIDE the farm to match the applied ground skin: the
  // scatter of trees/props, the hills-and-sky backdrop, and the viewport filler
  // beyond it. The filler must stay the backdrop's own mid-hill colour so the two
  // read as one surface — at night the darkness overlay dims both by the same
  // amount, and any mismatch shows up as the hills floating over a void.
  /** Put the right horizon up: the skin's own, or its sunset variant during the
   *  hours around nightfall. The filler and the sky band travel WITH the backdrop —
   *  they are that image's own mid-hill and top-row colours, so swapping the art
   *  without them leaves the hills floating on the wrong ground.
   *
   *  A hoisted `function`, not a `const` arrow like its neighbours, and deliberately:
   *  syncEnvironment() is CALLED during startup well above this line, and it re-dresses
   *  the backdrop when the clock has crossed the dusk boundary. That is unreachable
   *  today only because the boot theme is always the dusk-less Grass (Field.climate
   *  defaults to it and the save's skin arrives later, through applySurroundings). Give
   *  the boot theme a `dusk` and an arrow here would throw on every startup during the
   *  dusk window — a temporal-dead-zone crash with nothing on screen to explain it. */
  function dressBackdrop() {
    const theme = surroundings;
    const dusk = wantDusk() ? theme.dusk! : null;
    duskShown = !!dusk;
    app.renderer.background.color = dusk?.filler ?? theme.filler;
    skyExtension.tint = dusk?.sky ?? theme.sky;
    const file = dusk?.background ?? theme.background;
    void ensureBackgroundTexture(assets, file).then((tex) => {
      // Bail if the skin changed, or the clock crossed the dusk boundary, while
      // this was loading — either way a later dress has already had the last word.
      if (surroundings !== theme || duskShown !== !!dusk) return;
      background.texture = tex;
    }).catch((e) => console.warn(`[surroundings] backdrop ${file} failed`, e));
  }

  const applySurroundings = (terrain: string) => {
    const theme = surroundingsTheme(terrain);
    if (theme === surroundings) return;
    surroundings = theme;
    buildFoliage();
    dressBackdrop();
    // Tiled ground for the land outside the farm, for themes that have one. Hidden
    // immediately on a switch rather than when the new art arrives, so changing away
    // from a textured skin cannot leave the old terrain lying under the new one.
    groundFill.visible = false;
    if (theme.groundFill) {
      void ensureBackgroundTexture(assets, theme.groundFill).then((tex) => {
        if (surroundings !== theme) return;
        // A tiling quad samples past the texture's edge by definition; without this
        // the sampler clamps and the whole fill is one smeared row of edge pixels.
        tex.source.addressMode = "repeat";
        groundFill.texture = tex;
        groundFill.visible = true;
        fitGroundFill();
      }).catch((e) => console.warn(`[surroundings] fill ${theme.groundFill} failed`, e));
    }
  };
  // Fires for a Market purchase, re-applying an owned skin, AND a save load
  // restoring one. Wired after the first world sync so a callback can never run
  // before the backdrop/bounds/foliage it re-dresses exist.
  field.onClimateChange = applySurroundings;
  // Cues an animated decoration reaches mid-run, played on the SFX channel like any
  // other one-shot (see objectAnimation's `sound`).
  field.playAnimationSound = (file) => audio.tap(file);
  applySurroundings(field.climate);

  const clampZoom = () => {
    const s = Math.max(minSceneZoom(), Math.min(MAX_ZOOM, world.scale.x));
    world.scale.set(s);
    return s;
  };
  // Clamp one axis so the visible span [pos-based] stays within [lo,hi]; if the
  // view is larger than the box on that axis, center the box instead.
  const clampAxis = (pos: number, pivot: number, screen: number, lo: number, hi: number) => {
    const s = world.scale.y; // uniform scale
    if (screen / s >= hi - lo) return screen / 2 - ((lo + hi) / 2 - pivot) * s;
    const upper = s * (pivot - lo); // keeps the near (left/top) edge >= lo
    const lower = screen - s * (hi - pivot); // keeps the far (right/bottom) edge <= hi
    return Math.min(upper, Math.max(lower, pos));
  };
  /** The camera's floor: the bottom of the world box, or as far below `boundT` as the
   *  view is tall — whichever is lower.
   *
   *  A fully zoomed-out view on a tall screen is TALLER than the box, and that surplus
   *  has to go somewhere. It all goes DOWN. Above `boundT` is the top edge of the drawn
   *  backdrop and there is nothing beyond it but flat colour, which is what a portrait
   *  phone used to be shown: `clampAxis` centres a box smaller than the view, so half
   *  the surplus went up and players could see over the sky. Below the box is more of
   *  the same land the farm sits on, which the ring is grown to cover (`reachB`).
   *
   *  Handing `clampAxis` a box exactly as tall as the view makes its centring branch
   *  work out to precisely that top pin, so the clamp needs no special case for it. */
  const cameraFloor = () => Math.max(boundB, boundT + app.screen.height / world.scale.y);
  const clampCamera = () => {
    clampZoom();
    world.position.x = clampAxis(world.position.x, world.pivot.x, app.screen.width, boundL, boundR);
    world.position.y = clampAxis(world.position.y, world.pivot.y, app.screen.height,
      boundT, cameraFloor());
  };
  const recenter = () => {
    // The sky band is sized off the backdrop, but the ground fill under it is sized off
    // the viewport, so a rotate into portrait — the orientation that needs it — has to
    // re-cut them before the camera re-clamps.
    fitSkyExtension();
    // The camera floor is viewport-shaped, so a resize can reveal land the far strip
    // was not grown for. Extend it downward — never rebuild. Both calls are cheap and
    // idempotent, which they have to be: this runs on every resize event, and a desktop
    // window drag fires one per frame.
    computeBounds();
    growFarScenery(reachB);
    world.position.set(app.screen.width / 2, app.screen.height / 2);
    clampCamera();
  };
  recenter();

  // Hold WASD to pan the farm camera. Movement is frame-rate independent and
  // screen-space based, so it feels consistent at every zoom level.
  const cameraKeys = new Set<string>();
  const isEditableTarget = (target: EventTarget | null) => {
    const el = target instanceof HTMLElement ? target : null;
    return !!el && (el.isContentEditable || el.matches("input, textarea, select"));
  };
  window.addEventListener("keydown", (e) => {
    const key = e.key.toLowerCase();
    if (!"wasd".includes(key) || e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
    if (hud.el.classList.contains("tutorial")) return;
    cameraKeys.add(key);
    e.preventDefault();
  });
  window.addEventListener("keyup", (e) => cameraKeys.delete(e.key.toLowerCase()));
  window.addEventListener("blur", () => cameraKeys.clear());

  // Zoom by `factor` while keeping the world point under (sx,sy) — a screen-space
  // pixel — fixed. Shared by mouse-wheel (desktop) and pinch (touch) so both zoom
  // toward the pointer/pinch-midpoint identically.
  const zoomAt = (sx: number, sy: number, factor: number) => {
    const cursor = new Point(sx, sy);
    const before = world.toLocal(cursor);
    const ns = Math.max(minSceneZoom(), Math.min(MAX_ZOOM, world.scale.x * factor));
    world.scale.set(ns);
    world.position.set(
      cursor.x - (before.x - world.pivot.x) * ns,
      cursor.y - (before.y - world.pivot.y) * ns
    );
    clampCamera(); // don't let zoom-out reveal above the sky
  };

  app.canvas.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      e.preventDefault();
      zoomAt(e.offsetX, e.offsetY, wheelZoomFactor(e.deltaY, e.deltaMode));
    },
    { passive: false }
  );

  // ---- floating reward/cost popups (world-space) ----
  const feedbackIcons = {
    gold: await Assets.load<Texture>(`${BASE}assets/ui/topbar_money_icon.png`),
    brains: await Assets.load<Texture>(`${BASE}assets/ui/topbar_brain_icon.png`),
    xp: await Assets.load<Texture>(`${BASE}assets/ui/topbar_exp_icon.png`),
  };
  // One shared style rather than a fresh literal per popup: Pixi keys its rasterised
  // text cache on the style, so sharing one instance keeps every "+31g" hitting the
  // same cached texture. Never mutate it.
  const FLOAT_STYLE = new TextStyle({
    fontFamily: "system-ui, sans-serif", fontSize: 20, fontWeight: "700",
    fill: 0xffd24a, stroke: { color: 0x3a2400, width: 4 },
  });
  const FLOAT_ICON = 25; // px; re-applied on every reuse, since a texture swap resizes
  type Float = { view: Container; text: Text; icon: Sprite; ttl: number; delay: number };
  const floats: Float[] = [];
  // Retired popups are reused instead of destroyed. Insta-Harvest pops every plot's
  // OWN numbers in a single frame — up to three per plot, plus one per ripe tree — so
  // a full farm builds hundreds at once. Beyond the allocation churn, destroying a
  // Text drops its rasterised texture, which meant the next identical "+31g" had to be
  // measured and re-rendered from scratch. The pool is capped so one huge harvest
  // doesn't leave that many text textures resident afterwards.
  const FLOAT_POOL_MAX = 96;
  const floatPool: Float[] = [];
  const makeFloat = (): Float => {
    const text = new Text({ text: "", style: FLOAT_STYLE });
    text.anchor.set(0.5, 0.5);
    const icon = new Sprite();
    icon.anchor.set(0.5);
    const view = new Container();
    view.addChild(icon, text);
    return { view, text, icon, ttl: 0, delay: 0 };
  };
  const floatText = (x: number, y: number, msg: string, delay = 0) => {
    const currency = /[+-]\d+g\b/.test(msg) ? "gold"
      : /[+-]\d+b\b/.test(msg) ? "brains"
      : /[+-]\d+xp\b/.test(msg) ? "xp" : null;
    const readable = msg
      .replace(/([+-]\d+)g\b/g, "$1 gold")
      .replace(/([+-]\d+)b\b/g, "$1 brains")
      .replace(/([+-]\d+)xp\b/g, "$1 XP");
    const f = floatPool.pop() ?? makeFloat();
    f.text.text = readable;
    if (currency) {
      f.icon.texture = feedbackIcons[currency];
      f.icon.width = f.icon.height = FLOAT_ICON;
      f.icon.visible = true;
      const totalW = f.text.width + 31;
      f.icon.x = -totalW / 2 + 12;
      f.text.x = 15;
    } else {
      f.icon.visible = false;
      f.text.x = 0;
    }
    f.view.position.set(x, y);
    f.view.alpha = 1;
    f.view.visible = delay <= 0;
    f.ttl = 1.1;
    f.delay = delay;
    world.addChild(f.view);
    floats.push(f);
  };

  // Purchases made on the farm use the same delayed world-space XP reward as a
  // crop harvest. Instant purchases made inside a modal (currently pets) use a
  // visible HUD toast instead, since the modal obscures the world layer.
  const showPurchaseXp = (xp: number, at?: { x: number; y: number }) => {
    const feedback = purchaseXpFeedback(xp);
    if (!feedback) return;
    if (at) floatText(at.x, at.y, feedback.floating, 0.42);
    else hud.showToast(feedback.toast);
  };

  // The harvested crop itself pops free and flies upward, echoing the original
  // game's collection feedback. Zombie harvests already visibly produce the new
  // full-size unit, so this collection fly-up is reserved for vegetable crops.
  const harvestFx: {
    view: Sprite; age: number; x: number; y: number;
    dx: number; rise: number; spin: number; baseScale: number;
  }[] = [];
  const popHarvestIcon = (result: import("./Field").HarvestResult, x: number, y: number) => {
    if (result.zombieKey) return;
    const texture = assets.cropIcon[result.icon];
    if (!texture) return;
    const count = Math.random() < 0.5 ? 4 : 5;
    for (let i = 0; i < count; i++) {
      const view = new Sprite(texture);
      view.anchor.set(0.5);
      const maxSide = Math.max(texture.width, texture.height, 1);
      const baseScale = (34 + Math.random() * 6) / maxSide;
      view.scale.set(baseScale);
      const centered = i - (count - 1) / 2;
      const startX = x + centered * 5 + (Math.random() - 0.5) * 5;
      const startY = y + Math.abs(centered) * 2 + (Math.random() - 0.5) * 4;
      view.position.set(startX, startY);
      view.rotation = (Math.random() - 0.5) * 0.3;
      field.labelLayer.addChild(view);
      harvestFx.push({
        view, age: 0, x: startX, y: startY,
        dx: centered * 15 + (Math.random() - 0.5) * 10,
        rise: 105 + Math.random() * 25,
        spin: (Math.random() - 0.5) * 2.2,
        baseScale,
      });
    }
  };

  // Boss Tokens use the active boss's transparent face portrait. At 52px they are
  // effectively the same size as the farmer's 53x55 head art. They emerge from the
  // harvested plot with a small overshoot, then hover briefly over a soft gold glow.
  const bossTokenFx: { view: Container; glow: Graphics; age: number; x: number; y: number }[] = [];
  const popBossToken = (x: number, y: number, bossId: string, portrait: string) => {
    const url = `${BASE}assets/epic-bosses/${bossId}/${portrait}`;
    void Assets.load<Texture>(url).then((texture) => {
      const view = new Container();
      const glow = new Graphics()
        .circle(0, 0, 29)
        .fill({ color: 0xffdc55, alpha: 0.22 })
        .stroke({ color: 0xffef91, width: 2, alpha: 0.48 });
      const face = new Sprite(texture);
      face.anchor.set(0.5);
      face.width = 52;
      face.height = 52;
      view.addChild(glow, face);
      view.position.set(x, y + 10);
      view.scale.set(0.16);
      field.labelLayer.addChild(view);
      bossTokenFx.push({ view, glow, age: 0, x, y });
    }).catch(() => { /* a missing portrait should never interrupt harvesting */ });
  };

  // Quest event bus: plow/plant/harvest/buy post notifications that the QuestSystem
  // turns into quest progress. Created before the JobSystem so farm actions can post.
  const questBus = new QuestBus();
  let tutorial: TutorialController | null = null;

  /** The crop lure, assigned by the Epic Boss block far below once the pieces it needs
   *  (the quest rail, the save manager, the UI sync) exist — hence the forward
   *  declaration up here, where the job system that reaches it is built.
   *
   *  Assigned in BOTH modes; only ever CALLED offline. The mode test lives at the call
   *  site (onCropHarvested), because online the lure is the server's roll and a second
   *  one here would be a client minting itself free events. */
  let lureEpicBossOffline: ((cropKey: string, growMs: number) => void) | null = null;

  /** Roll a harvested crop for a Boss Token and, when it hits, award it HERE — in the
   *  same frame, out of the plot that produced it.
   *
   *  The roll used to be the server's online: the client harvested, the Worker rolled
   *  during replay, and the token only appeared when that batch settled — a window
   *  later, over a plot the player had already replanted, with no float text. The roll
   *  is now the client's in both modes and the server simply records what it reports
   *  (see `epicBoss.token` in net/protocol.ts). An edited client can therefore mint
   *  tokens; that is deliberate. A token buys one Epic Boss attempt, the drop is
   *  common, and the paid alternative is a single brain.
   *
   *  The running boss's FAVOURITE crop rolls a quarter better (epicBoss/favoriteCrops.ts).
   *  That is decided here, against the run actually in progress, so planting some other
   *  boss's favourite earns nothing extra. */
  const awardEpicBossToken = (
    crop: { key: string; growMs: number; value: number }, x: number, y: number
  ): boolean => {
    const run = state.epicBossRun;
    const def = epicBossById(run?.bossId);
    if (!run || !def || !new EpicBossManager(def).isActive(run)
      || !dropsEpicBossToken(crop.growMs, crop.value, Math.random, isFavoriteCrop(def.id, crop.key))) return false;
    state.setEpicBossRun({ ...run, tokenCount: (run.tokenCount ?? 0) + 1 });
    // Online, tell the server about it. Grants for THIS run fold into one command, so a
    // field-wide Insta-Harvest that turns up a dozen tokens still costs one command.
    if (state.onFarm) economy?.submitEpicBossToken(run.runId);
    popBossToken(x, y, def.id, def.portrait);
    // No toast: the token portrait rises out of the plot and the caller floats
    // "+1 Boss Token!" over it. Online used to need a toast because the token arrived
    // with nothing on screen to attach it to; an Insta-Harvest turning up several would
    // now stack that many identical toasts on top of each other.
    audio.play("xp");
    return true;
  };

  /** Everything a harvested vegetable crop owes the Epic Boss system: a token roll while
   *  an event is running, and — when none is — the far rarer chance that this crop's
   *  boss noticed it and turned up.
   *
   *  Only the token half is the client's online. A lure is worth the boss's whole brain
   *  price AND reopens its prize quest chain, so online the Worker rolls it while it
   *  replays the harvest it already grow-gates (server/src/v3/engine.ts). The event then
   *  arrives on the next settle and announces itself; nothing is drawn over the plot,
   *  because an event starting is a screen-level moment rather than a "+1" on some dirt
   *  the player has already replanted. */
  const onCropHarvested = (
    crop: { key: string; growMs: number; value: number }, x: number, y: number
  ): boolean => {
    if (!state.onFarm) lureEpicBossOffline?.(crop.key, crop.growMs);
    return awardEpicBossToken(crop, x, y);
  };

  // The farmer's job queue (till / plant / harvest / walk). He walks to each target,
  // hoes, then the action applies; queued plots stay highlighted green until done.
  // Harvesting a zombie crop grows an owned zombie at the plot's center tile.
  const jobs = new JobSystem(
    field, actor, walk, state, floatText, (name) => audio.play(name),
    (key, oc, or, context) => {
      const unit = zombies.spawnVerified(key, oc + 1, or + 1, offlineHarvestMutation(key, context));
      return unit ? { id: unit.id, subjectAliases: unitSubjectAliasesOf(unit) } : null;
    },
    questBus,
    (oc, or) => zombies.tryFertilize(oc, or),
    undefined, // onPlotPlowed: the tutorial no longer teaches plowing, so nothing needs the origin
    onCropHarvested,
    (currency, needed) => hud.showToast(
      currency === "gold" ? "Not enough coins." : `Not enough brains (need ${needed}).`
    ),
    popHarvestIcon,
    () => zombies.zombieHarvestRoom(),
    zombieHarvestFailsLocally
  );
  hud.ticketsFree = (ticket) => jobs.ticketsFree(ticket);

  // `raidActive` is declared up here (ahead of both the celebration queue and the raid
  // block far below) so every closure that reads it — the tutorial's isRaidActive(),
  // celebrateQuest() — sees an already-initialised binding; the raid launch handlers
  // assign it.
  let raidActive = false;

  // Quest-complete celebration, styled like the level-up popup. Quests can finish in
  // bursts (several at once on a raid return), so completions QUEUE and show one at a
  // time; the HUD calls onQuestCompleteClosed when each is dismissed to feed the next.
  const uiIcon = (name: string) => `${BASE}assets/ui/${name}`;
  const questRewards = (def: QuestDef): QuestReward[] => {
    const reward = questRewardInfo(def);
    const bonus = questBonusRewardInfo(def);
    const unlock = questUnlockInfo(def);
    return [
      ...(reward ? [{ icon: uiIcon(reward.icon), label: reward.label }] : []),
      // The completion popup lists every line the quest actually paid, so an
      // achievement that hands over a brain as well as XP shows both.
      ...(bonus ? [{ icon: uiIcon(bonus.icon), label: bonus.label }] : []),
      ...questItemRewardsInfo(def).map((item) => ({ icon: uiIcon(item.icon), label: item.label })),
      // ...and what it opened up (Omni-Farmer: the 90x90 farm in the Market).
      ...(unlock ? [{ icon: uiIcon(unlock.icon), label: `Unlocks ${unlock.label}` }] : []),
    ];
  };
  const questCompleteQueue: QuestCompleteView[] = [];
  let questCompleteShowing = false;
  const showNextQuestComplete = () => {
    const next = questCompleteQueue.shift();
    if (!next) { questCompleteShowing = false; return; }
    questCompleteShowing = true;
    hud.openQuestComplete(next);
  };
  hud.onQuestCompleteClosed = showNextQuestComplete;
  const celebrateQuest = (def: QuestDef) => {
    questCompleteQueue.push({
      icon: def.sprite,
      title: def.title,
      message: def.messageComplete,
      rewards: questRewards(def),
    });
    // A battle owns the screen (and online a raid quest completes the moment
    // /raid/finish answers, while the result panel is still up), so hold the
    // celebration until the player is back on the farm. Closing the raid result
    // flushes the queue.
    if (!questCompleteShowing && !raidActive) showNextQuestComplete();
  };
  const flushQuestCompletions = () => {
    if (!questCompleteShowing) showNextQuestComplete();
  };

  /**
   * Place a zombie earned outside the crop cycle (quest, voucher, rare raid drop).
   * A full active farm files it in Received instead of destroying it; claiming it
   * from there later costs a real Mausoleum slot.
   *
   * Returns the deployed unit, or null when the award went to Received.
   *
   * ONLINE the Received bucket is server-owned: the authoritative grant already
   * writes its own marker, and a locally minted one would be erased by the next
   * storage sync (and could not be claimed, since the server has never seen that
   * id). So the local marker is written only when this client owns storage.
   */
  const grantEarnedZombie = (key: string): OwnedZombie | null => {
    if (zombies.canAdd()) return zombies.grantReward(key, walk.tile.col, walk.tile.row);
    if (!onlineFarm) {
      // Earned is earned: the Almanac counts the species here rather than waiting for
      // the claim, so the collection never differentiates by which bucket holds a unit.
      const mutation = zombieDefs.get(key)?.mutation ?? 0;
      state.recordZombieDiscovered(key, mutation);
      state.receiveItem(encodeReceivedZombie({
        id: crypto.randomUUID(), key, mutation, invasions: 0,
      }));
    }
    return null;
  };

  /** Put a server-awarded zombie on the results panel, where the player actually
   *  looks. A prize that could not go straight onto the farm used to be announced
   *  only by a toast fired the instant before the panel covered it — for an Epic
   *  Boss milestone that meant the event's signature zombie arrived unannounced.
   *  Also counts the species for the Almanac when it went to Received: nothing
   *  claims it into the roster, so no other path would. */
  const rewardZombieDrop = (
    unit: { key: string; stored: boolean; received?: boolean; mutation?: number }
  ): LootDrop => {
    // A Received prize keeps the mask the server minted it with; falling back to the
    // species default covers a prize the caller described without one.
    if (unit.received) {
      state.recordZombieDiscovered(unit.key, unit.mutation ?? zombieDefs.get(unit.key)?.mutation ?? 0);
    }
    return {
      name: zombieDefs.get(unit.key)?.name ?? "Reward zombie",
      icon: zombiePortrait(unit.key),
      qty: 1,
      note: unit.received ? "Waiting in Received" : unit.stored ? "Sent to the Mausoleum" : undefined,
    };
  };

  // The data-driven quest engine (all 96 quests from quests.json). Rewards route to
  // GameState / the roster; the HUD rail and the completion popup come from `hud`.
  const omniAlmanacClass = omniAlmanacClassifier(assets.zombies);
  const quests = new QuestSystem(
    new Map(Object.entries(assets.quests)), state, questBus,
    {
      // Signed-in quest progress follows accepted server commands. Advancing from
      // local notifications would permanently complete quests for actions the
      // server later rejected or rolled back.
      authoritative: onlineFarm,
      // Online: the server grants the quest's currency reward (and any level-up brains)
      // authoritatively and idempotently; return true so QuestSystem skips the local add
      // (which the spend-only economy endpoint would reject anyway). Offline: `economy`
      // is null → return false → currency is granted locally as before.
      grantReward: (def) => {
        if (!economy) return false;
        economy.submitQuest(def.id);
        return true;
      },
      grantItem: (key) => {
        // A boost by display name lands in the boost inventory (Invasion Voucher, Golden
        // Dice, the Green Flower Ticket), mirroring the Worker's grantQuestItem.
        const boost = assets.boosts.find((b) => b.name === key);
        if (boost) state.addBoost(boost.key);
        else state.receiveItem(key);
      },
      grantZombie: (key) => { grantEarnedZombie(key); },
      completed: (def) => celebrateQuest(def),
      requestAuthoritativeCompletionCheck: () => {
        // Some effects post their quest notification just before enqueueing their
        // semantic command. The microtask lets that stack finish, then drains both
        // pending and in-flight command lanes without treating the preview as truth.
        queueMicrotask(() => { void economy?.settleBeforeDependency().catch(() => {}); });
      },
      render: (views) => hud.setQuests(views),
      // Omni-Farmer's live objectives (quest/questProgress.ts). The Worker reads the
      // same two numbers from its own object document and the saved Almanac.
      gauges: () => ({
        uniqueItemsPlaced: uniquePlacedItems(
          Array.from(field.placedKeys(), (key) => ({ key, placed: true }))
        ),
        almanacZombies: almanacZombieCount(state.zombieDiscovered, omniAlmanacClass),
      }),
    }
  );
  refreshQuestGauges = () => { quests.refreshGauges(); };

  // Daily / weekly quests. The SAME generator runs on both sides of the build split:
  // offline this object is the authority (it generates the board, counts bus events
  // and pays the XP), online the server owns all three and this only draws what the
  // latest projection said. `authoritative` is what picks between the two.
  const periodicQuests = new PeriodicQuestSystem(
    state,
    // Seeds the roll. Online that is the account; offline the active profile's save
    // key, which is the only thing that is stable for the life of a local farm.
    () => (onlineFarm ? api.getSession()?.accountId ?? "anon" : profiles.activeSaveKey()),
    questBus,
    {
      authoritative: onlineFarm,
      submitClaim: (scope, questId, xp) => economy?.submitPeriodicQuestClaim(scope, questId, xp) ?? false,
      submitAuthor: (scope, level) => economy?.submitPeriodicQuestAuthor(scope, level) ?? false,
      // Same shape as the catalog quests' completion check: let the posting stack
      // finish enqueueing its command, then drain the lane.
      requestConfirmation: () => {
        queueMicrotask(() => { void economy?.settleBeforeDependency().catch(() => {}); });
      },
      claimed: (text, xp) => hud.showToast(`${text} — +${xp} XP`),
      render: (views) => hud.setPeriodicQuests(views),
    }
  );
  hud.onPeriodicQuestClaim = (scope, questId) => periodicQuests.claim(scope, questId);
  // The panel's "Resets in …" is minute-resolution, and offline the day has to roll
  // over inside a long session rather than only at the next launch. One minute covers
  // both; nothing here is expensive enough to want a tighter or looser tick.
  setInterval(() => {
    periodicQuests.refresh();
    hud.setPeriodicQuests(periodicQuests.views());
  }, 60_000);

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
      zombies.roster().some((z) => z.key === giftKey) ||
      state.received.some((entry) => parseReceivedZombie(entry)?.key === giftKey)
    );
  const holdsGiftVoucher = (giftKey: string) =>
    !!giftKey &&
    assets.boosts.some(
      (b) => b.effect === "gift" && b.giftZombieKey === giftKey && state.boostCount(b.key) > 0
    );
  const giftLimitReached = (boostKey: string) => {
    const gk = boostCatalog.get(boostKey)?.giftZombieKey ?? "";
    return !!gk && (ownsGiftZombie(gk) || holdsGiftVoucher(gk));
  };
  hud.giftLimitReached = giftLimitReached;

  function onlineGameplayBlocked(): boolean {
    return onlineFarm && !!economy && !economy.available;
  }

  hud.onBuyBoost = (def, qty = 1) => {
    if (onlineGameplayBlocked()) return 0;
    if (tutorial && !tutorial.allowsBoostPurchase()) return 0;
    if (def.effect === "gift" && giftLimitReached(def.key)) return 0; // 1 per farm
    if (def.effect === "gift") qty = 1; // a voucher run makes no sense — 1 per farm
    // The run is trimmed to what the balance covers right now, so one that moved
    // underneath the confirm dialog (harvests landing, the farmer spending)
    // shortens rather than overdrafts. Returns how many packs were actually paid for.
    qty = Math.min(qty, MAX_BOOST_BUY_COUNT);
    if (state.onInventory) {
      // ONLINE: ONE command for the whole run — the server prices the boost (exact
      // catalog cost), debits currency and grants perPurchase × count atomically.
      // A pack per command would spend the Worker's per-minute command budget.
      const funds = def.brainsNeeded ? state.brains : state.gold;
      const count = def.cost > 0 ? Math.min(qty, Math.floor(funds / def.cost)) : qty;
      if (count < 1) return 0;
      const optimistic = def.brainsNeeded
        ? { count: def.perPurchase * count, brains: -def.cost * count }
        : { count: def.perPurchase * count, gold: -def.cost * count };
      state.onInventory({ type: "buy", key: def.key, qty: count }, optimistic);
      audio.play("buy");
      return count;
    }
    let bought = 0;
    for (let i = 0; i < qty; i++) {
      const paid = def.brainsNeeded ? state.spendBrains(def.cost) : state.spendGold(def.cost);
      if (!paid) break;
      state.addBoost(def.key, def.perPurchase); // a purchase grants `perPurchase` uses
      bought++;
    }
    if (bought > 0) audio.play("buy"); // once per run, not per pack
    return bought;
  };
  hud.onUseBoost = (def) => {
    if (onlineGameplayBlocked()) return;
    if (state.boostCount(def.key) <= 0) return;
    giftUnitId = null;
    powerGold = 0;
    powerXp = 0;
    if (!applyBoost(def)) return; // only consume if it did something
    // ONLINE: the server owns the count — decrement there (optimistic + reconcile).
    // A gift voucher redeems into a zombie, so it also carries the spawned unit's id:
    // the server consumes the voucher and files that unit in the roster atomically.
    if (state.onInventory) {
      const action = giftUnitId
        ? { type: "use" as const, key: def.key, unitId: giftUnitId }
        : powerUnitIds.length
          ? { type: "use" as const, key: def.key, localZombieHarvests: powerUnitIds }
        : growTarget
          ? { type: "use" as const, key: def.key, oc: growTarget.oc, or: growTarget.or }
          : { type: "use" as const, key: def.key };
      state.onInventory(def.effect === "harvest" && powerSkipZombies
        ? { ...action, skipZombies: true } : action, { count: -1, gold: powerGold, xp: powerXp });
    } else state.useBoost(def.key);
    giftUnitId = null;
    powerUnitIds = [];
    growTarget = null;
    powerGold = 0;
    powerXp = 0;
    powerSkipZombies = false;
  };
  hud.canUseBoost = (def) =>
    def.effect !== "plow" ||
    field.serialize().some((plot) => plot.state === "dirt" || plot.state === "hole");

  // The speed-grow (Insta-Grow) boost, exposed so the HUD can render the equippable
  // Grow tool (icon + live count) and the growing-crop info window can offer it.
  // Returns the boost def + a live count getter, or null if the catalog has no
  // grow boost.
  const GROW_BOOST_KEY = "insta_grow";
  const growBoostDef = () => boostCatalog.get(GROW_BOOST_KEY) ?? null;
  hud.getSpeedGrowBoost = () => {
    const def = growBoostDef();
    if (!def) return null;
    return { name: def.name, icon: `${BASE}assets/boosts/${def.icon}`, count: () => state.boostCount(def.key) };
  };

  /** The eligible Insta-Grow target beneath one world point. Resolve the 4x4 plot to
   * its origin so crossing several of its tiles during a drag still spends one use. */
  const instaGrowTargetAtWorld = (
    col: number, row: number, wx: number, wy: number,
  ): InstaGrowTarget | null => {
    const objectId = field.objectAtPoint(wx, wy);
    const selectedPot = objectId && field.objectDefOf(objectId)?.zombiePot
      ? zombies.potFor(objectId)
      : null;
    if (objectId && selectedPot?.busy && !selectedPot.ready)
      return { kind: "pot", instanceId: objectId };
    const origin = field.plotOriginAt(col, row);
    const crop = origin ? field.cropInfoAt(origin.oc, origin.or) : null;
    return origin && crop && !crop.ripe && !crop.noInstaGrow ? { kind: "crop", ...origin } : null;
  };

  // Ripen exactly one resolved crop or active Zombie Pot and spend one use. A stale
  // target is ignored, which makes backtracking and state changes during a stroke safe.
  // When the last use is spent the tool auto-unequips back to the select tool.
  const applyInstaGrowTarget = (target: InstaGrowTarget): boolean => {
    const def = growBoostDef();
    if (!def) return false;
    if (state.boostCount(def.key) <= 0) { hud.setMode("walk"); return false; }
    if (target.kind === "pot" && zombies.finishCombineNow(target.instanceId)) {
      if (state.onInventory) state.onInventory({ type: "use", key: def.key, target: "zombie_pot" }, { count: -1 });
      else state.useBoost(def.key);
      audio.play("instaGrow");
      const p = field.objectWorkPoint(target.instanceId);
      if (p) floatText(p.x, p.y - 48, "Ready!");
      saveManager.save();
      if (state.boostCount(def.key) <= 0) hud.setMode("walk");
      return true;
    }
    if (target.kind !== "crop") return false;
    const grown = field.growCropAt(target.oc, target.or);
    if (!grown) return false; // no longer growing -> keep tool equipped
    if (state.onInventory) state.onInventory({ type: "use", key: def.key, oc: grown.oc, or: grown.or }, { count: -1 });
    else state.useBoost(def.key);
    audio.play("instaGrow");
    const c = field.plotCenterOf(grown.oc, grown.or);
    floatText(c.x, c.y, "Grew!");
    if (state.boostCount(def.key) <= 0) hud.setMode("walk"); // used up -> unequip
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
    const c = tileCenter(walk.tile.col, walk.tile.row); // float near the farmer
    if (def.effect === "grow") {
      const grown = field.growSomeCrops(def.amount || 1); // single-use: grows one crop
      growTarget = grown[0] ?? null;
      if (grown.length) { audio.play("instaGrow"); floatText(c.x, c.y, `Grew ${grown.length}!`); }
      return grown.length > 0;
    }
    if (def.effect === "harvest") {
      let harvested = 0;
      powerSkipZombies = !getInstaHarvestZombies();
      // Insta-Harvest is one atomic action: snapshot every zombie's neighbours so
      // harvesting a ripe adjacent vegetable earlier in this loop cannot erase it.
      const mutationContexts = new Map(field.ripePlots().filter((plot) => plot.isZombie)
        .map((plot) => [`${plot.oc}:${plot.or}`, field.zombieMutationContextAt(plot.oc, plot.or)]));
      for (const pl of field.ripePlots()) {
        if (pl.isZombie && (powerSkipZombies || !zombies.canHarvestZombie())) continue;
        const r = field.harvestAt(pl.oc, pl.or);
        if (!r) continue;
        // Life Force: a zombie above the farm's level can fail to grow (offline roll; the
        // server rolls it online). The crop is spent and pays its XP, but nothing spawns.
        const failed = !!r.zombieKey && zombieHarvestFailsLocally(r.zombieKey);
        state.recordHarvest(r.key, !!r.zombieKey && !failed);
        const cropCenter = field.plotCenterOf(pl.oc, pl.or);
        if (!failed) popHarvestIcon(r, cropCenter.x, cropCenter.y);
        // Every plot pays exactly what harvesting it by hand would (see JobSystem):
        // farmer-adjusted gold for a vegetable, XP for both kinds.
        const gold = r.zombieKey ? 0 : state.farmerHarvestGold(r.sell, r.fertilized);
        const xp = harvestXp(r.xp, field.hasPlowFree());
        let harvestAliases: readonly string[] = [];
        if (state.onFarm) {
          if (r.zombieKey) {
            const context = mutationContexts.get(`${pl.oc}:${pl.or}`) ?? r.mutationContext!;
            const unit = zombies.spawnVerified(r.zombieKey, pl.oc + 1, pl.or + 1,
              offlineHarvestMutation(r.zombieKey, context));
            if (!unit) continue;
            harvestAliases = unitSubjectAliasesOf(unit);
            powerUnitIds.push({ id: unit.id, oc: pl.oc, or: pl.or });
          }
          // The server receives one semantic power command from onUseBoost below;
          // individual optimistic harvests must not become commands. Their totals
          // ride along as that command's optimistic delta so the counters move now.
        } else {
          if (gold) state.addGold(gold);
          state.addXp(xp);
          if (r.zombieKey && !failed) {
            const context = mutationContexts.get(`${pl.oc}:${pl.or}`) ?? r.mutationContext!;
            // spawnVerified, not spawn: the army may be full with the Mausoleum still
            // open (canHarvestZombie above passes on either), and plain spawn would
            // return null there — silently deleting a zombie whose crop is now spent.
            harvestAliases = unitSubjectAliasesOf(
              zombies.spawnVerified(r.zombieKey, pl.oc + 1, pl.or + 1,
                offlineHarvestMutation(r.zombieKey, context))
            );
          }
        }
        powerGold += gold;
        powerXp += xp;
        if (!failed) {
          questBus.post(
            r.isZombie ? QuestEvent.ZombieHarvested : QuestEvent.CropHarvested,
            r.name, 1, harvestAliases
          );
        }
        // Same hook the farmer's own harvests use, so an Insta-Harvest can lure a boss
        // too. The first plot to hit takes it: every later roll in this sweep sees an
        // event already running and stops.
        const bossToken = !r.isZombie && onCropHarvested(
          { key: r.key, growMs: r.growMs, value: r.sell }, cropCenter.x, cropCenter.y
        );
        // Each plot pops its OWN reward numbers, in this one frame, so the farm
        // reads as having been harvested all at once (as the original game did).
        if (r.zombieKey) {
          floatText(cropCenter.x, cropCenter.y, `+${xp}xp`);
          if (failed) floatText(cropCenter.x, cropCenter.y, "It didn't make it!", 0.42);
        } else {
          floatText(cropCenter.x, cropCenter.y, `+${gold}g${r.fertilized ? " ×2" : ""}`);
          if (xp) floatText(cropCenter.x, cropCenter.y, `+${xp}xp`, 0.42);
          if (bossToken) floatText(cropCenter.x, cropCenter.y, "+1 Boss Token!", xp ? 0.84 : 0.42);
        }
        harvested++;
      }
      // Trees are part of the same immediate, farm-wide activation. Online, the
      // single power command below awards them authoritatively; locally we mirror
      // the normal tree harvest's gold, quest event, and regrow timer.
      for (const id of field.ripeTreeIds()) {
        const treeDef = field.objectDefOf(id);
        const treeAt = field.objectWorkPoint(id);
        const baseGold = field.harvestObject(id);
        if (!treeDef || baseGold === null) continue;
        state.recordTreeHarvest();
        const gold = state.farmerHarvestGold(baseGold);
        if (!state.onFarm) state.addGold(gold);
        powerGold += gold;
        questBus.post(QuestEvent.CropHarvested, treeDef.name);
        if (treeAt) floatText(treeAt.x, treeAt.y, `+${gold}g`);
        harvested++;
      }
      if (harvested) floatText(c.x, c.y, `Harvested ${harvested}!`);
      return harvested > 0;
    }
    if (def.effect === "plow") {
      const plowed = field.replowSpent();
      const xp = plowXp(field.hasPlowFree());
      // The boost replaces only the gold cost: its XP matches the same plots being
      // plowed manually. Online the server credits it authoritatively; the total
      // rides along as the power command's optimistic delta (see onUseBoost).
      if (plowed.length && !state.onInventory) state.addXp(xp * plowed.length);
      powerXp += xp * plowed.length;
      for (const pl of plowed) {
        state.recordPlowed();
        questBus.post(QuestEvent.SoilPlowed, "Plow");
        questBus.post(QuestEvent.NewSoilPlowed, "Plow");
        // Same as harvest: every plot shows its own reward in this one frame.
        const at = field.plotCenterOf(pl.oc, pl.or);
        floatText(at.x, at.y, "Plowed!");
        if (xp) floatText(at.x, at.y, `+${xp}xp`, 0.42);
      }
      if (plowed.length) floatText(c.x, c.y, `Plowed ${plowed.length}!`);
      return plowed.length > 0;
    }
    if (def.effect === "gift") {
      if (!def.giftZombieKey) return false;
      // 1 per farm: don't spawn a duplicate of a gift zombie you already own.
      if (ownsGiftZombie(def.giftZombieKey)) { floatText(c.x, c.y, `Already have ${def.name}!`); return false; }
      if (!zombieDefs.has(def.giftZombieKey)) return false;
      // ONLINE, the voucher `use` grants this unit server-side, so spawn it verified
      // (no onGrant) and hand its id to onUseBoost to send. A full active farm files
      // the award in Received instead — the server does exactly the same, and reports
      // no created id for it, so `giftUnitId` must stay null on that path.
      // The server re-checks the catalog key, voucher count, and 1-per-farm rule.
      const unit = grantEarnedZombie(def.giftZombieKey);
      giftUnitId = unit?.id ?? null;
      floatText(c.x, c.y, unit ? `Got ${def.name}!` : `${def.name} sent to Received!`);
      return true;
    }
    // concentration / dice are spent on the Invade screens, not on the farm.
    floatText(c.x, c.y, "Used during invasions");
    return false;
  };

  // Restore a prior farm (currencies, XP, plots, crops-with-offline-growth, farmer
  // position) if one exists, then start autosaving. Load before the loop so the
  // restored farm shows on the first frame.
  const saveManager = new SaveManager(
    state, field, walk, zombies, quests, catalog, placeCatalog,
    (sprite) => ensureObjectTexture(assets, sprite),
    playMode,
    jobs,
  );
  saveManager.periodicQuests = periodicQuests;
  saveManager.onStorageError = (message) => hud.showToast(message);
  // Same treatment for the audio settings: a device that won't keep them is the one
  // thing that makes a volume change look like it worked and silently undoes it.
  audio.onStorageError = (message) => hud.showToast(message);
  // ...and for the display/controls preferences, which are the ones a player is most
  // likely to change and least likely to notice reverting until the next launch.
  setPrefStorageErrorHandler((message) => hud.showToast(message));
  // The online layer's live state, for the diagnostics report. A paused farm and a
  // healthy one look identical in a paste without this — which is exactly what made the
  // two "Gameplay paused — reconnect to continue" reports so expensive: the account data
  // said the lease was live and being renewed, and nothing on the client's side of the
  // story was recoverable at all. `recovery` answers the one question that matters, which
  // is whether anything is still trying.
  hud.getDiagnosticExtras = (): Record<string, string> => {
    if (!economy) return {};
    // `writer` is the availability chain in the order it fails: the browser lock this
    // document holds, then the server credential it was issued, then whether that
    // credential still agrees with the client key on disk. A drift there refuses every
    // command batch forever while every other signal looks healthy.
    const identity = api.writerIdentityState();
    return {
      gameplay: economy.available ? "available" : `unavailable (${economy.unavailableReason})`,
      recovery: economy.recoveryState,
      writer: [
        api.hasLocalWriterLock() ? "lock held" : "NO LOCK (another tab?)",
        api.hasWriterCredential() ? "credential held" : "no credential",
        identity ? `identity ${identity}` : "identity unknown",
      ].join(", "),
    };
  };
  // Online, the badge also reads the farmer's queue (see refreshPlayStatus below): a
  // field the farmer is still walking has not reached the server, and "SYNCED" while
  // it was mid-pass is what let "I made sure it was synced" go wrong.
  let refreshPlayStatus: (() => void) | null = null;
  jobs.onQueueChanged = () => {
    saveManager.checkpointJobs();
    refreshPlayStatus?.();
  };

  // Pixi's ticker is requestAnimationFrame-driven and may stop completely when
  // the tab/window is backgrounded. Keep a separate monotonic clock for just the
  // queued farm-job pipeline. If frames are merely throttled, each sparse frame
  // advances the missing time; if they stop, the first focus/visible event does.
  // Nothing else (notably raids) receives this elapsed time.
  let lastJobAdvanceAt = Date.now();
  const advanceFarmJobsToNow = (forceSilent = false) => {
    const now = Date.now();
    const elapsed = (now - lastJobAdvanceAt) / 1000;
    // A throttled/hidden tab can complete several queued jobs in one catch-up.
    // Do that work silently so their independent one-shots do not all burst at once.
    jobs.advanceElapsed(elapsed, forceSilent || elapsed > 0.25);
    lastJobAdvanceAt = now;
  };

  // Battles suspend the farm queue and JobSystem replays the suspended span on the way
  // out (see JobSystem.setPaused), so the two clocks have to be handed off cleanly.
  // Re-baseline this one at each edge: while paused it accumulates a gap it will never
  // apply, and a tab frozen through the whole invasion would otherwise hand that same
  // span back a second time on the first frame after the result panel closes.
  const pauseFarmJobs = () => { advanceFarmJobsToNow(); jobs.setPaused(true); };
  const resumeFarmJobs = () => { advanceFarmJobsToNow(); jobs.setPaused(false); lastJobAdvanceAt = Date.now(); };

  // Visit mode: if a friend farm was requested (via enterVisit → reload), hydrate
  // THEIR read-only save into these fresh singletons and — crucially — never call
  // enableAutosave(). The player's own save is never loaded in this mode, so a
  // visit cannot read, write, or corrupt it. On any fetch failure we clear the
  // target and fall through to a normal load, so the player always lands on their
  // own farm.
  // A visit target stashed before the closedown began would otherwise send this load
  // into a friend's read-only farm instead of the export handoff — the player would
  // have to work out that "leave farm" is the way to reach their own export. Visiting
  // is meaningless during a closedown, so drop the target and go collect their farm.
  if (exportOnlyFarm) clearVisitTarget();
  const visitTarget = onlineFarm && !exportOnlyFarm ? getVisitTarget() : null;
  let visiting = false;
  let visitError = "";
  let restored = false;
  if (visitTarget) {
    try {
      const { save } = await api.getFriendSave(visitTarget.id);
      // Defense in depth: a friend's farm is server-validated on write, but the
      // visitor re-checks the dimensions before hydrating so a malformed/extreme
      // save can never drive an oversized field allocation here. (See SECURITY.md
      // finding #9 — malicious saves attacking visitors.)
      const w = save?.farm?.w, h = save?.farm?.h;
      const MAX_VISIT_DIM = 128;
      const okDim = (n: unknown) =>
        typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_VISIT_DIM;
      if (!okDim(w) || !okDim(h)) throw new api.ApiError(422, "bad_farm");
      displayedFarmBackground = isFarmBackground(save.farm.background)
        ? save.farm.background
        : DEFAULT_FARM_BACKGROUND;
      await saveManager.hydrateReadOnly(save);
      state.seedFarmerCatalog(assets.farmer);
      applyFarmerAppearance();
      visiting = true;
      console.log(`[visit] viewing ${visitTarget.name}'s farm (read-only)`);
    } catch (e) {
      clearVisitTarget();
      visitError = e instanceof api.ApiError ? e.code : "error";
      console.warn("[visit] could not open friend's farm:", visitError);
    }
  }
  if (!visiting) {
    let loadResult = await saveManager.load();
    if (loadResult.kind === "online-unavailable") {
      await showOnlineUnavailable(
        async () => {
          loadResult = await saveManager.load();
          return loadResult.kind !== "online-unavailable";
        },
        () => {
          setPreferredPlayMode("local");
          location.reload();
        },
      );
    }
    if (loadResult.kind === "local-unavailable") {
      await showLocalUnavailable(
        async () => {
          loadResult = await saveManager.load();
          return loadResult.kind !== "local-unavailable";
        },
        () => {
          saveManager.suspend();
          saveManager.clear();
          location.reload();
        },
      );
    }
    restored = loadResult.kind === "local-existing" ||
      loadResult.kind === "online-cached" ||
      (loadResult.kind === "online-authoritative" && loadResult.restored);
    if (loadResult.kind === "online-cached") hud.setPlayStatus("online", "cached");
    else if (loadResult.kind === "online-authoritative") hud.setPlayStatus("online", "synced");
    // The foliage was initially built before the signed-in presentation arrived.
    // Reapply its saved density to both the live scene and device preference.
    const restoredBackground = saveManager.loadedFarmBackground;
    if (isFarmBackground(restoredBackground)) {
      displayedFarmBackground = restoredBackground;
      setFarmBackground(restoredBackground);
      buildFoliage();
    }
    state.seedFarmerCatalog(assets.farmer);
    applyFarmerAppearance();
    if (!restored) quests.restore(); // fresh farm: activate the opening quests
    // Same for the daily/weekly board. A restored save installs its own through
    // SaveManager; a fresh farm has none, and without this the panel would stay empty
    // until the next event happened to roll it over.
    if (!restored) periodicQuests.restore();
    // Closedown handoff. The farm is now hydrated from the server — which is the only
    // way to serialise an Online Farm, since one keeps no full blob on the device — so
    // this is the earliest point the export can be produced, and the latest point that
    // is still before autosave, the economy client, and the game loop start. The screen
    // never resolves: every button downloads or reloads.
    if (exportOnlyFarm) {
      boot?.close();
      await showExportOnly({
        notice: service.notice,
        // `/bootstrap` failed and the load fell back to this device's cached snapshot.
        // Exporting that is still better than nothing, but it may be missing recent
        // progress, and a player must not find that out afterwards.
        cachedFrom: loadResult.kind === "online-cached" ? loadResult.savedAt : null,
        retryAuthoritative: async () => {
          const retry = await saveManager.load();
          return retry.kind === "online-authoritative";
        },
        exportRaw: async () => {
          saveManager.flushCritical();
          return saveManager.exportOnline();
        },
        // Byte-for-byte the file Settings' Export writes, and the only thing Local
        // Farm's Import accepts — one export format, one import path.
        download: (raw) => downloadSaveFile(raw, "online"),
        openLocal: () => {
          setPreferredPlayMode("local");
          location.reload();
        },
      });
    }
    // A local farm's Endless unlocks (shed, Mausoleum, Legend veterancy) come from its own
    // save; online the bootstrap sets them. Before the cap repairs below, which read them.
    if (!onlineFarm) setAccountEndlessBestTier(state.endlessLocal?.bestTier ?? 0);
    // Repair a cap the save disagrees with. A local save carries the number rather
    // than deriving it, so any farm drifted by the old accumulate-as-you-go handling
    // — most visibly a Zombie Monolith standing on the farm whose +4 was never
    // counted — comes back wrong and stays wrong. Deriving it here settles it once,
    // and every placement path keeps it settled from then on.
    refreshArmyCap();
    // Same repair for the shed. Its capacity used to be carried in the save and only
    // ever raised, so any farm whose file understates it — an imported Online Farm
    // export above all, since the bootstrap projection had no capacity to project —
    // came back showing eight slots with a McDonnell's Barn standing on it.
    refreshShedCap();
    saveManager.enableAutosave();
    // Backfill newly-added presentation fields (such as woodland density) even
    // when an existing player does not immediately change another farm value.
    saveManager.save();
    console.log(
      loadResult.kind === "online-cached"
        ? `[save] showing cached Online Farm from ${new Date(loadResult.savedAt).toISOString()}`
        : restored ? "[save] restored existing farm" : "[save] fresh farm"
    );
  }
  // Server-authoritative currency (online, own-farm only). Wire the money hook so
  // every gold/brains/xp change mirrors to the server ledger, then start() adopts
  // the authoritative balance (server wins over the just-loaded blob). Offline or
  // while visiting, `economy` stays null and currency is purely local as before.

  /** Put a gameplay pause into the diagnostics buffer Settings can copy.
   *
   *  A paused farm is the one failure a player cannot work around, and the branch that
   *  caused it lived only in a toast and a console line — both gone by the time they
   *  write the report, which is usually after a reload. The composite reason
   *  (`state_conflict/q3/nocred`) is the whole diagnosis, so it belongs somewhere
   *  durable.
   *
   *  Deduped on that composite: several paths pause in quick succession, and the tap
   *  handler asks on EVERY tap while paused. Without this the 50-entry buffer would be
   *  50 copies of one pause, pushing out the error that explains it. */
  let lastRecordedPause = "";
  const recordPause = (reason: string): void => {
    const detail = `${reason} | ${economy?.unavailableReason ?? ""}`;
    if (detail === lastRecordedPause) return;
    lastRecordedPause = detail;
    recordDiagnostic({
      at: Date.now(), kind: "error", where: "gameplay-paused",
      message: `gameplay paused: ${detail}`,
    });
  };

  hud.onEquipFarmerHead = (head) => {
    if (economy && !economy.submitFarmerEquip(head.id)) return;
    state.equipFarmerHead(head.id);
  };
  hud.onEquipFarmerBody = (body) => { state.equipFarmerBody(body.id); };
  hud.onEquipFarmerBonusHead = (headId) => {
    if (economy && !economy.submitFarmerBonus(headId)) return;
    state.equipFarmerBonusHead(headId);
  };
  hud.onBuyFarmerHead = (head) => {
    const cost = head.cost ?? 0;
    if (!cost) {
      state.unlockFarmerHead(head.id, head.bodyId);
      state.equipFarmerHead(head.id);
      return true;
    }
    const currency = head.brains ? "brains" : "gold";
    if ((currency === "brains" ? state.brains : state.gold) < cost) return false;
    // Buying a head pays out XP scaled off its price, exactly as buying a Market
    // object or a pet does. Online the server recomputes it from the same catalog
    // row; the optimistic amount here only decides what the bar shows meanwhile.
    const xp = farmerHeadXp(head);
    if (economy) {
      if (!economy.submitFarmerBuy(head.id, currency, cost, xp)) return false;
    } else {
      const paid = currency === "brains"
        ? state.spendBrains(cost, "purchase")
        : state.spendGold(cost, "purchase");
      if (!paid) return false;
      if (xp > 0) state.addXp(xp, "purchase");
    }
    state.unlockFarmerHead(head.id, head.bodyId);
    state.equipFarmerHead(head.id);
    economy?.submitFarmerEquip(head.id);
    // Bought from inside the Market modal, so the world-space float would be
    // hidden behind it — the toast is the visible half (see showPurchaseXp).
    showPurchaseXp(xp);
    return true;
  };
  hud.onEquipPet = (pet) => {
    const key = pet?.key ?? null;
    if (visiting) return;
    if (economy && !economy.submitPetEquip(key)) return;
    state.equipPet(key);
  };
  hud.onSetPenPets = (slots) => {
    if (economy && !economy.submitPenPets(slots)) return;
    state.setPenPets(slots);
  };
  hud.onBuyPet = (pet) => {
    if (visiting || state.level < pet.level || !pet.brains || state.brains < pet.cost) return false;
    if (economy) {
      if (!economy.submitPetBuy(pet.key, pet.cost, pet.xp)) return false;
    } else if (!state.spendBrains(pet.cost, "purchase")) {
      return false;
    } else if (pet.xp > 0) {
      state.addXp(pet.xp, "purchase");
    }
    state.unlockPet(pet.key);
    showPurchaseXp(pet.xp);
    return true;
  };
  const storedObjectIds = new Map<string, string[]>();
  const objectPurchases = new Map<string, { cost: number; currency: "gold" | "brains" }>();
  /** The instance ids of every stored copy of `key`, in shed order — what both the
   *  retrieve and sell paths act on. Online those identities are the server's and
   *  come from the object reconcile below; offline the save carries counts only, so
   *  they are minted on first use (otherwise a reloaded local shed holds items that
   *  can't be placed or sold). */
  const storedInstanceIds = (key: string): readonly string[] => {
    if (!economy) ensureLocalStoredIds(state, storedObjectIds, key, () => `stored-${crypto.randomUUID()}`);
    return storedObjectIds.get(key) ?? [];
  };
  /** One stored copy of `key` — the single-item retrieve and sell paths. */
  const storedInstanceId = (key: string): string | undefined => storedInstanceIds(key)[0];

  // Online Farm economy wiring: src/game/onlineEconomy.ts. The getters below hand it
  // main()'s live variables; see that module's Deps interface for what it touches.
  createOnlineEconomy({
    get assets() { return assets; },
    get catalog() { return catalog; },
    get clampCamera() { return clampCamera; },
    get economy() { return economy; }, set economy(v) { economy = v; },
    get field() { return field; },
    get floatText() { return floatText; },
    get hud() { return hud; },
    get jobs() { return jobs; },
    get objectPurchases() { return objectPurchases; },
    get onlineFarm() { return onlineFarm; },
    get periodicQuests() { return periodicQuests; },
    get placeCatalog() { return placeCatalog; },
    get quests() { return quests; },
    get recordPause() { return recordPause; },
    get refreshArmyCap() { return refreshArmyCap; },
    get refreshLifeForce() { return refreshLifeForce; },
    get refreshPlayStatus() { return refreshPlayStatus; }, set refreshPlayStatus(v) { refreshPlayStatus = v; },
    get saveManager() { return saveManager; },
    get serverArmyBase() { return serverArmyBase; }, set serverArmyBase(v) { serverArmyBase = v; },
    get state() { return state; },
    get storedObjectIds() { return storedObjectIds; },
    get syncWorldToFarm() { return syncWorldToFarm; },
    get tutorial() { return tutorial; },
    get visiting() { return visiting; },
    get walk() { return walk; },
    get zombieDefs() { return zombieDefs; },
    get zombies() { return zombies; },
  });
  // A restored (or visited) farm may be a larger (upgraded) size than the 30x30
  // default the world was first built for: re-fit backdrop/foliage/bounds + re-clamp.
  syncWorldToFarm();
  clampCamera();

  // A brand-new farm starts EMPTY: the guided tutorial's whole first step is to
  // grow the player's very first zombie, so we no longer inject a starter unit.
  // (Restored farms rebuild their own roster; a visited farm shows the friend's.)
  if (!visiting && !restored) {
    state.setZombieCount(0); // no starter; sync the HUD count off the default 1
    // The Worker gives a new ONLINE account its four starting plots and two Insta-Grows
    // (v3/engine.newAccountGameplayState); an offline farm seeds the same ones here, so both
    // start identically. Skipped online, where the server's projection is the truth.
    if (!onlineFarm) {
      field.restore(
        TUTORIAL_PLOTS.map((p) => ({ oc: p.oc, or: p.or, state: "plowed" as const })),
        () => undefined
      );
      state.addBoost(TUTORIAL_GROW_BOOST, TUTORIAL_GROW_USES);
      saveManager.save();
    }
  }

  // Visit mode UI: hide the farm-editing chrome, show a "Visiting X — Exit" banner.
  // Autosave was never enabled above, so nothing here can persist.
  if (visiting && visitTarget) {
    hud.setMode("walk"); // no tool is ever active while visiting
    hud.setVisiting(true, visitTarget.name, () => exitVisit());
  } else if (visitError) {
    hud.showToast(
      visitError === "not_friends" ? "You're no longer friends with that player."
        : visitError === "no_save" ? "That player hasn't started a farm yet."
        : "Couldn't open that farm right now."
    );
  }

  app.stage.eventMode = "static";
  app.stage.hitArea = app.screen;

  let dragging = false;
  let moved = false;
  let lastPlot = "";
  let hoveredCrop: { col: number; row: number; wx: number; wy: number; x: number; y: number } | null = null;
  let cropHoverRefresh = 0;
  let temporaryPanGesture = false;
  let pressPointerType = "mouse";
  let pressPointerId = -1;
  let pressMaxDistance = 0;
  let touchSelectStartTile: { col: number; row: number } | null = null;
  let touchToolStartTile: { col: number; row: number } | null = null;
  let touchOutsideFarmPan = false;
  let zombieLongPressTimer: ReturnType<typeof setTimeout> | null = null;
  let zombieLongPressActivated = false;
  let harvestStrokeCandidate: HarvestTarget | null = null;
  let harvestStrokeActive = false;
  let instaGrowStrokeActive = false;
  let plowStrokeAnchor: { oc: number; or: number } | null = null;
  // Deselect-by-drag: pressing ON a queued action arms this stroke, and dragging
  // then un-queues every queued job it crosses (see cancelTargetAtGlobal below).
  let cancelStrokeCandidate: CancelTarget | null = null;
  let cancelStrokeActive = false;

  // ---- multi-touch pinch-to-zoom (mobile) ----
  // Handled with native touch events (not Pixi pointers): e.touches reliably
  // lists every finger with coordinates, which is exactly what a pinch needs.
  // While two fingers are down, `touchPinch` is set — the Pixi pan/tap path
  // early-returns on it — and the finger-spread ratio drives zoom (toward the
  // midpoint) while the midpoint's travel pans, i.e. one pinch-and-drag gesture.
  // Attached unconditionally: the handlers no-op unless exactly two fingers are
  // down, so a mouse device pays nothing and any touch-capable device works
  // without depending on feature detection.
  let touchPinch = false;

  // Gesture state and drag-paint strokes: src/game/touchStrokes.ts. The getters below hand it
  // main()'s live variables; see that module's Deps interface for what it touches.
  const {
    last, pressStart, harvestStrokeLast, touchGestureTiles, plantStrokeLast, plowStrokeTargets,
    cancelStrokeLast, cancelZombieLongPress, clearTouchToolStroke, clearInstaGrowStroke,
    clearHarvestStroke, clearPlowStroke, clearCancelStroke, recordTouchPlantTile,
    commitTouchToolStroke, cancelPointerGesture, toWorld, tileAt, tileAtGlobal,
    collectInstaGrowStrokeSegment, beginInstaGrowStroke, commitTouchInstaGrowStroke, tileKey,
    harvestTargetAt, enqueueHarvestTarget, collectHarvestStrokeSegment, beginHarvestStroke,
    commitTouchHarvestStroke, cancelTargetAtGlobal, collectCancelStrokeSegment,
    beginCancelStroke, commitTouchCancelStroke, enqueueTool, collectPlowStrokeSegment,
    beginPlowStroke, commitTouchPlowStroke,
  } = createTouchStrokes({
    get GROW_BOOST_KEY() { return GROW_BOOST_KEY; },
    get app() { return app; },
    get applyInstaGrowTarget() { return applyInstaGrowTarget; },
    get cancelStrokeActive() { return cancelStrokeActive; }, set cancelStrokeActive(v) { cancelStrokeActive = v; },
    get cancelStrokeCandidate() { return cancelStrokeCandidate; }, set cancelStrokeCandidate(v) { cancelStrokeCandidate = v; },
    get clampCamera() { return clampCamera; },
    get dragging() { return dragging; }, set dragging(v) { dragging = v; },
    get field() { return field; },
    get harvestStrokeActive() { return harvestStrokeActive; }, set harvestStrokeActive(v) { harvestStrokeActive = v; },
    get harvestStrokeCandidate() { return harvestStrokeCandidate; }, set harvestStrokeCandidate(v) { harvestStrokeCandidate = v; },
    get hud() { return hud; },
    get instaGrowStrokeActive() { return instaGrowStrokeActive; }, set instaGrowStrokeActive(v) { instaGrowStrokeActive = v; },
    get instaGrowTargetAtWorld() { return instaGrowTargetAtWorld; },
    get jobs() { return jobs; },
    get lastPlot() { return lastPlot; }, set lastPlot(v) { lastPlot = v; },
    get moved() { return moved; }, set moved(v) { moved = v; },
    get plowStrokeAnchor() { return plowStrokeAnchor; }, set plowStrokeAnchor(v) { plowStrokeAnchor = v; },
    get pressPointerId() { return pressPointerId; }, set pressPointerId(v) { pressPointerId = v; },
    get pressPointerType() { return pressPointerType; },
    get raidActive() { return raidActive; },
    get state() { return state; },
    get temporaryPanGesture() { return temporaryPanGesture; }, set temporaryPanGesture(v) { temporaryPanGesture = v; },
    get touchOutsideFarmPan() { return touchOutsideFarmPan; }, set touchOutsideFarmPan(v) { touchOutsideFarmPan = v; },
    get touchPinch() { return touchPinch; }, set touchPinch(v) { touchPinch = v; },
    get touchToolStartTile() { return touchToolStartTile; }, set touchToolStartTile(v) { touchToolStartTile = v; },
    get tutorial() { return tutorial; },
    get world() { return world; },
    get zombieLongPressActivated() { return zombieLongPressActivated; }, set zombieLongPressActivated(v) { zombieLongPressActivated = v; },
    get zombieLongPressTimer() { return zombieLongPressTimer; }, set zombieLongPressTimer(v) { zombieLongPressTimer = v; },
    get zoomAt() { return zoomAt; },
  });

  // ---- object buy / place / move ----
  // The Market offers only the NEXT shed above the current tier; report the placed
  // shed's capacity (0 = none) so it can filter to that single card.
  hud.getShedSlots = () => {
    const id = field.shedId();
    return id ? field.objectDefOf(id)?.storageSlots ?? 0 : 0;
  };
  // The shed's look, which an upgrade otherwise takes away for good. Every tier at
  // or below the placed one is offered: the Market only ever sells the NEXT shed up,
  // so that set is exactly the sheds this farm has owned (see objectSkins).
  hud.getShedAppearance = () => {
    if (visiting) return null; // a visitor is looking at someone else's shed
    const id = field.shedId();
    const def = id ? field.objectDefOf(id) : null;
    if (!id || !def) return null;
    const options = objectSkinOptions(def, placeCatalog.values());
    if (!options.length) return null;
    return {
      options: options.map((o) => ({
        key: o.key, name: o.name, portrait: `${BASE}assets/objects/${o.sprite}`,
        tint: objectTint(o.color), slots: o.storageSlots ?? 0,
      })),
      current: field.objectSkinOf(id)?.key ?? def.key,
      realName: def.name,
      slots: def.storageSlots ?? 0,
    };
  };
  hud.onPickShedAppearance = async (key) => {
    const id = field.shedId();
    const def = id ? field.objectDefOf(id) : null;
    if (!id || !def) return;
    const skin = resolveObjectSkin(def, key, placeCatalog.values());
    // The chosen art is almost never the one already in the atlas — objects load
    // lazily, and the whole point of this list is the tiers that are no longer on
    // the farm. Load before applying or the shed draws empty.
    if (skin) await ensureObjectTextures(assets, skin);
    if (!field.setObjectSkin(id, skin)) return;
    audio.play("place");
    saveManager.save();
  };
  hud.objectLimitReached = (def) => {
    const limit = placeablePurchaseLimit(def);
    if (limit === undefined) return false;
    const placed = field.objectKeyCounts()[def.key] ?? 0;
    const stored = state.storedItems.find((item) => item.key === def.key)?.count ?? 0;
    return placed + stored >= limit;
  };
  // Colored graves gate planting their zombie class (Blue/Red/Silver).
  hud.hasGrave = (color) => field.hasGrave(color);
  // Lets crop cards quote the harvest XP the Plowing Monolith actually pays out.
  hud.hasPlowFree = () => field.hasPlowFree();

  // ---- Farm Size upgrade (Market → Upgrade tab) ----
  // Buying an expansion grows the field (origin stays at 0,0 so nothing on the farm
  // moves) and re-fits the backdrop/foliage/camera to the new size. Sizes are bought
  // in order (30 → 40 → 50 → 60 → 70). Each tier has a gold card and a brains card;
  // buying either grows the farm, so the other currency's card then reads as owned.
  hud.setUpgrades(assets.upgrades.mapSize);
  hud.getMapSize = () => field.w;
  hud.isQuestComplete = (id) => quests.isCompleted(id);
  hud.questTitle = (id) => assets.quests[id]?.title;
  hud.onBuyUpgrade = async (size, currency) => {
    if (onlineGameplayBlocked()) return false;
    const up = assets.upgrades.mapSize.find((u) => u.size === size);
    if (!up || size <= field.w || state.level < up.level) return false;
    // Endless's farm size is for sale only past its tier (the Worker refuses it too).
    if (up.endlessTier && accountEndlessBestTier() < up.endlessTier) return false;
    // A quest's farm size (Omni-Farmer's 90x90) only once that quest is done; ditto.
    if (up.quest && !quests.isCompleted(up.quest)) return false;
    // Enforce sequential purchase: only the immediate next tier is buyable.
    const nextSize = Math.min(
      ...assets.upgrades.mapSize.filter((u) => u.size > field.w).map((u) => u.size)
    );
    if (size !== nextSize) return false;
    const cost = currency === "brains" ? up.brains : up.gold;
    // ONLINE: the server owns the farm size — it prices + debits the upgrade (and can
    // reject it). Wait for settlement before changing the playable boundary.
    if (economy) {
      const funds = currency === "brains" ? state.brains : state.gold;
      if (funds < cost) return false;
      if (!economy.submitShopSize(size, currency, cost)) return false;
      try { await economy.settleBeforeDependency(); } catch { return false; }
      if (field.w !== size) return false;
    } else if (!(currency === "brains" ? state.spendBrains(up.brains) : state.spendGold(up.gold))) {
      return false; // offline: insufficient funds in the chosen currency
    } else {
      field.resize(size, size);
      syncWorldToFarm();
      clampCamera();
    }
    audio.play("buy");
    saveManager.save(); // persist the new size (server owns it; blob is an offline cache)
    hud.showToast(`Farm expanded to ${size}×${size}!`);
    questBus.post(QuestEvent.ItemBought, up.name);
    return true;
  };

  // ---- Ground/climate skins (Market → Upgrade → Ground) ----
  // Buying a skin charges gold, repaints the farm, and records ownership so it can
  // be re-applied for free later. Grassy is the free default (always owned).
  hud.setClimates(assets.upgrades.climate);
  hud.getClimate = () => field.climate;
  hud.ownsClimate = (terrain) => state.ownsClimate(terrain);
  hud.onBuyClimate = async (c) => {
    if (onlineGameplayBlocked()) return false;
    if (state.ownsClimate(c.terrain) || c.terrain === "grass") return false;
    if (state.level < c.level) return false;
    // ONLINE: the server owns the climate set — it prices + debits the skin (and can
    // reject it). Wait for settlement before applying or saving the presentation.
    if (economy) {
      if (state.gold < c.gold) return false;
      if (!economy.submitShopClimate(c.terrain, c.gold)) return false;
      try { await economy.settleBeforeDependency(); } catch { return false; }
      if (!state.ownsClimate(c.terrain)) return false;
    } else if (!state.spendGold(c.gold)) {
      return false;
    } else {
      state.addOwnedClimate(c.terrain);
    }
    field.setClimate(c.terrain);
    saveManager.save();
    hud.showToast(`${c.name} applied!`);
    questBus.post(QuestEvent.ItemBought, c.name);
    audio.play("buy");
    return true;
  };
  hud.onApplyClimate = (c) => {
    if (!state.ownsClimate(c.terrain) && c.terrain !== "grass") return;
    field.setClimate(c.terrain);
    saveManager.save();
    audio.play("menuClick");
  };

  // Upgrade an already-placed building (storage shed / Mausoleum) to a bigger tier
  // IN PLACE (no re-placement): charge, swap its type/sprite, and raise its capacity.
  const upgradeBuilding = (def: PlaceableDef, id: string | null) => {
    if (onlineGameplayBlocked()) return;
    if (!id) return;
    if (state.level < def.level) return;
    const xp = buyXp(def.cost, def.xp, !!def.brainsNeeded, def.category);
    // Server-owned upgrade (online, priced): the server charges the new shed's full
    // price, swaps the ownership record, and grants the xp. The old shed is given up
    // with no refund — same as the local path. A legacy shed the server doesn't know
    // is rejected, and the optimistic debit reconciles away.
    const from = field.objectDefOf(id);
    const serverObject = !!economy && !!from && def.cost > 0;
    if (serverObject) {
      const have = def.brainsNeeded ? state.brains : state.gold;
      if (have < def.cost) return; // optimistic affordability; server re-checks
      economy!.submitObject(
        { type: "upgrade", fromKey: from!.key, toKey: def.key, instanceId: id },
        def.brainsNeeded ? { brains: -def.cost, xp } : { gold: -def.cost, xp }
      );
    } else {
      const paid = def.brainsNeeded ? state.spendBrains(def.cost) : state.spendGold(def.cost);
      if (!paid) return;
      state.addXp(xp);
    }
    audio.play("buy");
    field.replaceObjectDef(id, def);
    if (def.storageSlots) refreshShedCap(); // the shed IS the capacity — derived, so read it back
    saveManager.save();
    const o = field.objectOriginOf(id);
    if (o) {
      const c = tileCenter(o.oc, o.or);
      floatText(c.x, c.y, `-${def.cost}${def.brainsNeeded ? "b" : "g"}`);
      showPurchaseXp(xp, c);
    }
    questBus.post(QuestEvent.ItemBought, def.name, 1, objectAliases.get(def.key) ?? []);
  };

  // Buying an object from the market: load its sprite(s) (lazy). A shed or Mausoleum
  // with one already placed UPGRADES it in place; otherwise enter placement. Fruit
  // trees have a second (growing) frame to preload.
  hud.onBuy = async (def) => {
    if (onlineGameplayBlocked()) return;
    if (hud.objectLimitReached?.(def)) return;
    // A purchase is never a free placement. Dropping both armings here covers the
    // one case the def check in onModeChange cannot see: buying the SAME key that a
    // pending retrieve holds, where the tap would spend the shed copy and hand the
    // player their purchase for nothing.
    retrieving = null;
    receiving = null;
    await ensureObjectTextures(assets, def);
    if (def.storageSlots && field.shedId()) upgradeBuilding(def, field.shedId()); // upgrade, don't place
    // A placed Mausoleum upgrades in place too; a lower/equal tier is a no-op.
    else if (def.zombieStorage && field.mausoleumId()) {
      if ((def.zombieSlots ?? 0) > zombies.mausoleumTierSlots) upgradeBuilding(def, field.mausoleumId());
    }
    else if (def.zombiePatch && field.patchId()) return; // only one Zombie Patch
    else if (def.graveColor && field.hasGrave(def.graveColor)) return; // already own this grave
    else hud.setPlacing(def);
  };

  // Center the camera on a world point (used to locate a zombie from the roster).
  const centerOn = (x: number, y: number) => {
    world.pivot.set(x, y);
    recenter();
  };

  // ---- zombie roster (the Zombies menu) ----
  // Zombies are stored in the Mausoleum (capped at mausoleumCap slots); the army
  // cap limits only the count deployed on the farm.
  hud.getRoster = () => zombies.roster();
  hud.isSpecialZombie = (key) => zombieDefs.get(key)?.category === "special";
  // Zombie Almanac: every obtainable species with its lifetime-obtained count.
  // Base catalog stats only — deliberately no farmer/veterancy/mutation modifiers.
  const almanacSources = {
    raidNameById: (raidId: number) => assets.raids.find((raid) => raid.id === raidId)?.name,
    epicBossNameByQuestId: (questId: string) =>
      EPIC_BOSSES.find((boss) => boss.questIds.includes(questId))?.name,
  };
  hud.getAlmanac = () =>
    almanacEntries(assets.zombies, state.zombieDiscovered).map((def) => {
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
        obtained: state.zombieDiscovered[def.key] ?? 0,
        hint: obtainHint(def, almanacSources),
        ...(epic ? { epic } : {}),
      };
    });
  // The Almanac's field notes. Everything the guide cannot import for itself is
  // resolved from the loaded catalogs here — the Brain Ticket's Market listing, the
  // Epic Boss lineup, which invasions have a rare zombie, and the species names the
  // Pot's tier-5 promotions produce. Built per call so a catalog swapped at runtime
  // (a live-balance fetch) is reflected the next time the tab is opened.
  hud.getAlmanacGuide = () => {
    const ticket = assets.boosts.find((boost) => boost.key === BRAIN_TICKET_KEY);
    const unlockLevels = EPIC_BOSSES.map((boss) => epicBossUnlockLevel(boss));
    const brainCosts = EPIC_BOSSES.map((boss) => boss.costBrains);
    const zombieName = new Map(assets.zombies.map((def) => [def.key, def.name]));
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
  hud.getMutationAlmanac = () => {
    const cropName = new Map(assets.plants.map((plant) => [plant.key, plant.name]));
    return mutationAlmanacEntries(state.mutationDiscovered, { cropName: (key) => cropName.get(key) });
  };
  // The Statistics panel (Account menu). Everything is resolved HERE — crop keys
  // through the plant catalog, collection totals through the two Almanacs — so the
  // panel itself only prints rows. Built per call: it is a snapshot of the farm at
  // the moment it was opened, not a live view.
  hud.getStats = () => {
    const species = almanacEntries(assets.zombies, state.zombieDiscovered);
    const mutations = mutationAlmanacEntries(state.mutationDiscovered, { cropName: () => undefined });
    return buildStatsView({
      stats: state.stats,
      now: Date.now(),
      name: state.name,
      level: state.level,
      xp: state.xp,
      gold: state.gold,
      brains: state.brains,
      zombiesDeployed: zombies.count,
      zombieMax: state.zombieMax,
      zombiesStored: zombies.storedCount,
      speciesDiscovered: species.filter((def) => (state.zombieDiscovered[def.key] ?? 0) > 0).length,
      speciesTotal: species.length,
      mutationsDiscovered: mutations.filter((entry) => entry.obtained > 0).length,
      mutationsTotal: mutations.length,
      cropName: (key) => catalog.get(key)?.name,
    });
  };
  hud.zombiePortraitOf = (key) => zombiePortrait(key);
  hud.hasMutantMonolith = () => zombies.hasMutantMonolith();
  hud.getMausoleumCap = () => zombies.mausoleumCap;
  hud.getMausoleumTierSlots = () => zombies.mausoleumTierSlots;
  // The Mausoleum upgrade ladder: each tier is an ordinary catalog placeable that
  // replaces the placed one (see upgradeBuilding), so the next tier is simply the
  // cheapest authored Mausoleum with more slots than the one standing on the farm.
  const nextMausoleumTier = (): PlaceableDef | null => {
    if (!field.mausoleumId()) return null;
    const cap = zombies.mausoleumTierSlots; // the building's tier, not the perk-boosted cap
    return [...placeCatalog.values()]
      .filter((def) => def.zombieStorage && (def.zombieSlots ?? 0) > cap)
      .sort((a, b) => (a.zombieSlots ?? 0) - (b.zombieSlots ?? 0))[0] ?? null;
  };
  hud.getMausoleumUpgrade = () => {
    const def = nextMausoleumTier();
    return def
      ? { name: def.name, cost: def.cost, brains: !!def.brainsNeeded, slots: def.zombieSlots ?? 0 }
      : null;
  };
  hud.onMausoleumUpgrade = async () => {
    const def = nextMausoleumTier();
    if (!def) return;
    await ensureObjectTextures(assets, def);
    upgradeBuilding(def, field.mausoleumId());
  };
  hud.canStoreZombies = () => !!field.mausoleumId() && !zombies.mausoleumFull;
  hud.canDeployZombie = () => zombies.canAdd();
  hud.canTakeZombieDelivery = () => zombies.canHarvestZombie();
  hud.onZombieRename = (id, requested) => {
    const name = zombies.rename(id, requested);
    if (name) saveManager.flushCritical();
    return name;
  };
  hud.onZombieStore = async (id) => {
    if (onlineGameplayBlocked()) return;
    try { if (economy) [id] = await economy.settleUnitIds([id]); }
    catch { hud.showToast("Could not confirm that zombie. Please reconnect."); return; }
    if (field.mausoleumId() && !zombies.mausoleumFull && zombies.store(id)) economy?.submitRosterStatus(id, true);
  };
  hud.onZombieDeploy = async (id) => {
    if (onlineGameplayBlocked()) return;
    try { if (economy) [id] = await economy.settleUnitIds([id]); }
    catch { hud.showToast("Could not confirm that zombie. Please reconnect."); return; }
    if (zombies.deploy(id)) economy?.submitRosterStatus(id, false);
  };
  hud.onZombieLocate = (id) => {
    const p = zombies.selectById(id);
    if (p) centerOn(p.x, p.y);
  };
  // ---- saved line-ups ("Zombie Teams", opened from the Mausoleum) ----
  hud.getArmyCap = () => state.zombieMax;
  hud.getTeams = () => state.zombieTeams;
  hud.onTeamsChange = (teams) => {
    state.zombieTeams = sanitizeTeams(teams);
    saveManager.flushCritical(); // same path a rename takes: teams are presentation data
  };
  // Assemble a team: deploy its members, store everyone else. Deliberately built
  // out of the SAME two moves the Mausoleum's own buttons make (zombies.store /
  // zombies.deploy + submitRosterStatus), so a team can never move a zombie in a
  // way a player could not by hand — the server sees an ordinary sequence of
  // roster.status commands and validates each one itself.
  hud.onTeamAssemble = async (memberIds) => {
    if (onlineGameplayBlocked()) return null;
    let members = memberIds;
    let settledTeams = false;
    try {
      if (economy) {
        // A harvest settled since the team was saved may have exchanged an
        // optimistic local id for the server's; rewrite the saved team too, or it
        // loses that zombie for good the moment the id it remembers stops existing.
        members = await economy.settleUnitIds(memberIds);
        const settled = settleTeamMembers(state.zombieTeams, (id) => economy!.authoritativeUnitId(id));
        settledTeams = settled.some((team, i) => team !== state.zombieTeams[i]);
        if (settledTeams) state.zombieTeams = settled;
      }
    } catch {
      hud.showToast("Could not confirm your zombies. Please reconnect.");
      return null;
    }
    const plan = planTeamAssembly(members, zombies.roster(), state.zombieMax, zombies.mausoleumCap);
    let stored = 0;
    let deployed = 0;
    // Preserve the planner's interleaving: with a full Mausoleum, a deploy may be the
    // move that opens the storage slot needed by the following store.
    for (const operation of plan.operations) {
      if (operation.type === "store") {
        if (zombies.store(operation.id)) {
          economy?.submitRosterStatus(operation.id, true);
          stored++;
        }
      } else if (zombies.deploy(operation.id)) {
        economy?.submitRosterStatus(operation.id, false);
        deployed++;
      }
    }
    // The team's order IS an attack order: adopt it for the Army screen so a team
    // built for one invasion also reopens with its line-up in the right sequence.
    // Only members that made it onto the farm — the screen shows deployed units.
    const onFarm = new Set(zombies.roster().filter((unit) => !unit.stored).map((unit) => unit.id));
    const order = members.filter((id) => onFarm.has(id));
    if (order.length) state.raidAttackOrder = order;
    // Rewritten member ids are worth a write of their own: an assembly that moved
    // nothing (the team is already standing there) still learned the real ids.
    if (stored || deployed || settledTeams) saveManager.flush();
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
  hud.zombieBaseCost = (key) => zombieDefs.get(key)?.cost ?? 0;
  hud.zombieCostsBrains = (key) => !!zombieDefs.get(key)?.brainsNeeded;
  hud.onZombieSell = async (id) => {
    if (onlineGameplayBlocked()) return;
    try { if (economy) [id] = await economy.settleUnitIds([id]); }
    catch { hud.showToast("Could not confirm that zombie. Please reconnect."); return; }
    const z = zombies.roster().find((r) => r.id === id);
    if (!z) { hud.showToast("That zombie is no longer available."); return; }
    const def = zombieDefs.get(z.key);
    const value = zombieSellValue(def?.cost ?? 0, !!def?.brainsNeeded);
    const p = zombies.selectById(id); // deployed unit's world pos (null if stored)
    if (!zombies.sell(id)) return; // gone already; don't credit gold
    state.recordZombieSold();
    audio.play("sell");
    // ONLINE: the server owns the roster — it prices + credits the sell (and rejects a
    // unit it doesn't own, so a fabricated zombie can't be cashed out). OFFLINE: credit
    // locally as before.
    if (state.onRosterSell) state.onRosterSell(id, value);
    else state.addGold(value);
    if (p) floatText(p.x, p.y, `+${value}g`);
  };

  // ---- Zombie Pot (combiner) ----
  const potBaseMs = () => POT_DURATION_MS;
  let activePotId: string | null = null;
  hud.getPotStatus = () => {
    const pot = activePotId ? zombies.potFor(activePotId) : zombies.combinePot;
    return {
      busy: pot.busy,
      ready: pot.ready,
      remainingMs: pot.remainingMs(),
      totalMs: pot.totalMs(),
      monolith: field.hasCombineMonolith(), // Clay Monolith speeds the pot timer
      canCollect: zombies.canAdd(),
      // The Pot can hand the child straight to the Mausoleum, so a full farm no
      // longer strands a finished combine.
      canStore: zombies.canStoreCombine(),
      pending: pot.pending
        ? {
            keyA: pot.pending.keyA, keyB: pot.pending.keyB,
            maskA: pot.pending.maskA, maskB: pot.pending.maskB,
            colorA: pot.pending.colorA, colorB: pot.pending.colorB,
          }
        : null,
      // Only set once the combine is done: the panel then shows the finished
      // zombie in place of the two parents until it is collected.
      result: zombies.combinePreview(activePotId ?? undefined),
    };
  };
  // The Zombie Pot panel's own Insta-Grow. Deliberately the SAME steps the tool takes
  // when you tap the building (see tryInstaGrow): finish the job, spend the use through
  // the server when online, play the cue, save. Nothing is spent unless the pot really
  // had a running combine to finish.
  hud.onPotInstaGrow = () => {
    if (onlineGameplayBlocked()) return false;
    const def = growBoostDef();
    if (!def || state.boostCount(def.key) <= 0) return false;
    const potId = activePotId ?? field.zombiePotId();
    if (!potId || !zombies.finishCombineNow(potId)) return false;
    if (state.onInventory) {
      state.onInventory({ type: "use", key: def.key, target: "zombie_pot" }, { count: -1 });
    } else state.useBoost(def.key);
    audio.play("instaGrow");
    const point = field.objectWorkPoint(potId);
    if (point) floatText(point.x, point.y - 48, "Ready!");
    saveManager.save();
    return true;
  };
  // Reach the ordinary Move / Rotate / Store sheet for the Pot the panel is open on.
  // Tapping a Pot opens the combiner, so without this the building itself could only
  // be moved with the Move tool and could never be shelved at all.
  hud.onPotObjectOptions = () => {
    const potId = activePotId ?? field.zombiePotId();
    const def = potId ? field.objectDefOf(potId) : null;
    if (potId && def) openObjectActionsFor(potId, def);
  };
  hud.onCombine = async (idA, idB) => {
    if (onlineGameplayBlocked()) return false;
    if (!activePotId) return false;
    try { if (economy) [idA, idB] = await economy.settleUnitIds([idA, idB]); }
    catch { hud.showToast("Could not confirm those zombies. Please reconnect."); return false; }
    const ok = zombies.combine(idA, idB, potBaseMs(), activePotId);
    if (ok) {
      saveManager.flushCritical();
    }
    return ok;
  };
  hud.onCollectCombine = async (stored) => {
    if (onlineGameplayBlocked()) return null;
    if (!activePotId) return null;
    const targetPotId = activePotId;
    const pending = zombies.potFor(targetPotId).pending;
    const combined = pending ? combinedPotSubjects(pending) : null;
    // The child climbs out of the POT it was brewed in, not out of the farmer.
    const at = zombies.objectArrivalTile(targetPotId);
    const z = zombies.collectCombine(at.col, at.row, targetPotId, { stored });
    if (z) {
      if (combined?.subject) {
        questBus.post(QuestEvent.CombinerCombined, combined.subject, 1, combined.aliases);
      }
      // Fires for every collection — promotion or not, farm or Mausoleum — so a
      // "collect N from the Pot" objective counts what its wording says.
      questBus.post(QuestEvent.CombinerCollected, z.typeName, 1, unitSubjectAliasesOf(z));
      // Only a species neither parent was counts as "combined for" — see
      // isCombinePromotion. A job with no snapshot to compare against keeps the
      // old unconditional behavior rather than silently losing quest progress.
      if (!pending || isCombinePromotion(z.key, pending.keyA, pending.keyB)) {
        questBus.post(QuestEvent.CombinerHarvested, z.typeName, 1, unitSubjectAliasesOf(z));
      }
      const c = tileCenter(z.col, z.row);
      floatText(c.x, c.y, z.mutation ? `${z.name}!` : z.name);
      // No toast naming the result: the Pot's ready view already shows the finished
      // zombie — portrait, name and inherited mutations — before it is collected.
      try { await economy?.settleBeforeDependency(); }
      catch { hud.showToast("The combine result is waiting for the server to reconnect."); }
      zombies.confirmCombineCollection(targetPotId);
      saveManager.flushCritical();
    } else if (zombies.combineReadyFor(targetPotId) &&
               (stored ? zombies.canStoreCombine() : zombies.canAdd())) {
      // The job is still ready and the chosen destination has room, so this was not the
      // ordinary "wait for a slot" refusal — the collection could not be handed to the
      // server (or its species no longer resolves). collectCombine has already put the
      // job back; say so rather than letting the button appear dead.
      hud.showToast("That combine could not be confirmed just now — it is still in the Pot. Try again in a moment.");
    }
    return z ? z.name : null;
  };

  // ---- raids / invasions ----
  const raidCooldownMs = RAID_COOLDOWN_MS;
  // Raid completion is a critical boundary (rewards/casualties/cooldown): flush()
  // persists the save immediately, and flush the economy so the raid's gold/brains/xp
  // ledger events land now rather than behind the debounce.
  const raids = new RaidManager(
    assets,
    state,
    zombies,
    // Raid settlement is the authoritative write. A synchronous presentation flush
    // here used to race /raid/finish for the writer-operation lock; schedule the
    // visual save normally and let the durable finish go first.
    {
      save: () => { saveManager.save(); void economy?.flush(); },
      grantZombie: (key) => {
        const name = zombieDefs.get(key)?.name ?? "Rare zombie";
        hud.showToast(grantEarnedZombie(key)
          ? `${name} joined your farm!`
          : `${name} was sent to Received.`);
      },
      placedCount: (key) => field.placedCount(key),
    },
    raidCooldownMs
  );
  hud.getRaidCards = () => raids.raidCards();
  hud.getRaidParty = () => raids.partyView();
  hud.getRaidStatus = () => ({
    cooldownMs: raids.cooldownRemaining(),
    voucherCount: raids.voucherCount(),
    brainTicketCount: raids.brainTicketCount(),
  });
  const selectEpicBoss = (bossId: string | null | undefined) => {
    const def = epicBossById(bossId) ?? DR_GROUNDHOG;
    if (epicBoss.def.id !== def.id) epicBoss = new EpicBossManager(def);
    return def;
  };
  // The prize panel shows each drop's OWN art (epicBoss/lootImage); `def.lootIcon` is
  // the one-per-boss badge it falls back to, and used to be all any drop ever showed.
  const epicLootArt = { placeables: assets.placeables, pets: assets.pets };
  const epicRun = () => {
    selectEpicBoss(state.epicBossRun?.bossId);
    return epicBoss.normalize(state.epicBossRun);
  };
  hud.getEpicBossView = () => {
    const run = epicRun();
    const now = Date.now();
    const active = epicBoss.isActive(run);
    const shownBosses = visibleEpicBosses(EPIC_BOSSES, active && run ? run.bossId : null);
    return shownBosses.map((def) => {
      const ownRun = run?.bossId === def.id ? run : null;
      const ownActive = active && ownRun !== null;
      return {
        id: def.id, name: def.name,
        portrait: epicAsset(def, def.portrait), questIcon: epicAsset(def, def.questIcon),
        costBrains: def.costBrains, unlockLevel: epicBossUnlockLevel(def),
        levelLocked: state.level < epicBossUnlockLevel(def), maxLevel: def.maxLevel,
        reconstructed: !!def.reconstructed, blocked: active && !ownActive,
        run: ownRun, active: ownActive,
        expired: !!ownRun && !ownRun.completedAt && now >= ownRun.expiresAt,
        completed: !!ownRun?.completedAt,
        eventRemainingMs: ownActive && ownRun ? Math.max(0, ownRun.expiresAt - now) : 0,
        encounterRemainingMs: ownActive && ownRun?.encounterStartedAt
          ? Math.max(0, ownRun.encounterStartedAt + def.encounterMs - now) : 0,
        rewards: def.loot.map((loot) => loot.name),
        zombieRewards: epicZombieRewardNotes(def, assets.quests),
        favoriteCrop: assets.plants.find((plant) => plant.key === favoriteCropOf(def.id))?.name ?? null,
      };
    });
  };
  const syncEpicBossUi = () => {
    const run = epicRun();
    const active = epicBoss.isActive(run);
    quests.setEpicBossActive(active, active ? epicBoss.def.questIds : []);
    const days = active && run ? Math.max(1, Math.ceil((run.expiresAt - Date.now()) / 86_400_000)) : 0;
    hud.setBossShortcut(active, days ? `Boss · ${days}d` : "Boss");
  };
  // Runs whose start has already been announced, so the popup fires once per event.
  // Seeded from the first state we adopt — that one is the bootstrap, and an event
  // already under way when the game loaded is not news.
  const announcedEpicRuns = new Set<string>();
  let adoptedEpicBossState = false;
  const announceEpicBossStart = (bossId: string, luredCropKey: string | null) => {
    const def = epicBossById(bossId);
    const run = epicRun();
    if (!def || !run) return;
    const crop = luredCropKey ? assets.plants.find((plant) => plant.key === luredCropKey) : null;
    void showEpicBossStart(hud.el, {
      name: def.name,
      portrait: epicAsset(def, def.portrait),
      maxLevel: def.maxLevel,
      days: Math.max(1, Math.round(def.durationMs / 86_400_000)),
      // A lure with an unrecognised crop key still announces — as a plain start, not a
      // sentence with a hole in it.
      luredBy: crop?.name ?? null,
      onView: () => hud.openMarket("Epic Boss"),
    });
  };
  // No token FX here any more: a harvested token is popped by awardEpicBossToken, at
  // the plot it came from, in the frame the crop was pulled. This handler adopts the
  // authoritative run (the count it carries already includes any grant still waiting in
  // the outbox — see EconomyClient.withPendingBossTokens) and is also where a
  // SERVER-lured event surfaces: the Worker rolled it while replaying a harvest, so the
  // first this client hears of it is the projection arriving with `startedCrop` set.
  if (economy) economy.onEpicBossState = (run) => {
    state.setEpicBossRun(run ?? null);
    syncEpicBossUi();
    const current = epicRun();
    const adopted = current
      ? { runId: current.runId, startedCrop: current.startedCrop, active: epicBoss.isActive(current) }
      : null;
    const announce = shouldAnnounceEpicBossStart(
      adopted, { adopted: adoptedEpicBossState, announced: announcedEpicRuns }
    );
    adoptedEpicBossState = true;
    if (!current) return;
    // Remember the run either way. On the bootstrap adoption that is what suppresses a
    // popup for an event that was already under way when the game loaded.
    announcedEpicRuns.add(current.runId);
    if (announce) announceEpicBossStart(current.bossId, current.startedCrop ?? null);
  };
  /** Offline twin of the Worker's lure roll. Single-player, so the client is the only
   *  authority there is. Assigned in both modes and gated by its one caller, which
   *  skips it whenever `state.onFarm` is set — that hook exists only online, and online
   *  the Worker owns this roll (server/src/v3/engine.ts maybeLureEpicBoss). */
  lureEpicBossOffline = (cropKey, growMs) => {
    if (epicBoss.isActive(state.epicBossRun)) return;
    const bossId = bossForFavoriteCrop(cropKey);
    const def = bossId ? epicBossById(bossId) : null;
    if (!def || state.level < epicBossUnlockLevel(def) || !luresEpicBoss(growMs)) return;
    selectEpicBoss(def.id); // point the manager at THIS boss before it activates one
    const run = { ...epicBoss.activate(crypto.randomUUID()), startedCrop: cropKey };
    state.setEpicBossRun(run);
    announcedEpicRuns.add(run.runId);
    // Same order as the bought activation below: the run is live before syncEpicBossUi
    // marks it active, and the quest rail reopens only after that.
    syncEpicBossUi();
    quests.reopenEpicQuests(def.questIds);
    saveManager.flush();
    audio.play("buy");
    announceEpicBossStart(def.id, cropKey);
  };
  hud.onActivateEpicBoss = async (bossId) => {
    if (epicBoss.isActive(state.epicBossRun)) return false;
    const def = selectEpicBoss(bossId);
    const unlockLevel = epicBossUnlockLevel(def);
    if (state.level < unlockLevel) {
      hud.showToast(`${def.name} unlocks at level ${unlockLevel}.`);
      return false;
    }
    if (onlineFarm) {
      try {
        await economy?.settleBeforeDependency();
        const activated = await api.epicBossActivate(crypto.randomUUID(), def.id);
        const activatedRun = epicBossRunToClient(activated.event, activated.serverTime ?? Date.now());
        // `activated.quests` is the Worker's reopen of this boss's finished quests —
        // a repeat run earns its prizes, signature zombie included, all over again.
        economy?.adoptEpicBossActivation(activated.event, activated.balance, activated.serverTime, activated.quests);
        state.setEpicBossRun(activatedRun);
        syncEpicBossUi();
        saveManager.flush();
        audio.play("buy");
        // Claim the announcement here rather than letting the settle handler find it: a
        // bought run carries no `startedCrop`, so that path would ignore it anyway, and
        // marking it announced keeps the two routes from ever racing over one event.
        if (activatedRun) announcedEpicRuns.add(activatedRun.runId);
        announceEpicBossStart(def.id, null);
        return true;
      } catch (error) {
        const code = errCode(error);
        hud.showToast(code === "locked" ? `${def.name} unlocks at level ${unlockLevel}.`
          : code === "insufficient_brains" ? `You need ${def.costBrains} brains.`
          : code === "gameplay_unavailable" || code === "offline" ? "Reconnecting to the farm serverâ€¦"
          : "The Epic Boss event could not be started.");
        return false;
      }
    }
    if (!state.spendBrains(def.costBrains, "epic_boss_activate")) return false;
    const bought = epicBoss.activate(crypto.randomUUID());
    state.setEpicBossRun(bought);
    // Offline twin of the Worker's reopen (v3/epicBoss.activate): a new run puts this
    // boss's finished quests back on the rail so they pay out again. After
    // setEpicBossRun, so syncEpicBossUi's setEpicBossActive can surface them.
    syncEpicBossUi();
    quests.reopenEpicQuests(def.questIds);
    saveManager.flush();
    audio.play("buy");
    announcedEpicRuns.add(bought.runId);
    announceEpicBossStart(def.id, null);
    return true;
  };
  hud.onEndEpicBoss = async () => {
    const run = epicRun();
    if (!run || !epicBoss.isActive(run)) return false;
    if (onlineFarm) {
      try {
        await economy?.settleBeforeDependency();
        const ended = await api.epicBossEnd(run.runId);
        state.setEpicBossRun(epicBossRunToClient(ended.event, ended.serverTime ?? Date.now()));
      } catch (error) {
        const code = errCode(error);
        hud.showToast(code === "inactive" ? "That Epic Boss event has already ended."
          : "The Epic Boss event could not be ended.");
        return false;
      }
    } else {
      const ended = epicBoss.end(run);
      if (!ended) return false;
      state.setEpicBossRun(ended);
    }
    syncEpicBossUi();
    saveManager.flush();
    return true;
  };
  syncEpicBossUi();
  window.setInterval(syncEpicBossUi, 60_000);
  // ---- Tim Buckwheat guided tutorial (first-run) ----
  // A DOM overlay layer that leads the player through the core farm loop. It
  // coexists with the quest rail (subscribes to the same questBus, polls live
  // state) and mutates no gameplay systems. See src/tutorial/.
  // Quietly absorb rapid relaunch taps during the server's minimum invasion window.
  // This mainly covers an immediate retreat to correct the selected army order while
  // the result request is still releasing the shared raid/Epic-Boss session lock.
  let raidLaunchLockedUntil = 0;
  tutorial = new TutorialController({
    hud, state, field, zombies, questBus,
    // Screen-pixel center of a plot origin (world → global for the arrow).
    plotScreenPos: (col, row) => {
      const c = field.plotCenterOf(col, row);
      const g = world.toGlobal(new Point(c.x, c.y));
      return { x: g.x, y: g.y };
    },
    isRaidActive: () => raidActive,
    // Plant and Insta-Grow are causally dependent server mutations. Confirm the
    // tutorial crops before Tim speeds them up so an older plant projection cannot
    // overwrite the optimistic ripe timestamp from the first power use.
    settlePlant: () => economy?.settleBeforeDependency() ?? Promise.resolve(),
    // Tim's Insta-Grow: the same call a tap with the tool makes, minus the tap.
    speedUpPlot: (oc, or) => applyInstaGrowTarget({ kind: "crop", oc, or }),
    grantCompletionBonus: () => {
      state.addGold(200);
      economy?.submitTutorialCompletion();
    },
  });
  // Kick off on a brand-new farm (never while visiting a friend); restore mid-run
  // otherwise. The fresh-farm detection (restored/visiting) happened at load above. A
  // new online farm arrives with its four plots, so "untouched" is not "never started":
  // a tutorial record that exists (finished or skipped included) always wins.
  if (!visiting) {
    if (!restored && !state.tutorial) tutorial.start();
    else tutorial.restore(state.tutorial);
  }

  // ---- save profiles: switch/create flush + reload so the whole game reloads
  // cleanly from the target profile; rename/delete just update the index. ----
  hud.getProfiles = playMode === "local" ? () => profiles.listProfiles() : null;
  // Flush the current game to its (still-active) profile, then STOP saving before
  // moving the active pointer — otherwise this page's beforeunload/autosave would
  // write the outgoing game into the profile we're switching into. The reload
  // then loads the target profile cleanly (fresh, for a brand-new one).
  hud.onSwitchProfile = playMode === "local" ? (id) => {
    saveManager.save();
    saveManager.suspend();
    profiles.setActive(id);
    location.reload();
  } : null;
  hud.onCreateProfile = playMode === "local" ? (name) => {
    saveManager.save();
    saveManager.suspend();
    profiles.setActive(profiles.createProfile(name)); // fresh (no save) → new game on reload
    location.reload();
  } : null;
  hud.onRenameProfile = playMode === "local" ? (id, name) => profiles.renameProfile(id, name) : null;
  hud.onDeleteProfile = playMode === "local" ? (id) => profiles.deleteProfile(id) : null;
  hud.onSwitchFarm = (destination) => {
    saveManager.flush();
    void economy?.flush().catch(() => {});
    saveManager.suspend();
    setPreferredPlayMode(destination);
    location.reload();
  };
  // Online has no full blob on this device (only presentation), so the file is
  // serialised from the live server-hydrated game. Settle the outbox first, or a
  // just-spent balance / just-harvested zombie would be missing from the copy.
  const exportOnlineFarm = async () => {
    try { await economy?.flush(); } catch { /* the durable outbox retries on its own */ }
    saveManager.flushCritical();
    const raw = saveManager.exportOnline();
    if (!raw) {
      hud.showToast("Online Farm could not be exported.");
      return;
    }
    downloadSaveFile(raw, "online");
    hud.showToast("Online Farm exported. Load it with Local Farm's Import.");
  };
  hud.onExportSave = playMode === "local" ? () => {
    saveManager.flushCritical();
    const raw = saveManager.exportLocal();
    if (!raw) {
      hud.showToast("Local Farm could not be exported.");
      return;
    }
    downloadSaveFile(raw, "local");
    hud.showToast("Local Farm backup exported.");
  } : () => { void exportOnlineFarm(); };
  hud.onImportLocal = playMode === "local" ? (raw) => {
    if (!saveManager.importLocal(raw)) return false;
    saveManager.suspend();
    location.reload();
    return true;
  } : null;
  hud.onResetLocal = playMode === "local" ? () => {
    saveManager.suspend();
    saveManager.clear();
    location.reload();
  } : null;
  // Available in both farm modes — the service worker serves the app shell either way.
  hud.onCheckForUpdate = () => checkForUpdate();

  // ---- friends: OFFLINE path (local stub, autosaved via GameState.onChange).
  // Used when no server is configured or the player is signed out. ----
  hud.getFriends = () => state.friends;
  hud.onAddFriend = (name) => state.addFriend(name);
  hud.onRemoveFriend = (id) => { state.removeFriend(id); };
  hud.onGiftBrain = (id) => state.giftBrain(id);

  // ---- friends: ONLINE path (server ground truth via net/api + net/auth).
  // The whole block is inert when no server is configured; every hook falls back
  // to the offline path above. state.friends doubles as the display cache. ----
  const errCode = (e: unknown) => e instanceof api.ApiError ? e.code
    : e instanceof Error && e.message ? e.message : "error";
  const finishEpicBossOnline = async (sessionId: string, finalTick: number, inputs: api.RaidReplayInput[]) => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await api.epicBossFinish(sessionId, finalTick, inputs);
      } catch (error) {
        lastError = error;
        // Deterministic validation/client errors will not improve on retry. Network
        // failures and 5xx responses may have committed server-side but lost the
        // response; finish is idempotent, so retrying safely recovers that result and
        // prevents a live session from looking like "another battle" afterward.
        if (error instanceof api.ApiError && error.status > 0 && error.status < 500) throw error;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
      }
    }
    throw lastError;
  };
  let inboxCache: { id: string; fromName: string }[] = [];
  let requestsCache: { fromAccountId: string; name: string }[] = [];

  hud.onlineAvailable = () => playMode === "online" && auth.isOnlineAvailable();
  hud.socialOnline = () => onlineFarm && auth.isSignedIn();
  hud.myAccount = () => {
    const s = api.getSession();
    return s ? { name: api.displayName(s), friendCode: s.friendCode } : null;
  };
  hud.refreshAccount(); // now that myAccount is wired, show the real name in the nameplate
  hud.renderAuthButton = (el) => void auth.renderSignInButton(el);
  hud.onSignOut = async () => {
    saveManager.save(); // flush latest to the server first
    try { await economy?.flush(); } catch { /* the durable outbox will retry next sign-in */ }
    saveManager.suspend();
    await auth.signOut();
    location.reload(); // back to the sign-in gate
  };
  // Permanent deletion, both modes. Written as ONE mode-branched assignment on
  // purpose: the hooks in this block are assigned unconditionally (they check the
  // mode when CALLED, not here), so a second unguarded `hud.onDeleteAccount = …`
  // earlier in the file would simply be overwritten — which is exactly what the
  // first version of this did, leaving Local Farm's delete button quietly calling
  // the server and failing.
  hud.onDeleteAccount = playMode === "local" ? async () => {
    // No account and no server call: on this side the farm IS the save, so
    // clearing it (and the backup, which `clear` handles) is the whole operation.
    // Reloading then boots the ordinary new-game path.
    saveManager.suspend(); // one-way, but the next line is the delete — nothing to save
    saveManager.clear();
    location.reload();
    return null;
  } : async () => {
    try {
      await api.deleteAccount();
    } catch (e) {
      // Refused — a live trade, or a batch still in flight. Nothing was deleted and
      // the farm is genuinely still playable, so leave the autosave alone and let the
      // dialog explain. Two things have to hold for "still playable" to be true, and
      // both are one-way if they are got wrong: `suspend()` is deliberately NOT called
      // before this point, and `api.deleteAccount` deliberately does not release the
      // writer lease before the call — releasing it here would leave a surviving farm
      // unable to write, behind a takeover gate it has no reason to be behind.
      //
      // The code rides the diagnostics trail: a player who reports "it says come
      // back later" can paste a crumb that says WHICH refusal, or that the server
      // itself failed (`purge_failed`, which is the maintainer's problem, not theirs).
      const code = errCode(e);
      crumb("account:delete-refused", code);
      return code;
    }
    // Past here the account is gone and the session with it. Stop the autosave so
    // no pending flush fires at a server row that no longer exists, then reload
    // into the sign-in gate — where the same Google account signs in to a brand-new
    // farm, because the server freed the id along with the row.
    saveManager.suspend();
    location.reload();
    return null;
  };
  hud.onSetUsername = async (name) => {
    try {
      await api.setUsername(name);
      hud.refreshAccount();
      return null;
    } catch (e) {
      // Not errCode: a content refusal carries a `reason` in the body, and dropping
      // it here is what left Settings explaining a blocked name as a network fault.
      return {
        code: errCode(e),
        reason: e instanceof api.ApiError
          ? (e.body as { reason?: string } | null)?.reason
          : undefined,
      };
    }
  };
  hud.getBlackMarketOrders = (query) => api.blackMarketOrders(query);
  hud.onCreateBlackMarketOrder = async (input) => {
    if (!economy) throw new Error("online_gameplay_unavailable");
    const expectedAccountVersion = await economy.prepareExternalMutation();
    const operationId = crypto.randomUUID();
    const result = input.kind === "SELL_ZOMBIE"
      ? await api.createBlackMarketOrder({ ...input, unitId: economy.authoritativeUnitId(input.unitId), operationId, expectedAccountVersion })
      : await api.createBlackMarketOrder({ ...input, operationId, expectedAccountVersion });
    await economy.refreshAuthoritative();
    saveManager.flushCritical();
    return result;
  };
  hud.onCancelBlackMarketOrder = async (orderId) => {
    if (!economy) throw new Error("online_gameplay_unavailable");
    const expectedAccountVersion = await economy.prepareExternalMutation();
    const result = await api.cancelBlackMarketOrder(orderId, crypto.randomUUID(), expectedAccountVersion);
    // A cancelled request hands its escrowed payment back. That payment booked as
    // spending in the lifetime tally when the post went up (the balance fell), and the
    // refund would book as income — a post that never traded counted on both sides.
    // Hand the spend booking back as the refunded balance is adopted.
    const escrow = result.order.kind === "BUY_ZOMBIE" ? result.order.price : 0;
    await economy.refreshAuthoritative(escrow ? {
      unbook: {
        gold: result.order.currency === "GOLD" ? -escrow : 0,
        brains: result.order.currency === "BRAINS" ? -escrow : 0,
      },
    } : {});
    saveManager.flushCritical();
    return result;
  };
  // A repost only re-dates the caller's own listing — no escrow, no currency, no
  // roster — so unlike every other market action it needs no CAS boundary and no
  // authoritative refresh afterwards.
  hud.onRepostBlackMarketOrder = async (orderId) => {
    if (!economy) throw new Error("online_gameplay_unavailable");
    return api.repostBlackMarketOrder(orderId);
  };
  hud.onFulfillBlackMarketOrder = async (order, unitId) => {
    if (!economy) throw new Error("online_gameplay_unavailable");
    const expectedAccountVersion = await economy.prepareExternalMutation();
    const operationId = crypto.randomUUID();
    let result: Awaited<ReturnType<typeof api.fulfillBlackMarketOrder>> | undefined;
    // The seller may be completing a command batch at the exact instant the buyer
    // accepts the listing. That lock is transient; retry the same idempotent market
    // operation instead of making an affordable listing look unpurchasable.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        result = await api.fulfillBlackMarketOrder(order.id, operationId, expectedAccountVersion,
          unitId ? economy.authoritativeUnitId(unitId) : undefined);
        break;
      } catch (error) {
        if (!(error instanceof api.ApiError) || error.code !== "counterparty_busy" || attempt === 2) throw error;
        await new Promise<void>((resolve) => window.setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
    if (!result) throw new Error("market_fulfillment_failed");
    await economy.refreshAuthoritative();
    saveManager.flushCritical();
    return result;
  };
  hud.getBlackMarketFulfillments = async () => (await api.blackMarketFulfillments()).fulfillments;
  hud.onCollectBlackMarketOrder = async (orderId, awaitingClaim) => {
    // A card that owes this account a zombie mints it here, so that side needs the
    // same writer preparation as any other external mutation. A pure acknowledgment
    // (the payment-earned card) still does not.
    if (awaitingClaim) await economy?.prepareExternalMutation();
    // The BALANCE has to move on screen either way: a sale's payment is PAID OUT by
    // this call (the market held it until now), and a filled request's was credited
    // at settlement — an event this client never observed. Without adopting a fresh
    // balance neither shows up until the next bootstrap or command batch.
    const result = await api.collectBlackMarketOrder(orderId);
    // Exactly one of these is set, by the post's own currency; the panel already knows
    // which coin the card was priced in, so it only needs the amount.
    const paid = result.brainsPaid ?? result.goldPaid ?? 0;
    // A claimed zombie arrives as a roster row this client has never seen, and a payout
    // bumps the account version server-side (it moves real currency). Both need the
    // authoritative refresh rather than the cheap balance adopt: adopting a balance
    // alone would leave this client's expectedAccountVersion one behind, so its very
    // next command batch would 409 into a conflict rebase.
    if (result.claimed || paid) await economy?.refreshAuthoritative();
    // Remain compatible while the manually deployed Worker rolls forward: an older
    // one omits the balance, so pay for a second round-trip only in that case.
    else if (result.balance) economy?.adoptExternalBalance(result.balance);
    else await economy?.refreshAuthoritative();
    return { claimed: result.claimed ?? null, paid };
  };
  hud.getBlackMarketHistory = () => api.blackMarketHistory();
  hud.refreshFriends = async () => {
    const list = await api.getFriends();
    state.friends = list.map(api.toFriend); // server list becomes the cache
  };
  // The friend leaderboard (Social → Leaderboard). A plain passthrough: the panel
  // owns its loading/error states, and the ranking is pure (social/leaderboard.ts).
  hud.getFriendLeaderboard = () => api.getFriendLeaderboard();
  hud.getEndlessLeaderboard = (mode, board) => api.getEndlessLeaderboard(mode, board);
  hud.onAddFriendCode = async (code) => {
    try {
      await api.addFriend(code);
      await hud.refreshFriends?.();
      return null;
    } catch (e) {
      return errCode(e);
    }
  };
  hud.onGiftBrainOnline = async (friendId) => {
    try {
      const result = await api.sendGift(friendId);
      // Remain compatible while the manually deployed Worker rolls forward.
      if (result.balance) economy?.adoptExternalBalance(result.balance, result.accountVersion, result.serverTime);
      if (result.lastRaidAt != null) state.syncRaidCooldown(serverTimestampToClient(
        result.lastRaidAt,
        result.serverTime ?? Date.now(),
      ));
      return null;
    } catch (e) {
      return errCode(e);
    }
  };
  // ---- friend requests (consent flow) ----
  hud.refreshRequests = async () => {
    const reqs = await api.getFriendRequests();
    requestsCache = reqs.map((r) => ({ fromAccountId: r.fromAccountId, name: r.name }));
  };
  hud.getRequests = () => requestsCache;
  hud.onAcceptRequest = async (fromAccountId) => {
    try {
      await api.acceptFriend(fromAccountId);
      await hud.refreshFriends?.();
      return null;
    } catch (e) {
      return errCode(e);
    }
  };
  hud.onRejectRequest = async (accountId) => {
    try { await api.rejectFriend(accountId); } catch { /* best-effort */ }
  };
  hud.onRemoveFriend = async (id) => {
    // Online: unfriend server-side then refresh. Offline path handled above.
    if (onlineFarm) await api.removeFriendOnline(id);
    else state.removeFriend(id);
  };
  hud.onBlockFriend = async (accountId) => {
    await api.blockFriend(accountId);
  };
  hud.onRotateCode = async () => {
    try { return await api.rotateFriendCode(); } catch { return null; }
  };
  hud.onListSessions = () => api.listSessions();
  hud.onRevokeSession = async (id) => {
    try { await api.revokeSession(id); return true; } catch { return false; }
  };
  // Visit a friend's farm: stash the target and reload into read-only visit mode
  // (see net/visit.ts + the visit branch at load time above).
  hud.onVisitFriend = (friendId, name) => enterVisit({ id: friendId, name });
  hud.refreshInbox = async () => {
    const gifts = await api.getInbox();
    inboxCache = gifts.map((g) => ({ id: g.id, fromName: g.fromName }));
  };
  hud.getInbox = () => inboxCache;
  hud.onClaimGift = async (id, opts) => {
    try {
      // Gift claims are server-fenced independently of the gameplay writer. Do not
      // let a paused queue or a writer lease held by another tab block acceptance.
      const claimed = economy ? await economy.claimGift(id) : await api.claimGift(id);
      // "Open all" suppresses this and refreshes once at the end: one pull per gift
      // would double the request count of a bulk open for no benefit.
      if (opts?.refreshInbox !== false) {
        try { await hud.refreshInbox?.(); }
        catch (refreshError) { console.warn("[gift] inbox refresh failed", errCode(refreshError)); }
      }
      // The server decides (and reports) the contents. A claim that credited nothing
      // (already opened on another device) has no reward to reveal — say so rather
      // than guessing at a payout the player never received.
      if (!claimed.credited) return null;
      return claimed.reward ?? { kind: "brain" as const, amount: 1 };
    } catch (e) {
      const code = errCode(e);
      console.warn("[gift] claim failed", code);
      const reason: Record<string, string> = {
        operation_in_progress: "your farm is still saving; try again in a moment",
        rate_limited: "too many requests; wait a minute and try again",
        offline: "the game server could not be reached",
        unauthorized: "your session expired; sign in again",
        no_session: "you need to sign in again",
        client_upgrade_required: "reload the page to update the game",
      };
      return `Couldn't claim gift: ${reason[code] ?? code}.`;
    }
  };

  // (Sign-in is handled by the pre-game gate; sign-out reloads via onSignOut.)

  // On boot, if signed in, renew the access token (keeps a long-lived tab fresh
  // against the shorter session TTL) and surface any waiting gifts / friend
  // requests with a gentle toast.
  if (onlineFarm) {
    // Bootstrap already supplied session gameplay/social summaries. Full friend
    // and inbox data remains on-demand when those menus open.
    void hud.refreshInbox?.().then(() => {
      const n = hud.getInbox?.().length ?? 0;
      if (n) hud.showToast(`You have ${n} gift${n === 1 ? "" : "s"} waiting! 🎁`);
      hud.refreshSocialBadges();
    }).catch(() => { /* best-effort toast; offline boot must not surface an error */ });
    void hud.refreshRequests?.().then(() => {
      const n = hud.getRequests?.().length ?? 0;
      if (n) hud.showToast(`You have ${n} friend request${n === 1 ? "" : "s"}! 👋`);
      hud.refreshSocialBadges();
    }).catch(() => { /* best-effort toast; offline boot must not surface an error */ });
    void hud.getBlackMarketFulfillments?.().then((rows) => {
      const n = rows.length;
      if (!n) return;
      // A zombie waiting to be claimed is the more urgent of the two — it is not on the
      // farm yet — so it names the toast whenever the batch contains one.
      const zombies = rows.filter((row) => row.awaitingClaim).length;
      if (zombies) hud.showToast(zombies === 1
        ? "A Black Market zombie is waiting for you! Visit the market to collect. 🧟"
        : `${zombies} Black Market zombies are waiting for you! Visit the market to collect. 🧟`);
      else {
        // Name the money when the market is holding some: this toast used to promise a
        // "collect" that only dismissed a notice, because the payment had already landed.
        // Sales can be priced in either currency, so both are named when both are owed.
        const owed = (["GOLD", "BRAINS"] as const)
          .map((currency) => ({
            currency,
            amount: rows.reduce((total, row) =>
              total + (row.awaitingPayout && row.currency === currency ? row.price : 0), 0),
          }))
          .filter((entry) => entry.amount > 0)
          .map((entry) => entry.currency === "GOLD"
            ? `${entry.amount.toLocaleString()} gold`
            : `${entry.amount.toLocaleString()} brain${entry.amount === 1 ? "" : "s"}`);
        hud.showToast(owed.length
          ? `${owed.join(" and ")} from your Black Market sales are waiting! Visit the market to collect. 💰`
          : n === 1
            ? "One of your Black Market posts was fulfilled! Visit the market to collect. 💰"
            : `${n} of your Black Market posts were fulfilled! Visit the market to collect. 💰`);
      }
    }).catch(() => { /* best-effort toast; a market-disabled server must not surface an error */ });
  }

  // Night lighting toggle (Developer menu). Was the N key; now driven from the HUD.
  hud.getNight = () => isNight;
  hud.onSetNight = (on) => setNight(on);

  // Farm Background picker (Settings): re-seed & rebuild the foliage ring live at
  // the new density — no reload, same spirit as the night toggle.
  hud.getFarmBackground = () => displayedFarmBackground;
  hud.onSetFarmBackground = (bg) => {
    displayedFarmBackground = bg;
    setFarmBackground(bg);
    buildFoliage();
    saveManager.save();
  };

  // Zombie appearance (Settings): both toggles are device-local display choices, so
  // they are persisted to prefs and applied live. The farm's standing zombies are
  // reassembled here; portraits re-render on demand because MutationPortraits keys its
  // cache by the appearance it draws, and raid actors are built fresh on entry.
  hud.getZombieAppearance = () => zombieAppearancePrefs();
  hud.onSetZombieAppearance = (prefs) => {
    setZombieBodyColorMode(prefs.bodyColor);
    setShowZombieMutations(prefs.showMutations);
    zombies.refreshAppearance();
  };
  // Per-zombie mutation toggles (the eye badges on a zombie's card) land the same
  // way: the choice is already persisted, so all that is left is to reassemble the
  // standing rigs. Portraits re-render on demand and raid actors are built fresh
  // on entry, exactly as with the Settings switches above.
  hud.onZombieAppearanceChanged = () => zombies.refreshAppearance();

  hud.getRaidBoosts = (raidId) => ({
    concentration: raids.concentrationCount(),
    dice: raids.diceCount(),
    maxDice: raids.maxDiceFor(raidId),
    brainTickets: raids.brainTicketCount(),
  });
  // The Epic Boss picker's one consumable — same stock, read through the same manager.
  hud.getEpicBossConcentration = () => raids.concentrationCount();

  // Live battle scene — the ONLY way a raid is played out (no instant/auto-resolve in
  // the game; `raids.start` remains only for the `ZF.runRaid` dev hook + headless tests).
  // `raidActive` gates farm input synchronously (the scene loads its textures async);
  // `raidScene` is the running scene once ready.
  let raidScene: RaidScene | null = null;
  // The live session's TTL, in this browser's clock domain, plus the last state the
  // player was told about so the ticker check below speaks only on a transition. The
  // server zeroes anything settled past this instant, and the fight cannot notice on
  // its own: it runs on the ticker, which stops dead while the page is hidden.
  let raidExpiresAt: number | null = null;
  let raidExpiryAnnounced: InvasionExpiryState = "ok";

  // Launching and settling live battles: src/game/battleLaunch.ts. The getters below hand it
  // main()'s live variables; see that module's Deps interface for what it touches.
  createBattleLaunch({
    get app() { return app; },
    get assets() { return assets; },
    get audio() { return audio; },
    get economy() { return economy; },
    get epicBoss() { return epicBoss; },
    get epicLootArt() { return epicLootArt; },
    get errCode() { return errCode; },
    get field() { return field; },
    get finishEpicBossOnline() { return finishEpicBossOnline; },
    get flushLevelUps() { return flushLevelUps; },
    get flushQuestCompletions() { return flushQuestCompletions; },
    get hud() { return hud; },
    get onlineFarm() { return onlineFarm; },
    get pauseFarmJobs() { return pauseFarmJobs; },
    get questBus() { return questBus; },
    get raidActive() { return raidActive; }, set raidActive(v) { raidActive = v; },
    get raidExpiresAt() { return raidExpiresAt; }, set raidExpiresAt(v) { raidExpiresAt = v; },
    get raidExpiryAnnounced() { return raidExpiryAnnounced; }, set raidExpiryAnnounced(v) { raidExpiryAnnounced = v; },
    get raidLaunchLockedUntil() { return raidLaunchLockedUntil; }, set raidLaunchLockedUntil(v) { raidLaunchLockedUntil = v; },
    get raidScene() { return raidScene; }, set raidScene(v) { raidScene = v; },
    get raids() { return raids; },
    get resumeFarmJobs() { return resumeFarmJobs; },
    get rewardZombieDrop() { return rewardZombieDrop; },
    get saveManager() { return saveManager; },
    get selectEpicBoss() { return selectEpicBoss; },
    get state() { return state; },
    get syncEpicBossUi() { return syncEpicBossUi; },
    get tutorial() { return tutorial; },
    get walk() { return walk; },
    get world() { return world; },
    get zombieDefs() { return zombieDefs; },
    get zombies() { return zombies; },
  });

  // ---- item storage: retrieve a stored decoration back to a free placement ----
  // `retrieving` holds the stored item key being re-placed; while set, the next
  // valid placement consumes it (free) and exits placement mode.
  let retrieving: { key: string; instanceId: string } | null = null;

  // Place a decoration reward: enter placement mode; the placement below consumes
  // it from Received once dropped on a valid tile. Mirrors the storage-retrieve arm.
  let receiving: number | null = null;

  // The object currently being relocated by the Move tool (null = none). `flipped`
  // tracks its orientation so rotating mid-carry survives the drop.
  let carrying: { id: string; def: PlaceableDef; turn: number } | null = null;
  // The farm plot currently in hand (Move tool). Objects and plots are both carried
  // one at a time and never together, so picking one up always drops the other.
  let carryingPlot: { oc: number; or: number } | null = null;

  // Orientation for the placement ghost, remembered across taps so a whole fence run
  // can be laid facing the same way. One number covers both kinds of turning: 0/1 for
  // art that turns by mirroring, 0..3 for a piece with its own art per corner (the
  // road bends) — see turnArt.
  let placeTurn = 0;

  // Placed objects: carry, place, sell, store, layouts, taps: src/game/farmObjects.ts. The getters below hand it
  // main()'s live variables; see that module's Deps interface for what it touches.
  const {
    receivedDef, cancelCarry, rotateCurrent, canStoreObject, openObjectActionsFor,
    performEditTap, openMemorialFor, interactWithObject, inspectZombie, tapFarmer,
  } = createFarmObjects({
    get activePotId() { return activePotId; }, set activePotId(v) { activePotId = v; },
    get actor() { return actor; },
    get assets() { return assets; },
    get audio() { return audio; },
    get carrying() { return carrying; }, set carrying(v) { carrying = v; },
    get carryingPlot() { return carryingPlot; }, set carryingPlot(v) { carryingPlot = v; },
    get economy() { return economy; },
    get enqueueHarvestTarget() { return enqueueHarvestTarget; },
    get field() { return field; },
    get floatText() { return floatText; },
    get hud() { return hud; },
    get isNight() { return isNight; },
    get jobs() { return jobs; },
    get lanternOn() { return lanternOn; },
    get lanternTapEnabled() { return lanternTapEnabled; },
    get objectAliases() { return objectAliases; },
    get objectPurchases() { return objectPurchases; },
    get onlineFarm() { return onlineFarm; },
    get onlineGameplayBlocked() { return onlineGameplayBlocked; },
    get placeByName() { return placeByName; },
    get placeCatalog() { return placeCatalog; },
    get placeTurn() { return placeTurn; }, set placeTurn(v) { placeTurn = v; },
    get questBus() { return questBus; },
    get receiving() { return receiving; }, set receiving(v) { receiving = v; },
    get refreshArmyCap() { return refreshArmyCap; },
    get refreshShedCap() { return refreshShedCap; },
    get retrieving() { return retrieving; }, set retrieving(v) { retrieving = v; },
    get saveManager() { return saveManager; },
    get setLantern() { return setLantern; },
    get showPurchaseXp() { return showPurchaseXp; },
    get state() { return state; },
    get storedInstanceId() { return storedInstanceId; },
    get storedInstanceIds() { return storedInstanceIds; },
    get storedObjectIds() { return storedObjectIds; },
    get tryInstaGrow() { return tryInstaGrow; },
    get tutorial() { return tutorial; },
    get visiting() { return visiting; },
    get walk() { return walk; },
    get zombieDefs() { return zombieDefs; },
    get zombies() { return zombies; },
  });

  const beginWorldLongPress = (wx: number, wy: number, pointerId: number) => {
    cancelZombieLongPress();
    zombieLongPressActivated = false;
    const zombieCandidate = zombies.pick(wx, wy);
    const objectId = zombieCandidate || visiting ? null : field.objectAtPoint(wx, wy);
    const objectCandidate = objectId ? field.objectDefOf(objectId) : null;
    if (!zombieCandidate && (!objectId || !objectCandidate)) return;
    zombieLongPressTimer = setTimeout(() => {
      zombieLongPressTimer = null;
      if (pointerId !== pressPointerId || touchPinch || !dragging ||
          !isZombieHold(pressPointerType, TOUCH_ZOMBIE_HOLD_MS, moved)) return;
      zombieLongPressActivated = true;
      dragging = false;
      lastPlot = "";
      if (zombieCandidate) inspectZombie(zombieCandidate);
      else if (objectId && objectCandidate && field.objectDefOf(objectId) === objectCandidate)
        interactWithObject(objectId, objectCandidate);
    }, TOUCH_ZOMBIE_HOLD_MS);
  };

  // Stage pointer handlers: src/game/pointerInput.ts. The getters below hand it
  // main()'s live variables; see that module's Deps interface for what it touches.
  createPointerInput({
    get activePotId() { return activePotId; }, set activePotId(v) { activePotId = v; },
    get app() { return app; },
    get audio() { return audio; },
    get beginCancelStroke() { return beginCancelStroke; },
    get beginHarvestStroke() { return beginHarvestStroke; },
    get beginInstaGrowStroke() { return beginInstaGrowStroke; },
    get beginPlowStroke() { return beginPlowStroke; },
    get beginWorldLongPress() { return beginWorldLongPress; },
    get canStoreObject() { return canStoreObject; },
    get cancelPointerGesture() { return cancelPointerGesture; },
    get cancelStrokeActive() { return cancelStrokeActive; },
    get cancelStrokeCandidate() { return cancelStrokeCandidate; }, set cancelStrokeCandidate(v) { cancelStrokeCandidate = v; },
    get cancelStrokeLast() { return cancelStrokeLast; },
    get cancelTargetAtGlobal() { return cancelTargetAtGlobal; },
    get cancelZombieLongPress() { return cancelZombieLongPress; },
    get carrying() { return carrying; },
    get carryingPlot() { return carryingPlot; },
    get clampCamera() { return clampCamera; },
    get clearCancelStroke() { return clearCancelStroke; },
    get clearHarvestStroke() { return clearHarvestStroke; },
    get clearInstaGrowStroke() { return clearInstaGrowStroke; },
    get clearPlowStroke() { return clearPlowStroke; },
    get clearTouchToolStroke() { return clearTouchToolStroke; },
    get collectCancelStrokeSegment() { return collectCancelStrokeSegment; },
    get collectHarvestStrokeSegment() { return collectHarvestStrokeSegment; },
    get collectInstaGrowStrokeSegment() { return collectInstaGrowStrokeSegment; },
    get collectPlowStrokeSegment() { return collectPlowStrokeSegment; },
    get commitTouchCancelStroke() { return commitTouchCancelStroke; },
    get commitTouchHarvestStroke() { return commitTouchHarvestStroke; },
    get commitTouchInstaGrowStroke() { return commitTouchInstaGrowStroke; },
    get commitTouchPlowStroke() { return commitTouchPlowStroke; },
    get commitTouchToolStroke() { return commitTouchToolStroke; },
    get dragging() { return dragging; }, set dragging(v) { dragging = v; },
    get economy() { return economy; },
    get enqueueHarvestTarget() { return enqueueHarvestTarget; },
    get enqueueTool() { return enqueueTool; },
    get field() { return field; },
    get floatText() { return floatText; },
    get harvestStrokeActive() { return harvestStrokeActive; },
    get harvestStrokeCandidate() { return harvestStrokeCandidate; }, set harvestStrokeCandidate(v) { harvestStrokeCandidate = v; },
    get harvestStrokeLast() { return harvestStrokeLast; },
    get harvestTargetAt() { return harvestTargetAt; },
    get hoveredCrop() { return hoveredCrop; }, set hoveredCrop(v) { hoveredCrop = v; },
    get hud() { return hud; },
    get inspectZombie() { return inspectZombie; },
    get instaGrowStrokeActive() { return instaGrowStrokeActive; },
    get jobs() { return jobs; },
    get last() { return last; },
    get lastPlot() { return lastPlot; }, set lastPlot(v) { lastPlot = v; },
    get moved() { return moved; }, set moved(v) { moved = v; },
    get openMemorialFor() { return openMemorialFor; },
    get openObjectActionsFor() { return openObjectActionsFor; },
    get performEditTap() { return performEditTap; },
    get placeTurn() { return placeTurn; },
    get plantStrokeLast() { return plantStrokeLast; },
    get plowStrokeAnchor() { return plowStrokeAnchor; },
    get plowStrokeTargets() { return plowStrokeTargets; },
    get pressMaxDistance() { return pressMaxDistance; }, set pressMaxDistance(v) { pressMaxDistance = v; },
    get pressPointerId() { return pressPointerId; }, set pressPointerId(v) { pressPointerId = v; },
    get pressPointerType() { return pressPointerType; }, set pressPointerType(v) { pressPointerType = v; },
    get pressStart() { return pressStart; },
    get raidActive() { return raidActive; },
    get recordPause() { return recordPause; },
    get recordTouchPlantTile() { return recordTouchPlantTile; },
    get saveManager() { return saveManager; },
    get tapFarmer() { return tapFarmer; },
    get temporaryPanGesture() { return temporaryPanGesture; }, set temporaryPanGesture(v) { temporaryPanGesture = v; },
    get tileAt() { return tileAt; },
    get tileAtGlobal() { return tileAtGlobal; },
    get tileKey() { return tileKey; },
    get toWorld() { return toWorld; },
    get touchGestureTiles() { return touchGestureTiles; },
    get touchOutsideFarmPan() { return touchOutsideFarmPan; }, set touchOutsideFarmPan(v) { touchOutsideFarmPan = v; },
    get touchPinch() { return touchPinch; },
    get touchSelectStartTile() { return touchSelectStartTile; }, set touchSelectStartTile(v) { touchSelectStartTile = v; },
    get touchToolStartTile() { return touchToolStartTile; }, set touchToolStartTile(v) { touchToolStartTile = v; },
    get tutorial() { return tutorial; },
    get visiting() { return visiting; },
    get walk() { return walk; },
    get world() { return world; },
    get zombieLongPressActivated() { return zombieLongPressActivated; }, set zombieLongPressActivated(v) { zombieLongPressActivated = v; },
    get zombies() { return zombies; },
  });

  // Right-click anywhere on the farm opens the tool menu (and suppresses the
  // browser menu). It opens on Select, so the old right-click-to-cancel reflex is
  // still one Enter away; the wheel scrolls to anything else.
  let toolWheel: ToolWheelHandle | null = null;
  const closeToolWheel = () => { toolWheel?.close(); toolWheel = null; };
  // Equip a tool without the toolbar's toggle behaviour: choosing the tool you are
  // already holding, from a menu, must keep it — not silently unequip it.
  const equipTool = (m: Mode) => { if (hud.mode !== m) hud.setMode(m); };
  const toolWheelItems = (): ToolWheelItem[] => {
    // The rotate row is context-sensitive here for the same reason the toolbar button
    // and the 3 key are: with something in hand, all three turn THAT. See rotateRowFor.
    const held = heldObjectName(hud.mode, hud.placing?.name, carrying?.def.name);
    const rotate = rotateRowFor(held);
    const rotateRow: ToolWheelItem = held
      ? { ...rotate, icon: "button_rotate.png", hint: "3", onPick: () => rotateCurrent() }
      : { ...rotate, icon: "button_rotate.png", hint: "3",
          active: hud.mode === "rotate", onPick: () => equipTool("rotate") };
    return [
      { id: "walk", label: "Select", icon: "button_multitool.png", hint: "1",
        active: hud.mode === "walk", onPick: () => equipTool("walk") },
      { id: "move", label: "Move", icon: "button_move.png", hint: "2",
        active: hud.mode === "move", onPick: () => equipTool("move") },
      rotateRow,
      { id: "till", label: "Plow", icon: "button_plow.png", hint: "4",
        active: hud.mode === "till", onPick: () => equipTool("till") },
      { id: "remove", label: "Remove", icon: "button_sell.png", hint: "5",
        active: hud.mode === "remove", onPick: () => equipTool("remove") },
      { id: "store", label: "Store", icon: "button_storage.png", hint: "6",
        active: hud.mode === "store", onPick: () => equipTool("store") },
      { id: "plant", label: "Plant…", icon: "button_plant.png", hint: "P",
        active: hud.mode === "plant",
        onPick: () => hud.openPlantMenu((cfg) => hud.setPlanting(cfg)) },
    ];
  };
  // A tap that opens a panel must not also click what the panel put under the finger.
  installGhostClickGuard(app.canvas);
  app.canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (tutorial.active || visiting || raidActive) return;
    // Touch long-press already means "inspect"; a phone gets the × cancel button
    // instead, so never let a synthesized contextmenu open the menu there.
    if (isTouchPointer(pressPointerType)) return;
    if (toolWheel) { closeToolWheel(); return; }
    // Settings → Controls picks what right-click means: the tool menu (default) or
    // the older reflex of jumping straight back to the Select tool. Read per event
    // so a change in Settings applies to the very next right-click. A panel standing
    // over the farm closes first in either mode.
    if (getRightClickMode() === "select") { hud.cancelFromRightClick(); return; }
    if (hud.closeTopOverlay()) return;
    toolWheel = openToolWheel(hud.el, {
      x: e.clientX, y: e.clientY, items: toolWheelItems(),
      onSound: () => audio.play("menuClick"),
      onClose: () => { toolWheel = null; },
    });
  });

  // Hide the tool cursor when switching tools (and drop any carried object);
  // next pointer move re-shows the right cursor.
  hud.onModeChange = () => {
    clearPlowStroke();
    field.clearTillSelection();
    field.hideCursor();
    field.setObjectHighlight(null);
    zombies.clearSelection();
    cancelCarry();
    // Leaving placement drops a pending retrieve / Received placement — and so does
    // switching WHAT is being placed, which is the same abandonment by another route:
    // the Market calls setPlacing with a new def without ever leaving "place" mode.
    // See placementArming.ts for what an arming spent on the wrong def destroys.
    const armedReward = receiving === null ? undefined : receivedDef(state.received[receiving] ?? "");
    if (!armingSurvives(hud.mode, hud.placing?.key, retrieving?.key)) retrieving = null;
    if (!armingSurvives(hud.mode, hud.placing?.key, armedReward?.key)) receiving = null;
    if (hud.mode !== "place") placeTurn = 0; // and reset the ghost orientation
  };
  hud.onTemporaryPanChange = () => {
    clearPlowStroke();
    field.clearTillSelection();
    field.hideCursor();
    field.setObjectHighlight(null);
    hoveredCrop = null;
    hud.showCropHover(null);
  };

  window.addEventListener("resize", recenter);

  // ---- game loop ----
  // Persistent combine-timer bar that floats over the placed Zombie Pot while a
  // combine runs (offline-safe: it reflects the pot's absolute finish time).
  type PotBarView = { bar: Container; fill: Graphics; label: Text };
  const potBars = new Map<string, PotBarView>();
  const makePotBar = (): PotBarView => {
    const bar = new Container();
    bar.visible = false;
    const fill = new Graphics();
    const label = new Text({
      text: "",
      style: {
        fontFamily: "system-ui, sans-serif", fontSize: 12, fontWeight: "700",
        fill: 0xffffff, stroke: { color: 0x0a1406, width: 3 },
      },
    });
    const W = 88, H = 16, PAD = 2;
    const bg = new Graphics();
    bg.roundRect(-W / 2, -H / 2, W, H, 4)
      .fill({ color: 0x1a1a24, alpha: 0.9 })
      .stroke({ width: 2, color: 0x05050a });
    fill.roundRect(0, 0, W - 2 * PAD, H - 2 * PAD, 3).fill({ color: 0x8ad14a });
    fill.position.set(-W / 2 + PAD, -H / 2 + PAD);
    fill.scale.x = 0;
    label.anchor.set(0.5, 0.5);
    bar.addChild(bg, fill, label);
    field.labelLayer.addChild(bar);
    return { bar, fill, label };
  };

  // requestAnimationFrame normally stops in a hidden tab. Keep the small farm-job
  // pipeline alive on a coarse timer so plant commands reach the authoritative
  // server near their logical completion time instead of being held until the tab
  // is visible again. Browsers may throttle this timer (which is fine because the
  // elapsed-time replay closes the gap), and fully suspended tabs still catch up
  // through the visibility handler below.
  window.setInterval(() => {
    if (document.hidden) advanceFarmJobsToNow(true);
  }, 1000);

  // Watch the live session's TTL on WALL clock, which is the one thing the fight
  // itself cannot see (its dt is clamped per frame and stops entirely while hidden).
  // Checked from the ticker on purpose: the first frame after the player comes back
  // is exactly the moment they need to hear that the session ran out while away.
  const checkRaidExpiry = () => {
    if (!raidActive || raidExpiresAt == null) return;
    const expiry = invasionExpiryState(raidExpiresAt, Date.now());
    if (expiry === raidExpiryAnnounced) return;
    raidExpiryAnnounced = expiry;
    const message = invasionExpiryMessage(expiry, raidExpiresAt - Date.now());
    if (message) hud.showToast(message, 8000);
  };

  app.ticker.add((ticker) => {
    const dt = Math.min(ticker.deltaMS / 1000, 0.05);
    if (raidScene) raidScene.update(dt); // live battle drives itself
    checkRaidExpiry();
    advanceFarmJobsToNow(); // wall-clock-safe queued work + farmer movement
    // While a battle owns the screen the farm world is fully hidden, so every
    // visual update below (depth sorts, rig posing, occlusion masks, the night
    // light-map render) would be discarded work. Crop growth is wall-clock based,
    // so the first frame after the raid snaps everything to its true state.
    if (raidActive) return;
    const modalOpen = !!hud.el.querySelector(".panelbg, .mkt-bg, .st-bg, .pm-bg");
    if (modalOpen && hoveredCrop) {
      hoveredCrop = null;
      hud.showCropHover(null);
    }
    if (!modalOpen && cameraKeys.size) {
      const speed = 520 * dt;
      const dx = (cameraKeys.has("a") ? speed : 0) - (cameraKeys.has("d") ? speed : 0);
      const dy = (cameraKeys.has("w") ? speed : 0) - (cameraKeys.has("s") ? speed : 0);
      if (dx || dy) {
        world.position.x += dx;
        world.position.y += dy;
        clampCamera();
      }
    }
    cropHoverRefresh -= dt;
    if (hoveredCrop && cropHoverRefresh <= 0) {
      hud.showCropHover(
        field.cropInfoAt(hoveredCrop.col, hoveredCrop.row) ??
          field.treeInfoAtPoint(hoveredCrop.wx, hoveredCrop.wy),
        hoveredCrop.x,
        hoveredCrop.y,
      );
      cropHoverRefresh = 0.25;
    }
    for (let i = bossTokenFx.length - 1; i >= 0; i--) {
      const fx = bossTokenFx[i];
      fx.age += dt;
      const rise = Math.min(1, fx.age / 0.42);
      const easedRise = 1 - Math.pow(1 - rise, 3);
      // Back-ease scale supplies the slight "harvested zombie" pop/settle.
      const back = 1.70158;
      const scale = rise < 1
        ? 1 + (back + 1) * Math.pow(rise - 1, 3) + back * Math.pow(rise - 1, 2)
        : 1;
      fx.view.scale.set(Math.max(0.16, scale));
      fx.view.position.set(fx.x, fx.y + 10 - 62 * easedRise - (rise === 1 ? Math.sin((fx.age - 0.42) * 7) * 2 : 0));
      const pulse = 1 + Math.sin(fx.age * 10) * 0.06;
      fx.glow.scale.set(pulse);
      fx.glow.alpha = 0.82 + Math.sin(fx.age * 10) * 0.12;
      if (fx.age > 1.25) fx.view.alpha = Math.max(0, 1 - (fx.age - 1.25) / 0.4);
      if (fx.age < 1.65) continue;
      fx.view.destroy({ children: true });
      bossTokenFx.splice(i, 1);
    }
    petActor?.update(dt, actor.container.x, actor.container.y);
    // A pet whose pen is not on the farm (never bought, or put in storage) hides.
    const pens = field.petPens();
    const insideByPen = new Map<string, Container[]>();
    for (const { pet, pen } of penPetActors) {
      const home = pens[pen];
      pet.container.visible = !!home;
      if (!home) continue;
      pet.updateInPen(dt, home.bounds);
      const inside = insideByPen.get(home.id);
      if (inside) inside.push(pet.container);
      else insideByPen.set(home.id, [pet.container]);
    }
    zombies.update(dt);
    zombies.setInvasionReady(!raidActive && raids.cooldownRemaining() <= 0);
    field.updatePetPenOcclusion(insideByPen);
    // What the camera can see, in world coordinates. The Sakura skin's falling
    // blossom is seeded across this rather than across the farm, so its on-screen
    // density stays the same however much land you own and however far you zoom.
    const viewTL = world.toLocal({ x: 0, y: 0 });
    const viewBR = world.toLocal({ x: app.screen.width, y: app.screen.height });
    field.setViewBounds(viewTL.x, viewTL.y, viewBR.x, viewBR.y);
    field.update(dt);
    // Farmer's lantern light follows the lamp carried in his hand, only at night.
    if (isNight) {
      const { x: lx, y: ly } = actor.lanternWorldPosition();
      lanternInner.position.set(lx, ly);
      lanternOuter.position.set(lx, ly);
      // Rebuild the light-map (dark mask with the lights erased into it) and lay it
      // over the farm. Runs before the automatic stage render (lower ticker priority),
      // so the map the display sprite shows is this frame's.
      night.update(app.renderer, world);
    }
    // Each physical Zombie Pot owns its own job and progress bar.
    const placedPotIds = new Set(field.zombiePotIds());
    for (const [id, view] of potBars) {
      if (placedPotIds.has(id)) continue;
      field.labelLayer.removeChild(view.bar);
      view.bar.destroy({ children: true });
      potBars.delete(id);
    }
    for (const potId of placedPotIds) {
      const pot = zombies.potFor(potId);
      // The pot itself shows what it is doing: lid clamped on while the combine
      // cooks, the new zombie's arm out once it is done (source art, one tile per
      // state). Cheap to call every frame — it only repaints on a state change.
      field.setObjectWork(potId, pot.busy ? (pot.ready ? "ready" : "busy") : null);
      let view = potBars.get(potId);
      if (!view) { view = makePotBar(); potBars.set(potId, view); }
      const wp = field.objectWorkPoint(potId);
      view.bar.visible = !!wp && pot.busy;
      if (!wp || !pot.busy) continue;
      view.bar.position.set(wp.x, wp.y - 92);
      view.fill.scale.x = pot.ready ? 1 : pot.progress();
      const secs = Math.ceil(pot.remainingMs() / 1000);
      view.label.text = pot.ready ? "Ready!" : secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m`;
    }
    // animate floating popups (rise + fade)
    for (let i = floats.length - 1; i >= 0; i--) {
      const f = floats[i];
      if (f.delay > 0) {
        f.delay -= dt;
        if (f.delay > 0) continue;
        f.view.visible = true;
      }
      f.ttl -= dt;
      f.view.y -= 26 * dt;
      f.view.alpha = Math.min(1, f.ttl);
      if (f.ttl <= 0) {
        world.removeChild(f.view);
        floats.splice(i, 1);
        // Back to the pool for the next popup; only the overflow is really destroyed.
        if (floatPool.length < FLOAT_POOL_MAX) floatPool.push(f);
        else f.view.destroy({ children: true });
      }
    }
    for (let i = harvestFx.length - 1; i >= 0; i--) {
      const fx = harvestFx[i];
      fx.age += dt;
      const p = Math.min(1, fx.age / 1.05);
      const eased = 1 - Math.pow(1 - p, 3);
      fx.view.position.set(
        fx.x + fx.dx * p + Math.sin(p * Math.PI) * Math.sign(fx.dx || 1) * 5,
        fx.y - fx.rise * eased,
      );
      fx.view.rotation += fx.spin * dt;
      fx.view.scale.set(fx.baseScale * (1 + p * 0.32));
      fx.view.alpha = p < 0.68 ? 1 : 1 - (p - 0.68) / 0.32;
      if (p < 1) continue;
      fx.view.destroy();
      harvestFx.splice(i, 1);
    }
  });

  // When the tab returns to the foreground after being backgrounded, the render loop
  // has been throttled/paused so on-screen crop growth is stale until the next frame.
  // Growth itself is wall-clock based (Field derives crop age from plantedAt), so a
  // single update(0) snaps every crop to its true current stage right away instead of
  // waiting on the first (possibly delayed) rAF tick, then we persist the fresh state.
  document.addEventListener("visibilitychange", () => {
    // Settle the job clock on both edges. On hide this captures the final sliver
    // after the last frame; on show it consumes the entire suspended interval.
    advanceFarmJobsToNow(true);
    if (document.hidden) {
      // Save after catch-up, not before it. Mobile browsers may freeze the page
      // before a debounced state-change timer gets another chance to run.
      saveManager.flushCritical();
      return;
    }
    field.update(0);
    saveManager.save();
  });
  window.addEventListener("pagehide", () => {
    advanceFarmJobsToNow(true);
    field.update(0);
    saveManager.flushCritical();
  });
  window.addEventListener("focus", () => advanceFarmJobsToNow(true));

  // Operator announcements (server/scripts/announce.mjs): shown once per device, one at a
  // time, whenever the player is not mid-raid, in the tutorial, visiting a friend or looking
  // at another dialog. An offline build has no service to ask, so it neither checks nor
  // offers the Settings row.
  if (api.isConfigured()) {
    const announcements = startAnnouncementWatcher({
      show: (announcement, index, total) => openAnnouncement(hud.el, announcement, index, total),
      isBusy: () => raidActive || tutorial.active || visiting || !!hud.el.querySelector(".panelbg"),
    });
    hud.onOpenAnnouncements = () => {
      void announcements.refresh().then((list) => openAnnouncementHistory(hud.el, list));
    };
  }

  // Live game-state handle + mutation helpers for local testing (instant raids,
  // boost grants, zombie spawning, placement, combine, raid wins). DEV BUILDS
  // ONLY: `import.meta.env.DEV` is statically false in production, so Vite
  // tree-shakes this entire object — and the helpers it closes over — out of the
  // shipped bundle. It was never a security boundary (a determined player can edit
  // browser state regardless), but it must not be handed to every player. Real
  // integrity comes from server-side validation/authority.
  if (import.meta.env.DEV) (window as any).ZF = { app, world, field, actor, walk, zombies, state, hud, jobs, audio, save: saveManager, quests, questBus, periodicQuests, raids, screenToGrid, CARROT,
    placeables: placeCatalog,
    boosts: boostCatalog,
    // Seed/zombie-crop configs by key, so a test can plant one without the menu.
    crops: catalog,
    // Instantly resolve a raid for testing (e.g. ZF.runRaid(1) with 8+ zombies).
    runRaid: (id: number) => raids.start(id, raids.partyView().defaultSelectedIds),
    // Grant a boost for testing (e.g. ZF.giveBoost("instaGrow", 3)).
    giveBoost: (key: string, n = 1) => state.addBoost(key, n),
    // Mark a tier boss beaten so its abilities unlock across the roster.
    winRaid: (tier: number) => state.completeRaid(String(tier)),
    // Grow the farm as the Farm Size upgrade does, so the surroundings (backdrop,
    // camera bounds, scenery ring, and the road laid across it) rebuild for the new
    // size. The ring's extents are derived from those bounds, so this is the only
    // honest way to check them at 40/50/60/70 without buying four upgrades.
    growFarm: (size: number) => {
      field.resizeAuthoritative(size, size);
      syncWorldToFarm();
      clampCamera();
      return { w: field.w, h: field.h };
    },
    // Debug: place a catalog object by key (loads its texture first).
    place: async (key: string, oc: number, or: number) => {
      const def = placeCatalog.get(key);
      if (!def) return null;
      await ensureObjectTextures(assets, def);
      return field.placeObject(def, oc, or);
    },
    // Debug: spawn a zombie of `key` carrying mutation mask `mask` (bit OR), for
    // testing mutation rendering. e.g. ZF.spawnMutant("ZombieActorRegularTier1", 2|64).
    spawnMutant: (key: string, mask: number) =>
      zombies.spawn(key, walk.tile.col, walk.tile.row, mask),
    // Zombie Pot: start combining two owned zombies by id (needs a placed Zombie
    // Pot). e.g. ZF.combine("z1","z2"). Returns whether it started.
    combine: (idA: string, idB: string) => {
      return zombies.combine(idA, idB);
    },
    // Collect a finished combine beside the Pot (or into storage if capped).
    collectCombine: () => {
      const pending = zombies.combinePot.pending;
      const combined = pending ? combinedPotSubjects(pending) : null;
      const at = zombies.objectArrivalTile(field.zombiePotId());
      const z = zombies.collectCombine(at.col, at.row);
      if (z) {
        if (combined?.subject) {
          questBus.post(QuestEvent.CombinerCombined, combined.subject, 1, combined.aliases);
        }
        questBus.post(QuestEvent.CombinerCollected, z.typeName, 1, unitSubjectAliasesOf(z));
        if (!pending || isCombinePromotion(z.key, pending.keyA, pending.keyB)) {
          questBus.post(QuestEvent.CombinerHarvested, z.typeName, 1, unitSubjectAliasesOf(z));
        }
      }
      return z;
    },
    // Inspect the running combine: { busy, ready, remainingMs, pending }.
    potStatus: () => ({
      busy: zombies.combinePot.busy,
      ready: zombies.combineReady,
      remainingMs: zombies.combinePot.remainingMs(),
      pending: zombies.combinePot.pending,
    }),
    // Guided tutorial: the controller + dev controls.
    tutorial,
    tut: {
      start: () => tutorial.restart(),
      goto: (n: number) => tutorial.jumpTo(n as TutStep),
      reset: () => tutorial.clearPersisted(),
      steps: TutStep,
    } };
  // eslint-disable-next-line no-console
  console.log(`field ${field.w}x${field.h} ready`);

  // Game is fully built behind the boot overlay — fill the bar and flip it to
  // "Click to Start". Once that signed-in player dismisses the overlay, offer
  // fullscreen on supported mobile browsers. This callback timing prevents the
  // prompt from covering the loading art, while its dedicated top layer keeps it
  // above the tutorial and any writer/device-lock dialog already on the HUD.
  const offerMobileFullscreen = () =>
    offerFullscreenPrompt(hud, isMobile(), onlineFarm);
  if (boot) boot.ready(() => {
    // Use the explicit "Click to Start" gesture to satisfy browser/PWA media
    // policies. Constructor autoplay is only a best-effort early attempt.
    audio.resumeFromGesture();
    offerMobileFullscreen();
  });
  else offerMobileFullscreen();
}

main().catch((err) => {
  console.error(err);
  boot?.fail(); // drop the start screen so the error below is visible
  const hud = document.getElementById("hud");
  if (hud) hud.innerHTML = `<b style="color:#ffb0b0">Error:</b> ${err}`;
});
