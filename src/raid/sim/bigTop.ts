// The Circus big-top dual invasion: the whip, trapezes and Bozo stacks. Split out of
// BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import {
  FIRE_WALK_SPEED, HAMMER_SPRITE, TRAPEZE_SPRITE, TRAPEZE_SWING_CENTRE_X, TRAPEZE_SWING_HALF_X,
  TRAPEZE_SWING_PERIOD_MS, type BigTopConfig,
} from "../dualInvasion";
import { PIXEL_FIRE_BURN_MS } from "../videoGameStage";
import {
  BOSS_STRUCT_X, BOSS_STRUCT_Y, CENTER_Y, CHARGE_X, GRABBER_FULL_ARC_MS, GRABBER_PIVOT_X,
  GRABBER_PIVOT_Y, GRABBER_SWING_RADIUS_X, GRABBER_ZOMBIE_OFFSET_Y, clamp, hash,
} from "./constants";
import type { SimGrabber, SimUnit } from "./units";
import { stackHeight } from "./dualMechanics";
import { throwTarget, anyAlive, cycleMs } from "./targeting";
import { spawnEnemy } from "./boss";

/** Who the ringmaster's whip strikes (raid 14): the nearest zombie on his LEFT — the healer
 *  side — within reach, and only with nothing there the nearest on his right, the front
 *  line. Null when nobody is in reach either way. */
export function whipTarget(sim: BattleSim, e: SimUnit): SimUnit | null {
  const reach = sim.bigTop?.whipReach ?? 0;
  let left: SimUnit | null = null;
  let right: SimUnit | null = null;
  for (const p of sim.players) {
    if (!p.alive || p.taken || (p.state !== "advance" && p.state !== "fight")) continue;
    const d = Math.abs(p.x - e.x);
    if (d > reach) continue;
    if (p.x < e.x - 0.5) {
      if (!left || p.x > left.x) left = p;
    } else if (!right || p.x < right.x) {
      right = p;
    }
  }
  return left ?? right;
}

/** The Garden the whip's crack holds (raid 14): the nearest one on the ringmaster's LEFT,
 *  within reach, that is not already stunned. Null when there is none. */
export function whipGarden(sim: BattleSim, e: SimUnit): SimUnit | null {
  const reach = sim.bigTop?.whipReach ?? 0;
  let best: SimUnit | null = null;
  for (const p of sim.players) {
    if (!p.alive || !p.isGarden || p.taken || p.stunMs > 0) continue;
    if (p.state !== "advance" && p.state !== "fight") continue;
    if (p.x >= e.x - 0.5 || e.x - p.x > reach) continue;
    if (!best || p.x > best.x) best = p;
  }
  return best;
}

/** The zombies on the lane the big top can reach: deployed, not carried, not converted. */
export function onLane(sim: BattleSim): SimUnit[] {
  return sim.players.filter((p) =>
    p.alive && !p.taken && (p.state === "advance" || p.state === "fight"));
}

/** The bozo stack standing in the middle, or null. */
export function bozoStack(sim: BattleSim): SimUnit | null {
  return sim.enemies.find((e) => e.isBozoStack && e.alive) ?? null;
}

/** Run the big top's clocks (raid 14): the trapeze, the bozos and their hammers, and the
 *  pixel fire. The whip lives in the enemy loop and the ringmaster's drop in promote. */
export function stepBigTop(sim: BattleSim, dtMs: number) {
  const cfg = sim.bigTop;
  if (!cfg || !anyAlive(sim, sim.players)) return;

  // THE TRAPEZE (t3+). One artist at a time; she comes for the rearmost zombie on the
  // lane, swings with it, and drops it where the swing is when tapped — or back at the
  // staging slot when she gives up.
  if (cfg.trapeze) {
    const active = sim.grabbers.some((g) => g.drop && g.state !== "gone");
    if (!active) {
      sim.trapezeTimerMs += dtMs;
      const lane = onLane(sim);
      if (sim.trapezeTimerMs >= cfg.trapezeEveryMs && lane.length > 1) {
        sim.trapezeTimerMs = 0;
        spawnTrapeze(sim, lane.sort((a, b) => a.x - b.x)[0], cfg);
      }
    }
    stepTrapezes(sim, dtMs);
  }

  // BOZOS (t5+): once the ringmaster is down, the Video Games boss starts converting.
  const stack = bozoStack(sim);
  if (cfg.bozos && cfg.bozo && sim.boss && !sim.boss.alive) {
    sim.convertTimerMs += dtMs;
    if (sim.convertTimerMs >= cfg.convertMs) {
      sim.convertTimerMs = 0;
      if (sim.bozoIds.length < cfg.bozoCap) convertToBozo(sim, cfg);
    }
  }
  // The stack's hammers, faster the taller it is.
  if (stack) {
    const height = stackHeight(sim, stack);
    sim.hammerTimerMs += dtMs * height;
    if (sim.hammerTimerMs >= cfg.hammerMs) {
      sim.hammerTimerMs = 0;
      const target = throwTarget(sim);
      if (target) {
        sim.launchProjectile(target, cfg.hammerDamage, HAMMER_SPRITE, 28, {
          originDx: stack.x - BOSS_STRUCT_X,
          originDy: stack.y - 40 - BOSS_STRUCT_Y,
        });
      }
    }
  }

  // PIXEL FIRE (t7+): a burning zombie walks BACK — see walkBurning.
  if (cfg.fire) {
    sim.fireTimerMs += dtMs;
    if (sim.fireTimerMs >= cfg.fireEveryMs) {
      sim.fireTimerMs = 0;
      const lane = onLane(sim).filter((p) => p.burnMs <= 0);
      if (lane.length) {
        const victim = lane[Math.floor(hash(sim.elapsed * 0.013 + 29) * lane.length) % lane.length];
        victim.windupKey = null;
        victim.windupMs = 0;
        victim.burnMs = PIXEL_FIRE_BURN_MS;
        victim.burnWalk = true;
        victim.burnAnchorX = victim.x;
        victim.burnDir = -1;
        victim.struckThisTick = true;
      }
    }
  }
}

/** A burning zombie on the big top walks BACK toward the staging slot until the fire goes
 *  out. Whatever blocker it walks back past is ahead of it again, so if it gets far enough
 *  it turns and fights the ringmaster or the bozo stack — the fire is a penalty that
 *  doubles as the way into the middle. */
export function walkBurning(sim: BattleSim, p: SimUnit, dtMs: number) {
  p.inLine = false;
  p.walkingThisTick = true;
  p.x = Math.max(CHARGE_X, p.x - (FIRE_WALK_SPEED * dtMs) / 1000);
  p.y = p.slotY;
  if (p.passedBlockers.length) {
    p.passedBlockers = p.passedBlockers.filter((id) => {
      const b = sim.enemies.find((e) => e.id === id);
      return !!b && b.alive && b.x < p.x;
    });
  }
}

/** A trapeze artist for the raid-14 drop. Swoops like the rescue hazard, then SWINGS. */
export function spawnTrapeze(sim: BattleSim, victim: SimUnit, cfg: BigTopConfig) {
  const seq = sim.grabSeq++;
  const swingStartDeg = seq % 2 === 0 ? 0 : 180;
  const targetDx = clamp((victim.x - GRABBER_PIVOT_X) / GRABBER_SWING_RADIUS_X, -1, 1);
  const contactDeg = Math.acos(targetDx) * 180 / Math.PI;
  const swingTotalMs = Math.max(1, GRABBER_FULL_ARC_MS * Math.abs(contactDeg - swingStartDeg) / 180);
  sim.grabbers.push({
    id: `trap${seq}`,
    x: GRABBER_PIVOT_X,
    y: GRABBER_PIVOT_Y,
    state: "swoop",
    hp: 1,
    maxHp: 1,
    tapDamage: 1,
    grabbedId: null,
    pauseMs: swingTotalMs,
    tapCdMs: 0,
    sprite: TRAPEZE_SPRITE,
    rot: swingStartDeg,
    swingStartDeg,
    contactDeg,
    swingTotalMs,
    targetId: victim.id,
    struckThisTick: false,
    drop: true,
    swingMs: 0,
    holdMs: cfg.trapezeHoldMs,
  });
}

/** Swoop, grab, swing — and let go at the staging slot if nobody taps in time. */
export function stepTrapezes(sim: BattleSim, dtMs: number) {
  for (const g of sim.grabbers) {
    if (!g.drop || g.state === "gone") continue;
    if (g.state === "swoop") {
      g.pauseMs = Math.max(0, g.pauseMs - dtMs);
      const t = 1 - g.pauseMs / g.swingTotalMs;
      const eased = t * t * (3 - 2 * t);
      g.rot = g.swingStartDeg + (g.contactDeg - g.swingStartDeg) * eased;
      if (g.pauseMs > 0) continue;
      const victim = g.targetId ? sim.players.find((p) => p.id === g.targetId) : null;
      if (!victim || !victim.alive || victim.taken ||
          (victim.state !== "advance" && victim.state !== "fight")) {
        g.state = "gone";
        continue;
      }
      g.grabbedId = victim.id;
      g.targetId = null;
      g.state = "carry";
      g.swingMs = 0;
      victim.state = "grabbed";
      victim.windupKey = null;
      victim.windupMs = 0;
      victim.stunMs = 0;
      victim.burnMs = 0;
      victim.burnWalk = false;
      continue;
    }
    // carry: the catch rides a pendulum across the middle of the lane.
    const z = g.grabbedId ? sim.players.find((p) => p.id === g.grabbedId) : null;
    if (!z || !z.alive) {
      g.grabbedId = null;
      g.state = "gone";
      continue;
    }
    g.swingMs = (g.swingMs ?? 0) + dtMs;
    const phase = (2 * Math.PI * g.swingMs) / TRAPEZE_SWING_PERIOD_MS;
    g.x = TRAPEZE_SWING_CENTRE_X + TRAPEZE_SWING_HALF_X * Math.sin(phase);
    g.y = CENTER_Y - GRABBER_ZOMBIE_OFFSET_Y - 70;
    g.rot = 90 + 30 * Math.cos(phase);
    z.x = g.x;
    z.y = g.y + GRABBER_ZOMBIE_OFFSET_Y;
    z.prevX = z.x;
    z.prevY = z.y;
    if (g.swingMs >= (g.holdMs ?? 0)) dropTrapeze(sim, g, CHARGE_X);
  }
  for (let i = sim.grabbers.length - 1; i >= 0; i--) {
    if (sim.grabbers[i].drop && sim.grabbers[i].state === "gone") sim.grabbers.splice(i, 1);
  }
}

/** Put the trapeze's catch down at lane `x`. Everything behind that point it is past;
 *  everything ahead — the ringmaster, the stack — it will stop and fight. */
export function dropTrapeze(sim: BattleSim, g: SimGrabber, x: number) {
  const z = g.grabbedId ? sim.players.find((p) => p.id === g.grabbedId) : null;
  g.grabbedId = null;
  g.state = "gone";
  if (!z || !z.alive) return;
  z.state = "advance";
  z.x = clamp(x, CHARGE_X, sim.frontX);
  z.y = CENTER_Y;
  z.prevX = z.x;
  z.prevY = z.y;
  z.vx = 0;
  z.vy = 0;
  z.timerMs = cycleMs(sim, z, null);
  z.formOrder = sim.releaseSeq++;
  z.frontPriority = false;
  z.inLine = false;
  z.passedBlockers = sim.enemies.filter((e) => e.alive && e.isBlocker && e.x < z.x).map((e) => e.id);
}

export function tapTrapeze(sim: BattleSim, id: string): boolean {
  if (sim.finished) return false;
  const g = sim.grabbers.find((x) => x.id === id && x.drop && x.state === "carry");
  if (!g) return false;
  g.struckThisTick = true;
  dropTrapeze(sim, g, g.x);
  return true;
}

export function activeTrapeze(sim: BattleSim): SimGrabber | null {
  return sim.grabbers.find((g) => g.drop && g.state === "carry") ?? null;
}

export function bigTopMiddle(sim: BattleSim): SimUnit | null {
  if (!sim.bigTop) return null;
  const boss = sim.boss;
  if (boss && boss.alive && boss.isBlocker) return boss;
  return bozoStack(sim);
}

export function bozoStatus(sim: BattleSim): { count: number; cap: number } | null {
  if (!sim.bigTop?.bozos) return null;
  return { count: sim.bozoIds.length, cap: sim.bigTop.bozoCap };
}

/** The Video Games boss turns a zombie into a bozo: it leaves the lane (`taken` — alive,
 *  a survivor, NOT a loss) and climbs onto the stack in the middle. */
export function convertToBozo(sim: BattleSim, cfg: BigTopConfig) {
  const lane = onLane(sim);
  if (!lane.length || !cfg.bozo) return;
  const victim = lane[Math.floor(hash(sim.elapsed * 0.017 + 41) * lane.length) % lane.length];
  victim.taken = true;
  victim.windupKey = null;
  victim.windupMs = 0;
  victim.burnMs = 0;
  victim.burnWalk = false;
  victim.struckThisTick = true;
  sim.bozoIds.push(victim.id);
  let stack = bozoStack(sim);
  if (!stack) {
    stack = spawnEnemy(sim, cfg.bozo);
    stack.isBozoStack = true;
    stack.isBlocker = true;
    stack.isSummon = true;
    stack.anchorsLine = false;
    stack.state = "hold";
    stack.x = cfg.stationX;
    stack.y = CENTER_Y;
    stack.stationX = cfg.stationX;
    stack.stationY = CENTER_Y;
    stack.prevX = stack.x;
    stack.prevY = stack.y;
    stack.stackBaseHp = cfg.bozoHp;
    stack.stackGrowMs = 0;
    stack.stackCeiling = cfg.bozoCap;
    stack.hp = 0;
    stack.maxHp = 0;
    for (const p of sim.players) {
      if (p.alive && p.x > stack.x + 0.5) p.passedBlockers.push(stack.id);
    }
  }
  const count = sim.bozoIds.length;
  stack.stackMax = count;
  stack.maxHp = count * cfg.bozoHp;
  stack.hp = Math.min(stack.maxHp, stack.hp + cfg.bozoHp);
  stack.stackSeen = stackHeight(sim, stack);
}

/** Knock bozos off until the stack is `height` tall, most recent first — each one is a
 *  zombie coming back, put down just in front of the stack (so it is past it). */
export function freeBozos(sim: BattleSim, stack: SimUnit, height: number) {
  const cfg = sim.bigTop;
  while (sim.bozoIds.length > height) {
    const id = sim.bozoIds.pop()!;
    const z = sim.players.find((p) => p.id === id);
    if (!z || !z.alive) continue;
    z.taken = false;
    z.state = "advance";
    z.x = stack.x + 30;
    z.y = CENTER_Y;
    z.prevX = z.x;
    z.prevY = z.y;
    z.timerMs = cycleMs(sim, z, null);
    z.formOrder = sim.releaseSeq++;
    z.inLine = false;
    z.passedBlockers = sim.enemies.filter((e) => e.alive && e.isBlocker && e.x < z.x).map((e) => e.id);
  }
  if (cfg && stack.alive) {
    stack.stackMax = Math.max(1, sim.bozoIds.length);
    stack.maxHp = Math.max(1, sim.bozoIds.length * cfg.bozoHp);
    stack.hp = Math.min(stack.hp, stack.maxHp);
  }
}
