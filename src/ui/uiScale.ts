// ---------------------------------------------------------------------------
// UI Scale (Settings → Display)
// ---------------------------------------------------------------------------
// One device-local choice that enlarges every HUD control and panel, for players who
// find the interface small on a big desktop screen. It scales the #hud layer only
// (CSS `zoom`): the farm and the battlefield are drawn by Pixi and keep their own
// camera zoom, so the world does not get any closer, only the menus get bigger.
//
// Why `zoom` and not `transform: scale`: zoom re-runs layout, so a panel capped at
// 90vh still fits the window, edge-anchored bars stay on their edges, and clicks hit
// what is drawn. Its one trap: a HUD element placed from SCREEN coordinates
// (getBoundingClientRect, pointer x/y, innerWidth) must divide them by the scale
// before writing style.left/top, because those are read in the zoomed element's own
// pixels. hudPx() does that; every such placement goes through it.

export type UiScale = "100" | "115" | "130" | "150";

export const UI_SCALES: { id: UiScale; label: string }[] = [
  { id: "100", label: "100%" },
  { id: "115", label: "115%" },
  { id: "130", label: "130%" },
  { id: "150", label: "150%" },
];

const UI_SCALE_KEY = "zf2r.uiScale";
let current: UiScale | null = null;

function isUiScale(value: unknown): value is UiScale {
  return UI_SCALES.some((s) => s.id === value);
}

export function getUiScale(): UiScale {
  if (current) return current;
  let saved: string | null = null;
  try { saved = localStorage.getItem(UI_SCALE_KEY); } catch { /* private mode: default */ }
  current = isUiScale(saved) ? saved : "100";
  return current;
}

/** The scale as a multiplier (1, 1.15, ...). */
export function uiZoom(): number {
  return Number(getUiScale()) / 100;
}

/** Apply the saved scale to the HUD layer. Called once at boot and on each change. */
export function applyUiScale(hud: HTMLElement | null = document.getElementById("hud")): void {
  if (!hud) return;
  const zoom = uiZoom();
  hud.style.zoom = zoom === 1 ? "" : String(zoom);
}

export function setUiScale(scale: UiScale): void {
  current = scale;
  try { localStorage.setItem(UI_SCALE_KEY, scale); } catch { /* still applies this session */ }
  applyUiScale();
}

/** A screen-pixel length (from getBoundingClientRect, a pointer, innerWidth) as the
 *  CSS pixels a HUD element's style.left/top must be written in. */
export function hudPx(screenPx: number): number {
  return screenPx / uiZoom();
}
