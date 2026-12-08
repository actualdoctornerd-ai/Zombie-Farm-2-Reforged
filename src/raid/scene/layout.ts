// The per-frame layout pass: places and animates every token, bar and overlay from the
// sim's state. Split out of RaidScene.ts.
import type { RaidScene } from "../RaidScene";
import { stoneFilter } from "../../zombie/statueRig";
import {
  BOSS_STRUCT_X, BOSS_STRUCT_Y, CHARGE_X, ENDLESS_SMOKE_WINDUP_MS, ENEMY_HOLD_X, ENEMY_SPAWN_X,
  EPIC_BOSS_LAND_MS, SimUnit, TELEPORT_PX, THROW_WINDUP_MS,
} from "../BattleSim";
import { enemyProceduralPoseIsSourceRotated, type EnemyAttackPose } from "../EnemyActor";
import { ACTIVATED_ABILITY } from "../../zombie/abilities";
import { RAID_TICK_MS } from "../replay";
import {
  interpolatePosition, knockBackDrawX, isOffstageBossReentryFrame, playerStagingOffset,
  visualCountdown,
} from "../renderInterpolation";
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
import { isMobile } from "../../platform";
import { readSafeAreaInsets } from "../../safeArea";
import { abilityColumnStep, computeRaidHudLayout } from "../raidHudLayout";
import { usesGroundEnemyFrames } from "../enemyFramePresentation";
import { rulingKey } from "../dualInvasion";
import {
  ABILITY_ACTIVE_GAP, ABILITY_ACTIVE_R, ABILITY_ACTIVE_STEP, ABILITY_PASSIVE_GAP,
  ABILITY_PASSIVE_R, ABILITY_PASSIVE_STEP, ABILITY_TINT_ARMED, ABILITY_TINT_RECHARGING,
  ABILITY_TINT_UNAVAILABLE, ALIEN_BOSS_KEY, BOSS_HAND_DX, BOSS_HAND_FY, BUBBLE_CANCEL_W, BUBBLE_DX,
  BUBBLE_FOOT_H, BUBBLE_HEAD_H, BUBBLE_LABEL, BUBBLE_PANEL_W, BUBBLE_ROW_H, BUBBLE_SCALE, CENTER_Y,
  CHARGE_SWELL, CHARGE_SWELL_BY_KEY, CIRCUS_BOSS_KEY, DEATH_FADE, DESIGN_H, DO_OR_DIE_BANNER_MS,
  DO_OR_DIE_FADE_MS, ENEMY_COLOR, ENRAGE_WARN_MS, EPIC_BOSS_EXIT_MS, FUSE_SPARKS, FUSE_SPARK_S,
  HEAL_POSE_S, LETTERBOX_BOT, LETTERBOX_TOP, NINJA_BOSS_KEY, PLAYER_COLOR, PLAYER_STAGING_NUDGE_FX,
  SHIELD_COLOR, SIGN_BENCH_H, SIGN_BUBBLE_GAP, SIGN_BUBBLE_H, SIGN_BUBBLE_W, SMASH_GROW,
  SMASH_KEYS, SMASH_SLAM_S, SMOKE_CLOUD_PUFFS, STUN_PRIMED, UFO_HOVER_HALF_PERIOD_SEC,
  UFO_HOVER_PX, UNIT_GROUND_NUDGE, ZOMBIE_HP_HALF_W, chargeTint, parseVec, rulingLabel, smokeTint,
  vgChargeTint,
} from "./constants";
import { bgRect } from "./build";
import { setBubbleInteractive, setAbilityFace, buildRulingIcon, syncBubbleBot } from "./controls";
import { makeToken, playEpic } from "./tokens";
import { syncFires, syncCrabs, syncMegaBot, syncGrabbers } from "./hazardViews";
import {
  spawnPoof, spawnExplosion, dragonMouth, spawnShieldSlam, spawnCallout, spawnLightPillar,
  armZombieBeam, syncProjectiles,
} from "./effects";

/** Recompute all screen positions from the current viewport + sim state.
 *  `dtSec` drives the zombie walk animation (0 for a static re-layout). */
export function layout(scene: RaidScene, dtSec = 0) {
  scene.hoverClock += dtSec;
  const W = scene.app.screen.width;
  const H = scene.app.screen.height;
  const r = bgRect(scene);
  const safeArea = readSafeAreaInsets();
  const hudLayout = computeRaidHudLayout(W, H, safeArea, isMobile());
  const safeKey = `${safeArea.top},${safeArea.right},${safeArea.bottom},${safeArea.left},${hudLayout.hidePortraits}`;
  // Everything that depends only on the viewport (stage layers, letterbox fills,
  // HUD chrome) is drawn once per resize, not per frame: each Graphics.clear()
  // re-tessellates and re-uploads geometry, which mobile GPUs pay dearly for.
  const resized = W !== scene.chromeW || H !== scene.chromeH || safeKey !== scene.chromeSafeKey;
  scene.chromeW = W;
  scene.chromeH = H;
  scene.chromeSafeKey = safeKey;

  if (resized) {
  // Position every stage layer in the 480x320 design space (cocos2d Y-up anchors),
  // contain-fit into the viewport, so the whole scene (backgrounds + structure)
  // stays visible. Fill the letterbox with sky above the ground line, grass below.
  for (const { sp, asset } of scene.stageLayers) {
    const [ax, ay] = parseVec(asset.anchor);
    const [px, py] = parseVec(asset.position);
    sp.anchor.set(ax, 1 - ay); // cocos Y-up anchor → Pixi Y-down
    sp.scale.set(r.scale);
    sp.position.set(r.left + px * r.scale, r.top + (DESIGN_H - py) * r.scale);
  }
  scene.backdrop
    .clear()
    .rect(0, 0, W, r.groundY).fill(LETTERBOX_TOP)
    .rect(0, r.groundY, W, Math.max(0, H - r.groundY)).fill(LETTERBOX_BOT);
  // Repeat the backdrop colors in front of the battlefield layers. This makes all
  // four letterbox areas behave as an aperture: moving characters, hazards, and
  // projectiles cannot leak outside the authored stage image.
  const right = r.left + r.w;
  const bottom = r.top + r.h;
  scene.stageMatte.clear();
  if (r.left > 0) {
    scene.stageMatte
      .rect(0, 0, r.left, r.groundY).fill(LETTERBOX_TOP)
      .rect(0, r.groundY, r.left, Math.max(0, H - r.groundY)).fill(LETTERBOX_BOT);
  }
  if (right < W) {
    scene.stageMatte
      .rect(right, 0, W - right, r.groundY).fill(LETTERBOX_TOP)
      .rect(right, r.groundY, W - right, Math.max(0, H - r.groundY)).fill(LETTERBOX_BOT);
  }
  if (r.top > 0) scene.stageMatte.rect(r.left, 0, r.w, r.top).fill(LETTERBOX_TOP);
  if (bottom < H) scene.stageMatte.rect(r.left, bottom, r.w, H - bottom).fill(LETTERBOX_BOT);
  }

  const toX = (sx: number) => scene.mapX(sx);
  const toY = (sy: number) => scene.mapY(sy);
  const renderPos = (u: SimUnit) => scene.phase === "fight"
    ? interpolatePosition(
        { x: u.prevX, y: u.prevY },
        { x: u.x, y: u.y },
        scene.simAccumulatorMs,
        RAID_TICK_MS,
        TELEPORT_PX
      )
    : { x: u.x, y: u.y };
  const visualLeadMs = scene.phase === "fight" ? Math.min(scene.simAccumulatorMs, RAID_TICK_MS) : 0;
  // Boss perch on the structure (computed), and its descent lerp back to the ground.
  const perchX = r.left + scene.perchFX * r.w;
  const perchY = r.top + scene.perchFY * r.h;
  const bossPos = (u: SimUnit, x: number, y: number): [number, number] => {
    // Perched: on the structure. Descending: slide right off-screen at perch height
    // (behind the structure — reads as exiting through the entrance). Emerging/hold/
    // fight: a normal ground unit, walking in from the right to the attack spot.
    if (u.state === "structure") return [perchX, perchY];
    if (u.state === "descending") {
      if (u.sourceKey === CIRCUS_BOSS_KEY) {
        const t = Math.max(0, Math.min(1, (y - BOSS_STRUCT_Y) / (CENTER_Y - BOSS_STRUCT_Y)));
        const groundX = toX(ENEMY_HOLD_X) + scene.bossGroundOffset.x * scene.sizeScale();
        const groundY = toY(CENTER_Y) +
          (UNIT_GROUND_NUDGE + scene.bossGroundOffset.y) * scene.sizeScale();
        // A small upward arc makes the direct descent read as a jump rather than
        // a linear float. The simulation supplies the deterministic progress.
        return [
          perchX + (groundX - perchX) * t,
          perchY + (groundY - perchY) * t - Math.sin(Math.PI * t) * 30 * scene.sizeScale(),
        ];
      }
      const t = Math.max(0, Math.min(1, (x - BOSS_STRUCT_X) / (ENEMY_SPAWN_X - BOSS_STRUCT_X)));
      return [perchX + t * (r.left + r.w + 140 - perchX), perchY];
    }
    return [toX(x), toY(y)];
  };

  // Both team bars read against live sums the sim owns — never against a total
  // captured at construction, which drifts from the units it claims to measure as
  // team auras come and go (see BattleSim.teamTotals).
  const totals = scene.sim.teamTotals();
  for (const u of scene.sim.units) {
    // Units spawned mid-fight (summoned minions, walls) get their token on first
    // sight — the renderer only holds tokens for the initial roster otherwise.
    let tok = scene.tokens.get(u.id);
    if (!tok) {
      tok = makeToken(scene, u);
      scene.tokens.set(u.id, tok);
    }

    if (u.team === "player" && (u.state === "advance" || u.state === "fight") && !scene.deployBarked.has(u.id)) {
      scene.deployBarked.add(u.id);
      scene.onZombieDeploy?.(u.sourceKey);
    }

    // Queued enemies haven't emerged yet — keep them hidden off the field.
    if (u.state === "queued") {
      tok.root.visible = false;
      continue;
    }
    // A finished corpse is pure cost: Pixi does not cull on alpha, so an
    // alpha-0 rig (15–25 sprites) would keep being posed, transformed and
    // batched for the rest of the fight. Once the death fade has played out,
    // hide the token and skip all of its per-frame work for good.
    if (!u.alive && tok.deathAnim >= DEATH_FADE) {
      if (tok.root.visible) {
        tok.root.visible = false;
        tok.hp.clear();
        if (tok.hpText) tok.hpText.visible = false;
        tok.charge.clear();
        tok.hpKey = -1;
        tok.chargeKey = -1;
      }
      continue;
    }
    tok.root.visible = true;

    // The sim drops a generic boss from perch height to ground height on the same
    // tick that its state becomes "emerging". ENEMY_SPAWN_X fully hides normal
    // enemies, but not the much wider bosses, which used to flash down in front of
    // the zombies for one render interval. Finish that wrap at the elevated,
    // explicitly offstage exit point; the following tick begins the ground walk-in.
    const bossWrappingOffstage = u.isBoss && u.sourceKey !== CIRCUS_BOSS_KEY &&
      isOffstageBossReentryFrame(u.state, u.prevY, u.y, BOSS_STRUCT_Y);

    // Boss layering: perched or exiting right, it renders BEHIND the structure
    // (legs/exit occluded by the roof); once it re-enters as a ground unit it's a
    // normal front-layer token that walks in front of the building.
    if (u.isBoss && scene.perchLayer) {
      const wantLayer =
        u.state === "structure" ||
        (u.state === "descending" && u.sourceKey !== CIRCUS_BOSS_KEY) ||
        bossWrappingOffstage
          ? scene.bossBackLayer
          : scene.tokenLayer;
      if (tok.root.parent !== wantLayer) wantLayer.addChild(tok.root);
    }

    // Units track the stage size: their whole token (rig + bars) is scaled by szs,
    // so a smaller window shrinks them with the background instead of leaving them
    // fixed-pixel giants. szs also scales unit-space offsets (drop, poof, settle).
    const szs = scene.sizeScale();
    const groundDrop = UNIT_GROUND_NUDGE * szs;
    const pos = renderPos(u);
    // A shove is drawn on an ease-out over the simulation's linear slide (see
    // knockBackDrawX). Remember where it started — the simulation carries only the
    // destination — and let go the moment the slide ends, where both curves agree.
    if (u.knockBackSpeed > 0) {
      const from = scene.knockFrom.get(u.id) ?? u.prevX;
      scene.knockFrom.set(u.id, from);
      pos.x = knockBackDrawX(pos.x, from, u.knockBackToX);
    } else if (scene.knockFrom.size) {
      scene.knockFrom.delete(u.id);
    }
    let [sx, sy] = u.isBoss ? bossPos(u, pos.x, pos.y) : [toX(pos.x), toY(pos.y) + groundDrop];
    if (u.team === "player") {
      const stagingOffsetPx = r.w * PLAYER_STAGING_NUDGE_FX;
      const stagingOffsetSim = stagingOffsetPx / scene.scaleX();
      sx -= playerStagingOffset(u.state, pos.x, CHARGE_X, stagingOffsetSim) * scene.scaleX();
    }
    if (bossWrappingOffstage) {
      sx = r.left + r.w + 140;
      sy = perchY;
    }
    // Mr. Whiskers' authored origin leaves his rig up/back from the intended perch.
    // Offset from the current position by proportions of the rendered actor itself.
    if (u.sourceKey === NINJA_BOSS_KEY &&
        (u.state === "structure" || u.state === "descending") && tok.enemyActor) {
      sx -= tok.enemyActor.container.width * 0.3 * szs;
      sy += Math.max(0, -tok.topY) * 0.5 * szs;
    }
    // An abducted human is placed by where it is DRAWN, not by its rig origin. Every
    // other enemy holds at the doorway in a mass, where left-edge anchoring reads fine;
    // a summon stands alone mid-field on a mark it is meant to be centred on, so shift
    // it left by its own half-width. `hpCenterX` is exactly that offset (the actor's
    // visual centre in token-local space), so this works for all five abductees rather
    // than only the widest. TOKEN-LOCAL is the trap: the token root is scaled by `szs`,
    // so the offset has to be scaled with it — unscaled, it lands the abductee on the
    // mark at szs 1 and drags it further left the smaller the stage gets (on a narrow
    // portrait viewport it ended up in the zombies' waiting crowd). See
    // BattleSim.SUMMON_SPAWN_X.
    if (u.isSummon) sx -= tok.hpCenterX * szs;
    // Perched/exiting bosses use their structure baseline; after re-entering the
    // lane they stand on the same lowered ground baseline as every other unit.
    if (u.isBoss && u.state !== "structure" && u.state !== "descending") {
      sx += scene.bossGroundOffset.x * szs;
      sy += groundDrop + scene.bossGroundOffset.y * szs;
      // …and the alien boss loses its saucer at exactly that moment. `bossUpdate:`
      // removes both halves and nils the ivars on state 9 — the landed state — so this
      // is one-way: the UFO never comes back for the rest of the fight.
      if (tok.ufoParts) {
        for (const part of tok.ufoParts) part.destroy();
        tok.ufoParts = undefined;
        if (tok.pilotBars) {
          tok.base = Math.min(tok.pilotBars.base, 55); // same enemy-bar cap as makeToken
          tok.hpCenterX = tok.pilotBars.hpCenterX;
          tok.topY = tok.pilotBars.topY;
          tok.hp.x = tok.hpCenterX;
          tok.hp.y = tok.topY - 8;
          tok.hpText?.position.set(tok.hpCenterX, tok.topY - 10);
          tok.hpKey = -1; // force the bar to redraw at its new width
        }
      }
    }
    // Epic Bosses leave through the same sky edge they entered from. This is
    // presentation-only: the deterministic fight has already ended, while the
    // authored escape strip plays during the upward launch.
    const bossLeaving = scene.bossFallsFromSky && u.isBoss && u.alive &&
      (scene.sim.escaped || scene.phase === "retreat");
    if (bossLeaving) {
      const t = Math.min(1, scene.bossExitMs / EPIC_BOSS_EXIT_MS);
      sy -= t * t * (scene.app.screen.height + 400);
    }
    // Mini Buddy jumps from its waiting spot onto the Large zombie, then rides
    // near the carrier's shoulder until the pair reaches the frontline.
    if (u.state === "carried" && u.buddyCarrierId) {
      const carrier = scene.sim.units.find((p) => p.id === u.buddyCarrierId);
      const carrierTok = carrier ? scene.tokens.get(carrier.id) : undefined;
      if (carrier && carrierTok) {
        const carrierPos = renderPos(carrier);
        const tx = toX(carrierPos.x) - 8 * szs;
        const ty = toY(carrierPos.y) + UNIT_GROUND_NUDGE * szs + carrierTok.topY * 0.58 * szs;
        const mountMs = visualCountdown(u.buddyMountMs, visualLeadMs, RAID_TICK_MS);
        const t = Math.max(0, Math.min(1, 1 - mountMs / 500));
        sx += (tx - sx) * t;
        sy += (ty - sy) * t - Math.sin(Math.PI * t) * 30 * szs;
      }
    }
    // Seized by the Trapeze Artist: ride at the trapeze's screen position, rising with
    // it (mapProjY spans the full lift, unlike mapY's shallow ground band).
    if (u.state === "grabbed") {
      const g = scene.sim.grabbers.find((gr) => gr.grabbedId === u.id);
      if (g) {
        sx = scene.mapX(g.x);
        sy = scene.mapProjY(u.y);
      }
      // Held by a Beach crab: pinned at the crab's spot on the ground line, riding
      // along once it starts hauling.
      const c = scene.sim.crabs.find((cr) => cr.grabbedId === u.id);
      if (c) {
        sx = scene.mapX(c.x);
        sy = scene.mapY(c.y) + UNIT_GROUND_NUDGE * scene.sizeScale();
      }
    }
    // The alien saucer HOVERS: `startAnim:` state 0 loops two 0.5 s CCMoveTos on the
    // body attachment between (0,-10) and (0,+10), and `movementUpdate:` carries both
    // ship halves along with it, so the whole boss rides the bob. A triangle wave
    // reproduces the linear CCMoveTo pair rather than easing it like a sine would.
    //
    // It is the SHIP that hovers, not the alien. `-[AlienStageActor startAnim:interrupt:]`
    // (0xc7b1e) guards the whole CCSequence on
    // `[self isKindOfClass:[AlienStageActorBoss class]] && [self bossShipFront] != nil`,
    // and `bossUpdate:` nils `bossShipFront` when he lands — so the moment the saucer is
    // dropped the bob stops and he stands on the ground like any other enemy.
    if (u.isBoss && u.alive && u.sourceKey === ALIEN_BOSS_KEY && tok.ufoParts) {
      const phase = (scene.hoverClock / (2 * UFO_HOVER_HALF_PERIOD_SEC)) % 1;
      sy += (phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase) * UFO_HOVER_PX * szs;
    }
    // Carried off the field by a crab — gone from this fight (it comes home after).
    tok.root.visible = !u.taken;
    tok.root.position.set(sx, sy);
    // Depth-sort in 4-px bands, and only write zIndex when the band changes:
    // every write marks the whole render group structurally dirty, forcing Pixi
    // v8 to rebuild its cached instruction set (its main win over v7). A raw
    // interpolated sy would do that on every frame for every moving unit.
    const depth = u.isBoss ? 100000 : u.state === "grabbed" ? 90000 : u.alive ? Math.round(sy / 4) : 0;
    if (tok.root.zIndex !== depth) tok.root.zIndex = depth;

    // Track the perched boss's throwing hand so projectiles leave from it (his upper
    // body), not the raw sim origin mapped independently (which read down-left of him).
    if (u.isBoss && u.state === "structure") {
      scene.bossHandX = sx + BOSS_HAND_DX * szs;
      scene.bossHandY = sy + tok.topY * BOSS_HAND_FY * szs;
    }

    // Spawn puff the first time a unit reaches the field mid-fight (queued enemies
    // emerging, summoned minions) — the intro roster slides in and doesn't puff.
    if (!tok.emerged) {
      tok.emerged = true;
      if (scene.phase !== "intro" && u.alive) spawnPoof(scene, sx, sy + tok.topY * 0.5 * szs, 0xe6d6b0);
      // An abducted human does not walk on — it is beamed down mid-field, so it
      // arrives inside the pillar (`summonBoss:` builds both, plus its own particle).
      if (u.isSummon && u.alive) {
        spawnLightPillar(scene, sx + tok.hpCenterX * szs);
        scene.onStrike?.({ team: "enemy", sfxFile: "resurrect.mp3" });
      }
    }

    if (u.alive) {
      // Back on its feet: a Garden holder's Resurrect is the one way a unit leaves
      // the dead branch, and the death presentation has to be handed back with it.
      // Without this the rig stayed in its head-pop pose for the rest of the fight
      // (a revived zombie stood up headless), and a second death played no poof
      // because `deathAnim` never returned to its "not dying" value.
      if (tok.deathAnim >= 0) {
        tok.deathAnim = -1;
        tok.actor?.markAlive();
        // …and the pillar the source raises over the revived zombie. This edge IS the
        // revival (only Resurrect brings a unit back out of the dead branch), so no
        // separate sim signal is needed for it.
        spawnLightPillar(scene, sx + tok.hpCenterX * szs);
        scene.onStrike?.({ team: "player", sfxFile: "resurrect.mp3" });
      }
      // Every unit holds a stable size. Enemies used to swell 16% on each swing, but
      // the rigs already lunge into their attacks and the impact dust already marks
      // the hit, so the extra breathing only made them read as rubbery. Smash still
      // scales the actor rig itself below — that one IS the move.
      // A wall shrinks as it's whittled down (ground truth ZFFightWall.damage: setScale),
      // to a 0.5 floor at 0 HP — a clear "keep hitting it" cue.
      const wallShrink = u.isWall ? 0.5 + 0.5 * Math.max(0, u.hp / u.maxHp) : 1;
      tok.root.scale.set(szs * wallShrink);
      // Phase: a flickering ghost for as long as nothing can touch it.
      tok.root.alpha = u.phaseMs > 0 ? 0.35 + 0.25 * Math.abs(Math.sin(u.phaseMs / 70)) : 1;
    } else {
      // On death: puff a dust cloud once, then fade + settle out over DEATH_FADE
      // (was a lingering 18%-alpha ghost).
      if (tok.deathAnim < 0) {
        tok.deathAnim = 0;
        const midY = sy + tok.topY * 0.5 * szs;
        if (u.team === "enemy" && scene.smokeCfg) {
          // Enemy death: the source game's own poof — CivilianActorFight
          // playDeathEffect fetches the "smoke" particle (swirlCloudFX) at the
          // actor's position, so a slain enemy vanishes in a rising smoke burst.
          scene.particles.burst(scene.smokeCfg, sx, midY, 1);
        } else {
          // Zombie death (or if the smoke config failed to load): the dust puff.
          spawnPoof(scene, sx, midY, u.team === "player" ? 0xbfe39a : 0xe6d6b0);
        }
        tok.actor?.markDead(); // zombie: pop the head off, tumbling backward
      }
      tok.deathAnim += dtSec;
      // An Epic Boss holds full opacity until its authored defeat strip has played
      // out, THEN fades. Skunkarella's runs 1.2 s against a 0.45 s fade, so without
      // the hold the boss was transparent for most of its own death animation.
      const k = Math.min(
        1, Math.max(0, (tok.deathAnim - scene.epicDefeatHoldSecs(tok)) / DEATH_FADE)
      );
      tok.root.scale.set((1 - 0.28 * k) * szs);
      tok.root.alpha = 1 - k;
      tok.root.y = sy + k * 7 * szs; // slight settle downward
    }

    // Self-destruct: the blast is centred on the zombie's body, not its feet, so the
    // fireball swallows it. Fires on the tick the sim killed it, before the death
    // fade has moved the token anywhere.
    if (u.explodeFxSeq > tok.explodeFxSeq) {
      tok.explodeFxSeq = u.explodeFxSeq;
      spawnExplosion(scene, sx, sy + tok.topY * 0.5 * szs);
    }
    // Unwrapped: the bandages burst off in a puff of old linen and the Mummy stands back up.
    if (u.unwrapFxSeq > tok.unwrapFxSeq) {
      tok.unwrapFxSeq = u.unwrapFxSeq;
      spawnPoof(scene, sx, sy + tok.topY * 0.5 * szs, 0xefe3c2);
      spawnCallout(scene, u, "Unwrapped!", 0xf3e6c4);
    }
    // Treat (key `lastLaugh`): the pumpkin head bursts open; the army's heal sparkles come
    // from their own healFxSeq bumps on the same tick.
    if (u.phaseFxSeq > tok.phaseFxSeq) {
      tok.phaseFxSeq = u.phaseFxSeq;
      spawnPoof(scene, sx, sy + tok.topY * 0.5 * szs, 0xd8dcff);
      spawnCallout(scene, u, "Phase!", 0xc9d2ff);
    }
    // Teleport: a pop where it lands, at its place in the line.
    if (u.teleportFxSeq > tok.teleportFxSeq) {
      tok.teleportFxSeq = u.teleportFxSeq;
      spawnPoof(scene, sx, sy + tok.topY * 0.5 * szs, 0xb48cff);
    }
    if (u.lastLaughFxSeq > tok.lastLaughFxSeq) {
      tok.lastLaughFxSeq = u.lastLaughFxSeq;
      spawnPoof(scene, sx, sy + tok.topY * 0.6 * szs, 0xff9a2e);
      spawnCallout(scene, u, "Treat!", 0xffb347);
    }
    if (u.healFxSeq > tok.healFxSeq) {
      tok.healFxSeq = u.healFxSeq;
      if (scene.healCfg) scene.particles.burst(scene.healCfg, sx, sy + tok.topY * 0.45 * szs, 0.55);
    }
    if (u.healCastSeq > tok.healCastSeq) {
      tok.healCastSeq = u.healCastSeq;
      tok.healPose = HEAL_POSE_S;
    }
    if (u.laserFxSeq > tok.laserFxSeq) {
      tok.laserFxSeq = u.laserFxSeq;
      if (u.laserTargetId && scene.tokens.has(u.laserTargetId)) armZombieBeam(scene, u);
    }
    if (tok.healPose > 0) tok.healPose = Math.max(0, tok.healPose - dtSec);

    // Zombie rig: play the walk animation whenever it's actually moving, and
    // turn to face the way it's pacing (so waiting zombies mill back and forth).
    const visualWindupMs = visualCountdown(u.windupMs, visualLeadMs, RAID_TICK_MS);
    const visualAttackMs = visualCountdown(u.timerMs, visualLeadMs, RAID_TICK_MS);
    const windup = u.windupKey ? 1 - visualWindupMs / Math.max(1, u.windupTotal) : 0;
    // Fuse: while an Explode charge runs down, throw off sparks on a cadence that
    // tightens as it fills — the zombie is visibly building to something, rather than
    // just standing there with its arms up not attacking.
    if (u.alive && ACTIVATED_ABILITY[u.windupKey ?? ""]?.suicide) {
      tok.fuseT += dtSec;
      if (tok.fuseT >= FUSE_SPARK_S * (1 - 0.55 * Math.max(0, Math.min(1, windup)))) {
        tok.fuseT = 0;
        scene.particles.burst(FUSE_SPARKS, sx, sy + tok.topY * 0.85 * szs, 1);
      }
    } else if (tok.fuseT !== 0) {
      tok.fuseT = 0;
    }
    // Held: stars over the head. GROUND TRUTH — `stun.plist` is a `duration: -1`
    // emitter of 5 `starFX.png` particles on a 0.987 s lifespan, fired straight up
    // (angle 90, speed 138) against gravity 197, so each star arcs about 48 px and
    // falls back. The source attaches it to the stunned actor, so it keeps emitting
    // for as long as the hold lasts. Re-emitting on the authored rate rather than
    // bursting once is what covers the whole family from one code path: 1 s from
    // Random Stun / Smash / telekinesis, 2 s from a Mini Buddy ram, 3 s from an
    // Explode. Applies to BOTH teams — an enemy hold and a zombie hold are the same
    // effect, and only the sim decides who is holding whom.
    const stunCfg = scene.stunCfg;
    if (u.alive && u.stunMs > 0 && stunCfg) {
      const every = stunCfg.particleLifespan / Math.max(1, stunCfg.maxParticles);
      tok.stunT += dtSec;
      if (tok.stunT >= every) {
        tok.stunT = 0;
        scene.stunParticles.burst(
          stunCfg,
          sx + tok.hpCenterX * szs,
          sy + tok.topY * 1.02 * szs, // topY is negative — just clear of the head
          1 / stunCfg.maxParticles // one star per tick of the cadence
        );
      }
    } else if (tok.stunT !== STUN_PRIMED) {
      tok.stunT = STUN_PRIMED;
    }
    // The simulation advances at a fixed 50 ms cadence while rendering can run
    // faster. Use the velocity retained by the last simulation tick, rather than
    // comparing positions each render frame: the latter alternated moving/stopped
    // between ticks and made walking rigs twitch rapidly.
    const simMoving = Math.hypot(u.vx, u.vy) > 6;
    const exitMarch = (scene.phase === "retreat" || scene.phase === "outro") && u.team === "player" && u.alive;
    // Who the placard has benched this frame ([] on every invasion without one).
    const benchedGroups = scene.sim.signedGroups();
    if (tok.actor) {
      // Fade the damage wash on the RENDER clock, so it eases out at the display
      // cadence rather than in 50 ms sim steps. Tinting the rig container (not the
      // token root) keeps the health and focus bars out of it, and the rig's own part
      // tints — the zombie's colour, its eyes, a mutation's — multiply through
      // underneath rather than being replaced.
      if (tok.hitFlash > 0) {
        tok.hitFlash = Math.max(0, tok.hitFlash - dtSec);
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
      tok.actor.update(dtSec, moving, focusing);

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
        tok.smashSlam -= dtSec;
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
        tok.root.scale.set(szs * (1 + (CHARGE_SWELL_BY_KEY[u.sourceKey] ?? CHARGE_SWELL) * tok.chargeSwell));
      }
      // THE SMOKE BOMB WIND-UP (Endless ninjas): smoke gathers round the ninja and it greys
      // out, thicker and faster as the bomb nears, so the player sees it coming for the
      // whole 4 s. The tint and the wisp rate ARE the timer.
      if (u.alive && u.smokeWindupMs > 0) {
        const frac = 1 - u.smokeWindupMs / ENDLESS_SMOKE_WINDUP_MS;
        tok.enemyActor.container.tint = smokeTint(frac);
        tok.smokeTinted = true;
        tok.smokeWispS = (tok.smokeWispS ?? 0) - dtSec;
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
      // The Ringmaster's direct hop travels slightly right from the circus car.
      // Using that delta as his facing mirrors the asymmetric rig, leaving his
      // body to the zombies' left and his long whip over the combat origin.
      if (u.sourceKey === CIRCUS_BOSS_KEY &&
          (u.state === "descending" || u.state === "hold" || u.state === "fight")) {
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
      const enemyBase = attackClipTimeBase("enemy", u.sourceKey, u.attackName);
      const enemySourceRotated = enemyBase === null
        ? enemyProceduralPoseIsSourceRotated(u.attackName)
        : enemyBase === "source";
      const atkProg = attackProgress(
        tok.atkPhase, visualAttackMs,
        postContactTail(u.attackDamageTiming, enemySourceRotated)
      );
      let attack: EnemyAttackPose | null = enemyFighting
        ? { atkProg, damageTiming: u.attackDamageTiming, attackName: u.attackName }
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
          const sw = scene.sim.bossThrowSwing(THROW_WINDUP_MS, visualLeadMs);
          attack = sw === null
            ? null
            : { atkProg: 0.28 + 0.72 * sw, damageTiming: 0.9, clip: "throw" };
        }
      }
      const jumpingFromPerch = u.state === "descending" && u.sourceKey === CIRCUS_BOSS_KEY;
      tok.enemyActor.update(dtSec, u.alive && simMoving && !jumpingFromPerch, attack);
    }
    if (tok.frameActor) {
      tok.frameActor.time += dtSec;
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
        // Only the knight swells. The dragon gathers fire at its mouth and Zedzox swirls
        // magic above his fist instead (owner, 2026-11-13; stepVideoGameFx).
        tok.root.scale.set(szs * (1 + (kind === "shieldSlam" ? 0.14 : 0) * vgFrac));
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
    // After every pose path — rig, frame strip and Epic Boss alike — so each one's
    // strike age advances on the same schedule.
    ageAttackPhase(tok.atkPhase, dtSec * 1000);

    // Enemy bars remain visible for target readability. Owned-zombie bars stay
    // out of the way until that zombie has actually taken damage. Bars redraw
    // only when the drawn width changes (HP moves on 20 Hz sim ticks, not per
    // render frame), because clear()+redraw re-uploads geometry to the GPU.
    const frac = Math.max(0, u.hp / u.maxHp);
    // Shield Bar: a blue strip over the top of the Life bar, its own quantity. It brings
    // an owned zombie's bar up even at full Life, since there is something to read.
    const shieldFrac = Math.min(1, Math.max(0, (u.shield ?? 0) / u.maxHp));
    const hpShown = u.alive && u.state !== "carried" &&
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

  // Focus bubble: hover it over the charging zombie while it's distracted (butterfly)
  // or fully charged and awaiting release (brain); hide it otherwise.
  const bub = scene.phase === "fight" && !scene.sim.finished ? scene.sim.chargingBubble() : null;
  const thinking = scene.phase === "fight" && !scene.sim.finished
    ? scene.sim.units.find((unit) => unit.team === "player" && unit.alive &&
        unit.state === "charging" && !unit.distracted && !unit.awaitRelease)
    : undefined;
  const bubbleId = bub?.id ?? thinking?.id;
  const bubTok = bubbleId ? scene.tokens.get(bubbleId) : undefined;
  if (bubbleId && bubTok) {
    scene.bubbleUnitId = bubbleId;
    scene.bubble.visible = true;
    // Same bubble art in all three states — only what's inside it changes.
    const tex = !bub
      ? scene.bubbleTexHmm
      : bub.kind === "brain" ? scene.bubbleTexBrain : scene.bubbleTexButterfly;
    if (tex) scene.bubbleSprite.texture = tex;
    const szs = scene.sizeScale();
    scene.bubbleSprite.scale.set(-BUBBLE_SCALE * szs, BUBBLE_SCALE * szs); // track unit size
    scene.bubbleSprite.visible = true;
    // Only a distracted / awaiting-release bubble can be popped. The thinking
    // bubble is pure feedback: leaving it interactive would show a tap affordance
    // that does nothing and would swallow taps meant for the zombie under it.
    setBubbleInteractive(scene, !!bub);
    const bob = Math.sin(scene.phaseT / 260) * 3 * szs;
    scene.bubble.position.set(
      bubTok.root.x + BUBBLE_DX * szs,
      bubTok.root.y - (bubTok.base + 34) * szs + bob
    );
    const s = scene.bubble.scale.x;
    scene.bubble.scale.set(s + (1 - s) * Math.min(1, dtSec * 14)); // ease tap-feedback back
  } else {
    scene.bubble.visible = false;
    scene.bubbleSprite.visible = true;
    setBubbleInteractive(scene, false);
    scene.bubble.scale.set(1);
    scene.bubbleUnitId = null;
  }

  // Team bars, top corners.
  const barW = hudLayout.barWidth;
  const barH = 17;
  const topY = hudLayout.topY;
  const topHudH = hudLayout.topHudHeight;
  if (resized) {
    scene.topHudBack.clear()
      .rect(0, 0, W, topHudH).fill({ color: 0x15130f, alpha: 0.78 })
      .rect(0, topHudH - 4, W, 4).fill({ color: 0x090a08, alpha: 0.5 })
      .moveTo(0, topHudH - 1).lineTo(W, topHudH - 1)
      .stroke({ width: 2, color: 0xc7b78b, alpha: 0.48 });
    scene.pWrap.position.set(hudLayout.leftBarX, topY);
    scene.eWrap.position.set(hudLayout.rightBarX, topY);
    // Portraits stay inside side notches in landscape and disappear on cramped
    // mobile portrait raids; the health bars and counts remain available.
    scene.pFace.position.set(hudLayout.leftFaceX, hudLayout.faceY);
    scene.eFace.position.set(hudLayout.rightFaceX, hudLayout.faceY);
    scene.pFace.visible = !hudLayout.hidePortraits;
    scene.eFace.visible = !hudLayout.hidePortraits;
    scene.roundLabel.position.set(W / 2, topY);
    scene.doOrDieBanner.position.set(W / 2, H * 0.42);
    scene.doOrDieBanner.scale.set(Math.min(1, (W * 0.6) / Math.max(1, scene.doOrDieBanner.width / scene.doOrDieBanner.scale.x)));
    // Below the whole top block, not 22px under the countdown: at that height it landed
    // on top of the enemy's name label, which sits under the right-hand bar.
    scene.signPanel.position.set(W / 2, hudLayout.topHudHeight + 4);
    scene.bubblePanel.position.set((W - BUBBLE_PANEL_W) / 2, hudLayout.topHudHeight + 4);
    scene.retreatBtn.position.set(
      W - hudLayout.retreatRightMargin - scene.retreatBtn.width,
      H - scene.retreatBtn.height - hudLayout.retreatBottomMargin,
    );
    // Passive icons sit directly under the player's health bar; the button column
    // hangs below them (or takes their place when the army carries no passives).
    scene.passiveAbilityStrip.position.set(
      hudLayout.abilityLeft + ABILITY_PASSIVE_R,
      topHudH + ABILITY_PASSIVE_GAP + ABILITY_PASSIVE_R,
    );
    const columnTop = topHudH + ABILITY_ACTIVE_R + (scene.hasPassiveAbilities
      ? ABILITY_PASSIVE_GAP + 2 * ABILITY_PASSIVE_R + 10
      : ABILITY_ACTIVE_GAP);
    scene.activeAbilityStrip.position.set(hudLayout.abilityLeft + ABILITY_ACTIVE_R, columnTop);
    // Four buttons is the worst case an army can ask for, and four at the authored
    // pitch overhang a landscape phone's home indicator — so the pitch, not the
    // column, gives way. Re-spaced only on a resize: slot INDEXES are fixed at build
    // time, so nothing here can slide a different move under a waiting thumb.
    const step = abilityColumnStep(
      scene.activeAbilityCount,
      columnTop,
      H - safeArea.bottom - 8,
      ABILITY_ACTIVE_R,
      ABILITY_ACTIVE_STEP,
    );
    for (const c of scene.abilityCells) if (c.activated) c.cell.y = c.slot * step;
  }
  // Both team bars read green when full (drain as the team loses HP).
  scene.drawTeamBar(
    scene.pBar, scene.pFill, barW, barH,
    totals.playerHp / totals.playerMax, PLAYER_COLOR, scene.pBarState,
  );
  scene.drawTeamBar(
    scene.eBar, scene.eFill, barW, barH,
    totals.enemyHp / totals.enemyMax, PLAYER_COLOR, scene.eBarState,
  );
  scene.pLabel.text = `Zombies  ${totals.playerAlive}`;
  scene.eLabel.text = `${scene.raid.bossName || "Enemies"}  ${totals.enemyAlive}`;
  scene.eLabel.x = barW - scene.eLabel.width;

  // THE FIGHT CLOCK, and the enrage warning beside it.
  //
  // The clock is the primary reading because it is the one that ends the battle: at 0:00
  // the fight stops where it stands and the player loses (BattleSim.RAID_TIME_LIMIT_MS).
  // It used to be invisible, and the countdown in this spot was the ENRAGE timer — which
  // reads like a fight timer, runs out three minutes early, and then leaves the slot
  // blank for the rest of the battle. A player could be sixty seconds from losing a fight
  // they were winning with nothing on screen saying so.
  //
  // Enrage keeps its warning, but only when it is imminent, and as a suffix: two live
  // countdowns side by side is how the old one got misread in the first place. It is
  // dropped entirely on a cramped phone HUD, where the centre has no room beside the
  // health bars and the clock is the half that matters.
  const leftMs = scene.sim.timeRemainingMs();
  const leftS = Math.ceil(leftMs / 1000);
  const mmss = `${Math.floor(leftS / 60)}:${String(leftS % 60).padStart(2, "0")}`;
  // DO OR DIE (Halloween): the clock ran out and the overtime minute is counting down
  // with the enemy at double speed. "DO OR DIE" lands centre screen in bold and fades;
  // the clock slot keeps just the time, flashing red, so it never spills onto the bars.
  // The banner is timed on SIM time, so a paused or replayed fight shows it the same way.
  const overtimeMs = scene.sim.doOrDie ? scene.sim.doOrDieMs - leftMs : -1;
  const bannerAlpha = overtimeMs < 0 || overtimeMs > DO_OR_DIE_BANNER_MS
    ? 0
    : Math.min(1, (DO_OR_DIE_BANNER_MS - overtimeMs) / DO_OR_DIE_FADE_MS);
  if (bannerAlpha > 0 && !scene.doOrDieBanner.visible) {
    // Re-added so it draws over everything built after it (the ability strip, panels).
    scene.container.addChild(scene.doOrDieBanner);
  }
  scene.doOrDieBanner.visible = bannerAlpha > 0;
  scene.doOrDieBanner.alpha = bannerAlpha;
  if (scene.sim.doOrDie && !scene.sim.finished && !scene.doOrDieAnnounced) {
    scene.doOrDieAnnounced = true;
    scene.onDoOrDie?.();
  }
  if (scene.sim.doOrDie) {
    const on =Math.floor(performance.now() / 300) % 2 === 0;
    scene.roundLabel.text = `⏱ ${mmss}`;
    scene.roundLabel.style.fill = on ? 0xff2a2a : 0x8a0000;
    scene.roundLabel.scale.set(on ? 1.15 : 1);
  } else {
    scene.roundLabel.scale.set(1);
    const clock = `⏱ ${mmss}`;
    const enrageMs = scene.sim.roundRemainingMs();
    let warn = "";
    if (!hudLayout.hidePortraits) {
      if (scene.sim.enraged) warn = "   ⚠ ENRAGED";
      else if (enrageMs > 0 && enrageMs <= ENRAGE_WARN_MS) {
        warn = `   ⚠ ${Math.ceil(enrageMs / 1000)}s`;
      }
    }
    scene.roundLabel.text = clock + warn;
    scene.roundLabel.style.fill = leftS <= 15
      ? 0xff5a3c
      : leftS <= 60 ? 0xffcc33
      : scene.sim.enraged ? 0xffb0a0 : 0xffffff;
  }

  // The rulings. `signOffer` is null on every invasion without one, so the panel
  // simply never appears anywhere else.
  const offer = scene.sim.signOffer();
  scene.signPanel.visible = !!offer;
  if (offer) {
    const inForce = scene.sim.activeRulings();
    const picked = scene.sim.signPick();
    const key = `${offer.map((b) => b.map(rulingKey).join("+")).join("|")}|` +
      `${inForce.map(rulingKey).join("+")}|${picked}`;
    if (key !== scene.signKey) {
      scene.signKey = key;
      scene.signBench.text = inForce.length
        ? `⚖ IN FORCE: ${inForce.map(rulingLabel).join(" · ")}`
        : scene.sim.signContempt()
          ? "⚖ RULING — CHOOSE ONE, OR BOTH APPLY"
          : "⚖ RULING — CHOOSE ONE";
      for (let i = 0; i < 2; i++) {
        const bubble = scene.signBubbles[i];
        // Three looks, and the middle one earns its keep: once a choice is made the
        // panel has to keep SHOWING it, because the consequence does not arrive until
        // the next slot and a player who cannot see what they picked learns nothing
        // from what happens to them eight seconds later.
        const chosen = picked === i;
        const spent = picked !== null && !chosen;
        bubble.bg.clear()
          .roundRect(0, 0, SIGN_BUBBLE_W, SIGN_BUBBLE_H, 8)
          .fill({ color: chosen ? 0x8a6a1f : 0x241f18, alpha: spent ? 0.45 : 0.92 })
          .stroke({
            width: chosen ? 3 : 2,
            color: chosen ? 0xffd479 : 0xc7b78b,
            alpha: spent ? 0.3 : 0.85,
          });
        // ONE ICON PER RULING — one below the paired rung, two from it — spaced evenly
        // across the bubble's width.
        bubble.faces.removeChildren().forEach((child) => child.destroy({ children: true }));
        const rulings = offer[i];
        rulings.forEach((ruling, slot) => {
          const icon = buildRulingIcon(scene, ruling);
          if (!icon) return;
          icon.position.set(
            (SIGN_BUBBLE_W * (slot + 1)) / (rulings.length + 1),
            SIGN_BUBBLE_H / 2,
          );
          bubble.faces.addChild(icon);
        });
        bubble.faces.alpha = spent ? 0.45 : 1;
        // An answered offer stops taking taps at the source as well as in the sim, so a
        // stray thumb cannot record a refusal into the transcript.
        bubble.root.eventMode = picked === null ? "static" : "none";
      }
    }
    // The countdown runs every frame — it is the only part of the panel that moves, and
    // it is what turns "choose one" into "choose one NOW".
    const left = scene.sim.signChooseFrac();
    const timerW = 2 * SIGN_BUBBLE_W + SIGN_BUBBLE_GAP;
    const timerY = SIGN_BENCH_H + SIGN_BUBBLE_H + 4;
    scene.signTimer.clear()
      .rect(-timerW / 2, timerY, timerW, 3)
      .fill({ color: 0x000000, alpha: 0.35 })
      .rect(-timerW / 2, timerY, timerW * left, 3)
      .fill({ color: left < 0.3 ? 0xff5a3c : 0xffd479, alpha: 0.9 });
  }

  // The duel's smoke (raid 13): a bomb when the captain walks on and on every swap. Puffed
  // over the captain and the ninja, wherever the swap has just put them.
  if (scene.sim.smokeSeq !== scene.smokeSeen) {
    scene.smokeSeen = scene.sim.smokeSeq;
    if (scene.smokeCfg) {
      const cloud = (at: { x: number; y: number }) => {
        const szs = scene.sizeScale();
        for (let i = 0; i < SMOKE_CLOUD_PUFFS; i++) {
          const a = (i / SMOKE_CLOUD_PUFFS) * Math.PI * 2;
          scene.particles.burst(scene.smokeCfg!, at.x + Math.cos(a) * 26 * szs, at.y + Math.sin(a) * 14 * szs, 1.1);
        }
      };
      for (const u of scene.sim.units) {
        // A ninja that just bombed BACK to the front (it killed a Garden): a cloud where it
        // stood in the backline and one where it reappears.
        const back = !u.isFlanker ? scene.flankAt.get(u.id) : undefined;
        if (back) {
          scene.flankAt.delete(u.id);
          if (u.alive) {
            cloud(back);
            cloud({ x: scene.mapX(u.x), y: scene.mapY(u.y) - 30 * scene.sizeScale() });
          }
          continue;
        }
        if (!u.alive || (!u.chargeCfg && !u.isFlanker && !(u.isBoss && u.team === "enemy"))) continue;
        const tok = scene.tokens.get(u.id);
        if (!tok) continue;
        const from = u.isFlanker ? scene.smokeFrom.get(u.id) : undefined;
        if (!from) {
          scene.particles.burst(scene.smokeCfg, tok.root.x, tok.root.y - 30, 2);
          continue;
        }
        // An Endless ninja's bomb: a full cloud where it vanished AND where it lands.
        scene.smokeFrom.delete(u.id);
        cloud(from);
        cloud({ x: scene.mapX(u.x), y: scene.mapY(u.y) - 30 * scene.sizeScale() });
      }
    }
  }

  // The saucer's bubble. `bubbleCast` is null on every invasion without one, so the
  // panel simply never appears anywhere else.
  const cast = scene.sim.bubbleCast();
  scene.bubblePanel.visible = !!cast;
  if (cast) {
    const left = scene.sim.cancelsLeft();
    const locked = scene.sim.cancelLocked();
    const rows = cast.actions.length;
    const key = `${cast.actions.join(",")}|${cast.cancelled}|${left}|${locked}`;
    if (key !== scene.bubbleKey) {
      scene.bubbleKey = key;
      const panelH = BUBBLE_HEAD_H + rows * BUBBLE_ROW_H + BUBBLE_FOOT_H;
      scene.bubbleBg.clear()
        .roundRect(0, 0, BUBBLE_PANEL_W, panelH, 8)
        .fill({ color: 0x1b2430, alpha: 0.92 })
        .stroke({ width: 2, color: 0x8fd0ff, alpha: 0.85 });
      scene.bubbleHead.text = locked
        ? "🔒 LOCKED — you cancelled the last one"
        : left > 0 ? `☄ INCOMING · ${left} cancel${left === 1 ? "" : "s"} left` : "☄ INCOMING · no cancels left";
      const canCancel = left > 0 && !locked && cast.cancelled === null;
      for (let slot = 0; slot < scene.bubbleRows.length; slot++) {
        const row = scene.bubbleRows[slot];
        row.root.visible = slot < rows;
        if (slot >= rows) continue;
        const cancelled = cast.cancelled === slot;
        row.label.text = `${BUBBLE_LABEL[cast.actions[slot]]}${cancelled ? "  ✖" : ""}`;
        row.label.alpha = cancelled ? 0.45 : 1;
        const live = canCancel && !scene.playback;
        row.btnText.text = cancelled ? "stopped" : "✖ Cancel";
        // Greyed rather than hidden when a cancel is not available: "you cannot stop this
        // one" is a thing the player needs to see, and a button that vanishes mid-fight
        // reads as a bug rather than as a consequence.
        row.btnBg.clear()
          .roundRect(0, 0, BUBBLE_CANCEL_W, 24, 6)
          .fill({ color: live ? 0x2a4a63 : 0x2a2a2a, alpha: 0.92 })
          .stroke({ width: 2, color: live ? 0x8fd0ff : 0x555555, alpha: 0.8 });
        row.btn.eventMode = live ? "static" : "none";
        row.btn.alpha = live ? 1 : 0.55;
      }
    }
    // The charge bar runs every frame — it is the reaction window, and the only part of
    // the panel that moves.
    const filled = scene.sim.bubbleProgress();
    const barY = BUBBLE_HEAD_H + rows * BUBBLE_ROW_H + 4;
    scene.bubbleBar.clear()
      .rect(10, barY, BUBBLE_PANEL_W - 20, 5)
      .fill({ color: 0x000000, alpha: 0.4 })
      .rect(10, barY, (BUBBLE_PANEL_W - 20) * filled, 5)
      .fill({ color: filled > 0.7 ? 0xff5a3c : 0x8fd0ff, alpha: 0.95 });
  }
  syncBubbleBot(scene);

  // Retreat occupies the bottom-right action slot used by the farm quest control,
  // which is hidden while a battle owns the screen.
  scene.retreatBtn.visible = (scene.phase === "intro" || scene.phase === "fight")
    && !scene.sim.finished && !scene.retreatRequested;

  // Activated buttons never move and never leave; they only darken. Three states,
  // read off the sim:
  //   armed       — a zombie can perform it this instant; a tap lands.
  //   recharging  — its zombie is in position, but is mid wind-up or cooling down.
  //   unavailable — nobody is in position to perform it at all.
  // `present` (in position) is deliberately steadier than `ready` (tap lands now):
  // driving the look off `ready` alone would strobe the column between swings and
  // leave nothing to time a wind-up into. Every button stays tappable in all three
  // states — a tap the sim refuses is simply a no-op.
  // Passive icons still appear only once a carrier has advanced onto the field;
  // they aren't tap targets, so re-packing that row is harmless.
  // All of it is throttled: this changes on sim events, not per render frame.
  scene.abilityRefreshMs -= dtSec * 1000;
  if (scene.abilityRefreshMs <= 0 || resized) {
    scene.abilityRefreshMs = 150;
    // Keyed on the group's first (highest-tier) key, which is the cell's own `key` —
    // so a stacked button reads one status covering both of its moves.
    const status = new Map(scene.sim.activatedGroupStatus().map((s) => [s.keys[0], s]));
    const teamStatus = new Map(scene.sim.teamAbilityStatus().map((s) => [s.key, s.count]));
    let passiveSlot = 0;
    scene.abilityCells.forEach((c) => {
      let count: number;
      if (c.activated) {
        const st = status.get(c.key);
        count = st?.ready ?? 0;
        c.cell.tint = count > 0
          ? ABILITY_TINT_ARMED
          : st?.present ? ABILITY_TINT_RECHARGING : ABILITY_TINT_UNAVAILABLE;
        // Show the move a tap would spend. A one-move button never changes face.
        if (st) setAbilityFace(scene, c, st.key);
      } else {
        count = teamStatus.get(c.key) ?? 0;
        c.cell.visible = count > 0;
        if (!c.cell.visible) return;
        c.cell.x = passiveSlot++ * ABILITY_PASSIVE_STEP;
      }
      // One is the common case and needs no number; the badge is there to say
      // "more than one of these is available right now".
      //
      // Resurrect is the exception: its count is revives LEFT, a resource that counts
      // down and does not come back, so the last one is the number the player most
      // needs to see. It keeps its badge all the way down to 1.
      const showBadge = count > 1 || (c.key === "ressurect" && count > 0);
      if (c.badge) {
        c.badge.text = String(count);
        c.badge.visible = showBadge;
      }
      if (c.badgeDot) c.badgeDot.visible = showBadge;
    });
  }
  scene.abilityCells.forEach((c) => {
    if (c.cell.scale.x < 1) c.cell.scale.set(Math.min(1, c.cell.scale.x + dtSec * 4)); // ease tap-press back
  });

  syncProjectiles(scene);
  syncGrabbers(scene);
  syncCrabs(scene);
  syncMegaBot(scene, dtSec);
  syncFires(scene, dtSec);
}
