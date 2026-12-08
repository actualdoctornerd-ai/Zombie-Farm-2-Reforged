// Zombie roster commands: selling, storing and deploying zombies, and the Zombie Pot's
// combine.

import type { CommandResult, GameplayCommand } from "../../../../src/net/protocol";
import { isHeadlessZombie, legalMutation, zombieSell } from "../../rosterCatalog";
import { combineMasks } from "../../../../src/zombie/mutations";
import { createMutationRandom, isCombinePromotion } from "../../../../src/zombie/combineSpecies";
import { unitSubjectAliases } from "../../../../src/quest/mutantSubjects";
import { activeUnits, combinedSpecies, combinerCombined, mutantSubjects, placedCapacity, reject, reservedInPot, storedUnits, zombieNames, type MutableGameplayState } from "../engineRules";

import type { CommandContext } from "./context";

export function applyRosterSell(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "roster.sell" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, events } = cx;
  const index = state.roster.findIndex((u) => u.id === command.unitId && !u.lockedByRaid);
  if (index < 0) return reject(sequence, "not_owned");
  const [unit] = state.roster.splice(index, 1);
  state.balance.gold += zombieSell(unit.key);
  events.push({ type: "kZombieSoldNotification", subject: zombieNames.get(unit.key) ?? unit.key });
  return { sequence, status: "applied" };
}

export function applyRosterStatus(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "roster.status" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  const unit = state.roster.find((candidate) => candidate.id === command.unitId && !candidate.lockedByRaid);
  if (!unit) return reject(sequence, "not_owned");
  if (unit.stored === command.stored) return reject(sequence, "no_effect");
  const capacity = placedCapacity(state);
  if (command.stored && state.roster.filter((candidate) =>
    candidate.stored && !candidate.lockedByRaid?.startsWith("pot:")).length >= capacity.storage) {
    return reject(sequence, "storage_full");
  }
  if (!command.stored && state.roster.filter((candidate) => !candidate.stored).length >= capacity.army) return reject(sequence, "army_full");
  unit.stored = command.stored;
  return { sequence, status: "applied" };
}

export function applyRosterCombineStart(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "roster.combine_start" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, level, events } = cx;
  if (command.parentAId === command.parentBId) return reject(sequence, "same_parent");
  const marker = `pot:${command.potId}`;
  if (state.roster.some((unit) => unit.lockedByRaid === marker)) return reject(sequence, "pot_busy");
  const a = state.roster.find((unit) => unit.id === command.parentAId && !unit.lockedByRaid);
  const b = state.roster.find((unit) => unit.id === command.parentBId && !unit.lockedByRaid);
  if (!a || !b) return reject(sequence, "not_owned");
  // Any zombie may go in either slot, specials and reward-only prizes included:
  // slot 1 is the child's species and slot 2 only donates its mutations. A prize
  // in slot 1 is how it gets mutated at all — it is never planted beside a crop.
  const requestedLevel = Number.isInteger(command.playerLevel) && command.playerLevel! >= 1
    ? command.playerLevel!
    : level;
  if (!combinedSpecies(state, a, b, Math.min(requestedLevel, level))) return reject(sequence, "special_pair");
  // Entering the Pot consumes both active slots immediately. The rows remain
  // reserved internally so collection can derive and validate the exact child.
  a.stored = true;
  b.stored = true;
  a.lockedByRaid = marker;
  b.lockedByRaid = marker;
  // ...and WHICH parent went into slot 1 is remembered here, because that is what
  // picks the child's species and it is the one thing the collect command an hour
  // later cannot be trusted for. See potSlots.
  state.potSlots = { ...state.potSlots, [command.potId]: a.id };
  events.push(combinerCombined(a, b));
  return { sequence, status: "applied" };
}

export function applyRosterCombine(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "roster.combine" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, level, options, events, created } = cx;
  if (command.parentAId === command.parentBId) return reject(sequence, "same_parent");
  const marker = command.potId ? `pot:${command.potId}` : undefined;
  // Unlocked fallback keeps pots started by the pre-reservation client
  // collectable after upgrade; new starts always take the marker path.
  const first = state.roster.find((u) => u.id === command.parentAId &&
    (marker ? u.lockedByRaid === marker : !u.lockedByRaid)) ??
    (marker ? state.roster.find((u) => u.id === command.parentAId && !u.lockedByRaid) : undefined);
  const second = state.roster.find((u) => u.id === command.parentBId &&
    (marker ? u.lockedByRaid === marker : !u.lockedByRaid)) ??
    (marker ? state.roster.find((u) => u.id === command.parentBId && !u.lockedByRaid) : undefined);
  if (!first || !second) return reject(sequence, "not_owned");
  const reserved = !!marker && first.lockedByRaid === marker && second.lockedByRaid === marker;
  if (marker && !reserved && (first.lockedByRaid || second.lockedByRaid)) return reject(sequence, "not_owned");
  // WHICH PARENT WAS SLOT 1 comes from what this pot recorded at START, not from the
  // command: slot 1 decides the child's species, and the command's order is only as
  // good as the collecting client's memory of a job it began an hour ago. A client
  // that rebuilt the job from the authoritative roster used to send them back in
  // CREATION order, handing the player slot 2's species. A job started before the pot
  // recorded its slots has nothing to consult, so it keeps trusting the command.
  const startedSlotOne = command.potId ? state.potSlots?.[command.potId] : undefined;
  const [a, b] = startedSlotOne === second.id ? [second, first] : [first, second];
  // A job with no slot-1 record predates it, and was started when a lone special
  // won from EITHER slot (and two specials were refused at start): it collects
  // under that rule, so a special put in slot 2 back then is not lost now.
  const legacy = !startedSlotOne;
  // Older clients omit the start level and retain collection-time behavior.
  // New clients send the persisted start level; capping it at the authoritative
  // current level prevents a forged value from unlocking the rare roll early.
  const requestedLevel = Number.isInteger(command.playerLevel) && command.playerLevel! >= 1
    ? command.playerLevel!
    : level;
  const resultKey = combinedSpecies(state, a, b, Math.min(requestedLevel, level), legacy);
  if (!resultKey) return reject(sequence, "special_pair");
  const capacity = placedCapacity(state);
  const activeAfterParents = activeUnits(state) - Number(!a.stored) - Number(!b.stored);
  // Where the child lands once both parents are consumed: the Mausoleum when the
  // collecting player asked for it (the Pot offers the crypt directly), otherwise
  // the army — falling back to the crypt for an unreserved legacy job whose farm is
  // full. Neither having room means it has nowhere to exist — and a farm with no
  // Mausoleum placed has NO crypt room at all — so the combine is refused rather
  // than flagging the child `stored` into a building the player does not own.
  // Decided BEFORE the parents leave the roster: rejecting afterwards would destroy
  // them for nothing. Consuming a crypt-bound parent frees its slot.
  const stored = command.stored === true || (!marker && activeAfterParents >= capacity.army);
  if (!stored && activeAfterParents >= capacity.army) {
    return reject(sequence, "capacity_full");
  }
  const freedCrypt = [a, b].filter((parent) => parent.stored && !reservedInPot(parent)).length;
  if (stored && storedUnits(state) - freedCrypt >= capacity.storage) {
    return reject(sequence, "capacity_full");
  }
  const id = options.id();
  // Mutation inheritance never invents a new bit. It carries one mutation per
  // anatomical slot and settles a same-slot conflict with a coin flip seeded by the
  // parent pair, the same flip the client's Pot previews (createMutationRandom). A
  // headless child then drops the head/hair-eye bits it cannot wear — the client
  // strips them in makeOwned, so storing them here would diverge (e.g. a
  // carrot-eyed slot-2 parent giving a Party Zombie eyes it can't show).
  const mutation = legalMutation(
    resultKey, combineMasks(a.mutation, b.mutation, isHeadlessZombie(resultKey),
      createMutationRandom(a.id, b.id))
  );
  state.roster = state.roster.filter((u) => u.id !== a.id && u.id !== b.id);
  if (command.potId && state.potSlots?.[command.potId]) {
    const remaining = { ...state.potSlots };
    delete remaining[command.potId];
    state.potSlots = remaining;
  }
  state.roster.push({ id, key: resultKey, mutation, invasions: 0, stored });
  created.push(id);
  if (!reserved) events.push(combinerCombined(a, b));
  // EVERY collection, promotion or not, farm or crypt. "Collect N zombies from the
  // Zombie Pot" needs a signal that fires whenever the Pot hands something over;
  // the promotion-gated event below cannot serve that, and gating on `stored` would
  // punish the player for the one destination a full farm leaves them.
  events.push({
    type: "kCombinerCollectedNotification",
    subject: zombieNames.get(resultKey) ?? resultKey,
    aliases: unitSubjectAliases(zombieNames.get(resultKey) ?? resultKey, mutation, mutantSubjects),
  });
  // The harvest notification (the "Combine for a <silver>" quests) is only
  // earned by a species neither parent was — re-cooking a silver hands slot 1's
  // own species back and must not close the objective. See isCombinePromotion.
  if (isCombinePromotion(resultKey, a.key, b.key)) {
    events.push({
      type: "kCombinerHarvestedNotification",
      subject: zombieNames.get(resultKey) ?? resultKey,
      aliases: unitSubjectAliases(zombieNames.get(resultKey) ?? resultKey, mutation, mutantSubjects),
    });
  }
  return { sequence, status: "applied", createdIds: [id] };
}
