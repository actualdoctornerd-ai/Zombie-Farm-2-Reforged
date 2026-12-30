// The HUD's tool bar: the tool buttons and their icons, the boost badge, the touch FAB
// and cancel button, and collapsing the bar. Split out of hud.ts.
import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { isMobile } from "../../platform";
import type { Mode } from "../hudTypes";
import { UI } from "../hudHelpers";

export function toolBtn(hud: Hud, id: string, icon: string, label: string, shortcut: string, onClick: () => void) {
  const btn = document.createElement("button");
  btn.className = "tool";
  btn.title = trMsg`${tr(label)} (${shortcut})`;
  const img = document.createElement("img");
  img.src = UI(icon);
  const lbl = document.createElement("span");
  lbl.className = "lbl";
  lbl.textContent = tr(label);
  btn.append(img, lbl);
  btn.onclick = () => {
    const previousMode = hud.mode;
    hud.audio.play("menuClick");
    onClick();
    // On the compact HUD, choosing a tool should finish the toolbar interaction.
    // Otherwise the next farm tap both closes the toolbar and performs the newly
    // selected action, which makes that first action easy to trigger by accident.
    if (isMobile() && hud.mode !== previousMode) collapse(hud);
  };
  hud.tools[id] = btn;
  return btn;
}

export function buildTools(hud: Hud) {
  const bar = document.createElement("div");
  bar.className = "tools";
  hud.toolsBar = bar;
  bar.append(
    toolBtn(hud, "select", "button_multitool.png", "Select", "1", () => hud.setMode("walk")),
    toolBtn(hud, "move", "button_move.png", "Move", "2", () => hud.setMode("move")),
    // Store took Rotate's slot: shelving things one tap each is what a big redecorate
    // needs. Turning is still everywhere it is used — this same slot while something
    // is in hand, the object's own action sheet, the tool wheel, and the 3 key.
    toolBtn(hud, "store", "button_storage.png", "Store", "6", () => {
      if (hud.isHoldingObject?.()) hud.onRotateTool?.();
      else hud.setMode("store");
    }),
    toolBtn(hud, "till", "button_plow.png", "Plow", "4", () => hud.setMode("till")),
    toolBtn(hud, "remove", "button_sell.png", "Remove", "5", () => hud.setMode("remove"))
  );
  hud.el.appendChild(bar);
  refreshTools(hud);
}

// While a time-taking boost tool (Insta-Grow) is equipped, the collapsed fab
// shows that boost's remaining-uses badge; every other mode hides it. Called on
// mode changes (refreshTools) and state changes (update) so the count stays live.
export function refreshBoostBadge(hud: Hud) {
  if (!hud.fabCt) return;
  const b = hud.mode === "instagrow" ? (hud.getSpeedGrowBoost?.() ?? null) : null;
  if (!b) { hud.fabCt.style.display = "none"; return; }
  hud.fabCt.textContent = trMsg`${b.count()}x`;
  hud.fabCt.style.display = "flex";
}

export function refreshHeldTool(hud: Hud) {
  refreshTools(hud);
}

export function refreshTools(hud: Hud) {
  for (const [id, btn] of Object.entries(hud.tools)) {
    const active = (id === "select" && hud.mode === "walk") || id === hud.mode;
    btn.classList.toggle("sel", active);
  }
  const slot = hud.tools["store"];
  if (slot) {
    const turn = !!hud.isHoldingObject?.();
    const img = slot.querySelector("img");
    const lbl = slot.querySelector(".lbl");
    const icon = UI(turn ? "button_rotate.png" : "button_storage.png");
    if (img && img.getAttribute("src") !== icon) img.src = icon;
    if (lbl) lbl.textContent = turn ? tr("Turn") : tr("Store");
    slot.title = turn ? tr("Turn (3)") : tr("Store (6)");
  }
  if (hud.fabImg) hud.fabImg.src = fabIconSrc(hud);
  refreshTouchCancel(hud);
  refreshBoostBadge(hud);
}

export function refreshTouchCancel(hud: Hud) {
  if (hud.touchCancel)
    hud.touchCancel.classList.toggle("active", hud.collapsed && hud.mode !== "walk");
}

// Icon that represents the currently-active tool (shown on the collapsed fab).
export function toolIcon(_hud: Hud, m: Mode): string {
  return m === "till" ? "button_plow.png"
    : m === "plant" ? "button_plant.png"
    : m === "remove" ? "button_sell.png"
    : m === "rotate" ? "button_rotate.png"
    : m === "store" ? "button_storage.png"
    : m === "move" || m === "place" ? "button_move.png"
    : "button_multitool.png";
}

// Full src for the fab icon. Insta-Grow uses the boost's own art (already a full
// path); every other tool uses a UI-atlas button icon.
export function fabIconSrc(hud: Hud): string {
  if (hud.mode === "instagrow") {
    const b = hud.getSpeedGrowBoost?.();
    if (b) return b.icon;
  }
  return UI(toolIcon(hud, hud.mode));
}

// Collapsed-HUD button in the bottom-right: tap to bring the bars back.
export function buildFab(hud: Hud) {
  const b = document.createElement("button");
  b.className = "fab";
  const img = document.createElement("img");
  img.src = fabIconSrc(hud);
  const ct = document.createElement("span");
  ct.className = "fab-ct";
  b.append(img, ct);
  b.onclick = () => expand(hud);
  hud.fab = b;
  hud.fabImg = img;
  hud.fabCt = ct;
  hud.el.appendChild(b);
}

/** Phones have no right-click, so expose an always-reachable way to abandon any
 * edit/carry mode and return to the Multi-tool. CSS keeps it off desktop. */
export function buildTouchCancel(hud: Hud) {
  const b = document.createElement("button");
  b.className = "touch-cancel";
  b.type = "button";
  b.setAttribute("aria-label", tr("Cancel current tool and select the Multi-tool"));
  b.title = tr("Cancel tool");
  b.textContent = "×";
  b.onclick = () => { hud.audio.play("menuClick"); hud.setMode("walk"); };
  hud.touchCancel = b;
  hud.el.appendChild(b);
  refreshTools(hud);
}

export function collapse(hud: Hud) {
  if (hud.collapsed) return;
  hud.collapsed = true;
  hud.menuCol.style.display = "none";
  hud.toolsBar.style.display = "none";
  hud.fabImg.src = fabIconSrc(hud);
  refreshBoostBadge(hud); // sync the fab's uses badge for the current mode
  hud.fab.style.display = "block";
  hud.el.classList.remove("chrome-expanded");
  refreshTouchCancel(hud);
}

export function expand(hud: Hud) {
  if (!hud.collapsed) return;
  hud.collapsed = false;
  hud.menuCol.style.display = "grid";
  hud.toolsBar.style.display = "flex";
  hud.fab.style.display = "none";
  hud.el.classList.add("chrome-expanded");
  refreshTouchCancel(hud);
}
