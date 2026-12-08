// Gesture state and drag-paint strokes on the farm: harvest, plant, plow, insta-grow
// and cancel strokes (with their previews), pinch tracking, and tile lookup from screen
// coordinates. The pointer handlers that drive them live in game/pointerInput.ts.

import { Application, Container, FederatedPointerEvent, Graphics, Point } from "pixi.js";
import { choosePlowOrigin } from "../plowSelection";
import { Field, PLOT } from "../Field";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { JobSystem } from "../JobSystem";
import { screenToGrid, HW, HH } from "../iso";
import { TutorialController } from "../tutorial/TutorialController";
import { isTouchPointer } from "../touchInput";
import {
  appendHarvestTarget, harvestTargetKey, sampleStrokeSegment, type HarvestTarget,
} from "../harvestStroke";
import { appendInstaGrowTarget, type InstaGrowTarget } from "../instaGrowStroke";
import { appendCancelTarget, cancelTargetKey, type CancelTarget } from "../cancelStroke";
import type { Renderer, ContainerChild } from "pixi.js";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface TouchStrokesDeps {
  readonly GROW_BOOST_KEY: string;
  readonly app: Application<Renderer>;
  readonly applyInstaGrowTarget: (target: InstaGrowTarget) => boolean;
  cancelStrokeActive: boolean;
  cancelStrokeCandidate: CancelTarget | null;
  readonly clampCamera: () => void;
  dragging: boolean;
  readonly field: Field;
  harvestStrokeActive: boolean;
  harvestStrokeCandidate: HarvestTarget | null;
  readonly hud: Hud;
  instaGrowStrokeActive: boolean;
  readonly instaGrowTargetAtWorld: (col: number, row: number, wx: number, wy: number) => InstaGrowTarget | null;
  readonly jobs: JobSystem;
  lastPlot: string;
  moved: boolean;
  plowStrokeAnchor: { oc: number; or: number } | null;
  pressPointerId: number;
  readonly pressPointerType: string;
  readonly raidActive: boolean;
  readonly state: GameState;
  temporaryPanGesture: boolean;
  touchOutsideFarmPan: boolean;
  touchPinch: boolean;
  touchToolStartTile: { col: number; row: number } | null;
  readonly tutorial: TutorialController | null;
  readonly world: Container<ContainerChild>;
  zombieLongPressActivated: boolean;
  zombieLongPressTimer: ReturnType<typeof setTimeout> | null;
  readonly zoomAt: (sx: number, sy: number, factor: number) => void;
}

export function createTouchStrokes(deps: TouchStrokesDeps) {
  const last = new Point();
  const pressStart = new Point();
  const harvestStrokeLast = new Point();
  const harvestStrokeTargets: HarvestTarget[] = [];
  const harvestStrokeKeys = new Set<string>();
  const harvestStrokePreviews = new Map<string, Graphics>();
  // Plant tiles painted by the current finger gesture. Plowing uses the explicit
  // rectangle state below so a release can never also become a second plow tap.
  const touchGestureTiles: { col: number; row: number }[] = [];
  const touchGestureTileKeys = new Set<string>();
  const touchPlantPreviews = new Map<string, Graphics>();
  // Where the plant drag-paint last sampled. The stroke between two pointermove
  // events is walked tile by tile from here (see the "plant" branch of pointermove),
  // so a fast swipe cannot jump over a plot.
  const plantStrokeLast = new Point();
  const instaGrowStrokeLast = new Point();
  const instaGrowStrokeTargets: InstaGrowTarget[] = [];
  const instaGrowStrokeKeys = new Set<string>();
  const plowStrokeLast = new Point();
  const plowStrokeTargets: { oc: number; or: number }[] = [];
  const plowStrokeKeys = new Set<string>();
  const plowStrokePreviews = new Map<string, Graphics>();
  /** Every tile this stroke has already claimed for a plot.
   *
   *  On MOUSE the stroke enqueues as it goes and `Field.reserveTill` holds the ground, so
   *  nothing later in the stroke can land on top. TOUCH only collects previews and
   *  enqueues them all on finger-up, so it has no reservations to consult and needs its
   *  own record — without one, two targets could overlap, and at commit the second would
   *  be refused and vanish. It only became reachable when plowTargetAt gained its
   *  off-lattice fallback: before that every target sat on one 4-tile lattice and could
   *  not overlap by construction. */
  const plowStrokeClaimed = new Set<string>();
  const cancelStrokeLast = new Point();
  const cancelStrokeTargets: CancelTarget[] = [];
  const cancelStrokeKeys = new Set<string>();
  const cancelStrokePreviews = new Map<string, Graphics>();

  const cancelZombieLongPress = () => {
    if (deps.zombieLongPressTimer !== null) clearTimeout(deps.zombieLongPressTimer);
    deps.zombieLongPressTimer = null;
  };

  const clearTouchPlantPreview = () => {
    for (const preview of touchPlantPreviews.values()) preview.destroy();
    touchPlantPreviews.clear();
  };
  const clearTouchToolStroke = () => {
    touchGestureTiles.length = 0;
    touchGestureTileKeys.clear();
    deps.touchToolStartTile = null;
    clearTouchPlantPreview();
  };
  const clearInstaGrowStroke = () => {
    deps.instaGrowStrokeActive = false;
    instaGrowStrokeTargets.length = 0;
    instaGrowStrokeKeys.clear();
  };
  const clearHarvestStroke = () => {
    for (const preview of harvestStrokePreviews.values()) preview.destroy();
    harvestStrokePreviews.clear();
    harvestStrokeTargets.length = 0;
    harvestStrokeKeys.clear();
    deps.harvestStrokeCandidate = null;
    deps.harvestStrokeActive = false;
  };
  const clearPlowStroke = () => {
    for (const preview of plowStrokePreviews.values()) preview.destroy();
    plowStrokePreviews.clear();
    plowStrokeTargets.length = 0;
    plowStrokeKeys.clear();
    plowStrokeClaimed.clear();
    deps.plowStrokeAnchor = null;
  };
  const clearCancelStroke = () => {
    for (const preview of cancelStrokePreviews.values()) preview.destroy();
    cancelStrokePreviews.clear();
    cancelStrokeTargets.length = 0;
    cancelStrokeKeys.clear();
    deps.cancelStrokeCandidate = null;
    deps.cancelStrokeActive = false;
  };
  const recordTouchPlantTile = (col: number, row: number) => {
    const rawKey = tileKey(col, row);
    if (touchGestureTileKeys.has(rawKey)) return;
    touchGestureTileKeys.add(rawKey);
    touchGestureTiles.push({ col, row });
    if (deps.hud.mode !== "plant" || !deps.hud.planting || !deps.field.canPlant(col, row)) return;
    const origin = deps.field.plotOriginAt(col, row);
    if (!origin) return;
    const key = tileKey(origin.oc, origin.or);
    if (touchPlantPreviews.has(key)) return;
    const center = deps.field.plotCenterOf(origin.oc, origin.or);
    const width = PLOT * HW;
    const height = PLOT * HH;
    const preview = new Graphics();
    preview.moveTo(0, -height).lineTo(width, 0).lineTo(0, height).lineTo(-width, 0).lineTo(0, -height)
      .fill({ color: 0x8df25a, alpha: 0.2 })
      .stroke({ width: 3, color: 0x8df25a, alpha: 0.8 });
    preview.position.set(center.x, center.y);
    deps.field.highlightLayer.addChild(preview);
    touchPlantPreviews.set(key, preview);
  };
  const commitTouchToolStroke = () => {
    for (const tile of touchGestureTiles) enqueueTool(tile.col, tile.row);
    clearTouchToolStroke();
  };
  let pinchDist = 0;
  const pinchMid = new Point();
  const cancelPointerGesture = () => {
    cancelZombieLongPress();
    deps.zombieLongPressActivated = false;
    deps.dragging = false;
    deps.moved = false;
    deps.lastPlot = "";
    deps.pressPointerId = -1;
    deps.touchOutsideFarmPan = false;
    clearTouchToolStroke();
    clearInstaGrowStroke();
    clearPlowStroke();
    deps.field.clearTillSelection();
    deps.touchPinch = false;
    pinchDist = 0;
    deps.temporaryPanGesture = false;
    deps.field.hideCursor();
    deps.field.setObjectHighlight(null);
    clearHarvestStroke();
    clearCancelStroke();
  };
  // Canvas-relative CSS pixels (same space wheel/zoomAt use).
  const canvasXY = (clientX: number, clientY: number) => {
    const r = deps.app.canvas.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };
  const pinchInfo = (t: TouchList) => {
    const a = canvasXY(t[0].clientX, t[0].clientY);
    const b = canvasXY(t[1].clientX, t[1].clientY);
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };
  {
    deps.app.canvas.addEventListener("touchstart", (e: TouchEvent) => {
      if (e.touches.length !== 2 || deps.raidActive) return;
      e.preventDefault();
      deps.touchPinch = true;
      cancelZombieLongPress();
      deps.dragging = false; // abandon any in-progress single-finger pan
      // Nothing has committed yet: discard the pending paint stroke and let the
      // two fingers control the camera instead.
      clearTouchToolStroke();
      clearInstaGrowStroke();
      clearHarvestStroke();
      clearCancelStroke();
      deps.lastPlot = "";
      clearPlowStroke();
      deps.field.clearTillSelection();
      deps.field.hideCursor();
      const g = pinchInfo(e.touches);
      pinchDist = g.dist;
      pinchMid.set(g.mx, g.my);
    }, { passive: false });

    deps.app.canvas.addEventListener("touchmove", (e: TouchEvent) => {
      if (!deps.touchPinch || e.touches.length < 2) return;
      e.preventDefault();
      const g = pinchInfo(e.touches);
      if (pinchDist > 0) deps.zoomAt(pinchMid.x, pinchMid.y, g.dist / pinchDist); // zoom by spread
      deps.world.position.x += g.mx - pinchMid.x; // and pan by the midpoint's travel
      deps.world.position.y += g.my - pinchMid.y;
      deps.clampCamera();
      pinchDist = g.dist;
      pinchMid.set(g.mx, g.my);
    }, { passive: false });

    const endPinch = (e: TouchEvent) => {
      if (e.type === "touchcancel") {
        cancelPointerGesture();
        return;
      }
      // Once fewer than two fingers remain the pinch is over. Stay out of pan mode
      // so the last finger doesn't jump the camera.
      if (e.touches.length < 2) { deps.touchPinch = false; deps.dragging = false; }
    };
    deps.app.canvas.addEventListener("touchend", endPinch);
    deps.app.canvas.addEventListener("touchcancel", endPinch);
  }
  const toWorld = (e: FederatedPointerEvent) => deps.world.toLocal(e.global);
  const tileAt = (e: FederatedPointerEvent) => {
    const w = toWorld(e);
    const g = screenToGrid(w.x, w.y);
    return { col: Math.round(g.col), row: Math.round(g.row), wx: w.x, wy: w.y };
  };
  /** The same tile resolution as `tileAt`, for an interpolated point along a stroke
   *  rather than a real pointer event. */
  const tileAtGlobal = (x: number, y: number) => {
    const w = deps.world.toLocal(new Point(x, y));
    const g = screenToGrid(w.x, w.y);
    return { col: Math.round(g.col), row: Math.round(g.row) };
  };

  const instaGrowTargetAtGlobal = (x: number, y: number): InstaGrowTarget | null => {
    const worldPoint = deps.world.toLocal(new Point(x, y));
    const grid = screenToGrid(worldPoint.x, worldPoint.y);
    return deps.instaGrowTargetAtWorld(
      Math.round(grid.col), Math.round(grid.row), worldPoint.x, worldPoint.y,
    );
  };

  const recordInstaGrowStrokeTarget = (target: InstaGrowTarget) => {
    if (!appendInstaGrowTarget(target, instaGrowStrokeTargets, instaGrowStrokeKeys)) return;
    // A touch stroke stays pending until release, so a second finger can cancel it
    // into a pinch without having spent inventory. Mouse strokes apply as they cross.
    if (!isTouchPointer(deps.pressPointerType)) deps.applyInstaGrowTarget(target);
  };

  const collectInstaGrowStrokeSegment = (x: number, y: number) => {
    for (const point of sampleStrokeSegment(instaGrowStrokeLast, { x, y })) {
      const target = instaGrowTargetAtGlobal(point.x, point.y);
      if (target) recordInstaGrowStrokeTarget(target);
    }
    instaGrowStrokeLast.set(x, y);
  };

  const beginInstaGrowStroke = (x: number, y: number) => {
    clearInstaGrowStroke();
    deps.instaGrowStrokeActive = true;
    instaGrowStrokeLast.set(x, y);
    const target = instaGrowTargetAtGlobal(x, y);
    if (target) recordInstaGrowStrokeTarget(target);
  };

  const commitTouchInstaGrowStroke = () => {
    const targets = [...instaGrowStrokeTargets];
    clearInstaGrowStroke();
    for (const target of targets) {
      if (!deps.applyInstaGrowTarget(target) && deps.state.boostCount(deps.GROW_BOOST_KEY) <= 0) break;
    }
  };
  const tileKey = (col: number, row: number) => `${col},${row}`;

  const harvestTargetPending = (target: HarvestTarget): boolean => target.kind === "tree"
    ? deps.jobs.isTreeHarvestPending(target.instanceId)
    : target.kind === "replow"
      ? deps.jobs.isPlotTillPending(target.oc, target.or)
      : deps.jobs.isPlotHarvestPending(target.oc, target.or);

  // A visible ripe tree owns the swipe point before the plot behind its canopy.
  // Else resolve to the canonical 4x4 plot origin so crossing one crop's tiles only
  // creates one target. Tutorial strokes remain constrained to the current beat.
  const harvestTargetAt = (globalX: number, globalY: number): HarvestTarget | null => {
    const worldPoint = deps.world.toLocal(new Point(globalX, globalY));
    const grid = screenToGrid(worldPoint.x, worldPoint.y);
    const col = Math.round(grid.col), row = Math.round(grid.row);
    if (deps.tutorial?.active && !deps.tutorial.allowsTile(col, row)) return null;
    const objectId = deps.field.objectAtPoint(worldPoint.x, worldPoint.y);
    if (objectId) {
      if (!deps.field.isObjectReady(objectId)) return null;
      const target: HarvestTarget = { kind: "tree", instanceId: objectId };
      return harvestTargetPending(target) ? null : target;
    }
    const origin = deps.field.plotOriginAt(col, row);
    if (!origin) return null; // bare ground never becomes a select-tool plow target
    const target: HarvestTarget | null = deps.field.isRipe(col, row)
      ? {
          kind: "plot", oc: origin.oc, or: origin.or,
          isZombie: deps.field.ripeZombieAt(col, row),
        }
      : deps.field.isSpent(col, row)
        ? { kind: "replow", oc: origin.oc, or: origin.or }
        : null;
    if (!target) return null;
    return harvestTargetPending(target) ? null : target;
  };

  const enqueueHarvestTarget = (target: HarvestTarget): boolean => {
    if (target.kind === "tree") {
      if (!deps.field.isObjectReady(target.instanceId)) return false;
      const point = deps.field.objectWorkPoint(target.instanceId);
      return !!point && deps.jobs.enqueueTreeHarvest(target.instanceId, point.x, point.y);
    }
    if (target.kind === "replow") {
      if (!deps.field.isSpent(target.oc, target.or)) return false;
      return deps.jobs.enqueue("till", target.oc, target.or);
    }
    if (!deps.field.isRipe(target.oc, target.or)) return false;
    // The army/Mausoleum check lives in jobs.enqueue, which also debits the zombie
    // harvests already queued — a swipe across a field of ripe zombies must not queue
    // more than there is room for, and re-swiping a queued plot must not re-warn.
    return deps.jobs.enqueue("harvest", target.oc, target.or);
  };

  const showHarvestStrokePreview = (target: HarvestTarget) => {
    const key = harvestTargetKey(target);
    if (harvestStrokePreviews.has(key)) return;
    const area = target.kind === "tree"
      ? deps.field.objectHighlightArea(target.instanceId)
      : { ...deps.field.plotCenterOf(target.oc, target.or), tiles: PLOT };
    if (!area) return;
    const w = area.tiles * HW, h = area.tiles * HH;
    const color = target.kind === "replow" ? 0x8df25a : 0xffd45a;
    const stroke = target.kind === "replow" ? 0x8df25a : 0xffe58a;
    const preview = new Graphics();
    preview.moveTo(0, -h).lineTo(w, 0).lineTo(0, h).lineTo(-w, 0).lineTo(0, -h)
      .fill({ color, alpha: 0.24 })
      .stroke({ width: 3, color: stroke, alpha: 0.95 });
    preview.position.set(area.x, area.y);
    deps.field.highlightLayer.addChild(preview);
    harvestStrokePreviews.set(key, preview);
  };

  const recordHarvestStrokeTarget = (target: HarvestTarget) => {
    if (harvestTargetPending(target) ||
        !appendHarvestTarget(target, harvestStrokeTargets, harvestStrokeKeys)) return;
    if (isTouchPointer(deps.pressPointerType)) showHarvestStrokePreview(target);
    else enqueueHarvestTarget(target);
  };

  const collectHarvestStrokeSegment = (x: number, y: number) => {
    for (const point of sampleStrokeSegment(harvestStrokeLast, { x, y })) {
      const target = harvestTargetAt(point.x, point.y);
      if (target) recordHarvestStrokeTarget(target);
    }
    harvestStrokeLast.set(x, y);
  };

  const beginHarvestStroke = (x: number, y: number) => {
    if (!deps.harvestStrokeCandidate) return;
    deps.harvestStrokeActive = true;
    recordHarvestStrokeTarget(deps.harvestStrokeCandidate);
    collectHarvestStrokeSegment(x, y);
  };

  const commitTouchHarvestStroke = () => {
    const targets = [...harvestStrokeTargets];
    clearHarvestStroke();
    for (const target of targets) enqueueHarvestTarget(target);
  };

  // ---- cancel stroke: drag across queued actions to un-queue them ----
  // A tap on a queued plot/tree already toggles it off. Starting the press ON a
  // queued action instead turns the whole drag into an eraser: every queued
  // plow/plant/harvest/tree job the stroke crosses is un-queued, and anything
  // without a pending job is passed over, so the same swipe never queues new work.
  const cancelTargetAtGlobal = (x: number, y: number): CancelTarget | null => {
    const worldPoint = deps.world.toLocal(new Point(x, y));
    const grid = screenToGrid(worldPoint.x, worldPoint.y);
    const col = Math.round(grid.col), row = Math.round(grid.row);
    if (deps.tutorial?.active && !deps.tutorial.allowsTile(col, row)) return null;
    // Plot before object, matching the tap-cancel cascade: a queued plot keeps the
    // press even when a tree's canopy overlaps it.
    const plotJob = deps.jobs.pendingPlotJobAt(col, row);
    if (plotJob) return { kind: "plot", jobKind: plotJob.kind, oc: plotJob.oc, or: plotJob.or };
    const objectId = deps.field.objectAtPoint(worldPoint.x, worldPoint.y);
    return objectId && deps.jobs.isTreeHarvestPending(objectId)
      ? { kind: "object", instanceId: objectId }
      : null;
  };

  const applyCancelTarget = (target: CancelTarget): boolean => target.kind === "object"
    ? deps.jobs.cancelObject(target.instanceId)
    : deps.jobs.cancelAtTile(target.oc, target.or);

  const showCancelStrokePreview = (target: CancelTarget) => {
    const key = cancelTargetKey(target);
    if (cancelStrokePreviews.has(key)) return;
    const area = target.kind === "object"
      ? deps.field.objectHighlightArea(target.instanceId)
      : { ...deps.field.plotCenterOf(target.oc, target.or), tiles: PLOT };
    if (!area) return;
    const w = area.tiles * HW, h = area.tiles * HH;
    const preview = new Graphics();
    preview.moveTo(0, -h).lineTo(w, 0).lineTo(0, h).lineTo(-w, 0).lineTo(0, -h)
      .fill({ color: 0xf25a5a, alpha: 0.28 })
      .stroke({ width: 3, color: 0xff8f7a, alpha: 0.95 });
    preview.position.set(area.x, area.y);
    // Same layer as the job's own green diamond (plow jobs draw on their own layer),
    // so the red marker always sits above the queued highlight it will remove.
    (target.kind === "plot" && target.jobKind === "till"
      ? deps.field.plowHighlightLayer : deps.field.highlightLayer).addChild(preview);
    cancelStrokePreviews.set(key, preview);
  };

  const recordCancelStrokeTarget = (target: CancelTarget) => {
    if (!appendCancelTarget(target, cancelStrokeTargets, cancelStrokeKeys)) return;
    // Touch keeps the stroke pending until release, so a second finger can still
    // convert it into a pinch without cancelling anything. Mouse un-queues as it
    // crosses, like the other paint strokes.
    if (isTouchPointer(deps.pressPointerType)) showCancelStrokePreview(target);
    else applyCancelTarget(target);
  };

  const collectCancelStrokeSegment = (x: number, y: number) => {
    for (const point of sampleStrokeSegment(cancelStrokeLast, { x, y })) {
      const target = cancelTargetAtGlobal(point.x, point.y);
      if (target) recordCancelStrokeTarget(target);
    }
    cancelStrokeLast.set(x, y);
  };

  const beginCancelStroke = (x: number, y: number) => {
    deps.cancelStrokeActive = true;
    if (deps.cancelStrokeCandidate) recordCancelStrokeTarget(deps.cancelStrokeCandidate);
    collectCancelStrokeSegment(x, y);
  };

  const commitTouchCancelStroke = () => {
    const targets = [...cancelStrokeTargets];
    clearCancelStroke();
    for (const target of targets) applyCancelTarget(target);
  };

  // Queue the active tool on a plot: Plow places/re-tills a 4x4; Plant sows the
  // currently-selected crop. No-op for select/sell.
  const enqueueTool = (col: number, row: number): boolean => {
    if (deps.hud.mode === "till") return deps.jobs.enqueue("till", col, row);
    if (deps.hud.mode === "plant" && deps.hud.planting) {
      const cfg = deps.hud.planting;
      const queued = deps.jobs.enqueue("plant", col, row, cfg);
      // A ticket zombie plants once per ticket: put the seed bag down with the last one.
      if (queued && cfg.ticket && deps.jobs.ticketsFree(cfg.ticket) < 1) deps.hud.setPlanting(null);
      return queued;
    }
    return false;
  };

  const originAtTile = (col: number, row: number): { oc: number; or: number } => {
    const target = deps.field.resolveTill(col, row);
    return { oc: target.oc, or: target.or };
  };

  const showPlowStrokePreview = (target: { oc: number; or: number }) => {
    const key = tileKey(target.oc, target.or);
    if (plowStrokePreviews.has(key)) return;
    const center = deps.field.plotCenterOf(target.oc, target.or);
    const w = PLOT * HW, h = PLOT * HH;
    const preview = new Graphics();
    preview.moveTo(0, -h).lineTo(w, 0).lineTo(0, h).lineTo(-w, 0).lineTo(0, -h)
      .fill({ color: 0x8df25a, alpha: 0.2 })
      .stroke({ width: 3, color: 0x8df25a, alpha: 0.8 });
    preview.position.set(center.x, center.y);
    deps.field.plowHighlightLayer.addChild(preview);
    plowStrokePreviews.set(key, preview);
  };

  /** Whether a 4x4 plot can actually be laid with this origin — free ground the field
   *  accepts, and not already spoken for by this same stroke. */
  const plowOriginFits = (origin: { oc: number; or: number }): boolean => {
    for (let r = origin.or; r < origin.or + PLOT; r++)
      for (let c = origin.oc; c < origin.oc + PLOT; c++)
        if (plowStrokeClaimed.has(tileKey(c, r))) return false;
    const target = deps.field.resolveTill(origin.oc + PLOT / 2, origin.or + PLOT / 2);
    return target.valid && target.oc === origin.oc && target.or === origin.or;
  };

  const recordPlowStrokeTarget = (target: { oc: number; or: number }) => {
    const key = tileKey(target.oc, target.or);
    if (plowStrokeKeys.has(key)) return;
    if (!plowOriginFits(target)) return;
    plowStrokeKeys.add(key);
    for (let r = target.or; r < target.or + PLOT; r++)
      for (let c = target.oc; c < target.oc + PLOT; c++) plowStrokeClaimed.add(tileKey(c, r));
    plowStrokeTargets.push(target);
    if (isTouchPointer(deps.pressPointerType)) showPlowStrokePreview(target);
    else deps.jobs.enqueue("till", target.oc + PLOT / 2, target.or + PLOT / 2);
  };

  const plowTargetAt = (globalX: number, globalY: number): { oc: number; or: number } | null => {
    if (!deps.plowStrokeAnchor) return null;
    const worldPoint = deps.world.toLocal(new Point(globalX, globalY));
    const grid = screenToGrid(worldPoint.x, worldPoint.y);
    const col = Math.round(grid.col), row = Math.round(grid.row);
    if (deps.tutorial?.active && !deps.tutorial.allowsTile(col, row)) return null;
    const existing = deps.field.plotOriginAt(col, row);
    if (existing) {
      const target = deps.field.resolveTill(col, row);
      return target.valid ? { oc: target.oc, or: target.or } : null;
    }
    return choosePlowOrigin(
      deps.plowStrokeAnchor, col, row, originAtTile(col, row), plowOriginFits
    );
  };

  const collectPlowStrokeSegment = (x: number, y: number) => {
    for (const point of sampleStrokeSegment(plowStrokeLast, { x, y })) {
      const target = plowTargetAt(point.x, point.y);
      if (target) recordPlowStrokeTarget(target);
    }
    plowStrokeLast.set(x, y);
  };

  const beginPlowStroke = (col: number, row: number, x: number, y: number): boolean => {
    const target = deps.field.resolveTill(col, row);
    if (!target.valid) return false;
    deps.plowStrokeAnchor = { oc: target.oc, or: target.or };
    plowStrokeLast.set(x, y);
    recordPlowStrokeTarget(deps.plowStrokeAnchor);
    return true;
  };

  const commitTouchPlowStroke = () => {
    const targets = [...plowStrokeTargets];
    clearPlowStroke();
    for (const target of targets)
      deps.jobs.enqueue("till", target.oc + PLOT / 2, target.or + PLOT / 2);
  };

  return { last, pressStart, harvestStrokeLast, touchGestureTiles, plantStrokeLast, plowStrokeTargets, cancelStrokeLast, cancelZombieLongPress, clearTouchToolStroke, clearInstaGrowStroke, clearHarvestStroke, clearPlowStroke, clearCancelStroke, recordTouchPlantTile, commitTouchToolStroke, cancelPointerGesture, toWorld, tileAt, tileAtGlobal, collectInstaGrowStrokeSegment, beginInstaGrowStroke, commitTouchInstaGrowStroke, tileKey, harvestTargetAt, enqueueHarvestTarget, collectHarvestStrokeSegment, beginHarvestStroke, commitTouchHarvestStroke, cancelTargetAtGlobal, collectCancelStrokeSegment, beginCancelStroke, commitTouchCancelStroke, enqueueTool, collectPlowStrokeSegment, beginPlowStroke, commitTouchPlowStroke };
}
