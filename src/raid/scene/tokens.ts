// Tokens: the drawn actor for each combatant (zombie rig, enemy frames, Epic Boss strip,
// health bar). Split out of RaidScene.ts.
import type { RaidScene } from "../RaidScene";
import { AnimatedSprite, Container, Graphics, Sprite, Text } from "pixi.js";
import { SimUnit } from "../BattleSim";
import { RaidActor } from "../RaidActor";
import { EnemyActor } from "../EnemyActor";
import { alienTintFor } from "../alienStage";
import { zombieRaidHeightScale } from "../../zombie/displayScale";
import { visibleMutations } from "../../zombie/mutationVisibility";
import { newAttackPhase } from "../attackPhase";
import { enemyPlacement } from "./enemyPlacement";
import { stageRaidId } from "../RaidCatalog";
import {
  ALIEN_BOSS_KEY, BOSS_COLOR, BOSS_H, BOSS_H_SCALE, EPIC_ART_TOP_F, ENEMY_COLOR, ENEMY_FORWARD_FX, ENEMY_H,
  ENEMY_H_SCALE, STUN_PRIMED, UFO_ANCHOR_DY, UFO_BACK_ANCHOR, UFO_FRONT_ANCHOR, UFO_GROUP_H,
  UFO_GROUP_W, UFO_PILOT_BOX, UFO_PILOT_SCALE, UFO_SHIP_BOX, ZOMBIE_H,
} from "./constants";
import type { Token } from "./constants";

export function getRegularZombieNativeHeight(scene: RaidScene): number {
  if (scene.regularZombieNativeHeight === null) {
    const reference = new RaidActor(
      scene.assets, "ZombieActorRegularTier1", 0, "Regular",
    );
    scene.regularZombieNativeHeight = reference.getNativeSizingHeight();
  }
  return scene.regularZombieNativeHeight;
}

// CombatEngine averages the damage of a raid enemy's attacks into one unnamed
// swing. Recover the primary pose once, using the contact time it kept. As in
// primaryDamageTiming, the highest frequency wins, then the first entry on ties.
// This never rolls a second attack or attributes a special effect to a swing.
function primaryPoseName(scene: RaidScene, u: SimUnit): string | undefined {
  let best: { name: string; frequency: number } | undefined;
  for (const move of scene.assets.enemyStats[u.sourceKey]?.attacks ?? []) {
    if (scene.assets.raidAttacks[move.name]?.damageTiming !== u.attackDamageTiming) continue;
    if (!best || move.frequency > best.frequency) best = move;
  }
  return best?.name;
}

export function makeToken(scene: RaidScene, u: SimUnit): Token {
  const root = new Container();
  let actor: RaidActor | undefined;
  let enemyActor: EnemyActor | undefined;
  let frameActor: Token["frameActor"];
  let epicActor: AnimatedSprite | undefined;
  let epicAnim: string | undefined;
  let base = 22;
  let hpCenterX = 0;
  let topY = -60;
  let actorBaseScale = 1;
  let actorBaseY = 0;
  const ufoParts: Sprite[] = [];
  let pilotBars: Token["pilotBars"];
  let restWidth = 0;

  // A defender zombie in a friend invasion fights on the ENEMY team but is drawn by
  // the same farm rig path as the player's own — `group` marks a player-zombie
  // taxonomy, which no authored enemy/wall/summon/turned unit carries.
  const zombieRig = u.team === "player" || (!!u.group && !!scene.assets.zombieModels[u.sourceKey]);
  if (zombieRig) {
    // Real farm-style zombie rig (with the walk animation). Most families use
    // their authored raid height; Headless retains its actual farm silhouette.
    // `u.id` is the owned zombie's roster id (CombatEngine builds player units
    // from it), so the battlefield honours the same per-zombie mutation toggles
    // as its card and its farm rig. Presentation only — the sim never reads the
    // mask, and the stats it fights with already have the bonuses baked in.
    // (A defender's `d<n>` id has no local visibility prefs, so its full mask shows.)
    actor = new RaidActor(
      scene.assets, u.sourceKey, visibleMutations(u.id, u.mutation), u.group, u.color,
    );
    if (u.team === "enemy") actor.setFacingFromDelta(-1); // square up to the attackers
    const b = actor.getSizingBounds();
    const heightScale = zombieRaidHeightScale(
      u.group ?? (u.isHeadless ? "Headless" : u.isGarden ? "Garden" : "Regular"),
      u.className ?? "Green",
      u.sourceKey,
      actor.getNativeSizingHeight(),
      getRegularZombieNativeHeight(scene),
    );
    const targetHeight = ZOMBIE_H * heightScale;
    const s = targetHeight / Math.max(1, b.height);
    actor.container.scale.set(s);
    actor.container.y = -(b.y + b.height) * s; // stand its feet at the origin
    root.addChild(actor.container);
    base = Math.max(14, (b.width * s) / 2);
    topY = -targetHeight;
    // Remember the base transform so the Smash grow can scale the rig about its
    // FEET (container.y scales with the same factor) without moving the HP bar.
    actorBaseScale = s;
    actorBaseY = actor.container.y;
  } else {
    const targetH = u.isBoss
      ? BOSS_H * (BOSS_H_SCALE[u.sourceKey] ?? 1)
      : ENEMY_H * (ENEMY_H_SCALE[u.sourceKey] ?? 1);
    const initialEpicAnim = u.state === "falling" && scene.bossFrames.has("fly") ? "fly" : "enter";
    epicAnim = initialEpicAnim;
    const epicFrames = u.isBoss ? scene.bossFrames.get(initialEpicAnim) ?? scene.bossFrames.get("idle") : undefined;
    if (epicFrames?.length) {
      const sp = new AnimatedSprite(epicFrames);
      const def = scene.bossAnimationDefs?.[initialEpicAnim] ?? scene.bossAnimationDefs?.idle;
      sp.anchor.set(0.5, 1);
      sp.scale.set(targetH / Math.max(1, epicFrames[0].height));
      sp.animationSpeed = def ? 1 / (60 * def.frameSeconds) : 0.2;
      sp.loop = initialEpicAnim === "fly";
      sp.play();
      root.addChild(sp);
      base = Math.max(16, epicFrames[0].width * sp.scale.x / 2);
      topY = -targetH * (1 - (EPIC_ART_TOP_F[u.sourceKey] ?? 0));
      epicActor = sp;
    } else {
    const strip = scene.enemyStrip.get(u.sourceKey) ?? null;
    const model = scene.assets.enemyModels[u.sourceKey];
    const tex = scene.enemyTex.get(u.sourceKey) ?? null;
    const frames = scene.enemyFrames.get(u.sourceKey);
    if (frames?.idle.length) {
      const sp = new Sprite(frames.idle[0]);
      sp.anchor.set(0.5, 1);
      const s = targetH / Math.max(1, frames.idle[0].height);
      sp.scale.set(s);
      root.addChild(sp);
      restWidth = frames.idle[0].width * s;
      base = Math.max(16, frames.idle[0].width * s / 2);
      topY = -targetH;
      frameActor = {
        sprite: sp, idle: frames.idle, attack: frames.attack,
        groundIdle: frames.groundIdle, groundAttack: frames.groundAttack, time: 0,
      };
    } else if (strip && model) {
      // Animated rig: assemble from the part strip and fit to the role height.
      const ea = new EnemyActor(strip, model, u.sourceKey, u.isBoss);
      const b = ea.container.getLocalBounds();
      const s = targetH / Math.max(1, b.height);
      ea.container.scale.set(s);
      ea.container.y = -(b.y + b.height) * s; // stand its feet at the origin
      // Pull an over-wide rig forward (screen-left) so it doesn't overhang the stage's
      // right edge at the doorway hold spot. Fraction of the RENDERED width, so it
      // tracks the contain-fit stage automatically.
      const forwardX = (ENEMY_FORWARD_FX[u.sourceKey] ?? 0) * b.width * s;
      ea.container.x = -forwardX;
      root.addChild(ea.container);
      base = Math.max(16, (b.width * s) / 2);
      // Enemy rig parts are authored in positive model-space coordinates. Their
      // feet/sim origin remains at x=0, so center the HP bar on the rendered rig
      // bounds rather than on that origin (which put nearly every bar to the left).
      hpCenterX = (b.x + b.width / 2) * s - forwardX;
      restWidth = b.width * s;
      topY = -(b.height * s);
      enemyActor = ea;
      const tint = alienTintFor(u.sourceKey, u.id);
      if (tint !== null) ea.applyTint(tint);
    } else if (tex) {
      const sp = new Sprite(tex);
      sp.anchor.set(0.5, 1); // feet at the origin
      const s = targetH / Math.max(1, tex.height);
      sp.scale.set(s); // composites already face LEFT toward the zombies — no mirror
      root.addChild(sp);
      base = Math.max(16, (tex.width * s) / 2);
      topY = -targetH;
    } else {
      // Fallback: the old portrait circle token.
      const R = u.isBoss ? 34 : 22;
      const color = u.isBoss ? BOSS_COLOR : ENEMY_COLOR;
      const t = scene.texByUnit.get(u.id) ?? null;
      root.addChild(new Graphics().circle(0, 0, R).fill(t ? 0x161616 : color));
      if (t) {
        const body = new Sprite(t);
        body.anchor.set(0.5);
        body.scale.set((R * 2 * 1.06) / Math.max(t.width, t.height, 1));
        const mask = new Graphics().circle(0, 0, R).fill(0xffffff);
        root.addChild(mask, body);
        body.mask = mask;
      }
      root.addChild(new Graphics().circle(0, 0, R).stroke({ width: 3, color, alpha: 0.95 }));
      base = R;
      topY = -(R + 9);
    }
    }
  }

  // Alien boss rides a UFO: the small back dome BEHIND the pilot, the saucer + glass
  // dome IN FRONT (its transparent centre shows the alien through the canopy). Laid out
  // straight from the rig — see the UFO_* constants for the disassembly this comes from.
  if (scene.ufoFrontTex && u.isBoss && u.sourceKey === ALIEN_BOSS_KEY && enemyActor) {
    // The SAUCER is the boss's silhouette, so it — not the pilot — is what gets fitted
    // to the boss height. Everything else follows at its authored ratio.
    const targetH = BOSS_H * (BOSS_H_SCALE[u.sourceKey] ?? 1);
    const k = targetH / UFO_GROUP_H;
    const ps = UFO_PILOT_SCALE * k; // the rig is authored at 1.0 px, drawn at 0.58

    const b = enemyActor.container.getLocalBounds();
    enemyActor.container.scale.set(ps);
    // Seat the pilot's art box where the rig puts it relative to the boss's feet,
    // rather than bottom-aligning it to the token origin (its feet parts hang below).
    enemyActor.container.x = UFO_PILOT_BOX.left * k - b.x * ps;
    enemyActor.container.y = UFO_PILOT_BOX.bottom * k - (b.y + b.height) * ps;

    if (scene.ufoBackTex) {
      const back = new Sprite(scene.ufoBackTex);
      back.anchor.set(UFO_BACK_ANCHOR.x, 1 - UFO_BACK_ANCHOR.y); // cocos y-up -> pixi y-down
      back.scale.set(k);
      back.position.set(0, UFO_ANCHOR_DY * k);
      root.addChildAt(back, 0); // zOrder - 1: behind the pilot rig
      ufoParts.push(back);
    }
    const front = new Sprite(scene.ufoFrontTex);
    front.anchor.set(UFO_FRONT_ANCHOR.x, 1 - UFO_FRONT_ANCHOR.y);
    front.scale.set(k);
    front.position.set(0, UFO_ANCHOR_DY * k);
    root.addChild(front); // zOrder + 1: in front of the pilot, below the bars added next
    ufoParts.push(front);

    // Bars and hit-width now belong to the saucer, not the pilot inside it.
    base = (UFO_GROUP_W * k) / 2;
    hpCenterX = (UFO_SHIP_BOX.left + UFO_GROUP_W / 2) * k;
    topY = UFO_SHIP_BOX.top * k;
    // …until he lands and the saucer is destroyed, at which point the silhouette is the
    // 0.58 pilot alone and the bars have to shrink onto him. Derived from the same rig
    // box the seating above uses: its left edge and top are the authored UFO_PILOT_BOX
    // (times the fit factor), and its width is the rig's own, drawn at the pilot scale.
    pilotBars = {
      base: (b.width * ps) / 2,
      hpCenterX: UFO_PILOT_BOX.left * k + (b.width * ps) / 2,
      topY: UFO_PILOT_BOX.top * k,
    };
  }

  // Weapon reach should not dictate health-bar width. Enemy bars use compact,
  // role-based caps while player bars retain their body-relative sizing.
  if (u.team === "enemy") base = Math.min(base, u.sourceKey === "FarmStageActorBoss" ? 51 : u.isBoss ? 55 : 42);
  // Keep the saucer and its separately mapped laser muzzles, special targets
  // and formation defenders on their own coordinate paths.
  const placement = restWidth && scene.raid && u.team === "enemy" && !scene.bossFallsFromSky &&
      !u.isSummon && !u.isWall && !u.isTurned && !ufoParts.length
    ? enemyPlacement(stageRaidId(scene.raid), u.sourceKey, scene.perchFX, {
        width: restWidth, hpX: hpCenterX, halfBar: base,
        rig: enemyActor && u.isBoss ? {
          x: enemyActor.container.x, y: enemyActor.container.y, scale: enemyActor.container.scale.x,
        } : undefined,
      })
    : undefined;
  // Health bar sits ABOVE the head (enemies red, players green — set in layout).
  const hp = new Graphics();
  hp.x = hpCenterX;
  hp.y = topY - 8;
  root.addChild(hp);

  // …and its number sits just above it, when the player asked for one. Bottom-centre
  // anchored so it grows upward off the bar rather than over the unit's head.
  let hpText: Text | undefined;
  if (scene.showHealthNumbers) {
    hpText = new Text({
      text: "",
      style: {
        fill: 0xffffff, fontSize: 12, fontWeight: "bold",
        stroke: { color: 0x14181f, width: 3 },
      },
    });
    hpText.anchor.set(0.5, 1);
    hpText.position.set(hpCenterX, topY - 10);
    hpText.visible = false;
    root.addChild(hpText);
  }

  // Focus/charge bar sits below the feet; only shown while a zombie charges.
  const charge = new Graphics();
  charge.y = 8;
  root.addChild(charge);

  // A boss on a perch structure renders BEHIND it (legs occluded by the roof);
  // everyone else, including a boss with no structure (sky-perch UFO), is in front.
  const layer = u.isBoss && scene.perchLayer ? scene.bossBackLayer : scene.tokenLayer;
  layer.addChild(root);
  // Player tokens are visual only: focus/ability input lives in the separate
  // bubble and HUD controls. Keeping zombies out of pointer hit-testing lets the
  // visually lower Circus trapeze remain tappable even behind a Large zombie.
  // An enemy with no tap of its own (below: walls, tap-to-weaken chargers, turned
  // pixel zombies) is visual only too — a passive token under the static stage
  // would otherwise swallow taps aimed at a hazard drawn behind it (the Mega-Robot's
  // eyes sit behind the whole field).
  root.eventMode = "none";
  // A summoned wall (carrotWall / junkWall) is tappable to chip it (ZFFightWall touch),
  // in addition to the zombies attacking it. The wall is a fully simulated enemy, so
  // every tap MUST be transcribed or the
  // verifier keeps fighting a wall the player already knocked down.
  if (u.isWall) {
    root.eventMode = "static";
    root.cursor = "pointer";
    root.on("pointertap", () => {
      scene.hazardTap(() => scene.sim.tapWall(u.id), { type: "wallTap", unitId: u.id });
    });
  }
  // Endless's Dr. Groundhog: tapping him through a slam's wind-up weakens the slam.
  if (u.chargeCfg?.tapReduce) {
    root.eventMode = "static";
    root.cursor = "pointer";
    root.on("pointertap", () => {
      scene.hazardTap(() => scene.sim.tapCharge(u.id), { type: "chargeTap", unitId: u.id });
    });
  }
  // A converted PIXEL ZOMBIE is the other fully-simulated tap target. Its body is a
  // million hit points — the army cannot chew through it, and it is not meant to; the
  // taps are how you break it open and get your zombie back. Transcribed for the same
  // reason the wall's taps are.
  if (u.isTurned) {
    root.eventMode = "static";
    root.cursor = "pointer";
    root.on("pointertap", () => {
      scene.hazardTap(() => scene.sim.tapTurned(u.id), { type: "turnedTap", unitId: u.id });
    });
  }
  return {
    root, actor, enemyActor, frameActor, placement, epicActor, epicAnim: epicActor ? epicAnim : undefined,
    ufoParts: ufoParts.length ? ufoParts : undefined,
    pilotBars,
    primaryPoseName: enemyActor ? primaryPoseName(scene, u) : undefined,
    hp, hpText, charge, base, hpCenterX, topY, atkCount: 0,
    atkPhase: newAttackPhase(u.cooldownMs),
    hitFlash: 0, chargeSwell: 0, heldAt: null, dropT: 0, deathAnim: -1, emerged: false, hpKey: -1, chargeKey: -1,
    smashSlam: -1, wasSmashWindup: 0, actorBaseScale, actorBaseY,
    healFxSeq: 0, healCastSeq: 0, healPose: 0, laserFxSeq: 0,
    explodeFxSeq: 0, reviveFxSeq: 0, unwrapFxSeq: 0, lastLaughFxSeq: 0, phaseFxSeq: 0, teleportFxSeq: 0, fuseT: 0, stunT: STUN_PRIMED,
  };
}

export function playEpic(scene: RaidScene, sprite: AnimatedSprite, name: string, loop: boolean): void {
  const frames = scene.bossFrames.get(name);
  const def = scene.bossAnimationDefs?.[name];
  if (!frames?.length || !def) return;
  sprite.textures = frames;
  sprite.animationSpeed = 1 / (60 * def.frameSeconds);
  sprite.loop = loop;
  sprite.gotoAndPlay(0);
}
