// The HUD's save handlers: local save profiles (switch, create, rename, delete), farm
// switching, save export/import and reset.
import { saveLanguage, t as tr } from "../i18n";
import { Hud } from "../hud";
import { SaveManager } from "../save/SaveManager";
import * as profiles from "../save/profiles";
import { EconomyClient } from "../net/economy";
import { checkForUpdate } from "../pwa";
import { setPreferredPlayMode, type PlayMode } from "../playMode";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface ProfileHooksDeps {
  readonly downloadSaveFile: (raw: string, name: string) => void;
  readonly economy: EconomyClient | null;
  readonly hud: Hud;
  readonly playMode: PlayMode;
  readonly saveManager: SaveManager;
}

export function createProfileHooks(deps: ProfileHooksDeps) {

  // ---- save profiles: switch/create flush + reload so the whole game reloads
  // cleanly from the target profile; rename/delete just update the index. ----
  deps.hud.getProfiles = deps.playMode === "local" ? () => profiles.listProfiles() : null;
  // Flush the current game to its (still-active) profile, then STOP saving before
  // moving the active pointer — otherwise this page's beforeunload/autosave would
  // write the outgoing game into the profile we're switching into. The reload
  // then loads the target profile cleanly (fresh, for a brand-new one).
  deps.hud.onSwitchProfile = deps.playMode === "local" ? (id) => {
    deps.saveManager.save();
    deps.saveManager.suspend();
    profiles.setActive(id);
    location.reload();
  } : null;
  deps.hud.onCreateProfile = deps.playMode === "local" ? (name) => {
    deps.saveManager.save();
    deps.saveManager.suspend();
    profiles.setActive(profiles.createProfile(name)); // fresh (no save) → new game on reload
    location.reload();
  } : null;
  deps.hud.onRenameProfile = deps.playMode === "local" ? (id, name) => profiles.renameProfile(id, name) : null;
  deps.hud.onDeleteProfile = deps.playMode === "local" ? (id) => profiles.deleteProfile(id) : null;
  deps.hud.onSwitchFarm = (destination) => {
    deps.saveManager.flush();
    void deps.economy?.flush().catch(() => {});
    deps.saveManager.suspend();
    setPreferredPlayMode(destination);
    location.reload();
  };
  deps.hud.onSetLanguage = async (selected) => {
    // Settle commands before reloading. Language is a device preference.
    await deps.economy?.flush();
    deps.saveManager.flushCritical();
    if (!saveLanguage(selected)) throw new Error("Language preference could not be saved.");
    deps.saveManager.suspend();
    location.reload();
  };
  // Online has no full blob on this device (only presentation), so the file is
  // serialised from the live server-hydrated game. Settle the outbox first, or a
  // just-spent balance / just-harvested zombie would be missing from the copy.
  const exportOnlineFarm = async () => {
    try { await deps.economy?.flush(); } catch { /* the durable outbox retries on its own */ }
    deps.saveManager.flushCritical();
    const raw = deps.saveManager.exportOnline();
    if (!raw) {
      deps.hud.showToast(tr("Online Farm could not be exported."));
      return;
    }
    deps.downloadSaveFile(raw, "online");
    deps.hud.showToast(tr("Online Farm exported. Load it with Local Farm's Import."));
  };
  deps.hud.onExportSave = deps.playMode === "local" ? () => {
    deps.saveManager.flushCritical();
    const raw = deps.saveManager.exportLocal();
    if (!raw) {
      deps.hud.showToast(tr("Local Farm could not be exported."));
      return;
    }
    deps.downloadSaveFile(raw, "local");
    deps.hud.showToast(tr("Local Farm backup exported."));
  } : () => { void exportOnlineFarm(); };
  deps.hud.onImportLocal = deps.playMode === "local" ? (raw) => {
    if (!deps.saveManager.importLocal(raw)) return false;
    deps.saveManager.suspend();
    location.reload();
    return true;
  } : null;
  deps.hud.onResetLocal = deps.playMode === "local" ? () => {
    deps.saveManager.suspend();
    deps.saveManager.clear();
    location.reload();
  } : null;
  // Available in both farm modes — the service worker serves the app shell either way.
  deps.hud.onCheckForUpdate = () => checkForUpdate();
}
