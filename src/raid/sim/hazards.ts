// Stage hazards and rescues: trapeze grabbers, Beach crabs, the Mega-Robot, turned
// zombies, fires, walls and boss projectiles. Split out of BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import { PIXEL_ZOMBIE_TAPS } from "../videoGameStage";
import { hazardTapProfile } from "../hazardTaps";
import {
  CENTER_Y, CHARGE_X, CRAB_CARRY_SPEED, CRAB_EXIT_X, CRAB_HIT_R, CRAB_WALK_SPEED,
  CRAB_WANDER_MAX_X, CRAB_WANDER_MIN_X, CRAB_WANDER_MS, FIELD_W, GRABBER_CARRY_PAUSE_MS,
  GRABBER_CONTACT_DEG, GRABBER_ESCAPE_ZOMBIE_Y, GRABBER_FULL_ARC_MS, GRABBER_PIVOT_X,
  GRABBER_PIVOT_Y, GRABBER_RISE_SPEED, GRABBER_SPAWN_MS, GRABBER_SWING_RADIUS_X,
  GRABBER_ZOMBIE_OFFSET_Y, GROUND_Y, MEGA_ARM_AT_MS, MEGA_CHARGE_MS, MEGA_DISABLED_MS,
  MEGA_ENRAGE_CHARGE_MS, MEGA_FLIGHT_MS, MEGA_KILL_SHOT, MEGA_RECOVER_MS, MEGA_RISE_AT_MS,
  MEGA_SIM_PER_PT_X, MEGA_SIM_PER_PT_Y, MEGA_SPLASH, MEGA_SPLASH_RADIUS_PT, MEGA_WANDER_LEFT_MS,
  PROJ_HIT_FACTOR, WALL_TAP_DAMAGE, ZOMBIE_HIT_R, clamp, hash,
} from "./constants";
import type { SimCrab, SimGrabber, SimMegaBot, SimUnit } from "./units";
import { anyAlive, cycleMs } from "./targeting";
import { dealDamage } from "./combat";
import { deployed } from "./boss";

/** Advance the Trapeze Artist grab hazard. Spawns one at a time on a cadence; successive
 *  appearances alternate right-to-left and left-to-right, seize a selected zombie on
 *  contact, hold ~1s, then rise to carry it off. Tapping (tapGrabber) whittles its HP — killed → the
 *  zombie DROPS back into the fight; escaped off the top → the carried zombie DIES. */
export function stepGrabbers(sim: BattleSim, dtMs: number) {
  if (!sim.grabberCfg) return;
  // Spawn one at a time on a cadence, only while there's a deployed zombie to threaten.
  const active = sim.grabbers.some((g) => g.state !== "gone");
  if (!active && anyAlive(sim, sim.players)) {
    sim.grabberTimer -= dtMs;
    if (sim.grabberTimer <= 0 && deployed(sim).length > 0) {
      const victim = deployed(sim).sort((a, b) => a.x - b.x)[0];
      spawnGrabber(sim, victim);
      sim.grabberTimer = GRABBER_SPAWN_MS;
    }
  }
  for (const g of sim.grabbers) {
    if (g.state === "gone") continue;
    if (g.tapCdMs > 0) g.tapCdMs -= dtMs;
    if (g.state === "swoop") {
      g.pauseMs = Math.max(0, g.pauseMs - dtMs);
      const t = 1 - g.pauseMs / g.swingTotalMs;
      const eased = t * t * (3 - 2 * t);
      g.rot = g.swingStartDeg + (g.contactDeg - g.swingStartDeg) * eased;
      if (g.pauseMs <= 0) {
        const victim = g.targetId
          ? sim.players.find((p) => p.id === g.targetId)
          : null;
        if (!victim || !victim.alive ||
            (victim.state !== "advance" && victim.state !== "fight")) {
          g.state = "gone";
          continue;
        }
        // Re-anchor directly above the victim and turn vertical. Because contactDeg
        // put the artist itself at the victim first, only the rope pivot jumps.
        g.x = victim.x;
        g.y = victim.y - GRABBER_ZOMBIE_OFFSET_Y;
        g.rot = GRABBER_CONTACT_DEG;
        g.grabbedId = victim.id;
        g.targetId = null;
        g.state = "carry";
        g.pauseMs = GRABBER_CARRY_PAUSE_MS;
        victim.state = "grabbed";
        victim.windupKey = null;
        victim.windupMs = 0;
        victim.stunMs = 0;
      }
    } else if (g.state === "carry") {
      const z = g.grabbedId ? sim.players.find((p) => p.id === g.grabbedId) : null;
      if (!z || !z.alive) {
        g.grabbedId = null;
        g.state = "gone";
        continue;
      }
      if (g.pauseMs > 0) {
        g.pauseMs -= dtMs;
      } else {
        g.y -= (GRABBER_RISE_SPEED * dtMs) / 1000;
        g.rot = 90;
      }
      z.x = g.x; // the seized zombie rides below the overhead trapeze
      z.y = g.y + GRABBER_ZOMBIE_OFFSET_Y;
      z.prevX = z.x;
      z.prevY = z.y;
      if (z.y <= GRABBER_ESCAPE_ZOMBIE_Y) {
        z.hp = 0; // carried off — the zombie is lost
        z.alive = false;
        z.state = "dead";
        g.grabbedId = null;
        g.state = "gone";
      }
    }
  }
  // Drop inert grabbers so the array (and snapshots) stay small.
  for (let i = sim.grabbers.length - 1; i >= 0; i--) {
    if (sim.grabbers[i].state === "gone") sim.grabbers.splice(i, 1);
  }
}

/** Advance the Beach crab hazard. Ground truth (`BeachStageActorCrab update:`): spawns on
 *  the obstacle timer up to `limit` alive at once, wanders, grabs the first deployed
 *  zombie it touches (that zombie goes inert + invincible), holds `holdMs`, then hauls it
 *  off the LEFT edge — at which point the zombie leaves the fight (`taken`, source state
 *  38: NOT death, it comes home afterwards). Tapping it to death (`tapCrab`) frees the
 *  zombie and returns the spawn slot. */
export function stepCrabs(sim: BattleSim, dtMs: number) {
  if (!sim.crabCfg) return;
  const live = sim.crabs.filter((c) => c.state !== "gone").length;
  if (live < sim.crabCfg.limit && anyAlive(sim, sim.players)) {
    sim.crabTimer -= dtMs;
    if (sim.crabTimer <= 0) {
      spawnCrab(sim);
      sim.crabTimer = sim.crabCfg.spawnMs;
    }
  }
  for (const c of sim.crabs) {
    if (c.state === "gone") continue;
    if (c.tapCdMs > 0) c.tapCdMs -= dtMs;
    if (c.state === "wander") {
      c.wanderMs -= dtMs;
      if (c.wanderMs <= 0) {
        // Re-pick a heading deterministically from the crab's own id + the sim clock,
        // so a replay of the same tick stream reproduces the same patrol.
        c.dir = ((sim.crabSeq + Math.floor(sim.elapsed / CRAB_WANDER_MS)) % 2 === 0 ? -1 : 1);
        c.wanderMs = CRAB_WANDER_MS;
      }
      c.x += (CRAB_WALK_SPEED * c.dir * dtMs) / 1000;
      if (c.x < CRAB_WANDER_MIN_X) { c.x = CRAB_WANDER_MIN_X; c.dir = 1; }
      if (c.x > CRAB_WANDER_MAX_X) { c.x = CRAB_WANDER_MAX_X; c.dir = -1; }
      const victim = deployed(sim).find(
        (p) => !p.taken && Math.hypot(p.x - c.x, p.y - c.y) <= CRAB_HIT_R
      );
      if (victim) {
        c.grabbedId = victim.id;
        c.state = "hold";
        c.holdMs = sim.crabCfg.holdMs;
        victim.state = "grabbed";
        victim.windupKey = null;
        victim.windupMs = 0;
        victim.stunMs = 0;
      }
    } else if (c.state === "hold" || c.state === "carry") {
      const z = c.grabbedId ? sim.players.find((p) => p.id === c.grabbedId) : null;
      if (!z || !z.alive) {
        c.grabbedId = null;
        c.state = "gone";
        continue;
      }
      if (c.state === "hold") {
        c.holdMs -= dtMs;
        if (c.holdMs <= 0) c.state = "carry";
      } else {
        c.x -= (CRAB_CARRY_SPEED * dtMs) / 1000; // haul it off the left edge
      }
      z.x = c.x; // the seized zombie rides along with the crab
      z.y = c.y;
      z.prevX = z.x;
      z.prevY = z.y;
      if (c.x <= CRAB_EXIT_X) {
        z.taken = true; // out of THIS fight; still alive, still a survivor
        c.grabbedId = null;
        c.state = "gone";
      }
    }
  }
  for (let i = sim.crabs.length - 1; i >= 0; i--) {
    if (sim.crabs[i].state === "gone") sim.crabs.splice(i, 1);
  }
}

export function spawnCrab(sim: BattleSim) {
  const cfg = sim.crabCfg!;
  sim.crabs.push({
    id: `crab${sim.crabSeq++}`,
    x: CRAB_WANDER_MAX_X,
    y: CENTER_Y,
    state: "wander",
    dir: -1,
    wanderMs: CRAB_WANDER_MS,
    hp: cfg.hp,
    maxHp: cfg.hp,
    tapDamage: cfg.tapDamage,
    grabbedId: null,
    holdMs: 0,
    tapCdMs: 0,
    sprite: cfg.sprite,
    struckThisTick: false,
  });
}

export function tapCrab(sim: BattleSim, id: string, mouse = false): boolean {
  const c = sim.crabs.find((x) => x.id === id && x.state !== "gone");
  if (!c || c.tapCdMs > 0) return false;
  const tap = hazardTapProfile(mouse);
  c.tapCdMs = tap.cooldownMs;
  c.hp -= c.tapDamage * tap.damageScale;
  c.struckThisTick = true;
  if (c.hp <= 0) {
    c.hp = 0;
    const z = c.grabbedId ? sim.players.find((p) => p.id === c.grabbedId) : null;
    if (z && z.alive) {
      z.state = "advance"; // released: back on the lane, re-advances from the rear
      z.y = CENTER_Y;
      z.timerMs = cycleMs(sim, z, null);
      z.stunMs = 0;
      z.formOrder = sim.releaseSeq++;
      z.frontPriority = false;
      z.inLine = false;
    }
    c.grabbedId = null;
    c.state = "gone";
  }
  return true;
}

export function activeCrabs(sim: BattleSim): SimCrab[] {
  return sim.crabs.filter((c) => c.state !== "gone");
}

/** Advance the Mega-Robot (`RobotStageActorGiantBot update:`). It keys off the boss's
 *  enrage countdown exactly as the source does: time elapsed on the round clock
 *  decides when it climbs and first arms, time LEFT decides whether it stands or
 *  wanders, and enrage halves the fuse. Each armed cycle is an 8 s fuse the player can
 *  cut short by tapping the eyes out (→ 5 s rest), else a launch at one deployed zombie,
 *  a 1 s flight, the blast, and 1 s dark before it re-arms — one shot every 10 s. */
export function stepMegaBot(sim: BattleSim, dtMs: number) {
  const m = sim.megaBot;
  if (!m || m.phase === "gone") return;
  if (m.tapCdMs > 0) m.tapCdMs = Math.max(0, m.tapCdMs - dtMs);
  const roundGone = sim.roundTotalMs - sim.roundLeft;
  m.restless = sim._enraged ? 2 : sim.roundLeft <= MEGA_WANDER_LEFT_MS ? 1 : 0;

  switch (m.phase) {
    case "hidden":
      // No boss → the countdown never runs → it never rises (source default T = 180).
      // Enrage is checked first in the source (state 0 → 7), so it also wakes it.
      if (roundGone >= MEGA_RISE_AT_MS || sim._enraged) m.phase = "rising";
      return;
    case "rising":
      if (roundGone >= MEGA_ARM_AT_MS || sim._enraged) armMegaBot(sim, m);
      return;
    case "dark":
      // State 6: re-arms the moment someone is on the field to shoot at.
      if (deployed(sim).length) armMegaBot(sim, m);
      return;
    case "charge":
      m.phaseMs -= dtMs;
      if (m.phaseMs > 0) return;
      launchMegaBot(sim, m);
      return;
    case "fire":
      m.phaseMs -= dtMs;
      if (m.phaseMs > 0) return;
      detonateMegaBot(sim, m);
      m.phase = "recover";
      m.phaseMs = MEGA_RECOVER_MS;
      return;
    case "recover":
    case "disabled":
      m.phaseMs -= dtMs;
      if (m.phaseMs <= 0) armMegaBot(sim, m);
      return;
  }
}

/** States 1/2/7: fresh eye hitbox at full HP and a new fuse — or dark if nobody's out. */
export function armMegaBot(sim: BattleSim, m: SimMegaBot) {
  if (!deployed(sim).length) {
    m.phase = "dark";
    return;
  }
  m.phase = "charge";
  m.chargeMs = sim._enraged ? MEGA_ENRAGE_CHARGE_MS : MEGA_CHARGE_MS;
  m.phaseMs = m.chargeMs;
  m.eyeHp = m.eyeMaxHp;
  m.tapCdMs = 0;
}

/** State 3: pick one deployed zombie and send both fireballs to where it stands NOW
 *  (they don't home). The source rolls `arc4random()%100/100 × count`; this is the same
 *  uniform pick off the sim's deterministic hash. */
export function launchMegaBot(sim: BattleSim, m: SimMegaBot) {
  const targets = deployed(sim);
  if (!targets.length) {
    m.phase = "dark";
    return;
  }
  const pick = Math.min(targets.length - 1, Math.floor(hash(m.shots * 7.13 + 3.7) * targets.length));
  const t = targets[pick];
  m.shots++;
  m.targetX = t.x;
  m.targetY = t.y;
  m.shotSeq++;
  m.phase = "fire";
  m.phaseMs = MEGA_FLIGHT_MS;
}

/** `explodeAttack:` — splash every deployed zombie within 40 points for 800/(1 + d/10),
 *  then a 100000 kill shot on the one nearest the blast.
 *
 *  Divergence, deliberate: the source's nearest-zombie search never updates its running
 *  minimum, so its victim is effectively arbitrary and can even stand outside the blast.
 *  The intent is plainly "the zombie at ground zero", so that is what this kills — and
 *  only inside the radius, so a zombie that has walked clear of the flight survives. */
export function detonateMegaBot(sim: BattleSim, m: SimMegaBot) {
  m.blastSeq++;
  let nearest: SimUnit | null = null;
  let nearestPt = Infinity;
  for (const z of deployed(sim)) {
    const dPt = Math.hypot(
      (z.x - m.targetX) / MEGA_SIM_PER_PT_X,
      (z.y - m.targetY) / MEGA_SIM_PER_PT_Y
    );
    if (dPt > MEGA_SPLASH_RADIUS_PT) continue;
    if (dPt < nearestPt) { nearestPt = dPt; nearest = z; }
    dealDamage(sim, z, MEGA_SPLASH / (1 + dPt / 10), false);
  }
  if (nearest && nearest.alive) dealDamage(sim, nearest, MEGA_KILL_SHOT, false);
}

export function tapMegaBotEyes(sim: BattleSim, mouse = false): boolean {
  const m = sim.megaBot;
  if (!m || m.phase !== "charge") return false;
  m.eyeHp = Math.max(0, m.eyeHp - m.tapDamage * hazardTapProfile(mouse).damageScale);
  m.eyeHits++;
  if (m.eyeHp <= 0) {
    m.phase = "disabled";
    m.phaseMs = MEGA_DISABLED_MS;
  }
  return true;
}

export function megaBotCharging(sim: BattleSim): SimMegaBot | null {
  return sim.megaBot?.phase === "charge" ? sim.megaBot : null;
}

export function spawnGrabber(sim: BattleSim, victim: SimUnit) {
  const cfg = sim.grabberCfg!;
  const seq = sim.grabSeq++;
  const swingStartDeg = seq % 2 === 0 ? 0 : 180;
  const targetDx = clamp(
    (victim.x - GRABBER_PIVOT_X) / GRABBER_SWING_RADIUS_X,
    -1,
    1
  );
  const contactDeg = Math.acos(targetDx) * 180 / Math.PI;
  const swingTotalMs = Math.max(
    1,
    GRABBER_FULL_ARC_MS * Math.abs(contactDeg - swingStartDeg) / 180
  );
  sim.grabbers.push({
    id: `grab${seq}`,
    x: GRABBER_PIVOT_X,
    y: GRABBER_PIVOT_Y,
    state: "swoop",
    hp: cfg.hp,
    maxHp: cfg.hp,
    tapDamage: cfg.tapDamage,
    grabbedId: null,
    pauseMs: swingTotalMs,
    tapCdMs: 0,
    sprite: cfg.sprite,
    rot: swingStartDeg,
    swingStartDeg,
    contactDeg,
    swingTotalMs,
    targetId: victim.id,
    struckThisTick: false,
  });
}

export function tapGrabber(sim: BattleSim, id: string, mouse = false): boolean {
  // The raid-14 trapeze is not a rescue: its tap is `tapTrapeze`.
  const g = sim.grabbers.find((x) => x.id === id && x.state !== "gone" && !x.drop);
  if (!g || g.tapCdMs > 0) return false;
  const tap = hazardTapProfile(mouse);
  g.tapCdMs = tap.cooldownMs;
  g.hp -= g.tapDamage * tap.damageScale;
  g.struckThisTick = true;
  if (g.hp <= 0) {
    g.hp = 0;
    const z = g.grabbedId ? sim.players.find((p) => p.id === g.grabbedId) : null;
    if (z && z.alive) {
      // Dropped: it just falls back to the lane and resumes advancing/fighting.
      z.state = "advance";
      z.y = CENTER_Y;
      z.timerMs = cycleMs(sim, z, null);
      z.stunMs = 0;
      z.formOrder = sim.releaseSeq++; // re-enters at the back of the formation
      z.frontPriority = false;
      z.inLine = false;
    }
    g.grabbedId = null;
    g.state = "gone";
  }
  return true;
}

export function activeGrabber(sim: BattleSim): SimGrabber | null {
  return sim.grabbers.find((g) => g.state === "carry" && !g.drop) ?? null;
}

export function tapTurned(sim: BattleSim, id: string): boolean {
  const z = sim.enemies.find((e) => e.id === id && e.isTurned && e.alive);
  if (!z) return false;
  dealDamage(sim, z, Math.max(1, z.maxHp / PIXEL_ZOMBIE_TAPS), true);
  z.struckThisTick = true; // the release itself is dealDamage's job, not this one's
  return true;
}

/** Hand a broken-open pixel zombie's captive back. It re-enters at the BACK of the
 *  formation and re-advances, exactly as a dropped trapeze / crab passenger does. */
export function releaseTurned(sim: BattleSim, turned: SimUnit): void {
  const z = turned.turnedFromId
    ? sim.players.find((p) => p.id === turned.turnedFromId)
    : null;
  turned.turnedFromId = null;
  if (!z || !z.alive || !z.taken) return;
  z.taken = false;
  z.state = "advance";
  z.x = CHARGE_X;
  z.y = CENTER_Y;
  z.prevX = z.x;
  z.prevY = z.y;
  z.vx = 0;
  z.vy = 0;
  z.stunMs = 0;
  z.burnMs = 0;
  z.timerMs = cycleMs(sim, z, null);
  z.formOrder = sim.releaseSeq++;
  z.frontPriority = false;
  z.inLine = false;
}

export function tapFire(sim: BattleSim, id: string): boolean {
  const z = sim.players.find((p) => p.id === id && p.alive && !p.taken && p.burnMs > 0);
  if (!z) return false;
  z.burnMs = 0;
  z.timerMs = cycleMs(sim, z, null); // back to a full swing, not a half-charged one
  return true;
}

export function burningPlayers(sim: BattleSim): SimUnit[] {
  return sim.players.filter((p) => p.alive && !p.taken && p.burnMs > 0);
}

export function turnedEnemies(sim: BattleSim): SimUnit[] {
  return sim.enemies.filter((e) => e.isTurned && e.alive);
}

export function tapWall(sim: BattleSim, id: string): boolean {
  const w = sim.enemies.find((e) => e.id === id && e.isWall && e.alive);
  if (!w) return false;
  dealDamage(sim, w, WALL_TAP_DAMAGE, true);
  w.struckThisTick = true;
  return true;
}

/** Integrate each throw under gravity; lazy circle collision vs zombies; a throw
 *  that reaches the ground has missed. Fast/small zombies can be missed. */
export function stepProjectiles(sim: BattleSim, dtMs: number) {
  const dt = dtMs / 1000;
  for (const pr of sim.projectiles) {
    if (pr.done) continue;
    pr.vy += pr.gravity * dt; // gravity 0 for straight bolts (alien laser)
    pr.x += pr.vx * dt;
    pr.y += pr.vy * dt;
    pr.rot += pr.rotSpeed * dt;
    const hitR = ZOMBIE_HIT_R + pr.spriteSize * PROJ_HIT_FACTOR;
    for (const p of sim.players) {
      // A thrown item can only strike zombies that have moved out to fight —
      // ones still waiting in the group or charging up are safe.
      if (!p.alive || (p.state !== "advance" && p.state !== "fight")) continue;
      const dx = p.x - pr.x;
      const dy = p.y - pr.y;
      if (dx * dx + dy * dy <= hitR * hitR) {
        // Carried grabs are the Trapeze Artist (stepGrabbers) and the Beach crab
        // (stepCrabs), not projectiles — a projectile only ever deals damage.
        sim.dealEnemyDamage(p, pr.damage);
        p.struckThisTick = true;
        // The ninja's throws stun on hit from t7 (raid 13). The only projectiles in that
        // fight are his, so the rule needs no owner check.
        const throwStun = sim.duel?.throwStunMs ?? 0;
        if (throwStun > 0 && p.alive) p.stunMs = Math.max(p.stunMs, throwStun);
        sim.projectileImpactsThisTick++;
        sim.lastProjectileImpactSprite = pr.sprite;
        pr.done = true;
        break;
      }
    }
    if (pr.done) continue;
    // A ballistic throw fizzles (misses) once it reaches the ground.
    if (pr.y >= GROUND_Y) pr.done = true;
    // A GRAVITY-FREE bolt (the alien laser) never comes down, so the ground test can
    // never retire one that missed. Fizzle it at the lane edges instead.
    else if (pr.gravity === 0 && (pr.x < -80 || pr.x > FIELD_W + 80)) pr.done = true;
  }
  // Compact in place (keep the readonly array reference stable).
  let w = 0;
  for (let r = 0; r < sim.projectiles.length; r++) {
    if (!sim.projectiles[r].done) sim.projectiles[w++] = sim.projectiles[r];
  }
  sim.projectiles.length = w;
}
