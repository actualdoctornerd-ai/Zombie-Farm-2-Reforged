// Progress commands: periodic quests, Epic Boss tokens and the tutorial reward.

import { EPIC_BOSS_TOKEN_GRANT_LIMIT, type CommandResult, type GameplayCommand } from "../../../../src/net/protocol";
import { XP_THRESHOLDS } from "../../levels";
import { claimPeriodicQuest, generatePeriodicSet, unlockLevel, xpToNextLevel } from "../../../../src/quest/periodic/generate";
import { periodIndex } from "../../../../src/quest/periodic/periods";
import { periodicStateOf, reject, type MutableGameplayState } from "../engineRules";

import type { CommandContext } from "./context";

export function applyQuestPeriodicClaim(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "quest.periodic_claim" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  // The set has already been rolled forward to `now` by applyCommandBatch, so a
  // quest id belonging to yesterday is simply absent and lands on `no_such_quest`.
  // That is the expiry rule: an unclaimed daily is worth nothing once its day ends.
  const claim = claimPeriodicQuest(periodicStateOf(state), command.scope, command.questId);
  if (!claim.ok) return reject(sequence, claim.error);
  state.balance.xp += claim.xp;
  return { sequence, status: "applied" };
}

export function applyQuestPeriodicAuthor(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "quest.periodic_author" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, level, options } = cx;
  // The client drew this scope's board itself the instant it qualified (the
  // level-up it saw optimistically, or a rollover) and is asking for the SAME one.
  // Nothing about the board is read off the command: the period comes from the
  // server clock, the level is clamped to the XP the server holds — `level` here
  // already includes what the commands earlier in this batch earned, which is how
  // the batch that crosses level 5 lands its board in its own response — and the
  // generator is the shared deterministic one. A forged command can therefore at
  // most ask for a board sized for a LOWER level than it has earned. A scope that
  // already holds this period's board is left exactly as it is: re-rolling would
  // be a free reset of its counts and claims, which is the per-day cap's backbone.
  const period = periodIndex(command.scope, options.now);
  const authored = Math.min(command.level, level);
  if (authored < unlockLevel(command.scope)) return reject(sequence, "below_unlock");
  const periodic = periodicStateOf(state);
  if (periodic[command.scope]?.period === period) return reject(sequence, "already_authored");
  periodic[command.scope] = generatePeriodicSet({
    accountId: options.accountId, scope: command.scope, period, level: authored,
    xpToNext: xpToNextLevel(authored, XP_THRESHOLDS),
  });
  return { sequence, status: "applied" };
}

export function applyEpicBossToken(
  state: MutableGameplayState,
  command: Extract<GameplayCommand, { type: "epicBoss.token" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence, options } = cx;
  // Taken on trust. The client rolled this token when it harvested the crop (see
  // GameplayCommand in protocol.ts); the only things checked are that the event it
  // names is the one actually running and that the batch cannot carry an absurd
  // count. A stale or finished run drops the grant rather than moving it forward.
  const run = state.epicBoss;
  if (!run || run.runId !== command.runId) return reject(sequence, "inactive");
  if (run.completedAt || run.expiresAt <= options.now) return reject(sequence, "inactive");
  const count = command.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > EPIC_BOSS_TOKEN_GRANT_LIMIT) {
    return reject(sequence, "bad_count");
  }
  run.tokenCount = (run.tokenCount ?? 0) + count;
  return { sequence, status: "applied" };
}

export function applyTutorialComplete(
  state: MutableGameplayState,
  _command: Extract<GameplayCommand, { type: "tutorial.complete" }>,
  cx: CommandContext,
): CommandResult {
  const { sequence } = cx;
  if (state.tutorialRewarded) return reject(sequence, "already_claimed");
  state.tutorialRewarded = true;
  state.balance.gold += 200;
  return { sequence, status: "applied" };
}
