// Endless Mode screens: hub, run detail, army picker, deploy order, tally and boss
// choice. Takes the Hud instance as its first argument.

import { t as tr, html as trHtml, msg as trMsg } from "../../i18n";
import type { Hud } from "../../hud";
import { favoriteStar } from "../favoriteStar";
import { armyLayout, concentrateButton, dropRowsIn, markArmyCards, resultLootHtml } from "../hudHelpers";
import { zombiePortrait } from "../../assets";
import { visibleMutations } from "../../zombie/mutationVisibility";
import type { LootDrop } from "../../raid/RaidManager";
import type { EndlessBossLoot } from "../../raid/endlessLoot";
import { ENDLESS_UNLOCK_LEVEL, endlessMaxStartTier } from "../../raid/endless";
import { accountEndlessBestTier } from "../../raid/endlessPerks";
import { openEndlessBossScreen, type EndlessBossChoices } from "./endlessBossScreen";
import type { EndlessBossView } from "../../net/api";
import { compactOrder, fillSlots, selectedCount, toggleSlot, type OrderSlots } from "../../raid/attackOrderSlots";
import { openEndlessLeaderboardPanel } from "./endlessLeaderboard";
import { openModal } from "../Modal";
import { onFirstVisible } from "../onFirstVisible";

export function openEndlessHub(hud: Hud, active: { sessionId: string; mode: "endless" | "nightmare"; wave: number; stage: "battle" | "boss-choice"; loot?: EndlessBossLoot[]; stopLabel?: string } | null, onStart: (mode: "endless" | "nightmare", orderedIds: string[], startTier: number, concentration: boolean) => void, onResume: () => void, onEnd: () => void) {
  hud.endlessHub = { active, onStart, onResume, onEnd };
  if (!hud.showEndlessDetail || !document.querySelector("#hud .raid-bg")) hud.openRaids();
  hud.showEndlessDetail?.();
}

/** The Invade screen's detail pane for Endless: the same hero, intro, reward rows and
 *  foot every invasion has. `close` shuts the Invade screen. */
export function renderEndlessDetail(hud: Hud, detail: HTMLElement, close: () => void) {
  detail.innerHTML = "";
  const hub = hud.endlessHub;
  const best = accountEndlessBestTier();
  const hero = document.createElement("div");
  hero.className = "rd-hero";
  const por = document.createElement("div");
  por.className = "rd-portrait";
  if (hud.endlessPortrait) por.style.backgroundImage = `url(${hud.endlessPortrait})`;
  const info = document.createElement("div");
  info.innerHTML =
    trHtml`<div class="rd-title">Endless Mode</div>` +
    trHtml`<div class="rd-boss">Dr. Groundhog every third floor</div>` +
    trHtml`<div class="rd-meta">Recommended level ${ENDLESS_UNLOCK_LEVEL.endless}+ · ` +
    `${best ? trMsg`Deepest tier cleared: T${best}` : tr("No tier cleared yet")}</div>`;
  hero.append(por, info);

  const intro = document.createElement("p");
  intro.className = "rd-intro";
  intro.textContent =
    tr("Invasion after invasion, harder each floor. Three floors make a tier, and the third is an Epic Boss. After each boss pick a boon, a curse and where to go next. Zombies lost on a run can be revived with brains when it ends, as on any invasion. Go Home between fights to pick the run up later, or End Run to bank it.");

  const rewards = document.createElement("div");
  rewards.className = "rd-drops";
  const dropRow = dropRowsIn(rewards);
  const firsts = dropRow("First clears");
  for (const [tier, prize] of [
    [1, "2 Brain Tickets"], [2, "1 brain"], [3, "Zwamp Thing"], [4, "3 brains"], [5, "+8 Mausoleum slots"],
    [6, "+16 shed slots"], [7, "80×80 farm for sale"], [8, "Legend veterancy"], [9, "+16 shed slots a tier"],
  ] as const) {
    const chip = document.createElement("span");
    chip.className = "rd-chip";
    chip.textContent = `${best >= tier ? "✓ " : ""}T${tier}${tier === 9 ? "+" : ""} ${tr(prize)}`;
    firsts.appendChild(chip);
  }
  dropRow("Every win").textContent = tr("Loot on every floor and a bigger roll at each boss, plus gold for every floor cleared when the run ends");
  dropRow("Rare zombies").textContent = tr("Each location can drop its own invasion's rare zombies");
  dropRow("This week").textContent = tr("Routes, boons and curses are the same for everyone until Monday");
  if (hud.endlessLocal) dropRow("Leaderboard").textContent = tr("Local farm runs are not ranked. Play on an Online Farm to climb the boards");

  const foot = document.createElement("div");
  foot.className = "rd-foot";
  const army = document.createElement("div");
  army.className = "rd-army";
  const acts = document.createElement("div");
  acts.className = "rd-acts";
  const board = document.createElement("button");
  board.className = "raid-quick";
  board.textContent = tr("Leaderboard");
  board.onclick = () => openEndlessLeaderboardPanel(hud);
  if (!hud.endlessLocal) acts.appendChild(board);
  const run = hub?.active ?? null;
  if (!hub) {
    army.textContent = tr("Checking for a run in progress…");
  } else if (run) {
    army.textContent = run.stage === "battle"
      ? trMsg`Run in progress · Floor ${run.wave}${run.stopLabel ? ` · ${run.stopLabel}` : ""}`
      : trMsg`Run in progress · Floor ${run.wave} boss beaten`;
    const end = document.createElement("button");
    end.className = "raid-quick";
    end.textContent = tr("End Run");
    end.onclick = async () => {
      if (!await hud.confirmInGame(tr("End this Endless run?"), tr("This ends the run for good: you keep your loot and the gold for every floor cleared, and the next run starts over and costs its entry again."), tr("End Run"))) return;
      close();
      hub.onEnd();
    };
    const resume = document.createElement("button");
    resume.className = "raid-go";
    resume.textContent = run.stage === "battle" ? tr("Resume") : tr("Choose Rewards");
    resume.onclick = () => { close(); hub.onResume(); };
    acts.append(end, resume);
  } else {
    const level = hud.state.level ?? 1;
    army.className = "rd-army" + (level < ENDLESS_UNLOCK_LEVEL.endless ? " short" : "");
    army.textContent = level < ENDLESS_UNLOCK_LEVEL.endless
      ? trMsg`Unlocks at level ${ENDLESS_UNLOCK_LEVEL.endless}`
      : hud.endlessFreeRun ? tr("Your first run today is free") : tr("1 brain per run · free again tomorrow");
    const go = document.createElement("button");
    go.className = "raid-go";
    go.textContent = tr("Invade");
    go.disabled = level < ENDLESS_UNLOCK_LEVEL.endless;
    go.onclick = () => { close(); openEndlessArmy(hud, hub.onStart); };
    acts.appendChild(go);
  }
  foot.append(army, acts);
  detail.append(hero, intro, rewards, foot);
}

/** One zombie card for the army screens: portrait (with its mutations once visible), name,
 *  species, the P/S/L bars, and the order badge `refresh` fills in. */
export function armyCard(hud: Hud, z: { id: string; key: string; name: string; typeName: string; portrait?: string; mutation: number;
    color?: [number, number, number]; dispPower?: number; dispSpeed?: number; dispLife?: number; loaned?: boolean }): HTMLElement {
  const card = document.createElement("div");
  card.className = "army-card";
  card.dataset.id = z.id;
  const por = document.createElement("div");
  por.className = "army-por";
  if (z.portrait) por.style.backgroundImage = `url(${z.portrait})`;
  if (hud.zombieMutationPortraitOf) {
    onFirstVisible(por, () => {
      void hud.zombieMutationPortraitOf?.(
        z.key, visibleMutations(z.id, z.mutation), z.color, () => por.isConnected,
      )
        .then((image) => { if (por.isConnected) por.style.backgroundImage = `url(${image})`; })
        .catch(() => { /* retain the static species portrait */ });
    });
  }
  const nm = document.createElement("div");
  nm.className = "army-nm";
  nm.textContent = z.name;
  const ty = document.createElement("div");
  ty.className = "army-ty";
  ty.textContent = tr(z.typeName);
  const st = document.createElement("div");
  st.className = "army-st";
  // Normalized 0–100 bars with all bonuses folded in: P(ower)/S(peed)/L(ife),
  // matching the detail card's tiles (see statDisplay.displayTotals).
  st.textContent = z.dispPower === undefined ? "" : `P${z.dispPower} S${z.dispSpeed} L${z.dispLife}`;
  const tick = document.createElement("span");
  tick.className = "tick"; // order number, filled in by the screen's refresh()
  card.append(tick, por, nm, ty, st);
  if (!z.loaned) card.append(favoriteStar(hud, z)); // only the player's own can be starred
  return card;
}

/** The army screen for a new Endless run: the invasion army screen, with the starting-tier
 *  buttons where a dual invasion has its tier buttons. */
export function openEndlessArmy(hud: Hud, onStart: (mode: "endless" | "nightmare", orderedIds: string[], startTier: number, concentration: boolean) => void) {
  const party = hud.getRaidParty ? hud.getRaidParty() : null;
  const { panel, close } = openModal({ host: hud.el, bgClass: "army-bg", replaceSelector: ".army-bg" });
  if (!party || !party.eligible.length) {
    panel.insertAdjacentHTML("beforeend",
      `<h2>Send your army — Endless Mode</h2><p class="rd-intro">You have no zombies to send. Grow some from zombie crops first.</p>`);
    return;
  }
  const { wrap, head, grid, foot } = armyLayout(panel);

  const cap = party.cap;
  const min = 1;
  let order: OrderSlots = [];
  const start = document.createElement("button");
  start.className = "raid-go";
  const refresh = () => {
    const n = selectedCount(order);
    head.innerHTML =
      trHtml`<h2>Send your army — Endless Mode</h2>` +
      `<span class="army-count${n < min ? " short" : ""}">${n}/${cap}</span>`;
    start.textContent = n < min ? tr("Pick your army") : trMsg`Invade with ${n} · ${hud.endlessFreeRun ? tr("free today") : tr("1 brain")}`;
    start.disabled = n < min;
    markArmyCards(grid, order);
  };
  for (const z of party.eligible) {
    const card = armyCard(hud, z);
    card.onclick = () => { order = toggleSlot(order, z.id, cap); refresh(); };
    grid.appendChild(card);
  }

  // Starting tier: a dual invasion's tier buttons. A later start drafts the skipped tiers'
  // boons and curses first and pays their loot at the run's first boss.
  const maxStart = endlessMaxStartTier("endless", hud.state.level ?? 1);
  let tierChosen = 1;
  const boostRow = document.createElement("div");
  boostRow.className = "raid-boosts";
  const tierWrap = document.createElement("div");
  tierWrap.className = "raid-tiers";
  const label = document.createElement("span");
  label.className = "raid-tier-label";
  label.textContent = tr("Start at tier");
  tierWrap.appendChild(label);
  const note = document.createElement("div");
  note.className = "raid-tier-note";
  const buttons: HTMLButtonElement[] = [];
  const drawTiers = () => {
    buttons.forEach((btn, i) => btn.classList.toggle("on", i + 1 === tierChosen));
    note.textContent = tierChosen === 1
      ? tr("Start from the first floor.")
      : trMsg`Skip to tier ${tierChosen}: draft ${tierChosen - 1} boon${tierChosen > 2 ? "s" : ""} and curse${tierChosen > 2 ? "s" : ""} first. The skipped tiers pay out when you beat your first boss.`;
  };
  for (let tier = 1; tier <= 4; tier++) {
    const btn = document.createElement("button");
    btn.className = "raid-tier-btn";
    btn.textContent = tier > maxStart ? "🔒" : String(tier);
    btn.disabled = tier > maxStart;
    btn.title = tier > maxStart ? trMsg`Starting at tier ${tier} unlocks at level ${ENDLESS_UNLOCK_LEVEL.endless + (tier - 1) * 5}.` : trMsg`Start at tier ${tier}`;
    btn.onclick = () => { tierChosen = tier; drawTiers(); };
    buttons.push(btn);
    tierWrap.appendChild(btn);
  }
  tierWrap.appendChild(note);
  drawTiers();
  boostRow.appendChild(tierWrap);
  // Concentration: one spent at the start covers every floor of the run (owner, 2026-11-11).
  let useConcentration = false;
  boostRow.appendChild(concentrateButton(hud.getEpicBossConcentration?.() ?? 0,
    "Spend one Concentration: every floor of this run is fought without the focus minigame.",
    (on) => { useConcentration = on; }));
  wrap.insertBefore(boostRow, foot);

  const pick = document.createElement("button");
  pick.className = "raid-quick";
  pick.textContent = tr("Pick for me");
  pick.onclick = () => {
    order = fillSlots(order, party.orderedSelectedIds, party.eligible.map((z) => z.id), cap);
    refresh();
  };
  start.onclick = () => {
    const attackOrder = compactOrder(order);
    if (attackOrder.length < min) return;
    close();
    onStart("endless", attackOrder, tierChosen, useConcentration);
  };
  foot.append(pick, start);
  refresh();
}

/** Reorder a run's army: the invasion army screen over just the zombies on the run. Tap them
 *  in the order they should attack; Done once every one has a place. */
export function openEndlessOrder(hud: Hud, units: readonly { id: string; name: string; key?: string }[], current: readonly string[], onDone: (order: string[]) => void) {
  const party = hud.getRaidParty ? hud.getRaidParty() : null;
  const owned = new Map((party?.eligible ?? []).map((z) => [z.id, z]));
  const { panel, close } = openModal({ host: hud.el, bgClass: "army-bg", replaceSelector: ".army-bg" });
  const { head, grid, foot } = armyLayout(panel);
  const all = units.map((u) => u.id);
  const cap = all.length;
  let order: OrderSlots = [...current];
  const done = document.createElement("button");
  done.className = "raid-go";
  const refresh = () => {
    const n = selectedCount(order);
    head.innerHTML = trHtml`<h2>Army order</h2><span class="army-count${n < cap ? " short" : ""}">${n}/${cap}</span>`;
    done.textContent = n < cap ? trMsg`Place ${cap - n} more` : tr("Done");
    done.disabled = n < cap;
    markArmyCards(grid, order);
  };
  for (const unit of units) {
    const z = owned.get(unit.id);
    const card = armyCard(hud, z ?? {
      // The week's loaned Special is not on the roster.
      id: unit.id, key: unit.key ?? "", name: unit.name, typeName: "Loaned for this run",
      portrait: unit.key ? zombiePortrait(unit.key) : undefined, mutation: 0, loaned: true,
    });
    card.onclick = () => { order = toggleSlot(order, unit.id, cap); refresh(); };
    grid.appendChild(card);
  }
  const pick = document.createElement("button");
  pick.className = "raid-quick";
  pick.textContent = tr("Keep the rest in order");
  pick.onclick = () => { order = fillSlots(order, [...current], all, cap); refresh(); };
  done.onclick = () => {
    const next = compactOrder(order);
    if (next.length !== cap) return;
    close();
    onDone(next);
  };
  const tip = document.createElement("p");
  tip.className = "rd-intro";
  tip.textContent = tr("Tap a zombie to take it out of line, then tap again to give it the next free place.");
  foot.append(tip, pick, done);
  refresh();
}

/** The invasion result tally (the panel that slides in from the right), for Endless: the
 *  floors between fights, the boss screen and the end of a run. `body` goes under the
 *  rows and loot; the first action is the big button, the rest sit beside it. */
export function openEndlessTally(hud: Hud, opts: {
    title: string; win: boolean; rows: readonly (readonly [string, string])[]; loot: readonly LootDrop[];
    lootLabel?: string; body?: HTMLElement;
    actions: readonly { label: string; onClick: () => void | boolean | Promise<void | boolean>; ref?: (button: HTMLButtonElement) => void }[];
  }): () => void {
  document.querySelector("#hud .raid-res-bg.endless-tally")?.remove();
  const bg = document.createElement("div");
  bg.className = "raid-res-bg endless-tally";
  const panel = document.createElement("div");
  panel.className = "raid-res-panel";
  const close = () => bg.remove();
  const title = document.createElement("div");
  title.className = `rr-title ${opts.win ? "win" : "lose"}`;
  title.textContent = tr(opts.title);
  const body = document.createElement("div");
  body.className = "rr-body";
  body.innerHTML = opts.rows
    .map(([label, value]) => `<div class="rr-row"><span class="rr-l">${label}</span><span class="rr-v">${value}</span></div>`)
    .join("") + (opts.loot.length || opts.lootLabel ? resultLootHtml(opts.loot, opts.lootLabel ?? "Loot") : "");
  if (opts.body) body.appendChild(opts.body);
  panel.append(title, body);
  const [main, ...rest] = opts.actions;
  if (rest.length) {
    const row = document.createElement("div");
    row.className = "rr-actions";
    for (const action of rest) {
      const b = document.createElement("button");
      b.className = "raid-quick";
      b.textContent = tr(action.label);
      b.onclick = async () => { if (await action.onClick() !== false) close(); };
      row.appendChild(b);
    }
    panel.appendChild(row);
  }
  if (main) {
    const go = document.createElement("button");
    go.className = "rr-go";
    go.textContent = tr(main.label);
    go.onclick = async () => { if (await main.onClick() !== false) close(); };
    main.ref?.(go);
    panel.appendChild(go);
  }
  bg.appendChild(panel);
  hud.el.appendChild(bg);
  requestAnimationFrame(() => panel.classList.add("in"));
  return close;
}

export function openEndlessBossChoice(hud: Hud, view: EndlessBossView, onChoose: (choices: EndlessBossChoices) => void, onEnd: () => void, onHome: () => void) {
  openEndlessBossScreen(hud, view, onChoose, onEnd, onHome);
}
