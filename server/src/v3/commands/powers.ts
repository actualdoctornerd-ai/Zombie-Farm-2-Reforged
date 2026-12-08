// Consumable boost commands: buying boosts and using them on the farm.

import { MAX_BOOST_BUY_COUNT, type CommandResult, type FarmPlotProjection, type GameplayCommand } from "../../../../src/net/protocol";
import { boostEcon, MAX_STACK } from "../../boostCatalog";
import { zombieCropEcon } from "../../zombieCropCatalog";
import { farmerGold } from "../../../../src/farmer";
import { plowXp } from "../../../../src/farmRewards";
import { addAwardedZombie, adjacentCropKeys, bonusHeadOf, clone, hasPlowingMonolith, isRipe, maybeLureEpicBoss, objectRules, ownsZombieKey, plotKey, reject, rewardHarvest, type MutableGameplayState } from "../engineRules";

import type { CommandContext } from "./context";

export function applyPowerBuy(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "power.buy" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, level } = cx;
  const boost = boostEcon(command.key);
  if (!boost) return reject(sequence, "bad_item");
  // A granted-only item (the Green Flower Ticket) has a zero price, so without this
  // anyone could stock up on it for free.
  if (boost.notForSale) return reject(sequence, "not_for_sale");
  if (level < boost.level) return reject(sequence, "locked");
  // `count` packs in one all-or-nothing step: the player can afford and stack
  // every one of them, or none is bought.
  const count = command.count ?? 1;
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_BOOST_BUY_COUNT) {
    return reject(sequence, "bad_item");
  }
  const currency = boost.brains ? "brains" : "gold";
  if (state.balance[currency] < boost.cost * count) return reject(sequence, "insufficient");
  const have = state.inventory[command.key] ?? 0;
  if (have + boost.perPurchase * count > MAX_STACK) return reject(sequence, "stack_full");
  state.balance[currency] -= boost.cost * count;
  state.inventory[command.key] = have + boost.perPurchase * count;
  return { sequence, status: "applied" };
}

export function applyPowerUse(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "power.use" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, options, events, created } = cx;
  const boost = boostEcon(command.key);
  if (!boost) return reject(sequence, "bad_item");
  const have = state.inventory[command.key] ?? 0;
  if (have < 1) return reject(sequence, "none_owned");
  if (boost?.gift) {
    if (ownsZombieKey(state, boost.gift)) return reject(sequence, "already_owned");
    const id = options.id();
    const placed = addAwardedZombie(state, boost.gift, id);
    state.inventory[command.key] = have - 1;
    // A voucher zombie filed in Received has no roster row until it is claimed,
    // so it must not be aliased onto a client-side unit that cannot exist yet.
    if (!placed) return { sequence, status: "applied" };
    created.push(id);
    return { sequence, status: "applied", createdIds: [id] };
  }
  let effects = 0;
  const createdBefore = created.length;
  const createdZombieSources: { id: string; oc: number; or: number }[] = [];
  const failedZombiePlots: { oc: number; or: number }[] = [];
  if (command.key === "insta_plow") {
    for (const [key, plot] of Object.entries(state.farm.plots)) {
      if (plot.state !== "spent") continue;
      state.farm.plots[key] = { state: "plowed" };
      // Insta-Plow waives the gold cost, but otherwise rewards each plot like
      // a manual plow (including the Plowing Monolith's XP tradeoff).
      state.balance.xp += plowXp(hasPlowingMonolith(state));
      effects++;
      events.push(
        { type: "kSoilPlowedNotification", subject: "Plow" },
        { type: "kNewSoilPlowedNotification", subject: "Plow" },
      );
    }
  } else if (command.key === "insta_harvest") {
    const mutationPlots = clone(state.farm.plots);
    const ripe = Object.entries(state.farm.plots)
      .filter((entry): entry is [string, Extract<FarmPlotProjection, { state: "planted" }>] => entry[1].state === "planted" && isRipe(entry[1], options.now))
      .sort((a, b) => a[1].plantedAt - b[1].plantedAt || a[0].localeCompare(b[0]));
    for (const [key, plot] of ripe) {
      // The player's "Insta-Harvest Zombies" setting off: zombie crops stay planted.
      if (command.skipZombies && plot.zombie) continue;
      const createdAt = created.length;
      const [oc, or] = key.split(":").map(Number);
      const harvest = rewardHarvest(state, plot.cropKey, plot, options.id, created,
        options.random, adjacentCropKeys(mutationPlots, oc, or));
      if (!harvest.ok) continue; // capacity-full zombie crops remain planted
      if (harvest.failed) failedZombiePlots.push({ oc, or });
      // One sweep can pull dozens of favourite crops. Each rolls, but the first to
      // hit leaves an event running, and maybeLureEpicBoss refuses from then on —
      // so a field-wide Insta-Harvest can start one event, never a queue of them.
      if (!plot.zombie) maybeLureEpicBoss(state, plot.cropKey, options);
      if (created.length > createdAt) {
        createdZombieSources.push({ id: created[created.length - 1], oc, or });
      }
      state.farm.plots[key] = { state: "spent", zombie: plot.zombie };
      effects++;
      events.push(harvest.event);
    }
    // Insta-Harvest includes every ripe placed fruit tree in this same atomic
    // activation, using the normal tree rewards and regrow timing.
    for (const obj of state.objects.objects) {
      if (obj.status !== "placed") continue;
      const rule = objectRules.get(obj.catalogKey);
      if (!rule?.growMs || !rule.harvestValue || (obj.readyAt ?? 0) > options.now) continue;
      state.balance.gold += farmerGold(rule.harvestValue, bonusHeadOf(state));
      obj.readyAt = options.now + rule.growMs;
      effects++;
      events.push({ type: "kCropHarvestedNotification", subject: rule.name });
    }
  } else if (command.key === "insta_grow") {
    if (command.target === "zombie_pot") {
      // Zombie Pot timers/jobs are presentation state until collection. The
      // client emits this command only after finishCombineNow succeeds, while
      // roster.combine separately validates both authoritative parents and
      // derives the result. Requiring a Pot in the functional-object projection
      // here falsely rolls back boosts used on legacy/restored Pots even though
      // the subsequent (including rare-special) collection is valid.
      effects = 1;
    } else {
      const key = plotKey(command.oc ?? -1, command.or ?? -1);
      const plot = state.farm.plots[key];
      // The client uses the exact grow timer while ordinary harvests allow a
      // small latency grace. Accept a targeted planted crop even if it has just
      // entered that grace window; otherwise a legitimate boost followed by a
      // harvest reports a misleading `no_effect` state-change rollback.
      // A no-Insta-Grow crop (the Green Flower Zombie) refuses: `no_effect`, and the
      // boost is not spent.
      if (plot?.state === "planted" && !(plot.cropKey && zombieCropEcon(plot.cropKey)?.noInstaGrow)) {
        plot.plantedAt = options.now - plot.growMs;
        effects = 1;
      }
    }
  } else {
    // Raid-only powers are consumed at raid start, not through ordinary commands.
    return reject(sequence, "wrong_context");
  }
  if (!effects) return reject(sequence, "no_effect");
  state.inventory[command.key] = have - 1;
  const createdIds = created.slice(createdBefore);
  return { sequence, status: "applied", createdIds,
    ...(command.key === "insta_harvest"
      ? { createdZombieSources, ...(failedZombiePlots.length ? { failedZombiePlots } : {}) }
      : {}) };
}
