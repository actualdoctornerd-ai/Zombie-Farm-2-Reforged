// Friends and Social panels: friend list, gifting, visiting, friend requests and the
// bulk/confirm dialogs they use. Takes the Hud instance as its first argument.

import type { Hud } from "../../hud";
import { ACTIVITY_LABEL, INBOX_PREVIEW, UI, giftRewardLabel, levelTier } from "../hudHelpers";
import { canGiftBrain, type Friend } from "../../social/friends";
import { planGiftAll, type GiftAllPlan } from "../../social/giftAll";
import { FRIEND_SORTS, isFriendSort, sortFriends } from "../../social/friendSort";
import { isMobile } from "../../platform";
import { getFriendSort, setFriendSort } from "../../prefs";
import { BASE } from "../../base";
import { PVP_MIN_LEVEL, PVP_UI_ENABLED } from "../../raid/pvp";
import { openInvasionsPanel } from "./invasions";
import { openLeaderboardPanel } from "./leaderboard";
import { FREE_DAILY_GIFTS, GIFT_GOLD_COST, GIFT_XP_REWARD, MAX_FRIENDS } from "../../net/protocol";
import { BLACK_MARKET_MIN_LEVEL } from "../../blackMarketRules";
import { bindBackdropDismiss, markPrimary, openModal } from "../Modal";

/** Confirm a bulk friends-panel action ("Gift all", "Open all") before it runs.
 *  `lines` is the breakdown shown under the question — for gifting that is what it
 *  will cost, so the player never spends gold on a number they didn't see first.
 *  Shares the confirm-panel styling with confirmFriendAction. */
export function confirmBulkAction(hud: Hud, opts: {
    title: string;
    lead: string;
    lines: string[];
    confirmLabel: string;
    failToast: string;
    onConfirm: () => void | Promise<void>;
  }) {
  const { panel, close } = openModal({
    host: hud.el, bgClass: "fr-confirm-bg", panelClass: "confirm-panel",
    title: opts.title, replaceSelector: ".fr-confirm-bg",
  });

  const msg = document.createElement("p");
  msg.className = "confirm-msg";
  msg.append(opts.lead);
  for (const line of opts.lines) {
    const detail = document.createElement("span");
    detail.className = "confirm-warn";
    detail.textContent = line;
    msg.append(document.createElement("br"), detail);
  }

  const btns = document.createElement("div");
  btns.className = "zbtns";
  const cancel = document.createElement("button");
  cancel.className = "zbtn locate";
  cancel.textContent = "Cancel";
  cancel.onclick = () => close();
  const confirm = document.createElement("button");
  confirm.className = "zbtn sell";
  confirm.textContent = opts.confirmLabel;
  markPrimary(confirm); // Enter confirms
  confirm.onclick = async () => {
    confirm.disabled = true;
    cancel.disabled = true;
    // Close first: the action below is a sequence of network calls, and leaving a
    // dead modal over the panel while they run reads as a hang.
    close();
    try { await opts.onConfirm(); }
    catch { hud.showToast(opts.failToast); }
  };
  btns.append(cancel, confirm);
  panel.append(msg, btns);
}

/** Confirm a destructive social action before touching local or server state. */
export function confirmFriendAction(hud: Hud, friend: Friend, action: "remove" | "block", onConfirm: () => void | Promise<void>) {
  const { panel, close } = openModal({
    host: hud.el, bgClass: "fr-confirm-bg", panelClass: "confirm-panel",
    title: action === "block" ? "Block this friend?" : "Remove this friend?",
    replaceSelector: ".fr-confirm-bg",
  });

  const msg = document.createElement("p");
  msg.className = "confirm-msg";
  const name = document.createElement("b");
  name.textContent = friend.name;
  msg.append(action === "block" ? "Block " : "Remove ", name, "?");
  const warning = document.createElement("span");
  warning.className = "confirm-warn";
  warning.textContent = action === "block"
    ? "They will be removed and prevented from sending future friend requests or gifts."
    : "They will be removed from your friends list.";
  msg.append(document.createElement("br"), warning);

  const btns = document.createElement("div");
  btns.className = "zbtns";
  const cancel = document.createElement("button");
  cancel.className = "zbtn locate";
  cancel.textContent = "Cancel";
  cancel.onclick = () => close();
  const confirm = document.createElement("button");
  confirm.className = "zbtn sell";
  confirm.textContent = action === "block" ? "Block" : "Remove";
  markPrimary(confirm); // Enter confirms
  confirm.onclick = async () => {
    confirm.disabled = true;
    cancel.disabled = true;
    try {
      await onConfirm();
      close();
    } catch {
      confirm.disabled = false;
      cancel.disabled = false;
      hud.showToast(action === "block" ? "Couldn't block that friend." : "Couldn't remove that friend.");
    }
  };
  btns.append(cancel, confirm);
  panel.append(msg, btns);
}

export function openSocial(hud: Hud) {
  const { panel, close } = openModal({
    host: hud.el, bgClass: "social-bg", panelClass: "social-hub",
    title: "Social", replaceSelector: ".social-bg",
  });
  const choices = document.createElement("div");
  choices.className = "social-choices";
  const level = hud.getPlayerLevel?.() ?? 0;
  // Both trading surfaces open partway into the game. A locked entry is SHOWN
  // rather than hidden — it is the only place the player learns the feature is
  // coming and what it costs to get there — but it does not open, so the panel
  // behind it never has to explain itself to someone who cannot use it yet.
  // `badge` names which slice of socialBadges() this tile answers for; the dot is
  // then painted (and repainted) by refreshSocialBadges through the data attribute,
  // so the hub never has to be told separately when something clears behind it.
  const choice = (
    title: string,
    note: string,
    minLevel: number,
    open: () => void,
    badge?: "friends" | "invasions",
  ): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.className = "social-choice";
    btn.append(title);
    const sub = document.createElement("span");
    const locked = level < minLevel;
    sub.textContent = locked ? `Unlocks at level ${minLevel}` : note;
    btn.appendChild(sub);
    if (locked) {
      btn.classList.add("locked");
      btn.disabled = true;
      btn.title = `${title} opens at level ${minLevel}.`;
    } else {
      // A locked tile carries no dot: it cannot be opened, so a dot on it would be a
      // notification with nowhere to go.
      if (badge) btn.dataset.badge = badge;
      btn.onclick = () => { close(); open(); };
    }
    return btn;
  };
  choices.append(
    choice("Friends", "Connect, gift brains, and visit farms", 0,
      () => openFriends(hud), "friends"),
    choice("Black Market", "Post zombie sales and requests", BLACK_MARKET_MIN_LEVEL,
      () => hud.openBlackMarket()),
  );
  // Friend invasions — shown only when the deployed Worker accepts them, so the
  // feature launches with a single Worker-var flip (PVP_ENABLED) and no client
  // redeploy. PVP_UI_ENABLED stays as the hard client-side kill switch. The level
  // floor is the same PVP_MIN_LEVEL both the panel and the server already enforce.
  if (PVP_UI_ENABLED && (hud.pvpAvailable?.() ?? false)) {
    choices.appendChild(choice(
      "Invasions", "Raid friends' farms, arrange your defense", PVP_MIN_LEVEL,
      () => openInvasionsPanel(hud), "invasions",
    ));
  }
  // No level gate: the board is readable from level 1 (it ranks Level itself),
  // and the panel handles the signed-out state with the same sign-in prompt the
  // Friends panel uses.
  choices.appendChild(choice(
    "Leaderboard", "See how you rank among your friends", 0,
    () => openLeaderboardPanel(hud),
  ));
  panel.append(choices);
  hud.refreshSocialBadges();
}

// Friends panel. Two modes, chosen at open time:
//   • Offline (no server configured, or signed out): the local friends stub —
//     add by NAME, gift locally, remove. Same as before online landed.
//   • Online (signed in): server-backed — your shareable code up top, a gift
//     inbox to claim, friends synced from the server, add by CODE, gift via the
//     server (which owns the once-per-day limit).
// Reuses the prof-* / fr-* styles.
export function openFriends(hud: Hud) {
  document.querySelector("#hud .fr-bg")?.remove();
  const bg = document.createElement("div");
  bg.className = "panelbg fr-bg";
  const panel = document.createElement("div");
  panel.className = "panel profiles";
  const x = document.createElement("button");
  x.className = "panelclose";
  const xi = document.createElement("img");
  xi.src = UI("button_close.png");
  x.appendChild(xi);
  x.onclick = () => bg.remove();
  const h = document.createElement("h2");
  h.textContent = "Friends";
  // One note, not two: the old pair overlapped and one of them still promised a
  // brain per gift, which stopped being true when contents became a roll.
  const note = document.createElement("div");
  note.className = "fr-note";
  const acctBar = document.createElement("div");
  acctBar.className = "fr-acct";
  const requestsWrap = document.createElement("div");
  const inboxWrap = document.createElement("div");
  const toolbar = document.createElement("div");
  toolbar.className = "fr-toolbar";
  const list = document.createElement("div");
  list.className = "prof-list";
  panel.append(x, h, note, acctBar, requestsWrap, inboxWrap, toolbar, list);

  const canOnline = hud.onlineAvailable?.() ?? false;
  const online = () => hud.socialOnline?.() ?? false;
  let sort = getFriendSort();
  // Gift rows previewed before the "Show all" expander. Deliberately session-only:
  // an expanded inbox is a momentary "let me look", not a setting worth persisting.
  let inboxExpanded = false;

  const giftErr = (e: string | null): string | null =>
    e === null ? null
      : e === "already_gifted_today" ? "You already gifted them today."
      : e === "gift_pending" ? "They haven't opened your last gift yet."
      : e === "insufficient_gold" ? `You need ${GIFT_GOLD_COST} gold to send another gift today.`
      : e === "not_friends" ? "You're not friends yet."
      : e === "recipient_inbox_full" ? "Their gift inbox is full right now."
      : e === "rate_limited" ? "Slow down a moment, then try again."
      : /offline|not_configured|no_session/.test(e) ? "You're offline right now."
      : "Couldn't send the gift.";
  // Add-by-code is consent-based and non-oracle: a well-formed call always
  // succeeds ("request sent") whether or not the code exists, so there's no
  // "no such player" message to leak. Only local/transport problems surface.
  const addErr = (e: string | null): string | null =>
    e === null ? null
      : e === "bad_code" ? "Enter a code like ZF-ABCDEFGHIJ."
      : e === "rate_limited" ? "Slow down a moment, then try again."
      : /offline|not_configured|no_session/.test(e) ? "You're offline right now."
      : "Couldn't send that request.";

  const renderAcct = () => {
    acctBar.innerHTML = "";
    if (!canOnline) return; // no server → no account UI at all
    if (online()) {
      const acct = hud.myAccount?.();
      const who = document.createElement("div");
      who.className = "fr-who";
      // textContent (not innerHTML) for the display name: never build markup from
      // account-controlled strings, even though usernames are server-validated to
      // exclude markup chars. Defense in depth (see SECURITY.md A9).
      who.append("Signed in as ");
      const b = document.createElement("b");
      b.textContent = acct?.name ?? "Player";
      who.appendChild(b);
      const code = document.createElement("span");
      code.className = "fr-code";
      code.textContent = acct?.friendCode ?? "";
      hud.makeCopyable(code, acct?.friendCode ?? "");
      who.appendChild(code);
      // Rotate the friend code (invalidate an over-shared/leaked one).
      if (hud.onRotateCode) {
        const rot = document.createElement("button");
        rot.className = "prof-btn fr-rotate";
        rot.textContent = "New code";
        rot.title = "Get a fresh friend code (your old one stops working)";
        rot.onclick = async () => {
          rot.disabled = true;
          const nc = await hud.onRotateCode?.();
          if (nc) { hud.showToast("New friend code generated."); renderAcct(); }
          else { hud.showToast("Couldn't rotate your code."); rot.disabled = false; }
        };
        who.appendChild(rot);
      }
      // Sign out lives in the Profile menu now (top-right profile icon); the
      // friend code stays here for the friends flow.
      acctBar.append(who);
    } else {
      const prompt = document.createElement("div");
      prompt.className = "fr-who";
      prompt.textContent = "Sign in to add friends and send brains online:";
      const mount = document.createElement("div");
      mount.className = "fr-gsi";
      acctBar.append(prompt, mount);
      hud.renderAuthButton?.(mount);
    }
  };

  // ---- bulk actions --------------------------------------------------
  // Both are just the single-gift path in a loop: every send and every claim is
  // still validated, charged, and fenced individually server-side. Sequential on
  // purpose — claims contend for the account fence, and serial sends keep the
  // gold check honest instead of racing ten of them at the balance.

  /** True while a batch is running: blocks a second batch from interleaving. */
  let bulkBusy = false;
  const runBatch = async (batch: () => Promise<void>) => {
    if (bulkBusy) return;
    bulkBusy = true;
    renderAll();
    try { await batch(); }
    finally { bulkBusy = false; renderAll(); }
  };

  /** Whether this friend can receive a gift right now. Online the server owns the
   *  window (giftOnCooldown); offline it's the local 24h timer. */
  const canGiftNow = (f: Friend) =>
    online() ? !f.giftOnCooldown : canGiftBrain(f, Date.now());

  /** Friends who can still receive a gift from me today, in display order. */
  const giftableFriends = () => (hud.getFriends?.() ?? []).filter(canGiftNow);

  /** Error codes that mean "stop the whole batch", not "skip this one friend".
   *  gift_pending and recipient_inbox_full are per-recipient, so the batch skips
   *  past them and keeps going. */
  const batchStopping = new Set([
    "insufficient_gold", "rate_limited",
    "offline", "not_configured", "no_session", "unauthorized",
  ]);

  const runGiftAll = async (plan: GiftAllPlan) => {
    const goldBefore = hud.state.gold;
    let sent = 0;
    let failure: string | null = null;
    for (const id of plan.targets) {
      const err = online()
        ? await (hud.onGiftBrainOnline?.(id) ?? Promise.resolve("offline"))
        : (hud.onGiftBrain?.(id) ? null : "already_gifted_today");
      if (err) {
        failure ??= err;
        if (batchStopping.has(err)) break;
        continue; // a per-recipient problem (full inbox) must not end the batch
      }
      sent++;
    }
    await refresh();
    if (!sent) {
      hud.showToast(giftErr(failure) ?? "Nobody could receive a gift right now.");
      return;
    }
    // Report the gold the balance ACTUALLY moved by, not the quoted estimate.
    const spent = Math.max(0, goldBefore - hud.state.gold);
    const parts = [`Sent ${sent} gift${sent === 1 ? "" : "s"}!`];
    if (online()) parts.push(`+${sent * GIFT_XP_REWARD} XP`);
    if (spent > 0) parts.push(`−${spent.toLocaleString()} gold`);
    const missed = plan.targets.length - sent;
    if (missed > 0) parts.push(`${missed} couldn't be delivered`);
    hud.showToast(parts.join(" · "));
  };

  const confirmGiftAll = () => {
    const eligible = giftableFriends();
    if (!eligible.length) {
      hud.showToast("Every friend has already had a gift from you today.");
      return;
    }
    if (!online()) {
      // The local list has no economy behind it: gifting costs the player nothing.
      confirmBulkAction(hud, {
        title: "Gift all friends?",
        lead: `Send a gift to ${eligible.length} friend${eligible.length === 1 ? "" : "s"}?`,
        lines: [],
        confirmLabel: "Send",
        failToast: "Couldn't send those gifts.",
        onConfirm: () => runBatch(() => runGiftAll({
          targets: eligible.map((f) => f.id), freeCount: eligible.length,
          paidCount: 0, goldCost: 0, skippedForGold: 0,
        })),
      });
      return;
    }
    // Only the free tier depends on today's send count, and a friend blocked by an
    // UNOPENED gift wasn't necessarily gifted today — so count the ones actually on
    // today's cooldown rather than every ineligible friend.
    const sentToday = (hud.getFriends?.() ?? [])
      .filter((f) => f.giftOnCooldown && !f.giftPending).length;
    const plan = planGiftAll({
      eligibleIds: eligible.map((f) => f.id), sentToday, gold: hud.state.gold,
    });
    if (!plan.targets.length) {
      hud.showToast(`You need ${GIFT_GOLD_COST} gold to send another gift today.`);
      return;
    }
    const cost = plan.paidCount === 0
      ? `All ${plan.freeCount === 1 ? "of it is" : "free"} — no gold.`
      : plan.freeCount > 0
        ? `${plan.freeCount} free + ${plan.paidCount} × ${GIFT_GOLD_COST} gold = ${plan.goldCost.toLocaleString()} gold.`
        : `${plan.paidCount} × ${GIFT_GOLD_COST} gold = ${plan.goldCost.toLocaleString()} gold.`;
    const lines = [cost, `You have ${hud.state.gold.toLocaleString()} gold. Each gift earns you ${GIFT_XP_REWARD} XP.`];
    if (plan.skippedForGold > 0) {
      lines.push(`${plan.skippedForGold} friend${plan.skippedForGold === 1 ? "" : "s"} left out — not enough gold for them.`);
    }
    confirmBulkAction(hud, {
      title: "Gift all friends?",
      lead: `Send a gift to ${plan.targets.length} friend${plan.targets.length === 1 ? "" : "s"}?`,
      lines,
      confirmLabel: plan.goldCost > 0 ? `Send (${plan.goldCost.toLocaleString()} gold)` : "Send",
      failToast: "Couldn't send those gifts.",
      onConfirm: () => runBatch(() => runGiftAll(plan)),
    });
  };

  const runOpenAll = async () => {
    const gifts = [...(hud.getInbox?.() ?? [])];
    let brains = 0;
    let gold = 0;
    let opened = 0;
    let emptied = 0; // already opened elsewhere — nothing credited
    let failure: string | null = null;
    for (const g of gifts) {
      // refreshInbox:false — one pull at the end instead of one per gift.
      const result = await (hud.onClaimGift?.(g.id, { refreshInbox: false })
        ?? Promise.resolve("You're offline right now."));
      if (typeof result === "string") { failure = result; break; }
      if (!result) { emptied++; continue; }
      opened++;
      if (result.kind === "brain") brains += result.amount;
      else gold += result.amount;
    }
    await refresh();
    if (!opened) {
      hud.showToast(failure ?? (emptied ? "Those gifts had already been opened." : "No gifts to open."));
      return;
    }
    const haul = [
      brains > 0 ? `${brains} brain${brains === 1 ? "" : "s"} 🧠` : null,
      gold > 0 ? `${gold.toLocaleString()} gold 💰` : null,
    ].filter(Boolean).join(" and ");
    hud.showToast(`Opened ${opened} gift${opened === 1 ? "" : "s"}: ${haul}!`);
    // A stopped batch leaves the rest in the inbox; say so rather than going quiet.
    if (failure) hud.showToast(failure);
  };

  const confirmOpenAll = () => {
    const gifts = hud.getInbox?.() ?? [];
    if (!gifts.length) return;
    confirmBulkAction(hud, {
      title: "Open all gifts?",
      lead: `Open all ${gifts.length} gift${gifts.length === 1 ? "" : "s"} in your inbox?`,
      // Deliberately no preview of the haul: contents stay sealed until opened.
      lines: ["You'll see what each one held once they're open."],
      confirmLabel: "Open all",
      failToast: "Couldn't open those gifts.",
      onConfirm: () => runBatch(runOpenAll),
    });
  };

  /** A bulk button. `busyLabel` shows while a batch is in flight; both buttons are
   *  disabled for the duration so a second press can't interleave with the first. */
  const bulkButton = (label: string, busyLabel: string, run: () => void) => {
    const btn = document.createElement("button");
    btn.className = "prof-btn play fr-bulk";
    btn.textContent = bulkBusy ? busyLabel : label;
    btn.disabled = bulkBusy;
    btn.onclick = run;
    return btn;
  };

  const renderInbox = () => {
    inboxWrap.innerHTML = "";
    if (!online()) return;
    const gifts = hud.getInbox?.() ?? [];
    if (!gifts.length) return;
    // Every row reads "🎁 Gift from ‹name›" — near-identical, and one per friend once
    // the pending rule is in force. Rendering all of them buried "Open all" and the
    // friends list under a wall of them, so preview a few and let the player ask for
    // the rest. Collapse again whenever the inbox shrinks back under the limit.
    if (gifts.length <= INBOX_PREVIEW) inboxExpanded = false;
    const shown = inboxExpanded ? gifts : gifts.slice(0, INBOX_PREVIEW);
    const hd = document.createElement("div");
    hd.className = "fr-inbox-h fr-sticky-h";
    hd.textContent = `🎁 Gifts for you (${gifts.length})`;
    if (gifts.length > 1) {
      hd.appendChild(bulkButton("Open all", "Opening…", confirmOpenAll));
    }
    inboxWrap.appendChild(hd);
    for (const g of shown) {
      const row = document.createElement("div");
      row.className = "prof-row fr-inbox-row";
      const nm = document.createElement("div");
      nm.className = "prof-name";
      // The contents were fixed when the gift was sent, but they stay sealed until
      // it's opened — the inbox never says what's inside.
      nm.append("🎁 Gift from ");
      const bfrom = document.createElement("b");
      bfrom.textContent = g.fromName; // textContent: no markup from account strings
      nm.appendChild(bfrom);
      const claim = document.createElement("button");
      claim.className = "prof-btn play";
      claim.textContent = "Open";
      claim.onclick = async () => {
        claim.disabled = true;
        const result = await (hud.onClaimGift?.(g.id) ?? Promise.resolve("Couldn't claim that gift."));
        if (typeof result === "string") {
          hud.showToast(result);
          claim.disabled = false;
        } else {
          // null = already opened elsewhere: drop it from the inbox, but don't
          // pretend it paid out something the player never received.
          hud.showToast(result
            ? `${g.fromName} sent you ${giftRewardLabel(result)}!`
            : "That gift had already been opened.");
          await refresh();
        }
      };
      row.append(nm, claim);
      inboxWrap.appendChild(row);
    }
    if (gifts.length > INBOX_PREVIEW) {
      const more = document.createElement("div");
      more.className = "prof-row fr-inbox-row fr-inbox-more";
      const toggle = document.createElement("button");
      toggle.className = "prof-btn fr-inbox-toggle";
      toggle.textContent = inboxExpanded
        ? "Show fewer"
        : `Show all ${gifts.length} gifts`;
      toggle.onclick = () => { inboxExpanded = !inboxExpanded; renderInbox(); };
      more.appendChild(toggle);
      inboxWrap.appendChild(more);
    }
  };

  const renderRequests = () => {
    requestsWrap.innerHTML = "";
    if (!online()) return;
    const reqs = hud.getRequests?.() ?? [];
    if (!reqs.length) return;
    const hd = document.createElement("div");
    hd.className = "fr-inbox-h";
    hd.textContent = `👋 Friend requests (${reqs.length})`;
    requestsWrap.appendChild(hd);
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
      accept.textContent = "Accept";
      accept.onclick = async () => {
        accept.disabled = true;
        const err = await (hud.onAcceptRequest?.(r.fromAccountId) ?? Promise.resolve("offline"));
        // A full list still RECEIVES requests, so a refusal here needs to say which
        // side is full — otherwise the request just sits there looking broken.
        if (err) {
          hud.showToast(
            err === "friends_full"
              ? `Your friends list is full (${MAX_FRIENDS}). Remove someone to accept.`
              : err === "requester_full" ? `${r.name}'s friends list is full.`
              : "Couldn't accept that request."
          );
          accept.disabled = false;
        }
        else { hud.showToast(`You and ${r.name} are now friends! 🧟`); await refresh(); }
      };
      const reject = document.createElement("button");
      reject.className = "prof-btn del";
      reject.textContent = "Ignore";
      reject.onclick = async () => {
        reject.disabled = true;
        await hud.onRejectRequest?.(r.fromAccountId);
        await refresh();
      };
      acts.append(accept, reject);
      row.append(nm, acts);
      requestsWrap.appendChild(row);
    }
  };

  const renderToolbar = () => {
    toolbar.innerHTML = "";
    const friends = hud.getFriends?.() ?? [];
    if (friends.length < 2) return; // one friend — nothing to sort or batch
    const label = document.createElement("label");
    label.className = "fr-sort";
    label.append("Sort");
    const select = document.createElement("select");
    select.className = "prof-input fr-sort-select";
    for (const option of FRIEND_SORTS) {
      // "Gifts to you" is meaningless for the local list — nobody sends to it.
      if (option.id === "giftsReceived" && !online()) continue;
      const item = document.createElement("option");
      item.value = option.id;
      item.textContent = option.label;
      item.selected = option.id === sort;
      select.appendChild(item);
    }
    select.onchange = () => {
      if (!isFriendSort(select.value)) return;
      sort = select.value;
      setFriendSort(sort);
      renderList();
    };
    label.appendChild(select);
    const ready = giftableFriends().length;
    const btn = bulkButton(`Gift all 🎁${ready ? ` (${ready})` : ""}`, "Sending…", confirmGiftAll);
    btn.classList.add("fr-gift");
    btn.disabled = btn.disabled || !ready;
    btn.title = ready
      ? "Send a gift to every friend who can still receive one today"
      : "Everyone has already had a gift from you today.";
    toolbar.append(label, btn);
  };

  const renderList = () => {
    const friends = hud.getFriends?.() ?? [];
    list.innerHTML = "";
    if (!friends.length) {
      const empty = document.createElement("div");
      empty.className = "fr-empty";
      empty.textContent = online()
        ? "No friends yet. Add one by their code below."
        : "No friends yet. Add one below to get started.";
      list.appendChild(empty);
    }
    for (const f of sortFriends(friends, sort, canGiftNow)) {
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
      lvl.textContent = f.level == null ? "–" : String(f.level);
      lvl.title = f.level == null ? "Level unavailable" : `Level ${f.level}`;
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
        facePic.title = `Wearing: ${face.name}`;
      }
      const nm = document.createElement("span");
      nm.className = "fr-friend-name-wrap";
      const nameText = document.createElement("span");
      nameText.className = "fr-friend-name";
      nameText.textContent = f.name?.trim() || "Unnamed friend";
      const meta = document.createElement("span");
      meta.className = "fr-friend-meta";
      // Online: how generous they've been to me + how recently they played.
      // Offline: the local list only knows what I've sent them.
      // A phone row has room for roughly one of the two halves spelled out, so the
      // gift count drops to its badge form there — it's the half players asked to
      // see, and the title attribute keeps the full reading available.
      const sentToYou = isMobile() ? "" : " sent to you";
      const bits = online()
        ? [
          f.giftsReceived ? `🎁 ${f.giftsReceived}${sentToYou}` : null,
          f.activity ? ACTIVITY_LABEL[f.activity] : null,
        ]
        : [f.giftsSent ? `🎁 ${f.giftsSent}${isMobile() ? "" : " sent"}` : null];
      meta.textContent = bits.filter(Boolean).join(" · ");
      // The line ellipsises on a narrow phone, so keep the unabbreviated reading
      // available on the row itself.
      if (meta.textContent) {
        meta.title = online()
          ? `${f.giftsReceived ?? 0} gift${f.giftsReceived === 1 ? "" : "s"} sent to you`
            + (f.activity ? ` · ${ACTIVITY_LABEL[f.activity]}` : "")
          : `${f.giftsSent} gift${f.giftsSent === 1 ? "" : "s"} sent`;
      }
      nm.append(nameText);
      if (meta.textContent) nm.appendChild(meta);
      const more = document.createElement("button");
      more.className = "fr-friend-more";
      more.type = "button";
      more.textContent = "⋯";
      more.setAttribute("aria-label", `More actions for ${f.name}`);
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
      const giftCoolingDown = !canGiftNow(f);
      gift.disabled = giftCoolingDown;
      // Two different reasons to be blocked, and the player can act on one of them
      // (wait for tomorrow) but not the other (wait for THEM), so name which it is.
      gift.textContent = giftCoolingDown ? (f.giftPending ? "Waiting 🎁" : "Gifted 🎁") : "Gift 🎁";
      gift.title = !giftCoolingDown
        ? "Send this friend a gift"
        : f.giftPending
          ? "They haven't opened your last gift yet — you can send another once they do."
          : "You already gifted this friend today.";
      gift.onclick = async () => {
        if (online()) {
          gift.disabled = true;
          const err = giftErr(await (hud.onGiftBrainOnline?.(f.id) ?? Promise.resolve("offline")));
          if (err) { hud.showToast(err); gift.disabled = false; }
          else {
            f.giftOnCooldown = true;
            hud.showToast(`Sent a gift to ${f.name}! +5 XP`);
            renderFriends();
          }
        } else {
          if (hud.onGiftBrain?.(f.id)) {
            hud.showToast(`Sent a gift to ${f.name}! 🎁`);
            renderFriends();
          }
        }
      };
      // Visit (online only): open a read-only view of this friend's farm. f.id
      // is the friend's account id server-side, which the visit fetch needs.
      if (online()) {
        const visit = document.createElement("button");
        visit.className = "prof-btn play fr-visit";
        visit.textContent = "Visit 👁";
        visit.title = `Look around ${f.name}'s farm (read-only)`;
        visit.onclick = () => hud.onVisitFriend?.(f.id, f.name);
        acts.appendChild(visit);
        // Friend invasions launch from the Invasions panel (Social → Invasions),
        // not from this drawer — see ui/panels/invasions.ts.
        // Unfriend / block (online). Remove tears down the edge; Block also
        // prevents re-adding and future gifts.
        const del = document.createElement("button");
        del.className = "prof-btn del";
        del.textContent = "Remove";
        del.onclick = () => confirmFriendAction(hud, f, "remove", async () => {
          await hud.onRemoveFriend?.(f.id);
          await refresh();
        });
        const block = document.createElement("button");
        block.className = "prof-btn del fr-block";
        block.textContent = "Block";
        block.title = `Block ${f.name} (removes them and stops future requests/gifts)`;
        block.onclick = () => confirmFriendAction(hud, f, "block", async () => {
          await hud.onBlockFriend?.(f.id);
          hud.showToast(`Blocked ${f.name}.`);
          await refresh();
        });
        acts.append(del, block);
      }
      if (!online()) {
        const del = document.createElement("button");
        del.className = "prof-btn del";
        del.textContent = "Remove";
        del.onclick = () => confirmFriendAction(hud, f, "remove", async () => {
          await hud.onRemoveFriend?.(f.id);
          renderFriends();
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
      list.appendChild(row);
    }
    // Add-friend row: by code online, by name offline.
    const newRow = document.createElement("div");
    newRow.className = "prof-row prof-new";
    const inp = document.createElement("input");
    inp.className = "prof-input";
    inp.placeholder = online() ? "Friend code (ZF-XXXX)" : "Friend name";
    inp.maxLength = 24;
    const add = document.createElement("button");
    add.className = "prof-btn play";
    add.textContent = "Add";
    const commit = async () => {
      const v = inp.value.trim();
      if (!v) return;
      if (online()) {
        add.disabled = true;
        const err = addErr(await (hud.onAddFriendCode?.(v) ?? Promise.resolve("offline")));
        if (err) { hud.showToast(err); add.disabled = false; return; }
        // Consent-based: this sends a request they must accept (or, if they'd
        // already requested you, you become friends immediately).
        hud.showToast("Friend request sent!");
        inp.value = "";
        add.disabled = false;
        await refresh();
      } else {
        hud.onAddFriend?.(v);
        renderFriends();
      }
    };
    add.onclick = commit;
    inp.onkeydown = (e) => { if (e.key === "Enter") void commit(); };
    newRow.append(inp, add);
    list.appendChild(newRow);
  };

  const renderNote = () => {
    note.textContent = !canOnline
      ? "Send each friend a gift a day. (Local list — sign-in isn't set up on this build.)"
      : online()
        ? `One gift per friend a day (once they've opened the last one). ${FREE_DAILY_GIFTS} free, then ${GIFT_GOLD_COST} gold each — and ${GIFT_XP_REWARD} XP every time.`
        : "Sign in to connect with friends online. You can still keep a local list below.";
  };

  // (Friend-invasion history and defense claims moved to the Invasions panel —
  // Social → Invasions, ui/panels/invasions.ts.)

  // The toolbar's "Gift all (N)" count and the rows both read the same cooldown
  // state, so gifting one friend has to repaint BOTH — repainting only the list
  // left the count one gift stale.
  const renderFriends = () => { renderToolbar(); renderList(); };
  const renderAll = () => {
    renderNote(); renderAcct(); renderRequests(); renderInbox(); renderFriends();
    // Every path that empties the inbox or answers a request comes back through
    // here, so this is the one place the dock's dot has to be re-asked from.
    hud.refreshSocialBadges();
  };
  const refresh = async () => {
    if (online()) {
      try {
        await hud.refreshFriends?.();
        await hud.refreshRequests?.();
        await hud.refreshInbox?.();
      } catch { /* stay on cached data */ }
    }
    renderAll();
  };

  renderAll();      // paint immediately from cache
  void refresh();   // then pull fresh server data (online only)

  bg.appendChild(panel);
  bindBackdropDismiss(bg, () => bg.remove());
  hud.el.appendChild(bg);
}
