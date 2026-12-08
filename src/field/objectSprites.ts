// Drawing placed objects: sprite fit and scale, flat tiles, animations, Memorial Statue
// rigs, object lights and Pet Pen occlusion. Split out of Field.ts.
import type { Field } from "../Field";
import { Container, Sprite, Texture } from "pixi.js";
import { canMirrorObject, objectTint, PlaceableDef, turnArt } from "../assets";
import { gridToScreen, HH, HW, TILE_H, TILE_W } from "../iso";
import { setFootprint } from "../depthSort";
import { makeLight, OBJECT_GLOWS } from "../lighting";
import {
  animFrames, createObjectAnim, posePart, REST, triggerObjectAnim, type ObjectAnimState,
} from "../objectAnimation";
import type { FallenZombie } from "../zombie/memorial";
import { buildStatueRig } from "../zombie/statueRig";
import { BACK_LAYER_BIAS, MEMORIAL_RIG_BIAS, PEN_OVERLAY_Z, objectFootprint } from "./model";
import type { FarmObject, ObjectWork } from "./model";

// Render scale: object art is authored for the source 48px tile grid, so display
// every object at its NATIVE size mapped to our tile size (TILE_W / source tileW,
// ~0.98). This matches the original game 1:1 — decor/trees/functional keep their
// real proportions instead of being force-stretched to a fixed tile height.
export function objectScale(field: Field): number {
  return TILE_W / field.assets.field.tileW;
}

/** Where an object's art stands: the bottom-centre of its footprint, dropped half a
 *  tile for a fence panel.
 *
 *  A fence panel is not a thing standing ON a tile, it is a wall segment standing on
 *  the EDGE between two of them. Its rail is two tiles long and bridges into the
 *  neighbour it also blocks (`collideExtend`); the half-tile drop is what puts its
 *  two posts on the lattice CORNERS either end of that edge — measured, (c+0.5,
 *  r-0.5) and (c+0.5, r+1.5) for an unflipped panel at (c,r). Everything about a
 *  fence line depends on that: runs meet post to post, two runs meet squarely at a
 *  corner, and a run meets a gate's end post, because all of them land on the same
 *  lattice of tile corners. Move it and every junction on the farm goes crooked. */
export function objectRenderY(_field: Field, def: PlaceableDef, y: number): number {
  return y + (def.collideExtend?.length ? HH : 0);
}

// Which sprite to show: a working object (Zombie Pot) shows the frame for what it
// is doing; a fruit tree that isn't ripe shows its growing frame. A state with no
// art of its own falls back to the busy frame, so a pot holding a finished combine
// keeps its lid rather than reverting to the idle pot.
export function objectSpriteName(_field: Field, def: PlaceableDef, ready: boolean, work?: ObjectWork, turn = 0): string {
  if (work === "ready" && def.readySprite) return def.readySprite;
  if (work && def.busySprite) return def.busySprite;
  if (!ready && def.growingSprite) return def.growingSprite;
  return turnArt(def, turn).sprite; // a road bend draws the corner it is turned to
}

export function isGroundObject(_field: Field, def: PlaceableDef): boolean {
  return def.zombiePatch || /road/i.test(def.key);
}

// Bottom-centering an object on its footprint is an approximation, and flat
// ground art is where it shows: a road piece is drawn to butt up against the next
// one, so a couple of pixels of drift leaves a visible step in the kerb where a
// straight meets a crossing.
//
// GROUND TRUTH `-[Tile anchorPoint]` + `-[Tile loadBaseSprite]`: a tile pins its
// art by the authored `(pivotx, pivoty)` cocos anchor (default (0.38, 0)) onto the
// position of the GROUND TILE it sits on — which cocos' iso tile map puts at the
// bottom-left corner of that tile's 48x24 bounding box. This returns the offset
// from where we draw the sprite today to where those two rules put it. Non-flat
// objects keep bottom-centering: their pivots are authored for art that stands up
// off the ground, and nothing has to line up with them edge to edge.
export function flatTileOffset(field: Field, def: PlaceableDef, oc: number, or: number, flipped: boolean, turn = 0): { dx: number; dy: number } {
  const art = turnArt(def, turn);
  if (!art.flatTile || art.anchorX === undefined || art.anchorY === undefined) {
    return { dx: 0, dy: 0 };
  }
  const s = objectScale(field);
  const w = art.nativeW * s, h = art.nativeH * s;
  const fp = objectFootprint(def, flipped);
  // A turn state may hang its art off a NEIGHBOURING ground tile (the apex-south
  // road bend does, by a measured whole tile). The footprint is untouched: only
  // where the art hangs moves, so the block the player placed still blocks.
  const front = gridToScreen(oc + fp.w - 1 + (art.dc ?? 0), or + fp.h - 1 + (art.dr ?? 0));
  const p = { x: front.x - HW, y: front.y + TILE_H }; // the ground tile's own position
  const a = field.footprintAnchor(oc, or, fp.w, fp.h);
  // A mirrored tile reflects about the centre line of that same ground tile, one
  // source tile to the right of `p` — the binary's `1 - pivotx - 48/width`.
  const anchorX = flipped
    ? 1 - art.anchorX - field.assets.field.tileW / art.nativeW
    : art.anchorX;
  return {
    dx: (p.x - a.x) + w * (0.5 - anchorX),
    dy: (p.y - a.y) + h * art.anchorY,
  };
}

/** Put a Memorial Statue's stone zombie on top of its plinth. The plinth is
 *  bottom-centered on its footprint like any other object, so the statue's feet
 *  are the plinth's authored mount point (top-face centre) measured back from
 *  that bottom-centre anchor. Rendered ABOVE the plinth on the same footprint —
 *  a bias below every actor's, so a zombie walking past the memorial still
 *  passes in front of it. */
export function fitMemorialRig(field: Field, obj: FarmObject) {
  const rig = obj.memorialRig;
  if (!rig) return;
  const def = obj.def;
  const s = objectScale(field);
  const fp = objectFootprint(def, obj.flipped);
  const anchor = field.footprintAnchor(obj.oc, obj.or, fp.w, fp.h);
  const mountX = def.mountX ?? 0.5;
  const mountY = def.mountY ?? 1;
  // The plinth art is not symmetric, so a flipped plinth mirrors its mount point
  // about the sprite's centre — otherwise the statue slides off the top face.
  const offsetX = (obj.flipped ? 1 - mountX : mountX) - 0.5;
  rig.position.set(
    anchor.x + def.nativeW * s * offsetX,
    objectRenderY(field, def, anchor.y) - def.nativeH * s * mountY,
  );
  setFootprint(rig, obj.oc, obj.or, obj.oc + fp.w - 1, obj.or + fp.h - 1,
    MEMORIAL_RIG_BIAS);
}

export function fitObjectSprite(field: Field, sp: Sprite, def: PlaceableDef, oc: number, or: number, ready = true, flipped = false, extra?: { backSprite?: Sprite; frontOverlay?: Container; work?: ObjectWork; turn?: number;
      anim?: ObjectAnimState; skin?: PlaceableDef }) {
  const turn = extra?.turn ?? 0;
  // An appearance override changes WHICH PICTURE is drawn and nothing else. Where
  // the art lands, what it covers and what it blocks all stay with the object's own
  // def, so a skinned shed occupies exactly the tiles its real tier does —
  // skinCompatible is what makes that safe to assume.
  const art = extra?.skin ?? def;
  const name = objectSpriteName(field, art, ready, extra?.work, turn);
  const texture = field.assets.objects[name] ?? field.assets.objects[art.sprite] ?? Texture.EMPTY;
  const tint = objectTint(art.color);
  const s = objectScale(field);
  // Flip = mirror horizontally, which in iso reflects the footprint about the
  // origin tile — so the art is bottom-centered on the TRANSPOSED rectangle it
  // actually occupies (objectFootprint), and lands over its own blocked tiles.
  const fp = objectFootprint(def, flipped);
  const a = field.footprintAnchor(oc, or, fp.w, fp.h);
  const off = flatTileOffset(field, def, oc, or, flipped, turn);
  const scaleX = flipped && canMirrorObject(def) ? -s : s;
  const c1 = oc + fp.w - 1, r1 = or + fp.h - 1;
  const lay = (sprite: Sprite, tex: Texture) => {
    sprite.texture = tex;
    sprite.tint = tint;
    sprite.anchor.set(0.5, 1);
    sprite.scale.set(scaleX, s);
    sprite.position.set(a.x + off.dx, objectRenderY(field, def, a.y) + off.dy);
  };
  lay(sp, texture);
  // Animated decor draws a CELL over the still `lay` just applied. The cells share
  // the still's centre line, so the mirror and the position above already hold for
  // them; `dy` is the one correction — how far the cells hang below the still's
  // ground line (the Taiko Drum's sticks reach 15px under the drum). It is applied
  // whenever the object is animated, including the moment a tap-played object is
  // resting on its still, where it is worth at most the single pixel that costs.
  if (extra?.anim) {
    sp.position.y += (extra.anim.def.dy ?? 0) * s;
    applyObjectAnim(field, sp, extra.anim);
  }
  // Depth-sorts by the object's full footprint (see depthSort): an actor on the
  // object's own tiles or south of it draws in front, one behind it is covered.
  const back = extra?.backSprite;
  setFootprint(sp, oc, or, c1, r1, back ? BACK_LAYER_BIAS : 0);

  // ---- Two-layer objects (Pet Pen) --------------------------------------
  // The source draws the far wall as a childNode at a deeper depth than the base
  // sprite (TileProperties pettingZoo: pettingzoo_back.png at depth 15, front at 0),
  // both authored on the same canvas — so the two layers share one transform and
  // differ only in paint order. The far wall takes the same footprint with no bias,
  // which is what orders the pair.
  if (back) {
    lay(back, field.assets.objects[art.backSprite ?? ""] ?? Texture.EMPTY);
    setFootprint(back, oc, or, c1, r1);
  }
  // Pets stand on the pen's own tiles, so the depth sort puts them in FRONT of it —
  // right for the far wall, wrong for the near one they should be standing behind.
  // A masked copy of the near wall, clipped to those pets and pinned above the
  // layer, restores that without inverting the pen against anything outside it.
  const overlay = extra?.frontOverlay;
  if (overlay) {
    for (const child of overlay.removeChildren()) child.destroy();
    const copy = new Sprite();
    lay(copy, texture);
    overlay.addChild(copy);
    overlay.zIndex = PEN_OVERLAY_Z;
  }
}

/** Build the flipbook for a def about to be placed and hang its extra layers off
 *  `host`. Undefined for ordinary decor and for art that has not loaded. */
export function makeObjectAnim(field: Field, def: PlaceableDef, host: Sprite): ObjectAnimState | undefined {
  const anim = def.anim && createObjectAnim(def.anim, (layer) => {
    const cached = field.animCells.get(layer.sheet);
    if (cached) return cached;
    const sheet = field.assets.objects[layer.sheet];
    if (!sheet) return undefined;
    const cells = animFrames(layer, def.anim!, sheet);
    field.animCells.set(layer.sheet, cells);
    return cells;
  }, (file) => field.assets.objects[file]);
  for (const l of anim?.layers ?? []) if (l.sprite) host.addChild(l.sprite);
  // Parts are added in source order, which is their draw order (the Skeleton
  // Couple's 21 bones stack shoulders under head under hat).
  for (const p of anim?.parts ?? []) host.addChild(p.sprite);
  return anim;
}

/** Show each layer's current cell. Layer 0 drives the object's own sprite, so a
 *  layer resting on its still (a tapped Box o' Lantern between pops) simply leaves
 *  the texture `fitObjectSprite` set. */
export function applyObjectAnim(_field: Field, sp: Sprite, anim: ObjectAnimState) {
  // The still holds every motion part baked in at its home spot, so an object
  // whose parts are moving draws the art with them taken back out.
  if (anim.base) sp.texture = anim.base;
  for (const l of anim.layers) {
    const tex = l.frame === REST ? undefined : l.frames[l.frame];
    if (l.sprite) l.sprite.texture = tex ?? Texture.EMPTY;
    else if (tex) sp.texture = tex;
  }
  for (const p of anim.parts) {
    const pose = posePart(p);
    p.sprite.position.set(pose.x, pose.y);
    p.sprite.scale.set(pose.scale);
    // A part scaled to nothing (the truck's drip between falls) is hidden rather
    // than drawn as a zero-area quad.
    p.sprite.visible = pose.scale > 0;
  }
}

export function triggerObjectAnimation(field: Field, id: string): boolean {
  const obj = field.objects.get(id);
  if (!obj?.anim || !triggerObjectAnim(obj.anim)) return false;
  applyObjectAnim(field, obj.sprite, obj.anim);
  return true;
}

export function destroyObjectSprites(field: Field, obj: FarmObject) {
  for (const l of obj.anim?.layers ?? []) l.sprite?.destroy();
  for (const p of obj.anim?.parts ?? []) p.sprite.destroy();
  obj.anim = undefined;
  obj.sprite.removeFromParent();
  obj.backSprite?.removeFromParent();
  obj.frontOverlay?.removeFromParent();
  obj.frontMask?.removeFromParent();
  destroyMemorialRig(field, obj);
  obj.sprite.destroy();
  obj.backSprite?.destroy();
  obj.frontOverlay?.destroy({ children: true });
  obj.frontMask?.destroy();
}

export function destroyMemorialRig(_field: Field, obj: FarmObject) {
  if (!obj.memorialRig) return;
  obj.memorialRig.removeFromParent();
  obj.memorialRig.destroy({ children: true });
  obj.memorialRig = undefined;
}

export function memorialOccupant(field: Field, id: string): FallenZombie | null {
  return field.objects.get(id)?.memorial ?? null;
}

/** Every placed Memorial Statue, with its occupant. Used to keep the graveyard
 *  list and the statues from ever showing the same zombie twice. */
export function memorials(field: Field): { id: string; occupant: FallenZombie | null }[] {
  const out: { id: string; occupant: FallenZombie | null }[] = [];
  for (const o of field.objects.values()) {
    if (o.def.memorial) out.push({ id: o.id, occupant: o.memorial ?? null });
  }
  return out;
}

export function setMemorialOccupant(field: Field, id: string, fallen: FallenZombie | null): boolean {
  const obj = field.objects.get(id);
  if (!obj?.def.memorial) return false;
  destroyMemorialRig(field, obj);
  obj.memorial = fallen ?? undefined;
  if (fallen) {
    const rig = buildStatueRig(field.assets, fallen);
    if (rig) {
      obj.memorialRig = rig;
      field.entityLayer.addChild(rig);
      fitMemorialRig(field, obj);
    }
  }
  return true;
}

// Glowing objects (candle altar, sparklers, glow-flora, ...) emit an additive
// night light (from ZF2 pointLights). It sits over the object's body and only
// shows when the night layer is visible.
export function attachObjectLight(field: Field, obj: FarmObject) {
  const glow = OBJECT_GLOWS[obj.def.key];
  if (!glow) return;
  // Alpha = reveal strength: glowing decor lifts the darkness around it a bit,
  // less than the farmer's lantern so it reads as a soft pool, not full daylight.
  const l = makeLight(glow.radius, glow.color, 0.7);
  obj.light = l;
  field.objectLights.addChild(l);
  positionObjectLight(field, obj);
}

export function positionObjectLight(field: Field, obj: FarmObject) {
  const l = obj.light;
  if (!l) return;
  const fp = objectFootprint(obj.def, obj.flipped);
  const a = field.footprintAnchor(obj.oc, obj.or, fp.w, fp.h);
  // Raise the glow off the ground onto the object's body.
  l.position.set(a.x, a.y - (l.height ?? 0) * 0.35);
}

export function destroyObjectLight(_field: Field, obj: FarmObject) {
  obj.light?.parent?.removeChild(obj.light);
  obj.light?.destroy();
  obj.light = undefined;
}

export function updatePetPenOcclusion(field: Field, insideByPen: ReadonlyMap<string, Container[]>) {
  for (const o of field.objects.values()) {
    const mask = o.def.petPen ? o.frontMask : undefined;
    if (!mask) continue;
    mask.clear();
    let any = false;
    for (const actor of insideByPen.get(o.id) ?? []) {
      if (!actor.visible || !actor.renderable) continue;
      const b = actor.getLocalBounds();
      if (!(b.width > 0 && b.height > 0)) continue;
      mask.rect(actor.x + b.x, actor.y + b.y, b.width, b.height);
      any = true;
    }
    if (any) mask.fill(0xffffff);
  }
}
