// Attacks and damage: swings, knockback, rage/berserk/shields, dealing damage to either
// side, last laugh, burns and damage over time. Split out of BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import { isReindeer } from "../../zombie/christmasZombies";
import { ACTIVATED_ABILITY, resurrectCharges } from "../../zombie/abilities";
import { applyDamage, BURN_MAX_HP_FRACTION_PER_SEC } from "../combatStats";
import { poiseFor, POISE_THRESHOLD, STAGGER_DAMAGE_MULT } from "../dualInvasion";
import { PIXEL_FIRE_PACE_REACH, PIXEL_FIRE_PACE_SPEED } from "../videoGameStage";
import {
  BERSERK_DAMAGE_MULT, BERSERK_SELF_DRAIN_PER_SEC, CENTER_Y, CHARGE_X, DEATH_BLAST_REACH,
  DO_OR_DIE_DAMAGE, ENEMY_EMERGE_GAP_MS, LAST_LAUGH_HEAL_FRAC, ONE_SHOT_FLOOR, PHASE_INVULN_MS,
  RAGE_DAMAGE_MULT, RAGE_HP_FRAC, SRC_KNOCKBACK_BASE, SRC_KNOCKBACK_FORCE, SRC_MELEE_GAP,
  STAMPEDE_MULT, HERD_DAMAGE_PER_REINDEER, NAUGHTY_BOSS_MULT, SUPPORT_SHARE, UNWRAP_HP_FRAC, endlessFlankDamageScale, hash, stringSeed,
} from "./constants";
import type { SimUnit } from "./units";
import { deployMiniBuddy, spendResurrect } from "./abilities";
import { duelSwap, breakCharge, stackHeight } from "./dualMechanics";
import { abilityRoll, cycleMs, damageBand } from "./targeting";
import { whipGarden, freeBozos } from "./bigTop";
import { endlessNinjaReturn } from "./endless";
import { releaseTurned } from "./hazards";

/** Land a hit from `u` on `foe` when its clock is ready; else re-arm. An enemy
 *  hit can also knock the zombie back (to the back of the line) and/or stun it. */
export function tryAttack(sim: BattleSim, u: SimUnit, foe: SimUnit, dtMs: number) {
  u.timerMs -= dtMs;
  if (u.timerMs > 0) return;
  u.timerMs += cycleMs(sim, u, foe);
  // Player normal swings take the lineup-depth band (front five full, then 0.85/0.7/0.55);
  // enemies always hit at band 1.0. See combatStats.lineupDamageBand (ground truth).
  const dmg =
    u.team === "player"
      ? Math.max(1, Math.round(u.damage * damageBand(sim, u) * outgoingMult(sim, u) * bossMult(u, foe) * takeStampede(u)))
      // A circus stack hits for as many midgets as are still standing on each other's
      // shoulders. Multiplied here rather than baked into `damage`, because the height
      // changes every time the tower takes a pool's worth and the swing has to follow it
      // down within the same tick.
      //
      // Guarded on BEING a stack rather than relying on a height of 1, because an enemy's
      // `damage` is not an integer and rounding it unconditionally moves every other
      // raid: the first cut of this line changed a burn total by one point and the
      // pixelFire test caught it.
      : u.stackBaseHp > 0
        ? Math.max(1, Math.round(u.damage * stackHeight(sim, u)))
        : u.damage;
  if (u.team === "enemy") {
    // A PvP defender's own damage abilities. Raid enemies carry none, so `mult` is exactly
    // 1 and the swing is untouched for every raid.
    const mult = outgoingMult(sim, u) * takeStampede(u);
    // A flanking ninja starts soft and ramps to full (endlessFlankDamageScale).
    const flank = u.isFlanker ? endlessFlankDamageScale(u.flankMs) : 1;
    sim.dealEnemyDamage(foe, mult === 1 && flank === 1 ? dmg : Math.max(1, Math.round(dmg * mult * flank)));
    if (u.abilities.length) defenderSwingProcs(sim, u, foe);
    // One Garden per smoke bomb (owner, 2026-11-11): the flanking ninja that drops a Garden
    // bombs straight back to the front, so a bomb costs at most one healer and a revive can
    // undo it rather than the ninja working down the whole backline.
    if (u.isFlanker && foe.isGarden && !foe.alive) endlessNinjaReturn(sim, u);
  } else {
    dealDamage(sim, foe, dmg, true);
    sim.playerDamage += dmg;

    // Girl `damageIn:` uses integer rolls >.70 and >.95. Double Strike adds
    // the authored 0.25× Power strike; Random Stun holds the target for 1s.
    if (u.abilities.includes("doubleStrike") && abilityRoll(sim, u) > 70 && foe.alive) {
      const bonus = Math.max(
        1,
        Math.round(u.power * 0.25 * damageBand(sim, u) * outgoingMult(sim, u))
      );
      dealDamage(sim, foe, bonus, true);
      sim.playerDamage += bonus;
      sim.attacksLanded++;
    }
    if (u.abilities.includes("stun") && abilityRoll(sim, u) > 95 && foe.alive) {
      stunEnemy(sim, foe, 1000, "stun", u);
    }
    // Berserk: the swing costs its own Life. Straight through dealDamage, so nothing
    // softens it (not Protect, not Block, not the one-shot floor) and it can kill.
    if (u.abilities.includes("berserk")) dealDamage(sim, u, berserkCost(sim, u), false);
  }
  u.struckThisTick = true;
  sim.attacksLanded++;
  // The ringmaster's whip stuns GARDEN zombies (raid 14) — the healer stack's tax. The lash
  // lands on the nearest zombie on his left (whipTarget); its CRACK stuns a Garden within
  // reach on that side — the one struck if it is one, else the nearest not already held.
  // Measured 2026-09-27: keyed on the struck zombie alone, Gardens spent 0-1.5 s a fight
  // stunned, because the nearest zombie on his left is almost never the healer at the back.
  if (sim.bigTop && u === sim.boss) {
    const garden = foe.alive && foe.isGarden ? foe : whipGarden(sim, u);
    if (garden) garden.stunMs = Math.max(garden.stunMs, sim.bigTop.whipGardenStunMs);
  }
  if (u.team === "enemy" && foe.alive && foe.team === "player") {
    // Enemy attack effects on the struck zombie — BOTH of which `-[Actor damageIn:]`
    // (0x37738) refuses while the victim's `fightData.canInterrupt` is NO. See
    // `uninterruptible`: only the bash and explode families ever set it.
    if (!uninterruptible(sim, foe)) {
      // Which attack this swing WAS decides whether it carries an effect: the source
      // rolls one entry out of the unit's list per swing and applies that entry's
      // flags. One roll covers both effects, matching the single `rollAgainstFrequency`
      // the source makes — so the Lawyers boss's Double Punch is stun-and-shove or
      // neither, never half of one. See CombatEngine.attackEffects.
      const special = abilityRoll(sim, u) < 100 * Math.max(u.knockBackChance, u.stunChance);
      if (special && u.stunInflictMs > 0 && u.stunChance > 0) {
        foe.stunMs = Math.max(foe.stunMs, u.stunInflictMs);
      }
      if (special && u.knockBack && u.knockBackChance > 0 && (!u.knockBackHeadlessOnly || foe.isHeadless)) knockBackZombie(sim, foe);
      // Endless curses: rolled apart from the attack's own effects, so they only ever add.
      if (u.curseStunChance > 0 && abilityRoll(sim, u) < 100 * u.curseStunChance) {
        foe.stunMs = Math.max(foe.stunMs, u.curseStunMs);
      }
      if (u.curseShoveChance > 0 && foe.isHeadless && abilityRoll(sim, u) < 100 * u.curseShoveChance) {
        knockBackZombie(sim, foe);
      }
    }
  }
}

/** Is this zombie mid-swing on a move that cannot be interrupted?
 *
 *  GROUND TRUTH: `-[Actor fightAttack:]` (0x36d28) reads `cantInterrupt` off the attack
 *  variation rolled for the swing and sets `fightData.canInterrupt = !cantInterrupt`;
 *  `-[Actor doneAttacking:]` (0x37cd8) restores YES when the swing ends. `damageIn:` then
 *  refuses both the stun and the knockback while it is NO.
 *
 *  Attacks.json carries `cantInterrupt` on EXACTLY four attacks — ZombieBash, ZombieBashV2,
 *  ZombieExplode, ZombieExplodeV2 — which are precisely this sim's wind-up moves. So it is
 *  super armour on the activated big hits and nothing else: pay for a Smash or light a
 *  fuse and no enemy shoves you out of it. (It is also why the depth-damage penalty exempts
 *  states 31/32 — the same two moves; see COMBAT_STATS_RECOVERED.md.) */
export function uninterruptible(_sim: BattleSim, p: SimUnit): boolean {
  return !!p.windupKey && !!ACTIVATED_ABILITY[p.windupKey]?.cantInterrupt;
}

/** Knock a zombie back. GROUND TRUTH — `-[Actor damageIn:]` 0x3777a rolls the shove and
 *  `-[Actor knockBackBy:force:]` 0x37e68 applies it:
 *
 *      [victim knockBackBy: -(50 + arc4random() % 100) force: 5.0]
 *
 *  `knockBackBy:force:` then, for a ZombieActor only:
 *    * `setZombieToLastIndex` — pull it out of the army array and re-insert it just
 *      BEFORE the first zombie still in the back group, i.e. at the tail of the DEPLOYED
 *      block. Not the tail of the roster: it stays ahead of everyone yet to deploy.
 *    * unschedule `damageIn:` / `fightAttack:` / `attackSFXIn:` — the swing in flight is
 *      cancelled outright, it does not resume on landing.
 *    * nudge x by -1 and set state 10 if it was in melee, breaking the position ==
 *      destination equality `isInMeleeRange` tests.
 *    * `reorderZombies`, and (ZombieActor override) recompute `destinationPoint` from the
 *      NEW index — which is why the shove costs depth: a deeper band means a slot further
 *      back to walk to, softer hits and a slower swing.
 *
 *  The shove itself is a SLIDE, not a teleport: `knockBackPoint` is parked at
 *  `(x + distance, y)` and `-[Actor movementUpdate:]` moves the zombie toward it at
 *  `force * 60` px/s, clearing the point on arrival (see stepKnockBack). */
export function knockBackZombie(sim: BattleSim, p: SimUnit): boolean {
  // `damageIn:` gates BOTH the stun and the shove on `[fightData canInterrupt]` (0x37738)
  // and on `!invincible`. What writes `canInterrupt` was not pinned in this pass, so only
  // the narrowest reading is applied: a zombie already mid-shove is not shoved again.
  // Without it a fast knockback attacker re-parks the point every hit and its victim
  // never lands — which is a compounding buff the source's gate plainly exists to stop.
  if (p.knockBackSpeed > 0 || p.blastAirMs > 0) return false;
  // A shove sets "advance", so on a queued zombie it would force it onto the field.
  if (!sim.onField(p)) return false;
  p.windupKey = null;
  p.windupMs = 0;
  // Replay-safe stand-in for `arc4random() % 100`: the victim's id and the current tick
  // are both part of the deterministic transcript, so client and verifier roll alike.
  const roll = Math.floor(hash(stringSeed(p.id) + sim.elapsed * 0.37) * 100) % 100;
  const gapsPerSourcePoint = sim.engageDistance / SRC_MELEE_GAP;
  const dist = (SRC_KNOCKBACK_BASE + roll) * gapsPerSourcePoint;
  // The source lets a zombie be shoved anywhere; we floor it at the staging slot so it
  // cannot be driven back into the milling crowd it was released from. `min(p.x, …)`
  // keeps that floor from turning the shove into a shove FORWARD for a zombie that is
  // somehow already behind the slot.
  p.knockBackToX = Math.min(p.x, Math.max(CHARGE_X, p.x - dist));
  p.knockBackSpeed = SRC_KNOCKBACK_FORCE * 60 * gapsPerSourcePoint;
  p.formOrder = sim.releaseSeq++; // tail of the deployed block → deeper band
  p.frontPriority = false;
  p.inLine = false; // it is walking back in; it holds no place until it gets there
  p.state = "advance";
  p.timerMs = cycleMs(sim, p, null);
  return true;
}

/** Advance a live knockback slide. Returns true while the zombie is still being shoved,
 *  in which case it neither walks nor fights this step (source: `movementUpdate:` returns
 *  early, and a non-zero `knockBackPoint` makes `isInMeleeRange` false). */
export function stepKnockBack(sim: BattleSim, p: SimUnit, dtMs: number): boolean {
  let active = false;
  if (p.knockBackSpeed > 0) {
    const step = (p.knockBackSpeed * dtMs) / 1000;
    const dx = p.knockBackToX - p.x;
    if (Math.abs(dx) <= step) {
      p.x = p.knockBackToX;
      p.knockBackSpeed = 0;
    } else {
      p.x += Math.sign(dx) * step;
    }
    active = true;
  }
  if (p.blastAirMs > 0) {
    p.blastAirMs = Math.max(0, p.blastAirMs - dtMs);
    const progress = 1 - p.blastAirMs / Math.max(1, p.blastAirTotalMs);
    const lift = 4 * progress * (1 - progress);
    p.y = p.slotY - lift * p.blastAirHeight;
    if (p.blastAirMs === 0) {
      p.y = p.slotY;
      p.blastAirTotalMs = 0;
      p.blastAirHeight = 0;
      p.blastSpin = 0;
    } else {
      active = true;
    }
  }
  if (!active) return false;
  p.state = "advance";
  p.timerMs = cycleMs(sim, p, null);
  return true;
}

/** A PvP defender's swing procs, mirroring the attacker's: Double Strike's bonus strike,
 *  Random Stun (held for a second, unless the zombie is mid-move and cannot be
 *  interrupted), and Berserk's self-cost. Only ever reached by a unit that carries
 *  abilities on the enemy side, which no raid enemy does. */
export function defenderSwingProcs(sim: BattleSim, u: SimUnit, foe: SimUnit): void {
  const mult = outgoingMult(sim, u);
  if (u.abilities.includes("doubleStrike") && abilityRoll(sim, u) > 70 && foe.alive) {
    sim.dealEnemyDamage(foe, Math.max(1, Math.round(u.power * 0.25 * mult)));
    sim.attacksLanded++;
  }
  if (u.abilities.includes("stun") && abilityRoll(sim, u) > 95 && foe.alive && !uninterruptible(sim, foe)) {
    foe.stunMs = Math.max(foe.stunMs, 1000);
  }
  // `fromPlayer` false: its own side's blow, so its shield and Phase do not apply.
  if (u.abilities.includes("berserk") && u.alive) dealDamage(sim, u, berserkCost(sim, u), false);
}

/** The front of a PvP formation defense: the live line defender on the forward-most
 *  station. Support takes its share of blows aimed at this one. */
export function frontDefender(sim: BattleSim): SimUnit | null {
  let front: SimUnit | null = null;
  for (const e of sim.enemies) {
    if (!e.alive || e.isGarden || e.stationX === null) continue;
    if (e.state !== "hold" && e.state !== "fight") continue;
    if (!front || e.stationX < (front.stationX ?? Infinity)) front = e;
  }
  return front;
}

/** Rage: true while a holder is under RAGE_HP_FRAC of its Life (Life only; a shield is
 *  not Life). */
export function raging(_sim: BattleSim, u: SimUnit): boolean {
  return u.hp < u.maxHp * RAGE_HP_FRAC && u.abilities.includes("rage");
}

/** What one Berserk swing costs its swinger (see BERSERK_SELF_DRAIN_PER_SEC). */
export function berserkCost(_sim: BattleSim, u: SimUnit): number {
  return Math.max(1, Math.round(u.maxHp * BERSERK_SELF_DRAIN_PER_SEC * u.cooldownMs / 1000));
}

/** What this zombie's own damage is multiplied by: Berserk always, Rage while raging. */
export function outgoingMult(sim: BattleSim, u: SimUnit): number {
  let mult = 1;
  if (u.abilities.includes("berserk")) mult *= BERSERK_DAMAGE_MULT;
  if (raging(sim, u)) mult *= RAGE_DAMAGE_MULT;
  if (u.abilities.includes("herd")) mult *= herdMult(sim, u);
  return mult;
}

/** Herd: a tenth more damage for every OTHER reindeer of its own side out on the field. */
export function herdMult(sim: BattleSim, u: SimUnit): number {
  let others = 0;
  for (const q of sim.units) {
    if (q === u || q.team !== u.team || !q.alive || q.taken || !isReindeer(q.sourceKey)) continue;
    if (q.state === "advance" || q.state === "fight" || q.state === "hold") others++;
  }
  return 1 + HERD_DAMAGE_PER_REINDEER * others;
}

/** Naughty List: what a hit by `u` on this target is multiplied by. Every boss counts, an
 *  Epic Boss and a dual invasion's included: they are all flagged `isBoss`. */
export function bossMult(u: SimUnit, foe: SimUnit): number {
  return foe.isBoss && u.abilities.includes("naughtyList") ? NAUGHTY_BOSS_MULT : 1;
}

/** Stampede: each of the first STAMPEDE_HITS swings to land after deploying is tripled. */
export function takeStampede(u: SimUnit): number {
  if (u.stampedeHits <= 0) return 1;
  u.stampedeHits--;
  return STAMPEDE_MULT;
}

/** Shield Bar soaks a blow before Life; returns what is left of it. The soaked part is
 *  still published as damage taken, so the numbers read the whole hit. Healers never see
 *  the shield (they pick by Life), so a shielded zombie at full Life reads as full. */
export function absorbShield(_sim: BattleSim, foe: SimUnit, dmg: number): number {
  if (foe.shield <= 0 || dmg <= 0) return dmg;
  const soak = Math.min(foe.shield, dmg);
  foe.shield -= soak;
  foe.damageFxTaken += soak;
  return dmg - soak;
}

export function dealDamage(sim: BattleSim, foe: SimUnit, dmg: number, fromPlayer: boolean, shared = false) {
  if (foe.team === "player" && !fromPlayer && dmg > 0) {
    // Phase: nothing lands on it while the window is open.
    if (foe.phaseMs > 0) return;
    dmg = absorbShield(sim, foe, dmg);
    if (dmg <= 0) return;
  }
  // A PvP DEFENDER struck by the army: the same defensive abilities the attacking side
  // has. Gated on a formation defense (authored stations), which no raid has, so raids are
  // untouched. Not on the struck unit's own abilities: Support and Protect protect OTHERS.
  if (foe.team === "enemy" && fromPlayer && dmg > 0 && sim.authoredStations) {
    if (foe.phaseMs > 0) return;
    // Support: every defending holder takes a tenth of a blow aimed at the front defender.
    if (!shared && foe === frontDefender(sim)) {
      const share = dmg * SUPPORT_SHARE;
      for (const e of sim.enemies) {
        if (dmg <= 0) break;
        if (e === foe || !e.alive || !e.abilities.includes("support")) continue;
        if (e.state !== "hold" && e.state !== "fight") continue;
        const taken = Math.min(share, dmg);
        dmg -= taken;
        dealDamage(sim, e, taken, true, true);
      }
      if (dmg <= 0) return;
    }
    // Protect: folded into the defender's damageReduction when the defense was built.
    if (foe.damageReduction > 0) dmg = applyDamage(dmg, 0, Math.min(1, foe.damageReduction));
    dmg = absorbShield(sim, foe, dmg);
    if (dmg <= 0) return;
  }
  // A staggered captain takes more (raid 13): the payoff for breaking his charge.
  if (fromPlayer && foe.staggerMs > 0 && dmg > 0) dmg = Math.round(dmg * STAGGER_DAMAGE_MULT);
  // The ninja's retreat (raid 13, t9+): on the ground he cannot be taken below his retreat
  // line — he smokes back up to the perch instead, and stays there until the rest are down.
  if (foe === sim.boss && sim.ninjaDown && !sim.ninjaRetreated && sim.duel?.swapMs) {
    const floor = foe.maxHp * sim.duel.ninjaRetreatFrac;
    if (foe.hp - dmg <= floor) {
      if (dmg > 0) foe.damageFxTaken += Math.max(0, foe.hp - floor);
      foe.hp = Math.max(1, floor);
      sim.ninjaRetreated = true;
      duelSwap(sim, false);
      return;
    }
  }
  // Weakened (raid 12): the army's blows land lighter. Taps on a wall or on a converted
  // zombie are the player's own fingers, not the army's damage, so they are left alone.
  if (fromPlayer && sim.rulingFx.weaken !== 1 && dmg > 0 && foe.team === "enemy" &&
      !foe.isWall && !foe.isTurned) {
    dmg = Math.max(1, Math.round(dmg * sim.rulingFx.weaken));
  }
  // Publish the hit at its full post-mitigation size BEFORE the HP subtraction clamps
  // it. `hp` is what the fight runs on; `damageFxTaken` is what the numbers report.
  if (dmg > 0) foe.damageFxTaken += dmg;
  foe.hp -= dmg;
  if (foe.hp > 0) return;
  // PHASE (the Secret Boss Zombie): the first killing blow leaves it on 1 Life and out of
  // reach for PHASE_INVULN_MS, long enough for a healer to find it. Same choke point as
  // Unwrapped, and spent for good the same way.
  if (!foe.phaseUsed && foe.abilities.includes("phase")) {
    foe.phaseUsed = true;
    foe.hp = 1;
    foe.phaseMs = PHASE_INVULN_MS;
    foe.phaseFxSeq++;
    return;
  }
  // UNWRAPPED (the Mummy Zombie): the first killing blow of the fight leaves it standing
  // at half Life instead. Here, at the one choke point every death passes through, so no
  // damage path can skip it. Spent for good: Resurrect does not hand it back.
  if (!foe.unwrapUsed && foe.abilities.includes("unwrapped")) {
    foe.unwrapUsed = true;
    foe.hp = Math.max(1, Math.round(foe.maxHp * UNWRAP_HP_FRAC));
    foe.unwrapFxSeq++;
    foe.healFxSeq++;
    return;
  }
  foe.hp = 0;
  foe.alive = false;
  foe.state = "dead";
  if (foe.buddyId) deployMiniBuddy(sim, foe, null);
  if (foe.buddyCarrierId) {
    const carrier = sim.players.find((p) => p.id === foe.buddyCarrierId);
    if (carrier) carrier.buddyId = null;
    foe.buddyCarrierId = null;
  }
  // A fallen zombie joins the corpse backlog a Garden holder's Resurrect draws from.
  // It is NOT revived here: the source game polls `canRez` from the Garden's own
  // update, so the revive lands whenever a holder is next in a position to cast —
  // which may be long after this death, and may be a holder not yet deployed.
  if (foe.team === "player") {
    sim.fallen.push(foe.id);
    if (foe.abilities.includes("lastLaugh")) lastLaugh(sim, foe);
    return;
  }
  // A fallen PvP defender joins its own side's corpse backlog (a defending Resurrect draws
  // on it) and sets off its Treat. Keyed on the defense having stations, not this unit:
  // the brute's perch is cleared when it climbs down. No raid authors a station.
  if (sim.authoredStations) {
    sim.fallenDefenders.push(foe.id);
    if (foe.abilities.includes("lastLaugh")) lastLaugh(sim, foe);
  }
  // A pixel zombie broken open hands its captive back. Done HERE rather than in
  // `tapTurned` so it cannot be bypassed: this is the one choke point every death goes
  // through, and a captive stranded by some other damage path would sit `taken` with
  // nothing left on the field able to release it.
  if (foe.isTurned) {
    releaseTurned(sim, foe);
    return; // …and it is not wave population, so it does not gate the next emergence.
  }
  // The bozo stack broken open: everyone standing in it comes back (raid 14).
  if (foe.isBozoStack) {
    freeBozos(sim, foe, 0);
    return;
  }
  // Volatile Remains (Endless curse): a blast where the enemy fell, not a team-wide hit.
  // It used to strike every living zombie, including the ones still queued to deploy, so
  // one pop took a quarter of the team bar off bodies no healer could reach (player
  // report, 2026-11-11). Now only zombies out on the field and within reach of the body:
  // the front line and the band behind it. Gardens at their station stay clear.
  if (foe.deathExplosion && abilityRoll(sim, foe) < foe.deathExplosion.chance * 100) {
    const reach = sim.engageDistance + DEATH_BLAST_REACH;
    for (const player of sim.players) {
      if (!player.alive || player.taken || !sim.onField(player)) continue;
      if (Math.abs(player.x - foe.x) > reach) continue;
      dealDamage(sim, player, Math.max(1, Math.round(player.maxHp * foe.deathExplosion.damagePercent / 100)), false);
    }
  }
  // Only an enemy reaches here. A downed one opens the gate for the next to emerge.
  if (fromPlayer) sim.emergeCooldown = ENEMY_EMERGE_GAP_MS;
}

/** LAST LAUGH (JackoZombie): it falls, and every zombie still standing heals a fifth of
 *  its Life — deployed or still waiting, since the waiting ones are part of the army too
 *  (they are at full Life anyway). Fires on ANY death, its own Explode included, which
 *  is what makes the fuse a planned sacrifice rather than just a blast. */
export function lastLaugh(sim: BattleSim, fallen: SimUnit): void {
  fallen.lastLaughFxSeq++;
  for (const p of fallen.team === "player" ? sim.players : sim.enemies) {
    if (!p.alive || p.taken || p.hp >= p.maxHp) continue;
    p.hp = Math.min(p.maxHp, p.hp + Math.max(1, Math.round(p.maxHp * LAST_LAUGH_HEAL_FRAC * fallen.healMult)));
    p.healFxSeq++;
  }
}

/** Resurrect is automatic and one-use. A living Garden holder revives the
 *  defeated zombie at full Life and sends it back into formation. */
export function resurrect(sim: BattleSim, healer: SimUnit, defeated: SimUnit): void {
  spendResurrect(sim, healer);
  const slot = sim.fallen.indexOf(defeated.id);
  if (slot >= 0) sim.fallen.splice(slot, 1);
  defeated.alive = true;
  defeated.hp = defeated.maxHp;
  defeated.state = "advance";
  defeated.teleportPending = defeated.abilities.includes("teleport");
  defeated.x = CHARGE_X;
  // Stale until the next formation pass; a Teleport holder must not jump to it.
  if (defeated.teleportPending) defeated.slotX = CHARGE_X;
  defeated.y = CENTER_Y;
  defeated.prevX = defeated.x;
  defeated.prevY = defeated.y;
  // Death gives the slot up, so resurrection is a fresh arrival at the tail just like
  // knockback. Headless is the one exception to where that arrival is displayed: every
  // incoming Headless pushes to position zero, including one arriving via resurrection
  // — but only once it has walked back up. It holds no place in the line on the way
  // (`inLine`), so the row does not step back to leave its spot open for the seven
  // seconds a slow Headless takes to cross the field.
  defeated.formOrder = sim.releaseSeq++;
  defeated.frontPriority = defeated.isHeadless;
  defeated.inLine = false;
  // Sent back to the charge slot means sent back BEHIND anything standing mid-lane —
  // the alien boss's abductee, or a boss wall. `passedBlockers` records "already ahead of
  // that blocker when it appeared", and a corpse carried back to x=CHARGE_X plainly is
  // not: leaving it latched let a revived zombie walk straight through the abductee it
  // had marched past in its first life and never trade a blow with it. It re-enters the
  // lane like any other zombie, so it re-earns the latch (or fights the blocker).
  //
  // ANY backwards carry is this same case, not just a revive — a teleport that throws the
  // line back down the lane has to clear this too, or half the army walks through a wall
  // it is standing behind.
  defeated.passedBlockers = [];
  defeated.timerMs = cycleMs(sim, defeated, null);
  defeated.windupKey = null;
  defeated.windupMs = 0;
  defeated.sleighing = false;
  defeated.stunMs = 0;
  defeated.burnMs = 0; // whatever it died of, it does not come back still alight
  defeated.dotMs = 0;
  defeated.oneShotProtectionUsed = false;
  // GROUND TRUTH (`-[ZombieActorGarden ressurectZombie:]` 0x7d3c2-0x7d436): the revived
  // actor's whole `abilityList` is walked and EVERY ability carrying `consumable` is
  // handed `setConsumed:YES` — and `-[ZFActorAbility isUseable]` (0x9cafc) refuses a
  // consumed ability outright. So a zombie comes back ALIVE but SPENT: it can never
  // light a second fuse, and a revived Garden holder can never pay the revive forward
  // (which is what stops two holders reviving each other for the rest of the fight).
  // The consumable set is exactly the four one-use abilities (`ZFActorActivatedAbility
  // initWithTag:` writes the flag for tags 29/30/35/36) — Resurrect, Mini Buddy,
  // Explode, Explode Ver.2 — which is `useOnce` here plus the Resurrect latch.
  //
  // It is UNCONDITIONAL: a move the zombie never got round to using is spent too, so a
  // bomber cut down before it lit its fuse comes back without one. Coming back at all is
  // the reward; coming back armed is not.
  //
  // Read BEFORE the abilities are marked: a zombie that spent Explode and is standing
  // here as a casualty is, by definition, the one that blew itself up. That combination —
  // a Garden holder pulling a Small zombie back out of its own blast — is the
  // "Recycled" achievement, and this is the only moment it is observable.
  const exploded = defeated.usedAbilities.some((k) => k === "explode" || k === "explodeV2");
  sim.feats.resurrections.push({ exploded });
  for (const key of defeated.abilities) {
    if (ACTIVATED_ABILITY[key]?.useOnce && !defeated.usedAbilities.includes(key)) {
      defeated.usedAbilities.push(key);
    }
  }
  if (resurrectCharges(defeated.abilities)) defeated.resurrectUsed = true;
  defeated.healFxSeq++;
  defeated.reviveFxSeq++;
}

/** Apply an ordinary enemy hit through the recovered player-zombie one-shot floor. */
export function dealEnemyDamage(sim: BattleSim, foe: SimUnit, dmg: number, shared = false) {
  if (foe.team === "player" && foe.phaseMs > 0) return;
  // Support (the Mega Boss Zombie): every holder on the field takes SUPPORT_SHARE of the
  // ORIGINAL blow aimed at the front zombie (two holders take a tenth each, not a tenth and
  // then a tenth of the rest), through its own mitigation. Split before the raid's damage
  // multipliers, which each share then picks up on its own way through. Ten holders would
  // share out the whole blow, and the front takes nothing.
  if (!shared && foe.team === "player" && !foe.isGarden && foe.lineupIndex === 0 && dmg > 0) {
    const share = dmg * SUPPORT_SHARE;
    for (const p of sim.players) {
      if (dmg <= 0) break;
      if (p === foe || !p.alive || p.taken || !p.abilities.includes("support")) continue;
      if (p.state !== "advance" && p.state !== "fight") continue;
      const taken = Math.min(share, dmg);
      dmg -= taken;
      sim.dealEnemyDamage(p, taken, true);
    }
    if (dmg <= 0) return;
  }
  // Emboldened (raid 12): everything the enemy lands on a zombie lands harder.
  if (foe.team === "player" && sim.rulingFx.embolden !== 1) dmg *= sim.rulingFx.embolden;
  // Do or Die: every blow on a zombie lands at DO_OR_DIE_DAMAGE — swings, throws, the
  // Count's slam, burns — on top of the doubled swing rate, so ~4x the damage a second.
  if (foe.team === "player" && sim.doOrDie) dmg *= DO_OR_DIE_DAMAGE;
  // Team Block adds 20% per carrier whose one-second window is live, up to 100%.
  // Protect remains additive, with the combined reduction capped below.
  const blockers = sim.players.filter((p) => p.alive && p.blockMs > 0).length;
  const blockReduction = Math.min(1, blockers * 0.2);
  const reduction = foe.team === "player"
    ? Math.min(1, (foe.damageReduction ?? 0) + blockReduction)
    : 0;
  const applied = foe.team === "player"
    ? absorbShield(sim, foe, applyDamage(dmg, 0, reduction))
    : applyDamage(dmg, 0, reduction);
  if (
    applied > 0 &&
    foe.team === "player" &&
    foe.alive &&
    !foe.oneShotProtectionUsed &&
    foe.hp > 1 &&
    (foe.hp - applied) / foe.maxHp < ONE_SHOT_FLOOR
  ) {
    // The latch spares the zombie but does not soften the blow: the number still
    // reads the whole hit. This branch bypasses `dealDamage`, so it publishes itself.
    foe.damageFxTaken += applied;
    foe.hp = 1;
    foe.oneShotProtectionUsed = true;
    return;
  }
  dealDamage(sim, foe, applied, false);
}

/** Burn down one tick of `pixelFire`. The RATE is ground truth — `damage:
 *  hitPointsTotal/20 × dt`, 5 % of max HP a second, through the normal damage path so
 *  armour, damage reduction and the one-shot floor all apply. The DURATION is ours (see
 *  PIXEL_FIRE_BURN_MS): the shipped game's burn lasts a single frame.
 *
 *  Costed against the tick actually taken rather than a fixed frame, so a 50 ms sim step
 *  and a 16 ms one remove the same HP per second of burn. */
/** Tick a gout burn (ruleset 92): flat damage per Ms through the ordinary damage path, so
 *  armour, Protect and the rest apply. No panic and no tapping, unlike pixelFire. */
export function stepDot(sim: BattleSim, p: SimUnit, dtMs: number) {
  if (p.dotMs <= 0) return;
  const burnt = Math.min(p.dotMs, dtMs);
  p.dotMs -= dtMs;
  if (p.dotMs <= 0) { p.dotMs = 0; }
  sim.dealEnemyDamage(p, p.dotPerMs * burnt);
  p.struckThisTick = true;
}

export function frontAreaReach(sim: BattleSim): number {
  return sim.engageDistance + DEATH_BLAST_REACH;
}

/** Deployed zombies within `reach` of an enemy standing at the front (gout, shield slam). */
export function frontAreaPlayers(sim: BattleSim, e: SimUnit, reach: number): SimUnit[] {
  return sim.players.filter((p) => p.alive && !p.taken && sim.onField(p) && Math.abs(p.x - e.x) <= reach);
}

export function stepBurn(sim: BattleSim, p: SimUnit, dtMs: number) {
  if (p.burnMs <= 0) return;
  const burnt = Math.min(p.burnMs, dtMs);
  p.burnMs -= dtMs;
  if (p.burnMs <= 0) {
    p.burnMs = 0;
    p.burnWalk = false;
    p.timerMs = cycleMs(sim, p, null); // it comes out of the fire mid-swing, not primed
  }
  sim.dealEnemyDamage(p, (p.maxHp * BURN_MAX_HP_FRACTION_PER_SEC * burnt) / 1000);
  p.struckThisTick = true;
}

/** A burning zombie's panic walk: back and forth over PIXEL_FIRE_PACE_REACH either side
 *  of wherever the fire caught it, turning at each end. It covers no ground and reaches
 *  no formation slot — that is the point of being on fire. */
export function pacePanicked(_sim: BattleSim, p: SimUnit, dtMs: number) {
  p.x += (p.burnDir * PIXEL_FIRE_PACE_SPEED * dtMs) / 1000;
  if (p.burnDir < 0 && p.x <= p.burnAnchorX - PIXEL_FIRE_PACE_REACH) {
    p.x = p.burnAnchorX - PIXEL_FIRE_PACE_REACH;
    p.burnDir = 1;
  } else if (p.burnDir > 0 && p.x >= p.burnAnchorX + PIXEL_FIRE_PACE_REACH) {
    p.x = p.burnAnchorX + PIXEL_FIRE_PACE_REACH;
    p.burnDir = -1;
  }
  p.y = p.slotY;
}

/** Stun an enemy — the ONE way the player's side does it, so the pirate captain's poise
 *  bar can intercept every source with the value that source is worth.
 *
 *  `source` is the ability key behind the stun (POISE_CONTRIBUTION). While he is winding
 *  up a charge the stun does NOT land: it goes into the bar instead, and filling the bar
 *  is what stops him. That swap is the whole mechanic — a stun that both froze him and
 *  filled the bar would be the off switch poise exists to remove. */
export function stunEnemy(sim: BattleSim, foe: SimUnit, ms: number, source: string, by: SimUnit | null = null) {
  if (!foe.alive) return;
  // Immunity (raid 12): no stun lands, and none feeds a bar either.
  if (sim.rulingFx.immune) return;
  // Endless: fully resistant is the same immunity, partly resistant shortens it below.
  const resisted = 1 - foe.stunResist;
  if (resisted <= 0) return;
  // The counter (raid 13, t5+): the ninja boss turns a stun round, doubled, onto the zombie
  // that threw it. Passive procs included — that is the tax on a stun army hitting him.
  const counter = sim.duel?.counterStunMult ?? 0;
  if (counter > 0 && foe.isBoss && by && by.alive) {
    by.stunMs = Math.max(by.stunMs, ms * counter);
    by.struckThisTick = true;
    return;
  }
  if (foe.chargeMs > 0 && foe.chargeCfg?.interruptible) {
    // Video Games moves (ruleset 92): a stun mid-wind-up STOPS the move outright and then
    // lands as an ordinary stun. The next wind-up waits out the full rest.
    foe.chargeMs = 0;
    foe.chargeFrac = 0;
    foe.poise = 0;
    foe.chargeRestMs = foe.chargeCfg.recoveryMs;
    foe.chargeBreakSeq++;
  } else if (foe.chargeMs > 0) {
    const gain = poiseFor(source) * resisted;
    if (gain > 0) {
      const threshold = foe.chargeCfg?.poiseThreshold ?? POISE_THRESHOLD;
      foe.poise = Math.min(threshold, foe.poise + gain);
      if (foe.poise >= threshold) breakCharge(sim, foe);
    }
    return;
  }
  foe.stunMs = Math.max(foe.stunMs, ms * resisted);
}
