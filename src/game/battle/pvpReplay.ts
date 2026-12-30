// Watching a friend invasion's replay: rebuilding the recorded fight and playing it back.
import { t as tr } from "../../i18n";
import * as api from "../../net/api";
import { LaunchGate } from "../../raid/launchGate";
import { RaidScene } from "../../raid/RaidScene";
import { MCDONNELL_ID } from "../../raid/RaidCatalog";
import { buildPvpRaidDef } from "../../raid/pvp";
import { recordDiagnostic } from "../../diagnostics";
import { crumb } from "../../breadcrumbs";
import type { BattleLaunchDeps } from "../battleLaunch";

/** What this module reads from createBattleLaunch()'s own scope, beside its deps. Getters, so values
 *  are read live; the writable ones are variables createBattleLaunch() owns and this module assigns. */
export interface PvpReplayShared {
  readonly launchGate: LaunchGate;
  readonly withBattleLoadTimeout: (build: Promise<RaidScene>) => Promise<RaidScene>;
}

export function createPvpReplay(deps: BattleLaunchDeps, shared: PvpReplayShared) {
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
      if (!deps.raidActive || !shared.launchGate.isCurrent(epoch)) return scene.destroy();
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
      deps.hud.showToast(tr("The recording could not be loaded."), 6000);
    });
  };

  return { launchPvpReplay };
}
