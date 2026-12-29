// How each kind of unit animates within a layout() frame: the zombie paper-doll rig, the
// enemy rig, frame-strip actors, the Epic Boss, and every unit's health and charge bars.
// Called from layoutUnit() (./layout.ts) once the token has been placed.

import type { RaidScene } from "../RaidScene";
import { stoneFilter } from "../../zombie/statueRig";
import { ENDLESS_SMOKE_WINDUP_MS, EPIC_BOSS_LAND_MS, SimUnit, THROW_WINDUP_MS } from "../BattleSim";
import { enemyProceduralPoseIsSourceRotated, type EnemyAttackPose } from "../EnemyActor";
import {
  zombieAttackClipName, zombieAttackDamageTiming, zombieBasicAttackName,
} from "../zombieAttackPresentation";
import { zombieFacingDelta } from "../zombieFacing";
import {
  epicAttackFrameIndex, epicBossAnimationLoops, epicStripFrameIndex, selectEpicBossAnimation,
} from "../epicBossAnimation";
import { formatHealthNumbers } from "../combatNumbers";
import { NO_TINT, hitFlashTint } from "../hitFlash";
import {
  ageAttackPhase, attackProgress, observeAttackTimer, postContactTail,
} from "../attackPhase";
import { attackClipTimeBase, sourceAttackProgress } from "../clipRuntime";
import { usesGroundEnemyFrames } from "../enemyFramePresentation";
import {
  CHARGE_SWELL, CHARGE_SWELL_BY_KEY, CIRCUS_BOSS_KEY, ENEMY_COLOR, HEAL_POSE_S, PLAYER_COLOR,
  SHIELD_COLOR, SMASH_GROW, SMASH_KEYS, SMASH_SLAM_S, ZOMBIE_HP_HALF_W, chargeTint, smokeTint,
  vgChargeTint, type Token,
} from "./constants";
import { playEpic } from "./tokens";
import { dragonMouth, spawnShieldSlam } from "./effects";
import type { LayoutFrame } from "./layout";

/** A zombie's paper-doll rig: walk, attack clip, heal pose, focus, bench. */
export function animateZombieRig(
  scene: RaidScene, f: LayoutFrame, u: SimUnit, tok: Token, benchedGroups: readonly string[],
  simMoving: boolean, exitMarch: boolean, windup: number, visualAttackMs: number,
): void {
  if (tok.actor) {
    // Fade the damage wash on the RENDER clock, so it eases out at the display
    // cadence rather than in 50 ms sim steps. Tinting the rig container (not the
    // token root) keeps the health and focus bars out of it, and the rig's own part
    // tints — the zombie's colour, its eyes, a mutation's — multiply through
    // underneath rather than being replaced.
    if (tok.hitFlash > 0) {
      tok.hitFlash = Math.max(0, tok.hitFlash - f.dtSec);
      tok.actor.container.tint = hitFlashTint(tok.hitFlash);
    } else if (tok.actor.container.tint !== NO_TINT) {
      tok.actor.container.tint = NO_TINT; // a flash stranded by a death / revive
    }
    // A defender's rig (friend invasion) fights mirrored: its enemy line is to the
    // LEFT, so the semantic returns of zombieFacingDelta ("+1 = toward the enemy")
    // don't apply — face the attackers while holding/fighting, else face the walk.
    const facing = u.team === "enemy"
      ? (u.state === "fight" || u.state === "hold"
        ? -1
        : Math.abs(u.vx) > 6 ? u.vx : null)
      : zombieFacingDelta(u, {
        exitMarch,
        retreating: scene.phase === "retreat",
        benched: benchedGroups.length > 0 && !!u.group && benchedGroups.includes(u.group),
      });
    if (facing !== null) tok.actor.setFacingFromDelta(facing);
    // A zombie mid-shove is travelling fast, but not under its own power: running the
    // walk cycle over it is the single biggest reason a knockback read as strolling
    // backwards. Hold the standing pose and let the slide move it.
    const moving = u.alive && !(u.knockBackSpeed > 0) && u.blastAirMs <= 0 &&
      (simMoving || exitMarch);
    if (tok.actor) {
      const airProgress = u.blastAirTotalMs > 0
        ? (u.blastAirTotalMs - u.blastAirMs) / u.blastAirTotalMs
        : 0;
      tok.actor.container.rotation = u.blastAirMs > 0
        ? airProgress * Math.PI * 4 * u.blastSpin
        : 0;
    }
    // The source focus pose narrows the eyes while the gold bar is advancing.
    // A distracted zombie or one waiting on the full-bar brain bubble is no
    // longer actively focusing, so its eyes relax.
    const focusing = scene.phase === "fight" && !scene.sim.finished &&
      u.state === "charging" && !u.distracted && !u.awaitRelease && u.charge < 1;
    tok.actor.update(f.dtSec, moving, focusing);

    // Heal: lift both arms overhead, hold through the healing burst, then lower
    // them. Procedural and body-agnostic on purpose — every zombie rig has the arms
    // for it, which is why healing could leave the Garden (v62) with no new art. This
    // pose is visual only; healing remains simulation-owned.
    const healElapsed = HEAL_POSE_S - tok.healPose;
    const healRaise = tok.healPose <= 0 ? 0
      : healElapsed < 0.14 ? healElapsed / 0.14
      : tok.healPose < 0.16 ? tok.healPose / 0.16
      : 1;

    // Smash (bash family): grow to 1+SMASH_GROW while charging (tracks the arm
    // raise), then a rapid slam+shrink on release. Detect release by the smash
    // charge dropping to 0 (windupKey clears once the payoff blow lands).
    const smashing = !!u.windupKey && SMASH_KEYS.has(u.windupKey);
    if (tok.wasSmashWindup > 0 && !smashing && tok.smashSlam < 0) {
      tok.smashSlam = SMASH_SLAM_S; // just released — begin the slam
    }
    tok.wasSmashWindup = smashing ? windup : 0;
    let grow = 1;
    let slamProg = -1;
    if (smashing) {
      grow = 1 + SMASH_GROW * windup; // loom up as the arms rise
    } else if (tok.smashSlam >= 0) {
      tok.smashSlam -= f.dtSec;
      slamProg = Math.max(0, tok.smashSlam) / SMASH_SLAM_S; // 1 → 0
      grow = 1 + SMASH_GROW * slamProg; // shrink 1.4 → 1
      if (tok.smashSlam <= 0) tok.smashSlam = -1;
    }
    // Feet-anchored grow: scale the rig container (and its feet offset) — NOT the
    // whole token — so the HP bar doesn't balloon with it.
    tok.actor.container.scale.set(tok.actorBaseScale * grow);
    tok.actor.container.y = tok.actorBaseY * grow;

    // On fire: HANDS UP, and nothing else. The rig's fully-raised arm angle is the
    // wind-up pose's endpoint, so the pose is expressed by handing poseArms a
    // saturated wind-up — a burning zombie has no real wind-up (pixelFire cancels the
    // swing it was charging), so nothing is being overridden. It is also not
    // "fighting" whatever the sim state says: it paces and flails, it does not swing.
    const burning = u.alive && u.burnMs > 0;
    // Arms: smash slam > wind-up (activated) > basic attack > walking > waiting.
    // Each zombie alternates Bite/Scratch after a landed hit; distractSeed offsets
    // its starting move so staggered fighters can show both attacks concurrently.
    const fighting = !burning &&
      scene.phase === "fight" && u.state === "fight" && !u.windupKey && u.alive;
    // The swing's own clock, not `cooldownMs`: a zombie behind the front five is
    // armed with a lineup band (×1.425/×2/×4) and would otherwise stand frozen on
    // its contact pose for most of the cycle. See raid/attackPhase.ts.
    const attackName = zombieBasicAttackName(u.distractSeed, tok.atkCount);
    observeAttackTimer(tok.atkPhase, u.timerMs, fighting);
    // A zombie poses itself from the SOURCE timeline (RaidActor.poseBite /
    // poseScratch rotate by the same damageTiming), so it has a real tail — unless a
    // rig ever ships an authored clip on some other time base, which this asks.
    const zombieBase = attackClipTimeBase(
      "zombie", u.sourceKey, undefined, zombieAttackClipName(attackName)
    );
    const atkProg = attackProgress(
      tok.atkPhase, visualAttackMs,
      postContactTail(
        zombieAttackDamageTiming(attackName),
        zombieBase === null || zombieBase === "source"
      )
    );
    tok.actor.poseArms(
      burning ? 1 : windup,
      fighting, moving, atkProg, tok.atkCount,
      burning ? -1 : slamProg,
      burning ? 0 : healRaise,
      attackName
    );
  }
}

/** An enemy's rig: idle bob while holding, walk cycle while advancing, and its attack pose. */
export function animateEnemyRig(
  scene: RaidScene, f: LayoutFrame, u: SimUnit, tok: Token, szs: number, sx: number, sy: number,
  visualAttackMs: number, simMoving: boolean,
): void {
  // Enemy rig: idle bob when holding position, walk cycle while advancing, and a
  // forward strike lunge while trading blows — the lunge peaks at the attack's
  // damageTiming so its reach lands with the sim's hit (see EnemyActor).
  if (tok.enemyActor) {
    // Medusa: stone-grey for as long as her freeze or her stun holds.
    const stoned = u.stoneMs > 0;
    if (stoned !== tok.stoned) {
      tok.stoned = stoned;
      tok.enemyActor.container.filters = stoned ? [stoneFilter()] : [];
    }
    // THE CHARGE (raid 13): the pirate captain swells and reddens as his wind-up fills.
    // This is the player's only warning that a slam is coming and their only read on how
    // much time is left to answer it, so both ramp with `chargeFrac` — the colour and
    // the size ARE the timer. Applied here rather than in the zombie-rig branch above
    // because he is an enemy and never reaches that one.
    if (u.chargeFrac > 0 || tok.chargeSwell > 0) {
      tok.chargeSwell = u.chargeFrac;
      tok.enemyActor.container.tint = tok.chargeSwell > 0
        ? chargeTint(tok.chargeSwell)
        : NO_TINT;
      const scale = u.state === "structure" ? tok.placement?.perchScale : tok.placement?.groundScale;
      tok.root.scale.set(szs * (scale ?? 1) * (1 + (CHARGE_SWELL_BY_KEY[u.sourceKey] ?? CHARGE_SWELL) * tok.chargeSwell));
    }
    // THE SMOKE BOMB WIND-UP (Endless ninjas): smoke gathers round the ninja and it greys
    // out, thicker and faster as the bomb nears, so the player sees it coming for the
    // whole 4 s. The tint and the wisp rate ARE the timer.
    if (u.alive && u.smokeWindupMs > 0) {
      const frac = 1 - u.smokeWindupMs / ENDLESS_SMOKE_WINDUP_MS;
      tok.enemyActor.container.tint = smokeTint(frac);
      tok.smokeTinted = true;
      tok.smokeWispS = (tok.smokeWispS ?? 0) - f.dtSec;
      if (tok.smokeWispS <= 0 && scene.smokeCfg) {
        tok.smokeWispS = 0.3 - 0.2 * frac;
        scene.particles.burst(scene.smokeCfg, sx + (Math.random() - 0.5) * 40 * szs,
          sy + tok.topY * (0.15 + Math.random() * 0.7) * szs, 0.25 + 0.5 * frac);
      }
      scene.smokeFrom.set(u.id, { x: sx, y: sy + tok.topY * 0.5 * szs });
    } else if (tok.smokeTinted) {
      tok.smokeTinted = false;
      tok.smokeWispS = 0;
      tok.enemyActor.container.tint = NO_TINT;
      if (!u.isFlanker) scene.smokeFrom.delete(u.id);
    }
    // Remember where a flanking ninja stands, for the cloud when it bombs back.
    if (u.alive && u.isFlanker) scene.flankAt.set(u.id, { x: sx, y: sy + tok.topY * 0.5 * szs });
    // Face the attackers during the Ringmaster's hop and when backing up
    // for the pirate duel. Mirroring on the retreat detaches the HP bar.
    const backingAway = u.state === "hold" && scene.sim.duel && !u.chargeCfg && !u.isBoss;
    if (backingAway || (u.sourceKey === CIRCUS_BOSS_KEY &&
        (u.state === "descending" || u.state === "hold" || u.state === "fight"))) {
      tok.enemyActor.setFacingFromDelta(-1);
    } else if (Math.abs(u.vx) > 6) {
      tok.enemyActor.setFacingFromDelta(u.vx);
    }
    const enemyFighting = u.state === "fight" && u.alive;
    // Ditto for the enemy side, where the gap is widest: Arrrnold mirrors the body he
    // faces (6.5 s against a Headless) off a 2.5 s `cooldownMs`, and every enemy has
    // its clock re-armed each tick while it holds without a target.
    observeAttackTimer(tok.atkPhase, u.timerMs, enemyFighting);
    // Which convention this rig's pose runs on. An authored clip says so outright;
    // with no clip it depends on WHICH procedural pose it falls to — the transcribed
    // family poses (poseCrazedWorker, poseCorporateBoss, ...) are source-rotated and
    // carry a tail, while the generic thrust is driven by the cooldown window and has
    // none. Holding McDonnell's generic thrust at his 0.6 tail parks him 98% of the
    // way through the lunge, frozen there until his first blow lands.
    const attackName = u.attackName || tok.primaryPoseName;
    const enemyBase = attackClipTimeBase("enemy", u.sourceKey, attackName);
    const enemySourceRotated = enemyBase === null
      ? enemyProceduralPoseIsSourceRotated(attackName)
      : enemyBase === "source";
    const atkProg = attackProgress(
      tok.atkPhase, visualAttackMs,
      postContactTail(u.attackDamageTiming, enemySourceRotated)
    );
    let attack: EnemyAttackPose | null = enemyFighting
      ? { atkProg, damageTiming: u.attackDamageTiming, attackName }
      : null;
    // Perched boss: a simple throw swing — the arm cocks and swings forward as the
    // throw winds up, releasing (peak reach) as the projectile launches. Map the
    // sim's 0..1 wind-up onto the attack envelope's active window (past its rest
    // lead-in) so the arm animates over the whole wind-up.
    if (u.isBoss && u.state === "structure") {
      const summon = scene.sim.bossWallSummonProgress();
      if (summon !== null) {
        // Slow raise/hold across the full authored (~3 s) wall summon.
        // `clip` names the authored animation for this state: a perched boss's
        // summon and throw are not swings, so EnemyActor cannot infer them from
        // atkProg alone (see raid/clipRuntime.ts). Ignored unless the rig has one.
        attack = { atkProg: 0.28 + 0.64 * summon, damageTiming: 0.98, clip: "ability" };
      } else {
        let sw = scene.sim.bossThrowSwing(THROW_WINDUP_MS, f.visualLeadMs);
        if (u.sourceKey === "FarmStageActorBoss") {
          // The original starts McDonnell's arm action at release. The sim
          // has already armed the next action on this tick.
          const age = scene.sim.throwCount !== scene.drawnThrowCount ? 0
            : scene.sim.elapsed + f.visualLeadMs - scene.lastThrowMs;
          const duration = Math.min(1000, (scene.sim.bossThrow?.intervalMs ?? 2000) * 2 / 3);
          sw = age < duration ? age / duration : null;
        }
        attack = sw === null
          ? null
          : { atkProg: 0.28 + 0.72 * sw, damageTiming: 0.9, clip: "throw" };
      }
    }
    const jumpingFromPerch = u.state === "descending" && u.sourceKey === CIRCUS_BOSS_KEY;
    tok.enemyActor.update(f.dtSec, u.alive && simMoving && !jumpingFromPerch, attack,
      u.state === "structure" || u.state === "descending");
  }
}

/** A frame-strip enemy (and the pixel zombie): pick the strip and frame for its state. */
export function animateFrameActor(
  scene: RaidScene, f: LayoutFrame, u: SimUnit, tok: Token, visualAttackMs: number, szs: number,
): void {
  if (tok.frameActor) {
    tok.frameActor.time += f.dtSec;
    // Zedzox's authored frames belong against the perch window's black interior;
    // off the structure (walking in, fighting, holding, dying on the ground) the
    // backdrop-stripped copies keep them from reading as a black box on the dirt.
    // "descending" keeps the authored art: the slide-out happens at perch height,
    // still against the window and the dark sky behind the wall. ("queued" never
    // reaches this loop — those tokens are skipped above.)
    const offPerch = usesGroundEnemyFrames(u.state);
    const idleFrames =
      (offPerch ? tok.frameActor.groundIdle : undefined) ?? tok.frameActor.idle;
    const attackFrames =
      (offPerch ? tok.frameActor.groundAttack : undefined) ?? tok.frameActor.attack;
    const fighting = u.state === "fight" && u.alive && attackFrames.length > 0;
    // A frame strip rotates onto the source timeline exactly as an authored clip
    // does, so it carries the same post-contact tail and needs the same two readings
    // the rigs got: the interval the timer was ARMED with, and a blow actually behind
    // the follow-through it is drawing. Without them a strip replayed its
    // post-contact frames on every re-engage — and a strip is MOSTLY tail, so that is
    // most of the animation. Zedzox connects at 0.33, which leaves two thirds of a
    // four-frame swing to fire off at nothing each time the front row died and
    // refilled.
    observeAttackTimer(tok.atkPhase, u.timerMs, fighting);
    if (fighting) {
      const atkProg = attackProgress(
        tok.atkPhase, visualAttackMs, postContactTail(u.attackDamageTiming, true)
      );
      const sourceT = sourceAttackProgress(atkProg, u.attackDamageTiming);
      const index = Math.min(
        attackFrames.length - 1,
        Math.floor(sourceT * attackFrames.length)
      );
      tok.frameActor.sprite.texture = attackFrames[index];
    } else {
      const index = Math.floor(tok.frameActor.time * 4) % idleFrames.length;
      tok.frameActor.sprite.texture = idleFrames[index];
    }
    // Ruleset 92 (videoGameMoves.ts): the gout, the shield slam and Zedzox's magic glow
    // as they charge (the knight also swells), like the rig enemies' charge above; the colour
    // is the player's timer for the stun that cancels a knight's or dragon's move.
    const vgFrac = u.alive ? u.chargeFrac : 0;
    if (vgFrac > 0 || tok.chargeSwell > 0) {
      tok.chargeSwell = vgFrac;
      const kind = u.magicCfg ? "magic" : u.chargeCfg?.effect;
      tok.frameActor.sprite.tint = vgFrac > 0 ? vgChargeTint(kind, vgFrac) : NO_TINT;
      // Only the knight swells. Magic and fire tint without undoing
      // the wizard's window fit (owner, 2026-11-13; stepVideoGameFx).
      if (kind === "shieldSlam") tok.root.scale.set(szs * (1 + 0.14 * vgFrac));
    }
    const seen = tok.frameActor.seenSlamSeq;
    tok.frameActor.seenSlamSeq = u.chargeSlamSeq;
    if (seen !== undefined && u.chargeSlamSeq > seen && u.chargeCfg?.effect) {
      if (u.chargeCfg.effect === "gout") {
        const m = dragonMouth(scene, tok);
        const reachPx = Math.abs(scene.mapX(u.x) - scene.mapX(u.x - scene.sim.frontAreaReach()));
        scene.spawnGout(m.x, m.y, tok.root.y, reachPx);
      } else spawnShieldSlam(scene, tok.root.x, tok.root.y);
    }
  }
}

/** An Epic Boss: its authored strips for entry, idle, attack, hurt and defeat. */
export function animateEpicBoss(
  scene: RaidScene, u: SimUnit, tok: Token, bossLeaving: boolean, visualAttackMs: number,
): void {
  if (tok.epicActor) {
    // The attack strip is driven off the sim's attack clock, not off playback: it
    // is authored LONGER than the cycle it belongs to, so a one-shot that had to
    // finish before it could restart dropped most of the boss's swings and froze
    // on its last frame in between. See raid/epicBossAnimation.ts.
    const wanted = selectEpicBossAnimation({
      alive: u.alive,
      leaving: bossLeaving,
      state: u.state,
      has: (name) => !!scene.bossFrames.get(name)?.length,
    });
    const wantedLoop = epicBossAnimationLoops(wanted);
    // Two strips are fitted to a beat of sim time rather than free-run: the attack
    // (the attack cycle) and the entrance (EPIC_BOSS_LAND_MS). Both beats are
    // shorter than the strips authored against them.
    const clockDriven = wanted === "attack" || wanted === "enter";
    if (tok.epicAnim !== wanted || tok.epicActor.loop !== wantedLoop) {
      tok.epicAnim = wanted;
      playEpic(scene, tok.epicActor, wanted, wantedLoop);
      if (clockDriven) tok.epicActor.stop();
    }
    if (clockDriven) {
      // Indexed against the sprite's OWN frame count, so a strip that failed to
      // load degrades to a still rather than an out-of-range texture lookup.
      // The strip is source-rotated like every other authored swing, so it reads its
      // progress through the phase — the armed interval, and a blow actually behind
      // the frames it is about to play.
      observeAttackTimer(tok.atkPhase, u.timerMs, wanted === "attack" && u.alive);
      const index = wanted === "attack"
        ? epicAttackFrameIndex(
          attackProgress(
            tok.atkPhase, visualAttackMs,
            postContactTail(u.attackDamageTiming, true)
          ),
          u.attackDamageTiming, tok.epicActor.totalFrames
        )
        : epicStripFrameIndex(
          1 - visualAttackMs / EPIC_BOSS_LAND_MS, tok.epicActor.totalFrames
        );
      if (tok.epicActor.currentFrame !== index) tok.epicActor.gotoAndStop(index);
    }
  }
}

/** A unit's health/shield bar and its charge glow; redrawn only when what they show changes. */
export function drawUnitBars(scene: RaidScene, f: LayoutFrame, u: SimUnit, tok: Token, windup: number): void {
  // After every pose path — rig, frame strip and Epic Boss alike — so each one's
  // strike age advances on the same schedule.
  ageAttackPhase(tok.atkPhase, f.dtSec * 1000);

  // Enemy bars remain visible for target readability. Owned-zombie bars stay
  // out of the way until that zombie has actually taken damage. Bars redraw
  // only when the drawn width changes (HP moves on 20 Hz sim ticks, not per
  // render frame), because clear()+redraw re-uploads geometry to the GPU.
  const frac = Math.max(0, u.hp / u.maxHp);
  // Shield Bar: a blue strip over the top of the Life bar, its own quantity. It brings
  // an owned zombie's bar up even at full Life, since there is something to read.
  const shieldFrac = Math.min(1, Math.max(0, (u.shield ?? 0) / u.maxHp));
  const hpShown = u.alive && u.state !== "carried" && !tok.heldAt &&
    (u.team === "enemy" || frac < 1 || shieldFrac > 0);
  const hpKey = hpShown ? Math.round(frac * 400) + 401 * Math.round(shieldFrac * 100) : -1;
  if (hpKey !== tok.hpKey) {
    tok.hpKey = hpKey;
    tok.hp.clear();
    // The number rides the same change key as the bar: HP moves on 20 Hz sim
    // ticks, so re-laying out the text every render frame would be pure waste.
    if (tok.hpText) {
      tok.hpText.visible = hpShown;
      if (hpShown) tok.hpText.text = formatHealthNumbers(u.hp, u.maxHp);
    }
    if (hpShown) {
      const halfW = u.team === "player" ? ZOMBIE_HP_HALF_W : tok.base;
      const w = halfW * 2;
      const fill = u.team === "enemy" ? ENEMY_COLOR : PLAYER_COLOR; // enemies red
      tok.hp
        .rect(-halfW, 0, w, 5).fill({ color: 0x000000, alpha: 0.55 })
        .rect(-halfW, 0, w * frac, 5).fill(fill);
      if (shieldFrac > 0) tok.hp.rect(-halfW, 0, w * shieldFrac, 2.5).fill(SHIELD_COLOR);
    }
  }

  // Focus bar while charging (golden), or the activated-move wind-up (orange).
  const charging = scene.phase === "fight" && !scene.sim.finished && u.state === "charging";
  const chargeKey = charging
    ? 1000 + Math.round(Math.max(0, Math.min(1, u.charge)) * 400)
    : u.windupKey ? 2000 + Math.round(windup * 400) : -1;
  if (chargeKey !== tok.chargeKey) {
    tok.chargeKey = chargeKey;
    tok.charge.clear();
    if (charging) {
      const w = tok.base * 2;
      tok.charge
        .rect(-tok.base, 0, w, 4).fill(0x2a2410)
        .rect(-tok.base, 0, w * Math.max(0, Math.min(1, u.charge)), 4).fill(0xffcf5a);
    } else if (u.windupKey) {
      const w = tok.base * 2;
      tok.charge
        .rect(-tok.base, 0, w, 4).fill(0x3a1408)
        .rect(-tok.base, 0, w * windup, 4).fill(0xff6a2a);
    }
  }
}
