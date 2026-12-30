// Shared in-game prompts: boost quantity picker, generic in-game confirm, the Halloween
// night offer and the writer-lock (another device is playing) screen. Takes the Hud
// instance as its first argument.

import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { BoostDef } from "../../assets";
import { markPrimary, openModal } from "../Modal";
import { BOOST_BUY_LIMIT, holdToRepeat } from "../hudHelpers";

/** Boost-purchase confirmation with a quantity stepper. Resolves the number of
 *  packs the player asked for (0 = cancelled); the caller performs the buy, which
 *  re-checks funds pack by pack. Gold and brains keep moving underneath an open
 *  dialog (zombies harvest, the farmer spends), so the affordability cap is
 *  re-read from live state on a short interval rather than captured once — and
 *  even the resolved quantity is only a request, not a reservation. */
export function confirmBoostQuantity(hud: Hud, b: BoostDef): Promise<number> {
  if (b.cost <= 0) return Promise.resolve(1);
  return new Promise((resolve) => {
    let settled = false;
    let qty = 1;
    let ticker: ReturnType<typeof setInterval> | undefined;
    const finish = (value: number) => {
      if (settled) return;
      settled = true;
      if (ticker !== undefined) clearInterval(ticker);
      resolve(value);
    };
    const { panel, close } = openModal({
      host: hud.el, bgClass: "game-confirm-bg", panelClass: "confirm-panel",
      title: trMsg`Buy ${tr(b.name)}?`, replaceSelector: ".game-confirm-bg", onClose: () => finish(0),
    });
    const coin = b.brainsNeeded ? "brains" : "gold";
    const copy = document.createElement("p");
    copy.className = "confirm-msg";
    copy.textContent = b.perPurchase > 1
      ? trMsg`Each purchase gives ${b.perPurchase} uses and costs ${b.cost.toLocaleString()} ${tr(coin)}.`
      : trMsg`Each one costs ${b.cost.toLocaleString()} ${tr(coin)}.`;
    const row = document.createElement("div");
    row.className = "confirm-qty-row";
    const minus = document.createElement("button");
    minus.className = "zbtn";
    minus.textContent = "−";
    minus.setAttribute("aria-label", tr("Buy fewer (hold for tens)"));
    const count = document.createElement("span");
    count.className = "confirm-qty";
    const plus = document.createElement("button");
    plus.className = "zbtn";
    plus.textContent = "+";
    plus.setAttribute("aria-label", tr("Buy more (hold for tens)"));
    row.append(minus, count, plus);
    const total = document.createElement("p");
    total.className = "confirm-msg confirm-qty-total";
    const buttons = document.createElement("div");
    buttons.className = "zbtns";
    const cancel = document.createElement("button");
    cancel.className = "zbtn locate";
    cancel.textContent = tr("Cancel");
    cancel.onclick = () => close();
    const accept = document.createElement("button");
    accept.className = "zbtn sell";
    markPrimary(accept); // Enter confirms
    accept.onclick = () => { finish(qty); close(); };
    buttons.append(cancel, accept);
    panel.append(copy, row, total, buttons);
    const funds = () => (b.brainsNeeded ? hud.state.brains : hud.state.gold);
    // Capped well below the Worker's 120-commands-per-minute budget: online each
    // pack is its own atomic `buy` command (see main.ts onBuyBoost).
    const maxQty = () => Math.max(1, Math.min(BOOST_BUY_LIMIT, Math.floor(funds() / b.cost)));
    const refresh = () => {
      qty = Math.min(qty, maxQty());
      count.textContent = tr(String(qty));
      minus.disabled = qty <= 1;
      plus.disabled = qty >= maxQty();
      total.textContent =
        trMsg`Total: ${(qty * b.cost).toLocaleString()} ${tr(coin)} — you have ${funds().toLocaleString()}.`;
      accept.disabled = funds() < qty * b.cost;
      accept.textContent = qty > 1 ? trMsg`Buy ${qty}` : tr("Buy");
    };
    // A tap steps by one; holding steps by ten, snapping to the tens (1 → 10 → 20,
    // and 37 → 30 → 20) so a held run lands on round numbers.
    const step = (direction: 1 | -1, tens: boolean) => {
      const next = !tens ? qty + direction
        : direction > 0 ? Math.floor(qty / 10) * 10 + 10 : Math.ceil(qty / 10) * 10 - 10;
      qty = Math.max(1, Math.min(maxQty(), next));
      refresh();
    };
    holdToRepeat(minus, () => step(-1, false), () => step(-1, true));
    holdToRepeat(plus, () => step(1, false), () => step(1, true));
    ticker = setInterval(refresh, 400);
    refresh();
  });
}

/** Game-styled confirmation. Native browser confirm/prompt dialogs are never used. */
export function confirmInGame(hud: Hud, title: string, message: string, confirmLabel = "Confirm"): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    // Close button and backdrop resolve false; the singleton dedupe drops any
    // stale confirm still on screen before opening this one.
    const { panel, close } = openModal({
      host: hud.el, bgClass: "game-confirm-bg", panelClass: "confirm-panel",
      title, replaceSelector: ".game-confirm-bg", onClose: () => finish(false),
    });
    const copy = document.createElement("p");
    copy.className = "confirm-msg";
    copy.textContent = tr(message);
    const buttons = document.createElement("div");
    buttons.className = "zbtns";
    const cancel = document.createElement("button");
    cancel.className = "zbtn locate";
    cancel.textContent = tr("Cancel");
    cancel.onclick = () => close();
    const accept = document.createElement("button");
    accept.className = "zbtn sell";
    accept.textContent = tr(confirmLabel);
    markPrimary(accept); // Enter confirms
    accept.onclick = () => { finish(true); close(); };
    buttons.append(cancel, accept);
    panel.append(copy, buttons);
  });
}

/** "The night is still young": offer to carry a won Halloween invasion on into `night`
 *  (src/raid/halloweenNights.ts). Resolves true to fight on, false to head home; closing
 *  the prompt any other way heads home, which is always the safe answer. */
export function offerNight(hud: Hud, title: string, message: string, nightLabel: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const { panel, close } = openModal({
      host: hud.el, bgClass: "game-confirm-bg", panelClass: "confirm-panel night-offer",
      title, replaceSelector: ".game-confirm-bg", onClose: () => finish(false),
    });
    const copy = document.createElement("p");
    copy.className = "confirm-msg";
    copy.textContent = tr(message);
    const buttons = document.createElement("div");
    buttons.className = "zbtns";
    const home = document.createElement("button");
    home.className = "zbtn locate";
    home.textContent = tr("Head home");
    home.onclick = () => close();
    const onward = document.createElement("button");
    onward.className = "zbtn sell";
    onward.textContent = trMsg`Fight on: ${tr(nightLabel)}`;
    markPrimary(onward);
    onward.onclick = () => { finish(true); close(); };
    buttons.append(home, onward);
    panel.append(copy, buttons);
  });
}

export function showWriterLock(hud: Hud, onTakeover: () => Promise<boolean>): void {
  hud.writerTakeover = onTakeover;
  hud.writerLock?.remove();
  hud.writerBanner?.remove();
  // A takeover gate, not a dismissible dialog: no close button, no backdrop close.
  const { bg, panel } = openModal({
    host: hud.el, bgClass: "writer-lock-bg", panelClass: "writer-lock-panel",
    title: tr("Farm active elsewhere"), closeButton: false, backdropClose: false,
  });
  const copy = document.createElement("p");
  copy.textContent = tr("This farm is controlled by another browser or device. You can view it here, or take over and make this the active game.");
  const buttons = document.createElement("div");
  buttons.className = "zbtns";
  const view = document.createElement("button");
  view.className = "zbtn locate";
  view.textContent = tr("View only");
  view.onclick = () => {
    bg.remove();
    hud.writerLock = null;
    const banner = document.createElement("button");
    banner.className = "writer-lock-banner";
    banner.textContent = tr("Read-only — tap to take control");
    banner.onclick = () => hud.writerTakeover && hud.showWriterLock(hud.writerTakeover);
    hud.el.appendChild(banner);
    hud.writerBanner = banner;
  };
  const take = document.createElement("button");
  take.className = "zbtn sell";
  take.textContent = tr("Take over here");
  take.onclick = async () => {
    take.disabled = true;
    take.textContent = tr("Taking over…");
    const ok = await onTakeover();
    if (!ok) {
      take.disabled = false;
      take.textContent = tr("Try again");
    }
  };
  buttons.append(view, take);
  panel.append(copy, buttons);
  hud.writerLock = bg;
}
