// The per-frame layout pass: places and animates every token, bar and overlay from the
// sim's state. Split out of RaidScene.ts.
import { Sprite, type Texture } from "pixi.js";
import type { RaidScene } from "../RaidScene";
import {
  BOSS_STRUCT_X, BOSS_STRUCT_Y, CHARGE_X, ENEMY_HOLD_X, ENEMY_SPAWN_X, SimUnit, TELEPORT_PX,
} from "../BattleSim";
import { ACTIVATED_ABILITY } from "../../zombie/abilities";
import { RAID_TICK_MS } from "../replay";
import {
  heldDropOffset, interpolatePosition, knockBackDrawX, isOffstageBossReentryFrame, playerStagingOffset,
  visualCountdown,
} from "../renderInterpolation";
import { isMobile } from "../../platform";
import { readSafeAreaInsets } from "../../safeArea";
import { clearRaidPerch, computeRaidHudLayout } from "../raidHudLayout";
import {
  ALIEN_BOSS_KEY, BOSS_HAND_DX, BOSS_HAND_FY, CENTER_Y, CIRCUS_BOSS_KEY, DEATH_FADE, DESIGN_H, DESIGN_W,
  EPIC_BOSS_EXIT_MS, FUSE_SPARKS, FUSE_SPARK_S, HEAL_POSE_S, LETTERBOX_BOT, LETTERBOX_TOP,
  NINJA_BOSS_KEY, PLAYER_STAGING_NUDGE_FX, STUN_PRIMED, UFO_HOVER_HALF_PERIOD_SEC, UFO_HOVER_PX,
  UNIT_GROUND_NUDGE, parseVec, type Token,
} from "./constants";
import { bgRect } from "./build";
import { makeToken } from "./tokens";
import { stationShift } from "./enemyPlacement";
import { standsDown } from "../sim/dualMechanics";
import { syncFires, syncCrabs, syncMegaBot, syncGrabbers } from "./hazardViews";
import {
  spawnPoof, spawnExplosion, spawnCallout, spawnLightPillar, armZombieBeam, syncProjectiles,
} from "./effects";
import {
  layoutAbilityColumn, layoutDuelSmoke, layoutFightClock, layoutFocusBubble, layoutRulings,
  layoutSaucerBubble, layoutTeamBars,
} from "./hudOverlay";
import {
  animateEnemyRig, animateEpicBoss, animateFrameActor, animateZombieRig, drawUnitBars,
} from "./unitRigs";

/** What every per-unit pass of one layout() frame shares. */
export interface LayoutFrame {
  /** The stage's on-screen rectangle (bgRect). */
  r: { left: number; top: number; w: number; h: number; scale: number; groundY: number };
  /** Seconds since the last frame (0 for a static re-layout). */
  dtSec: number;
  /** How far rendering runs ahead of the last sim tick, in ms. */
  visualLeadMs: number;
  /** Screen y of the boss's perch on the structure. */
  perchY: number;
  toX: (sx: number) => number;
  toY: (sy: number) => number;
  /** A unit's position interpolated between its last two ticks. */
  renderPos: (u: SimUnit) => { x: number; y: number };
  /** A boss's screen position: perched, descending, or on the ground. */
  bossPos: (u: SimUnit, x: number, y: number) => [number, number];
}

/** Recompute all screen positions from the current viewport + sim state.
 *  `dtSec` drives the zombie walk animation (0 for a static re-layout). */
export function layout(scene: RaidScene, dtSec = 0) {
  scene.hoverClock += dtSec;
  const W = scene.app.screen.width;
  const H = scene.app.screen.height;
  const r = bgRect(scene);
  const safeArea = readSafeAreaInsets();
  const hudLayout = computeRaidHudLayout(W, H, safeArea, isMobile());
  // Keep the header fixed to the resting perch throughout the fight.
  const boss = scene.sim.boss;
  const roof = boss && scene.tokens.get(boss.id);
  const fit = roof?.placement;
  if (fit && roof && boss.sourceKey !== "CityStageActorBoss" &&
      (fit.roofY !== undefined || boss.sourceKey === "VideoGameStageBossActor")) {
    const scale = scene.sizeScale() * fit.perchScale;
    const x = r.left + scene.perchFX * r.w + fit.perch * r.scale;
    const y = r.top + (fit.roofY !== undefined ? fit.roofY * r.scale : scene.perchFY * r.h);
    clearRaidPerch(hudLayout, x + ((fit.roofBarX ?? roof.hpCenterX) - roof.base) * scale,
      y + (roof.topY - (roof.hpText ? 25 : 8)) * scale);
  }
  const safeKey = `${safeArea.top},${safeArea.right},${safeArea.bottom},${safeArea.left},${hudLayout.hidePortraits}`;
  // Everything that depends only on the viewport (stage layers, letterbox fills,
  // HUD chrome) is drawn once per resize, not per frame: each Graphics.clear()
  // re-tessellates and re-uploads geometry, which mobile GPUs pay dearly for.
  const resized = W !== scene.chromeW || H !== scene.chromeH || safeKey !== scene.chromeSafeKey;
  scene.chromeW = W;
  scene.chromeH = H;
  scene.chromeSafeKey = safeKey;

  if (resized) layoutStage(scene, W, H, r);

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
  const perchBase = r.left + scene.perchFX * r.w;
  const perchY = r.top + scene.perchFY * r.h;
  const bossPos = (u: SimUnit, x: number, y: number): [number, number] => {
    // Perched: on the structure. Descending: slide right off-screen at perch height
    // (behind the structure — reads as exiting through the entrance). Emerging/hold/
    // fight: a normal ground unit, walking in from the right to the attack spot.
    const placement = scene.tokens.get(u.id)?.placement;
    const perchX = perchBase + (placement?.perch ?? 0) * r.scale;
    const roofY = placement?.roofY !== undefined ? r.top + placement.roofY * r.scale
      : perchY + (u.sourceKey === "FarmStageActorBoss" && placement ? 3.5 * r.scale : 0);
    if (u.state === "structure") return [perchX, roofY];
    if (u.state === "descending") {
      if (u.sourceKey === CIRCUS_BOSS_KEY) {
        const t = Math.max(0, Math.min(1, (y - BOSS_STRUCT_Y) / (CENTER_Y - BOSS_STRUCT_Y)));
        const landing = u.stationX ?? ENEMY_HOLD_X;
        const groundX = scene.fieldX(landing) + scene.bossGroundOffset.x * scene.sizeScale()
          + (placement ? stationShift(placement, scene.laneStage, landing) : 0) * r.scale;
        const groundY = toY(CENTER_Y) +
          (UNIT_GROUND_NUDGE + scene.bossGroundOffset.y) * scene.sizeScale();
        // A small upward arc makes the direct descent read as a jump rather than
        // a linear float. The simulation supplies the deterministic progress.
        return [
          perchX + (groundX - perchX) * t,
          perchY + (groundY - perchY) * t - Math.sin(Math.PI * t) * 30 * scene.sizeScale(),
        ];
      }
      // Apply walking velocity to the actual perch, not a lerp to a
      // fixed offscreen x. The latter accelerated the furthest-left rigs.
      const travel = placement?.exitDistance ?? DESIGN_W + 120 - scene.perchFX * DESIGN_W;
      const walk = Math.max(0, x - BOSS_STRUCT_X) / (ENEMY_SPAWN_X - BOSS_STRUCT_X) * travel * r.scale;
      return [perchX + walk, roofY];
    }
    return [toX(x), toY(y)];
  };

  const f: LayoutFrame = { r, dtSec, visualLeadMs, perchY, toX, toY, renderPos, bossPos };

  // Both team bars read against live sums the sim owns — never against a total
  // captured at construction, which drifts from the units it claims to measure as
  // team auras come and go (see BattleSim.teamTotals).
  const totals = scene.sim.teamTotals();
  // Pose riders last, even when the Mini precedes its carrier in the
  // roster. This also follows staging offsets, shoves and a carried Large.
  let riders: SimUnit[] | undefined;
  for (const u of scene.sim.units) {
    if (u.state === "carried" && u.buddyCarrierId) (riders ??= []).push(u);
    else layoutUnit(scene, f, u);
  }
  if (riders) for (const rider of riders) layoutUnit(scene, f, rider);

  layoutFocusBubble(scene, dtSec);
  layoutTeamBars(scene, hudLayout, resized, W, H, safeArea, totals);
  layoutFightClock(scene, hudLayout);
  layoutRulings(scene);
  layoutDuelSmoke(scene);
  layoutSaucerBubble(scene);
  layoutAbilityColumn(scene, dtSec, resized);

  syncProjectiles(scene);
  syncGrabbers(scene, visualLeadMs);
  syncCrabs(scene);
  syncMegaBot(scene, dtSec);
  syncFires(scene, dtSec);
}

/** Place the stage layers and fill the letterbox; runs once per resize. */
function layoutStage(scene: RaidScene, W: number, H: number, r: LayoutFrame["r"]): void {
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

/** Preserve the foreground's actual cutouts. The Ringmaster jumps in
 * front of the car and never uses its side door. */
export function layoutEntrance(scene: RaidScene, u: SimUnit, tok: Token, bossWrappingOffstage: boolean) {
  if (u.isBoss && tok.placement) {
    const above = u.state === "structure" || u.state === "descending";
    const barX = above ? tok.placement.roofBarX ?? tok.hpCenterX : tok.hpCenterX;
    tok.hp.x = barX;
    if (tok.hpText) tok.hpText.x = barX;
    const layer = scene.roofBarLayer;
    if (layer && above && tok.hp.parentRenderLayer !== layer) {
      layer.attach(tok.hp);
      if (tok.hpText) layer.attach(tok.hpText);
    } else if (layer && !above && tok.hp.parentRenderLayer === layer) {
      layer.detach(tok.hp);
      if (tok.hpText) layer.detach(tok.hpText);
    }
  }
  if (scene.entranceLayer && tok.placement) {
    const art = tok.enemyActor?.container ?? tok.frameActor?.sprite;
    const inDoor = !u.isFlanker && tok.root.parent === scene.tokenLayer &&
      !bossWrappingOffstage && u.sourceKey !== CIRCUS_BOSS_KEY;
    if (art && inDoor && art.parentRenderLayer !== scene.entranceLayer) scene.entranceLayer.attach(art);
    if (art && !inDoor && art.parentRenderLayer === scene.entranceLayer) scene.entranceLayer.detach(art);
  }
}

/** Everything one unit's token does this frame. */
function layoutUnit(scene: RaidScene, f: LayoutFrame, u: SimUnit): void {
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
    return;
  }
  // Raid 13's wave waits behind the doorway during the captain's duel.
  // Retire the entire token (including the bar) once the retreat finishes.
  if (scene.sim.duel?.standDownX && u.state === "hold" &&
      f.renderPos(u).x >= ENEMY_HOLD_X + scene.sim.duel.standDownX && standsDown(scene.sim, u)) {
    tok.root.visible = false;
    return;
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
    return;
  }
  tok.root.visible = true;

  // The sim drops a generic boss from perch height to ground height on the same
  // tick that its state becomes "emerging". ENEMY_SPAWN_X fully hides normal
  // enemies, but not the much wider bosses, which used to flash down in front of
  // the zombies for one render interval. Finish that wrap at the elevated,
  // explicitly offstage exit point; the following tick begins the ground walk-in.
  const bossWrappingOffstage = u.isBoss && u.sourceKey !== CIRCUS_BOSS_KEY &&
    isOffstageBossReentryFrame(u.state, u.prevY, u.y, BOSS_STRUCT_Y);

  // Perched and departing bosses go behind the roof. Ground actors
  // keep their bars and tap targets in the normal token layer.
  // In the duel a non-boss captain can swap onto the ninja's perch.
  if ((u.isBoss || (scene.sim.duel && u.chargeCfg)) && scene.perchLayer) {
    const wantLayer =
      u.state === "structure" ||
      (u.state === "descending" && u.sourceKey !== CIRCUS_BOSS_KEY) ||
      bossWrappingOffstage
        ? scene.bossBackLayer
        : scene.tokenLayer;
    if (tok.root.parent !== wantLayer) wantLayer.addChild(tok.root);
  }

  layoutEntrance(scene, u, tok, bossWrappingOffstage);

  const { sx, sy, szs, bossLeaving } = placeUnit(scene, f, u, tok, bossWrappingOffstage);

  updateUnitLife(scene, f, u, tok, sx, szs, sy);

  playUnitFx(scene, f, u, tok, sx, sy, szs);

  const { windup, visualAttackMs } = updateWindupAndStun(scene, f, u, tok, sx, sy, szs);
  // The simulation advances at a fixed 50 ms cadence while rendering can run
  // faster. Use the velocity retained by the last simulation tick, rather than
  // comparing positions each render frame: the latter alternated moving/stopped
  // between ticks and made walking rigs twitch rapidly.
  const simMoving = Math.hypot(u.vx, u.vy) > 6;
  const exitMarch = (scene.phase === "retreat" || scene.phase === "outro") && u.team === "player" && u.alive;
  // Who the placard has benched this frame ([] on every invasion without one).
  const benchedGroups = scene.sim.signedGroups();
  animateZombieRig(scene, f, u, tok, benchedGroups, simMoving, exitMarch, windup, visualAttackMs);
  animateEnemyRig(scene, f, u, tok, szs, sx, sy, visualAttackMs, simMoving);
  animateFrameActor(scene, f, u, tok, visualAttackMs, szs);

  animateEpicBoss(scene, u, tok, bossLeaving, visualAttackMs);
  layoutSleigh(scene, u, tok);
  drawUnitBars(scene, f, u, tok, windup);
}

/** Slay Ride drawing (owner, 2026-12-11): how high Zanta sits in the sleigh, as a fraction of
 *  his height, and how many 4-px depth bands he sorts behind the reindeer while riding. */
const SLEIGH_SEAT_F = 0.45;
const SLEIGH_DEPTH_BANDS = 8;

/** Slay Ride: Zanta sits in the sleigh, behind the presents, from the moment he steps out
 *  with a team harnessed until he reaches the line. The sleigh's own size and seat are
 *  fractions of his height, so it fits whichever stage scale the token is drawn at. */
function layoutSleigh(scene: RaidScene, u: SimUnit, tok: Token): void {
  const riding = u.alive && u.abilities.includes("slayRide") && (u.sleighing ||
    (u.state === "charging" && scene.sim.players.some((p) => p.sleighLeadId === u.id && p.alive)));
  if (!riding || !tok.actor || !scene.sleighTex) {
    if (tok.sleigh?.back.visible) {
      tok.sleigh.back.visible = tok.sleigh.front.visible = false;
      if (tok.actor) tok.actor.container.y = tok.actorBaseY;
    }
    return;
  }
  const actor = tok.actor.container;
  if (!tok.sleigh) {
    const part = (tex: Texture) => {
      const sp = new Sprite(tex);
      sp.anchor.set(0.46, 1);
      sp.scale.set((Math.abs(tok.topY) * 1.7) / Math.max(1, tex.width));
      return sp;
    };
    tok.sleigh = { back: part(scene.sleighTex.back), front: part(scene.sleighTex.front) };
    tok.root.addChildAt(tok.sleigh.back, tok.root.getChildIndex(actor));
    tok.root.addChildAt(tok.sleigh.front, tok.root.getChildIndex(actor) + 1);
  }
  const bob = u.sleighing ? Math.sin(scene.sim.elapsed / 70) * Math.abs(tok.topY) * 0.025 : 0;
  tok.sleigh.back.visible = tok.sleigh.front.visible = true;
  tok.sleigh.back.y = tok.sleigh.front.y = bob;
  actor.y = tok.actorBaseY + tok.topY * SLEIGH_SEAT_F + bob;
}

/** Position a unit's token for this frame (boss perch, knockback, carried/grabbed states) and set its depth. */
function placeUnit(
  scene: RaidScene, f: LayoutFrame, u: SimUnit, tok: Token, bossWrappingOffstage: boolean,
): { sx: number; sy: number; szs: number; bossLeaving: boolean } {
  // Units track the stage size: their whole token (rig + bars) is scaled by szs,
  // so a smaller window shrinks them with the background instead of leaving them
  // fixed-pixel giants. szs also scales unit-space offsets (drop, poof, settle).
  const szs = scene.sizeScale();
  const groundDrop = UNIT_GROUND_NUDGE * szs;
  const pos = f.renderPos(u);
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
  const onPerch = u.state === "structure" && scene.sim.duel && u.chargeCfg;
  let [sx, sy] = u.isBoss || onPerch
    ? f.bossPos(u, pos.x, pos.y) : [f.toX(pos.x), f.toY(pos.y) + groundDrop];
  if (u.team === "player") {
    const stagingOffsetPx = f.r.w * PLAYER_STAGING_NUDGE_FX;
    const stagingOffsetSim = stagingOffsetPx / scene.scaleX();
    const stagingState = u.state === "carried" && u.buddyCarrierId ? "waiting" : u.state;
    sx -= playerStagingOffset(stagingState, pos.x, CHARGE_X, stagingOffsetSim) * scene.scaleX();
  }
  if (bossWrappingOffstage) {
    sx = f.r.left + f.r.w + 120 * f.r.scale;
    sy = f.perchY;
  } else if (tok.placement && !u.isFlanker && u.state !== "structure" && u.state !== "descending") {
    // Interpolation can still be finishing the walk on the first hold tick.
    let x = pos.x;
    if (scene.sim.duel?.standDownX && !u.isBoss && !u.chargeCfg && u.state === "hold" && x > ENEMY_HOLD_X) {
      const retreat = standsDown(scene.sim, u) ? (x - ENEMY_HOLD_X) / scene.sim.duel.standDownX : 0;
      x = ENEMY_HOLD_X + retreat * (ENEMY_SPAWN_X - ENEMY_HOLD_X);
    }
    sx = scene.fieldX(x) + stationShift(tok.placement, scene.laneStage, x) * f.r.scale;
  }
  // The shorter captain still needs the snow ledge after a smoke swap.
  // A fitted ninja already has his own baseline behind the snow.
  if (tok.placement?.roofY === undefined && (onPerch || (u.sourceKey === NINJA_BOSS_KEY &&
      (u.state === "structure" || u.state === "descending") && tok.enemyActor))) {
    const ninja = onPerch && scene.sim.boss ? scene.tokens.get(scene.sim.boss.id) : undefined;
    sy += Math.max(0, -(ninja ?? tok).topY) * 0.5 * szs;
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
    // The pilot is centred on its origin. Align its landing with the wave.
    if (u.sourceKey === ALIEN_BOSS_KEY && !scene.bossFallsFromSky) {
      sx = scene.fieldX(pos.x) + 26 * f.r.scale;
    }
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
    const carrierTok = scene.tokens.get(u.buddyCarrierId);
    if (carrierTok) {
      const height = -carrierTok.topY * carrierTok.root.scale.y;
      const tx = carrierTok.root.x - height * 0.28;
      const ty = carrierTok.root.y - height * 0.76;
      const mountMs = visualCountdown(u.buddyMountMs, f.visualLeadMs, RAID_TICK_MS);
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
      // On raid 14 the first carry tick still stores the overhead pivot
      // in g.x. Use the victim, which starts at contact and then swings.
      sx = scene.mapX(u.x);
      sy = scene.mapProjY(u.y);
      // The big top switches directly from the victim's lane position to
      // a moving swing. Ease into that first span, then track it exactly.
      if (g.drop && !g.swingMs) tok.swingFrom = { x: u.x, y: u.y };
      if (g.drop && tok.swingFrom) {
        const t = Math.min(1, ((g.swingMs ?? 0) + f.visualLeadMs) / 300);
        const blend = t * t * (3 - 2 * t);
        sx += (scene.mapX(tok.swingFrom.x) - sx) * (1 - blend);
        sy += (scene.mapProjY(tok.swingFrom.y) - sy) * (1 - blend);
        if (t === 1) tok.swingFrom = undefined;
      }
      tok.heldAt = { x: sx, y: sy };
      tok.dropT = 0;
    }
    // Held by a Beach crab: pinned at the crab's spot on the ground line, riding
    // along once it starts hauling.
    const c = scene.sim.crabs.find((cr) => cr.grabbedId === u.id);
    if (c) {
      sx = scene.mapX(c.x);
      sy = scene.mapY(c.y) + UNIT_GROUND_NUDGE * scene.sizeScale();
    }
  }
  // Let go mid-lift (she was tapped down, or the fight ended): fall to the lane.
  const dropping = tok.heldAt !== null && u.alive && u.state !== "grabbed";
  if (u.state !== "grabbed" && tok.swingFrom) tok.swingFrom = undefined;
  if (dropping) {
    tok.dropT += f.dtSec;
    const dy = heldDropOffset(tok.heldAt!.y, sy, tok.dropT);
    if (dy === null) tok.heldAt = null;
    else {
      sx += heldDropOffset(tok.heldAt!.x, sx, tok.dropT) ?? 0;
      sy += dy;
    }
  } else if (!u.alive) tok.heldAt = null;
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
  // Zanta in his sleigh sorts a few bands back, so the reindeer pulling it draw in front of
  // the sleigh whichever formation row each one is standing in (owner, 2026-12-11).
  const sledBack = tok.sleigh?.back.visible ? SLEIGH_DEPTH_BANDS : 0;
  const depth = u.isBoss ? 100000 : u.state === "grabbed" || dropping ? 90000 : u.alive ? Math.round(sy / 4) - sledBack : 0;
  if (tok.root.zIndex !== depth) tok.root.zIndex = depth;
  return { sx, sy, szs, bossLeaving };
}

/** The perched boss's throwing hand, the spawn puff, and the alive/revive/death presentation. */
function updateUnitLife(
  scene: RaidScene, f: LayoutFrame, u: SimUnit, tok: Token, sx: number, szs: number, sy: number,
): void {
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
    //
    // `reviveFxSeq` catches the revive with no death on screen before it: a zombie that
    // fell on the deciding tick and was stood up on that same tick (resurrectAtFightEnd).
    if (tok.deathAnim >= 0 || u.reviveFxSeq > tok.reviveFxSeq) {
      tok.reviveFxSeq = u.reviveFxSeq;
      tok.deathAnim = -1;
      tok.actor?.markAlive();
      // …and the pillar the source raises over the revived zombie.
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
    const fit = u.state === "structure" || u.state === "descending"
      ? tok.placement?.perchScale : tok.placement?.groundScale;
    tok.root.scale.set(szs * wallShrink * (fit ?? 1));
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
    tok.deathAnim += f.dtSec;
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
}

/** One-shot effects the sim has signalled since the last frame (explode, unwrap, phase, teleport, heals, lasers). */
function playUnitFx(
  scene: RaidScene, f: LayoutFrame, u: SimUnit, tok: Token, sx: number, sy: number, szs: number,
): void {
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
  if (tok.healPose > 0) tok.healPose = Math.max(0, tok.healPose - f.dtSec);
}

/** Wind-up and attack countdowns for this frame, plus the Explode fuse and the stun stars. */
function updateWindupAndStun(
  scene: RaidScene, f: LayoutFrame, u: SimUnit, tok: Token, sx: number, sy: number, szs: number,
): { windup: number; visualAttackMs: number } {
  // Zombie rig: play the walk animation whenever it's actually moving, and
  // turn to face the way it's pacing (so waiting zombies mill back and forth).
  const visualWindupMs = visualCountdown(u.windupMs, f.visualLeadMs, RAID_TICK_MS);
  const visualAttackMs = visualCountdown(u.timerMs, f.visualLeadMs, RAID_TICK_MS);
  const windup = u.windupKey ? 1 - visualWindupMs / Math.max(1, u.windupTotal) : 0;
  // Fuse: while an Explode charge runs down, throw off sparks on a cadence that
  // tightens as it fills — the zombie is visibly building to something, rather than
  // just standing there with its arms up not attacking.
  if (u.alive && ACTIVATED_ABILITY[u.windupKey ?? ""]?.suicide) {
    tok.fuseT += f.dtSec;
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
    tok.stunT += f.dtSec;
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
  return { windup, visualAttackMs };
}
