// The sim's data shapes (SimUnit, hazards, projectiles, the snapshot) and toSim(), which
// turns a CombatUnit into a SimUnit. Split out of BattleSim.ts.

import type {
  BossActionChoice, BossMagicConfig, BossSpecial, CombatUnit, RaidFeats,
} from "../types";
import { deriveHitDamage, POWER_PER_STR } from "../combatStats";
import type { ChargeConfig } from "../dualInvasion";
import {
  CENTER_Y, EMERGE_SPEED, ENEMY_SPAWN_X, STAMPEDE_HITS, advanceSpeed, clusterHome, hash, laserInterval,
} from "./constants";

export type UnitState =
  | "waiting" // zombie milling in the back group
  | "charging" // zombie stepping out + focusing
  | "advance" // released, moving to the front line
  | "fight" // trading blows
  | "carried" // Small zombie riding a Large zombie via Mini Buddy
  | "grabbed" // seized by the Trapeze Artist — inactive, being carried off (rescue by tapping)
  | "queued" // enemy off-screen, not yet emerged
  | "descending" // boss coming down off the structure + exiting out the back
  | "emerging" // enemy walking to its holding spot (or boss re-entering)
  | "falling" // Epic Boss dropping vertically from above the stage
  | "landing" // Epic Boss playing its authored landing/enter beat
  | "structure" // boss perched on its structure, throwing
  | "hold" // enemy standing, no target in range
  | "dead";

/** A combatant with spatial + charge state, consumed by the renderer each frame. */
export interface SimUnit {
  id: string;
  sourceKey: string;
  mutation: number;
  team: "player" | "enemy";
  name: string;
  group?: string;
  className?: string;
  /** Presentation-only body tint (see CombatUnit.color). Never read by the sim. */
  color?: [number, number, number];
  isBoss: boolean;
  isGarden: boolean;
  isHeadless: boolean;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  damageReduction: number;
  teamAuraStats: CombatUnit["teamAuraStats"] | null;
  attackMultiplier: number;
  walkingSpeedMult: number;
  alive: boolean;
  oneShotProtectionUsed: boolean; // remains consumed through healing and replay checkpoints
  state: UnitState;
  charge: number; // 0..1 focus fill (zombies only)
  focus: number; // 0..100 focus stat: distraction resistance (ground truth Help.json)
  // ---- focus-bubble minigame (zombies, while charging) ----
  distracted: boolean; // butterfly bubble showing — fill paused until popped
  awaitRelease: boolean; // brain bubble showing — full, gated until popped
  distractStep: number; // how many CHARGE_STEPS have fired (0..4)
  distractSeed: number; // per-unit seed for the deterministic distraction roll
  bubbleMs: number; // ms until the current bubble auto-resolves
  struckThisTick: boolean;
  /** Set by the zombie walk step each tick: this unit is on the field and still
   *  closing on its slot. Read by a PvP DEFENDER's laser, which fires at whoever is
   *  walking in (see stepDefenderLaser). Transient — recomputed every tick. */
  walkingThisTick: boolean;
  vx: number; // measured velocity over the last step (sim px/s) — drives throw lead
  vy: number;
  prevX: number; // position at the start of the current step (velocity bookkeeping)
  prevY: number;
  damage: number;
  /** Primary authored attack name, used only to select its presentation SFX. */
  attackName: string;
  cooldownMs: number;
  timerMs: number;
  moveSpeed: number;
  power: number; // finalPower, retained for lasers and Garden heals
  homeX: number; // waiting-group spot (zombies)
  homeY: number;
  mill: number; // per-unit wander phase
  formOrder: number; // release order (formation priority tiebreak)
  /** Headless units push to the front. Sending one to the back temporarily clears
   * this flag so the row behind can fill the vacancy while it recovers. */
  frontPriority: boolean;
  /** Has this zombie REACHED the line since it last set out for it? Only a zombie that
   *  has holds a place in the formation; one still walking in — from the charge slot,
   *  back from a knockback, or revived at the rear — is ranked behind everyone standing
   *  and takes its real place (a Headless pushes to the front) only on arrival. So the
   *  row never opens a hole for someone who is not there yet. See armyOrder. */
  inLine: boolean;
  lineupIndex: number; // front-to-back rank among committed zombies (0 = front) → damage band
  slotX: number; // assigned formation position
  slotY: number;
  // ---- abilities ----
  abilities: string[]; // this unit's unlocked ability keys (players only)
  windupKey: string | null; // the activated move currently charging (null = none)
  windupMs: number; // ms left in the current wind-up
  windupTotal: number; // full wind-up duration (for the charge bar)
  abilityCdMs: number; // cooldown before this unit can be activated again
  blockMs: number; // remaining duration of this zombie's team Block activation
  buddyId: string | null; // Small zombie currently carried by this Large zombie
  buddyCarrierId: string | null; // Large zombie carrying this Small zombie
  buddyMountMs: number; // jump-to-carrier animation time remaining
  healTimerMs: number; // support heal cadence (any body — see healSuppressed)
  healAoeTimerMs: number; // independent 20-second Heal All timer
  /** Running total of post-mitigation damage AIMED at this unit (renderer trigger).
   *  Presentation only — nothing in the simulation reads it. It is the damage the
   *  attack DEALT, after armor / damage reduction / attack multipliers, and BEFORE
   *  the two clamps that decide how much health actually came off: the remaining-HP
   *  floor (overkill) and the one-shot protection latch. That is what the floating
   *  damage numbers report, so a 5000 slam on a 300-HP zombie reads 5000 rather than
   *  300, and a latched hit reads its real size rather than "maxHp - 1". A fully
   *  mitigated hit (a Block proc) adds nothing and so shows no number at all. */
  damageFxTaken: number;
  healFxSeq: number; // increments when this unit receives a heal (renderer trigger)
  healCastSeq: number; // increments when this zombie performs a heal
  laserTimerMs: number; // automatic walking-laser cadence
  laserFxSeq: number; // increments when a walking laser fires (renderer trigger)
  laserTargetId: string | null; // target of the most recent walking laser
  explodeFxSeq: number; // increments on the tick this unit blows itself up, or a sleigh blows up on it (renderer trigger)
  abilityRollSeq: number; // replay-safe proc sequence (Block/Stun/Double Strike)
  usedAbilities: string[]; // one-use activated abilities already consumed
  resurrectUsed: boolean; // automatic Resurrect latch: every banked revive is spent
  resurrectsUsed: number; // revives cast this fight (Resurrect II banks two)
  reviveFxSeq: number; // increments when a Resurrect stands this unit back up (renderer trigger)
  unwrapUsed: boolean; // Unwrapped spent: the next killing blow is final
  unwrapFxSeq: number; // increments when this unit gets back up from Unwrapped (renderer trigger)
  lastLaughFxSeq: number; // increments when this unit's Last Laugh goes off (renderer trigger)
  shield: number; // Shield Bar: damage it soaks before Life (never above maxHp; healers ignore it)
  phaseUsed: boolean; // Phase spent: the next killing blow is final
  phaseMs: number; // Phase: ms left of the untouchable window
  phaseFxSeq: number; // increments when Phase saves this unit (renderer trigger)
  teleportPending: boolean; // Teleport: jump to its line slot on its next walking tick
  teleportFxSeq: number; // increments when this unit teleports (renderer trigger)
  stampedeHits: number; // Stampede swings left to land at STAMPEDE_MULT
  sleighLeadId: string | null; // Slay Ride: the Zanta this queued reindeer is harnessed to
  sleighSlot: number; // Slay Ride: 1..4 = place in the team ahead of him; on Zanta, 0
  sleighing: boolean; // Slay Ride: riding in right now (the sleigh is drawn, and it is fast)
  sleighStun: boolean; // Slay Ride: this ride's crash stun has not landed yet (whoever hits first spends it)
  sleighTeam: number; // Slay Ride: reindeer pulling this ride (sets its pace and the crash stun)
  stunMs: number; // ms of stun left — can't act while > 0 (enemies AND zombies)
  /** Live knockback slide (`ActorFightData knockBackPoint` / `knockBackSpeed`). While
   *  `knockBackMs > 0` the zombie is being shoved and is NOT in melee — it can't attack,
   *  can't be targeted as an engaged unit, and doesn't walk. 0 = no slide. */
  knockBackToX: number;
  knockBackSpeed: number; // sim px/s of the slide (0 = not sliding)
  /** Galactic Groundhog blast flight; these timers pause units until they land. */
  blastAirMs: number;
  blastAirTotalMs: number;
  blastAirHeight: number;
  blastSpin: number;
  // ---- enemy attack effects inflicted on a struck zombie ----
  knockBack: boolean; // this enemy's attack shoves the zombie back down the lane
  /** Share of this enemy's swings that actually carry the shove — one attack is rolled
   *  per swing, so an effect on a 10 %-frequency entry lands one hit in ten. See
   *  CombatEngine.attackEffects. */
  knockBackChance: number;
  stunInflictMs: number; // stun this enemy applies to a zombie on hit (ms)
  stunChance: number; // …and the same share for the stun.
  deathExplosion: { chance: number; damagePercent: number } | null;
  knockBackHeadlessOnly: boolean;
  /** Endless curses, each its own roll after the attack's effects (CombatUnit.curseStun). */
  curseStunChance: number;
  curseStunMs: number;
  curseShoveChance: number;
  attackDamageTiming: number; // 0..1 fraction of the swing when it connects (enemy anim)
  isWall: boolean; // boss-summoned blocker (carrotWall / junkWall) — tappable, no attacks
  /** Abducted human beamed in by the alien boss's `summonBoss`. It fights like any other
   *  enemy but is OFF-BUDGET: the source only decrements `enemyPopulation` for a dying
   *  actor that is NOT `fightMan.bossWall` (`civilianUpdate` 0x687c0), so a summon neither
   *  counts toward the wave nor holds the boss on its perch. Without that exclusion an
   *  uncapped summon would deadlock the descent. */
  isSummon: boolean;
  /** Enemy moved to the garden line by Endless Ninja smoke-bomb teleports. */
  isFlanker: boolean;
  /** Ms left on a ninja's smoke-bomb wind-up (0: none). RaidScene draws the gathering smoke. */
  smokeWindupMs: number;
  /** Ms this ninja has spent in the backline since its smoke bomb landed (drives the ramp). */
  flankMs: number;
  /** A stationary mid-lane ROADBLOCK: something that bars a zombie which has not already
   *  walked past it (see wallInWay). True for a boss wall and for an abductee, false for
   *  everything else — including the converted pixel zombie, which is off-budget like an
   *  abductee but pointedly not a blocker (see isTurned).
   *
   *  This is the half of `isSummon` that is about GEOMETRY, split out from the half that is
   *  about the wave BUDGET. They used to be the same flag with `!isTurned` patched on at
   *  every call site, which worked only because no shipped raid ever fielded two blockers
   *  at once. A dual invasion does (a wall with an abductee behind it), and two blockers
   *  need to be told apart rather than filtered by what they happen not to be. */
  isBlocker: boolean;
  /** A pixel zombie Zedzox's `turnZombie` made out of one of YOUR zombies (raid 9). It
   *  rides the `isSummon` machinery — off the wave budget — but is NOT a blocker
   *  (`isBlocker` stays false), and additionally does NOT gate the win (see anyAlive): its
   *  authored body is a million hit points, so a fight that had to kill it could never end. */
  isTurned: boolean;
  /** Id of the player zombie this pixel zombie was made from. Tapping it apart hands that
   *  zombie back (see tapTurned), which is the whole reason the taps are worth spending. */
  turnedFromId: string | null;
  /** Ms of `pixelFire` left to burn. While > 0 the zombie panics: no attacks, no advance,
   *  pacing on the spot, losing BURN_MAX_HP_FRACTION_PER_SEC of max HP a second, until it
   *  runs out or the player taps the fire out. */
  burnMs: number;
  /** Which way the panic pace is currently heading (+1 / −1) and how far it has strayed
   *  from where the fire caught it. Kept on the unit so the pacing survives a checkpoint
   *  rather than restarting from the snapshot's position. */
  burnDir: 1 | -1;
  burnAnchorX: number;
  // ---- PvP formation defense (friend invasions). All null outside it, which is
  // what keeps every raid transcript byte-identical. See src/raid/pvp.ts.
  /** Authored hold position: this unit walks here and stands, instead of holding at
   *  the shared doorway. */
  stationX: number | null;
  stationY: number | null;
  /** Fight-clock ms at which this unit walks on, ignoring the wave's drip budget. */
  deployAtMs: number | null;
  /** Walks on once this fraction of the wave is down (see CombatUnit.deployAtWaveFrac). */
  deployAtWaveFrac: number | null;
  /** One of the wave's own bodies — what `deployAtWaveFrac` counts against. Set once, at
   *  construction, on every ordinary enemy that walks on through the drip. */
  waveBody: boolean;
  /** Held in reserve until the perched boss descends (PvP formation mini). */
  deployWithBoss: boolean;
  /** The job this defender holds in the farm's defense. */
  defenseRole: string | null;
  /** Whether this unit's authored station is allowed to pull the army's line forward
   *  (see refreshFrontLine). True for a PvP defender, whose station IS the line it holds.
   *  False for something dropped into the middle of the lane as a hazard — a stack, a
   *  copy, a ringmaster who came down off his car — where an army that marched up to meet
   *  it would abolish the distance the hazard exists to create. Defaults true, so nothing
   *  that does not ask for it changes. */
  anchorsLine: boolean;
  /** A CIRCUS STACK's own hit points — one level's worth (raid 14). 0 on everything else,
   *  which is what marks a unit as not being a stack at all.
   *
   *  A stack is ONE unit carrying `stackMax` of these pools, and the height it fights at is
   *  how many are still standing (see stackHeight). That is the whole model: a hit worth a
   *  pool topples a level, and the tower gets weaker as it comes apart, with no second
   *  state machine to keep in step with the first. */
  stackBaseHp: number;
  /** How tall it has CLIMBED — the ceiling its hit points are measured against, not the
   *  height it is fighting at. Grows on `stackTimerMs` while it is left alone. */
  stackMax: number;
  /** Ms until it climbs another level, the cadence it climbs at, and how tall it is
   *  allowed to get. */
  stackTimerMs: number;
  stackGrowMs: number;
  stackCeiling: number;
  /** The fighting height as of the last tick, and a counter bumped every time that height
   *  DROPS — so the renderer can play a topple instead of inferring one by watching a
   *  number change, and so the drop survives a checkpoint. */
  stackSeen: number;
  stackToppleSeq: number;
  /** Already re-statted by the bubble's queue swap (raid 15), so a later cast picks a
   *  different body instead of stacking multipliers on the same one. */
  swapped: boolean;
  /** The bozo stack (raid 14, t5+): the one enemy unit the converted zombies stand in. */
  isBozoStack: boolean;
  /** A pixel fire that WALKS the zombie back instead of pacing it on the spot (raid 14, t7+). */
  burnWalk: boolean;
  /** A robot the saucer's bubble beamed down (raid 15) — counted against its cap. */
  isBubbleRobot: boolean;
  /** Ids of the blockers this unit was ALREADY PAST when they appeared, and therefore does
   *  not turn round to fight (see wallInWay).
   *
   *  One id per blocker rather than a single boolean. The boolean was correct while only
   *  one blocker could ever stand at a time: with a wall and an abductee both on the lane,
   *  "I passed something" would excuse a zombie from the OTHER one as well, and it would
   *  walk through a roadblock that landed in front of it. Cleared outright when a unit is
   *  carried backwards — a revive (see reviveUnit) and any teleport — because a unit
   *  re-entering the lane behind everything has passed nothing. */
  passedBlockers: string[];
  /** Carried off the field by a Beach crab: still ALIVE (it comes home after the raid —
   *  source state 38 is not the death path) but out of this fight, so it counts as a
   *  survivor while no longer keeping the battle alive. */
  taken: boolean;
  // ---- the pirate captain's charge (raid 13; see dualInvasion.ts) ----
  /** The charge this unit carries, or null for everyone else (which is everyone else). */
  chargeCfg: ChargeConfig | null;
  /** Share of an incoming stun shrugged off (CombatUnit.stunResist). */
  stunResist: number;
  /** What's left of a slam after tapping on it (ChargeConfig.tapReduce). 1 = untouched. */
  chargeTapScale: number;
  /** Turned to stone by Medusa: greyed out for this long. Purely what the renderer reads. */
  stoneMs: number;
  /** A Medusa that has deployed and not yet looked at anything. */
  gazeReady: boolean;
  /** Wind-up remaining on the charge, ms. 0 = not charging. */
  chargeMs: number;
  /** Poise put into the bar by stuns since this wind-up began, 0..POISE_THRESHOLD. */
  poise: number;
  /** Cooldown before the next wind-up may begin (after a slam or a break), ms. */
  chargeRestMs: number;
  /** Presentation: how far through the wind-up, 0..1, for the swell and the reddening.
   *  Read by RaidScene; nothing in the sim depends on it. */
  chargeFrac: number;
  /** Bumped every time a charge is BROKEN, so the scene can play the stagger once. */
  chargeBreakSeq: number;
  /** Bumped every time a slam lands, so the scene can play the impact once. */
  chargeSlamSeq: number;
  /** Ms left on a stagger — a broken charge leaves the captain open (raid 13). */
  staggerMs: number;
  /** Ms of the post-move lockout a channelled charge leaves (ChargeConfig.lockoutMs): no
   *  ordinary swings until it runs out (the Video Games dragon's 2 s cool-down). */
  chargeLockMs: number;
  /** A plain damage-over-time left by a Video Games gout (ruleset 92): Ms left and damage per
   *  Ms. Unlike pixelFire's burnMs it brings no panic and cannot be tapped out. */
  dotMs: number;
  dotPerMs: number;
  /** Zedzox's magic (CombatUnit.magic, ruleset 92). Null on every other unit. */
  magicCfg: BossMagicConfig | null;
  /** Ms until the next charge starts; Ms left on a charge; the spell being charged or
   *  sweeping (0 none, 1 beam, 2 fireball); casts so far (the beam/fireball pick); Ms left
   *  on a beam's sweep; ids the current sweep has already hit; bumped per spell landing. */
  magicCdMs: number;
  magicCastMs: number;
  magicKind: 0 | 1 | 2;
  magicCount: number;
  magicSweepMs: number;
  magicHit: string[];
  magicSeq: number;
  /** Enemy that ignores its dex clock and mirrors its opponent's (both pirates). */
  mirrorsOpponentSpeed: boolean;
  /** Endless: multiplies the mirrored interval (CombatUnit.mirrorPace). 1 everywhere else. */
  mirrorPace: number;
  /** Endless: the loaned Special, released with the army's third deploy (CombatUnit.loaned). */
  loaned: boolean;
  /** Endless: heal multiplier (CombatUnit.healMult). 1 everywhere else. */
  healMult: number;
  /** A zombie's SPECIES BASE cycle in ms (2 s ÷ catalog dex, nothing else applied).
   *  Arrrnold's slam is priced on this rather than on `cooldownMs`; see combatStats. */
  speciesCycleMs: number;
}

/** A Trapeze Artist grab hazard, consumed by the renderer. Sweeps in, seizes a zombie,
 *  then carries it off unless the player taps it to death. */
/** A Beach crab hazard, consumed by the renderer. Wanders, grabs a zombie, holds, then
 *  hauls it off the left edge unless the player taps it to death. */
export interface SimCrab {
  id: string;
  x: number;
  y: number;
  state: "wander" | "hold" | "carry" | "gone";
  dir: -1 | 1; // current wander heading (−1 = toward the zombies / left)
  wanderMs: number; // time left on the current heading
  hp: number;
  maxHp: number;
  tapDamage: number;
  grabbedId: string | null;
  holdMs: number; // pre-carry pause left (source: 2.0 s)
  tapCdMs: number;
  sprite: string;
  struckThisTick: boolean;
}

/** The Mega-Robot, consumed by the renderer. The sim owns only what decides the fight
 *  (the schedule, the fuse, the eye HP, the target and the blast); where it wanders on
 *  the backdrop is presentation and lives in RaidScene. */
export interface SimMegaBot {
  /** hidden → rising → (charge → fire → recover | charge → disabled | dark)… → gone.
   *  `dark` is source state 6: nobody on the field to shoot, so it waits unlit. */
  phase: "hidden" | "rising" | "charge" | "fire" | "recover" | "disabled" | "dark" | "gone";
  /** Time left in the current timed phase (charge / fire / recover / disabled), ms. */
  phaseMs: number;
  /** Full length of the current fuse — 8 s, or 4 s enraged — for the glow's progress. */
  chargeMs: number;
  /** Presentation: 0 stands still, 1 wanders (≤ 90 s left), 2 wanders fast (enraged). */
  restless: 0 | 1 | 2;
  eyeHp: number;
  eyeMaxHp: number;
  tapDamage: number;
  tapCdMs: number;
  /** Bumped by every eye tap that lands (the head flashes red once per bump). */
  eyeHits: number;
  /** Blast point (sim units) — snapshotted from the target at launch; the shot doesn't home. */
  targetX: number;
  targetY: number;
  /** Bumped at launch / at detonation, so the renderer plays each exactly once. */
  shotSeq: number;
  blastSeq: number;
  /** Counts shots for the deterministic target pick. */
  shots: number;
}

export interface SimGrabber {
  id: string;
  x: number;
  y: number;
  state: "swoop" | "carry" | "gone";
  hp: number;
  maxHp: number;
  tapDamage: number;
  grabbedId: string | null; // the zombie being carried (null while still swooping)
  pauseMs: number; // hold time left before it starts rising (post-grab)
  tapCdMs: number; // min gap enforcement between registered taps
  sprite: string;
  rot: number; // visual rotation (renderer)
  swingStartDeg: number; // 0 = enters from right, 180 = enters from left
  contactDeg: number; // target-aware angle where the artist reaches the zombie
  swingTotalMs: number;
  targetId: string | null; // intended contact target while swooping
  struckThisTick: boolean; // a tap landed this step (renderer feedback)
  /** The raid-14 trapeze (a SIMULATED, transcribed rule): a tap DROPS the zombie where the
   *  swing is rather than whittling the artist down. Absent on the raid-8 rescue. */
  drop?: boolean;
  /** Ms the catch has been swinging (drives the swing position), and how long it may. */
  swingMs?: number;
  holdMs?: number;
}

/** A boss projectile in flight, consumed by the renderer. Ballistic throws use the
 *  default gravity; straight-line bolts (the alien laser) set `gravity: 0`. */
export interface SimProjectile {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  rotSpeed: number;
  damage: number;
  sprite: string;
  spriteSize: number;
  done: boolean;
  gravity: number;
}

/** Compact, JSON-safe verifier state used by the server's 15-second replay checkpoints. */
export interface BattleSimSnapshot {
  units: SimUnit[];
  projectiles: SimProjectile[];
  bossId: string | null;
  /** Ms until the pre-rolled `nextAction` resolves (throws and specials share it). */
  actionCd: number;
  nextAction: BossActionChoice | null;
  actionCount: number;
  throwCount: number;
  releaseSeq: number;
  projSeq: number;
  elapsed: number;
  emergeCooldown: number;
  attacksLanded: number;
  playerDamage: number;
  /** Absent on a snapshot taken before technique attribution existed; restored as
   *  empty, which under-reports that fight rather than corrupting it. */
  feats?: RaidFeats;
  /** Ids of every player zombie that has fallen and not been brought back, oldest
   *  first — the source game's `ZFFightMan.defeatedZombies`. Resurrect draws from
   *  it, so it MUST survive a checkpoint or a restored fight would forget its dead.
   *  Optional only so a snapshot that predates the backlog still restores — `restore`
   *  rebuilds it from the units in that case rather than losing every corpse. */
  fallen?: string[];
  /** The PvP defenders' corpse backlog (fallenDefenders); absent before ruleset 82. */
  fallenDefenders?: string[];
  roundLeft: number;
  enraged: boolean;
  specialCast: number;
  pendingSpecial: BossSpecial | null;
  bossFreezeMs: number;
  bossFreezeLockMs: number;
  /** `bossSummonList` as source keys, in queue order. Replaces the old `summonsLeft`
   *  counter (there is no cap — see the SUMMON notes above). */
  summonQueue?: string[];
  /** The alien reinforcement clock (`spawnTimer`), ms until the next drip. */
  dripLeft?: number;
  /** How many of the wave are allowed on the field right now — grows one per drip. */
  activeTarget?: number;
  spawnSeq: number;
  activatedKeys: string[];
  /** The Lawyer boss's objection (raid 12): which bubble was taken for each RESOLVED
   *  slot, and the player's uncommitted pick for the slot in progress. Absent on every
   *  other raid's snapshot and on any taken before the mechanic existed — `restore`
   *  treats both as "nothing decided yet", which is what a fresh sim holds. */
  signResolved?: number[];
  signPending?: number | null;
  /** The big top (raid 14): its clocks, and who is standing in the bozo stack. */
  trapezeTimerMs?: number;
  convertTimerMs?: number;
  fireTimerMs?: number;
  hammerTimerMs?: number;
  bozoIds?: string[];
  /** The duel (raid 13): the swap clock, who is down, and the ninja's retreat. */
  swapTimerMs?: number;
  ninjaDown?: boolean;
  duelGroundX?: number;
  ninjaRetreated?: boolean;
  smokeSeq?: number;
  /** The saucer's bubble (raid 15): where it is in the cycle, what is charging, how long
   *  it stays quiet, and what the player has left to spend. Absent on every other raid and
   *  on any snapshot taken before the mechanic existed — `restore` reads those as a fight
   *  that has not started thinking yet, which is what a fresh sim holds. */
  bubbleIndex?: number;
  bubbleCastMs?: number;
  bubbleGapMs?: number;
  cancels?: number;
  /** Activations resolved so far, which of the current dual cast was cancelled, and the
   *  activation the last cancel was spent on (the t9 lockout reads it). */
  bubbleActivation?: number;
  bubbleCancelledSlot?: number | null;
  lastCancelActivation?: number;
  grabbers: SimGrabber[];
  grabberTimer: number;
  grabSeq: number;
  // Beach crab hazard (raid 7). Optional: older snapshots have none.
  crabs?: SimCrab[];
  crabTimer?: number;
  crabSeq?: number;
  // Mega-Robot (raid 5).
  megaBot?: SimMegaBot | null;
  /** Endless location event clock state; absent on ordinary invasions. */
  endlessMechanicTimers?: Record<string, number>;
  endlessMechanicCount?: number;
}

/** Deterministic stand-in for the source game's weighted random roll. Replay must be
 * identical on client and server, so hash the independent action counter into a stable
 * unit interval and then apply the recovered cumulative-frequency selection rule. */
export function weightedPick<T extends { weight: number }>(items: readonly T[], count: number, salt: number): T | null {
  if (!items.length) return null;
  const weighted = items
    .filter((item) => Number.isFinite(item.weight) && item.weight > 0)
    .sort((a, b) => a.weight - b.weight);
  if (!weighted.length) return items[count % items.length] ?? items[0];
  const total = weighted.reduce((sum, item) => sum + item.weight, 0);
  let x = (count + 1 + salt) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  const roll = (((x ^ (x >>> 15)) >>> 0) / 0x1_0000_0000) * total;
  let cumulative = 0;
  for (const item of weighted) {
    cumulative += item.weight;
    if (roll < cumulative) return item;
  }
  return weighted[weighted.length - 1];
}

export function toSim(u: CombatUnit, i: number): SimUnit {
  const mult = u.attacks[0]?.mult ?? 1;
  const isPlayer = u.team === "player";
  const home = isPlayer ? clusterHome(i) : { x: ENEMY_SPAWN_X, y: CENTER_Y };
  // Enemies are authored with `abilities: []` everywhere in the raid catalog, so
  // passing the list through is byte-identical for raids — and it is what lets a PvP
  // formation defender keep the passives that run themselves (a healer that heals).
  const abilities = u.abilities ?? [];
  return {
    id: u.id,
    sourceKey: u.sourceKey,
    mutation: u.mutation ?? 0,
    team: u.team,
    name: u.name,
    group: u.group,
    className: u.className,
    color: u.color,
    isBoss: u.isBoss,
    isGarden: u.isGarden,
    isHeadless: u.isHeadless,
    x: home.x,
    y: home.y,
    // Epic Boss attempts can begin with damage retained from an earlier escape.
    // Preserve the supplied combat HP instead of silently healing every unit to
    // max while translating it into simulation state.
    hp: Math.max(0, Math.min(u.maxHp, u.hp)),
    maxHp: u.maxHp,
    damageReduction: u.damageReduction ?? 0,
    teamAuraStats: u.teamAuraStats ? { ...u.teamAuraStats } : null,
    attackMultiplier: mult,
    walkingSpeedMult: u.walkingSpeedMult ?? 1,
    alive: true,
    oneShotProtectionUsed: false,
    state: isPlayer ? "waiting" : "queued",
    charge: 0,
    focus: u.focus ?? 0,
    distracted: false,
    awaitRelease: false,
    distractStep: 0,
    distractSeed: i,
    bubbleMs: 0,
    struckThisTick: false,
    walkingThisTick: false,
    vx: 0,
    vy: 0,
    prevX: home.x,
    prevY: home.y,
    // Ground-truth per-swing damage BEFORE the lineup band: finalPower(str×10) × attackMult.
    // Enemies use this as-is (band always 1.0); a player zombie's normal swing multiplies it by
    // lineupDamageBand(lineupIndex) at hit time (activated specials use the unbanded value).
    damage: Math.max(1, Math.round(deriveHitDamage(u.str * POWER_PER_STR, mult))),
    attackName: u.attacks[0]?.name ?? "",
    cooldownMs: u.attackCooldownMs,
    timerMs: u.attackCooldownMs,
    moveSpeed: isPlayer ? advanceSpeed(u.dex) * (u.walkingSpeedMult ?? 1) : EMERGE_SPEED,
    power: u.str * POWER_PER_STR,
    homeX: home.x,
    homeY: home.y,
    mill: hash(i * 3 + 2) * Math.PI * 2,
    formOrder: 0,
    frontPriority: isPlayer && !!u.isHeadless,
    inLine: false,
    lineupIndex: 0,
    slotX: home.x,
    slotY: home.y,
    abilities,
    windupKey: null,
    windupMs: 0,
    windupTotal: 0,
    abilityCdMs: 0,
    blockMs: 0,
    buddyId: null,
    buddyCarrierId: null,
    buddyMountMs: 0,
    healTimerMs: 0,
    healAoeTimerMs: abilities.includes("healAOE") ? 20_000 : 0,
    damageFxTaken: 0,
    healFxSeq: 0,
    healCastSeq: 0,
    laserTimerMs: laserInterval(abilities, u.attackCooldownMs),
    laserFxSeq: 0,
    laserTargetId: null,
    explodeFxSeq: 0,
    abilityRollSeq: 0,
    usedAbilities: [],
    resurrectUsed: false,
    resurrectsUsed: 0,
    reviveFxSeq: 0,
    unwrapUsed: false,
    unwrapFxSeq: 0,
    lastLaughFxSeq: 0,
    shield: 0,
    phaseUsed: false,
    phaseMs: 0,
    phaseFxSeq: 0,
    teleportPending: false,
    teleportFxSeq: 0,
    stampedeHits: abilities.includes("stampede") ? STAMPEDE_HITS : 0,
    sleighLeadId: null,
    sleighSlot: 0,
    sleighing: false,
    sleighStun: false,
    sleighTeam: 0,
    stunMs: 0,
    knockBackToX: 0,
    knockBackSpeed: 0,
    blastAirMs: 0,
    blastAirTotalMs: 0,
    blastAirHeight: 0,
    blastSpin: 0,
    knockBack: !isPlayer && !!u.knockBack,
    // Absent chance = "every swing carries it", but only where the effect exists at
    // all: defaulting a unit with no stun to stunChance 1 would open the shared roll
    // below for it and hand back the every-hit knockback this replaced.
    knockBackChance: isPlayer ? 0 : u.knockBackChance ?? (u.knockBack ? 1 : 0),
    stunInflictMs: isPlayer ? 0 : u.stunMs ?? 0,
    stunChance: isPlayer ? 0 : u.stunChance ?? ((u.stunMs ?? 0) > 0 ? 1 : 0),
    deathExplosion: isPlayer ? null : u.deathExplosion ?? null,
    knockBackHeadlessOnly: !isPlayer && !!u.knockBackHeadlessOnly,
    curseStunChance: isPlayer ? 0 : u.curseStun?.chance ?? 0,
    curseStunMs: isPlayer ? 0 : u.curseStun?.durationMs ?? 0,
    curseShoveChance: isPlayer ? 0 : u.curseShoveHeadless ?? 0,
    attackDamageTiming: u.attackDamageTiming ?? 0.5,
    isWall: false,
    isSummon: false,
    isFlanker: false,
    smokeWindupMs: 0,
    flankMs: 0,
    isBlocker: false,
    stationX: u.stationX ?? null,
    stationY: u.stationY ?? null,
    deployAtMs: u.deployAtMs ?? null,
    deployAtWaveFrac: u.deployAtWaveFrac ?? null,
    waveBody: false,
    deployWithBoss: u.deployWithBoss ?? false,
    defenseRole: u.defenseRole ?? null,
    anchorsLine: u.anchorsLine ?? true,
    // One level's pool is the unit's OWN built hit points — not `deriveMaxHp(con)`, which
    // skips the level ramp and the tier profile that `maxHp` already carries and would
    // leave the tower's height measured against the wrong yardstick.
    stackBaseHp: u.stack ? Math.max(1, u.maxHp) : 0,
    stackMax: 1,
    stackTimerMs: u.stack?.growMs ?? 0,
    stackGrowMs: u.stack?.growMs ?? 0,
    stackCeiling: u.stack?.maxHeight ?? 1,
    stackSeen: 1,
    stackToppleSeq: 0,
    swapped: false,
    isBozoStack: false,
    burnWalk: false,
    isBubbleRobot: false,
    isTurned: false,
    turnedFromId: null,
    burnMs: 0,
    burnDir: 1,
    burnAnchorX: home.x,
    passedBlockers: [],
    taken: false,
    chargeCfg: u.charge ?? null,
    stunResist: u.stunResist ?? 0,
    chargeTapScale: 1,
    stoneMs: 0,
    gazeReady: false,
    chargeMs: 0,
    poise: 0,
    chargeRestMs: 0,
    chargeFrac: 0,
    chargeBreakSeq: 0,
    chargeSlamSeq: 0,
    staggerMs: 0,
    chargeLockMs: 0,
    dotMs: 0,
    dotPerMs: 0,
    magicCfg: u.magic ?? null,
    magicCdMs: 0,
    magicCastMs: 0,
    magicKind: 0,
    magicCount: 0,
    magicSweepMs: 0,
    magicHit: [],
    magicSeq: 0,
    mirrorsOpponentSpeed: !isPlayer && !!u.mirrorsOpponentSpeed,
    mirrorPace: u.mirrorPace ?? 1,
    loaned: isPlayer && !!u.loaned,
    healMult: u.healMult ?? 1,
    speciesCycleMs: u.speciesCycleMs ?? u.attackCooldownMs,
  };
}
