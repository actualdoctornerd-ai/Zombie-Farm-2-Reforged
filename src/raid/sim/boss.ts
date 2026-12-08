// The boss: throws, wall summons, enrage, the action budget, magic and specials, and
// spawning enemies. Split out of BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import type { BossActionChoice, BossSpecial, CombatUnit } from "../types";
import { ALIEN_LASER_DAMAGE } from "../combatStats";
import { ABDUCTEE_WALL_GAP, dexTaxedInterval } from "../dualInvasion";
import { PIXEL_FIRE_BURN_MS } from "../videoGameStage";
import {
  ALIEN_LASER_SPRITE, CENTER_Y, DEATH_BLAST_REACH, DO_OR_DIE_HASTE, ENRAGE_DMG_MULT,
  ENRAGE_SPECIAL_MULT, ENRAGE_THROW_MULT, FIELD_W, LASER_MUZZLE_A, LASER_MUZZLE_B, SUMMON_SPAWN_X,
  TELEKINESIS_STUN_MS, THROW_WINDUP_MS, clamp, hash, stringSeed,
} from "./constants";
import { toSim, weightedPick } from "./units";
import type { SimUnit } from "./units";
import { deployedDex, throwTarget, laserTarget, anyAlive, cycleMs } from "./targeting";
import { uninterruptible, knockBackZombie, dealDamage } from "./combat";
import { launchToBack } from "./deploy";

export function bossThrowSwing(sim: BattleSim, windowMs = THROW_WINDUP_MS, visualLeadMs = 0): number | null {
  if (!sim.bossThrow || !sim.boss || !sim.boss.alive || sim.boss.state !== "structure") {
    return null;
  }
  if (isCastingWall(sim)) return null;
  if (sim.nextAction?.kind !== "throw") return null; // a special is up next — arm rests
  if (!throwTarget(sim)) return null; // empty lane → arm rests
  const visualTimer = Math.max(0, sim.actionCd - visualLeadMs);
  if (visualTimer > windowMs) return 0;
  return clamp(1 - visualTimer / windowMs, 0, 1);
}

export function isCastingWall(sim: BattleSim): boolean {
  return sim.pendingSpecial?.name === "wall";
}

export function bossWallSummonProgress(sim: BattleSim): number | null {
  const sp = sim.pendingSpecial;
  if (!sp || sp.name !== "wall") return null;
  return clamp(1 - sim.specialCast / Math.max(1, sp.castMs), 0, 1);
}

/** Whether the boss is "active" (able to throw / cast specials): alive and either
 *  perched on its structure or fighting on the ground (not descending/queued). */
export function bossActive(sim: BattleSim): boolean {
  const b = sim.boss;
  return !!b && b.alive && (b.state === "structure" || b.state === "hold" || b.state === "fight");
}

/** Round countdown → enrage. When the timer expires the boss enrages once: throws
 *  come faster, specials recover faster, and its melee hits harder. */
export function stepEnrage(sim: BattleSim, dtMs: number) {
  if (sim._enraged || !sim.boss || !sim.boss.alive) return;
  sim.roundLeft -= dtMs;
  if (sim.roundLeft > 0) return;
  if (sim.escapeOnRoundEnd) {
    sim.roundLeft = 0;
    sim.escaped = true;
    sim.finished = true;
    return;
  }
  sim._enraged = true;
  if (sim.bossThrow) sim.bossThrow.intervalMs *= ENRAGE_THROW_MULT;
  sim.boss.damage = Math.max(1, Math.round(sim.boss.damage * ENRAGE_DMG_MULT));
}

/** Boss action scheduler — GROUND TRUTH (`CivilianActorFight bossUpdate:` 0x67e8c).
 *  When the boss's action cooldown expires it makes ONE weighted roll over its whole
 *  `bossActions` list (`rollAgainstFrequencyInArray:`) and dispatches on the chosen
 *  action's name: `throw` launches a projectile and recovers for the raid's
 *  `throwSpeed`; every other action winds up for its `castTime` and then recovers for
 *  its `cooldownTime`. Throws therefore COMPETE with specials for the same slot —
 *  a boss whose list is all throws (most of them) tosses on a plain interval, while
 *  the Robot BrainBot (75 % throws) and the Video Games boss (27 %) throw
 *  proportionally less because their specials consume the budget.
 *
 *  The next action is rolled as soon as the previous one resolves so the renderer can
 *  telegraph it (`bossThrowSwing` only winds the arm when a throw is actually next). */
export function stepBossActions(sim: BattleSim, dtMs: number) {
  if (!sim.actions.length || !bossActive(sim) || !anyAlive(sim, sim.players)) return;
  // Frozen by Medusa: everything it was doing simply waits.
  if (sim.bossFreezeMs > 0) return;
  // In Endless a stun interrupts him: a move mid-cast is lost, and he acts again once free.
  if (sim.endlessMechanics && sim.boss && sim.boss.stunMs > 0) {
    if (sim.pendingSpecial) {
      sim.actionCd = Math.max(300, sim.pendingSpecial.cooldownMs);
      sim.pendingSpecial = null;
      sim.boss.chargeFrac = 0;
      rollNextAction(sim);
    }
    return;
  }
  // A special that is already winding up owns the boss until it lands.
  if (sim.pendingSpecial) {
    sim.specialCast -= dtMs;
    if (sim.pendingSpecial.name === "launch" && sim.boss) {
      sim.boss.chargeFrac = 1 - Math.max(0, sim.specialCast) / Math.max(1, sim.pendingSpecial.castMs);
    }
    if (sim.specialCast <= 0) {
      const sp = sim.pendingSpecial;
      runSpecial(sim, sp);
      sim.pendingSpecial = null;
      sim.actionCd = Math.max(300, sp.cooldownMs * (sim._enraged ? ENRAGE_SPECIAL_MULT : 1));
      rollNextAction(sim);
    }
    return;
  }
  const next = sim.nextAction;
  if (!next) return;
  // Once the boss is off its perch it has no action budget at all (see bossCanAct), so
  // let the slot rest instead of re-rolling it every tick for the rest of the fight.
  // A cast ALREADY in flight is deliberately left to land above: the source arms those
  // through `schedule:interval:`, which fires whatever state the boss has moved on to.
  if (!bossCanAct(sim)) return;
  // A throw waiting on an empty lane parks its timer at the full wind-up instead of
  // running out (ruleset 39). The old pin-at-zero released the projectile on the very
  // tick a target first appeared — so the first throw of every fight, and every throw
  // after a line wipe, fired with no arm-swing at all. Parked here, the moment a
  // zombie enters the lane the timer runs THROW_WINDUP_MS down to release, which is
  // exactly the window bossThrowSwing() animates over. Checked before the decrement
  // (not at expiry) so a lane that empties mid-wind-up re-parks the timer too.
  if (next.kind === "throw" && sim.actionCd <= THROW_WINDUP_MS && !throwTarget(sim)) {
    sim.actionCd = THROW_WINDUP_MS;
    return;
  }
  // Do or Die: the boss's action clock runs fast, so it throws twice as often.
  sim.actionCd -= sim.doOrDie ? dtMs * DO_OR_DIE_HASTE : dtMs;
  if (sim.actionCd > 0) return;
  // The source checks each action's `allowedTo…` gate AFTER the roll but BEFORE arming
  // any timer, so an action it cannot perform right now (a second wall, an exhausted
  // summon) costs nothing — it simply re-rolls on the next tick instead of burning the
  // slot on a no-op cast.
  if (!canPerform(sim, next)) {
    rollNextAction(sim);
    return;
  }
  if (next.kind === "throw") {
    const target = throwTarget(sim);
    if (!target) {
      // Unreachable at the fixed 50 ms tick (the empty-lane park above catches the
      // timer long before expiry) — kept as the same hold for safety at any dt.
      sim.actionCd = THROW_WINDUP_MS;
      return;
    }
    sim.launchProjectile(target, next.option.damage, next.option.sprite, next.option.spriteSize);
    sim.throwCount++;
    // The dex tax (raid 13): the wait until the NEXT throw is re-derived from the army
    // that is on the field right now, so it tightens as the player commits more of it.
    // Off everywhere else, and below t3 — the authored interval stands.
    sim.actionCd = sim.duel?.dexTax
      ? dexTaxedInterval(sim.bossThrow!.intervalMs, deployedDex(sim))
      : sim.bossThrow!.intervalMs;
    rollNextAction(sim);
    return;
  }
  // A special: wind up now, resolve when the cast completes (above).
  sim.pendingSpecial = next.special;
  sim.specialCast = Math.max(0, next.special.castMs);
  if (next.special.name === "galacticBlast") {
    if (sim.boss) {
      sim.bossSpecialEffects.push({
        name: "galacticBeamCharge",
        x: Math.min(FIELD_W - 20, sim.boss.x + 95),
        y: CENTER_Y,
      });
    }
  }
}

/** Is the boss in its action posture at all?
 *
 *  GROUND TRUTH: `-[CivilianActorFight bossUpdate:]` (0x67b40) opens with
 *  `if (state - 15 > 12) goto civilianUpdate`, and inside that 15..27 window the action
 *  ROLL lives only in the state-19 arm. A boss that has finished its descent is in
 *  state 9 — below the window — so it drops straight through to `civilianUpdate` and
 *  has NO specials at all: no laser, no summon, no wall, no throw. It just swings.
 *
 *  An Epic Boss is the one exception, and only because it has no perch to be gated on:
 *  it falls onto the lane instead of occupying a state-19 phase, so it keeps its
 *  actions once it has landed. */
/** Zedzox's magic (Video Games boss, ruleset 92; CombatUnit.magic). Its own clock beside the
 *  boss's ordinary actions, which he keeps: only while he is up on his perch with zombies on
 *  the field, every `everyMs` he charges for `castMs` (glowing, chargeFrac) and then casts
 *  one of two spells, picked by a deterministic hash of how many he has cast:
 *    - the BEAM sweeps over `beamSweepMs` from the front of the army to the very back, the
 *      Gardens' station included, hitting each zombie once for `beamDamage` and a stun;
 *    - the FIREBALL is lobbed onto the front group (the front line and the band behind it)
 *      for `blastDamage` each, sending every one of them flying (galacticBlast's knock).
 *  Medusa's freeze pauses it, and it stops the moment he comes down to fight. */
export function stepBossMagic(sim: BattleSim, dtMs: number) {
  const boss = sim.boss;
  const cfg = boss?.magicCfg;
  if (!boss || !cfg) return;
  if (sim.bossFreezeMs > 0) return;
  // A beam already sweeping finishes even if the last target walks off it.
  if (boss.magicSweepMs > 0) {
    boss.magicSweepMs = Math.max(0, boss.magicSweepMs - dtMs);
    const onField = sim.players.filter((p) => p.alive && !p.taken && sim.onField(p));
    if (onField.length) {
      const front = Math.max(...onField.map((p) => p.x));
      const back = Math.min(...onField.map((p) => p.x));
      const f = cfg.beamSweepMs > 0 ? 1 - boss.magicSweepMs / cfg.beamSweepMs : 1;
      const sweepX = front - (front - back) * f;
      for (const p of onField) {
        if (p.x < sweepX - 0.5 || boss.magicHit.includes(p.id)) continue;
        boss.magicHit.push(p.id);
        sim.dealEnemyDamage(p, cfg.beamDamage);
        p.struckThisTick = true;
        if (p.alive && cfg.beamStunMs > 0 && !uninterruptible(sim, p)) p.stunMs = Math.max(p.stunMs, cfg.beamStunMs);
      }
    }
    if (boss.magicSweepMs <= 0) { boss.magicKind = 0; boss.magicHit = []; }
    return;
  }
  const canCast = bossCanAct(sim) && boss.state === "structure" &&
    sim.players.some((p) => p.alive && !p.taken && sim.onField(p));
  if (boss.magicCastMs > 0) {
    if (!canCast) { boss.magicCastMs = 0; boss.magicKind = 0; boss.chargeFrac = 0; return; }
    boss.magicCastMs = Math.max(0, boss.magicCastMs - dtMs);
    boss.chargeFrac = cfg.castMs > 0 ? 1 - boss.magicCastMs / cfg.castMs : 1;
    if (boss.magicCastMs > 0) return;
    boss.chargeFrac = 0;
    boss.magicSeq++;
    boss.magicCdMs = Math.max(0, cfg.everyMs - cfg.castMs);
    if (boss.magicKind === 1) {
      boss.magicSweepMs = Math.max(1, cfg.beamSweepMs);
      boss.magicHit = [];
      sim.bossSpecialEffects.push({ name: "zedzoxBeam", x: boss.x, y: boss.y });
      return;
    }
    // The fireball, lobbed onto the front group.
    const reach = sim.engageDistance + DEATH_BLAST_REACH;
    const lead = frontFighter(sim);
    const victims = lead
      ? sim.players.filter((p) => p.alive && !p.taken && sim.onField(p) && lead.x - p.x <= reach)
      : [];
    if (lead) sim.bossSpecialEffects.push({ name: "zedzoxFireball", x: lead.x, y: lead.y });
    for (const v of victims) {
      sim.dealEnemyDamage(v, cfg.blastDamage);
      v.struckThisTick = true;
      if (v.alive && knockBackZombie(sim, v)) {
        const airMs = v.isHeadless ? 1650 : 900;
        v.blastAirMs = airMs;
        v.blastAirTotalMs = airMs;
        v.blastAirHeight = v.isHeadless ? 108 : 84;
        v.blastSpin = (stringSeed(v.id) & 1) === 0 ? 1 : -1;
      }
    }
    boss.magicKind = 0;
    return;
  }
  if (!canCast) return;
  if (boss.magicCdMs > 0) { boss.magicCdMs = Math.max(0, boss.magicCdMs - dtMs); return; }
  // Start a charge. A fresh salt pair (61/7) so the pick is independent of every other hash.
  boss.magicKind = hash(boss.magicCount * 61 + 7) < 0.5 ? 1 : 2;
  boss.magicCount++;
  boss.magicCastMs = cfg.castMs;
  sim.bossSpecialEffects.push({ name: boss.magicKind === 1 ? "zedzoxBeamCharge" : "zedzoxFireballCharge", x: boss.x, y: boss.y });
}

export function bossCanAct(sim: BattleSim): boolean {
  if (!sim.boss || !sim.boss.alive) return false;
  // The retreated ninja (raid 13, t9+) sits up top and does nothing until the rest are down.
  if (sim.ninjaRetreated) return false;
  if (sim.bossFallsFromSky) return sim.boss.state !== "falling";
  return sim.boss.state === "structure";
}

/** The source's per-action `allowedTo…` gates: a wall while one already stands and a
 *  summon while the last abductee still lives are refused, and the boss picks again
 *  rather than casting a no-op. Everything else is performable while it is up top. */
export function canPerform(sim: BattleSim, action: BossActionChoice): boolean {
  // EVERY action is gated on the boss still being on its perch, not just throws. Doing
  // this as "un-performable" rather than "wait" matters: otherwise a pre-rolled action
  // would sit in the slot forever once the boss descends.
  if (!bossCanAct(sim)) return false;
  if (action.kind === "throw") return !!sim.bossThrow;
  if (action.kind !== "special") return true;
  if (action.special.name === "wall") {
    const wt = sim.wallTemplate;
    return !!wt && !sim.enemies.some((e) => e.alive && e.sourceKey === wt.sourceKey);
  }
  if (action.special.name === "summonBoss") {
    // `allowedToSummonBoss` (0x5eda4): a non-empty list, and `bossWall` empty — the
    // summoned actor is parked there, so only one abductee lives at a time.
    return (
      !!sim.summonCfg &&
      sim.summonQueue.length > 0 &&
      !sim.enemies.some((e) => e.alive && e.isSummon)
    );
  }
  if (action.special.name === "turnZombie") {
    // Same shape as `allowedToSummonBoss`: one converted zombie stands at a time, and
    // there has to be a front fighter to convert. Refusing costs the boss nothing — it
    // re-rolls — so an army with nobody deployed yet is not quietly given a free pass.
    return (
      !!sim.turnedTemplate &&
      !sim.enemies.some((e) => e.alive && e.isTurned) &&
      !!frontFighter(sim)
    );
  }
  if (action.special.name === "alienLaser") {
    // `ZFFightMan allowedToShootBullet` walks `zombies` and refuses the shot unless at
    // least one is ENGAGED (`isInMeleeRange`, or one of the special-attack states). With
    // the lane empty of fighters the saucer holds its fire — it never snipes the crowd
    // still walking up. See laserTarget().
    return !!laserTarget(sim);
  }
  return true;
}

/** Roll the next action from the merged budget (deterministic — no RNG). */
export function rollNextAction(sim: BattleSim) {
  sim.nextAction = weightedPick(sim.actions, sim.actionCount, 0x51ec1a1);
  if (sim.nextAction) sim.actionCount++;
}

/** Merge the boss's throw options and specials into one weighted table, exactly the
 *  `bossActions` array the source rolls against: each throwable debris keeps its own
 *  authored frequency alongside each special's. */
export function buildActionBudget(sim: BattleSim): BossActionChoice[] {
  const out: BossActionChoice[] = [];
  if (sim.boss && sim.bossThrow) {
    for (const option of sim.bossThrow.options) {
      out.push({ kind: "throw", weight: option.weight, option, special: null as never });
    }
  }
  for (const special of sim.specials) {
    out.push({ kind: "special", weight: special.weight, special, option: null as never });
  }
  return out;
}

/** Land a boss special. Effects that need spawned entities (summonBoss, wall) go
 *  through spawnEnemy; both are capped so the fight still resolves. */
export function runSpecial(sim: BattleSim, sp: BossSpecial) {
  switch (sp.name) {
    case "launch": {
      if (sim.boss) sim.boss.chargeFrac = 0;
      // The front `targets` deployed zombies (Endless: four), front-most first.
      const targets = sim.players
        .filter((p) => p.alive && !p.taken && sim.onField(p))
        .sort((a, b) => b.x - a.x || a.formOrder - b.formOrder)
        .slice(0, Math.max(1, sp.targets ?? 1));
      for (const target of targets) {
        sim.dealEnemyDamage(target, sp.damage);
        launchToBack(sim, target);
      }
      break;
    }
    case "alienLaser": {
      // Flat 200 per bolt — a hard constant in the source, not a stat-derived value
      // (`AlienStageBullet collidedWith:` passes the immediate 200.0f to `damage:`).
      // The saucer has TWO guns and picks between them 50/50 every shot
      // (`AlienStageActor createBullet`: a `(arc4random()%100)/100 < 0.5` roll chooses
      // (-55,+2) or (+5,-5) off the boss, in the source's 480x320 stage points).
      const target = laserTarget(sim);
      if (target) {
        const muzzle = hash(sim.actionCount * 11 + 3) < 0.5 ? LASER_MUZZLE_A : LASER_MUZZLE_B;
        sim.launchProjectile(target, sp.damage || ALIEN_LASER_DAMAGE, ALIEN_LASER_SPRITE, 20, {
          straight: true,
          originDx: muzzle.dx,
          originDy: muzzle.dy,
        });
      }
      break;
    }
    case "pixelFire": {
      // Source (`ZFFightMan pixelFire`): picks ONE random eligible zombie and calls
      // `setOnFire`. The target selection is ground truth and unchanged; what the fire
      // then DOES is a deliberate divergence.
      //
      // Recovered, the burn lasts exactly one frame — `setOnFire` sets the zombie's
      // destination to its own current position, so the burning state ticks once, finds
      // it has already arrived, and leaves. ~0.08 % of max HP: Zedzox's headline special
      // was worth about two damage. We ship the burn it is plainly reaching for instead
      // (PIXEL_FIRE_BURN_MS at the recovered 5 %/s), and give the player the answer the
      // one-frame version never needed: tap it out. See raid/videoGameStage.ts.
      const eligible = sim.players.filter(
        (p) => p.alive && !p.taken && !p.burnMs && (p.state === "advance" || p.state === "fight")
      );
      const victim = eligible.length
        ? eligible[Math.floor(hash(sim.actionCount * 7 + 5) * eligible.length) % eligible.length]
        : null;
      if (victim) {
        victim.windupKey = null; // the cancelled swing (this half IS ground truth)
        victim.windupMs = 0;
        victim.timerMs = cycleMs(sim, victim, null);
        victim.burnMs = PIXEL_FIRE_BURN_MS;
        victim.burnAnchorX = victim.x;
        // Panic AWAY from the enemy first, so the fire visibly breaks the front line
        // rather than shoving the zombie further into it.
        victim.burnDir = -1;
        victim.struckThisTick = true;
      }
      break;
    }
    case "turnZombie": {
      // Zedzox turns a zombie against you. This USED to be modelled as
      // `dealDamage(victim, victim.hp)` — the front zombie simply evaporated, with no
      // projectile, no animation and no attacker anywhere near it, and went down as a
      // permanent casualty. That is the "zombies die suddenly for no reason" players
      // reported on this invasion, and it was never what the action does: the source
      // name, the wiki text and an authored-but-unspawnable `VideoGameStageZombieActor`
      // all say CONVERT.
      //
      // So it converts. The zombie is carried out of the fight — `taken`, exactly like a
      // Beach crab's passenger: still alive, still a survivor, NOT a loss — and a pixel
      // zombie stands up in the middle of the lane wearing its identity. Tap that apart
      // and you get the zombie back (tapTurned).
      const template = sim.turnedTemplate;
      const victim = template ? frontFighter(sim) : null;
      if (victim && template) {
        victim.taken = true;
        victim.windupKey = null;
        victim.windupMs = 0;
        victim.burnMs = 0; // a zombie that is dragged off stops being on fire
        victim.dotMs = 0;
        victim.struckThisTick = true;
        const turned = spawnEnemy(sim, template);
        turned.isSummon = true; // off the wave budget, so it can't hold the descent
        turned.isTurned = true;
        turned.turnedFromId = victim.id;
        // Beamed in mid-field on the scorch mark, standing, exactly as an abductee is —
        // same landing point, same "already past it" latch. See SUMMON_SPAWN_X.
        turned.state = "hold";
        turned.x = SUMMON_SPAWN_X;
        turned.y = CENTER_Y;
        turned.prevX = turned.x;
        turned.prevY = turned.y;
        // No `passedWall` latch here, unlike an abductee or a wall: this one blocks
        // nobody (see wallInWay), so there is nothing to have got past.
      }
      break;
    }
    case "telekinesis": {
      // Source (`ZFFightMan telekinesis:`) deals NO damage: it lifts the zombie,
      // `knockBackBy:force:` it down the lane and `stunSelfFor:` holds it there.
      const victim = frontFighter(sim) ?? throwTarget(sim);
      if (victim) {
        knockBackZombie(sim, victim);
        victim.stunMs = Math.max(victim.stunMs, TELEKINESIS_STUN_MS);
        victim.struckThisTick = true;
      }
      break;
    }
    case "galacticBlast": {
      // Galactic Groundhog's special: one charged death beam sweeps across the
      // deployed line. Its broad deterministic damage and knockback resolve together
      // on the live client and replay worker; the sustained beam is presentation-only.
      const center = frontFighter(sim);
      if (center) {
        sim.bossSpecialEffects.push({ name: "galacticBeam", x: center.x, y: center.y });
        const radius = 190;
        const targets = sim.players.filter((victim) => {
          if (!victim.alive || victim.taken) return false;
          if (victim.state !== "advance" && victim.state !== "fight" && victim.state !== "hold") return false;
          const dx = victim.x - center.x;
          const dy = victim.y - center.y;
          return dx * dx + dy * dy <= radius * radius;
        }).sort((a, b) =>
          hash(stringSeed(a.id) * 31 + sim.actionCount * 17 + 3) -
          hash(stringSeed(b.id) * 31 + sim.actionCount * 17 + 3)
        );
        for (const victim of targets) {
          dealDamage(sim, victim, sp.damage, false);
          if (victim.alive && knockBackZombie(sim, victim)) {
            const airMs = victim.isHeadless ? 1650 : 900;
            victim.blastAirMs = airMs;
            victim.blastAirTotalMs = airMs;
            victim.blastAirHeight = victim.isHeadless ? 108 : 84;
            victim.blastSpin = (stringSeed(victim.id) & 1) === 0 ? 1 : -1;
          }
        }
      }
      break;
    }
    case "summonBoss": {
      // GROUND TRUTH (`-[ZFFightMan summonBoss:]` 0x5ee2c): the alien boss abducts a
      // HUMAN. It pops `bossSummonList[0]`, spawns it at `enemyPosition`, and then
      // pushes ONE freshly rolled name back on — five candidates, 20 % each — so the
      // queue never empties. The only limit is one abductee alive at a time, enforced
      // in canPerform. The victim is off-budget (see SimUnit.isSummon).
      const cfg = sim.summonCfg;
      const key = sim.summonQueue.shift();
      if (!cfg || !key) break;
      const template = cfg.queue.find((u) => u.sourceKey === key)
        ?? cfg.pool.find((u) => u.sourceKey === key);
      if (template) {
        const victim = spawnEnemy(sim, template);
        victim.isSummon = true;
        victim.isBlocker = true;
        // Beamed down mid-field, not queued behind the wave at the doorway — see
        // SUMMON_SPAWN_X. Leaving it "queued" would also deadlock it, since the wave's
        // release gate deliberately ignores summons.
        victim.state = "hold";
        // Raid 15 puts it immediately enemy-side of where the wall lands, so wall plus
        // abductee is one double-thick roadblock across the player's own lane rather
        // than two separate nuisances. Everywhere else it is the authored mid-lane spot.
        // Keyed on THIS FIGHT HAVING a bubble wall rather than on a raid id, which is
        // the honest coupling: the repositioning exists because of that wall, and a
        // fight without one has nothing to stand beside.
        victim.x = sim.bubbleWall
          ? sim.supportX + ABDUCTEE_WALL_GAP
          : SUMMON_SPAWN_X;
        victim.y = CENTER_Y;
        victim.prevX = victim.x;
        victim.prevY = victim.y;
        // Same latch the wall uses: a zombie already past the spawn point does not turn
        // round to fight something that appeared behind it.
        for (const p of sim.players) {
          if (p.alive && p.x > victim.x + 0.5) p.passedBlockers.push(victim.id);
        }
      }
      // The refill roll: `(int)((arc4random() % 100) / 100.0f * 5.0f)`, hashed here for
      // replay. Rolled even when the spawn itself failed, exactly as the source does.
      //
      // Its own salt. Every draw in this sim is `hash(actionCount * a + b)`, so two
      // draws sharing (a, b) are not merely both deterministic — they are the SAME
      // number. This one shared (13,7) with `laserTarget`, and both belong to the
      // ALIEN boss, so which human it abducted was locked to which zombie its laser
      // would have picked on that same cycle. The pairs in use are (13,7) laser
      // target, (11,3) laser muzzle, (7,5) pixelFire victim, and (17,11) here; no two
      // of them agree for any actionCount.
      if (cfg.pool.length) {
        const i = Math.min(
          cfg.pool.length - 1,
          Math.floor(hash(sim.actionCount * 17 + 11) * cfg.pool.length)
        );
        sim.summonQueue.push(cfg.pool[i].sourceKey);
      }
      break;
    }
    case "wall": {
      // Materialize at the Garden support line. It never walks or attacks.
      // Re-check the perch here as well as in canPerform: with no wall standing and
      // the last minion dead, promote() can start the boss's descent DURING the 3 s
      // cast, and a wall that lands after that would sit behind the boss forever.
      const wt = sim.endlessMechanics ? sim.wallTemplate
        : sim.boss?.state === "structure" ? sim.wallTemplate : null;
      if (wt && !sim.enemies.some((e) => e.alive && e.sourceKey === wt.sourceKey)) {
        const wall = spawnEnemy(sim, wt);
        wall.isWall = true;
        wall.isBlocker = true;
        wall.state = "hold";
        wall.x = sim.supportX;
        wall.y = CENTER_Y;
        wall.prevX = wall.x;
        wall.prevY = wall.y;
        wall.vx = 0;
        wall.vy = 0;
        for (const p of sim.players) {
          if (p.alive && p.x > wall.x + 0.5) p.passedBlockers.push(wall.id);
        }
      }
      break;
    }
    // telekinesis handled above; anything else is a no-op.
    default:
      break;
  }
}

export function drainBossSpecialEffects(sim: BattleSim): { name: string; x: number; y: number }[] {
  return sim.bossSpecialEffects.splice(0);
}

/** Spawn a new enemy from a template mid-fight (abductee / wall). It joins the enemy
 *  roster + the shared units array (so the renderer picks it up) and emerges through
 *  the normal queue. */
export function spawnEnemy(sim: BattleSim, template: CombatUnit): SimUnit {
  const su = toSim({ ...template, id: `spawn${sim.spawnSeq++}` }, sim.enemies.length);
  su.state = "queued";
  su.hp = su.maxHp;
  su.alive = true;
  sim.enemies.push(su);
  sim.units.push(su);
  return su;
}

/** Front-most fighting player zombie (nearest the enemy), or null. */
export function frontFighter(sim: BattleSim): SimUnit | null {
  let best: SimUnit | null = null;
  for (const p of sim.players) {
    // `!p.taken` for the reason spelled out in frontMostPlayer: a zombie already turned
    // into a pixel zombie is not standing there to be turned (or shoved) again.
    if (!p.alive || p.taken || (p.state !== "fight" && p.state !== "advance")) continue;
    if (!best || p.x > best.x + 0.5 || (Math.abs(p.x - best.x) <= 0.5 && p.y > best.y)) best = p;
  }
  return best;
}

/** Deployed zombies (released from the focus bar and out on the lane). */
export function deployed(sim: BattleSim): SimUnit[] {
  return sim.players.filter(
    (p) => p.alive && !p.taken && (p.state === "advance" || p.state === "fight")
  );
}
