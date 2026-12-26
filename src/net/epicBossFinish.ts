// Helpers the online Epic Boss and invasion flows share.
import * as api from "./api";

/** The short error code to show or log for a failed request. */
export const errCode = (e: unknown): string => e instanceof api.ApiError ? e.code
  : e instanceof Error && e.message ? e.message : "error";
/** Settle an Epic Boss fight on the server, retrying a lost response. */
export const finishEpicBossOnline = async (sessionId: string, finalTick: number, inputs: api.RaidReplayInput[], clientLosses?: string[]) => {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await api.epicBossFinish(sessionId, finalTick, inputs, clientLosses);
    } catch (error) {
      lastError = error;
      // Deterministic validation/client errors will not improve on retry. Network
      // failures and 5xx responses may have committed server-side but lost the
      // response; finish is idempotent, so retrying safely recovers that result and
      // prevents a live session from looking like "another battle" afterward.
      if (error instanceof api.ApiError && error.status > 0 && error.status < 500) throw error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
    }
  }
  throw lastError;
};
