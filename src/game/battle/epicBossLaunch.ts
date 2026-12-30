// Launching an Epic Boss fight and settling it, online or offline.
import { msg as trMsg, t as tr } from "../../i18n";
import { FESTIVE_OWL_ID } from "../../christmasEvent";
import { abilitySlotUnlocked } from "../../lifeForce";
import { Hud } from "../../hud";
import * as api from "../../net/api";
import { errCode, finishEpicBossOnline } from "../../net/epicBossFinish";
import { epicBossRunToClient } from "../../net/clock";
import { QuestEvent } from "../../quest/events";
import { RaidResultView, type LootDrop } from "../../raid/RaidManager";
import { LaunchGate } from "../../raid/launchGate";
import { RaidScene } from "../../raid/RaidScene";
import { CONCENTRATION_KEY } from "../../raid/RaidCatalog";
import { reconcilePartySelection } from "../../raid/partySelection";
import { BASE } from "../../base";
import { promptReload } from "../../pwa";
import { recordDiagnostic } from "../../diagnostics";
import { crumb } from "../../breadcrumbs";
import { EpicBossManager } from "../../epicBoss/EpicBossManager";
import { buildEpicBossSetup, EPIC_BOSS_ENGAGE, rollEpicBossDrops } from "../../epicBoss/combat";
import { epicBossCurrencyReward, epicBrainTicketChance } from "../../epicBoss/rewards";
import { BRAIN_TICKET_KEY } from "../../raid/eliteInvasion";
import { EPIC_BOSS_FIGHT_BRAIN_COST } from "../../epicBoss/tokens";
import { epicAsset, epicLootImage, epicLootImageByName } from "../../epicBoss/lootImage";
import type { BattleLaunchDeps } from "../battleLaunch";

/** What this module reads from createBattleLaunch()'s own scope, beside its deps. Getters, so values
 *  are read live; the writable ones are variables createBattleLaunch() owns and this module assigns. */
export interface EpicBossLaunchShared {
  readonly abandonBattle: () => void;
  readonly launchGate: LaunchGate;
  readonly withBattleLoadTimeout: (build: Promise<RaidScene>) => Promise<RaidScene>;
}

export function createEpicBossLaunch(deps: BattleLaunchDeps, shared: EpicBossLaunchShared) {

  deps.hud.onLaunchEpicBoss = (partyIds, payment, concentration) =>
    shared.launchGate.run(async () => launchEpicBoss(partyIds, payment, concentration), false);
  const launchEpicBoss: NonNullable<Hud["onLaunchEpicBoss"]> = async (partyIds, payment, concentration) => {
    if (deps.raidActive || Date.now() < deps.raidLaunchLockedUntil) return false;
    const def = deps.selectEpicBoss(deps.state.epicBossRun?.bossId);
    const gate = deps.epicBoss.start(deps.state.epicBossRun, partyIds);
    if (!gate.ok) {
      deps.hud.showToast(tr("That Epic Boss event is no longer active."));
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
          deps.hud.showToast(trMsg`${names.join(", ")} ${names.length === 1 ? tr("is") : tr("are")} no longer available. Your army was refreshed.`);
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
        const code = errCode(error);
        if (code === "insufficient_tokens") deps.hud.showToast(tr("You need a Boss Token."));
        else if (code === "insufficient_brains") deps.hud.showToast(trMsg`You need ${EPIC_BOSS_FIGHT_BRAIN_COST} brains.`);
        else if (code === "battle_in_progress") deps.hud.showToast(tr("Another battle is already in progress."));
        else if (code === "bad_roster") deps.hud.showToast(tr("One of those zombies is unavailable. Please choose your army again."));
        else if (code === "no_concentration") deps.hud.showToast(tr("You don't have a Concentration to spend."));
        else if (code === "stale_ruleset") {
          // Same refusal, same remedy as an invasion (see the raid launch path): this tab
          // predates the deployed Worker, so it would simulate the fight under different
          // rules than the replay. Nothing was charged — no token, no brain, no session —
          // and only a reload fixes it, so say so instead of "please reconnect".
          deps.hud.showToast(tr("The game has updated. Reload to keep fighting."), 6000);
          promptReload("The game has updated. Reload to keep fighting.");
        }
        else deps.hud.showToast(tr("The Epic Boss fight could not be started. Please reconnect and try again."));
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
        if ((gate.run.tokenCount ?? 0) < 1) { deps.hud.showToast(tr("You need a Boss Token.")); return false; }
        deps.state.setEpicBossRun({ ...gate.run, tokenCount: gate.run.tokenCount - 1 });
      } else {
        if (!deps.state.spendBrains(EPIC_BOSS_FIGHT_BRAIN_COST, "epic_boss_fight")) {
          deps.hud.showToast(trMsg`You need ${EPIC_BOSS_FIGHT_BRAIN_COST} brains.`);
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
    const epoch = shared.launchGate.stamp();
    shared.withBattleLoadTimeout(RaidScene.create(deps.app, {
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
        tr("Retreat from battle?"), trMsg`This attempt will end and ${tr(def.name)} will escape.`, tr("Retreat")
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
          if (def.id === FESTIVE_OWL_ID) {
            deps.questBus.post(QuestEvent.FestiveOwlDefeated, String(result.defeatedLevel), 1);
          }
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
          void finishEpicBossOnline(epicSessionId, finalTick, inputs, outcome.losses).then((server) => {
            deps.zombies.recordInvasion(server.survivors);
            deps.zombies.removeCasualties(server.losses);
            const rewardDrops: LootDrop[] = [];
            for (const unit of server.newZombies) {
              if (!unit.received) deps.zombies.grantReward(unit.key, deps.walk.tile.col, deps.walk.tile.row, unit.id, unit.stored);
              rewardDrops.push(deps.rewardZombieDrop(unit));
              deps.hud.showToast(trMsg`${tr(deps.zombieDefs.get(unit.key)?.name ?? "Epic reward zombie")} joined your ${unit.received ? tr("Received storage") : unit.stored ? tr("Mausoleum") : tr("farm")}!`);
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
            deps.hud.showToast(tr("The fight result could not be verified. Reconnecting will recover it."));
            shared.abandonBattle();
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
      if (!deps.raidActive || !shared.launchGate.isCurrent(epoch)) return scene.destroy();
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
      shared.abandonBattle();
      deps.hud.showToast(tr("The battle could not be loaded. This attempt was lost — reload and try again."), 6000);
      void deps.economy?.refreshAuthoritative().catch(() => { /* recovered on the next sync */ });
    });
    return true;
  };
}
