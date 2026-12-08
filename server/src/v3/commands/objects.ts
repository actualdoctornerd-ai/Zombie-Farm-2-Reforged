// Placed-object commands: buying, refunding and upgrading objects, their work status,
// the Memorial Statue's occupant, and harvesting trees.

import { MAX_PET_PENS, type CommandResult, type GameplayCommand } from "../../../../src/net/protocol";
import { objectBuyXp, objectEcon, objectSellGold } from "../../objectCatalog";
import { farmerGold } from "../../../../src/farmer";
import { decorAvailable } from "../../../../src/decorThemes";
import { CLIENT_INSTANCE_ID, MAX_FARM_PLOTS, MAX_FUNCTIONAL_OBJECTS, SHED_STEP_SLOTS, WAREHOUSE_SLOTS, baseMausoleumSlots, bonusHeadOf, isMemorial, memorialName, nextMausoleumTier, objectAliases, objectRules, reject, releaseMemorial, type MutableGameplayState } from "../engineRules";

import type { CommandContext } from "./context";

export function applyObjectBuy(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "object.buy" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, level, options, events } = cx;
  const econ = objectEcon(command.catalogKey);
  if (!econ || econ.cost <= 0) return reject(sequence, "bad_item");
  if (state.objects.objects.length >= MAX_FUNCTIONAL_OBJECTS) return reject(sequence, "object_limit");
  if (level < econ.level) return reject(sequence, "locked");
  // Seasonal decor sells only while its theme is on the allow-list. The market
  // hides those cards; this is what makes hiding them enforceable. BUYING only —
  // object.place/status/restore stay open so an owned decor is never stranded.
  if (!decorAvailable(objectRules.get(command.catalogKey))) return reject(sequence, "locked");
  // Only the base Mausoleum is sold; its upgrade tiers are reachable solely
  // through object.upgrade, one rung at a time.
  const buySlots = objectRules.get(command.catalogKey)?.zombieSlots ?? 0;
  if (buySlots > 0 && buySlots !== baseMausoleumSlots) return reject(sequence, "bad_item");
  // Likewise a Warehouse expansion is an upgrade only (see object.upgrade).
  if ((objectRules.get(command.catalogKey)?.storageSlots ?? 0) > WAREHOUSE_SLOTS) {
    return reject(sequence, "bad_item");
  }
  const isZombiePot = command.catalogKey === "zombieCombiner";
  // `functional` normally means one per farm. Two exceptions: the Zombie Pot's
  // three, and the Memorial Statue, which has no cap at all — it is bought once
  // per zombie the player wants to remember. Mirrors placeablePurchaseLimit.
  const purchaseLimit = isZombiePot ? 3
    : command.catalogKey === "pettingZoo" ? MAX_PET_PENS
    : isMemorial(command.catalogKey) ? undefined
    : objectRules.get(command.catalogKey)?.category === "functional" ? 1 : undefined;
  if (purchaseLimit !== undefined && state.objects.objects.filter((object) =>
    object.catalogKey === command.catalogKey).length >= purchaseLimit) {
    return reject(sequence, "object_limit");
  }
  const cost = isZombiePot ? (state.zombiePotBought ? 3 : 500) : econ.cost;
  const currency = isZombiePot
    ? (state.zombiePotBought ? "brains" : "gold")
    : (econ.brains ? "brains" : "gold");
  if (state.balance[currency] < cost) return reject(sequence, "insufficient");
  const requested = command.clientInstanceId;
  const instanceId = requested && CLIENT_INSTANCE_ID.test(requested) &&
    !state.objects.objects.some((o) => o.instanceId === requested) ? requested : options.id();
  state.balance[currency] -= cost;
  state.balance.xp += objectBuyXp(
    cost,
    econ.xp,
    currency === "brains",
    econ.purchaseLimit !== undefined
  );
  if (isZombiePot) state.zombiePotBought = true;
  const rule = objectRules.get(command.catalogKey);
  state.objects.objects.push({ instanceId, catalogKey: command.catalogKey, status: "placed",
    ...(isZombiePot ? { purchaseCost: cost, purchaseCurrency: currency } : {}),
    ...(rule?.growMs ? { readyAt: options.now + rule.growMs } : {}) });
  events.push({ type: "kItemBoughtNotification", subject: rule?.name ?? command.catalogKey,
    aliases: objectAliases.get(command.catalogKey) as string[] | undefined });
  return { sequence, status: "applied", createdIds: [instanceId] };
}

export function applyObjectRefund(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "object.refund" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, options } = cx;
  const index = state.objects.objects.findIndex((o) => o.instanceId === command.instanceId);
  if (index < 0) return reject(sequence, "not_owned");
  const obj = state.objects.objects[index];
  const econ = objectEcon(obj.catalogKey);
  if (!econ) return reject(sequence, "bad_item");
  // Functional buildings are permanent. The Memorial Statue is the exception:
  // it is bought in quantity, so it has to be reversible.
  if (objectRules.get(obj.catalogKey)?.category === "functional" && !isMemorial(obj.catalogKey)) {
    return reject(sequence, "not_sellable");
  }
  // Selling the plinth must not bury the zombie on it a second time.
  releaseMemorial(state, obj.instanceId, options.now);
  state.objects.objects.splice(index, 1);
  const boughtWithBrains = (obj.purchaseCurrency ?? (econ.brains ? "brains" : "gold")) === "brains";
  // An invasion prize has no purchase price, so it sells for its authored value
  // rather than the one-gold floor a cost-0 item would otherwise refund.
  state.balance.gold += objectSellGold(
    obj.catalogKey, econ, obj.purchaseCost ?? null, boughtWithBrains
  );
  return { sequence, status: "applied" };
}

export function applyObjectUpgrade(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "object.upgrade" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, level, options, events } = cx;
  let obj = state.objects.objects.find((candidate) => candidate.instanceId === command.instanceId);
  const econ = objectEcon(command.catalogKey);
  // The free starter shed (storage01) is presentation-only and is deliberately
  // never inserted into the server-owned object document. Its first paid upgrade
  // therefore has no source instance to mutate. Adopt that existing client id as
  // a placed storage02 while still charging the full catalog price; every later
  // shed tier must continue to upgrade an owned server object.
  // Adoption is the one upgrade path that INSERTS a client-named object rather than
  // mutating one the server already minted, so it takes the same id fence as
  // object.buy and storage.claim. Without it this was the only door into the object
  // document that accepted any 128-character string the command carried.
  const adoptsFreeStarterShed = !obj && command.catalogKey === "storage02" &&
    CLIENT_INSTANCE_ID.test(command.instanceId);
  if (!obj && !adoptsFreeStarterShed) return reject(sequence, "not_owned");
  if (adoptsFreeStarterShed && state.objects.objects.length >= MAX_FUNCTIONAL_OBJECTS) {
    return reject(sequence, "object_limit");
  }
  if (!econ || econ.cost <= 0) return reject(sequence, "bad_item");
  if (level < econ.level) return reject(sequence, "locked");
  if (state.objects.objects.some((candidate) => candidate !== obj &&
    candidate.catalogKey === command.catalogKey) &&
    objectRules.get(command.catalogKey)?.category === "functional") {
    return reject(sequence, "object_limit");
  }
  // Mausoleum tiers are priced per STEP, so only the rung directly above the
  // building being upgraded is payable — and only a Mausoleum can climb it.
  const targetSlots = objectRules.get(command.catalogKey)?.zombieSlots ?? 0;
  if (targetSlots > 0) {
    const fromSlots = obj ? objectRules.get(obj.catalogKey)?.zombieSlots ?? 0 : 0;
    if (fromSlots <= 0 || nextMausoleumTier(fromSlots)?.key !== command.catalogKey) {
      return reject(sequence, "bad_tier");
    }
  }
  // The Warehouse expansions (above the 80-slot Zombie Warehouse) are a ladder too:
  // priced to be climbed, 9.6M for all eight, so each is bought only over the shed
  // one rung below it. Without this an edited client could jump straight from the
  // Warehouse to the top for the price of the last rung. The sheds below keep the
  // source's rule: any bigger shed may be bought outright.
  const shedSlots = objectRules.get(command.catalogKey)?.storageSlots ?? 0;
  if (shedSlots > WAREHOUSE_SLOTS) {
    const fromSlots = obj ? objectRules.get(obj.catalogKey)?.storageSlots ?? 0 : 0;
    if (fromSlots !== shedSlots - SHED_STEP_SLOTS) return reject(sequence, "bad_tier");
  }
  const currency = econ.brains ? "brains" : "gold";
  if (state.balance[currency] < econ.cost) return reject(sequence, "insufficient");
  state.balance[currency] -= econ.cost;
  state.balance.xp += objectBuyXp(
    econ.cost,
    econ.xp,
    currency === "brains",
    econ.purchaseLimit !== undefined
  );
  if (obj) obj.catalogKey = command.catalogKey;
  else {
    obj = { instanceId: command.instanceId, catalogKey: command.catalogKey, status: "placed" };
    state.objects.objects.push(obj);
  }
  const rule = objectRules.get(command.catalogKey);
  obj.readyAt = rule?.growMs ? options.now + rule.growMs : undefined;
  events.push({ type: "kItemBoughtNotification", subject: rule?.name ?? command.catalogKey,
    aliases: objectAliases.get(command.catalogKey) as string[] | undefined });
  return { sequence, status: "applied" };
}

export function applyObjectStatus(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "object.status" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, options } = cx;
  const obj = state.objects.objects.find((o) => o.instanceId === command.instanceId);
  if (!obj) return reject(sequence, "not_owned");
  // A building that HOLDS things cannot itself be put away — packing the Mausoleum
  // into the shed would take the crypt out from under its occupants and leave them
  // stored nowhere, and the shed cannot contain itself. The client's `canStore`
  // already refuses both; this is the authoritative half of that rule.
  const rule = objectRules.get(obj.catalogKey);
  if (command.status === "stored" && ((rule?.zombieSlots ?? 0) > 0 || (rule?.storageSlots ?? 0) > 0)) {
    return reject(sequence, "not_storable");
  }
  // The shed holds a key and a count, so a shelved statue is always a bare
  // plinth: its occupant goes back to the graveyard rather than into storage.
  if (command.status === "stored") releaseMemorial(state, obj.instanceId, options.now);
  obj.status = command.status;
  return { sequence, status: "applied" };
}

export function applyMemorialEnshrine(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "memorial.enshrine" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  const obj = state.objects.objects.find((o) => o.instanceId === command.instanceId);
  if (!obj || obj.status !== "placed" || !isMemorial(obj.catalogKey)) {
    return reject(sequence, "not_owned");
  }
  const fallen = (state.fallen ?? []).find((f) => f.id === command.unitId);
  // Only a zombie this account actually lost, and only one that is not already
  // standing somewhere. Both are what stop a client inventing an occupant.
  if (!fallen) return reject(sequence, "not_owned");
  if (fallen.memorialObjectId) return reject(sequence, "already_enshrined");
  if ((state.fallen ?? []).some((f) => f.memorialObjectId === command.instanceId)) {
    return reject(sequence, "statue_occupied");
  }
  fallen.memorialObjectId = command.instanceId;
  // The name is the one client-authored field, exactly as it is for a living
  // unit. Normalized here so a hostile client cannot park control characters or
  // a novel on a plinth other players can see.
  const named = memorialName(command.name);
  if (named) fallen.name = named;
  return { sequence, status: "applied" };
}

export function applyMemorialClear(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "memorial.clear" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, options } = cx;
  const obj = state.objects.objects.find((o) => o.instanceId === command.instanceId);
  if (!obj || !isMemorial(obj.catalogKey)) return reject(sequence, "not_owned");
  if (!releaseMemorial(state, command.instanceId, options.now)) return reject(sequence, "no_effect");
  return { sequence, status: "applied" };
}

export function applyObjectHarvestTrees(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "object.harvest_trees" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, options, events } = cx;
  const ids = [...new Set(command.instanceIds)].slice(0, MAX_FARM_PLOTS);
  let harvested = 0;
  for (const id of ids) {
    const obj = state.objects.objects.find((o) => o.instanceId === id && o.status === "placed");
    const rule = obj ? objectRules.get(obj.catalogKey) : undefined;
    if (!obj || !rule?.growMs || !rule.harvestValue || (obj.readyAt ?? 0) > options.now) continue;
    state.balance.gold += farmerGold(rule.harvestValue, bonusHeadOf(state));
    obj.readyAt = options.now + rule.growMs;
    harvested++;
    events.push({ type: "kCropHarvestedNotification", subject: rule.name });
  }
  return harvested ? { sequence, status: "applied" } : reject(sequence, "no_effect");
}
