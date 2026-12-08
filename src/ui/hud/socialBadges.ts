// The HUD's social badges: unread gifts, friend requests and new invasions on the menu
// buttons. Split out of hud.ts.
import type { Hud } from "../../hud";
import {
  NO_SOCIAL_BADGES, badgeSummary, friendsBadge, invadedSinceSeen, invasionsBadge, socialBadge,
  type SocialBadges,
} from "../../social/badges";
import { setBadge } from "../badge";
import { invadedSeenAt, markInvadedSeen } from "../../prefs";
import { PVP_MIN_LEVEL } from "../../raid/pvp";

export function socialBadges(hud: Hud): SocialBadges {
  // An offline farm has no inbox, no requests and no invasions — and the Social
  // button isn't even in the dock. Answer empty rather than reading stale caches
  // left over from a session that has since signed out.
  if (!(hud.socialOnline?.() ?? false)) return NO_SOCIAL_BADGES;
  return {
    gifts: hud.getInbox?.().length ?? 0,
    requests: hud.getRequests?.().length ?? 0,
    // Gated on the level too: below it the hub's Invasions tile is shut, so a dot on
    // the dock would lead to a door that does not open. (The server gates invasions
    // at the same level, so this is belt-and-braces rather than a real case.)
    invaded: (hud.pvpAvailable?.() ?? false)
      && (hud.getPlayerLevel?.() ?? 0) >= PVP_MIN_LEVEL
      && invadedSinceSeen(hud.getLastInvadedAt?.() ?? null, invasionMark(hud)),
  };
}

/** The seen-mark, adopting the account's existing history on a device that has none.
 *
 *  Without this, a new device — or one whose storage was evicted, which is the common
 *  case here (see the storage notes in settings) — would open to a dot for invasions
 *  the player watched weeks ago on another screen, and the dot would mean nothing.
 *  So the first time a device is told when this farm was last invaded, it adopts that
 *  instant as already seen.
 *
 *  `1` is the floor for "initialized, but nothing has happened yet": it has to be
 *  distinguishable from 0 ("this device has never been told anything"), or a farm
 *  that had never been invaded would silently swallow the very first invasion it
 *  ever suffered. Done lazily, on read, because the value it adopts arrives on the
 *  bootstrap's own schedule and boot has no single point where it is known to be in
 *  hand. Idempotent: markInvadedSeen only ever moves the mark forward. */
export function invasionMark(hud: Hud): number {
  const mark = invadedSeenAt();
  if (mark > 0) return mark;
  const last = hud.getLastInvadedAt?.() ?? null;
  if (!(hud.pvpAvailable?.() ?? false)) return mark; // nothing known yet; don't stamp
  const adopted = Math.max(last ?? 0, 1);
  markInvadedSeen(adopted);
  return adopted;
}

export function refreshSocialBadges(hud: Hud): void {
  const badges = socialBadges(hud);
  const social = hud.menuCol?.querySelector<HTMLElement>('[data-menu="Social"]');
  if (social) setBadge(social, socialBadge(badges), badgeSummary(badges));
  // On a phone the whole dock tucks into the fab, taking the Social button — and its
  // dot — off screen entirely. The fab carries the same dot while it is out, so the
  // notification survives the layout that hides the thing it is attached to. (The fab
  // is display:none on desktop, so this is free there.)
  if (hud.fab) setBadge(hud.fab, socialBadge(badges), badgeSummary(badges));
  // The hub and the panels repaint through the same helper when they are open; when
  // they are closed there is nothing to update.
  for (const el of hud.el.querySelectorAll<HTMLElement>("[data-badge]")) {
    const kind = el.dataset.badge;
    const on = kind === "friends" ? friendsBadge(badges)
      : kind === "invasions" ? invasionsBadge(badges)
      : false;
    // Scoped to the tile: a dot on Friends must not read out the invasion that the
    // Invasions tile next to it is the one carrying.
    setBadge(el, on, on ? badgeSummary(badges, kind === "friends" ? "friends" : "invasions") : "");
  }
}

export function markInvasionsSeen(hud: Hud, newest?: number | null): void {
  const boot = hud.getLastInvadedAt?.() ?? null;
  const at = Math.max(boot ?? 0, newest ?? 0);
  if (at > 0) markInvadedSeen(at);
  refreshSocialBadges(hud);
}
