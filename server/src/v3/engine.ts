import type { CommandResult, GameplayCommand, QuestProjection, RosterUnitProjection, FallenUnitProjection, SequencedCommand } from "../../../src/net/protocol";
import { levelForXp, levelUpBrains } from "../levels";
import { TUTORIAL_GROW_BOOST, TUTORIAL_GROW_USES, TUTORIAL_PLOTS } from "../../../src/tutorial/freshFarm";
import { applyPeriodicEvents } from "../../../src/quest/periodic/generate";
import { CHRISTMAS_QUEST_ZOMBIES, TIS_THE_SEASON_QUEST_ID } from "../../../src/christmasEvent";
import { addAwardedZombie, maybeStartOwedFestiveOwl, applyQuestEvents, clone, freeFarmerHeads, periodicStateOf, plotKey, questGaugesOf, refreshPeriodic, reject } from "./engineRules";
import type { EngineOptions, EngineResult, MutableGameplayState, QuestEvent } from "./engineRules";
export { MAX_FUNCTIONAL_OBJECTS, MEMORIAL_GRAVEYARD_CAP, CONFIG_SPENT, PLOT_SIZE, MAX_FARM_PLOTS, GROW_GRACE_MS_V3, PLOW_COST_V3, questGaugesOf, zombieDefaultMutation, applyQuestEvents, periodicStateOf, refreshPeriodic } from "./engineRules";
export type { MutableGameplayState, EngineOptions, EngineResult, QuestEvent } from "./engineRules";
import { applyFarmPlow, applyFarmPlant, applyFarmHarvest, applyFarmRemove, applyFarmMove } from "./commands/farm";
import { applyPowerBuy, applyPowerUse } from "./commands/powers";
import { applyObjectBuy, applyObjectRefund, applyObjectUpgrade, applyObjectStatus, applyMemorialEnshrine, applyMemorialClear, applyObjectHarvestTrees } from "./commands/objects";
import { applyRosterSell, applyRosterStatus, applyRosterCombineStart, applyRosterCombine } from "./commands/roster";
import { applyShopSize, applyShopClimate, applyFarmerBuy, applyFarmerEquip, applyFarmerBonus, applyPetBuy, applyPetEquip, applyPetPen } from "./commands/shop";
import { applyStorageClaim, applyStorageRefund, applyStorageMove } from "./commands/storage";
import { applyQuestPeriodicClaim, applyQuestPeriodicAuthor, applyEpicBossToken, applyTutorialComplete } from "./commands/progress";
import type { CommandContext } from "./commands/context";

/** Apply a bulk farm command as its individual plots, in order, under exactly the
 *  single-plot rules — including the ones that depend on what the earlier plots in the
 *  same command already did (gold spent, XP gained and the level it may cross, the plot
 *  count against MAX_FARM_PLOTS, overlap against soil this command just laid).
 *
 *  A plot the server refuses is skipped, not fatal: a drag-paint stroke that runs out of
 *  gold halfway, or crosses ground that changed under it, should still lay the soil it
 *  can afford. The command as a WHOLE is only rejected when nothing at all applied, so
 *  the client's existing rejection toast still fires for the cases the player must see
 *  (no funds, wrong level). A partial refusal is reported through `rejectedPlots` so it
 *  can be summarised once instead of once per plot.
 *
 *  An empty list is `applied`: there is nothing to refuse, and treating "no work" as a
 *  failure would surface an error for a command the client should never have sent. */
function applyBulkFarm(
  state: MutableGameplayState,
  sequence: number,
  options: Required<EngineOptions>,
  events: QuestEvent[],
  created: string[],
  commands: GameplayCommand[]
): CommandResult {
  let applied = 0;
  let rejectedPlots = 0;
  let firstError = "";
  // What the plots grew, gathered across the command. A bulk harvest can pull several
  // zombie crops, and the client pairs each new unit to the plot it came from through
  // createdZombieSources — never by position, which two iteration orders would break.
  const createdIds: string[] = [];
  const createdZombieSources: { id: string; oc: number; or: number }[] = [];
  const failedZombiePlots: { oc: number; or: number }[] = [];
  for (const command of commands) {
    const result = applyOne(state, { sequence, command }, options, events, created);
    if (result.status === "applied") {
      applied++;
      if (result.createdIds?.length) createdIds.push(...result.createdIds);
      if (result.createdZombieSources?.length) createdZombieSources.push(...result.createdZombieSources);
      if (result.failedZombiePlots?.length) failedZombiePlots.push(...result.failedZombiePlots);
    } else {
      rejectedPlots++;
      firstError ||= result.error ?? "no_effect";
    }
  }
  if (!applied && rejectedPlots) return reject(sequence, firstError);
  const grown = {
    ...(createdIds.length ? { createdIds, createdZombieSources } : {}),
    // Zombie crops that were harvested but failed to grow (Life Force): the client
    // already showed a zombie optimistically and has to take it back.
    ...(failedZombiePlots.length ? { failedZombiePlots } : {}),
  };
  return rejectedPlots
    ? { sequence, status: "applied", ...grown, rejectedPlots, rejectedPlotError: firstError }
    : { sequence, status: "applied", ...grown };
}

function applyOne(
  state: MutableGameplayState,
  item: SequencedCommand,
  options: Required<EngineOptions>,
  events: QuestEvent[],
  created: string[]
): CommandResult {
  const { sequence, command } = item;
  const level = levelForXp(state.balance.xp);
  const cx: CommandContext = { sequence, level, options, events, created };
  switch (command.type) {
    case "writer.claim":
      return { sequence, status: "applied" };
    case "farm.plow": return applyFarmPlow(state, command, cx);
    case "farm.plow_many":
      return applyBulkFarm(state, sequence, options, events, created,
        command.plots.map((plot) => ({ type: "farm.plow", oc: plot.oc, or: plot.or })));
    case "farm.plant_many":
      return applyBulkFarm(state, sequence, options, events, created,
        command.plots.map((plot) => ({
          type: "farm.plant", oc: plot.oc, or: plot.or,
          cropKey: command.cropKey, fertilized: plot.fertilized,
        })));
    case "farm.harvest_many":
      // Plot by plot, in the order the farmer reached them — so a vegetable pulled
      // earlier in the command is already gone when a zombie crop beside it rolls its
      // mutations, exactly as it was when each plot was its own command.
      return applyBulkFarm(state, sequence, options, events, created,
        command.plots.map((plot) => ({ type: "farm.harvest", oc: plot.oc, or: plot.or })));
    case "farm.plant": return applyFarmPlant(state, command, cx);
    case "farm.harvest": return applyFarmHarvest(state, command, cx);
    case "farm.remove": return applyFarmRemove(state, command, cx);
    case "farm.move": return applyFarmMove(state, command, cx);
    case "power.buy": return applyPowerBuy(state, command, cx);
    case "power.use": return applyPowerUse(state, command, cx);
    case "power.grow_many":
      return applyBulkFarm(state, sequence, options, events, created,
        command.plots.map((plot) => ({ type: "power.use", key: "insta_grow", oc: plot.oc, or: plot.or })));
    case "object.buy": return applyObjectBuy(state, command, cx);
    case "object.refund": return applyObjectRefund(state, command, cx);
    case "object.upgrade": return applyObjectUpgrade(state, command, cx);
    case "object.status": return applyObjectStatus(state, command, cx);
    case "memorial.enshrine": return applyMemorialEnshrine(state, command, cx);
    case "memorial.clear": return applyMemorialClear(state, command, cx);
    case "object.harvest_trees": return applyObjectHarvestTrees(state, command, cx);
    case "roster.sell": return applyRosterSell(state, command, cx);
    case "roster.status": return applyRosterStatus(state, command, cx);
    case "roster.combine_start": return applyRosterCombineStart(state, command, cx);
    case "roster.combine": return applyRosterCombine(state, command, cx);
    case "shop.size": return applyShopSize(state, command, cx);
    case "shop.climate": return applyShopClimate(state, command, cx);
    case "farmer.buy": return applyFarmerBuy(state, command, cx);
    case "farmer.equip": return applyFarmerEquip(state, command, cx);
    case "farmer.bonus": return applyFarmerBonus(state, command, cx);
    case "pet.buy": return applyPetBuy(state, command, cx);
    case "pet.equip": return applyPetEquip(state, command, cx);
    case "pet.pen": return applyPetPen(state, command, cx);
    case "storage.claim": return applyStorageClaim(state, command, cx);
    case "storage.refund": return applyStorageRefund(state, command, cx);
    case "storage.move": return applyStorageMove(state, command, cx);
    case "quest.periodic_claim": return applyQuestPeriodicClaim(state, command, cx);
    case "quest.periodic_author": return applyQuestPeriodicAuthor(state, command, cx);
    case "epicBoss.token": return applyEpicBossToken(state, command, cx);
    case "tutorial.complete": return applyTutorialComplete(state, command, cx);
  }
}

export function applyCommandBatch(
  source: MutableGameplayState,
  commands: SequencedCommand[],
  options: EngineOptions
): EngineResult {
  const state = clone(source);
  const balanceBefore = { ...state.balance };
  const farmBefore = JSON.stringify(state.farm.plots);
  const objectsBefore = JSON.stringify(state.objects.objects);
  const questsBefore = JSON.stringify(state.quests);
  const events: QuestEvent[] = [];
  const createdZombieIds: string[] = [];
  const required: Required<EngineOptions> = {
    now: options.now,
    random: options.random ?? Math.random,
    id: options.id ?? (() => crypto.randomUUID()),
    accountId: options.accountId ?? "",
    almanacDiscovered: options.almanacDiscovered ?? (() => undefined),
    giftsSent: options.giftsSent ?? 0,
  };
  // Roll the daily/weekly sets over BEFORE anything is applied, so this batch counts
  // against today's quests and a claim naming yesterday's finds nothing to pay.
  const periodicBefore = JSON.stringify(state.periodicQuests ?? null);
  refreshPeriodic(state, required.accountId, required.now);
  const periodic = periodicStateOf(state);
  const failedResources = new Set<string>();
  const resources = (item: SequencedCommand): string[] => {
    const command = item.command;
    if (command.type === "farm.move") {
      return [`plot:${command.oc}:${command.or}`, `plot:${command.toOc}:${command.toOr}`];
    }
    if (command.type.startsWith("farm.") && "oc" in command && "or" in command) return [`plot:${command.oc}:${command.or}`];
    if (command.type === "object.refund" || command.type === "object.status" || command.type === "object.upgrade") return [`object:${command.instanceId}`];
    if (command.type === "object.harvest_trees") return command.instanceIds.map((id) => `object:${id}`);
    if (command.type === "roster.sell" || command.type === "roster.status") return [`unit:${command.unitId}`];
    if (command.type === "roster.combine_start" || command.type === "roster.combine") {
      return [`unit:${command.parentAId}`, `unit:${command.parentBId}`];
    }
    if (command.type === "storage.claim") return [`storage:${command.itemName}`];
    if (command.type === "storage.move") return [`storage:${command.itemKey}`];
    if (command.type === "pet.buy" || command.type === "pet.equip") return [`pet:${command.petKey ?? "active"}`];
    if (command.type === "pet.pen") return ["pet:pen"];
    if (command.type === "quest.periodic_claim") return [`periodic:${command.scope}:${command.questId}`];
    return [];
  };
  const results: CommandResult[] = [];
  for (const item of commands) {
    const keys = resources(item);
    if (keys.some((key) => failedResources.has(key))) {
      results.push({ sequence: item.sequence, status: "dependency_failed", error: "prior_command_failed" });
      keys.forEach((key) => failedResources.add(key));
      continue;
    }
    const emitted = events.length;
    const result = applyOne(state, item, required, events, createdZombieIds);
    results.push(result);
    if (result.status === "rejected") keys.forEach((key) => failedResources.add(key));
    // Count each command's events against the periodic quests IMMEDIATELY rather than
    // once at the end of the batch. A batch can legitimately hold the harvest that
    // finishes a daily and the claim for it — the client coalesces up to 30s of play
    // into one POST — and deferring would make that claim arrive at a quest the server
    // still saw as incomplete.
    applyPeriodicEvents(periodic, events.slice(emitted));
  }
  const questChanges = applyQuestEvents(state.balance, state.quests, events, {
    inventory: state.inventory,
    storage: state.storage,
    // Read at the END of the batch, so items placed/stored by it are what is judged.
    gauges: () => questGaugesOf(state, required.almanacDiscovered(), options.giftsSent),
  });
  // The Christmas quests that pay a zombie or bring the owl (src/christmasEvent.ts). Every other
  // zombie quest is an Epic Boss's, settled in v3/epicBoss.ts.
  for (const change of questChanges) {
    if (!change.completed) continue;
    if (change.questId === TIS_THE_SEASON_QUEST_ID) state.festiveOwlOwed = true;
    const prize = CHRISTMAS_QUEST_ZOMBIES[change.questId];
    if (!prize) continue;
    const id = required.id();
    if (addAwardedZombie(state, prize, id)) createdZombieIds.push(id);
  }
  maybeStartOwedFestiveOwl(state, required);
  // Roll the sets forward a SECOND time, at the level this batch LEFT the player on
  // (quest rewards included). The pre-loop call ran at the level they arrived with,
  // so the batch that crossed level 5 generated nothing and the board waited for the
  // next batch — one more command and up to thirty seconds away — or a reload. The
  // client now authors its own board the moment it qualifies (quest.periodic_author
  // above); this is the convergence for a second device, a client that could not
  // send the command, or a level crossed by a quest reward alone.
  refreshPeriodic(state, required.accountId, required.now);
  const levelBefore = levelForXp(balanceBefore.xp);
  const levelAfter = levelForXp(state.balance.xp);
  // The original game makes invasions immediately available after a level-up.
  // Keep the reset in the authoritative projection so the D1 commit and client
  // reconciliation cannot disagree about the cooldown.
  if (levelAfter > levelBefore) state.raids.lastRaidAt = 0;
  state.balance.brains += levelUpBrains(levelBefore, levelAfter);
  return {
    state,
    results,
    questChanges,
    createdZombieIds,
    farmChanged: farmBefore !== JSON.stringify(state.farm.plots),
    objectChanged: objectsBefore !== JSON.stringify(state.objects.objects),
    questChanged: questsBefore !== JSON.stringify(state.quests),
    periodicChanged: periodicBefore !== JSON.stringify(state.periodicQuests ?? null),
    balanceBefore,
  };
}

/** A blank farm: no plots, no stock, nothing granted. The base every other state is built
 *  from, and what a missing field in a stored account falls back to — so it must stay
 *  blank. A brand-new account starts from `newAccountGameplayState` instead. */
export function freshGameplayState(): MutableGameplayState {
  return {
    balance: { gold: 400, brains: 1, xp: 0 },
    farm: { version: 0, plots: {} },
    objects: { version: 0, objects: [] },
    quests: { version: 0, completed: [], progress: [] } satisfies QuestProjection,
    periodicQuests: { version: 0, daily: null, weekly: null },
    inventory: {},
    storage: { received: {}, stored: {} },
    roster: [] satisfies RosterUnitProjection[],
    fallen: [] satisfies FallenUnitProjection[],
    farmSize: 30,
    climates: ["grass"],
    farmerHeads: [...freeFarmerHeads],
    farmerHeadId: 1,
    farmerBonusHeadId: null,
    ownedPets: [],
    activePet: null,
    penPets: [],
    zombieMax: 16,
    zombiePotBought: false,
    tutorialRewarded: false,
    tutorialMutation: false,
    endlessBestTier: 0,
    potSlots: {},
    raids: { progress: {}, lastRaidAt: 0 },
    epicBoss: null,
  };
}

/** What a brand-new account is created with: the blank farm plus the tutorial's head start
 *  (src/tutorial/freshFarm.ts) — four plowed plots at the centre, free; two Insta-Grows
 *  for Tim to spend on the first zombie and carrot; and the one-time guarantee that the
 *  first zombie takes the carrot's mutation. Applied only at creation, so no existing
 *  account is touched. The offline build seeds the same plots and boosts itself. */
export function newAccountGameplayState(): MutableGameplayState {
  const state = freshGameplayState();
  state.farm.plots = Object.fromEntries(
    TUTORIAL_PLOTS.map((p) => [plotKey(p.oc, p.or), { state: "plowed" as const }])
  );
  state.inventory = { [TUTORIAL_GROW_BOOST]: TUTORIAL_GROW_USES };
  state.tutorialMutation = true;
  return state;
}
