// Mausoleum (stored zombies) and the picker that chooses a zombie to store.
// Takes the Hud instance as its first argument.

import { html as trHtml, msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { openModal } from "../Modal";
import { keepScroll, remember } from "../viewState";
import { buildRosterViewBar, buildRosterCard, recallRosterView, rosterInfo, viewRoster } from "./zombies";
import { encodeRosterView, isNarrowing } from "../../zombie/rosterView";
import { openTeamsPanel } from "./teams";

// The Mausoleum (tap the building): a fixed set of storage slots. Filled slots
// hold stored zombies (tap to inspect / deploy back); empty slots are tapped to
// move a zombie in off the farm. On-farm zombies do NOT appear here.
export function openMausoleum(hud: Hud) {
  const MAUSOLEUM_VIEW_KEY = "mausoleum.view";
  const { panel } = openModal({ host: hud.el, bgClass: "zr-bg", replaceSelector: ".zr-bg" });

  const wrap = document.createElement("div");
  wrap.className = "zroster";
  const head = document.createElement("div");
  head.className = "zr-head";
  const grid = document.createElement("div");
  grid.className = "zr-grid zr-grid-detail";
  const foot = document.createElement("div");
  foot.className = "zbtns";
  wrap.append(head, grid, foot);
  panel.append(wrap);

  const render = () => {
    const roster = hud.getRoster ? hud.getRoster() : [];
    const stored = roster.filter((r) => r.stored);
    const cap = hud.getMausoleumCap?.() ?? 0;
    head.innerHTML = "";
    const title = document.createElement("h2");
    title.textContent = tr("Mausoleum");
    const cnt = document.createElement("span");
    cnt.className = "zr-total";
    cnt.textContent = trMsg`${stored.length} / ${cap} stored`;
    head.append(title, cnt);
    const view = recallRosterView(MAUSOLEUM_VIEW_KEY, stored);
    const filtered = isNarrowing(view);
    const shown = viewRoster(hud, stored, view);
    if (filtered) {
      const sub = document.createElement("span");
      sub.className = "zr-sub";
      sub.textContent = trMsg` · ${shown.length} shown`;
      cnt.appendChild(sub);
    }
    if (stored.length > 1) {
      head.appendChild(buildRosterViewBar(stored, view, (next) => {
        remember(MAUSOLEUM_VIEW_KEY, encodeRosterView(next));
        remember("mausoleum.grid", 0);
        render();
      }));
    }

    grid.innerHTML = "";
    // Reward grants are never discarded. If a full Mausoleum receives an Epic
    // reward, expose the protected overflow slot instead of hiding the zombie.
    // A filtered view lists only the matches: empty slots are about room, not
    // about any class or species, so they return with the full view.
    const slots = filtered ? shown.length : Math.max(cap, stored.length);
    for (let i = 0; i < slots; i++) {
      const z = shown[i];
      if (z) {
        grid.appendChild(buildRosterCard(hud, z, () => hud.openZombieInfo(rosterInfo(hud, z), render),
          { details: true }));
      } else {
        const slot = document.createElement("div");
        slot.className = "zr-card zr-slot-empty";
        slot.innerHTML =
          trHtml`<div class="zr-por zr-por-empty"><span class="zr-plus">+</span></div><div class="zr-name">Empty</div>`;
        slot.title = tr("Store a zombie from the farm");
        slot.onclick = () => pickZombieToStore(hud, render);
        grid.appendChild(slot);
      }
    }

    // Saved line-ups live with the building that holds the zombies they swap in
    // and out. Offered even with no teams yet — this is the only door to them.
    foot.innerHTML = "";
    const teams = document.createElement("button");
    teams.className = "zbtn store";
    const savedTeams = hud.getTeams?.().length ?? 0;
    teams.textContent = savedTeams ? trMsg`Teams (${savedTeams})` : tr("Teams");
    teams.title = tr("Save and swap farm line-ups");
    teams.onclick = () => openTeamsPanel(hud, render);
    foot.appendChild(teams);

    // Upgrade the building in place: each tier adds five slots for brains.
    const next = hud.getMausoleumUpgrade?.() ?? null;
    if (next) {
      const button = document.createElement("button");
      button.className = "zbtn deploy";
      button.textContent = trMsg`Upgrade to ${next.slots} slots — ${next.cost}${next.brains ? tr("b") : tr("g")}`;
      button.onclick = async () => {
        button.disabled = true;
        if (await hud.confirmPurchase(next.name, next.cost, next.brains)) {
          await hud.onMausoleumUpgrade?.();
        }
        render();
      };
      foot.appendChild(button);
    }
    // Deploying or inspecting a zombie rebuilds every slot; an upgraded crypt is
    // dozens of tiles long, so hold the player's place in it.
    keepScroll(grid, "mausoleum.grid");
  };
  render();
}

// Empty-slot picker: choose an on-farm zombie to move into the Mausoleum.
export function pickZombieToStore(hud: Hud, afterStore: () => void) {
  const roster = hud.getRoster ? hud.getRoster() : [];
  const onFarm = roster.filter((r) => !r.stored);
  const { panel, close } = openModal({ host: hud.el, bgClass: "zpick-bg", replaceSelector: ".zpick-bg" });

  const wrap = document.createElement("div");
  wrap.className = "zroster";
  const head = document.createElement("div");
  head.className = "zr-head";
  head.innerHTML = trHtml`<h2>Store a Zombie</h2><span class="zr-total">Tap one to store</span>`;
  const grid = document.createElement("div");
  grid.className = "zr-grid";
  wrap.append(head, grid);
  panel.append(wrap);

  if (!onFarm.length) {
    const e = document.createElement("div");
    e.className = "zr-empty";
    e.textContent = tr("No zombies on the farm to store.");
    grid.appendChild(e);
    return;
  }
  for (const z of onFarm) {
    grid.appendChild(
      buildRosterCard(hud, z, async () => {
        await hud.onZombieStore?.(z.id);
        close();
        afterStore();
      })
    );
  }
}
