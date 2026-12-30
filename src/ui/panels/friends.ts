// Friends and Social panels: friend list, gifting, visiting, friend requests and the
// bulk/confirm dialogs they use. Takes the Hud instance as its first argument.

import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { UI } from "../hudHelpers";
import { canGiftBrain, type Friend } from "../../social/friends";
import { planGiftAll, type GiftAllPlan } from "../../social/giftAll";
import { FRIEND_SORTS, isFriendSort } from "../../social/friendSort";
import { getFriendSort, setFriendSort } from "../../prefs";
import { PVP_MIN_LEVEL, PVP_UI_ENABLED } from "../../raid/pvp";
import { openInvasionsPanel } from "./invasions";
import { openHollyBoardPanel } from "./hollyBoard";
import { ACTIVE_THEMES, CHRISTMAS_ENDS_AT } from "../../decorThemes";
import { openLeaderboardPanel } from "./leaderboard";
import { FREE_DAILY_GIFTS, GIFT_GOLD_COST, GIFT_XP_REWARD } from "../../net/protocol";
import { BLACK_MARKET_MIN_LEVEL } from "../../blackMarketRules";
import { bindBackdropDismiss, markPrimary, openModal } from "../Modal";
import { createFriendsList } from "./friendsList";
import { createFriendsInbox } from "./friendsInbox";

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
    title: tr(opts.title), replaceSelector: ".fr-confirm-bg",
  });

  const msg = document.createElement("p");
  msg.className = "confirm-msg";
  msg.append(tr(opts.lead));
  for (const line of opts.lines) {
    const detail = document.createElement("span");
    detail.className = "confirm-warn";
    detail.textContent = tr(line);
    msg.append(document.createElement("br"), detail);
  }

  const btns = document.createElement("div");
  btns.className = "zbtns";
  const cancel = document.createElement("button");
  cancel.className = "zbtn locate";
  cancel.textContent = tr("Cancel");
  cancel.onclick = () => close();
  const confirm = document.createElement("button");
  confirm.className = "zbtn sell";
  confirm.textContent = tr(opts.confirmLabel);
  markPrimary(confirm); // Enter confirms
  confirm.onclick = async () => {
    confirm.disabled = true;
    cancel.disabled = true;
    // Close first: the action below is a sequence of network calls, and leaving a
    // dead modal over the panel while they run reads as a hang.
    close();
    try { await opts.onConfirm(); }
    catch { hud.showToast(tr(opts.failToast)); }
  };
  btns.append(cancel, confirm);
  panel.append(msg, btns);
}

/** Confirm a destructive social action before touching local or server state. */
export function confirmFriendAction(hud: Hud, friend: Friend, action: "remove" | "block", onConfirm: () => void | Promise<void>) {
  const { panel, close } = openModal({
    host: hud.el, bgClass: "fr-confirm-bg", panelClass: "confirm-panel",
    title: action === "block" ? tr("Block this friend?") : tr("Remove this friend?"),
    replaceSelector: ".fr-confirm-bg",
  });

  const msg = document.createElement("p");
  msg.className = "confirm-msg";
  const name = document.createElement("b");
  name.textContent = friend.name;
  msg.append(action === "block" ? tr("Block ") : tr("Remove "), name, "?");
  const warning = document.createElement("span");
  warning.className = "confirm-warn";
  warning.textContent = action === "block"
    ? tr("They will be removed and prevented from sending future friend requests or gifts.")
    : tr("They will be removed from your friends list.");
  msg.append(document.createElement("br"), warning);

  const btns = document.createElement("div");
  btns.className = "zbtns";
  const cancel = document.createElement("button");
  cancel.className = "zbtn locate";
  cancel.textContent = tr("Cancel");
  cancel.onclick = () => close();
  const confirm = document.createElement("button");
  confirm.className = "zbtn sell";
  confirm.textContent = action === "block" ? tr("Block friend") : tr("Remove");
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
      hud.showToast(action === "block" ? tr("Couldn't block that friend.") : tr("Couldn't remove that friend."));
    }
  };
  btns.append(cancel, confirm);
  panel.append(msg, btns);
}

export function openSocial(hud: Hud) {
  const { panel, close } = openModal({
    host: hud.el, bgClass: "social-bg", panelClass: "social-hub",
    title: tr("Social"), replaceSelector: ".social-bg",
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
    btn.append(tr(title));
    const sub = document.createElement("span");
    const locked = level < minLevel;
    sub.textContent = locked ? trMsg`Unlocks at level ${minLevel}` : tr(note);
    btn.appendChild(sub);
    if (locked) {
      btn.classList.add("locked");
      btn.disabled = true;
      btn.title = trMsg`${tr(title)} opens at level ${minLevel}.`;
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
  // The Christmas event's board, up until a week after New Year so the result can be seen.
  if ((hud.socialOnline?.() ?? false) && ACTIVE_THEMES.includes("christmas") &&
      Date.now() < CHRISTMAS_ENDS_AT + 7 * 86_400_000) {
    choices.appendChild(choice(
      "Holly Leaderboard", "The top 1,000 win special Christmas zombies", 0,
      () => openHollyBoardPanel(hud),
    ));
  }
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
  h.textContent = tr("Friends");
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
      : e === "insufficient_gold" ? trMsg`You need ${GIFT_GOLD_COST} gold to send another gift today.`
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
      who.append(tr("Signed in as "));
      const b = document.createElement("b");
      b.textContent = acct?.name ?? tr("Player");
      who.appendChild(b);
      const code = document.createElement("span");
      code.className = "fr-code";
      code.textContent = tr(acct?.friendCode ?? "");
      hud.makeCopyable(code, acct?.friendCode ?? "");
      who.appendChild(code);
      // Rotate the friend code (invalidate an over-shared/leaked one).
      if (hud.onRotateCode) {
        const rot = document.createElement("button");
        rot.className = "prof-btn fr-rotate";
        rot.textContent = tr("New code");
        rot.title = tr("Get a fresh friend code (your old one stops working)");
        rot.onclick = async () => {
          rot.disabled = true;
          const nc = await hud.onRotateCode?.();
          if (nc) { hud.showToast(tr("New friend code generated.")); renderAcct(); }
          else { hud.showToast(tr("Couldn't rotate your code.")); rot.disabled = false; }
        };
        who.appendChild(rot);
      }
      // Sign out lives in the Profile menu now (top-right profile icon); the
      // friend code stays here for the friends flow.
      acctBar.append(who);
    } else {
      const prompt = document.createElement("div");
      prompt.className = "fr-who";
      prompt.textContent = tr("Sign in to add friends and send brains online:");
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
      hud.showToast(tr(giftErr(failure) ?? "Nobody could receive a gift right now."));
      return;
    }
    // Report the gold the balance ACTUALLY moved by, not the quoted estimate.
    const spent = Math.max(0, goldBefore - hud.state.gold);
    const parts = [trMsg`Sent ${sent} gift${sent === 1 ? "" : tr("s")}!`];
    if (online()) parts.push(trMsg`+${sent * GIFT_XP_REWARD} XP`);
    if (spent > 0) parts.push(`−${spent.toLocaleString()} gold`);
    const missed = plan.targets.length - sent;
    if (missed > 0) parts.push(trMsg`${missed} couldn't be delivered`);
    hud.showToast(tr(parts.join(" · ")));
  };

  const confirmGiftAll = () => {
    const eligible = giftableFriends();
    if (!eligible.length) {
      hud.showToast(tr("Every friend has already had a gift from you today."));
      return;
    }
    if (!online()) {
      // The local list has no economy behind it: gifting costs the player nothing.
      confirmBulkAction(hud, {
        title: tr("Gift all friends?"),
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
      hud.showToast(trMsg`You need ${GIFT_GOLD_COST} gold to send another gift today.`);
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
      title: tr("Gift all friends?"),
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
      hud.showToast(tr(failure ?? (emptied ? "Those gifts had already been opened." : "No gifts to open.")));
      return;
    }
    const haul = [
      brains > 0 ? trMsg`${brains} brain${brains === 1 ? "" : tr("s")} 🧠` : null,
      gold > 0 ? `${gold.toLocaleString()} gold 💰` : null,
    ].filter(Boolean).join(" and ");
    hud.showToast(trMsg`Opened ${opened} gift${opened === 1 ? "" : tr("s")}: ${haul}!`);
    // A stopped batch leaves the rest in the inbox; say so rather than going quiet.
    if (failure) hud.showToast(tr(failure));
  };

  const confirmOpenAll = () => {
    const gifts = hud.getInbox?.() ?? [];
    if (!gifts.length) return;
    confirmBulkAction(hud, {
      title: tr("Open all gifts?"),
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
    btn.textContent = bulkBusy ? tr(busyLabel) : tr(label);
    btn.disabled = bulkBusy;
    btn.onclick = run;
    return btn;
  };

  // friendsInbox.ts: The Friends panel's gift inbox and friend requests.
  const { renderInbox, renderRequests } = createFriendsInbox(hud, {
    get bulkButton() { return bulkButton; },
    get confirmOpenAll() { return confirmOpenAll; },
    get inboxExpanded() { return inboxExpanded; }, set inboxExpanded(v) { inboxExpanded = v; },
    get inboxWrap() { return inboxWrap; },
    get online() { return online; },
    get refresh() { return refresh; },
    get requestsWrap() { return requestsWrap; },
  });

  const renderToolbar = () => {
    toolbar.innerHTML = "";
    const friends = hud.getFriends?.() ?? [];
    if (friends.length < 2) return; // one friend — nothing to sort or batch
    const label = document.createElement("label");
    label.className = "fr-sort";
    label.append(tr("Sort"));
    const select = document.createElement("select");
    select.className = "prof-input fr-sort-select";
    for (const option of FRIEND_SORTS) {
      // "Gifts to you" is meaningless for the local list — nobody sends to it.
      if (option.id === "giftsReceived" && !online()) continue;
      const item = document.createElement("option");
      item.value = option.id;
      item.textContent = tr(option.label);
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
    const btn = bulkButton(trMsg`Gift all 🎁${ready ? trMsg` (${ready})` : ""}`, "Sending…", confirmGiftAll);
    btn.classList.add("fr-gift");
    btn.disabled = btn.disabled || !ready;
    btn.title = ready
      ? tr("Send a gift to every friend who can still receive one today")
      : tr("Everyone has already had a gift from you today.");
    toolbar.append(label, btn);
  };

  // friendsList.ts: The Friends panel's friend list: each friend's row, gifting, visiting and removing.
  const { renderList } = createFriendsList(hud, {
    get addErr() { return addErr; },
    get canGiftNow() { return canGiftNow; },
    get confirmFriendAction() { return confirmFriendAction; },
    get giftErr() { return giftErr; },
    get list() { return list; },
    get online() { return online; },
    get refresh() { return refresh; },
    get renderFriends() { return renderFriends; },
    get sort() { return sort; },
  });

  const renderNote = () => {
    note.textContent = !canOnline
      ? tr("Send each friend a gift a day. (Local list — sign-in isn't set up on this build.)")
      : online()
        ? trMsg`One gift per friend a day (once they've opened the last one). ${FREE_DAILY_GIFTS} free, then ${GIFT_GOLD_COST} gold each — and ${GIFT_XP_REWARD} XP every time.`
        : tr("Sign in to connect with friends online. You can still keep a local list below.");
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
