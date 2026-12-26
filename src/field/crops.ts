// Crop plots: tilling, planting, growth, ripeness, harvest and fertilizer, and laying a
// crop's sprites out on its plot. Split out of Field.ts.
import type { Field } from "../Field";
import { Sprite } from "pixi.js";
import { DIRT_FILE, HOLE_FILE, PLOWED_FILE, SEED_FILE } from "../assets";
import { gridToScreen, TILE_H, TILE_W, tileCenter } from "../iso";
import { setFootprint } from "../depthSort";
import { plotsTouch } from "../zombie/cropMutations";
import { PLOT, destroyCrop, isFlatStage } from "./model";
import type { CropConfig, HarvestResult, Planting, ZombieMutationContext } from "./model";

export function canPlant(field: Field, col: number, row: number): boolean {
  const at = field.plotOriginAt(col, row);
  if (!at) return false;
  const p = field.plots.get(field.key(at.oc, at.or))!;
  return p.state === "plowed" && !p.crop;
}

export function isRipe(field: Field, col: number, row: number): boolean {
  const at = field.plotOriginAt(col, row);
  if (!at) return false;
  const c = field.plots.get(field.key(at.oc, at.or))!.crop;
  return !!c && c.ageMs >= c.cfg.growMs;
}

export function hasCrop(field: Field, col: number, row: number): boolean {
  const at = field.plotOriginAt(col, row);
  return !!at && !!field.plots.get(field.key(at.oc, at.or))!.crop;
}

export function cropInfoAt(field: Field, col: number, row: number): { name: string; isZombie: boolean; ripe: boolean; remainingMs: number; growMs: number; fertilized: boolean; noInstaGrow: boolean } | null {
  const at = field.plotOriginAt(col, row);
  if (!at) return null;
  const c = field.plots.get(field.key(at.oc, at.or))!.crop;
  if (!c) return null;
  return {
    name: c.cfg.name,
    isZombie: !!c.cfg.isZombie,
    ripe: c.ageMs >= c.cfg.growMs,
    remainingMs: Math.max(0, c.cfg.growMs - c.ageMs),
    growMs: c.cfg.growMs,
    fertilized: !!c.fertilized,
    noInstaGrow: !!c.cfg.noInstaGrow,
  };
}

export function ripeZombieAt(field: Field, col: number, row: number): boolean {
  const at = field.plotOriginAt(col, row);
  if (!at) return false;
  const c = field.plots.get(field.key(at.oc, at.or))!.crop;
  return !!c && c.ageMs >= c.cfg.growMs && !!c.cfg.isZombie;
}

export function isSpent(field: Field, col: number, row: number): boolean {
  const at = field.plotOriginAt(col, row);
  if (!at) return false;
  const st = field.plots.get(field.key(at.oc, at.or))!.state;
  return st === "dirt" || st === "hole";
}

export function growSomeCrops(field: Field, n: number, priority?: { col: number; row: number }): { oc: number; or: number }[] {
  const grown: { oc: number; or: number }[] = [];
  if (priority) {
    const at = field.plotOriginAt(priority.col, priority.row);
    const c = at ? field.plots.get(field.key(at.oc, at.or))!.crop : undefined;
    if (c && !c.cfg.noInstaGrow && c.ageMs < c.cfg.growMs && grown.length < n) {
      ripenNow(field, c); // now ripe; the loop below skips it (age >= growMs)
      grown.push({ oc: at!.oc, or: at!.or });
    }
  }
  for (const p of field.plots.values()) {
    if (grown.length >= n) break;
    const c = p.crop;
    if (c && !c.cfg.noInstaGrow && c.ageMs < c.cfg.growMs) {
      ripenNow(field, c);
      grown.push({ oc: p.oc, or: p.or });
    }
  }
  if (grown.length) field.update(0); // refresh growth-stage textures to the ripe frame now
  return grown;
}

export function growCropAt(field: Field, col: number, row: number): { oc: number; or: number } | null {
  const at = field.plotOriginAt(col, row);
  if (!at) return null;
  const c = field.plots.get(field.key(at.oc, at.or))?.crop;
  // A no-Insta-Grow crop (the Green Flower Zombie) is not a target; the Worker refuses it too.
  if (!c || c.cfg.noInstaGrow || c.ageMs >= c.cfg.growMs) return null;
  ripenNow(field, c); // now ripe
  field.update(0); // refresh the growth-stage texture to the ripe frame now
  return at;
}

/** Ripen every one of `plots` that Insta-Grow can still work on, redrawing the field once.
 *  Returns the ones it grew. */
export function growPlots(field: Field, plots: readonly { oc: number; or: number }[]): { oc: number; or: number }[] {
  const grown: { oc: number; or: number }[] = [];
  for (const { oc, or } of plots) {
    const c = field.plots.get(field.key(oc, or))?.crop;
    if (!c || c.cfg.noInstaGrow || c.ageMs >= c.cfg.growMs) continue;
    ripenNow(field, c);
    grown.push({ oc, or });
  }
  if (grown.length) field.update(0);
  return grown;
}

/** Ripen a crop immediately by back-dating its plantedAt so it reads as just-ripened.
 *  Sets both plantedAt (the persisted truth — so it stays ripe after the next frame
 *  re-derives age and across save/reload) and the ageMs cache (so same-tick logic
 *  that reads ageMs before the next update() sees the ripe value). */
export function ripenNow(_field: Field, c: Planting) {
  c.plantedAt = Date.now() - c.cfg.growMs;
  c.ageMs = c.cfg.growMs;
}

export function ripePlots(field: Field): { oc: number; or: number; isZombie: boolean }[] {
  const out: { oc: number; or: number; isZombie: boolean }[] = [];
  for (const p of field.plots.values())
    if (p.crop && p.crop.ageMs >= p.crop.cfg.growMs)
      out.push({ oc: p.oc, or: p.or, isZombie: !!p.crop.cfg.isZombie });
  return out;
}

export function replowSpent(field: Field): { oc: number; or: number }[] {
  const done: { oc: number; or: number }[] = [];
  for (const p of field.plots.values())
    if (p.state === "dirt" || p.state === "hole") {
      if (tillAt(field, p.oc, p.or)) done.push({ oc: p.oc, or: p.or });
    }
  return done;
}

export function reserveTill(field: Field, oc: number, or: number) {
  if (!field.plots.has(field.key(oc, or)))
    field.forEachTile(oc, or, (k) => field.reserved.add(k));
}

export function clearReserve(field: Field, oc: number, or: number) {
  field.forEachTile(oc, or, (k) => field.reserved.delete(k));
}

export function unreserveTill(field: Field, oc: number, or: number) {
  clearReserve(field, oc, or);
}

export function tillAt(field: Field, oc: number, or: number): boolean {
  const k = field.key(oc, or);
  const existing = field.plots.get(k);
  if (existing) {
    if (existing.state !== "dirt" && existing.state !== "hole") return false;
    existing.state = "plowed";
    field.fit(existing.soil, field.assets.soil[PLOWED_FILE], oc, or, PLOT);
    return true;
  }
  clearReserve(field, oc, or);
  if (!field.fits(oc, or) || !field.areaFree(oc, or)) return false;
  const soil = new Sprite();
  field.fit(soil, field.assets.soil[PLOWED_FILE], oc, or, PLOT);
  field.plotLayer.addChild(soil);
  field.plots.set(k, { oc, or, soil, state: "plowed" });
  field.forEachTile(oc, or, (t) => field.tilePlot.set(t, k));
  return true;
}

export function plantAt(field: Field, oc: number, or: number, cfg: CropConfig, plantedAt = Date.now()): boolean {
  const p = field.plots.get(field.key(oc, or));
  if (!p || p.state !== "plowed" || p.crop) return false;
  field.fit(p.soil, field.assets.soil[SEED_FILE], oc, or, PLOT); // seeded soil
  // Mutant Monolith: a mutant-zombie crop planted while the monolith is placed
  // grows in half the time. Bake it into this planting's own config (persists via
  // the per-crop growMs) so it stays consistent across save/reload.
  const useCfg = cfg.isMutant && cfg.growMs > 0 && field.hasMutantMonolith()
    ? { ...cfg, growMs: Math.round(cfg.growMs * 0.5) }
    : cfg;
  const crop: Planting = { cfg: useCfg, plantedAt, ageMs: 0, sprite: new Sprite(), baseY: 0 };
  crop.baseY = layoutCrop(field, crop, useCfg.stages[0], oc, or); // layoutCrop parents by stage
  p.crop = crop;
  p.state = "planted";
  return true;
}

/** Lay out a crop for stage file `stageFile`, and put its sprite(s) in the right
 *  layer(s). `stageFile` keys both the full art (assets.crop) and its plants-only
 *  companion (assets.cropTop). Returns the ground-contact baseY.
 *
 *  At the SEED stage (stages[0]) the crop layers like plain tilled soil: one flat
 *  sprite in cropSeedLayer (above the soil, below the entity layer) so actors
 *  always draw OVER it and never get hidden behind a flat seeded plot.
 *
 *  Once it grows PAST the seed stage the crop renders as TWO pixel-aligned sprites:
 *    - the untouched art in cropGroundLayer (below the entity layer), which carries
 *      the baked soil — because it sits under every entity its dirt can never draw
 *      over a neighbouring plot's crop, and
 *    - a plants-only copy (soil keyed out, assets.cropTop) in the depth-sorted
 *      entityLayer, footprinted on the whole 4x4 plot like a placed object.
 *  So the plant still sorts correctly against actors and other crops, but a plot's
 *  dirt no longer clips the tall crop/zombie growing on the plot behind it. */
export function layoutCrop(field: Field, c: Planting, stageFile: string, oc: number, or: number): number {
  const full = field.assets.crop[stageFile];
  const top = field.assets.cropTop[stageFile] ?? full;
  const soil = field.assets.soil[PLOWED_FILE];
  const scale = (PLOT * TILE_W) / full.width;
  const soilH = soil.height * ((PLOT * TILE_W) / soil.width);
  const p = gridToScreen(oc, or);
  const baseY = p.y + (PLOT * TILE_H + soilH) / 2;
  c.stageFile = stageFile;

  c.sprite.anchor.set(0.5, 1); // bottom-center = the crop's ground contact point
  c.sprite.scale.set(scale);
  c.sprite.position.set(p.x, baseY);
  // A FLAT_GROWTH_CROPS crop takes the seed stage's ground treatment while it grows:
  // that art is ground, so it must not join the depth sort until it stands up (ripe).
  if (isFlatStage(c.cfg, stageFile)) {
    // KEEP IT ON THE GROUND. The usual case is the shared tilled-soil seed
    // (planted_dirt) used by veg crops — it reads like plain land, so it lives in
    // cropSeedLayer (above soil, below the entity layer) with NO footprint. It
    // never depth-sorts, so the farmer always walks over it just like the plowed
    // dirt beneath it. No soil companion is needed (the whole art IS ground); drop
    // any leftover ground sprite from an earlier growth stage. Zombie crops have no
    // flat seed — their first stage is already a standing wooden cross, so it falls
    // through to the split path below and its overhang is protected like every
    // other stage. A FLAT_GROWTH_CROPS entry takes this branch for its growing
    // stages too, and leaves it once it is ripe.
    c.sprite.texture = full;
    field.cropSeedLayer.addChild(c.sprite);
    if (c.groundSprite) { c.groundSprite.parent?.removeChild(c.groundSprite); c.groundSprite.visible = false; }
  } else {
    // Past seed: plants-only copy is the depth-sorted entity (footprinted on the
    // whole 4x4 plot, exactly like a 4x4 object), and the full art (with soil)
    // renders beneath in cropGroundLayer, keyed to the plot's front-corner depth.
    c.sprite.texture = top;
    field.entityLayer.addChild(c.sprite);
    setFootprint(c.sprite, oc, or, oc + PLOT - 1, or + PLOT - 1);
    const g = (c.groundSprite ??= new Sprite());
    g.anchor.set(0.5, 1);
    g.texture = full;
    g.scale.set(scale);
    g.position.set(p.x, baseY);
    g.visible = true;
    g.zIndex = (oc + PLOT - 1) + (or + PLOT - 1); // front-corner depth
    field.cropGroundLayer.addChild(g);
  }
  return baseY;
}

export function harvestAt(field: Field, oc: number, or: number): HarvestResult | null {
  const p = field.plots.get(field.key(oc, or));
  if (!p || !p.crop || p.crop.ageMs < p.crop.cfg.growMs) return null;
  const { cfg } = p.crop;
  const mutationContext = cfg.isZombie ? zombieMutationContextAt(field, oc, or) : undefined;
  // Fertilized (by a Garden zombie): the harvest is worth DOUBLE — ground truth
  // (`isFertilized` yields 6 crop drops instead of 3).
  const fertilized = !!p.crop.fertilized;
  const sell = fertilized ? cfg.sell * 2 : cfg.sell;
  destroyCrop(p.crop);
  p.crop = undefined;
  p.state = cfg.isZombie ? "hole" : "dirt";
  field.fit(p.soil, field.assets.soil[cfg.isZombie ? HOLE_FILE : DIRT_FILE], oc, or, PLOT);
  return { sell, xp: cfg.xp, growMs: cfg.growMs, key: cfg.key, name: cfg.name, isZombie: !!cfg.isZombie,
    fertilized, icon: cfg.harvestIcon ?? cfg.stages[cfg.stages.length - 1],
    zombieKey: cfg.isZombie ? cfg.key : undefined, mutationContext };
}

export function zombieMutationContextAt(field: Field, oc: number, or: number): ZombieMutationContext {
  const cropKeys: string[] = [];
  for (const plot of field.plots.values()) {
    if (!plotsTouch(oc, or, plot.oc, plot.or, PLOT)) continue;
    const crop = plot.crop;
    if (crop && !crop.cfg.isZombie) cropKeys.push(crop.cfg.key);
  }
  return { cropKeys, guaranteed: field.hasMutantMonolith() };
}

export function markFertilized(field: Field, oc: number, or: number): boolean {
  const c = field.plots.get(field.key(oc, or))?.crop;
  if (!c || c.cfg.isZombie || c.fertilized) return false;
  c.fertilized = true;
  c.fertEmitMs = 0; // first leaf next frame
  return true;
}

export function plotFrontSpot(_field: Field, oc: number, or: number): { x: number; y: number } {
  return tileCenter(oc + PLOT - 1, or + PLOT - 1);
}
