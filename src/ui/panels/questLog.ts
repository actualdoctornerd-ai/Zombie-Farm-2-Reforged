// Quest log: the list of active quests, a quest's detail page and its objective rows.
// Takes the Hud instance as its first argument.

import { html as trHtml, msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { QuestView } from "../../quest/types";
import type { ObjectiveLine } from "../../quest/questProgress";
import { UI } from "../hudHelpers";
import { hollyQuestBoard } from "./hollyBoard";

export function renderQuestLog(hud: Hud, panel: HTMLElement) {
  const heading = panel.querySelector("h2");
  if (heading) heading.textContent = trMsg`Quests (${hud.questViews.length})`;
  panel.querySelector(".qlog-list")?.remove();
  const list = document.createElement("div");
  list.className = "qlog-list";
  if (!hud.questViews.length) {
    const empty = document.createElement("div");
    empty.className = "qlog-empty";
    empty.textContent = tr("No active quests right now.");
    list.appendChild(empty);
  }
  for (const q of hud.questViews) {
    const done = q.objectives.filter((o) => o.done).length;
    const item = document.createElement("div");
    item.className = "qlog-item";
    const img = document.createElement("img");
    img.src = UI(q.icon);
    img.onerror = () => { img.style.visibility = "hidden"; };
    const body = document.createElement("div");
    body.className = "qlog-body";
    const title = document.createElement("div");
    title.className = "qlog-title";
    title.innerHTML = trHtml`<span>${tr(q.title)}</span><span class="qlog-prog">${done}/${q.objectives.length}</span>`;
    body.appendChild(title);
    q.objectives.forEach((o, i) => body.appendChild(objectiveRow(hud, q.id, i, o, "qlog-obj")));
    if (q.reward) {
      const reward = document.createElement("div");
      reward.className = "qlog-reward";
      const rewardIcon = document.createElement("img");
      rewardIcon.src = UI(q.reward.icon);
      rewardIcon.alt = "";
      rewardIcon.onerror = () => { rewardIcon.style.visibility = "hidden"; };
      const rewardLabel = document.createElement("span");
      rewardLabel.textContent = trMsg`Reward: ${tr(q.reward.label)}`;
      reward.append(rewardIcon, rewardLabel);
      // A few achievements pay a brain ON TOP of their XP. Shown as a second chip so
      // the headline reward keeps its usual shape.
      if (q.bonus) {
        const bonusIcon = document.createElement("img");
        bonusIcon.src = UI(q.bonus.icon);
        bonusIcon.alt = "";
        bonusIcon.onerror = () => { bonusIcon.style.visibility = "hidden"; };
        const bonusLabel = document.createElement("span");
        bonusLabel.textContent = tr(q.bonus.label);
        reward.append(bonusIcon, bonusLabel);
      }
      body.appendChild(reward);
    }
    for (const item of q.items ?? []) body.appendChild(hud.questUnlockLine(item, "qlog-reward", "Also"));
    if (q.unlock) body.appendChild(hud.questUnlockLine(q.unlock, "qlog-reward"));
    item.append(img, body);
    list.appendChild(item);
  }
  panel.append(list);
}

export function renderQuestDetail(hud: Hud, panel: HTMLElement, q: QuestView) {
  const heading = panel.querySelector("h2");
  if (heading) heading.textContent = tr(q.title);
  panel.querySelectorAll(".qobj, .qtip, .qreward-title, .qreward").forEach((node) => node.remove());
  q.objectives.forEach((o, i) => panel.appendChild(objectiveRow(hud, q.id, i, o, "qobj")));
  if (q.tip) {
    const tip = document.createElement("p");
    tip.className = "qtip";
    tip.textContent = tr(q.tip);
    panel.appendChild(tip);
  }
  if (q.reward) {
    const heading = document.createElement("div");
    heading.className = "qreward-title";
    heading.textContent = tr("Reward");
    const reward = document.createElement("div");
    reward.className = "qreward";
    const icon = document.createElement("img");
    icon.src = UI(q.reward.icon);
    icon.alt = "";
    icon.onerror = () => { icon.style.visibility = "hidden"; };
    const label = document.createElement("span");
    label.textContent = tr(q.reward.label);
    reward.append(icon, label);
    // The brain a few achievements pay alongside their XP (see questBonusRewardInfo).
    if (q.bonus) {
      const bonusIcon = document.createElement("img");
      bonusIcon.src = UI(q.bonus.icon);
      bonusIcon.alt = "";
      bonusIcon.onerror = () => { bonusIcon.style.visibility = "hidden"; };
      const bonusLabel = document.createElement("span");
      bonusLabel.textContent = tr(q.bonus.label);
      reward.append(bonusIcon, bonusLabel);
    }
    panel.append(heading, reward);
    for (const item of q.items ?? []) panel.appendChild(hud.questUnlockLine(item, "qreward", "Also"));
    if (q.unlock) panel.appendChild(hud.questUnlockLine(q.unlock, "qreward"));
  }
  // The Holly Jolly Christmas quests carry the event's leaderboard. Built (and fetched) once
  // per popup: this function runs again on every quest event, and a harvesting player
  // fires a lot of those, so an existing board is only moved back to the bottom.
  const board = panel.querySelector<HTMLElement>(".qholly");
  if (board?.dataset.quest === q.id) panel.appendChild(board);
  else {
    board?.remove();
    const fresh = hollyQuestBoard(hud, q.id);
    if (fresh) {
      fresh.dataset.quest = q.id;
      panel.appendChild(fresh);
    }
  }
}

/** One objective line. A line with a `detail` breakdown (Omni-Farmer's "5 of every
 *  crop") is a toggle: the 24-crop list stays out of the way until tapped. */
export function objectiveRow(hud: Hud, questId: string, index: number, o: ObjectiveLine, cls: string): HTMLElement {
  const row = document.createElement("div");
  row.className = cls + (o.done ? " done" : "");
  const label = `${o.done ? "✓" : "◆"} ${tr(o.text)}  (${Math.min(o.count, o.total)}/${o.total})`;
  if (!o.detail?.length) {
    row.textContent = label;
    return row;
  }
  const key = `${questId}:${index}`;
  const open = hud.expandedObjectives.has(key);
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "qobj-toggle";
  toggle.textContent = `${label} ${open ? "▾" : "▸"}`;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.title = open ? tr("Hide the list") : tr("Show each one");
  toggle.onclick = (event) => {
    event.stopPropagation();
    if (open) hud.expandedObjectives.delete(key);
    else hud.expandedObjectives.add(key);
    hud.setQuests(hud.questViews); // redraws the log and the detail popup alike
  };
  row.appendChild(toggle);
  if (open) {
    const list = document.createElement("div");
    list.className = "qobj-detail";
    for (const d of o.detail) {
      const chip = document.createElement("span");
      chip.className = "qobj-chip" + (d.done ? " done" : "");
      chip.textContent = `${d.done ? "✓ " : ""}${tr(d.text)} ${Math.min(d.count, d.total)}/${d.total}`;
      list.appendChild(chip);
    }
    row.appendChild(list);
  }
  return row;
}
