// Building the raid scene: loading the stage, background and perch, and creating every
// layer before the fight starts. Split out of RaidScene.ts.
import type { RaidScene } from "../RaidScene";
import { RenderLayer, Rectangle, Sprite, Texture } from "pixi.js";
import { raidImage, zombiePortrait } from "../../assets";
import { isEpicBossKey } from "../../epicBoss/combat";
import { ALIEN_LASER_SPRITE, SimUnit } from "../BattleSim";
import { ABILITY_POOL } from "../../zombie/traits";
import { RaidLevelAsset } from "../types";
import { ABDUCTEE_KEYS } from "../alienStage";
import { PVP_ZOMBIE_SPRITE_PREFIX } from "../pvp";
import { stageRaidId } from "../RaidCatalog";
import { BASE } from "../../base";
import {
  ALIEN_BOSS_KEY, BUBBLE_BRAIN, BUBBLE_BUTTERFLY, BUBBLE_HMM, DESIGN_H, DESIGN_W, DROP_BRAIN,
  ENEMY_FRAME_COUNTS, GROUND_FY, PERCH_BIAS_FX, PERCH_SINK_F, PERCH_TWEAK, RULING_ART,
  condensedSmoke, enemyFrameUrl, enemyGroundFrameUrl, enemySprite, enemyStripUrl, loadParticle, sleighUrl,
  loadTex, parseVec,
} from "./constants";
import type { EnemyFrameSet } from "./constants";
import { buildBubble, buildAbilityStrip, buildTeamBars, buildBubbleBot } from "./controls";
import { makeToken } from "./tokens";
import { layout } from "./layout";
import { buildMegaBot } from "./hazardViews";
import { planThrownZombie } from "./effects";

const DOOR_PLATES = new Set([
  "fightBGFarm_barn.png", "fightBGCity_front.png", "fightBGPirate_front.png",
  "fightBGNinja_front.png", "fightBGCircus_car_overlay.png", "fightBGPixel_front.png",
  "fightBGHalloween2011_front.png",
]);

export async function build(scene: RaidScene) {
  // Stage: render EVERY level asset as its own parallax layer, positioned in the
  // source 480x320 design space and z-sorted, so multi-layer raids (Pirate's
  // sky/water/mid/front, City's front building, Circus's car) compose correctly —
  // not just the single lowest-z layer.
  scene.stageLayer.sortableChildren = true;
  scene.container.addChild(scene.backdrop, scene.stageLayer);
  for (const asset of scene.raid.levelAssets) {
    const tex = await loadTex(imageUrl(scene, asset.sprite));
    if (!tex) continue;
    const sp = new Sprite(tex);
    sp.zIndex = asset.z;
    // Scenery never takes a tap. The game's root stage is `static`, and Pixi hands that
    // mode down to every descendant, so a plain sprite counts as a hit anywhere inside
    // its bounding RECTANGLE, transparent pixels included, and swallows the tap. Raid 5's
    // floor art (z 3) covers the Mega-Robot's eyes (z 1) that way, which made them
    // untappable in the game even though they worked in the Raid Lab (passive stage).
    sp.eventMode = "none";
    scene.stageLayers.push({ sp, asset });
    scene.stageLayer.addChild(sp);
  }
  computePerch(scene);
  // The opaque pixels of the original front plate are the door jamb,
  // arch, potted plant or car body. Keep its cutouts and antialiasing.
  // Do not treat a full backdrop or the robot floor as a door.
  scene.container.addChild(scene.bossBackLayer);
  if (scene.perchLayer) {
    scene.stageLayer.removeChild(scene.perchLayer.sp);
    scene.stageFrontLayer.addChild(scene.perchLayer.sp);
    if (DOOR_PLATES.has(scene.perchLayer.asset.sprite) && !scene.bossFallsFromSky) {
      scene.entranceLayer = scene.container.addChild(new RenderLayer({
        sortableChildren: true, sortFunction: (a, b) => (a.parent?.zIndex ?? 0) - (b.parent?.zIndex ?? 0),
      }));
      scene.entranceLayer.eventMode = "none";
    }
  }
  scene.container.addChild(scene.stageFrontLayer);
  // The eave covers the ninja's ear and the post covers the Count's
  // cloak. Draw only the UI above these foreground pieces.
  const plate = scene.perchLayer?.asset.sprite;
  if (!scene.bossFallsFromSky && (plate === "fightBGNinja_front.png" || plate === "fightBGHalloween2011_front.png")) {
    scene.roofBarLayer = scene.container.addChild(new RenderLayer());
    scene.roofBarLayer.eventMode = "none";
  }

  // Enemy sprites: one composited actor per enemy type (farmhand/boss/…). Fall
  // back to the raid's flat enemy icon / boss portrait for types without one.
  // The alien boss's abductees arrive mid-fight, so their art has to be preloaded here
  // with the wave's — a token built at summon time has nothing to load from.
  const summonKeys = scene.summon ? ABDUCTEE_KEYS : [];
  // Same for the pixel zombie `turnZombie` stands up: it too arrives mid-fight, and its
  // frames (idle-0..3 / attack-0..2, already in ENEMY_FRAME_COUNTS) have to be on hand
  // before the boss casts or the conversion lands as a blank token.
  const turnedKeys = scene.turnedTemplate ? [scene.turnedTemplate.sourceKey] : [];
  // Friend invasions field the DEFENDER's zombies as the enemy team. Those render
  // through the same farm rigs as the player's own (see makeToken's zombieRig test),
  // so their keys must not reach the enemy-art loader below — a zombie key under
  // assets/raids/enemies/ is the Epic Boss 404 stall all over again.
  const zombieRigEnemy = (u: SimUnit) => !!u.group && !!scene.assets.zombieModels[u.sourceKey];
  const enemyKeys = [...new Set([
    ...scene.sim.units.filter((u) => u.team === "enemy" && !zombieRigEnemy(u)).map((u) => u.sourceKey),
    ...summonKeys,
    ...turnedKeys,
    ...scene.endlessArrivalKeys,
  ])];
  await Promise.all(
    enemyKeys.map(async (k) => {
      // Prefer the animated rig (part strip) when a model exists; else the flat
      // composite; else the token falls back to the raid's icon / boss portrait.
      const frameCounts = ENEMY_FRAME_COUNTS[k];
      if (frameCounts) {
        const loadFrames = async (state: "idle" | "attack", count: number) =>
          (await Promise.all(
            Array.from({ length: count }, (_, i) => loadTex(enemyFrameUrl(k, state, i)))
          )).filter((tex): tex is Texture => tex !== null);
        const frames: EnemyFrameSet = {
          idle: await loadFrames("idle", frameCounts.idle),
          attack: await loadFrames("attack", frameCounts.attack),
        };
        // Zedzox alone: his authored frames merge into the perch window's black
        // interior. Ground states use prepared transparent assets so the fight never
        // allocates canvases or guesses which black pixels belong to his outline.
        if (k === "VideoGameStageBossActor") {
          const loadGroundFrames = async (state: "idle" | "attack", count: number) =>
            (await Promise.all(
              Array.from({ length: count }, (_, i) => loadTex(enemyGroundFrameUrl(k, state, i)))
            )).filter((tex): tex is Texture => tex !== null);
          const groundIdle = await loadGroundFrames("idle", frameCounts.idle);
          const groundAttack = await loadGroundFrames("attack", frameCounts.attack);
          if (groundIdle.length === frameCounts.idle) frames.groundIdle = groundIdle;
          if (groundAttack.length === frameCounts.attack) frames.groundAttack = groundAttack;
        }
        scene.enemyFrames.set(k, frames);
      } else if (scene.assets.enemyModels[k]) {
        scene.enemyStrip.set(k, await loadTex(enemyStripUrl(k)));
      } else if (!isEpicBossKey(k)) {
        // NOT for an Epic Boss. Its key names an event, so `assets/raids/enemies/
        // EpicBoss:dr-groundhog.png` cannot exist — and asking anyway is not free:
        // `Assets.load` spends about THREE SECONDS discovering that (it falls back
        // from createImageBitmap to an <img> element, which has its own failure
        // delay), the result is never cached, so every attempt pays it again, and
        // the whole battle build is sitting on this await while it happens.
        //
        // Nothing was gained for the wait. An Epic Boss is drawn from its own folder
        // — the animation strips loaded below, or `bossTexture` through the fallback
        // — so this branch could only ever store a null. Reported as the Groundhog
        // battle "not loading" and showing a green screen: the farm is hidden and the
        // battle HUD is inside the scene, so until the scene lands there is nothing
        // on screen but the stage's clear colour. On a phone on mobile data that wait
        // is far longer than three seconds. See epicBoss/combat.isEpicBossKey.
        scene.enemyTex.set(k, await loadTex(enemySprite(k)));
      }
    })
  );
  // Zanta's sleigh (Slay Ride), only for an army that can board it.
  if (scene.sim.players.some((p) => p.abilities.includes("slayRide"))) {
    const [back, front] = await Promise.all(["back", "front"].map((half) => loadTex(sleighUrl(half))));
    if (back && front) scene.sleighTex = { back, front };
  }
  // A boss with combat art but no animation strips — the three reconstructed Epic
  // Bosses, whose atlases shipped without the frame metadata needed to cut strips —
  // is registered under its own source key so the token below builds it as a
  // full-size static sprite. Without this it matched no branch and fell through to
  // the last-resort portrait circle, fighting as a 34 px disc instead of a boss.
  if (scene.bossTexture && !Object.keys(scene.bossAnimationDefs ?? {}).length) {
    const bossKeys = new Set(
      scene.sim.units.filter((u) => u.isBoss && !scene.enemyTex.get(u.sourceKey))
        .map((u) => u.sourceKey)
    );
    if (bossKeys.size) {
      const tex = await loadTex(scene.bossTexture);
      for (const key of bossKeys) scene.enemyTex.set(key, tex);
    }
  }
  const enemyUrl = scene.raid.enemyIcon ? raidImage(scene.raid.enemyIcon) : "";
  const bossUrl = scene.bossTexture || (scene.raid.bossPortrait ? raidImage(scene.raid.bossPortrait) : "");
  const fallbackUrls = new Map<string, string>();
  for (const u of scene.sim.units) {
    if (u.team !== "enemy") continue;
    if (scene.enemyFrames.get(u.sourceKey) || scene.enemyTex.get(u.sourceKey)
      || scene.enemyStrip.get(u.sourceKey)) continue;
    fallbackUrls.set(u.id, u.isBoss ? bossUrl : enemyUrl);
  }
  const uniq = [...new Set([...fallbackUrls.values()].filter(Boolean))];
  const texCache = new Map<string, Texture | null>();
  await Promise.all(uniq.map(async (url) => texCache.set(url, await loadTex(url))));
  for (const [id, url] of fallbackUrls) scene.texByUnit.set(id, texCache.get(url) ?? null);
  if (scene.bossAnimationDefs && scene.bossImageBase) {
    const base = scene.bossImageBase;
    await Promise.all(Object.entries(scene.bossAnimationDefs).map(async ([name, def]) => {
      const sheet = await loadTex(`${base}${def.file}`);
      if (!sheet) return;
      const frames: Texture[] = [];
      for (let i = 0; i < def.frameCount; i++) frames.push(new Texture({
        source: sheet.source,
        frame: new Rectangle(i * def.cellWidth, 0, def.cellWidth, def.cellHeight),
      }));
      scene.bossFrames.set(name, frames);
    }));
  }

  // A spawned wall (Ninja carrotWall / Robot junkWall) uses its own bossAction sprite.
  // Preload it under its source key so the lazily-built token draws it, not a fallback
  // circle. sourceKey is the sprite name minus ".png" (see RaidManager wall template).
  if (scene.wallTemplate) {
    scene.enemyTex.set(
      scene.wallTemplate.sourceKey,
      await loadTex(raidImage(`${scene.wallTemplate.sourceKey}.png`))
    );
  }

  // Alien boss rides a UFO — preload its two ship sprites so makeToken can build it.
  if (scene.sim.units.some((u) => u.isBoss && u.sourceKey === ALIEN_BOSS_KEY)) {
    [scene.ufoBackTex, scene.ufoFrontTex] = await Promise.all([
      loadTex(raidImage("ufo_bossShipBack.png")),
      loadTex(raidImage("ufo_bossShip.png")),
    ]);
  }

  // Effects never take a tap. The game's root stage is `static` and Pixi hands that
  // mode down, so any plain sprite, Text or Graphics counts as a hit and SWALLOWS
  // the tap meant for what is under it (see the scenery note in the stage loader).
  // Players reported zombie lasers and damage numbers blocking the pixel zombie,
  // and the top robot's thrown junk blocking the Mega-Robot's eyes. `none` prunes
  // each of these layers from hit-testing entirely.
  for (const visualOnly of [
    scene.beamLayer, scene.projLayer, scene.fxLayer, scene.particles.container,
    scene.stunParticles.container, scene.brainLayer, scene.megaFxLayer, scene.stageMatte,
  ]) visualOnly.eventMode = "none";

  // The Circus trapeze swings behind the zombies it targets. Add its layer first
  // so every zombie, including the carried one, remains readable in front of it.
  if (scene.grabberSprite) scene.container.addChild(scene.grabLayer);
  // Beam-down pillars go in BEFORE the tokens, because the source puts them there:
  // `summonBoss:` adds the column at the arriving actor's `zOrder - 1`. In front, an
  // opaque full-height bar would white out the very unit it is delivering.
  scene.container.addChild(scene.beamLayer);
  scene.tokenLayer.sortableChildren = true; // depth-sorted via per-token zIndex bands
  scene.container.addChild(scene.tokenLayer);
  for (const u of scene.sim.units) scene.tokens.set(u.id, makeToken(scene, u));

  // Preload boss projectile sprites (chicken/bucket/debris).
  scene.container.addChild(scene.projLayer);
  scene.container.addChild(scene.fxLayer); // death poofs draw above everything
  scene.container.addChild(scene.particles.container); // impact dust / confetti on top
  // Stun stars sit above the dust: they arc over a head that the impact dust from the
  // very hit that caused the stun is also covering.
  scene.container.addChild(scene.stunParticles.container);
  scene.container.addChild(scene.brainLayer); // boss loot arcs above combat particles
  [scene.bashCfg, scene.confettiCfg, scene.smokeCfg, scene.healCfg, scene.stunCfg] = await Promise.all([
    loadParticle("bash"),
    loadParticle("confetti"),
    loadParticle("smoke"),
    loadParticle("healSingle"),
    loadParticle("stun"),
  ]);
  scene.beamSmokeCfg = scene.smokeCfg && condensedSmoke(scene.smokeCfg);
  for (const opt of scene.bossThrow?.options ?? []) {
    if (scene.projTex.has(opt.sprite)) continue;
    // A PvP formation defense throws its MINI, so the projectile is drawn from the
    // species portrait rather than the raid image folder. `zombie:<key>` is the
    // marker (src/raid/pvp.ts); every other sprite resolves exactly as before.
    const zombieKey = opt.sprite.startsWith(PVP_ZOMBIE_SPRITE_PREFIX)
      ? opt.sprite.slice(PVP_ZOMBIE_SPRITE_PREFIX.length)
      : "";
    const url = zombieKey ? zombiePortrait(zombieKey) : raidImage(opt.sprite);
    const tex = await loadTex(url);
    scene.projTex.set(opt.sprite, tex);
    if (zombieKey && tex) planThrownZombie(scene, opt.sprite, url, zombieKey, tex);
  }
  // The alien laser bolt. Without this it fell through to the generic "no art" hazard
  // dot — an orange circle. The art is the source's own alienLaser.plist emitter baked
  // into one sprite (5 additive ring01FX quads fading red -> yellow over 0.2 s).
  if (scene.sim.units.some((u) => u.isBoss && u.sourceKey === ALIEN_BOSS_KEY)) {
    scene.projTex.set(ALIEN_LASER_SPRITE, await loadTex(raidImage(`${ALIEN_LASER_SPRITE}.png`)));
  }
  // Trapeze Artist art; its layer was inserted behind the zombies above.
  if (scene.grabberSprite) {
    scene.grabTex = await loadTex(raidImage(scene.grabberSprite));
  }
  // Beach crab art + layer (tappable while it wanders and while it hauls a zombie).
  if (scene.crabSprite) {
    scene.crabTex = await loadTex(raidImage(scene.crabSprite));
    scene.container.addChild(scene.crabLayer);
  }
  // The Mega-Robot: body/head behind the platform art, fireballs above the field.
  if (scene.sim.megaBot) await buildMegaBot(scene);
  // Raid 12: the ability art the ruling icons are drawn from.
  if (scene.sim.hasSign()) {
    await Promise.all(Object.values(RULING_ART).map(async ({ icon }) => {
      if (scene.rulingTex.has(icon)) return;
      const src = ABILITY_POOL[icon]?.icon;
      scene.rulingTex.set(icon, src ? await loadTex(src) : null);
    }));
  }
  // Raid 15 from t5: the giant bot at the back, as a signal (see buildBubbleBot).
  if (scene.sim.bubbleGiantBot()) await buildBubbleBot(scene);
  // Flames ride above every unit: the fire has to be tappable through whatever rig is
  // burning, and it reads as sitting ON the zombie rather than behind it.
  scene.container.addChild(scene.fireLayer);
  // Added after every battlefield layer so the complete stage rectangle behaves
  // as an aperture. HUD and controls are added later and remain unobscured.
  scene.container.addChild(scene.stageMatte);

  // Team-bar face badges are stable team identities rather than whichever unit
  // happened to be selected: generic zombie on the left, active boss on the right.
  const bossFaceUrl = scene.bossPortrait ||
    (scene.raid.bossPortrait ? raidImage(scene.raid.bossPortrait) : bossUrl);
  const [zFace, eFace] = await Promise.all([
    loadTex(`${BASE}assets/ui/topbar_zombie_icon.png`),
    bossFaceUrl ? loadTex(bossFaceUrl) : Promise.resolve(null),
  ]);

  buildTeamBars(scene);
  scene.fillFaceBadge(scene.pFace, zFace, 0x8bc34a, 0.7);
  scene.fillFaceBadge(scene.eFace, eFace, 0xef5350);
  await buildAbilityStrip(scene);
  [scene.bubbleTexButterfly, scene.bubbleTexBrain, scene.bubbleTexHmm, scene.brainTex] = await Promise.all([
    loadTex(BUBBLE_BUTTERFLY),
    loadTex(BUBBLE_BRAIN),
    loadTex(BUBBLE_HMM),
    loadTex(DROP_BRAIN),
  ]);
  buildBubble(scene);
  layout(scene);
}

export function imageUrl(scene: RaidScene, file: string): string {
  return scene.imageBase ? `${scene.imageBase}${file}` : raidImage(file);
}

export function bgRect(scene: RaidScene) {
  const W = scene.app.screen.width;
  const H = scene.app.screen.height;
  const c = scene.bgRectCache;
  if (c && c.W === W && c.H === H) return c.r;
  const scale = Math.min(W / DESIGN_W, H / DESIGN_H); // CONTAIN — whole scene visible
  const w = DESIGN_W * scale;
  const h = DESIGN_H * scale;
  const left = (W - w) / 2;
  const top = (H - h) / 2;
  const r = { left, top, w, h, scale, groundY: top + GROUND_FY * h };
  scene.bgRectCache = { W, H, r };
  return r;
}

// Stand the boss on top of the tallest RIGHT-SIDE structure (barn/silo/front
// building/circus car) — the piece enemies emerge from. Raids without one (Aliens,
// Beach, Tree World) keep the default up-right sky perch, so their boss hovers
// (the Alien "UFO" reads as floating). Perch is stored as a fraction of the stage
// rect so it survives resizes.
export function computePerch(scene: RaidScene) {
  let best: { sp: Sprite; asset: RaidLevelAsset } | null = null;
  for (const layer of scene.stageLayers) {
    const [ax] = parseVec(layer.asset.anchor);
    if (ax >= 0.9 && layer.asset.z >= 3 && (!best || layer.asset.z > best.asset.z)) {
      best = layer;
    }
  }
  if (!best) {
    applyPerchTweak(scene); // sky-perch raids still take their per-raid nudge
    return;
  }
  scene.perchLayer = best; // this layer gets drawn in front of the boss (leg occlusion)
  const [ax, ay] = parseVec(best.asset.anchor);
  const [px, py] = parseVec(best.asset.position);
  const tw = best.sp.texture.width;
  const th = best.sp.texture.height;
  // Perch LEFT-of-centre on the structure. Structures are right-edge anchored, so a
  // big boss centred on the structure hangs off the screen's right edge; biasing it
  // toward the structure's left keeps it on-screen and over the building (not the
  // silo tip). tw*0.5 = centre; tw*PERCH_BIAS_FX pulls it left.
  const centerX = px - ax * tw + tw * PERCH_BIAS_FX;
  // Sink the perch BELOW the structure's top edge so the boss stands down behind
  // the roof (its legs hidden by the structure it renders behind), not floating on
  // the peak. topY is the top edge (design y, Y-up); subtract to move the feet down.
  const topY = py + (1 - ay) * th - PERCH_SINK_F * th;
  scene.perchFX = centerX / DESIGN_W;
  scene.perchFY = (DESIGN_H - topY) / DESIGN_H; // screen fraction from the top
  applyPerchTweak(scene);
}

/** Nudge the computed perch by this raid's per-raid tuning override (if any).
 *
 *  Keyed by the STAGE's raid, not this one's: a dual invasion stands its boss on a
 *  borrowed structure, so it needs that structure's correction. Keyed by `raid.id` the
 *  four of them fell through the table entirely and every one of their bosses floated. */
export function applyPerchTweak(scene: RaidScene) {
  const tw = PERCH_TWEAK[stageRaidId(scene.raid)];
  if (!tw) return;
  scene.perchFX += tw.dx ?? 0;
  scene.perchFY += tw.dy ?? 0;
}
