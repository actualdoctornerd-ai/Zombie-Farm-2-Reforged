import { BOSS_STRUCT_X, ENEMY_HOLD_X, ENEMY_SPAWN_X, FIELD_W } from "../BattleSim";
import { ENGAGE } from "../sim/constants";
import { BOSS_H_SCALE, DESIGN_W, FIELD_INSET_FX, SIZE_REF_SCALE } from "./constants";

// Measure the resting assembly once, in the stage's 480-point coordinate
// system. A swinging arm, charge effect or mirroring must never move the floor
// under an actor. The sim tracks an origin, often well to the left of the art.
export interface EnemyPlacement {
  ground: number;
  start: number;
  perch: number;
  perchScale: number;
  roofY?: number;
  roofBarX?: number;
  groundScale: number;
  exitDistance: number;
}

const fieldX = (x: number) =>
  DESIGN_W * (FIELD_INSET_FX + x / FIELD_W * (1 - 2 * FIELD_INSET_FX));

// Match both lines. Original enemyPosition and zombieAttackPosition are
// separate coordinates: e.g. the circus uses 390 and 383 - 55, not 390
// against the farm's 380. A few large rigs need additional combat clearance.
const MARKS: Readonly<Record<number, number>> = { 2: 427, 3: 431, 8: 390, 10: 420 };
const FRONT: Readonly<Record<number, number>> = {
  2: 373, 3: 372, 4: 378, 5: 370, 7: 366, 8: 328, 9: 371, 10: 373, 11: 369, 16: 359,
};

export function laneShift(stage: number, x: number): number {
  // Apply the spacing gradually during approach. Keep the queue, focus point
  // and mid-field summons fixed. Shift each rank the same at contact.
  if (x <= 500) return 0;
  const t = Math.min(1, (x - 500) / (790 - 500));
  return ((FRONT[stage] ?? 380) - fieldX(880)) * t;
}

// Static offset from the centre of the assembly to the standing body.
// Account for a long tool, hat or surfboard without pushing the wielder
// into the zombies every time the tool extends behind them.
const BODY: Readonly<Record<string, number>> = {
  FarmStageActorFarmhand: 8, FarmStageActorLumberjack: 0, FarmStageActorBoss: 3,
  CityStageActorCrazedWorker: 11, CityStageActorBoss: 9,
  PirateStageActorSwashbuckler: 15, PirateStageActorBoss: 14,
  NinjaStageActorGirl: 6, NinjaStageActorBoss: 4,
  RobotStageActorBroBot: 9, RobotStageActorBrainBot: 6, RobotStageActorJunkBot: 5,
  CircusStageActorBoss: 26, CircusStageActorMinion1: 6, CircusStageActorMinion2: -4,
  ValentinesDayStageActorMinion1: 22, ValentinesDayStageActorMinion2: 10,
};

// Only the ground pass needs to clear the lintel. Size once at the hidden
// hand-off, keeping the roof silhouette independent of the doorway.
const DOOR_FIT: Readonly<Record<string, number>> = {
  FarmStageActorBoss: 0.94, CityStageActorBoss: 0.9, PirateStageActorBoss: 0.94,
  NinjaStageActorBoss: 0.83, HalloweenStageActorBoss: 0.91,
};

// An elbow or a weapon can pass behind the jamb on a backswing. Protect
// the face, body and health bar, including charge poses on open stages.
const CLEARANCE: Readonly<Record<string, number>> = {
  RobotStageActorBrainBot: 16, RobotStageActorBroBot: 16, NinjaStageActorBoss: 14,
  VideoGameStageKnightActor: 8, BeachStageActorBoss: 2,
  ValentinesDayStageActorBoss: 10, ValentinesDayStageActorMinion1: 2,
  ValentinesDayStageActorMinion3: 18, HalloweenStageActorMinion1: 16,
  HalloweenStageActorMinion3: 20, HalloweenStageActorBoss: 22,
};

// The original perch mark (y-down points) locates the actor's
// origin, not its left edge or the midpoint of its outstretched arms.
// Recover that origin in strip coordinates from the default head's
// top-left + pivot - offset. City: (8 + .73*75 + 3, .75*77 + 70).
const ROOF_ORIGIN: Readonly<Record<string, { stage: number; x: number; y: number; markY: number }>> = {
  CityStageActorBoss: { stage: 2, x: 65.75, y: 127.75, markY: 120 },
  PirateStageActorBoss: { stage: 3, x: 74.7, y: 146.39, markY: 120 },
  NinjaStageActorBoss: { stage: 4, x: 57.78, y: 139.42, markY: 140 },
};

// RobotStage pivots in strip space. The rebuilt platform has different
// artwork. Seat the feet/wheel on the boards, not the hazard stripe.
const ROBOT_ORIGIN: Readonly<Record<string, number>> = {
  RobotStageActorJunkBot: 42,       // head: 79 - 37
  RobotStageActorBroBot: 96.915,   // head: 62.8 + .605 * 63 - 4
  RobotStageActorBrainBot: 46.12,  // body: 8.2 + .48 * 79
};

export function enemyPlacement(stage: number, key: string, perchFX: number,
  rest: { width: number; hpX: number; halfBar: number; rig?: { x: number; y: number; scale: number } },
): EnemyPlacement {
  const centre = rest.hpX / SIZE_REF_SCALE;
  const left = centre - rest.width / (2 * SIZE_REF_SCALE);
  const right = centre + Math.max(rest.width / 2, rest.halfBar) / SIZE_REF_SCALE;
  const mark = MARKS[stage] ?? 435;
  const groundScale = DOOR_FIT[key] ?? 1;
  const ground = Math.min(mark - (centre + (BODY[key] ?? 0)) * groundScale,
    479 - (CLEARANCE[key] ?? 0) - right * groundScale) - fieldX(ENEMY_HOLD_X);
  // McDonnell walks behind the right jamb (x=454) the whole way to
  // the door. Use the same stride as on the roof whenever it clears.
  const edge = stage === 1 ? 454 : DESIGN_W;
  const start = Math.max(ground, edge - left * groundScale - fieldX(ENEMY_SPAWN_X));
  // McDonnell's torso sits at x=450, y=120 (feet origin in y-down
  // coordinates). His far sleeve grazes the stage edge in the reference.
  const farm = stage === 1 && key === "FarmStageActorBoss";
  // The combat fit protects the doorway, not the skyline. A held prop,
  // trailing cape or health bar must not displace a boss from its mark.
  const robot = ROBOT_ORIGIN[key];
  let perchScale: number;
  const baseX = perchFX * DESIGN_W;
  let roofX: number;
  let roofY: number | undefined;
  const origin = ROOF_ORIGIN[key];
  const rig = rest.rig;
  if (origin?.stage === stage && rig) {
    // The lawyer's 75-pixel head spans 52.5 design points in the window.
    // Use this roof scale only until the actor leaves the structure.
    const scale = 0.7;
    perchScale = scale * SIZE_REF_SCALE / rig.scale;
    // The ninja's ear passes behind the eave. His head starts at
    // x=423.484, irrespective of the carrot width or the HUD.
    roofX = 450 - (origin.x + rig.x / rig.scale) * scale;
    roofY = origin.markY - (origin.y + rig.y / rig.scale) * scale;
  } else if (stage === 5 && robot !== undefined && rig) {
    perchScale = 0.93 / (BOSS_H_SCALE[key] ?? 1);
    roofX = 436 - (robot * rig.scale + rig.x) * perchScale / SIZE_REF_SCALE;
    roofY = 147;
  } else if (stage === 7 && key === "BeachStageActorBoss" && rig) {
    // Allow the board to extend over the lifeguard hut, with sky between them.
    perchScale = 0.92 / (BOSS_H_SCALE[key] ?? 1);
    roofX = 329 - left * perchScale;
    roofY = 144;
  } else if (stage === 9 && key === "VideoGameStageBossActor") {
    // Keep the upstream height. The 96px cell includes three columns of
    // black window to the right of the wizard's outermost coloured pixel.
    perchScale = 1;
    roofX = DESIGN_W - 1 - (centre + 45 / 96 * rest.width / SIZE_REF_SCALE);
  } else if (stage === 16 && key === "HalloweenStageActorBoss" && rig) {
    // Keep the face inside the left post. The right post hides the cape.
    perchScale = 1;
    roofX = 395 - left;
    roofY = 140;
  } else {
    // Keep the duel's non-boss captain on his own snow ledge.
    perchScale = farm ? 0.99 : 1;
    const perchLimit = stage === 8 ? 404 : 450;
    roofX = farm ? 450 - (centre + 3) * perchScale
      : Math.min(baseX, perchLimit - centre, 476 - right);
  }
  // Clamp the label independently, in token-local units. It travels with
  // the boss during the exit and returns to hpCenterX at the doorway.
  const remaining = DESIGN_W - 2 - roofX;
  const roofBarX = Math.min(rest.hpX, remaining * SIZE_REF_SCALE / perchScale - rest.halfBar);
  // The wide sky rigs must fully leave the screen before the hidden
  // wrap. Never accelerate a smaller actor to an arbitrary x=600.
  const exitDistance = Math.max(fieldX(ENEMY_SPAWN_X) - fieldX(BOSS_STRUCT_X),
    DESIGN_W + 5 - (roofX + left * perchScale));
  return { ground, start, perch: roofX - baseX, perchScale, roofY, roofBarX, groundScale, exitDistance };
}

/** Where a ground enemy stands, for one that may be stationed short of the doorway.
 *
 *  `ground` was measured at ENEMY_HOLD_X, where the zombies fighting it carry the lane's
 *  full shift. Out on the lane they carry less of it (see laneShift), so an enemy parked
 *  there gives back the same amount. Otherwise the Ringmaster, who fights from mid-lane in
 *  the big top duel, slides onto the zombies in front of him. */
export function stationShift(fit: EnemyPlacement, stage: number, x: number): number {
  return entranceShift(fit, x)
    + laneShift(stage, x - ENGAGE) - laneShift(stage, ENEMY_HOLD_X - ENGAGE);
}

export function entranceShift(fit: EnemyPlacement, x: number): number {
  const t = Math.max(0, Math.min(1, (x - ENEMY_HOLD_X) / (ENEMY_SPAWN_X - ENEMY_HOLD_X)));
  return fit.ground + t * (fit.start - fit.ground);
}
