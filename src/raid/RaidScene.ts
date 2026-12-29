// The live raid battle scene (Phase 1). A full-screen Pixi layer that renders a
// BattleSim: a cover-fit stage background, a token per combatant (zombie
// portrait / enemy icon / boss portrait) with a health bar, and top-corner team
// bars (total HP + unit count). Zombies march in, the fight plays out live, and
// survivors march off on a win — then onFinish(outcome) hands the result back to
// RaidManager.finishRaid for rewards.
//
// Scope note: the boss is a plain fighter here; its structure, thrown
// projectiles, phase-2 re-entry, charge bars, distractions, and ability effects
// are later phases (see IMPLEMENTATION_RAIDS_PLAN.md). Tokens are placeholder
// portraits, not side-view stage actors.
//
// Layout: this class holds the scene state, update() and teardown. Building, the per-frame
// layout, tokens, controls, hazards and effects live in ./scene/ (docs/ARCHITECTURE.md).
import { Application, Container, Graphics, RenderLayer, Sprite, Text, Texture } from "pixi.js";
import { GameAssets } from "../assets";
import { buildFight } from "./buildFight";
import { ALIEN_LASER_SPRITE, BattleSim, BOSS_STRUCT_Y, FIELD_W } from "./BattleSim";
import { ParticleField, ParticleConfig, starTexture } from "./Particles";
import {
  BossThrowConfig, CombatUnit, RaidDef, RaidLevelAsset, RaidOutcome, SummonConfig,
} from "./types";
import { RAID_MAX_INPUTS, RAID_TICK_MS, type RaidReplayInput } from "./replay";
import { advanceRaidArmy, raidArmyHasExited } from "./raidOutro";
import { zombieBasicAttackName } from "./zombieAttackPresentation";
import { PixelFire } from "./pixelFireFx";
import type { DamageTally } from "./combatNumbers";
import { HIT_FLASH_SEC } from "./hitFlash";
import { markStruck } from "./attackPhase";
import { getShowDamageNumbers, getShowHealthNumbers } from "../prefs";
import {
  selectTickPresentation, type RaidStrikePresentation,
} from "./combatPresentation";
import {
  BLAST_SHAKE_S, CENTER_Y, END_PAUSE_MS, FIELD_INSET_FX, GROUND_NUDGE, INTRO_MS,
  OUTRO_RESULT_DELAY_MS, OUTRO_WALK_SPEED, PERCH_FX, PERCH_FY, RETREAT_RESULT_DELAY_MS,
  SHOW_ZOMBIE_ATTACK_DUST, SIZE_REF_SCALE, UNIT_GROUND_NUDGE,
} from "./scene/constants";
import type {
  EnemyFrameSet, MegaBotView, Phase, RaidInputDraft, RaidSceneParams, Token,
} from "./scene/constants";
import { build, bgRect } from "./scene/build";
import { stageRaidId } from "./RaidCatalog";
import { TRAPEZE_SPRITE } from "./dualInvasion";
import { laneShift } from "./scene/enemyPlacement";
import { layout } from "./scene/layout";
import {
  spawnExplosion, castPoint, addFxGraphics, spawnGalacticPortal, fireGalacticBeam, stepShake,
  sampleDamageTaken, stepDamageNumber, stepFx, stepBeams, stepZombieBeams, spawnBrainDrop,
  stepBrainDrops,
} from "./scene/effects";
export type { RaidSceneParams } from "./scene/constants";

export class RaidScene {
  readonly container = new Container();
  /** The fight this scene is drawing. Public so a harness can reach it: the raid lab
   *  (src/devtools/raidLab.ts) triggers activated abilities through `sim.activate` and
   *  stages heal/revive conditions by writing to `sim.units`, which is how it can show
   *  an animation on demand without a second, diverging copy of the fight. The GAME
   *  never touches it from outside — every player input goes through recordInput. */
  readonly sim: BattleSim;
  raid: RaidDef;
  onFinish: (o: RaidOutcome, finalTick: number, inputs: RaidReplayInput[]) => void;
  private onCheckpoint: ((finalTick: number, inputs: RaidReplayInput[]) => Promise<void>) | null;
  onStrike: ((strike: RaidStrikePresentation) => void) | null;
  onBrainRelease: ((sourceKey: string) => void) | null;
  onZombieDeploy: ((sourceKey: string) => void) | null;
  deployBarked = new Set<string>();
  private onVictory: (() => void) | null;
  onDoOrDie: (() => void) | null;
  doOrDieAnnounced = false;
  private lastCheckpointTick = 0;
  private checkpointing = false;
  private checkpointRetryAt = 0;

  assets: GameAssets;
  regularZombieNativeHeight: number | null = null;
  backdrop = new Graphics(); // sky/grass fill behind the (letterboxed) stage
  stageLayer = new Container(); // parallax level-asset layers (behind everyone)
  stageLayers: { sp: Sprite; asset: RaidLevelAsset }[] = [];
  // The perch STRUCTURE (barn/silo/…) is split into its own layer drawn in FRONT of
  // the boss, so a boss standing on it has its legs occluded by the roof, while
  // ground units (enemies in the doorway) still render in front of the structure.
  stageFrontLayer = new Container();
  bossBackLayer = new Container(); // boss token, BEHIND the perch structure
  perchLayer: { sp: Sprite; asset: RaidLevelAsset } | null = null;
  perchFX = PERCH_FX; // boss perch, computed from the stage's structure
  perchFY = PERCH_FY;
  tokenLayer = new Container();
  // Only the approaching artwork goes behind the real doorway. Bars and
  // input stay with the same token, even during a layer change.
  entranceLayer?: RenderLayer;
  roofBarLayer?: RenderLayer;
  tokens = new Map<string, Token>();
  texByUnit = new Map<string, Texture | null>(); // fallback portrait tokens
  enemyTex = new Map<string, Texture | null>(); // composited enemy sprites
  enemyStrip = new Map<string, Texture | null>(); // packed part strips (animated rigs)
  enemyFrames = new Map<string, EnemyFrameSet>();
  ufoBackTex: Texture | null = null; // alien boss UFO (back dome)
  sleighTex: { back: Texture; front: Texture } | null = null; // Zanta's Slay Ride
  ufoFrontTex: Texture | null = null; // alien boss UFO (saucer + glass dome)
  hoverClock = 0; // seconds, drives the alien saucer's idle bob

  /** How to draw a thrown ZOMBIE so it reads at its true field size (see
   *  `opaqueBounds`). Keyed by the same `zombie:<key>` sprite name as `projTex`;
   *  absent for every ordinary boss projectile, which keeps its authored sizing. */
  projZombieDraw = new Map<string, { scale: number; anchorX: number; anchorY: number }>();
  // Boss projectiles.
  bossThrow: BossThrowConfig | null;
  wallTemplate: CombatUnit | null; // preloaded so a spawned wall renders as a sprite
  summon: SummonConfig | null; // alien abductee queue (drives their art preload)
  turnedTemplate: CombatUnit | null; // pixel zombie (drives its art preload)
  /** Enemies an Endless floor brings in mid-fight, whose art must be preloaded. */
  endlessArrivalKeys: string[] = [];
  grabberSprite = ""; // Trapeze Artist art (preloaded), "" if this raid has none
  crabSprite = ""; // Beach crab art (preloaded), "" if this raid has none
  grabTex: Texture | null = null; // trapeze texture
  grabLayer = new Container(); // trapeze sprites (above the field, tappable)
  grabSprites = new Map<string, {
    root: Container;
    pendulum: Container;
    ropeExtension: Graphics;
    body: Sprite;
    bar: Graphics;
    extensionLength: number;
    approachDeg?: number;
    caughtMs?: number;
  }>();
  crabTex: Texture | null = null; // beach crab hazard texture
  crabLayer = new Container(); // crab sprites (above the field, tappable)
  crabSprites = new Map<string, { root: Container; body: Sprite; bar: Graphics }>();
  // Mega-Robot (raid 5): body + head live IN the stage layer, between the backdrop and
  // the platform art, so it reads as standing behind the set; its fireballs fly in
  // front of everything on their own layer. See syncMegaBot.
  megaBotView: MegaBotView | null = null;
  megaFxLayer = new Container();
  /** `pixelFire` flames, one per burning zombie (above the field, tappable to smother). */
  fireLayer = new Container();
  fires = new Map<string, PixelFire>();
  imageBase: string | null;
  bossImageBase: string | null;
  bossTexture: string;
  bossPortrait: string;
  bossAnimationDefs: RaidSceneParams["bossAnimations"];
  bossGroundOffset: { x: number; y: number };
  bossFallsFromSky = false;
  bossExitMs = 0;
  bossFrames = new Map<string, Texture[]>();
  projLayer = new Container();
  projTex = new Map<string, Texture | null>();
  projSprites = new Map<string, Sprite>();
  drawnThrowCount = 0;
  lastThrowMs = -Infinity;
  // One ballistic curve per ordinary throw, in design coordinates.
  throwArcs = new Map<string, import("./scene/effects").ThrowArc>();
  // Screen position of the perched boss's throwing hand (updated in layout), so
  // projectiles visually leave his hand rather than a separately-mapped sim origin.
  bossHandX = 0;
  bossHandY = 0;
  dotTex: Texture | null = null; // round placeholder for sprite-less hazards
  fxLayer = new Container(); // transient effects (death poofs) above the field
  beamLayer = new Container(); // beam-down pillars, BEHIND the units they deliver
  beams: { g: Graphics; t: number }[] = [];
  fx: { g: Graphics; t: number; life: number; color: number }[] = [];
  /** Settings → Display, read once when the scene is built: a raid does not change
   *  what it draws halfway through, and these are consulted per unit per tick. */
  readonly showHealthNumbers = getShowHealthNumbers();
  private readonly showDamageNumbers = getShowDamageNumbers();
  /** Damage numbers: each unit's running damage-taken total as of the last sim tick, and
   *  the small hits held back since its last figure (see combatNumbers.ts). Watching
   *  `damageFxTaken` rather than `hp` is what makes a number read the size of the ATTACK
   *  instead of the health that came off — see BattleSim's field comment. */
  damageWatch = new Map<string, number>();
  damageTallies = new Map<string, DamageTally>();
  damageNumbers: { text: Text; t: number; x: number; y: number }[] = [];
  /** Live T3/T4 eye beams, one per firing zombie (keyed by unit id). Redrawn every
   *  frame so both ends track their moving owners; see stepZombieBeams. */
  zombieBeams = new Map<string, {
    g: Graphics; targetId: string; holdS: number; ageS: number; upgraded: boolean;
    smokeS: number; // countdown to the next impact-smoke wisp
  }>();
  blastFx: { g: Graphics; t: number; scale: number; simple: boolean }[] = [];
  /** Ruleset 92 Video Games effects: gout cones, shield-slam rings, Zedzox's lobbed fireball,
   *  and one per-frame layer (burning zombies; Zedzox's charge orb and sweeping beam). */
  vgGoutFx: { g: Graphics; t: number; x: number; y: number; ground: number; reach: number }[] = [];
  vgSlamFx: { g: Graphics; t: number; x: number; y: number }[] = [];
  vgFireballFx: { g: Graphics; t: number; x0: number; y0: number; x1: number; y1: number; hit?: boolean }[] = [];
  vgLiveG: Graphics | null = null;
  /** The dragon's mouth fire, drawn with normal blending: additive orange vanishes on red. */
  vgMouthG: Graphics | null = null;
  galacticPortalFx: { g: Graphics; t: number; x: number; y: number; firing: boolean }[] = [];
  galacticBeamFx: { g: Graphics; t: number; x0: number; y: number; x1: number }[] = [];
  shakeT = 0; // seconds left in the blast shake (0 = still)
  /** Sim x each shoved zombie was standing at when its current shove began, by unit id.
   *  Easing the slide needs where it came FROM and the simulation carries only where it
   *  is going (`knockBackToX`); the entry is dropped the moment the shove lands, so this
   *  holds at most the handful of zombies being pushed right now. See knockBackDrawX. */
  knockFrom = new Map<string, number>();
  brainLayer = new Container();
  brainTex: Texture | null = null;
  brainDrop = 0;
  brainDropFired = false;
  brainSprites: {
    root: Container; t: number; delay: number; startX: number; startY: number; endX: number; endY: number;
  }[] = [];
  particles = new ParticleField(); // melee-impact dust + victory confetti
  /** Stun stars. A field of its own because a ParticleField owns ONE texture, and
   *  these are the star the source emits rather than the shared soft dot. */
  stunParticles = new ParticleField(starTexture());
  // Foreground aperture matte: battlefield art stays inside the stage image even
  // while units, projectiles, and hazards travel beyond any of its four edges.
  stageMatte = new Graphics();
  bashCfg: ParticleConfig | null = null;
  confettiCfg: ParticleConfig | null = null;
  smokeCfg: ParticleConfig | null = null; // enemy death poof (source: playDeathEffect → smoke.plist)
  beamSmokeCfg: ParticleConfig | null = null; // the same puff, condensed for laser tips
  healCfg: ParticleConfig | null = null;
  stunCfg: ParticleConfig | null = null; // stun stars (source: stun.plist / starFX)
  private confettiFired = false;

  // Top HUD backing + team bars. The backing visually separates the health/stats
  // row from busy raid backgrounds while remaining translucent over the scene.
  topHudBack = new Graphics();
  pFill = new Graphics();
  eFill = new Graphics();
  pLabel!: Text;
  eLabel!: Text;
  roundLabel!: Text; // top-center countdown → "ENRAGED" when it expires
  /** "DO OR DIE", centre screen, as Halloween's overtime minute starts (then fades). */
  doOrDieBanner!: Text;
  /** The Lawyer boss's objection (raid 12): what is barred now, and the two bubbles the
   *  player chooses the next bar from. See buildSignPanel. */
  signPanel = new Container();
  signBench!: Text;
  signTimer = new Graphics();
  signBubbles: { root: Container; bg: Graphics; faces: Container }[] = [];
  /** Last drawn state of the panel, so it redraws on a change rather than every frame. */
  signKey = "";
  /** The ability art the ruling icons are drawn from, by ability key (loaded once). */
  rulingTex = new Map<string, Texture | null>();
  /** The saucer's bubble (raid 15): what is charging (one row per action — two under the
   *  t10 dual cast, each with its own cancel), the budget and lockout, and the bar. */
  bubblePanel = new Container();
  bubbleBg = new Graphics();
  bubbleHead!: Text;
  bubbleBar = new Graphics();
  bubbleRows: { root: Container; label: Text; btn: Container; btnBg: Graphics; btnText: Text }[] = [];
  bubbleKey = "";
  /** The last smoke bomb drawn (raid 13's captain entrance and smoke swaps). */
  smokeSeen = 0;
  /** Where each winding-up Endless ninja was last drawn, so its vanishing cloud goes there. */
  smokeFrom = new Map<string, { x: number; y: number }>();
  /** Where each flanking Endless ninja was last drawn, for the cloud when it bombs back. */
  flankAt = new Map<string, { x: number; y: number }>();
  /** The giant McDonnell bot as raid 15's t5 signal (null below it and on every other raid). */
  bubbleBotView: { root: Container; head: Sprite; body: Sprite } | null = null;
  pFace = new Container(); // generic zombie face badge, left of the player bar
  eFace = new Container(); // boss face badge, right of the enemy bar
  retreatBtn = new Container();
  retreatRequested = false;
  private retreated = false;
  simAccumulatorMs = 0;
  simTick = 0;
  private inputSeq = 0;
  private replayInputs: RaidReplayInput[] = [];
  /** Watch-a-recording mode (see RaidSceneParams.playback). */
  playback: { finalTick: number; inputs: RaidReplayInput[] } | null = null;
  private playbackCursor = 0;

  recordInput(input: RaidInputDraft): void {
    if (this.playback) return; // a replayed fight records nothing
    this.replayInputs.push({ ...input, seq: ++this.inputSeq, tick: this.simTick } as RaidReplayInput);
  }

  /** Feed the recorded transcript into the sim exactly where the verifier would:
   *  every input stamped `tick` applies before that tick is stepped. Refusals are
   *  ignored the same way the finish-path replay drops them. */
  private applyPlaybackInputs(): void {
    if (!this.playback) return;
    const inputs = this.playback.inputs;
    while (this.playbackCursor < inputs.length && inputs[this.playbackCursor].tick <= this.simTick) {
      const input = inputs[this.playbackCursor++];
      if (input.type === "bubble") this.sim.popBubble(input.unitId);
      else if (input.type === "ability") this.sim.activate(input.abilityKey);
      else if (input.type === "wallTap") this.sim.tapWall(input.unitId);
      else if (input.type === "fireTap") this.sim.tapFire(input.unitId);
      else if (input.type === "turnedTap") this.sim.tapTurned(input.unitId);
      else if (input.type === "chargeTap") this.sim.tapCharge(input.unitId);
      else if (input.type === "signPick") this.sim.pickSign(input.offer, input.option);
      else if (input.type === "castCancel") this.sim.cancelCast(input.slot ?? 0);
      else if (input.type === "trapezeTap") this.sim.tapTrapeze(input.unitId);
      else if (input.type === "grabberTap") this.sim.tapGrabber(input.unitId, input.mouse);
      else if (input.type === "crabTap") this.sim.tapCrab(input.unitId, input.mouse);
      else if (input.type === "megaBotTap") this.sim.tapMegaBotEyes(input.mouse);
      else if (input.type === "retreat") this.retreatRequested = true;
    }
  }

  /** Hazard taps — on a boss WALL, on a burning zombie, on a converted pixel zombie — are
   *  the only input a player can produce without limit: one per tap, against however many
   *  blockers, fires and conversions a boss produces over a four-minute fight. Every one
   *  of them has to reach the verifier (an untranscribed tap desynchronises the two
   *  simulations), so once the transcript nears its cap the hazards simply stop taking
   *  taps. Refusing the tap keeps both sides in step; recording it past the cap would
   *  fail the whole finish with `too_many_inputs`. The reserve leaves room for the
   *  focus bubbles, ability taps, and the retreat that matter more. */
  private canRecordHazardTap(): boolean {
    return this.inputSeq < RAID_MAX_INPUTS - 64;
  }

  /** The one way a tap on a hazard reaches the fight. `tap` is tried on the live sim and,
   *  only if it took, transcribed as `input`. Refused outright once the fight is over or a
   *  retreat has been called: the verifier rejects any input after either. */
  hazardTap(tap: () => boolean, input: RaidInputDraft): void {
    if (this.sim.finished || this.playback || this.retreated || this.retreatRequested ||
        !this.canRecordHazardTap()) return;
    if (tap()) this.recordInput(input);
  }

  // Abilities read as two separate things, because they ARE two separate things.
  //
  //  • activeAbilityStrip — the tappable moves (Bash/Smash/Explode/Mini Buddy). Big
  //    wooden buttons in a vertical column, and each one is on screen ONLY while a
  //    zombie can actually perform it (Mini Buddy while a Large has yet to deploy,
  //    Bash/Smash/Explode once its zombie has reached the fighting line). A button
  //    the player can see is a button the player can press.
  //  • passiveAbilityStrip — small informational icons for the automatic team
  //    effects (Heal/Protect/Chivalry/…), laid out horizontally under the player's
  //    health bar. Nothing to tap, so nothing that looks tappable.
  activeAbilityStrip = new Container();
  passiveAbilityStrip = new Container();
  abilityCells: {
    /** The button's identity for status lookup: a group's FIRST (highest-tier) key on
     *  an activated cell, the ability itself on a passive one. */
    key: string;
    cell: Container;
    badge?: Text;
    badgeDot?: Graphics;
    activated: boolean;
    /** Stacked buttons only: every move this button can fire, and the art for each,
     *  so `layout` can show the one a tap would actually spend. */
    icon?: Sprite;
    icons?: Map<string, Texture | null>;
    /** The key currently on the face — so the swap is skipped unless it changed. */
    shown?: string;
    /** Activated cells only: fixed index down the button column (-1 on a passive
     *  cell, which is laid out horizontally by its own slot counter). The pixel
     *  pitch is a layout-time decision; this index never changes. */
    slot: number;
  }[] = [];
  /** How many buttons the activated column holds — the divisor for its pitch. */
  activeAbilityCount = 0;
  /** Whether the army carries any team passive at all — decides how far down the
   *  active column starts. Static for the whole fight, so the buttons never move. */
  hasPassiveAbilities = false;

  // Focus bubble hovering over the charging zombie: the source game's own thought-
  // bubble art — a butterfly while distracted (tap to refocus), a brain when the
  // bar is full (tap to send it forward), or the empty "..." bubble while it simply
  // charges. One sprite, three textures, swapped in layout().
  bubble = new Container();
  bubbleSprite = new Sprite();
  bubbleTexButterfly: Texture | null = null;
  bubbleTexBrain: Texture | null = null;
  bubbleTexHmm: Texture | null = null;
  bubbleUnitId: string | null = null;
  /** Mirrors `bubble.eventMode`. Seeded `true` so the disarm in buildBubble is the
   *  write that establishes the real (non-interactive) starting state. */
  bubbleInteractive = true;

  phase: Phase = "intro";
  phaseT = 0;
  resultFired = false;
  private armyExitPrepared = false;
  private victoryNotified = false;
  confirmRetreat: () => Promise<boolean>;

  private constructor(public app: Application, params: RaidSceneParams) {
    this.raid = params.raid;
    this.assets = params.assets;
    this.onFinish = params.onFinish;
    this.onCheckpoint = params.onCheckpoint ?? null;
    this.onStrike = params.onStrike ?? null;
    this.onBrainRelease = params.onBrainRelease ?? null;
    this.onZombieDeploy = params.onZombieDeploy ?? null;
    this.onVictory = params.onVictory ?? null;
    this.onDoOrDie = params.onDoOrDie ?? null;
    this.bossThrow = params.bossThrow;
    this.wallTemplate = params.wallTemplate ?? params.endlessMechanics?.wallTemplate ?? null;
    this.summon = params.summon ?? null;
    this.turnedTemplate = params.turnedTemplate ?? params.endlessMechanics?.turnedTemplate ?? null;
    // Endless brings enemies in mid-fight too (smoke-bomb flankers, beamed reinforcements and
    // walk-in bosses); their art is preloaded with the wave's, or they draw as placeholders.
    const em = params.endlessMechanics;
    this.endlessArrivalKeys = [
      em?.flankerTemplate?.sourceKey, em?.reinforcementTemplate?.sourceKey,
      ...(em?.walkInTemplates ?? []).map((unit) => unit.sourceKey),
    ].filter((key): key is string => !!key);
    // The big top's tap-to-drop trapeze has no raid-8 rescue config.
    this.grabberSprite = params.grabber?.sprite ?? (params.bigTop?.trapeze ? TRAPEZE_SPRITE : "");
    this.crabSprite = params.crab?.sprite ?? "";
    this.imageBase = params.imageBase ?? null;
    this.bossImageBase = params.bossImageBase ?? this.imageBase;
    this.bossTexture = params.bossTexture ?? "";
    this.bossPortrait = params.bossPortrait ?? "";
    this.bossAnimationDefs = params.bossAnimations;
    this.bossGroundOffset = params.bossGroundOffset ?? { x: 0, y: 0 };
    this.bossFallsFromSky = !!params.bossFallsFromSky;
    this.confirmRetreat = params.confirmRetreat ?? (() => Promise.resolve(true));
    this.playback = params.playback ?? null;
    this.brainDrop = Math.max(0, Math.floor(params.brainDrop ?? 0));
    this.sim = buildFight({
      playerUnits: params.playerUnits,
      enemyUnits: params.enemyUnits,
      bossThrow: params.bossThrow,
      concentration: params.concentration,
      bossSpecials: params.bossSpecials,
      roundMs: params.roundMs,
      summon: params.summon,
      wallTemplate: params.wallTemplate,
      noDistractions: params.noDistractions,
      escapeOnRoundEnd: params.escapeOnRoundEnd,
      bossFallsFromSky: params.bossFallsFromSky,
      engageDistance: params.bossEngageDistance,
      grabber: params.grabber,
      crab: params.crab,
      waveCadence: params.waveCadence,
      turnedTemplate: params.turnedTemplate,
      sign: params.sign,
      duel: params.duel,
      bigTop: params.bigTop,
      bossDropAtMs: params.bossDropAtMs,
      bossGroundStationX: params.bossGroundStationX,
      bubble: params.bubble,
      bubbleWall: params.bubbleWall,
      megaBot: params.megaBot,
      timeLimitMs: params.timeLimitMs,
      doOrDieMs: params.doOrDieMs,
      endlessMechanics: params.endlessMechanics,
    });
    if (!this.bossFallsFromSky && this.sim.enemies.some(u => !u.group && !u.isSummon && !u.isWall)) {
      this.laneStage = stageRaidId(this.raid);
    }
  }

  /** Build a ready-to-add scene, preloading all textures first. */
  static async create(app: Application, params: RaidSceneParams): Promise<RaidScene> {
    const scene = new RaidScene(app, params);
    await scene.build();
    return scene;
  }

  /** A circular framed portrait badge for a team bar (feet-agnostic head-ish crop). */
  fillFaceBadge(
    badge: Container,
    tex: Texture | null,
    ring: number,
    iconScale = 1,
  ) {
    const R = 23;
    badge.removeChildren();
    badge.addChild(new Graphics().circle(0, 0, R).fill(0x1c1c1c));
    if (tex) {
      const sp = new Sprite(tex);
      sp.anchor.set(0.5, 0.5);
      // Leave a little more breathing room inside the badge and lower the crop so
      // the face sits naturally instead of pressing against the top rim.
      const s = ((R * 2 * 0.96) / Math.max(1, tex.width)) * iconScale;
      sp.scale.set(s);
      // Both portraits sit about one-quarter icon-height lower than the previous
      // crop, without moving their circular frames.
      sp.y = tex.height * s * 0.11;
      const mask = new Graphics().circle(0, 0, R).fill(0xffffff);
      badge.addChild(mask, sp);
      sp.mask = mask;
    }
    badge.addChild(new Graphics().circle(0, 0, R).stroke({ width: 3, color: ring, alpha: 0.95 }));
    this.container.addChild(badge);
  }

  /** Seconds a dying token stays fully opaque before the death fade starts — the
   *  authored defeat strip's own run time for an Epic Boss, 0 for everyone else. */
  epicDefeatHoldSecs(tok: Token): number {
    const def = tok.epicActor ? this.bossAnimationDefs?.defeat : undefined;
    return def ? def.frameCount * def.frameSeconds : 0;
  }
  pWrap!: Container;
  eWrap!: Container;
  pBar!: Graphics;
  eBar!: Graphics;

  // The contain-fit stage rectangle (the 480x320 design space) + ground line,
  // recomputed live so the sim→screen mapping and unit placement track resizes.
  // Memoised on the screen size: mapX/mapY/sizeScale call this several times per
  // unit per frame, and a fresh object each call is pure GC pressure.
  // Last viewport the resize-only chrome (stage layers, letterboxes, HUD backing)
  // was drawn for; layout() skips those redraws while the size is unchanged.
  chromeW = -1;
  chromeH = -1;
  chromeSafeKey = "";
  // Countdown to the next ability-strip content recompute (ms); see layout().
  abilityRefreshMs = 0;
  bgRectCache: {
    W: number; H: number;
    r: { left: number; top: number; w: number; h: number; scale: number; groundY: number };
  } | null = null;

  // Sim→screen mapping, anchored to the background rect + its ground line.
  private readonly laneStage: number = 0;
  // Shared by moving targets, their projectiles, carries and hit effects.
  // Entrances instead have their own marks relative to the unshifted field.
  mapX(sx: number): number {
    const shift = this.laneStage ? laneShift(this.laneStage, sx) : 0;
    return this.fieldX(sx) + shift * bgRect(this).scale;
  }
  fieldX(sx: number): number {
    const r = bgRect(this);
    const mx = r.w * FIELD_INSET_FX;
    return r.left + mx + (sx / FIELD_W) * (r.w - 2 * mx);
  }
  /** How much to scale unit-space sizes/offsets so they track the contain-fit stage
   *  (1 at SIZE_REF_SCALE). Everything measured in "unit px" — heights, ground nudges,
   *  poof offsets — multiplies by this so it grows/shrinks with the window. */
  sizeScale(): number {
    return bgRect(this).scale / SIZE_REF_SCALE;
  }
  mapY(sy: number): number {
    const r = bgRect(this);
    // Shallow vertical band around the ground line (rows give a little depth).
    return r.groundY + GROUND_NUDGE * this.sizeScale() + (sy - CENTER_Y) * (r.h * 0.00028);
  }
  /** Vertical mapping for boss projectiles: unlike mapY's shallow ground band,
   *  this spans the full drop so a throw leaves the boss's perch and lands at the
   *  ground line (the boss is rendered up on the silo, out of mapY's range). */
  mapProjY(sy: number): number {
    const r = bgRect(this);
    const perchY = r.top + this.perchFY * r.h;
    const groundLineY = r.groundY + (GROUND_NUDGE + UNIT_GROUND_NUDGE) * this.sizeScale();
    const t = (sy - BOSS_STRUCT_Y) / (CENTER_Y - BOSS_STRUCT_Y);
    return perchY + t * (groundLineY - perchY);
  }
  /** Horizontal sim→screen scale, for sizing projectiles in field units. */
  scaleX(): number {
    const r = bgRect(this);
    return (r.w * (1 - 2 * FIELD_INSET_FX)) / FIELD_W;
  }

  /** The dragon's gout (ruleset 92): a cone of pixel flame raking the front area from its
   *  mouth (the dragon faces left, its mouth high on that side). */
  spawnGout(mouthX: number, mouthY: number, groundY: number, reachPx: number) {
    this.vgGoutFx.push({ g: addFxGraphics(this), t: 0, x: mouthX, y: mouthY, ground: groundY, reach: reachPx });
    this.shakeT = Math.max(this.shakeT, BLAST_SHAKE_S * 0.35);
  }

  // Last-drawn geometry per team bar, so the rounded frame (3 roundRects) is only
  // re-tessellated on resize and the fill only when the HP fraction moves.
  pBarState = { w: -1, h: -1, f: -1 };
  eBarState = { w: -1, h: -1, f: -1 };
  drawTeamBar(
    bar: Graphics, fill: Graphics, w: number, h: number, frac: number, color: number,
    state: { w: number; h: number; f: number },
  ) {
    const f = Math.max(0, Math.min(1, frac));
    const fq = Math.round(f * 400); // ¼% steps — sub-pixel for a ≤350 px bar
    const sized = state.w !== w || state.h !== h;
    if (sized) {
      bar.clear()
        .roundRect(-5, -5, w + 10, h + 10, 7).fill({ color: 0x11130f, alpha: 0.94 })
        .roundRect(0, 0, w, h, 4).fill({ color: 0x050505, alpha: 0.82 })
        .roundRect(-5, -5, w + 10, h + 10, 7).stroke({ width: 2, color: 0xd9e2c4, alpha: 0.8 });
    }
    if (sized || state.f !== fq) {
      fill.clear();
      if (f > 0) fill.roundRect(0, 0, w * f, h, 4).fill(color);
    }
    state.w = w;
    state.h = h;
    state.f = fq;
  }

  /** Drive the scene forward. Called from the app ticker with seconds. */
  update(dtSec: number) {
    const dtMs = Math.min(dtSec * 1000, 250);
    this.phaseT += dtMs;
    stepFx(this, dtSec);
    stepBeams(this, dtSec);
    stepShake(this, dtSec);
    stepBrainDrops(this, dtSec);
    this.particles.update(dtSec);
    this.stunParticles.update(dtSec);

    // Retreat is handled here (not in the tap handler) so nothing runs mid
    // event-dispatch on the button that triggered it.
    if (this.retreatRequested && !this.resultFired) {
      this.retreated = true;
      this.retreatRequested = false;
      this.retreatBtn.visible = false;
      this.activeAbilityStrip.interactiveChildren = false;
      this.bubble.visible = false;
      this.prepareArmyExit();
      this.setPhase("retreat");
    }

    if (this.bossFallsFromSky && (this.sim.escaped || this.phase === "retreat")) {
      this.bossExitMs += dtMs;
    }

    switch (this.phase) {
      case "intro":
        if (this.phaseT >= INTRO_MS) this.setPhase("fight");
        break;
      case "fight": {
        if (this.onCheckpoint && !this.sim.finished && this.simTick - this.lastCheckpointTick >= 300) {
          if (!this.checkpointing && performance.now() >= this.checkpointRetryAt) {
            this.checkpointing = true;
            // Checkpoints are transport work, not a simulation gate.  Pausing here
            // made a slow/failed request freeze combat at the 15-second boundary
            // while Pixi, particles, and music continued to animate.  Keep each
            // segment pinned to exactly 300 ticks so a retry remains valid even
            // though the local simulation has continued past the boundary.
            const tick = this.lastCheckpointTick + 300;
            const segment = this.replayInputs.filter((input) => input.tick > this.lastCheckpointTick && input.tick <= tick);
            void this.onCheckpoint(tick, segment).then(() => {
              this.lastCheckpointTick = tick;
              this.replayInputs = this.replayInputs.filter((input) => input.tick > tick);
            }).catch(() => {
              this.checkpointRetryAt = performance.now() + 1000;
            }).finally(() => { this.checkpointing = false; });
          }
        }
        this.simAccumulatorMs += dtMs;
        // Combat advances only in fixed ticks. Rendering remains free to interpolate
        // at the display cadence, but it can no longer change the outcome.
        let catchup = 0;
        let stepped = false;
        const presentationEvents: RaidStrikePresentation[] = [];
        while (this.simAccumulatorMs >= RAID_TICK_MS && !this.sim.finished && catchup++ < 5) {
          // Playback: inject the recorded transcript exactly where the verifier does —
          // inputs stamped with this tick apply BEFORE this tick is stepped, and a
          // recorded retreat stops the stepping the same way a live one does.
          this.applyPlaybackInputs();
          if (this.retreatRequested) break;
          this.sim.step(RAID_TICK_MS);
          for (const effect of this.sim.drainBossSpecialEffects()) {
            if (effect.name === "zedzoxFireball") {
              const boss = this.sim.units.find((b) => b.isBoss && b.magicCfg);
              const from = boss ? castPoint(this, boss) : { x: this.mapX(effect.x), y: this.mapY(effect.y) };
              const bx = from.x, by = from.y;
              this.vgFireballFx.push({ g: addFxGraphics(this), t: 0, x0: bx, y0: by, x1: this.mapX(effect.x), y1: this.mapY(effect.y) });
              this.onStrike?.({ team: "enemy", sfxFile: "explosion.wav" });
              continue;
            }
            if (effect.name === "galacticBeamCharge") {
              spawnGalacticPortal(this, this.mapX(effect.x), this.mapY(effect.y) - 36 * this.sizeScale());
            } else if (effect.name === "galacticBeam") {
              const y = this.mapY(effect.y) - 36 * this.sizeScale();
              fireGalacticBeam(this, this.mapX(effect.x), y);
              // Reuse the Mini Explode Ver. 2 fireball / shockwave, scaled up for the
              // death beam's impact, with fewer sparks and no smoke for a cleaner read.
              spawnExplosion(this, this.mapX(effect.x), y, 2.6, true);
              this.onStrike?.({ team: "enemy", sfxFile: "explosion.wav" });
            }
          }
          this.simAccumulatorMs -= RAID_TICK_MS;
          this.simTick++;
          stepped = true;
          // BattleSim's impact fields intentionally live for one fixed tick. Capture
          // them before a later catch-up step resets them, while still applying every
          // actor's follow-through and attack alternation even if its cue loses the
          // one-cue-per-tick mix priority below.
          const strikes: RaidStrikePresentation[] = [];
          for (const u of this.sim.units) {
            if (!u.struckThisTick) continue;
            const t = this.tokens.get(u.id);
            const attackName = u.team === "player" && t
              ? zombieBasicAttackName(u.distractSeed, t.atkCount)
              : u.attackName;
            strikes.push({
              team: u.team,
              attackName,
              sfxFile: this.assets.raidAttacks[attackName]?.sfxID,
            });
            if (t) {
              t.atkCount++;
              markStruck(t.atkPhase);
              const dust = u.team === "enemy" || SHOW_ZOMBIE_ATTACK_DUST;
              if (dust && this.bashCfg && u.alive) {
                this.particles.burst(this.bashCfg, t.root.x, t.root.y + t.topY * 0.5, 0.28);
              }
            }
          }
          const event = selectTickPresentation(
            strikes,
            this.sim.projectileImpactsThisTick > 0
              ? {
                  team: "enemy",
                  impact: "projectile",
                  sfxFile: this.sim.lastProjectileImpactSprite === ALIEN_LASER_SPRITE
                    ? "stun.wav"
                    : undefined,
                }
              : null
          );
          if (event) presentationEvents.push(event);
        }
        // Damage numbers sample cumulative HP once per rendered frame. Impact cues,
        // however, replay the fixed-tick history captured above so an empty final
        // catch-up tick cannot erase an earlier strike.
        if (stepped) {
          for (const u of this.sim.units) {
            // Damage numbers and the hit flash are read off the HP the tick just wrote —
            // no hook into the fight itself, so the transcript the verifier replays is
            // untouched.
            const took = sampleDamageTaken(this, u);
            if (took === null) continue;
            // A blow that LANDS washes the victim's rig red (raid/hitFlash.ts). Every
            // damage source folds into `damageFxTaken` — melee, a thrown monitor, an
            // alien bolt, a pixelFire burn — so one watch covers all of them, and a
            // fully blocked hit adds nothing and so flashes nothing.
            if (took > 0) {
              const hit = this.tokens.get(u.id);
              if (hit?.actor) hit.hitFlash = HIT_FLASH_SEC;
            }
            if (this.showDamageNumbers) stepDamageNumber(this, u, took, dtSec);
          }
          for (const event of presentationEvents) this.onStrike?.(event);
        }
        if (this.sim.finished) {
          // Freeze outcome-relevant controls on the decisive tick, not after the
          // cinematic pause. Otherwise a last tap can enter the transcript at a tick
          // the verifier has already finished.
          this.activeAbilityStrip.interactiveChildren = false;
          this.bubble.visible = false;
          this.retreatBtn.visible = false;
          if (this.sim.playerWon) {
            this.prepareArmyExit();
            if (!this.victoryNotified) {
              this.victoryNotified = true;
              this.onVictory?.();
            }
          }
        }
        // Confetti pops the moment the players win (across the top of the field).
        if (this.sim.finished && this.sim.playerWon && !this.confettiFired && this.confettiCfg) {
          this.confettiFired = true;
          const r = bgRect(this);
          this.particles.burst(this.confettiCfg, r.left + r.w / 2, r.top + r.h * 0.12, 1.4, true);
        }
        if (this.sim.finished && this.sim.playerWon) spawnBrainDrop(this);
        if (this.sim.finished && this.phaseT >= END_PAUSE_MS) {
          this.setPhase(this.sim.playerWon ? "outro" : "defeat");
        } else if (!this.sim.finished) {
          this.phaseT = 0; // keep the end-pause clock fresh until the sim ends
        }
        break;
      }
      case "outro": {
        // Every visible survivor, including zombies that were still waiting at the
        // focus bar, keeps walking until it has cleared the right edge.
        advanceRaidArmy(this.sim.units, 1, OUTRO_WALK_SPEED, dtMs);
        if (!this.resultFired && this.phaseT >= OUTRO_RESULT_DELAY_MS) this.fireResult();
        if (this.resultFired && raidArmyHasExited(this.sim.units, 1)) this.phase = "done";
        break;
      }
      case "retreat": {
        // Living zombies turn around and keep walking until the whole visible army
        // has cleared the left edge. Combat and rescue hazards are already frozen.
        advanceRaidArmy(this.sim.units, -1, OUTRO_WALK_SPEED, dtMs);
        if (!this.resultFired && this.phaseT >= RETREAT_RESULT_DELAY_MS) this.fireResult();
        if (this.resultFired && raidArmyHasExited(this.sim.units, -1)) this.phase = "done";
        break;
      }
      case "defeat":
        if (this.phaseT >= END_PAUSE_MS) {
          this.fireResult();
          this.phase = "done";
        }
        break;
      case "done":
        break; // hold; the panel's finish button tears the scene down (via main)
    }

    layout(this, dtSec);
    // After layout: the beams pin to this frame's eye/target positions.
    stepZombieBeams(this, dtSec);
  }

  private setPhase(p: Phase) {
    this.phase = p;
    this.phaseT = 0;
  }

  private prepareArmyExit() {
    if (this.armyExitPrepared) return;
    this.armyExitPrepared = true;
    this.sim.prepareArmyExit();
    this.bubble.visible = false;
    this.bubbleUnitId = null;
  }

  /** Emit the outcome once (the reward pipeline + results panel run in main).
   *  The scene keeps rendering behind the panel until main tears it down. */
  private fireResult() {
    if (this.resultFired) return;
    this.resultFired = true;
    const o = this.sim.outcome();
    // A retreat is a clean flee: survivors aren't credited (no veterancy), but the
    // tally still reflects what happened up to the retreat.
    const outcome = this.retreated ? { ...o, win: false, survivors: [] } : o;
    this.onFinish(outcome, this.simTick, this.replayInputs.slice());
  }

  destroy() {
    this.container.destroy({ children: true });
  }

  // Forwarders to the code in src/raid/scene/: the few scene steps that something outside
  // the scene module calls.

  // src/raid/scene/build.ts
  private build() { return build(this); }

  // src/raid/scene/layout.ts
  layout(dtSec = 0) { return layout(this, dtSec); }
}
