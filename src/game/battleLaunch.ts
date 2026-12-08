// Launching and finishing live battles: story invasions (incl. Halloween nights and
// revival offers), Epic Boss runs, PvP battles and replays, and Endless Mode floors.
// Owns the battle-load gate and timeout; the scene itself is raid/RaidScene.ts.

import { Application, Container, type Renderer, type ContainerChild } from "pixi.js";
import { PlaceableDef, ZombieDef, type GameAssets, type PetCatalog } from "../assets";
import { Field } from "../Field";
import { WalkController } from "../WalkController";
import { ZombieField } from "../zombie/ZombieField";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import * as api from "../net/api";
import { EconomyClient } from "../net/economy";
import { QuestBus } from "../quest/events";
import { RaidManager, type LootDrop } from "../raid/RaidManager";
import { LaunchGate } from "../raid/launchGate";
import { RaidScene } from "../raid/RaidScene";
import type { InvasionExpiryState } from "../raid/sessionExpiry";
import { TutorialController } from "../tutorial/TutorialController";
import { crumb } from "../breadcrumbs";
import { EpicBossManager } from "../epicBoss/EpicBossManager";
import type { EpicBossDef } from "../epicBoss/types";
import { createRaidLaunch } from "./battle/raidLaunch";
import { createEndlessLaunch } from "./battle/endlessLaunch";
import { createPvpLaunch } from "./battle/pvpLaunch";
import { createEpicBossLaunch } from "./battle/epicBossLaunch";
import { createPvpReplay } from "./battle/pvpReplay";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface BattleLaunchDeps {
  readonly app: Application<Renderer>;
  readonly assets: GameAssets;
  readonly audio: AudioManager;
  readonly economy: EconomyClient | null;
  readonly epicBoss: EpicBossManager;
  readonly epicLootArt: { placeables: PlaceableDef[]; pets: PetCatalog; };
  readonly field: Field;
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

  // epicBossLaunch.ts: Launching an Epic Boss fight and settling it, online or offline.
  createEpicBossLaunch(deps, {
    get abandonBattle() { return abandonBattle; },
    get launchGate() { return launchGate; },
    get withBattleLoadTimeout() { return withBattleLoadTimeout; },
  });
  // Server-owned raid cooldown: the session id from /raid/start, carried to
  // /raid/finish so the server starts the cooldown once the raid is done.
  let raidSessionId: string | null = null;
  const clearRaidExpiry = () => { deps.raidExpiresAt = null; deps.raidExpiryAnnounced = "ok"; };

  // pvpLaunch.ts: Friend invasions (PvP): invading a friend, testing and saving your own defense,
  const { endlessLoot } = createPvpLaunch(deps, {
    get abandonBattle() { return abandonBattle; },
    get launchGate() { return launchGate; },
    get launchPvpReplay() { return launchPvpReplay; },
    get setLivePvpSession() { return setLivePvpSession; },
    get withBattleLoadTimeout() { return withBattleLoadTimeout; },
  });

  // pvpReplay.ts: Watching a friend invasion's replay: rebuilding the recorded fight and playing it back.
  const { launchPvpReplay } = createPvpReplay(deps, {
    get launchGate() { return launchGate; },
    get withBattleLoadTimeout() { return withBattleLoadTimeout; },
  });

  // endlessLaunch.ts: Endless Mode: the local or server engine, opening a run, each floor's fight, boss
  createEndlessLaunch(deps, {
    get endlessLoot() { return endlessLoot; },
    get launchGate() { return launchGate; },
    get offerRevivals() { return offerRevivals; },
    get withBattleLoadTimeout() { return withBattleLoadTimeout; },
  });

  // raidLaunch.ts: Launching a story invasion: the server gate, the fight, settling it, and the
  const { offerRevivals } = createRaidLaunch(deps, {
    get abandonBattle() { return abandonBattle; },
    get clearRaidExpiry() { return clearRaidExpiry; },
    get launchGate() { return launchGate; },
    get raidSessionId() { return raidSessionId; }, set raidSessionId(v) { raidSessionId = v; },
    get withBattleLoadTimeout() { return withBattleLoadTimeout; },
  });
}
