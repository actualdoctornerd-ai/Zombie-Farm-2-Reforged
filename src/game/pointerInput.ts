// Farm pointer input: press, drag, pinch and release on the stage (mouse and touch),
// routing each gesture to the active tool, plus the recovery paths for lost pointer-ups
// (window pointerup, pointercancel, blur, visibilitychange).

import { msg as trMsg, t as tr } from "../i18n";
import { Application, Container, FederatedPointerEvent, Point, type Renderer, type ContainerChild } from "pixi.js";
import { PlaceableDef } from "../assets";
import { Field, CropConfig, OBJECT_WASH_MOVE, OBJECT_WASH_STORE } from "../Field";
import { WalkController } from "../WalkController";
import { ZombieField } from "../zombie/ZombieField";
import { Hud, type Mode } from "../hud";
import { JobSystem } from "../JobSystem";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import { EconomyClient } from "../net/economy";
import { TutorialController } from "../tutorial/TutorialController";
import { captureTouchPointer, gestureMoved, isDeferredTouchMode, isOutsideFarmPanGesture, isTouchPointer, isSelectTapGesture, plotOwnsObjectTap, shouldRecoverTouchPointerUp } from "../touchInput";
import { sampleStrokeSegment, type HarvestTarget } from "../harvestStroke";
import type { CancelTarget } from "../cancelStroke";
import type { ZombieUnit } from "../zombie/ZombieUnit";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface PointerInputDeps {
  activePotId: string | null;
  readonly app: Application<Renderer>;
  readonly audio: AudioManager;
  readonly beginCancelStroke: (x: number, y: number) => void;
  readonly beginHarvestStroke: (x: number, y: number) => void;
  readonly beginInstaGrowStroke: (x: number, y: number) => void;
  readonly beginPlowStroke: (col: number, row: number, x: number, y: number) => boolean;
  readonly beginWorldLongPress: (wx: number, wy: number, pointerId: number) => void;
  readonly canStoreObject: (id: string, def: PlaceableDef) => boolean;
  readonly cancelPointerGesture: () => void;
  readonly cancelStrokeActive: boolean;
  cancelStrokeCandidate: CancelTarget | null;
  readonly cancelStrokeLast: Point;
  readonly cancelTargetAtGlobal: (x: number, y: number) => CancelTarget | null;
  readonly cancelZombieLongPress: () => void;
  readonly carrying: { id: string; def: PlaceableDef; turn: number } | null;
  readonly carryingPlot: { oc: number; or: number } | null;
  readonly clampCamera: () => void;
  readonly clearCancelStroke: () => void;
  readonly clearHarvestStroke: () => void;
  readonly clearInstaGrowStroke: () => void;
  readonly clearPlowStroke: () => void;
  readonly clearTouchToolStroke: () => void;
  readonly collectCancelStrokeSegment: (x: number, y: number) => void;
  readonly collectHarvestStrokeSegment: (x: number, y: number) => void;
  readonly collectInstaGrowStrokeSegment: (x: number, y: number) => void;
  readonly collectPlowStrokeSegment: (x: number, y: number) => void;
  readonly commitTouchCancelStroke: () => void;
  readonly commitTouchHarvestStroke: () => void;
  readonly commitTouchInstaGrowStroke: () => void;
  readonly commitTouchPlowStroke: () => void;
  readonly commitTouchToolStroke: () => void;
  dragging: boolean;
  readonly economy: EconomyClient | null;
  readonly enqueueHarvestTarget: (target: HarvestTarget) => boolean;
  readonly enqueueTool: (col: number, row: number) => boolean;
  readonly field: Field;
  readonly floatText: (x: number, y: number, msg: string, delay?: number) => void;
  readonly harvestStrokeActive: boolean;
  harvestStrokeCandidate: HarvestTarget | null;
  readonly harvestStrokeLast: Point;
  readonly harvestTargetAt: (globalX: number, globalY: number) => HarvestTarget | null;
  hoveredCrop: { col: number; row: number; wx: number; wy: number; x: number; y: number } | null;
  readonly hud: Hud;
  readonly inspectZombie: (zu: NonNullable<ReturnType<(wx: number, wy: number) => ZombieUnit | null>>) => void;
  readonly instaGrowStrokeActive: boolean;
  readonly jobs: JobSystem;
  readonly last: Point;
  lastPlot: string;
  moved: boolean;
  readonly openMemorialFor: (objId: string, objDef: PlaceableDef) => void;
  readonly openObjectActionsFor: (oid: string, def: PlaceableDef) => void;
  readonly performEditTap: (mode: Mode, col: number, row: number, wx: number, wy: number) => void;
  readonly placeTurn: number;
  readonly plantStrokeLast: Point;
  readonly plowStrokeAnchor: { oc: number; or: number } | null;
  readonly plowStrokeTargets: { oc: number; or: number }[];
  pressMaxDistance: number;
  pressPointerId: number;
  pressPointerType: string;
  readonly pressStart: Point;
  readonly raidActive: boolean;
  readonly recordPause: (reason: string) => void;
  readonly recordTouchPlantTile: (col: number, row: number) => void;
  readonly saveManager: SaveManager;
  readonly tapFarmer: (wx: number, wy: number) => boolean;
  temporaryPanGesture: boolean;
  readonly tileAt: (e: FederatedPointerEvent) => { col: number; row: number; wx: number; wy: number; };
  readonly tileAtGlobal: (x: number, y: number) => { col: number; row: number; };
  readonly tileKey: (col: number, row: number) => string;
  readonly toWorld: (e: FederatedPointerEvent) => Point;
  readonly touchGestureTiles: { col: number; row: number }[];
  touchOutsideFarmPan: boolean;
  readonly touchPinch: boolean;
  touchSelectStartTile: { col: number; row: number } | null;
  touchToolStartTile: { col: number; row: number } | null;
  readonly tutorial: TutorialController;
  readonly visiting: boolean;
  readonly walk: WalkController;
  readonly world: Container<ContainerChild>;
  zombieLongPressActivated: boolean;
  readonly zombies: ZombieField;
}

export function createPointerInput(deps: PointerInputDeps) {

  deps.app.stage.on("pointerdown", (e: FederatedPointerEvent) => {
    if (deps.raidActive) return; // farm input is inert during a live raid
    if (deps.economy && !deps.economy.available) {
      // Name the cause. "reconnect to continue" on its own sends players chasing a
      // network problem they don't have.
      const why = deps.economy.unavailableReason;
      deps.hud.showToast(trMsg`Gameplay paused (${why}) — reconnect to continue.`);
      console.warn(`[zf] tap while paused: ${why}`);
      // The tap path can be the FIRST place a pause is noticed: several branches set
      // `paused` without emitting onGameplayUnavailable (a 409 rebase, a bootstrap
      // that says the writer moved). recordPause dedupes, so tapping repeatedly on a
      // dead farm still leaves exactly one entry.
      deps.recordPause("tap_while_paused");
      // A tap on a dead farm is the clearest evidence a stall is live, and the worst
      // moment to sit out the rest of a 60-second backoff. Pull the next attempt
      // forward instead of only reporting the pause.
      deps.economy.nudgeRecovery();
      return;
    }
    if (deps.touchPinch) return; // a pinch is in progress; ignore extra finger-downs
    if (isTouchPointer(e.pointerType) && !e.isPrimary) return;
    const touch = isTouchPointer(e.pointerType);
    // The tap immediately collapses the mobile HUD, which changes the DOM under
    // the finger. Keep Android's release routed to the canvas so endDrag can open
    // the plot's plant/crop panel instead of silently losing pointer-up.
    captureTouchPointer(deps.app.canvas, e.pointerId, e.pointerType);
    deps.pressPointerType = e.pointerType;
    deps.pressPointerId = e.pointerId;
    deps.pressMaxDistance = 0;
    deps.touchSelectStartTile = null;
    deps.touchToolStartTile = null;
    deps.touchOutsideFarmPan = false;
    deps.cancelZombieLongPress();
    deps.zombieLongPressActivated = false;
    deps.clearHarvestStroke();
    deps.clearPlowStroke();
    deps.clearInstaGrowStroke();
    deps.clearCancelStroke();
    deps.pressStart.copyFrom(e.global);
    deps.clearTouchToolStroke();
    if (deps.visiting) {
      // Read-only visit: no tools, no editing. Only start a camera pan; a tap
      // (pan that doesn't move) resolves to walk / inspect in endDrag below.
      if (e.button === 2) return;
      deps.dragging = true;
      deps.moved = false;
      deps.last.copyFrom(e.global);
      if (touch) {
        const w = deps.toWorld(e);
        deps.beginWorldLongPress(w.x, w.y, e.pointerId);
      }
      return;
    }
    if (e.button === 2) {
      // Right-click opens the tool menu (see the contextmenu handler below, which
      // fires after this one and knows the client coordinates). Here it only has
      // to make sure the press never starts a pan or a tool stroke.
      deps.dragging = false;
      return;
    }
    // Middle mouse pans the camera whatever tool is equipped — build, plow, move,
    // place — so a long placement session never has to drop its tool just to look
    // around. It rides the same temporary-pan gesture as the hand tool: no tool
    // stroke starts, and the release ends it without acting (see onPointerUp).
    if (e.button === 1 || deps.hud.isTemporaryPanning) {
      deps.temporaryPanGesture = true;
      deps.dragging = true;
      deps.moved = false;
      deps.last.copyFrom(e.global);
      return;
    }
    const { col, row, wx, wy } = deps.tileAt(e);
    if (touch && deps.hud.mode === "plant") deps.touchToolStartTile = { col, row };
    deps.touchOutsideFarmPan = isOutsideFarmPanGesture(
      e.pointerType,
      deps.hud.mode,
      deps.field.inBounds(col, row),
    );
    // Tutorial world gate: while the guided tutorial is active, freeze every farm
    // tap except the current beat's target plot (so nothing collapses the menu or
    // acts out of turn). Menu/narrative beats freeze the farm's TAPS entirely, but the
    // camera stays free: a press anywhere else is a plain pan, never a tool action.
    if (deps.tutorial.active && !deps.tutorial.allowsTile(col, row)) {
      deps.temporaryPanGesture = true;
      deps.touchOutsideFarmPan = true; // lets the move handler pan whatever tool is equipped
      deps.dragging = true;
      deps.moved = false;
      deps.last.copyFrom(e.global);
      return;
    }
    deps.hud.collapse(); // any tap on the field collapses the bars into the corner fab
    // Plow remains equipped after making a plot. On touch, tapping that newly
    // plantable soil is selection intent: return to the Multi-tool so pointer-up
    // opens the same left-side Plants/Zombies picker as a desktop click.
    if (touch && deps.hud.mode === "till" && deps.field.canPlant(col, row)) deps.hud.setMode("walk");
    if (touch && deps.hud.mode === "walk") deps.touchSelectStartTile = { col, row };
    if (deps.hud.mode === "walk") {
      deps.harvestStrokeCandidate = deps.harvestTargetAt(e.global.x, e.global.y);
      deps.harvestStrokeLast.copyFrom(e.global);
    }
    if (touch && deps.hud.mode === "walk") deps.beginWorldLongPress(wx, wy, e.pointerId);
    if (deps.hud.mode === "instagrow") {
      deps.dragging = true;
      deps.moved = false;
      deps.last.copyFrom(e.global);
      deps.beginInstaGrowStroke(e.global.x, e.global.y);
      return;
    }
    if (isDeferredTouchMode(deps.hud.mode)) {
      if (touch) {
        // Wait for pointer-up. A second finger may still convert this tap into a
        // pinch, and none of these actions are safely reversible.
        deps.dragging = true;
        deps.moved = false;
        deps.last.copyFrom(e.global);
      } else {
        deps.performEditTap(deps.hud.mode, col, row, wx, wy);
        deps.dragging = false;
      }
      return;
    }
    // Press on a queued action: a plain click still toggles it off (mouse cancels
    // immediately, touch resolves the tap in endDrag), and dragging from it erases
    // every queued job the stroke crosses instead of starting a pan/paint stroke.
    const cancelCandidate = deps.cancelTargetAtGlobal(e.global.x, e.global.y);
    if (cancelCandidate) {
      deps.cancelStrokeCandidate = cancelCandidate;
      deps.cancelStrokeLast.copyFrom(e.global);
      deps.dragging = true;
      deps.moved = false;
      deps.last.copyFrom(e.global);
      if (!touch) deps.beginCancelStroke(e.global.x, e.global.y);
      return;
    }
    if (deps.hud.mode === "till") {
      deps.dragging = true;
      deps.moved = false;
      deps.last.copyFrom(e.global);
      if (!deps.touchOutsideFarmPan) deps.beginPlowStroke(col, row, e.global.x, e.global.y);
      return;
    }
    deps.dragging = true;
    deps.moved = false;
    deps.last.copyFrom(e.global);
    // The drag-paint stroke starts here, so interpolation has somewhere to measure
    // its first segment from.
    deps.plantStrokeLast.copyFrom(e.global);
    if (deps.hud.mode !== "walk") {
      // Plant preserves immediate mouse click/drag painting. Touch waits for either a
      // confirmed tap or movement beyond its larger finger-jitter threshold.
      if (!touch) deps.enqueueTool(col, row);
      deps.lastPlot = touch ? "" : deps.tileKey(col, row);
    }
  });
  deps.app.stage.on("pointermove", (e: FederatedPointerEvent) => {
    if (deps.raidActive) { deps.hoveredCrop = null; deps.hud.showCropHover(null); return; }
    if (deps.touchPinch) return; // pinch owns the gesture; skip pan/cursor updates
    if (deps.dragging && e.pointerId === deps.pressPointerId) {
      deps.pressMaxDistance = Math.max(
        deps.pressMaxDistance,
        Math.hypot(e.global.x - deps.pressStart.x, e.global.y - deps.pressStart.y),
      );
      if (!deps.moved) deps.moved = gestureMoved(deps.pressStart.x, deps.pressStart.y, e.global.x, e.global.y, deps.pressPointerType);
      if (deps.moved) deps.cancelZombieLongPress();
      if (deps.moved && !deps.harvestStrokeActive && deps.harvestStrokeCandidate && deps.hud.mode === "walk" &&
          !deps.temporaryPanGesture) deps.beginHarvestStroke(e.global.x, e.global.y);
      // A touch drag that began on a queued action becomes a cancel stroke once it
      // moves (mouse strokes are already active from pointerdown).
      if (deps.moved && !deps.cancelStrokeActive && deps.cancelStrokeCandidate)
        deps.beginCancelStroke(e.global.x, e.global.y);
    }
    if (deps.harvestStrokeActive) {
      deps.collectHarvestStrokeSegment(e.global.x, e.global.y);
      deps.hoveredCrop = null;
      deps.hud.showCropHover(null);
      deps.field.hideCursor();
      return;
    }
    if (deps.cancelStrokeActive) {
      deps.collectCancelStrokeSegment(e.global.x, e.global.y);
      deps.hoveredCrop = null;
      deps.hud.showCropHover(null);
      deps.field.hideCursor();
      return;
    }
    if (deps.visiting) {
      // Read-only visit: drag pans the camera; no tool cursors are ever shown.
      // An idle mouse still gets the crop/tree hover, the same look a visitor
      // would take at their own field. It reads state and changes nothing.
      if (deps.dragging) {
        deps.hoveredCrop = null;
        deps.hud.showCropHover(null);
        const dx = e.global.x - deps.last.x;
        const dy = e.global.y - deps.last.y;
        if (deps.moved) {
          deps.world.position.x += dx;
          deps.world.position.y += dy;
          deps.clampCamera();
        }
        deps.last.copyFrom(e.global);
      } else if (!isTouchPointer(e.pointerType)) {
        const { col, row, wx, wy } = deps.tileAt(e);
        deps.hoveredCrop = { col, row, wx, wy, x: e.global.x, y: e.global.y };
        deps.hud.showCropHover(
          deps.field.cropInfoAt(col, row) ?? deps.field.treeInfoAtPoint(wx, wy),
          e.global.x,
          e.global.y,
        );
      } else {
        deps.hoveredCrop = null;
        deps.hud.showCropHover(null);
      }
      return;
    }
    // A temporary pan (middle mouse, the hand tool, a tutorial-frozen press) moves the
    // camera before any tool branch below can claim the drag — place/move/remove
    // would otherwise return early and the press would do nothing at all.
    if (deps.temporaryPanGesture && deps.dragging) {
      deps.hoveredCrop = null;
      deps.hud.showCropHover(null);
      if (deps.moved) {
        deps.world.position.x += e.global.x - deps.last.x;
        deps.world.position.y += e.global.y - deps.last.y;
        deps.clampCamera();
      }
      deps.last.copyFrom(e.global);
      return;
    }
    const { col, row, wx, wy } = deps.tileAt(e);
    if (!deps.dragging && deps.hud.mode === "walk" && !isTouchPointer(e.pointerType)) {
      deps.hoveredCrop = { col, row, wx, wy, x: e.global.x, y: e.global.y };
      deps.hud.showCropHover(
        deps.field.cropInfoAt(col, row) ?? deps.field.treeInfoAtPoint(wx, wy),
        e.global.x,
        e.global.y,
      );
    } else {
      deps.hoveredCrop = null;
      deps.hud.showCropHover(null);
    }
    if (deps.hud.mode === "place" && deps.hud.placing) {
      deps.field.setObjectCursor(deps.hud.placing, col, row, undefined, deps.placeTurn); // ghost follows the cursor
      return;
    }
    if (deps.hud.mode === "move") {
      if (deps.carrying) {
        // Over the shed, the drop shelves what is in hand rather than placing it
        // (see handleMoveTap). Say so: wash the shed green and drop the ghost, so
        // the gesture announces itself instead of having to be discovered.
        const shed = deps.field.shedId();
        const overShed = !!shed && shed !== deps.carrying.id &&
          deps.field.objectAtPoint(wx, wy, deps.carrying.id) === shed &&
          deps.canStoreObject(deps.carrying.id, deps.carrying.def);
        deps.field.setObjectHighlight(overShed ? shed : null, OBJECT_WASH_STORE);
        if (overShed) { deps.field.hideObjectCursor(); deps.field.hideCursor(); }
        else deps.field.setObjectCursor(deps.carrying.def, col, row, deps.carrying.id, deps.carrying.turn);
      }
      else if (deps.carryingPlot) {
        deps.field.setObjectHighlight(null, OBJECT_WASH_MOVE);
        deps.field.setPlotMoveCursor(col, row, deps.carryingPlot.oc, deps.carryingPlot.or);
      }
      else {
        // Show exactly which sprite the Move tap will pick up. Placeable hitboxes
        // follow their art (which can extend well beyond the footprint), so this
        // wash makes a large target obvious before the player commits to it.
        const id = deps.field.objectAtPoint(wx, wy);
        deps.field.setObjectHighlight(id, OBJECT_WASH_MOVE);
        if (id) deps.field.hideCursor();
        else deps.field.hideObjectCursor();
      }
      return;
    }
    if (deps.hud.mode === "store") {
      // Wash the object a tap would shelve; bare ground and plots show nothing.
      deps.field.hideCursor();
      deps.field.setObjectHighlight(deps.field.objectAtPoint(wx, wy), OBJECT_WASH_STORE);
      return;
    }
    if (deps.hud.mode === "remove") {
      // Highlight the object under the pointer; else show the red plot cursor.
      const id = deps.field.objectAtPoint(wx, wy);
      deps.field.setObjectHighlight(id);
      if (id) deps.field.hideCursor();
      else deps.field.setCursor(col, row, "remove");
      return;
    }
    if (deps.instaGrowStrokeActive && deps.dragging)
      deps.collectInstaGrowStrokeSegment(e.global.x, e.global.y);
    if (deps.hud.mode === "instagrow" || deps.instaGrowStrokeActive) {
      const id = deps.field.objectAtPoint(wx, wy);
      const selectedPot = id && deps.field.objectDefOf(id)?.zombiePot ? deps.zombies.potFor(id) : null;
      const isActivePot = !!selectedPot?.busy && !selectedPot.ready;
      deps.field.setObjectHighlight(isActivePot ? id : null);
      if (isActivePot) {
        deps.field.hideCursor();
        return;
      }
      deps.field.setCursor(col, row, "grow"); // green over a growing crop, red otherwise
      return;
    }
    if (deps.dragging) {
      if (deps.hud.mode === "walk" || deps.touchOutsideFarmPan) {
        const dx = e.global.x - deps.last.x;
        const dy = e.global.y - deps.last.y;
        if (deps.moved) {
          deps.world.position.x += dx;
          deps.world.position.y += dy;
          deps.clampCamera(); // block panning above the sky
        }
        deps.last.copyFrom(e.global);
      } else if (deps.hud.mode === "till" && deps.plowStrokeAnchor) {
        deps.collectPlowStrokeSegment(e.global.x, e.global.y);
        deps.field.setCursor(col, row, "till");
        return;
      } else if (deps.hud.mode === "plant" && deps.moved) {
        // Drag-paint plants across the field. Touch records the stroke and commits
        // on finger-up; mouse queues each new tile immediately.
        //
        // INTERPOLATED, like the plow and harvest strokes. Reading only the raw
        // pointermove positions meant a swipe fast enough to travel more than a plot
        // between two events planted neither of them — and a gesture is fastest in
        // its MIDDLE, which is exactly where players reported a handful of plots
        // being left behind while the ends of the drag came out fine.
        for (const point of sampleStrokeSegment(deps.plantStrokeLast, { x: e.global.x, y: e.global.y })) {
          const tile = deps.tileAtGlobal(point.x, point.y);
          const tk = deps.tileKey(tile.col, tile.row);
          if (tk === deps.lastPlot) continue;
          if (isTouchPointer(deps.pressPointerType)) {
            if (!deps.touchGestureTiles.length && deps.touchToolStartTile)
              deps.recordTouchPlantTile(deps.touchToolStartTile.col, deps.touchToolStartTile.row);
            deps.recordTouchPlantTile(tile.col, tile.row);
          }
          else deps.enqueueTool(tile.col, tile.row);
          deps.lastPlot = tk;
        }
        deps.plantStrokeLast.set(e.global.x, e.global.y);
      }
    }
    const tool = deps.hud.mode === "till" || deps.hud.mode === "plant" ? deps.hud.mode : null;
    deps.field.setCursor(col, row, tool);
  });
  // Middle mouse is a camera pan (see pointerdown); without this the browser starts
  // its own autoscroll on the same press.
  deps.app.canvas.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
  deps.app.canvas.addEventListener("pointerleave", () => {
    deps.hoveredCrop = null;
    deps.hud.showCropHover(null);
  });
  const endDrag = (e: FederatedPointerEvent) => {
    const selectTap = deps.hud.mode === "walk" &&
      isSelectTapGesture(deps.pressPointerType, deps.moved, deps.pressMaxDistance);
    if (deps.dragging && (!deps.moved || selectTap)) {
      const released = deps.tileAt(e);
      // A touch tap targets the plot beneath initial contact. This prevents normal
      // finger wobble from resolving the release just beyond an isometric edge.
      const startPlot = deps.touchSelectStartTile
        ? deps.field.plotOriginAt(deps.touchSelectStartTile.col, deps.touchSelectStartTile.row)
        : null;
      const col = startPlot ? deps.touchSelectStartTile!.col : released.col;
      const row = startPlot ? deps.touchSelectStartTile!.row : released.row;
      const { wx, wy } = released;
      if (isTouchPointer(deps.pressPointerType)) {
        // Match desktop's queued-action toggle, but only after this is known to be
        // a tap so the first finger of a pinch cannot cancel unrelated work.
        if (deps.jobs.cancelAtTile(col, row)) {
          deps.dragging = false;
          deps.lastPlot = "";
          return;
        }
        const queuedObjId = deps.field.objectAtPoint(wx, wy);
        if (queuedObjId && deps.jobs.cancelObject(queuedObjId)) {
          deps.dragging = false;
          deps.lastPlot = "";
          return;
        }
        if (isDeferredTouchMode(deps.hud.mode)) {
          deps.performEditTap(deps.hud.mode, col, row, wx, wy);
          deps.dragging = false;
          deps.lastPlot = "";
          return;
        }
        if (deps.hud.mode === "till" || deps.hud.mode === "plant") {
          const mode = deps.hud.mode;
          if (deps.enqueueTool(col, row)) {
            deps.dragging = false;
            deps.lastPlot = "";
            return;
          }
          // A finger tap on already-plowed soil used to disappear while Plow was
          // equipped (especially noticeable immediately after the tutorial). A
          // failed Plow tap on plantable soil is selection intent: return to the
          // Multi-tool and fall through to the normal crop picker below.
          if (mode === "till" && deps.field.canPlant(col, row)) deps.hud.setMode("walk");
          else {
            deps.dragging = false;
            deps.lastPlot = "";
            return;
          }
        }
      }
      if (deps.hud.mode === "walk") {
        // Select tool: clicking an owned zombie inspects it; the storage shed opens
        // Storage; a ripe fruit tree harvests for gold; else it's tile-based (same
        // clickbox as Plow) — ripe plot -> harvest; tilled plot -> plant picker;
        // spent plot -> re-till; else free-roam when idle.
        // A mouse resolves the zombie first; a finger cannot. A zombie's sprite
        // covers the plots drawn behind it, so on touch the tile keeps the tap and
        // the zombie is reached by press-and-hold instead. That only applies where
        // the tile actually wants the tap: when nothing beneath claims it, the
        // cascade below falls through to the zombie so open ground needs no hold.
        const zu = isTouchPointer(deps.pressPointerType) ? null : deps.zombies.pick(wx, wy);
        if (zu) {
          deps.inspectZombie(zu);
          deps.dragging = false;
          deps.lastPlot = "";
          return;
        }
        if (!isTouchPointer(deps.pressPointerType) && deps.tapFarmer(wx, wy)) {
          deps.dragging = false;
          deps.lastPlot = "";
          return;
        }
        deps.zombies.clearSelection();
        if (deps.visiting) {
          // Read-only visit: looking is allowed, touching is not. A planted plot
          // (growing OR ripe: nothing here can harvest it) and a fruit tree open the
          // same info popup they do at home, minus the Insta-Grow row. On touch the
          // plot keeps the tap over a zombie exactly as at home, and bare ground
          // falls through to the zombie so no hold is needed there. Anything else
          // just free-roams the visitor's avatar: no harvest/plant/store/object
          // actions on their farm.
          if (deps.field.hasCrop(col, row)) {
            deps.hud.openCropInfo(() => deps.field.cropInfoAt(col, row), { readOnly: true });
          } else if (deps.field.treeInfoAtPoint(wx, wy)) {
            deps.hud.openCropInfo(() => {
              const t = deps.field.treeInfoAtPoint(wx, wy);
              return t ? { ...t, isZombie: false } : null;
            }, { readOnly: true });
          } else {
            const bare = isTouchPointer(deps.pressPointerType) ? deps.zombies.pick(wx, wy) : null;
            if (bare) deps.inspectZombie(bare);
            else if (!deps.jobs.busy) deps.walk.goToPoint(wx, wy);
          }
          deps.dragging = false;
          deps.lastPlot = "";
          return;
        }
        // A plot owns a normal touch tap even when an item's sprite covers it.
        // Holding still targets that item through beginWorldLongPress().
        const touchPlot = plotOwnsObjectTap(deps.pressPointerType, !!deps.field.plotOriginAt(col, row));
        const objId = touchPlot ? null : deps.field.objectAtPoint(wx, wy);
        const objDef = objId ? deps.field.objectDefOf(objId) : null;
        // Signature decor (Liberty Bell, Gnome King, …) plays its own tap sound.
        if (objDef?.tapSound) deps.audio.tap(objDef.tapSound);
        // Tap-played decor: the Parrot flaps and squawks, the Box o' Lantern pops.
        if (objId) deps.field.triggerObjectAnimation(objId);
        if (objId && objDef && objDef.storageSlots) {
          deps.hud.openStorage();
        } else if (objId && objDef && objDef.memorial) {
          deps.openMemorialFor(objId, objDef); // who this statue remembers, or the graveyard
        } else if (objId && objDef && objDef.zombieStorage) {
          deps.hud.openMausoleum(); // the Mausoleum's storage slots
        } else if (objId && objDef && objDef.zombiePatch) {
          // Tap the Zombie Patch: call all zombies to nap, or wake them.
          const napping = deps.zombies.toggleGather(deps.field.patchRestTiles());
          const wp = deps.field.objectWorkPoint(objId);
          deps.saveManager.flushCritical();
          if (wp) deps.floatText(wp.x, wp.y - 24, napping ? tr("Zzz…") : tr("Awake!"));
        } else if (objId && objDef && objDef.zombiePot) {
          deps.activePotId = objId;
          deps.hud.openCombiner(); // pick two zombies to combine, or collect a finished one
        } else if (objId && deps.field.isObjectReady(objId)) {
          deps.enqueueHarvestTarget({ kind: "tree", instanceId: objId });
        } else if (objId && objDef) {
          // A placed decoration/tree/Pet Pen: Move / Rotate / Store / Sell popup.
          deps.openObjectActionsFor(objId, objDef);
        } else if (deps.field.isRipe(col, row)) {
          const origin = deps.field.plotOriginAt(col, row);
          if (origin) deps.enqueueHarvestTarget({
            kind: "plot", oc: origin.oc, or: origin.or,
            isZombie: deps.field.ripeZombieAt(col, row),
          });
        } else if (deps.field.hasCrop(col, row)) {
          // Still-growing crop/zombie (not ripe yet): show its type + time left
          // (re-read on the popup's timer so the countdown ticks live) plus a button
          // to equip the Insta-Grow tool (or buy it when none are owned).
          deps.hud.openCropInfo(() => deps.field.cropInfoAt(col, row));
        } else if (deps.field.canPlant(col, row)) {
          const onPick = (cfg: CropConfig) => {
            deps.hud.setPlanting(cfg); // keep planting this crop on further taps
            deps.jobs.enqueue("plant", col, row, cfg);
            // ...unless that was the last ticket for a ticket zombie.
            if (cfg.ticket && deps.jobs.ticketsFree(cfg.ticket) < 1) deps.hud.setPlanting(null);
          };
          // During the tutorial's plant beats, constrain the menu to the beat's own crop.
          const lockedKey = deps.tutorial.lockedPlantKey(col, row);
          if (lockedKey) deps.hud.openPlantMenu(onPick, { onlyKey: lockedKey });
          else deps.hud.openPlantMenu(onPick);
        } else if (deps.field.isSpent(col, row)) {
          const origin = deps.field.plotOriginAt(col, row);
          if (origin) deps.enqueueHarvestTarget({ kind: "replow", oc: origin.oc, or: origin.or });
        } else {
          // Nothing on this tile claimed the tap. On touch that makes an
          // overlapping zombie the obvious target, so away from plots it takes a
          // plain tap and the hold gesture is never needed.
          const bare = isTouchPointer(deps.pressPointerType) ? deps.zombies.pick(wx, wy) : null;
          if (bare) deps.inspectZombie(bare);
          else if (deps.tapFarmer(wx, wy)) { /* lantern toggled */ }
          else if (!deps.jobs.busy) deps.walk.goToPoint(wx, wy); // free-roam only when idle
        }
      } else if (deps.hud.mode === "plant" && !deps.field.canPlant(col, row)) {
        deps.hud.setPlanting(null); // tapped anything but plantable ground -> back to select
      }
    }
    deps.dragging = false;
    deps.lastPlot = "";
  };
  const onPointerUp = (e: FederatedPointerEvent) => {
    // During/after a pinch, dragging was cleared so endDrag fires no stray tap.
    if (deps.touchPinch) return;
    if (deps.pressPointerId !== -1 && e.pointerId !== deps.pressPointerId) return;
    deps.cancelZombieLongPress();
    if (deps.zombieLongPressActivated) {
      deps.zombieLongPressActivated = false;
      deps.dragging = false;
      deps.moved = false;
      deps.lastPlot = "";
      deps.pressPointerId = -1;
      deps.clearTouchToolStroke();
      deps.clearHarvestStroke();
      deps.clearPlowStroke();
      deps.clearCancelStroke();
      return;
    }
    if (deps.temporaryPanGesture) {
      deps.temporaryPanGesture = false;
      deps.touchOutsideFarmPan = false;
      deps.dragging = false;
      deps.moved = false;
      deps.lastPlot = "";
      deps.pressPointerId = -1;
      deps.clearHarvestStroke();
      deps.clearPlowStroke();
      return;
    }
    if (deps.cancelStrokeActive) {
      deps.collectCancelStrokeSegment(e.global.x, e.global.y);
      if (isTouchPointer(deps.pressPointerType)) deps.commitTouchCancelStroke();
      else deps.clearCancelStroke();
      deps.dragging = false;
      deps.moved = false;
      deps.lastPlot = "";
      deps.pressPointerId = -1;
      deps.touchOutsideFarmPan = false;
      deps.touchSelectStartTile = null;
      deps.field.hideCursor();
      deps.clearTouchToolStroke();
      deps.clearHarvestStroke();
      deps.clearPlowStroke();
      return;
    }
    if (deps.instaGrowStrokeActive) {
      deps.collectInstaGrowStrokeSegment(e.global.x, e.global.y);
      if (isTouchPointer(deps.pressPointerType)) deps.commitTouchInstaGrowStroke();
      else deps.clearInstaGrowStroke();
      deps.dragging = false;
      deps.moved = false;
      deps.lastPlot = "";
      deps.pressPointerId = -1;
      deps.field.hideCursor();
      deps.field.setObjectHighlight(null);
      deps.clearTouchToolStroke();
      deps.clearHarvestStroke();
      deps.clearPlowStroke();
      return;
    }
    if (deps.dragging && deps.hud.mode === "till" && deps.plowStrokeTargets.length) {
      deps.collectPlowStrokeSegment(e.global.x, e.global.y);
      if (isTouchPointer(deps.pressPointerType)) deps.commitTouchPlowStroke();
      else deps.clearPlowStroke();
      deps.dragging = false;
      deps.moved = false;
      deps.lastPlot = "";
      deps.pressPointerId = -1;
      deps.touchOutsideFarmPan = false;
      deps.clearTouchToolStroke();
      deps.clearHarvestStroke();
      return;
    }
    if (deps.harvestStrokeActive) {
      deps.collectHarvestStrokeSegment(e.global.x, e.global.y);
      if (isTouchPointer(deps.pressPointerType)) deps.commitTouchHarvestStroke();
      else deps.clearHarvestStroke();
      deps.dragging = false;
      deps.moved = false;
      deps.lastPlot = "";
      deps.pressPointerId = -1;
      deps.touchOutsideFarmPan = false;
      deps.touchSelectStartTile = null;
      deps.clearTouchToolStroke();
      return;
    }
    if (deps.dragging && deps.moved && !deps.touchOutsideFarmPan && isTouchPointer(deps.pressPointerType) &&
        deps.hud.mode === "plant") {
      deps.commitTouchToolStroke();
    }
    endDrag(e);
    deps.pressPointerId = -1;
    deps.touchOutsideFarmPan = false;
    deps.touchSelectStartTile = null;
    deps.clearTouchToolStroke();
    deps.clearHarvestStroke();
    deps.clearPlowStroke();
    deps.clearInstaGrowStroke();
    deps.clearCancelStroke();
  };
  deps.app.stage.on("pointerup", onPointerUp);
  deps.app.stage.on("pointerupoutside", onPointerUp);
  // Some Android browsers emit the native release but lose Pixi's federated
  // pointer-up when collapsing the HUD changes the DOM beneath the finger. Wait
  // until native propagation is complete, then finish any touch gesture Pixi did
  // not already finish. Select taps intentionally resolve from pressStart: that
  // is the stable plowed plot the player actually touched.
  window.addEventListener("pointerup", (e: PointerEvent) => {
    if (!shouldRecoverTouchPointerUp(deps.pressPointerId, e.pointerId, e.pointerType)) return;
    const pointerId = e.pointerId;
    setTimeout(() => {
      if (!shouldRecoverTouchPointerUp(deps.pressPointerId, pointerId, "touch")) return;
      onPointerUp({ pointerId, global: deps.pressStart } as FederatedPointerEvent);
    }, 0);
  });
  deps.app.stage.on("pointercancel", deps.cancelPointerGesture);
  window.addEventListener("blur", () => {
    if (deps.dragging && deps.moved && isTouchPointer(deps.pressPointerType) && deps.hud.mode === "plant")
      deps.commitTouchToolStroke();
    deps.cancelPointerGesture();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (deps.dragging && deps.moved && isTouchPointer(deps.pressPointerType) && deps.hud.mode === "plant")
        deps.commitTouchToolStroke();
      deps.cancelPointerGesture();
    }
  });
}
