// Saving and loading the field: plots and placed objects to and from the save, and
// reconciling plots with the server's. Split out of Field.ts.
import type { Field } from "../Field";
import { Sprite } from "pixi.js";
import { DIRT_FILE, HOLE_FILE, PlaceableDef, PLOWED_FILE, SEED_FILE, turnFlip } from "../assets";
import { objectIdFloor } from "../objectIds";
import { resolveObjectSkin } from "../objectSkins";
import type { PlacedObjectSave, PlotSave } from "../save/schema";
import { sanitizeFallenUncapped, type FallenZombie } from "../zombie/memorial";
import { PLOT, destroyCrop, objectFootprint, savedTurn } from "./model";
import type { CropConfig, Planting, Plot, PlotState } from "./model";
import { topologyChanged } from "./pathing";
import { layoutCrop } from "./crops";
import { destroyObjectSprites, destroyObjectLight } from "./objectSprites";

export function serialize(field: Field): PlotSave[] {
  const out: PlotSave[] = [];
  for (const p of field.plots.values()) {
    const ps: PlotSave = { oc: p.oc, or: p.or, state: p.state };
    if (p.crop) {
      ps.crop = {
        key: p.crop.cfg.key,
        isZombie: !!p.crop.cfg.isZombie,
        plantedAt: p.crop.plantedAt,
        growMs: p.crop.cfg.growMs,
        fertilized: p.crop.fertilized,
      };
    }
    out.push(ps);
  }
  return out;
}

export function restore(field: Field, plots: PlotSave[], resolve: (key: string) => CropConfig | undefined) {
  // Tear down any existing plots/crops (fresh field at startup = no-op).
  for (const p of field.plots.values()) {
    p.soil.destroy();
    if (p.crop) destroyCrop(p.crop);
  }
  field.plots.clear();
  field.tilePlot.clear();
  field.reserved.clear();
  field.plotLayer.removeChildren();

  const soilFile: Record<PlotState, string> = {
    plowed: PLOWED_FILE,
    planted: SEED_FILE,
    dirt: DIRT_FILE,
    hole: HOLE_FILE,
  };
  const now = Date.now();
  for (const ps of plots) {
    const { oc, or } = ps;
    if (!field.fits(oc, or) || !field.areaFree(oc, or)) continue; // stale/overlapping
    const k = field.key(oc, or);
    const soil = new Sprite();
    field.fit(soil, field.assets.soil[soilFile[ps.state]], oc, or, PLOT);
    field.plotLayer.addChild(soil);
    const plot: Plot = { oc, or, soil, state: ps.state };
    field.plots.set(k, plot);
    field.forEachTile(oc, or, (t) => field.tilePlot.set(t, k));

    if (ps.state === "planted" && ps.crop) {
      const base = resolve(ps.crop.key);
      if (base) {
        const cfg: CropConfig = {
          ...base,
          growMs: ps.crop.growMs,
          isZombie: ps.crop.isZombie,
        };
        // plantedAt is the persisted absolute truth; the ageMs cache is derived from
        // it here (and re-derived every frame in update()). Clamp the cache to growMs
        // so a crop that finished growing while the game was closed reads as ripe.
        const ageMs = Math.max(0, Math.min(cfg.growMs, now - ps.crop.plantedAt));
        const crop: Planting = { cfg, plantedAt: ps.crop.plantedAt, ageMs, sprite: new Sprite(), baseY: 0, fertilized: ps.crop.fertilized };
        // layoutCrop parents by stage; the update(0) below then re-layers it to
        // match its restored age (seed -> ground layer, grown -> entity layer).
        crop.baseY = layoutCrop(field, crop, cfg.stages[0], oc, or);
        plot.crop = crop;
      } else {
        // Unknown crop key: leave a plowed plot rather than a broken one.
        plot.state = "plowed";
        field.fit(soil, field.assets.soil[PLOWED_FILE], oc, or, PLOT);
      }
    }
  }
  field.update(0); // set correct growth-stage textures immediately (no flash)
}

export function reconcilePlots(field: Field, plots: PlotSave[], resolve: (key: string) => CropConfig | undefined) {
  const wanted = new Map(plots.map((p) => [field.key(p.oc, p.or), p]));
  let sameStructure = wanted.size === plots.length && wanted.size === field.plots.size;
  if (sameStructure) {
    for (const [key, current] of field.plots) {
      const next = wanted.get(key);
      if (
        !next ||
        current.state !== next.state ||
        (current.state === "planted" &&
          (!current.crop || !next.crop || current.crop.cfg.key !== next.crop.key))
      ) {
        sameStructure = false;
        break;
      }
    }
  }
  if (!sameStructure) {
    restore(field, plots, resolve);
    return;
  }

  const now = Date.now();
  for (const [key, current] of field.plots) {
    if (current.state !== "planted" || !current.crop) continue;
    const saved = wanted.get(key)!.crop!;
    const base = resolve(saved.key);
    if (!base) {
      restore(field, plots, resolve);
      return;
    }
    current.crop.cfg = {
      ...base,
      growMs: saved.growMs,
      isZombie: saved.isZombie,
    };
    current.crop.plantedAt = saved.plantedAt;
    current.crop.ageMs = Math.max(0, Math.min(saved.growMs, now - saved.plantedAt));
    current.crop.fertilized = saved.fertilized;
  }
  field.update(0);
}

export function* placedKeys(field: Field): Generator<string> {
  for (const o of field.objects.values()) yield o.def.key;
}

export function serializeObjects(field: Field): PlacedObjectSave[] {
  const out: PlacedObjectSave[] = [];
  for (const o of field.objects.values()) {
    const s: PlacedObjectSave = { id: o.id, key: o.def.key, oc: o.oc, or: o.or };
    if (o.def.harvestValue) s.readyAt = o.readyAt; // fruit-tree ripen timer
    // Orientation. Art that turns by mirroring keeps writing `rotation` (0/1); a
    // piece with its own art per corner writes the corner index instead, so a road
    // bend saved by an older build — where the only orientations WERE mirror or
    // not — comes back as the corner it drew, not as a different one.
    if (o.def.turns) { if (o.turn) s.turn = o.turn; }
    else if (o.flipped) s.rotation = 1;
    if (o.skin) s.skin = o.skin.key; // cosmetic appearance override, never the real key
    if (o.memorial) s.memorial = o.memorial; // the zombie enshrined on this plinth
    out.push(s);
  }
  return out;
}

/** Re-place one saved object, tolerating a saved position that its real footprint
 *  no longer fits.
 *
 *  Saves written before a turned object transposed its footprint (see
 *  objectFootprint) recorded the origin of a rectangle laid out the OTHER way
 *  round, so a hedge saved hard against the farm's east edge, or butted up against
 *  its neighbour, can now want tiles that are off the map or already taken.
 *  Losing the object is the one outcome a player cannot undo, so give ground in
 *  this order: nudge it back inside the farm, then, failing that, drop the flip
 *  and keep the object. Returns whether it made it onto the farm. */
export function restoreOneObject(field: Field, def: PlaceableDef, s: PlacedObjectSave, memorial?: FallenZombie): boolean {
  const attempt = (turn: number): boolean => {
    const fp = objectFootprint(def, turnFlip(def, turn));
    // Clamp rather than reject: an origin one tile past the edge is a legal object
    // in the wrong place, not a missing one.
    const oc = Math.max(0, Math.min(s.oc, field.w - fp.w));
    const or = Math.max(0, Math.min(s.or, field.h - fp.h));
    return !!field.placeObject(def, oc, or, s.id, s.readyAt, turn, memorial);
  };
  const saved = savedTurn(def, s);
  return attempt(saved) || (!!saved && attempt(0));
}

export function restoreObjects(field: Field, saves: PlacedObjectSave[], resolve: (key: string) => PlaceableDef | undefined, catalog: Iterable<PlaceableDef> = []) {
  for (const o of field.objects.values()) {
    destroyObjectSprites(field, o);
    destroyObjectLight(field, o);
  }
  field.objects.clear();
  field.tileObject.clear();
  field.pathObject.clear();
  field.fenceBlock.clear();
  topologyChanged(field);
  const restored: string[] = [];
  for (const s of saves) {
    const def = resolve(s.key);
    if (!def) continue;
    // A memorial occupant comes straight out of a save file, so it goes through
    // the same shape check the graveyard list does before a rig is built from it.
    // Uncapped: this is an ENSHRINED zombie, which the graveyard's cap never
    // counts (see sanitizeFallenUncapped).
    const memorial = s.memorial ? sanitizeFallenUncapped([s.memorial])[0] : undefined;
    restoreOneObject(field, def, s, memorial);
    // Appearance last: the object has to exist before it can be dressed, and a
    // skin that is no longer legal for it (a hand-edited save, a visited farm)
    // is dropped here rather than drawn.
    if (s.skin) field.setObjectSkin(s.id, resolveObjectSkin(def, s.skin, catalog));
    restored.push(s.id); // reserve the id even if the object could not be re-placed
  }
  // Monotonic: a save whose objects all carry server instance ids scans to nothing,
  // and dropping the counter back would re-issue ids this session already aliased to
  // live server objects. See src/objectIds.ts for what that used to destroy.
  field.nextObjId = objectIdFloor(field.nextObjId, restored);
}
