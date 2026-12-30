// Pan the farm by resting the mouse against the edge of the screen (Settings > Controls, off
// by default). The game loop adds this to the WASD pan, so both share one speed and one clamp.
import { getEdgeScroll } from "../prefs";

/** How close to the edge counts, over the open farm. */
export const EDGE_ZONE = 32;
/** Over a button or bar only the outermost pixels count, so reaching for the toolbar or the
 *  menu column does not slide the farm away. */
export const EDGE_ZONE_OVER_UI = 3;

/** Which way to pan for a pointer at (x, y): -1..1 on each axis, faster nearer the edge. */
export function edgeScrollVector(
  x: number, y: number, w: number, h: number, zone: number,
): { x: number; y: number } {
  const push = (pos: number, size: number): number => {
    // The last pixel of a window is size - 1, so that one has to be full speed too.
    const near = Math.min(1, Math.max(0, (zone - pos) / zone));
    const far = Math.min(1, Math.max(0, (pos - (size - 1 - zone)) / zone));
    return far - near;
  };
  return { x: push(x, w), y: push(y, h) };
}

/** Follow the mouse and report the pan it is asking for. */
export function createEdgeScroll(canvas: HTMLCanvasElement): () => { x: number; y: number } {
  const still = { x: 0, y: 0 };
  let at: { x: number; y: number; overUi: boolean } | null = null;
  window.addEventListener("pointermove", (e) => {
    // A held button is a drag (panning, painting plots, a slider), which owns the camera.
    at = e.pointerType === "mouse" && e.buttons === 0
      ? { x: e.clientX, y: e.clientY, overUi: e.target !== canvas }
      : null;
  });
  // A press ends it until the mouse moves again; so does leaving the window.
  window.addEventListener("pointerdown", () => { at = null; }, true);
  document.documentElement.addEventListener("pointerleave", () => { at = null; });
  window.addEventListener("blur", () => { at = null; });
  return () => at && getEdgeScroll()
    ? edgeScrollVector(at.x, at.y, window.innerWidth, window.innerHeight, at.overUi ? EDGE_ZONE_OVER_UI : EDGE_ZONE)
    : still;
}
