// The invasion and Epic Boss wiring: the RaidManager, the HUD's raid cards and status,
// and starting, ending and syncing an Epic Boss event.
import { msg as trMsg, t as tr } from "../i18n";
import type { EpicBossDef } from "../epicBoss/types";
import { epicRunEndsAt, HOLLY_CROP_KEY } from "../christmasEvent";
import { ZombieDef, type GameAssets } from "../assets";
import { Field } from "../Field";
import { ZombieField } from "../zombie/ZombieField";
import type { OwnedZombie } from "../zombie/types";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import * as api from "../net/api";
import { EconomyClient } from "../net/economy";
import { epicBossRunToClient } from "../net/clock";
import { QuestSystem } from "../quest/QuestSystem";
import { RaidManager } from "../raid/RaidManager";
import { RAID_COOLDOWN_MS } from "../raid/RaidCatalog";
import {
  DR_GROUNDHOG,
  EPIC_BOSSES,
  FESTIVE_FOUL_OWL,
  epicBossById,
  epicBossUnlockLevel,
} from "../epicBoss/catalog";
import { EpicBossManager } from "../epicBoss/EpicBossManager";
import { epicZombieRewardNotes, visibleEpicBosses } from "../epicBoss/market";
import { bossForFavoriteCrop, favoriteCropOf, luresEpicBoss } from "../epicBoss/favoriteCrops";
import { epicAsset } from "../epicBoss/lootImage";
import { shouldAnnounceEpicBossStart, showEpicBossStart } from "../ui/panels/epicBossStart";
import { errCode } from "../net/epicBossFinish";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface InvasionHooksDeps {
  readonly assets: GameAssets;
  readonly audio: AudioManager;
  readonly economy: EconomyClient | null;
  epicBoss: EpicBossManager;
  readonly field: Field;
  readonly grantEarnedZombie: (key: string) => OwnedZombie | null;
  readonly hud: Hud;
  startFestiveOwlOffline: (() => void) | null;
  lureEpicBossOffline: ((cropKey: string, growMs: number) => void) | null;
  readonly onlineFarm: boolean;
  readonly quests: QuestSystem;
  readonly saveManager: SaveManager;
  readonly state: GameState;
  readonly zombieDefs: Map<string, ZombieDef>;
  readonly zombies: ZombieField;
}

export function createInvasionHooks(deps: InvasionHooksDeps) {

  // ---- raids / invasions ----
  const raidCooldownMs = RAID_COOLDOWN_MS;
  // Raid completion is a critical boundary (rewards/casualties/cooldown): flush()
  // persists the save immediately, and flush the economy so the raid's gold/brains/xp
  // ledger events land now rather than behind the debounce.
  const raids = new RaidManager(
    deps.assets,
    deps.state,
    deps.zombies,
    // Raid settlement is the authoritative write. A synchronous presentation flush
    // here used to race /raid/finish for the writer-operation lock; schedule the
    // visual save normally and let the durable finish go first.
    {
      save: () => { deps.saveManager.save(); void deps.economy?.flush(); },
      grantZombie: (key) => {
        const name = deps.zombieDefs.get(key)?.name ?? "Rare zombie";
        deps.hud.showToast(deps.grantEarnedZombie(key)
          ? trMsg`${name} joined your farm!`
          : trMsg`${name} was sent to Received.`);
      },
      placedCount: (key) => deps.field.placedCount(key),
    },
    raidCooldownMs
  );
  deps.hud.getRaidCards = () => raids.raidCards();
  deps.hud.getRaidParty = () => raids.partyView();
  deps.hud.getRaidStatus = () => ({
    cooldownMs: raids.cooldownRemaining(),
    voucherCount: raids.voucherCount(),
    brainTicketCount: raids.brainTicketCount(),
  });
  const selectEpicBoss = (bossId: string | null | undefined) => {
    const def = epicBossById(bossId) ?? DR_GROUNDHOG;
    if (deps.epicBoss.def.id !== def.id) deps.epicBoss = new EpicBossManager(def);
    return def;
  };
  // The prize panel shows each drop's OWN art (epicBoss/lootImage); `def.lootIcon` is
  // the one-per-boss badge it falls back to, and used to be all any drop ever showed.
  const epicLootArt = { placeables: deps.assets.placeables, pets: deps.assets.pets };
  const epicRun = () => {
    selectEpicBoss(deps.state.epicBossRun?.bossId);
    return deps.epicBoss.normalize(deps.state.epicBossRun);
  };
  deps.hud.getEpicBossView = () => {
    const run = epicRun();
    const now = Date.now();
    const active = deps.epicBoss.isActive(run);
    const shownBosses = visibleEpicBosses([...EPIC_BOSSES, FESTIVE_FOUL_OWL].filter((b) => b !== FESTIVE_FOUL_OWL || (active && run?.bossId === b.id)), active && run ? run.bossId : null);
    return shownBosses.map((def) => {
      const ownRun = run?.bossId === def.id ? run : null;
      const ownActive = active && ownRun !== null;
      return {
        id: def.id, name: def.name,
        portrait: epicAsset(def, def.portrait), questIcon: epicAsset(def, def.questIcon),
        costBrains: def.costBrains, unlockLevel: epicBossUnlockLevel(def),
        levelLocked: deps.state.level < epicBossUnlockLevel(def), maxLevel: def.maxLevel,
        reconstructed: !!def.reconstructed, blocked: active && !ownActive,
        run: ownRun, active: ownActive,
        expired: !!ownRun && !ownRun.completedAt && now >= ownRun.expiresAt,
        completed: !!ownRun?.completedAt,
        eventRemainingMs: ownActive && ownRun ? Math.max(0, ownRun.expiresAt - now) : 0,
        encounterRemainingMs: ownActive && ownRun?.encounterStartedAt
          ? Math.max(0, ownRun.encounterStartedAt + def.encounterMs - now) : 0,
        rewards: def.loot.map((loot) => loot.name),
        zombieRewards: epicZombieRewardNotes(def, deps.assets.quests),
        favoriteCrop: deps.assets.plants.find((plant) => plant.key === favoriteCropOf(def.id))?.name ?? null,
      };
    });
  };
  const syncEpicBossUi = () => {
    const run = epicRun();
    const active = deps.epicBoss.isActive(run);
    deps.quests.setEpicBossActive(active, active ? deps.epicBoss.def.questIds : []);
    const days = active && run ? Math.max(1, Math.ceil((run.expiresAt - Date.now()) / 86_400_000)) : 0;
    deps.hud.setBossShortcut(active, days ? `Boss · ${days}d` : "Boss");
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
    const crop = luredCropKey ? deps.assets.plants.find((plant) => plant.key === luredCropKey) : null;
    void showEpicBossStart(deps.hud.el, {
      name: def.name,
      portrait: epicAsset(def, def.portrait),
      maxLevel: def.maxLevel,
      days: Math.max(1, Math.round((run.expiresAt - Date.now()) / 86_400_000)),
      // A lure with an unrecognised crop key still announces — as a plain start, not a
      // sentence with a hole in it.
      luredBy: crop?.name ?? null,
      onView: () => deps.hud.openMarket("Epic Boss"),
    });
  };
  // No token FX here any more: a harvested token is popped by awardEpicBossToken, at
  // the plot it came from, in the frame the crop was pulled. This handler adopts the
  // authoritative run (the count it carries already includes any grant still waiting in
  // the outbox — see EconomyClient.withPendingBossTokens) and is also where a
  // SERVER-lured event surfaces: the Worker rolled it while replaying a harvest, so the
  // first this client hears of it is the projection arriving with `startedCrop` set.
  if (deps.economy) deps.economy.onEpicBossState = (run) => {
    deps.state.setEpicBossRun(run ?? null);
    syncEpicBossUi();
    const current = epicRun();
    const adopted = current
      ? { runId: current.runId, startedCrop: current.startedCrop, active: deps.epicBoss.isActive(current) }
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
  deps.lureEpicBossOffline = (cropKey, growMs) => {
    if (deps.epicBoss.isActive(deps.state.epicBossRun)) return;
    const bossId = bossForFavoriteCrop(cropKey);
    const def = bossId ? epicBossById(bossId) : null;
    if (!def || deps.state.level < epicBossUnlockLevel(def) || !luresEpicBoss(growMs, Math.random, def.id)) return;
    startLured(def, cropKey);
  };
  deps.startFestiveOwlOffline = () => {
    if (deps.epicBoss.isActive(deps.state.epicBossRun)) return; // Holly still lures him later
    startLured(FESTIVE_FOUL_OWL, HOLLY_CROP_KEY);
  };
  const startLured = (def: EpicBossDef, cropKey: string) => {
    selectEpicBoss(def.id); // point the manager at THIS boss before it activates one
    const run = { ...deps.epicBoss.activate(crypto.randomUUID()), startedCrop: cropKey };
    run.expiresAt = epicRunEndsAt(def.id, run.activatedAt, def.durationMs);
    deps.state.setEpicBossRun(run);
    announcedEpicRuns.add(run.runId);
    // Same order as the bought activation below: the run is live before syncEpicBossUi
    // marks it active, and the quest rail reopens only after that.
    syncEpicBossUi();
    deps.quests.reopenEpicQuests(def.questIds);
    deps.saveManager.flush();
    deps.audio.play("buy");
    announceEpicBossStart(def.id, cropKey);
  };
  deps.hud.onActivateEpicBoss = async (bossId) => {
    if (deps.epicBoss.isActive(deps.state.epicBossRun)) return false;
    const def = selectEpicBoss(bossId);
    const unlockLevel = epicBossUnlockLevel(def);
    if (deps.state.level < unlockLevel) {
      deps.hud.showToast(trMsg`${tr(def.name)} unlocks at level ${unlockLevel}.`);
      return false;
    }
    if (deps.onlineFarm) {
      try {
        await deps.economy?.settleBeforeDependency();
        const activated = await api.epicBossActivate(crypto.randomUUID(), def.id);
        const activatedRun = epicBossRunToClient(activated.event, activated.serverTime ?? Date.now());
        // `activated.quests` is the Worker's reopen of this boss's finished quests —
        // a repeat run earns its prizes, signature zombie included, all over again.
        deps.economy?.adoptEpicBossActivation(activated.event, activated.balance, activated.serverTime, activated.quests);
        deps.state.setEpicBossRun(activatedRun);
        syncEpicBossUi();
        deps.saveManager.flush();
        deps.audio.play("buy");
        // Claim the announcement here rather than letting the settle handler find it: a
        // bought run carries no `startedCrop`, so that path would ignore it anyway, and
        // marking it announced keeps the two routes from ever racing over one event.
        if (activatedRun) announcedEpicRuns.add(activatedRun.runId);
        announceEpicBossStart(def.id, null);
        return true;
      } catch (error) {
        const code = errCode(error);
        deps.hud.showToast(code === "locked" ? trMsg`${tr(def.name)} unlocks at level ${unlockLevel}.`
          : code === "insufficient_brains" ? trMsg`You need ${def.costBrains} brains.`
          : code === "gameplay_unavailable" || code === "offline" ? tr("Reconnecting to the farm serverâ€¦")
          : tr("The Epic Boss event could not be started."));
        return false;
      }
    }
    if (!deps.state.spendBrains(def.costBrains, "epic_boss_activate")) return false;
    const bought = deps.epicBoss.activate(crypto.randomUUID());
    deps.state.setEpicBossRun(bought);
    // Offline twin of the Worker's reopen (v3/epicBoss.activate): a new run puts this
    // boss's finished quests back on the rail so they pay out again. After
    // setEpicBossRun, so syncEpicBossUi's setEpicBossActive can surface them.
    syncEpicBossUi();
    deps.quests.reopenEpicQuests(def.questIds);
    deps.saveManager.flush();
    deps.audio.play("buy");
    announcedEpicRuns.add(bought.runId);
    announceEpicBossStart(def.id, null);
    return true;
  };
  deps.hud.onEndEpicBoss = async () => {
    const run = epicRun();
    if (!run || !deps.epicBoss.isActive(run)) return false;
    if (deps.onlineFarm) {
      try {
        await deps.economy?.settleBeforeDependency();
        const ended = await api.epicBossEnd(run.runId);
        deps.state.setEpicBossRun(epicBossRunToClient(ended.event, ended.serverTime ?? Date.now()));
      } catch (error) {
        const code = errCode(error);
        deps.hud.showToast(code === "inactive" ? tr("That Epic Boss event has already ended.")
          : tr("The Epic Boss event could not be ended."));
        return false;
      }
    } else {
      const ended = deps.epicBoss.end(run);
      if (!ended) return false;
      deps.state.setEpicBossRun(ended);
    }
    syncEpicBossUi();
    deps.saveManager.flush();
    return true;
  };
  syncEpicBossUi();
  window.setInterval(syncEpicBossUi, 60_000);

  return { raids, selectEpicBoss, epicLootArt, syncEpicBossUi };
}
