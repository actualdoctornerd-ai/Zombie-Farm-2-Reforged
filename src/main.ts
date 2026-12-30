import { initLanguage, msg as trMsg, html as trHtml, t as tr } from "./i18n";
import { Application, Assets, Container, Point, Sprite, Texture, TilingSprite } from "pixi.js";
import { wheelZoomFactor } from "./wheelZoom";
// Patch Pixi's renderer to use no-eval polyfills for its shader/UBO/uniform/particle
// codegen (it otherwise uses `new Function`, which the production CSP's script-src
// blocks — no 'unsafe-eval'). Side-effect import; must run before `new Application()`.
// pixi.js lists ./lib/unsafe-eval/init.* under "sideEffects", so it survives bundling.
import "pixi.js/unsafe-eval";
import { loadAssets, ensureObjectTexture, PlaceableDef } from "./assets";
import { surroundingsTheme } from "./surroundings";
import { armingSurvives } from "./placementArming";
import { armyCapacityOf, BASE_ARMY_MAX } from "./armyCapacity";
import { farmLifeForce } from "./lifeForce";
import { shedCapacityOf } from "./shedCapacity";
import { accountEndlessPerks, onAccountEndlessPerks, setAccountEndlessBestTier } from "./raid/endlessPerks";
import { Field } from "./Field";
import { PetActor } from "./PetActor";
import { SPEED_PX } from "./WalkController";
import { ZombieField } from "./zombie/ZombieField";
import { snapshotFallen } from "./zombie/memorial";
import { GameState } from "./GameState";
import { ensureLocalStoredIds } from "./storedObjectOwnership";
import { Hud } from "./hud";
import { JobSystem } from "./JobSystem";
import { AudioManager } from "./audio";
import { SaveManager } from "./save/SaveManager";
import * as profiles from "./save/profiles";
import * as api from "./net/api";
import * as auth from "./net/auth";
import { requireAuth } from "./net/gate";
import { getVisitTarget, exitVisit, clearVisitTarget } from "./net/visit";
import { EconomyClient } from "./net/economy";
import { QuestBus } from "./quest/events";
import { RaidScene } from "./raid/RaidScene";
import type { InvasionExpiryState } from "./raid/sessionExpiry";
import { TILE_H } from "./iso";
import { DEFAULT_FARM_BACKGROUND, getFrameRate, getFarmBackground, isFarmBackground, setFarmBackground, type FarmBackground, getDayNightMode, type DayNightMode, getFarmerLantern, getFarmerLanternTap } from "./prefs";
import { requestPersistentStorage } from "./storagePersistence";
import { BASE } from "./base";
import { TutorialController } from "./tutorial/TutorialController";
import { TUTORIAL_GROW_BOOST, TUTORIAL_GROW_USES, TUTORIAL_PLOTS } from "./tutorial/freshFarm";
import { initPlatform, isMobile } from "./platform";
import { initPwa } from "./pwa";
import { initDiagnostics, recordDiagnostic } from "./diagnostics";
import { crumb } from "./breadcrumbs";
import { watchRenderer } from "./rendererDiagnostics";
import { BUILD_ID } from "./version";
import { isZombieHold, TOUCH_ZOMBIE_HOLD_MS } from "./touchInput";
import type { HarvestTarget } from "./harvestStroke";
import type { CancelTarget } from "./cancelStroke";
import { MutationPortraits } from "./zombie/mutationPortrait";
import { configureMutationVisibilityScope } from "./zombie/mutationVisibility";
import { DR_GROUNDHOG, epicBossById } from "./epicBoss/catalog";
import { EpicBossManager } from "./epicBoss/EpicBossManager";
import { harvestDropsEpicBossToken } from "./epicBoss/favoriteCrops";
import { offerFullscreenPrompt } from "./ui/panels/fullscreenPrompt";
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
import { createDevHandle } from "./game/devHandle";
import { createGameLoop } from "./game/gameLoop";
import { createSocialHooks } from "./game/socialHooks";
import { createProfileHooks } from "./game/profileHooks";
import { createInvasionHooks } from "./game/invasionHooks";
import { createZombiePotHooks } from "./game/zombiePotHooks";
import { createZombieRosterHooks } from "./game/zombieRosterHooks";
import { createMarketHooks } from "./game/marketHooks";
import { createBoosts } from "./game/boosts";
import { createQuestWiring } from "./game/questWiring";
import { createFloatingPopups } from "./game/floatingPopups";
import { createCamera } from "./game/camera";
import { createNightLighting } from "./game/nightLighting";
import { createFarmerActors } from "./game/farmerActors";
import { createToolWheel } from "./game/toolWheel";
import { createFarmerWardrobe } from "./game/farmerWardrobe";
import { createLevelUps } from "./game/levelUps";
import { createSettingsHooks } from "./game/settingsHooks";
import { createEdgeScroll } from "./game/edgeScroll";
import { createDiagnosticsReport } from "./game/diagnosticsReport";
import { createCatalogs } from "./game/catalogs";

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
    localize(translate: (source: string) => string): void;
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
  await initLanguage();
  document.title = tr("Zombie Farm Reforged");
  boot?.localize(tr);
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
  app.ticker.maxFPS = Number(getFrameRate());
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

  // catalogs.ts: crop, zombie, object and boost catalogs, plus quest subject aliases.
  const { catalog, zombieDefs, unitSubjectAliasesOf, combinedPotSubjects, zombieHarvestFailsLocally, offlineHarvestMutation, placeCatalog, placeByName, objectAliases, boostCatalog } = createCatalogs({
    get assets() { return assets; },
    get fmtTime() { return fmtTime; },
    get hud() { return hud; },
    get state() { return state; },
    get tutorial() { return tutorial; },
    get zombies() { return zombies; },
  });
  for (const b of assets.boosts) boostCatalog.set(b.key, b);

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

  // levelUps.ts: The level-up popup: what each new level unlocks, queued while a raid or dialog is up.
  const { presentLevelUp } = createLevelUps({
    get assets() { return assets; },
    get audio() { return audio; },
    get hud() { return hud; },
    get onlineFarm() { return onlineFarm; },
    get pendingLevelUp() { return pendingLevelUp; }, set pendingLevelUp(v) { pendingLevelUp = v; },
    get raidActive() { return raidActive; },
    get state() { return state; },
  });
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

  let petActor: PetActor | null = null;

  // Each occupant remembers which pen it belongs to (its slot group, petPens.ts).
  let penPetActors: { pet: PetActor; pen: number }[] = [];

  // The one head bonus that moves the farmer rather than the farm (the ninja masks,
  // +25%). Keyed off the BONUS head, not the worn one, so a pinned ninja keeps paying
  // while another head is on show — the same rule every other head bonus follows.
  let appliedSpeedHead = -1;

  // farmerActors.ts: the farmer's look and speed, the following pet and the Pet Pen pets.
  const { actor, applyFarmerAppearance, start, walk } = createFarmerActors({
    get assets() { return assets; },
    get field() { return field; },
    get penPetActors() { return penPetActors; }, set penPetActors(v) { penPetActors = v; },
    get petActor() { return petActor; }, set petActor(v) { petActor = v; },
    get state() { return state; },
  });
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

  // nightLighting.ts: the night mask, the farmer's lantern and the day/night mode.
  const { night, lanternInner, lanternOuter, setNight, setLantern } = createNightLighting({
    get actor() { return actor; },
    get app() { return app; },
    get dayNightMode() { return dayNightMode; }, set dayNightMode(v) { dayNightMode = v; },
    get dressBackdrop() { return dressBackdrop; },
    get duskShown() { return duskShown; },
    get field() { return field; },
    get hud() { return hud; },
    get isNight() { return isNight; }, set isNight(v) { isNight = v; },
    get lanternOn() { return lanternOn; }, set lanternOn(v) { lanternOn = v; },
    get lanternTapEnabled() { return lanternTapEnabled; }, set lanternTapEnabled(v) { lanternTapEnabled = v; },
    get sceneryLights() { return sceneryLights; },
    get state() { return state; },
    get wantDusk() { return wantDusk; },
    get world() { return world; },
  });

  // camera.ts: zoom, backdrop fitting, clamping, keyboard panning and wheel zoom.
  const { syncWorldToFarm, dressBackdrop, clampCamera, recenter, cameraKeys, zoomAt } = createCamera({
    get BG_GAP_TILES() { return BG_GAP_TILES; },
    get app() { return app; },
    get assets() { return assets; },
    get audio() { return audio; },
    get background() { return background; },
    get boundB() { return boundB; }, set boundB(v) { boundB = v; },
    get boundL() { return boundL; }, set boundL(v) { boundL = v; },
    get boundR() { return boundR; }, set boundR(v) { boundR = v; },
    get boundT() { return boundT; }, set boundT(v) { boundT = v; },
    get buildFoliage() { return buildFoliage; },
    get duskShown() { return duskShown; }, set duskShown(v) { duskShown = v; },
    get field() { return field; },
    get groundFill() { return groundFill; },
    get growFarScenery() { return growFarScenery; },
    get hud() { return hud; },
    get reachB() { return reachB; }, set reachB(v) { reachB = v; },
    get skyExtension() { return skyExtension; },
    get start() { return start; },
    get surroundings() { return surroundings; }, set surroundings(v) { surroundings = v; },
    get wantDusk() { return wantDusk; },
    get world() { return world; },
  });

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

  // floatingPopups.ts: pooled "+31g" texts, purchase XP, harvest icons, boss token pops.
  const { floats, FLOAT_POOL_MAX, floatPool, floatText, showPurchaseXp, harvestFx, popHarvestIcon, bossTokenFx, popBossToken } = createFloatingPopups({
    get assets() { return assets; },
    get feedbackIcons() { return feedbackIcons; },
    get field() { return field; },
    get hud() { return hud; },
    get world() { return world; },
  });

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
  let startFestiveOwlOffline: (() => void) | null = null;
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
      || !harvestDropsEpicBossToken(def.id, crop)) return false;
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
      currency === "gold" ? tr("Not enough coins.") : trMsg`Not enough brains (need ${needed}).`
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

  // questWiring.ts: story and periodic quests, the quest-complete queue, zombie rewards.
  const { flushQuestCompletions, grantEarnedZombie, rewardZombieDrop, quests, periodicQuests } = createQuestWiring({
    get assets() { return assets; },
    get economy() { return economy; },
    get field() { return field; },
    get hud() { return hud; },
    get onlineFarm() { return onlineFarm; },
    get questBus() { return questBus; },
    get raidActive() { return raidActive; },
    get startFestiveOwlOffline() { return startFestiveOwlOffline; },
    get refreshQuestGauges() { return refreshQuestGauges; }, set refreshQuestGauges(v) { refreshQuestGauges = v; },
    get state() { return state; },
    get walk() { return walk; },
    get zombieDefs() { return zombieDefs; },
    get zombies() { return zombies; },
  });

  // boosts.ts: buying and using consumable boosts, insta-grow, gift limits.
  const { onlineGameplayBlocked, GROW_BOOST_KEY, growBoostDef, instaGrowTargetAtWorld, applyInstaGrowTarget, tryInstaGrow } = createBoosts({
    get assets() { return assets; },
    get audio() { return audio; },
    get boostCatalog() { return boostCatalog; },
    get economy() { return economy; },
    get field() { return field; },
    get floatText() { return floatText; },
    get grantEarnedZombie() { return grantEarnedZombie; },
    get hud() { return hud; },
    get offlineHarvestMutation() { return offlineHarvestMutation; },
    get onCropHarvested() { return onCropHarvested; },
    get onlineFarm() { return onlineFarm; },
    get popHarvestIcon() { return popHarvestIcon; },
    get questBus() { return questBus; },
    get saveManager() { return saveManager; },
    get state() { return state; },
    get tutorial() { return tutorial; },
    get unitSubjectAliasesOf() { return unitSubjectAliasesOf; },
    get walk() { return walk; },
    get zombieDefs() { return zombieDefs; },
    get zombieHarvestFailsLocally() { return zombieHarvestFailsLocally; },
    get zombies() { return zombies; },
  });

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
  saveManager.onStorageError = (message) => hud.showToast(tr(message));

  // diagnosticsReport.ts: storage-error toasts and the diagnostics report's online state.
  createDiagnosticsReport({
    get audio() { return audio; },
    get economy() { return economy; },
    get hud() { return hud; },
  });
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

  // farmerWardrobe.ts: The farmer's heads, bodies and pets: equipping and buying them.
  createFarmerWardrobe({
    get economy() { return economy; },
    get hud() { return hud; },
    get showPurchaseXp() { return showPurchaseXp; },
    get state() { return state; },
    get visiting() { return visiting; },
  });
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
      visitError === "not_friends" ? tr("You're no longer friends with that player.")
        : visitError === "no_save" ? tr("That player hasn't started a farm yet.")
        : tr("Couldn't open that farm right now.")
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

  // marketHooks.ts: Market purchases, the shed's look, building upgrades, Farm Size, climates.
  const { upgradeBuilding } = createMarketHooks({
    get assets() { return assets; },
    get audio() { return audio; },
    get clampCamera() { return clampCamera; },
    get economy() { return economy; },
    get field() { return field; },
    get floatText() { return floatText; },
    get hud() { return hud; },
    get objectAliases() { return objectAliases; },
    get onlineGameplayBlocked() { return onlineGameplayBlocked; },
    get placeCatalog() { return placeCatalog; },
    get questBus() { return questBus; },
    get quests() { return quests; },
    get receiving() { return receiving; }, set receiving(v) { receiving = v; },
    get refreshShedCap() { return refreshShedCap; },
    get retrieving() { return retrieving; }, set retrieving(v) { retrieving = v; },
    get saveManager() { return saveManager; },
    get showPurchaseXp() { return showPurchaseXp; },
    get state() { return state; },
    get syncWorldToFarm() { return syncWorldToFarm; },
    get visiting() { return visiting; },
    get zombies() { return zombies; },
  });

  // Center the camera on a world point (used to locate a zombie from the roster).
  const centerOn = (x: number, y: number) => {
    world.pivot.set(x, y);
    recenter();
  };

  // zombieRosterHooks.ts: the Zombies menu, both Almanacs, the Mausoleum upgrade, Zombie Teams.
  createZombieRosterHooks({
    get assets() { return assets; },
    get audio() { return audio; },
    get catalog() { return catalog; },
    get centerOn() { return centerOn; },
    get economy() { return economy; },
    get field() { return field; },
    get floatText() { return floatText; },
    get hud() { return hud; },
    get onlineGameplayBlocked() { return onlineGameplayBlocked; },
    get placeCatalog() { return placeCatalog; },
    get saveManager() { return saveManager; },
    get state() { return state; },
    get upgradeBuilding() { return upgradeBuilding; },
    get zombieDefs() { return zombieDefs; },
    get zombies() { return zombies; },
  });
  let activePotId: string | null = null;

  // zombiePotHooks.ts: the Zombie Pot: status, insta-grow, combine and collect.
  createZombiePotHooks({
    get activePotId() { return activePotId; },
    get audio() { return audio; },
    get combinedPotSubjects() { return combinedPotSubjects; },
    get economy() { return economy; },
    get field() { return field; },
    get floatText() { return floatText; },
    get growBoostDef() { return growBoostDef; },
    get hud() { return hud; },
    get onlineGameplayBlocked() { return onlineGameplayBlocked; },
    get openObjectActionsFor() { return openObjectActionsFor; },
    get questBus() { return questBus; },
    get saveManager() { return saveManager; },
    get state() { return state; },
    get unitSubjectAliasesOf() { return unitSubjectAliasesOf; },
    get zombies() { return zombies; },
  });

  // invasionHooks.ts: the RaidManager, raid cards and status, and Epic Boss events.
  const { raids, selectEpicBoss, epicLootArt, syncEpicBossUi } = createInvasionHooks({
    get assets() { return assets; },
    get audio() { return audio; },
    get economy() { return economy; },
    get epicBoss() { return epicBoss; }, set epicBoss(v) { epicBoss = v; },
    get field() { return field; },
    get grantEarnedZombie() { return grantEarnedZombie; },
    get hud() { return hud; },
    get startFestiveOwlOffline() { return startFestiveOwlOffline; }, set startFestiveOwlOffline(v) { startFestiveOwlOffline = v; },
    get lureEpicBossOffline() { return lureEpicBossOffline; }, set lureEpicBossOffline(v) { lureEpicBossOffline = v; },
    get onlineFarm() { return onlineFarm; },
    get quests() { return quests; },
    get saveManager() { return saveManager; },
    get state() { return state; },
    get zombieDefs() { return zombieDefs; },
    get zombies() { return zombies; },
  });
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

  // profileHooks.ts: local save profiles, farm switching, export, import and reset.
  createProfileHooks({
    get downloadSaveFile() { return downloadSaveFile; },
    get economy() { return economy; },
    get hud() { return hud; },
    get playMode() { return playMode; },
    get saveManager() { return saveManager; },
  });

  // socialHooks.ts: friends, requests, gifts, the Black Market, sign-out, account deletion.
  createSocialHooks({
    get economy() { return economy; },
    get hud() { return hud; },
    get onlineFarm() { return onlineFarm; },
    get playMode() { return playMode; },
    get saveManager() { return saveManager; },
    get state() { return state; },
  });

  // settingsHooks.ts: night, farm background, zombie appearance and raid boost counts.
  createSettingsHooks({
    app,
    get buildFoliage() { return buildFoliage; },
    get displayedFarmBackground() { return displayedFarmBackground; }, set displayedFarmBackground(v) { displayedFarmBackground = v; },
    get hud() { return hud; },
    get isNight() { return isNight; },
    get raids() { return raids; },
    get saveManager() { return saveManager; },
    get setNight() { return setNight; },
    get zombies() { return zombies; },
  });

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
    get field() { return field; },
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

  // toolWheel.ts: The right-click tool wheel on the farm: its items and opening it.
  createToolWheel({
    get app() { return app; },
    get audio() { return audio; },
    get carrying() { return carrying; },
    get hud() { return hud; },
    get pressPointerType() { return pressPointerType; },
    get raidActive() { return raidActive; },
    get rotateCurrent() { return rotateCurrent; },
    get tutorial() { return tutorial; },
    get visiting() { return visiting; },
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

  // gameLoop.ts: the per-frame ticker and the hidden-tab catch-up.
  createGameLoop({
    get FLOAT_POOL_MAX() { return FLOAT_POOL_MAX; },
    get actor() { return actor; },
    get advanceFarmJobsToNow() { return advanceFarmJobsToNow; },
    get app() { return app; },
    get bossTokenFx() { return bossTokenFx; },
    get cameraKeys() { return cameraKeys; },
    edgePan: createEdgeScroll(app.canvas),
    get clampCamera() { return clampCamera; },
    get cropHoverRefresh() { return cropHoverRefresh; }, set cropHoverRefresh(v) { cropHoverRefresh = v; },
    get field() { return field; },
    get floatPool() { return floatPool; },
    get floats() { return floats; },
    get harvestFx() { return harvestFx; },
    get hoveredCrop() { return hoveredCrop; }, set hoveredCrop(v) { hoveredCrop = v; },
    get hud() { return hud; },
    get isNight() { return isNight; },
    get lanternInner() { return lanternInner; },
    get lanternOuter() { return lanternOuter; },
    get night() { return night; },
    get penPetActors() { return penPetActors; },
    get petActor() { return petActor; },
    get raidActive() { return raidActive; },
    get raidExpiresAt() { return raidExpiresAt; },
    get raidExpiryAnnounced() { return raidExpiryAnnounced; }, set raidExpiryAnnounced(v) { raidExpiryAnnounced = v; },
    get raidScene() { return raidScene; },
    get raids() { return raids; },
    get saveManager() { return saveManager; },
    get tutorial() { return tutorial; },
    get visiting() { return visiting; },
    get world() { return world; },
    get zombies() { return zombies; },
  });

  // devHandle.ts: the DEV-only window.ZF test handle. The guard keeps it out of production.
  if (import.meta.env.DEV) createDevHandle({
    get actor() { return actor; },
    get app() { return app; },
    get assets() { return assets; },
    get audio() { return audio; },
    get boostCatalog() { return boostCatalog; },
    get catalog() { return catalog; },
    get clampCamera() { return clampCamera; },
    get combinedPotSubjects() { return combinedPotSubjects; },
    get field() { return field; },
    get hud() { return hud; },
    get jobs() { return jobs; },
    get periodicQuests() { return periodicQuests; },
    get placeCatalog() { return placeCatalog; },
    get questBus() { return questBus; },
    get quests() { return quests; },
    get raids() { return raids; },
    get saveManager() { return saveManager; },
    get state() { return state; },
    get syncWorldToFarm() { return syncWorldToFarm; },
    get tutorial() { return tutorial; },
    get unitSubjectAliasesOf() { return unitSubjectAliasesOf; },
    get walk() { return walk; },
    get world() { return world; },
    get zombies() { return zombies; },
  });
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
  if (hud) hud.innerHTML = trHtml`<b style="color:#ffb0b0">Error:</b> ${err}`;
});
