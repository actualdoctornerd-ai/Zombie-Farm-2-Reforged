// Crop info card shown when inspecting a planted plot. Takes the Hud instance as its
// first argument.

import { msg as trMsg, t as tr, html as trHtml } from "../../i18n";
import type { Hud } from "../../hud";
import { openModal } from "../Modal";
import { openGrowAll } from "./growAll";
import { fmtTimer } from "../../formatTime";

// Info popup for the crop/zombie still growing in the plot at (col,row): its
// type, the time left until harvest, and an Insta-Grow button that ripens it on
// the spot. `getInfo` is re-read on a timer so the countdown ticks live and
// flips to "Ready to harvest!" the moment it ripens (whether by the boost or by
// waiting it out).
/** The growing-crop popup: what it is and how long until it's ripe.
 *
 *  `readOnly` (a friend's farm) drops the Insta-Grow row: the visitor can look,
 *  not ripen. Their own boost count would be the visitor's, and the tool must
 *  never be equipped on a farm that can't be edited. */
export function openCropInfo(hud: Hud, getInfo: () => { name: string; isZombie: boolean; ripe: boolean; remainingMs: number; noInstaGrow?: boolean } | null, opts: { readOnly?: boolean } = {}) {
  const first = getInfo();
  if (!first) return;
  let timer: number | undefined;
  // The live countdown timer is cleared via onClose so it stops on the close
  // button, a backdrop click, or a programmatic close() below.
  const { panel, close } = openModal({
    host: hud.el, panelClass: "crop-info", title: tr(first.name),
    onClose: () => { if (timer !== undefined) clearInterval(timer); },
  });

  const kind = document.createElement("p");
  kind.className = "crop-kind"; // text set by tick(): it follows ripeness
  const time = document.createElement("p");
  time.className = "crop-time";

  // Insta-Grow row: icon + "Insta-Grow (xN)" + Use button. Using it consumes one
  // stacked use (the rest stay available) and ripens this crop immediately. The
  // row hides once ripe (nothing left to speed up) and disables at 0 uses.
  const boost = opts.readOnly ? null : (hud.getSpeedGrowBoost?.() ?? null);
  const grow = document.createElement("div");
  grow.className = "crop-grow";
  let growCount: HTMLSpanElement | undefined;
  let growBtn: HTMLButtonElement | undefined;
  let growMany: HTMLButtonElement | undefined;
  // A crop Insta-Grow can't touch (the Green Flower Zombie) still shows the row, with
  // the icon crossed out and the button disabled, so the player sees WHY there is no
  // shortcut rather than wondering where it went.
  const blocked = !!first.noInstaGrow;
  if (boost && blocked) {
    const label = document.createElement("div");
    label.className = "crop-grow-label";
    label.innerHTML = trHtml`<span class="nm">${tr(boost.name)}</span><br><span class="no-insta-note">Can't speed this zombie up</span>`;
    const btn = document.createElement("button");
    btn.className = "zbtn deploy crop-grow-btn";
    btn.textContent = tr("Can't use");
    btn.disabled = true;
    btn.title = tr("Insta-Grow can't speed this up: it takes its full grow time");
    grow.classList.add("blocked");
    grow.append(hud.noInstaGrowMark("popup"), label, btn);
  } else if (boost) {
    const icon = document.createElement("img");
    icon.src = boost.icon;
    const label = document.createElement("div");
    label.className = "crop-grow-label";
    const nm = document.createElement("span");
    nm.className = "nm";
    nm.textContent = tr(boost.name);
    growCount = document.createElement("span");
    growCount.className = "ct";
    label.append(nm, growCount);
    growBtn = document.createElement("button");
    growBtn.className = "zbtn deploy crop-grow-btn";
    growBtn.textContent = tr("Equip");
    growBtn.onclick = () => {
      close();
      // None owned -> Market's Boosts tab to buy; otherwise equip the Insta-Grow
      // tool so the player can tap each crop they want to ripen.
      if (boost.count() <= 0) { hud.openMarket("Boosts"); return; }
      hud.setMode("instagrow");
    };
    grow.append(icon, label, growBtn);
    if (hud.growAll) {
      growMany = document.createElement("button");
      growMany.className = "zbtn crop-grow-btn";
      growMany.textContent = tr("Grow Many");
      growMany.title = tr("Pick which crops to grow and how many, all at once");
      growMany.onclick = () => { close(); openGrowAll(hud); };
      grow.append(growMany);
    }
  }

  const tick = () => {
    const cur = getInfo();
    if (!cur) { close(); return; } // crop harvested/removed elsewhere
    kind.textContent = cur.isZombie
      ? tr((cur.ripe ? "Ripe zombie" : "Growing zombie"))
      : tr((cur.ripe ? "Ripe crop" : "Growing crop"));
    if (cur.ripe) {
      time.textContent = tr("Ready to harvest!");
      time.classList.add("ripe");
    } else {
      time.textContent = trMsg`Ready in ${fmtTimer(cur.remainingMs)}`;
      time.classList.remove("ripe");
    }
    if (boost && growCount && growBtn) {
      const n = boost.count();
      growCount.textContent = trMsg`x${n}`;
      // Nothing to speed up once ripe; no uses left -> point to the Market.
      grow.style.display = cur.ripe ? "none" : "flex";
      // At 0 uses the button becomes a "Buy" shortcut to the Market's Boosts tab;
      // otherwise it equips the Insta-Grow tool.
      growBtn.disabled = false;
      if (growMany) growMany.style.display = n > 0 ? "" : "none";
      growBtn.textContent = n <= 0 ? tr("Buy") : tr("Equip");
      growBtn.title = n <= 0
        ? tr("Buy Insta-Grow in the Market's Boosts tab")
        : tr("Equip the Insta-Grow tool, then tap crops to ripen them");
    }
  };
  tick();
  timer = window.setInterval(tick, 500);

  panel.append(kind, time);
  if (boost) panel.append(grow);
  if (boost && blocked && first.ripe) grow.style.display = "none"; // nothing left to speed up
}
