// The Grow Many window: every crop type still growing, how many of each to finish now, and
// what that costs in Insta-Grow. Opens with the whole farm selected (or as much of it as the
// uses cover). Takes the Hud instance as its first argument.

import { t as tr, msg as trMsg } from "../../i18n";
import type { Hud } from "../../hud";
import { fmtTimer } from "../../formatTime";
import { clampAmount, growAllAmounts, usesOf } from "../../growAll";
import { markPrimary, openModal } from "../Modal";

/** `onGrown` runs after a successful grow, for a panel underneath that should step aside. */
export function openGrowAll(hud: Hud, onGrown?: () => void): void {
  const hooks = hud.growAll;
  const boost = hud.getSpeedGrowBoost?.();
  if (!hooks || !boost) return;
  const groups = hooks.groups();
  let owned = boost.count();
  let amounts = growAllAmounts(groups, owned);

  const { panel, close } = openModal({
    host: hud.el, panelClass: "grow-all", title: tr("Grow Many"), replaceSelector: ".grow-all-bg", bgClass: "shed-skin-bg grow-all-bg",
  });
  const button = (label: string, cls: string, onclick: () => void, title = "") => {
    const b = document.createElement("button");
    b.className = cls;
    b.textContent = tr(label);
    b.title = tr(title);
    b.onclick = onclick;
    return b;
  };

  if (!groups.length) {
    const none = document.createElement("p");
    none.textContent = tr("Nothing is growing right now.");
    panel.appendChild(none);
    return;
  }

  const total = document.createElement("p");
  total.className = "ga-total";
  const list = document.createElement("div");
  list.className = "ga-list";
  const paints: (() => void)[] = [];
  let typing: HTMLInputElement | null = null;
  const paint = () => {
    owned = boost.count();
    const uses = usesOf(amounts);
    total.textContent = trMsg`Uses ${uses.toLocaleString()} of your ${owned.toLocaleString()} ${tr(boost.name)}`;
    go.textContent = uses ? trMsg`Grow ${uses.toLocaleString()}` : tr("Grow");
    go.disabled = !uses;
    for (const p of paints) p();
  };
  const set = (key: string, want: number) => {
    amounts.set(key, clampAmount(groups, amounts, key, want, boost.count()));
    paint();
  };

  const cards = new Map([...hud.plantCards, ...hud.zombieCards].map((card) => [card.cfg.key, card]));
  for (const group of groups) {
    const row = document.createElement("div");
    row.className = "ga-row";
    const pick = document.createElement("input");
    pick.type = "checkbox";
    pick.setAttribute("aria-label", trMsg`Grow ${tr(group.name)}`);
    pick.onchange = () => set(group.key, pick.checked ? group.plots.length : 0);
    const art = document.createElement("img");
    const portrait = cards.get(group.key)?.portrait;
    if (portrait) art.src = portrait;
    else art.style.visibility = "hidden";
    art.alt = "";
    art.classList.toggle("zombie", group.isZombie); // drawn small in a wide empty frame
    const label = document.createElement("div");
    label.className = "ga-label";
    const name = document.createElement("div");
    name.className = "nm";
    name.textContent = tr(group.name);
    const wait = document.createElement("div");
    wait.className = "ds";
    wait.textContent = trMsg`${group.plots.length} growing · up to ${fmtTimer(group.plots[0].remainingMs)} left`;
    label.append(name, wait);
    const amount = document.createElement("input");
    amount.type = "number";
    amount.inputMode = "numeric";
    amount.min = "0";
    amount.max = String(group.plots.length);
    amount.setAttribute("aria-label", trMsg`How many ${tr(group.name)} to grow`);
    // Counted as it is typed, so Grow can never spend the number that was there before. The
    // box itself is only rewritten (clamped) once the player is done with it.
    amount.oninput = () => { typing = amount; set(group.key, Number(amount.value)); typing = null; };
    amount.onchange = () => set(group.key, Number(amount.value));
    // Enter finishes the number. Left to bubble, it would press the window's Grow button.
    amount.onkeydown = (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      event.stopPropagation();
      amount.blur();
    };
    const now = () => amounts.get(group.key) ?? 0;
    const less = button("−", "zbtn", () => set(group.key, now() - 1), "One fewer");
    const more = button("+", "zbtn", () => set(group.key, now() + 1), "One more");
    paints.push(() => {
      const n = now();
      pick.checked = n > 0;
      pick.indeterminate = n > 0 && n < group.plots.length;
      if (typing !== amount) amount.value = String(n);
      less.disabled = n <= 0;
      more.disabled = clampAmount(groups, amounts, group.key, n + 1, owned) <= n;
      row.classList.toggle("off", n === 0);
    });
    row.append(pick, art, label, less, amount, more);
    list.appendChild(row);
  }

  const hint = document.createElement("p");
  hint.className = "ga-hint";
  hint.textContent = tr("One Insta-Grow per plot. The longest waits are grown first.");
  const go = markPrimary(button("Grow", "zbtn deploy", () => {
    if (!hooks.grow(amounts)) { paint(); return; }
    close();
    onGrown?.();
  }));
  const buttons = document.createElement("div");
  buttons.className = "zbtns";
  buttons.append(
    button("Select All", "zbtn", () => { amounts = growAllAmounts(groups, boost.count()); paint(); }),
    button("Clear", "zbtn", () => { amounts = new Map(); paint(); }),
    button("Buy More", "zbtn store", () => { close(); onGrown?.(); hud.openMarket("Boosts"); }),
    go,
  );
  panel.append(hint, list, total, buttons);
  paint();
}
