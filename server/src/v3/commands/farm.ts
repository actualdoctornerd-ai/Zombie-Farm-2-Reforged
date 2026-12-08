// Farm plot commands: plow, plant, harvest, remove and move a plot.
// The bulk forms (farm.*_many) replay these one plot at a time; see engine.ts.

import type { CommandResult, GameplayCommand } from "../../../../src/net/protocol";
import { cropEcon } from "../../catalog";
import { zombieCropEcon } from "../../zombieCropCatalog";
import { farmerZombieGrowMs } from "../../../../src/farmer";
import { plowXp } from "../../../../src/farmRewards";
import { cropUnlocked } from "../../../../src/cropUnlocks";
import { MAX_FARM_PLOTS, PLOW_COST_V3, adjacentCropKeys, bonusHeadOf, hasMutationMonolith, hasPlowingMonolith, isRipe, maybeLureEpicBoss, overlapsExistingPlot, plantNames, plotKey, reject, rewardHarvest, validCoord, zombieDefaultMutation, zombieNames, type MutableGameplayState } from "../engineRules";

import type { CommandContext } from "./context";

export function applyFarmPlow(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "farm.plow" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, events } = cx;
  if (!validCoord(command.oc, state.farmSize) || !validCoord(command.or, state.farmSize)) return reject(sequence, "bad_coord");
  const key = plotKey(command.oc, command.or);
  if (state.farm.plots[key]?.state === "planted") return reject(sequence, "plot_occupied");
  if (state.farm.plots[key]?.state === "plowed") return reject(sequence, "already_plowed");
  if (!state.farm.plots[key] && overlapsExistingPlot(state.farm.plots, command.oc, command.or)) {
    return reject(sequence, "plot_overlap");
  }
  const free = hasPlowingMonolith(state);
  const cost = free ? 0 : PLOW_COST_V3;
  if (state.balance.gold < cost) return reject(sequence, "insufficient");
  if (!state.farm.plots[key] && Object.keys(state.farm.plots).length >= MAX_FARM_PLOTS) return reject(sequence, "farm_full");
  state.balance.gold -= cost;
  state.balance.xp += plowXp(free);
  state.farm.plots[key] = { state: "plowed" };
  events.push({ type: "kSoilPlowedNotification", subject: "Plow" }, { type: "kNewSoilPlowedNotification", subject: "Plow" });
  return { sequence, status: "applied" };
}

export function applyFarmPlant(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "farm.plant" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, level, options, events } = cx;
  if (!validCoord(command.oc, state.farmSize) || !validCoord(command.or, state.farmSize)) return reject(sequence, "bad_coord");
  const key = plotKey(command.oc, command.or);
  if (state.farm.plots[key]?.state === "planted") return reject(sequence, "plot_occupied");
  if (state.farm.plots[key]?.state !== "plowed") return reject(sequence, "not_plowed");
  const veg = cropEcon(command.cropKey);
  const zombie = zombieCropEcon(command.cropKey);
  if (!veg && !zombie) return reject(sequence, "bad_crop");
  const required = veg?.level ?? zombie?.level ?? 0;
  if (level < required) return reject(sequence, "locked");
  // Prize crops are opened by clearing a dual-invasion tier, on top of their level.
  if (!cropUnlocked(command.cropKey, state.raids.tiers)) return reject(sequence, "locked");
  const currency = zombie?.brains ? "brains" : "gold";
  const cost = veg?.cost ?? zombie?.cost ?? 0;
  if (state.balance[currency] < cost) return reject(sequence, "insufficient");
  // A ticket zombie (the Green Flower, Omni-Farmer's prize) is planted by spending its
  // ticket. Checked last so a refused plant never costs one.
  const ticket = zombie?.ticket;
  if (ticket && (state.inventory[ticket] ?? 0) < 1) return reject(sequence, "no_ticket");
  if (ticket) state.inventory[ticket] = (state.inventory[ticket] ?? 0) - 1;
  state.balance[currency] -= cost;
  // Roll this on the live client so the actor animation and leaf effect appear
  // immediately. It remains limited to vegetables and the existing 2x payout.
  const fertilized = !!veg && command.fertilized === true;
  state.farm.plots[key] = {
    state: "planted",
    cropKey: command.cropKey,
    plantedAt: options.now,
    // A no-Insta-Grow zombie takes its full grow time: no farmer or monolith speed-up
    // either, so "a day" means a day (owner, 2026-11-11). zombieGrowMs in the client's
    // JobSystem makes the same call.
    growMs: zombie?.noInstaGrow
      ? zombie.growMs
      : zombie
      ? farmerZombieGrowMs(
          zombie.growMs * (hasMutationMonolith(state) && zombieDefaultMutation(command.cropKey) ? 0.5 : 1),
          bonusHeadOf(state)
        )
      : veg?.growMs ?? 0,
    sell: veg?.sell ?? 0,
    xp: veg?.xp ?? zombie?.xp ?? 0,
    fertilized,
    zombie: !!zombie,
  };
  events.push({ type: "kCropPlantedNotification", subject: plantNames.get(command.cropKey) ?? zombieNames.get(command.cropKey) ?? command.cropKey });
  return { sequence, status: "applied" };
}

export function applyFarmHarvest(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "farm.harvest" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, options, events, created } = cx;
  const key = plotKey(command.oc, command.or);
  const plot = state.farm.plots[key];
  if (!plot || plot.state !== "planted") return reject(sequence, "nothing_planted");
  if (!isRipe(plot, options.now)) return reject(sequence, "not_grown");
  const createdBefore = created.length;
  const harvest = rewardHarvest(state, plot.cropKey, plot, options.id, created,
    options.random, adjacentCropKeys(state.farm.plots, command.oc, command.or));
  if (!harvest.ok) return reject(sequence, harvest.error);
  // After the harvest is known to have applied: a rejected one (a full army on a
  // zombie crop) leaves the crop in the ground, and a crop still standing has not
  // been pulled, so it cannot have lured anything.
  if (!plot.zombie) maybeLureEpicBoss(state, plot.cropKey, options);
  state.farm.plots[key] = { state: "spent", zombie: plot.zombie };
  events.push(harvest.event);
  const createdIds = created.slice(createdBefore);
  return { sequence, status: "applied", createdIds,
    createdZombieSources: createdIds.map((id) => ({ id, oc: command.oc, or: command.or })),
    ...(harvest.failed ? { failedZombiePlots: [{ oc: command.oc, or: command.or }] } : {}) };
}

export function applyFarmRemove(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "farm.remove" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  const key = plotKey(command.oc, command.or);
  if (!state.farm.plots[key]) return reject(sequence, "nothing_to_remove");
  delete state.farm.plots[key];
  return { sequence, status: "applied" };
}

export function applyFarmMove(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "farm.move" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  // Layout only: the plot record — crop, plantedAt, value, fertilised flag —
  // moves across untouched, so nothing about growth or payout is re-decided.
  if (!validCoord(command.oc, state.farmSize) || !validCoord(command.or, state.farmSize) ||
      !validCoord(command.toOc, state.farmSize) || !validCoord(command.toOr, state.farmSize)) {
    return reject(sequence, "bad_coord");
  }
  const from = plotKey(command.oc, command.or);
  const plot = state.farm.plots[from];
  if (!plot) return reject(sequence, "nothing_to_move");
  // Only BARE tilled ground moves. A planted plot's payout and its mutation
  // adjacency are decided where it sits, and spent soil is not tilled ground.
  if (plot.state !== "plowed") return reject(sequence, "plot_occupied");
  const to = plotKey(command.toOc, command.toOr);
  if (from === to) return { sequence, status: "applied" };
  // The destination may overlap the plot's OWN footprint (a one-tile nudge), so
  // judge the overlap with this plot already lifted off the board.
  const { [from]: _lifted, ...others } = state.farm.plots;
  if (others[to] || overlapsExistingPlot(others, command.toOc, command.toOr)) {
    return reject(sequence, "plot_overlap");
  }
  delete state.farm.plots[from];
  state.farm.plots[to] = plot;
  return { sequence, status: "applied" };
}
