// Error reporting the player can see or paste: storage-error toasts for audio and
// preferences, and the online layer's live state for the diagnostics report (gameplay
// availability, recovery and the writer chain).
import { Hud } from "../hud";
import { AudioManager } from "../audio";
import * as api from "../net/api";
import { EconomyClient } from "../net/economy";
import { setPrefStorageErrorHandler } from "../prefs";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface DiagnosticsReportDeps {
  readonly audio: AudioManager;
  readonly economy: EconomyClient | null;
  readonly hud: Hud;
}

export function createDiagnosticsReport(deps: DiagnosticsReportDeps) {
  // Same treatment for the audio settings: a device that won't keep them is the one
  // thing that makes a volume change look like it worked and silently undoes it.
  deps.audio.onStorageError = (message) => deps.hud.showToast(message);
  // ...and for the display/controls preferences, which are the ones a player is most
  // likely to change and least likely to notice reverting until the next launch.
  setPrefStorageErrorHandler((message) => deps.hud.showToast(message));
  // The online layer's live state, for the diagnostics report. A paused farm and a
  // healthy one look identical in a paste without this — which is exactly what made the
  // two "Gameplay paused — reconnect to continue" reports so expensive: the account data
  // said the lease was live and being renewed, and nothing on the client's side of the
  // story was recoverable at all. `recovery` answers the one question that matters, which
  // is whether anything is still trying.
  deps.hud.getDiagnosticExtras = (): Record<string, string> => {
    if (!deps.economy) return {};
    // `writer` is the availability chain in the order it fails: the browser lock this
    // document holds, then the server credential it was issued, then whether that
    // credential still agrees with the client key on disk. A drift there refuses every
    // command batch forever while every other signal looks healthy.
    const identity = api.writerIdentityState();
    return {
      gameplay: deps.economy.available ? "available" : `unavailable (${deps.economy.unavailableReason})`,
      recovery: deps.economy.recoveryState,
      writer: [
        api.hasLocalWriterLock() ? "lock held" : "NO LOCK (another tab?)",
        api.hasWriterCredential() ? "credential held" : "no credential",
        identity ? `identity ${identity}` : "identity unknown",
      ].join(", "),
    };
  };
}
