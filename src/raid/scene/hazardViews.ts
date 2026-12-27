// Drawing the stage hazards: fires, crabs, the Mega-Robot and the trapeze grabbers.
// Split out of RaidScene.ts.
import type { RaidScene } from "../RaidScene";
import { Container, Graphics, Rectangle, Sprite } from "pixi.js";
import { raidImage } from "../../assets";
import { PixelFire } from "../pixelFireFx";
import { isMobile } from "../../platform";
import { tapsAreMouse } from "../hazardTaps";
import {
  CRAB_H, DESIGN_H, FIRE_CELL_PX, FIRE_FADE_MS, FIRE_HEAD_OVERLAP, MEGA_BALL_R, MEGA_BODY_SPRITE,
  MEGA_DARKEN_S, MEGA_EYES, MEGA_EYE_BOX, MEGA_EYE_TOUCH_BOX, MEGA_FLASH_S, MEGA_HEAD_DX,
  MEGA_HEAD_SPRITE, MEGA_HOME, MEGA_SINK_PT, MEGA_SPEED, MEGA_START, MEGA_WANDER, MEGA_Z,
  TRAPEZE_GRIP, UNIT_GROUND_NUDGE, ZOMBIE_H, clamp01, loadTex,
} from "./constants";
import { bgRect } from "./build";
import { spawnExplosion } from "./effects";

/** Mirror the burning zombies into tappable block flames. Runs after the token loop, so
 *  each token's screen position for THIS frame is already settled and the flame can be
 *  hung off it without re-deriving the projection.
 *
 *  Unlike the crab and the trapeze, this tap is TRANSCRIBED: the burn is fully simulated,
 *  so a fire the player smothered and the server did not would leave the two simulations
 *  disagreeing about how much HP that zombie has for the rest of the fight — exactly the
 *  wall desync of ruleset 14. */
export function syncFires(scene: RaidScene, dtSec: number) {
  const live = new Set<string>();
  const szs = scene.sizeScale();
  for (const u of scene.sim.burningPlayers()) {
    const tok = scene.tokens.get(u.id);
    if (!tok || !tok.root.visible) continue;
    live.add(u.id);
    let fire = scene.fires.get(u.id);
    if (!fire) {
      fire = new PixelFire(() => {
        scene.hazardTap(() => scene.sim.tapFire(u.id), { type: "fireTap", unitId: u.id });
      });
      scene.fireLayer.addChild(fire.view);
      scene.fires.set(u.id, fire);
    }
    // Sit the flame over the middle of the rig, its base a little inside the head so it
    // looks like the zombie is alight rather than wearing a hat.
    fire.view.position.set(
      tok.root.x + tok.hpCenterX * szs,
      tok.root.y + tok.topY * szs + FIRE_HEAD_OVERLAP * szs
    );
    // Fade over the last stretch of the burn so a fire about to go out reads as one, and
    // the player can see a tap is no longer worth spending.
    const fade = Math.min(1, u.burnMs / FIRE_FADE_MS);
    fire.update(dtSec, Math.max(2, Math.round(FIRE_CELL_PX * szs)), fade);
  }
  for (const [id, fire] of scene.fires) {
    if (!live.has(id)) {
      fire.destroy();
      scene.fires.delete(id);
    }
  }
}

/** Mirror the Beach crab hazards into tappable sprites. Seven taps kills one on touch
 *  and four with a mouse (see hazardTaps.ts), which frees any zombie it holds; an HP bar
 *  appears after the first tap so the player can see the rescue landing. Crabs walk the
 *  ground line, so they use mapY (not mapProjY). */
export function syncCrabs(scene: RaidScene) {
  if (!scene.crabTex) return;
  const live = new Set<string>();
  for (const c of scene.sim.crabs) {
    if (c.state === "gone") continue;
    live.add(c.id);
    let entry = scene.crabSprites.get(c.id);
    if (!entry) {
      const root = new Container();
      const body = new Sprite(scene.crabTex);
      body.anchor.set(0.5, 1); // feet on the ground line
      const bar = new Graphics();
      root.addChild(body, bar);
      root.eventMode = "static";
      root.cursor = "pointer";
      // pointerDOWN, not pointertap: a tap only fires on RELEASE, and on a moving
      // target it does not fire at all if the crab has scuttled out from under the
      // cursor before the button comes back up. Both read as a click that did nothing.
      root.on("pointerdown", () => {
        const mouse = tapsAreMouse();
        scene.hazardTap(() => scene.sim.tapCrab(c.id, mouse), { type: "crabTap", unitId: c.id, mouse });
      });
      scene.crabLayer.addChild(root);
      entry = { root, body, bar };
      scene.crabSprites.set(c.id, entry);
    }
    const { root, body, bar } = entry;
    root.position.set(scene.mapX(c.x), scene.mapY(c.y) + UNIT_GROUND_NUDGE * scene.sizeScale());
    const h = CRAB_H * scene.sizeScale();
    body.height = h;
    body.width = h * (scene.crabTex.width / Math.max(1, scene.crabTex.height));
    // Face its heading; the art faces left, so a rightward walk mirrors.
    body.scale.x = Math.abs(body.scale.x) * (c.state === "wander" && c.dir > 0 ? -1 : 1);
    body.tint = c.struckThisTick ? 0xff9a9a : 0xffffff;
    bar.clear();
    if (c.hp < c.maxHp) {
      const w = h * 1.4;
      const frac = Math.max(0, c.hp / c.maxHp);
      const by = -h - 10;
      bar.roundRect(-w / 2, by, w, 5, 3).fill({ color: 0x000000, alpha: 0.55 });
      bar.roundRect(-w / 2, by, w * frac, 5, 3).fill({ color: 0xff5252 });
    }
  }
  for (const [id, entry] of scene.crabSprites) {
    if (!live.has(id)) {
      entry.root.destroy({ children: true });
      scene.crabSprites.delete(id);
    }
  }
}

/** Build the Mega-Robot's rig into the stage layer (between backdrop and platform) and
 *  its two fireballs into their own layer above the field. */
export async function buildMegaBot(scene: RaidScene) {
  const [bodyTex, headTex] = await Promise.all([
    loadTex(raidImage(MEGA_BODY_SPRITE)),
    loadTex(raidImage(MEGA_HEAD_SPRITE)),
  ]);
  if (!bodyTex || !headTex) return;
  const root = new Container();
  root.zIndex = MEGA_Z;
  root.visible = false;
  const body = new Sprite(bodyTex);
  body.anchor.set(0.43, 1 - 0.59); // cocos Y-up pivot → Pixi Y-down anchor
  const head = new Sprite(headTex);
  head.anchor.set(0.65, 1 - 0.361);
  head.position.set(MEGA_HEAD_DX, 0);
  // The eyes: one invisible 90×40 box over both, as in the source. pointerdown rather
  // than tap, for the same reason as the crab — the robot may be moving.
  const eyes = new Container();
  const box = isMobile() ? MEGA_EYE_TOUCH_BOX : MEGA_EYE_BOX;
  eyes.hitArea = new Rectangle(
    MEGA_HEAD_DX + box.cx - box.w / 2, -box.cy - box.h / 2, box.w, box.h
  );
  eyes.cursor = "pointer";
  eyes.eventMode = "none";
  eyes.on("pointerdown", () => {
    const mouse = tapsAreMouse();
    scene.hazardTap(() => scene.sim.tapMegaBotEyes(mouse), { type: "megaBotTap", mouse });
  });
  // The helper: the source points an arrow at the eyes 5 s into a fuse nobody has
  // touched. A pulsing ring on the box says the same thing without new art.
  const hint = new Graphics();
  hint.visible = false;
  root.addChild(body, head, hint, eyes);
  scene.stageLayer.addChild(root);

  const balls = [0, 1].map(() => {
    const g = new Graphics();
    g.blendMode = "add";
    g.circle(0, 0, 1.7).fill({ color: 0xff4a00, alpha: 0.35 });
    g.circle(0, 0, 1).fill({ color: 0xff8a1a, alpha: 0.9 });
    g.circle(0, 0, 0.5).fill({ color: 0xfff3b0 });
    g.visible = false;
    scene.megaFxLayer.addChild(g);
    return g;
  });
  scene.container.addChild(scene.megaFxLayer);
  scene.megaBotView = {
    root, body, head, eyes, hint, balls,
    x: MEGA_START.x, y: MEGA_START.y, destX: MEGA_HOME.x, destY: MEGA_HOME.y,
    headLight: 0, bodyLight: 0, flashT: 0, eyeHits: 0, shotSeq: 0, blastSeq: 0,
    phase: "hidden", launchFrom: [],
  };
}

/** Mirror the Mega-Robot. The sim owns the fight (schedule, fuse, eye HP, target,
 *  blast); this owns the look: the climb, the wander, the black-to-lit tint as the
 *  eyes charge, the fireballs' swell and flight, and the sink when the fight ends. */
export function syncMegaBot(scene: RaidScene, dtSec: number) {
  const v = scene.megaBotView;
  const m = scene.sim.megaBot;
  if (!v || !m) return;
  const r = bgRect(scene);
  const s = r.scale;
  const over = scene.sim.finished;

  // --- motion (stage points, Y-up) ---
  if (m.phase !== "hidden") v.root.visible = true;
  let speed = MEGA_SPEED[0];
  if (over) {
    v.destX = v.x;
    v.destY = Math.min(v.destY, v.y - MEGA_SINK_PT);
  } else if (m.phase === "rising" || m.restless === 0) {
    v.destX = MEGA_HOME.x;
    v.destY = MEGA_HOME.y;
  } else {
    speed = MEGA_SPEED[m.restless];
    if (Math.hypot(v.destX - v.x, v.destY - v.y) < 1 || v.destY < MEGA_WANDER.y0) {
      v.destX = MEGA_WANDER.x0 + (MEGA_WANDER.x1 - MEGA_WANDER.x0) * Math.random();
      v.destY = MEGA_WANDER.y0 + (MEGA_WANDER.y1 - MEGA_WANDER.y0) * Math.random();
    }
  }
  if (m.phase !== "hidden") {
    const dx = v.destX - v.x;
    const dy = v.destY - v.y;
    const d = Math.hypot(dx, dy);
    const stepPt = speed * dtSec;
    if (d <= stepPt) { v.x = v.destX; v.y = v.destY; } else { v.x += (dx / d) * stepPt; v.y += (dy / d) * stepPt; }
  }
  v.root.scale.set(s);
  v.root.position.set(r.left + v.x * s, r.top + (DESIGN_H - v.y) * s);

  // --- light: black silhouette, lit up by the charge (head to white, body to 153) ---
  if (m.phase === "charge" && !over) {
    const C = m.chargeMs / 1000;
    const t = C - m.phaseMs / 1000;
    v.headLight = clamp01((t - 0.08 * C) / (0.3 * C));
    v.bodyLight = 0.6 * clamp01((t - 0.1 * C) / (0.4 * C));
  } else {
    v.headLight = Math.max(0, v.headLight - dtSec / MEGA_DARKEN_S);
    v.bodyLight = Math.max(0, v.bodyLight - (0.6 * dtSec) / MEGA_DARKEN_S);
  }
  if (m.eyeHits !== v.eyeHits) {
    v.eyeHits = m.eyeHits;
    v.flashT = MEGA_FLASH_S;
  }
  v.flashT = Math.max(0, v.flashT - dtSec);
  const grey = (k: number) => {
    const c = Math.round(255 * k);
    return (c << 16) | (c << 8) | c;
  };
  v.head.tint = v.flashT > 0 ? 0xff3030 : grey(v.headLight);
  v.body.tint = grey(v.bodyLight);

  // --- the eyes: tappable only while lit ---
  const charging = m.phase === "charge" && !over && !scene.playback;
  v.eyes.eventMode = charging ? "static" : "none";
  const box = MEGA_EYE_BOX;
  const hintOn = charging && m.eyeHp === m.eyeMaxHp && m.chargeMs - m.phaseMs > 2000;
  v.hint.visible = hintOn;
  if (hintOn) {
    const pulse = 0.5 + 0.5 * Math.sin(scene.hoverClock * 8);
    v.hint.clear()
      .roundRect(MEGA_HEAD_DX + box.cx - box.w / 2, -box.cy - box.h / 2, box.w, box.h, 12)
      .stroke({ color: 0xffe14d, width: 3 + 2 * pulse, alpha: 0.45 + 0.45 * pulse });
  }

  // --- fireballs ---
  const eyeScreen = MEGA_EYES.map((e) => ({
    x: v.root.x + (MEGA_HEAD_DX + e.x) * s,
    y: v.root.y - e.y * s,
  }));
  // Eyes knocked out: the source puffs `smoke.plist` off the hitbox.
  if (m.phase === "disabled" && v.phase !== "disabled" && scene.smokeCfg) {
    const cx = (eyeScreen[0].x + eyeScreen[1].x) / 2;
    const cy = (eyeScreen[0].y + eyeScreen[1].y) / 2;
    scene.particles.burst(scene.smokeCfg, cx, cy, 1.2);
  }
  v.phase = m.phase;
  if (m.shotSeq !== v.shotSeq) {
    v.shotSeq = m.shotSeq;
    v.launchFrom = eyeScreen;
  }
  const target = {
    x: scene.mapX(m.targetX),
    y: scene.mapY(m.targetY) + (UNIT_GROUND_NUDGE - ZOMBIE_H * 0.4) * scene.sizeScale(),
  };
  if (m.blastSeq !== v.blastSeq) {
    v.blastSeq = m.blastSeq;
    spawnExplosion(scene, target.x, target.y);
    scene.onStrike?.({ team: "enemy", sfxFile: "explosion.wav" });
  }
  v.balls.forEach((g, i) => {
    if (m.phase === "charge" && !over) {
      const k = 1 - m.phaseMs / Math.max(1, m.chargeMs);
      g.visible = k > 0.02;
      g.position.set(eyeScreen[i].x, eyeScreen[i].y);
      g.scale.set(MEGA_BALL_R * s * k * (1 + 0.08 * Math.sin(scene.hoverClock * 20 + i)));
    } else if (m.phase === "fire" && !over && v.launchFrom[i]) {
      const k = 1 - m.phaseMs / 1000; // the 1.0 s flight
      const from = v.launchFrom[i];
      g.visible = true;
      g.position.set(from.x + (target.x - from.x) * k, from.y + (target.y - from.y) * k);
      g.scale.set(MEGA_BALL_R * s * (1 + 0.4 * k));
    } else {
      g.visible = false;
    }
  });
}

/** Mirror the Trapeze Artist grab hazards into tappable sprites (with an HP bar while
 *  they carry a zombie). Tapping one calls sim.tapGrabber to whittle it down. */
export function syncGrabbers(scene: RaidScene, visualLeadMs = 0) {
  if (!scene.grabTex) return;
  const live = new Set<string>();
  const s = scene.sizeScale();
  for (const g of scene.sim.grabbers) {
    if (g.state === "gone") continue;
    live.add(g.id);
    let entry = scene.grabSprites.get(g.id);
    if (!entry) {
      const root = new Container();
      const pendulum = new Container();
      const ropeExtension = new Graphics();
      const body = new Sprite(scene.grabTex);
      // The two ropes terminate at x=0. Their midpoint is the real suspension point;
      // the artist occupies the far end of the long horizontal source texture.
      body.anchor.set(0, 31 / 70);
      const bar = new Graphics();
      pendulum.addChild(ropeExtension);
      pendulum.addChild(body);
      root.addChild(pendulum);
      root.addChild(bar);
      // Only the trapeze bitmap itself should be tappable.
      body.eventMode = "static";
      body.cursor = "pointer";
      // On press, not on release — see the crab above. The trapeze swings, so it is the
      // worse of the two for a click that lands and then has its target move away.
      // On raid 14 a tap drops the catch where the swing is; every other trapeze is a rescue.
      body.on("pointerdown", () => {
        if (g.drop) {
          scene.hazardTap(() => scene.sim.tapTrapeze(g.id), { type: "trapezeTap", unitId: g.id });
        } else {
          const mouse = tapsAreMouse();
          scene.hazardTap(() => scene.sim.tapGrabber(g.id, mouse), { type: "grabberTap", unitId: g.id, mouse });
        }
      });
      scene.grabLayer.addChild(root);
      entry = { root, pendulum, ropeExtension, body, bar, extensionLength: 0 };
      scene.grabSprites.set(g.id, entry);
    }
    const { root, pendulum, ropeExtension, body, bar } = entry;
    let visualRot = g.rot;
    // Tokens have been posed already. Use the drawn crown, including the
    // family height, rather than mapping the victim's sim position twice.
    const id = g.targetId ?? g.grabbedId;
    const tok = id ? scene.tokens.get(id) : undefined;
    const gripX = tok?.root.x ?? scene.mapX(g.x);
    // ZomBee's antennae project above its goggles. The head starts
    // below those whiskers, unlike the hairline on ordinary rigs.
    const crown = id && scene.sim.players.find(p => p.id === id)?.sourceKey === "ZombieActorGardenTier4"
      ? 0.78 : 0.91;
    const gripY = tok ? tok.root.y + tok.topY * tok.root.scale.y * crown : scene.mapProjY(g.y);
    const handX = TRAPEZE_GRIP.x * s, handY = TRAPEZE_GRIP.y * s;
    if (g.state === "swoop") {
      // Original staging: the suspension is dead-center and a quarter-screen above
      // the viewport. The endpoint remains hidden until the artist swings into view.
      const pivotX = scene.app.screen.width / 2;
      // Raise the off-screen pivot if even the unextended rope would
      // overshoot a tall target. Never squash the artist to fit.
      const pivotY = Math.min(-scene.app.screen.height * 0.25, gripY - Math.hypot(handX, handY));
      root.position.set(pivotX, pivotY);
      if (tok) {
        const dx = gripX - pivotX, dy = gripY - pivotY;
        const reach = Math.sqrt(Math.max(0, dx * dx + dy * dy - handY * handY));
        entry.extensionLength = Math.max(0, reach - handX);
        const contactRot = (Math.atan2(dy, dx) - Math.atan2(handY, reach)) * 180 / Math.PI;
        const progress = Math.max(0, Math.min(1, 1 - g.pauseMs / g.swingTotalMs));
        const eased = progress * progress * (3 - 2 * progress);
        visualRot = g.swingStartDeg + (contactRot - g.swingStartDeg) * eased;
        entry.approachDeg = visualRot;
      }
    } else {
      // The sim snaps to vertical (raid 8) or jumps straight into a
      // pendulum swing (raid 14). Ease the rope about the fixed palms.
      if (entry.approachDeg !== undefined) {
        entry.caughtMs ??= scene.sim.elapsed;
        const t = clamp01((scene.sim.elapsed - entry.caughtMs + visualLeadMs) / 300);
        visualRot = entry.approachDeg + (visualRot - entry.approachDeg) * t * t * (3 - 2 * t);
        if (t === 1) entry.approachDeg = undefined;
      }
      // Invert the rotated grip vector. Raid 14 keeps swinging during
      // the carry, so assuming a vertical rope loses the grip immediately.
      const angle = visualRot * Math.PI / 180;
      const along = entry.extensionLength + handX;
      root.position.set(gripX - along * Math.cos(angle) + handY * Math.sin(angle),
        gripY - along * Math.sin(angle) - handY * Math.cos(angle));
    }
    // This source is a very wide 358x70 composition. Scaling both axes uniformly
    // preserves the authored trapeze/artist proportions; assigning a square width and
    // height here used to crush the art into a squat, barely recognizable sprite.
    ropeExtension.clear();
    if (entry.extensionLength > 0) {
      ropeExtension
        .moveTo(0, -16 * s).lineTo(entry.extensionLength, -16 * s)
        .moveTo(0, 16 * s).lineTo(entry.extensionLength, 16 * s)
        .stroke({ width: Math.max(1, 2 * s), color: 0x000000, alpha: 0.9 });
    }
    body.position.set(entry.extensionLength, 0);
    body.scale.set(s);
    body.rotation = 0;
    pendulum.rotation = (visualRot * Math.PI) / 180;
    body.tint = g.struckThisTick ? 0xff9a9a : 0xffffff; // flash on a landed tap
    // Health bar (shown once it has taken a tap), so the player sees rescue progress.
    bar.clear();
    if (g.hp < g.maxHp) {
      const w = 110 * s;
      const frac = Math.max(0, g.hp / g.maxHp);
      // The suspension is offscreen. Put rescue progress over the artist.
      const bx = gripX - root.x - w / 2, by = gripY - root.y - 108 * s;
      bar.roundRect(bx, by, w, 6, 3).fill({ color: 0x000000, alpha: 0.55 });
      bar.roundRect(bx, by, w * frac, 6, 3).fill({ color: 0xff5252 });
    }
  }
  for (const [id, entry] of scene.grabSprites) {
    if (!live.has(id)) {
      entry.root.destroy({ children: true });
      scene.grabSprites.delete(id);
    }
  }
}
