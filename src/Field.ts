// The isometric terrain. The ground is a fine 30x30 grid of small tiles; farming
// happens on PLOTS — 4x4 tile blocks that can be placed FREELY anywhere a 4x4 area
// is available (not on a fixed lattice). A plot cycles through soil states:
//   plowed -> planted -> (grows) -> harvest -> dirt (crop) / hole (zombie) -> re-till.
import { motion } from "./motion";
import { Container, Graphics, Sprite, Text, Texture } from "pixi.js";
import {
  canMirrorObject, GameAssets, normalizeTurn, PlaceableDef, turnCount, turnFlip,
} from "./assets";
import {
  clampPointToGrid, footprintOrigin, gridToScreen, HH, HW, screenToGrid, TILE_H, TILE_W,
} from "./iso";
import { sortLayer } from "./depthSort";
import { mintObjectId } from "./objectIds";
import { skinCompatible } from "./objectSkins";
import { advanceObjectAnim } from "./objectAnimation";
import type { Cell, PathOptions } from "./pathfind";
import { leafTexture, ParticleField } from "./raid/Particles";
import type { PlacedObjectSave, PlotSave } from "./save/schema";
import type { FallenZombie } from "./zombie/memorial";
import {
  FERTILIZE_FX, FERT_CANOPY_DY, FERT_EMIT_MS, OBJECT_WASH_REMOVE, PLOT, TREE_CANOPY_HEIGHT_RATIO,
  TREE_CANOPY_WIDTH_RATIO, TREE_TRUNK_WIDTH_RATIO, destroyCrop, objectFootprint, placementInset,
} from "./field/model";
import type {
  CropConfig, FarmObject, HarvestResult, ObjectWork, Planting, Plot, TillHandleDirection,
  TillTarget, ZombieMutationContext,
} from "./field/model";
import {
  tileCost, isPassable, isOpenGround, portalExit, hasPortals, hasPaths, pathOptions,
  topologyChanged,
} from "./field/pathing";
import {
  canPlant, isRipe, hasCrop, cropInfoAt, ripeZombieAt, isSpent, growSomeCrops, growCropAt, growPlots,
  ripePlots, replowSpent, reserveTill, unreserveTill, tillAt, plantAt, layoutCrop, harvestAt,
  zombieMutationContextAt, markFertilized, plotFrontSpot,
} from "./field/crops";
import { tickSakuraPetals, setViewBounds } from "./field/sakuraPetals";
import {
  objectRenderY, isGroundObject, flatTileOffset, fitMemorialRig, fitObjectSprite, makeObjectAnim,
  applyObjectAnim, triggerObjectAnimation, destroyObjectSprites, memorialOccupant,
  setMemorialOccupant, attachObjectLight, positionObjectLight, destroyObjectLight,
  updatePetPenOcclusion,
} from "./field/objectSprites";
import {
  buildCursor, setCursor, hideCursor, setPlotMoveCursor, clearTillSelection, objectHighlightArea,
  setObjectHighlight, setObjectCursor, setGhostTurn, hideObjectCursor,
} from "./field/cursors";
import {
  serialize, restore, reconcilePlots, placedKeys, serializeObjects, restoreObjects,
} from "./field/persistence";
export {
  PLOT, objectFootprint, savedTurn, OBJECT_WASH_REMOVE, OBJECT_WASH_MOVE, OBJECT_WASH_STORE,
  CARROT,
} from "./field/model";
export type {
  CropConfig, ZombieMutationContext, HarvestResult, TillTarget, TillHandleDirection, ObjectWork,
} from "./field/model";

export class Field {
  /** Fired with a Memorial Statue's occupant when the statue itself is removed from
   *  the farm, so the graveyard takes the zombie back instead of losing them with
   *  the object. Never fires for a load/restore, which rebuilds statues wholesale. */
  onMemorialReleased: ((fallen: FallenZombie) => void) | null = null;
  readonly container = new Container();
  readonly groundLayer = new Container();
  readonly plotLayer = new Container();
  // Plow selection/queued markers belong with the soil: actors and grown crops
  // must paint over them just as they do over ordinary plowed ground.
  readonly plowHighlightLayer = new Container();
  // Seed-stage crops live here — ABOVE the soil but BELOW the entity layer, so a
  // just-seeded plot layers exactly like plain plowed soil (actors always draw over
  // it). Once a crop grows past the seed stage it graduates to the entity layer and
  // depth-sorts by its footprint like any object. See layoutCrop.
  readonly cropSeedLayer = new Container();
  // The soil half of every GROWN crop. A crop renders as two pixel-aligned
  // sprites: its untouched art here (below the entity layer, so its baked dirt
  // can never draw over anything) and a soil-keyed plants-only copy up in the
  // entity layer. This is what stops a plot's dirt from clipping the tall
  // crop/zombie on the plot behind it. See layoutCrop and cropTop.ts.
  readonly cropGroundLayer = new Container();
  readonly groundObjectLayer = new Container();
  readonly highlightLayer = new Container();
  readonly labelLayer = new Container();
  // Shared, depth-sorted layer holding placed objects AND the actors (farmer/
  // zombie), so the farmer correctly walks in front of / behind trees. main adds
  // the actor + zombie containers here and adds this layer to the world.
  readonly entityLayer = new Container();
  // Farm particle FX (fertilize leaves). main parents this ABOVE entityLayer so the
  // leaves draw over crops/actors. The leaves are tinted per the fertilize colour.
  readonly fxLayer = new Container();
  private fx = new ParticleField(leafTexture());
  // Sakura blossom, on its own field because a ParticleField owns ONE texture and
  // petals are not leaves. Built on demand: every farm pays for the fertilize
  // leaves, but only a farm actually wearing the Sakura skin should pay for a
  // second canvas texture, container and pool. See tickSakuraPetals.
  petals: ParticleField | null = null;
  petalEmitMs = 0;
  // What the camera can currently see, in world coordinates. main pushes this each
  // frame (setViewBounds); until it does, the petals fall over the farm rectangle
  // instead, which is what a headless test or the very first frame gets.
  viewBounds: { x0: number; y0: number; x1: number; y1: number } | null = null;
  // Night lights for glowing objects. main parents this into the NightLayer, which
  // erases them out of the darkness so a glow reveals the scene around it at night.
  readonly objectLights = new Container();
  readonly cursor = new Container();
  readonly tillSelectionLayer = new Container();
  tillSelection = new Graphics();
  tillSelectionHandles = new Map<TillHandleDirection, { x: number; y: number }>();
  cursorGreen = new Graphics();
  cursorRed = new Graphics();
  cursorLabel!: Text;
  objGhost = new Sprite(); // placement/move preview
  // The tiles the ghost would take, one diamond each (green free / red blocked), drawn
  // under the ghost — player request 2026-11-18: "show how much space it takes up".
  footprintGrid = new Graphics();
  ghostTurnIndex = 0; // current orientation of the placement ghost (see turnArt)
  // What the ghost is previewing, so flipping it in place can re-derive the flat-tile
  // anchor offset (which is not symmetric about the footprint's bottom-center).
  ghostDef: PlaceableDef | null = null;
  // The pointer tile the ghost was last resolved against, and the object being moved
  // (if any), so a rotate can re-resolve the preview without a pointer move.
  ghostTile: { col: number; row: number } | null = null;
  ghostIgnoreId: string | undefined;
  // Field dimensions in tiles. Mutable: the Farm Size upgrade grows them at
  // runtime (origin stays at tile 0,0, so all existing plots/objects keep their
  // coordinates — the farm only gains land on its south/east edges).
  w = 0;
  h = 0;
  // Current ground/climate skin (a ground_index terrain key). The whole farm's
  // terrain tiles use this; changed by a Market → Upgrade → Ground purchase.
  climate = "grass";
  // Fired after the skin actually changes — including when a save load applies a
  // stored one. main uses it to re-theme everything OUTSIDE the farm (the scenery
  // ring, the hills backdrop, the viewport filler) to match. See surroundings.ts.
  onClimateChange: ((terrain: string) => void) | null = null;
  /** Plays a cue an animation reached (the Parrot's squawk, the Taiko Drum's hits).
   *  Bound to the audio mixer by main; a bare Field just animates silently. */
  playAnimationSound: (file: string) => void = () => {};

  private ground: Sprite[][] = [];
  plots = new Map<string, Plot>(); // key "oc,or"
  tilePlot = new Map<string, string>(); // tile "col,row" -> plot key
  reserved = new Set<string>(); // tiles reserved by queued (not-yet-done) tills
  objects = new Map<string, FarmObject>(); // id -> object
  tileObject = new Map<string, string>(); // tile "col,row" -> object id (placement occupancy)
  // Full movement footprint, separate because long hedge ends may overlap objects
  // for placement while remaining solid at their original pathfinding size.
  pathObject = new Map<string, Set<string>>();
  // Extra MOVEMENT-only blocks beyond an object's placement footprint (fence panels
  // that overhang into a neighbour tile). Keyed tile -> set of object ids blocking it,
  // so overlapping overhangs (two fences meeting) and removal stay correct.
  fenceBlock = new Map<string, Set<string>>();
  // Wormhole links, built on demand from the placed pads and dropped whenever
  // placement changes. See portalMap().
  portals: Map<string, Cell> | null = null;
  // Whether a path has been laid anywhere on the farm. Same lifetime as `portals`.
  paths: boolean | null = null;
  // The shared search options handed to every walker. Same lifetime again.
  walkOpts: PathOptions | null = null;
  // Bumped on every placement change, so a reader can tell cheaply that something
  // moved without being told what (the napping army watches the Zombie Patch by it).
  topology = 0;
  get topologyVersion(): number {
    return this.topology;
  }
  nextObjId = 1;
  highlightedObj: string | null = null;
  // Which wash the highlighted object is currently wearing, so a change of MEANING
  // on the same object (red "will remove" -> green "will store") repaints.
  highlightWash = OBJECT_WASH_REMOVE;

  constructor(public assets: GameAssets) {
    this.groundObjectLayer.sortableChildren = true;
    this.entityLayer.sortableChildren = true;
    this.resize(assets.field.w, assets.field.h); // builds the initial ground grid
    buildCursor(this);
    this.tillSelectionLayer.addChild(this.tillSelection);
    this.objGhost.anchor.set(0.5, 1);
    this.objGhost.visible = false;
    this.footprintGrid.visible = false;
    this.cursor.addChild(this.footprintGrid, this.objGhost);
    this.cropGroundLayer.sortableChildren = true;
    // NOTE: highlightLayer is intentionally NOT parented here. It must draw ABOVE
    // the entity layer so the green job diamond is not occluded by a ripe crop's
    // tall sprite (which graduates into entityLayer) — otherwise the top of the
    // harvest highlight gets clipped by the crop. main parents it above entityLayer.
    this.container.addChild(
      this.groundLayer, this.plotLayer, this.plowHighlightLayer,
      this.cropSeedLayer, this.cropGroundLayer,
      this.groundObjectLayer
    );
    this.plowHighlightLayer.addChild(this.tillSelectionLayer);
    this.fxLayer.addChild(this.fx.container);
  }

  fit(sp: Sprite, tex: Texture, col: number, row: number, tiles: number) {
    sp.texture = tex;
    sp.anchor.set(0.5, 0);
    const scale = (tiles * TILE_W) / tex.width;
    sp.scale.set(scale);
    const p = gridToScreen(col, row);
    const gap = (tiles * TILE_H - tex.height * scale) / 2;
    sp.position.set(p.x, p.y + gap);
  }

  // Per-tile texture VARIANT (stable). The authored base-field asset supplies a
  // variant for its tiles; tiles beyond it (revealed by a Farm Size upgrade) use a
  // deterministic per-tile hash so an expanded farm looks continuous. The terrain
  // itself is always the current climate (see baseTile), so a ground skin repaints
  // the whole farm while keeping each tile's variety.
  private tileVariant(col: number, row: number): number {
    const t = this.assets.field.tiles[row]?.[col];
    if (t) return t.variant;
    return ((col * 73856093) ^ (row * 19349663)) >>> 0; // stable per-tile hash
  }

  private baseTile(col: number, row: number): { terrain: string; variant: number } {
    return { terrain: this.climate, variant: this.tileVariant(col, row) };
  }

  /** Repaint every ground tile to a new climate/terrain skin, keeping each tile's
   *  variant so the texture variety is preserved. No-op if unchanged. */
  setClimate(terrain: string) {
    if (terrain === this.climate) return;
    const { groundIndex, ground } = this.assets;
    if (!groundIndex[terrain]) return; // unknown terrain -> leave as-is
    this.climate = terrain;
    const variants = groundIndex[terrain];
    for (let row = 0; row < this.ground.length; row++) {
      const line = this.ground[row];
      if (!line) continue;
      for (let col = 0; col < line.length; col++) {
        const sp = line[col];
        if (!sp) continue;
        const file = variants[this.tileVariant(col, row) % variants.length];
        this.fit(sp, ground[file], col, row, 1);
      }
    }
    this.onClimateChange?.(terrain);
  }

  /** Grow the ground grid to at least nw x nh tiles (never shrinks). Only the
   *  newly-revealed tiles get sprites; existing ground is untouched. Origin stays
   *  at tile 0,0 so every placed plot/object keeps its coordinates. */
  resize(nw: number, nh: number) {
    nw = Math.max(this.w, Math.round(nw));
    nh = Math.max(this.h, Math.round(nh));
    if (nw === this.w && nh === this.h) return;
    const { groundIndex, ground } = this.assets;
    for (let row = 0; row < nh; row++) {
      if (!this.ground[row]) this.ground[row] = [];
      for (let col = 0; col < nw; col++) {
        if (this.ground[row][col]) continue; // already built
        const t = this.baseTile(col, row);
        const variants = groundIndex[t.terrain] ?? groundIndex["grass"];
        const file = variants[t.variant % variants.length];
        const sp = new Sprite();
        this.fit(sp, ground[file], col, row, 1);
        this.groundLayer.addChild(sp);
        this.ground[row][col] = sp;
      }
    }
    this.w = nw;
    this.h = nh;
  }

  /** Set the server-owned farm boundary exactly. Used only during online state
   * overlay; ordinary gameplay still uses grow-only resize(). */
  resizeAuthoritative(nw: number, nh: number) {
    nw = Math.max(1, Math.round(nw));
    nh = Math.max(1, Math.round(nh));
    if (nw >= this.w && nh >= this.h) {
      this.resize(nw, nh);
      return;
    }
    for (let row = 0; row < this.ground.length; row++) {
      const line = this.ground[row];
      if (!line) continue;
      for (let col = 0; col < line.length; col++) {
        if (row < nh && col < nw) continue;
        line[col]?.destroy();
      }
      line.length = Math.min(line.length, nw);
    }
    this.ground.length = Math.min(this.ground.length, nh);
    this.w = nw;
    this.h = nh;
  }

  inBounds(col: number, row: number): boolean {
    return col >= 0 && row >= 0 && col < this.w && row < this.h;
  }
  /** What one step onto this tile costs a walker: `COST_GROUND` for plots and bare
   *  ground, less on a path, more in a pond, ruinously more through a hedge, and
   *  `Infinity` for a solid object or anything off the field. src/pathCosts.ts owns
   *  the table and explains the ordering. */
  tileCost(col: number, row: number): number { return tileCost(this, col, row); }
  // Can an actor walk on this tile at all? Only solid objects and the field edge say
  // no; a hedge is merely expensive. Used by pathfinding (farmer + wandering zombies).
  isPassable(col: number, row: number): boolean { return isPassable(this, col, row); }
  /** Is this tile somewhere a walker would happily BE — grass, a path, a plot, even
   *  a pond, but not a hedge or a closed gate? Destinations and arrival spots go
   *  through this; only the pathfinder itself may cross a barrier. */
  isOpenGround(col: number, row: number): boolean { return isOpenGround(this, col, row); }
  /** Where stepping onto this tile comes out, for the tiles of a linked wormhole
   *  pad — otherwise null. */
  portalExit(col: number, row: number): Cell | null { return portalExit(this, col, row); }
  /** Is there a working wormhole pair on the farm? A walk that would otherwise be a
   *  plain straight line has to be searched properly once there is, or the shortcut
   *  is only ever taken by accident. */
  hasPortals(): boolean { return hasPortals(this); }
  /** Is anything on the farm CHEAPER to walk on than bare ground — i.e. has a path
   *  been laid? Same reason as hasPortals: a straight line over plain grass is
   *  already the best route there is until a road exists to be drawn onto. */
  hasPaths(): boolean { return hasPaths(this); }
  /** The options every walker on this farm searches with: its bounds, its terrain
   *  prices, and its wormholes.
   *
   *  Held rather than rebuilt, because a wandering zombie asks for these once per
   *  candidate destination — up to a dozen per re-target, for every unit on the farm —
   *  and the answer only changes when the placement does. Callers that want a variant
   *  (the farmer's `crossBarriers`) spread it into their own object, so the shared one
   *  is never written to. */
  pathOptions(): PathOptions { return pathOptions(this); }
  topologyChanged() { return topologyChanged(this); }

  key(oc: number, or: number) {
    return `${oc},${or}`;
  }
  // A 4x4 plot at (oc,or) fits fully inside the field.
  fits(oc: number, or: number): boolean {
    return oc >= 0 && or >= 0 && oc + PLOT - 1 < this.w && or + PLOT - 1 < this.h;
  }
  // A tile is occupied if a plot, a queued till reservation, or an object holds
  // it. `ignoreObj` skips tiles owned by one object (used while moving it).
  tileOccupied(c: number, r: number, ignoreObj?: string): boolean {
    const k = `${c},${r}`;
    if (this.tilePlot.has(k) || this.reserved.has(k)) return true;
    const oid = this.tileObject.get(k);
    return oid !== undefined && oid !== ignoreObj;
  }
  private setPathFootprint(id: string, oc: number, or: number, w: number, h: number, add: boolean) {
    this.forEachFootprint(oc, or, w, h, (k) => {
      let owners = this.pathObject.get(k);
      if (add) {
        if (!owners) this.pathObject.set(k, (owners = new Set()));
        owners.add(id);
      } else if (owners) {
        owners.delete(id);
        if (!owners.size) this.pathObject.delete(k);
      }
    });
  }
  placementBounds(def: PlaceableDef, flipped: boolean, oc: number, or: number) {
    const inset = placementInset(def, objectFootprint(def, flipped));
    return { oc: oc + inset.dc, or: or + inset.dr, w: inset.w, h: inset.h };
  }
  // None of the plot's 16 tiles are already occupied.
  areaFree(oc: number, or: number): boolean {
    for (let r = or; r < or + PLOT; r++)
      for (let c = oc; c < oc + PLOT; c++)
        if (this.tileOccupied(c, r)) return false;
    return true;
  }
  // Where a freshly-placed plot would be anchored for a pointer at (col,row):
  // centered on the pointer. A 4x4 diamond's visual center picks as origin + 2
  // (screenToGrid rounds the half-tile center up), so subtract half the footprint.
  // Keeping this inverse of plotCenterOf is especially important for the tutorial:
  // its arrow points at that center and its input gate expects the same origin.
  originFor(col: number, row: number) {
    return footprintOrigin(col, row, PLOT);
  }
  forEachTile(oc: number, or: number, fn: (k: string) => void) {
    for (let r = or; r < or + PLOT; r++)
      for (let c = oc; c < oc + PLOT; c++) fn(`${c},${r}`);
  }

  // The existing plot origin whose 4x4 covers this tile, or null.
  plotOriginAt(col: number, row: number): { oc: number; or: number } | null {
    const pk = this.tilePlot.get(`${col},${row}`);
    if (!pk) return null;
    const p = this.plots.get(pk)!;
    return { oc: p.oc, or: p.or };
  }
  plotCenterOf(oc: number, or: number): { x: number; y: number } {
    const p = gridToScreen(oc, or);
    return { x: p.x, y: p.y + PLOT * HH };
  }

  // Where a till action at (col,row) would go and whether it's valid: re-till an
  // existing dirt/hole plot, or place a new plot where a 4x4 fits & is free.
  resolveTill(col: number, row: number): TillTarget {
    const at = this.plotOriginAt(col, row);
    if (at) {
      const st = this.plots.get(this.key(at.oc, at.or))!.state;
      return { oc: at.oc, or: at.or, valid: st === "dirt" || st === "hole" };
    }
    const { oc, or } = this.originFor(col, row);
    return { oc, or, valid: this.fits(oc, or) && this.areaFree(oc, or) };
  }
  canPlant(col: number, row: number): boolean { return canPlant(this, col, row); }
  isRipe(col: number, row: number): boolean { return isRipe(this, col, row); }
  hasCrop(col: number, row: number): boolean { return hasCrop(this, col, row); }
  // Inspect the crop growing on the plot under (col,row): its type name, whether
  // it's a zombie, whether it's ripe, and how much grow time remains. Null when
  // the plot has no crop. Powers the "growing crop" info popup.
  cropInfoAt(col: number, row: number): { name: string; isZombie: boolean; ripe: boolean; remainingMs: number; growMs: number; fertilized: boolean; noInstaGrow: boolean } | null { return cropInfoAt(this, col, row); }
  // A ripe crop that is a zombie (harvesting it would grow an owned unit). Used to
  // enforce the army cap before enqueuing the harvest.
  ripeZombieAt(col: number, row: number): boolean { return ripeZombieAt(this, col, row); }

  // Remove the plot under (col,row) entirely (destroy any crop, free its tiles,
  // revert to bare ground). Used by the Remove tool.
  /** Origin a plot would take for a pointer at (col,row) — centred on the pointer,
   *  the same anchoring a freshly plowed plot uses. */
  plotOriginFor(col: number, row: number): { oc: number; or: number } {
    return this.originFor(col, row);
  }

  /** Is this plot one the Move tool may pick up?
   *
   *  Only a BARE tilled plot moves. Anything growing stays put: a crop's value and
   *  its mutation adjacency are decided where it sits, so letting a planted plot
   *  wander would make the farm's layout mid-grow a thing to game rather than plan.
   *  Spent dirt and holes are not tilled ground and stay put too. */
  canMovePlot(oc: number, or: number): boolean {
    const plot = this.plots.get(this.key(oc, or));
    return !!plot && plot.state === "plowed" && !plot.crop;
  }

  /** Can the plot at (fromOc,fromOr) be relocated to (toOc,toOr)?
   *
   *  The destination is allowed to overlap the plot's OWN tiles — nudging a plot one
   *  tile along is the common case, and it would otherwise collide with itself. */
  canMovePlotTo(fromOc: number, fromOr: number, toOc: number, toOr: number): boolean {
    if (!this.canMovePlot(fromOc, fromOr)) return false;
    if (!this.fits(toOc, toOr)) return false;
    const own = new Set<string>();
    this.forEachTile(fromOc, fromOr, (k) => own.add(k));
    for (let r = toOr; r < toOr + PLOT; r++)
      for (let c = toOc; c < toOc + PLOT; c++)
        if (!own.has(`${c},${r}`) && this.tileOccupied(c, r)) return false;
    return true;
  }

  /** Relocate a whole plot, carrying whatever grows on it.
   *
   *  Layout only: the Planting keeps its `plantedAt`, so growth is untouched — a crop
   *  moved mid-grow ripens exactly when it always would have. */
  movePlot(fromOc: number, fromOr: number, toOc: number, toOr: number): boolean {
    const fromKey = this.key(fromOc, fromOr);
    const plot = this.plots.get(fromKey);
    // Check movability BEFORE the same-origin shortcut, so a planted plot cannot
    // report a successful "move" just by being dropped where it already is.
    if (!plot || !this.canMovePlot(fromOc, fromOr)) return false;
    if (fromOc === toOc && fromOr === toOr) return true;
    if (!this.canMovePlotTo(fromOc, fromOr, toOc, toOr)) return false;

    // Release the old tiles BEFORE claiming the new ones: the two footprints can
    // overlap, and the destination must not inherit a stale claim.
    this.forEachTile(fromOc, fromOr, (t) => this.tilePlot.delete(t));
    this.plots.delete(fromKey);
    plot.oc = toOc;
    plot.or = toOr;
    const toKey = this.key(toOc, toOr);
    this.plots.set(toKey, plot);
    this.forEachTile(toOc, toOr, (t) => this.tilePlot.set(t, toKey));

    this.fit(plot.soil, plot.soil.texture, toOc, toOr, PLOT);
    if (plot.crop) {
      // Re-layout re-parents by stage, so pass the stage the crop is actually on.
      plot.crop.baseY = layoutCrop(this, 
        plot.crop, plot.crop.stageFile ?? plot.crop.cfg.stages[0], toOc, toOr);
    }
    return true;
  }
  /** Ghost for the Move tool while a plot is in hand: the destination footprint,
   *  green when it can land there. Returns the resolved origin. */
  setPlotMoveCursor(col: number, row: number, fromOc: number, fromOr: number): { oc: number; or: number; valid: boolean } { return setPlotMoveCursor(this, col, row, fromOc, fromOr); }

  removePlot(col: number, row: number): boolean {
    const at = this.plotOriginAt(col, row);
    if (!at) return false;
    const k = this.key(at.oc, at.or);
    const p = this.plots.get(k);
    if (!p) return false;
    if (p.crop) destroyCrop(p.crop); // both crop halves; auto-remove from parents
    this.plotLayer.removeChild(p.soil);
    p.soil.destroy();
    this.forEachTile(at.oc, at.or, (t) => this.tilePlot.delete(t));
    this.plots.delete(k);
    return true;
  }
  // A harvested plot (dirt or hole) that can be re-tilled by interacting with it.
  isSpent(col: number, row: number): boolean { return isSpent(this, col, row); }
  // ---- whole-farm boost effects (Insta-Grow / Insta-Harvest / Insta-Plow) ----

  /** Insta-Grow: instantly ripen up to `n` still-growing crops. Returns the count
   *  ripened (fewer if the farm has fewer growing crops). When `priority` names a
   *  plot with a growing crop, that crop is ripened FIRST (so activating the boost
   *  from a crop's own info window always grows the crop the player tapped). */
  growSomeCrops(n: number, priority?: { col: number; row: number }): { oc: number; or: number }[] { return growSomeCrops(this, n, priority); }
  /** Ripen exactly the crop at (col,row) if it is still growing — the manual
   *  Insta-Grow tool targets one plot per tap. Returns its authoritative plot
   *  origin, or null for empty/ripe/out-of-bounds plots so a stray tap never
   *  wastes a use or ripens some other plot. */
  growCropAt(col: number, row: number): { oc: number; or: number } | null { return growCropAt(this, col, row); }
  growPlots(plots: readonly { oc: number; or: number }[]) { return growPlots(this, plots); }
  /** Origins of every ripe plot (Insta-Harvest harvests each via harvestAt).
   *  `isZombie` lets the caller respect the army cap for zombie crops. */
  ripePlots(): { oc: number; or: number; isZombie: boolean }[] { return ripePlots(this); }
  /** Insta-Plow: re-plow every harvested (dirt/hole) plot in one pass. Returns the
   *  plots it plowed, so the caller can pop each one's own reward numbers at once. */
  replowSpent(): { oc: number; or: number }[] { return replowSpent(this); }
  // Reserve/free a plot's tiles while a till job is queued (so overlapping tills
  // aren't queued before the first one lands).
  reserveTill(oc: number, or: number) { return reserveTill(this, oc, or); }
  // Release a queued till's reservation (its job was cancelled).
  unreserveTill(oc: number, or: number) { return unreserveTill(this, oc, or); }
  // Till at a resolved origin: re-till a dirt/hole plot, or create a new plot.
  tillAt(oc: number, or: number): boolean { return tillAt(this, oc, or); }
  // Plant a crop/zombie on a plowed plot. Seeds the soil and shows the seed sprite.
  plantAt(oc: number, or: number, cfg: CropConfig, plantedAt = Date.now()): boolean { return plantAt(this, oc, or, cfg, plantedAt); }
  layoutCrop(c: Planting, stageFile: string, oc: number, or: number): number { return layoutCrop(this, c, stageFile, oc, or); }
  // Harvest a ripe plot: crop -> dirt square, zombie -> hole. Returns {sell,xp,name};
  // for a zombie crop, `zombieKey` names the unit type to spawn as an owned zombie.
  // `name` is the crop/zombie display name (for quest-progress matching).
  harvestAt(oc: number, or: number): HarvestResult | null { return harvestAt(this, oc, or); }
  /** Mutation crops in every plot touching a zombie plot — edge or corner, whether or
   * not it shares the zombie plot's lattice. Only the planted crop key matters; its age
   * and visual growth stage intentionally do not. */
  zombieMutationContextAt(oc: number, or: number): ZombieMutationContext { return zombieMutationContextAt(this, oc, or); }
  /** Mark the growing crop at plot (oc,or) as fertilized (a Garden zombie fertilized
   *  it on plant): doubles its harvest and starts the leaf FX. No-op / false if the
   *  plot has no crop or it's already fertilized. Veggie crops only (zombie crops
   *  sell for nothing, so the game never fertilizes them). */
  markFertilized(oc: number, or: number): boolean { return markFertilized(this, oc, or); }
  /** World-space feet position at the FRONT (south, viewer-nearest) corner of a plot
   *  — where a Garden zombie teleports to when it fertilizes the crop there. */
  plotFrontSpot(oc: number, or: number): { x: number; y: number } { return plotFrontSpot(this, oc, or); }

  update(dt: number) {
    const now = Date.now();
    for (const p of this.plots.values()) {
      const c = p.crop;
      if (!c) continue;
      // Age is derived from real wall-clock time (now - plantedAt), NOT accumulated
      // from the render-loop dt. That keeps growth advancing correctly no matter how
      // long the tab was backgrounded (where rAF is throttled and dt is clamped) or
      // fully closed — this recomputes to the true elapsed time on the next frame.
      // A ripe crop stays ripe forever (no wither); age is capped at growMs so it
      // doesn't grow unbounded.
      c.ageMs = Math.min(Math.max(0, now - c.plantedAt), c.cfg.growMs);
      const ripe = c.ageMs >= c.cfg.growMs;
      // The LAST frame is the finished/harvestable look, shown only when ripe; the
      // earlier frames spread across the whole growing period. This keeps "looks
      // done" in sync with "is harvestable" (no premature finished sprite).
      const n = c.cfg.stages.length;
      const stage = ripe
        ? n - 1
        : Math.min(n - 2, Math.floor((c.ageMs / c.cfg.growMs) * (n - 1)));
      const stageFile = c.cfg.stages[stage];
      // On a stage change, re-lay out both halves (plants + ground soil copy).
      if (c.stageFile !== stageFile) layoutCrop(this, c, stageFile, p.oc, p.or);
      // Fertilized crops emit a slow trickle of leaves above their canopy the whole
      // time they exist (source: an infinite CCParticleFlower on the tile).
      if (c.fertilized) {
        c.fertEmitMs = (c.fertEmitMs ?? 0) - dt * 1000;
        if (c.fertEmitMs <= 0) {
          this.fx.burst(FERTILIZE_FX, c.sprite.x, c.baseY - FERT_CANOPY_DY, 1);
          c.fertEmitMs = FERT_EMIT_MS * (0.75 + Math.random() * 0.5);
        }
      }
    }
    this.fx.update(dt);
    tickSakuraPetals(this, dt);
    // Ripen fruit trees (swap to the fruit-bearing sprite when the timer elapses)
    // and advance animated decor. Both ride the one pass over the objects.
    const dtMs = dt * 1000;
    for (const o of this.objects.values()) {
      if (o.anim && advanceObjectAnim(o.anim, dtMs, this.playAnimationSound, motion.farm))
        applyObjectAnim(this, o.sprite, o.anim);
      if (!o.def.harvestValue || o.ready || now < o.readyAt) continue;
      o.ready = true;
      fitObjectSprite(this, o.sprite, o.def, o.oc, o.or, true, o.flipped, o);
    }
    // Runs LAST in the frame (after the farmer + zombies have moved), so the
    // footprint depth-sort sees final positions. Ground objects (roads/patch) share
    // their own layer and only need ordering among themselves.
    sortLayer(this.entityLayer);
    sortLayer(this.groundObjectLayer);
    // Mirror the depth order the entity sort just resolved onto the ground soil
    // copies, so a plot's dirt stacks EXACTLY like its plant does. sortLayer gives
    // every plant a unique zIndex, so this leaves no ties for cropGroundLayer to
    // break by child order — otherwise a plot re-laid-out on a stage change would
    // jump to the top of its depth tie and its dirt would draw over a plot in
    // front of it (whichever grew most recently "won").
    for (const p of this.plots.values())
      if (p.crop?.groundSprite) p.crop.groundSprite.zIndex = p.crop.sprite.zIndex;
  }
  /** Where the camera is looking, in world coordinates, so the blossom falls where
   *  it can be seen. Cheap enough to push every frame; main derives it from the
   *  world container's transform. */
  setViewBounds(x0: number, y0: number, x1: number, y1: number) { return setViewBounds(this, x0, y0, x1, y1); }
  // Position the cursor. "till" resolves free placement (green valid / red invalid);
  // "plant"/"remove" act on the plot under the tile; null (select) shows nothing.
  setCursor(col: number, row: number, tool: "till" | "plant" | "remove" | "grow" | null) { return setCursor(this, col, row, tool); }
  hideCursor() { return hideCursor(this); }

  // ---- placeable objects (trees / decor) ------------------------------------

  forEachFootprint(oc: number, or: number, w: number, h: number, fn: (k: string) => void) {
    for (let r = or; r < or + h; r++)
      for (let c = oc; c < oc + w; c++) fn(`${c},${r}`);
  }
  // In-bounds tiles an object blocks for MOVEMENT beyond its placement footprint (its
  // collideExtend overhangs). A horizontal flip mirrors the art, which in iso reflects
  // col<->row, so a flipped object's overhang offsets swap dc<->dr.
  private extensionTiles(def: PlaceableDef, oc: number, or: number, flipped: boolean): string[] {
    const out: string[] = [];
    for (const e of this.extensionOffsets(def, flipped)) {
      const c = oc + e.dc;
      const r = or + e.dr;
      if (c >= 0 && r >= 0 && c < this.w && r < this.h) out.push(`${c},${r}`);
    }
    return out;
  }
  // The overhang offsets in the orientation the object is actually placed in.
  private extensionOffsets(def: PlaceableDef, flipped: boolean): { dc: number; dr: number }[] {
    const ext = def.collideExtend;
    if (!ext?.length) return [];
    return flipped ? ext.map((e) => ({ dc: e.dr, dr: e.dc })) : ext;
  }
  private setExtensionBlocks(id: string, def: PlaceableDef, oc: number, or: number, flipped: boolean, add: boolean) {
    // Every placement change comes through here, whether or not the object has an
    // overhang, so this is where the derived wormhole links get dropped.
    topologyChanged(this);
    for (const t of this.extensionTiles(def, oc, or, flipped)) {
      let set = this.fenceBlock.get(t);
      if (add) {
        if (!set) this.fenceBlock.set(t, (set = new Set()));
        set.add(id);
      } else if (set) {
        set.delete(id);
        if (set.size === 0) this.fenceBlock.delete(t);
      }
    }
  }
  private footprintFits(oc: number, or: number, w: number, h: number): boolean {
    return oc >= 0 && or >= 0 && oc + w - 1 < this.w && or + h - 1 < this.h;
  }
  private footprintFree(oc: number, or: number, w: number, h: number, ignoreId?: string): boolean {
    for (let r = or; r < or + h; r++)
      for (let c = oc; c < oc + w; c++)
        if (this.tileOccupied(c, r, ignoreId)) return false;
    return true;
  }
  // World-space bottom-center anchor point of a w x h footprint at (oc,or).
  footprintAnchor(oc: number, or: number, w: number, h: number): { x: number; y: number } {
    const cx = ((oc + (w - 1) / 2) - (or + (h - 1) / 2)) * HW;
    const by = gridToScreen(oc + w - 1, or + h - 1).y + TILE_H;
    return { x: cx, y: by };
  }
  objectRenderY(def: PlaceableDef, y: number): number { return objectRenderY(this, def, y); }
  flatTileOffset(def: PlaceableDef, oc: number, or: number, flipped: boolean, turn = 0): { dx: number; dy: number } { return flatTileOffset(this, def, oc, or, flipped, turn); }

  // ---- Animated decor ------------------------------------------------------
  // Cells cut once per SHEET, not per placed object: ten tiki torches all flip
  // through the same four textures.
  animCells = new Map<string, Texture[]>();
  /** Play the tap-triggered animation on a placed object (the Parrot's squawk, the
   *  Taiko Drum's two hits). No-op for an object with no flipbook or a looping one. */
  triggerObjectAnimation(id: string): boolean { return triggerObjectAnimation(this, id); }
  /** Who is enshrined on this Memorial Statue, or null (unknown id, not a memorial,
   *  or an empty one). */
  memorialOccupant(id: string): FallenZombie | null { return memorialOccupant(this, id); }
  /** Enshrine `fallen` on the statue `id` (or clear it with null), rebuilding the
   *  stone rig. Returns false when `id` is not a Memorial Statue. Building the rig
   *  needs the species' part textures, which the zombie catalog loads up front, so
   *  this is synchronous. */
  setMemorialOccupant(id: string, fallen: FallenZombie | null): boolean { return setMemorialOccupant(this, id, fallen); }
  attachObjectLight(obj: FarmObject) { return attachObjectLight(this, obj); }

  // Center a def's footprint on the pointer tile. A turned object is transposed, so
  // the centering has to use the orientation it will actually be placed in — else
  // the ghost sits off the cursor by half the difference between its sides.
  resolveObjectOrigin(def: PlaceableDef, col: number, row: number, flipped = false): { oc: number; or: number } {
    const fp = objectFootprint(def, flipped);
    return { oc: col - Math.floor((fp.w - 1) / 2), or: row - Math.floor((fp.h - 1) / 2) };
  }
  canPlaceObject(oc: number, or: number, def: PlaceableDef, ignoreId?: string, flipped = false): boolean {
    const fp = objectFootprint(def, flipped);
    const place = this.placementBounds(def, flipped, oc, or);
    return (
      this.footprintFits(oc, or, fp.w, fp.h) &&
      this.footprintFree(place.oc, place.or, place.w, place.h, ignoreId)
    );
  }

  /** The first free origin for this def, scanned row-major from the farm's near corner,
   *  or null when nothing on the farm can hold it. Object positions live only in the
   *  presentation layout, so this is how the reconcile re-homes a server-owned object
   *  whose saved position was lost — without it that object can never be drawn again.
   *  With `near`, the free origin closest to that tile instead: an object whose old spot is
   *  taken belongs beside it, not in the far corner of the farm. */
  findFreeOrigin(def: PlaceableDef, flipped = false, near?: { oc: number; or: number }): { oc: number; or: number } | null {
    const fp = objectFootprint(def, flipped);
    let best: { oc: number; or: number } | null = null;
    let bestDist = Infinity;
    for (let or = 0; or + fp.h - 1 < this.h; or++)
      for (let oc = 0; oc + fp.w - 1 < this.w; oc++) {
        const dist = near ? (oc - near.oc) ** 2 + (or - near.or) ** 2 : 0;
        if (dist >= bestDist || !this.canPlaceObject(oc, or, def, undefined, flipped)) continue;
        if (!near) return { oc, or };
        best = { oc, or };
        bestDist = dist;
      }
    return best;
  }

  // Place a new object (id auto-generated) or restore one (id given). For fruit
  // trees, `readyAt` sets when fruit ripens (defaults to now + growMs for a fresh
  // placement); a past readyAt means it's already ripe (offline growth). Returns
  // the object id, or null if the footprint isn't valid.
  placeObject(def: PlaceableDef, oc: number, or: number, id?: string, readyAt?: number,
    turn = 0, memorial?: FallenZombie): string | null {
    // Clamped here rather than at the call sites because this is the ONE door every
    // object comes through — a purchase, a restored save, a gift, a friend's farm. An
    // object whose art carries writing keeps its footprint AND its art unturned, so the
    // two can never disagree, and a save that already stored an orientation self-heals.
    turn = normalizeTurn(def, turn);
    const flipped = turnFlip(def, turn);
    if (!this.canPlaceObject(oc, or, def, id, flipped)) return null;
    const now = Date.now();
    const ra = def.growMs ? readyAt ?? now + def.growMs : 0;
    const ready = def.growMs ? now >= ra : false;
    const sprite = new Sprite();
    // The far wall is a plain second sprite; the near-wall overlay + its mask only
    // exist for an object whose contents must stand between the two layers.
    const backSprite = def.backSprite ? new Sprite() : undefined;
    const frontOverlay = def.petPen ? new Container() : undefined;
    const frontMask = def.petPen ? new Graphics() : undefined;
    if (frontOverlay && frontMask) frontOverlay.mask = frontMask;
    const anim = makeObjectAnim(this, def, sprite);
    fitObjectSprite(this, sprite, def, oc, or, ready, flipped,
      { backSprite, frontOverlay, turn, anim });
    const layer = isGroundObject(this, def) ? this.groundObjectLayer : this.entityLayer;
    if (backSprite) layer.addChild(backSprite);
    layer.addChild(sprite);
    if (frontOverlay) layer.addChild(frontOverlay);
    if (frontMask) layer.addChild(frontMask);
    const oid = id ?? this.mintId();
    const obj: FarmObject = { id: oid, def, oc, or, sprite, backSprite,
      frontOverlay, frontMask, anim, readyAt: ra, ready, flipped, turn };
    this.objects.set(oid, obj);
    attachObjectLight(this, obj);
    if (memorial) setMemorialOccupant(this, oid, memorial); // restoring an enshrined statue
    const fp = objectFootprint(def, flipped);
    const placement = this.placementBounds(def, flipped, oc, or);
    this.forEachFootprint(placement.oc, placement.or, placement.w, placement.h, (t) => this.tileObject.set(t, oid));
    this.setPathFootprint(oid, oc, or, fp.w, fp.h, true);
    this.setExtensionBlocks(oid, def, oc, or, flipped, true);
    return oid;
  }
  // The placed storage shed's id (there is at most one), or null. A shed is any
  // placed object carrying a storageSlots capacity.
  shedId(): string | null {
    for (const o of this.objects.values()) if (o.def.storageSlots) return o.id;
    return null;
  }
  // The placed Mausoleum's id (the zombie-storage building), or null. At most one.
  mausoleumId(): string | null {
    for (const o of this.objects.values()) if (o.def.zombieStorage) return o.id;
    return null;
  }

  /** The placed Zombie Pot's object id (for the combine-timer bar), or null. */
  zombiePotId(): string | null {
    for (const o of this.objects.values()) if (o.def.zombiePot) return o.id;
    return null;
  }

  /** Every placed Zombie Pot id. Jobs are keyed to these ids so each physical pot
   * opens and advances its own combine. */
  zombiePotIds(): string[] {
    const ids: string[] = [];
    for (const o of this.objects.values()) if (o.def.zombiePot) ids.push(o.id);
    return ids;
  }

  zombiePotCount(): number {
    return this.zombiePotIds().length;
  }

  /** How many objects of this catalog key are on the farm. Loot eligibility needs it:
   * a `unique` drop stops being ownership-visible once it has been placed, so without
   * this the offline roll would keep re-awarding a decoration already standing outside. */
  placedCount(key: string): number {
    let n = 0;
    for (const o of this.objects.values()) if (o.def.key === key) n++;
    return n;
  }

  // Does the player own a colored grave of this class? Colored graves gate
  // planting the matching zombie class (Blue/Red/Silver); Green needs none.
  hasGrave(color: "Blue" | "Red" | "Silver" | "Obsidian"): boolean {
    for (const o of this.objects.values()) if (o.def.graveColor === color) return true;
    return false;
  }

  // The placed Zombie Patch's id (gathers zombies to nap), or null. At most one.
  patchId(): string | null {
    for (const o of this.objects.values()) if (o.def.zombiePatch) return o.id;
    return null;
  }

  /** Every placed Pet Pen with its tile bounds, in pen order: pen i shows the pets
   * in slot group i (see petPens.ts). Ordered by instance id so the numbering holds
   * across a reload and a move. Normal actors still see each full object footprint
   * as solid; only cosmetic pen pets use these interiors. */
  petPens(): { id: string; bounds: { oc: number; or: number; tileW: number; tileH: number } }[] {
    const pens: { id: string; bounds: { oc: number; or: number; tileW: number; tileH: number } }[] = [];
    for (const o of this.objects.values()) {
      if (!o.def.petPen) continue;
      const fp = objectFootprint(o.def, o.flipped);
      pens.push({ id: o.id, bounds: { oc: o.oc, or: o.or, tileW: fp.w, tileH: fp.h } });
    }
    return pens.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  /** Rebuild each Pet Pen's near-wall mask from the pets standing inside IT
   * (`insideByPen` is keyed by pen id). A rectangle per pet is enough: transparent
   * pixels in the wall art stay transparent, so only actual rail pixels over a pet
   * come forward. The far wall needs no mask at all — pets are south of it and the
   * depth sort already puts them in front. */
  updatePetPenOcclusion(insideByPen: ReadonlyMap<string, Container[]>) { return updatePetPenOcclusion(this, insideByPen); }

  // Plowing Monolith placed → plowing costs no gold.
  hasPlowFree(): boolean {
    for (const o of this.objects.values()) if (o.def.plowFree) return true;
    return false;
  }
  // Speed Monolith placed → farming actions (plow/plant/harvest) are instant.
  hasFastWork(): boolean {
    for (const o of this.objects.values()) if (o.def.fastWork) return true;
    return false;
  }
  // Mutant Monolith placed → mutant-zombie crops grow in half the time.
  hasMutantMonolith(): boolean {
    for (const o of this.objects.values()) if (o.def.mutantMonolith) return true;
    return false;
  }
  // Clay Monolith placed → Zombie Pot combines in 15 min (0.25x timer).
  hasCombineMonolith(): boolean {
    for (const o of this.objects.values()) if (o.def.combineFast) return true;
    return false;
  }
  // Zombie Pot placed → combining two zombies is available.
  hasZombiePot(): boolean {
    for (const o of this.objects.values()) if (o.def.zombiePot) return true;
    return false;
  }
  /** Count of currently-placed objects by catalog key — used to seed the server-owned
   *  object ownership (Phase D) so already-placed placeables stay refundable. */
  objectKeyCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const o of this.objects.values()) counts[o.def.key] = (counts[o.def.key] ?? 0) + 1;
    return counts;
  }
  /** Origins of every PLOWED-and-empty plot — the soil a plant can go into. Used once
   *  on load to import a migrating save's tilled soil into the server-owned soil state
   *  (a planted plot is excluded: its crop already represents that soil). */
  plowedPlotOrigins(): { oc: number; or: number }[] {
    const out: { oc: number; or: number }[] = [];
    for (const p of this.plots.values()) {
      if (p.state === "plowed" && !p.crop) out.push({ oc: p.oc, or: p.or });
    }
    return out;
  }
  // The footprint tiles of the placed Zombie Patch, for zombies to gather onto.
  patchRestTiles(): { col: number; row: number }[] | null {
    for (const o of this.objects.values()) {
      if (!o.def.zombiePatch) continue;
      const tiles: { col: number; row: number }[] = [];
      const fp = objectFootprint(o.def, o.flipped);
      for (let r = o.or; r < o.or + fp.h; r++)
        for (let c = o.oc; c < o.oc + fp.w; c++) tiles.push({ col: c, row: r });
      return tiles;
    }
    return null;
  }

  // Swap an object's type in place (same origin) — used to UPGRADE the storage
  // shed to the next tier without re-placing it. Returns false if the new
  // footprint wouldn't fit. Caller must have the new def's texture loaded.
  replaceObjectDef(id: string, def: PlaceableDef): boolean {
    const o = this.objects.get(id);
    if (!o) return false;
    const was = objectFootprint(o.def, o.flipped);
    const now = objectFootprint(def, o.flipped);
    const wasPlace = this.placementBounds(o.def, o.flipped, o.oc, o.or);
    const nowPlace = this.placementBounds(def, o.flipped, o.oc, o.or);
    this.forEachFootprint(wasPlace.oc, wasPlace.or, wasPlace.w, wasPlace.h, (t) => this.tileObject.delete(t));
    if (!this.footprintFits(o.oc, o.or, now.w, now.h) ||
        !this.footprintFree(nowPlace.oc, nowPlace.or, nowPlace.w, nowPlace.h, id)) {
      // restore the old footprint occupancy and bail
      this.forEachFootprint(wasPlace.oc, wasPlace.or, wasPlace.w, wasPlace.h, (t) => this.tileObject.set(t, id));
      return false;
    }
    this.setPathFootprint(id, o.oc, o.or, was.w, was.h, false);
    this.setExtensionBlocks(id, o.def, o.oc, o.or, o.flipped, false);
    o.def = def;
    // An upgrade shows what was bought. A skin chosen for the old tier is dropped
    // rather than carried over, so the shed the player just paid for is the shed
    // they see; the old look is still one tap away in the appearance picker, which
    // has just gained a card rather than lost one.
    o.skin = undefined;
    o.ready = def.growMs ? o.ready : false;
    fitObjectSprite(this, o.sprite, def, o.oc, o.or, true, o.flipped, o);
    this.forEachFootprint(nowPlace.oc, nowPlace.or, nowPlace.w, nowPlace.h, (t) => this.tileObject.set(t, id));
    this.setPathFootprint(id, o.oc, o.or, now.w, now.h, true);
    this.setExtensionBlocks(id, def, o.oc, o.or, o.flipped, true);
    return true;
  }

  /** Dress an object in another def's art, or (null) put it back in its own.
   *
   *  Cosmetic only: `def` is untouched, so capacity, sell value and every footprint
   *  read carry on from the real object. Refuses a skin whose art would not sit
   *  where this object's does — the caller decides which skins are UNLOCKED
   *  (objectSkinOptions), this decides which are safe to draw, and a saved or
   *  visited farm is checked by both. Caller must have the skin's texture loaded. */
  setObjectSkin(id: string, skin: PlaceableDef | null): boolean {
    const o = this.objects.get(id);
    if (!o) return false;
    if (skin && !skinCompatible(o.def, skin)) return false;
    // "No skin" and "skinned as myself" are one state: keeping a self-skin would
    // outlive the next upgrade and pin the shed to art it has grown out of.
    o.skin = skin && skin.key !== o.def.key ? skin : undefined;
    fitObjectSprite(this, o.sprite, o.def, o.oc, o.or, o.ready, o.flipped, o);
    return true;
  }

  /** The appearance an object is wearing, or null when it wears its own. */
  objectSkinOf(id: string): PlaceableDef | null {
    return this.objects.get(id)?.skin ?? null;
  }

  // Relocate an existing object; false if the destination footprint is invalid.
  // `turn`, when given, also commits a new orientation (the Move tool lets you
  // rotate while carrying); omitted keeps the object's current one.
  moveObject(id: string, oc: number, or: number, turn?: number): boolean {
    const obj = this.objects.get(id);
    // The drop is validated in the orientation it lands in, not the one it was
    // picked up in — turning a hedge mid-carry changes which tiles it needs.
    const asked = turn ?? obj?.turn ?? 0;
    const nextTurn = obj ? normalizeTurn(obj.def, asked) : asked;
    const next = obj ? turnFlip(obj.def, nextTurn) : false;
    if (!obj || !this.canPlaceObject(oc, or, obj.def, id, next)) return false;
    const was = objectFootprint(obj.def, obj.flipped);
    const wasPlace = this.placementBounds(obj.def, obj.flipped, obj.oc, obj.or);
    this.forEachFootprint(wasPlace.oc, wasPlace.or, wasPlace.w, wasPlace.h, (t) => this.tileObject.delete(t));
    this.setPathFootprint(id, obj.oc, obj.or, was.w, was.h, false);
    this.setExtensionBlocks(id, obj.def, obj.oc, obj.or, obj.flipped, false);
    obj.oc = oc;
    obj.or = or;
    obj.flipped = next;
    obj.turn = nextTurn;
    fitObjectSprite(this, obj.sprite, obj.def, oc, or, obj.ready, obj.flipped, obj);
    fitMemorialRig(this, obj);
    positionObjectLight(this, obj);
    const fp = objectFootprint(obj.def, obj.flipped);
    const placement = this.placementBounds(obj.def, obj.flipped, oc, or);
    this.forEachFootprint(placement.oc, placement.or, placement.w, placement.h, (t) => this.tileObject.set(t, id));
    this.setPathFootprint(id, oc, or, fp.w, fp.h, true);
    this.setExtensionBlocks(id, obj.def, oc, or, obj.flipped, true);
    return true;
  }

  /** Show a working object's state art (the Zombie Pot's lid while a combine cooks).
   *  The job itself lives outside the Field, so its owner pushes the state in — see
   *  the per-pot loop in main.ts. No-op for objects with no state art, and for a
   *  state that is already showing. Returns true when the look actually changed. */
  setObjectWork(id: string, work: ObjectWork | null): boolean {
    const o = this.objects.get(id);
    if (!o || !o.def.busySprite) return false;
    const next = work ?? undefined;
    if (o.work === next) return false;
    o.work = next;
    fitObjectSprite(this, o.sprite, o.def, o.oc, o.or, o.ready, o.flipped, o);
    return true;
  }

  // Is this object a fruit tree with ripe fruit ready to harvest?
  isObjectReady(id: string): boolean {
    const o = this.objects.get(id);
    return !!o && !!o.def.harvestValue && o.ready;
  }
  /** Hover-card projection for a placed fruit tree. */
  treeInfoAtPoint(x: number, y: number):
    { name: string; ripe: boolean; remainingMs: number; fertilized: false } | null {
    const id = this.objectAtPoint(x, y);
    const o = id ? this.objects.get(id) : null;
    if (!o?.def.harvestValue) return null;
    return {
      name: o.def.name,
      ripe: o.ready,
      remainingMs: o.ready ? 0 : Math.max(0, o.readyAt - Date.now()),
      fertilized: false,
    };
  }
  /** Every ripe fruit tree, for farm-wide harvest powers. */
  ripeTreeIds(): string[] {
    return [...this.objects.values()]
      .filter((o) => !!o.def.harvestValue && o.ready)
      .map((o) => o.id);
  }
  // Reconcile a fruit tree's ripen timer with the authoritative server state.
  // This also restores the ripe presentation when a local harvest is rejected.
  syncObjectReadyAt(id: string, readyAt: number): boolean {
    const o = this.objects.get(id);
    if (!o || !o.def.harvestValue) return false;
    o.readyAt = readyAt;
    o.ready = Date.now() >= readyAt;
    fitObjectSprite(this, o.sprite, o.def, o.oc, o.or, o.ready, o.flipped, o);
    return true;
  }
  // Harvest a ripe fruit tree: award its value, reset it to growing. Returns the
  // gold value, or null if it wasn't a ripe fruit tree.
  harvestObject(id: string): number | null {
    const o = this.objects.get(id);
    if (!o || !o.def.harvestValue || !o.ready) return null;
    o.ready = false;
    o.readyAt = Date.now() + (o.def.growMs ?? 0);
    fitObjectSprite(this, o.sprite, o.def, o.oc, o.or, false, o.flipped, o);
    return o.def.harvestValue;
  }
  removeObject(id: string): PlaceableDef | null {
    const obj = this.objects.get(id);
    if (!obj) return null;
    if (this.highlightedObj === id) this.highlightedObj = null;
    // A Memorial Statue can be sold or shelved, but the zombie carved on it must
    // not go with it: the shed stores a key and a count, and a sale stores nothing
    // at all. Hand the occupant back before the object stops existing. Announced
    // here rather than at the call sites so every removal path — sell, store, the
    // Remove tool, and anything added later — is covered by construction.
    if (obj.memorial) this.onMemorialReleased?.(obj.memorial);
    const fp = objectFootprint(obj.def, obj.flipped);
    const placement = this.placementBounds(obj.def, obj.flipped, obj.oc, obj.or);
    this.forEachFootprint(placement.oc, placement.or, placement.w, placement.h, (t) => this.tileObject.delete(t));
    this.setPathFootprint(id, obj.oc, obj.or, fp.w, fp.h, false);
    this.setExtensionBlocks(id, obj.def, obj.oc, obj.or, obj.flipped, false);
    destroyObjectSprites(this, obj);
    destroyObjectLight(this, obj);
    this.objects.delete(id);
    return obj.def;
  }
  // Tint the object under a tool's cursor so the player sees what it will act on;
  // pass null to clear. No-op if the same object already wears the same wash.
  //
  // A recoloured placeable (Black Fence Gate, Pink Iron Fence) is the base art plus
  // a sprite tint, so the wash has to compose with that colour rather than replace
  // it: clearing back to white would strip the recolour and leave the pale base art
  // until the farm was rebuilt, and washing to bare red would flash a black gate
  // bright. Multiply both ways — white is the identity, so an untinted object is
  // unaffected.
  setObjectHighlight(id: string | null, wash: number = OBJECT_WASH_REMOVE) { return setObjectHighlight(this, id, wash); }
  objectDefOf(id: string): PlaceableDef | null {
    return this.objects.get(id)?.def ?? null;
  }
  objectOriginOf(id: string): { oc: number; or: number } | null {
    const o = this.objects.get(id);
    return o ? { oc: o.oc, or: o.or } : null;
  }
  // Current orientation of a placed object (for the Move tool to carry it over).
  objectTurnOf(id: string): number {
    return this.objects.get(id)?.turn ?? 0;
  }
  // Rotate tool: turn a placed object one step, in place. For most art that is a
  // mirror on the vertical axis, which transposes the footprint (see objectFootprint)
  // and so can be BLOCKED — a hedge turned across its neighbours has nowhere to go.
  // A road bend instead steps to the next corner in its `turns` list.
  /** Turn a placed object a quarter turn. False when it did not turn — either the
   *  turned footprint has no room, or the object's art must never be mirrored
   *  (`canMirrorObject`). Callers check that second case first so they can say which
   *  it was. */
  flipObject(id: string): boolean {
    const o = this.objects.get(id);
    if (!o || !canMirrorObject(o.def)) return false;
    return this.moveObject(id, o.oc, o.or, (o.turn + 1) % turnCount(o.def));
  }
  // World point the farmer walks to in order to harvest this object (its base).
  objectWorkPoint(id: string): { x: number; y: number } | null {
    const o = this.objects.get(id);
    if (!o) return null;
    const fp = objectFootprint(o.def, o.flipped);
    const base = this.footprintAnchor(o.oc, o.or, fp.w, fp.h);
    return clampPointToGrid(base.x, base.y, this.w, this.h);
  }

  /** The front-most tile of a placed object's footprint — the one its art stands on
   *  (see footprintAnchor, which drops half a tile below this to find the base).
   *
   *  It is COVERED by the object, so it is never somewhere to put a zombie down: the
   *  caller steps out from here to the nearest open ground (see
   *  ZombieField.objectArrivalTile). Null once the object is gone. */
  objectAnchorTile(id: string): { col: number; row: number } | null {
    const o = this.objects.get(id);
    if (!o) return null;
    const fp = objectFootprint(o.def, o.flipped);
    return { col: o.oc + fp.w - 1, row: o.or + fp.h - 1 };
  }
  clearTillSelection() { return clearTillSelection(this); }
  // Center/size for a queued-object footprint marker.
  objectHighlightArea(id: string): { x: number; y: number; tiles: number } | null { return objectHighlightArea(this, id); }
  // Topmost object whose (tall) sprite contains world point (wx,wy) — so a tree
  // is clickable anywhere on its art, not just its footprint tile.
  //
  // `ignoreId` skips one object. An object carried by the Move tool stays on the
  // farm and stays drawn while it is in hand, so asking "what am I hovering over?"
  // mid-carry would otherwise keep answering with the thing being carried.
  objectAtPoint(wx: number, wy: number, ignoreId?: string): string | null {
    let best: FarmObject | null = null;
    for (const o of this.objects.values()) {
      if (o.id === ignoreId) continue;
      const s = o.sprite;
      let hit: boolean;
      if (o.def.petPen) {
        // The pen texture fills a rectangle but its actual fence is an isometric
        // diamond. Reject the large transparent corner triangles so clicks beside
        // the pen continue to target the ground instead of opening pet management.
        const grid = screenToGrid(wx, wy);
        const fp = objectFootprint(o.def, o.flipped);
        hit = grid.col >= o.oc - 0.5 && grid.col <= o.oc + fp.w - 0.5 &&
          grid.row >= o.or - 0.5 && grid.row <= o.or + fp.h - 0.5;
      } else if (o.def.category === "tree") {
        const top = s.y - s.height;
        const canopyBottom = top + s.height * TREE_CANOPY_HEIGHT_RATIO;
        const canopyHalfW = s.width * TREE_CANOPY_WIDTH_RATIO * 0.5;
        const trunkHalfW = s.width * TREE_TRUNK_WIDTH_RATIO * 0.5;
        hit = (wy >= top && wy <= canopyBottom &&
          wx >= s.x - canopyHalfW && wx <= s.x + canopyHalfW) ||
          (wy >= canopyBottom && wy <= s.y &&
            wx >= s.x - trunkHalfW && wx <= s.x + trunkHalfW);
      } else hit = wx >= s.x - s.width * 0.5 && wx <= s.x + s.width * 0.5 &&
        wy >= s.y - s.height && wy <= s.y;
      if (hit) {
        if (!best || o.oc + o.or > best.oc + best.or) best = o;
      }
    }
    return best ? best.id : null;
  }
  // Placement/move preview: a tinted ghost of the object at the snapped origin
  // (green tint if placeable, red if blocked). `ignoreId` = the object being moved.
  setObjectCursor(def: PlaceableDef, col: number, row: number, ignoreId?: string, turn = 0): { oc: number; or: number; valid: boolean } { return setObjectCursor(this, def, col, row, ignoreId, turn); }
  // Turn the placement ghost in place — the Rotate control uses this to spin the
  // current preview without waiting for a pointer move. Turning an object transposes
  // its footprint, so this is a full re-resolve against the tile the ghost is
  // sitting on: where it lands, which tiles it would take, and whether it still
  // fits all change with the orientation.
  setGhostTurn(turn: number) { return setGhostTurn(this, turn); }
  get ghostTurn(): number {
    return this.ghostTurnIndex;
  }
  hideObjectCursor() { return hideObjectCursor(this); }
  // ---- persistence ----------------------------------------------------------

  // Snapshot every plot for saving. Crop timers are stored as the absolute plantedAt
  // epoch (the live source of truth) so growth keeps advancing while the game is
  // closed and is recomputed exactly on reload — no drift from the frozen render loop.
  serialize(): PlotSave[] { return serialize(this); }
  // Rebuild all plots from a save. `resolve` maps a crop key to its config
  // (from the plant/zombie catalog); an unknown key falls back to a plowed plot.
  restore(plots: PlotSave[], resolve: (key: string) => CropConfig | undefined) { return restore(this, plots, resolve); }
  /** Adopt authoritative timers/fertilization without tearing down plots whose
   *  identity and soil state already agree. A structural disagreement still uses
   *  the full restore path so rejected optimistic actions are visibly corrected. */
  reconcilePlots(plots: PlotSave[], resolve: (key: string) => CropConfig | undefined) { return reconcilePlots(this, plots, resolve); }
  /** The catalog key of every object standing on the farm, one entry per placed copy.
   *  What the derived capacities are a function of (see armyCapacity.ts) — they have
   *  no business going through the save serializer to read a key off a save record. */
  placedKeys(): Generator<string> { return placedKeys(this); }
  serializeObjects(): PlacedObjectSave[] { return serializeObjects(this); }
  // Rebuild placed objects from a save. `resolve` maps a def key to its config;
  // `catalog` is the whole placeable catalog, needed only to judge a saved
  // appearance override (which skins an object has unlocked is a fact about the
  // catalog's ladder, not about this one save). Omitting it restores the objects
  // wearing their own art.
  restoreObjects(saves: PlacedObjectSave[], resolve: (key: string) => PlaceableDef | undefined, catalog: Iterable<PlaceableDef> = []) { return restoreObjects(this, saves, resolve, catalog); }

  /** A local id for a newly placed object that cannot collide with one already in play. */
  private mintId(): string {
    const { id, next } = mintObjectId(this.nextObjId, this.objects);
    this.nextObjId = next;
    return id;
  }

  // The field's public API that lives in src/field/: each forwarder hands the call to that
  // module. Read the module for the rule; the class keeps the state.
}
