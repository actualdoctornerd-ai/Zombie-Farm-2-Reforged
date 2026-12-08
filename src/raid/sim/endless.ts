// Endless Mode stage mechanics: the beam walk-in and the ninja smoke-bomb flank.
// Split out of BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import { ALIEN_LASER_DAMAGE } from "../combatStats";
import {
  CENTER_Y, ENDLESS_SMOKE_BOMBERS, ENDLESS_SMOKE_RETRY_MS, ENDLESS_SMOKE_WINDUP_MS, SUMMON_SPAWN_X,
} from "./constants";
import type { SimUnit } from "./units";
import { backlineTarget, anyAlive, cycleMs } from "./targeting";
import { holdXOf } from "./formation";
import { runSpecial, spawnEnemy } from "./boss";

/** Endless location actions share the ordinary special implementations, while their
 *  independent clocks and counters remain part of snapshots for deterministic replay. */
export function stepEndlessMechanics(sim: BattleSim, dtMs: number) {
  const mechanics = sim.endlessMechanics;
  if (!mechanics || !anyAlive(sim, sim.players)) return;
  stepSmokeWindups(sim, dtMs);
  for (const [key, cooldown] of Object.entries(mechanics.cooldownsMs)) {
    const remaining = (sim.endlessMechanicTimers[key] ?? cooldown) - dtMs;
    if (remaining > 0) {
      sim.endlessMechanicTimers[key] = remaining;
      continue;
    }
    sim.endlessMechanicTimers[key] = Math.max(1_000, cooldown);
    sim.endlessMechanicCount++;
    sim.actionCount++;
    if (key === "smoke-bomb-teleport") {
      // No ninja at the front yet: try again shortly, so the bomb goes off once one is.
      if (!endlessNinjaWindup(sim)) sim.endlessMechanicTimers[key] = ENDLESS_SMOKE_RETRY_MS;
    } else if (key === "laser") {
      runSpecial(sim, { name: "alienLaser", weight: 1, castMs: 0, damage: ALIEN_LASER_DAMAGE, cooldownMs: 0 });
    } else if (key === "summons") {
      const template = mechanics.reinforcementTemplate;
      if (template && sim.enemies.filter((e) => e.alive && !e.isBoss).length < 10) spawnEnemy(sim, template);
    } else if (key === "pixel-fire") {
      runSpecial(sim, { name: "pixelFire", weight: 1, castMs: 0, damage: 0, cooldownMs: 0 });
    } else if (key === "turn-zombie") {
      runSpecial(sim, { name: "turnZombie", weight: 1, castMs: 0, damage: 0, cooldownMs: 0 });
    } else if (key === "carrot-wall") {
      runSpecial(sim, { name: "wall", weight: 1, castMs: 0, damage: 0, cooldownMs: 0 });
    } else if (key === "beam-walk-in") {
      endlessBeamWalkIn(sim);
    }
  }
}

/** Alien Landing's saucer beams its next walk-in boss down mid-field, the way an alien
 *  invasion's abductee arrives: inside a light pillar (RaidScene draws it for a summon),
 *  standing its ground as a roadblock. Unlike an abductee it must be beaten to clear the
 *  floor, which every enemy must (playerWon). The count sent rides the snapshotted timers. */
export function endlessBeamWalkIn(sim: BattleSim) {
  const sent = sim.endlessMechanicTimers["beam-walk-in:sent"] ?? 0;
  const template = sim.endlessMechanics?.walkInTemplates?.[sent];
  if (!template) return;
  sim.endlessMechanicTimers["beam-walk-in:sent"] = sent + 1;
  const boss = spawnEnemy(sim, template);
  boss.isSummon = true;
  boss.isBlocker = true;
  boss.state = "hold";
  boss.x = SUMMON_SPAWN_X;
  boss.y = CENTER_Y;
  boss.prevX = boss.x;
  boss.prevY = boss.y;
  for (const p of sim.players) {
    if (p.alive && p.x > boss.x + 0.5) p.passedBlockers.push(boss.id);
  }
}

/** A ninja able to throw the smoke bomb: fighting at the front, not already flanking. */
export function smokeBomberReady(_sim: BattleSim, e: SimUnit): boolean {
  return e.alive && !e.isBoss && !e.isSummon && !e.isWall && !e.isFlanker && !e.isTurned &&
    (e.state === "hold" || e.state === "fight") && ENDLESS_SMOKE_BOMBERS.has(e.sourceKey);
}

/** The bomb's wind-up (owner, 2026-11-11: "a larger wind up"): the ninja at the front gathers
 *  smoke for ENDLESS_SMOKE_WINDUP_MS, still fighting, then vanishes. False when no ninja is at
 *  the front or no Garden is out (the bomb is for the healers, owner 2026-11-10). */
export function endlessNinjaWindup(sim: BattleSim): boolean {
  if (sim.enemies.some((e) => e.alive && e.smokeWindupMs > 0)) return true;
  const unit = sim.enemies.find((e) => smokeBomberReady(sim, e));
  if (!unit || !backlineTarget(sim)?.isGarden) return false;
  unit.smokeWindupMs = ENDLESS_SMOKE_WINDUP_MS;
  return true;
}

/** Count wind-ups down. A ninja that falls, or leaves the front, loses its bomb. */
export function stepSmokeWindups(sim: BattleSim, dtMs: number) {
  for (const e of sim.enemies) {
    if (e.isFlanker && e.alive) e.flankMs += dtMs;
    if (e.smokeWindupMs <= 0) continue;
    if (!smokeBomberReady(sim, e)) { e.smokeWindupMs = 0; continue; }
    e.smokeWindupMs = Math.max(0, e.smokeWindupMs - dtMs);
    if (e.smokeWindupMs === 0) endlessNinjaFlank(sim, e);
  }
}

/** The flanking ninja smokes back to its place at the front after killing a Garden. */
export function endlessNinjaReturn(sim: BattleSim, unit: SimUnit) {
  unit.isFlanker = false;
  unit.flankMs = 0;
  unit.state = "hold";
  unit.x = holdXOf(sim, unit);
  unit.y = CENTER_Y;
  unit.prevX = unit.x;
  unit.prevY = unit.y;
  unit.vx = 0;
  unit.vy = 0;
  unit.timerMs = cycleMs(sim, unit, null);
  sim.smokeSeq++;
}

/** A Ninja smoke bomb (owner, 2026-11-10): the ninja fighting at the front vanishes in smoke
 *  and reappears in the formation's Garden line. Its slot at the front stays empty while it
 *  lives (it still counts as the one enemy out), so the zombies that turn back to deal with
 *  it are not hit from the front meanwhile. False when the Gardens left the field during the
 *  wind-up (the bomb fizzles). */
export function endlessNinjaFlank(sim: BattleSim, unit: SimUnit): boolean {
  const target = backlineTarget(sim);
  if (!target?.isGarden) return false;
  unit.isFlanker = true;
  unit.flankMs = 0;
  unit.state = "fight";
  unit.x = Math.max(35, target?.x ?? 130);
  unit.y = target?.y ?? CENTER_Y;
  unit.prevX = unit.x;
  unit.prevY = unit.y;
  unit.vx = 0;
  unit.vy = 0;
  sim.smokeSeq++;
  return true;
}
