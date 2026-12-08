// The HUD's input wiring: menu sounds, the UI and fullscreen toggles, action hotkeys,
// right-click cancel and the temporary pan. Split out of hud.ts.
import type { Hud } from "../../hud";
import { isMobile, isTouchOnly } from "../../platform";
import { MENU_ACTIVATION_DELAY_MS, shouldBlockFreshMenuActivation } from "../Modal";
import type { Mode } from "../hudTypes";
import { openQuestLog } from "./quests";

// Centralized menu audio: every overlay opens with a whoosh and closes with a
// click. Panels share a small set of backdrop / close-button classes, so a
// MutationObserver (open) plus one delegated listener (close) cover them all
// without touching each panel builder. Raid overlays are intentionally left
// out (farm-only audio scope).
export function wireMenuSounds(hud: Hud) {
  const BACKDROP = new Set(["panelbg", "mkt-bg", "st-bg", "pm-bg"]);
  const CLOSE = ".panelclose, .mkt-close, .st-close, .pm-close";
  let interactiveAt = 0;
  const clock = () => typeof performance !== "undefined" ? performance.now() : Date.now();
  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (!(n instanceof HTMLElement)) continue;
        // Arm every newly-added interactive HUD surface, including the shared
        // modal scaffold and hand-built storage/market/raid panels. This runs
        // before the browser dispatches the opening tap's compatibility click.
        if (n.matches("button, a, input, select, textarea, [role='button']") ||
            n.querySelector("button, a, input, select, textarea, [role='button']")) {
          interactiveAt = clock() + MENU_ACTIVATION_DELAY_MS;
        }
        if ([...n.classList].some((c) => BACKDROP.has(c))) hud.audio.play("menuOpen");
      }
    }
  });
  mo.observe(hud.el, { childList: true });
  hud.el.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    const interactive = !!target?.closest("button, a, input, select, textarea, [role='button']");
    if (!shouldBlockFreshMenuActivation(interactiveAt, clock(), interactive)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, { capture: true });
  hud.el.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    // X button (or its inner <img>), or a click on the backdrop itself.
    if (t.closest(CLOSE) || [...t.classList].some((c) => BACKDROP.has(c)))
      hud.audio.play("menuClose");
  });
}

// "u" (when not typing) hides all farm chrome for a clean look at the farm; press
// again to bring it back. Ignored while a panel/overlay is open, during a raid, or
// when a friend's farm is being visited (that chrome is already managed elsewhere).
export function wireUiToggle(hud: Hud) {
  window.addEventListener("keydown", (e) => {
    if (e.key !== "u" && e.key !== "U") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.isContentEditable ||
        t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT")
    )
      return;
    if (hud.el.classList.contains("raiding") || hud.el.classList.contains("tutorial")) return;
    e.preventDefault();
    hud.el.classList.toggle("ui-hidden");
  });
}

// "f" toggles fullscreen from anywhere in the game. Leave Escape alone so the
// browser's native fullscreen exit continues to work, and ignore the shortcut
// while the player is typing into a form field.
export function wireFullscreenToggle(hud: Hud) {
  window.addEventListener("keydown", (e) => {
    if (e.key !== "f" && e.key !== "F") return;
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (
      t &&
      (t.isContentEditable ||
        t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT")
    )
      return;
    if (
      hud.el.classList.contains("tutorial") ||
      !document.fullscreenEnabled ||
      typeof document.documentElement.requestFullscreen !== "function"
    )
      return;
    e.preventDefault();
    void toggleFullscreen(hud).catch(() => {
      // Some browsers can still reject fullscreen despite advertising support.
    });
  });
}

// Farm shortcuts. Menu keys only act from the unobstructed farm view; Escape
// closes the top overlay, then drops whatever is in hand back to Select, and only
// then opens Settings on an idle desktop farm.
// Holding Space temporarily borrows Select/pan without discarding a crop,
// placement, or carried object.
export function wireActionHotkeys(hud: Hud) {
  const typing = (target: EventTarget | null) => {
    const t = target as HTMLElement | null;
    return !!t && (t.isContentEditable || t.matches("input, textarea, select"));
  };
  const hasOverlay = () => !!hud.el.querySelector(
    ".panelbg, .mkt-bg, .info-bg, .st-bg, .pm-bg, .raid-res-bg, .revive-bg"
  );
  const activate = (mode: Mode) => {
    if (hud.mode !== mode) hud.setMode(mode);
  };

  window.addEventListener("keydown", (e) => {
    if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === "Escape") {
      if (hud.el.classList.contains("tutorial")) { e.preventDefault(); return; }
      if (document.fullscreenElement) return; // preserve native fullscreen exit
      if (hud.closeTopOverlay()) { e.preventDefault(); return; }
      // A held tool, crop, placement or carried object drops back to Select before
      // anything else: the cancel reflex and the menu key share this one key, so
      // Settings only opens from an idle desktop farm.
      hud.endTemporaryPan();
      if (hud.mode !== "walk") { e.preventDefault(); hud.setMode("walk"); return; }
      if (!e.repeat && !isMobile() && !hud.el.classList.contains("raiding") &&
          !hud.el.classList.contains("visiting")) {
        e.preventDefault();
        hud.openSettings();
      }
      return;
    }

    if (hud.el.classList.contains("raiding") || hud.el.classList.contains("visiting") ||
        hud.el.classList.contains("tutorial")) return;

    if (e.code === "Space") {
      if (!hasOverlay()) {
        e.preventDefault();
        if (!e.repeat) hud.beginTemporaryPan();
      }
      return;
    }
    if (e.repeat || hasOverlay()) return;

    const key = e.key.toLowerCase();
    if (!new Set(["1", "2", "3", "4", "5", "6", "p", "m", "i", "z", "b", "r", "q"]).has(key)) return;
    hud.endTemporaryPan();
    const handled = () => { e.preventDefault(); hud.audio.play("menuClick"); };
    if (key === "1") { handled(); activate("walk"); }
    else if (key === "2") { handled(); activate("move"); }
    else if (key === "3") {
      handled();
      hud.onRotateTool ? hud.onRotateTool() : activate("rotate");
    }
    else if (key === "4") { handled(); activate("till"); }
    else if (key === "5") { handled(); activate("remove"); }
    else if (key === "6") { handled(); activate("store"); }
    else if (key === "p") {
      handled();
      hud.openPlantMenu((cfg) => hud.setPlanting(cfg));
    } else if (key === "m") { handled(); hud.openMarket(); }
    else if (key === "i") { handled(); hud.openRaids(); }
    else if (key === "z") { handled(); hud.openZombieList(); }
    else if (key === "b") { handled(); hud.openStorage("Boosts"); }
    else if (key === "r") { handled(); hud.openStorage(); }
    else if (key === "q") { handled(); openQuestLog(hud); }
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") hud.endTemporaryPan();
  });
  window.addEventListener("blur", () => hud.endTemporaryPan());
}

// Right-click over the HUD's own surfaces (a panel, its backdrop, the chrome) is the
// same cancel as over the farm, so the browser's menu never appears over the game.
// Text fields keep it (paste), a touch long-press keeps its own meaning, the tool
// wheel has already handled its own right-click by the time this runs, and the
// tutorial owns its panels (its constrained picker must not be dismissed).
export function wireRightClickCancel(hud: Hud) {
  hud.el.addEventListener("contextmenu", (e) => {
    if (e.defaultPrevented) return;
    // A browser that fires contextmenu as a plain MouseEvent has no pointerType;
    // there, a touch-only device means the press was a long-press.
    const pointerType = (e as PointerEvent).pointerType;
    if (pointerType === "touch" || pointerType === "pen") return;
    if (!pointerType && isTouchOnly()) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || t.matches("input, textarea, select"))) return;
    e.preventDefault();
    if (hud.el.classList.contains("tutorial")) return;
    // A raid or a friend's farm has no farm tool to drop (the canvas handler skips
    // both too); a right-click there only closes the panel on top.
    if (hud.el.classList.contains("raiding") || hud.el.classList.contains("visiting")) {
      hud.closeTopOverlay();
      return;
    }
    hud.cancelFromRightClick();
  });
}

export async function toggleFullscreen(_hud: Hud) {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen({ navigationUI: "hide" });
}
