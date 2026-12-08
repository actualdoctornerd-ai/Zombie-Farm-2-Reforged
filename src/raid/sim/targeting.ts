// Who fights whom: target selection for both sides, walls in the way, throw and laser
// aim, lasers, and attack cadence. Split out of BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import { resurrectCharges } from "../../zombie/abilities";
import {
  laserHitDamage, lineupDamageBand, lineupSpeedBand, mirrorIntervalSec, ATTACK_INTERVAL_SEC,
} from "../combatStats";
import {
  BAND_SIZE, DO_OR_DIE_HASTE, PREDICT_SPEED_CAP, RAGE_SPEED_MULT, SUMMON_MELEE_GAP, WALL_MELEE_GAP,
  hash, laserInterval, stringSeed,
} from "./constants";
import type { SimUnit } from "./units";
import { inAttackPosition } from "./abilities";
import { standsDown } from "./dualMechanics";
import { raging, outgoingMult, dealDamage } from "./combat";

/** Nearest enemy a zombie can reach (on the ground, not queued/perched). */
export function targetEnemy(sim: BattleSim, u: SimUnit): SimUnit | null {
  // A Ninja smoke bomb sends a basic enemy into the Garden line. Ordinary zombies
  // turn to intercept it before resuming the enemy wave.
  const flanker = sim.enemies.find((e) => e.alive && e.isFlanker);
  if (flanker && !u.isGarden) return flanker;
  if (u.isGarden && u.team === "player") {
    const close = sim.gardenAttacker(u);
    if (close) return close;
  }
  const wall = wallInWay(sim, u);
  if (wall) return wall;
  let best: SimUnit | null = null;
  let bestD = Infinity;
  for (const e of sim.enemies) {
    if (!e.alive || e.state === "queued" || e.state === "structure" || e.state === "descending" ||
        e.state === "falling" || e.state === "landing" || e.isWall || e.isTurned) continue;
    if (standsDown(sim, e)) continue;
    const d = Math.abs(e.x - u.x);
    if (d < bestD) {
      bestD = d;
      best = e;
    }
  }
  return best;
}

/** A stationary blocker ahead of this zombie: a boss WALL, or an abductee beamed into
 *  the middle of the lane (see SUMMON_SPAWN_X / SUMMON_MELEE_GAP — both stand still
 *  mid-field rather than holding at the wave's doorway). The latch keeps zombies which
 *  were already beyond the spawn point from turning around to attack it.
 *
 *  Until the dual invasions the two could never be on the field together — only the Ninja
 *  and Robot bosses build walls and only the alien boss summons — and the code leaned on
 *  it twice: one shared latch for "I am past it", and a `.find()` that took whichever
 *  blocker happened to be EARLIER IN THE ARRAY rather than the nearer one. With two
 *  standing, array order is spawn order, so a zombie between a wall and an abductee could
 *  fix on the far one and walk through the near one. Both are fixed below: the nearest
 *  blocker ahead wins, and the latch is per blocker.
 *
 *  A converted PIXEL ZOMBIE is pointedly NOT one of these, even though it rides the same
 *  `isSummon` flag for spawning and budget. It is not a blocker and not a melee target
 *  (see targetEnemy): the army walks straight past it and ignores it. It has to be that
 *  way round. Its body is a million hit points, so a lane it barred would be barred for
 *  the whole fight and every conversion would be an automatic loss — measured, exactly
 *  that: with it blocking, a MAXED roster could not clear the Video Games invasion at
 *  all. Making it a target instead of a blocker is no better; the army would simply pour
 *  four minutes of damage into it. So it is a hazard rather than an enemy: it stands
 *  where it lands, swings at whatever files past, and answers only to taps. */
/** The army's total ATTACK SPEED on the field, expressed as equivalent dex. The ninja's
 *  throw rate is a function of it (see dualInvasion.dexTaxedInterval).
 *
 *  Derived from each zombie's LIVE attack interval rather than from a stored dex, which
 *  is both what the sim actually has and the truer reading of "total attack speed": a
 *  zombie sped up by an ability is swinging faster, so it should cost more sky. The
 *  conversion is the player-side cadence rule inverted (interval = 2 s / dex). */
export function deployedDex(sim: BattleSim): number {
  let total = 0;
  for (const p of sim.players) {
    if (!p.alive || p.taken) continue;
    if (p.state === "waiting" || p.state === "charging" || p.state === "dead") continue;
    if (p.cooldownMs > 0) total += (ATTACK_INTERVAL_SEC.player * 1000) / p.cooldownMs;
  }
  return total;
}

export function wallInWay(sim: BattleSim, u: SimUnit): SimUnit | null {
  // NEAREST blocker ahead, not the first one spawned: with two standing, the one behind
  // the other must not be what this zombie fixes on. Ties keep array order, so a single
  // blocker resolves exactly as it always did.
  let blocker: SimUnit | null = null;
  for (const e of sim.enemies) {
    if (!e.alive || !e.isBlocker || u.x > e.x + 0.5) continue;
    if (u.passedBlockers.includes(e.id)) continue;
    if (!blocker || e.x < blocker.x) blocker = e;
  }
  if (!blocker) return null;
  // A blocker only intercepts a zombie that was going to WALK PAST it. A Garden zombie
  // holds at GARDEN_STATION_X, a fixed station far behind the line and far behind either
  // kind of blocker, so it never closes on one, is never in reach of one, and can never
  // break one — yet an abductee beamed into mid-lane still counted as "in its way" and
  // shut its healing and its revive off for as long as the abductee lived. That is the
  // whole raid, in the raid the player has the least business being short a healer in:
  // the alien boss re-summons the moment the last abductee dies. The healers just stood
  // there, out of reach of a fight they had been drafted into.
  //
  // The test is exactly the one the march already applies below (`destinationX`): a
  // blocker that does not move where this unit stops is not blocking it. Everything that
  // marches to the LINE still stops short and fights — a slot beyond the blocker fails
  // this test — so interception is unchanged for every zombie that walks into one. The
  // carrier of a Mini Buddy is always blocked: it rams the enemy line rather than its own
  // slot, and asking `ramTargetFor` here would recurse back through `targetEnemy`.
  //
  // Only a DEPLOYED zombie has a real slot — `armyOrder` places the advancing/fighting
  // block and nobody else — so one still waiting at the back is left exactly as it was
  // rather than being read off its staging position.
  const deployed = u.state === "advance" || u.state === "fight";
  if (deployed && !u.buddyId && u.slotX <= blocker.x - blockerGap(sim, blocker)) return null;
  return blocker;
}

/** How close a zombie gets to a blocker before trading blows with it. */
export function blockerGap(_sim: BattleSim, e: SimUnit): number {
  return e.isWall ? WALL_MELEE_GAP : SUMMON_MELEE_GAP;
}

/** The FRONT-MOST player within an enemy's striking range — the single zombie
 *  nearest the enemy down the lane, NOT the whole front row. Enemies commit all
 *  their damage to this one target (a big/slow hit knocks it back or drops it
 *  rather than chipping the entire line), so losses are more focused. Among the
  *  front column (zombies sharing the lead x) the tiebreak picks the visually
  *  front-most unit (largest y), matching the renderer's depth order.
  *
  *  RANGE IS ASYMMETRIC ON PURPOSE, but not unboundedly so. Zombies attack from
  *  anywhere in the combat zone — a band COMBAT_ZONE_DEPTH deep — while an enemy strikes
  *  only what stands within `engageDistance` of it. That is what makes the front row (and
  *  the Headless zombies that fight for it) matter: the back rows deal damage without
  *  taking it.
  *
  *  What that must NOT become is an enemy WITH NO ONE TO HIT WHILE A STANDING ROW IS
  *  HITTING IT. The melee band empties in ways the zombies control: a knockback attack
  *  shoves its victim 0.9-2.7 melee gaps down the lane (see knockBackZombie) and
  *  re-slots it last; a Headless walking to its promotion slot RESERVES the front slot
  *  while the rest of the row STANDS a row-depth back, inside the combat zone, swinging
  *  every cycle. The enemy stood there with a null target, contractually blind
  *  ("enemies not attacking despite zombies being in front of them"). v36 answered the
  *  knockback case (the enemy disarmed ITSELF — its reach is unconditional); v40(b)
  *  answers the reserved-slot case: a LINE enemy with an empty melee range strikes the
  *  front-most FRONT-BAND zombie STANDING at its slot.
  *
  *  Three deliberate limits on the v40 half, each holding a measured regression out:
  *  - STANDING only: a line mid-walk (re-forming after a death, a burn, a conversion)
  *    stays untargetable exactly as it always was — waves must not get free hits on
  *    every re-form (+35% on the ordinary Video Games p* without it).
  *  - FRONT BAND only: the deep rows keep dealing damage without taking it — that
  *    asymmetry is the design, not the bug.
  *  - LINE enemies only (not turned / summoned / wall units): a turned pixel zombie or
  *    a beamed-in abductee stands MID-LANE, usually with an empty melee ring of its
  *    own, and the reach let it shred the army from behind the line all fight long. */
export function playerInRange(sim: BattleSim, e: SimUnit): SimUnit | null {
  if (e.isFlanker) return backlineTarget(sim);
  // A zombie mid-shove is not a melee target: `-[ZombieActor isInMeleeRange]` returns
  // false for the whole time `knockBackPoint` is live, and every melee set the fight
  // manager builds is filtered through it. Without this the shove is a pure penalty —
  // the victim cannot act, but is still stood inside the reach of the thing that hit it.
  const inMelee = frontMostPlayer(sim, 
    (p) => p.knockBackSpeed <= 0 && Math.abs(p.x - e.x) <= sim.engageDistance
  );
  if (inMelee) return inMelee;
  // Reach-of-last-resort: a zombie in attack position, with no wall standing between
  // the two of them (that fight is the wall's, not this enemy's). A KNOCKBACK enemy
  // reaches any such zombie (v36 — whatever it shoved away, it can still answer);
  // every other enemy reaches only one STANDING at its slot (v40 — the reserved-slot
  // case), so a line mid-re-form walks in unpunished exactly as it always did.
  const standingFrontBand = (p: SimUnit) =>
    p.lineupIndex < BAND_SIZE &&
    Math.abs(p.slotX - p.x) <= 2 && Math.abs(p.slotY - p.y) <= 2;
  // The v40 reach belongs to enemies AT THE LINE — a turned pixel zombie or a beamed-in
  // abductee stands MID-LANE, often with no one in its own melee ring, and handing one
  // the standing reach let it shred the army from behind the line (measured: +35% on
  // the ordinary Video Games p* almost entirely from the turned unit).
  const onTheLine = !e.isTurned && !e.isSummon && !e.isWall;
  return frontMostPlayer(sim, (p) =>
    inAttackPosition(sim, p) && !wallInWay(sim, p) &&
    (e.knockBack || (onTheLine && standingFrontBand(p)))
  );
}

/** The front-most living, on-lane player satisfying `pick` (null if none). Ties on x
 *  break to the visually front-most (largest y), matching the renderer's depth order. */
export function frontMostPlayer(sim: BattleSim, pick: (p: SimUnit) => boolean): SimUnit | null {
  let best: SimUnit | null = null;
  for (const p of sim.players) {
    // Off the lane: seized by a trapeze, or carried out of the fight entirely (a crab's
    // passenger, a zombie Zedzox has turned). `taken` used to imply the `grabbed` state
    // — the crab was the only way to get it — so testing the state alone was enough.
    // `turnZombie` broke that: a converted zombie keeps whatever state it was in, so it
    // has to be excluded by the flag or the enemy team keeps aiming at a unit that is
    // not on the field.
    if (!p.alive || p.taken || p.state === "grabbed") continue;
    // Never a zombie still in the queue: melee, its stun and shove all aim through here.
    if (!sim.onField(p)) continue;
    if (!pick(p)) continue;
    if (
      !best ||
      p.x > best.x + 0.5 || // more forward (nearer the enemy) wins
      (Math.abs(p.x - best.x) <= 0.5 && p.y > best.y)
    ) {
      best = p;
    }
  }
  return best;
}

/** Backline target for the Ninja smoke-bomb flank. Gardens are preferred; if the
 *  player brought no Garden zombies, the rear-most deployed zombie takes the hit. */
export function backlineTarget(sim: BattleSim): SimUnit | null {
  const deployed = sim.players.filter((p) =>
    p.alive && !p.taken && sim.onField(p) && p.state !== "grabbed"
  );
  const gardens = deployed.filter((p) => p.isGarden);
  const candidates = gardens.length ? gardens : deployed;
  return candidates.reduce<SimUnit | null>((rear, p) => !rear || p.x < rear.x ? p : rear, null);
}

/** Whom the boss aims at: the FARTHEST-BACK deployed zombie (min x), so lobbed
 *  throws arc over the frontline tanks and land on the support/healers massed
 *  behind them. "Deployed" = released from the focus bar (brain popped) and now
 *  advancing/fighting on the lane; zombies still waiting or charging are off-limits.
 *  Returns null when nothing is deployed — so the boss doesn't throw at an empty
 *  lane. The lead (see leadVelocity) is applied at launch. */
export function throwTarget(sim: BattleSim): SimUnit | null {
  const deployed = sim.players.filter(
    (p) => p.alive && !p.taken && (p.state === "advance" || p.state === "fight")
  );
  if (!deployed.length) return null;
  return deployed.reduce((a, b) => (b.x < a.x ? b : a));
}

/** Whom the ALIEN LASER aims at — ANY zombie standing on the lane, picked at random.
 *
 *  GROUND TRUTH (`ZFFightMan shootBullet:from:` 0x5ea74): the saucer builds a fresh
 *  candidate array of zombies that are `isInMeleeRange` — which `-[ZombieActor
 *  isInMeleeRange]` resolves to `actorIsFighting` (state 11/12/13), plus a zombie
 *  parked at its destination in one of the listed states — OR are in state 10 / 31 /
 *  32 (the two states `damageIn:` also exempts from the lineup-depth penalty, i.e.
 *  mid special attack). It then picks ONE AT RANDOM:
 *      idx = (arc4random() % 100) / 100.0 * count
 *  and fires at that zombie's position. Empty candidate list -> no bullet at all.
 *
 *  DELIBERATE DIVERGENCE — the candidate list is every DEPLOYED zombie, not only the
 *  engaged ones. Design call: the saucer fires whenever the player has anything on the
 *  lane at all. Two reasons the recovered reading could not stay:
 *
 *   1. It could stall the raid outright. A Garden zombie holds at a fixed absolute x
 *      (GARDEN_STATION_X — itself a deliberate divergence, see there) and closes on
 *      nothing, so it is never `actorIsFighting`. An army of nothing but healers, or
 *      one whose last ordinary body has died, handed the saucer an empty list on EVERY
 *      cycle: it fired nothing, they had nothing hurt to heal, and the fight ran out
 *      the four-minute cap with neither side able to touch the other. Reported as the
 *      boss refusing to shoot the Gardens at the back.
 *   2. The engaged-only list also went empty for whole seconds at a time in ordinary
 *      fights — between waves, and while the front rank crossed the lane — and a boss
 *      that visibly stops shooting for no reason the player can see reads as broken
 *      rather than as faithful.
 *
 *  The source's own selection is UNCHANGED: one candidate at random, same roll, same
 *  salt. Only the list it draws from is wider. That does mean the healers are now in it
 *  — the thing this function was originally written to prevent — but the two are not
 *  the same shape at all. The old bug was `throwTarget()` here, which picks the
 *  REAR-MOST deployed zombie every single time: it is a lob aimed over the tanks, so
 *  every bolt in the fight landed on the support station and nowhere else. A random draw
 *  puts a healer's share of the fire on it and no more — one bolt in N with N deployed —
 *  which is pressure on the back line, not a guided missile at it. Do not "fix" this
 *  back to `throwTarget`.
 *
 *  Deployed = on the lane: advancing to its slot or fighting at it. A zombie still in
 *  the charge queue at the back is not on the field, and one carried off by a crab or
 *  turned into a pixel zombie (`taken`) is off it, so neither is a candidate. */
export function laserTarget(sim: BattleSim): SimUnit | null {
  const deployed = sim.players.filter(
    (p) => p.alive && !p.taken && (p.state === "advance" || p.state === "fight")
  );
  if (!deployed.length) return null;
  return deployed[
    Math.floor(hash(sim.actionCount * 13 + 7) * deployed.length) % deployed.length
  ];
}

/** The velocity a throw leads a target by: its MEASURED velocity (how it actually
 *  moved last step), CLAMPED to PREDICT_SPEED_CAP. So a slow/normal zombie is led by
 *  its true speed (and gets hit), while a fast one is led only as if it were "lowish
 *  speed" — the shot lands behind it and it outruns the throw. Zero when it's not
 *  moving (parked at its slot, fighting), so a stationary target is aimed at directly. */
export function leadVelocity(_sim: BattleSim, u: SimUnit): { vx: number; vy: number } {
  const spd = Math.hypot(u.vx, u.vy);
  if (spd < 1) return { vx: 0, vy: 0 };
  const k = Math.min(1, PREDICT_SPEED_CAP / spd);
  return { vx: u.vx * k, vy: u.vy * k };
}

/** Can this side still fight? A zombie carried off by a crab is still ALIVE (it returns
 *  after the raid) but is out of the battle, so it must not keep a lost fight running.
 *
 *  A converted PIXEL ZOMBIE is excluded for a different reason: its authored body is a
 *  million hit points (con 10000), so a win condition that had to kill it could never be
 *  met — the fight would run to the four-minute cap every time Zedzox landed one. It is
 *  a hazard standing on the field, not a member of the wave, and it dies to taps rather
 *  than to the army. Clearing the wave and the boss therefore still wins; a zombie still
 *  captive at that point comes home the same way a crab's passenger does.
 *
 *  A BLOCKER is excluded for the same reason, found the hard way. A boss's `wall` is not
 *  a member of the wave either — it is scenery the army pushes past and the player taps
 *  down — and a zombie only fights one that is AHEAD of it (`wallInWay`, and
 *  `passedBlockers` remembers the ones it has already gone around). So a wall the line
 *  has walked past is a wall nothing will ever attack again. While the win still required
 *  killing it, the result was a fight that could not end: measured on raid 13, every
 *  enemy including the boss dead at 120 s, one orphaned 1,800-point wall behind the line,
 *  and the army standing at attention until the four-minute cap turned a clean victory
 *  into `truncated_transcript` — no result, no reward, no explanation.
 *
 *  Latent before the dual invasions and reachable now: with the wave trickling one body
 *  at a time the line rarely advanced past a blocker, and the lined-up wave
 *  (dualInvasion.dualWaveCadence) pushes it past them constantly. */
/** Is everything still standing on the army's side a station Garden with nothing left to
 *  do but heal? Waiting and carried-off zombies count as fighters (they will deploy or come
 *  home); one converted into a bozo does not, since only damage frees it. A Garden with a
 *  Resurrect banked while a corpse waits can still bring a fighter back, so it counts. */
export function healersOnly(sim: BattleSim): boolean {
  let standing = false;
  for (const p of sim.players) {
    if (!p.alive || p.isTurned || sim.bozoIds.includes(p.id)) continue;
    standing = true;
    if (!p.isGarden) return false;
    if (sim.fallen.length && resurrectCharges(p.abilities) && !p.resurrectUsed) return false;
  }
  return standing;
}

export function anyAlive(_sim: BattleSim, side: SimUnit[]): boolean {
  // A blocker sits outside the win condition (a wall, an abductee, the bozo stack) — except
  // a BOSS standing as one (raid 14's ringmaster), who still has to be beaten.
  return side.some((u) => u.alive && !u.taken && !u.isTurned && (!u.isBlocker || u.isBoss));
}

/** Replay-safe equivalent of `(arc4random() % 100)`. Multiplication by 37
 *  permutes all 100 integer results once per cycle, preserving the binary's
 *  exact 9/4/29 successful rolls without making replays nondeterministic. */
export function abilityRoll(_sim: BattleSim, u: SimUnit): number {
  const roll = (stringSeed(u.id) + u.abilityRollSeq * 37) % 100;
  u.abilityRollSeq++;
  return roll;
}

/** Fire the automatic walking laser. Both versions deal `laserHitDamage(finalPower)`
 *  — 20 % of Power, strength and nothing else (see combatStats); Ver.2 only schedules
 *  faster, at finalAttackSpeed/6 instead of /3. */
export function stepLaser(sim: BattleSim, u: SimUnit, dtMs: number) {
  const interval = laserInterval(u.abilities, u.cooldownMs);
  if (interval <= 0) return;
  u.laserTimerMs -= dtMs;
  if (u.laserTimerMs > 0) return;
  const foe = targetEnemy(sim, u);
  if (foe) {
    const mult = outgoingMult(sim, u);
    const dmg = mult === 1 ? laserHitDamage(u.power) : Math.max(1, Math.round(laserHitDamage(u.power) * mult));
    dealDamage(sim, foe, dmg, true);
    u.laserTargetId = foe.id;
    u.laserFxSeq++;
    u.struckThisTick = true;
    sim.attacksLanded++;
    sim.playerDamage += dmg;
  }
  u.laserTimerMs += interval;
}

/** The DEFENDER's walking laser — a PvP-only mirror of stepLaser, and a deliberate
 *  divergence from it.
 *
 *  An attacker's beam fires while the FIRER walks: it is the weapon of the approach, and
 *  it falls silent the moment its owner arrives and starts swinging. A defender never
 *  makes that approach — it is stood on an authored station waiting — so the same trigger
 *  would hand it a beam it could essentially never fire. The mirror is therefore taken on
 *  the OTHER side of the same moment: a defender fires while THEY are walking in, at
 *  whoever is still closing. Both readings cover exactly one phase of the fight, the
 *  approach, from the two ends of it.
 *
 *  Consequences worth naming:
 *   - it goes quiet once the line is engaged and nobody is walking, so it cannot grind a
 *     stalled fight down; a knocked-back attacker walking back in re-opens the window,
 *     exactly as it re-opens the attacker's own beam;
 *   - it targets the CLOSEST walker, which is the unit about to reach the line rather
 *     than a straggler still leaving the charge queue;
 *   - damage goes through `dealEnemyDamage`, so the victim's Protect reduction, Block
 *     roll and one-shot floor all apply, the same as any other blow it takes.
 *
 *  Raids cannot reach this: every authored raid enemy carries `abilities: []`, and PvP
 *  only lets a formation defense keep its abilities (see pvp.toEnemyCopy). */
export function stepDefenderLaser(sim: BattleSim, u: SimUnit, dtMs: number) {
  const interval = laserInterval(u.abilities, u.cooldownMs);
  if (interval <= 0) return;
  u.laserTimerMs -= dtMs;
  if (u.laserTimerMs > 0) return;
  const foe = closestAdvancingPlayer(sim, u);
  if (foe) {
    const mult = outgoingMult(sim, u);
    sim.dealEnemyDamage(foe, mult === 1 ? laserHitDamage(u.power) : Math.max(1, Math.round(laserHitDamage(u.power) * mult)));
    u.laserTargetId = foe.id;
    u.laserFxSeq++;
    u.struckThisTick = true;
    sim.attacksLanded++;
  }
  u.laserTimerMs += interval;
}

/** The nearest zombie still walking in — a defender laser's target. `walkingThisTick` is
 *  set by the zombie walk step, which runs earlier in the same tick, so this reads the
 *  CURRENT tick's decision rather than the previous one's. */
export function closestAdvancingPlayer(sim: BattleSim, u: SimUnit): SimUnit | null {
  let best: SimUnit | null = null;
  let bestD = Infinity;
  for (const p of sim.players) {
    if (!p.alive || p.taken || p.isTurned || !p.walkingThisTick) continue;
    const d = Math.abs(p.x - u.x);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

/** One attack cycle in ms for `u` while facing `foe` — ground truth
 *  `-[Actor getFightAttackSpeed]`. `cooldownMs` already carries the raw dex clock
 *  (2/dex zombie, 1/dex enemy) times the attack's `speedMultiplier`; on top of that:
 *   - a player zombie deeper than the front five swings slower (lineupSpeedBand);
 *   - a Scallywag throws its own clock away and mirrors its opponent's CURRENT cycle,
 *     and Arrrnold does the same against that opponent's SPECIES BASE cycle.
 *  Everything that re-arms an attack timer goes through here. */
export function cycleMs(sim: BattleSim, u: SimUnit, foe: SimUnit | null): number {
  // Slowed (raid 12): the ruling stretches every zombie's attack interval.
  if (u.team === "player") {
    const cycle = u.cooldownMs * speedBand(sim, u) * sim.rulingFx.slow;
    return raging(sim, u) ? cycle / RAGE_SPEED_MULT : cycle;
  }
  // Do or Die: every enemy at twice its dex, which is half its cycle.
  const haste = sim.doOrDie ? DO_OR_DIE_HASTE : 1;
  // Endless primes a mirroring pirate against the zombie it is about to meet, so even its
  // first swing at a new arrival keeps the mirrored tempo rather than its own dex clock.
  // Invasions keep the shipped behaviour: the first swing runs on the unit's own clock.
  const mirrored = foe ?? (u.mirrorsOpponentSpeed && sim.endlessMechanics ? frontDeployed(sim) : null);
  if (u.mirrorsOpponentSpeed && mirrored && mirrored.team === "player") {
    const foeSec = (mirrored.cooldownMs * lineupSpeedBand(mirrored.lineupIndex)) / 1000;
    return (mirrorIntervalSec(u.sourceKey, foeSec, mirrored.speciesCycleMs / 1000) * 1000 * u.mirrorPace) / haste;
  }
  // A PvP defender's Rage (raid enemies carry no abilities, so this is 1 for every raid).
  return u.cooldownMs / haste / (raging(sim, u) ? RAGE_SPEED_MULT : 1);
}

/** The line's slowdown and softening behind the front five, halved by Endless's Rearguard. */
export function speedBand(sim: BattleSim, u: SimUnit): number {
  const band = lineupSpeedBand(u.lineupIndex);
  return sim.endlessMechanics?.rearguard ? 1 + (band - 1) / 2 : band;
}

export function damageBand(sim: BattleSim, u: SimUnit): number {
  const band = lineupDamageBand(u.lineupIndex);
  return sim.endlessMechanics?.rearguard ? 1 - (1 - band) / 2 : band;
}

/** The deployed zombie furthest forward: the one an arriving enemy meets first. */
export function frontDeployed(sim: BattleSim): SimUnit | null {
  let best: SimUnit | null = null;
  for (const p of sim.players) {
    if (!p.alive || p.taken || p.state === "waiting" || p.state === "charging" || p.state === "dead") continue;
    if (!best || p.x > best.x) best = p;
  }
  return best;
}
