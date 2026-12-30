// The HUD's crop hover card: what a crop is, how long it has left and what it pays.
// Split out of hud.ts.
import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { fmtCooldown } from "../../formatTime";
import { hudPx, uiZoom } from "../uiScale";

export function buildCropHover(hud: Hud) {
  hud.cropHover = document.createElement("div");
  hud.cropHover.className = "crop-hover";
  hud.el.appendChild(hud.cropHover);
}

export function showCropHover(hud: Hud, info: { name: string; ripe: boolean; remainingMs: number; fertilized: boolean } | null, x = 0, y = 0) {
  if (!info) {
    hud.cropHoverInfo = null;
    hud.cropHover.style.display = "none";
    return;
  }
  hud.cropHoverInfo = info;
  hud.cropHoverShownAt = Date.now();
  hud.cropHoverX = x;
  hud.cropHoverY = y;
  renderCropHover(hud);
}

export function renderCropHover(hud: Hud) {
  const info = hud.cropHoverInfo;
  if (!info) return;
  const remainingMs = Math.max(0, info.remainingMs - (Date.now() - hud.cropHoverShownAt));
  const ripe = info.ripe || remainingMs <= 0;
  const time = ripe ? "Ready to harvest" : trMsg`Time remaining: ${tr(fmtCooldown(remainingMs))}`;
  hud.cropHover.replaceChildren();
  const name = document.createElement("strong");
  name.textContent = tr(info.name);
  const remaining = document.createElement("span");
  remaining.textContent = tr(time);
  hud.cropHover.append(name, remaining);
  if (info.fertilized) {
    const fertilized = document.createElement("span");
    fertilized.className = "fertilized";
    fertilized.textContent = tr("🍃 Fertilized");
    hud.cropHover.append(fertilized);
  }
  // Screen coordinates in, HUD pixels out (the UI Scale setting zooms the HUD); the
  // card's own size grows with the scale, so the edge clamp does too.
  const zoom = uiZoom();
  hud.cropHover.style.left = `${hudPx(Math.min(window.innerWidth - 170 * zoom, hud.cropHoverX + 16))}px`;
  hud.cropHover.style.top = `${hudPx(Math.min(window.innerHeight - 92 * zoom, hud.cropHoverY + 16))}px`;
  hud.cropHover.style.display = "flex";
}
