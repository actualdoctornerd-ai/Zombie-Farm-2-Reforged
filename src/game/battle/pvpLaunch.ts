// Friend invasions (PvP): invading a friend, testing and saving your own defense,
// claiming defense rewards and watching replays.
import { msg as trMsg, t as tr } from "../../i18n";
import { zombiePortrait } from "../../assets";
import * as api from "../../net/api";
import { RaidResultView } from "../../raid/RaidManager";
import { LaunchGate } from "../../raid/launchGate";
import { RaidScene } from "../../raid/RaidScene";
import type { EndlessBossLoot } from "../../raid/endlessLoot";
import { MCDONNELL_ID } from "../../raid/RaidCatalog";
import { PVP_ARMY_SIZE, PVP_UI_ENABLED, buildPvpRaidDef } from "../../raid/pvp";
import { reconcilePartySelection } from "../../raid/partySelection";
import { BASE } from "../../base";
import { promptReload } from "../../pwa";
import { recordDiagnostic } from "../../diagnostics";
import { crumb } from "../../breadcrumbs";
import { DR_GROUNDHOG } from "../../epicBoss/catalog";
import { epicAsset } from "../../epicBoss/lootImage";
import type { BattleLaunchDeps } from "../battleLaunch";

/** What this module reads from createBattleLaunch()'s own scope, beside its deps. Getters, so values
 *  are read live; the writable ones are variables createBattleLaunch() owns and this module assigns. */
export interface PvpLaunchShared {
  readonly abandonBattle: () => void;
  readonly launchGate: LaunchGate;
  readonly launchPvpReplay: (config: NonNullable<Awaited<ReturnType<typeof api.pvpStart>>["config"]>, finalTick: number, inputs: api.RaidReplayInput[], attackerName: string) => void;
  readonly setLivePvpSession: (sessionId: string | null) => void;
  readonly withBattleLoadTimeout: (build: Promise<RaidScene>) => Promise<RaidScene>;
}

export function createPvpLaunch(deps: BattleLaunchDeps, shared: PvpLaunchShared) {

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
    if (sessionId) shared.setLivePvpSession(sessionId);
    crumb("battle:launch", `${practice ? "pvp-practice" : `pvp:${friendName}`} · ${config.playerUnits.length} zombies`);
    deps.audio.enterRaid(raidDef.music);
    const epoch = shared.launchGate.stamp();
    shared.withBattleLoadTimeout(RaidScene.create(deps.app, {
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
        practice ? tr("Stop the test?") : tr("Retreat from the invasion?"),
        practice ? tr("The test ends. Nothing was at stake.") : tr("The fight ends and their defense holds."),
        practice ? tr("Stop") : tr("Retreat")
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
          deps.hud.showToast(tr("Practice run — no rewards, and nothing was lost."), 5000);
          return;
        }
        void api.pvpFinish(sessionId, finalTick, inputs, outcome).then((res) => {
          // Settled: the row is closed server-side, so stop tracking it. A refusal
          // takes the other path, where abandonBattle hands the session back — the
          // release is idempotent, so it costs nothing when the server had already
          // closed the row itself over an invalid replay.
          shared.setLivePvpSession(null);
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
            deps.hud.showToast(tr("Past today's rewarded wins — that one was for glory."), 6000);
          }
        }).catch((error) => {
          const code = error instanceof api.ApiError ? error.code : "unknown_error";
          deps.hud.showToast(
            code === "stale_ruleset"
              ? tr("The game was updated during this invasion, so its result could not be settled. Nothing was lost.")
              : tr("The invasion result could not be verified. Nothing was lost."),
            6000
          );
          shared.abandonBattle();
        });
      },
    })).then((scene) => {
      deps.hud.setBattleLoading(false);
      crumb("battle:ready", raidDef.name);
      if (!deps.raidActive || !shared.launchGate.isCurrent(epoch)) return scene.destroy();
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
      shared.abandonBattle();
      deps.hud.showToast(tr("The invasion could not be loaded. Nothing was lost — try again."), 6000);
    });
  };
  deps.hud.onInvadeFriend = (friendId, friendName) => {
    if (!PVP_UI_ENABLED) return; // parked — see docs/FRIEND_INVASIONS.md
    if (!deps.onlineFarm) { deps.hud.showToast(tr("Friend invasions need an online farm.")); return; }
    if (deps.raidActive || shared.launchGate.busy || Date.now() < deps.raidLaunchLockedUntil) return;
    deps.hud.openPvpArmy(friendName, (orderedIds) => void shared.launchGate.run(async () => {
      try {
        await deps.economy?.settleBeforeDependency();
        const settled = reconcilePartySelection(
          orderedIds,
          deps.zombies.roster().filter((z) => !z.stored),
          (id) => deps.economy?.authoritativeUnitId(id) ?? id,
          PVP_ARMY_SIZE
        );
        if (settled.missingIds.length || settled.ids.length !== PVP_ARMY_SIZE) {
          deps.hud.showToast(tr("Some chosen zombies are no longer available. Please pick your army again."));
          return;
        }
        const gate = await api.pvpStart(friendId, settled.ids);
        if (!gate.ok || !gate.sessionId || !gate.config) {
          const err = gate.error ?? "unknown";
          deps.hud.showToast(
            err === "pair_limit"
              ? trMsg`You've already invaded ${friendName} ${gate.limit ?? 3} times today — try again tomorrow.`
              : err === "no_defense"
                ? trMsg`${friendName} has no zombies on their farm to defend it.`
                : err === "not_friends"
                  ? tr("You can only invade friends.")
                  : err === "raid_in_progress"
                    ? tr("Another invasion is already in progress.")
                    : tr("The invasion could not be started.")
          );
          return;
        }
        deps.raidLaunchLockedUntil = Math.max(deps.raidLaunchLockedUntil, Date.now() + 15_000);
        launchPvpBattle(gate.sessionId, gate.config, friendName);
      } catch (error) {
        if (error instanceof api.ApiError) {
          const body = (error.body ?? {}) as { limit?: number };
          if (error.code === "stale_ruleset") {
            deps.hud.showToast(tr("The game has updated. Reload to invade friends."), 6000);
            promptReload("The game has updated. Reload to keep playing.");
          } else if (error.code === "pair_limit") {
            deps.hud.showToast(trMsg`You've already invaded ${friendName} ${body.limit ?? 3} times today — try again tomorrow.`);
          } else if (error.code === "no_defense") {
            deps.hud.showToast(trMsg`${friendName} has no zombies on their farm to defend it.`);
          } else if (error.code === "not_friends") {
            deps.hud.showToast(tr("You can only invade friends."));
          } else if (error.code === "raid_in_progress") {
            deps.hud.showToast(tr("Another invasion is already in progress."));
          } else deps.hud.showToast(tr("The invasion could not be started."));
        } else deps.hud.showToast(tr("Gameplay is paused until the server reconnects."));
      }
    }, undefined));
  };
  // Fight your own defense. Deliberately the same code path as a real invasion —
  // same army picker, same pinned config from the server, same battle scene — with a
  // null session id standing for "nothing is at stake". A test that took a shortcut
  // anywhere would be answering a different question than the one being asked.
  deps.hud.onTestPvpDefense = () => {
    if (!PVP_UI_ENABLED) return;
    if (!deps.onlineFarm) { deps.hud.showToast(tr("Testing your defense needs an online farm.")); return; }
    if (deps.raidActive || shared.launchGate.busy || Date.now() < deps.raidLaunchLockedUntil) return;
    deps.hud.openPvpArmy("your own defense", (orderedIds) => void shared.launchGate.run(async () => {
      try {
        await deps.economy?.settleBeforeDependency();
        const settled = reconcilePartySelection(
          orderedIds,
          deps.zombies.roster().filter((z) => !z.stored),
          (id) => deps.economy?.authoritativeUnitId(id) ?? id,
          PVP_ARMY_SIZE
        );
        if (settled.missingIds.length || settled.ids.length !== PVP_ARMY_SIZE) {
          deps.hud.showToast(tr("Some chosen zombies are no longer available. Please pick your army again."));
          return;
        }
        const gate = await api.pvpPractice(settled.ids);
        if (!gate.ok || !gate.config) {
          deps.hud.showToast(gate.error === "no_defense"
            ? tr("Set a defense line-up first, then you can test it.")
            : tr("The test could not be started."));
          return;
        }
        // No raidLaunchLockedUntil stamp: that cooldown exists to space out attacks
        // that cost a friend's pair cap, and a practice run costs nobody anything.
        launchPvpBattle(null, gate.config, gate.config.pvp.defenderName);
      } catch (error) {
        if (error instanceof api.ApiError && error.code === "stale_ruleset") {
          deps.hud.showToast(tr("The game has updated. Reload to test your defense."), 6000);
          promptReload("The game has updated. Reload to keep playing.");
        } else if (error instanceof api.ApiError && error.code === "no_defense") {
          deps.hud.showToast(tr("Set a defense line-up first, then you can test it."));
        } else deps.hud.showToast(tr("The test could not be started."));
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
    if (!deps.onlineFarm || deps.raidActive || shared.launchGate.busy) return;
    void shared.launchGate.run(async () => {
      try {
        const res = await api.pvpReplay(sessionId);
        if (!res.ok || !res.config) {
          deps.hud.showToast(tr("That recording is no longer available."));
          return;
        }
        shared.launchPvpReplay(res.config, res.finalTick ?? 0, res.inputs ?? [], res.attackerName ?? "A friend");
      } catch (error) {
        const code = error instanceof api.ApiError ? error.code : null;
        deps.hud.showToast(
          code === "replay_expired" ? tr("That recording has been retired — only the last 10 fights keep theirs.")
          : code === "stale_replay" ? tr("That fight was recorded under an older game version and can't be replayed.")
          : tr("That recording could not be loaded.")
        );
      }
    }, undefined);
  };

  return { endlessLoot };
}
