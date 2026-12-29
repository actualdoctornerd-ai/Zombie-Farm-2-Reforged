// The raid HUD controls: focus bubble, ability strip, team bars, the judge's sign and
// bubble panels, the bubble bot and the retreat button. Split out of RaidScene.ts.
import type { RaidScene } from "../RaidScene";
import { Container, Graphics, Rectangle, Sprite, Text, Texture } from "pixi.js";
import { raidImage } from "../../assets";
import { ABILITY_POOL } from "../../zombie/traits";
import { buildSignIcon } from "../signIcon";
import type { Ruling } from "../dualInvasion";
import {
  ABILITY_ACTIVE_R, ABILITY_PASSIVE_R, BUBBLE_BOT_POS, BUBBLE_BOT_SCALE, BUBBLE_CANCEL_W,
  BUBBLE_HEAD_H, BUBBLE_PANEL_W, BUBBLE_ROW_H, BUBBLE_SCALE, DESIGN_H, MEGA_BODY_SPRITE,
  MEGA_HEAD_DX, MEGA_HEAD_SPRITE, MEGA_Z, RULING_ART, SIGN_BENCH_H, SIGN_BUBBLE_GAP, SIGN_BUBBLE_H,
  SIGN_BUBBLE_W, SIGN_ICON_BOX, loadTex, passiveIconFrame, woodenButtonFace,
} from "./constants";
import { bgRect } from "./build";

/** The focus bubble (one, reused): the source game's thought-bubble sprite,
 *  tappable to pop the charging zombie's distraction / release it forward. Its
 *  texture is swapped each frame (butterfly vs brain vs "...") in layout(). */
export function buildBubble(scene: RaidScene) {
  const s = scene.bubbleSprite;
  s.anchor.set(0.5, 1); // bottom-center: the bubble's tail hangs just over the zombie
  s.scale.set(-BUBBLE_SCALE, BUBBLE_SCALE); // mirror over the vertical axis (tail to the left)
  if (scene.bubbleTexButterfly) s.texture = scene.bubbleTexButterfly;
  scene.bubble.addChild(s);
  scene.bubble.visible = false;
  setBubbleInteractive(scene, false);
  scene.bubble.on("pointertap", () => {
    if (scene.sim.finished || scene.playback) return;
    const bubble = scene.sim.chargingBubble();
    if (scene.bubbleUnitId && scene.sim.popBubble(scene.bubbleUnitId)) {
      scene.recordInput({ type: "bubble", unitId: scene.bubbleUnitId });
      if (bubble?.kind === "brain" && bubble.id === scene.bubbleUnitId) {
        const zombie = scene.sim.units.find((unit) => unit.id === scene.bubbleUnitId);
        if (zombie) scene.onBrainRelease?.(zombie.sourceKey);
      }
      scene.bubble.scale.set(0.8); // tap feedback, eased back in layout
    }
  });
  scene.container.addChild(scene.bubble); // above tokens so it's tappable
}

/** Arm or disarm the focus bubble's tap target (and its pointer affordance).
 *  Called every frame, so it no-ops unless the state actually flips. */
export function setBubbleInteractive(scene: RaidScene, on: boolean) {
  if (scene.bubbleInteractive === on) return;
  scene.bubbleInteractive = on;
  scene.bubble.eventMode = on ? "static" : "none";
  scene.bubble.cursor = on ? "pointer" : "default";
}

/** Build both ability strips from the army's abilities: one tappable wooden
 *  button per distinct ACTIVATED move (badge = how many zombies are ready) and
 *  one small static icon per TEAM-passive ability in play. Self-buffs aren't
 *  shown at all — the player has no decision to make about them.
 *
 *  Every activated button takes its slot in the column HERE, once, and keeps it
 *  for the whole fight. Nothing is ever removed or re-packed: a knocked-back Large
 *  used to take Smash out of the column, sliding Explode up into the space the
 *  player's thumb was already aimed at, and the next tap blew up a Small instead.
 *  A move that can't be used is darkened in place.
 *
 *  A button can, however, cover a FAMILY of moves (Explode/Explode Ver.2 — see
 *  ACTIVATED_STACKS), because five separate buttons overran the bottom of a
 *  landscape phone. Only the face changes; the slot never moves, so the thumb
 *  target the fix above protects is untouched.
 *
 *  The slot INDEX is fixed here; the pixel pitch between slots is not, because it
 *  depends on the viewport (see abilityColumnStep in layout). A slot never changes
 *  its index, and the column only re-spaces on a resize — never mid-fight from sim
 *  state — so the ordering guarantee above survives intact. */
export async function buildAbilityStrip(scene: RaidScene) {
  const groups = [
    ...scene.sim.activatedGroups.map((keys) => ({ keys, activated: true })),
    ...scene.sim.teamKeys.map((key) => ({ keys: [key], activated: false })),
  ];
  const icons = new Map<string, Texture | null>();
  await Promise.all(
    groups.flatMap(({ keys }) => keys).map(async (key) => {
      const icon = ABILITY_POOL[key]?.icon;
      icons.set(key, icon ? await loadTex(icon) : null);
    })
  );
  let activeSlot = 0;
  for (const { keys, activated } of groups) {
    const shown = activated ? scene.sim.nextInGroup(keys) : keys[0];
    const cell = makeAbilityCell(scene, keys, icons.get(shown) ?? null, activated);
    const slot = activated ? activeSlot++ : -1;
    (activated ? scene.activeAbilityStrip : scene.passiveAbilityStrip).addChild(cell.cell);
    // Only THIS button's art, so a face swap can't reach for a move the button
    // does not cover.
    const own = new Map(keys.map((key) => [key, icons.get(key) ?? null]));
    scene.abilityCells.push({ key: keys[0], ...cell, activated, icons: own, shown, slot });
    if (!activated) scene.hasPassiveAbilities = true;
  }
  scene.activeAbilityCount = activeSlot;
  // The column's pitch is decided in `layout`, which only re-runs its chrome pass on a
  // resize — and this build is async, so a layout can have already happened and banked
  // the current viewport. Invalidate that so the next one places these cells; without
  // it a strip built after the first layout sits piled at y = 0 until something resizes.
  scene.chromeW = -1;
  scene.container.addChild(scene.passiveAbilityStrip, scene.activeAbilityStrip);
}

/** Put `key`'s art on a stacked button's face, keeping the icon scaled to the cell
 *  (the two tiers' source images are not guaranteed to be the same size). */
export function setAbilityFace(_scene: RaidScene, c: RaidScene["abilityCells"][number], key: string) {
  if (c.shown === key || !c.icon) return;
  const tex = c.icons?.get(key);
  if (!tex) return;
  c.shown = key;
  c.icon.texture = tex;
  c.icon.scale.set((2 * ABILITY_ACTIVE_R * 0.68) / Math.max(tex.width, tex.height, 1));
}

/** One ability cell.
 *
 *  ACTIVATED cells are wooden buttons — the farm HUD's own plank palette, a lit
 *  bevel across the top and a dark rim — sized ABILITY_ACTIVE_R so they read as
 *  the thing you press. PASSIVE cells are half that size and keep the flat dark
 *  slot frame, so a glance separates "press me" from "you already have this". */
export function makeAbilityCell(scene: RaidScene, keys: string[], tex: Texture | null, activated: boolean) {
  const R = activated ? ABILITY_ACTIVE_R : ABILITY_PASSIVE_R;
  const cell = new Container();
  cell.addChild(activated ? woodenButtonFace(R) : passiveIconFrame(R));
  let icon: Sprite | undefined;
  if (tex) {
    const sp = new Sprite(tex);
    sp.anchor.set(0.5);
    sp.scale.set((2 * R * (activated ? 0.68 : 0.8)) / Math.max(tex.width, tex.height, 1));
    cell.addChild(sp);
    icon = sp;
  }
  // Count badge: ready-to-act zombies on a button, deployed carriers on a passive
  // icon. Either way it only earns its pixels past one, so layout() hides it at
  // exactly 1 — a badge on every icon is just noise.
  const dotR = activated ? 10 : 8;
  const badgeDot = new Graphics().circle(R - 4, -R + 4, dotR).fill(0xc0392b);
  const badge = new Text({
    text: "0",
    style: {
      fontFamily: "sans-serif", fontSize: activated ? 13 : 11,
      fontWeight: "800", fill: 0xffffff,
    },
  });
  badge.anchor.set(0.5);
  badge.position.set(R - 4, -R + 4);
  badgeDot.visible = false;
  badge.visible = false;
  cell.addChild(badgeDot, badge);
  if (activated) {
    cell.eventMode = "static";
    cell.cursor = "pointer";
    cell.on("pointertap", () => {
      if (scene.sim.finished || scene.playback) return;
      // Resolved at TAP TIME, not from the drawn face: the face refreshes on a 150 ms
      // throttle, so between refreshes it can be one move stale. Asking the sim now
      // means the tap always fires the move that is actually available — and the
      // transcript records that concrete key, which is what the server replays.
      const key = scene.sim.nextInGroup(keys);
      if (scene.sim.activate(key)) {
        scene.recordInput({ type: "ability", abilityKey: key });
        cell.scale.set(0.86); // tap feedback (eased back in layout)
      }
    });
  }
  return { cell, badge, badgeDot, icon };
}

export function buildTeamBars(scene: RaidScene) {
  // Added after the battlefield layers but before every top-HUD child, keeping it
  // behind the bars, portraits, counts, timer, retreat button, and abilities.
  scene.container.addChild(scene.topHudBack);
  const mk = (fill: Graphics) => {
    const wrap = new Container();
    const bar = new Graphics();
    wrap.addChild(bar, fill);
    const label = new Text({
      text: "",
      // Leave room for the final digit when the system fallback has
      // wider glyphs than the canvas text measurement on Windows.
      style: { fontFamily: ["Arial", "sans-serif"], padding: 4, fontSize: 16, fontWeight: "700", fill: 0xffffff },
    });
    label.y = 21;
    wrap.addChild(label);
    scene.container.addChild(wrap);
    return { wrap, bar, label };
  };
  const p = mk(scene.pFill);
  const e = mk(scene.eFill);
  scene.pLabel = p.label;
  scene.eLabel = e.label;
  scene.pWrap = p.wrap;
  scene.eWrap = e.wrap;
  scene.pBar = p.bar;
  scene.eBar = e.bar;
  // Round countdown (top-center) → turns red "ENRAGED" when the boss enrages.
  scene.roundLabel = new Text({
    text: "",
    style: { fontFamily: "sans-serif", fontSize: 18, fontWeight: "800", fill: 0xffffff },
  });
  scene.roundLabel.anchor.set(0.5, 0);
  scene.container.addChild(scene.roundLabel);
  scene.doOrDieBanner = new Text({
    text: "DO OR DIE",
    style: {
      fontFamily: "sans-serif", fontSize: 64, fontWeight: "900", fill: 0xff2a2a,
      stroke: { color: 0x14181f, width: 8 }, letterSpacing: 4,
    },
  });
  scene.doOrDieBanner.anchor.set(0.5);
  scene.doOrDieBanner.visible = false;
  scene.container.addChild(scene.doOrDieBanner);
  buildSignPanel(scene);
  buildBubblePanel(scene);
  buildRetreatButton(scene);
}

/** THE OBJECTION PANEL, under the countdown: a line saying what is barred right now, and
 *  the two bubbles the player taps to choose what is barred next.
 *
 *  Drawn shapes and text rather than the lawyer's thought-bubble art, because that art
 *  does not exist yet. It is a PLACEHOLDER, but not an optional one — the choice is the
 *  whole fight, and a fight whose central question is invisible cannot be played at all.
 *  When the art lands this becomes two bubbles over the lawyer's head; the hit targets,
 *  the countdown and the wiring below are already what that will need. */
export function buildSignPanel(scene: RaidScene) {
  scene.signBench = new Text({
    text: "",
    style: { fontFamily: "sans-serif", fontSize: 13, fontWeight: "700", fill: 0xffd479 },
  });
  scene.signBench.anchor.set(0.5, 0);
  scene.signPanel.addChild(scene.signBench);
  for (let i = 0; i < 2; i++) {
    const root = new Container();
    const bg = new Graphics();
    // The faces live in their own layer so a redraw can throw them away and rebuild
    // without touching the bubble's chrome or its hit area.
    const faces = new Container();
    root.addChild(bg, faces);
    root.position.set(
      i === 0 ? -SIGN_BUBBLE_W - SIGN_BUBBLE_GAP / 2 : SIGN_BUBBLE_GAP / 2,
      SIGN_BENCH_H,
    );
    root.eventMode = "static";
    root.cursor = "pointer";
    // An EXPLICIT hit area, because a bare Container has none: Pixi hit-tests a static
    // Container against its `hitArea` and otherwise only recurses into interactive
    // children, and a `bg` Graphics left at the default `passive` is not one. Without
    // this the bubbles draw, light up on hover in the tab, and silently take no taps —
    // which is exactly how the first cut of this panel behaved in the Raid Lab.
    root.hitArea = new Rectangle(0, 0, SIGN_BUBBLE_W, SIGN_BUBBLE_H);
    root.on("pointertap", () => tapSignBubble(scene, i));
    scene.signPanel.addChild(root);
    scene.signBubbles.push({ root, bg, faces });
  }
  scene.signPanel.addChild(scene.signTimer);
  scene.signPanel.visible = false;
  scene.container.addChild(scene.signPanel);
}

/** THE SAUCER'S BUBBLE (raid 15): what it is charging, a bar for how long you have left
 *  to decide, and a cancel button per action with the budget above them.
 *
 *  Drawn text and boxes rather than thought-bubble art and action icons, which do not
 *  exist yet — and this is the fight where that matters most, because the whole decision
 *  is "which of these do I stop". The words carry it until the icons land. */
export function buildBubblePanel(scene: RaidScene) {
  scene.bubbleHead = new Text({
    text: "",
    style: { fontFamily: "sans-serif", fontSize: 12, fontWeight: "800", fill: 0xbfe6ff },
  });
  scene.bubbleHead.anchor.set(0.5, 0.5);
  scene.bubbleHead.position.set(BUBBLE_PANEL_W / 2, BUBBLE_HEAD_H / 2 + 2);
  scene.bubblePanel.addChild(scene.bubbleBg, scene.bubbleHead, scene.bubbleBar);
  for (let slot = 0; slot < 2; slot++) {
    const root = new Container();
    root.position.set(0, BUBBLE_HEAD_H + slot * BUBBLE_ROW_H);
    const label = new Text({
      text: "",
      style: { fontFamily: "sans-serif", fontSize: 14, fontWeight: "800", fill: 0xffffff },
    });
    label.anchor.set(0, 0.5);
    label.position.set(12, BUBBLE_ROW_H / 2);
    const btnBg = new Graphics();
    const btnText = new Text({
      text: "",
      style: { fontFamily: "sans-serif", fontSize: 12, fontWeight: "800", fill: 0xffffff },
    });
    btnText.anchor.set(0.5, 0.5);
    btnText.position.set(BUBBLE_CANCEL_W / 2, 12);
    const btn = new Container();
    btn.addChild(btnBg, btnText);
    btn.position.set(BUBBLE_PANEL_W - BUBBLE_CANCEL_W - 8, (BUBBLE_ROW_H - 24) / 2);
    btn.cursor = "pointer";
    // An explicit hit area for the same reason the objection's bubbles carry one: a bare
    // static Container is tested against `hitArea` and otherwise only recurses into
    // interactive children, so without this it draws perfectly and takes no taps.
    btn.hitArea = new Rectangle(0, 0, BUBBLE_CANCEL_W, 24);
    btn.on("pointertap", () => tapCancel(scene, slot));
    root.addChild(label, btn);
    scene.bubblePanel.addChild(root);
    scene.bubbleRows.push({ root, label, btn, btnBg, btnText });
  }
  scene.bubblePanel.visible = false;
  scene.container.addChild(scene.bubblePanel);
}

/** One ruling as one icon, centred on (0, 0) inside SIGN_ICON_BOX: a class face for a
 *  Barred ruling, the ability art for everything else, and the mark that says what the
 *  ruling does to it. Null only when the art is missing, which leaves the bubble blank
 *  rather than crashing the fight. */
export function buildRulingIcon(scene: RaidScene, r: Ruling): Container | null {
  const root = new Container();
  const half = SIGN_ICON_BOX / 2;
  let mark: "down" | "up" | "x" = "x";
  if (r.kind === "barred") {
    const face = buildSignIcon(scene.assets, r.group ?? "", SIGN_ICON_BOX);
    if (!face) return null;
    root.addChild(face);
  } else {
    const art = RULING_ART[r.kind === "overruled" ? `overruled:${r.ability}` : r.kind];
    const tex = art ? scene.rulingTex.get(art.icon) : null;
    if (!art || !tex) return null;
    const sprite = new Sprite(tex);
    sprite.anchor.set(0.5);
    sprite.scale.set((SIGN_ICON_BOX * 0.9) / Math.max(tex.width, tex.height, 1));
    root.addChild(sprite);
    mark = art.mark;
  }
  const g = new Graphics();
  if (mark === "x") {
    g.moveTo(-half * 0.8, -half * 0.8).lineTo(half * 0.8, half * 0.8)
      .moveTo(half * 0.8, -half * 0.8).lineTo(-half * 0.8, half * 0.8)
      .stroke({ width: 5, color: 0x2a0000, alpha: 0.8 })
      .moveTo(-half * 0.8, -half * 0.8).lineTo(half * 0.8, half * 0.8)
      .moveTo(half * 0.8, -half * 0.8).lineTo(-half * 0.8, half * 0.8)
      .stroke({ width: 3, color: 0xff3b30 });
  } else {
    // An arrow in the bottom-right corner: down = the army gets less, up = the enemy
    // gets more (and is drawn in the lawyer's gold so it reads as THEIR gain).
    const x = half * 0.55;
    const up = mark === "up";
    const tip = up ? -half * 0.1 : half * 0.95;
    const base = up ? half * 0.95 : -half * 0.1;
    const colour = up ? 0xffc83a : 0xff3b30;
    g.poly([x - 9, base + (up ? -4 : 4), x + 9, base + (up ? -4 : 4), x, tip])
      .fill({ color: colour }).stroke({ width: 2, color: 0x2a0000, alpha: 0.8 });
  }
  root.addChild(g);
  return root;
}

/** Spend a cancel on one action. Transcribed like every other tap the verifier cannot
 *  derive; the slot rides along only when it is not the default, so a single-cast
 *  transcript reads exactly as it always has. */
export function tapCancel(scene: RaidScene, slot = 0) {
  if (scene.sim.finished || scene.playback) return;
  if (scene.sim.cancelCast(slot)) {
    scene.recordInput(slot ? { type: "castCancel", slot } : { type: "castCancel" });
  }
}

/** Raid 15 from t5: the giant McDonnell bot standing at the back. A SIGNAL, not a unit —
 *  its arrival says the blast and the army stun are now in the saucer's cycle, and its
 *  eyes light while one of them is charging. The sim knows nothing about it. */
export async function buildBubbleBot(scene: RaidScene) {
  const [bodyTex, headTex] = await Promise.all([
    loadTex(raidImage(MEGA_BODY_SPRITE)),
    loadTex(raidImage(MEGA_HEAD_SPRITE)),
  ]);
  if (!bodyTex || !headTex) return;
  const root = new Container();
  root.zIndex = MEGA_Z;
  const body = new Sprite(bodyTex);
  body.anchor.set(0.43, 1 - 0.59);
  const head = new Sprite(headTex);
  head.anchor.set(0.65, 1 - 0.361);
  head.position.set(MEGA_HEAD_DX, 0);
  root.addChild(body, head);
  scene.stageLayer.addChild(root);
  scene.bubbleBotView = { root, head, body };
}

export function syncBubbleBot(scene: RaidScene) {
  const v = scene.bubbleBotView;
  if (!v) return;
  const r = bgRect(scene);
  const s = r.scale * BUBBLE_BOT_SCALE;
  v.root.scale.set(s);
  v.root.position.set(r.left + BUBBLE_BOT_POS.x * r.scale, r.top + (DESIGN_H - BUBBLE_BOT_POS.y) * r.scale);
  // Lit while one of ITS casts is charging, dark otherwise — the same black-to-lit read
  // the raid-5 hazard uses, so a player who knows that robot knows this one.
  const cast = scene.sim.bubbleCast();
  const mine = !!cast && cast.actions.some((a, k) => k !== cast.cancelled && (a === "aoe" || a === "stunAll"));
  const k = mine ? 0.35 + 0.65 * scene.sim.bubbleProgress() : 0.12;
  const c = Math.round(255 * k);
  v.head.tint = (c << 16) | (c << 8) | c;
  const b = Math.round(255 * Math.min(0.6, k));
  v.body.tint = (b << 16) | (b << 8) | b;
}

/** Commit a choice. TRANSCRIBED for the reason every simulated tap is: the verifier
 *  cannot derive it, and an untranscribed one leaves the two fights barring different
 *  classes from here on. The sim owns the refusal — a tap after the slot has resolved,
 *  or a second tap on an offer already answered, records nothing. */
export function tapSignBubble(scene: RaidScene, option: number) {
  if (scene.sim.finished || scene.playback) return;
  const offer = scene.sim.signOfferIndex();
  if (offer === null) return;
  if (scene.sim.pickSign(offer, option)) scene.recordInput({ type: "signPick", offer, option });
}

/** A "Retreat" button (bottom-right) that ends the raid as a
 *  loss — the army flees, so no rewards and no veterancy credit.
 *  In playback it is "End Replay": close the viewer, nothing to concede. */
export function buildRetreatButton(scene: RaidScene) {
  const label = new Text({
    text: scene.playback ? "✕ End Replay" : "⚑ Retreat",
    style: { fontFamily: "sans-serif", fontSize: 14, fontWeight: "700", fill: 0xffffff },
  });
  label.position.set(12, 6);
  const bg = new Graphics()
    .roundRect(0, 0, label.width + 24, label.height + 12, 6)
    .fill({ color: scene.playback ? 0x3a4a63 : 0x8c2a2a, alpha: 0.92 })
    .stroke({ width: 2, color: scene.playback ? 0x141d2c : 0x3a0d0d });
  scene.retreatBtn.addChild(bg, label);
  scene.retreatBtn.eventMode = "static";
  scene.retreatBtn.cursor = "pointer";
  scene.retreatBtn.on("pointertap", async () => {
    if (scene.playback) {
      // The viewer bails out of the recording; the outcome was settled long ago.
      if (scene.resultFired) return;
      scene.resultFired = true;
      scene.onFinish({ ...scene.sim.outcome(), win: false, survivors: [] }, scene.simTick, []);
      return;
    }
    if (scene.retreatRequested || scene.resultFired || scene.sim.finished) return;
    if (!await scene.confirmRetreat()) return;
    if (scene.retreatRequested || scene.resultFired || scene.sim.finished) return;
    scene.recordInput({ type: "retreat" });
    scene.retreatRequested = true; // handled on the next update (safe phase change)
  });
  scene.container.addChild(scene.retreatBtn);
}
