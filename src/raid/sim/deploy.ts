// Deploying the army: the focus bar and its distractions, Medusa, launches, loaned
// zombies, and promoting the next zombie to the lane. Split out of BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import { isLineRole } from "../pvp";
import {
  BRAIN_AUTO_MS, BUTTERFLY_AUTO_MS, CENTER_Y, CHARGE_STEPS, CHARGE_TAP_FLOOR, CHARGE_X,
  LAUNCH_SPEED, LOANED_AFTER_DEPLOYS, MEDUSA_FREEZE_LOCK_MS, MEDUSA_FREEZE_MS, MEDUSA_GAZE_MS, SLEIGH_FOCUS_MULT,
  clamp, hash, stringSeed,
} from "./constants";
import type { SimUnit } from "./units";
import { captainOut, smokeBomb } from "./dualMechanics";
import { cycleMs } from "./targeting";
import { stunEnemy } from "./combat";
import { refreshFrontLine } from "./formation";

/** How long `p`'s focus bar takes to fill. Zanta with a sleigh harnessed takes twice as
 *  long (owner, 2026-12-11): the sleigh puts five zombies out at once, and that head start
 *  is paid for in the wait before it. */
function focusMs(sim: BattleSim, p: SimUnit): number {
  return sim.focusChargeMs * (sleighTeam(sim, p).length ? SLEIGH_FOCUS_MULT : 1);
}

/** Advance the charging zombie's focus bar, running the bubble minigame unless
 *  Concentration is active. See CHARGE_STEPS: the fill clamps to the next
 *  threshold so a big frame can't skip a distraction. */
export function stepCharge(sim: BattleSim, p: SimUnit, dtMs: number) {
  if (sim.concentration) {
    p.charge = Math.min(1, p.charge + dtMs / focusMs(sim, p));
    if (p.charge >= 1) releaseCharger(sim, p);
    return;
  }
  if (sim.noDistractions) {
    if (p.awaitRelease) {
      p.bubbleMs -= dtMs;
      if (p.bubbleMs <= 0) releaseCharger(sim, p);
      return;
    }
    p.charge = Math.min(1, p.charge + dtMs / focusMs(sim, p));
    if (p.charge >= 1) { p.awaitRelease = true; p.bubbleMs = BRAIN_AUTO_MS; }
    return;
  }
  if (p.distracted) {
    p.bubbleMs -= dtMs;
    if (p.bubbleMs <= 0) p.distracted = false; // auto-refocus
    return;
  }
  if (p.awaitRelease) {
    p.bubbleMs -= dtMs;
    if (p.bubbleMs <= 0) releaseCharger(sim, p); // auto-advance
    return;
  }
  const next = CHARGE_STEPS[p.distractStep] ?? 1;
  p.charge = Math.min(next, p.charge + dtMs / focusMs(sim, p));
  if (p.charge >= next) {
    p.distractStep++;
    if (next >= 1) {
      // Full bar: gate the release (brain bubble). This is a release prompt, not
      // a focus roll, so it always shows (Concentration path above skips it).
      p.awaitRelease = true;
      p.bubbleMs = BRAIN_AUTO_MS;
    } else if (rollDistract(sim, p)) {
      // Passing a 0.25 segment: distract only if the focus roll fails. Miss the
      // roll and the meter keeps filling toward the next segment uninterrupted.
      p.distracted = true;
      p.bubbleMs = BUTTERFLY_AUTO_MS;
    }
  }
}

/** Deterministic per-segment distraction roll. GROUND TRUTH (`-[FightFocusBar
 *  update:]`): at each 0.25 charge segment a zombie is distracted iff
 *  `rand01 > focus/100` — so focus 100 (premium) is NEVER distracted, and a
 *  focus-40 starter is distracted ~60% of the time per segment. Uses the
 *  replayable `hash` (keyed by the unit's seed + which segment) instead of an RNG
 *  so the sim stays deterministic/replayable. */
export function rollDistract(_sim: BattleSim, p: SimUnit): boolean {
  const r = hash(p.distractSeed * 16.7 + p.distractStep * 3.1);
  return r > clamp(p.focus, 0, 100) / 100;
}

/** MEDUSA (owner, 2026-11-05). On deploy Petrify freezes a boss up on its perch, stalling
 *  whatever it was doing, and Stone Gaze gets one look at the first enemy she can see. Each
 *  is a card ability, so each opens with its Life Force slot like every other. */
export function medusaDeployed(sim: BattleSim, p: SimUnit) {
  p.gazeReady = p.abilities.includes("stoneGaze");
  const boss = sim.boss;
  if (p.abilities.includes("petrify") && boss && boss.alive && boss.state === "structure" && sim.bossFreezeLockMs <= 0) {
    sim.bossFreezeMs = MEDUSA_FREEZE_MS;
    sim.bossFreezeLockMs = MEDUSA_FREEZE_LOCK_MS;
    boss.stoneMs = MEDUSA_FREEZE_MS;
  }
}

/** Spend each ready Medusa's look on the nearest enemy actually on the field. A perched boss
 *  is the freeze's business and a foe that shrugs the stun off stays its colour. */
export function stepMedusa(sim: BattleSim, dtMs: number) {
  if (sim.bossFreezeMs > 0) sim.bossFreezeMs = Math.max(0, sim.bossFreezeMs - dtMs);
  if (sim.bossFreezeLockMs > 0) sim.bossFreezeLockMs = Math.max(0, sim.bossFreezeLockMs - dtMs);
  for (const u of sim.units) if (u.stoneMs > 0) u.stoneMs = Math.max(0, u.stoneMs - dtMs);
  for (const p of sim.players) {
    if (!p.gazeReady || !p.alive) continue;
    const seen = sim.enemies
      .filter((e) => e.alive && !e.isWall && e.state !== "queued" && e.state !== "structure" && e.state !== "descending" && e.state !== "falling")
      .sort((a, b) => a.x - b.x)[0];
    if (!seen) continue;
    p.gazeReady = false;
    stunEnemy(sim, seen, MEDUSA_GAZE_MS, "medusaGaze", p);
    if (seen.stunMs > 0) seen.stoneMs = Math.max(seen.stoneMs, seen.stunMs);
  }
}

/** Dr. Groundhog's launch: the zombie is thrown clear to the back and has to walk in again.
 *  It flies there like a projectile (the blast arc), landing as the slide ends. */
export function launchToBack(sim: BattleSim, p: SimUnit) {
  if (!p.alive || p.taken || p.knockBackSpeed > 0 || p.blastAirMs > 0) return;
  if (!sim.onField(p)) return; // never launch (and so deploy) a queued zombie
  const airMs = Math.max(600, Math.round(Math.abs(p.x - Math.min(p.x, CHARGE_X)) / LAUNCH_SPEED * 1000));
  p.blastAirMs = airMs;
  p.blastAirTotalMs = airMs;
  p.blastAirHeight = p.isHeadless ? 150 : 120;
  p.blastSpin = (stringSeed(p.id) & 1) === 0 ? 1 : -1;
  p.windupKey = null;
  p.windupMs = 0;
  p.knockBackToX = Math.min(p.x, CHARGE_X);
  p.knockBackSpeed = LAUNCH_SPEED;
  p.formOrder = sim.releaseSeq++;
  p.frontPriority = false;
  p.inLine = false;
  p.state = "advance";
  p.timerMs = cycleMs(sim, p, null);
}

export function tapCharge(sim: BattleSim, unitId: string): boolean {
  const foe = sim.enemies.find((e) => e.id === unitId);
  const reduce = foe?.chargeCfg?.tapReduce ?? 0;
  if (!foe || !foe.alive || reduce <= 0 || foe.chargeMs <= 0 || foe.chargeTapScale <= CHARGE_TAP_FLOOR) return false;
  foe.chargeTapScale = Math.max(CHARGE_TAP_FLOOR, foe.chargeTapScale - reduce);
  return true;
}

/** Release a fully-charged zombie to advance to the front line. */
export function releaseCharger(sim: BattleSim, p: SimUnit) {
  // Nothing has claimed a formation slot yet: this is the army's first deploy.
  const firstDeploy = !p.loaned && sim.releaseSeq === 0;
  p.state = "advance";
  p.teleportPending = p.abilities.includes("teleport");
  if (p.abilities.includes("stoneGaze") || p.abilities.includes("petrify")) medusaDeployed(sim, p);
  p.formOrder = sim.releaseSeq++; // claim a formation slot on release
  p.distracted = false;
  p.awaitRelease = false;
  // Slay Ride: his team leaves the queue with him, in harness order, so they hold the line
  // ahead of him. Their own focus is never asked for: the sleigh is already moving.
  const team = sleighTeam(sim, p);
  if (team.length) {
    p.sleighing = true;
    p.sleighStun = true;
    p.sleighTeam = team.length;
    for (const deer of team) {
      deer.sleighLeadId = null;
      deer.sleighing = true;
      deer.sleighStun = true;
      deer.sleighTeam = team.length;
      releaseCharger(sim, deer);
    }
    p.formOrder = sim.releaseSeq++; // ...and behind every one of them in the line
  }
  if (!p.loaned && ownDeployed(sim) >= LOANED_AFTER_DEPLOYS) releaseLoaned(sim);
  if (firstDeploy && sim.openingEscort > 0) {
    // Head Start: the next in line go with it, in queue order. A Mini already riding a
    // Large is "carried", not queued, and goes with its carrier.
    const escort = sim.players
      .filter((q) => q !== p && q.alive && !q.loaned && !q.sleighLeadId && (q.state === "waiting" || q.state === "charging"))
      .slice(0, sim.openingEscort);
    for (const q of escort) if (q.state !== "advance") releaseCharger(sim, q);
  }
}

/** The reindeer harnessed to this Zanta and still waiting on him, lead reindeer first. */
export function sleighTeam(sim: BattleSim, zanta: SimUnit): SimUnit[] {
  return sim.players
    .filter((q) => q.sleighLeadId === zanta.id && q.alive && q.state === "waiting")
    .sort((a, b) => b.sleighSlot - a.sleighSlot);
}

/** A harnessed reindeer whose Zanta can no longer come for it goes back to the queue. */
function releaseHarness(sim: BattleSim) {
  for (const q of sim.players) {
    if (!q.sleighLeadId) continue;
    const zanta = sim.players.find((z) => z.id === q.sleighLeadId);
    if (!zanta || !zanta.alive || (zanta.state !== "waiting" && zanta.state !== "charging")) {
      q.sleighLeadId = null;
      q.sleighSlot = 0;
    }
  }
}

/** How many of the army's own zombies have left the queue (dead ones included). Read off
 *  the units, not a counter, so a restored snapshot needs nothing extra. */
export function ownDeployed(sim: BattleSim): number {
  return sim.players.filter((q) => !q.loaned && q.state !== "waiting" && q.state !== "charging" && q.state !== "carried").length;
}

/** Out on the field: deployed and not yet fallen. A Mini riding a Large ("carried") is NOT —
 *  it has not deployed, and its x is wherever it was standing in the queue when it was picked
 *  up. Boss moves that pick "deployed" zombies used to include riders: Dr. Groundhog's launch
 *  threw every rider off its carrier to walk in alone (a player report, 2026-11-11), and the
 *  Ninja flank, reading the stale x as the rear, went for them first. */
export function onField(_sim: BattleSim, p: SimUnit): boolean {
  return p.state !== "waiting" && p.state !== "charging" && p.state !== "carried" && p.state !== "dead";
}

/** Endless's loaned Special skips the line (owner, 2026-11-08): it walks on with the army's
 *  third deploy, so it is a reinforcement rather than a body clogging the queue. */
export function releaseLoaned(sim: BattleSim) {
  for (const q of sim.players) {
    if (q.loaned && q.alive && (q.state === "waiting" || q.state === "charging")) releaseCharger(sim, q);
  }
}

export function popBubble(sim: BattleSim, id: string): boolean {
  if (sim.finished) return false;
  const p = sim.players.find((u) => u.id === id);
  if (!p || !p.alive || p.state !== "charging") return false;
  if (p.awaitRelease) { releaseCharger(sim, p); return true; }
  if (p.distracted) { p.distracted = false; return true; }
  return false;
}

export function chargingBubble(sim: BattleSim): { id: string; kind: "butterfly" | "brain" } | null {
  const p = sim.players.find(
    (u) => u.alive && u.state === "charging" && (u.distracted || u.awaitRelease)
  );
  return p ? { id: p.id, kind: p.awaitRelease ? "brain" : "butterfly" } : null;
}

/** Promote the zombie charge queue + the enemy emerge queue.
 *
 *  GROUND TRUTH for the enemy half — see types.WaveCadence. Two things release a
 *  queued enemy in the source, and both boil down to "fill a free `enemySlots` entry":
 *  a death (`update:` 0x5d60c) and the `spawnTimer` drip (`updateTimer:` 0x613ee).
 *  The death path only ever REPLACES what died, so the field can grow past one enemy
 *  only via the drip — which is why `activeTarget` climbs one per drip rather than the
 *  whole wave pouring out at t=0. Ten of the eleven raids have no drip at all and so
 *  stay at `activeTarget` 1 for the whole fight. */
export function promote(sim: BattleSim, dtMs: number) {
  sim.emergeCooldown -= dtMs;

  releaseHarness(sim);
  const charging = sim.players.some((p) => p.alive && p.state === "charging");
  if (!charging) {
    // The loaned Special never queues (releaseLoaned); an army of fewer than three of
    // its own zombies sends it once the last of them is out.
    const next = sim.players.find((p) => p.alive && p.state === "waiting" && !p.loaned && !p.sleighLeadId);
    if (next) next.state = "charging";
    else releaseLoaned(sim);
  }

  // The reinforcement clock runs on its own regardless of the emerge beat below.
  const queuedLeft = sim.enemies.some((e) => e.alive && !e.isBoss && e.state === "queued");
  if (sim.cadence.dripMs > 0 && sim.activeTarget < sim.cadence.maxActive && queuedLeft) {
    sim.dripLeft -= dtMs;
    if (sim.dripLeft <= 0) {
      sim.dripLeft = sim.cadence.dripMs;
      sim.activeTarget++;
    }
  }

  if (sim.emergeCooldown > 0) return;

  // A summoned abductee is off-budget on BOTH counts: it does not occupy one of the
  // wave's slots, and it does not hold the boss on its perch. See SimUnit.isSummon.
  // The front-most surviving station decides where the army stands (no-op in raids).
  refreshFrontLine(sim);
  // AUTHORED DEFENDERS (PvP formation defense) ignore the wave budget entirely:
  // each walks on when its own clock says so, and none of them counts toward or
  // competes for `activeTarget`. Absent `deployAtMs` this loop does nothing, which
  // is every raid.
  // The fight's MIDPOINT (raid 12's farmer mob, raid 13's captain): a unit waiting on a
  // share of the wave gets its clock set the moment that share is down, and from then on
  // it is an ordinary `deployAtMs` unit — off the drip, on its own beat.
  if (sim.enemies.some((e) => e.deployAtWaveFrac !== null && e.deployAtMs === null && e.alive)) {
    const body = sim.enemies.filter((e) => e.waveBody);
    const frac = body.length ? body.filter((e) => !e.alive).length / body.length : 1;
    for (const e of sim.enemies) {
      if (e.deployAtWaveFrac === null || e.deployAtMs !== null || !e.alive) continue;
      if (frac >= e.deployAtWaveFrac) e.deployAtMs = sim.elapsed;
    }
  }
  for (const e of sim.enemies) {
    if (e.deployAtMs === null || !e.alive || e.state !== "queued") continue;
    if (sim.elapsed < e.deployAtMs) continue;
    e.state = "emerging";
    // The captain's entrance (raid 13): a smoke bomb pushes the army back to give him room.
    if (e.chargeCfg && sim.duel) smokeBomb(sim);
  }
  // A support defender alone at the back would stand past the attackers' reach and
  // run the fight to the four-minute cap. Drop its station so it walks up to the
  // ordinary doorway, where every raid's enemies are fought — the fight can end.
  const standing = sim.enemies.filter((e) => e.alive && !e.isSummon && !e.isTurned);
  if (standing.length === 1 && standing[0].defenseRole === "support" &&
      standing[0].stationX !== null) {
    standing[0].stationX = null;
    if (standing[0].state === "hold") standing[0].state = "emerging";
  }

  const activeMelee = sim.enemies.filter(
    (e) => e.alive && !e.isBoss && !e.isWall && !e.isSummon &&
      e.deployAtMs === null && e.state !== "queued"
  ).length;
  // A mini still waiting in the barn is ammunition, not a defender holding the line:
  // counting it here would hold the brute on its perch forever, since the very thing
  // that releases the mini is the brute climbing down.
  const normalsLeft = sim.enemies.some(
    (e) => !e.isBoss && !e.isWall && !e.isSummon && e.alive &&
      !(e.deployWithBoss && e.state === "queued")
  );
  // A standing WALL deliberately does not hold the boss on its perch (ruleset 47).
  // It used to: with the wave dead and only the carrotWall/junkWall left, the boss sat
  // up top — untargetable, still throwing — while the army chewed 1500 hp of wall, and
  // any zombie already past the wall when it was cast (`passedWall`) had no target at
  // all: it stood idle under fire until the player hand-tapped the wall down. The boss
  // now comes down once the MINIONS are cleared; the wall still stands and still bars
  // un-passed zombies, and no replacement follows the boss down — every boss action is
  // perch-gated in canPerform.

  // While the captain is out the wave STANDS DOWN (raid 13) — nobody new walks on.
  if (activeMelee < sim.activeTarget && !captainOut(sim)) {
    const next = sim.enemies.find(
      (e) => e.alive && !e.isBoss && e.deployAtMs === null && e.deployAtWaveFrac === null &&
        e.state === "queued" && !e.deployWithBoss
    );
    if (next) next.state = "emerging";
  }

  // WHEN the perched unit comes down. A raid boss waits for its whole wave to be
  // cleared. A PvP formation BRUTE comes down as soon as the ground line is gone —
  // every defender still standing is a healer, or nobody is standing at all — because
  // the Garden zombie cannot hold a line and leaving the brute up there while it is
  // farmed just parks the defense's best fighter somewhere unreachable.
  //
  // A line reinforcement still waiting on the drip HOLDS THE BRUTE UP even though it
  // is not on the ground yet (owner, 2026-09-09). It used to read who was standing
  // only, and that had the brute-heavy defenses opening with no perch phase at all: a
  // farm with no Headless has nobody but the healer on the lawn at the bell — the
  // Normal and Girl are still queued for their PVP_DEFENSE_DRIP_MS beats — so the descent
  // condition was already true on tick one and the brute walked its mini straight out
  // of the barn. The gate is now the LINE: the brute comes down once the tank and both
  // reinforcements are dead, whether they got to stand or not. It still never waits on
  // the healer, and never on the mini (the descent is what releases it).
  const bruteHolds = sim.boss?.defenseRole === "brute"
    ? sim.enemies.some((e) => e.alive && !e.isBoss && !e.isWall && !e.isSummon &&
        e.defenseRole !== "support" &&
        (e.state !== "queued" || isLineRole(e.defenseRole)))
    : normalsLeft || activeMelee > 0;
  // THE RINGMASTER DOES NOT WAIT (raid 14, rung 5+). Every other boss comes down when
  // its wave is gone, which means the player meets it on an empty field — and this one
  // fight is about not being able to be in two places at once, so a boss that politely
  // queues behind its own minions removes the whole point. His clock overrides the
  // gate; nothing else in the game sets one.
  let dropsOnTheClock = sim.bossDropAtMs !== null && sim.elapsed >= sim.bossDropAtMs;
  // Raid 14: and only once the front line has formed behind his station (or at the latest).
  if (dropsOnTheClock && sim.bigTop && sim.elapsed < sim.bigTop.dropLatestMs) {
    const past = sim.players.filter((p) => p.alive && !p.taken && p.x > sim.bigTop!.stationX).length;
    dropsOnTheClock = past >= sim.bigTop.dropAfterPast;
  }
  if (sim.boss && sim.boss.alive && sim.boss.state === "structure"
      && (!bruteHolds || dropsOnTheClock)) {
    // Climb down, exit out the back, then re-enter. An authored PERCH is dropped
    // here: from now on this is a ground unit, and keeping the station would walk
    // it back to a spot up in the air.
    //
    // …unless the fight names a GROUND station for it, which the ringmaster does: he
    // lands mid-lane and fights there rather than joining the line, and `anchorsLine`
    // stays false so the army does not march back to meet him.
    if (sim.bossGroundStationX !== null) {
      sim.boss.stationX = sim.bossGroundStationX;
      sim.boss.stationY = CENTER_Y;
      sim.boss.anchorsLine = false;
      sim.boss.state = "descending";
      for (const e of sim.enemies) {
        if (e.deployWithBoss && e.alive && e.state === "queued") e.state = "emerging";
      }
      return;
    }
    sim.boss.stationX = null;
    sim.boss.stationY = null;
    sim.boss.state = "descending";
    // The brute brings its ammunition down with it — the mini stops being a thrown
    // projectile and joins the fight on foot. (The scripted Mini Buddy mount, when
    // the brute has that ability, is still to come; today they simply arrive together.)
    for (const e of sim.enemies) {
      if (e.deployWithBoss && e.alive && e.state === "queued") e.state = "emerging";
    }
  }
}
