// The Friends panel's friend list: each friend's row, gifting, visiting and removing.

import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { ACTIVITY_LABEL, levelTier } from "../hudHelpers";
import type { Friend } from "../../social/friends";
import { sortFriends, type FriendSort } from "../../social/friendSort";
import { isMobile } from "../../platform";
import { BASE } from "../../base";

/** What this module reads from openFriends()'s own scope, beside its hud. Getters, so values
 *  are read live; the writable ones are variables openFriends() owns and this module assigns. */
export interface FriendsListShared {
  readonly addErr: (e: string | null) => string | null;
  readonly canGiftNow: (f: Friend) => boolean;
  readonly confirmFriendAction: (hud: Hud, friend: Friend, action: "remove" | "block", onConfirm: () => void | Promise<void>) => void;
  readonly giftErr: (e: string | null) => string | null;
  readonly list: HTMLDivElement;
  readonly online: () => boolean;
  readonly refresh: () => Promise<void>;
  readonly renderFriends: () => void;
  readonly sort: FriendSort;
}

export function createFriendsList(hud: Hud, shared: FriendsListShared) {

  const renderList = () => {
    const friends = hud.getFriends?.() ?? [];
    shared.list.innerHTML = "";
    if (!friends.length) {
      const empty = document.createElement("div");
      empty.className = "fr-empty";
      empty.textContent = shared.online()
        ? tr("No friends yet. Add one by their code below.")
        : tr("No friends yet. Add one below to get started.");
      shared.list.appendChild(empty);
    }
    for (const f of sortFriends(friends, shared.sort, shared.canGiftNow)) {
      const row = document.createElement("div");
      row.className = "prof-row fr-friend-row";
      const head = document.createElement("div");
      head.className = "fr-friend-head";
      const summary = document.createElement("button");
      summary.className = "fr-friend-summary";
      summary.type = "button";
      summary.setAttribute("aria-expanded", "false");
      // Level rides at the FRONT of the row rather than inside the drawer: it is
      // the stat players scan the list by, and hiding it behind a tap meant
      // opening every friend in turn to compare.
      const lvl = document.createElement("span");
      lvl.className = `fr-lvl ${levelTier(f.level)}`;
      lvl.textContent = f.level == null ? "–" : tr(String(f.level));
      lvl.title = f.level == null ? tr("Level unavailable") : trMsg`Level ${f.level}`;
      // The head they're wearing, beside their name — the list is how players
      // recognise each other, and a chosen face does that faster than a name does.
      // Absent for local entries and for anyone on an older Worker: the row simply
      // renders without a face rather than falling back to someone else's.
      const face = hud.friendHeadPart(f.headId);
      const facePic = document.createElement("img");
      if (face) {
        facePic.className = "fr-friend-face";
        facePic.src = `${BASE}assets/player/${face.part}`;
        facePic.alt = "";
        // Eager, unlike the Market's portrait grid: the list is capped at 50 rows of
        // head sprites already in the bundle, so deferring them saves nothing and
        // only risks a row rendering face-less.
        facePic.decoding = "async";
        facePic.title = trMsg`Wearing: ${tr(face.name)}`;
      }
      const nm = document.createElement("span");
      nm.className = "fr-friend-name-wrap";
      const nameText = document.createElement("span");
      nameText.className = "fr-friend-name";
      nameText.textContent = f.name?.trim() || tr("Unnamed friend");
      const meta = document.createElement("span");
      meta.className = "fr-friend-meta";
      // Online: how generous they've been to me + how recently they played.
      // Offline: the local list only knows what I've sent them.
      // A phone row has room for roughly one of the two halves spelled out, so the
      // gift count drops to its badge form there — it's the half players asked to
      // see, and the title attribute keeps the full reading available.
      const sentToYou = isMobile() ? "" : " sent to you";
      const bits = shared.online()
        ? [
          f.giftsReceived ? `🎁 ${f.giftsReceived}${sentToYou}` : null,
          f.activity ? ACTIVITY_LABEL[f.activity] : null,
        ]
        : [f.giftsSent ? `🎁 ${f.giftsSent}${isMobile() ? "" : " sent"}` : null];
      meta.textContent = tr(bits.filter(Boolean).join(" · "));
      // The line ellipsises on a narrow phone, so keep the unabbreviated reading
      // available on the row itself.
      if (meta.textContent) {
        meta.title = shared.online()
          ? trMsg`${f.giftsReceived ?? 0} gift${f.giftsReceived === 1 ? "" : "s"} sent to you`
            + (f.activity ? ` · ${ACTIVITY_LABEL[f.activity]}` : "")
          : trMsg`${f.giftsSent} gift${f.giftsSent === 1 ? "" : "s"} sent`;
      }
      nm.append(nameText);
      if (meta.textContent) nm.appendChild(meta);
      const more = document.createElement("button");
      more.className = "fr-friend-more";
      more.type = "button";
      more.textContent = "⋯";
      more.setAttribute("aria-label", trMsg`More actions for ${f.name}`);
      more.setAttribute("aria-expanded", "false");
      const menu = document.createElement("div");
      menu.className = "fr-friend-menu";
      menu.hidden = true;
      const menuId = `friend-actions-${f.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
      menu.id = menuId;
      summary.setAttribute("aria-controls", menuId);
      more.setAttribute("aria-controls", menuId);
      const acts = document.createElement("div");
      acts.className = "prof-actions";
      // Gifting is the whole point of the panel, so it stays on the row itself;
      // only visit/remove/block live behind the drawer.
      const gift = document.createElement("button");
      gift.className = "prof-btn play fr-gift fr-gift-inline";
      const giftCoolingDown = !shared.canGiftNow(f);
      gift.disabled = giftCoolingDown;
      // Two different reasons to be blocked, and the player can act on one of them
      // (wait for tomorrow) but not the other (wait for THEM), so name which it is.
      gift.textContent = giftCoolingDown ? tr((f.giftPending ? "Waiting 🎁" : "Gifted 🎁")) : tr("Gift 🎁");
      gift.title = !giftCoolingDown
        ? tr("Send this friend a gift")
        : f.giftPending
          ? tr("They haven't opened your last gift yet — you can send another once they do.")
          : tr("You already gifted this friend today.");
      gift.onclick = async () => {
        if (shared.online()) {
          gift.disabled = true;
          const err = shared.giftErr(await (hud.onGiftBrainOnline?.(f.id) ?? Promise.resolve("offline")));
          if (err) { hud.showToast(tr(err)); gift.disabled = false; }
          else {
            f.giftOnCooldown = true;
            hud.showToast(trMsg`Sent a gift to ${f.name}! +5 XP`);
            shared.renderFriends();
          }
        } else {
          if (hud.onGiftBrain?.(f.id)) {
            hud.showToast(trMsg`Sent a gift to ${f.name}! 🎁`);
            shared.renderFriends();
          }
        }
      };
      // Visit (online only): open a read-only view of this friend's farm. f.id
      // is the friend's account id server-side, which the visit fetch needs.
      if (shared.online()) {
        const visit = document.createElement("button");
        visit.className = "prof-btn play fr-visit";
        visit.textContent = tr("Visit 👁");
        visit.title = trMsg`Look around ${f.name}'s farm (read-only)`;
        visit.onclick = () => hud.onVisitFriend?.(f.id, f.name);
        acts.appendChild(visit);
        // Friend invasions launch from the Invasions panel (Social → Invasions),
        // not from this drawer — see ui/panels/invasions.ts.
        // Unfriend / block (online). Remove tears down the edge; Block also
        // prevents re-adding and future gifts.
        const del = document.createElement("button");
        del.className = "prof-btn del";
        del.textContent = tr("Remove");
        del.onclick = () => shared.confirmFriendAction(hud, f, "remove", async () => {
          await hud.onRemoveFriend?.(f.id);
          await shared.refresh();
        });
        const block = document.createElement("button");
        block.className = "prof-btn del fr-block";
        block.textContent = tr("Block friend");
        block.title = trMsg`Block ${f.name} (removes them and stops future requests/gifts)`;
        block.onclick = () => shared.confirmFriendAction(hud, f, "block", async () => {
          await hud.onBlockFriend?.(f.id);
          hud.showToast(trMsg`Blocked ${f.name}.`);
          await shared.refresh();
        });
        acts.append(del, block);
      }
      if (!shared.online()) {
        const del = document.createElement("button");
        del.className = "prof-btn del";
        del.textContent = tr("Remove");
        del.onclick = () => shared.confirmFriendAction(hud, f, "remove", async () => {
          await hud.onRemoveFriend?.(f.id);
          shared.renderFriends();
        });
        acts.appendChild(del);
      }
      menu.append(acts);
      summary.append(lvl, ...(face ? [facePic] : []), nm);
      const toggle = () => {
        const opening = !row.classList.contains("is-open");
        row.classList.toggle("is-open", opening);
        summary.setAttribute("aria-expanded", String(opening));
        more.setAttribute("aria-expanded", String(opening));
        menu.hidden = !opening;
      };
      summary.onclick = toggle;
      more.onclick = toggle;
      head.append(summary, gift, more);
      row.append(head, menu);
      shared.list.appendChild(row);
    }
    // Add-friend row: by code online, by name offline.
    const newRow = document.createElement("div");
    newRow.className = "prof-row prof-new";
    const inp = document.createElement("input");
    inp.className = "prof-input";
    inp.placeholder = shared.online() ? tr("Friend code (ZF-XXXX)") : tr("Friend name");
    inp.maxLength = 24;
    const add = document.createElement("button");
    add.className = "prof-btn play";
    add.textContent = tr("Add");
    const commit = async () => {
      const v = inp.value.trim();
      if (!v) return;
      if (shared.online()) {
        add.disabled = true;
        const err = shared.addErr(await (hud.onAddFriendCode?.(v) ?? Promise.resolve("offline")));
        if (err) { hud.showToast(tr(err)); add.disabled = false; return; }
        // Consent-based: this sends a request they must accept (or, if they'd
        // already requested you, you become friends immediately).
        hud.showToast(tr("Friend request sent!"));
        inp.value = "";
        add.disabled = false;
        await shared.refresh();
      } else {
        hud.onAddFriend?.(v);
        shared.renderFriends();
      }
    };
    add.onclick = commit;
    inp.onkeydown = (e) => { if (e.key === "Enter") void commit(); };
    newRow.append(inp, add);
    shared.list.appendChild(newRow);
  };

  return { renderList };
}
