// Shed and Received commands: claiming, refunding and moving stored items.

import type { CommandResult, GameplayCommand } from "../../../../src/net/protocol";
import { MAX_STACK } from "../../boostCatalog";
import { objectEcon, objectSellGold } from "../../objectCatalog";
import { planClaim } from "../../storage";
import { parseReceivedZombie } from "../../../../src/zombie/receivedReward";
import { CLIENT_INSTANCE_ID, MAX_FUNCTIONAL_OBJECTS, activeUnits, isMemorial, objectRules, placedCapacity, reject, shedCapacity, storedItemTotal, storedUnits, type MutableGameplayState } from "../engineRules";

import type { CommandContext } from "./context";

export function applyStorageClaim(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "storage.claim" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, options } = cx;
  const have = state.storage.received[command.itemName] ?? 0;
  const zombie = parseReceivedZombie(command.itemName);
  if (zombie) {
    if (have < 1) return reject(sequence, "none_owned");
    const cap = placedCapacity(state);
    if (state.roster.some((unit) => unit.id === zombie.id)) return reject(sequence, "already_owned");
    // The farm first, exactly like addAwardedZombie. This claim used to be
    // Mausoleum-ONLY, so a player whose army had since made room still could not
    // take delivery of a reward they had already earned — a full crypt stranded it
    // indefinitely. Storage is the fallback, not the requirement.
    const stored = activeUnits(state) >= cap.army;
    if (stored) {
      if (cap.storage <= 0) return reject(sequence, "need_mausoleum");
      if (storedUnits(state) >= cap.storage) return reject(sequence, "storage_full");
    }
    state.storage.received[command.itemName] = have - 1;
    state.roster.push({ ...zombie, stored });
    return { sequence, status: "applied", createdIds: [zombie.id] };
  }
  const plan = planClaim(command.itemName, have);
  if (!plan.ok) return reject(sequence, plan.error);
  if (plan.kind === "boost") {
    const count = state.inventory[plan.boostKey] ?? 0;
    if (count >= MAX_STACK) return reject(sequence, "stack_full");
    state.storage.received[command.itemName] = have - 1;
    state.inventory[plan.boostKey] = count + 1;
    return { sequence, status: "applied" };
  }
  if (state.objects.objects.length >= MAX_FUNCTIONAL_OBJECTS) return reject(sequence, "object_limit");
  const requested = command.clientInstanceId;
  const instanceId = requested && CLIENT_INSTANCE_ID.test(requested) &&
    !state.objects.objects.some((object) => object.instanceId === requested) ? requested : options.id();
  state.storage.received[command.itemName] = have - 1;
  const rule = objectRules.get(plan.objectKey);
  state.objects.objects.push({
    instanceId, catalogKey: plan.objectKey, status: "placed",
    ...(rule?.growMs ? { readyAt: options.now + rule.growMs } : {}),
  });
  return { sequence, status: "applied", createdIds: [instanceId] };
}

export function applyStorageRefund(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "storage.refund" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  // Selling a Received reward outright. This exists because the obvious shape —
  // claim it into an object, then refund that object — cannot work on a full farm:
  // storage.claim is capped by MAX_FUNCTIONAL_OBJECTS, so the claim is refused and
  // the refund behind it dies as a dependency. The player was then holding a reward
  // they could neither place NOR sell, with the object cap as the thing standing in
  // the way of the one action that would have made room. Nothing is minted here, so
  // the cap is not consulted at all.
  const have = state.storage.received[command.itemName] ?? 0;
  // A Received zombie is roster business (roster.sell), not an object sale.
  if (parseReceivedZombie(command.itemName)) return reject(sequence, "bad_item");
  const plan = planClaim(command.itemName, have);
  if (!plan.ok) return reject(sequence, plan.error);
  // A boost is stock, not furniture: it has no object to price and claiming it
  // never touched the object cap in the first place.
  if (plan.kind !== "object") return reject(sequence, "not_sellable");
  const econ = objectEcon(plan.objectKey);
  if (!econ) return reject(sequence, "bad_item");
  // The same rule object.refund enforces: functional buildings are permanent, the
  // Memorial Statue excepted. Kept in step deliberately — a reward that cannot be
  // sold off the farm must not become sellable by never reaching it.
  if (objectRules.get(plan.objectKey)?.category === "functional" && !isMemorial(plan.objectKey)) {
    return reject(sequence, "not_sellable");
  }
  state.storage.received[command.itemName] = have - 1;
  // purchaseCost null: an award has no price to derive a refund from, so this takes
  // the authored `awardedSellValue` branch — the same number object.refund pays for
  // the same prize, and the same one the client quotes in the confirm dialog.
  state.balance.gold += objectSellGold(plan.objectKey, econ, null, econ.brains);
  return { sequence, status: "applied" };
}

export function applyStorageMove(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "storage.move" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  if (!Number.isInteger(command.quantity) || command.quantity <= 0 || command.quantity > 225) return reject(sequence, "bad_quantity");
  // A Received zombie is not a shed item: moving its marker into the item bucket
  // would strand the unit where nothing can claim it.
  if (parseReceivedZombie(command.itemKey)) return reject(sequence, "bad_item");
  const from = command.direction === "store" ? state.storage.received : state.storage.stored;
  const to = command.direction === "store" ? state.storage.stored : state.storage.received;
  if ((from[command.itemKey] ?? 0) < command.quantity) return reject(sequence, "insufficient_items");
  // The shed's item capacity is authoritative here. The retired v2 route enforced
  // it (planStore, via shedCapacity) and v3 dropped it on the way over, leaving the
  // cap client-side only — so an edited client could stuff a Shabby Shed with any
  // number of items and the server would file every one of them.
  if (command.direction === "store" &&
      storedItemTotal(state) + command.quantity > shedCapacity(state)) {
    return reject(sequence, "shed_full");
  }
  from[command.itemKey] -= command.quantity;
  to[command.itemKey] = (to[command.itemKey] ?? 0) + command.quantity;
  return { sequence, status: "applied" };
}
