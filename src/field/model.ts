// The field's data shapes, tuning constants and the small pure helpers its parts share
// (footprints, saved turns, crop stages). Split out of Field.ts.

import { Container, Graphics, Sprite } from "pixi.js";
import { PlaceableDef, SEED_FILE } from "../assets";
import type { ObjectAnimState } from "../objectAnimation";
import { ParticleConfig } from "../raid/Particles";
import type { FallenZombie } from "../zombie/memorial";

export const PLOT = 4; // tiles per plot side

/** The tiles a placeable actually covers in a given orientation.
 *
 *  The Rotate tool's "flip" is a horizontal mirror of the art — a reflection of the
 *  screen x axis. In this iso projection screen x is (col - row) and screen y is
 *  (col + row), so mirroring x negates (col - row) and leaves (col + row) alone:
 *  that is EXACTLY a col<->row swap about the object's origin tile. (It is the same
 *  reflection extensionTiles already applies to a fence's overhang offsets.)
 *
 *  So a turned object's footprint is its def rectangle TRANSPOSED. Anything
 *  asymmetric — a 1x5 hedge, a 4x1 banner, a 5x3 tractor — genuinely blocks a
 *  different set of tiles once it is turned, and the art moves with them. Squares
 *  are unaffected, which is why this went unnoticed: 371 of the 460 placeables are
 *  square, and the 89 that are not left an invisible barrier lying across the
 *  diagonal the hedge USED to run down. */
export function objectFootprint(
  def: Pick<PlaceableDef, "tileW" | "tileH">, flipped: boolean,
): { w: number; h: number } {
  return flipped
    ? { w: def.tileH, h: def.tileW }
    : { w: def.tileW, h: def.tileH };
}

/** Hedge art and pathfinding keep their full footprint, while the leaves at either
 *  end are soft enough to overlap a neighbouring object. Keep one tile of placement
 *  clearance at each end of long hedge runs. */
export function placementInset(def: Pick<PlaceableDef, "key">, fp: { w: number; h: number }) {
  if (!/hedge/i.test(def.key)) return { dc: 0, dr: 0, w: fp.w, h: fp.h };
  if (fp.h >= 4) return { dc: 0, dr: 1, w: fp.w, h: fp.h - 2 };
  if (fp.w >= 4) return { dc: 1, dr: 0, w: fp.w - 2, h: fp.h };
  return { dc: 0, dr: 0, w: fp.w, h: fp.h };
}

/** The orientation a saved object comes back in.
 *
 *  Two fields, because they mean different things: `rotation` is the old mirror flag
 *  every object still writes, and `turn` is the corner index a piece with its own art
 *  per corner writes instead (the road bends). A bend saved before those corners
 *  existed carries `rotation: 1` — a mirror of the ONE corner it had, which was the
 *  same corner drawn a few pixels out of line — so it restores unturned rather than
 *  silently becoming a different corner. */
export function savedTurn(
  def: Pick<PlaceableDef, "turns">, s: { rotation?: number; turn?: number },
): number {
  return def.turns ? (s.turn ?? 0) : (s.rotation ? 1 : 0);
}

// Fertilize leaves: the CONTINUOUS effect a fertilized crop shows the whole time it
// stays fertilized. GROUND TRUTH (`-[Tile applyFarmParticles]`): a cocos2d
// `CCParticleFlower` emitter textured with leafFX.png, ~3 leaves, ~0.75/sec, life ~4s,
// additive, yellow-green tint (0.6,0.7,0.2), sitting above the crop and following it.
// Reproduced here by emitting one leaf every FERT_EMIT_MS through the shared gravity-
// mode ParticleField (a procedural leaf texture, not the soft dot). The gentle swirl
// (source radial/tangential accel) is approximated with a slow rise + settle + spin.
export const FERTILIZE_FX: ParticleConfig = {
  maxParticles: 1, // emitted one at a time on a cadence (see FERT_EMIT_MS)
  angle: 90, angleVariance: 60, // drift upward, fanning out
  speed: 26, speedVariance: 12,
  gravityx: 0, gravityy: -18, // cocos y-up: negative → the leaf settles back down on screen
  particleLifespan: 1.7, particleLifespanVariance: 0.5,
  startParticleSize: 16, finishParticleSize: 11,
  sourcePositionVariancex: 20, sourcePositionVariancey: 10,
  startColorRed: 0.6, startColorGreen: 0.7, startColorBlue: 0.2, startColorAlpha: 1, // leafFX yellow-green
  finishColorAlpha: 0,
  rotatePerSecond: 45, // leaves tumble as they drift
  blendFuncDestination: 1, // additive, as in the source
};
export const FERT_EMIT_MS = 900; // one leaf ≈ every 0.9s per fertilized crop (source ~0.75/s)
export const FERT_CANOPY_DY = 52; // leaves emit this far above the crop's ground contact

// Falling blossom, for the Sakura ground skin — the one climate that dresses the
// farm with WEATHER rather than only with paint and scenery. Nothing in ZF2 does
// this; the source has no ambient climate effect of any kind, so the numbers below
// are authored rather than recovered.
//
// The petals fall over the farm itself, not just past its edges, so they are seeded
// uniformly across the whole field rectangle rather than along its top edge. That
// is what keeps the density even: a top-edge curtain with a survivable lifespan
// only ever fills the top of a 70x70 farm, and a lifespan long enough to cross one
// costs many times the particles for the same look. The price is that a petal
// appears mid-air rather than blowing in, which at 13px and 0.9 alpha is not a
// thing the eye catches.
export const SAKURA_PETAL_FX: ParticleConfig = {
  maxParticles: 1, // emitted one at a time on a cadence (see petalEmitMs)
  angle: -90, angleVariance: 22, // downward, fanning slightly
  speed: 21, speedVariance: 9,
  // A steady crosswind (gravityx) plus a gentle downward pull. cocos is y-up, so a
  // NEGATIVE gravityy accelerates the petal down the screen.
  gravityx: 9, gravityy: -11,
  particleLifespan: 5, particleLifespanVariance: 1.4,
  startParticleSize: 16, finishParticleSize: 13,
  // Zero: each petal is positioned individually across the view (randomPetalOrigin).
  sourcePositionVariancex: 0, sourcePositionVariancey: 0,
  // A rose several shades DEEPER than either the blossom art (#ffa2e7) or the
  // ground it falls on. Matching the canopy is the obvious choice and the wrong
  // one: the Sakura skin paints the whole farm pale pink, so a petal the colour of
  // the tree it fell off is pink on pink and disappears — the fall only reads if
  // the petals are darker than everything behind them.
  startColorRed: 0.933, startColorGreen: 0.435, startColorBlue: 0.659, startColorAlpha: 0.95,
  finishColorAlpha: 0,
  rotatePerSecond: 65, // petals tumble as they fall
  blendFuncDestination: 0, // normal, NOT additive — additive turns the pink to white glare
};
export const SAKURA_TERRAIN = "sakura";
// Petals alive at once. A flat count, seeded across WHAT THE CAMERA CAN SEE rather
// than across the farm, which is what makes it flat: spreading a per-tile density
// over a 70x70 farm puts almost every petal off-screen, so the budget buys
// invisible weather and the visible fall thins out the more land you own. Seeding
// the view instead keeps the on-screen density identical at every farm size and
// every zoom — the petals live in world space, so zooming out shrinks them and
// widens their spread together, exactly as real distance would.
export const PETAL_TARGET_LIVE = 60;
// Fraction of a screen height petals are ALSO seeded above the top of the view, so
// they visibly blow in from off-camera rather than every petal on screen having
// popped into existence inside it.
export const PETAL_SPAWN_HEADROOM = 0.25;

// Fruit trees are packed closely enough that a full-sprite rectangular tap target
// makes the transparent space beside one trunk cover its neighbours. Keep a broad
// canopy target, inset just inside the art, and narrow the lower target to the trunk.
/** Washes laid over the object a tool is pointing at (multiplied onto its own tint,
 *  so a recoloured placeable keeps its colour). Red reads "this goes away"; blue
 *  reads "this is the item Move will pick up"; green reads "this is where it lands"
 *  — the Move tool's drop-on-the-shed gesture. */
export const OBJECT_WASH_REMOVE = 0xff7a6a;
export const OBJECT_WASH_MOVE = 0x8ecbff;
export const OBJECT_WASH_STORE = 0x8fe39a;

export const TREE_CANOPY_HEIGHT_RATIO = 0.65;
export const TREE_CANOPY_WIDTH_RATIO = 0.92;
export const TREE_TRUNK_WIDTH_RATIO = 0.38;

// The Pet Pen's masked near-wall copy sits above every footprint-sorted entity.
// sortLayer only assigns zIndex 0..n-1 to nodes that registered a footprint and
// leaves the rest alone, so any value past the layer's child count is "always last".
export const PEN_OVERLAY_Z = 100000;

// Depth-key nudge that puts a two-layer object's NEAR art after its far wall — the two
// share one footprint, so without it their order is whatever the child list happens to
// be. Deliberately far below every actor bias (pets 0.4, zombies 0.5, farmer 0.6): it
// must separate the pair without ever tying with, or overtaking, a character.
export const BACK_LAYER_BIAS = 0.1;

// The stone zombie standing on a Memorial Statue shares the plinth's footprint, so
// it needs a nudge to draw in FRONT of it. Kept under every actor bias (pets 0.4,
// zombies 0.5, farmer 0.6) so a character crossing the memorial's tiles still walks
// in front of the statue rather than behind it.
export const MEMORIAL_RIG_BIAS = 0.2;

export interface CropConfig {
  key: string;
  name: string;
  // stages[0] is the "seed" stage (seeded soil for crops, a gravestone for zombies);
  // the rest are the growth art.
  stages: string[];
  growMs: number;
  cost: number; // gold (or brains, if brainsNeeded) to plant
  brainsNeeded?: boolean; // cost is paid in brains, not gold (special zombies)
  sell: number; // gold on harvest
  xp: number; // xp granted on harvest
  unlockLevel: number; // player level required to plant
  unlockGrave?: "Blue" | "Red" | "Silver" | "Obsidian"; // zombie: needs this colored grave placed
  isZombie?: boolean; // harvest leaves a hole (vs. a dirt square)
  isMutant?: boolean; // mutant-tier zombie: grows in half the time with a Mutant Monolith
  ticket?: string; // boost key spent to plant it (the Green Flower Ticket); listed only while held
  noInstaGrow?: boolean; // Insta-Grow can't speed it, and no grow speed-up applies
  harvestIcon?: string; // standalone produce art; full stages are farm-only
}

export interface ZombieMutationContext {
  cropKeys: string[];
  guaranteed: boolean;
}

export interface HarvestResult {
  sell: number;
  xp: number;
  growMs: number;
  /** The plants.json crop key. `name` is the display string and is not stable enough to
   *  match on — the Epic Boss favourite-crop pairings key off this. */
  key: string;
  name: string;
  isZombie: boolean;
  fertilized: boolean;
  /** Standalone produce texture used by the collection fly-up animation. */
  icon: string;
  zombieKey?: string;
  mutationContext?: ZombieMutationContext;
}
/** Crops whose GROWING art is a piece of ground, not something standing on it.
 *
 *  The ordinary split render (see layoutCrop) puts the plant half in the depth-sorted
 *  entityLayer so a tall crop can legitimately hide an actor walking behind it. The
 *  Water Lily's middle stage is a pond: one flat isometric diamond filling the plot
 *  with nothing standing above the water, so being sorted at all means the farmer and
 *  any zombie crossing the plot vanish under it. That stage is treated like the flat
 *  seed stage instead — cropSeedLayer, no footprint, never sorts — so characters
 *  always walk OVER it.
 *
 *  The exception stops at the RIPE stage: that art grows a tall flower well clear of
 *  the water, so it takes the ordinary split path like every other crop and is allowed
 *  to occlude whatever stands behind it.
 *
 *  Keyed by CROP KEY, in code, on purpose: plants.json is regenerated wholesale by
 *  tools/prep_market.py, which silently drops hand-added fields (see
 *  tools/reforge_economy.py on the same trap). */
const FLAT_GROWTH_CROPS: ReadonlySet<string> = new Set(["water_lily"]);

/** Does this stage render as pure ground — flat, unsorted, below every entity? True
 *  for the shared seed stage of any crop, and for the pre-ripe stages of the crops
 *  above (never their final stage). */
export function isFlatStage(cfg: CropConfig, stageFile: string): boolean {
  if (stageFile === SEED_FILE) return true;
  return FLAT_GROWTH_CROPS.has(cfg.key) && stageFile !== cfg.stages[cfg.stages.length - 1];
}

export const CARROT: CropConfig = {
  key: "carrot",
  name: "Carrots",
  stages: [SEED_FILE, "carrot_stage1.png", "carrot_stage2.png"],
  growMs: 15000,
  cost: 5,
  sell: 16,
  xp: 1,
  unlockLevel: 1,
  harvestIcon: "stex0006.png",
};

export type PlotState = "plowed" | "planted" | "dirt" | "hole";

export interface Planting {
  cfg: CropConfig;
  // Absolute epoch (ms) this crop was planted — the SOURCE OF TRUTH for growth.
  // Age is derived every frame as clamp(now - plantedAt, 0, staleAge), so growth
  // tracks real wall-clock time and cannot stall when the tab is backgrounded (the
  // render loop's dt is throttled/clamped there) or while the game is fully closed.
  plantedAt: number;
  // Per-frame cache of the derived age (now - plantedAt), refreshed in update(). Read
  // by ripeness/harvest checks; never the authority — plantedAt is.
  ageMs: number;
  sprite: Sprite; // plants-only, depth-sorted in the entity layer (like objects)
  // The soil half, drawn in cropGroundLayer beneath every entity. Only present
  // once the crop has grown past the flat seed stage. Pixel-aligned with sprite.
  groundSprite?: Sprite;
  stageFile?: string; // current stage texture filename (guards re-layout)
  baseY: number;
  fertilized?: boolean; // a Garden zombie fertilized it → 2x harvest + leaf FX
  fertEmitMs?: number; // countdown to the next leaf emit (fertilized crops only)
}
// Destroy both halves of a crop (the entity-layer plants sprite and the optional
// ground-layer soil copy). Both auto-remove from their parent on destroy.
export function destroyCrop(c: Planting) {
  c.sprite.destroy();
  c.groundSprite?.destroy();
}
export interface Plot {
  oc: number; // origin tile (north corner of the 4x4)
  or: number;
  soil: Sprite;
  state: PlotState;
  crop?: Planting;
}

export interface TillTarget {
  oc: number;
  or: number;
  valid: boolean; // can till here (place new plot or re-till dirt/hole)
}

export type TillHandleDirection = "col-" | "col+" | "row-" | "row+";

/** What a working object is doing, when that changes its art: "busy" = running,
 *  "ready" = finished and waiting to be collected. Null/absent = idle. */
export type ObjectWork = "busy" | "ready";

// A placed farm object (tree/decor) occupying a tileW x tileH footprint.
export interface FarmObject {
  id: string;
  def: PlaceableDef;
  oc: number; // footprint origin (north tile)
  or: number;
  sprite: Sprite;
  // Two-layer objects (the Pet Pen): `backSprite` is the source's childNode art — the
  // far wall — sorted just BEHIND the main sprite so pen contents stand between them.
  backSprite?: Sprite;
  // The near wall must cover the pets inside the pen even though they stand "in front"
  // of the pen's footprint. A second copy of the main art, masked to those pets'
  // silhouettes and pinned above the whole layer, does that without inverting the
  // object's ordering against characters outside the pen.
  frontOverlay?: Container;
  frontMask?: Graphics;
  // Animated decor (windmill, geyser, koi pond, …): the flipbook driving `sprite`
  // and, for the two objects with a second layer, its child sprites.
  anim?: ObjectAnimState;
  light?: Sprite; // additive night glow (glowing objects only), lives in the night layer
  // Fruit trees only: readyAt = epoch ms the fruit ripens; ready = fruit present.
  readyAt: number;
  ready: boolean;
  // Functional objects that LOOK different while they work (the Zombie Pot: lid on
  // while a combine cooks, the new zombie's arm out once it is done). Driven from
  // the owning system through setObjectWork, since the job lives outside the Field.
  work?: ObjectWork;
  // Rotated by the Rotate tool: a horizontal mirror (flip on the vertical axis), so
  // a directional decor (fences! hedges!) can face either diagonal. In iso that
  // mirror reflects col<->row, so a flipped object's footprint is its def rectangle
  // TRANSPOSED — see objectFootprint. Every occupancy/anchor/depth read goes through
  // that helper, never through def.tileW/tileH directly.
  flipped: boolean;
  // Which orientation this object is in: an index into `def.turns` for a piece whose
  // corners are separate art (the road bends), otherwise 0 or 1 for unmirrored /
  // mirrored. `flipped` is DERIVED from it (turnFlip) and never set independently.
  turn: number;
  // Memorial Statue only: the zombie enshrined on it, and the stone rig drawn
  // standing on its plinth. `memorialRig` is derived — rebuilt whenever `memorial`
  // changes — so only the snapshot is ever persisted.
  memorial?: FallenZombie;
  memorialRig?: Container;
  // A cosmetic appearance override: another def whose ART this object wears while
  // keeping its own def for everything else (see src/objectSkins.ts). Undefined —
  // never a copy of `def` — means "wearing its own look".
  skin?: PlaceableDef;
}
