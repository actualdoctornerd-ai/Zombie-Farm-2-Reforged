// The live battle simulation (Phase 3+): a pure, RNG-free, real-time stepping
// model that the RaidScene renders. No Pixi, no DOM — positions, health, focus
// charge, ballistic boss projectiles, and attack clocks over a 1D combat lane.
// This is the AUTHORITY for a raid's outcome — the game ALWAYS plays it out; there is
// no instant/auto-resolve (CombatEngine.resolveRaid is retained only for the ZF.runRaid
// dev hook + headless tests).
//
// Cadence (both sides "one at a time"):
//   Zombies mill in a GROUP on the LEFT. One at a time the front zombie steps out
//   to its lane and charges a FOCUS bar; when full it is released to advance right
//   and fight, and the next steps up. Only one charges at a time.
//   Normal enemies EMERGE one at a time and hold just outside the entrance at the
//   RIGHT edge; zombies stop at a front line to their LEFT and never pass them.
//   The BOSS perches on its structure (top-right) and TOSSES projectiles in an arc
//   at the zombies (preferring Garden zombies). Throws are ballistic and use lazy
//   circle collision — a fast/small zombie can be missed. Once the minions are
//   cleared the boss descends and fights as a ground unit.
//
// Now implemented: focus-bar distractions (butterfly/brain bubbles, with
// Concentration bypass), activated abilities (windup/cooldown/stun/knockback),
// boss specials, ballistic projectiles, boss summon reinforcements, the
// carrotWall/junkWall blockers, the Circus trapeze carried-grab (grabberOf), and the
// Beach crab carry-off (crabOf). The trapeze and crab are CLIENT-ONLY — the server
// verifier replays the un-harassed fight and the client concedes via clientWin.
// NOTE: a ground-crossing obstacle/grab hazard once lived here. It was NOT a base-game
// mechanic — it was fabricated during development — and has been removed entirely.
// Do not reintroduce it without ground truth from the binary.
//
// Combat numbers are the GROUND-TRUTH fight-data model (combatStats.ts, recovered from
// the binary): maxHp = con*100 and cadence = attackCooldownMs (2s zombie / 1s enemy ÷ dex)
// arrive on the CombatUnit; per-swing damage = finalPower(str*10) * mult, then the player
// lineup-depth band (1.0/0.85/0.7/0.55; enemies ×1.0). See combatStats.lineupDamageBand.
//
// Layout: this class holds the fight state and step(), the per-tick order of everything.
// The mechanics live in ./sim/ as functions that take the sim (docs/ARCHITECTURE.md).
import { getsBackUp } from "../zombie/boundlessVitality";
import type {
  BossActionChoice, BossSpecial, BossThrowConfig, CombatUnit, CrabConfig, EndlessStageMechanics,
  GrabberConfig, MegaBotConfig, RaidFeats, RaidOutcome, SummonConfig, WaveCadence,
} from "./types";
import { emptyRaidFeats } from "./types";
import { isReindeer } from "../zombie/christmasZombies";
import { ACTIVATED_ABILITY, activatedGroupsOf, teamAbilitiesIn } from "../zombie/abilities";
import type {
  DuelConfig, BubbleAction, BubbleConfig, BigTopConfig, Ruling, SignConfig, SignOffer,
} from "./dualInvasion";
import {
  BAND_ROW_DEPTH, BOSS_JUMP_MS, BOSS_STRUCT_X, BOSS_STRUCT_Y, CENTER_Y, CHARGE_MS, CHARGE_X,
  CIRCUS_BOSS_KEY, COMBAT_ZONE_DEPTH, DEFAULT_ROUND_MS, EMERGE_SPEED, EMPTY_CAST, ENEMY_HOLD_X,
  ENEMY_SPAWN_X, ENGAGE, EPIC_BOSS_FALL_SPEED, EPIC_BOSS_FALL_Y, EPIC_BOSS_HOLD_X,
  EPIC_BOSS_LAND_MS, GRAVITY, LASER_SPEED, MAX_DEPLOY_REDUCTION, MAX_OPENING_ESCORT,
  MEGA_CHARGE_MS, SLAY_RIDE_STUN_MS_PER_REINDEER, SLEIGH_BASE_SPEED, SLEIGH_SPACING, SLEIGH_SPEED_PER_REINDEER, MINI_CARRIER_SPEED_MULT, RAID_MAX_TIME_LIMIT_MS, RAID_TIME_LIMIT_MS,
  RESCUE_TAP_CD_MS, SHIELD_REGEN_FRAC_PER_SEC, SOLO_WAVE, STEP_SPEED, TELEPORT_PX, THROW_WINDUP_MS,
  clamp, hash,
} from "./sim/constants";
import { toSim } from "./sim/units";
import type {
  BattleSimSnapshot, SimCrab, SimGrabber, SimMegaBot, SimProjectile, SimUnit,
} from "./sim/units";
import { snapshot, restore } from "./sim/snapshot";
import {
  activatedStatus, nextInGroup, activatedGroupStatus, teamAbilityStatus, teamTotals,
  refreshTeamAuras, activate, stepWindup, ramTargetFor, deployMiniBuddy, resurrectsLeft,
  canResurrect, stepResurrect, stepDefenderResurrect, stepHealing,
} from "./sim/abilities";
import {
  standsDown, stepDuel, stepSlamCharge, stepStacks, bubbleCast, bubbleAction, bubbleProgress,
  cancelsLeft, bubbleGiantBot, cancelLocked, chargeStatus, hasCharge, chargerOnField, cancelCast,
  stepBubble, stepSign, signOffer, signOfferIndex, signPick, hasSign, signContempt, signChooseFrac,
  pickSign, activeRulings, signedGroups, isSigned, walkOffSigned,
} from "./sim/dualMechanics";
import {
  targetEnemy, deployedDex, wallInWay, blockerGap, playerInRange, laserTarget, leadVelocity,
  healersOnly, anyAlive, stepLaser, stepDefenderLaser, cycleMs, speedBand,
} from "./sim/targeting";
import {
  tryAttack, knockBackZombie, stepKnockBack, dealDamage, dealEnemyDamage, stepDot, frontAreaReach,
  stepBurn, pacePanicked, stunEnemy,
} from "./sim/combat";
import {
  stepCharge, stepMedusa, tapCharge, releaseCharger, onField, releaseLoaned, popBubble,
  chargingBubble, promote,
} from "./sim/deploy";
import {
  whipTarget, stepBigTop, walkBurning, tapTrapeze, activeTrapeze, bigTopMiddle, bozoStatus,
} from "./sim/bigTop";
import { refreshFrontLine, holdXOf, armyOrder, assignFormation } from "./sim/formation";
import {
  bossThrowSwing, bossWallSummonProgress, bossActive, stepEnrage, stepBossActions, stepBossMagic,
  rollNextAction, buildActionBudget, runSpecial, drainBossSpecialEffects, deployed,
} from "./sim/boss";
import { stepEndlessMechanics } from "./sim/endless";
import {
  stepGrabbers, stepCrabs, tapCrab, activeCrabs, stepMegaBot, tapMegaBotEyes, megaBotCharging,
  tapGrabber, activeGrabber, tapTurned, releaseTurned, tapFire, burningPlayers, turnedEnemies,
  tapWall, stepProjectiles,
} from "./sim/hazards";
export type {
  UnitState, SimUnit, SimCrab, SimMegaBot, SimGrabber, SimProjectile, BattleSimSnapshot,
} from "./sim/units";
export {
  FIELD_W, FIELD_H, CHARGE_X, ENEMY_HOLD_X, ENEMY_SPAWN_X, EPIC_BOSS_HOLD_X, BOSS_STRUCT_X,
  BOSS_STRUCT_Y, EPIC_BOSS_FALL_Y, EPIC_BOSS_LAND_MS, RAID_TIME_LIMIT_MS, RAID_MAX_TIME_LIMIT_MS,
  DO_OR_DIE_HASTE, DO_OR_DIE_DAMAGE, UNWRAP_HP_FRAC, LAST_LAUGH_HEAL_FRAC, RAGE_HP_FRAC,
  RAGE_DAMAGE_MULT, RAGE_SPEED_MULT, BERSERK_DAMAGE_MULT, BERSERK_SELF_DRAIN_PER_SEC,
  SHIELD_REGEN_FRAC_PER_SEC, SUPPORT_SHARE, PHASE_INVULN_MS, TELEPORT_PX, THROW_WINDUP_MS,
  ALIEN_LASER_SPRITE, ENDLESS_SMOKE_WINDUP_MS, ENDLESS_FLANK_START_DAMAGE, ENDLESS_FLANK_RAMP_MS,
  endlessFlankDamageScale, laserInterval,
} from "./sim/constants";

export class BattleSim {
  readonly units: SimUnit[];
  /** This fight's clock, in simulated ms. */
  readonly timeLimitMs: number;
  /** Overtime played once `timeLimitMs` runs out (DO_OR_DIE_HASTE); 0 = none. */
  private _doOrDieMs = 0;
  readonly projectiles: SimProjectile[] = [];
  /** Presentation-only count; reset at the start of every fixed simulation step. */
  projectileImpactsThisTick = 0;
  /** Presentation-only: the `sprite` of the last projectile to connect this step, so the
   *  renderer can pick the authored impact cue (the alien bolt plays stun.wav, not the
   *  generic splat). Cleared with the count above. */
  lastProjectileImpactSprite = "";
  /** Minimum gap between rescue-hazard taps that register (Trapeze Artist, Beach crab).
   *  Defaults to the authored touch pace; the live scene lowers it for a mouse, which
   *  clicks two to three times faster than the gate allows and had most of those clicks
   *  silently discarded. Safe to vary because BOTH hazards are client-only and neither
   *  one's taps are transcribed — the verifier never calls tapCrab/tapGrabber at all, so
   *  it keeps this default forever. See src/raid/hazardTaps.ts. */
  hazardTapCooldownMs = RESCUE_TAP_CD_MS;
  players: SimUnit[];
  enemies: SimUnit[];
  boss: SimUnit | null;
  bossThrow: BossThrowConfig | null;
  throwCount = 0;
  releaseSeq = 0;
  projSeq = 0;
  elapsed = 0;
  emergeCooldown = 0;
  attacksLanded = 0;
  playerDamage = 0;
  /** Technique record for achievement quests — see RaidFeats. Part of the snapshot so
   *  a sim restored mid-fight keeps what it has already witnessed. */
  feats: RaidFeats = emptyRaidFeats();
  /** GROUND TRUTH (`-[ZombieActor fightUpdate:]` 0x4d406): a zombie that dies is appended
   *  to `ZFFightMan.defeatedZombies` and removed from `zombies`. Nothing ever drains that
   *  list except a revival, so it is a BACKLOG that accumulates for the whole fight —
   *  Resurrect is polled against it (`canRez`), not fired at the instant of a death. That
   *  is why a Garden zombie deployed AFTER a casualty can still bring that casualty back.
   *  Ids, not references, so the list survives snapshot/restore intact. */
  fallen: string[] = [];
  /** The PvP DEFENDERS' corpse backlog, which a defending Resurrect draws on. */
  fallenDefenders: string[] = [];
  finished = false;
  // ---- round timer + enrage ----
  roundLeft: number;
  _enraged = false;
  escaped = false;
  /** The fight clock ran out with both sides still standing. A loss, but a DIFFERENT loss
   *  from being wiped out, and the only one the player can still be holding an army in —
   *  so the result panel names it rather than reporting a defeat that never happened. */
  outOfTime = false;
  /** The fight ended because nothing left on the army's side could hurt the enemy — only
   *  station Gardens standing (see `healersOnly`). An ordinary loss, and the Gardens come
   *  home like any survivor. */
  healersOnlyEnd = false;
  // ---- boss actions (throws AND specials share ONE budget — see stepBossActions) ----
  specials: BossSpecial[];
  actions: BossActionChoice[] = []; // the merged weighted roll table
  nextAction: BossActionChoice | null = null; // pre-rolled, so the renderer can telegraph
  actionCd = 0; // ms until `nextAction` resolves
  actionCount = 0; // deterministic roll counter
  specialCast = 0; // wind-up left on the pending special
  pendingSpecial: BossSpecial | null = null;
  /** Medusa: the perched boss stands frozen for this long, whatever it was doing. */
  bossFreezeMs = 0;
  /** Medusa: time until the boss can be frozen again, so a line of them cannot lock it. */
  bossFreezeLockMs = 0;
  bossSpecialEffects: { name: string; x: number; y: number }[] = [];
  // ---- the saucer's bubble (raid 15; see dualInvasion.ts) ----
  /** Where in the cycle the saucer is, how much charge is left on the thing it is doing,
   *  and how long it stays quiet before starting the next one. */
  bubbleIndex = 0;
  bubbleCastMs = 0;
  bubbleGapMs = 0;
  /** Cancels the player has left. Seeded from the rung's budget at construction. */
  cancels = 0;
  /** How many activations have resolved (fired or cancelled). The t9 lockout compares the
   *  activation the last cancel went on against this. */
  bubbleActivation = 0;
  /** Which of the current dual cast the player cancelled, or null. */
  bubbleCancelledSlot: number | null = null;
  lastCancelActivation = -2;
  /** Bumped when a cast lands, when one is cancelled, and when the portal actually moves
   *  somebody — three things the renderer wants to react to and cannot infer. */
  bubbleFireSeq = 0;
  bubbleCancelSeq = 0;
  portalSeq = 0;
  // ---- the big top (raid 14; see dualInvasion.ts) ----
  /** Ms to the next trapeze, bozo conversion, pixel fire and hammer. */
  trapezeTimerMs = 0;
  convertTimerMs = 0;
  fireTimerMs = 0;
  hammerTimerMs = 0;
  /** The zombies standing in the bozo stack, in the order they were converted. */
  bozoIds: string[] = [];
  // ---- the duel (raid 13; see dualInvasion.ts) ----
  /** Ms to the next smoke swap, whether the ninja is the one on the ground right now, where
   *  the swap puts whoever comes down, and whether the ninja has retreated for good. */
  swapTimerMs = 0;
  ninjaDown = false;
  duelGroundX = 0;
  ninjaRetreated = false;
  /** Bumped on every smoke bomb (the captain's entrance and every swap), for the scene. */
  smokeSeq = 0;
  // ---- the Lawyer boss's objection (raid 12; see dualInvasion.ts) ----
  /** Which bubble was taken for each RESOLVED slot, oldest first. Its LENGTH is the index
   *  of the offer currently on the table, which is why nothing else stores that. */
  signResolved: number[] = [];
  /** The player's committed pick for the offer on the table, or null while they have not
   *  chosen. Cleared when the slot resolves. */
  signPending: number | null = null;
  /** The rulings in force and what they add up to — DERIVED each tick from the resolved
   *  picks (see refreshRulings), so neither is in the snapshot. */
  rulings: Ruling[] = [];
  rulingFx: {
    slow: number; weaken: number; embolden: number; immune: boolean; noHeal: boolean;
    overruled: Set<string>; barred: string[];
  } = { slow: 1, weaken: 1, embolden: 1, immune: false, noHeal: false, overruled: new Set(), barred: [] };
  // ---- carried-grab hazard (Trapeze Artist) ----
  readonly grabbers: SimGrabber[] = [];
  grabberCfg: GrabberConfig | null;
  grabberTimer: number; // ms until the next trapeze sweeps in
  grabSeq = 0;
  // ---- Beach crab hazard (client-only; see the ctor param) ----
  readonly crabs: SimCrab[] = [];
  crabCfg: CrabConfig | null;
  crabTimer: number; // ms until the next crab scuttles in
  crabSeq = 0;
  // ---- Mega-Robot hazard (client-only; see the ctor param) ----
  /** The robot, or null on every raid that has none. Read by the renderer. */
  megaBot: SimMegaBot | null;
  /** The round clock's full length, so the robot can read time ELAPSED on it. */
  roundTotalMs: number;
  // ---- summon / wall specials ----
  summonCfg: SummonConfig | null;
  /** `bossSummonList`, by source key. Popped from the front, pushed on the back. */
  summonQueue: string[] = [];
  wallTemplate: CombatUnit | null;
  /** The pixel zombie `turnZombie` stands up (null = this boss can't turn anyone). */
  turnedTemplate: CombatUnit | null;
  spawnSeq = 0;
  endlessMechanicTimers: Record<string, number> = {};
  endlessMechanicCount = 0;
  // ---- wave cadence (see types.WaveCadence) ----
  cadence: WaveCadence;
  dripLeft: number;
  /** Enemies allowed on the field right now. Starts at 1 and climbs by one per drip up
   *  to `cadence.maxActive`, which is how the source's swarm actually builds: the drip
   *  can only ever fill ONE free `enemySlots` entry per tick. */
  activeTarget = 1;
  /** Endless deployment boon; normal fights retain the authored focus duration. */
  focusChargeMs = CHARGE_MS;
  /** Head Start (Endless): how many more of the army leave with its first deploy. Config, so
   *  a snapshot needs nothing; "first" is read off `releaseSeq`, which it carries. */
  openingEscort = 0;
  engageDistance: number;
  rowXFit = 1; // fraction of the recovered in-row depth that fits inside contact
  frontX: number;
  /** Any defender carries an authored station (PvP formation defense). Absent in every
   *  raid, which is what keeps the dynamic front line below off their transcripts. */
  authoredStations = false;
  supportX: number;
  /** Distinct ACTIVATED moves present in the army (fixed) — the tappable strip. */
  readonly activatedKeys: string[];
  /** The same moves grouped into the BUTTONS that show them (fixed): Explode and
   *  Explode Ver.2 share one, everything else — Bash and Smash included — stands
   *  alone. Derived from `activatedKeys`, so it needs no snapshot slot. See
   *  ACTIVATED_STACKS for why that pair is the only one worth collapsing. */
  readonly activatedGroups: string[][];
  /** Distinct TEAM-passive abilities present (fixed) — the strip's info icons. */
  readonly teamKeys: string[];

  constructor(
    playerUnits: CombatUnit[],
    enemyUnits: CombatUnit[],
    bossThrow: BossThrowConfig | null = null,
    /** Concentration boost spent: skip the focus-bubble minigame (no distractions,
     *  auto-release at full), matching the boost's "fight at full focus" effect. */
    public concentration = false,
    /** Boss special (non-throw) actions to schedule. */
    bossSpecials: BossSpecial[] = [],
    /** Round length before the boss enrages (ms). */
    roundMs: number = DEFAULT_ROUND_MS,
    /** The alien boss's abductee queue (null = this boss can't summon). */
    summonCfg: SummonConfig | null = null,
    /** Blocker the boss's `wall` action spawns (null = don't). */
    wallTemplate: CombatUnit | null = null,
    /** Epic Boss: no butterflies, but the full brain bubble still gates release. */
    public noDistractions = false,
    /** Epic Boss: reaching zero ends the attempt instead of triggering enrage. */
    public escapeOnRoundEnd = false,
    /** Epic Boss presentation: fall from above and land on the combat line instead
     *  of walking in from the right or occupying the normal raid perch. */
    public bossFallsFromSky = false,
    /** Larger bosses need a wider melee line so their art does not swallow zombies. */
    engageDistance = ENGAGE,
    /** Carried-grab hazard (Circus Trapeze Artist) for this raid (null = none). */
    grabber: GrabberConfig | null = null,
    /** Beach crab hazard (null = none). CLIENT-ONLY by design: the server verifier
     *  omits it, so the authoritative replay is the un-harassed run and a crab can only
     *  ever make the player's own result WORSE. See RaidManager.crabOf. */
    crab: CrabConfig | null = null,
    /** How this stage feeds its wave in. Only Zombies vs Aliens departs from the
     *  one-at-a-time default; see types.WaveCadence. */
    cadence: WaveCadence = SOLO_WAVE,
    /** The pixel zombie the Video Games boss's `turnZombie` converts a zombie INTO
     *  (null = this boss can't turn anyone). See raid/videoGameStage.ts. */
    turnedTemplate: CombatUnit | null = null,
    /** The Lawyer boss's placard rotation (null = this invasion has no sign). See
     *  raid/dualInvasion.ts. */
    public signCfg: SignConfig | null = null,
    /** The duel's fight-wide rules (raid 13; null everywhere else): the smoke and the
     *  stand-down around the captain, the dex tax, the counter, the stunning throws and
     *  the smoke swap. See raid/dualInvasion.ts. */
    public duel: DuelConfig | null = null,
    /** The big top's rules (raid 14; null everywhere else): the ringmaster's whip, the
     *  trapeze drop, the bozos and the walking fire. See raid/dualInvasion.ts. */
    public bigTop: BigTopConfig | null = null,
    /** Ms at which this invasion's boss abandons its perch whatever the wave is doing
     *  (the raid-14 ringmaster from rung 5; null everywhere else), and the ground station
     *  it fights from once it is down. */
    public bossDropAtMs: number | null = null,
    public bossGroundStationX: number | null = null,
    /** The saucer's five-action bubble (raid 15; null = this invasion has none). */
    public bubbleCfg: BubbleConfig | null = null,
    /** The blocker the bubble's `wall` action drops. Separate from `wallTemplate` because
     *  that one belongs to a BOSS ACTION and the saucer has no `wall` in its list — raid
     *  15 borrows the JunkBot's (see fightConfig.bubbleWallFor). */
    public bubbleWall: CombatUnit | null = null,
    /** The Mega-Robot (raid 5; null = none). CLIENT-ONLY, like the crab: the verifier
     *  builds without it. See types.MegaBotConfig. */
    megaBot: MegaBotConfig | null = null,
    /** THIS fight's clock (see RAID_TIME_LIMIT_MS): four minutes for every ordinary fight,
     *  six for the dual invasions. Part of the pinned config, so both sides stop on the same
     *  tick. */
    timeLimitMs: number = RAID_TIME_LIMIT_MS,
    public endlessMechanics: EndlessStageMechanics | null = null
  ) {
    this.timeLimitMs = Math.max(1, Math.min(RAID_MAX_TIME_LIMIT_MS, Math.round(timeLimitMs)));
    this.engageDistance = Math.max(ENGAGE, Math.min(300, engageDistance));
    this.grabberCfg = grabber;
    this.grabberTimer = grabber?.spawnDelayMs ?? Infinity;
    this.crabCfg = crab;
    this.crabTimer = crab?.spawnMs ?? Infinity;
    this.roundTotalMs = roundMs;
    this.megaBot = megaBot
      ? {
          phase: "hidden", phaseMs: 0, chargeMs: MEGA_CHARGE_MS, restless: 0,
          eyeHp: megaBot.eyeHp, eyeMaxHp: megaBot.eyeHp, tapDamage: megaBot.tapDamage,
          tapCdMs: 0, eyeHits: 0, targetX: 0, targetY: 0,
          shotSeq: 0, blastSeq: 0, shots: 0,
        }
      : null;
    const enemyHoldX = this.bossFallsFromSky ? EPIC_BOSS_HOLD_X : ENEMY_HOLD_X;
    this.frontX = enemyHoldX - this.engageDistance;
    // A formation defense does not stand at the shared doorway, so the army's line
    // cannot be a constant derived from it — see refreshFrontLine, which runs once the
    // rosters below exist and again every step.
    this.cancels = this.bubbleCfg?.cancels ?? 0;
    // The saucer thinks for a beat before its first idea, so the fight does not open on a
    // cast the player has not been shown the field for yet.
    this.bubbleGapMs = this.bubbleCfg?.gapMs ?? 0;
    this.authoredStations = enemyUnits.some((u) => u.stationX !== undefined && u.stationX !== null);
    // How much of the recovered row depth actually fits. The source's row spans ~90 of its
    // own points and its enemies reach that far; ours reach `engageDistance`, which is less
    // than half that, so the standoff/fan is compressed to fit inside contact. The ORDER is
    // untouched — only the absolute gaps shrink — and this is the one place the recovered
    // formation does not survive at the source's own scale. Raising `ENGAGE` to the
    // source's melee gap would let it, at the cost of re-balancing every raid.
    this.rowXFit = Math.min(1, Math.max(0, this.engageDistance - 8) / BAND_ROW_DEPTH);
    this.supportX = CHARGE_X + (this.frontX - CHARGE_X) * 0.5;
    // Boss always resolves last, after the normal enemies.
    const ordered = [...enemyUnits].sort((a, b) => Number(a.isBoss) - Number(b.isBoss));
    this.players = playerUnits.map((u, i) => toSim(u, i));
    this.enemies = ordered.map((u, i) => toSim(u, i));
    // Endless's deployment boons cut the charge time, never by more than 80% (owner, 2026-11-08).
    this.focusChargeMs = CHARGE_MS *
      (1 - Math.min(MAX_DEPLOY_REDUCTION, Math.max(0, endlessMechanics?.deploymentSpeedBonus ?? 0)));
    // Head Start no longer pushes zombies out at the bell (owner, 2026-11-11): its extras walk
    // on WITH the army's first deploy (releaseCharger), so the opening charge still leaves time
    // for abilities, a Mini climbing onto a Large first above all.
    this.openingEscort = Math.max(0, Math.min(MAX_OPENING_ESCORT, Math.floor(endlessMechanics?.openingDeploy ?? 0)));
    for (const e of this.enemies) {
      e.waveBody = !e.isBoss && e.deployAtMs === null && e.deployAtWaveFrac === null && !e.deployWithBoss;
    }
    this.units = [...this.players, ...this.enemies];
    refreshFrontLine(this);

    this.boss = this.enemies.find((e) => e.isBoss) ?? null;
    if (this.boss) {
      if (this.bossFallsFromSky) {
        this.boss.state = "falling";
        this.boss.x = EPIC_BOSS_HOLD_X;
        this.boss.y = EPIC_BOSS_FALL_Y;
      } else {
        this.boss.state = "structure";
        // An authored perch (PvP formation defense) wins over the shared structure
        // position, which is tuned for a boss SPRITE rather than a zombie rig.
        this.boss.x = this.boss.stationX ?? BOSS_STRUCT_X;
        this.boss.y = this.boss.stationY ?? BOSS_STRUCT_Y;
      }
    }
    // Own it: enrage halves `intervalMs` IN PLACE (see applyEnrage), and the verifier is
    // handed the same pinned config object every time it builds a sim. Sharing it meant a
    // second sim off one config started with an already-enraged boss — the replay silently
    // stopped being a pure function of (config, transcript).
    this.bossThrow = bossThrow ? { ...bossThrow } : null;
    this.specials = this.boss ? bossSpecials : [];
    this.actions = buildActionBudget(this);
    rollNextAction(this);
    // `bossActionCooldownTimer` is only ever written by bossUpdate:, so it starts at
    // ObjC's zero — the boss's first action resolves as soon as it becomes active.
    this.actionCd = 0;
    this.roundLeft = roundMs;
    this.summonCfg = this.boss ? summonCfg : null;
    this.summonQueue = this.summonCfg ? this.summonCfg.queue.map((u) => u.sourceKey) : [];
    this.wallTemplate = this.boss || this.endlessMechanics ? (this.endlessMechanics?.wallTemplate ?? wallTemplate) : null;
    this.turnedTemplate = this.boss || this.endlessMechanics ? (this.endlessMechanics?.turnedTemplate ?? turnedTemplate) : null;
    for (const [key, cooldown] of Object.entries(this.endlessMechanics?.cooldownsMs ?? {})) {
      this.endlessMechanicTimers[key] = Math.max(1_000, Math.round(cooldown));
    }
    this.cadence = {
      maxActive: Math.max(1, Math.round(cadence.maxActive)),
      dripMs: Math.max(0, Math.round(cadence.dripMs)),
      openingActive: Math.max(1, Math.min(Math.round(cadence.maxActive), Math.round(cadence.openingActive ?? 1))),
    };
    this.activeTarget = this.cadence.openingActive ?? 1;
    this.dripLeft = this.cadence.dripMs;
    // Keep every activated move represented. In particular, Mini Buddy remains
    // available on a veteran Large zombie even when it also owns Bash/Smash.
    this.activatedKeys = [
      ...new Set(this.players.flatMap((p) => p.abilities.filter((k) => !!ACTIVATED_ABILITY[k]))),
    ];
    this.activatedGroups = activatedGroupsOf(this.activatedKeys);
    this.teamKeys = [...new Set(this.players.flatMap((p) => teamAbilitiesIn(p.abilities)))];
    refreshTeamAuras(this);
  }

  // ---- activated abilities (player-triggered from the battle strip) ----

  private isLarge(p: SimUnit): boolean {
    return p.group === "Large" || /^ZombieActorLarge/i.test(p.sourceKey);
  }

  private isSmall(p: SimUnit): boolean {
    return p.group === "Small" || /^ZombieActorSmall/i.test(p.sourceKey);
  }

  isHealer(p: SimUnit): boolean {
    return p.abilities.includes("heal") || p.abilities.includes("healAOE");
  }

  /** Is this healer's cast HELD this instant — i.e. is it busy swinging?
   *
   *  The holder is whoever carries the ability, not the Garden body — the same move
   *  `canResurrect` made in v51. `isHealer` used to demand `p.isGarden`, which was a fact
   *  about which ladder shipped heals, not a rule about bodies; with the Forest Zombie
   *  carrying `heal` and Old McZombie carrying `healAOE` (docs/ABILITY_IDEAS.md) that gate
   *  would have made both abilities silently do nothing.
   *
   *  What replaces it is a rule about WORK, not about species: a healer heals in the gaps
   *  between its swings and on its walk-in, never while it is actually fighting. "fight" is
   *  precisely that state on both sides — a zombie enters it on reaching its slot with an
   *  enemy in front (stepZombies) and an enemy/PvP defender enters it on `playerInRange`,
   *  so the rule is symmetric for an attacking army and a defending one.
   *
   *  THIS IS A NO-OP FOR EVERY GARDEN, which is the point — and the `isGarden` term is
   *  what makes that true rather than nearly true. `isGarden` is the SUPPORT flag (see
   *  CombatEngine `supportsFromRear`): a station-holder heals for a living, a line-fighter
   *  heals between swings. On the ATTACKING side the term is redundant, because a Garden
   *  pinned at GARDEN_STATION_X closes on nothing and so never enters "fight" anyway (the
   *  same fact `laserTarget` documents). It is load-bearing on the DEFENDING side: a PvP
   *  defender stands in a formation and the enemy loop flips it to "fight" the moment
   *  `playerInRange` finds an attacker, so without the term a defending Garden would stop
   *  healing mid-assault — a silent nerf to every formation defense already in the wild,
   *  which measurably moved the pvp.test.ts balance band when it was tried.
   *
   *  Do NOT rewrite this as `!this.targetEnemy(p)`. `targetEnemy` has no range cap — it
   *  returns the nearest living enemy at ANY distance — so it answers "yes, there is a
   *  target" for a Garden parked at x=250 and would stop every healer in the game. */
  healSuppressed(p: SimUnit): boolean {
    // An attacking Garden now fights back against an enemy on top of it (ruleset 83,
    // owner 2026-11-10), and while it does it holds its heals like any line healer. A
    // DEFENDING Garden keeps the old exemption, for the reason above.
    return p.state === "fight" && (!p.isGarden || p.team === "player");
  }

  /** An enemy close enough to hit this Garden zombie where it stands: a smoke-bomb ninja
   *  landed on it, or anything else that reached the back. Null when none is in reach. */
  gardenAttacker(p: SimUnit): SimUnit | null {
    let best: SimUnit | null = null;
    for (const e of this.enemies) {
      if (!e.alive || e.isWall || e.isTurned || (e.state !== "hold" && e.state !== "fight")) continue;
      const d = Math.abs(e.x - p.x);
      if (d <= this.engageDistance + 2 && (!best || d < Math.abs(best.x - p.x))) best = e;
    }
    return best;
  }

  /** Is another of this zombie's own side deployed AHEAD of it — walking in or fighting?
   *  The gate on a support zombie's laser (v50): a Garden never makes the approach the
   *  walking laser belongs to, so it fires from its station instead, but only while it
   *  has a line to shoot over. Alone on the field it is a healer with nobody to heal, not
   *  an artillery piece. `taken` zombies are off the field (see armyOrder). */
  private zombieAhead(p: SimUnit): boolean {
    return this.players.some((q) =>
      q !== p && q.alive && !q.taken &&
      (q.state === "advance" || q.state === "fight") && q.x > p.x
    );
  }

  /** Where an un-deployed zombie sits in the queue to go out. `promote()` releases the
   *  first "waiting" unit in roster order, so the roster index IS the deploy order — and
   *  whoever is already "charging" is ahead of every one of them. Only meaningful for a
   *  unit that has not deployed; the callers all filter for that first. */
  deployRank(p: SimUnit): number {
    const i = this.players.indexOf(p);
    return p.state === "charging" ? i : this.players.length + i;
  }

  /** A Mini that has not deployed yet, and so is still available to be picked up.
   *  One that has been released is out on the field on its own feet — there is
   *  nothing left to mount.
   *
   *  Picked in DEPLOY ORDER (v37). Nothing ever re-enters the queue, so it is only
   *  ever drained from the front and deploy order and roster order coincide — this
   *  ranks the same mini the old `find` did. It is written this way so both halves of
   *  the pairing state the same rule, and so it stays true if anything ever does put a
   *  zombie back in line. The CARRIER half is the one that actually moved. */
  availableMini(): SimUnit | null {
    let best: SimUnit | null = null;
    for (const p of this.players) {
      if (!p.alive || !this.isSmall(p) || p.buddyCarrierId) continue;
      if (p.state !== "waiting" && p.state !== "charging") continue;
      if (!best || this.deployRank(p) < this.deployRank(best)) best = p;
    }
    return best;
  }

  /** Mini Buddy's whole window, in one place because the button's look and the tap
   *  it accepts must agree exactly (they did not: see `readyToActivate`).
   *
   *  The move loads onto a Large ANY TIME BEFORE IT HAS DEPLOYED — still queued at
   *  the back ("waiting"), or out being deployed ("charging": the walk to the slot
   *  and the focus fill both). The window was narrowed for a while to the instant
   *  the Large stood in the charge slot, on the theory that a tap should only land
   *  on the zombie the player is looking at — but that made it a few seconds per
   *  fight, easy to miss outright, and a Large that deployed un-mounted had spent
   *  the army's one shot at the move. Deliberately reverted (v36): anywhere short
   *  of deployed, the mount is an order the pair carries out when the carrier goes. */
  canTakeMini(p: SimUnit): boolean {
    return (
      p.alive && this.isLarge(p) && p.abilities.includes("attachMini") &&
      !p.buddyId && !p.usedAbilities.includes("attachMini") &&
      (p.state === "waiting" || p.state === "charging") && !!this.availableMini()
    );
  }

  /** Slay Ride's window: an un-deployed Zanta with a free reindeer still in the queue. */
  canSlayRide(p: SimUnit): boolean {
    return p.alive && p.abilities.includes("slayRide") && !p.usedAbilities.includes("slayRide") &&
      (p.state === "waiting" || p.state === "charging") && this.availableReindeer().length > 0;
  }

  /** Every reindeer still in the queue and not yet harnessed, in deploy order. */
  availableReindeer(): SimUnit[] {
    return this.players
      .filter((p) => p.alive && !p.loaned && !p.sleighLeadId && isReindeer(p.sourceKey) &&
        (p.state === "waiting" || p.state === "charging"))
      .sort((a, b) => this.deployRank(a) - this.deployRank(b));
  }

  /** Advance the sim by `dtMs`. Returns false once the battle is over. */
  step(dtMs: number): boolean {
    if (this.finished) return false;
    this.elapsed += dtMs;
    this.projectileImpactsThisTick = 0;
    this.lastProjectileImpactSprite = "";
    for (const u of this.units) {
      u.struckThisTick = false;
      u.walkingThisTick = false;
      u.prevX = u.x; // snapshot for this step's velocity measurement (see below)
      u.prevY = u.y;
    }
    for (const g of this.grabbers) g.struckThisTick = false;
    // Before anything moves: the clock may just have closed an objection slot, and a
    // zombie barred by it has to start walking off on this tick rather than the next.
    stepSign(this);
    // Towers climb (and record a topple) before anything swings, so a stack that just
    // lost a level swings at its new height on the same tick it lost it.
    stepStacks(this, dtMs);
    stepBubble(this, dtMs);

    promote(this, dtMs);
    stepDuel(this, dtMs);
    refreshTeamAuras(this);
    stepEnrage(this, dtMs);

    // Throws and specials draw from ONE action budget (ground truth: the boss rolls a
    // single weighted pick over `bossActions` per cycle — see stepBossActions).
    stepBossActions(this, dtMs);
    stepBossMagic(this, dtMs);
    stepMedusa(this, dtMs);
    stepEndlessMechanics(this, dtMs);
    stepGrabbers(this, dtMs);
    stepBigTop(this, dtMs);
    stepCrabs(this, dtMs);
    stepMegaBot(this, dtMs);
    this.stepProjectiles(dtMs);

    this.assignFormation();
    stepHealing(this, dtMs, stepResurrect(this));
    // The DEFENDER's own support pass. Only a PvP formation defense carries healing
    // abilities on the enemy side (raid enemies are authored with none), so this is a
    // no-op everywhere else. Resurrect is deliberately NOT mirrored: it draws on the
    // player-side corpse backlog, and a defender backlog is its own piece of work.
    stepHealing(this, dtMs, this.fallenDefenders.length ? stepDefenderResurrect(this) : EMPTY_CAST, this.enemies);
    const frontX = this.frontX;

    // Zombies.
    for (const p of this.players) {
      if (!p.alive) continue;
      // Carried out of the fight — by a crab, or converted into a pixel zombie. Still
      // alive and still a survivor, but it neither walks nor swings until it is back.
      if (p.taken) continue;
      // The fire burns on a WALL CLOCK, so it is ticked ahead of every other gate —
      // including the trapeze's. The trapeze and crab are client-only, so a burn the
      // client paused while a zombie dangled would run out earlier on the server; ticking
      // it here keeps the burn bit-identical on both sides whatever the hazards do.
      stepBurn(this, p, dtMs);
      stepDot(this, p, dtMs);
      if (!p.alive) continue; // the burn can be the killing blow
      if (p.blockMs > 0) p.blockMs = Math.max(0, p.blockMs - dtMs);
      if (p.phaseMs > 0) p.phaseMs = Math.max(0, p.phaseMs - dtMs);
      if (p.abilities.includes("shieldBar") && (p.state === "advance" || p.state === "fight")) {
        p.shield = Math.min(p.maxHp, p.shield + (p.maxHp * SHIELD_REGEN_FRAC_PER_SEC * dtMs) / 1000);
      }
      if (p.state === "grabbed") continue; // seized by the trapeze — position driven by stepGrabbers
      if (p.abilityCdMs > 0) p.abilityCdMs -= dtMs; // activated-move recharge
      switch (p.state) {
        case "waiting": {
          // Harnessed for Slay Ride: step out and line up ahead of where Zanta will charge.
          if (p.sleighLeadId) {
            const hx = CHARGE_X + SLEIGH_SPACING * p.sleighSlot - p.x;
            const hy = CENTER_Y - p.y;
            const hd = Math.hypot(hx, hy);
            const hstep = Math.min(hd, (STEP_SPEED * dtMs) / 1000);
            if (hd > 0) {
              p.x += (hx / hd) * hstep;
              p.y += (hy / hd) * hstep;
            }
            break;
          }
          // Idle in the back group: stand STILL most of the time, with only an
          // occasional brief shuffle to a nearby spot — so the crowd looks alive
          // without the old constant pacing. Deterministic (cycle-indexed hash, no
          // RNG): each zombie holds a spot for ~85% of its cycle, then eases a few
          // px to the next spot in the last ~15%. No vertical hover.
          const off = p.mill / (Math.PI * 2); // 0..1 per-unit phase
          const period = 2600 + off * 2200; // 2.6-4.8s per shuffle cycle
          const raw = this.elapsed / period + off;
          const cyc = Math.floor(raw);
          const ph = raw - cyc; // 0..1 within the cycle
          const MOVE_FRAC = 0.12; // only the last 12% of the cycle is a shuffle
          const AMP = 14; // shuffle reach in sim px (was a ±26 constant pace) — big
          // enough that the brief shuffle clears the walk-anim threshold (a real
          // step, not a glide), while the long still stretch keeps them planted
          const spot = (c: number) => (hash(c * 1.73 + p.mill) - 0.5) * 2 * AMP;
          const from = spot(cyc);
          let d = from;
          if (ph > 1 - MOVE_FRAC) {
            const t = (ph - (1 - MOVE_FRAC)) / MOVE_FRAC; // 0..1 across the shuffle
            const e = t * t * (3 - 2 * t); // smoothstep ease
            d = from + (spot(cyc + 1) - from) * e;
          }
          p.x = p.homeX + d;
          p.y = p.homeY;
          break;
        }
        case "charging": {
          // Step out to the staging slot (in front of the group) and focus.
          const dx = CHARGE_X - p.x;
          const dy = CENTER_Y - p.y;
          const d = Math.hypot(dx, dy);
          const stepd = (STEP_SPEED * dtMs) / 1000;
          if (d > 2) {
            p.x += (dx / d) * Math.min(stepd, d);
            p.y += (dy / d) * Math.min(stepd, d);
            p.timerMs = cycleMs(this, p, null);
          } else {
            stepCharge(this, p, dtMs);
          }
          break;
        }
        case "carried": {
          p.buddyMountMs = Math.max(0, p.buddyMountMs - dtMs);
          p.timerMs = cycleMs(this, p, null);
          break;
        }
        default: {
          // Being shoved: the slide owns the zombie's position, and it is out of melee for
          // the duration (`movementUpdate:` returns before the walk, and a live
          // knockBackPoint makes `isInMeleeRange` false). Checked BEFORE the stun so a
          // knockback attack that also stuns still travels — the source parks the point on
          // fightData and slides it regardless of what else the hit applied.
          if (stepKnockBack(this, p, dtMs)) { p.sleighing = false; break; }
          // Stunned by an enemy hit — can't move or attack until it wears off.
          if (p.stunMs > 0) {
            p.stunMs -= dtMs;
            p.timerMs = cycleMs(this, p, null);
            break;
          }
          // On fire: the zombie is beating at itself, not fighting. It holds no formation
          // slot and lands no swings — it just paces on the spot until the fire goes out
          // or the player taps it out. Checked after the shove and the stun so neither is
          // swallowed by the fire (a burning zombie can still be knocked back or held).
          if (p.burnMs > 0) {
            if (p.burnWalk) walkBurning(this, p, dtMs);
            else pacePanicked(this, p, dtMs);
            p.timerMs = cycleMs(this, p, null);
            break;
          }
          // Benched by the placard: no advance, no attack, no laser — it is walking away.
          // Same shape as the panic above, and for the same reason: everything this branch
          // skips is everything a zombie out of the fight should not be doing.
          if (isSigned(this, p)) {
            walkOffSigned(this, p, dtMs);
            p.timerMs = cycleMs(this, p, null);
            break;
          }
          // Move to the assigned formation slot (never past the enemy).
          //
          // …EXCEPT while carrying a Mini Buddy, which is a RAM and not a march. A brute
          // with a mini aboard drives at the enemy line rather than to its own slot: the
          // move is "it runs forward and stuns what it hits", and a Large's slot is the
          // furthest back of any body type (v23 gave each body its own standoff), so
          // aiming at the slot stopped the charge well SHORT of the enemy — measured on a
          // real party: it halted 72 units behind its own front rank and stunned a knight
          // 162 units away that it had never reached. The stun looked like it fired at
          // random from across the field, because effectively it did.
          // Teleport (the Secret Boss Zombie): the walk in is skipped. It appears at its place
          // in the line, past any wall on the way. Deploying is otherwise ordinary: it waited
          // its turn and charged like everyone else. A Mini Buddy carrier rams instead.
          //
          // It waits for a slot AHEAD of it: a revive lands after this tick's formation pass
          // (stepResurrect runs after assignFormation), so on that tick the slot is the one it
          // died in, or the charge slot a revive resets it to. It jumps on the next tick, once
          // the formation has placed it. Reaching the line any other way disarms it.
          if (p.teleportPending && p.inLine) p.teleportPending = false;
          if (p.teleportPending && p.slotX > p.x + 1) {
            p.teleportPending = false;
            if (!p.buddyId) {
              p.x = p.slotX;
              p.y = p.slotY;
              p.prevX = p.x;
              p.prevY = p.y;
              p.teleportFxSeq++;
            }
          }
          const blockingWall = wallInWay(this, p);
          const ramTarget = p.buddyId ? ramTargetFor(this, p) : null;
          const slotX = ramTarget ? ramTarget.x - this.engageDistance : p.slotX;
          const destinationX = blockingWall
            ? Math.min(slotX, blockingWall.x - blockerGap(this, blockingWall))
            : slotX;
          const mdx = destinationX - p.x;
          const mdy = p.slotY - p.y;
          const md = Math.hypot(mdx, mdy);
          const wasWalking = md > 2;
          // The sleigh team runs at one pace, so it arrives as the line it left as.
          const walkSpeed = p.sleighing
            ? Math.max(p.moveSpeed, SLEIGH_BASE_SPEED + SLEIGH_SPEED_PER_REINDEER * p.sleighTeam)
            : p.moveSpeed;
          const stepd = (walkSpeed * (p.buddyId ? MINI_CARRIER_SPEED_MULT : 1) * dtMs) / 1000;
          if (md > stepd) {
            p.x += (mdx / md) * stepd;
            p.y += (mdy / md) * stepd;
          } else {
            p.x = destinationX;
            p.y = p.slotY;
          }
          p.walkingThisTick = wasWalking;
          // The laser is the weapon of the approach: it fires while its owner WALKS and
          // falls silent once it arrives. A Garden holder is the exception (v50): it
          // walks to a station outside the combat zone and stays there healing, so the
          // walking rule would give it a beam it fires for a few seconds and never again.
          // A support zombie fires from wherever it stands — walking or stationed —
          // for as long as one of its own is ahead of it to shoot over.
          if (p.isGarden ? this.zombieAhead(p) : wasWalking) stepLaser(this, p, dtMs);
          // The formation is only for spacing / projectile hitboxes — EVERY zombie
          // that has reached the combat zone attacks the enemy once it has arrived
          // (not just the front row). The enemy still only strikes those in melee
          // range (the front), so front-row / headless zombies take the hits.
          const foe = targetEnemy(this, p);
          const enemyArrived = !!foe && (foe.state === "hold" || foe.state === "fight");
          // A station Garden is never "in the combat zone" — it fights only what is on top of
          // it (gardenInReach). In an Epic Boss fight the boss holds at EPIC_BOSS_HOLD_X with a
          // long engage, which puts the zone's back edge (230) BEHIND GARDEN_STATION_X (250):
          // every Garden stood in "fight" for the whole fight, swinging at a boss 350 px away
          // and holding its heals (healSuppressed) — player report 2026-11-18, ruleset 94.
          const inCombatZone = !p.isGarden && p.x >= frontX - COMBAT_ZONE_DEPTH;
          const atSlot = Math.hypot(destinationX - p.x, p.slotY - p.y) <= 2;
          // Arrival. Until now this zombie was ranked behind everyone standing and walked
          // to a place at the tail of the line; from here it holds its real place, by
          // release order (a Headless pushes to the front — see armyOrder). Not while
          // parked short of its slot at a blocking wall: that is not the line, and a
          // Headless stuck behind a wall must not pull the row back to make room for it
          // at the front.
          if (!p.inLine && atSlot && !blockingWall) p.inLine = true;
          if (p.sleighing && (atSlot || (foe && enemyArrived && inCombatZone))) {
            p.sleighing = false;
            // The crash: the first of the team to reach the enemy blows the sleigh up against it
            // and stuns it, a second per reindeer (owner, 2026-12-11), once per ride. The rest of
            // the team and Zanta lose their claim on it. The blast is the Explode fireball with
            // no fuse and no casualty, drawn on what was hit (the renderer's blast trigger;
            // nobody dies in it).
            if (p.sleighStun && foe && enemyArrived && inCombatZone) {
              stunEnemy(this, foe, SLAY_RIDE_STUN_MS_PER_REINDEER * p.sleighTeam, "slayRide", p);
              foe.explodeFxSeq++;
              for (const q of this.players) q.sleighStun = false;
            }
            p.sleighStun = false;
          }
          // Knockback and carry/drop effects send a Headless zombie to the rear long
          // enough for another row to fill the open front slot. Once it reaches that
          // recovery slot, restore its defining behavior: it pushes forward again.
          if (p.isHeadless && !p.frontPriority && atSlot) p.frontPriority = true;
          // The ram lands on CONTACT with the thing it charged, not on arrival at a slot.
          // `atSlot` is kept as a backstop so a carrier whose target dies mid-charge (or
          // that is walled off short of it) still puts its passenger down instead of
          // running around with it for the rest of the fight.
          if (p.buddyId && enemyArrived) {
            const reached = Math.abs(foe!.x - p.x) <= this.engageDistance + 2;
            if (reached || atSlot) deployMiniBuddy(this, p, foe);
          }
          const atBlockingWall = !!blockingWall &&
            Math.abs(blockingWall.x - p.x) <= blockerGap(this, blockingWall) + 2;
          // A Garden fights only what is on top of it; otherwise it holds its station.
          const gardenInReach = p.isGarden && !!foe && Math.abs(foe.x - p.x) <= this.engageDistance + 2;
          if (foe && enemyArrived && (inCombatZone || atBlockingWall || gardenInReach)) {
            p.state = "fight";
            // A charging zombie makes no normal attacks — it's winding up the big
            // hit; deliver the payoff when the wind-up fills. Otherwise attack.
            if (p.windupKey) stepWindup(this, p, foe, dtMs);
            else this.tryAttack(p, foe, dtMs);
          } else {
            p.state = "advance";
            // A lit Explode fuse burns down wherever the zombie is and whether or not
            // anything is standing in front of it — that is the whole point of being
            // able to light it early. Every OTHER wind-up is a swing at a specific foe,
            // so it still waits for one (the bash family keeps its charge held).
            if (ACTIVATED_ABILITY[p.windupKey ?? ""]?.suicide) stepWindup(this, p, null, dtMs);
            else p.timerMs = cycleMs(this, p, null);
          }
        }
      }
    }

    // Enemies (emerge / boss descends, then stand and strike; never move otherwise).
    for (const e of this.enemies) {
      if (!e.alive || e.state === "queued" || e.state === "structure") continue;
      // A PvP defender's timed abilities (raid enemies carry none).
      if (e.phaseMs > 0) e.phaseMs = Math.max(0, e.phaseMs - dtMs);
      if (e.abilities.includes("shieldBar") && (e.state === "hold" || e.state === "fight")) {
        e.shield = Math.min(e.maxHp, e.shield + (e.maxHp * SHIELD_REGEN_FRAC_PER_SEC * dtMs) / 1000);
      }
      if (e.isWall) {
        e.state = "hold";
        e.timerMs = cycleMs(this, e, null);
        continue;
      }
      // The defender's beam, before any state branch: it fires from the station it is
      // standing on, while it is walking to that station, and while it is fighting. What
      // gates it is whether anyone is still WALKING IN, not what this unit is doing.
      stepDefenderLaser(this, e, dtMs);
      // The pirate captain's slam charge, likewise before the state branches: it is his own
      // clock, and it has to keep running through the ticks his ordinary attack cycle does
      // nothing on. No-op for every unit without a charge config, which is all of them
      // outside raid 13.
      stepSlamCharge(this, e, dtMs);

      if (e.state === "falling") {
        e.y = Math.min(CENTER_Y, e.y + (EPIC_BOSS_FALL_SPEED * dtMs) / 1000);
        e.timerMs = cycleMs(this, e, null);
        if (e.y >= CENTER_Y) {
          e.y = CENTER_Y;
          e.state = "landing";
          e.timerMs = EPIC_BOSS_LAND_MS;
        }
        continue;
      }
      if (e.state === "landing") {
        e.timerMs -= dtMs;
        if (e.timerMs <= 0) {
          e.state = "hold";
          e.timerMs = cycleMs(this, e, null);
        }
        continue;
      }
      if (e.state === "descending") {
        if (e.sourceKey === CIRCUS_BOSS_KEY) {
          // The Ringmaster jumps straight down from the circus car instead of using
          // the generic boss route (walk out behind the structure, then re-enter).
          // Keep progress in the existing x/y fields so snapshots and replays need
          // no raid-specific animation state.
          //
          // He lands on his STATION rather than on the doorway, which is the same thing
          // for raid 8 (no station, so `holdXOf` answers the doorway) and the whole point
          // for raid 14, where the rung drops him into the middle of the field. Without
          // it he jumped down and then stood at the doorway like any other boss, station
          // or no station — measured in the Raid Lab at x 940 with `stationX` 640.
          const landX = holdXOf(this, e);
          const dy = CENTER_Y - BOSS_STRUCT_Y;
          e.y = Math.min(CENTER_Y, e.y + (dy * dtMs) / BOSS_JUMP_MS);
          const t = clamp((e.y - BOSS_STRUCT_Y) / dy, 0, 1);
          e.x = BOSS_STRUCT_X + (landX - BOSS_STRUCT_X) * t;
          e.timerMs = cycleMs(this, e, null);
          if (e.y >= CENTER_Y) {
            e.x = landX;
            e.y = CENTER_Y;
            e.state = "hold";
            // Raid 14: he stands in the MIDDLE as a blocker. Whoever is already past him does
            // not turn round; whoever walks out later stops and fights him.
            if (this.bigTop && e === this.boss) {
              e.isBlocker = true;
              for (const p of this.players) {
                if (p.alive && p.x > e.x + 0.5) p.passedBlockers.push(e.id);
              }
            }
          }
          continue;
        }
        // Leave the perch by heading OUT THE RIGHT SIDE (through the entrance),
        // staying up at structure height; the renderer slides it off-screen behind
        // the structure. Only once fully off-screen does it drop to the ground and
        // re-enter — no floating diagonally toward the middle.
        const sx = (EMERGE_SPEED * dtMs) / 1000;
        e.x = Math.min(ENEMY_SPAWN_X, e.x + sx); // walk out to the hidden spawn
        e.timerMs = cycleMs(this, e, null);
        if (e.x >= ENEMY_SPAWN_X) {
          e.x = ENEMY_SPAWN_X;
          e.y = CENTER_Y; // now a ground unit, hidden off the right edge
          e.state = "emerging"; // walk back in from the entrance, facing the zombies
        }
        continue;
      }
      if (e.state === "emerging") {
        // Re-enter from the right at ground level and walk left to the hold spot —
        // exactly where the normal enemies attack from, unless this defender was
        // authored a station of its own (PvP formation defense).
        const holdX = holdXOf(this, e);
        // A PvP defender's Teleport skips the walk to its station; Turbo doubles it.
        if (e.abilities.includes("teleport") && e.x > holdX) {
          e.x = holdX;
          e.prevX = e.x;
          e.teleportFxSeq++;
        }
        const sx = (EMERGE_SPEED * (e.abilities.includes("turboSpeed") ? 2 : 1) * dtMs) / 1000;
        e.x = Math.max(holdX, e.x - sx);
        e.y = e.stationY ?? CENTER_Y;
        e.timerMs = cycleMs(this, e, null);
        if (e.x <= holdX) {
          e.x = holdX;
          e.y = e.stationY ?? CENTER_Y;
          e.state = "hold";
        }
        continue;
      }
      // The stand-down (raid 13): while the captain is out, the rest of the wave steps back
      // behind the doorway and waits. It does not swing and is not a target.
      if (standsDown(this, e)) {
        const holdX = holdXOf(this, e) + (this.duel?.standDownX ?? 0);
        e.x = Math.min(holdX, e.x + (EMERGE_SPEED * dtMs) / 1000);
        e.state = "hold";
        e.timerMs = cycleMs(this, e, null);
        continue;
      }
      // Stunned (by an Explode) — can't act; hold its attack clock.
      if (e.stunMs > 0) {
        e.stunMs -= dtMs;
        // Invasions restart the swing from scratch, so ANY stun, however short, costs a whole
        // attack cycle — enough stunners lock an enemy out for the entire fight. Endless
        // (owner, 2026-11-11, ruleset 85) PAUSES the clock instead: a stun costs exactly its
        // length, so its depth-shortened stuns (ENDLESS_STUN_RESIST_PER_TIER) really are
        // shorter, and a stun army stays strong without a permanent lock.
        if (!this.endlessMechanics) e.timerMs = cycleMs(this, e, null);
        continue;
      }
      const foe = this.bigTop && e === this.boss ? whipTarget(this, e) : playerInRange(this, e);
      if (foe) {
        e.state = "fight";
        // A channelled move (the Video Games dragon's gout, ruleset 92): no ordinary swings
        // while it winds up, nor through its lockout after. It still stands and engages.
        if (e.chargeCfg?.channel && (e.chargeMs > 0 || e.chargeLockMs > 0)) e.timerMs = cycleMs(this, e, null);
        else this.tryAttack(e, foe, dtMs);
      } else {
        e.state = "hold";
        e.timerMs = cycleMs(this, e, null);
      }
    }

    // Measure each unit's velocity from this step's movement (for boss-throw lead).
    // A big jump is a teleport (knockback re-slot, boss perch↔ground) not real motion —
    // zero it so a throw doesn't lead a phantom high-speed vector.
    const dtSec = dtMs / 1000;
    if (dtSec > 0) {
      for (const u of this.units) {
        const ddx = u.x - u.prevX;
        const ddy = u.y - u.prevY;
        if (Math.hypot(ddx, ddy) > TELEPORT_PX) {
          u.vx = 0;
          u.vy = 0;
        } else {
          u.vx = ddx / dtSec;
          u.vy = ddy / dtSec;
        }
      }
    }

    const wiped = !anyAlive(this, this.players);
    const cleared = !anyAlive(this, this.enemies);
    // Only healers left (owner, 2026-09-27): a station Garden cannot damage anything — its
    // laser needs a zombie ahead to fire over — so an army down to its Gardens has lost; it
    // used to stand at the station until the clock ran out, minutes later.
    const healersOnly = !wiped && !cleared && this.healersOnly();
    if (healersOnly) this.healersOnlyEnd = true;
    if (wiped || cleared || healersOnly || this.elapsed >= this.fightClockMs) {
      // Decided beats expired: an army that clears the last enemy ON the final tick has
      // won, and one wiped out on it has lost the ordinary way. Out of time is only what
      // is left over — both sides still standing when the clock stops.
      this.outOfTime = !wiped && !cleared && !healersOnly;
      this.finished = true;
    }
    return !this.finished;
  }

  /** Prepare living zombies for the presentation-only end march. Remaining rescue
   *  hazards are destroyed and drop their passengers; focus/ability poses are
   *  cleared so nobody keeps thinking or attacking after combat has ended. */
  prepareArmyExit(): void {
    const heldIds = new Set<string>();
    for (const grabber of this.grabbers) {
      if (grabber.grabbedId) heldIds.add(grabber.grabbedId);
    }
    for (const crab of this.crabs) {
      if (crab.grabbedId) heldIds.add(crab.grabbedId);
    }

    this.grabbers.length = 0;
    this.crabs.length = 0;
    this.projectiles.length = 0;
    // Combat is over, so anything still holding a zombie lets go: a pixel zombie left
    // standing when the boss fell hands its captive back for the victory march. It costs
    // the player nothing either way (a captive is `taken`, so it was already coming home),
    // but marching out one short of the army that won looks like a bug.
    for (const turned of this.enemies) {
      if (turned.isTurned) releaseTurned(this, turned);
    }

    for (const zombie of this.players) {
      if (!zombie.alive || zombie.taken) continue;
      zombie.burnMs = 0; // nobody marches out of a won fight still on fire
      zombie.dotMs = 0;
      // A shove that was still sliding when the last enemy fell is abandoned where it
      // got to. The slide is only ever ended by `stepKnockBack`, and the simulation
      // stops stepping the moment the fight is decided — so a zombie caught mid-shove
      // kept `knockBackSpeed` forever, and the renderer draws a shoved zombie on an
      // ease-out CLAMPED to the slide's own interval. Marching the other way put it
      // outside that interval, pinning it to the spot it was hit on for the whole
      // victory march (posed standing, too: a shoved rig deliberately holds its pose
      // rather than running the walk cycle). It stood at the front line while the rest
      // of the army walked past it and off the stage.
      zombie.knockBackSpeed = 0;
      zombie.knockBackToX = zombie.x;
      if (heldIds.has(zombie.id)) zombie.y = CENTER_Y;
      if (!zombie.buddyCarrierId) zombie.state = "advance";
      zombie.prevX = zombie.x;
      zombie.prevY = zombie.y;
      zombie.vx = 0;
      zombie.vy = 0;
      zombie.charge = 0;
      zombie.distracted = false;
      zombie.awaitRelease = false;
      zombie.bubbleMs = 0;
      zombie.windupKey = null;
      zombie.windupMs = 0;
      zombie.stunMs = 0;
    }
  }

  /** Launch a projectile at a target, LEADING its (capped) motion so it connects with
   *  advancing zombies. Ballistic by default (a lobbed throw); pass `straight` for a
   *  fast flat bolt (alien laser). */
  launchProjectile(
    target: SimUnit,
    damage: number,
    sprite: string,
    spriteSize: number,
    opts: { straight?: boolean; originDx?: number; originDy?: number } = {}
  ) {
    const x0 = BOSS_STRUCT_X + (opts.originDx ?? 0);
    const y0 = BOSS_STRUCT_Y + (opts.originDy ?? 0);
    const grav = opts.straight ? 0 : GRAVITY;
    // Flight time: a straight bolt is range/speed; a ballistic lob scales with range.
    const T = opts.straight
      ? (Math.hypot(target.x - x0, target.y - y0) || 1) / LASER_SPEED
      : clamp(Math.abs(target.x - x0) / 520 + 0.7, 0.85, 1.7);
    // Aim where the target will be after T, using its speed-capped lead velocity — a
    // LOB only. A straight bolt is fired at wherever the target stood when the trigger
    // was pulled: `shootBullet:from:` reads `[target position]` once and hands the raw
    // point to `shootBulletAt:from:`, which just normalizes the difference. No lead.
    const { vx: lvx, vy: lvy } = opts.straight
      ? { vx: 0, vy: 0 }
      : leadVelocity(this, target);
    const tx = target.x + lvx * T;
    const ty = target.y + lvy * T;
    let vx: number;
    let vy: number;
    if (opts.straight) {
      const dx = tx - x0;
      const dy = ty - y0;
      const d = Math.hypot(dx, dy) || 1;
      vx = (dx / d) * LASER_SPEED;
      vy = (dy / d) * LASER_SPEED;
    } else {
      vx = (tx - x0) / T;
      vy = (ty - y0) / T - 0.5 * GRAVITY * T; // ballistic solve to the lead point
    }
    this.projectiles.push({
      id: `proj${this.projSeq++}`,
      x: x0,
      y: y0,
      vx,
      vy,
      rot: 0,
      rotSpeed: (vx < 0 ? -1 : 1) * 7,
      damage: damage > 0 ? Math.max(1, Math.round(damage)) : 0,
      sprite,
      spriteSize,
      done: false,
      gravity: grav,
    });
  }

  /** Whether the player side won (all enemies dead). Meaningful once finished. */
  get playerWon(): boolean {
    return !anyAlive(this, this.enemies);
  }

  /** Ms left on the FIGHT clock — the one that ends the battle. Drives the HUD countdown,
   *  and is simulated time, never wall clock: a stuttering frame rate must not be able to
   *  shorten a fight the server will replay at a fixed 50 ms a tick. */
  timeRemainingMs(): number {
    // Once Do or Die starts the countdown is its own minute, not the spent clock's 0:00.
    return Math.max(0, (this.doOrDie ? this.fightClockMs : this.timeLimitMs) - this.elapsed);
  }

  /** Arm DO OR DIE: `ms` of overtime after the clock, clamped so the whole fight stays inside
   *  RAID_MAX_TIME_LIMIT_MS (the replay's ceiling). Set once, by buildFight, before the first
   *  step; it is pinned config, not state, so snapshots do not carry it. */
  armDoOrDie(ms: number): void {
    const room = RAID_MAX_TIME_LIMIT_MS - this.timeLimitMs;
    this._doOrDieMs = Math.max(0, Math.min(room, Math.round(Number.isFinite(ms) ? ms : 0)));
  }

  /** The overtime this fight carries (0 on every fight but Halloween's). */
  get doOrDieMs(): number {
    return this._doOrDieMs;
  }

  /** The clock has run out and the fight is in its Do or Die overtime. */
  get doOrDie(): boolean {
    return this._doOrDieMs > 0 && this.elapsed >= this.timeLimitMs;
  }

  /** When the fight actually stops: the clock plus any Do or Die overtime. */
  get fightClockMs(): number {
    return this.timeLimitMs + this._doOrDieMs;
  }

  /** Ms left before the boss enrages (0 once enraged / no boss). For the HUD timer. */
  roundRemainingMs(): number {
    return this.boss ? Math.max(0, this.roundLeft) : 0;
  }

  /** Has the boss enraged (round timer expired)? Drives the HUD's ENRAGED banner. */
  get enraged(): boolean {
    return this._enraged;
  }

  /** Snapshot the result in the shape the reward pipeline expects.
   *
   *  Boundless Vitality (v90) is settled HERE, after the fight is over: a zombie with it
   *  falls and stays down for the rest of the battle like any other, then is reported as
   *  a survivor instead of a loss. Every settlement reads this one list — invasions,
   *  elite and dual fights, Halloween nights, Epic Boss — so it is never buried, gets its
   *  veterancy and counts toward the win's survivor share. */
  outcome(): RaidOutcome {
    const standsUp = (u: SimUnit) => u.alive || getsBackUp(u.abilities);
    return {
      win: this.playerWon,
      rounds: this.attacksLanded,
      survivors: this.players.filter(standsUp).map((u) => u.id),
      losses: this.players.filter((u) => !standsUp(u)).map((u) => u.id),
      // A pixel zombie broken open is a RESCUE, not a kill — it was one of yours. Counting
      // it would put a rescue in the "Enemies Beaten" line on the results panel.
      enemiesBeaten: this.enemies.filter((e) => !e.alive && !e.isTurned).length,
      playerDamage: this.playerDamage,
      escaped: this.escaped,
      outOfTime: this.outOfTime,
      healersOnly: this.healersOnlyEnd,
      feats: {
        abilityKills: this.feats.abilityKills.map((kill) => ({ ...kill })),
        resurrections: this.feats.resurrections.map((rez) => ({ ...rez })),
      },
    };
  }

  // Forwarders to the code in src/raid/sim/. These are the sim's API for RaidScene, replay and
  // the server, plus a few internal steps that tests drive or spy on directly.

  // src/raid/sim/snapshot.ts
  snapshot(): BattleSimSnapshot { return snapshot(this); }
  restore(snapshot: BattleSimSnapshot): void { return restore(this, snapshot); }

  // src/raid/sim/abilities.ts
  /** Per activated move: how many zombies could perform it this instant (`ready`,
   *  the badge count) and whether the strip should be showing it at all
   *  (`present`). A present move with nothing ready is a button on cooldown. */
  activatedStatus(): { key: string; ready: number; present: boolean }[] { return activatedStatus(this); }
  /** Which move a tap on a STACKED button fires right now (see ACTIVATED_STACKS).
   *
   *  Highest tier first: the group's keys are already in that order, so the answer is
   *  the first one with a ready carrier anywhere in the army. That deliberately makes
   *  the upgrade the move a tap spends — Explode Ver.2 is the only one of the pair that
   *  can touch a boss, so a rule that could leave it unreachable would cost the player
   *  a capability rather than a preference. The explode pair is now the ONLY stack, and
   *  that is exactly the reason: where the two tiers are a genuine trade rather than an
   *  upgrade (Bash/Smash), the choice belongs to the player and they get a button each.
   *
   *  Nothing about `activate` changes: this only decides WHICH key the tap sends, and
   *  the key it sends is one `activate` will accept, so the recorded transcript still
   *  names a concrete move and the server's replay is unaffected.
   *
   *  Falls back to the highest tier merely PRESENT (a recharging button keeps a stable
   *  face rather than flickering to its stackmate), then to the group's top key. */
  nextInGroup(group: string[]): string { return nextInGroup(this, group); }
  /** Per activated BUTTON, the strip's version of `activatedStatus`: the move a tap
   *  fires now (`key`), how many zombies could perform ANY move in the group (`ready`,
   *  the badge count), and whether the group has a carrier on screen (`present`).
   *
   *  `ready` counts ZOMBIES, not key-hits — a Silver Small carries both Explode and
   *  Explode Ver.2 but is one tap's worth of exploder, and summing per-key readiness
   *  would have advertised it as two. */
  activatedGroupStatus(): { keys: string[]; key: string; ready: number; present: boolean }[] { return activatedGroupStatus(this); }
  /** Active deployed-holder count per team ability. Waiting, dead, grabbed, and
   *  carried zombies do not project team effects.
   *
   *  Resurrect is the one ability whose holders can run out while still standing there,
   *  so its count is REVIVES LEFT rather than holders present — a Garden zombie that has
   *  already spent its revive contributes an aura of nothing and should not read as if it
   *  still has one banked. At zero the icon drops off the strip entirely, which is the
   *  honest signal that the army's safety net is gone. */
  teamAbilityStatus(): { key: string; count: number }[] { return teamAbilityStatus(this); }
  /** Totals behind the two top-HUD team bars.
   *
   *  NUMERATOR AND DENOMINATOR MUST COME FROM THE SAME UNITS. The scene used to divide the
   *  live HP sum by a constant captured from the roster `buildPlayerUnits` handed over, and
   *  that roster's con — so its maxHp — already carries the FULL team aura (chivalry / grace
   *  / fortitude), while `refreshTeamAuras` only pays the aura to zombies that have actually
   *  DEPLOYED. Before the first zombie marched in, every carrier's maxHp therefore sat below
   *  the number the bar divided by, and an army holding aura carriers opened the fight with a
   *  partly dark bar while every zombie in it was at full health. Summing maxHp here tracks
   *  the aura in lockstep. Dead units keep their maxHp, so a loss stays visible as a loss.
   *
   *  Walls and summons are left out of the ENEMY total: they are transient obstacles the boss
   *  conjures mid-fight, and adding their HP to a numerator whose denominator never heard of
   *  them pinned the bar at full for as long as one stood. Both keep their own on-field bars.
   *  The head COUNT still includes them — that is a tally of what is on the field. */
  teamTotals(): {
    playerHp: number; playerMax: number; playerAlive: number;
    enemyHp: number; enemyMax: number; enemyAlive: number;
  } { return teamTotals(this); }
  refreshTeamAuras(): void { return refreshTeamAuras(this); }
  /** Trigger an activated move on ONE eligible zombie. Returns false if none is ready.
   *  Starts the wind-up; the payoff lands when it fills. */
  activate(key: string): boolean { return activate(this, key); }
  stepWindup(p: SimUnit, foe: SimUnit | null, dtMs: number) { return stepWindup(this, p, foe, dtMs); }
  /** Deployed holders that still have their one revive banked — the count the battle
   *  strip shows the player. A holder that is dead, waiting at the back, or carried off
   *  projects nothing, exactly like every other team ability. */
  resurrectsLeft(): number { return resurrectsLeft(this); }
  canResurrect(p: SimUnit): boolean { return canResurrect(this, p); }

  // src/raid/sim/targeting.ts
  targetEnemy(u: SimUnit): SimUnit | null { return targetEnemy(this, u); }
  deployedDex(): number { return deployedDex(this); }
  playerInRange(e: SimUnit): SimUnit | null { return playerInRange(this, e); }
  laserTarget(): SimUnit | null { return laserTarget(this); }
  private healersOnly(): boolean { return healersOnly(this); }
  stepLaser(u: SimUnit, dtMs: number) { return stepLaser(this, u, dtMs); }
  stepDefenderLaser(u: SimUnit, dtMs: number) { return stepDefenderLaser(this, u, dtMs); }
  cycleMs(u: SimUnit, foe: SimUnit | null): number { return cycleMs(this, u, foe); }
  speedBand(u: SimUnit): number { return speedBand(this, u); }

  // src/raid/sim/combat.ts
  stunEnemy(foe: SimUnit, ms: number, source: string, by: SimUnit | null = null) { return stunEnemy(this, foe, ms, source, by); }
  private tryAttack(u: SimUnit, foe: SimUnit, dtMs: number) { return tryAttack(this, u, foe, dtMs); }
  knockBackZombie(p: SimUnit): boolean { return knockBackZombie(this, p); }
  dealDamage(foe: SimUnit, dmg: number, fromPlayer: boolean, shared = false) { return dealDamage(this, foe, dmg, fromPlayer, shared); }
  dealEnemyDamage(foe: SimUnit, dmg: number, shared = false) { return dealEnemyDamage(this, foe, dmg, shared); }
  /** How far the Video Games front-area moves reach from the enemy (sim units): the front
   *  line and the band behind it. Read by the renderer so the gout is drawn exactly as long
   *  as the area it burns. */
  frontAreaReach(): number { return frontAreaReach(this); }

  // src/raid/sim/dualMechanics.ts
  // ---------------------------------------------------------------------------
  // THE SAUCER'S BUBBLE (raid 15) — see dualInvasion.ts
  // ---------------------------------------------------------------------------

  /** What the saucer is charging right now — one action, or two under the t10 dual cast —
   *  and which of the pair has been cancelled. Null when nothing is up. The one read the
   *  scene, the pilot and `bubbleAction` all go through. */
  bubbleCast(): { actions: BubbleAction[]; cancelled: number | null } | null { return bubbleCast(this); }
  /** The first action still coming, or null when nothing is up (or everything is cancelled). */
  bubbleAction(): BubbleAction | null { return bubbleAction(this); }
  /** How far the charge has filled, 0..1. Presentation only; 0 when nothing is charging. */
  bubbleProgress(): number { return bubbleProgress(this); }
  /** Cancels the player has left. */
  cancelsLeft(): number { return cancelsLeft(this); }
  /** Presentation: the giant bot stands at the back (raid 15, t5+). */
  bubbleGiantBot(): boolean { return bubbleGiantBot(this); }
  /** The t9 lockout is holding this activation: the one before it was cancelled. */
  cancelLocked(): boolean { return cancelLocked(this); }
  /** The charge the pirate captain is winding up, or null when nobody is (raid 13).
   *
   *  A PURE READ of state the sim already keeps on the unit, added because nothing public
   *  exposed it and so nothing outside the renderer could tell a wind-up was happening.
   *  That was not merely inconvenient: the harness pilot decides from public observers
   *  only, so a fight whose whole question is "which slams do you stop" was being measured
   *  by a player who could not see a slam coming — 63 slams against 3 broken charges, and
   *  every one of those three an accident of something being off cooldown at the time.
   *
   *  `poise` and `threshold` are both reported rather than a fraction, because the caller
   *  has to decide WHICH answer to spend and the answers are priced in absolute poise
   *  (dualInvasion.POISE_CONTRIBUTION: Smash is half a bar and comes back, the fuse is a
   *  whole one and costs a zombie). A fraction would throw away the arithmetic that makes
   *  that a decision.
   *
   *  Null while he is resting between charges, so a caller polling this sees exactly the
   *  window in which an interrupt does anything. */
  chargeStatus(): {
    id: string;
    windupMsLeft: number;
    windupTotalMs: number;
    poise: number;
    threshold: number;
  } | null { return chargeStatus(this); }
  /** Whether this fight has a charging enemy AT ALL, wound up or resting.
   *
   *  Separate from `chargeStatus` because a pilot banking its interrupts needs to know
   *  the fight is one worth banking for BEFORE the first wind-up — holding Smash back on
   *  a raid that never charges is pure loss. */
  hasCharge(): boolean { return hasCharge(this); }
  /** Whether the charging enemy has actually WALKED ON (raid 13's captain arrives at the
   *  midpoint). A player holding their stuns for him has no reason to hold them before. */
  chargerOnField(): boolean { return chargerOnField(this); }
  /** Stop a cast that is charging. `slot` picks which of a dual cast (0 or 1); a single
   *  cast only has slot 0. Returns false — a REFUSAL the transcript records — when nothing
   *  is charging, the budget is spent, the lockout holds this activation, or that slot is
   *  not there to cancel.
   *
   *  A cancel stops the ACTION, not the clock: the saucer waits its ordinary gap and goes
   *  on to the next thing in the cycle. Under the dual cast one cancel stops one of the
   *  pair and the other still lands when the charge fills. */
  cancelCast(slot = 0): boolean { return cancelCast(this, slot); }
  /** The two bubbles on the table right now, or null when the rulings are not running.
   *  Presentation and input both read this, so there is one answer to "what is being
   *  asked" rather than one per caller. */
  signOffer(): SignOffer | null { return signOffer(this); }
  /** Which offer is on the table, or null when the rulings are not running. The number a
   *  `signPick` input has to carry, so the pick can only answer the question it was shown. */
  signOfferIndex(): number | null { return signOfferIndex(this); }
  /** Which bubble the player has committed to for the offer on the table, or null while
   *  they have not chosen. A pick is final — see `pickSign`. */
  signPick(): number | null { return signPick(this); }
  /** Whether this fight has rulings at all (raid 12), whatever the lawyer is doing. */
  hasSign(): boolean { return hasSign(this); }
  /** Ignoring this offer applies both bubbles (contempt, t7+). Presentation reads it. */
  signContempt(): boolean { return signContempt(this); }
  /** The same countdown as a fraction (1 just posted → 0 about to resolve), so the HUD
   *  draws the clock the sim is actually keeping rather than one of its own. */
  signChooseFrac(): number { return signChooseFrac(this); }
  /** Commit the player's choice. Returns false — a REFUSAL the transcript records — when
   *  there is nothing to choose, when the offer named is not the one on the table, or when
   *  this offer has already been answered.
   *
   *  NO TAKE-BACKS, on purpose. A changeable pick would be a dial the player spins to the
   *  last possible tick rather than a decision, and it would let one offer write an
   *  unbounded number of transcript entries. */
  pickSign(offer: number, option: number): boolean { return pickSign(this, offer, option); }
  /** The rulings in force right now, deduplicated — a ruling in force twice (precedent, or
   *  contempt handing over both bubbles) REFRESHES rather than stacking. [] when nothing is.
   *
   *  What is in force during slot s is what RESOLVED at the end of slot s-1 (and s-2 under
   *  precedent), so slot 0 has nothing in force: the fight opens with the first two bubbles
   *  up and a free dwell to read them in. See the TIMING note in dualInvasion.ts. */
  activeRulings(): readonly Ruling[] { return activeRulings(this); }
  /** The classes benched right now, or [] when nothing is. */
  signedGroups(): readonly string[] { return signedGroups(this); }

  // src/raid/sim/deploy.ts
  stepMedusa(dtMs: number) { return stepMedusa(this, dtMs); }
  /** Tapping a winding-up slam that allows it weakens it (Endless's Dr. Groundhog). */
  tapCharge(unitId: string): boolean { return tapCharge(this, unitId); }
  releaseCharger(p: SimUnit) { return releaseCharger(this, p); }
  onField(p: SimUnit): boolean { return onField(this, p); }
  releaseLoaned() { return releaseLoaned(this); }
  /** Player tapped the focus bubble over the charging zombie: a butterfly
   *  (distraction) pop resumes the fill; a brain (full) pop sends it forward.
   *  Returns true if a bubble was actually popped (drives tap feedback). */
  popBubble(id: string): boolean { return popBubble(this, id); }
  /** The charging zombie showing a focus bubble right now (or null). Only one
   *  zombie charges at a time, so at most one bubble is ever live. */
  chargingBubble(): { id: string; kind: "butterfly" | "brain" } | null { return chargingBubble(this); }
  promote(dtMs: number) { return promote(this, dtMs); }

  // src/raid/sim/bigTop.ts
  whipTarget(e: SimUnit): SimUnit | null { return whipTarget(this, e); }
  /** Player tapped the raid-14 trapeze: drop the catch where the swing is RIGHT NOW. The
   *  position is sim state on both sides, so the transcript carries only which artist.
   *  Returns false — a refusal the transcript records — when there is nothing to drop. */
  tapTrapeze(id: string): boolean { return tapTrapeze(this, id); }
  /** The raid-14 trapeze carrying a zombie right now, or null. */
  activeTrapeze(): SimGrabber | null { return activeTrapeze(this); }
  /** Where the middle of the lane is being held right now (the ringmaster on the ground, or
   *  the bozo stack), for a player deciding where to drop — null when nothing is. */
  bigTopMiddle(): SimUnit | null { return bigTopMiddle(this); }
  /** How many zombies are standing in the bozo stack, and the cap. */
  bozoStatus(): { count: number; cap: number } | null { return bozoStatus(this); }

  // src/raid/sim/formation.ts
  armyOrder(): SimUnit[] { return armyOrder(this); }
  private assignFormation() { return assignFormation(this); }

  // src/raid/sim/boss.ts
  /** Throw wind-up for the renderer's perched-boss throw animation: 0..1 filling over
   *  the last `windowMs` before the next throw releases (the arm cocks and swings), or
   *  null when the boss isn't perched-and-throwing / has no target. The projectile
   *  launches as this reaches 1, so the renderer can time the arm to the release. */
  bossThrowSwing(windowMs = THROW_WINDUP_MS, visualLeadMs = 0): number | null { return bossThrowSwing(this, windowMs, visualLeadMs); }
  /** Progress of the wall-summoning pose. This replaces the normal throw swing
   *  throughout the wall action's authored cast time. */
  bossWallSummonProgress(): number | null { return bossWallSummonProgress(this); }
  bossActive(): boolean { return bossActive(this); }
  stepBossActions(dtMs: number) { return stepBossActions(this, dtMs); }
  stepBossMagic(dtMs: number) { return stepBossMagic(this, dtMs); }
  runSpecial(sp: BossSpecial) { return runSpecial(this, sp); }
  /** Presentation cues produced by resolved boss specials; draining them does not alter
   *  simulation state or replay outcomes. */
  drainBossSpecialEffects(): { name: string; x: number; y: number }[] { return drainBossSpecialEffects(this); }
  deployed(): SimUnit[] { return deployed(this); }

  // src/raid/sim/hazards.ts
  /** Player tapped a crab: one tap of damage (rate-limited). Ground truth is 100 damage a
   *  tap against 1000 HP — ten taps; the shipped HP is tuned down per input device (seven
   *  taps on touch, four with a mouse — see RaidManager.crabOf and raid/hazardTaps.ts),
   *  and the rate limit likewise. Killing it releases any zombie it holds back onto the lane
   *  (source state 9 → 10, invincibility off) and frees its spawn slot. */
  tapCrab(id: string): boolean { return tapCrab(this, id); }
  /** Crabs the renderer can draw / the player can tap. */
  activeCrabs(): SimCrab[] { return activeCrabs(this); }
  stepMegaBot(dtMs: number) { return stepMegaBot(this, dtMs); }
  /** Player tapped the Mega-Robot's eyes: one tap of damage. Emptying the hitbox cancels
   *  the pending shot (state 4). Only the lit eyes are tappable — the source releases the
   *  hitbox the instant it fires.
   *
   *  NOT rate-limited. The source's eye box takes every `ccTouchEnded:` (no `tapDelay` —
   *  that belongs to the trapeze and crab), and borrowing their 250 ms gate made the robot
   *  near-unbeatable on a phone: a finger tapping a little faster than 4/s has every
   *  other tap land inside the gate, so 12 taps took ~5 s of an 8 s fuse whose eyes only
   *  light up ~3 s in — and could not fit the 4 s enraged fuse at all. Player report
   *  2026-09-28: "tapping quite a bit" and the blast still fires. */
  tapMegaBotEyes(): boolean { return tapMegaBotEyes(this); }
  /** The robot while its eyes can be tapped, else null. For HUDs and pilots. */
  megaBotCharging(): SimMegaBot | null { return megaBotCharging(this); }
  /** Player tapped a Trapeze Artist: deal one tap of damage (rate-limited by tapDelay).
   *  Killing it frees (drops) the zombie it carried back onto the lane. Returns true if a
   *  tap registered (drives tap feedback). */
  tapGrabber(id: string): boolean { return tapGrabber(this, id); }
  /** The live Trapeze Artist currently carrying a zombie (renderer taps it), or null. */
  activeGrabber(): SimGrabber | null { return activeGrabber(this); }
  /** Player tapped a converted PIXEL ZOMBIE: beat one tap's worth out of it. Sized off its
   *  own max HP so PIXEL_ZOMBIE_TAPS taps break it open whatever the elite profile did to
   *  its body. Breaking it hands the zombie inside back to the lane — the same release the
   *  crab and the trapeze already do for a passenger, and the reason the taps are worth
   *  spending on a body the army cannot chew through.
   *
   *  Returns true if a pixel zombie took the tap (drives the tap feedback + the
   *  transcript). */
  tapTurned(id: string): boolean { return tapTurned(this, id); }
  /** Player tapped a burning zombie: smother the fire. One tap does it — the burn is on a
   *  clock, not a health bar, and making the player land several taps on a panicking rig
   *  that is pacing across the lane would mean the fire usually wins by default.
   *
   *  Returns true if a fire was actually put out, so a tap on a zombie that is not burning
   *  (or whose fire has already run out) is refused rather than transcribed. */
  tapFire(id: string): boolean { return tapFire(this, id); }
  /** Every zombie currently on fire — the renderer draws a flame on each and makes it a
   *  tap target. */
  burningPlayers(): SimUnit[] { return burningPlayers(this); }
  /** Live converted pixel zombies (the renderer taps these). */
  turnedEnemies(): SimUnit[] { return turnedEnemies(this); }
  /** Player tapped a boss-summoned wall: chip it (ground truth ZFFightWall ccTouchEnded →
   *  damage: ≈ maxHp/20). Returns true if a wall took the tap. */
  tapWall(id: string): boolean { return tapWall(this, id); }
  private stepProjectiles(dtMs: number) { return stepProjectiles(this, dtMs); }
}
