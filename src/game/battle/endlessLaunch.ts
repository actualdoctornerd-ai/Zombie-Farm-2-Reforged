// Endless Mode: the local or server engine, opening a run, each floor's fight, boss
// choice, and ending or leaving a run.
import { msg as trMsg, t as tr } from "../../i18n";
import { raidImage } from "../../assets";
import { abilitySlotUnlocked } from "../../lifeForce";
import { setAccountEndlessBestTier } from "../../raid/endlessPerks";
import { EndlessLocalEngine, EndlessLocalError } from "../../raid/endlessLocal";
import { buildPlayerUnits } from "../../raid/CombatEngine";
import { accountMaxVetRank } from "../../zombie/traits";
import type { OwnedZombie } from "../../zombie/types";
import { encodeReceivedZombie } from "../../zombie/receivedReward";
import * as api from "../../net/api";
import { LaunchGate } from "../../raid/launchGate";
import { RaidScene, type RaidSceneParams } from "../../raid/RaidScene";
import { ENDLESS_LOCATION_NAMES, ENDLESS_MODIFIERS, endlessStopLabel, type EndlessLocation, type EndlessMode, type EndlessStop } from "../../raid/endless";
import { ENDLESS_LOCATION_RAID, type EndlessBossLoot } from "../../raid/endlessLoot";
import type { CombatUnit } from "../../raid/types";
import { CONCENTRATION_KEY } from "../../raid/RaidCatalog";
import { reconcilePartySelection } from "../../raid/partySelection";
import { promptReload } from "../../pwa";
import { recordDiagnostic } from "../../diagnostics";
import { epicBossById } from "../../epicBoss/catalog";
import { epicAsset } from "../../epicBoss/lootImage";
import type { PendingRevival } from "./raidLaunch";
import type { BattleLaunchDeps } from "../battleLaunch";

/** What this module reads from createBattleLaunch()'s own scope, beside its deps. Getters, so values
 *  are read live; the writable ones are variables createBattleLaunch() owns and this module assigns. */
export interface EndlessLaunchShared {
  readonly endlessLoot: (items: readonly EndlessBossLoot[]) => { name: string; icon: string; qty: number; }[];
  readonly launchGate: LaunchGate;
  readonly offerRevivals: (entries: PendingRevival[]) => void;
  readonly withBattleLoadTimeout: (build: Promise<RaidScene>) => Promise<RaidScene>;
}

export function createEndlessLaunch(deps: BattleLaunchDeps, shared: EndlessLaunchShared) {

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
    finish: (sid: string, wave: number, finalTick: number, inputs: Parameters<typeof api.endlessFinish>[3], losses?: string[]) =>
      localEndless((e) => e.finish(sid, wave, finalTick, inputs as never, losses)) as unknown as ReturnType<typeof api.endlessFinish>,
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
      shared.offerRevivals([{ casualtyParty: fallen, settlementPromise: null }]);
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
    deps.hud.showToast(tr("Run saved. Resume it from Endless whenever you're ready."), 5000);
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
      deps.hud.showToast(error instanceof api.ApiError ? trMsg`Could not end run: ${error.code}` : tr("Could not end the Endless run. Reconnect and try again."), 7000);
    }
  };
  const chooseEndlessBoss = async (view: api.EndlessBossView, mode: EndlessMode) => {
    const sid = endlessSessionId;
    if (!sid) return;
    deps.hud.openEndlessBossChoice(view, ({ boon, curse, location, order }) => {
      void endlessApi.choose(sid, boon, curse, location, order).then((result) => {
        if (result.fight) launchEndlessFight(sid, result.fight, mode);
        else if (result.bossDraft) void chooseEndlessBoss(result as unknown as api.EndlessBossView, mode);
      }).catch((error) => deps.hud.showToast(error instanceof api.ApiError ? trMsg`Could not save choices: ${error.code}` : tr("Could not save the boss choices. Your run is still saved.")));
    }, () => { void endEndlessRun(); }, goHomeFromEndless);
  };
  const stopOf = (fight: Record<string, unknown>) => fight as unknown as EndlessStop;
  const launchEndlessFight = (sessionId: string, rawFight: Record<string, unknown>, mode: EndlessMode) => {
    leaveEndlessStage(); // the last floor's stage, still up behind its tally
    const wave = Number(rawFight.wave ?? 1);
    const location = rawFight.location as EndlessLocation;
    const stage = deps.assets.raids.find((item) => item.id === endlessLocationRaid[location]) ?? deps.assets.raids[0];
    if (!stage) { deps.hud.showToast(tr("Endless terrain could not be loaded.")); return; }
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
    const epoch = shared.launchGate.stamp();
    shared.withBattleLoadTimeout(RaidScene.create(deps.app, {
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
      confirmRetreat: () => deps.hud.confirmInGame(tr("End this Endless run?"), tr("Retreating ends the run. Gold for every cleared floor will be paid."), tr("End Run")),
      onFinish: (outcome, finalTick, inputs) => {
        // The server independently verifies the transcript and determines the result; the
        // client's own outcome supplies the tally's casualty count and who the player saw fall
        // (nobody else is buried).
        const lost = outcome.losses?.length ?? 0;
        setTimeout(() => {
          void endlessApi.finish(sessionId, wave, finalTick, inputs, outcome.losses).then(async (result) => {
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
                loot: shared.endlessLoot((result.floorLoot ?? []) as EndlessBossLoot[]),
                actions: [
                  { label: "Next Floor", onClick: () => launchEndlessFight(sessionId, result.fight!, mode) },
                  { label: "Go Home", onClick: goHomeFromEndless },
                  {
                    label: "End Run",
                    onClick: async () => {
                      if (!await deps.hud.confirmInGame(tr("End this Endless run?"), END_RUN_BODY, tr("End Run"))) return false;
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
            deps.hud.showToast(error instanceof api.ApiError ? trMsg`Endless result could not be saved (${error.code}). Resume to retry this floor.` : tr("Endless result could not be saved. Resume to retry this floor."), 8000);
          });
        }, 0);
      },
    })).then((scene) => {
      deps.hud.setBattleLoading(false);
      if (!deps.raidActive || !shared.launchGate.isCurrent(epoch)) return scene.destroy();
      deps.raidScene = scene; deps.app.stage.addChild(scene.container);
      if (import.meta.env.DEV) (window as unknown as { ZF?: Record<string, unknown> }).ZF!.raidScene = scene;
    }).catch((error) => {
      closeEndlessScene();
      recordDiagnostic({ at: Date.now(), kind: "error", where: "endless-battle", message: error instanceof Error ? error.message : String(error) });
      deps.hud.showToast(tr("Endless floor could not be loaded. Your saved run is ready to resume."), 7000);
    });
  };
  const openEndless = async () => {
    let active: Awaited<ReturnType<typeof endlessApi.active>> | null = null;
    deps.hud.endlessFreeRun = false;
    try { active = await endlessApi.active(); } catch (error) {
      if (!(error instanceof api.ApiError) || error.status !== 404) {
        deps.hud.showToast(tr("Endless Mode is unavailable right now.")); return;
      }
      deps.hud.endlessFreeRun = (error.body as { freeRunAvailable?: unknown } | undefined)?.freeRunAvailable === true;
    }
    const hasActive = !!active?.sessionId && !!active.mode && !!active.wave && !!active.stage;
    endlessSessionId = hasActive ? active!.sessionId! : null;
    deps.hud.openEndlessHub(hasActive ? {
      sessionId: active!.sessionId!, mode: active!.mode!, wave: active!.wave!, stage: active!.stage!,
      ...(active!.fight ? { stopLabel: endlessStopLabel(stopOf(active!.fight)).split(" · ").map((part) => tr(part)).join(" · ") } : {}),
    } : null, async (mode, ids, startTier, concentration) => {
      await deps.economy?.settleBeforeDependency();
      const selectedNames = new Map(deps.zombies.roster().map((z) => [z.id, z.name]));
      const settled = reconcilePartySelection(ids, deps.zombies.roster().filter((z) => !z.stored),
        (id) => deps.economy?.authoritativeUnitId(id) ?? id, deps.raids.partyView().cap);
      if (settled.missingIds.length) { deps.hud.showToast(trMsg`${settled.missingIds.map((id) => selectedNames.get(id) ?? "A zombie").join(", ")} is no longer available. Choose your army again.`); return; }
      try {
        const started = await endlessApi.start(mode, settled.ids, startTier, concentration);
        if (!started.ok || !started.sessionId || (!started.fight && !started.bossDraft)) { deps.hud.showToast(trMsg`Could not start Endless (${started.error ?? "unknown_error"}).`); return; }
        endlessSessionId = started.sessionId;
        // The Concentration (and brain) left the server's inventory: show it.
        if (concentration) void deps.economy?.refreshAuthoritative().catch(() => undefined);
        if (started.fight) launchEndlessFight(started.sessionId, started.fight, mode);
        else void chooseEndlessBoss(started as unknown as api.EndlessBossView, mode);
      } catch (error) { deps.hud.showToast(error instanceof api.ApiError ? trMsg`Could not start Endless (${error.code}).` : tr("Could not start Endless.")); }
    }, () => {
      if (!active?.sessionId) return;
      if (active.stage === "boss-choice" && active.bossDraft) void chooseEndlessBoss(active as unknown as api.EndlessBossView, active.mode!);
      else if (active.fight) launchEndlessFight(active.sessionId!, active.fight, active.mode!);
    }, () => { void endEndlessRun(); });
  };
  deps.hud.onOpenEndless = () => { void openEndless(); };
}
