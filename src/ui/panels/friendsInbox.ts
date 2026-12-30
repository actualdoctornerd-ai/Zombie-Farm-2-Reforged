// The Friends panel's gift inbox and friend requests.

import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { INBOX_PREVIEW, giftRewardLabel } from "../hudHelpers";
import { MAX_FRIENDS } from "../../net/protocol";

/** What this module reads from openFriends()'s own scope, beside its hud. Getters, so values
 *  are read live; the writable ones are variables openFriends() owns and this module assigns. */
export interface FriendsInboxShared {
  readonly bulkButton: (label: string, busyLabel: string, run: () => void) => HTMLButtonElement;
  readonly confirmOpenAll: () => void;
  inboxExpanded: boolean;
  readonly inboxWrap: HTMLDivElement;
  readonly online: () => boolean;
  readonly refresh: () => Promise<void>;
  readonly requestsWrap: HTMLDivElement;
}

export function createFriendsInbox(hud: Hud, shared: FriendsInboxShared) {

  const renderInbox = () => {
    shared.inboxWrap.innerHTML = "";
    if (!shared.online()) return;
    const gifts = hud.getInbox?.() ?? [];
    if (!gifts.length) return;
    // Every row reads "🎁 Gift from ‹name›" — near-identical, and one per friend once
    // the pending rule is in force. Rendering all of them buried "Open all" and the
    // friends list under a wall of them, so preview a few and let the player ask for
    // the rest. Collapse again whenever the inbox shrinks back under the limit.
    if (gifts.length <= INBOX_PREVIEW) shared.inboxExpanded = false;
    const shown = shared.inboxExpanded ? gifts : gifts.slice(0, INBOX_PREVIEW);
    const hd = document.createElement("div");
    hd.className = "fr-inbox-h fr-sticky-h";
    hd.textContent = trMsg`🎁 Gifts for you (${gifts.length})`;
    if (gifts.length > 1) {
      hd.appendChild(shared.bulkButton("Open all", "Opening…", shared.confirmOpenAll));
    }
    shared.inboxWrap.appendChild(hd);
    for (const g of shown) {
      const row = document.createElement("div");
      row.className = "prof-row fr-inbox-row";
      const nm = document.createElement("div");
      nm.className = "prof-name";
      // The contents were fixed when the gift was sent, but they stay sealed until
      // it's opened — the inbox never says what's inside.
      nm.append(tr("🎁 Gift from "));
      const bfrom = document.createElement("b");
      bfrom.textContent = g.fromName; // textContent: no markup from account strings
      nm.appendChild(bfrom);
      const claim = document.createElement("button");
      claim.className = "prof-btn play";
      claim.textContent = tr("Open");
      claim.onclick = async () => {
        claim.disabled = true;
        const result = await (hud.onClaimGift?.(g.id) ?? Promise.resolve("Couldn't claim that gift."));
        if (typeof result === "string") {
          hud.showToast(tr(result));
          claim.disabled = false;
        } else {
          // null = already opened elsewhere: drop it from the inbox, but don't
          // pretend it paid out something the player never received.
          hud.showToast(result
            ? trMsg`${g.fromName} sent you ${giftRewardLabel(result)}!`
            : tr("That gift had already been opened."));
          await shared.refresh();
        }
      };
      row.append(nm, claim);
      shared.inboxWrap.appendChild(row);
    }
    if (gifts.length > INBOX_PREVIEW) {
      const more = document.createElement("div");
      more.className = "prof-row fr-inbox-row fr-inbox-more";
      const toggle = document.createElement("button");
      toggle.className = "prof-btn fr-inbox-toggle";
      toggle.textContent = shared.inboxExpanded
        ? tr("Show fewer")
        : trMsg`Show all ${gifts.length} gifts`;
      toggle.onclick = () => { shared.inboxExpanded = !shared.inboxExpanded; renderInbox(); };
      more.appendChild(toggle);
      shared.inboxWrap.appendChild(more);
    }
  };

  const renderRequests = () => {
    shared.requestsWrap.innerHTML = "";
    if (!shared.online()) return;
    const reqs = hud.getRequests?.() ?? [];
    if (!reqs.length) return;
    const hd = document.createElement("div");
    hd.className = "fr-inbox-h";
    hd.textContent = trMsg`👋 Friend requests (${reqs.length})`;
    shared.requestsWrap.appendChild(hd);
    for (const r of reqs) {
      const row = document.createElement("div");
      row.className = "prof-row fr-req-row";
      const nm = document.createElement("div");
      nm.className = "prof-name";
      nm.textContent = r.name; // account-controlled → textContent, never innerHTML
      const acts = document.createElement("div");
      acts.className = "prof-actions";
      const accept = document.createElement("button");
      accept.className = "prof-btn play";
      accept.textContent = tr("Accept");
      accept.onclick = async () => {
        accept.disabled = true;
        const err = await (hud.onAcceptRequest?.(r.fromAccountId) ?? Promise.resolve("offline"));
        // A full list still RECEIVES requests, so a refusal here needs to say which
        // side is full — otherwise the request just sits there looking broken.
        if (err) {
          hud.showToast(
            err === "friends_full"
              ? trMsg`Your friends list is full (${MAX_FRIENDS}). Remove someone to accept.`
              : err === "requester_full" ? trMsg`${r.name}'s friends list is full.`
              : tr("Couldn't accept that request.")
          );
          accept.disabled = false;
        }
        else { hud.showToast(trMsg`You and ${r.name} are now friends! 🧟`); await shared.refresh(); }
      };
      const reject = document.createElement("button");
      reject.className = "prof-btn del";
      reject.textContent = tr("Ignore");
      reject.onclick = async () => {
        reject.disabled = true;
        await hud.onRejectRequest?.(r.fromAccountId);
        await shared.refresh();
      };
      acts.append(accept, reject);
      row.append(nm, acts);
      shared.requestsWrap.appendChild(row);
    }
  };

  return { renderInbox, renderRequests };
}
