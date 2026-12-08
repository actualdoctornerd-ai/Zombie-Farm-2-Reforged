// Launching and finishing live battles: story invasions (incl. Halloween nights and
// revival offers), Epic Boss runs, PvP battles and replays, and Endless Mode floors.
// Owns the battle-load gate and timeout; the scene itself is raid/RaidScene.ts.

import { Application, Container } from "pixi.js";
import { PlaceableDef, ZombieDef, zombiePortrait, raidImage } from "../assets";
import { abilitySlotUnlocked } from "../lifeForce";
import { setAccountEndlessBestTier } from "../raid/endlessPerks";
import { EndlessLocalEngine, EndlessLocalError } from "../raid/endlessLocal";
import { buildPlayerUnits } from "../raid/CombatEngine";
import { accountMaxVetRank } from "../zombie/traits";
import { Field } from "../Field";
import { WalkController } from "../WalkController";
import { ZombieField } from "../zombie/ZombieField";
import type { OwnedZombie } from "../zombie/types";
import { encodeReceivedZombie } from "../zombie/receivedReward";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import * as api from "../net/api";
import { EconomyClient } from "../net/economy";
import { epicBossRunToClient, serverTimestampToClient } from "../net/clock";
import { QuestBus, QuestEvent } from "../quest/events";
import { RaidManager, RaidResultView, type LootDrop, type RaidSetup } from "../raid/RaidManager";
import { FIRST_NIGHT, MAX_NIGHT, NIGHT_CONTINUE_WINDOW_MS, hasNights, nightLabel, nightPrompt } from "../raid/halloweenNights";
import { LaunchGate } from "../raid/launchGate";
import { RaidScene } from "../raid/RaidScene";
import { ENDLESS_LOCATION_NAMES, ENDLESS_MODIFIERS, endlessStopLabel, type EndlessLocation, type EndlessMode, type EndlessStop } from "../raid/endless";
import { ENDLESS_LOCATION_RAID, type EndlessBossLoot } from "../raid/endlessLoot";
import type { CombatUnit } from "../raid/types";
import type { RaidSceneParams } from "../raid/RaidScene";
import { MCDONNELL_ID, CONCENTRATION_KEY } from "../raid/RaidCatalog";
import { PVP_ARMY_SIZE, PVP_UI_ENABLED, buildPvpRaidDef } from "../raid/pvp";
import { reconcilePartySelection } from "../raid/partySelection";
import { postRaidWinQuests } from "../raid/questEvents";
import { invasionSettlementNotice } from "../raid/settlementNotice";
import type { InvasionExpiryState } from "../raid/sessionExpiry";
import { hasSeenHazardTip, markHazardTipSeen, hasSeenRaidTip, markRaidTipSeen } from "../prefs";
import { raidTip } from "../raid/raidTips";
import { BASE } from "../base";
import { TutorialController } from "../tutorial/TutorialController";
import { TUTORIAL_BATTLE_TIP } from "../tutorial/steps";
import { isTouch } from "../platform";
import { promptReload } from "../pwa";
import { recordDiagnostic } from "../diagnostics";
import { crumb } from "../breadcrumbs";
import { DR_GROUNDHOG, epicBossById } from "../epicBoss/catalog";
import { EpicBossManager } from "../epicBoss/EpicBossManager";
import { buildEpicBossSetup, EPIC_BOSS_ENGAGE, rollEpicBossDrops } from "../epicBoss/combat";
import { epicBossCurrencyReward, epicBrainTicketChance } from "../epicBoss/rewards";
import { BRAIN_TICKET_KEY } from "../raid/eliteInvasion";
import { EPIC_BOSS_FIGHT_BRAIN_COST } from "../epicBoss/tokens";
import { epicAsset, epicLootImage, epicLootImageByName } from "../epicBoss/lootImage";
import type { Renderer, ContainerChild } from "pixi.js";
import type { GameAssets, PetCatalog } from "../assets";
import type { EpicBossDef } from "../epicBoss/types";

// Casualties of a sitting's nights, held back while the chain goes on and offered
// together once it ends, so a revival dialog never sits on top of the next battle. The
// server's offers do not expire, so nothing is lost by waiting.
export interface PendingRevival {
  casualtyParty: RaidSetup["party"];
  settlementPromise: Promise<api.RaidFinishResult> | null;
}

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface BattleLaunchDeps {
  readonly app: Application<Renderer>;
  readonly assets: GameAssets;
  readonly audio: AudioManager;
  readonly economy: EconomyClient | null;
  readonly epicBoss: EpicBossManager;
  readonly epicLootArt: { placeables: PlaceableDef[]; pets: PetCatalog; };
  readonly errCode: (e: unknown) => string;
  readonly field: Field;
  readonly finishEpicBossOnline: (sessionId: string, finalTick: number, inputs: api.RaidReplayInput[]) => Promise<api.EpicBossFinishResult>;
  readonly flushLevelUps: () => void;
  readonly flushQuestCompletions: () => void;
  readonly hud: Hud;
  readonly onlineFarm: boolean;
  readonly pauseFarmJobs: () => void;
  readonly questBus: QuestBus;
  raidActive: boolean;
  raidExpiresAt: number | null;
  raidExpiryAnnounced: InvasionExpiryState;
  raidLaunchLockedUntil: number;
  raidScene: RaidScene | null;
  readonly raids: RaidManager;
  readonly resumeFarmJobs: () => void;
  readonly rewardZombieDrop: (unit: { key: string; stored: boolean; received?: boolean; mutation?: number; }) => LootDrop;
  readonly saveManager: SaveManager;
  readonly selectEpicBoss: (bossId: string | null | undefined) => EpicBossDef;
  readonly state: GameState;
  readonly syncEpicBossUi: () => void;
  readonly tutorial: TutorialController | null;
  readonly walk: WalkController;
  readonly world: Container<ContainerChild>;
  readonly zombieDefs: Map<string, ZombieDef>;
  readonly zombies: ZombieField;
}

export function createBattleLaunch(deps: BattleLaunchDeps) {
  /** One launch at a time, decided synchronously, plus a stamp that lets a scene build
   *  landing late tell that it has been superseded. `raidActive` alone covers neither:
   *  it is set near the END of a launch (after the server gate and Tim's tips), and it
   *  cannot tell this build's fight from a later one. See src/raid/launchGate.ts. */
  const launchGate = new LaunchGate();

  /** Put the farm back after a battle that never got as far as its own teardown.
   *
   *  Both launch paths flip the farm into battle mode (jobs paused, world hidden, HUD
   *  in raid layout) BEFORE awaiting RaidScene.create, and every path that flips it
   *  back lives inside the scene's onFinish. So a scene that fails to build stranded
   *  the player on a blank screen with the farm frozen — `raidActive` stayed true, and
   *  nothing else in the session ever clears it. Online it also left the invasion
   *  session open, holding the roster locked and refusing the next fight until the
   *  15-minute TTL. A reload was the only way out. */
  /** How long a battle scene may spend loading before the launch is called a failure.
   *
   *  Generous — a phone on mobile data pulling a stage it has never cached is the case
   *  this must not punish — but finite, because the alternative is what was reported:
   *  the farm is already hidden, every path back out lives inside the scene's own
   *  `onFinish`, and a build that never settles leaves the player on a blank screen
   *  with a spent attempt and only a reload to escape. Timing out routes that into the
   *  catch below, which hands the farm back, says so, and — the part that matters for
   *  the next report — writes the reason into the diagnostics buffer. A soft-lock that
   *  records nothing is why the first report of this arrived saying "no errors". */
  const BATTLE_LOAD_TIMEOUT_MS = 45_000;

  /** Bound a battle-scene build in time. A build that lands after the deadline has
   *  nobody waiting on it, so it is torn down rather than left alive off-stage. */
  const withBattleLoadTimeout = (build: Promise<RaidScene>): Promise<RaidScene> => {
    let timedOut = false;
    let timer = 0;
    const expired = new Promise<RaidScene>((_resolve, reject) => {
      timer = window.setTimeout(() => {
        timedOut = true;
        reject(new Error(`battle scene did not load within ${BATTLE_LOAD_TIMEOUT_MS} ms`));
      }, BATTLE_LOAD_TIMEOUT_MS);
    });
    void build.then(
      (scene) => { window.clearTimeout(timer); if (timedOut) scene.destroy(); },
      () => window.clearTimeout(timer),
    );
    return Promise.race([build, expired]);
  };

  /** The friend invasion this client currently holds open on the server. PvP allows one
   *  live session per attacker; every way a fight can end WITHOUT settling has to hand
   *  it back, or the player is locked out of all invasions until the 15-minute TTL runs
   *  down. Cleared the moment /raid/pvp/finish answers — settled or refused, the row is
   *  no longer ours to release. */
  let livePvpSession: string | null = null;
  const setLivePvpSession = (sessionId: string | null) => {
    livePvpSession = sessionId;
    api.setLiveInvasionSession(sessionId); // so a closed tab releases it too
  };
  const releasePvpSession = () => {
    const sessionId = livePvpSession;
    if (!sessionId) return;
    setLivePvpSession(null);
    // Fire-and-forget: the fight is already over on this side, and the TTL still
    // covers the case where this call never lands.
    void api.pvpAbandon(sessionId).catch(() => { /* best effort */ });
  };

  const abandonBattle = () => {
    crumb("battle:left", deps.raidScene ? "scene torn down" : "never loaded");
    // Covers every non-settling exit from a friend invasion in one place: a scene that
    // failed to load, a settle the verifier refused, a teardown from elsewhere.
    releasePvpSession();
    if (deps.raidScene) {
      deps.app.stage.removeChild(deps.raidScene.container);
      deps.raidScene.destroy();
      deps.raidScene = null;
    }
    deps.raidActive = false;
    deps.resumeFarmJobs();
    deps.world.visible = true;
    deps.hud.setRaiding(false);
    deps.audio.exitRaid();
    // The farm is back even though the battle ended badly — a level-up earned before
    // things went wrong is still owed, and nothing else in the session would flush it.
    deps.flushLevelUps();
  };

  deps.hud.onLaunchEpicBoss = (partyIds, payment, concentration) =>
    launchGate.run(async () => launchEpicBoss(partyIds, payment, concentration), false);
  const launchEpicBoss: NonNullable<Hud["onLaunchEpicBoss"]> = async (partyIds, payment, concentration) => {
    if (deps.raidActive || Date.now() < deps.raidLaunchLockedUntil) return false;
    const def = deps.selectEpicBoss(deps.state.epicBossRun?.bossId);
    const gate = deps.epicBoss.start(deps.state.epicBossRun, partyIds);
    if (!gate.ok) {
      deps.hud.showToast("That Epic Boss event is no longer active.");
      deps.syncEpicBossUi();
      return false;
    }
    const cap = deps.raids.partyView().cap;
    const selectedNames = new Map(deps.zombies.roster().map((z) => [z.id, z.name]));
    let party: ReturnType<typeof deps.zombies.roster> = [];
    let epicSessionId: string | null = null;
    // ONLINE: the Life Force level the server pinned the fight with (see epicBossStart).
    let epicLifeForceLevel: number | undefined;
    // Concentration on an epic fight. The epic shape already runs with no butterflies,
    // so what the boost buys here is the auto-release: the brain bubble fills and goes
    // on its own. Re-checked against the real stock rather than trusted from the
    // picker, which can predate a boost spent in another battle.
    let spendConcentration = !!concentration && deps.raids.concentrationCount() > 0;
    if (deps.onlineFarm) {
      try {
        await deps.economy?.settleBeforeDependency();
        // Settlement may replace an optimistic harvest id, or remove that unit if
        // the server rejected its creation. Rebuild from the reconciled roster so a
        // stale army card can never reach the server as an opaque `bad_roster`.
        const settled = reconcilePartySelection(
          partyIds,
          deps.zombies.roster().filter((z) => !z.stored),
          (id) => deps.economy?.authoritativeUnitId(id) ?? id,
          cap
        );
        if (settled.missingIds.length) {
          const names = settled.missingIds.map((id) => selectedNames.get(id) ?? "A selected zombie");
          deps.hud.showToast(`${names.join(", ")} ${names.length === 1 ? "is" : "are"} no longer available. Your army was refreshed.`);
          deps.hud.refreshEpicBossArmy();
          return false;
        }
        partyIds = settled.ids;
        party = settled.party;
        if (!party.length) return false;
        const opened = await api.epicBossStart(partyIds, payment, spendConcentration);
        epicSessionId = opened.sessionId;
        epicLifeForceLevel = opened.lifeForceLevel;
        // The server is authoritative about this, not the toggle: re-entering a live
        // session adopts the fight ALREADY pinned to it, which may have been paid for
        // on an earlier launch. Simulating at a different charge pace than the verifier
        // replays would fail the finish outright.
        if (opened.concentration !== undefined) spendConcentration = opened.concentration;
        // The server debits the boost and echoes the stock; adopt it rather than
        // decrementing locally, exactly as the raid launch does.
        if (opened.inventory) deps.economy?.adoptRaidStartInventory(opened.inventory);
        deps.economy?.adoptEpicBossActivation(opened.event, opened.balance, opened.serverTime);
        deps.state.setEpicBossRun(epicBossRunToClient(opened.event, opened.serverTime ?? Date.now()));
      } catch (error) {
        const code = deps.errCode(error);
        if (code === "insufficient_tokens") deps.hud.showToast("You need a Boss Token.");
        else if (code === "insufficient_brains") deps.hud.showToast(`You need ${EPIC_BOSS_FIGHT_BRAIN_COST} brains.`);
        else if (code === "battle_in_progress") deps.hud.showToast("Another battle is already in progress.");
        else if (code === "bad_roster") deps.hud.showToast("One of those zombies is unavailable. Please choose your army again.");
        else if (code === "no_concentration") deps.hud.showToast("You don't have a Concentration to spend.");
        else if (code === "stale_ruleset") {
          // Same refusal, same remedy as an invasion (see the raid launch path): this tab
          // predates the deployed Worker, so it would simulate the fight under different
          // rules than the replay. Nothing was charged — no token, no brain, no session —
          // and only a reload fixes it, so say so instead of "please reconnect".
          deps.hud.showToast("The game has updated. Reload to keep fighting.", 6000);
          promptReload("The game has updated. Reload to keep fighting.");
        }
        else deps.hud.showToast("The Epic Boss fight could not be started. Please reconnect and try again.");
        return false;
      }
    } else {
      const settled = reconcilePartySelection(
        partyIds, deps.zombies.roster().filter((z) => !z.stored), (id) => id, cap
      );
      partyIds = settled.ids;
      party = settled.party;
      if (!party.length) return false;
      // Offline the save owns the stock, so spend it here — online the server debited
      // it at /epic-boss/start and echoed the result.
      if (spendConcentration) deps.state.useBoost(CONCENTRATION_KEY);
      if (payment === "token") {
        if ((gate.run.tokenCount ?? 0) < 1) { deps.hud.showToast("You need a Boss Token."); return false; }
        deps.state.setEpicBossRun({ ...gate.run, tokenCount: gate.run.tokenCount - 1 });
      } else {
        if (!deps.state.spendBrains(EPIC_BOSS_FIGHT_BRAIN_COST, "epic_boss_fight")) {
          deps.hud.showToast(`You need ${EPIC_BOSS_FIGHT_BRAIN_COST} brains.`);
          return false;
        }
        deps.state.setEpicBossRun(gate.run);
      }
    }
    const paidRun = deps.state.epicBossRun ?? gate.run;
    // Online, fight with the Life Force level the server pinned; its replay opens the same
    // ability slots. Offline the farm's own level decides.
    const setup = buildEpicBossSetup(def, paidRun, party, deps.assets, {
      level: deps.state.level,
      abilitySlotUnlocked: (slot) => epicLifeForceLevel == null
        ? deps.state.abilitySlotUnlocked(slot)
        : abilitySlotUnlocked(slot, epicLifeForceLevel),
      farmerZombieStrengthMult: () => deps.state.farmerZombieStrengthMult(),
      farmerZombieLifeMult: () => deps.state.farmerZombieLifeMult(),
      farmerZombieDexMult: () => deps.state.farmerZombieDexMult(),
      farmerMutationStrengthMult: () => deps.state.farmerMutationStrengthMult(),
      mutationStrengthMult: () => deps.zombies.hasMutantMonolith() ? 1.1 : 1,
    });
    deps.pauseFarmJobs();
    deps.raidActive = true;
    deps.world.visible = false;
    deps.hud.setRaiding(true);
    // `.raiding` hides every piece of farm chrome and the battle's own HUD is drawn
    // inside the scene, so from here until the scene lands there is nothing on screen
    // at all — just the stage's clear colour. Say what is happening. See setBattleLoading.
    deps.hud.setBattleLoading(true, `Loading ${def.name}…`);
    crumb("battle:launch", `${def.name} L${paidRun.level} · ${party.length} zombies · ${payment}`);
    deps.audio.enterRaid(setup.raid.music);
    const epoch = launchGate.stamp();
    withBattleLoadTimeout(RaidScene.create(deps.app, {
      raid: setup.raid,
      assets: deps.assets,
      playerUnits: setup.playerUnits,
      enemyUnits: setup.enemyUnits,
      bossThrow: null,
      bossSpecials: setup.bossSpecials,
      roundMs: def.fightMs,
      escapeOnRoundEnd: true,
      noDistractions: true,
      // Must match what the server pinned into the session config, or the verified
      // replay charges at a different pace than the fight the player watched.
      concentration: spendConcentration,
      imageBase: epicAsset(def, ""),
      bossTexture: epicAsset(def, def.bossTexture),
      bossPortrait: epicAsset(def, def.portrait),
      bossAnimations: def.animations,
      bossFallsFromSky: true,
      bossEngageDistance: EPIC_BOSS_ENGAGE,
      // The animated bosses sit high and left inside generously padded animation cells,
      // so their token is nudged to put the visible character on the ground line (Loco
      // Locust sits lower in his cells than the rest, so he needs less of a drop). A
      // reconstructed boss draws from a frame cut tight to its own art, with no padding
      // to compensate for, so it stands on the line unaided.
      // Keyed on `reconstructed`, not on whether strips exist: a reconstructed boss now
      // ships hand-ordered strips too, but they are cut tight to the art rather than
      // sitting inside ZF2's padded cells, so it still needs no compensation.
      bossGroundOffset: def.reconstructed
        ? { x: 0, y: 0 }
        : { x: 32, y: def.id === "loco-locust" ? 8 : 24 },
      onStrike: (strike) => deps.audio.fightStrike(strike),
      onBrainRelease: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onZombieDeploy: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      confirmRetreat: () => deps.hud.confirmInGame(
        "Retreat from battle?", `This attempt will end and ${def.name} will escape.`, "Retreat"
      ),
      onFinish: (outcome, finalTick, inputs) => {
        // `granted` is supplied ONLINE, where the server has already rolled the brain and
        // moved the balance by it. Rolling again here would print a number the account
        // never received — the gold half agrees either way, but the brain is an 8% chance
        // (EPIC_BRAIN_DROP_CHANCE) and would disagree most of the time.
        const presentResult = (
          result: ReturnType<EpicBossManager["finish"]>,
          drops: LootDrop[],
          granted?: { brains: number; gold: number }
        ) => {
        deps.state.setEpicBossRun(result.run);
        const currency = granted ?? (result.defeatedLevel === null
          ? { brains: 0, gold: 0 }
          : epicBossCurrencyReward(result.defeatedLevel, def.maxLevel));
        if (result.defeatedLevel !== null && !deps.onlineFarm) {
          deps.state.addBrains(currency.brains, "epic_boss_victory");
          deps.state.addGold(currency.gold, "epic_boss_victory");
          deps.questBus.post(QuestEvent.EpicStageEnemyDefeated, String(result.defeatedLevel), 1);
          // Collected spans every place a prize can end up — unclaimed, in the shed, or
          // already standing on the farm — plus tamed pets. Received alone would treat a
          // claimed prize as never-won and keep re-offering it ahead of unseen ones.
          const collected = new Set([
            ...deps.state.received,
            ...deps.state.storedItems.filter((item) => item.count > 0).map((item) => item.key),
            ...def.loot.filter((loot) => loot.tile && deps.field.placedCount(loot.tile) > 0).map((loot) => loot.name),
            ...deps.state.ownedPets.map((key) =>
              def.loot.find((loot) => loot.stageActor === key)?.name ?? key),
          ]);
          for (const loot of rollEpicBossDrops(def, result.defeatedLevel, collected)) {
            if (loot.stageActor) deps.state.unlockPet(loot.stageActor);
            else deps.state.receiveItem(loot.name);
            deps.questBus.post(QuestEvent.EpicBossEpicItemWon, loot.name, 1);
            drops.push({ name: loot.name, icon: epicLootImage(deps.epicLootArt, def, loot) });
          }
          // Gold-side bonus on top of the decor rolls, scaled by how deep the rung was.
          if (Math.random() < epicBrainTicketChance(result.defeatedLevel, def.maxLevel)) {
            deps.state.addBoost(BRAIN_TICKET_KEY, 1);
            drops.push({ name: "Brain Ticket", icon: `${BASE}assets/boosts/brain_ticket.png` });
          }
        }
        deps.saveManager.flush();
        deps.syncEpicBossUi();
        const view: RaidResultView = {
          win: result.defeatedLevel !== null,
          title: result.completed ? "EPIC BOSS DEFEATED" : result.defeatedLevel !== null ? "LEVEL CLEARED" : "BOSS ESCAPED",
          enemiesBeaten: result.defeatedLevel !== null ? 1 : 0,
          zombiesLost: outcome.losses.length,
          // An epic-boss rung pays no XP at all (prizes and currency only), so the
          // first-clear flag has nothing to label — the XP row never renders.
          gold: currency.gold, brains: currency.brains, xp: 0, firstClear: false,
          loot: drops,
        };
        deps.hud.openRaidResult(view, () => {
          if (deps.raidScene) { deps.app.stage.removeChild(deps.raidScene.container); deps.raidScene.destroy(); deps.raidScene = null; }
          deps.raidActive = false;
          deps.resumeFarmJobs();
          deps.world.visible = true;
          deps.hud.setRaiding(false);
          deps.audio.exitRaid();
          deps.flushLevelUps(); // and the level-up, if the fight's quest rewards crossed one
          deps.flushQuestCompletions(); // celebrate on the farm, not over the result panel
        });
        };
        if (deps.onlineFarm && epicSessionId) {
          void deps.finishEpicBossOnline(epicSessionId, finalTick, inputs).then((server) => {
            deps.zombies.recordInvasion(server.survivors);
            deps.zombies.removeCasualties(server.losses);
            const rewardDrops: LootDrop[] = [];
            for (const unit of server.newZombies) {
              if (!unit.received) deps.zombies.grantReward(unit.key, deps.walk.tile.col, deps.walk.tile.row, unit.id, unit.stored);
              rewardDrops.push(deps.rewardZombieDrop(unit));
              deps.hud.showToast(`${deps.zombieDefs.get(unit.key)?.name ?? "Epic reward zombie"} joined your ${unit.received ? "Received storage" : unit.stored ? "Mausoleum" : "farm"}!`);
            }
            deps.economy?.adoptEpicBossResult(server);
            void deps.economy?.refreshAuthoritative().catch(() => { /* reconcile again on next settle */ });
            // The run's five epochs are the SERVER's clock. Translate them here — as
            // every other adopt does — before anything stores or compares them: the
            // event window, the encounter timeout and the retry gate are all read
            // against Date.now(), and isActive() also gates Boss Token drops. Writing
            // the raw projection back undid the conversion adoptEpicBossResult had
            // just applied, and only the async refresh above ever repaired it.
            // (Non-null: the helper answers null only for a nullish run, and a finish
            // response always carries one.)
            const serverRun = epicBossRunToClient(server.event, server.serverTime ?? Date.now())!;
            deps.state.setEpicBossRun(serverRun);
            const result = {
              run: serverRun,
              defeatedLevel: server.defeatedLevel,
              completed: !!server.event.completedAt,
              escaped: server.escaped,
            };
            // `drops` is the authoritative list; `loot` is its first entry and the only
            // field a pre-multi-drop stored result carries, so fall back to it.
            const serverDrops = server.drops ?? (server.loot ? [server.loot] : []);
            presentResult(result, [
              ...serverDrops.map((entry) => ({
                name: entry.name, icon: epicLootImageByName(deps.epicLootArt, def, entry.name),
              })),
              ...(server.brainTicket
                ? [{ name: "Brain Ticket", icon: `${BASE}assets/boosts/brain_ticket.png` }]
                : []),
              ...rewardDrops,
            ], server.currency ?? { brains: 0, gold: 0 });
          }).catch(() => {
            deps.hud.showToast("The fight result could not be verified. Reconnecting will recover it.");
            abandonBattle();
            deps.flushQuestCompletions();
          });
          return;
        }
        deps.zombies.recordInvasion(outcome.survivors);
        deps.zombies.removeCasualties(outcome.losses);
        const result = deps.epicBoss.finish(paidRun, outcome.playerDamage, outcome.win);
        presentResult(result, []);
      },
    })).then((scene) => {
      deps.hud.setBattleLoading(false);
      // The GAP to the launch crumb above is the measurement this whole trail exists for:
      // this step taking seconds instead of tenths is what the green-screen report was.
      crumb("battle:ready", def.name);
      if (!deps.raidActive || !launchGate.isCurrent(epoch)) return scene.destroy();
      deps.raidScene = scene;
      deps.app.stage.addChild(scene.container);
      // Debug handle — dev builds only, mirroring the online launch path below.
      if (import.meta.env.DEV) {
        (window as unknown as { ZF?: Record<string, unknown> }).ZF!.raidScene = scene;
      }
    }).catch((error) => {
      // The farm is already in battle mode and nothing downstream can undo that, so
      // hand it back here rather than leaving the player on a frozen blank screen.
      // The attempt is paid for by this point (brains or a token, and online a live
      // epic session), so say so rather than promising nothing happened. The resync
      // is what closes that session: bootstrap expires an abandoned one.
      // Catching this took it off `unhandledrejection`, which is what used to put it
      // in the player's diagnostics report — so record it explicitly. A soft-lock the
      // player can now escape is still the thing we most want to see in a bug report.
      recordDiagnostic({
        at: Date.now(), kind: "error", where: "epic-boss-scene",
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      console.warn("[epic boss] battle scene failed to load", error);
      crumb("battle:failed", def.name);
      abandonBattle();
      deps.hud.showToast("The battle could not be loaded. This attempt was lost — reload and try again.", 6000);
      void deps.economy?.refreshAuthoritative().catch(() => { /* recovered on the next sync */ });
    });
    return true;
  };
  // Server-owned raid cooldown: the session id from /raid/start, carried to
  // /raid/finish so the server starts the cooldown once the raid is done.
  let raidSessionId: string | null = null;
  const clearRaidExpiry = () => { deps.raidExpiresAt = null; deps.raidExpiryAnnounced = "ok"; };

  // ---- Friend invasions (PvP). ONLINE only: the server pins the whole fight —
  // the chosen eight, a snapshot of the friend's deployed zombies as the enemy
  // team, and both reward tiers — and this client ADOPTS that config wholesale, so
  // the verified replay cannot diverge. Nobody loses anything; a verified win pays
  // boosts scaled by the opposing army's strength.
  const boostDefOf = (key: string) => deps.assets.boosts.find((b) => b.key === key);
  const launchPvpBattle = (
    sessionId: string | null,
    config: NonNullable<Awaited<ReturnType<typeof api.pvpStart>>["config"]>,
    friendName: string
  ) => {
    // A null session is a PRACTICE run against the player's own defense: the server
    // opened nothing, so there is no live fight to track, nothing to settle and
    // nothing to abandon. Everything else about the fight is identical, which is the
    // point — a test that fought a different fight would be worthless.
    const practice = sessionId === null;
    const raidDef = buildPvpRaidDef(
      { raidName: config.raidName, defenderName: config.pvp.defenderName },
      deps.assets.raids.find((r) => r.id === MCDONNELL_ID)
    );
    deps.pauseFarmJobs();
    deps.raidActive = true;
    deps.world.visible = false;
    deps.hud.setRaiding(true);
    deps.hud.setBattleLoading(true, practice ? "Testing your defense…" : `Invading ${friendName}'s farm…`);
    if (sessionId) setLivePvpSession(sessionId);
    crumb("battle:launch", `${practice ? "pvp-practice" : `pvp:${friendName}`} · ${config.playerUnits.length} zombies`);
    deps.audio.enterRaid(raidDef.music);
    const epoch = launchGate.stamp();
    withBattleLoadTimeout(RaidScene.create(deps.app, {
      raid: raidDef,
      assets: deps.assets,
      playerUnits: config.playerUnits,
      enemyUnits: config.enemyUnits,
      // ADOPTED, not null: formation mode perches a brute that throws, and the
      // server's verifier replays with it. Dropping it here would put the two
      // simulations out of step from the brute's first throw.
      bossThrow: config.bossThrow ?? null,
      waveCadence: config.waveCadence,
      // PvP always fights at full focus: pinned server-side, mirrored here — a
      // disagreement would desync the verified replay from tick 0.
      concentration: true,
      onStrike: (strike) => deps.audio.fightStrike(strike),
      onBrainRelease: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onZombieDeploy: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onVictory: () => deps.audio.playRaidVictory(),
      confirmRetreat: () => deps.hud.confirmInGame(
        practice ? "Stop the test?" : "Retreat from the invasion?",
        practice ? "The test ends. Nothing was at stake." : "The fight ends and their defense holds.",
        practice ? "Stop" : "Retreat"
      ),
      onCheckpoint: undefined,
      onFinish: (outcome, finalTick, inputs) => {
        if (practice || sessionId === null) {
          // Settled entirely here. There is no session to finish and no reward to
          // verify, so the local sim's own outcome IS the result — the fight was the
          // server's pinned config, which is the only part that had to be authoritative.
          const view: RaidResultView = {
            // The player attacked their own defense, so a win means the defense FAILED.
            win: !outcome.win,
            title: outcome.win ? "YOUR DEFENSE FELL" : "YOUR DEFENSE HELD",
            enemiesBeaten: outcome.enemiesBeaten,
            zombiesLost: 0,
            gold: 0, brains: 0, xp: 0, firstClear: false,
            loot: [],
          };
          deps.hud.openRaidResult(view, () => {
            if (deps.raidScene) { deps.app.stage.removeChild(deps.raidScene.container); deps.raidScene.destroy(); deps.raidScene = null; }
            deps.raidActive = false;
            deps.resumeFarmJobs();
            deps.world.visible = true;
            deps.hud.setRaiding(false);
            deps.audio.exitRaid();
          });
          deps.hud.showToast("Practice run — no rewards, and nothing was lost.", 5000);
          return;
        }
        void api.pvpFinish(sessionId, finalTick, inputs, outcome).then((res) => {
          // Settled: the row is closed server-side, so stop tracking it. A refusal
          // takes the other path, where abandonBattle hands the session back — the
          // release is idempotent, so it costs nothing when the server had already
          // closed the row itself over an invalid replay.
          setLivePvpSession(null);
          // Boost rewards were granted into server inventory; adopt the echoed counts.
          if (res.inventory) deps.economy?.adoptRaidStartInventory(res.inventory);
          const rewards = res.rewards ?? [];
          const view: RaidResultView = {
            win: !!res.win,
            title: res.win ? "FARM CONQUERED!" : "INVASION REPELLED",
            enemiesBeaten: res.outcome?.enemiesBeaten ?? outcome.enemiesBeaten,
            // Friendly fight: every fallen zombie walks home afterwards.
            zombiesLost: 0,
            gold: 0, brains: 0, xp: 0, firstClear: false,
            loot: rewards.map((r) => ({
              name: boostDefOf(r.key)?.name ?? r.key,
              icon: `${BASE}assets/boosts/${boostDefOf(r.key)?.icon ?? `${r.key}.png`}`,
              qty: r.qty,
            })),
          };
          deps.hud.openRaidResult(view, () => {
            if (deps.raidScene) { deps.app.stage.removeChild(deps.raidScene.container); deps.raidScene.destroy(); deps.raidScene = null; }
            deps.raidActive = false;
            deps.resumeFarmJobs();
            deps.world.visible = true;
            deps.hud.setRaiding(false);
            deps.audio.exitRaid();
          });
          // A win past the daily rewarded-wins cap counts everywhere except the wallet.
          if (res.win && res.rewarded === false) {
            deps.hud.showToast("Past today's rewarded wins — that one was for glory.", 6000);
          }
        }).catch((error) => {
          const code = error instanceof api.ApiError ? error.code : "unknown_error";
          deps.hud.showToast(
            code === "stale_ruleset"
              ? "The game was updated during this invasion, so its result could not be settled. Nothing was lost."
              : "The invasion result could not be verified. Nothing was lost.",
            6000
          );
          abandonBattle();
        });
      },
    })).then((scene) => {
      deps.hud.setBattleLoading(false);
      crumb("battle:ready", raidDef.name);
      if (!deps.raidActive || !launchGate.isCurrent(epoch)) return scene.destroy();
      deps.raidScene = scene;
      deps.app.stage.addChild(scene.container);
      if (import.meta.env.DEV) {
        (window as unknown as { ZF?: Record<string, unknown> }).ZF!.raidScene = scene;
      }
    }).catch((error) => {
      recordDiagnostic({
        at: Date.now(), kind: "error", where: "pvp-scene",
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      console.warn("[pvp] battle scene failed to load", error);
      crumb("battle:failed", raidDef.name);
      abandonBattle();
      deps.hud.showToast("The invasion could not be loaded. Nothing was lost — try again.", 6000);
    });
  };
  deps.hud.onInvadeFriend = (friendId, friendName) => {
    if (!PVP_UI_ENABLED) return; // parked — see docs/FRIEND_INVASIONS.md
    if (!deps.onlineFarm) { deps.hud.showToast("Friend invasions need an online farm."); return; }
    if (deps.raidActive || launchGate.busy || Date.now() < deps.raidLaunchLockedUntil) return;
    deps.hud.openPvpArmy(friendName, (orderedIds) => void launchGate.run(async () => {
      try {
        await deps.economy?.settleBeforeDependency();
        const settled = reconcilePartySelection(
          orderedIds,
          deps.zombies.roster().filter((z) => !z.stored),
          (id) => deps.economy?.authoritativeUnitId(id) ?? id,
          PVP_ARMY_SIZE
        );
        if (settled.missingIds.length || settled.ids.length !== PVP_ARMY_SIZE) {
          deps.hud.showToast("Some chosen zombies are no longer available. Please pick your army again.");
          return;
        }
        const gate = await api.pvpStart(friendId, settled.ids);
        if (!gate.ok || !gate.sessionId || !gate.config) {
          const err = gate.error ?? "unknown";
          deps.hud.showToast(
            err === "pair_limit"
              ? `You've already invaded ${friendName} ${gate.limit ?? 3} times today — try again tomorrow.`
              : err === "no_defense"
                ? `${friendName} has no zombies on their farm to defend it.`
                : err === "not_friends"
                  ? "You can only invade friends."
                  : err === "raid_in_progress"
                    ? "Another invasion is already in progress."
                    : "The invasion could not be started."
          );
          return;
        }
        deps.raidLaunchLockedUntil = Math.max(deps.raidLaunchLockedUntil, Date.now() + 15_000);
        launchPvpBattle(gate.sessionId, gate.config, friendName);
      } catch (error) {
        if (error instanceof api.ApiError) {
          const body = (error.body ?? {}) as { limit?: number };
          if (error.code === "stale_ruleset") {
            deps.hud.showToast("The game has updated. Reload to invade friends.", 6000);
            promptReload("The game has updated. Reload to keep playing.");
          } else if (error.code === "pair_limit") {
            deps.hud.showToast(`You've already invaded ${friendName} ${body.limit ?? 3} times today — try again tomorrow.`);
          } else if (error.code === "no_defense") {
            deps.hud.showToast(`${friendName} has no zombies on their farm to defend it.`);
          } else if (error.code === "not_friends") {
            deps.hud.showToast("You can only invade friends.");
          } else if (error.code === "raid_in_progress") {
            deps.hud.showToast("Another invasion is already in progress.");
          } else deps.hud.showToast("The invasion could not be started.");
        } else deps.hud.showToast("Gameplay is paused until the server reconnects.");
      }
    }, undefined));
  };
  // Fight your own defense. Deliberately the same code path as a real invasion —
  // same army picker, same pinned config from the server, same battle scene — with a
  // null session id standing for "nothing is at stake". A test that took a shortcut
  // anywhere would be answering a different question than the one being asked.
  deps.hud.onTestPvpDefense = () => {
    if (!PVP_UI_ENABLED) return;
    if (!deps.onlineFarm) { deps.hud.showToast("Testing your defense needs an online farm."); return; }
    if (deps.raidActive || launchGate.busy || Date.now() < deps.raidLaunchLockedUntil) return;
    deps.hud.openPvpArmy("your own defense", (orderedIds) => void launchGate.run(async () => {
      try {
        await deps.economy?.settleBeforeDependency();
        const settled = reconcilePartySelection(
          orderedIds,
          deps.zombies.roster().filter((z) => !z.stored),
          (id) => deps.economy?.authoritativeUnitId(id) ?? id,
          PVP_ARMY_SIZE
        );
        if (settled.missingIds.length || settled.ids.length !== PVP_ARMY_SIZE) {
          deps.hud.showToast("Some chosen zombies are no longer available. Please pick your army again.");
          return;
        }
        const gate = await api.pvpPractice(settled.ids);
        if (!gate.ok || !gate.config) {
          deps.hud.showToast(gate.error === "no_defense"
            ? "Set a defense line-up first, then you can test it."
            : "The test could not be started.");
          return;
        }
        // No raidLaunchLockedUntil stamp: that cooldown exists to space out attacks
        // that cost a friend's pair cap, and a practice run costs nobody anything.
        launchPvpBattle(null, gate.config, gate.config.pvp.defenderName);
      } catch (error) {
        if (error instanceof api.ApiError && error.code === "stale_ruleset") {
          deps.hud.showToast("The game has updated. Reload to test your defense.", 6000);
          promptReload("The game has updated. Reload to keep playing.");
        } else if (error instanceof api.ApiError && error.code === "no_defense") {
          deps.hud.showToast("Set a defense line-up first, then you can test it.");
        } else deps.hud.showToast("The test could not be started.");
      }
    }, undefined));
  };
  // ---- Invasions panel hooks (ui/panels/invasions.ts) ----
  deps.hud.pvpAvailable = () => !!deps.economy?.serverPvpEnabled;
  // A local farm plays Endless on the device (raid/endlessLocal.ts), unranked.
  deps.hud.endlessAvailable = () => !deps.onlineFarm || !!deps.economy?.serverEndlessEnabled;
  deps.hud.endlessLocal = !deps.onlineFarm;
  // The Endless card and tallies borrow the invasion screens' art: Dr. Groundhog's portrait and
  // the same loot pictures an invasion's result panel shows.
  deps.hud.endlessPortrait = epicAsset(DR_GROUNDHOG, DR_GROUNDHOG.portrait);
  deps.hud.endlessLootIcon = (item) => item.kind === "zombie" && item.key ? zombiePortrait(item.key) : deps.raids.lootIconFor(item.name);
  const endlessLoot = (items: readonly EndlessBossLoot[]) =>
    items.map((item) => ({ name: item.name, icon: deps.hud.endlessLootIcon?.(item) ?? "", qty: item.quantity }));
  deps.hud.getLastInvadedAt = () => deps.economy?.serverLastInvadedAt ?? null;
  deps.hud.getPlayerLevel = () => deps.state.level;
  // The last of the hooks socialBadges() reads. `onBootstrapped` above covers a
  // bootstrap that lands after this line; this covers one that already has.
  deps.hud.refreshSocialBadges();
  deps.hud.getPvpOverview = async () => {
    if (!deps.onlineFarm) return null;
    try { return await api.pvpHistory(); } catch { return null; }
  };
  deps.hud.onScoutPvpDefense = async (friendId) => {
    if (!deps.onlineFarm) return null;
    try {
      return await api.pvpPreview(friendId);
    } catch (error) {
      // The gate refusals (no_defense, defender_level) arrive as API errors; the
      // panel renders them as explanations, not failures.
      if (error instanceof api.ApiError && error.code) return { error: error.code };
      return null;
    }
  };
  deps.hud.getPvpDefense = async () => {
    if (!deps.onlineFarm) return null;
    try { return await api.pvpDefenseGet(); } catch { return null; }
  };
  deps.hud.onSavePvpDefense = async (unitIds) => {
    if (!deps.onlineFarm) return "offline";
    try {
      // Loadout ids must be the server's ids: settle any pending roster mutations
      // first so a freshly combined/bought zombie's local id doesn't leak into it.
      await deps.economy?.settleBeforeDependency();
      const mapped = unitIds.map((id) => deps.economy?.authoritativeUnitId(id) ?? id);
      const res = await api.pvpDefenseSet(mapped);
      return res.ok ? null : res.error ?? "unknown";
    } catch (error) {
      return error instanceof api.ApiError ? error.code ?? "unknown" : "offline";
    }
  };
  deps.hud.onClaimAllPvpDefense = async () => {
    if (!deps.onlineFarm) return null;
    try {
      let claimed = 0;
      const rewards = new Map<string, number>();
      // The server bounds each transaction, not the action: keep requesting slices so
      // "Claim all" drains the entire backlog instead of silently stopping at 4,000.
      while (true) {
        const res = await api.pvpCollectAll();
        if (!res.ok) break;
        claimed += res.claimed;
        for (const r of res.rewards) rewards.set(r.key, (rewards.get(r.key) ?? 0) + r.qty);
        if (res.inventory) deps.economy?.adoptRaidStartInventory(res.inventory);
        if (!res.remaining) break;
        // A malformed/stale response must not turn the button into an infinite request
        // loop. A valid remaining slice always claims at least one row.
        if (res.claimed === 0) break;
      }
      return claimed
        ? { claimed, rewards: [...rewards.entries()].map(([key, qty]) => ({ key, qty })) }
        : null;
    } catch {
      return null;
    }
  };
  deps.hud.onWatchPvpReplay = (sessionId) => {
    if (!deps.onlineFarm || deps.raidActive || launchGate.busy) return;
    void launchGate.run(async () => {
      try {
        const res = await api.pvpReplay(sessionId);
        if (!res.ok || !res.config) {
          deps.hud.showToast("That recording is no longer available.");
          return;
        }
        launchPvpReplay(res.config, res.finalTick ?? 0, res.inputs ?? [], res.attackerName ?? "A friend");
      } catch (error) {
        const code = error instanceof api.ApiError ? error.code : null;
        deps.hud.showToast(
          code === "replay_expired" ? "That recording has been retired — only the last 10 fights keep theirs."
          : code === "stale_replay" ? "That fight was recorded under an older game version and can't be replayed."
          : "That recording could not be loaded."
        );
      }
    }, undefined);
  };
  /** Watch a recorded invasion: the same battle scene, fed the verified transcript,
   *  with every control disabled (see RaidScene's playback mode). Settles nothing. */
  const launchPvpReplay = (
    config: NonNullable<Awaited<ReturnType<typeof api.pvpStart>>["config"]>,
    finalTick: number,
    inputs: api.RaidReplayInput[],
    attackerName: string
  ) => {
    const raidDef = buildPvpRaidDef(
      { raidName: config.raidName, defenderName: config.pvp.defenderName },
      deps.assets.raids.find((r) => r.id === MCDONNELL_ID)
    );
    deps.pauseFarmJobs();
    deps.raidActive = true;
    deps.world.visible = false;
    deps.hud.setRaiding(true);
    deps.hud.setBattleLoading(true, `Replaying ${attackerName}'s invasion…`);
    crumb("battle:launch", `pvp-replay:${attackerName}`);
    deps.audio.enterRaid(raidDef.music);
    const closeReplay = () => {
      if (deps.raidScene) { deps.app.stage.removeChild(deps.raidScene.container); deps.raidScene.destroy(); deps.raidScene = null; }
      deps.raidActive = false;
      deps.resumeFarmJobs();
      deps.world.visible = true;
      deps.hud.setRaiding(false);
      deps.audio.exitRaid();
    };
    const epoch = launchGate.stamp();
    withBattleLoadTimeout(RaidScene.create(deps.app, {
      raid: raidDef,
      assets: deps.assets,
      playerUnits: config.playerUnits,
      enemyUnits: config.enemyUnits,
      // ADOPTED, not null: formation mode perches a brute that throws, and the
      // server's verifier replays with it. Dropping it here would put the two
      // simulations out of step from the brute's first throw.
      bossThrow: config.bossThrow ?? null,
      waveCadence: config.waveCadence,
      concentration: true,
      playback: { finalTick, inputs },
      onStrike: (strike) => deps.audio.fightStrike(strike),
      onBrainRelease: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onZombieDeploy: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onVictory: () => deps.audio.playRaidVictory(),
      // onFinish fires DURING scene.update (the outro's last frame); destroying the
      // scene synchronously there leaves the rest of that frame touching destroyed
      // Pixi objects. Defer the teardown out of the update call.
      onFinish: () => { setTimeout(closeReplay, 0); },
    })).then((scene) => {
      deps.hud.setBattleLoading(false);
      crumb("battle:ready", `replay:${raidDef.name}`);
      if (!deps.raidActive || !launchGate.isCurrent(epoch)) return scene.destroy();
      deps.raidScene = scene;
      deps.app.stage.addChild(scene.container);
      if (import.meta.env.DEV) {
        (window as unknown as { ZF?: Record<string, unknown> }).ZF!.raidScene = scene;
      }
    }).catch((error) => {
      recordDiagnostic({
        at: Date.now(), kind: "error", where: "pvp-replay",
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      crumb("battle:failed", `replay:${raidDef.name}`);
      closeReplay();
      deps.hud.showToast("The recording could not be loaded.", 6000);
    });
  };

  let endlessSessionId: string | null = null;
  // A LOCAL farm's runs (raid/endlessLocal.ts): the device plays the Worker's part, with the
  // same answers, so everything below drives both alike. A local run is never ranked.
  const endlessLocal = deps.onlineFarm ? null : new EndlessLocalEngine({
    now: () => Date.now(),
    random: Math.random,
    newId: () => crypto.randomUUID(),
    level: () => deps.state.level,
    brains: () => deps.state.brains,
    spendBrains: (n) => deps.state.spendBrains(n, "endless_entry"),
    concentrations: () => deps.state.boostCount(CONCENTRATION_KEY),
    useConcentration: () => deps.state.useBoost(CONCENTRATION_KEY),
    party: (ids) => {
      const byId = new Map(deps.zombies.roster().filter((z) => !z.stored).map((z) => [z.id, z as OwnedZombie]));
      const party = ids.map((id) => byId.get(id));
      return party.every(Boolean) ? party as OwnedZombie[] : null;
    },
    // Built as the Worker builds an online run's army (server/src/v3/endless.ts).
    lifeForceLevel: () => deps.state.lifeForceLevel,
    buildUnits: (party, level, lifeForceLevel) => buildPlayerUnits(party, {
      playerLevel: level,
      abilitySlotUnlocked: (slot) => abilitySlotUnlocked(slot, lifeForceLevel),
      farmerStrengthMult: deps.state.farmerZombieStrengthMult(),
      farmerLifeMult: deps.state.farmerZombieLifeMult(),
      farmerDexMult: deps.state.farmerZombieDexMult(),
      mutationStrengthMult: (deps.zombies.hasMutantMonolith() ? 1.1 : 1) * deps.state.farmerMutationStrengthMult(),
      maxVetRank: accountMaxVetRank(),
    }),
    load: () => deps.state.endlessLocal ?? { bestTier: 0 },
    store: (save) => {
      deps.state.endlessLocal = save;
      setAccountEndlessBestTier(save.bestTier);
    },
    payLoot: (loot) => {
      for (const reward of loot) {
        if (reward.kind === "boost") deps.state.addBoost(reward.key, reward.quantity);
        else if (reward.kind === "item") deps.state.receiveItem(reward.name);
        else if (reward.kind === "brains") deps.state.addBrains(reward.quantity, "endless_loot");
        else if (reward.kind === "zombie") {
          // Into Received, as an online run pays it.
          const mutation = 0; // unmutated, as the Worker pays an online run's
          deps.state.recordZombieDiscovered(reward.key, mutation);
          deps.state.receiveItem(encodeReceivedZombie({ id: crypto.randomUUID(), key: reward.key, mutation, invasions: 0 }));
        }
        // "perk": paid by the best tier the run just stored.
      }
    },
    payGold: (gold) => deps.state.addGold(gold, "endless_depth"),
  });
  /** One local engine call, saved at once and refused the way the Worker refuses. */
  const localEndless = async <T,>(call: (engine: EndlessLocalEngine) => T): Promise<T> => {
    try {
      return call(endlessLocal!);
    } catch (error) {
      if (error instanceof EndlessLocalError) throw new api.ApiError(error.status, error.code, error.body);
      throw error;
    } finally {
      deps.saveManager.save();
    }
  };
  const endlessApi = endlessLocal ? {
    start: (mode: EndlessMode, ids: string[], startTier: number, concentration: boolean) =>
      localEndless((e) => e.start(mode, ids, startTier, concentration)) as ReturnType<typeof api.endlessStart>,
    finish: (sid: string, wave: number, finalTick: number, inputs: Parameters<typeof api.endlessFinish>[3]) =>
      localEndless((e) => e.finish(sid, wave, finalTick, inputs as never)) as unknown as ReturnType<typeof api.endlessFinish>,
    choose: (sid: string, boon: unknown, curse: unknown, location?: unknown, order?: string[]) =>
      localEndless((e) => e.choose(sid, boon, curse, location, order)) as ReturnType<typeof api.endlessChooseBossReward>,
    active: () => localEndless((e) => e.active()) as unknown as ReturnType<typeof api.endlessActive>,
    abandon: (sid: string) => localEndless((e) => e.abandon(sid)) as ReturnType<typeof api.endlessAbandon>,
  } : {
    start: api.endlessStart, finish: api.endlessFinish, choose: api.endlessChooseBossReward,
    active: api.endlessActive, abandon: api.endlessAbandon,
  };
  // Which invasion's stage, music and art each location borrows (the same table the server
  // builds the fight from). It once swapped raids 3 and 4, putting the Ninja Dojo on the
  // pirate ship and the Pirate Ship in the dojo.
  const endlessLocationRaid = ENDLESS_LOCATION_RAID;
  const closeEndlessScene = () => {
    if (deps.raidScene) { deps.app.stage.removeChild(deps.raidScene.container); deps.raidScene.destroy(); deps.raidScene = null; }
    deps.raidActive = false;
    deps.resumeFarmJobs();
    deps.world.visible = true;
    deps.hud.setRaiding(false);
    deps.audio.exitRaid();
  };
  // The tallies between floors sit over the stage that was just fought on, like an
  // invasion's result panel; the stage goes when the player leaves the tally. Safe to call
  // with no stage up (a run ended from the Endless pane).
  const leaveEndlessStage = () => { if (deps.raidScene || deps.raidActive) closeEndlessScene(); };
  /** A run has ended and the server buried its dead. Their brain revival (2026-11-11: players
   *  could not buy Endless losses back) is the invasion one, written by the server and popped by
   *  the refresh's bootstrap (economy.onRaidRevival) over the tally. That pop copies the farm's
   *  own zombies (names, colours), so they must still be on the roster when it runs: the local
   *  removal comes after, and only catches whatever the refresh left. */
  const settleEndlessDead = async (result: { losses?: string[] }) => {
    if (endlessLocal) {
      // A local farm buries its own dead and offers the revival itself, as after an invasion.
      const fallen = deps.zombies.removeCasualties(result.losses ?? []);
      offerRevivals([{ casualtyParty: fallen, settlementPromise: null }]);
      return;
    }
    try { await deps.economy?.refreshAuthoritative(); } catch { /* the next bootstrap offers it */ }
    deps.zombies.removeCasualties(result.losses ?? []);
  };
  /** Go Home: leave between fights with the run kept exactly where it is. Resume (or Choose
   *  Rewards) from Endless picks it up again; nothing is paid or ended. End Run is the other
   *  button. */
  const goHomeFromEndless = () => {
    leaveEndlessStage();
    deps.hud.showToast("Run saved. Resume it from Endless whenever you're ready.", 5000);
  };
  const END_RUN_BODY = "This ends the run for good: you keep your loot and the gold for every floor cleared, " +
    "and the next run starts over and costs its entry again.";
  const endEndlessRun = async () => {
    const sid = endlessSessionId;
    if (!sid) return;
    try {
      const result = await endlessApi.abandon(sid);
      endlessSessionId = null;
      // Ending a run banks it, on the same tally as falling, as a win.
      deps.hud.openEndlessTally({
        title: "Run Ended", win: true,
        rows: [["Deepest floor", String(result.deepestFloor ?? 0)], ["Gold claimed", (result.gold ?? 0).toLocaleString()],
          ["Zombies lost", String(result.losses?.length ?? 0)]],
        loot: [], actions: [{ label: "Finish", onClick: leaveEndlessStage }],
      });
      await settleEndlessDead(result);
    } catch (error) {
      leaveEndlessStage(); // never strand the player on a finished stage with no tally
      deps.hud.showToast(error instanceof api.ApiError ? `Could not end run: ${error.code}` : "Could not end the Endless run. Reconnect and try again.", 7000);
    }
  };
  const chooseEndlessBoss = async (view: api.EndlessBossView, mode: EndlessMode) => {
    const sid = endlessSessionId;
    if (!sid) return;
    deps.hud.openEndlessBossChoice(view, ({ boon, curse, location, order }) => {
      void endlessApi.choose(sid, boon, curse, location, order).then((result) => {
        if (result.fight) launchEndlessFight(sid, result.fight, mode);
        else if (result.bossDraft) void chooseEndlessBoss(result as unknown as api.EndlessBossView, mode);
      }).catch((error) => deps.hud.showToast(error instanceof api.ApiError ? `Could not save choices: ${error.code}` : "Could not save the boss choices. Your run is still saved."));
    }, () => { void endEndlessRun(); }, goHomeFromEndless);
  };
  const stopOf = (fight: Record<string, unknown>) => fight as unknown as EndlessStop;
  const launchEndlessFight = (sessionId: string, rawFight: Record<string, unknown>, mode: EndlessMode) => {
    leaveEndlessStage(); // the last floor's stage, still up behind its tally
    const wave = Number(rawFight.wave ?? 1);
    const location = rawFight.location as EndlessLocation;
    const stage = deps.assets.raids.find((item) => item.id === endlessLocationRaid[location]) ?? deps.assets.raids[0];
    if (!stage) { deps.hud.showToast("Endless terrain could not be loaded."); return; }
    // A boss floor is Dr. Groundhog on the location's stage: he is drawn exactly as in his
    // own Epic Boss fight (texture, animation strips, portrait, ground offset). Drawing only:
    // nothing here reaches the sim, which must match the server's (so no engage distance).
    const bossUnit = (rawFight.enemyUnits as CombatUnit[] | undefined)?.find((unit) => unit.isBoss);
    const bossDef = bossUnit?.sourceKey.startsWith("EpicBoss:") ? epicBossById(bossUnit.sourceKey.slice("EpicBoss:".length)) : undefined;
    // The enemy badge names who is fighting: the boss, or the location, never the borrowed
    // invasion's own boss (a Video Game floor used to read "Zedzox").
    const raid = { ...stage, bossName: bossDef?.name ?? ENDLESS_LOCATION_NAMES[location] };
    const bossArt = bossDef ? {
      bossTexture: epicAsset(bossDef, bossDef.bossTexture),
      bossPortrait: epicAsset(bossDef, bossDef.portrait),
      bossAnimations: bossDef.animations,
      bossImageBase: epicAsset(bossDef, ""),
      bossGroundOffset: bossDef.reconstructed ? { x: 0, y: 0 } : { x: 32, y: bossDef.id === "loco-locust" ? 8 : 24 },
    } : { bossPortrait: stage.enemyIcon ? raidImage(stage.enemyIcon) : undefined };
    const config = rawFight as unknown as Omit<RaidSceneParams, "raid" | "assets" | "onFinish">;
    endlessSessionId = sessionId;
    deps.pauseFarmJobs(); deps.raidActive = true; deps.world.visible = false;
    deps.hud.setRaiding(true); deps.hud.setBattleLoading(true, `Loading Endless floor ${wave}…`);
    deps.audio.enterRaid(raid.music);
    const epoch = launchGate.stamp();
    withBattleLoadTimeout(RaidScene.create(deps.app, {
      ...config,
      ...bossArt,
      raid,
      assets: deps.assets,
      // The perched location boss's projectiles, from the server-pinned fight.
      bossThrow: config.bossThrow ?? null,
      onStrike: (strike) => deps.audio.fightStrike(strike),
      onBrainRelease: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onZombieDeploy: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onVictory: () => deps.audio.playRaidVictory(),
      onDoOrDie: () => deps.audio.enterRaid("enrageBGM.mp3"),
      confirmRetreat: () => deps.hud.confirmInGame("End this Endless run?", "Retreating ends the run. Gold for every cleared floor will be paid.", "End Run"),
      onFinish: (outcome, finalTick, inputs) => {
        // The server independently verifies the transcript and determines the result; the
        // client's own outcome only supplies the tally's casualty count.
        const lost = outcome.losses?.length ?? 0;
        setTimeout(() => {
          void endlessApi.finish(sessionId, wave, finalTick, inputs).then(async (result) => {
            if (result.runFinished) {
              endlessSessionId = null;
              // The end of a run: the invasion result tally, lost.
              deps.hud.openEndlessTally({
                title: "Run Over", win: false,
                rows: [["Deepest floor", String(result.deepestFloor ?? 0)], ["Gold claimed", (result.gold ?? 0).toLocaleString()],
                  ["Zombies lost", String(result.losses?.length ?? 0)]],
                loot: [], actions: [{ label: "Finish", onClick: leaveEndlessStage }],
              });
              await settleEndlessDead(result);
            } else if (result.awaitingBossChoice && result.bossDraft) {
              await deps.economy?.refreshAuthoritative().catch(() => undefined);
              void chooseEndlessBoss(result as unknown as api.EndlessBossView, mode);
            } else if (result.fight) {
              await deps.economy?.refreshAuthoritative().catch(() => undefined);
              // Between floors: the invasion result tally, with the next floor as its button.
              const next = Number(result.nextWave ?? wave + 1);
              deps.hud.openEndlessTally({
                title: `Floor ${wave} cleared!`, win: true,
                rows: (() => {
                  const stop = stopOf(result.fight!);
                  return [
                    ["Zombies lost", String(lost)],
                    [`Floor ${next}`, ENDLESS_LOCATION_NAMES[stop.location]],
                    ["Modifier", stop.modifier ? ENDLESS_MODIFIERS[stop.modifier].name : "None"],
                  ] as const;
                })(),
                loot: endlessLoot((result.floorLoot ?? []) as EndlessBossLoot[]),
                actions: [
                  { label: "Next Floor", onClick: () => launchEndlessFight(sessionId, result.fight!, mode) },
                  { label: "Go Home", onClick: goHomeFromEndless },
                  {
                    label: "End Run",
                    onClick: async () => {
                      if (!await deps.hud.confirmInGame("End this Endless run?", END_RUN_BODY, "End Run")) return false;
                      void endEndlessRun();
                    },
                  },
                ],
              });
            }
          }).catch((error) => {
            closeEndlessScene();
            // An update landed mid-run: this tab fights by the old rules. After a reload the
            // run resumes from Endless, its floor rebuilt under the new ones (rearmForRuleset).
            if (error instanceof api.ApiError && error.code === "stale_ruleset") {
              promptReload("The game has updated. Reload, then resume your run from Endless.");
              return;
            }
            deps.hud.showToast(error instanceof api.ApiError ? `Endless result could not be saved (${error.code}). Resume to retry this floor.` : "Endless result could not be saved. Resume to retry this floor.", 8000);
          });
        }, 0);
      },
    })).then((scene) => {
      deps.hud.setBattleLoading(false);
      if (!deps.raidActive || !launchGate.isCurrent(epoch)) return scene.destroy();
      deps.raidScene = scene; deps.app.stage.addChild(scene.container);
      if (import.meta.env.DEV) (window as unknown as { ZF?: Record<string, unknown> }).ZF!.raidScene = scene;
    }).catch((error) => {
      closeEndlessScene();
      recordDiagnostic({ at: Date.now(), kind: "error", where: "endless-battle", message: error instanceof Error ? error.message : String(error) });
      deps.hud.showToast("Endless floor could not be loaded. Your saved run is ready to resume.", 7000);
    });
  };
  const openEndless = async () => {
    let active: Awaited<ReturnType<typeof endlessApi.active>> | null = null;
    deps.hud.endlessFreeRun = false;
    try { active = await endlessApi.active(); } catch (error) {
      if (!(error instanceof api.ApiError) || error.status !== 404) {
        deps.hud.showToast("Endless Mode is unavailable right now."); return;
      }
      deps.hud.endlessFreeRun = (error.body as { freeRunAvailable?: unknown } | undefined)?.freeRunAvailable === true;
    }
    const hasActive = !!active?.sessionId && !!active.mode && !!active.wave && !!active.stage;
    endlessSessionId = hasActive ? active!.sessionId! : null;
    deps.hud.openEndlessHub(hasActive ? {
      sessionId: active!.sessionId!, mode: active!.mode!, wave: active!.wave!, stage: active!.stage!,
      ...(active!.fight ? { stopLabel: endlessStopLabel(stopOf(active!.fight)) } : {}),
    } : null, async (mode, ids, startTier, concentration) => {
      await deps.economy?.settleBeforeDependency();
      const selectedNames = new Map(deps.zombies.roster().map((z) => [z.id, z.name]));
      const settled = reconcilePartySelection(ids, deps.zombies.roster().filter((z) => !z.stored),
        (id) => deps.economy?.authoritativeUnitId(id) ?? id, deps.raids.partyView().cap);
      if (settled.missingIds.length) { deps.hud.showToast(`${settled.missingIds.map((id) => selectedNames.get(id) ?? "A zombie").join(", ")} is no longer available. Choose your army again.`); return; }
      try {
        const started = await endlessApi.start(mode, settled.ids, startTier, concentration);
        if (!started.ok || !started.sessionId || (!started.fight && !started.bossDraft)) { deps.hud.showToast(`Could not start Endless (${started.error ?? "unknown_error"}).`); return; }
        endlessSessionId = started.sessionId;
        // The Concentration (and brain) left the server's inventory: show it.
        if (concentration) void deps.economy?.refreshAuthoritative().catch(() => undefined);
        if (started.fight) launchEndlessFight(started.sessionId, started.fight, mode);
        else void chooseEndlessBoss(started as unknown as api.EndlessBossView, mode);
      } catch (error) { deps.hud.showToast(error instanceof api.ApiError ? `Could not start Endless (${error.code}).` : "Could not start Endless."); }
    }, () => {
      if (!active?.sessionId) return;
      if (active.stage === "boss-choice" && active.bossDraft) void chooseEndlessBoss(active as unknown as api.EndlessBossView, active.mode!);
      else if (active.fight) launchEndlessFight(active.sessionId!, active.fight, active.mode!);
    }, () => { void endEndlessRun(); });
  };
  deps.hud.onOpenEndless = () => { void openEndless(); };
  // ---- Halloween nights (src/raid/halloweenNights.ts) ----
  // A won Halloween invasion offers to go on into the next night with its survivors.
  // `nightContinue` is the accepted offer, waiting for the result panel to close; the next
  // night launches from that close, once the last battle is torn down.
  let nightContinue: {
    raidId: number; night: number; sessionId?: string; partyIds: string[]; concentration: boolean;
    elite: boolean; dice: number;
    /** This launch is already the one retry a failed night gets (see nightLaunchFailed). */
    retried?: boolean;
  } | null = null;
  let deferredRevivals: PendingRevival[] = [];
  /** A night offer is on screen: whoever answers it decides whether the chain ends, and
   *  with it whether the deferred revivals are offered now. */
  let nightOfferOpen = false;
  const offerRevivals = (entries: PendingRevival[]) => {
    const withDead = entries.filter((entry) => entry.casualtyParty.length);
    if (!withDead.length) return;
    const viewOf = (zombie: RaidSetup["party"][number]) => ({
      id: zombie.id,
      key: zombie.key,
      name: zombie.name,
      typeName: zombie.typeName,
      portrait: zombiePortrait(zombie.key),
      mutation: zombie.mutation,
      color: zombie.color,
    });
    if (deps.economy && withDead.every((entry) => entry.settlementPromise)) {
      // The battle is gone and the farm is visible before this event opens. Settlement
      // captured each casualty server-side, so resolving the offer remains safe even if a
      // finish response arrived after the player tapped.
      void Promise.all(withDead.map((entry) => entry.settlementPromise!
        .then((settled) => ({ entry, settled }))
        .catch(() => null))).then((rows) => {
        // Both come from a settlement that actually replayed the fight: an expired one
        // offers no revival and reports no balance to spend from.
        const live = rows.filter((row): row is NonNullable<typeof row> =>
          !!row && !!row.settled.revival && !!row.settled.balance);
        if (!live.length) return;
        const party = live.flatMap((row) => row.entry.casualtyParty);
        const brains = live[live.length - 1].settled.balance!.brains;
        deps.hud.openZombieRevival(party.map(viewOf), brains, async (reviveIds) => {
          const chosen = new Set(reviveIds);
          // One server offer per fight: settle each with its own share of the choice.
          for (const { entry, settled } of live) {
            const mine = entry.casualtyParty.filter((zombie) => chosen.has(zombie.id)).map((zombie) => zombie.id);
            const revived = await deps.economy!.resolveRaidRevival(settled.revival!.sessionId, mine);
            const accepted = new Set(revived.revivedIds);
            deps.zombies.reviveCasualties(entry.casualtyParty.filter((zombie) => accepted.has(zombie.id)));
          }
          deps.saveManager.save();
          return true;
        });
      }).catch(() => { /* the settlement observer already recovered/reported */ });
    } else if (!deps.onlineFarm) {
      const party = withDead.flatMap((entry) => entry.casualtyParty);
      deps.hud.openZombieRevival(party.map(viewOf), deps.state.brains, (reviveIds) => {
        if (!deps.state.spendBrains(reviveIds.length, "zombie_revive")) return false;
        const accepted = new Set(reviveIds);
        deps.zombies.reviveCasualties(party.filter((zombie) => accepted.has(zombie.id)));
        deps.saveManager.save();
        return true;
      });
    }
  };
  /** The launch options for a night. The Golden Dice and Concentration night 1 was launched
   *  with last the whole invasion: carried, not spent again (the server re-pins them too). */
  const nightLaunchOpts = (next: NonNullable<typeof nightContinue>) => ({
    night: next.night,
    continueFrom: next.sessionId,
    concentration: next.concentration,
    chainElite: next.elite,
    chainDice: next.dice,
  });
  /** Put the next night to the player. Accepting closes the result panel (which tears the
   *  battle down and then launches the night); if the player already closed it, the night
   *  launches straight away. */
  const offerNight = (
    raidId: number, night: number, partyIds: string[], concentration: boolean, elite: boolean, dice: number,
    sessionId?: string, retry = false
  ) => {
    if (!partyIds.length || night > MAX_NIGHT) return;
    const prompt = retry
      ? {
        title: "The party stalled...",
        body: `${nightLabel(night, elite)} couldn't start, most likely a connection hiccup. ` +
          "Your zombies are still waiting and nothing was spent. Try again?",
      }
      : nightPrompt(night, elite);
    // Online the server refuses a night started after the window; offline nothing else
    // would, so the prompt itself goes stale.
    const offeredAt = Date.now();
    nightOfferOpen = true;
    void deps.hud.offerNight(prompt.title, prompt.body, nightLabel(night, elite)).then((onward) => {
      nightOfferOpen = false;
      const stale = !sessionId && Date.now() - offeredAt > NIGHT_CONTINUE_WINDOW_MS;
      if (stale) deps.hud.showToast("The party's over. Your zombies headed home.");
      if (!onward || stale) {
        // Heading home ends the chain. With the result panel still up its close offers the
        // revivals; with it already closed, nobody else will.
        if (!deps.raidActive) offerRevivals(deferredRevivals.splice(0));
        return;
      }
      const next = { raidId, night, sessionId, partyIds, concentration, elite, dice, retried: retry };
      if (deps.raidActive && deps.hud.raidResultOpen()) {
        nightContinue = next;
        deps.hud.closeRaidResult();
      } else if (!deps.raidActive) {
        // Only this launch's own refusal may count as retryable, not one left over from an
        // earlier invasion (a busy launch gate never reaches launchRaid to clear it).
        lastLaunchRetryable = false;
        void launchGate.run(async () => launchRaid(raidId, partyIds, nightLaunchOpts(next)), false)
          .then((launched) => {
            if (!launched) nightLaunchFailed(next);
          });
      }
    });
  };
  /** A night's launch was refused. A refusal that only means "not right now" (the
   *  connection dropped, the Worker hiccuped) must not end the chain: the won session it
   *  continues stays claimable server-side for NIGHT_CONTINUE_WINDOW_MS, so put the same
   *  night back to the player, once. Anything final (the night passed or was taken, a zombie
   *  went missing) ends the chain and offers the deferred revivals, as before. */
  let lastLaunchRetryable = false;
  const nightLaunchFailed = (next: NonNullable<typeof nightContinue>) => {
    const retryable = lastLaunchRetryable;
    lastLaunchRetryable = false;
    // ONE retry for now: a second failure ends the chain as before.
    if (retryable && next.sessionId && !next.retried) {
      offerNight(next.raidId, next.night, next.partyIds, next.concentration, next.elite, next.dice,
        next.sessionId, true);
      return;
    }
    offerRevivals(deferredRevivals.splice(0));
  };

  deps.hud.onLaunchRaid = (raidId, partyIds, opts) =>
    launchGate.run(async () => launchRaid(raidId, partyIds, opts), false);
  const launchRaid: NonNullable<Hud["onLaunchRaid"]> = async (raidId, partyIds, opts) => {
    // The gate above already refused a re-entrant tap; this is the ordinary "a fight
    // is on" / "relaunch too soon" check. Everything below it that drops the fence on
    // the live session (raidSessionId, the expiry, setLiveRaid) now only runs for a
    // launch that is actually going ahead.
    lastLaunchRetryable = false;
    if (deps.raidActive || Date.now() < deps.raidLaunchLockedUntil) return false;
    raidSessionId = null;
    clearRaidExpiry();
    deps.economy?.setLiveRaid(null);
    // ONLINE: the server owns the between-raids cooldown. Ask it to authorize the
    // launch; if it's still on cooldown (and no voucher bypass), decline so the army
    // screen stays up. On success beginRaid runs with serverAuthorized so it doesn't
    // re-gate the (now server-owned) cooldown.
    if (deps.onlineFarm) {
      try {
        const selectedNames = new Map(deps.zombies.roster().map((z) => [z.id, z.name]));
        await deps.economy?.settleBeforeDependency();
        const settled = reconcilePartySelection(
          partyIds,
          deps.zombies.roster().filter((z) => !z.stored),
          (id) => deps.economy?.authoritativeUnitId(id) ?? id,
          deps.raids.partyView().cap
        );
        if (settled.missingIds.length) {
          const names = settled.missingIds.map((id) => selectedNames.get(id) ?? "A selected zombie");
          deps.hud.showToast(`${names.join(", ")} ${names.length === 1 ? "is" : "are"} no longer available. Please choose your army again.`);
          return false;
        }
        partyIds = settled.ids;
        // Golden Dice are consumed SERVER-side here (the loot roll's luck is pinned to
        // the session), so send how many the player asked for and adopt what it charged.
        const gate = await api.raidStart(
          !!opts.useVoucher,
          raidId,
          partyIds,
          !!opts.concentration,
          Math.max(0, Math.floor(opts.dice ?? 0)),
          !!opts.brainTicket,
          Math.max(0, Math.floor(opts.tier ?? 0)),
          opts.continueFrom
        );
        if (!gate.ok) {
          // Distinguish the server's refusals: the client already hides locked raids and
          // blocks a second launch, so `locked` / `raid_in_progress` mean the client and
          // server disagree — say so plainly rather than blaming the cooldown.
          if (gate.error === "locked") {
            deps.hud.showToast(`That invasion unlocks at level ${gate.unlockLevel ?? "?"}.`);
          } else if (gate.error === "raid_in_progress") {
            deps.hud.showToast("Another invasion is already in progress.");
          } else if (gate.error === "no_voucher") {
            deps.hud.showToast("No Invasion Voucher to skip the cooldown.");
          } else if (gate.error === "no_brain_ticket") {
            deps.hud.showToast("No Brain Ticket for an elite invasion.");
          } else if (gate.error === "elite_unavailable") {
            deps.hud.showToast("This invasion has tiers instead of Brain Tickets.");
          } else if (gate.error === "tier_locked") {
            deps.hud.showToast(`Tier ${gate.unlockedTier ?? 1} is as far as you have climbed here.`);
          } else if (gate.error?.startsWith("night_") || gate.error === "bad_continue") {
            deps.hud.showToast("The party's over. Invade again to start a new one.");
          } else {
            const mins = Math.ceil((gate.cooldownRemaining ?? 0) / 60000);
            deps.hud.showToast(`Invasion on cooldown — about ${mins} min left.`);
          }
          return false;
        }
        raidSessionId = gate.sessionId ?? null;
        // Fence the live session against the abandoned-raid recovery: from here until
        // its finish is submitted, no bootstrap may retreat it out from under the
        // player (see EconomyClient.recoverResumableRaid).
        deps.economy?.setLiveRaid(raidSessionId);
        // Adopt the session's deadline. /raid/start has always returned it and the
        // client has always ignored it, which is why a fight frozen in a background
        // tab could sail past the TTL and settle for nothing with no warning at all.
        deps.raidExpiresAt = gate.expiresAt == null
          ? null
          : serverTimestampToClient(gate.expiresAt, gate.serverTime ?? Date.now());
        deps.raidExpiryAnnounced = "ok";
        deps.raidLaunchLockedUntil = Math.max(
          deps.raidLaunchLockedUntil,
          gate.earliestFinishAt == null
            ? Date.now() + 15_000
            : serverTimestampToClient(gate.earliestFinishAt, gate.serverTime ?? Date.now())
        );
        if (gate.inventory) deps.economy?.adoptRaidStartInventory(gate.inventory);
        if (gate.lastRaidAt != null) deps.state.syncRaidCooldown(serverTimestampToClient(
          gate.lastRaidAt,
          gate.serverTime ?? Date.now(),
        ));
        opts = {
          ...opts,
          serverAuthorized: true,
          bypassed: !!gate.bypassed,
          serverDice: gate.dice ?? 0,
          serverBrainDrop: gate.brainDrop ?? 0,
          // The server opened the pinned fight's ability slots with this Life Force level.
          serverLifeForceLevel: gate.lifeForceLevel,
          serverElite: !!gate.elite,
          // The Halloween night the server pinned (continuations only).
          night: gate.night ?? opts.night,
          // The server pinned its wave from this same id, so a raid with per-fight
          // randomness (the Robots' random boss) resolves identically on both sides.
          waveSeed: raidSessionId ?? undefined,
        };
      } catch (error) {
        if (error instanceof api.ApiError) {
          const body = (error.body ?? {}) as { cooldownRemaining?: number; unlockLevel?: number };
          if (error.code === "cooldown") {
            deps.hud.showToast(`Invasion on cooldown — about ${Math.ceil((body.cooldownRemaining ?? 0) / 60000)} min left.`);
          } else if (error.code === "locked") deps.hud.showToast(`That invasion unlocks at level ${body.unlockLevel ?? "?"}.`);
          else if (error.code === "raid_in_progress") deps.hud.showToast("Another invasion is already in progress.");
          else if (error.code === "no_voucher") deps.hud.showToast("No Invasion Voucher to skip the cooldown.");
          else if (error.code === "no_brain_ticket") deps.hud.showToast("No Brain Ticket for an elite invasion.");
          else if (error.code === "elite_unavailable") deps.hud.showToast("This invasion has tiers instead of Brain Tickets.");
          else if (error.code === "tier_locked") deps.hud.showToast("You have not unlocked that tier yet.");
          else if (error.code.startsWith("night_") || error.code === "bad_continue") {
            deps.hud.showToast("The party's over. Invade again to start a new one.");
          }
          else if (error.code === "stale_ruleset") {
            // This tab predates the deployed Worker, so the server refuses to pin a fight
            // it and the client would simulate differently. Nothing is consumed and no
            // cooldown starts — but without this branch the player just sees "could not
            // start that invasion" and has no way to know a reload fixes it.
            deps.hud.showToast("The game has updated. Reload to keep raiding.", 6000);
            promptReload("The game has updated. Reload to keep raiding.");
          }
          else deps.hud.showToast(`The server could not start that invasion (${error.code}).`);
          // A dropped connection, a Worker hiccup or a rate-limit blip refuses nothing for
          // good: a Halloween night may simply be asked for again (see retryNightLaunch).
          lastLaunchRetryable = error.status === 0 || error.status >= 500 ||
            error.code === "state_conflict" || (error.status === 429 && error.code !== "cooldown");
        } else {
          deps.hud.showToast("Gameplay is paused until the server reconnects.");
          lastLaunchRetryable = true;
        }
        return false;
      }
    }
    const setup = deps.raids.beginRaid(raidId, partyIds, opts);
    // Offline play has no server timestamp, but uses the same gentle relaunch delay.
    if (setup && !deps.onlineFarm) deps.raidLaunchLockedUntil = Date.now() + 15_000;
    if (!setup) {
      // The server already opened a session but no battle will run, so drop the fence:
      // this one really IS abandoned and recovery should be free to close it.
      deps.economy?.setLiveRaid(null);
      return false; // gated (cooldown/army) — the army screen stays up
    }
    // NOTE: the elite warning is NOT here. It used to be a one-off Tim notice fired at
    // this point — after the ticket was charged and the session opened — so its only
    // button was OK and the player was marched into the fight either way. It is now a
    // real confirm on the Army screen, asked before this function is ever called (see
    // Hud.openRaidArmy), where "no" still means no.
    //
    // First invasion that actually fields a hazard: hazards are the one part of a
    // fight the player has to handle by hand, and nothing on screen says so. Ask the
    // resolved setup rather than the raid's data flags — raids 2/10/11 declare a grab
    // or an obstacle they have no implementation for, and the wall is per-STAGE, so
    // only this tells us a hazard will really show up.
    // Zedzox's fire and his pixel zombies are the same kind of thing — something on the
    // field you answer with your finger rather than with the army — so they belong to the
    // same tip. They read differently enough to be worth their own words, though: nothing
    // gets grabbed and nothing blocks the lane, and a player told to expect that would be
    // waiting for the wrong thing. `turnedTemplate` is the tell (only raid 9 has one).
    const tapHazard = setup.grabber || setup.crab || setup.wallTemplate || setup.turnedTemplate;
    if (!hasSeenHazardTip() && tapHazard) {
      markHazardTipSeen();
      const verb = isTouch() ? "Tap" : "Click";
      await deps.hud.timSays(
        setup.turnedTemplate
          ? "Careful now! This one fights DIRTY. He'll set yer zombies alight,\n" +
            "and he'll turn one right around against ya.\n" +
            `${verb} the fire to beat it out. ${verb} the pixel one\n` +
            "till it breaks, and ya get yer zombie back!"
          : "Careful now! This invasion's got HAZARDS. They'll grab yer zombies\n" +
            `right off the field, or block the way forward.\n${verb} one to damage it. ` +
            "Keep at it and it'll go away!"
      );
    }
    // The tutorial's fight: Tim says where the two things a first-timer has to find are, the
    // thought bubble that sends a zombie out and the special-move buttons. He speaks once the
    // scene is on screen (below), so the player can see what he is talking about.
    const tutorialFightTip = !!deps.tutorial?.inFirstFight;
    // Some invasions run on a rule nothing on the battlefield states — the Pirates'
    // Scallywag mirrors whatever attack speed you bring it. Tim gives that warning
    // once, before the first attempt, instead of the game only admitting it in the
    // defeat text after the fight has already been paid for.
    const tip = raidTip(raidId);
    if (tip && !hasSeenRaidTip(raidId)) {
      markRaidTipSeen(raidId);
      await deps.hud.timSays(tip);
    }
    deps.pauseFarmJobs();
    deps.raidActive = true;
    deps.world.visible = false;
    deps.hud.setRaiding(true); // battle scene takes over the screen
    const battleName = hasNights(setup.raid.id) && (setup.night > FIRST_NIGHT || setup.elite)
      ? `${setup.raid.name}: ${nightLabel(setup.night, setup.elite)}`
      : setup.raid.name;
    deps.hud.setBattleLoading(true, `Loading ${battleName}…`); // ...which is blank until it lands
    crumb("battle:launch", `${setup.raid.name} · ${setup.playerUnits.length} zombies`);
    deps.audio.enterRaid(setup.raid.music); // swap farm bed for this stage's battle BGM
    const epoch = launchGate.stamp();
    withBattleLoadTimeout(RaidScene.create(deps.app, {
      raid: setup.raid,
      assets: deps.assets,
      playerUnits: setup.playerUnits,
      enemyUnits: setup.enemyUnits,
      bossThrow: setup.bossThrow,
      bossSpecials: setup.bossSpecials,
      grabber: setup.grabber,
      crab: setup.crab,
      megaBot: setup.megaBot,
      summon: setup.summon,
      waveCadence: setup.waveCadence,
      wallTemplate: setup.wallTemplate,
      turnedTemplate: setup.turnedTemplate,
      sign: setup.sign,
      duel: setup.duel,
      bigTop: setup.bigTop,
      bubble: setup.bubble,
      bubbleWall: setup.bubbleWall,
      timeLimitMs: setup.timeLimitMs,
      doOrDieMs: setup.doOrDieMs,
      bossDropAtMs: setup.bossDropAtMs,
      bossGroundStationX: setup.bossGroundStationX,
      brainDrop: setup.brainDrop,
      concentration: setup.concentration,
      onStrike: (strike) => deps.audio.fightStrike(strike),
      onBrainRelease: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onZombieDeploy: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onVictory: () => deps.audio.playRaidVictory(),
      // ZF2's startEnrage puts up doOrDieSprite and swaps the battle bed for enrageBGM.
      onDoOrDie: () => deps.audio.enterRaid("enrageBGM.mp3"),
      confirmRetreat: () => setup.night > FIRST_NIGHT
        ? deps.hud.confirmInGame(
          `Retreat from ${nightLabel(setup.night, setup.elite)}?`,
          "This hour will count as a loss. Everything the earlier hours paid is already yours.",
          "Retreat"
        )
        : deps.hud.confirmInGame("Retreat from invasion?", "This invasion will count as a loss.", "Retreat"),
      onCheckpoint: undefined,
      onFinish: (outcome, finalTick, inputs) => {
        // The fight is over, so the TTL has nothing left to warn about: whatever the
        // settlement below returns is now the story, told by invasionSettlementNotice.
        clearRaidExpiry();
        // ONLINE: the server prices the base win gold + first-clear XP AND rolls the
        // loot. finishRaid() credits none of it locally — it hands the reward back as
        // `serverReward`, which we submit through the balance client (POST /raid/finish).
        // That call also starts the server-owned cooldown and returns the authoritative
        // balance + lastRaidAt + the rolled drop, which the client reconciles.
        const online = deps.onlineFarm && !!raidSessionId && !!deps.economy;
        const view = deps.raids.finishRaid(
          setup.raid, setup.party, outcome, setup.dice, online,
          setup.brainDrop, setup.brainEligible, setup.elite, setup.tier, setup.night
        );
        // The survivors in formation order: who fights the next night, if there is one.
        const survivorOrder = (survivors: string[]) =>
          setup.party.map((zombie) => zombie.id).filter((id) => survivors.includes(id));
        // Practice (raid/practice.ts) loses nobody for real, so there is nobody to revive.
        const casualtyParty = view.practice
          ? []
          : setup.party.filter((zombie) => outcome.losses.includes(zombie.id));
        let settlementPromise: Promise<api.RaidFinishResult> | null = null;
        if (online) {
          const sid = raidSessionId!;
          raidSessionId = null;
          const sr = view.serverReward;
          // The server's drop arrives after the result panel has opened, so patch it in
          // when it lands (the panel shows an empty Loot row until then).
          deps.economy!.onRaidSettled = (res) => {
            deps.economy!.onRaidSettled = null;
            // A session can be settled by something OTHER than the fight just played:
            // a boot-time abandon from another device that took the writer, or a raid
            // that outlived its 15-minute server TTL. /raid/finish then answers 200
            // with the ALREADY-STORED result, and patching those zeros in silently is
            // what let a won invasion read "0 gold, 0 brains, no loot" with nothing to
            // report. Say what happened instead of quietly overwriting the victory.
            // Pass the WHOLE result: the TTL branch is recognisable only by `expired`,
            // since its stored body carries no outcome for a rule to compare against.
            const settlement = invasionSettlementNotice(outcome, res);
            if (settlement) {
              deps.hud.setRaidResultNotice(settlement.notice);
              deps.hud.showToast(settlement.toast, 8000);
            }
            if (res.outcome) deps.zombies.applyServerRaidOutcome(res.outcome.survivors, res.outcome.losses);
            // Online the tutorial's invade beat no longer rides the local quest event,
            // so advance it from the verified outcome as soon as it lands (closing the
            // result panel is the other, later, chance).
            deps.tutorial?.onRaidResolved();
            const drops: LootDrop[] = res.loot
              ? [{ name: res.loot.name, icon: deps.raids.lootIconFor(res.loot.name), qty: res.loot.qty ?? 1 }]
              : [];
            for (const extra of res.extraLoot ?? []) {
              drops.push({ name: extra.name, icon: deps.raids.lootIconFor(extra.name), qty: 1 });
            }
            if (res.newZombie) {
              if (!res.newZombie.received) {
                deps.zombies.grantReward(
                  res.newZombie.key,
                  deps.walk.tile.col,
                  deps.walk.tile.row,
                  res.newZombie.id,
                  res.newZombie.stored
                );
              }
              drops.push(deps.rewardZombieDrop(res.newZombie));
              deps.hud.showToast(
                `${deps.zombieDefs.get(res.newZombie.key)?.name ?? "Rare zombie"} joined your ${res.newZombie.received ? "Received storage" : res.newZombie.stored ? "Mausoleum" : "farm"}!`
              );
            }
            deps.hud.setRaidResultLoot(drops, res.gold);
            deps.hud.setRaidResultBrains(res.brains ?? 0);
            if (res.cropUnlocks?.length) {
              deps.hud.setRaidResultCropUnlocks(res.cropUnlocks.map(
                (key) => deps.assets.plants.find((p) => p.key === key)?.name ?? key));
            }
            // "The night is still young": offered only on the server's word, which also
            // says who came home to fight it.
            if (res.nightOffer && res.outcome) {
              offerNight(setup.raid.id, res.nightOffer.night, survivorOrder(res.outcome.survivors),
                setup.concentration, res.nightOffer.elite ?? setup.elite, setup.dice, res.nightOffer.sessionId);
            }
          };
          // Submit win OR loss: a loss still finishes the session to start the cooldown.
          settlementPromise = deps.economy!.submitRaid(sid, finalTick, inputs, outcome, {
            gold: sr?.gold ?? 0,
            xp: sr?.xp ?? 0,
          });
          // submitRaid persists this transcript before its first await, so recovery now
          // resends the REAL fight rather than needing the fence.
          deps.economy!.setLiveRaid(null);
          // Always observe settlement, even when there were no casualties or the
          // player has not closed the result panel yet. If every idempotent retry
          // fails, a bootstrap still recovers any commit whose response was lost.
          void settlementPromise.catch(async (error) => {
            deps.economy!.onRaidSettled = null;
            const code = error instanceof api.ApiError ? error.code : "unknown_error";
            const verificationMessage = code === "truncated_transcript"
              ? "The invasion result could not be verified. No rewards were granted, and the normal invasion cooldown still applies."
              : code === "stale_ruleset"
                ? "The game was updated during this invasion. Its result could not be settled, and the normal invasion cooldown still applies."
                : null;
            try {
              await deps.economy!.refreshAuthoritative();
              deps.hud.showToast(verificationMessage ?? `Invasion settlement failed (${code}). Your farm was resynced.`, 6000);
            } catch {
              deps.hud.showToast(
                verificationMessage
                  ? `${verificationMessage} Reconnecting will resync your farm.`
                  : `Invasion settlement failed (${code}). Reconnecting will resync your farm.`,
                6000
              );
            }
          });
        } else if (deps.onlineFarm && raidSessionId) {
          // Signed in but no balance client (shouldn't happen): report finish for the
          // cooldown only; rewards were credited locally by finishRaid above.
          const sid = raidSessionId;
          raidSessionId = null;
          void api
            .raidFinish(sid, finalTick, inputs, outcome)
            .then((r) => {
              // An expired settlement starts no cooldown and sends no stamp to adopt.
              if (r.lastRaidAt == null) return;
              deps.state.syncRaidCooldown(serverTimestampToClient(
                r.lastRaidAt,
                r.serverTime ?? Date.now(),
              ));
            })
            .catch(() => {});
        }
        // OFFLINE the client is the authority, so it makes the night offer itself.
        if (!online && !view.practice && outcome.win && hasNights(setup.raid.id) && outcome.survivors.length) {
          queueMicrotask(() => offerNight(
            setup.raid.id, setup.night + 1, survivorOrder(outcome.survivors), setup.concentration, setup.elite, setup.dice));
        }
        deps.hud.openRaidResult(view, () => {
          if (deps.raidScene) {
            deps.app.stage.removeChild(deps.raidScene.container);
            deps.raidScene.destroy();
            deps.raidScene = null;
          }
          deps.raidActive = false;
          deps.resumeFarmJobs();
          deps.world.visible = true;
          deps.hud.setRaiding(false);
          deps.audio.exitRaid(); // battle over — hand the farm bed back
          // The win's XP (first clear or the repeat trickle) may have crossed a level
          // while the battle owned the screen. Celebrate it here, on the farm, with the
          // topbar visible again — and BEFORE the quest events below, which can grant XP
          // of their own and level the player a second time. Flushing first keeps the two
          // popups in the order they were earned.
          deps.flushLevelUps();
          // OFFLINE, advance raid quests only now that we're back on the farm. Online
          // the server already counted this win and its questChanges have been applied,
          // so posting again would count it twice (see src/raid/questEvents.ts).
          // `elite` and the fight's technique record ride along from the setup and the
          // sim outcome rather than through RaidResultView — the result PANEL has no use
          // for either, and widening its view type to carry quest plumbing would be the
          // wrong seam.
          // Practice advances no quest.
          if (!view.practice) {
            postRaidWinQuests(
              deps.questBus,
              { ...view, elite: setup.elite, feats: outcome.feats },
              setup.raid.name,
              deps.onlineFarm
            );
          }
          deps.tutorial?.onRaidResolved(); // finish post-win if the quest event did not
          // Any quest that completed during the battle celebrates now, on the farm.
          deps.flushQuestCompletions();

          // This fight's casualties join any the sitting's earlier nights left behind.
          deferredRevivals.push({ casualtyParty, settlementPromise });
          const next = nightContinue;
          nightContinue = null;
          if (next) {
            // On into the next night; the revival offer waits for the chain to end. If the
            // launch is refused (the night passed, a zombie went missing), end it here.
            lastLaunchRetryable = false; // see offerNight: only this launch's refusal counts
            void launchGate.run(async () => launchRaid(next.raidId, next.partyIds, nightLaunchOpts(next)), false)
              .then((launched) => {
                if (!launched) nightLaunchFailed(next);
              });
            return;
          }
          // Online, a won Halloween night closed before its settlement landed does not know
          // yet whether a next night is on offer. Wait for it, so the revival dialog cannot
          // open under a night that launches straight after; an offer that does appear
          // takes the revivals over (offerNight).
          if (settlementPromise && outcome.win && hasNights(setup.raid.id)) {
            void settlementPromise.catch(() => null).then(() => {
              if (!nightOfferOpen && !deps.raidActive) offerRevivals(deferredRevivals.splice(0));
            });
            return;
          }
          offerRevivals(deferredRevivals.splice(0));
        });
      },
    })).then((scene) => {
      deps.hud.setBattleLoading(false);
      crumb("battle:ready", setup.raid.name); // ...and the gap to the launch crumb is the load
      if (!deps.raidActive || !launchGate.isCurrent(epoch)) return scene.destroy(); // finished/aborted before load done
      deps.raidScene = scene;
      deps.app.stage.addChild(scene.container);
      if (tutorialFightTip) void deps.hud.timSays(TUTORIAL_BATTLE_TIP, "Let's go!");
      // Debug handle — dev builds only (window.ZF doesn't exist in prod). Guarded
      // so the missing global can't throw in production.
      if (import.meta.env.DEV) {
        (window as unknown as { ZF?: Record<string, unknown> }).ZF!.raidScene = scene;
      }
    }).catch((error) => {
      // The farm went into battle mode before this load was awaited, and every path
      // that takes it back out lives inside the scene's own onFinish — which a scene
      // that never built will never call. Hand the farm back here instead of leaving
      // the player on a frozen blank screen with only a reload to escape.
      // See the epic-boss chain: the catch is what removes this from the automatic
      // unhandledrejection capture, so it is recorded by hand instead.
      recordDiagnostic({
        at: Date.now(), kind: "error", where: "invasion-scene",
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      console.warn("[invasion] battle scene failed to load", error);
      crumb("battle:failed", setup.raid.name);
      abandonBattle();
      // Same drop as the gated-launch path above: the server has a session open that
      // no battle will ever settle, so clear the fence and let the next invasion's
      // recovery retreat it (see EconomyClient.recoverResumableRaid). Until then the
      // party stays locked, so say so rather than inviting an immediate retry.
      raidSessionId = null;
      clearRaidExpiry();
      deps.economy?.setLiveRaid(null);
      deps.hud.showToast(
        "The battle could not be loaded. Your army is released when you next invade.",
        6000
      );
    });
    return true;
  };
}
