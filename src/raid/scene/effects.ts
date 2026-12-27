// Visual effects: explosions, poofs, Video Game and galactic FX, beams, screen shake,
// damage numbers and callouts, brain drops and boss projectiles. Split out of RaidScene.ts.
import type { RaidScene } from "../RaidScene";
import { Container, Graphics, Sprite, Text, Texture } from "pixi.js";
import {
  ALIEN_LASER_SPRITE, BOSS_STRUCT_X, BOSS_STRUCT_Y, FIELD_W, laserInterval, SimProjectile, SimUnit,
} from "../BattleSim";
import { RAID_TICK_MS } from "../replay";
import { extrapolatePosition } from "../renderInterpolation";
import { throwTarget } from "../sim/targeting";
import { GARDEN_STATION_X, PROJ_HIT_FACTOR, ZOMBIE_HIT_R, hash, stringSeed } from "../sim/constants";
import { newDamageTally, tallyDamage } from "../combatNumbers";
import {
  BEAM_FADE_IN_S, BEAM_FADE_OUT_S, BEAM_LINGER_S, BEAM_PULSE_RAD_S, BEAM_SMOKE_S, BEAM_SMOKE_SCALE,
  BLAST_BALL_R, BLAST_LIFE_S, BLAST_RING_R, BLAST_SHAKE_PX, BLAST_SHAKE_S, BLAST_SPARKS, CENTER_Y,
  DAMAGE_NUMBER_LIFE_S, DAMAGE_NUMBER_MAX, DAMAGE_NUMBER_RISE, PILLAR_CLOSE_S, PILLAR_DESIGN_W,
  PILLAR_OPEN_S, PILLAR_TOTAL_S, opaqueBounds,
} from "./constants";
import { bgRect } from "./build";

/** Mirror the sim's live projectiles into pooled sprites. */
/** A dust puff at (x,y): a soft expanding disc that fades over ~0.45s. Zombies
 *  poof a pale green, enemies a neutral dust. Replaces the old lingering ghost. */
export function spawnPoof(scene: RaidScene, x: number, y: number, color: number) {
  const g = new Graphics();
  g.position.set(x, y);
  scene.fxLayer.addChild(g);
  scene.fx.push({ g, t: 0, life: 0.45, color });
}

/** The Explode payoff: a big, loud, unmistakable fireball centred on the zombie that
 *  just sacrificed itself. Four layers land at once — sparks and smoke through the
 *  particle field, the fireball + shockwave as one additive Graphics, and a shake of
 *  the combat layers — because any one of them alone reads as another dust puff. */
export function spawnExplosion(scene: RaidScene, x: number, y: number, size = 1, simple = false) {
  const g = new Graphics();
  g.position.set(x, y);
  g.blendMode = "add"; // fire glows through whatever it overlaps
  scene.fxLayer.addChild(g);
  scene.blastFx.push({ g, t: 0, scale: scene.sizeScale() * size, simple });
  scene.particles.burst(BLAST_SPARKS, x, y, simple ? 0.18 * size : size);
  if (!simple && scene.smokeCfg) scene.particles.burst(scene.smokeCfg, x, y, 1.6 * size);
  scene.shakeT = simple ? BLAST_SHAKE_S * 0.8 : BLAST_SHAKE_S;
}

/** Where Zedzox's spell comes from on screen: the swirl just above his left-hand (screen-left)
 *  fist, measured off his drawn token (the perch lifts him well above his sim position). The
 *  fist sits at 12% across and 47% down the token, health bar included. */
export function castPoint(scene: RaidScene, u: { id: string; x: number; y: number }): { x: number; y: number } {
  const s = scene.sizeScale();
  const tok = scene.tokens.get(u.id);
  if (tok) {
    const b = tok.root.getBounds();
    return { x: b.x + b.width * 0.12, y: b.y + b.height * 0.47 - 40 * s };
  }
  return { x: scene.mapX(u.x), y: scene.mapY(u.y) - 30 * s };
}

export function addFxGraphics(scene: RaidScene): Graphics {
  const g = new Graphics();
  g.blendMode = "add";
  scene.fxLayer.addChild(g);
  return g;
}

/** Where the dragon's mouth is on screen (it faces left, its mouth high on that side). */
export function dragonMouth(_scene: RaidScene, tok: { root: Container }): { x: number; y: number } {
  const b = tok.root.getBounds();
  return { x: b.x + b.width * 0.12, y: b.y + b.height * 0.32 };
}

/** The knight's shield slam (ruleset 92): a steel shockwave along the front, and a jolt. */
export function spawnShieldSlam(scene: RaidScene, x: number, y: number) {
  const s = scene.sizeScale();
  scene.vgSlamFx.push({ g: addFxGraphics(scene), t: 0, x: x - 70 * s, y });
  scene.shakeT = Math.max(scene.shakeT, BLAST_SHAKE_S * 0.5);
}

/** Ruleset 92's Video Games effects, all presentation-only (nothing here feeds the sim). */
export function stepVideoGameFx(scene: RaidScene, dtSec: number) {
  const s = scene.sizeScale();
  const px = (g: Graphics, x: number, y: number, size: number, color: number, alpha: number) =>
    g.rect(Math.round(x), Math.round(y), size, size).fill({ color, alpha });
  const HEAT = [0xfff7c2, 0xffe066, 0xffb02e, 0xff7a1a, 0xe8432d, 0xa3202a];
  const heat = (k: number) => HEAT[Math.max(0, Math.min(HEAT.length - 1, Math.floor(k * HEAT.length)))];
  // Gout cones: the tip rakes from near the dragon back across the front area.
  const GOUT_S = 1.3;
  for (const fx of scene.vgGoutFx) {
    fx.t += dtSec;
    const k = Math.min(1, fx.t / GOUT_S);
    // Rolls out over the first third, holds, gutters out over the last third.
    // Exactly as far as it burns (BattleSim.frontAreaReach), measured from the dragon.
    const reach = fx.reach * (0.25 + 0.75 * Math.min(1, k / 0.33));
    const alpha = k < 0.66 ? 1 : (1 - k) / 0.34;
    const groundY = fx.ground - 2 * s;
    const step = Math.max(4, Math.round(6 * s));
    fx.g.clear();
    const N = 30;
    for (let i = 0; i <= N; i++) {
      const along = i / N;
      const x = fx.x - reach * along;
      // The flame's spine drops from the mouth to the ground, and the plume billows
      // UPWARD from there (the ground stops it below), so it reads as a wall of fire.
      const spine = fx.y + (groundY - fx.y) * Math.min(1, along * 1.4);
      const up = (10 + along * 46) * s;
      const down = Math.max(0, Math.min(groundY - spine, (6 + along * 10) * s));
      for (let j = -up; j <= down; j += step) {
        const flick = 0.5 + 0.5 * Math.sin(fx.t * 46 + i * 2.1 + j * 0.37);
        const edge = j < 0 ? -j / (up + 1) : j / (down + 1);
        if (edge > 0.8 && flick < 0.55) continue; // ragged edges
        const jitter = (flick - 0.5) * 8 * s;
        px(fx.g, x + jitter, spine + j, step, heat(edge * 0.8 + flick * 0.18), alpha * (1 - edge * 0.3));
      }
    }
    // Embers kicked up all along the burning ground.
    for (let e = 0; e < 28; e++) {
      const ex = fx.x - reach * (0.25 + 0.75 * ((e * 0.618) % 1));
      const rise = (fx.t * 1.5 + e * 0.11) % 1;
      px(fx.g, ex + Math.sin(e * 3.1 + fx.t * 9) * 8 * s, groundY - rise * 60 * s, step, heat(0.25 + rise * 0.65), alpha * (1 - rise));
    }
  }
  for (const fx of scene.vgGoutFx) if (fx.t >= GOUT_S) fx.g.destroy();
  scene.vgGoutFx = scene.vgGoutFx.filter((f) => f.t < GOUT_S);
  // Shield-slam rings.
  for (const fx of scene.vgSlamFx) {
    fx.t += dtSec;
    const k = Math.min(1, fx.t / 0.5);
    fx.g.clear()
      .ellipse(fx.x, fx.y, (20 + 120 * k) * s, (6 + 26 * k) * s)
      .stroke({ width: 6 * s * (1 - k) + 1, color: 0xcfe3ff, alpha: 1 - k })
      .ellipse(fx.x, fx.y, (10 + 80 * k) * s, (4 + 16 * k) * s)
      .stroke({ width: 3 * s, color: 0x7fa8ff, alpha: 0.8 * (1 - k) });
  }
  for (const fx of scene.vgSlamFx) if (fx.t >= 0.5) fx.g.destroy();
  scene.vgSlamFx = scene.vgSlamFx.filter((f) => f.t < 0.5);
  // Zedzox's fireball: a quick lob, then the explosion where it lands.
  for (const fx of scene.vgFireballFx) {
    fx.t += dtSec;
    const k = Math.min(1, fx.t / 0.35);
    const x = fx.x0 + (fx.x1 - fx.x0) * k;
    const y = fx.y0 + (fx.y1 - fx.y0) * k - Math.sin(Math.PI * k) * 70 * s;
    fx.g.clear()
      .circle(x, y, 9 * s).fill({ color: 0xffb02e, alpha: 0.95 })
      .circle(x, y, 4 * s).fill({ color: 0xfff7c2, alpha: 1 });
    if (k >= 1 && !fx.hit) {
      fx.hit = true;
      spawnExplosion(scene, fx.x1, fx.y1, 1.8, true);
    }
  }
  for (const fx of scene.vgFireballFx) if (fx.hit) fx.g.destroy();
  scene.vgFireballFx = scene.vgFireballFx.filter((f) => !f.hit);
  // Live layer: burning zombies, Zedzox's charge orb and his sweeping beam.
  if (!scene.vgLiveG) scene.vgLiveG = addFxGraphics(scene);
  const g = scene.vgLiveG.clear();
  const now = performance.now() / 1000;
  for (const u of scene.sim.units) {
    if (u.team !== "player" || !u.alive || u.dotMs <= 0) continue;
    const tok = scene.tokens.get(u.id);
    if (!tok) continue;
    const step = Math.max(2, 3 * s);
    for (let c = 0; c < 4; c++) {
      const h = (5 + ((c * 7 + Math.floor(now * 12)) % 6)) * s;
      for (let r = 0; r < h; r += step) {
        px(g, tok.root.x - 9 * s + c * 5 * s, tok.root.y - 6 * s - r, step, heat(r / (h + 1)), 0.85);
      }
    }
  }
  if (!scene.vgMouthG) { scene.vgMouthG = new Graphics(); scene.fxLayer.addChild(scene.vgMouthG); }
  const mg = scene.vgMouthG.clear();
  // The dragon's wind-up: embers spiral in on its mouth and a flame core builds there,
  // brighter and busier as the gout nears (it no longer swells; owner, 2026-11-13).
  for (const u of scene.sim.units) {
    if (u.team !== "enemy" || !u.alive || u.chargeCfg?.effect !== "gout" || u.chargeFrac <= 0) continue;
    const tok = scene.tokens.get(u.id);
    if (!tok) continue;
    const k = u.chargeFrac;
    const m = dragonMouth(scene, tok);
    const step = Math.max(3, Math.round(5 * s));
    const n = Math.round(10 + 30 * k);
    for (let i = 0; i < n; i++) {
      const phase = (now * 1.4 + i * 0.137) % 1; // 0 = far out, 1 = at the mouth
      const a = i * 2.4 + now * (2 + (i % 3));
      const r = (52 - 46 * phase) * s;
      px(mg, m.x + Math.cos(a) * r - step / 2, m.y + Math.sin(a) * r * 0.75 - step / 2, step,
        heat(0.1 + 0.75 * (1 - phase)), Math.min(1, phase * 3));
    }
    const core = (5 + 14 * k) * s;
    for (let dy = -core; dy <= core; dy += step) {
      for (let dx = -core; dx <= core; dx += step) {
        const d = Math.hypot(dx, dy) / (core + 1);
        if (d > 1) continue;
        const flick = 0.5 + 0.5 * Math.sin(now * 37 + dx * 0.9 + dy * 1.3);
        if (d > 0.7 && flick < 0.4) continue; // ragged rim
        px(mg, m.x + dx - step / 2, m.y + dy - step / 2, step, heat(d * 0.75 + flick * 0.2), 0.85 + 0.15 * k);
      }
    }
    // A few licks rising off the top of the gathering fire.
    for (let f = 0; f < 4; f++) {
      const rise = (now * 2.2 + f * 0.25) % 1;
      px(mg, m.x + (f - 1.5) * step * 1.2, m.y - core - rise * 22 * s, step, heat(0.3 + rise * 0.6), (1 - rise) * k);
    }
  }
  const boss = scene.sim.units.find((b) => b.isBoss && b.magicCfg && b.alive);
  if (!boss || !boss.magicCfg) return;
  const { x: bx, y: by } = castPoint(scene, boss);
  if (boss.magicCastMs > 0) {
    // A little swirl of the spell's colour above his fist (owner, 2026-11-13): three pixel
    // arms spinning faster and wider as the charge fills, around a bright knot.
    const k = boss.chargeFrac;
    const pal = boss.magicKind === 1 ? [0x6a2bd9, 0xb46bff, 0xe6c8ff] : [0xd9481f, 0xff8a2a, 0xffe066];
    const step = Math.max(2, Math.round(4 * s));
    const spin = now * (5 + 7 * k);
    const R = (14 + 18 * k) * s;
    for (let arm = 0; arm < 3; arm++) {
      for (let j = 0; j < 12; j++) {
        const t = j / 11; // 0 = the knot, 1 = the arm's tip
        const a = spin + arm * (Math.PI * 2 / 3) + t * 2.6;
        const r = R * (0.2 + 0.8 * t);
        px(g, bx + Math.cos(a) * r - step / 2, by + Math.sin(a) * r * 0.6 - step / 2, step,
          pal[t < 0.35 ? 2 : t < 0.7 ? 1 : 0], (0.7 + 0.3 * k) * (1 - 0.4 * t));
      }
    }
    g.circle(bx, by, (5 + 5 * k) * s).fill({ color: pal[1], alpha: 0.5 })
      .circle(bx, by, (2 + 3 * k) * s).fill({ color: 0xffffff, alpha: 0.7 + 0.3 * k });
  }
  if (boss.magicSweepMs > 0) {
    const field = scene.sim.units.filter((p) => p.team === "player" && p.alive && !p.taken &&
      p.state !== "waiting" && p.state !== "charging" && p.state !== "carried" && p.state !== "dead");
    if (!field.length) return;
    const front = Math.max(...field.map((p) => p.x));
    const back = Math.min(...field.map((p) => p.x));
    const f = 1 - boss.magicSweepMs / Math.max(1, boss.magicCfg.beamSweepMs);
    const tx = scene.mapX(front - (front - back) * f);
    const ty = scene.mapY(field[0].y);
    const w = s * (0.85 + 0.15 * Math.sin(now * 40));
    g.moveTo(bx, by).lineTo(tx, ty).stroke({ width: 38 * w, color: 0x8a3dff, alpha: 0.28 })
      .moveTo(bx, by).lineTo(tx, ty).stroke({ width: 18 * w, color: 0xb46bff, alpha: 0.6 })
      .moveTo(bx, by).lineTo(tx, ty).stroke({ width: 8 * w, color: 0xe6c8ff, alpha: 0.9 })
      .moveTo(bx, by).lineTo(tx, ty).stroke({ width: 3 * w, color: 0xffffff, alpha: 1 })
      .circle(tx, ty, 24 * w).fill({ color: 0xb46bff, alpha: 0.55 })
      .circle(tx, ty, 10 * w).fill({ color: 0xffffff, alpha: 0.8 });
  }
}

/** A purple rift swells through the Galactic Groundhog's long cast and keeps rotating
 *  while its death beam fires. */
export function spawnGalacticPortal(scene: RaidScene, x: number, y: number) {
  const g = new Graphics();
  g.position.set(x, y);
  g.blendMode = "add";
  scene.fxLayer.addChild(g);
  scene.galacticPortalFx.push({ g, t: 0, x, y, firing: false });
}

export function stepGalacticPortals(scene: RaidScene, dtSec: number) {
  for (const portal of scene.galacticPortalFx) {
    portal.t += dtSec;
    const open = Math.min(1, portal.t / 0.6);
    const flicker = 0.82 + 0.18 * Math.sin(portal.t * (portal.firing ? 37 : 19));
    const rx = (12 + 31 * open) * flicker * scene.sizeScale();
    const ry = (8 + 20 * open) * flicker * scene.sizeScale();
    const collapseStart = portal.firing ? 2.75 : 2.1;
    const collapse = portal.t > collapseStart
      ? Math.max(0, (collapseStart + 0.25 - portal.t) / 0.25)
      : 1;
    portal.g.rotation = portal.t * (portal.firing ? 2.8 : 1.7);
    portal.g.clear()
      .ellipse(0, 0, rx + 8 * scene.sizeScale(), ry + 8 * scene.sizeScale())
      .stroke({ width: 9 * scene.sizeScale(), color: 0x8c35ff, alpha: 0.32 * collapse })
      .ellipse(0, 0, rx, ry)
      .stroke({ width: 5 * scene.sizeScale(), color: 0xe4a4ff, alpha: 0.95 * collapse })
      .ellipse(0, 0, rx * 0.9, ry * 0.9)
      .stroke({ width: 2 * scene.sizeScale(), color: 0x8deaff, alpha: (0.45 + 0.35 * flicker) * collapse })
      .ellipse(0, 0, rx * 0.78, ry * 0.78)
      .fill({ color: 0x6321b8, alpha: 0.36 * collapse });
  }
  const done = scene.galacticPortalFx.filter((portal) => portal.t >= (portal.firing ? 3 : 2.35));
  for (const portal of done) portal.g.destroy();
  scene.galacticPortalFx = scene.galacticPortalFx.filter((portal) => portal.t < (portal.firing ? 3 : 2.35));
}

export function fireGalacticBeam(scene: RaidScene, x1: number, y: number) {
  const portal = scene.galacticPortalFx[scene.galacticPortalFx.length - 1];
  if (portal) {
    portal.firing = true;
    portal.y = y;
    portal.g.position.set(portal.x, y);
  }
  const g = new Graphics();
  g.blendMode = "add";
  scene.fxLayer.addChild(g);
  scene.galacticBeamFx.push({ g, t: 0, x0: portal?.x ?? x1, x1: scene.mapX(0), y });
}

export function stepGalacticBeams(scene: RaidScene, dtSec: number) {
  const s = scene.sizeScale();
  for (const beam of scene.galacticBeamFx) {
    beam.t += dtSec;
    const fadeIn = Math.min(1, beam.t / 0.06);
    const fadeOut = Math.min(1, Math.max(0, (0.82 - beam.t) / 0.14));
    const pulse = 0.78 + 0.22 * Math.sin(beam.t * 36);
    const alpha = fadeIn * fadeOut;
    const width = s * pulse;
    beam.g.clear()
      .moveTo(beam.x0, beam.y).lineTo(beam.x1, beam.y)
      .stroke({ width: 42 * width, color: 0x68ffad, alpha: 0.16 * alpha })
      .moveTo(beam.x0, beam.y).lineTo(beam.x1, beam.y)
      .stroke({ width: 19 * width, color: 0x91ff4d, alpha: 0.48 * alpha })
      .moveTo(beam.x0, beam.y).lineTo(beam.x1, beam.y)
      .stroke({ width: 7 * width, color: 0xc8ff91, alpha: 0.82 * alpha })
      .moveTo(beam.x0, beam.y).lineTo(beam.x1, beam.y)
      .stroke({ width: 2.5 * width, color: 0xffffff, alpha: alpha })
      .circle(beam.x0, beam.y, 18 * width).fill({ color: 0xeaffdc, alpha: 0.72 * alpha })
      .circle(beam.x1, beam.y, 27 * width * pulse).fill({ color: 0x8dff45, alpha: 0.5 * alpha })
      .circle(beam.x1, beam.y, 8 * width).fill({ color: 0xffffff, alpha: alpha });
  }
  const done = scene.galacticBeamFx.filter((beam) => beam.t >= 0.82);
  for (const beam of done) beam.g.destroy();
  scene.galacticBeamFx = scene.galacticBeamFx.filter((beam) => beam.t < 0.82);
}

/** Offset the combat layers (not the HUD, and not the stage art behind them) by a
 *  decaying random jitter. Written only while a shake is live, and zeroed once, so
 *  a still battlefield costs nothing. */
export function stepShake(scene: RaidScene, dtSec: number) {
  if (scene.shakeT <= 0) return;
  scene.shakeT = Math.max(0, scene.shakeT - dtSec);
  const k = scene.shakeT / BLAST_SHAKE_S; // 1 → 0
  const amp = BLAST_SHAKE_PX * scene.sizeScale() * k * k;
  const dx = amp * (Math.random() * 2 - 1);
  const dy = amp * 0.6 * (Math.random() * 2 - 1);
  for (const layer of [
    scene.tokenLayer, scene.projLayer, scene.fxLayer, scene.particles.container,
    scene.stunParticles.container,
    scene.brainLayer, scene.grabLayer, scene.crabLayer,
  ]) {
    layer.position.set(dx, dy);
  }
}

export function stepBlasts(scene: RaidScene, dtSec: number) {
  for (const b of scene.blastFx) {
    b.t += dtSec;
    const k = Math.min(1, b.t / BLAST_LIFE_S);
    const s = b.scale;
    // Shockwave: outruns the fireball, thinning and fading as it goes.
    const ringK = 1 - (1 - k) ** 2.2; // ease out hard — fastest at the instant of the blast
    const ringR = (26 + BLAST_RING_R * ringK) * s;
    const ringW = Math.max(1, 18 * (1 - k) ** 1.4) * s;
    // Fireball: swells over the first 45% of the life, then collapses into the smoke.
    const ballK = Math.min(1, k / 0.45);
    const ballR = (24 + BLAST_BALL_R * (1 - (1 - ballK) ** 2)) * s;
    const ballA = k < 0.45 ? 1 : Math.max(0, 1 - (k - 0.45) / 0.55) ** 1.3;
    const coreA = Math.max(0, 1 - k / 0.28); // white-hot centre, gone almost at once
    if (b.simple) {
      b.g.clear()
        .circle(0, 0, ringR).stroke({ width: ringW, color: 0xffd489, alpha: (1 - k) ** 2 * 0.8 })
        .circle(0, 0, ballR).fill({ color: 0xff781c, alpha: 0.62 * ballA })
        .circle(0, -8 * s * ballK, ballR * 0.48).fill({ color: 0xffdf86, alpha: 0.82 * ballA })
        .circle(0, -11 * s * ballK, ballR * 0.2).fill({ color: 0xffffff, alpha: coreA });
      continue;
    }
    b.g.clear()
      .circle(0, 0, ringR).stroke({ width: ringW, color: 0xffd489, alpha: (1 - k) ** 2 * 0.8 })
      .circle(0, 0, ballR).fill({ color: 0xff6a12, alpha: 0.5 * ballA })
      .circle(0, -8 * s * ballK, ballR * 0.7).fill({ color: 0xffb02e, alpha: 0.6 * ballA })
      .circle(0, -14 * s * ballK, ballR * 0.42).fill({ color: 0xfff3c4, alpha: 0.85 * coreA });
  }
  if (scene.blastFx.some((b) => b.t >= BLAST_LIFE_S)) {
    for (const b of scene.blastFx) if (b.t >= BLAST_LIFE_S) b.g.destroy();
    scene.blastFx = scene.blastFx.filter((b) => b.t < BLAST_LIFE_S);
  }
}

/** Damage this unit took over the tick just simulated, re-arming the watch. Null on a
 *  first sighting, where there is nothing to compare against. The total counts the
 *  attack's post-mitigation damage, NOT the health removed, so overkill and the
 *  one-shot latch no longer shrink the figure a player reads.
 *
 *  Sampled ONCE per stepped tick and shared by the hit flash and the damage numbers.
 *  The watch used to live inside `stepDamageNumber`, which the Settings toggle gates —
 *  the flash is not optional, so neither reader may own it. */
export function sampleDamageTaken(scene: RaidScene, u: SimUnit): number | null {
  const before = scene.damageWatch.get(u.id);
  scene.damageWatch.set(u.id, u.damageFxTaken);
  if (before === undefined) return null;
  return Math.max(0, u.damageFxTaken - before);
}

/** Float this tick's damage as a number once it is worth printing (see
 *  combatNumbers.tallyDamage). Zero is still worth a call: a unit that died this tick
 *  flushes whatever its tally was holding back. */
export function stepDamageNumber(scene: RaidScene, u: SimUnit, took: number, dtSec: number) {
  let tally = scene.damageTallies.get(u.id);
  if (!tally) {
    tally = newDamageTally();
    scene.damageTallies.set(u.id, tally);
  }
  // The total only ever climbs, so heals and Resurrects need no guarding against here
  // (the max is belt-and-braces against a restored checkpoint resetting it). `!u.alive`
  // flushes whatever is still held back, because a dead unit gets no later flush.
  const shown = tallyDamage(tally, took, dtSec, !u.alive);
  if (shown !== null) spawnDamageNumber(scene, u, shown);
}

/** Float "-12" off a unit that has just been hit. Enemy damage is written in the
 *  team colours already used for the bars: the player's own losses in red, damage
 *  the army deals in the same pale gold as its rewards. */
export function spawnDamageNumber(scene: RaidScene, u: SimUnit, amount: number) {
  const tok = scene.tokens.get(u.id);
  if (!tok || !tok.root.visible) return; // off-field (queued, or a finished corpse)
  const szs = scene.sizeScale();
  // The oldest float is recycled rather than letting a big brawl allocate without
  // bound. Losing the tail end of a number that is already fading is invisible.
  if (scene.damageNumbers.length >= DAMAGE_NUMBER_MAX) {
    scene.damageNumbers.shift()?.text.destroy();
  }
  const text = new Text({
    text: `-${amount}`,
    style: {
      fill: u.team === "player" ? 0xff8a7a : 0xffe6a2,
      fontSize: Math.max(11, Math.round((u.isBoss ? 21 : 17) * szs)),
      fontWeight: "bold",
      stroke: { color: 0x14181f, width: 4 },
    },
  });
  text.anchor.set(0.5, 1);
  // Spread the floats across the body so two hits in the same second do not stack
  // into one unreadable smudge.
  const x = tok.root.x + (Math.random() * 2 - 1) * 14 * szs;
  const y = tok.root.y + tok.topY * 0.75 * szs;
  text.position.set(x, y);
  scene.fxLayer.addChild(text);
  scene.damageNumbers.push({ text, t: 0, x, y });
}

/** A floating word over a unit (an ability going off), riding the damage-number float so
 *  it rises, fades and is pooled the same way. */
export function spawnCallout(scene: RaidScene, u: SimUnit, label: string, color: number) {
  const tok = scene.tokens.get(u.id);
  if (!tok) return;
  const szs = scene.sizeScale();
  if (scene.damageNumbers.length >= DAMAGE_NUMBER_MAX) scene.damageNumbers.shift()?.text.destroy();
  const text = new Text({
    text: label,
    style: {
      fill: color,
      fontSize: Math.max(12, Math.round(18 * szs)),
      fontWeight: "bold",
      stroke: { color: 0x14181f, width: 4 },
    },
  });
  text.anchor.set(0.5, 1);
  const x = tok.root.x;
  const y = tok.root.y + tok.topY * 1.05 * szs;
  text.position.set(x, y);
  scene.fxLayer.addChild(text);
  scene.damageNumbers.push({ text, t: 0, x, y });
}

/** Rise and fade every live damage number, then drop the spent ones. */
export function stepDamageNumbers(scene: RaidScene, dtSec: number) {
  if (!scene.damageNumbers.length) return;
  const rise = DAMAGE_NUMBER_RISE * scene.sizeScale();
  for (const float of scene.damageNumbers) {
    float.t += dtSec;
    const k = Math.min(1, float.t / DAMAGE_NUMBER_LIFE_S);
    float.text.position.set(float.x, float.y - rise * k);
    float.text.alpha = k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4;
  }
  if (scene.damageNumbers.some((float) => float.t >= DAMAGE_NUMBER_LIFE_S)) {
    for (const float of scene.damageNumbers) {
      if (float.t >= DAMAGE_NUMBER_LIFE_S) float.text.destroy();
    }
    scene.damageNumbers = scene.damageNumbers.filter((float) => float.t < DAMAGE_NUMBER_LIFE_S);
  }
}

export function stepFx(scene: RaidScene, dtSec: number) {
  stepBlasts(scene, dtSec);
  stepVideoGameFx(scene, dtSec);
  stepGalacticPortals(scene, dtSec);
  stepGalacticBeams(scene, dtSec);
  stepDamageNumbers(scene, dtSec);
  for (const e of scene.fx) {
    e.t += dtSec;
    const k = Math.min(1, e.t / e.life);
    const r = 7 + 24 * k;
    const a = (1 - k) * 0.5;
    e.g.clear()
      .circle(0, -6 * k, r).fill({ color: e.color, alpha: a })
      .circle(7 * (1 - k), -20 * k, r * 0.55).fill({ color: e.color, alpha: a * 0.8 });
  }
  if (scene.fx.some((e) => e.t >= e.life)) {
    for (const e of scene.fx) if (e.t >= e.life) e.g.destroy();
    scene.fx = scene.fx.filter((e) => e.t < e.life);
  }
}

/** The beam-down pillar: a column of white light that opens, then closes in from both
 *  sides as it fades. Delivers a resurrected zombie and an abducted human alike.
 *
 *  GROUND TRUTH — `-[ZombieActorGarden ressurectZombie:]` (0x7d698) and
 *  `-[ZFFightMan summonBoss:]` (0x5f256) build it from the same parts with byte-identical
 *  numbers, so it really is one effect used twice:
 *
 *    CCColorLayer initWithColor:ccc4(255,255,255,255) width:100 height:320
 *      — opaque white, 100 of the 480-wide design space, and 320 is the WHOLE screen
 *        height (the iPad branch asks for 640, its own full height).
 *    setPosition:(actor.x - 50, 0), setScaleX:0
 *      — standing on the bottom edge, centred on the actor, starting closed. A CCLayer
 *        positions from its bottom-left but TRANSFORMS about its (0.5, 0.5) anchor, so
 *        the scale runs in from both sides rather than sliding one edge.
 *    CCSpawn of two sequences:
 *      scale: CCScaleTo 0.2s -> (1, 1), then CCScaleTo 1.3s -> (0, 1)
 *      alpha: CCDelayTime 0.2s, then CCFadeTo 1.3s -> opacity 0, then a cleanup callback
 *
 *  The two schedules line up exactly, which is why one ramp drives both here. 1.5 s
 *  total. Both sites also `playEffect: @"resurrect.wav"` — the abductee's arrival uses
 *  the resurrection cue too.
 *
 *  `x` is the DRAWN centre of the unit, not its token origin: an enemy rig is anchored at
 *  its model-space left edge, so callers pass `sx + hpCenterX * szs` (hpCenterX is 0 for
 *  a player rig, which is already centred). */
export function spawnLightPillar(scene: RaidScene, x: number) {
  const r = bgRect(scene);
  const w = PILLAR_DESIGN_W * r.scale;
  const g = new Graphics().rect(-w / 2, 0, w, r.h).fill(0xffffff);
  g.position.set(x, r.top);
  g.scale.x = 0;
  scene.beamLayer.addChild(g);
  scene.beams.push({ g, t: 0 });
}

export function stepBeams(scene: RaidScene, dtSec: number) {
  if (!scene.beams.length) return;
  for (const b of scene.beams) {
    b.t += dtSec;
    const open = Math.min(1, b.t / PILLAR_OPEN_S);
    const close = Math.max(0, 1 - Math.max(0, b.t - PILLAR_OPEN_S) / PILLAR_CLOSE_S);
    b.g.scale.x = Math.min(open, close);
    b.g.alpha = close; // the authored delay+fade is the same schedule as the close
  }
  if (scene.beams.some((b) => b.t >= PILLAR_TOTAL_S)) {
    for (const b of scene.beams) if (b.t >= PILLAR_TOTAL_S) b.g.destroy();
    scene.beams = scene.beams.filter((b) => b.t < PILLAR_TOTAL_S);
  }
}

/** Light (or re-arm) a Regular's automatic T3/T4 eye beam. This is presentation-only:
 *  the replay-safe damage and cadence stay owned by BattleSim. Each sim tick lands here
 *  and extends the beam's hold by one firing interval plus a linger, so a zombie that
 *  keeps cycling shows one unbroken ray rather than a flash per tick.
 *
 *  Driven off `laserFxSeq`, which the arming loop reads for EVERY unit — so a PvP
 *  defender's beam (BattleSim.stepDefenderLaser) draws itself here too, pointing the
 *  other way down the lane. Nothing else was needed: a defender is an ordinary token. */
export function armZombieBeam(scene: RaidScene, u: SimUnit) {
  const holdS = laserInterval(u.abilities, u.cooldownMs) / 1000 + BEAM_LINGER_S;
  const prev = scene.zombieBeams.get(u.id);
  if (prev) {
    prev.holdS = holdS;
    prev.targetId = u.laserTargetId!;
    return;
  }
  const g = new Graphics();
  scene.fxLayer.addChild(g);
  scene.zombieBeams.set(u.id, {
    g, holdS, ageS: 0, targetId: u.laserTargetId!,
    upgraded: u.abilities.includes("zomBeam"),
    smokeS: 0,
  });
}

/** Redraw every live eye beam against this frame's token positions — called AFTER
 *  layout() has placed the tokens, so the beam pins to the eyes instead of trailing
 *  them by a frame while its owner walks. */
export function stepZombieBeams(scene: RaidScene, dtSec: number) {
  if (!scene.zombieBeams.size) return;
  const szs = scene.sizeScale();
  for (const [id, beam] of scene.zombieBeams) {
    beam.ageS += dtSec;
    beam.holdS -= dtSec;
    const src = scene.tokens.get(id);
    const dst = scene.tokens.get(beam.targetId);
    // A laser turning off is instant by nature: expire on the hold running dry, and
    // cut immediately when either end dies — a beam from (or into) a corpse is worse
    // than a hard stop.
    if (beam.holdS <= 0 || !src || !dst || src.deathAnim >= 0 || dst.deathAnim >= 0) {
      beam.g.destroy();
      scene.zombieBeams.delete(id);
      continue;
    }
    // Origins: one beam per eye, and every beam runs PARALLEL TO THE GROUND — it
    // leaves the eye horizontally and strikes the enemy at that same height,
    // whatever the enemy's size. A face covered by a mutation (no eye sprites) or
    // a portrait-fallback token fires a single beam from the approximate eye line
    // the old flash used. `hpCenterX` / `base` / `topY` are TOKEN-LOCAL; the root
    // carries the size scale, so each is scaled before being added to a screen
    // position.
    const eyePts = src.actor?.eyePointsGlobal() ?? [];
    const origins = eyePts.length
      ? eyePts.map((p) => scene.fxLayer.toLocal(p))
      : [{
          x: src.root.x + (src.hpCenterX + src.base * 0.16) * szs,
          y: src.root.y + src.topY * 0.72 * szs,
        }];
    const xHit = dst.root.x + (dst.hpCenterX - dst.base * 0.2) * szs;
    // Thin white core in a coloured sheath, the whole thing throbbing in width and
    // brightness together.
    const env = Math.min(beam.ageS / BEAM_FADE_IN_S, beam.holdS / BEAM_FADE_OUT_S, 1);
    const throb = 0.5 + 0.5 * Math.sin(beam.ageS * BEAM_PULSE_RAD_S);
    const a = env * (0.6 + 0.4 * throb);
    // Tier colours: green for the T3 laserBeam, blue for the T4 zomBeam upgrade.
    const color = beam.upgraded ? 0x4f9dff : 0x8dff45;
    const wCore = (beam.upgraded ? 1.6 : 1.3) * Math.max(0.7, szs) * (0.75 + 0.5 * throb);
    const wBody = wCore * 2.4;
    const wGlow = wCore * 5.5;
    beam.g.clear();
    for (const o of origins) {
      beam.g
        .moveTo(o.x, o.y).lineTo(xHit, o.y).stroke({ width: wGlow, color, alpha: 0.15 * a })
        .moveTo(o.x, o.y).lineTo(xHit, o.y).stroke({ width: wBody, color, alpha: 0.8 * a })
        .moveTo(o.x, o.y).lineTo(xHit, o.y).stroke({ width: wCore, color: 0xffffff, alpha: a })
        .circle(o.x, o.y, wBody * 1.3).fill({ color: 0xffffff, alpha: 0.75 * a })
        .circle(xHit, o.y, wGlow * (0.75 + 0.3 * throb)).fill({ color, alpha: 0.45 * a });
    }
    // The burn point smoulders: small wisps of the stage's smoke at the impact,
    // centred between the (near-coincident) per-eye strike heights.
    beam.smokeS -= dtSec;
    if (beam.smokeS <= 0 && scene.beamSmokeCfg) {
      beam.smokeS += BEAM_SMOKE_S;
      const yHit = origins.reduce((sum, o) => sum + o.y, 0) / origins.length;
      scene.particles.burst(scene.beamSmokeCfg, xHit, yHit, BEAM_SMOKE_SCALE);
    }
  }
}

/** Yeet one visible brain per five awarded brains from the defeated boss into
 * midfield. The +5 badge makes the stack value explicit while keeping a 50-brain
 * jackpot to ten readable sprites rather than fifty tiny particles. */
export function spawnBrainDrop(scene: RaidScene) {
  if (scene.brainDropFired || !scene.brainDrop || !scene.brainTex) return;
  const boss = scene.sim.units.find((unit) => unit.isBoss);
  const token = boss ? scene.tokens.get(boss.id) : null;
  if (!boss || !token) return;
  scene.brainDropFired = true;
  const count = Math.floor(scene.brainDrop / 5);
  const targetX = scene.mapX(FIELD_W * 0.52);
  const targetY = scene.mapY(CENTER_Y) - 12 * scene.sizeScale();
  for (let i = 0; i < count; i++) {
    const root = new Container();
    const icon = new Sprite(scene.brainTex);
    icon.anchor.set(0.5);
    icon.width = icon.height = 30 * scene.sizeScale();
    const badge = new Text({ text: "+5", style: { fill: 0xffffff, fontSize: 12, fontWeight: "bold", stroke: { color: 0x35134a, width: 3 } } });
    badge.anchor.set(0.5, 0);
    badge.position.set(0, 13 * scene.sizeScale());
    root.addChild(icon, badge);
    root.position.copyFrom(token.root.position);
    scene.brainLayer.addChild(root);
    const lane = i - (count - 1) / 2;
    scene.brainSprites.push({
      root,
      t: 0,
      delay: i * 0.055,
      startX: token.root.x,
      startY: token.root.y + token.topY * 0.45,
      endX: targetX + lane * 25 * scene.sizeScale(),
      endY: targetY + (Math.abs(i * 37) % 3) * 7 * scene.sizeScale(),
    });
  }
}

export function stepBrainDrops(scene: RaidScene, dtSec: number) {
  const flight = 0.82;
  for (const brain of scene.brainSprites) {
    brain.t += dtSec;
    const raw = brain.t - brain.delay;
    if (raw < 0) { brain.root.visible = false; continue; }
    brain.root.visible = true;
    const k = Math.min(1, raw / flight);
    brain.root.x = brain.startX + (brain.endX - brain.startX) * k;
    brain.root.y = brain.startY + (brain.endY - brain.startY) * k - Math.sin(Math.PI * k) * 115 * scene.sizeScale();
    brain.root.rotation = k < 1 ? k * Math.PI * 3 : 0;
    const age = raw - flight - 0.75;
    brain.root.alpha = age > 0 ? Math.max(0, 1 - age / 0.45) : 1;
  }
  for (const brain of scene.brainSprites.filter((entry) => entry.root.alpha <= 0)) brain.root.destroy({ children: true });
  scene.brainSprites = scene.brainSprites.filter((entry) => !entry.root.destroyed);
}

/** A round white texture (tinted at use) for hazards that ship no projectile art. */
export function hazardDotTex(scene: RaidScene): Texture {
  if (!scene.dotTex) {
    const g = new Graphics().circle(16, 16, 15).fill(0xffffff);
    scene.dotTex = scene.app.renderer.generateTexture(g);
    g.destroy();
  }
  return scene.dotTex;
}

/** Size a thrown mini to the SAME height it stands at on the field, rather than to
 *  the authored `spriteSize` — which is a sim number (it sets the collision radius,
 *  PROJ_HIT_FACTOR) and must not be retuned to fix a drawing. The mini is a real
 *  defender in this fight, so its token already carries the exact height the rig
 *  was scaled to; matching it is what makes the thrown copy read as the same
 *  zombie. Falls back to the authored sizing if either measurement is missing. */
export function planThrownZombie(scene: RaidScene, sprite: string, url: string, key: string, tex: Texture): void {
  const owner = scene.sim.units.find((u) => u.sourceKey === key && u.team === "enemy");
  const token = owner ? scene.tokens.get(owner.id) : undefined;
  const fieldHeight = token ? -token.topY : 0;
  const box = opaqueBounds(url);
  if (!token || fieldHeight <= 0 || !box) return;
  // Anchor on the ZOMBIE's centre rather than the card's, so it flies along the arc
  // the sim computed AND tumbles about itself — a fixed position offset would put the
  // rotation centre back on the card and swing the zombie around it instead.
  // `scale` is viewport-INDEPENDENT (it maps the portrait's opaque box onto the
  // token's authored height); the caller multiplies in sizeScale() at draw time.
  scene.projZombieDraw.set(sprite, {
    scale: fieldHeight / box.h,
    anchorX: (box.x + box.w / 2) / Math.max(1, tex.width),
    anchorY: (box.y + box.h / 2) / Math.max(1, tex.height),
  });
}

// Measure from the resting assembly on the actual perch. A fixed world
// mark can land behind a wide boss once the stage fits him to the deck.
function throwOrigin(scene: RaidScene) {
  const boss = scene.sim.boss;
  if (boss?.state !== "structure") return null;
  const tok = scene.tokens.get(boss.id);
  if (!tok?.enemyActor) return null;
  // Layout has already fitted the token for this frame. Read its scale
  // directly so this works with either the default or a fitted perch.
  const scale = tok.root.scale.x;
  const height = -tok.topY * scale;
  const centre = tok.root.x + tok.hpCenterX * scale;
  // The whip pulls the ringmaster's centre to the left. On the balcony,
  // snow wall and board, clear the face with the larger thrown props.
  const forward = boss.sourceKey === "HalloweenStageActorBoss" ||
    boss.sourceKey === "NinjaStageActorBoss" || boss.sourceKey === "BeachStageActorBoss";
  const reach = boss.sourceKey === "CircusStageActorBoss" ? 0.14 : forward ? 0.44 : 0.27;
  return { x: centre - height * reach, y: tok.root.y - height * 0.54 };
}

export interface ThrowArc {
  x: number; y: number;
  start: number; duration: number;
  aimX: number; aimY: number; vy: number; gravity: number;
}

function planThrow(
  scene: RaidScene, pr: SimProjectile, origin: { x: number; y: number }, subTick: number, now: number,
): ThrowArc | null {
  // Sample the same back rank once. This is a visual hint, not a lock:
  // a faster zombie can still outrun the shot or another can intercept.
  const target = throwTarget(scene.sim);
  const tok = target && scene.tokens.get(target.id);
  // The sim uses semi-implicit Euler. Its y at a tick boundary
  // lies on y0 + (vy + g*dt/2)t + gt²/2. Solve once for the
  // descending crossing of the first row that can register a hit.
  const vy = pr.vy + pr.gravity * RAID_TICK_MS / 2000;
  const row = target && tok ? target.y - ZOMBIE_HIT_R - pr.spriteSize * PROJ_HIT_FACTOR : CENTER_Y;
  const seconds = (Math.sqrt(vy * vy + 2 * pr.gravity * (row - pr.y)) - vy) / pr.gravity;
  if (!(seconds > 0)) return null;
  const r = bgRect(scene);
  const x = (origin.x - r.left) / r.scale;
  const y = (origin.y - r.top) / r.scale;
  let aimX = (scene.mapX(pr.x + pr.vx * seconds) - r.left) / r.scale;
  let aimY = (scene.mapProjY(CENTER_Y) - r.top) / r.scale;
  let crossingMs = seconds * 1000;
  if (target && tok) {
    // Collision is tested at tick boundaries. The classic catch box
    // sits above the feet. Match its upper edge to the rendered rig,
    // leaving room for antennae and aiming lower on a Headless.
    crossingMs = Math.ceil(crossingMs / RAID_TICK_MS) * RAID_TICK_MS;
    const height = -tok.topY * scene.sizeScale() / r.scale;
    const crown = target.isHeadless ? 0.72 : target.sourceKey === "ZombieActorGardenTier4" ? 0.8 : 0.91;
    aimY = (tok.root.y - r.top) / r.scale - height * crown;
    // Station Gardens stay in the shifted queue. For advancing units
    // retain the capped lead and account for the first integration step.
    const fixed = target.isGarden && Math.abs(target.x - GARDEN_STATION_X) < 1;
    const leadX = pr.x + pr.vx * (crossingMs + RAID_TICK_MS) / 1000;
    aimX = ((fixed ? tok.root.x : scene.mapX(leadX)) - r.left) / r.scale;
    // A small velocity spread, stable across replays and independent
    // of combat RNG. Never perturb the sprite after it leaves the hand.
    aimX += (hash(stringSeed(pr.id)) * 2 - 1) * Math.min(4, height * 0.09);
  }
  // Project gravity with one isotropic field scale. Only initial
  // velocity varies with the range, the perch and the flight time.
  const gravity = pr.gravity * scene.scaleX() / r.scale;
  const duration = Math.max(RAID_TICK_MS, crossingMs - subTick);
  const time = duration / 1000;
  return { x, y, aimX, aimY, gravity, vy: (aimY - y) / time - gravity * time / 2, start: now, duration };
}

export function syncProjectiles(scene: RaidScene) {
  const live = new Set<string>();
  const sim = scene.sim;
  const subTick = Math.min(RAID_TICK_MS, Math.max(0, scene.simAccumulatorMs));
  const now = sim.elapsed + subTick;
  if (sim.throwCount !== scene.drawnThrowCount) {
    scene.drawnThrowCount = sim.throwCount;
    scene.lastThrowMs = sim.elapsed;
    const origin = throwOrigin(scene);
    if (origin) {
      // Sim projectiles have already travelled for a tick on their first
      // render. Only correct newly launched ordinary lobs, never lasers.
      for (const pr of sim.projectiles) {
        if (scene.projSprites.has(pr.id) || !pr.gravity ||
            !sim.bossThrow?.options.some(option => option.sprite === pr.sprite)) continue;
        const arc = planThrow(scene, pr, origin, subTick, now);
        if (arc) scene.throwArcs.set(pr.id, arc);
      }
    }
  }
  const s = scene.scaleX();
  // Tokens are laid out at `tok.root.scale.set(sizeScale())`, so a unit's real
  // on-screen height is its authored height TIMES this viewport factor. It cannot be
  // baked into the throw plan at load time — it changes with the window — so a thrown
  // zombie has to pick it up here, exactly as its own token does.
  const szs = scene.sizeScale();
  for (const pr of scene.sim.projectiles) {
    live.add(pr.id);
    let sp = scene.projSprites.get(pr.id);
    if (!sp) {
      const tex = scene.projTex.get(pr.sprite) ?? null;
      // Hazards with no preloaded sprite (falling obstacles / grabs) render as a
      // round warning dot — NOT Texture.WHITE, which read as a spinning square.
      sp = new Sprite(tex ?? hazardDotTex(scene));
      const plan = scene.projZombieDraw.get(pr.sprite);
      if (plan) sp.anchor.set(plan.anchorX, plan.anchorY);
      else sp.anchor.set(0.5);
      if (!tex) sp.tint = 0xff7a3c;
      scene.projLayer.addChild(sp);
      scene.projSprites.set(pr.id, sp);
      // `AlienStageBullet init` plays alienLaser.wav as the bolt is created.
      if (pr.sprite === ALIEN_LASER_SPRITE) {
        scene.onStrike?.({ team: "enemy", sfxFile: "alienLaser.wav" });
      }
    }
    // A thrown zombie draws at its own field size, keeping the portrait's aspect;
    // everything else keeps the authored square sizing, rendered ~2x the old size
    // (the collision radius in BattleSim is unchanged — that bump is purely a
    // visual-legibility one so thrown items read clearly).
    const zombieDraw = scene.projZombieDraw.get(pr.sprite);
    if (zombieDraw) {
      sp.scale.set(zombieDraw.scale * szs);
    } else {
      const size = Math.max(20, pr.spriteSize * s * 2.4);
      sp.width = size;
      sp.height = size;
    }
    const launch = scene.throwArcs.get(pr.id);
    let px: number, py: number;
    if (launch) {
      // A miss continues below the line until the sim retires it. Neither
      // the boss moving nor resizing the viewport changes the flight.
      const r = bgRect(scene);
      const ms = Math.max(0, now - launch.start), t = ms / 1000;
      px = r.left + (launch.x + (launch.aimX - launch.x) * ms / launch.duration) * r.scale;
      py = r.top + (launch.y + launch.vy * t + 0.5 * launch.gravity * t * t) * r.scale;
      sp.rotation = pr.rot + pr.rotSpeed * subTick / 1000;
    } else {
      sp.rotation = pr.rot;
      const visual = extrapolatePosition(pr.x, pr.y, pr.vx, pr.vy, scene.simAccumulatorMs, RAID_TICK_MS);
      px = scene.mapX(visual.x);
      py = scene.mapProjY(visual.y);
      // Boss throw/laser: re-anchor the ORIGIN to the boss's hand, fading the shift
      // to zero as the projectile nears the ground so the LANDING still tracks the
      // target zombie. (The raw sim origin maps to a point down-left of the boss.)
      const t = Math.max(0, Math.min(1, (visual.y - BOSS_STRUCT_Y) / (CENTER_Y - BOSS_STRUCT_Y)));
      const fade = 1 - t;
      px += (scene.bossHandX - scene.mapX(BOSS_STRUCT_X)) * fade;
      py += (scene.bossHandY - scene.mapProjY(BOSS_STRUCT_Y)) * fade;
    }
    sp.position.set(px, py);
  }
  // Drop sprites whose projectile has landed.
  for (const [id, sp] of scene.projSprites) {
    if (!live.has(id)) {
      sp.destroy();
      scene.projSprites.delete(id);
      scene.throwArcs.delete(id);
    }
  }
}
