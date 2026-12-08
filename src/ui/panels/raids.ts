// Story invasion list, army picker, PvP army picker and the ticket/voucher prompts.
// Takes the Hud instance as its first argument.

import { armyCard, renderEndlessDetail } from "./endless";
import type { Hud } from "../../hud";
import { LAST_RAID_KEY, UI, concentrateButton, pctOdds, tierLadderList } from "../hudHelpers";
import { BoostDef } from "../../assets";
import type { RaidCardView, RaidLaunchOpts } from "../../raid/RaidManager";
import { ENDLESS_UNLOCK_LEVEL } from "../../raid/endless";
import { fmtCooldown, MCDONNELL_ID, VOUCHER_KEY } from "../../raid/RaidCatalog";
import { BRAIN_TICKET_KEY } from "../../raid/eliteInvasion";
import { acceptsBrainTicket, tierNote } from "../../raid/dualInvasion";
import { compactOrder, fillSlots, selectedCount, toggleSlot, type OrderSlots } from "../../raid/attackOrderSlots";
import { PVP_ARMY_SIZE } from "../../raid/pvp";
import { bindBackdropDismiss, markPrimary, openModal } from "../Modal";
import { recallNumber, remember } from "../viewState";
import { openDropTable } from "./dropTable";

/** A framed zombie tile (storage-shed slot style). `onClick` is the tap action. */
// ---- Raids / Invasions ----
/** In-game confirmation for purchasing the cooldown-bypass ticket. The purchase
 *  remains a normal catalog buy; `onBought` advances to army ordering only after
 *  the optimistic/server-backed purchase was accepted. */
export function openRaidTicketPrompt(hud: Hud, cooldownMs: number, voucher: BoostDef, onBought: () => void) {
  const { panel, close } = openModal({
    host: hud.el, bgClass: "raid-ticket-bg", panelClass: "confirm-panel",
    title: "Skip the invasion wait?", replaceSelector: ".raid-ticket-bg",
  });

  const msg = document.createElement("p");
  msg.className = "confirm-msg";
  msg.textContent = `This invasion is ready in ${fmtCooldown(cooldownMs)}.`;
  const warning = document.createElement("span");
  warning.className = "confirm-warn";
  warning.textContent = `Buy an Invasion Voucher for ${voucher.cost.toLocaleString()} gold to invade now?`;
  msg.append(document.createElement("br"), warning);

  const btns = document.createElement("div");
  btns.className = "zbtns";
  const cancel = document.createElement("button");
  cancel.className = "zbtn locate";
  cancel.textContent = "Cancel";
  cancel.onclick = () => close();
  const buy = document.createElement("button");
  buy.className = "zbtn sell";
  buy.textContent = `Buy Ticket · ${voucher.cost.toLocaleString()} Gold`;
  markPrimary(buy); // Enter buys
  buy.onclick = () => {
    if (!hud.onBuyBoost?.(voucher)) {
      hud.showToast(`You need ${voucher.cost.toLocaleString()} gold for an Invasion Voucher.`);
      return;
    }
    close();
    onBought();
  };
  btns.append(cancel, buy);
  panel.append(msg, btns);
}

/** Buy a Brain Ticket from the Army screen, with what it costs AND what it does to
 *  the fight stated before the gold leaves. The elite warning belongs here as well as
 *  in Tim's one-off notice: Tim speaks once ever, and this is the screen where the
 *  choice is actually made. */
export function openBrainTicketPrompt(hud: Hud, onBought: () => void) {
  const ticket = hud.boosts.find((boost) => boost.key === BRAIN_TICKET_KEY);
  if (!ticket) {
    hud.showToast("Brain Tickets are unavailable right now.");
    return;
  }
  const { panel, close } = openModal({
    host: hud.el, bgClass: "raid-ticket-bg", panelClass: "confirm-panel",
    title: "Buy a Brain Ticket?", replaceSelector: ".raid-ticket-bg",
  });

  const msg = document.createElement("p");
  msg.className = "confirm-msg";
  msg.textContent =
    "Quadruples this invasion's brain and rare-zombie odds, and skips the wait.";
  const warning = document.createElement("span");
  warning.className = "confirm-warn";
  warning.textContent =
    "It also makes the invasion ELITE — far stronger than usual. Zombies lost are gone for good.";
  msg.append(document.createElement("br"), warning);

  const btns = document.createElement("div");
  btns.className = "zbtns";
  const cancel = document.createElement("button");
  cancel.className = "zbtn locate";
  cancel.textContent = "Cancel";
  cancel.onclick = () => close();
  const buy = document.createElement("button");
  buy.className = "zbtn sell";
  buy.textContent = `Buy Ticket · ${ticket.cost.toLocaleString()} Gold`;
  markPrimary(buy); // Enter buys
  buy.onclick = () => {
    if (!hud.onBuyBoost?.(ticket)) {
      hud.showToast(`You need ${ticket.cost.toLocaleString()} gold for a Brain Ticket.`);
      return;
    }
    close();
    onBought();
  };
  btns.append(cancel, buy);
  panel.append(msg, btns);
}

// Raid select: a list of invasions (left) + the selected raid's detail (right).
// Only playable + level-met raids can be invaded; the rest show as locked cards
// so the ladder reads as a real (mostly future) catalog.
export function openRaids(hud: Hud) {
  // Stop the outgoing panel's cooldown ticker before its DOM goes — reopening
  // (the "i" hotkey, the Invade shortcut) otherwise leaves it running detached.
  hud.raidSelectStop?.();
  document.querySelector("#hud .raid-bg")?.remove();
  const tutorialRaid = hud.el.classList.contains("tutorial") && hud.tutorialMenuTarget === "Invade";
  const allCards = hud.getRaidCards ? hud.getRaidCards() : [];
  const cards = tutorialRaid ? allCards.filter((card) => card.id === MCDONNELL_ID) : allCards;
  const party = hud.getRaidParty ? hud.getRaidParty() : null;
  const haveN = party ? party.eligible.length : 0;

  const bg = document.createElement("div");
  bg.className = "panelbg raid-bg";
  const panel = document.createElement("div");
  panel.className = "panel";
  const x = document.createElement("button");
  x.className = "panelclose";
  const xi = document.createElement("img");
  xi.src = UI("button_close.png");
  x.appendChild(xi);
  // A 1s ticker refreshes the live cooldown countdown while the panel is open.
  let tick = 0;
  const stop = () => { if (tick) { clearInterval(tick); tick = 0; } };
  hud.raidSelectStop = stop;
  const close = () => { stop(); bg.remove(); };
  x.onclick = close;
  if (tutorialRaid) x.style.display = "none";

  const wrap = document.createElement("div");
  wrap.className = "raidsel";
  const list = document.createElement("div");
  list.className = "raid-list";
  const detail = document.createElement("div");
  detail.className = "rd-detail";
  wrap.append(list, detail);
  panel.append(x, wrap);
  bg.appendChild(panel);
  if (!tutorialRaid) bindBackdropDismiss(bg, close);
  hud.el.appendChild(bg);

  // Default selection: first unlocked raid, else the first card.
  // ...unless the player already picked one this session: the invasion they keep
  // repeating stays selected (and scrolled into view below) rather than sending them
  // back down the list every time.
  let selId = (cards.find((c) => c.unlocked) ?? cards[0])?.id ?? -1;
  const lastRaid = recallNumber(LAST_RAID_KEY, -1);
  if (cards.some((c) => c.id === lastRaid && c.unlocked)) selId = lastRaid;

  // Whether to advertise each raid's ELITE recommended level. Same visibility rule as
  // the Brain Ticket button on the army screen: a player who cannot buy one and holds
  // none has no elite invasion to be advised about, and the number would only be one
  // more unexplained figure on the card. (`brainTickets` is a global count — the raid
  // id passed here only picks the dice cap, which this call ignores.)
  const ticketLevel = hud.boosts.find((b) => b.key === BRAIN_TICKET_KEY)?.level ?? 0;
  const showElite = hud.state.level >= ticketLevel ||
    (hud.getRaidBoosts?.(selId)?.brainTickets ?? 0) > 0;
  /** The elite advice as a card/detail suffix — empty when it should stay hidden. */
  const eliteAdvice = (c: RaidCardView, long: boolean): string => {
    if (!showElite) return "";
    // Nothing to advise where a ticket is refused: these four carry a tier ladder instead,
    // and their eliteRecommendedLevel is pinned to the ordinary one precisely because it
    // means nothing (see tools/prep_raids.py DUAL_INVASIONS).
    if (!acceptsBrainTicket(c.id)) return "";
    // Past roughly level 30 the figure stands in for a GEARED roster rather than for a
    // level (player level stops buying army strength there — see raids.json
    // `eliteRecommendedLevel`), so say so instead of quoting a level the player may
    // already have.
    const geared = c.eliteRecommendedLevel > 30;
    const title = geared
      ? `A Brain Ticket run here is fitted for level ${c.eliteRecommendedLevel} — and at ` +
        "this end of the ladder that means a mutated, veteran army as much as a level."
      : `A Brain Ticket run here is fitted for level ${c.eliteRecommendedLevel}.`;
    const text = long
      ? `Elite level ${c.eliteRecommendedLevel}${geared ? "+" : ""}`
      : `Elite ${c.eliteRecommendedLevel}${geared ? "+" : ""}`;
    return ` <span class="rd-elite-lv" title="${title}">· ${text}</span>`;
  };

  /** Redraw ONLY the cooldown-dependent footer of the mounted detail pane.
   *
   *  The 1s ticker used to call renderDetail, which wipes and rebuilds the whole pane.
   *  Everything above the footer is static for a given raid, so that was a full
   *  relayout once a second: the drop-rate lines (`.rd-drop`, flex-wrap) re-wrapped,
   *  which changed the pane's height, which toggled its own overflow-y scrollbar,
   *  which changed the available width and re-wrapped them again — text visibly
   *  pulsing while an invasion cooled down. It also reset the scroll position every
   *  second, so a long drop list could not be read at all. Set by renderDetail. */
  let refreshFoot: (() => void) | null = null;

  // How many times each invasion has been beaten — the lifetime tally that already
  // drives the eased first-clear minimums (raidsCompleted), now shown on the card.
  const winsOf = (c: RaidCardView) => hud.state.raidWins(String(c.id));
  const winsText = (c: RaidCardView) => {
    const n = winsOf(c);
    return n ? `Won ${n.toLocaleString()} time${n === 1 ? "" : "s"}` : "Not beaten yet";
  };
  const winsBadge = (c: RaidCardView) =>
    winsOf(c) ? ` <span class="rd-wins" title="${winsText(c)}">· ${winsOf(c).toLocaleString()}× won</span>` : "";

  const renderDetail = () => {
    const c = cards.find((r) => r.id === selId);
    detail.innerHTML = "";
    refreshFoot = null;
    if (!c) {
      detail.innerHTML = `<p class="rd-intro">No invasions available.</p>`;
      return;
    }
    const hero = document.createElement("div");
    hero.className = "rd-hero";
    const por = document.createElement("div");
    por.className = "rd-portrait";
    if (c.portrait) por.style.backgroundImage = `url(${c.portrait})`;
    const info = document.createElement("div");
    const minN = c.minArmy; // per-raid: eased for the first McDonnell clears
    const canFight = c.unlocked && haveN >= minN;
    info.innerHTML =
      `<div class="rd-title">${c.name}</div>` +
      (c.bossName ? `<div class="rd-boss">${c.bossName}</div>` : "") +
      `<div class="rd-meta">Recommended level ${c.recommendedLevel}` +
      eliteAdvice(c, true) +
      (c.practice ? "" : ` · ${winsText(c)}`) +
      // The XP the NEXT win pays: the big one-time first-clear bonus while it is still
      // unclaimed, then the per-raid repeat trickle from then on. Only ever one of the
      // two — they never stack, so advertising both would overstate the reward.
      (c.practice
        ? " · <b>Practice</b>: no rewards, no losses, no cooldown"
        : c.firstClearXp > 0
          ? ` · First clear: ${c.firstClearXp} XP`
          : c.repeatXp > 0
            ? ` · ${c.repeatXp} XP per win`
            : "") +
      `</div>`;
    hero.append(por, info);

    const intro = document.createElement("p");
    intro.className = "rd-intro";
    intro.textContent = c.lockReason && !c.unlocked
      ? (c.lockReason === "Coming soon"
          ? "This invasion isn't available yet — its battlefield is still being built."
          : `${c.introText}`)
      : c.introText;

    // What a win here is actually worth, in numbers: the brain odds, this raid's own
    // rare zombie, and the boosts on its loot table. The old one-of-each-tier item
    // preview is gone — a list of decorations told the player nothing about which
    // invasion to pick. NOTE: the brain/zombie pity floors stay unmentioned by design.
    const rewards = document.createElement("div");
    rewards.className = "rd-drops";
    const dropRow = (label: string): HTMLElement => {
      const row = document.createElement("div");
      row.className = "rd-drop";
      const k = document.createElement("span");
      k.className = "rd-drop-k";
      k.textContent = label;
      const v = document.createElement("span");
      v.className = "rd-drop-v";
      row.append(k, v);
      rewards.appendChild(row);
      return v;
    };

    // PRACTICE (raid/practice.ts): nothing to win, so show what the fight IS instead —
    // every rung of the ladder, in words.
    if (c.practice) {
      dropRow("Practice").textContent =
        "A test run with your real army. Nobody is lost, nothing is paid, and it does not " +
        "use your invasion cooldown. Every tier is open — pick one on the next screen.";
      rewards.appendChild(tierLadderList(c.id, 0));
    }
    const tiers = c.brainOdds.tiers
      .map((t) => `${t.amount} ${t.amount === 1 ? "brain" : "brains"} ${pctOdds(t.chance)}`)
      .join(" · ");
    if (!c.practice) dropRow("Brains").textContent =
      `${pctOdds(c.brainOdds.chance)} per boss win (${tiers})` +
      (acceptsBrainTicket(c.id) ? ` · ${pctOdds(c.eliteBrainOdds.chance)} on a Brain Ticket` : "");
    if (c.zombieDrop && !c.practice) {
      // A story invasion adds a promoted prize on a Brain Ticket (Deputy -> Sheriff), so
      // the elite half quotes both: this zombie at 4x, PLUS the rarer one. Everywhere else
      // there is only the one zombie, at 4x.
      const promoted = c.zombieDrop.eliteName !== c.zombieDrop.name;
      dropRow(c.zombieDrop.name).textContent =
        `${pctOdds(c.zombieDrop.rate)} per win · ${pctOdds(c.zombieDrop.eliteBaseRate)}` +
        (promoted ? ` plus ${c.zombieDrop.eliteName} ${pctOdds(c.zombieDrop.eliteRate)} on a` : " on a") +
        " Brain Ticket · Golden Dice raise it" +
        (c.zombieDrop.climbsByNight ? " · x1.5 every hour you fight on" : "");
    }
    const boostVal = c.practice ? document.createElement("span") : dropRow("Boosts");
    if (!c.boostDrops.length) {
      boostVal.textContent = "None";
    } else {
      for (const b of c.boostDrops) {
        const chip = document.createElement("span");
        chip.className = "rd-chip";
        chip.textContent = b.qty > 1 ? `${b.name} ×${b.qty}` : b.name;
        boostVal.appendChild(chip);
      }
    }

    // The full numbers behind the summary above: every item, tier and rare drop.
    if (!c.practice && c.unlocked) {
      const full = document.createElement("button");
      full.className = "rd-droptable";
      full.textContent = "Full drop table";
      full.onclick = () => openDropTable(hud.el, c);
      rewards.appendChild(full);
    }

    const foot = document.createElement("div");
    foot.className = "rd-foot";

    // Everything below is cooldown-dependent, so it — and only it — is what the 1s
    // ticker redraws. See `refreshFoot`.
    const renderFoot = () => {
      foot.innerHTML = "";
      const st = hud.getRaidStatus
        ? hud.getRaidStatus()
        : { cooldownMs: 0, voucherCount: 0, brainTicketCount: 0 };
      const cd = st.cooldownMs;
      if (cd <= 0) stop(); // ready again — no need to keep ticking

      const army = document.createElement("span");
      army.className = "rd-army" + (haveN < minN ? " short" : "");
      army.textContent = `Zombies ready: ${haveN} (need ${minN})`;
      const go = document.createElement("button");
      go.className = "raid-go";

      // Button state: lock reason > cooldown (with optional voucher bypass) > ready.
      let useVoucher = false;
      let buyVoucher = false;
      // A Brain Ticket skips the wait too, so owning one has to open the same door a
      // voucher does. Without this branch a player holding tickets but no voucher was
      // pushed into buying a voucher to reach the Army screen — the only screen the
      // ticket can be spent from.
      let armElite = false;
      // ...but the ticket must not become the ONLY door either: holding one used to
      // hide the 2,000g voucher entirely, so a player who bought a ticket and backed
      // out of the elite confirm could never again skip a wait without fighting ELITE.
      // When the ticket branch owns the main button, the voucher stays offered beside it.
      let offerVoucherBuy = false;
      const voucherCost = hud.boosts.find((b) => b.key === VOUCHER_KEY)?.cost ?? 2000;
      if (!c.unlocked) {
        go.textContent = c.lockReason || "Locked";
        go.disabled = true;
      } else if (c.practice) {
        // Practice uses no cooldown and spends nothing.
        go.textContent = "Practice";
        go.disabled = !canFight;
      } else if (cd > 0) {
        // A dual invasion refuses a Brain Ticket (dualInvasion.ts), so it can never be
        // the cooldown door here either — the voucher branch below is the only skip.
        if (st.brainTicketCount > 0 && st.voucherCount <= 0 && acceptsBrainTicket(c.id)) {
          go.textContent = "Use Brain Ticket & Invade";
          go.disabled = !canFight;
          armElite = true;
          offerVoucherBuy = true;
          army.textContent =
            `${st.brainTicketCount} Brain Ticket${st.brainTicketCount > 1 ? "s" : ""}` +
            ` · skips the ${fmtCooldown(cd)} wait, but the invasion turns ELITE`;
        } else if (st.voucherCount > 0) {
          go.textContent = "Use Voucher & Invade";
          go.disabled = !canFight;
          useVoucher = true;
          army.textContent = `${st.voucherCount} voucher${st.voucherCount > 1 ? "s" : ""} · skips the ${fmtCooldown(cd)} wait`;
        } else {
          // Buying a voucher is available from every unlocked invasion. Do not gate
          // the purchase on army size: McDonnell's eased minimum (1/4 zombies) made
          // this look tutorial-only while every other invasion normally needs 8.
          // The Army screen still enforces the selected raid's real launch minimum.
          go.textContent = "Buy Ticket & Invade";
          go.disabled = false;
          buyVoucher = true;
          army.className = "rd-army short";
          army.textContent =
            `Ready in ${fmtCooldown(cd)} · raid ticket: ${voucherCost.toLocaleString()} gold`;
        }
      } else {
        go.textContent = "Invade";
        go.disabled = !canFight;
      }
      // Buy an Invasion Voucher, then straight on to the Army screen with it armed.
      const beginVoucherBuy = () => {
        const voucher = hud.boosts.find((boost) => boost.key === VOUCHER_KEY);
        if (!voucher) {
          hud.showToast("Invasion Vouchers are unavailable right now.");
          return;
        }
        openRaidTicketPrompt(hud, cd, voucher, () => {
          close();
          hud.openRaidArmy(c, true);
        });
      };
      go.onclick = () => {
        remember(LAST_RAID_KEY, c.id);
        if (buyVoucher) {
          beginVoucherBuy();
          return;
        }
        close();
        hud.openRaidArmy(c, useVoucher, armElite);
      };
      const acts = document.createElement("div");
      acts.className = "rd-acts";
      if (offerVoucherBuy) {
        const alt = document.createElement("button");
        alt.className = "raid-quick";
        alt.textContent = `Buy Voucher · ${voucherCost.toLocaleString()}g`;
        alt.title = "Skip the wait the normal way — no elite wave.";
        alt.onclick = beginVoucherBuy;
        acts.appendChild(alt);
      }
      acts.appendChild(go);
      foot.append(army, acts);
    };
    refreshFoot = renderFoot;
    renderFoot();

    detail.append(hero, intro, rewards, foot);
  };

  let selCard: HTMLElement | null = null;
  for (const c of cards) {
    const card = document.createElement("button");
    card.className = "rd-card" + (c.unlocked ? "" : " locked");
    const thumb = document.createElement("div");
    thumb.className = "rd-thumb";
    if (c.portrait) thumb.style.backgroundImage = `url(${c.portrait})`;
    const txt = document.createElement("div");
    const sub = c.unlocked
      ? c.practice
        ? `<div class="rd-cl">Practice · every tier open</div>`
        : `<div class="rd-cl">Rec. Lv ${c.recommendedLevel}${eliteAdvice(c, false)}${winsBadge(c)}</div>`
      : `<div class="rd-cl lock">${c.lockReason}</div>`;
    txt.innerHTML = `<div class="rd-cn">${c.name}</div>${sub}`;
    card.append(thumb, txt);
    card.onclick = () => {
      selId = c.id;
      remember(LAST_RAID_KEY, c.id);
      for (const el of list.querySelectorAll(".rd-card")) el.classList.remove("sel");
      card.classList.add("sel");
      renderDetail();
    };
    if (c.id === selId) { card.classList.add("sel"); selCard = card; }
    list.appendChild(card);
  }
  hud.showEndlessDetail = null;
  if (!tutorialRaid && hud.onOpenEndless && hud.endlessAvailable?.()) {
    const unlockAt = ENDLESS_UNLOCK_LEVEL.endless;
    const open = (hud.state.level ?? 1) >= unlockAt;
    const card = document.createElement("button");
    card.className = "rd-card" + (open ? "" : " locked");
    const thumb = document.createElement("div"); thumb.className = "rd-thumb";
    if (hud.endlessPortrait) thumb.style.backgroundImage = `url(${hud.endlessPortrait})`;
    const txt = document.createElement("div");
    txt.innerHTML = `<div class="rd-cn">Endless Mode</div>` + (open
      ? `<div class="rd-cl">Endless floors · Epic Boss every third</div>`
      : `<div class="rd-cl lock">Requires level ${unlockAt}</div>`);
    card.append(thumb, txt);
    const select = () => {
      for (const el of list.querySelectorAll(".rd-card")) el.classList.remove("sel");
      card.classList.add("sel");
      refreshFoot = null;
      renderEndlessDetail(hud, detail, close);
    };
    hud.showEndlessDetail = () => { if (card.isConnected) select(); };
    // Draw at once (it says it is checking), then ask the server about a run in progress:
    // main answers through openEndlessHub, which redraws this pane.
    card.onclick = () => { hud.endlessHub = null; select(); hud.onOpenEndless?.(); };
    // It sits on the ladder where a level-30 invasion would: after every invasion that
    // unlocks at or below its level, before the first that unlocks above it.
    const at = cards.findIndex((c) => c.unlockLevel > unlockAt);
    const after = at < 0 ? null : list.querySelectorAll(".rd-card")[at] ?? null;
    list.insertBefore(card, after);
  }
  if (!tutorialRaid && hud.bossActive) {
    const epic = hud.getEpicBossView?.().find((view) => view.active);
    if (epic) {
      const card = document.createElement("button");
      card.className = "rd-card";
      const thumb = document.createElement("div");
      thumb.className = "rd-thumb";
      thumb.style.backgroundImage = `url(${epic.portrait})`;
      const txt = document.createElement("div");
      const name = document.createElement("div"); name.className = "rd-cn"; name.textContent = epic.name;
      const sub = document.createElement("div"); sub.className = "rd-cl"; sub.textContent = "Epic Boss Active";
      txt.append(name, sub); card.append(thumb, txt);
      card.onclick = () => { close(); hud.openMarket("Epic Boss"); };
      list.prepend(card);
    }
  }
  renderDetail();
  if (selCard) {
    // Centre the remembered card in the list itself (scrollIntoView could also drag
    // the page behind the modal).
    const at = selCard.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    list.scrollTop += at.top - box.top - (box.height - at.height) / 2;
  }
  // Live-update the countdown only if a cooldown is currently active. The ticker
  // touches the FOOTER only — rebuilding the whole pane once a second is what made
  // the drop-rate text pulse (see refreshFoot).
  if ((hud.getRaidStatus?.().cooldownMs ?? 0) > 0) {
    tick = window.setInterval(() => refreshFoot?.(), 1000);
  }
}

// Army select: pick which owned zombies go on the raid. Auto-selects the
// strongest up to the cap; toggle individual zombies; Start gated at the min.
// `useVoucher` carries a cooldown-bypass intent from the Raid Select screen, and
// `armElite` pre-arms the Brain Ticket when that screen's only way past the cooldown
// was a ticket — so the choice the player already made is not silently forgotten here.
export function openRaidArmy(hud: Hud, raid: RaidCardView, useVoucher = false, armElite = false) {
  document.querySelector("#hud .army-bg")?.remove();
  const tutorialRaid = hud.el.classList.contains("tutorial") && hud.tutorialMenuTarget === "Invade";
  const party = hud.getRaidParty ? hud.getRaidParty() : null;
  const bg = document.createElement("div");
  bg.className = "panelbg army-bg";
  const panel = document.createElement("div");
  panel.className = "panel";
  const x = document.createElement("button");
  x.className = "panelclose";
  const xi = document.createElement("img");
  xi.src = UI("button_close.png");
  x.appendChild(xi);
  x.onclick = () => bg.remove();
  if (tutorialRaid) x.style.display = "none";
  panel.appendChild(x);
  bg.appendChild(panel);
  if (!tutorialRaid) bindBackdropDismiss(bg, () => bg.remove());
  hud.el.appendChild(bg);

  if (!party || !party.eligible.length) {
    panel.insertAdjacentHTML("beforeend",
      `<h2>Choose your army</h2><p class="rd-intro">You have no zombies to send. Grow some from zombie crops first.</p>`);
    return;
  }

  const wrap = document.createElement("div");
  wrap.className = "army-wrap";
  const head = document.createElement("div");
  head.className = "army-head";
  const grid = document.createElement("div");
  grid.className = "army-grid";
  const foot = document.createElement("div");
  foot.className = "army-foot";
  wrap.append(head, grid, foot);
  panel.appendChild(wrap);

  const cap = party.cap;
  const min = raid.minArmy; // per-raid: eased for the first McDonnell clears
  // Ordered selection: index in the array = attack position (first attacks first).
  // Starts EMPTY so any cards the player clicks land at the FRONT of the order — e.g.
  // click two new headless zombies to lead, then "Pick for me" fills the rest from
  // last raid's order. Un-picking a card leaves its slot EMPTY and the next card
  // tapped drops into the lowest empty slot, so swapping out whoever leads the charge
  // doesn't renumber (or mean re-picking) the whole line. Gaps are closed on launch —
  // see raid/attackOrderSlots.
  let order: OrderSlots = [];

  // Battle consumables for this raid: Concentration (skip the focus minigame) +
  // Golden Dice (each raises the loot to a rarer tier, capped by the raid's tier depth)
  // + the Brain Ticket (elite invasion, quadrupled brain odds).
  // Practice (raid/practice.ts) spends nothing, so it offers no consumables at all.
  const boosts = hud.getRaidBoosts && !raid.practice
    ? hud.getRaidBoosts(raid.id)
    : { concentration: 0, dice: 0, maxDice: 0, brainTickets: 0 };
  const diceMax = Math.min(boosts.dice, boosts.maxDice);
  let useConcentration = false;
  let diceChosen = 0;
  let useBrainTicket = armElite && boosts.brainTickets > 0 && acceptsBrainTicket(raid.id);
  // A dual invasion opens on the highest rung this farm has reached, which is the one a
  // returning player wants nine times out of ten. Every rung below it stays selectable.
  // Practice opens on the bottom rung: every rung is open, and a tester should climb.
  let tierChosen = raid.tiers > 0 ? (raid.practice ? 1 : Math.max(1, raid.tierUnlocked)) : 0;
  const launchOpts = (): RaidLaunchOpts => ({
    useVoucher,
    concentration: useConcentration,
    dice: diceChosen,
    brainTicket: useBrainTicket,
    tier: tierChosen,
  });

  const start = document.createElement("button");
  start.className = "raid-go";
  // Held from the Fight tap until the launch answers. `refresh()` runs on every card
  // tap and re-derives the button from the selection count; without this it handed
  // a second, live Fight button to a player who deselected and reselected a zombie
  // while the first launch was still on its way (the server gate, Tim's tip) — and
  // the second tap launched a second battle. main.ts refuses that re-entry too; this
  // keeps the screen honest about it.
  let launching = false;

  const refresh = () => {
    const n = selectedCount(order);
    head.innerHTML =
      `<h2>Send your army — ${raid.name}</h2>` +
      `<span class="army-count${n < min ? " short" : ""}">${n}/${cap} · min ${min}</span>`;
    start.textContent = n < min ? `Need ${min - n} more` : `Invade with ${n}`;
    start.disabled = n < min || launching;
    for (const el of grid.querySelectorAll<HTMLElement>(".army-card")) {
      const pos = order.indexOf(el.dataset.id!);
      el.classList.toggle("sel", pos >= 0);
      const tick = el.querySelector<HTMLElement>(".tick");
      if (tick) tick.textContent = pos >= 0 ? String(pos + 1) : "";
    }
  };

  for (const z of party.eligible) {
    const card = armyCard(hud, z);
    card.onclick = () => {
      order = toggleSlot(order, z.id, cap);
      refresh();
    };
    grid.appendChild(card);
  }

  // Battle-consumable controls row (only shown when the player owns something
  // usable): a Concentration toggle and a Golden Dice stepper.
  const boostRow = document.createElement("div");
  boostRow.className = "raid-boosts";
  // THE TIER PICKER (dual invasions only). One button per rung: the cleared ones and the
  // next one are selectable, the rest are padlocked. It sits at the head of the row
  // because it is a difficulty choice rather than a consumable — it spends nothing, and
  // unlike the Brain Ticket beside it, it can be changed freely before every launch.
  //
  // Under the buttons, what the chosen rung ADDS (dualInvasion.TIER_LADDER) — every rung
  // brings one change, and a player who can see it coming can bring the answer.
  if (raid.tiers > 0) {
    const tierWrap = document.createElement("div");
    tierWrap.className = "raid-tiers";
    const label = document.createElement("span");
    label.className = "raid-tier-label";
    label.textContent = "Tier";
    tierWrap.appendChild(label);
    const tierBtns: HTMLButtonElement[] = [];
    const tierNoteEl = document.createElement("div");
    tierNoteEl.className = "raid-tier-note";
    const tierListEl = document.createElement("div");
    tierListEl.className = "raid-tier-listwrap";
    const drawTiers = () => {
      tierBtns.forEach((btn, i) => {
        const rung = i + 1;
        btn.classList.toggle("on", rung === tierChosen);
        btn.disabled = rung > raid.tierUnlocked;
        btn.title = rung > raid.tierUnlocked
          ? `Clear tier ${raid.tierUnlocked} to unlock this one. Tier ${rung}: ${tierNote(raid.id, rung)}.`
          : `Tier ${rung} of ${raid.tiers}: ${tierNote(raid.id, rung)}.`;
      });
      const note = tierNote(raid.id, tierChosen);
      tierNoteEl.textContent = note ? `Tier ${tierChosen} adds: ${note}` : "";
      // The whole ladder, with every rung in force at the chosen tier marked.
      tierListEl.replaceChildren(tierLadderList(raid.id, tierChosen));
    };
    for (let rung = 1; rung <= raid.tiers; rung++) {
      const btn = document.createElement("button");
      btn.className = "raid-tier-btn";
      btn.textContent = rung > raid.tierUnlocked ? "🔒" : String(rung);
      btn.onclick = () => { tierChosen = rung; drawTiers(); };
      tierBtns.push(btn);
      tierWrap.appendChild(btn);
    }
    tierWrap.append(tierNoteEl, tierListEl);
    drawTiers();
    boostRow.appendChild(tierWrap);
  }
  // Practice spends nothing and the tutorial raid has no use for it, so neither offers it.
  if (!raid.practice && !tutorialRaid) {
    boostRow.appendChild(concentrateButton(boosts.concentration,
      "Skip the focus minigame: zombies charge and advance on their own.",
      (on) => { useConcentration = on; }));
  }
  if (diceMax > 0) {
    const stepper = document.createElement("div");
    stepper.className = "raid-dice";
    const lbl = document.createElement("span");
    lbl.className = "rd-lbl";
    const dec = document.createElement("button");
    dec.className = "rd-step";
    dec.textContent = "−";
    const inc = document.createElement("button");
    inc.className = "rd-step";
    inc.textContent = "+";
    const drawDice = () => { lbl.innerHTML = `🎲 Golden Dice <b>${diceChosen}</b>/${diceMax}`; };
    dec.onclick = () => { diceChosen = Math.max(0, diceChosen - 1); drawDice(); };
    inc.onclick = () => { diceChosen = Math.min(diceMax, diceChosen + 1); drawDice(); };
    drawDice();
    stepper.append(lbl, dec, inc);
    boostRow.appendChild(stepper);
  }
  // Brain Ticket. Unlike the other two this is always offered, owned or not: it is the
  // only route to an elite invasion, and hiding it behind "buy one first" would leave
  // the whole feature undiscoverable from the screen it is used on. Buying happens
  // through the same confirm prompt as the raid ticket, so the 10,000 gold is never
  // spent on a stray tap.
  // …but only once the Brain Ticket is unlocked. Below its catalog level the server
  // refuses the buy outright ("locked"), so an ungated button here is a dead end: the
  // prompt opens, the player agrees to spend 10,000 gold, and nothing happens. The
  // elite ladder's bottom rung is well above what a fresh farm can field, which is why
  // the gate exists at all — see the catalog level in boosts.json.
  const ticketDef = hud.boosts.find((b) => b.key === BRAIN_TICKET_KEY);
  const ticketUnlocked = hud.state.level >= (ticketDef?.level ?? 0);
  let ticketsHeld = boosts.brainTickets;
  const eliteBtn = document.createElement("button");
  eliteBtn.className = "raid-boost-btn raid-elite-btn";
  const eliteNote = document.createElement("p");
  eliteNote.className = "raid-elite-note";
  const drawElite = () => {
    eliteBtn.innerHTML = ticketsHeld > 0
      ? `🎟 Brain Ticket <span class="rb-ct">x${ticketsHeld}</span>`
      : `🎟 Brain Ticket <span class="rb-ct">buy · ${(hud.boosts.find((b) => b.key === BRAIN_TICKET_KEY)?.cost ?? 0).toLocaleString()}g</span>`;
    eliteBtn.classList.toggle("on", useBrainTicket);
    eliteNote.textContent = useBrainTicket
      ? "ELITE invasion: 4x brain and rare-zombie odds — and enemies far above this " +
        `invasion's usual strength. Fitted for level ${raid.eliteRecommendedLevel}` +
        `${raid.eliteRecommendedLevel > 30 ? " and a mutated, veteran army" : ""}.`
      : "";
  };
  eliteBtn.title =
    "Spend a Brain Ticket: skips the wait and quadruples the brain and rare-zombie " +
    "odds, but the invasion turns ELITE and hits much harder.";
  eliteBtn.onclick = () => {
    if (useBrainTicket) { useBrainTicket = false; drawElite(); return; }
    if (ticketsHeld > 0) { useBrainTicket = true; drawElite(); return; }
    openBrainTicketPrompt(hud, () => {
      ticketsHeld++;
      useBrainTicket = true;
      drawElite();
    });
  };
  drawElite();
  // A held ticket still works below the gate (it may have been bought before a
  // rollback, or gifted): hide the button only when there is nothing to spend and
  // nothing that could be bought.
  //
  // …and never on an invasion that refuses one. A dual invasion's difficulty is its tier,
  // so the button would arm a flag the sim and the server both throw away — the player
  // would watch a 10,000-gold ticket buy nothing (RaidManager.beginRaid forces elite off,
  // and /raid/start answers `elite_unavailable`).
  if ((ticketUnlocked || ticketsHeld > 0) && acceptsBrainTicket(raid.id)) {
    boostRow.append(eliteBtn, eliteNote);
  }
  if (boostRow.childElementCount) wrap.insertBefore(boostRow, foot);

  // "Pick for me": KEEP whatever the player has already selected (in the order they
  // chose), then fill the remaining slots — first by their saved attack order from
  // last raid, then any other eligible zombies — up to the cap. So leading with a few
  // hand-picked zombies and then tapping this preserves those picks at the front and
  // reproduces the previous order behind them, instead of wiping the selection.
  const pick = document.createElement("button");
  pick.className = "raid-quick";
  pick.textContent = "Pick for me";
  pick.onclick = () => {
    order = fillSlots(
      order, party.orderedSelectedIds, party.eligible.map((z) => z.id), cap,
    );
    refresh();
  };

  start.onclick = async () => {
    // Gaps are a picking convenience only: the invasion is launched with a
    // continuous attack order.
    const attackOrder = compactOrder(order);
    if (attackOrder.length < min) return;
    // Always play the live battle scene — there is no instant/auto-resolve. Launch
    // may be async (an online server cooldown gate). Guard against a double-tap
    // while the gate is in flight. If it declines (cooldown, or a raid already
    // running), leave this screen up so the player can retry.
    if (!hud.onLaunchRaid || start.disabled) return;
    // ELITE is the one launch the player can't back out of once it starts: the
    // ticket is charged, the wave is scaled several rungs above the card, and the
    // casualties are permanent. Ask HERE — before onLaunchRaid opens a server
    // session — so the warning is a decision rather than an announcement. (It used
    // to be a post-launch Tim notice with an OK button: by the time it was read the
    // army was already on the field. See main.ts.)
    if (useBrainTicket && !await hud.confirmInGame(
      "Start an ELITE invasion?",
      `This spends a Brain Ticket. ${raid.name} will be fought at ELITE strength — ` +
      "far above its usual line — for 4x brain and rare-zombie odds. Zombies lost " +
      "are gone for good.",
      "Invade (Elite)"
    )) return;
    launching = true;
    refresh();
    const launched = await hud.onLaunchRaid(raid.id, attackOrder, launchOpts());
    if (launched) bg.remove();
    else { launching = false; refresh(); }
  };
  foot.append(pick, start);
  refresh();
}

// The end-of-raid results tally (matches the real "ZOMBIES WIN" panel): it
// slides in from the RIGHT while the survivors march off, listing the outcome
// top-to-bottom with a finish button. `onClose` runs when the button is pressed
// (the live scene uses it to tear itself down and return to the farm).
/** Friend-invasion lineup: pick EXACTLY eight zombies, in attack order, then launch.
 *  A trimmed cousin of openRaidArmy — no cooldown, no vouchers, no battle boosts
 *  (PvP always fights at full focus), and the min IS the cap. */
export function openPvpArmy(hud: Hud, friendName: string, onLaunch: (orderedIds: string[]) => void) {
  document.querySelector("#hud .army-bg")?.remove();
  const party = hud.getRaidParty ? hud.getRaidParty() : null;
  const bg = document.createElement("div");
  bg.className = "panelbg army-bg";
  const panel = document.createElement("div");
  panel.className = "panel";
  const x = document.createElement("button");
  x.className = "panelclose";
  const xi = document.createElement("img");
  xi.src = UI("button_close.png");
  x.appendChild(xi);
  x.onclick = () => bg.remove();
  panel.appendChild(x);
  bg.appendChild(panel);
  bindBackdropDismiss(bg, () => bg.remove());
  hud.el.appendChild(bg);

  const cap = PVP_ARMY_SIZE;
  if (!party || party.eligible.length < cap) {
    panel.insertAdjacentHTML("beforeend",
      `<h2>Invade ${friendName}'s farm</h2><p class="rd-intro">A friend invasion needs ` +
      `${cap} zombies on your farm. Grow a bigger army first.</p>`);
    return;
  }

  const wrap = document.createElement("div");
  wrap.className = "army-wrap";
  const head = document.createElement("div");
  head.className = "army-head";
  const grid = document.createElement("div");
  grid.className = "army-grid";
  const foot = document.createElement("div");
  foot.className = "army-foot";
  wrap.append(head, grid, foot);
  panel.appendChild(wrap);

  let order: OrderSlots = [];
  const start = document.createElement("button");
  start.className = "raid-go";

  const refresh = () => {
    const n = selectedCount(order);
    head.innerHTML =
      `<h2>Invade ${friendName}'s farm</h2>` +
      `<span class="army-count${n < cap ? " short" : ""}">${n}/${cap}</span>`;
    start.textContent = n < cap ? `Pick ${cap - n} more` : `Invade with ${cap}`;
    start.disabled = n < cap;
    for (const el of grid.querySelectorAll<HTMLElement>(".army-card")) {
      const pos = order.indexOf(el.dataset.id!);
      el.classList.toggle("sel", pos >= 0);
      const tick = el.querySelector<HTMLElement>(".tick");
      if (tick) tick.textContent = pos >= 0 ? String(pos + 1) : "";
    }
  };

  for (const z of party.eligible) {
    const card = armyCard(hud, z);
    card.onclick = () => {
      order = toggleSlot(order, z.id, cap);
      refresh();
    };
    grid.appendChild(card);
  }

  const pick = document.createElement("button");
  pick.className = "raid-quick";
  pick.textContent = "Pick for me";
  pick.onclick = () => {
    order = fillSlots(
      order, party.orderedSelectedIds, party.eligible.map((z) => z.id), cap,
    );
    refresh();
  };

  start.onclick = () => {
    const attackOrder = compactOrder(order);
    if (attackOrder.length !== cap) return;
    bg.remove();
    onLaunch(attackOrder);
  };

  const note = document.createElement("p");
  note.className = "rd-intro";
  note.textContent =
    "Friendly fight — nobody loses zombies, no cooldown. " +
    "Stronger defenders give more boosts.";
  foot.append(note, pick, start);
  refresh();
}
