// Shop commands that are not objects: Farm Size, ground climates, the farmer's heads,
// pets and Pet Pens.

import { MAX_PEN_SLOTS, type CommandResult, type GameplayCommand } from "../../../../src/net/protocol";
import { normalizePenSlots, withoutPenPet } from "../../../../src/petPens";
import { levelForXp } from "../../levels";
import { climateCost, nextSize, sizeTier } from "../../shopCatalog";
import { ENDLESS_EXPANSION_SIZE, endlessPerksFor } from "../../../../src/raid/endlessPerks";
import { farmerHeadHasEffect, farmerHeadXp } from "../../../../src/farmer";
import { OMNI_FARMER_EXPANSION_SIZE, omniFarmerUnlocked } from "../../../../src/quest/omniFarmer";
import { farmerHeads, pets, reject, type MutableGameplayState } from "../engineRules";

import type { CommandContext } from "./context";

export function applyShopSize(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "shop.size" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, level } = cx;
  const tier = sizeTier(command.size);
  if (!tier || nextSize(state.farmSize) !== command.size) return reject(sequence, "bad_tier");
  if (level < tier.level) return reject(sequence, "locked");
  // The 80x80 farm is for sale only past Endless Tier 6 (raid/endlessPerks.ts).
  if (command.size === ENDLESS_EXPANSION_SIZE && !endlessPerksFor(state.endlessBestTier ?? 0).expansion) {
    return reject(sequence, "locked");
  }
  // The 90x90 farm is for sale only once Omni-Farmer is complete (quest/omniFarmer.ts).
  if (command.size === OMNI_FARMER_EXPANSION_SIZE && !omniFarmerUnlocked(state.quests.completed)) {
    return reject(sequence, "locked");
  }
  const cost = command.currency === "gold" ? tier.gold : tier.brains;
  if (state.balance[command.currency] < cost) return reject(sequence, "insufficient");
  state.balance[command.currency] -= cost;
  state.farmSize = command.size;
  return { sequence, status: "applied" };
}

export function applyShopClimate(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "shop.climate" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  const cost = climateCost(command.terrain);
  if (cost === undefined || cost <= 0) return reject(sequence, "bad_climate");
  if (state.climates.includes(command.terrain)) return reject(sequence, "already_owned");
  if (state.balance.gold < cost) return reject(sequence, "insufficient");
  state.balance.gold -= cost;
  state.climates.push(command.terrain);
  return { sequence, status: "applied" };
}

export function applyFarmerBuy(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "farmer.buy" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  const head = farmerHeads.get(command.headId);
  if (!head || !head.cost) return reject(sequence, "bad_item");
  if (state.farmerHeads.includes(head.id)) return reject(sequence, "already_owned");
  const currency = head.brains ? "brains" : "gold";
  if (state.balance[currency] < head.cost) return reject(sequence, "insufficient");
  state.balance[currency] -= head.cost;
  // XP for the purchase, derived here from the catalog price rather than taken
  // from the client — the optimistic amount the client showed is only a preview.
  state.balance.xp += farmerHeadXp(head);
  state.farmerHeads.push(head.id);
  return { sequence, status: "applied" };
}

export function applyFarmerEquip(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "farmer.equip" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  if (!state.farmerHeads.includes(command.headId)) return reject(sequence, "not_owned");
  state.farmerHeadId = command.headId;
  return { sequence, status: "applied" };
}

export function applyFarmerBonus(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "farmer.bonus" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  // null un-pins: the worn head goes back to supplying the bonus.
  if (command.headId === null) {
    state.farmerBonusHeadId = null;
    return { sequence, status: "applied" };
  }
  if (!state.farmerHeads.includes(command.headId)) return reject(sequence, "not_owned");
  if (!farmerHeadHasEffect(command.headId)) return reject(sequence, "bad_item");
  state.farmerBonusHeadId = command.headId;
  return { sequence, status: "applied" };
}

export function applyPetBuy(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "pet.buy" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  const pet = pets.get(command.petKey);
  if (!pet || pet.hidden || !pet.brains || pet.cost <= 0) return reject(sequence, "bad_item");
  if (state.ownedPets.includes(pet.key)) return reject(sequence, "already_owned");
  if (levelForXp(state.balance.xp) < pet.level) return reject(sequence, "locked");
  if (state.balance.brains < pet.cost) return reject(sequence, "insufficient");
  state.balance.brains -= pet.cost;
  state.balance.xp += pet.xp;
  state.ownedPets.push(pet.key);
  state.activePet = pet.key;
  return { sequence, status: "applied" };
}

export function applyPetEquip(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "pet.equip" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  if (command.petKey !== null && !state.ownedPets.includes(command.petKey)) {
    return reject(sequence, "not_owned");
  }
  state.activePet = command.petKey;
  if (command.petKey !== null) state.penPets = withoutPenPet(state.penPets, command.petKey);
  return { sequence, status: "applied" };
}

export function applyPetPen(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "pet.pen" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  // Pen SLOTS (src/petPens.ts): "" is an empty slot, every pet at most once.
  const pets = command.petKeys.filter(Boolean);
  if (command.petKeys.length > MAX_PEN_SLOTS || new Set(pets).size !== pets.length) {
    return reject(sequence, "bad_selection");
  }
  if (pets.some((key) => !state.ownedPets.includes(key))) return reject(sequence, "not_owned");
  state.penPets = normalizePenSlots(command.petKeys);
  if (state.activePet && pets.includes(state.activePet)) state.activePet = null;
  return { sequence, status: "applied" };
}
