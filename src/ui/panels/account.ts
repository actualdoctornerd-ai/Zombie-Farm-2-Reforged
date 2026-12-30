// Account panel: the nameplate menu (sign-in status, devices, Statistics, switch farm)
// and the two-step delete-account flow. Takes the Hud instance as its first argument.

import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { deleteRefusalCopy } from "../hudHelpers";
import { otherPlayMode, playModeDestinationLabel } from "../../playMode";
import { openModal } from "../Modal";
import { buildAccountBlock, buildDevicesBlock } from "./settings";
import { openStats } from "./stats";

// Account menu: who you're signed in as + Sign out — and Sign out lives ONLY
// here. Profile SWITCHING (multiple independent save slots — Play / New Game /
// Rename / Delete) is intentionally not exposed for now; that UX needs a rework.
// The hooks (onSwitchProfile/onCreateProfile/onRenameProfile/onDeleteProfile)
// and save/profiles.ts are kept intact so it can be re-added here later. The
// friend code, adding friends, and gifting/visiting all live in the Friends panel.
// Opened by clicking the top-right nameplate / person icon.
export function openProfiles(hud: Hud) {
  const { panel, close } = openModal({
    host: hud.el, bgClass: "prof-bg", panelClass: "profiles",
    title: hud.playMode === "local" ? tr("Local Farm") : tr("Account"), replaceSelector: ".prof-bg",
  });

  const acctBlock = buildAccountBlock(hud);
  if (acctBlock) {
    panel.append(acctBlock);
    const devices = buildDevicesBlock(hud);
    if (devices) panel.append(devices);
  } else {
    // Local Farm has no account or social state.
    const note = document.createElement("div");
    note.className = "fr-empty";
    note.textContent = tr("Local Farm is saved on this device. Online Farm has separate progress.");
    panel.append(note);
  }

  const switchActions = document.createElement("div");
  switchActions.className = "zbtns";
  // The lifetime tally belongs to the farm this menu is about, so it opens from
  // here rather than from Settings (which is device preferences).
  if (hud.getStats) {
    const stats = document.createElement("button");
    stats.className = "zbtn locate";
    stats.textContent = tr("Statistics");
    stats.onclick = () => {
      close();
      openStats(hud.el, hud.getStats!());
    };
    switchActions.appendChild(stats);
  }
  const switchFarm = document.createElement("button");
  switchFarm.className = "zbtn locate";
  const destination = otherPlayMode(hud.playMode);
  switchFarm.textContent = tr(playModeDestinationLabel(hud.playMode));
  switchFarm.onclick = () => {
    close();
    hud.onSwitchFarm?.(destination);
  };
  switchActions.appendChild(switchFarm);
  panel.appendChild(switchActions);

  // Deletion is last, visually separated, and labelled for the farm it will
  // actually destroy — "Delete Account" over a Local Farm would be a lie, since
  // a Local Farm has no account.
  if (hud.onDeleteAccount) {
    const dangerRow = document.createElement("div");
    dangerRow.className = "zbtns acct-danger";
    const del = document.createElement("button");
    del.className = "zbtn sell";
    del.textContent = hud.playMode === "local" ? tr("Delete Local Farm") : tr("Delete Account");
    del.onclick = () => {
      close();
      confirmDeleteAccount(hud);
    };
    dangerRow.appendChild(del);
    panel.appendChild(dangerRow);
  }
}

/** The two-step confirmation in front of deletion.
 *
 *  Two steps, not one, because this is the only irreversible action in the game
 *  and a single dialog is one mis-tap from a deleted farm. They are deliberately
 *  NOT the same dialog twice: the first states the consequences, and the second
 *  asks for a different, explicit sentence ("Yes, delete my account") in a button
 *  that is not where the first dialog's confirm button was — so the second tap
 *  cannot land on muscle memory from the first.
 *
 *  Neither step is skippable and there is no "don't ask again". */
export function confirmDeleteAccount(hud: Hud): void {
  const online = hud.playMode !== "local";
  const noun = online ? tr("account") : tr("local farm");

  const { panel, close } = openModal({
    host: hud.el, bgClass: "fr-confirm-bg", panelClass: "confirm-panel",
    title: online ? tr("Delete your account?") : tr("Delete this farm?"),
    replaceSelector: ".fr-confirm-bg",
  });

  const msg = document.createElement("p");
  msg.className = "confirm-msg";
  msg.append(tr(online
    ? "This deletes your account and everything on it — your farm, your zombies, your gold and brains, your quests and invasion progress, your friends and your Almanacs."
    : "This deletes this farm and everything on it — your zombies, your gold and brains, your quests and invasion progress, and your Almanacs."));

  const warn = document.createElement("span");
  warn.className = "confirm-warn";
  warn.textContent = tr("This cannot be undone. There is no backup and no way to recover it.");
  msg.append(document.createElement("br"), warn);

  const after = document.createElement("span");
  after.className = "confirm-warn";
  after.textContent = online
    ? tr("Signing in again will start you a brand-new farm from the beginning.")
    : tr("Playing again will start you a brand-new farm from the beginning.");
  msg.append(document.createElement("br"), after);

  // Only worth saying while there is still something to export.
  const escape = document.createElement("span");
  escape.className = "confirm-warn";
  escape.textContent = tr("If you only want a copy, cancel and use Settings → Export first.");
  msg.append(document.createElement("br"), escape);

  const btns = document.createElement("div");
  btns.className = "zbtns";
  const cancel = document.createElement("button");
  cancel.className = "zbtn locate";
  cancel.textContent = tr("Cancel");
  cancel.onclick = () => close();
  const next = document.createElement("button");
  next.className = "zbtn sell";
  next.textContent = tr("Continue");
  // Deliberately NOT markPrimary: Enter should not confirm a step whose only
  // purpose is to make the player stop and read.
  next.onclick = () => {
    close();
    confirmDeleteAccountFinal(hud, noun);
  };
  btns.append(cancel, next);
  panel.append(msg, btns);
}

/** Step two: the explicit sentence, and the actual call. */
export function confirmDeleteAccountFinal(hud: Hud, noun: string): void {
  const { panel, close } = openModal({
    host: hud.el, bgClass: "fr-confirm-bg", panelClass: "confirm-panel",
    title: tr("Are you sure?"), replaceSelector: ".fr-confirm-bg",
  });

  const msg = document.createElement("p");
  msg.className = "confirm-msg";
  msg.append(trMsg`Last chance — deleting your ${noun} is permanent.`);
  panel.appendChild(msg);

  const btns = document.createElement("div");
  btns.className = "zbtns";
  const cancel = document.createElement("button");
  cancel.className = "zbtn locate";
  cancel.textContent = tr("Keep my farm");
  const confirm = document.createElement("button");
  confirm.className = "zbtn sell";
  confirm.textContent = trMsg`Yes, delete my ${noun}`;
  // No markPrimary here either — the confirming button must be pressed on
  // purpose, never by an Enter left over from another dialog.

  cancel.onclick = () => close();
  confirm.onclick = async () => {
    confirm.disabled = true;
    cancel.disabled = true;
    confirm.textContent = tr("Deleting…");
    const error = await hud.onDeleteAccount?.().catch(() => "failed");
    if (!error) return; // the farm is gone; the implementation is reloading
    close();
    hud.showToast(tr(deleteRefusalCopy(error)), 4200);
  };
  btns.append(cancel, confirm);
  panel.appendChild(btns);
}
