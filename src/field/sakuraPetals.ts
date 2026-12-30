// The Sakura climate's falling petals. Split out of Field.ts.
import { motion } from "../motion";
import type { Field } from "../Field";
import { gridToScreen } from "../iso";
import { ParticleField, petalTexture } from "../raid/Particles";
import { PETAL_SPAWN_HEADROOM, PETAL_TARGET_LIVE, SAKURA_PETAL_FX, SAKURA_TERRAIN } from "./model";

/** Falling blossom over a farm wearing the Sakura ground skin.
 *
 *  Deliberately keeps ticking after the skin is changed away: petals already in
 *  the air finish their fall and fade instead of vanishing the instant the player
 *  buys a different ground. Once the last one dies the field is idle — an empty
 *  pool — so there is nothing to tear down. */
export function tickSakuraPetals(field: Field, dt: number) {
  const sakura = field.climate === SAKURA_TERRAIN && motion.farm;
  if (sakura && !field.petals) {
    field.petals = new ParticleField(petalTexture());
    field.fxLayer.addChild(field.petals.container);
  }
  if (!field.petals) return;
  if (sakura && field.w > 0 && field.h > 0) {
    // One petal per (life / target) seconds keeps roughly `target` of them alive
    // at once, since each lives `particleLifespan` and they are emitted evenly.
    const emitMs = SAKURA_PETAL_FX.particleLifespan * 1000 / PETAL_TARGET_LIVE;
    field.petalEmitMs -= dt * 1000;
    // A loop, not an `if`: after a long frame more than one petal is due, and
    // dropping the surplus would silently thin the fall out exactly when the
    // frame rate is already suffering. Bounded so a paused tab cannot come back
    // and emit a year of blossom in one go.
    let guard = PETAL_TARGET_LIVE;
    while (field.petalEmitMs <= 0 && guard-- > 0) {
      const p = randomPetalOrigin(field);
      field.petals.burst(SAKURA_PETAL_FX, p.x, p.y, 1);
      field.petalEmitMs += emitMs;
    }
    if (guard <= 0) field.petalEmitMs = emitMs; // drop the rest of a long backlog
  }
  field.petals.update(dt);
}

export function setViewBounds(field: Field, x0: number, y0: number, x1: number, y1: number) {
  field.viewBounds = { x0, y0, x1, y1 };
}

/** A uniformly random point to drop a petal from: across the visible world, and
 *  some way above the top of it so petals also drift in from off-camera.
 *
 *  With no view yet, falls back to the farm itself — uniform in TILE space, not
 *  in the bounding box, because the field is an iso diamond and seeding its box
 *  would pile three quarters of the petals off the land to either side. */
export function randomPetalOrigin(field: Field): { x: number; y: number } {
  const v = field.viewBounds;
  if (!v) {
    const at = gridToScreen(Math.random() * field.w, Math.random() * field.h);
    return { x: at.x, y: at.y };
  }
  const height = v.y1 - v.y0;
  return {
    x: v.x0 + Math.random() * (v.x1 - v.x0),
    y: v.y0 - height * PETAL_SPAWN_HEADROOM
      + Math.random() * height * (1 + PETAL_SPAWN_HEADROOM),
  };
}
