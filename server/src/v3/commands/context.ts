// What every command handler in this folder is given besides the state and its command.
import type { EngineOptions, QuestEvent } from "../engineRules";

/** The per-command values applyOne (engine.ts) works out once and hands to a handler. */
export interface CommandContext {
  /** The command's sequence number, echoed in its result. */
  sequence: number;
  /** The player's level before this command. */
  level: number;
  options: Required<EngineOptions>;
  /** Quest events the command raises; applied after the batch. */
  events: QuestEvent[];
  /** Ids of zombies the batch created, reported back to the client. */
  created: string[];
}
