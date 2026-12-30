// The HUD's quest tracker: the quest cards, the periodic-quest button, the quest log and
// a quest's detail. Split out of hud.ts.
import { html as trHtml, msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { QuestView, type QuestRewardInfo } from "../../quest/types";
import { openModal, type ModalHandle } from "../Modal";
import {
  openPeriodicQuests as openPeriodicQuestsPanel, renderPeriodicQuests, type PeriodicQuestPanelView,
} from "../panels/periodicQuests";
import type { PeriodicScopeView } from "../../quest/periodic/types";
import { UI } from "../hudHelpers";

/** The rail shows only the first QUEST_RAIL_MAX active quests; the rest live in the
 *  quest log (opened by the expand button). Activation itself is uncapped upstream. */
export const QUEST_RAIL_MAX = 4;

export function buildQuests(hud: Hud) {
  hud.questCol = document.createElement("div");
  hud.questCol.className = "questcol";
  hud.el.appendChild(hud.questCol);
  renderQuests(hud);
}

export function setQuests(hud: Hud, views: QuestView[]) {
  hud.questViews = views;
  renderQuests(hud);
  if (hud.questLogModal) hud.renderQuestLog(hud.questLogModal.panel);
  if (hud.questDetailModal) {
    const current = hud.questViews.find((view) => view.id === hud.questDetailModal!.id);
    if (current) hud.renderQuestDetail(hud.questDetailModal.handle.panel, current);
    else hud.questDetailModal.handle.close();
  }
}

export function questCard(hud: Hud, q: QuestView): HTMLButtonElement {
  const card = document.createElement("button");
  card.className = "quest quest-entry";
  const done = q.objectives.filter((o) => o.done).length;
  card.title = trMsg`${tr(q.title)} (${done}/${q.objectives.length})`; // hover summary
  const img = document.createElement("img");
  img.src = UI(q.icon);
  img.onerror = () => { img.style.visibility = "hidden"; }; // tolerate missing art
  card.appendChild(img);
  // Progress badge: completed objectives out of total.
  const badge = document.createElement("span");
  badge.className = "qbadge";
  badge.textContent = trMsg`${done}/${q.objectives.length}`;
  card.appendChild(badge);
  card.onclick = () => openQuestDetail(hud, q);
  return card;
}

export function renderQuests(hud: Hud) {
  if (!hud.questCol) return;
  hud.questCol.replaceChildren();
  for (const q of hud.questViews.slice(0, QUEST_RAIL_MAX)) {
    hud.questCol.appendChild(questCard(hud, q));
  }
  // Expand button → full quest log (all active quests). Shown whenever there are
  // any quests; its badge is the total active count.
  if (hud.questViews.length) {
    const more = document.createElement("button");
    more.className = "quest qmore";
    more.title = tr("View all quests (Q)");
    more.innerHTML = trHtml`<span class="qmore-glyph">☰</span>`;
    const badge = document.createElement("span");
    badge.className = "qbadge";
    badge.textContent = tr(String(hud.questViews.length));
    more.appendChild(badge);
    more.onclick = () => openQuestLog(hud);
    hud.questCol.appendChild(more);
  }
  renderPeriodicButton(hud);
}

/** Daily/weekly quests get their own rail button rather than a slot on the quest
 *  rail: they are a separate board with a separate lifecycle, and mixing them in
 *  would push the progression quests off a four-slot rail every day. */
export function renderPeriodicButton(hud: Hud) {
  if (!hud.questCol) return;
  hud.periodicButton?.remove();
  hud.periodicButton = null;
  if (!hud.periodicViews.length) return;
  const claimable = hud.periodicViews.reduce(
    (total, scope) => total + scope.quests.filter((q) => q.done && !q.claimed).length, 0);
  const button = document.createElement("button");
  button.className = "quest qperiodic" + (claimable ? " ready" : "");
  button.title = claimable ? trMsg`${claimable} quest reward${claimable === 1 ? "" : tr("s")} to collect`
    : tr("Daily & weekly quests");
  button.setAttribute("aria-label", tr(button.title));
  const glyph = document.createElement("span");
  glyph.className = "qperiodic-glyph";
  glyph.textContent = "★";
  button.appendChild(glyph);
  // Only badge what needs COLLECTING. A count of open quests would sit there all day
  // saying five, which trains players to ignore it — the point of the badge is that
  // it means "there is XP waiting for you right now".
  if (claimable) {
    const badge = document.createElement("span");
    badge.className = "qbadge";
    badge.textContent = tr(String(claimable));
    button.appendChild(badge);
  }
  button.onclick = () => hud.openPeriodicQuests();
  hud.questCol.appendChild(button);
  hud.periodicButton = button;
}

export function setPeriodicQuests(hud: Hud, views: PeriodicScopeView[]) {
  hud.periodicViews = views;
  renderPeriodicButton(hud);
  if (hud.periodicModal) renderPeriodicQuests(hud.periodicModal.panel, periodicPanelView(hud));
}

export function periodicPanelView(hud: Hud): PeriodicQuestPanelView {
  return {
    scopes: hud.periodicViews,
    onClaim: (scope, questId) => hud.onPeriodicQuestClaim?.(scope, questId),
  };
}

export function showPeriodicQuests(hud: Hud) {
  hud.periodicModal?.close();
  hud.periodicModal = openPeriodicQuestsPanel(hud.el, periodicPanelView(hud), () => {
    hud.periodicModal = null;
  });
}

// Full quest screen: every active quest as a card with its objectives, scrollable.
export function openQuestLog(hud: Hud) {
  hud.questLogModal?.close();
  let handle!: ModalHandle;
  handle = openModal({
    host: hud.el, panelClass: "questlog", title: tr("Quests"),
    onClose: () => { if (hud.questLogModal === handle) hud.questLogModal = null; },
  });
  hud.questLogModal = handle;
  hud.renderQuestLog(handle.panel);
}

// A quest's detail popup: title, tip, and each objective with its live count.
export function openQuestDetail(hud: Hud, q: QuestView) {
  hud.questDetailModal?.handle.close();
  let handle!: ModalHandle;
  handle = openModal({
    host: hud.el,
    panelClass: "qdetail",
    title: tr(q.title),
    onClose: () => {
      if (hud.questDetailModal?.handle === handle) hud.questDetailModal = null;
    },
  });
  hud.questDetailModal = { id: q.id, handle };
  hud.renderQuestDetail(handle.panel, q);
}

export function questUnlockLine(_hud: Hud, unlock: QuestRewardInfo, cls: string, prefix = "Unlocks"): HTMLElement {
  const line = document.createElement("div");
  line.className = `${cls} qunlock`;
  const icon = document.createElement("img");
  icon.src = UI(unlock.icon);
  icon.alt = "";
  icon.onerror = () => { icon.style.visibility = "hidden"; };
  const label = document.createElement("span");
  label.textContent = `${tr(prefix)}: ${tr(unlock.label)}`;
  line.append(icon, label);
  return line;
}
