// The walk cycle every paper-doll rig shares: the head rocking about the neck and the
// feet stepping. Farm zombies (ZombieUnit), raid zombies (RaidActor) and raid enemies
// (EnemyActor) all animate this way; each passes its own amplitudes, so an enemy's
// slightly smaller nod and longer stride stay its own.

import type { Container } from "pixi.js";

export interface TiltShape {
  ampMove: number;
  ampIdle: number;
  /** Seconds per full rock. */
  periodMove: number;
  periodIdle: number;
  /** Fraction of the period spent rocking back (the rest swings forward). */
  backFrac: number;
}

export interface StepShape {
  /** Phase advance per second. */
  speed: number;
  /** Pixels a foot lifts at the top of its step. */
  lift: number;
  /** Radians a foot swings at the top of its step. */
  angle: number;
}

/** Zombies on the farm and in raids. */
export const ZOMBIE_TILT: TiltShape = { ampMove: 0.1, ampIdle: 0.05, periodMove: 2.0, periodIdle: 4.0, backFrac: 0.6 };
export const ZOMBIE_STEP: StepShape = { speed: 4.5, lift: 2.5, angle: 0.18 };

/** One head part, with its rest position. */
export interface HeadPart { sp: Container; bx: number; by: number }

/** Advance the tilt phase (0..1) by `dt` seconds. */
export function advanceTilt(phase: number, dt: number, moving: boolean, shape: TiltShape): number {
  return (phase + dt / (moving ? shape.periodMove : shape.periodIdle)) % 1;
}

/** The head's angle at `phase`. */
export function tiltAngle(phase: number, moving: boolean, shape: TiltShape): number {
  const amp = moving ? shape.ampMove : shape.ampIdle;
  const back = shape.backFrac;
  return phase < back
    ? amp * Math.cos((phase / back) * Math.PI)
    : -amp * Math.cos(((phase - back) / (1 - back)) * Math.PI);
}

/** Rotate every head part about the neck (per part, so head parts stay flat siblings
 *  sorted by their own z rather than living in one rotated container). */
export function rotateHead(parts: readonly HeadPart[], neck: { x: number; y: number }, angle: number): void {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const nx = neck.x, ny = neck.y;
  for (const h of parts) {
    const dx = h.bx - nx, dy = h.by - ny;
    h.sp.position.set(nx + dx * cos - dy * sin, ny + dx * sin + dy * cos);
    h.sp.rotation = angle;
  }
}

/** Step both feet at `phase` while moving, or set them at rest. */
export function stepFeet(
  footF: Container, footFBaseY: number, footB: Container, footBBaseY: number,
  phase: number, moving: boolean, shape: StepShape,
): void {
  if (moving) {
    const f = Math.sin(phase);
    const b = Math.sin(phase + Math.PI);
    footF.y = footFBaseY - Math.max(0, f) * shape.lift;
    footF.rotation = f * shape.angle;
    footB.y = footBBaseY - Math.max(0, b) * shape.lift;
    footB.rotation = b * shape.angle;
  } else {
    footF.y = footFBaseY;
    footF.rotation = 0;
    footB.y = footBBaseY;
    footB.rotation = 0;
  }
}
