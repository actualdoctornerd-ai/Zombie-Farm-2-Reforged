// Post-battle screens: the raid result card (loot, notices, crop unlocks, brains) and
// the zombie revival panel. Takes the Hud instance as its first argument.

import { html as trHtml, t as tr, msg as trMsg } from "../../i18n";
import type { Hud } from "../../hud";
import { UI, cropUnlockHtml, resultLootHtml } from "../hudHelpers";
import { visibleMutations } from "../../zombie/mutationVisibility";
import { lootDropLabel, type RaidResultView, type LootDrop } from "../../raid/RaidManager";
import { onFirstVisible } from "../onFirstVisible";

export function openRaidResult(hud: Hud, view: RaidResultView, onClose?: () => void) {
  const bg = document.createElement("div");
  bg.className = "raid-res-bg";
  const panel = document.createElement("div");
  panel.className = "raid-res-panel";

  const GOLD_ICON = trHtml`<img class="rr-i" src="${UI("topbar_money_icon.png")}">`;
  const BRAIN_ICON = trHtml`<img class="rr-i" src="${UI("topbar_brain_icon.png")}">`;
  // Practice (raid/practice.ts) pays nothing and loses nobody, so its panel reports only
  // what the fight WOULD have cost — that number is the feedback it exists to collect.
  const rows: [string, string, string][] = view.practice
    ? [
      ["Enemies Beaten", String(view.enemiesBeaten), ""],
      ["Would Have Lost", String(view.zombiesLost), ""],
    ]
    : [
      ["Enemies Beaten", String(view.enemiesBeaten), ""],
      ["Zombies Lost", String(view.zombiesLost), ""],
      ["Gold Plundered", String(view.gold), GOLD_ICON],
      ["Brains Plundered", String(view.brains), BRAIN_ICON],
    ];
  // XP, under whichever of the two rules paid it: the one-time first-clear bonus
  // ("You earned Nxp for beating this enemy for the first time.") or the per-raid
  // trickle every later win pays. Labelled apart because the amounts overlap — the
  // panel must never make a routine repeat look like a first clear.
  if (view.xp > 0) rows.push([view.firstClear ? "First-Time XP" : "XP Earned", String(view.xp), ""]);
  const rowHtml = rows
    .map(
      ([label, val, icon]) =>
        trHtml`<div class="rr-row"><span class="rr-l">${label}</span>` +
        trHtml`<span class="rr-v">${val}${icon}</span></div>`
    )
    .join("");
  const lootHtml = resultLootHtml(view.loot, "Loot");
  const extra = view.practice
    ? trHtml`<div class="rr-unlock">Practice run — every zombie came home, and nothing was paid or spent.</div>`
    : cropUnlockHtml(view.cropUnlocks ?? []);

  panel.innerHTML =
    trHtml`<div class="rr-title ${view.win ? "win" : "lose"}">${tr(view.title)}</div><div class="rr-body">${rowHtml}${view.practice ? "" : lootHtml}${extra}</div>`;

  const done = document.createElement("button");
  done.className = "rr-go";
  done.textContent = tr("Finish");
  done.onclick = () => { bg.remove(); onClose?.(); };
  panel.appendChild(done);
  bg.appendChild(panel);
  hud.el.appendChild(bg);
  // Trigger the slide-in on the next frame.
  requestAnimationFrame(() => panel.classList.add("in"));
}

/** One-time farm-return casualty event. The modal cannot be dismissed without
 * resolving it because every unselected zombie is permanently lost. */
export function openZombieRevival(hud: Hud, zombies: {
      id: string;
      key: string;
      name: string;
      typeName: string;
      portrait: string;
      mutation: number;
      color?: [number, number, number];
    }[], brains: number, onResolve: (reviveIds: string[]) => Promise<boolean> | boolean) {
  if (!zombies.length) return;
  hud.el.querySelector(".revive-bg")?.remove();
  const bg = document.createElement("div");
  bg.className = "revive-bg";
  const panel = document.createElement("div");
  panel.className = "revive-panel";
  panel.innerHTML =
    trHtml`<div class="revive-title">Revive Your Zombies</div><div class="revive-warning">Warning: zombies you do not revive will be permanently lost.</div><div class="revive-balance">Available: ${brains} <img src="${UI("topbar_brain_icon.png")}" alt="brains"> · Each revival costs 1 brain.</div>`;
  const selected = new Set<string>();
  const list = document.createElement("div");
  list.className = "revive-list";
  const buttons = new Map<string, HTMLButtonElement>();
  const rows = new Map<string, HTMLElement>();
  // Player report (Wainy, 2026-11-30): with nothing ticked, the only big button read
  // "Leave All 5 Behind" and was pressed as if it were "revive all" — five veterans
  // buried for good. So there is a real Revive All, and any confirm that leaves a
  // zombie behind needs a second, explicit tap.
  const affordable = Math.min(brains, zombies.length);
  const reviveAll = document.createElement("button");
  reviveAll.className = "revive-all";
  let armed = false;
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  const disarm = () => {
    armed = false;
    if (armTimer) clearTimeout(armTimer);
    armTimer = undefined;
  };
  const refresh = () => {
    for (const zombie of zombies) {
      const chosen = selected.has(zombie.id);
      rows.get(zombie.id)?.classList.toggle("selected", chosen);
      const button = buttons.get(zombie.id)!;
      button.classList.toggle("selected", chosen);
      button.textContent = chosen ? tr("Undo") : tr("Revive · 1");
      button.disabled = !chosen && selected.size >= brains;
    }
    const allPicked = affordable > 0 && selected.size >= affordable;
    reviveAll.disabled = affordable === 0;
    reviveAll.textContent = affordable === 0
      ? tr("No brains to revive with")
      : allPicked
        ? tr("Clear Selection")
        : affordable === zombies.length
          ? trMsg`Revive All · ${affordable} Brain${affordable === 1 ? "" : "s"}`
          : trMsg`Revive ${affordable} (all your brains allow)`;
    const lost = zombies.length - selected.size;
    confirm.classList.toggle("danger", armed);
    confirm.textContent = armed
      ? trMsg`Tap again: ${lost} zombie${lost === 1 ? "" : "s"} will be lost forever`
      : selected.size
        ? trMsg`Revive ${selected.size} · Spend ${selected.size} Brain${selected.size === 1 ? "" : "s"}` +
          (lost ? trMsg` · Leave ${lost} Behind` : "")
        : trMsg`Leave All ${zombies.length} Behind`;
  };
  reviveAll.onclick = () => {
    disarm();
    if (selected.size >= affordable) selected.clear();
    else for (const zombie of zombies) {
      if (selected.size >= affordable) break;
      selected.add(zombie.id);
    }
    refresh();
  };
  for (const zombie of zombies) {
    const row = document.createElement("div");
    row.className = "revive-zombie";
    const portrait = document.createElement("img");
    portrait.src = zombie.portrait;
    portrait.alt = "";
    if (hud.zombieMutationPortraitOf) {
      onFirstVisible(portrait, () => {
        void hud.zombieMutationPortraitOf?.(
          zombie.key, visibleMutations(zombie.id, zombie.mutation), zombie.color,
          () => portrait.isConnected)
          .then((image) => { if (portrait.isConnected) portrait.src = image; })
          .catch(() => { /* retain the static species portrait */ });
      });
    }
    const label = document.createElement("div");
    const name = document.createElement("div");
    name.className = "revive-name";
    name.textContent = zombie.name;
    const type = document.createElement("div");
    type.className = "revive-type";
    type.textContent = tr(zombie.typeName);
    label.append(name, type);
    const pick = document.createElement("button");
    pick.className = "revive-pick";
    pick.onclick = () => {
      disarm();
      if (selected.has(zombie.id)) selected.delete(zombie.id);
      else if (selected.size < brains) selected.add(zombie.id);
      refresh();
    };
    rows.set(zombie.id, row);
    buttons.set(zombie.id, pick);
    row.append(portrait, label, pick);
    list.appendChild(row);
  }
  const foot = document.createElement("div");
  foot.className = "revive-foot";
  const error = document.createElement("div");
  error.className = "revive-error";
  const confirm = document.createElement("button");
  confirm.className = "revive-confirm";
  confirm.onclick = async () => {
    if (selected.size < zombies.length && !armed) {
      armed = true;
      armTimer = setTimeout(() => { disarm(); refresh(); }, 5000);
      refresh();
      return;
    }
    disarm();
    refresh();
    confirm.disabled = true;
    error.textContent = "";
    try {
      if (await onResolve([...selected])) bg.remove();
      else error.textContent = tr("The revival could not be completed. Please try again.");
    } catch {
      error.textContent = tr("The revival could not be completed. Please try again.");
    } finally {
      confirm.disabled = false;
    }
  };
  foot.append(error, confirm);
  panel.append(reviveAll, list, foot);
  bg.appendChild(panel);
  hud.el.appendChild(bg);
  refresh();
}

/** Fill in the loot row of an ALREADY-OPEN result panel. ONLINE the server rolls the
 *  drop (it's real value), so it lands a beat after the panel opens — the same shape as
 *  the reward reconcile. Also bumps the gold row, since a "Bonus Gold" drop pays gold
 *  rather than an item. No-op if the panel is gone (player already hit Finish). */
export function setRaidResultLoot(hud: Hud, loot: LootDrop[], gold: number) {
  const panel = hud.el.querySelector(".raid-res-panel");
  if (!panel) return;
  const goldRow = panel.querySelectorAll(".rr-row")[2]?.querySelector(".rr-v");
  if (goldRow) {
    goldRow.innerHTML =
      trHtml`${gold}<img class="rr-i" src="${UI("topbar_money_icon.png")}">`;
  }
  const items = panel.querySelector(".rr-loot-items");
  const none = panel.querySelector(".rr-loot-none");
  if (!loot.length) return;
  const html = loot
    .map((l) =>
      l.icon
        ? trHtml`<span class="rr-loot-i" title="${lootDropLabel(l, tr)}"><img src="${l.icon}"><span>${lootDropLabel(l, tr)}</span></span>`
        : trHtml`<span class="rr-loot-i rr-loot-noimg">${lootDropLabel(l, tr)}</span>`
    )
    .join("");
  if (items) items.innerHTML = html;
  else if (none) {
    const div = document.createElement("div");
    div.className = "rr-loot-items";
    div.innerHTML = html;
    none.replaceWith(div);
  }
}

/** Explain a settlement that does not match the fight the player just watched. The
 *  reward rows are already zero when this fires (the server's stored result is the
 *  truth about what was PAID), and a silent zero on a won invasion is exactly how this
 *  went unreported for days. No-op if the panel is gone. */
export function setRaidResultNotice(hud: Hud, message: string) {
  const body = hud.el.querySelector(".raid-res-panel .rr-body");
  if (!body || body.querySelector(".rr-notice")) return;
  const notice = document.createElement("div");
  notice.className = "rr-notice";
  notice.textContent = tr(message);
  body.appendChild(notice);
}

/** ONLINE: the server's settlement says which crops this clear unlocked, after the panel
 *  has opened — add the same line the offline path renders up front. */
export function setRaidResultCropUnlocks(hud: Hud, names: string[]) {
  const body = hud.el.querySelector(".raid-res-panel .rr-body");
  if (!body || !names.length || body.querySelector(".rr-crop-unlock")) return;
  body.insertAdjacentHTML("beforeend", cropUnlockHtml(names));
}

/** Patch the server-authoritative brain award into an already-open victory panel. */
export function setRaidResultBrains(hud: Hud, brains: number) {
  const panel = hud.el.querySelector(".raid-res-panel");
  if (!panel) return;
  const brainRow = panel.querySelectorAll(".rr-row")[3]?.querySelector(".rr-v");
  if (brainRow) {
    brainRow.innerHTML =
      trHtml`${brains}<img class="rr-i" src="${UI("topbar_brain_icon.png")}">`;
  }
}
