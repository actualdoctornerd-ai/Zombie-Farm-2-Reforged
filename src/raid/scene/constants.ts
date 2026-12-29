// RaidScene's shared shapes (the scene params, the token record), art tables, layout tweaks
// and small drawing helpers. Split out of RaidScene.ts; values and comments unchanged.

import { AnimatedSprite, Assets, Container, Graphics, Sprite, Text, Texture } from "pixi.js";
import { COUNT_KEY } from "../countSlam";
import { GameAssets } from "../../assets";
import { noteAssetFailure } from "../../assetFailures";
import { FIELD_H } from "../BattleSim";
import { RaidActor } from "../RaidActor";
import { EnemyActor } from "../EnemyActor";
import { ParticleConfig } from "../Particles";
import { ABILITY_POOL } from "../../zombie/traits";
import {
  BossSpecial, BossThrowConfig, CombatUnit, CrabConfig, EndlessStageMechanics, GrabberConfig,
  MegaBotConfig, RaidDef, RaidOutcome, SummonConfig, WaveCadence,
} from "../types";
import type { RaidReplayInput } from "../replay";
import type { AttackPhase } from "../attackPhase";
import type { RaidStrikePresentation } from "../combatPresentation";
import { BASE } from "../../base";
import type {
  BigTopConfig, BubbleAction, BubbleConfig, DuelConfig, Ruling, SignConfig,
} from "../dualInvasion";

export type RaidInputDraft =
  | { type: "bubble"; unitId: string }
  | { type: "ability"; abilityKey: string }
  | { type: "wallTap"; unitId: string }
  | { type: "fireTap"; unitId: string }
  | { type: "turnedTap"; unitId: string }
  | { type: "chargeTap"; unitId: string }
  | { type: "signPick"; offer: number; option: number }
  | { type: "castCancel"; slot?: number }
  | { type: "trapezeTap"; unitId: string }
  | { type: "grabberTap"; unitId: string; mouse?: boolean }
  | { type: "crabTap"; unitId: string; mouse?: boolean }
  | { type: "megaBotTap"; mouse?: boolean }
  | { type: "retreat" };

export interface RaidSceneParams {
  raid: RaidDef;
  assets: GameAssets; // for the per-type zombie models + enemy sprites
  playerUnits: CombatUnit[];
  enemyUnits: CombatUnit[];
  bossThrow: BossThrowConfig | null;
  /** Boss special (non-throw) actions to schedule during the fight. */
  bossSpecials?: BossSpecial[];
  /** The alien boss's abductee queue (null/omitted = this boss can't summon). */
  summon?: SummonConfig | null;
  /** How this stage feeds its wave in (omitted = the one-at-a-time default). */
  waveCadence?: WaveCadence;
  /** Blocker the boss's wall action spawns (null/omitted = none). */
  wallTemplate?: CombatUnit | null;
  /** Pixel zombie the boss's turnZombie converts a zombie into (null/omitted = none).
   *  Only the Video Games boss carries the action — see raid/videoGameStage.ts. */
  turnedTemplate?: CombatUnit | null;
  /** The Lawyer boss's placard rotation (raid 12 only). */
  sign?: SignConfig | null;
  /** The duel's fight-wide rules (raid 13 only). */
  duel?: DuelConfig | null;
  /** The big top's rules (raid 14 only). */
  bigTop?: BigTopConfig | null;
  /** This fight's clock (six minutes on a dual invasion; omitted = four). */
  timeLimitMs?: number;
  /** Do or Die overtime after the clock (Halloween's minute; omitted = none). */
  doOrDieMs?: number;
  /** Endless terrain actions shared with the deterministic battle simulator. */
  endlessMechanics?: EndlessStageMechanics | null;
  /** The saucer's bubble and the wall it drops (raid 15). */
  bubble?: BubbleConfig | null;
  bubbleWall?: CombatUnit | null;
  /** The ringmaster's early drop and the mid-lane station he fights from (raid 14, t5+). */
  bossDropAtMs?: number | null;
  bossGroundStationX?: number | null;
  /** Carried-grab hazard (Circus Trapeze Artist) for this raid (null/omitted = none). */
  grabber?: GrabberConfig | null;
  /** Beach crab hazard for this raid (null/omitted = none). */
  crab?: CrabConfig | null;
  /** The Mega-Robot (raid 5; null/omitted = none). */
  megaBot?: MegaBotConfig | null;
  /** Concentration boost spent — skip the focus-bubble minigame this fight. */
  concentration?: boolean;
  /** Precommitted 10/30/50 brain award. Each visible brain represents a stack of 5. */
  brainDrop?: number;
  roundMs?: number;
  escapeOnRoundEnd?: boolean;
  noDistractions?: boolean;
  imageBase?: string;
  bossTexture?: string;
  /** Face portrait for the enemy team badge; defaults to raid.bossPortrait. */
  bossPortrait?: string;
  bossAnimations?: Record<string, { file: string; cellWidth: number; cellHeight: number; frameCount: number; frameSeconds: number }>;
  bossFallsFromSky?: boolean;
  bossEngageDistance?: number;
  /** Where the boss's animation sheets load from, when that is not `imageBase`: an Endless
   *  boss floor draws Dr. Groundhog from his own folder on a location's stage, whose art
   *  loads from the raid images. */
  bossImageBase?: string;
  bossGroundOffset?: { x: number; y: number };
  confirmRetreat?: () => Promise<boolean>;
  /** Watch-a-recording mode: the verified transcript is injected at its recorded
   *  ticks and every fight control is disabled, so the deterministic sim re-fights
   *  the exact stored fight. The retreat button becomes "End Replay". Used by the
   *  PvP replay viewer — the config must be the fight's PINNED config, same ruleset. */
  playback?: { finalTick: number; inputs: RaidReplayInput[] };
  onCheckpoint?: (finalTick: number, inputs: RaidReplayInput[]) => Promise<void>;
  /** Presentation-only authored attack cue; combat remains deterministic without it. */
  onStrike?: (strike: RaidStrikePresentation) => void;
  /** Presentation-only zombie bark when its full-focus brain bubble sends it forward. */
  onBrainRelease?: (sourceKey: string) => void;
  /** Presentation-only "Brains…" bark the moment a zombie actually joins the battle (released from the charge). */
  onZombieDeploy?: (sourceKey: string) => void;
  /** Presentation-only callback on the decisive victory tick, before the outro march. */
  onVictory?: () => void;
  /** Presentation-only callback, once, as the Do or Die overtime starts (ZF2 swaps in enrageBGM). */
  onDoOrDie?: () => void;
  onFinish: (outcome: RaidOutcome, finalTick: number, inputs: RaidReplayInput[]) => void;
}

// Smash (bash / bashV2) tell: while charging, the zombie GROWS to 1+SMASH_GROW as it
// raises its arms; when the raise completes (damage lands) it rapidly slams the arms
// back down and shrinks over SMASH_SLAM_S. Grow is anchored at the feet so it looms
// upward in place. Only the bash family smashes (explode/mini keep the plain raise).
export const SMASH_KEYS = new Set(["bash", "bashV2"]);
export const SMASH_GROW = 0.4;
export const SMASH_SLAM_S = 0.18;

// Explode / Explode Ver.2 — the one move that costs the player the zombie performing
// it (BattleSim.stepWindup). It has to LOOK like it: a full-screen-ish fireball with a
// shockwave that outruns it, a burst of sparks, a lingering smoke column, and a short
// shake of the battlefield layers. Radii are in unscaled field pixels — everything is
// multiplied by sizeScale() at draw time so it reads the same on a phone.
export const BLAST_LIFE_S = 0.85; // fireball + shockwave lifetime
export const BLAST_BALL_R = 132; // fireball radius at full swell
export const BLAST_RING_R = 260; // how far the shockwave ring races out
export const BLAST_SHAKE_S = 0.45;
export const BLAST_SHAKE_PX = 11;
export const FUSE_SPARK_S = 0.11; // spark cadence while the fuse burns down
/** Parked value of `Token.stunT` while a unit is NOT stunned: large enough that the
 *  first frame of the next stun is already past the star cadence, so the stars start
 *  on the frame the hold lands instead of a fifth of a second into it. */
export const STUN_PRIMED = 1e3;
// Sparks thrown by the blast: a fast omnidirectional additive burst that falls under
// gravity and shrinks to embers. Authored here rather than as a particles/*.json
// because it has no ZF2R original to copy — the source never destroyed its exploder.
export const BLAST_SPARKS: ParticleConfig = {
  maxParticles: 110,
  angle: 90, angleVariance: 180,
  speed: 300, speedVariance: 170,
  gravityx: 0, gravityy: -520, // cocos y-UP: negative pulls the sparks down-screen
  particleLifespan: 0.75, particleLifespanVariance: 0.35,
  startParticleSize: 30, finishParticleSize: 3,
  sourcePositionVariancex: 14, sourcePositionVariancey: 12,
  startColorRed: 1, startColorGreen: 0.74, startColorBlue: 0.26, startColorAlpha: 1,
  finishColorAlpha: 0,
  rotatePerSecond: 0,
  blendFuncDestination: 1, // additive — reads as fire, not as dust
};
// The same sparks, tiny and slow: the fuse fizzing while the zombie charges.
export const FUSE_SPARKS: ParticleConfig = {
  ...BLAST_SPARKS,
  maxParticles: 6,
  speed: 90, speedVariance: 50,
  gravityy: -260,
  particleLifespan: 0.35, particleLifespanVariance: 0.15,
  startParticleSize: 14, finishParticleSize: 2,
  startColorRed: 1, startColorGreen: 0.86, startColorBlue: 0.42,
};
// The T3/T4 Regular-zombie eye beam: the sim deals its laser damage in instant
// ticks (BattleSim.stepLaser), and each tick re-arms the drawn beam for one firing
// interval plus this linger. While the cadence keeps re-arming it the beam reads
// as a single continuous ray from the eyes to the victim; once the ticks stop
// (zombie halted, target down) it winks out after the fade below.
export const BEAM_LINGER_S = 0.2;
export const BEAM_FADE_IN_S = 0.05;
export const BEAM_FADE_OUT_S = 0.12;
// The whole beam throbs — width and brightness together — at this angular rate
// (~6.5 pulses/second), so the laser reads as pumped energy rather than a drawn line.
export const BEAM_PULSE_RAD_S = 41;
// While a beam burns, the impact point smoulders: a small wisp of the stage's own
// smoke particle (the enemy-death swirlCloudFX) on this cadence, at this scale.
// Owner, 2026-11-12: smaller and sparser, so a line of lasers no longer fogs the front.
export const BEAM_SMOKE_S = 0.34;
export const BEAM_SMOKE_SCALE = 0.2;
/** Owner, 2026-11-13: the laser's smoke "a bit more condensed". The stage smoke flings its
 *  puffs up to ~220 px/s from a 50x70 box, which reads as a fog bank at a laser's tip; this
 *  keeps the same puff but packs it into a tight curl right at the burn point. */
export function condensedSmoke(cfg: ParticleConfig): ParticleConfig {
  return {
    ...cfg,
    speed: 14, speedVariance: 18,
    sourcePositionVariancex: 6, sourcePositionVariancey: 5,
    gravityx: 0, gravityy: -18,
    startParticleSize: 20, finishParticleSize: 30,
    startColorAlpha: 0.6,
  };
}
// The per-hit dust burst a PLAYER zombie throws off as it connects, held back for
// now: a full army swinging at once turned the frontline into a permanent cloud.
// Enemy strikes keep theirs — they land one at a time and the puff is what marks
// the hit. Flip this back on to restore the zombie side of the effect.
export const SHOW_ZOMBIE_ATTACK_DUST = false;
export const INTRO_MS = 700; // brief establishing hold before combat starts
export const END_PAUSE_MS = 650; // beat after the last blow before we move on
// On a win, survivors stroll off to the right at a normal walking pace (not the old
// victory sprint). Results wait until the entire visible army clears the stage.
export const OUTRO_WALK_SPEED = 230; // sim px/s — a normal march (cf. enemy EMERGE_SPEED 210)
export const OUTRO_RESULT_DELAY_MS = 1500; // keep the original menu timing while the march continues behind it
export const RETREAT_RESULT_DELAY_MS = 1500;
export const EPIC_BOSS_EXIT_MS = 800; // reverse the sky entry before the result panel appears
export const DEATH_FADE = 0.45; // seconds for a fallen unit to poof + fade out
/** How much bigger the pirate captain gets at a full wind-up (raid 13). */
export const CHARGE_SWELL = 0.22;
/** Per-unit overrides: the Count (raid 16) only grows slightly into his slam. */
export const CHARGE_SWELL_BY_KEY: Record<string, number> = { [COUNT_KEY]: 0.1 };
/** White → deep red as a charge fills. Matches hitFlashTint's shape so the two washes read
 *  as the same language: this one just does not fade, it ARRIVES. */
/** An Endless ninja gathering its smoke bomb greys out toward a dark smoke colour. */
export function smokeTint(frac: number): number {
  const k = Math.max(0, Math.min(1, frac));
  const c = Math.round(255 * (1 - 0.6 * k));
  return (c << 16) | (c << 8) | Math.min(255, c + 12);
}
/** One big smoke cloud: several overlapping bursts, so a teleport reads at a glance. */
export const SMOKE_CLOUD_PUFFS = 6;
/** The Video Games crew's wind-up glow (ruleset 92): orange for the dragon's gout, steel
 *  blue for the knight's shield, violet for Zedzox's magic. */
export function vgChargeTint(kind: string | undefined, frac: number): number {
  const k = Math.max(0, Math.min(1, frac));
  const to = kind === "shieldSlam" ? [140, 190, 255] : kind === "magic" ? [205, 120, 255] : [255, 150, 60];
  const mix = (c: number) => Math.round(255 + (c - 255) * k);
  return (mix(to[0]) << 16) | (mix(to[1]) << 8) | mix(to[2]);
}
export function chargeTint(frac: number): number {
  const k = Math.max(0, Math.min(1, frac));
  const g = Math.round(255 * (1 - 0.72 * k));
  const b = Math.round(255 * (1 - 0.82 * k));
  return (255 << 16) | (g << 8) | b;
}
export const HEAL_POSE_S = 0.7; // Garden healer raises, holds, then lowers both arms
// Beam-down pillar, recovered from the binary — see spawnLightPillar for the derivation.
// The width is in design units (of DESIGN_W); the height is the whole stage.
export const PILLAR_DESIGN_W = 100;
export const PILLAR_OPEN_S = 0.2;
export const PILLAR_CLOSE_S = 1.3;
export const PILLAR_TOTAL_S = PILLAR_OPEN_S + PILLAR_CLOSE_S;
/** Shield Bar's strip over the Life bar (Mega Boss Zombie). */
export const SHIELD_COLOR = 0x4fb4ff;
export const PLAYER_COLOR = 0x8bc34a;
export const ENEMY_COLOR = 0xef5350;
export const BOSS_COLOR = 0xffc107;

// Ability chrome. Activated moves are buttons, so they get the bigger cell and the
// wooden face; team passives are read-only status, so they get the small flat one.
export const ABILITY_ACTIVE_R = 27; // half-size of a tappable wooden ability button
export const ABILITY_PASSIVE_R = 15; // half-size of an informational team-passive icon
export const ABILITY_ACTIVE_STEP = 2 * ABILITY_ACTIVE_R + 10; // vertical pitch of the button column
export const ABILITY_PASSIVE_STEP = 2 * ABILITY_PASSIVE_R + 6; // horizontal pitch of the passive row
/** Gap between the top HUD's lower edge and the passive row beneath the health bar. */
export const ABILITY_PASSIVE_GAP = 7;
/** Gap between the top HUD and the button column when there is no passive row. */
export const ABILITY_ACTIVE_GAP = 14;
// The Lawyer boss's objection panel (raid 12). Two bubbles either side of centre, with the
// "what is barred right now" line above them and the choose-clock under. Sized so the pair
// still fits inside a landscape phone's width with the ability column beside it.
export const SIGN_BUBBLE_W = 112;
export const SIGN_BUBBLE_H = 52;
export const SIGN_BUBBLE_GAP = 12;
/** Height reserved above the bubbles for the barred-right-now line. */
export const SIGN_BENCH_H = 18;
/** Box one class's face is drawn into inside a bubble. Two of them fit side by side from
 *  PAIRED_SIGN_TIER, where a bubble names a pair. */
export const SIGN_ICON_BOX = 38;
/** The ability art each non-class ruling is drawn from, and the mark laid over it: a red
 *  down arrow (less of it), a red up arrow (the enemy gets more), or a red X (none of it).
 *  Every ruling reads as ONE icon (docs/POST_45_PROGRESSION.md Part 2B). */
export const RULING_ART: Readonly<Record<string, { icon: string; mark: "down" | "up" | "x" }>> = {
  slowed: { icon: "attackSpeedBuff", mark: "down" },
  weakened: { icon: "powerBuff", mark: "down" },
  emboldened: { icon: "powerBuff", mark: "up" },
  immunity: { icon: "stun", mark: "x" },
  orderInCourt: { icon: "heal", mark: "x" },
  "overruled:bash": { icon: "bashV2", mark: "x" },
  "overruled:explode": { icon: "explode", mark: "x" },
  "overruled:attachMini": { icon: "attachMini", mark: "x" },
};
/** The ruling, in two or three words, for the IN FORCE line above the bubbles. */
export function rulingLabel(r: Ruling): string {
  switch (r.kind) {
    case "slowed": return "Slowed";
    case "weakened": return "Weakened";
    case "emboldened": return "Enemies emboldened";
    case "immunity": return "Stun immunity";
    case "orderInCourt": return "No healing";
    case "barred": return `${r.group} barred`;
    case "overruled": return `${ABILITY_POOL[r.ability === "bash" ? "bashV2" : r.ability ?? ""]?.label ?? r.ability} overruled`;
  }
}
/** How close enrage has to be before it is worth putting beside the fight clock. Far enough
 *  out it is noise; this is roughly one exchange's warning. */
export const ENRAGE_WARN_MS = 20_000;
/** How long the centre-screen "DO OR DIE" stays up as the overtime starts, and the fade
 *  at the end of it (sim ms). */
export const DO_OR_DIE_BANNER_MS = 2500;
export const DO_OR_DIE_FADE_MS = 700;

// The saucer's bubble (raid 15): what it is charging, how far along, and how many cancels
// are left — sharing the objection panel's slot under the top HUD, since no fight has both.
export const BUBBLE_PANEL_W = 236;
/** Header (cancels left / lockout), then one row per action being cast, then the bar. */
export const BUBBLE_HEAD_H = 22;
export const BUBBLE_ROW_H = 30;
export const BUBBLE_FOOT_H = 14;
export const BUBBLE_CANCEL_W = 74;
/** What the saucer is thinking about, in words. Placeholder for the action icons, and the
 *  thing that makes the fight playable until they exist. */
export const BUBBLE_LABEL: Readonly<Record<BubbleAction, string>> = {
  wall: "WALL",
  portal: "PORTAL",
  robot: "ROBOT",
  aoe: "BLAST",
  stunAll: "STUN ALL",
};
/** Where the giant McDonnell bot stands when it is the raid-15 signal (stage points, Y-up):
 *  up at the back, behind the platform art like the raid-5 hazard it borrows its rig from. */
export const BUBBLE_BOT_POS = { x: 400, y: 175 };
export const BUBBLE_BOT_SCALE = 0.5;
// Activated buttons hold their slot for the whole fight and signal availability by
// darkening instead of vanishing. Tint (not alpha) keeps them solid over a busy
// battlefield, so a dark button still reads as a button.
// Kept light enough that the ICON stays legible at every level: the player learns
// the column by which move sits in which slot, so an unreadable slot is no better
// than a missing one.
export const ABILITY_TINT_ARMED = 0xffffff; // a tap lands right now
export const ABILITY_TINT_RECHARGING = 0x9a9a9a; // in position, mid wind-up or cooling down
export const ABILITY_TINT_UNAVAILABLE = 0x5e5e5e; // nobody in position to perform it

/** The face of a tappable ability button: the HUD's plank browns, a lit top bevel,
 *  a warm inner rule, and a dark rim — the same read as the farm's wooden buttons. */
export function woodenButtonFace(R: number): Graphics {
  const D = 2 * R;
  const g = new Graphics()
    .roundRect(-R, -R, D, D, 9).fill({ color: 0x5c3819 })
    .roundRect(-R + 2, -R + 2, D - 4, (D - 4) * 0.52, 7).fill({ color: 0x7d5227 });
  // Plank grain: a few darker strokes so the face isn't a flat brown square.
  for (let i = 1; i <= 3; i++) {
    const y = -R + (D * i) / 4;
    g.moveTo(-R + 5, y).lineTo(R - 5, y).stroke({ width: 1, color: 0x3f2711, alpha: 0.35 });
  }
  return g
    .roundRect(-R + 3, -R + 3, D - 6, D - 6, 6).stroke({ width: 1, color: 0xc7a05a, alpha: 0.45 })
    .roundRect(-R, -R, D, D, 9).stroke({ width: 3, color: 0x2f1d0d });
}

/** The face of a passive (informational) ability icon: the flat dark slot frame. */
export function passiveIconFrame(R: number): Graphics {
  return new Graphics()
    .roundRect(-R, -R, 2 * R, 2 * R, 6)
    .fill({ color: 0x14140f, alpha: 0.82 })
    .stroke({ width: 2, color: 0x6f9a52 });
}
// On-screen heights (px) the unit sprites are scaled to. Enemies + boss read bigger
// than the zombies in the real game (a lumberjack towers over a grunt, McDonnell is
// huge on the silo), so they carry a larger target height.
// These are the target heights (px) AT the reference stage scale below. Because the
// stage is contain-fit (it scales with the window), units are drawn at H * (current
// stage scale / SIZE_REF_SCALE) so they track the background instead of being a fixed
// pixel size (which turned them into giants on a small window / specks on a big one).
export const ZOMBIE_H = 91;
export const ZOMBIE_HP_HALF_W = 32;
export const ENEMY_H = 130;
export const BOSS_H = 195;
// Optional battlefield numbers (Settings → Display), both off by default. A floating
// damage figure lives this long, rises this far (in unit-space px, so it tracks the
// stage scale), and the field holds at most this many at once — a fifty-strong brawl
// must not turn into a Text-allocation storm on a phone.
export const DAMAGE_NUMBER_LIFE_S = 0.85;
export const DAMAGE_NUMBER_RISE = 46;
export const DAMAGE_NUMBER_MAX = 32;
// The Beach crab hazard. It used to be mis-filed as a wave enemy and so rendered at the
// full ENEMY_H, which read far too big for a critter that scuttles between ankles; a third
// of that is the size the player asked for (and matches the source's 0.8-scaled 86x43 art
// sitting well below the zombies' heads).
export const CRAB_H = ENEMY_H / 3;
// The Mega-Robot (`RobotStageActorGiantBot`), in the 480×320 stage's own points with
// cocos Y-up, like every stage layer. Rig from RobotStageElements.plist: body pivot
// (0.43, 0.59); head offset (+20, 0), pivot (0.65, 0.361), drawn above the body.
export const MEGA_BODY_SPRITE = "hazard_megabot_body.png";
export const MEGA_HEAD_SPRITE = "hazard_megabot_head.png";
export const MEGA_Z = 1; // between the backdrop (z 0) and the platform/floor art (z 3)
export const MEGA_HEAD_DX = 20;
export const MEGA_START = { x: 240, y: -80 }; // spawned just under the stage…
export const MEGA_HOME = { x: 240, y: 160 }; // …climbs to its centre
export const MEGA_WANDER = { x0: 50, x1: 320, y0: 120, y1: 160 }; // states 2/7 roam this box
export const MEGA_SPEED = [60, 120, 240]; // pt/s: climbing/standing, wandering, enraged
export const MEGA_SINK_PT = 200; // game over: sinks this far and keeps going
// The eye hitbox, relative to the head pivot: 90×40 centred (−33, +50) (source), and the
// two eye centres measured off the head art, where the fireballs swell.
export const MEGA_EYE_BOX = { cx: -33, cy: 50, w: 90, h: 40 };
// On a phone the TAP target is wider and much taller than the source box, still centred on
// the eyes and still inside the 228×170 head. At phone stage scales the authored 40 pt is
// ~30 CSS px tall — under a fingertip — and the robot wanders, so honest taps landed just
// off it. The hit area is a control, not a rule: only a tap that lands is transcribed.
// The hint ring keeps drawing the source box: it marks the eyes, not the slop.
export const MEGA_EYE_TOUCH_BOX = { ...MEGA_EYE_BOX, w: 140, h: 80 };
export const MEGA_EYES = [{ x: -57.5, y: 50 }, { x: -7, y: 46 }];
export const MEGA_BALL_R = 9; // fireball radius at full charge (pt)
export const MEGA_FLASH_S = 0.08; // a tap flashes the head red (source 0.05 s)
export const MEGA_DARKEN_S = 1; // CCTintTo back to black over 1.0 s

export const clamp01 = (k: number) => Math.max(0, Math.min(1, k));

export interface MegaBotView {
  root: Container;
  body: Sprite;
  head: Sprite;
  eyes: Container;
  hint: Graphics;
  balls: Graphics[];
  /** Position in stage points (Y-up) and where it is walking to. */
  x: number;
  y: number;
  destX: number;
  destY: number;
  headLight: number;
  bodyLight: number;
  flashT: number;
  eyeHits: number;
  shotSeq: number;
  blastSeq: number;
  /** Last sim phase seen, to catch the moment the eyes are knocked out. */
  phase: string;
  /** Screen points the fireballs left from, captured at launch. */
  launchFrom: { x: number; y: number }[];
}
// Midpoint of the two palms in the 358x70 trapeze, relative to the rope anchor (0,31).
export const TRAPEZE_GRIP = { x: 350, y: 45 - 31 };
// Per-boss height multipliers (by enemy source key) for bosses that read wrong at the
// shared BOSS_H. Old McDonnell is a chunky sprite that looms too large on his silo —
// scaled down 20% to sit better on the structure.
// Per-enemy forward nudge, as a fraction of the sprite's RENDERED width (+ = toward the
// zombies / screen-left). Enemy rigs are authored with every part in positive model x, so
// the art hangs entirely to the RIGHT of the unit's sim origin (see the hpCenterX note in
// makeToken). Enemies scale to a target HEIGHT, so a very WIDE rig renders correspondingly
// wide and its art overhangs the stage's right edge at the doorway hold spot. Keyed by
// enemy source key.
export const ENEMY_FORWARD_FX: Record<string, number> = {
  // Valentine's chocolate monsters. Minion1 is the extreme case: a 219x69 rig (~3.2:1),
  // so at enemy height it renders ~6x wider than a normal humanoid minion and sat mostly
  // off-screen. 2 and 3 are squatter than average too, but far less severe.
  ValentinesDayStageActorMinion1: 0.4,
  ValentinesDayStageActorMinion2: 0.4,
  ValentinesDayStageActorMinion3: 0.4,
  // Halloween's flying demon: a 122x71 rig whose art starts 55 px into model space, so
  // at the hold spot she drew from ~100 to ~320 px right of her feet — almost wholly
  // off the right edge. 0.7 (with her ENEMY_H_SCALE) puts her right edge level with the
  // flower hulk's, and keeps her a little back from the line (owner 2026-10-24).
  HalloweenStageActorMinion1: 0.7,
};
// Per-enemy multiplier on ENEMY_H, for a minion that reads too big at the shared height.
// Mirrored in tools/build_rig_studio.py SCENE.enemyHScale.
export const ENEMY_H_SCALE: Record<string, number> = {
  // Halloween's succubus: fitted to the full enemy height her wide, flying silhouette
  // dwarfed the mummy and the hulk. Owner 2026-10-24: 30% smaller, then 10% more.
  HalloweenStageActorMinion1: 0.63,
  // The chocolate serpent's cell is over three times wider than tall.
  // At full height it covers more than half the field and the melee line.
  ValentinesDayStageActorMinion1: 0.52,
};
export const BOSS_H_SCALE: Record<string, number> = {
  FarmStageActorBoss: 0.8, // Old McDonnell — 20% smaller
  // The connected elbow and fist span nearly two body widths at full reach.
  RobotStageActorBroBot: 0.8,
  BeachStageActorBoss: 0.78,
  // Zedzox. Measured against the others: every boss fits to BOSS_H, but the rig bounds
  // are what render, and his came out 174px where Felix Wonky and Goffy are both 161 —
  // 8% over, which on a pixel-art wizard standing against pixel-art masonry reads as a
  // giant. 0.85 takes him just under the shared size and pulls his robe hem in off the
  // castle wall, which the sink below finishes.
  VideoGameStageBossActor: 0.85,
  HalloweenStageActorBoss: 0.9, // Count von Uberbiss — owner 2026-10-24: 10% smaller
  // Both Foul Owls (owner, 2026-12-11): the owl only fills the bottom of its 375x275 cell,
  // so at the shared size he looked small under a bar floating far above him.
  "EpicBoss:foul-owl": 1.35,
  "EpicBoss:festive-foul-owl": 1.35,
};
/** An Epic Boss whose animation cells carry empty space ABOVE the art: the fraction of the
 *  cell height that is blank. Its HP bar and stun stars sit on the art, not on the cell. */
export const EPIC_ART_TOP_F: Record<string, number> = {
  "EpicBoss:foul-owl": 0.37, // art spans rows 104-274 of 275
  "EpicBoss:festive-foul-owl": 0.37,
};
// The contain-fit scale at which the *_H heights above render 1:1. Raise this to make
// all units smaller across the board, lower it to make them bigger.
export const SIZE_REF_SCALE = 1.6;
// Background layout. The bg is CONTAIN-fit (whole scene visible, no bottom crop);
// the ground line the characters stand on sits GROUND_FY down the image, and the
// boss perches on the silo at PERCH_F*. Letterbox areas fill with sky/grass.
export const GROUND_FY = 0.9;
// Units sit below the bg's painted ground line. The second offset is shared by all
// ground combatants so enemy feet use the same baseline as zombie feet.
export const GROUND_NUDGE = ZOMBIE_H * 0.2;
export const UNIT_GROUND_NUDGE = ZOMBIE_H * 0.22;
// Default boss perch (fraction of the stage rect) for raids with no right-side
// structure — the boss hovers up-right like a UFO (Aliens) rather than standing.
export const PERCH_FX = 0.82;
export const PERCH_FY = 0.2;
// How far to sink the boss BELOW the perch structure's top edge (fraction of the
// structure height), so it stands behind the roof/silo with its legs occluded by the
// structure — the boss renders in a layer BEHIND the perch art (see bossBackLayer).
export const PERCH_SINK_F = 0.14;
// Where a perched boss's THROWS leave from — its hand, in unit-space offsets from the
// boss token origin (feet at the perch). Without this the projectile spawned at the
// raw sim origin (mapped separately from the boss token) appeared down-left of him.
export const BOSS_HAND_DX = -4; // slightly toward the zombies (screen-left) of centre
export const BOSS_HAND_FY = 0.58; // up the boss sprite (fraction of its rendered height)
// Where along the perch structure (fraction from its LEFT edge) the boss stands.
// 0.5 = dead centre (a big boss then clips the screen's right edge); lower = farther
// left, over the building.
export const PERCH_BIAS_FX = 0.22;
// Per-raid perch nudge (screen-rect fractions; +dx = right, +dy = DOWN). Corrects the
// computed/default perch where a specific boss reads wrong vs. the real game — eyeballed.
// Applies to BOTH structure perches (sinks the boss lower behind the building) and sky
// perches (moves the hovering boss). Keyed by raid id.
export const PERCH_TWEAK: Record<number, { dx?: number; dy?: number }> = {
  // At the reference stage scale a boss is ~0.38 of the stage height, so 0.19
  // moves CorporateVille down about half of his rendered height. Keep his
  // existing 0.13 correction as well.
  2: { dy: 0.32 }, // Lawyers: existing correction + another half-height down
  3: { dy: 0.095 }, // Pirates: about one quarter of the boss's rendered height down
  4: { dy: 0.12 }, // Ninjas: too high on the structure
  5: { dy: 0.245 }, // Robot platform top at y=127..154, above the striped lip.
  // The UFO is centred on its pilot, the squid starts at the board's
  // left edge. Leave about 14 points beyond each complete silhouette.
  6: { dx: 0.02, dy: 0.2 },
  7: { dx: -0.12, dy: 0.28 },
  8: { dx: -0.14 }, // Circus: boss too far right on the car
  // Video Games: Zedzox belongs INSIDE the ruined wall's black window (top-right of
  // the gatehouse, above the arch dome), not standing on the bricks — his 96×96 frames
  // keep their black backdrop on purpose, and it disappears only against that opening.
  // The computed structure perch put him on the masonry with the backdrop's bottom
  // edge reading as a foot hanging over open air. This lifts his feet to the window's
  // sill (the arch dome's top edge), where the frame merges into the dark interior.
  9: { dx: 0.02, dy: -0.143 },
  // Tree World (sky perch): Goffy was up in the canopy, overlapping the hanging cages.
  // 0.2 kept his head on screen; the rest of this brings him down onto the tree itself,
  // just under a full rendered height (0.381 * ~0.85).
  10: { dy: 0.52 },
  // Valentine's: Felix Wonky stands on the shop table, not up in the sky. The default
  // sky perch (PERCH_FY 0.2) puts him near the ceiling; 0.45 landed him at the table but
  // still floating a little above it — the extra 0.038 is a tenth of his rendered height.
  11: { dy: 0.488 },
  // Halloween: the Count stands on the haunted house's balcony, behind its rail. The front
  // layer is the whole 480-wide frame (the house is only its right edge), so the computed
  // structure perch lands far left and at the frame's top; this walks him over to the
  // balcony and down onto its floor.
  16: { dx: 0.64, dy: 0.26 },
};
// Alien boss rides a UFO (AlienStageElements bossShip/bossShipBack): the saucer + glass
// dome sit IN FRONT of the alien (its transparent centre shows the pilot), the small back
// dome behind.
//
// GROUND TRUTH — `-[AlienStageActorBoss initSprite]` (0xc68b8) + `movementUpdate:`
// (0xc6e20) + AlienStageElements.plist. Everything below is transcribed, not eyeballed:
//
//   * The rig root is scaled 0.58 (`setScale: 0x3f147ae1`) and the two ship halves are
//     NOT — they hang off the actor at full size. So the pilot is a SMALL alien inside a
//     BIG canopy: the 140x128 saucer is the whole silhouette, and the 0.58 pilot (96.8 px
//     tall) sits entirely inside it. The old eyeballed constants had it the other way up
//     — a 195 px alien bursting out of a 156 px saucer.
//   * Both halves are positioned at `actor.position + rigScale * body.position`; the body
//     attachment rests at AlienStage.json's bossBody offset (0, 3), so the ship anchor is
//     1.7 px above the boss's feet.
//   * `bossUpdate:` attaches the front half at the actor's zOrder + 1 and the back half at
//     zOrder - 1 (state 19), and removes BOTH on state 9 (death) — the saucer does not
//     outlive its pilot.
export const ALIEN_BOSS_KEY = "AlienStageActorBoss";
export const CIRCUS_BOSS_KEY = "CircusStageActorBoss";
export const NINJA_BOSS_KEY = "NinjaStageActorBoss";
/** `setScale:` on the alien's rig root — the pilot's size RELATIVE to its saucer. */
export const UFO_PILOT_SCALE = 0.58;
/** The composed boss is exactly the saucer's 140x128 art box. */
export const UFO_GROUP_W = 140;
export const UFO_GROUP_H = 128;
/** Where the ship halves hang, in source px above the boss's feet (rigScale x bossBody
 *  offsetY = 0.58 x 3). */
export const UFO_ANCHOR_DY = -UFO_PILOT_SCALE * 3;
/** Authored cocos anchorPoints (y measured from the BOTTOM) for the two halves. */
export const UFO_FRONT_ANCHOR = { x: 0.53, y: 0.25 };
export const UFO_BACK_ANCHOR = { x: 0.56, y: -0.75 };
/** The pilot rig's own art box relative to the boss's feet, at the authored 0.58 —
 *  derived from AlienStage.json's boss parts (pivot + offset), so the rig sits in the
 *  canopy instead of being naively bottom-aligned to the token origin. */
export const UFO_PILOT_BOX = { left: -24.9, top: -88.7, bottom: 8.1 };
/** The saucer's art box relative to the same origin (bossShip 140x128 at its anchor). */
export const UFO_SHIP_BOX = { left: -74.2, top: -97.7 };
/** The idle hover: `startAnim:` state 0 runs a looping CCSequence of two 0.5 s CCMoveTos
 *  on the body attachment, to (0,-10) and (0,+10) — and `movementUpdate:` drags the ship
 *  halves along with it, so pilot and saucer bob together. Amplitude is in source px and
 *  is scaled by the rig root (0.58), like the body position it is applied to. */
export const UFO_HOVER_PX = 10 * UFO_PILOT_SCALE;
export const UFO_HOVER_HALF_PERIOD_SEC = 0.5;
// Letterbox fill behind the contain-fit stage image (visible only where the screen
// shape leaves bars around the 480x320 art). Kept DARK so it reads as an inset stage
// rather than fake sky/grass that never matched the real background art. (The stage
// backgrounds themselves still need proper work — this is the interim treatment.)
export const LETTERBOX_TOP = 0x1b1e24;
export const LETTERBOX_BOT = 0x101216;
// Horizontal inset of the combat lane inside the stage rect: units used to run right
// to ~4% of the edges and spill past the ground area of the art. Pull them in.
export const FIELD_INSET_FX = 0.1;
// Waiting and focus-queue zombies use the left letterbox edge as their visual
// boundary instead of floating well inside the authored raid image.
export const PLAYER_STAGING_NUDGE_FX = 0.06;
export const CENTER_Y = FIELD_H / 2; // sim y that sits on the ground line
// Source fight-stage design space: level assets are authored 1:1 in 480x320 points
// (verified: every fightBG*_bg is 480x320; structures like the barn are positioned
// within it), with cocos2d Y-UP anchors/positions. The whole stage is CONTAIN-fit.
export const DESIGN_W = 480;
export const DESIGN_H = 320;

/** Parse a source "{x,y}" vector string into [x, y]. */
export function parseVec(s: string): [number, number] {
  const m = /(-?[\d.]+)\s*,\s*(-?[\d.]+)/.exec(s || "");
  return m ? [parseFloat(m[1]), parseFloat(m[2])] : [0, 0];
}
/** Composited static enemy sprite (from tools/prep_enemies.py), if one exists. */
export const sleighUrl = (half: string) => `${BASE}assets/raids/sleigh/sleigh_${half}.png`;
export const enemySprite = (key: string) => `${BASE}assets/raids/enemies/${key}.png`;
/** Packed part strip for an enemy's animated rig (raids/enemies/parts/<key>.png). */
export const enemyStripUrl = (key: string) => `${BASE}assets/raids/enemies/parts/${key}.png`;
export const enemyFrameUrl = (key: string, state: "idle" | "attack", frame: number) =>
  `${BASE}assets/raids/enemies/animations/${key}/${state}-${frame}.png`;
export const enemyGroundFrameUrl = (key: string, state: "idle" | "attack", frame: number) =>
  `${BASE}assets/raids/enemies/animations/${key}/ground-${state}-${frame}.png`;
// ---- pixelFire flame (see raid/pixelFireFx.ts) ----
/** One flame square at SIZE_REF_SCALE, in unit px. Coarse on purpose: the fire has to read
 *  as built out of blocks at a glance, and a finer grid just looks like a smooth flame. */
export const FIRE_CELL_PX = 7;
/** How far the flame's base sinks below the rig's top edge, so it burns ON the zombie
 *  rather than floating above its head. Sized against a rendered zombie: at 10 the flame
 *  balanced on the crown and read as a party hat. It wants to start around the eyes and
 *  wrap the head — the zombie is alight, it is not carrying a candle. */
export const FIRE_HEAD_OVERLAP = 26;
/** The flame fades out over this much of the burn's tail. */
export const FIRE_FADE_MS = 900;

export const ENEMY_FRAME_COUNTS: Record<string, { idle: number; attack: number }> = {
  VideoGameStageBossActor: { idle: 2, attack: 4 },
  VideoGameStageGhostActor: { idle: 3, attack: 3 },
  VideoGameStageKnightActor: { idle: 3, attack: 3 },
  VideoGameStageMonsterActor: { idle: 3, attack: 3 },
  VideoGameStageZombieActor: { idle: 4, attack: 3 },
};
// Source-game focus thought-bubbles (misc/thoughtBubble*.png), shown over the
// charging zombie. Butterfly = distracted; brain = fully focused / ready; hmm = the
// same bubble, empty but for a "..." (all three are the same 64x62 shape).
export const BUBBLE_BUTTERFLY = BASE + "assets/ui/thoughtBubbleButterfly.png";
export const BUBBLE_BRAIN = BASE + "assets/ui/thoughtBubbleBrains.png";
export const BUBBLE_HMM = BASE + "assets/ui/thoughtBubbleHmm.png";
export const DROP_BRAIN = BASE + "assets/ui/topbar_brain_icon.png";
export const BUBBLE_SCALE = 0.91; // the source art is 64x62 (1.3 enlarged, then scaled ~30% down)
export const BUBBLE_DX = 74; // shift the (mirrored) bubble right of the charging zombie (~one bubble width: 16 + 64*0.91)

export type Phase = "intro" | "fight" | "outro" | "retreat" | "defeat" | "done";

/** Pre-rendered frame strips for a Video Games actor; the ground* copies exist only
 *  for Zedzox, whose authored frames carry the perch window's black backdrop. */
export interface EnemyFrameSet {
  idle: Texture[];
  attack: Texture[];
  groundIdle?: Texture[];
  groundAttack?: Texture[];
}

export interface Token {
  root: Container;
  placement?: import("./enemyPlacement").EnemyPlacement;
  actor?: RaidActor; // player zombie rig (walk animation)
  enemyActor?: EnemyActor; // enemy rig (idle bob / walk / limb animation)
  primaryPoseName?: string; // visual fallback for enemies with an averaged, unnamed attack
  frameActor?: {
    sprite: Sprite;
    idle: Texture[];
    attack: Texture[];
    /** Prepared transparent assets for ground states (Zedzox only). */
    groundIdle?: Texture[];
    groundAttack?: Texture[];
    time: number;
    /** The last landed move seen (chargeSlamSeq), so a gout or slam plays its effect once. */
    seenSlamSeq?: number;
  }; // authentic pre-rendered Video Games frames
  epicActor?: AnimatedSprite;
  epicAnim?: string;
  /** The alien boss's two saucer halves. GROUND TRUTH: `-[AlienStageActorBoss
   *  bossUpdate:]` (0xc6bb8) attaches them while the boss is perched (state 19) and
   *  `removeChild`s BOTH — nilling the ivars, so it is permanent — the moment it finishes
   *  its descent and lands (state 9). The alien boss fights the ground phase on foot. */
  ufoParts?: Sprite[];
  /** Bar geometry for the alien boss ALONE, applied when the saucer above is destroyed —
   *  the bars were sized to the 140x128 ship and have to shrink onto the 0.58 pilot. */
  pilotBars?: { base: number; hpCenterX: number; topY: number };
  hp: Graphics;
  /** "27/40" over the health bar. Built ONLY when the player asked for the numbers,
   *  so the default battlefield allocates no extra Text per combatant. */
  hpText?: Text;
  charge: Graphics; // focus bar (zombies, while charging)
  base: number; // half-width for the bars
  hpCenterX: number; // visual center of the actor in token-local coordinates
  topY: number; // y of the sprite top (negative), for the hp bar
  atkCount: number; // basic hits landed; advances this zombie's bite/scratch alternation
  /** Where this combatant is in its current swing. Read from the sim's attack timer,
   *  which is NOT armed with `cooldownMs` for a mirroring pirate or a back-rank
   *  zombie — see raid/attackPhase.ts. */
  atkPhase: AttackPhase;
  /** Seconds left on the damage wash (0 = none). Zombie rigs only — see raid/hitFlash.ts.
   *  Held on the token rather than the sim so a restored checkpoint cannot inherit a
   *  half-played flash, and so it decays on the RENDER clock like the rest of the FX. */
  hitFlash: number;
  /** Last frame's wind-up fraction for the pirate captain's swell (raid 13). Held on the
   *  token so the rig settles back to its own scale on the frame the charge ends, rather
   *  than being left inflated by whichever frame last saw it. */
  chargeSwell: number;
  /** Where on screen the Trapeze Artist last carried this zombie (null when not held), and
   *  the seconds it has been falling since she let go. See heldDropOffset. */
  heldAt: { x: number; y: number } | null;
  swingFrom?: { x: number; y: number };
  dropT: number;
  stoned?: boolean;
  /** Zanta's sleigh, built the first time he boards it (Slay Ride). */
  sleigh?: { back: Sprite; front: Sprite };
  /** Endless smoke-bomb wind-up: seconds to the next wisp, and whether the tint is applied. */
  smokeWispS?: number;
  smokeTinted?: boolean;
  deathAnim: number; // seconds since death (-1 while alive); drives the fade+poof
  emerged: boolean; // has this token appeared on-field yet (for the spawn puff)
  // Smash grow/slam (bash family). smashSlam counts down the post-release slam (-1 =
  // inactive); wasSmashWindup is last frame's smash charge (0..1) to detect release.
  smashSlam: number;
  wasSmashWindup: number;
  actorBaseScale: number; // the zombie rig's normal container scale (for the feet-anchored grow)
  actorBaseY: number; // and its normal container y (feet at the token origin)
  // Last-drawn bar states. Graphics.clear()+redraw forces a re-tessellation and a
  // GPU geometry upload, so the bars only redraw when their drawn width changes
  // (-1 = hidden). Keys quantise the fraction to ¼% steps.
  hpKey: number;
  chargeKey: number;
  healFxSeq: number; // last heal event rendered for this unit
  healCastSeq: number; // last heal cast rendered for this zombie (any body)
  healPose: number; // seconds remaining in the arms-overhead healing pose
  laserFxSeq: number; // last automatic laser event rendered for this unit
  explodeFxSeq: number; // last self-destruct blast rendered for this unit
  reviveFxSeq: number; // last Resurrect rendered for this unit
  unwrapFxSeq: number; // last Unwrapped get-up rendered for this unit (the Mummy)
  lastLaughFxSeq: number; // last Last Laugh burst rendered for this unit (JackoZombie)
  phaseFxSeq: number; // last Phase save rendered (Secret Boss Zombie)
  teleportFxSeq: number; // last Teleport arrival rendered (Secret Boss Zombie)
  fuseT: number; // seconds accumulated toward the next Explode wind-up spark
  stunT: number; // seconds accumulated toward the next stun star
}

/** The opaque box inside a texture, in texture pixels — everything outside it is
 *  transparent padding. A species portrait frames its zombie inside a fixed 160x180
 *  card with a LOT of air (a mini fills about 46% of the height, sitting low), so a
 *  sprite sized by the texture draws a zombie roughly half the intended size, parked
 *  off-centre. Callers that need the ZOMBIE to be a given size on screen have to
 *  measure the content, not the card. Null when pixels are unavailable (no document,
 *  a tainted canvas); callers fall back to plain texture sizing. */
export function opaqueBounds(url: string): { x: number; y: number; w: number; h: number } | null {
  if (typeof document === "undefined") return null;
  const source = Assets.cache.get(url) as Texture | undefined;
  const image = source?.source?.resource as CanvasImageSource | undefined;
  if (!image) return null;
  const w = Math.max(1, source!.width);
  const h = Math.max(1, source!.height);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(image, 0, 0, w, h);
    const pixels = context.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // 8/255, not 0: the extracted art carries a faint premultiplied halo that
        // would otherwise measure as content and re-inflate the padding.
        if (pixels[(y * w + x) * 4 + 3] <= 8) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX < 0) return null;
    return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  } catch {
    return null;
  }
}

export async function loadTex(url: string): Promise<Texture | null> {
  try {
    return (await Assets.load(url)) as Texture;
  } catch {
    // Returning null is deliberate — a missing decoration must not cost the player the
    // fight — but it must not be SILENT as well. An unloadable texture was invisible from
    // inside the game and from the bug report alike, which is how a three-second stall on
    // a URL that could never exist survived a whole beta. See assetFailures.ts.
    noteAssetFailure(url);
    return null;
  }
}

/** Fetch a cocos2d particle config (raids/particles/<name>.json); null on failure. */
export async function loadParticle(name: string): Promise<ParticleConfig | null> {
  try {
    return (await (await fetch(`${BASE}assets/raids/particles/${name}.json`)).json()) as ParticleConfig;
  } catch {
    return null;
  }
}
