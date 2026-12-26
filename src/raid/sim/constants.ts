// Battle simulation constants: the field geometry, cadences and tuning numbers BattleSim
// runs on, plus the small pure helpers that only depend on them. Split out of BattleSim.ts;
// the numbers and their comments are unchanged.

import type { WaveCadence } from "../types";

/** Logical field the sim runs in; RaidScene scales this to the viewport. */
export const FIELD_W = 1000;
export const FIELD_H = 560;

// The original raid stage is authored at 480x320 cocos2d points (every fightBG*_bg.png is
// that size, and every position in Enemies.json is in those units). Recovered constants
// are kept in SOURCE units and converted here, so a number lifted out of the disassembly
// can be pasted in as-is.
const SOURCE_STAGE_W = 480;
const SOURCE_STAGE_H = 320;
export const SIM_PER_SOURCE_X = FIELD_W / SOURCE_STAGE_W;
export const SIM_PER_SOURCE_Y = FIELD_H / SOURCE_STAGE_H;

export const CHARGE_X = 220; // staging slot the front zombie steps into to focus
export const ENEMY_HOLD_X = 940; // enemies hold in the structure's doorway (not the far edge),
// ~2/3 of a sprite forward of the entrance so they stand IN the open door.
// Moved 915 -> 940 on a playtest note that the wave stood too far into the lane. It carries
// the zombies' own line with it (`frontX` below is this minus the melee gap), which was the
// other half of the same note: they now close to 880 before they start swinging.
export const ENEMY_SPAWN_X = 1120; // off the right edge (hidden) before emerging
// Epic Bosses enter from above instead of through the stage doorway. Land them just
// right of the field's midpoint so zombies spend more of the short attempt fighting
// and less of it crossing an otherwise empty lane.
export const EPIC_BOSS_HOLD_X = 600;
// Boss perch field-x. Chosen so RaidScene.mapX() lands it on the silo perch
// (PERCH_FX), which is also where thrown projectiles originate.
export const BOSS_STRUCT_X = 848;
/** Boss perch height in sim space (negative = up); RaidScene reads it to place
 *  the boss on the barn and lerp its descent. */
export const BOSS_STRUCT_Y = -150;
/** Epic Boss entry starts well above the visible stage, then falls to ground. */
export const EPIC_BOSS_FALL_Y = -4_000;
export const EPIC_BOSS_FALL_SPEED = 4_800;
export const EPIC_BOSS_LAND_MS = 500;
const BAND_TOP = 90;
const BAND_BOT = FIELD_H - 70;
export const CENTER_Y = FIELD_H / 2;
export const ENGAGE = 60; // x-distance at which two units trade blows

export const CHARGE_MS = 3600; // focus-bar fill (zombies take a while to get out)
/** Endless: the most the deployment boons may cut CHARGE_MS by. */
export const MAX_DEPLOY_REDUCTION = 0.8;
/** Head Start's ceiling: extra zombies that walk on with the army's first deploy (Endless). */
export const MAX_OPENING_ESCORT = 9;
/** Endless: the loaned Special walks on with this many of the army's own deploys. */
export const LOANED_AFTER_DEPLOYS = 3;
// Focus-bubble minigame thresholds: the fill pauses at 1/4, 2/4, 3/4 (a butterfly
// distraction) and again at full (a brain, gating the release). Popping a bubble
// resumes instantly; if the player never taps, it auto-resolves after these
// generous timeouts so the battle can't soft-lock.
export const CHARGE_STEPS = [0.25, 0.5, 0.75, 1];
export const BUTTERFLY_AUTO_MS = 4200; // distraction auto-refocuses if not popped
export const BRAIN_AUTO_MS = 3200; // full bar auto-advances if not popped
export const STEP_SPEED = 260; // zombie stepping out to its lane (px/s)
export const EMERGE_SPEED = 210; // enemy walking in from the right (px/s)
export const CIRCUS_BOSS_KEY = "CircusStageActorBoss";
/** How fast a benched zombie trudges away from the line (px/s). Deliberately slower than
 *  a walk-in: the bench is five seconds, and a zombie that sprinted to the back would
 *  spend the rest of the fight walking forward again. */
export const SIGN_RETREAT_SPEED = 70;
/** Shared empty answer for `signedGroups`, so the common case allocates nothing. */
export const BOSS_JUMP_MS = 650; // Circus Ringmaster drops directly from the car to the lane
export const ENEMY_EMERGE_GAP_MS = 450; // beat before the next enemy emerges
/** Default wave cadence: strictly one enemy at a time. GROUND TRUTH — every stage owns a
 *  five-slot `enemySlots` array, but the only scheduler that ever FILLS a slot is the
 *  `spawnTimer` drip, and `spawnTimer` is seeded to an hour everywhere except the alien
 *  stage. So one-at-a-time is right for ten of the eleven raids. See types.WaveCadence. */
export const SOLO_WAVE: WaveCadence = { maxActive: 1, dripMs: 0 };
/** THE FIGHT CLOCK. Four simulated minutes, after which the battle ends where it stands.
 *
 *  This is not a safety net, it is a RULE, and the player is told it: `RaidScene` counts it
 *  down on the top bar and the result panel says OUT OF TIME. A fight that reaches it is a
 *  perfectly ordinary loss — settled, verified, rewarded like any other loss — because the
 *  sim finishes here rather than being cut off. That matters: the verifier's own cap
 *  (`replay.RAID_MAX_TICKS`) is the SAME instant, so the server's replay stops for the same
 *  reason on the same tick and agrees. `timeLimit.test.ts` pins the two constants together,
 *  since they are declared in different files and nothing else would notice them drifting —
 *  and a drift is how a fight would start coming back `truncated_transcript`, with the
 *  player's session voided and nothing to tell them. */
export const RAID_TIME_LIMIT_MS = 4 * 60 * 1000;
/** The longest clock any fight may carry: the dual invasions' six minutes (owner,
 *  2026-09-27 — their mechanics need the room). A fight's own `timeLimitMs` is clamped to
 *  this, and the replay's absolute ceiling is the same instant. */
export const RAID_MAX_TIME_LIMIT_MS = 6 * 60 * 1000;
/** DO OR DIE (Halloween, owner 2026-10-25): a fight armed with overtime (`armDoOrDie`) does not
 *  end when its clock runs out. It plays on for that much longer, and for that last stretch
 *  every enemy swings at this multiple of its dex and the boss's action clock (its throws)
 *  runs this much faster. The overtime is part of the pinned config, so the replay plays the
 *  same extra minute; running it out too is the ordinary out-of-time loss. */
export const DO_OR_DIE_HASTE = 2;
/** …and every enemy blow on a zombie hits this much harder, so the overtime deals ~4x the
 *  damage a second: pushing on should cost an army that never loses anyone in regulation
 *  (owner, 2026-10-25: retreat, or risk massive losses). */
export const DO_OR_DIE_DAMAGE = 2;
/** Medusa Zombie's two deploy powers (abilities stoneGaze and petrify). */
export const MEDUSA_FREEZE_MS = 5_000;
export const MEDUSA_FREEZE_LOCK_MS = 20_000;
export const MEDUSA_GAZE_MS = 2_000;
/** How fast Dr. Groundhog's launch throws a zombie down the lane, in points a second. */
export const LAUNCH_SPEED = 900;
/** A tapped slam never drops below this share of its strength. */
export const CHARGE_TAP_FLOOR = 0.5;

// ---- Front formation (GROUND TRUTH: `-[ZombieActor calculateDestinationPoint]` 0x4c9d4)
// The army's ORDER *is* the formation — there is no separate layout pass. A zombie's index
// in `[fightMan zombies]` gives its depth BAND (index / 5, the same divisor the damage and
// cadence falloffs use — see combatStats.lineupDamageBand), and its rank inside that band
// gives its row slot. The recovered formula, in the source's 480x320 points:
//
//   x = zombieAttackPosition.x - 55 - 35*band - standoff(body) + 5*(n - 1 - slot)
//   y = 4*slot - 2*n + 10
//
// `zombieAttackPosition` defaults to (435, 20) and no shipped raid overrides it, so the
// front row plants at x=380 with the enemy at 435. We keep `frontX` as the anchor (it is
// derived from the raid's own hold position and engage distance) and apply the recovered
// geometry RELATIVE to it.
//
// The source body offsets remain as spacing hints, but the reimplementation deliberately
// clamps them behind FIFO order so body type cannot change who arrived first. Headless is
// promoted by `armyOrder`; see MINI_STANDS_WITH_REGULAR for the Small-body detail.
export const BAND_SIZE = 5; // zombies per depth band — `index / 5`, exactly the damage band
const SRC_BAND_GAP = 35; // each band stands this much further back
const SRC_SLOT_X_STEP = 5; // slots inside one row fan FORWARD by this much
const SRC_SLOT_Y_STEP = 4; // ...and step DOWN the screen by this much
/** Per-body-type standoff, SUBTRACTED from x: a heavy body plants further off the enemy, a
 *  light one steps in past the line. Bodies not listed take 0.
 *
 *  DELIBERATE DIVERGENCE (see MINI_STANDS_WITH_REGULAR): the source's `Small: -15` is gone.
 *  A Mini now takes Regular's 8, so Headless is the only body that steps ahead of the line. */
export const SRC_BODY_STANDOFF: Record<string, number> = {
  Large: 15, Garden: 15, Regular: 8, Girl: 4, Headless: -5,
};
/** Slot order inside a band, front-most first — the order the bucketed insertion in
 *  `calculateDestinationPoint` produces (nested prefix counters, smallest bucket first).
 *
 *  The source's list opens with `Small`; ours does not, for the same reason the standoff
 *  above dropped it (MINI_STANDS_WITH_REGULAR). Minis bucket with Regular, and so do the
 *  Cupid Gardens that bucket with Small in the source. */
export const BODY_ROW_ORDER = ["Headless", "Girl", "Regular", "Large", "Garden"];
// MINI_STANDS_WITH_REGULAR — why a Mini no longer leads the row.
//
// In the binary the lightest body plants CLOSEST to the enemy: `Small` carries the most
// negative standoff and takes the front-most slot in its band. This sim's enemies commit
// all their damage to the single front-most zombie down the lane (`playerInRange`), so
// that pairing hands every incoming blow to the frailest unit on the field, for the whole
// fight, in every raid — the army's Minis walked to the front and died there. Players
// reported exactly that.
//
// ZF2 spreads its damage differently, so the rule costs it far less there; here it is the
// difference between a Mini being a unit and a Mini being a casualty. So a Mini stands
// where a Regular stands, and the one body that still pushes to the front is the Headless
// — which is its defining behaviour and the thing its owner chose it for.
//
// This is a deliberate departure from `-[ZombieActor calculateDestinationPoint]`, in the
// same spirit as the Zombie Pot's species ladder. Do not "restore" it from the disassembly.
export const BAND_GAP = SRC_BAND_GAP * SIM_PER_SOURCE_X;
export const SLOT_X_STEP = SRC_SLOT_X_STEP * SIM_PER_SOURCE_X;
export const SLOT_Y_STEP = SRC_SLOT_Y_STEP * SIM_PER_SOURCE_Y;
/** Where a Garden zombie stands to heal — an ABSOLUTE support station rather than a
 *  setback from the front line.
 *
 *  DELIBERATE DIVERGENCE. `reorderZombies` shoves a Garden's destination back by 120
 *  source points from wherever the line happens to be, which in this sim's deeper
 *  formation dropped them into the milling crowd — measured at sim ~75, about a sixth of
 *  the way across the stage, so the healers read as stragglers who had not deployed. They
 *  now hold at a fixed 3/10 of the visible stage: RaidScene insets the lane by 10 % of the
 *  stage width at each end, so sim 250 renders exactly 30 % from the left edge of the
 *  background art. Far enough back to stay out of the combat band (which starts at
 *  `frontX - COMBAT_ZONE_DEPTH`) and so off the alien laser's target list, which is the
 *  property the setback existed to produce. */
export const GARDEN_STATION_X = 250;
/** How far past melee reach the Volatile Remains blast carries: one and a half depth bands,
 *  so it catches the front row and the band behind it but never the healers' station. */
export const DEATH_BLAST_REACH = 1.5 * BAND_GAP;
/** How much wider than the source the rows are drawn. The recovered 4-point row step packs
 *  five zombies into a 16-point ribbon — correct, and the reason the source ships an
 *  explicit per-zombie zOrder rather than sorting on y. Our sprites are drawn larger
 *  relative to the field, so at 1.0 the army reads as one smear; this is the ONE knob in
 *  the block that is not ground truth. Set it to 1 for the source's exact spacing. */
export const ROW_SPREAD = 2;
/** How close to its band's line a zombie must stand before the row is allowed to
 *  ANCHOR on it (see assignFormation). Small: the closest two members of a row are one
 *  slot step apart, which is several times this even after `rowXFit` compresses it, so
 *  in practice only the member actually parked on the line qualifies.
 *
 *  WHY THE ROW HAS TO WAIT FOR IT. The row hangs off its front-most member's body
 *  standoff, so the whole row shifts when a lighter body takes the lead. That is right
 *  once the newcomer is standing there and wrong before it arrives: a Headless released
 *  from the charge slot re-anchored the row the instant it was RELEASED, which stepped
 *  the zombie already toe-to-toe with the wave 32 units backwards — out of
 *  `engageDistance`, while its replacement was still three seconds of walking away. The
 *  enemy had nothing in reach for that whole crossing and stood there being hit
 *  (measured: 3.3 s of a 8 s window, and it re-arms its attack clock every idle tick, so
 *  the cost is worse than the gap). Reported as the enemy stopping mid-fight whenever a
 *  Regular or Headless was sent in.
 *
 *  The binary has no such transient, because its geometry is anchored at the row's REAR:
 *  `x = attackPos - 55 - 35*band - standoff + 5*(n - 1 - slot)` counts the units BEHIND
 *  you, so joining a row never moves anyone back. This sim re-anchors on the FRONT
 *  instead — deliberately, because `frontX` is derived from the raid's hold position and
 *  a rear anchor plants a Large-led row ~20 units outside a 60-unit melee reach, where
 *  it could never be hit at all. Waiting for the arrival keeps the front anchor and
 *  costs the transient nothing: the row re-forms on the frame its new leader reaches the
 *  line, with that leader in contact, so there is no moment where nobody is. */
export const ROW_ANCHOR_EPS = 2;
/** How deep behind the line a zombie can still swing from. The source has NO such band — a
 *  zombie attacks once it has ARRIVED at its computed destination, however deep — but this
 *  sim's "everyone in the combat zone attacks" rule needs a number, so there is nothing to
 *  move it to. Held at exactly the 4x52+12 it has always been: the elite-balance guardrails
 *  sit close enough to their thresholds that even a 5% change here tips one of them, and
 *  that would be an unrelated balance edit riding along with a formation fix. */
export const COMBAT_ZONE_DEPTH = 4 * 52 + 12;
/** Depth one row occupies at the source's own scale: the slot fan plus the spread between
 *  the heaviest and the lightest standoff. Derived, not authored — dropping the Small
 *  bucket narrowed that spread from 30 source points to 20, so the row is genuinely
 *  shallower than it was and `rowXFit` compresses it less. */
export const BAND_ROW_DEPTH = (BAND_SIZE - 1) * SLOT_X_STEP
  + (Math.max(...Object.values(SRC_BODY_STANDOFF)) - Math.min(...Object.values(SRC_BODY_STANDOFF)))
    * SIM_PER_SOURCE_X;

// Anti-one-shot safeguard (INFERRED from `-[Actor damage:]` 0x3a064). A single ENEMY hit
// blow can't take a player zombie from above the floor straight to death or below 10% of max
// HP — its HP snaps to exactly 1 instead, so it survives to act once more. Protection is
// latched as consumed so healing above 1 HP cannot re-arm it; the next lethal hit kills it.
// This models the in-binary state bit 0x10 that eventually permits the killing blow, which
// we can't fully pin. `turnZombie` deliberately bypasses it because that action converts the
// target rather than dealing an ordinary hit.
export const ONE_SHOT_FLOOR = 0.1; // hit is capped if it would leave HP fraction below this

// Mini Buddy: the binary sets the carrier to 4× walking speed. On arrival it
// stuns the enemy for 2 seconds and the carrier for 1 second.
export const MINI_MOUNT_MS = 500;
export const MINI_CARRIER_SPEED_MULT = 4;
/** Slay Ride (owner, 2026-12-11): how many reindeer one Zanta takes in with him, the pace the
 *  whole team runs at (px/s; a lone Reindeer walks ~140), and the gap between them in line. */
export const SLAY_RIDE_TEAM = 4;
/** The sleigh's pace grows with its team (owner): base + per reindeer, so one reindeer pulls
 *  it at 245 px/s and a full team of four at 380. */
export const SLEIGH_BASE_SPEED = 200;
export const SLEIGH_SPEED_PER_REINDEER = 45;
export const SLEIGH_SPACING = 38;
/** Slay Ride's crash: the sleigh blows up against what it runs into and stuns it for one
 *  second per reindeer pulling it (owner, 2026-12-11), so a full team holds it 4 s. */
export const SLAY_RIDE_STUN_MS_PER_REINDEER = 1000;
/** Naughty List, Stampede and Herd (owner, 2026-12-11). Herd is per OTHER reindeer out on the
 *  field and is deliberately uncapped. */
export const NAUGHTY_BOSS_MULT = 1.25;
/** Stampede is front-loaded on purpose (owner, 2026-12-11): the first STAMPEDE_HITS swings
 *  after deploying land at STAMPEDE_MULT, and the reindeer's own stats sit below a top
 *  ordinary's, so a herd wins the opening and falls behind in a long fight. */
export const STAMPEDE_MULT = 3;
export const STAMPEDE_HITS = 5;
export const HERD_DAMAGE_PER_REINDEER = 0.1;
export const MINI_ENEMY_STUN_MS = 2000;
export const MINI_CARRIER_STUN_MS = 1000;

// Garden support recovered from ZombieActorGarden: both heals restore half of
// finalPower. Heal selects another zombie at or below 50% Life; Heal All has its
// own automatic 20-second timer.
export const HEAL_POWER_MULT = 0.5;
/** No revive ever happens on the defender pass, so it shares one frozen empty set. */
export const EMPTY_CAST: ReadonlySet<string> = new Set<string>();
export const HEAL_AOE_MS = 20_000;
/** Bloom (Green Flower Zombie; owner, 2026-12-26): a Heal All on a much shorter timer, whose
 *  cast is kept, not spent, when it comes due with nobody hurt. The Power is what makes it an
 *  upgrade: measured over the top dual tiers, 50% every 4 s LOST more zombies than the single
 *  Heal it replaces (few are hurt at once, and Heal lands every 1.5 s); 100% every 3 s matches
 *  Heal in those short fights and pulls ahead the more of the army is hurt. */
export const HEAL_BLOOM_MS = 3_000;
export const HEAL_BLOOM_POWER_MULT = 1;
/** Unwrapped (the Mummy Zombie): the Life it gets back up with, as a share of its max. */
export const UNWRAP_HP_FRAC = 0.5;
/** Last Laugh (JackoZombie): what every zombie heals when it falls, as a share of max Life. */
export const LAST_LAUGH_HEAL_FRAC = 0.2;
// The Boss Zombie's colour variants (owner, 2026-10-25). See SPECIAL_ABILITIES in traits.ts.
/** Rage (Omega): below this share of its Life it hits harder and swings faster. */
export const RAGE_HP_FRAC = 0.5;
export const RAGE_DAMAGE_MULT = 1.25;
export const RAGE_SPEED_MULT = 1.25;
/** Berserk (Omega): what it deals extra, and what swinging costs its own Life, as a share of
 *  max Life per second of its base attack cycle. Charged on each swing, but sized by the
 *  cycle, so a dex-mutated veteran (a ~0.3 s swing at level 45) bleeds at the same RATE as
 *  a fresh one instead of three times as fast. */
export const BERSERK_DAMAGE_MULT = 1.2;
export const BERSERK_SELF_DRAIN_PER_SEC = 0.05;
/** Shield Bar (Mega): shield gained per second on the field, as a share of max Life; it
 *  never holds more than the zombie's full Life. */
export const SHIELD_REGEN_FRAC_PER_SEC = 0.02;
/** Support (Mega): the share of a blow aimed at the front zombie each holder takes instead. */
export const SUPPORT_SHARE = 0.1;
/** Phase (Secret): how long it cannot be hurt after the killing blow that left it at 1. */
export const PHASE_INVULN_MS = 3000;

// Ballistic throws.
export const GRAVITY = 820; // sim px/s^2 pulling projectiles down
export const GROUND_Y = BAND_BOT + 24; // a throw that reaches here has missed (fizzles)
export const ZOMBIE_HIT_R = 30; // zombie collision radius in sim units
export const PROJ_HIT_FACTOR = 0.4; // projectile radius = spriteSize * this
// Predictive lead: throws aim where the target WILL be after the flight time, but the
// lead speed is CAPPED here — a target moving faster than this is led only as much as a
// "lowish speed" zombie would be, so the throw lands behind it and a fast zombie outruns
// the shot. Normal/slow zombies (≤ cap) are led accurately and get hit. Chosen against
// advanceSpeed(dex) (90–260): ~dex 1–4 (≤178) are led enough to connect; dex 5+ (≥200)
// under-lead into a miss on the longer lobs to the back of the lane.
export const PREDICT_SPEED_CAP = 150; // sim px/s — never lead a target faster than this
// Above this per-step displacement, a unit was teleported (knockback re-slot, boss
// perch↔ground) rather than walking — its measured velocity is discarded (max real
// step is moveSpeed≤260 × dt≤0.05s ≈ 13 px).
export const TELEPORT_PX = 40;
// Boss-action throw damage is an independently authored chip value applied VERBATIM:
// `ZFFightPhysics throwProjectile:` reads the bossAction's @"damage" straight into the
// projectile's `damageAmount`, and the contact handler passes that to `[zombie damage:]`.
// No conversion, no scaling — McDonnell's 6/12/18 really are 6/12/18 against con×100 HP.

// ---- Round timer + enrage (ZFFightMan updateTimer:/showEnrageTimer) ----
// The fight is a countdown; when it expires the boss ENRAGES. The reference build
// shows a 3:00 round. On enrage the boss throws twice as fast, recovers its special
// actions faster, and hits ~1.5× harder (chip → threat if you stall).
export const DEFAULT_ROUND_MS = 3 * 60 * 1000; // 3:00
export const ENRAGE_THROW_MULT = 0.5; // throw interval halves
// One full arm-swing of the perched boss's throw animation. The sim owns this value —
// not just the renderer — because a throw held on an empty lane parks its timer HERE
// rather than at zero (ruleset 39): the release is then always a whole wind-up after a
// target enters the lane, so the renderer can never be asked to launch a projectile it
// was given no frames to telegraph. bossThrowSwing() reads the same constant, keeping
// the animation window and the guaranteed gap between lane-entry and release identical.
export const THROW_WINDUP_MS = 550;
export const ENRAGE_SPECIAL_MULT = 0.6; // special cooldowns shorten
export const ENRAGE_DMG_MULT = 1.5; // boss melee damage grows

// ---- Boss special actions (non-throw bossActions) ----
// alienLaser fires a fast straight bolt (flat 200, ALIEN_LASER_DAMAGE); pixelFire sets
// ONE zombie on fire; turnZombie removes your front zombie (it's turned against you);
// telekinesis lifts + slams a zombie for knockback and stun but NO damage. summonBoss
// spawns a capped reinforcement and wall spawns a single standing blocker — both go
// through spawnEnemy and join the normal queue. Damage values are all ground truth
// (see combatStats); only the telekinesis hold below is un-recovered.
// Alien laser bolt speed. GROUND TRUTH: `AlienStageBullet init` ends with
// `setSpeed: 3.0`, and `ZFBulletWrapper bulletTime:` integrates
// `position += unitVector * (dt * 60 * speed)` — i.e. 180 points/second in the source's
// 480x320 stage. This field is FIELD_W (1000) wide, so 180 * 1000/480 = 375 sim px/s.
// (The old 900 was a guess and made the bolt effectively instant.)
export const LASER_SPEED = 3.0 * 60 * SIM_PER_SOURCE_X; // straight-bolt speed (sim px/s)
/** The saucer's two gun ports, from `AlienStageActor createBullet`'s 50/50 roll. Source
 *  offsets are cocos2d (y UP) points off the boss, so y is negated into the sim's
 *  y-down space and both axes are scaled into field units. */
export const LASER_MUZZLE_A = { dx: -55 * SIM_PER_SOURCE_X, dy: -2 * SIM_PER_SOURCE_Y };
export const LASER_MUZZLE_B = { dx: 5 * SIM_PER_SOURCE_X, dy: 5 * SIM_PER_SOURCE_Y };
/** Sprite key for the bolt, so the renderer draws the authored laser art instead of the
 *  generic orange "no art" hazard dot every unnamed projectile falls back to. */
export const ALIEN_LASER_SPRITE = "alienLaser";
// Telekinesis hold. `stunSelfFor:` takes its duration from the action, which this
// data doesn't carry, so the sim uses the same 1 s as an ordinary stun attack.
export const TELEKINESIS_STUN_MS = 1000;

// ---- Knockback (`Actor damageIn:` 0x3777a -> `Actor knockBackBy:force:` 0x37e68) ----
// GROUND TRUTH: `[victim knockBackBy: -(50 + arc4random() % 100) force: 5.0]`. So the shove
// is 50-149 source points BACKWARD, randomised per hit, and it is a SLIDE at force*60
// points/second (0.17-0.5 s of travel), not a teleport. See knockBackZombie / stepKnockBack.
// The shove is expressed in MELEE GAPS rather than raw points, and that is deliberate.
// Straight unit conversion (x FIELD_W/480) would be wrong here: this sim's lane is 1000
// wide against the source's 480, but its ENGAGE distance is 60 where the source's melee gap
// is 55 — so combat distances live at roughly 1:1 while the lane lives at 1:2. Scaling a
// shove by the lane factor would make it nearly three melee gaps deeper than the source's.
// Measured against the gap it is a shove away from, 50-149 points is 0.91-2.71 gaps, which
// is the invariant that survives either scale. The slide DURATION is exact either way — the
// scale cancels between distance and speed.
export const SRC_MELEE_GAP = 55; // zombieAttackPosition.x - front row x, from calculateDestinationPoint
export const SRC_KNOCKBACK_BASE = 50; // the shove's fixed part; the roll adds 0..99 on top
export const SRC_KNOCKBACK_FORCE = 5; // `force:` — multiplied by 60 for points/second

// ---- Carried-grab hazard (Circus Trapeze Artist `grabZombie`) ----
// GROUND TRUTH (Enemies.json Trapeze Artist + StageActor doActionsForString:): the actor
// sweeps in from the LEFT across the combat band, grabs the rear-most deployed zombie
// (collidedAction grabZombie → the zombie goes inactive), pauses ~1s, then RISES to carry
// it off (changeSpeed_0.5 : setRotationTo_90). The player taps it (touchedAction
// damageSelf_100, tapDelay 0.25) to whittle its HP; killed → dyingAction dropZombie frees
// the zombie back into the fight; if it reaches its exit still carrying, that zombie DIES.
// movingAnimation `rotateTo_180_17`: Actor.parseAnimationString interprets this
// as a 180-degree target over 17 animation ticks (the stage cadence is 0.1 s).
// Collision then explicitly snaps the grabbed actor to 90 degrees for the carry.
export const GRABBER_FULL_ARC_MS = 1700;
// The texture runs from its suspension point at x=0 to the artist at the far end.
// In logical field space that span is about half the lane, so the target's x determines
// the angle at which the artist reaches it. Successive appearances approach that angle
// from alternating sides instead of traversing both directions in one appearance.
export const GRABBER_SWING_RADIUS_X = FIELD_W * 0.5;
export const GRABBER_CONTACT_DEG = 90;
export const GRABBER_RISE_SPEED = 92; // carry-off rise speed (sim px/s), the slow 0.5 speed
export const GRABBER_CARRY_PAUSE_MS = 1000; // changeStateWithDelay_run_1: hold 1s before rising
// The renderer places this pivot at horizontal center and one-quarter viewport above
// the top edge. The logical x is retained for target-angle and snapshot calculations.
export const GRABBER_PIVOT_X = FIELD_W * 0.5;
export const GRABBER_PIVOT_Y = BOSS_STRUCT_Y - 140;
// Keep the zombie a little below the ground-line offset at pickup. This makes its upper
// body meet the artist while leaving the zombie itself lower during the upward carry.
export const GRABBER_ZOMBIE_OFFSET_Y = CENTER_Y - GRABBER_PIVOT_Y + 30;
// mapProjY maps BOSS_STRUCT_Y to the visible perch, not the top edge. A full logical
// field-height above zero clears even the tallest stage perch, so the zombie stays alive
// until its whole sprite is off-screen rather than dying after the first small lift.
export const GRABBER_ESCAPE_ZOMBIE_Y = -FIELD_H;
export const GRABBER_SPAWN_MS = 7000; // respawn cadence after one leaves (initial from config)
// ---- Beach crab hazard (BeachStageActorCrab) ----
// Disassembled: wanders, grabs a zombie on contact, holds 2 s, then carries it off the
// LEFT edge (source destination x = −100) where the zombie leaves the fight. Tapped to
// death → the zombie is released and resumes. See types.ts CrabConfig.
export const CRAB_WALK_SPEED = 70; // lane speed (sim px/s). NOT ground truth — the source sets
// this via a scaled setWalkingSpeed: the disassembly did not resolve; tuned to read as a
// scuttle that a player has time to react to.
export const CRAB_CARRY_SPEED = 95; // speed while hauling a zombie toward the left edge
export const CRAB_EXIT_X = -60; // past this (off the left edge) the carried zombie is out
export const CRAB_HIT_R = 30; // contact radius for the grab (sim units)
export const CRAB_WANDER_MS = 1400; // how long it holds one wander heading before re-picking
// Wander band: the source picks random destinations around the mid-lane. The exact
// formula did not disassemble cleanly, so this is a bounded patrol of the contested
// middle instead of a guess at the original RNG.
export const CRAB_WANDER_MIN_X = 300;
export const CRAB_WANDER_MAX_X = 760;
// ---- Mega-Robot background hazard (RobotStageActorGiantBot, raid 5) ----
// Every number below is read from the disassembly unless marked otherwise; see
// types.ts MegaBotConfig and ZF2R_extracted/docs/mechanics/GIANT_BOT_HAZARD.md.
// The source schedules off the boss's enrage countdown T (180 s): hidden while T > 165,
// climbs to the stage centre while 160 < T ≤ 165, stands and fires while 90 < T ≤ 160,
// wanders and fires while T ≤ 90, and fires on a half-length fuse once enraged.
export const MEGA_RISE_AT_MS = 15_000; // round-clock time the robot starts to climb
export const MEGA_ARM_AT_MS = 20_000; // …and when it first lights its eyes
export const MEGA_WANDER_LEFT_MS = 90_000; // round time LEFT below which it wanders (state 2)
export const MEGA_CHARGE_MS = 8_000; // the fuse: the player's window to tap the eyes out
export const MEGA_ENRAGE_CHARGE_MS = 4_000; // state 7 halves it
export const MEGA_FLIGHT_MS = 1_000; // both fireballs CCMoveTo the target over 1.0 s, then boom
export const MEGA_RECOVER_MS = 1_000; // changeState: fires 2.0 s after launch → back to state 0
export const MEGA_DISABLED_MS = 5_000; // eyes destroyed → re-arms 5 s later (state 4)
export const MEGA_SPLASH = 800; // damage = 800 / (1 + d/10) inside the radius
export const MEGA_SPLASH_RADIUS_PT = 40; // f > 5 → 0, i.e. d > 40 source points
export const MEGA_KILL_SHOT = 100_000; // the one zombie nearest the blast
// Source points → sim units. The blast is measured in the 480×320 stage's points; the sim
// lane spans the stage's middle 80% horizontally (RaidScene FIELD_INSET_FX = 0.1) and its
// shallow ground band maps 1 sim unit to 320 × 0.00028 points vertically (RaidScene.mapY).
export const MEGA_SIM_PER_PT_X = FIELD_W / (480 * 0.8);
export const MEGA_SIM_PER_PT_Y = 1 / (320 * 0.00028);

// ---- Boss summon / wall specials ----
/** Where an abducted human is beamed down. GROUND TRUTH (`-[ZFFightMan summonBoss:]`
 *  0x5ef28): the spawn point is `CGPointMake(240, enemyPosition.y)`, or 480 on an iPad —
 *  the one value the method picks off `userInterfaceIdiom`. Both are the exact horizontal
 *  CENTRE of that build's stage (480 wide on the phone, 960 on the tablet), so an abductee
 *  lands mid-field rather than walking in through the wave's doorway like every other
 *  enemy.
 *
 *  It lands on the SCORCH MARK rather than on that arithmetic centre. The burnt
 *  crop-circle in fightBGAlien_bg.png — visibly what the beam targets — has its core at
 *  about x=220 of the 480-wide art, a little LEFT of the middle. RaidScene insets the
 *  combat lane by FIELD_INSET_FX (10 % of the stage width) at each end, so sim x renders
 *  at art `48 + (x/1000)*384`; art 220 is sim 448 and the stage centre is sim 500.
 *  Playtest call, and the art wins: a beam that misses its own landing burn reads as a
 *  bug however defensible the number behind it is.
 *
 *  This is the point the abductee is CENTRED on. Enemy rigs are drawn from their
 *  model-space left edge rather than their middle, so RaidScene shifts a summon left by
 *  its own half-width (`hpCenterX`) to put the figure here — per unit, because the five
 *  abductees are not the same width and a fixed offset would only centre the widest. */
export const SUMMON_SPAWN_X = 448;
/** The Endless ninjas who throw the Dojo's smoke bomb, and how soon it is tried again when
 *  none of them is at the front. */
export const ENDLESS_SMOKE_BOMBERS: ReadonlySet<string> = new Set(["NinjaStageActorGirl", "NinjaStageActorBoy"]);
export const ENDLESS_SMOKE_RETRY_MS = 1_000;
/** How long a ninja visibly gathers its smoke before it vanishes (owner, 2026-11-11). It keeps
 *  fighting at the front meanwhile, so killing it in that window stops the bomb. */
export const ENDLESS_SMOKE_WINDUP_MS = 4_000;
/** A ninja that has just landed in the backline hits at a fifth of its damage, ramping up to
 *  full over ENDLESS_FLANK_RAMP_MS (owner, 2026-11-11), so the army has time to turn on it. */
export const ENDLESS_FLANK_START_DAMAGE = 0.2;
export const ENDLESS_FLANK_RAMP_MS = 10_000;
/** The flanking ninja's damage share after `flankMs` in the backline. */
export function endlessFlankDamageScale(flankMs: number): number {
  return ENDLESS_FLANK_START_DAMAGE + (1 - ENDLESS_FLANK_START_DAMAGE) * Math.min(1, Math.max(0, flankMs) / ENDLESS_FLANK_RAMP_MS);
}
/** An abductee STANDS where it lands. It never walks, chases or repositions — it holds
 *  dead centre and swings at whatever comes into reach.
 *
 *  That makes it a mid-lane roadblock rather than a member of the wave, so zombies treat
 *  it the way they already treat a boss WALL: those that have not yet passed it stop
 *  short and fight it, and those already ahead of it carry on (the `passedWall` latch).
 *  Some such rule is forced — the zombies' combat zone begins COMBAT_ZONE_DEPTH short of
 *  the front line, well beyond centre, so without it an abductee could chip the army as
 *  it filed past and never be reachable in return. */
export const SUMMON_MELEE_GAP = ENGAGE;
// There is deliberately NO summon cap. GROUND TRUTH (`summonBoss:` 0x5ee2c): every cast
// pops `bossSummonList[0]` and pushes a freshly rolled replacement, so the list never
// empties. `allowedToSummonBoss` (0x5eda4) is the real limit — the summoned actor is
// parked in the `bossWall` ivar, so a second one is refused until the first is dead.
// Per-tap chip on a boss wall (ground truth ZFFightWall ccTouchEnded → damage: = const/20,
// const ≈ the wall's HP 1500 → 75). Zombies do the bulk; tapping is an assist.
export const WALL_TAP_DAMAGE = 75;
// Walls materialize where Garden support normally holds. Zombies that had already
// crossed that point when the cast began keep fighting ahead; everyone behind it must
// stop here and break it before continuing.
export const WALL_MELEE_GAP = ENGAGE;

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Deterministic 0..1 hash (no RNG — keeps the sim replayable). */
export function hash(n: number): number {
  const s = Math.sin(n * 12.9898) * 43758.5453;
  return s - Math.floor(s);
}

export function stringSeed(value: string): number {
  let out = 0;
  for (let i = 0; i < value.length; i++) out = (Math.imul(out, 31) + value.charCodeAt(i)) >>> 0;
  return out % 100;
}

export function laserInterval(abilities: readonly string[], attackCooldownMs: number): number {
  if (abilities.includes("zomBeam")) return attackCooldownMs / 6;
  if (abilities.includes("laserBeam")) return attackCooldownMs / 3;
  return 0;
}

/** Zombie advance speed scales with DEX (quicker zombies reach the front sooner). */
export function advanceSpeed(dex: number): number {
  return clamp(90 + dex * 22, 90, 260);
}

/** A loose 2D spot in the left-side waiting group. */
export function clusterHome(i: number): { x: number; y: number } {
  const cols = 3;
  const bx = 45 + (i % cols) * 32;
  const by = BAND_TOP + 40 + Math.floor(i / cols) * 42;
  const jx = (hash(i * 2 + 1) - 0.5) * 26;
  const jy = (hash(i * 2 + 7) - 0.5) * 26;
  // Preserve the original loose formation and move the entire crowd left uniformly.
  return { x: clamp(bx + jx, 26, 158) - 27, y: clamp(by + jy, BAND_TOP, BAND_BOT) };
}
