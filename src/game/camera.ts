// The farm camera: zoom limits, fitting the backdrop, sky and ground fill to the farm,
// the surroundings, clamping and recentring, keyboard panning and wheel zoom.

import { Application, Container, Point, Sprite, TilingSprite, type Renderer, type ContainerChild } from "pixi.js";
import { ensureBackgroundTexture, type GameAssets } from "../assets";
import { surroundingsTheme, type SurroundingsTheme } from "../surroundings";
import { Field } from "../Field";
import { Hud } from "../hud";
import { AudioManager } from "../audio";
import { tileCenter, TILE_H, TILE_W, HW, HH } from "../iso";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface CameraDeps {
  readonly BG_GAP_TILES: number;
  readonly app: Application<Renderer>;
  readonly assets: GameAssets;
  readonly audio: AudioManager;
  readonly background: Sprite;
  boundB: number;
  boundL: number;
  boundR: number;
  boundT: number;
  readonly buildFoliage: () => void;
  duskShown: boolean;
  readonly field: Field;
  readonly groundFill: TilingSprite;
  readonly growFarScenery: (toY: number) => void;
  readonly hud: Hud;
  reachB: number;
  readonly skyExtension: Sprite;
  readonly start: { col: number; row: number; };
  surroundings: SurroundingsTheme;
  readonly wantDusk: () => boolean;
  readonly world: Container<ContainerChild>;
}

export function createCamera(deps: CameraDeps) {

  // Job labels ("Plow/Plant/Harvest" pills) and the plot cursor render above the
  // field + entities so they're never hidden behind the farmer/zombie. The plow
  // selection itself is parented with the soil inside Field.
  deps.world.addChild(deps.field.labelLayer);
  deps.world.addChild(deps.field.cursor);

  // Center camera on the starting tile (pivot = that tile center) and render the
  // farm ~2.2x bigger by default. Wheel to zoom toward the cursor.
  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 3;
  const DEFAULT_ZOOM = 1.0;
  const sc = tileCenter(deps.start.col, deps.start.row);
  deps.world.pivot.set(sc.x, sc.y);
  deps.world.scale.set(DEFAULT_ZOOM);
  const REACH = 10; // tiles of grass beyond the farm the camera may show (foliage band)
  const BG_BASE_HALF = deps.assets.background.width / 2; // native half-width of the backdrop

  // Scale the hills/sky backdrop so it always spans the (possibly upgraded) farm. A
  // bigger farm reaches farther in world-x than the native 2800px art; without this
  // the camera clamp (bounded below by the backdrop width) would cut off the far
  // corners. Scaling keeps the horizon covering the whole field.
  const fitBackground = () => {
    const halfSpan = (deps.field.w - 1 + 2 * REACH) * HW + 90;
    deps.background.scale.set(Math.max(1, halfSpan / BG_BASE_HALF));
    deps.background.position.set(0, -deps.BG_GAP_TILES * TILE_H);
    fitSkyExtension();
  };

  /** Size the sky band sitting on the backdrop's top edge.
   *
   *  It used to be a full viewport tall, measured at MIN_ZOOM, because the camera was
   *  allowed to rise above the art and needed something up there to look at. It is not
   *  any more — `cameraFloor` pins the top of the view to the top of the drawn art — so
   *  the band is down to what the SEAM needs: the backdrop is scaled by a fractional
   *  factor to span the farm, and being half a pixel short at its top edge is a
   *  filler-coloured line across the sky. A few tiles, overlapping the art by one. */
  const SKY_SEAM_TILES = 4;
  const fitSkyExtension = () => {
    const top = deps.background.position.y - deps.background.height;
    deps.skyExtension.width = deps.background.width;
    deps.skyExtension.height = SKY_SEAM_TILES * TILE_H;
    deps.skyExtension.position.set(deps.background.position.x, top + TILE_H);
    fitGroundFill();
  };

  /** Size the tiled ground to cover every bit of land the camera can reveal below the
   *  horizon — the mirror of fitSkyExtension, and generous for the same reason: it is
   *  one tiling quad, and coming up short leaves a band of bare filler along an edge.
   *
   *  `tilePosition` pins the pattern to the WORLD origin rather than to the sprite,
   *  which matters twice. A Farm Size upgrade widens the backdrop and therefore moves
   *  this sprite's left edge, and without the correction the whole ground would jump
   *  sideways under the farm. And because the emitted fill uses the same lattice phase
   *  as Field.fit, anchoring both to the origin is what makes the stones outside the
   *  fence line up with the stones inside it. */
  const fitGroundFill = () => {
    if (!deps.groundFill.visible) return;
    const top = deps.background.position.y;
    const left = deps.background.position.x - deps.background.width / 2;
    deps.groundFill.width = deps.background.width;
    deps.groundFill.height = deps.app.screen.height / MIN_ZOOM + deps.BG_GAP_TILES * TILE_H;
    deps.groundFill.position.set(left, top);
    // The fill is emitted on the source 48px grid but the farm draws its own tiles
    // at TILE_W (47), so without this the two patterns are 2% out and drift apart
    // the further you get from the origin. Same ratio the objects use (objectScale).
    const scale = TILE_W / deps.assets.field.tileW;
    deps.groundFill.tileScale.set(scale);
    const pw = deps.groundFill.texture.width * scale;
    const ph = deps.groundFill.texture.height * scale;
    if (pw && ph) {
      deps.groundFill.tilePosition.set(((-left % pw) + pw) % pw, ((-top % ph) + ph) % ph);
    }
  };

  // How far out the camera may zoom. The WIDTH term stands: the world box is bounded
  // left and right by the backdrop, and past its edges there is only filler colour with
  // no sky over it, so a view wider than the box would show hills against green.
  //
  // There is deliberately no HEIGHT term. That term was the whole reason a portrait
  // phone could not zoom out: a tall, narrow viewport divided by the world's modest
  // height pinned it around 0.6 while a desktop reached 0.25 on the same farm. A view
  // taller than the box is the CLAMP's problem instead, and it solves it downward — see
  // cameraFloor.
  const minSceneZoom = () => Math.max(MIN_ZOOM, deps.app.screen.width / (deps.boundR - deps.boundL));

  // The camera box itself is declared far above, with the scatter that reads it.
  const computeBounds = () => {
    const skyTopY = deps.background.y - deps.background.height; // world y of the sky's top edge
    const grassBoundL = -((deps.field.w - 1 + 2 * REACH) * HW) - 90;
    deps.boundL = Math.max(grassBoundL, -deps.background.width / 2);
    deps.boundR = Math.min(-grassBoundL, deps.background.width / 2);
    deps.boundT = skyTopY;
    deps.boundB = (deps.field.w - 1 + REACH + (deps.field.h - 1 + REACH)) * HH + 60;
    // The coverage target, measured worst case over BOTH orientations rather than off
    // the viewport as it stands: the tallest view this screen can produce is its long
    // side, at the zoom its short side permits. A phone that rotates therefore needs no
    // new scenery at all — which is the point, because a rotate cannot grow the strip
    // and so cannot stall on one. What is left that can still move it is a desktop
    // window genuinely changing size, and there the width term keeps the strip empty.
    const shortSide = Math.min(deps.app.screen.width, deps.app.screen.height);
    const longSide = Math.max(deps.app.screen.width, deps.app.screen.height);
    const outZoom = Math.max(MIN_ZOOM, shortSide / (deps.boundR - deps.boundL));
    deps.reachB = Math.max(deps.boundB, deps.boundT + longSide / outZoom);
  };

  // Re-fit the backdrop, foliage ring, and camera bounds to the current farm size.
  // Called at startup, after a save loads (its size may be larger), and after a
  // Farm Size upgrade grows the field.
  const syncWorldToFarm = () => {
    fitBackground();
    computeBounds(); // foliage now fills the world-space camera rect, so bounds first
    deps.buildFoliage();
  };
  syncWorldToFarm();

  // Re-dress everything OUTSIDE the farm to match the applied ground skin: the
  // scatter of trees/props, the hills-and-sky backdrop, and the viewport filler
  // beyond it. The filler must stay the backdrop's own mid-hill colour so the two
  // read as one surface — at night the darkness overlay dims both by the same
  // amount, and any mismatch shows up as the hills floating over a void.
  /** Put the right horizon up: the skin's own, or its sunset variant during the
   *  hours around nightfall. The filler and the sky band travel WITH the backdrop —
   *  they are that image's own mid-hill and top-row colours, so swapping the art
   *  without them leaves the hills floating on the wrong ground.
   *
   *  A hoisted `function`, not a `const` arrow like its neighbours, and deliberately:
   *  syncEnvironment() is CALLED during startup well above this line, and it re-dresses
   *  the backdrop when the clock has crossed the dusk boundary. That is unreachable
   *  today only because the boot theme is always the dusk-less Grass (Field.climate
   *  defaults to it and the save's skin arrives later, through applySurroundings). Give
   *  the boot theme a `dusk` and an arrow here would throw on every startup during the
   *  dusk window — a temporal-dead-zone crash with nothing on screen to explain it. */
  function dressBackdrop() {
    const theme = deps.surroundings;
    const dusk = deps.wantDusk() ? theme.dusk! : null;
    deps.duskShown = !!dusk;
    deps.app.renderer.background.color = dusk?.filler ?? theme.filler;
    deps.skyExtension.tint = dusk?.sky ?? theme.sky;
    const file = dusk?.background ?? theme.background;
    void ensureBackgroundTexture(deps.assets, file).then((tex) => {
      // Bail if the skin changed, or the clock crossed the dusk boundary, while
      // this was loading — either way a later dress has already had the last word.
      if (deps.surroundings !== theme || deps.duskShown !== !!dusk) return;
      deps.background.texture = tex;
    }).catch((e) => console.warn(`[surroundings] backdrop ${file} failed`, e));
  }

  const applySurroundings = (terrain: string) => {
    const theme = surroundingsTheme(terrain);
    if (theme === deps.surroundings) return;
    deps.surroundings = theme;
    deps.buildFoliage();
    dressBackdrop();
    // Tiled ground for the land outside the farm, for themes that have one. Hidden
    // immediately on a switch rather than when the new art arrives, so changing away
    // from a textured skin cannot leave the old terrain lying under the new one.
    deps.groundFill.visible = false;
    if (theme.groundFill) {
      void ensureBackgroundTexture(deps.assets, theme.groundFill).then((tex) => {
        if (deps.surroundings !== theme) return;
        // A tiling quad samples past the texture's edge by definition; without this
        // the sampler clamps and the whole fill is one smeared row of edge pixels.
        tex.source.addressMode = "repeat";
        deps.groundFill.texture = tex;
        deps.groundFill.visible = true;
        fitGroundFill();
      }).catch((e) => console.warn(`[surroundings] fill ${theme.groundFill} failed`, e));
    }
  };
  // Fires for a Market purchase, re-applying an owned skin, AND a save load
  // restoring one. Wired after the first world sync so a callback can never run
  // before the backdrop/bounds/foliage it re-dresses exist.
  deps.field.onClimateChange = applySurroundings;
  // Cues an animated decoration reaches mid-run, played on the SFX channel like any
  // other one-shot (see objectAnimation's `sound`).
  deps.field.playAnimationSound = (file) => deps.audio.tap(file);
  applySurroundings(deps.field.climate);

  const clampZoom = () => {
    const s = Math.max(minSceneZoom(), Math.min(MAX_ZOOM, deps.world.scale.x));
    deps.world.scale.set(s);
    return s;
  };
  // Clamp one axis so the visible span [pos-based] stays within [lo,hi]; if the
  // view is larger than the box on that axis, center the box instead.
  const clampAxis = (pos: number, pivot: number, screen: number, lo: number, hi: number) => {
    const s = deps.world.scale.y; // uniform scale
    if (screen / s >= hi - lo) return screen / 2 - ((lo + hi) / 2 - pivot) * s;
    const upper = s * (pivot - lo); // keeps the near (left/top) edge >= lo
    const lower = screen - s * (hi - pivot); // keeps the far (right/bottom) edge <= hi
    return Math.min(upper, Math.max(lower, pos));
  };
  /** The camera's floor: the bottom of the world box, or as far below `boundT` as the
   *  view is tall — whichever is lower.
   *
   *  A fully zoomed-out view on a tall screen is TALLER than the box, and that surplus
   *  has to go somewhere. It all goes DOWN. Above `boundT` is the top edge of the drawn
   *  backdrop and there is nothing beyond it but flat colour, which is what a portrait
   *  phone used to be shown: `clampAxis` centres a box smaller than the view, so half
   *  the surplus went up and players could see over the sky. Below the box is more of
   *  the same land the farm sits on, which the ring is grown to cover (`reachB`).
   *
   *  Handing `clampAxis` a box exactly as tall as the view makes its centring branch
   *  work out to precisely that top pin, so the clamp needs no special case for it. */
  const cameraFloor = () => Math.max(deps.boundB, deps.boundT + deps.app.screen.height / deps.world.scale.y);
  const clampCamera = () => {
    clampZoom();
    deps.world.position.x = clampAxis(deps.world.position.x, deps.world.pivot.x, deps.app.screen.width, deps.boundL, deps.boundR);
    deps.world.position.y = clampAxis(deps.world.position.y, deps.world.pivot.y, deps.app.screen.height,
      deps.boundT, cameraFloor());
  };
  const recenter = () => {
    // The sky band is sized off the backdrop, but the ground fill under it is sized off
    // the viewport, so a rotate into portrait — the orientation that needs it — has to
    // re-cut them before the camera re-clamps.
    fitSkyExtension();
    // The camera floor is viewport-shaped, so a resize can reveal land the far strip
    // was not grown for. Extend it downward — never rebuild. Both calls are cheap and
    // idempotent, which they have to be: this runs on every resize event, and a desktop
    // window drag fires one per frame.
    computeBounds();
    deps.growFarScenery(deps.reachB);
    deps.world.position.set(deps.app.screen.width / 2, deps.app.screen.height / 2);
    clampCamera();
  };
  recenter();

  // Hold WASD to pan the farm camera. Movement is frame-rate independent and
  // screen-space based, so it feels consistent at every zoom level.
  const cameraKeys = new Set<string>();
  const isEditableTarget = (target: EventTarget | null) => {
    const el = target instanceof HTMLElement ? target : null;
    return !!el && (el.isContentEditable || el.matches("input, textarea, select"));
  };
  window.addEventListener("keydown", (e) => {
    const key = e.key.toLowerCase();
    if (!"wasd".includes(key) || e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
    if (deps.hud.el.classList.contains("tutorial")) return;
    cameraKeys.add(key);
    e.preventDefault();
  });
  window.addEventListener("keyup", (e) => cameraKeys.delete(e.key.toLowerCase()));
  window.addEventListener("blur", () => cameraKeys.clear());

  // Zoom by `factor` while keeping the world point under (sx,sy) — a screen-space
  // pixel — fixed. Shared by mouse-wheel (desktop) and pinch (touch) so both zoom
  // toward the pointer/pinch-midpoint identically.
  const zoomAt = (sx: number, sy: number, factor: number) => {
    const cursor = new Point(sx, sy);
    const before = deps.world.toLocal(cursor);
    const ns = Math.max(minSceneZoom(), Math.min(MAX_ZOOM, deps.world.scale.x * factor));
    deps.world.scale.set(ns);
    deps.world.position.set(
      cursor.x - (before.x - deps.world.pivot.x) * ns,
      cursor.y - (before.y - deps.world.pivot.y) * ns
    );
    clampCamera(); // don't let zoom-out reveal above the sky
  };

  return { syncWorldToFarm, dressBackdrop, clampCamera, recenter, cameraKeys, zoomAt };
}
