import { BattleSim, type BattleSimSnapshot } from "./BattleSim";
import type { RaidOutcome } from "./types";

// 6: hazards moved client-only (the verifier no longer simulates the trapeze) and
// `clientWin` concessions were added — in-flight v5 sessions must not replay under these
// rules, so the bump invalidates them via the existing stale_ruleset path.
// 7: recovered zombie abilities changed deterministic damage, healing, movement,
// resurrection, and fight duration. This bump prevents a newer client and an older
// Worker from accepting a fight under the same identifier and then disagreeing on
// whether its transcript reached a completed outcome.
// 8: enemy CADENCE corrected to the disassembled clock — `ENEMY_ATTACK_PACE=2` retired
// (enemies attack at 1/dex, twice as often as an equal-dex zombie), per-attack
// `speedMultiplier`, the Scallywag's opponent mirror, the farm raid's level speed-up, the
// player lineup-depth slowdown band, and ground-truth boss throw / laser / burn /
// telekinesis values. Every one of those changes the deterministic transcript.
// 9: post-v8 simulator corrections changed pixelFire from a long burn to a one-frame
// interrupt and made Mini Buddy use authored Small/Large groups for special zombies.
// In particular, a v8 client could attach a mini to Dapper while an older v8 Worker
// attached it to a different Large zombie, causing a late truncated_transcript.
// 10: boss throws and specials now share ONE weighted action budget (ground truth: the
// source makes a single roll over `bossActions` per cycle), instead of running on two
// independent timers. Bosses whose lists mix throws with specials — the Robot BrainBot
// and the Video Games boss — now throw proportionally less, which changes the
// deterministic transcript from the first boss action onward.
// 11: two fidelity corrections that both change the transcript from tick 0. (a) Mutation
// stat bonuses are now applied LAST, as the source's `modifyStatWithMutations:` does,
// instead of being baked into the base stat before the player-level ramp — mutated
// zombies below level 25 are substantially stronger than under v10. (b) The 10 raids
// that are not McDonnell now field their AUTHORED single wave at every level instead of
// an extrapolated per-level ladder, so both the enemy count and composition change.
// 12: formation vacancies now refill correctly after knockback. A displaced Headless
// zombie temporarily yields its priority so the next row can advance, then resumes its
// defining push-to-front behavior after reaching its recovery slot.
// 13: the boss's wall special is now gated on the perch (Ninja carrotWall / Robot
// junkWall). A descended boss used to keep summoning blockers behind itself at the
// Garden support line; it now spends its whole budget on melee once it climbs down, so
// the transcript diverges from the first post-descent action. This bump also raises
// ARMY_CAP 16 → 20, which a v12 Worker would reject as `bad_roster`.
// 14: player taps on a boss-summoned wall (Ninja carrotWall / Robot junkWall) are now
// TRANSCRIBED as `wallTap` input. The wall is the one hazard the verifier simulates — the
// other two are client-only — so the client chipping it for 75 a tap without telling the
// server put the two simulations permanently out of step from the first tap. The player
// then lost the fight on the server's un-tapped wall while winning it on screen, and the
// finish was rejected (`illegal_ability` / `truncated_transcript`). Losses were absorbed
// by the `clientWin` concession; wins were not, so a winning Ninja run could never settle.
// 15: NOT a simulation change — a deliberate retirement of every bundle that can
// destroy its own live invasion. Up to v14 the client's abandoned-raid recovery
// (EconomyClient.recoverResumableRaid) ran from four MID-SESSION bootstraps and settled
// the fight in progress with a tick-0 retreat; the player then won, /raid/finish
// replayed that stored zero result, and the victory panel showed 0 gold / 0 brains /
// no loot with no error anywhere. The fix is client-side, so a cached or installed v14
// bundle would keep eating wins until its owner happened to accept the update prompt.
// Bumping here refuses `/raid/start` from those bundles (426 stale_ruleset → the
// existing reload prompt), which is the only way to make the fix reach everyone. Cost,
// accepted knowingly: an invasion in flight at deploy time settles as stale_ruleset and
// pays nothing.
// 16: Zombies vs Robots composes its wave differently. The raid's `randomBoss` flag is
// now honoured (one of each bot, a random one leading — ground truth ZFFightMan
// initialSpawn), seeded by the raid session id so the client and the pinned server
// config draw the SAME wave; and boss specials no longer scan the whole roster, so only
// a JunkBot boss summons junk walls. A v15 bundle would field the old fixed BrainBot
// wave against a v16 pinned config and desync on the first tick.
// 17: the Lawyers boss's Double Punch special (`CorporateBossPunchSpecial`) STUNS and no
// longer knocks back. The shipped plist flagged it both; his page lists the stun as his
// special, and he is the only stunner in the attack table, so the shove is dropped and the
// 1 s hold kept (see ATTACK_OVERRIDES in tools/prep_raids.py). The struck zombie now holds
// its slot instead of being re-sent to the back of the formation, so a v16 client and a v17
// Worker would disagree about the Lawyers fight from the boss's first special onward.
// 18: a ONE-USE activated ability (Explode / Explode Ver.2 / Mini Buddy) is now spent
// the instant the player commits it, not when its wind-up pays off. Anything that
// cancels a wind-up mid-charge — a knockback, the Video Games boss's pixelFire, and
// (client-only) a trapeze or crab grab — used to hand the move straight back, because
// `usedAbilities` was written at the payoff and Explode carries no cooldown to mask the
// gap. On the two hazard raids that made the two simulations disagree about a REFUSED
// tap rather than about timing: the client's grabbed leprechaun could explode a second
// time, the server's (which never grabs anyone) was still charging the first, and the
// finish died on `illegal_ability` — a player-reported bug on exactly the Silver Small's
// two explosion buttons. Same cost as v15: an invasion in flight at deploy time settles
// as stale_ruleset and pays nothing.
// 19: Explode / Explode Ver.2 now KILL the zombie that uses them. The blast still lands
// first (full 10× area hit and 3 s stun), then the performer is dealt its remaining Life
// and joins the raid's losses — a real price for the army's biggest single hit, and what
// "the zombie explodes" should have meant all along. Only Smalls carry the move and
// `tryResurrect` refuses Smalls, so the death is final. This changes who is standing for
// the rest of the fight, so a v18 client and a v19 Worker diverge from the first tap
// onward. Same cost as v15: an invasion in flight at deploy time settles as
// stale_ruleset and pays nothing.
// 20: Explode is a FUSE, not a swing. It can now be lit by any zombie that has reached
// the combat zone — no enemy has to be standing in front of it — and once lit the charge
// keeps burning down and detonates on schedule even into an empty field. Before this the
// gate was `state === "fight"`, which flips off in every gap between one enemy dying and
// the next walking on, so the move you most want to pre-time was the one you could not.
// Both halves move the client/server agreement: a tap that a v19 Worker REFUSES as
// `illegal_ability` a v20 client accepts, and a charge a v19 Worker freezes a v20 client
// pays off. Same cost as v15: an invasion in flight at deploy time settles as
// stale_ruleset and pays nothing.
// 21: Resurrect no longer refuses Small zombies, so an exploder can be brought back —
// and a revived zombie now comes back WHOLE, one-use moves included. Two corrections in
// one: the blanket `isSmall` refusal was read off a wrong annotation in
// ZOMBIE_ABILITIES_BINARY_AUDIT.md (it called `canRez`'s state-100 rejection "the
// mini-zombie case"; `-[ZombieActorSmall suicide:]` sets exactly state 100, so the source
// was refusing the SUICIDED zombie, not Smalls as a type) — which meant a Small cut down
// by an ordinary enemy could not be revived either, for no reason at all. And ZF2's
// refusal of the suicided zombie is DELIBERATELY not carried over: an exploder that a
// Garden holder brings back rejoins the queue its move is picked from. It rejoins at the
// BACK, though — `abilityRearms` outranks position in `activate` — so a second Explode
// spends a zombie that still has one instead of killing the same one twice while its
// squadmates stand there. All three change who is standing and who acts, so a v20 client
// and a v21 Worker diverge from the first revival. Same cost as v15: an invasion in
// flight at deploy time settles as stale_ruleset and pays nothing.
// 22: two changes, either of which alone would force the bump.
// (a) The Brain Ticket adds ELITE invasions (src/raid/eliteInvasion.ts) — an authorized
// launch may now pin a wave whose enemy str/con/dex, boss projectiles, boss specials and
// summoned wall are all multiplied by that raid's elite profile. A v21 Worker ignores
// `brainTicket` entirely, so it would pin the ordinary wave against a v22 client fighting
// the scaled one and diverge on the very first tick; `/raid/start` also gained a
// `no_brain_ticket` refusal a v21 client cannot interpret.
// (b) A KNOCKBACK enemy with nothing inside `engageDistance` now strikes the front-most
// zombie close enough to be hitting IT (BattleSim.playerInRange). Knockback shoves its
// victim 150 units back and re-slots it last, landing it inside the 220-deep band it
// still attacks from but far outside the enemy's 60-unit reach — so an enemy could clear
// its own melee range and then stand there being killed, punished for using its ability.
// This changes the transcript of every fight against a knockback unit from its first
// shove: Old McDonnell's Lumberjack and boss, and the Video Games knights, monsters and
// boss. Only those units, deliberately — handing the longer reach to every enemy also
// re-balances the raids that merely lose a target for a beat, and flips a recorded Circus
// victory in the server's fixtures into a defeat. It does make the ORDINARY Video Games
// invasion materially harder (measured difficulty 1.59 -> 2.11), which is the fix landing
// rather than a balance pass. Same cost as v15: an invasion in flight at deploy time
// settles as stale_ruleset and pays nothing.
// 23: the ZOMBIE FORMATION and KNOCKBACK, plus the alien boss's laser, are now the ones in
// the binary rather than this sim's approximations. Four transcript-changing pieces, any
// one of which forces the bump (see docs/mechanics/ZOMBIE_FORMATION_RECOVERED.md and
// ALIEN_RAID_RECOVERED.md):
// (a) FORMATION. `-[ZombieActor calculateDestinationPoint]` derives a zombie's slot from
// its index in `[fightMan zombies]`: depth band = index / FIVE (the same divisor the damage
// and cadence falloffs already used, where the layout used four), and the slot inside a band
// is its rank by BODY TYPE — Small, Headless, Girl, Regular, Large, Garden — each with its
// own standoff, so a light body plants closer to the enemy than a heavy one. Gardens take a
// further fixed setback. The old layout filled 4-deep columns in release order with the
// Headless sorted to the front; the new one changes who is standing where, and therefore who
// the enemy's front-most-target rule picks, from the first frame of every fight.
// (b) HEADLESS PROMOTION is now the source's repair rather than a standing sort: only when
// NO engaged Headless is in the front five is the last one pulled to index 0.
// (c) KNOCKBACK. `-[Actor damageIn:]` rolls `-(50 + arc4random() % 100)` at `force: 5.0`, and
// `movementUpdate:` SLIDES the victim there at force*60 — it is not the old fixed 150-unit
// teleport. For the 0.17-0.5 s the slide lasts the zombie neither walks nor fights and is not
// a melee target, because a live `knockBackPoint` makes `isInMeleeRange` false.
// (d) The alien boss's laser picks a RANDOM ENGAGED zombie (`shootBullet:from:`) instead of
// the rear-most deployed one, holds fire when nobody is engaged, flies at the recovered 180
// points/second instead of a guessed 900, and leaves from one of the saucer's two gun ports.
//
// (d2) SUPER ARMOUR. `cantInterrupt` in Attacks.json is carried by exactly four attacks —
// ZombieBash, ZombieBashV2, ZombieExplode, ZombieExplodeV2 — and `-[Actor fightAttack:]`
// turns it into `fightData.canInterrupt = NO` for that swing, which `damageIn:` checks before
// applying EITHER the stun or the knockback. So a zombie mid-Bash/Smash/Explode can no longer
// be shoved or stunned out of the move it spent a charge on. Previously nothing was immune.
// (e) BALANCE RE-FIT, forced by (c). The Video Games invasion is built out of knockback
// enemies, so it absorbs nearly all of the new shove: its measuring-stick difficulty goes
// 1.99 -> 2.38 ORDINARY. That is the ladder's top rung, and three elite profiles are pinned
// to it, so ELITE_PROFILES 3 / 5 / 6 are re-fitted x1.3 on each multiplier's distance from
// 1.0 (shape untouched) to hold the rungs and the top band. ELITE_PROFILES[9] is NOT
// touched: flattening it was tried and cannot buy back the winnability, because the problem
// was never its own multipliers. The balance suite's "maxed roster" stick also moves 2.2 ->
// 3.0, since at 2.2 it was consumed by the ORDINARY Video Games fight alone and so measured
// its own ceiling rather than the tuning. Same cost as v15: an invasion in flight at deploy
// time settles as stale_ruleset and pays nothing.
// 24: MINIS NO LONGER LEAD THE ROW. v23 brought over the binary's per-body standoff, in
// which the lightest body plants closest to the enemy — `Small: -15`, and the front-most
// slot of its band. Paired with this sim's front-most-target rule (`playerInRange` commits
// an enemy's whole output to the single nearest zombie), that made every Mini in the army
// the designated casualty of every fight, which is what players reported. A Mini now
// buckets and stands with Regular (so do the Cupid Gardens that bucket with Small), leaving
// the Headless as the one body that pushes to the front — its defining behaviour, and
// untouched here. Who stands where decides who the enemy hits, so the transcript diverges
// from the first frame of every fight with a Mini in the party. Narrowing the standoff
// spread also shortens BAND_ROW_DEPTH, which relaxes the in-row compression for every army.
// Same cost as v15: an invasion in flight at deploy time settles as stale_ruleset and pays
// nothing.
// 25: MUTATION VALUES. Four entries in the mutation CATALOG changed what they are worth,
// which changes the army a raid is fought with — `buildPlayerUnits` folds the mutation
// bonus in as a flat addition (v11), so a mutated party's str/dex/con differ from the
// first frame. Eyebiscus and Heartichoke also stopped RIDING a lower tier's bit and were
// appended as mutations of their own, so a unit of either species now carries a different
// mask entirely (upgraded on both sides inside makeOwned — see zombie/variantMutations,
// which is why the two simulations still agree). The four:
//   Eyebiscus    (new bit) +1 str, +2 dex — was Carrot-eyed's +1 dex
//   Heartichoke  (new bit) +5 con         — was Cauli-hair's +3 con, and in the BODY slot
//   Cauli-hair   +3 -> +4 con             — it was identical to Broccohair, six crop
//                                           levels earlier, and lost every Pot conflict
//   Pumpking     +3 -> +4 str             — it was identical to Garlichead, fourteen crop
//                                           levels earlier
// A fight ALREADY in flight replays from its pinned `config_json` and so is not affected
// by the numbers themselves; the bump is for the launch handshake, where a client holding
// the old catalog would otherwise build a different army than the Worker does. Same cost
// as v15: an invasion in flight at deploy time settles as stale_ruleset and pays nothing.
// 26: RESURRECT, brought back to what the binary actually does. Three changes, all in
// BattleSim, all of which move raid outcomes and so must be versioned:
//   * A revived zombie is ALIVE BUT SPENT. `-[ZombieActorGarden ressurectZombie:]`
//     (0x7d3c2-0x7d436) walks the revived actor's abilityList and hands every consumable
//     ability `setConsumed:YES`; `isUseable` (0x9cafc) then refuses it. So an exploder
//     pulled out of its own blast can NOT light a second fuse, and a revived Garden holder
//     can NOT pay the revive forward. It is unconditional — a one-use move the zombie never
//     got round to using is spent too. This retires the v21 re-arm divergence along with
//     `SimUnit.abilityRearms` and its back-of-the-queue tiebreak, which existed only to
//     make the re-arm survivable.
//   * Resurrect now draws from a CORPSE BACKLOG. `-[ZombieActor fightUpdate:]` (0x4d406)
//     appends the dead to `ZFFightMan.defeatedZombies`, which nothing drains but a revival,
//     and the Garden polls `canRez` against it from its own update. The old model fired at
//     the instant of death and lost the corpse if no holder was deployed yet; a holder that
//     arrives later now still brings that casualty back. Target is the most recent corpse.
//   * Resurrect pre-empts Heal on a holder that carries both, matching the single shared
//     cast slot and the `canRez`-before-`canHeal` order at 0x7c0a8.
// Same cost as v15: an invasion in flight at deploy time settles as stale_ruleset and pays
// nothing. In-flight checkpoints are safe — a session pinned to 25 is rejected outright,
// so no pre-backlog snapshot is ever fed to this code.
// 27: THE ALIEN RAID, run against the binary a second time after a tester's report. Full
// disassembly in docs/mechanics/ALIEN_RAID_RECOVERED.md §7. Three of the fixes move raid
// outcomes and so must be versioned:
//   * ZOMBIES VS ALIENS IS A SWARM. `-[ZFFightMan spawnEnemyIn:]` fills a five-slot
//     `enemySlots` array beside the one "current" enemy — six at once — and `spawnTimer`
//     seeds to 10 s on stage 6 and 3600 s everywhere else, so the alien raid is the only
//     one whose slots are ever filled. The other ten stay one-at-a-time, unchanged.
//   * A LANDED BOSS HAS NO ACTIONS. `-[CivilianActorFight bossUpdate:]` only rolls an
//     action in state 19, and a boss that has finished its descent is in state 9 — below
//     the 15..27 window — so it drops through to `civilianUpdate` and just swings. This
//     used to be enforced for throws and walls only, which left Zedzox casting turnZombie
//     and the alien boss firing its laser for the whole ground phase.
//   * `summonBoss` ABDUCTS HUMANS. `bossSummonList` is seeded with four of them and
//     refilled by a five-way roll on every cast, so it never runs dry; the real limit is
//     `allowedToSummonBoss` refusing a second while the first still lives. It replaces a
//     cap of three copies of the wave's own minion, and the abductee is off-budget.
//   * AN ATTACK'S EFFECTS LAND AT ITS OWN FREQUENCY. A unit rolls ONE entry out of its
//     `attacks` list per swing and applies that entry's flags, so knockback and stun
//     belong to the entry that carries them, not to the unit. Collapsing the list to a
//     boolean gave every swing the rarest entry's effects — the Lumberjack's shove lives
//     on a 10 %-frequency special and he was shoving on all 100 %. Also moves the Lawyers
//     boss's stun (40 %) and the Special/TreeWorld/Valentine's minions 2 and 3 (50 %);
//     every other carrier is already at 100 % and is unchanged.
// Two data changes ride along, both playtest verdicts rather than recovered values, and
// both recorded where a regeneration cannot undo them (tools/prep_raids.py UNIT_OVERRIDES,
// BattleSim SUMMON_SPAWN_X): the alien minion's str 6 -> 5 (4 was tried first and read as
// too soft), because the recovered swarm delivers the authored number six times over onto
// one zombie; and the abductee's landing point moved from the stage's arithmetic centre
// onto the scorch mark it is visibly beamed onto. A later playtest also moved the two
// LINES both armies stand on — ENEMY_HOLD_X 915 -> 940 (the zombies' front rank follows it)
// and the Garden healers off a relative setback onto a fixed station at 3/10 of the stage
// (GARDEN_STATION_X) — which changes who is in range of what from the first frame.
// ELITE_PROFILES 6 and 9 are re-fitted in the same change — both raids' difficulty moved
// under the rules above, and the profiles are pinned to a measured ladder.
// Same cost as v15: an invasion in flight at deploy time settles as stale_ruleset and pays
// nothing. The v26 checkpoint fields it retires (`summonsLeft`) are read defensively in
// BattleSim.restore, but a session pinned to 26 is rejected at the handshake anyway.
// v28 — EPIC BOSS RETUNE, two coupled edits in tools/prep_all_epic_bosses.py, mirrored
// into every epic catalog:
//   * the attempt window (EPIC_BOSS_FIGHT_MS) 30 s -> 60 s, and
//   * every rung of EPIC_BOSS_DAMAGE scaled by 0.8 (the ramp's SHAPE is unchanged, so
//     "higher unlock, higher damage" still holds exactly).
// Epic fights are server-replayed through this module and the window is the fight's
// deadline, so a transcript recorded under 30 s does not replay under 60 s.
//
// A BALANCE change, not a mechanics one — no rule here moved. Zombies still enter one at
// a time every CHARGE_MS, which is precisely why the window is load-bearing: it decides
// how much of the army ever reaches the boss (6 of 20 at 30 s, 13 at 60 s), so damage per
// attempt is super-linear in it and a 20-rung ladder cost 135 attempts for an ordinary
// army. Cutting that to roughly a third was the point. The second effect is that the
// per-boss ramp finally becomes legible — it was worth about one zombie across the whole
// ladder at 30 s — and the 0.8x scale is what keeps that from overshooting into
// "own the one right tank or do not play".
// Same cost as every bump: an epic attempt in flight at deploy settles as stale_ruleset.
//
// v29 — EPIC BOSS DAMAGE COMPOUNDS 5% PER RUNG (epicBossDamage in epicBoss/catalog.ts).
// Rung 1 keeps its authored value, so the entry fight of every event is unchanged; the top
// of a ten-rung ladder now hits 1.05^9 = 1.55x. Both the client sim and this module's
// replay read the same helper, so a fight recorded on rung N replays at rung N's damage.
//
// WHY. Play-tested: a maxed army cleared Loco Locust — the hardest event in the game — in
// 11 attempts without losing a single zombie, taking the top rung in two. HP could not fix
// that. HP only buys attempts (the fight is capped and damage carries over), so a ladder
// tuned by HP alone is walkable by any army with enough patience, which is precisely what
// an endgame event should not be. Damage is regressive by design here: it costs a weak
// roster far more than a developed one, and that IS the gate. The bounding rule is
// unchanged and still holds at the new top-rung values — see epicBoss/combat.test.ts.
//
// v30 COMBAT POSITIONING AND EFFECT-FREQUENCY PASS. Production is already pinned to v29,
// so this deterministic batch needs its own version. It changes enemy/front-line and
// Garden support positions, makes alien abductees stationary mid-field blockers, and
// makes knockback/stun respect authored attack-entry frequency instead of every swing.
//
// The same bump covers MINI BUDDY's window. The move is loaded onto a Large while it
// stands in the deployment slot, and
// `readyToActivate` also accepted one still queued at the back ("waiting"), which is not a
// display detail: the button armed from the first frame of the fight and a tap loaded the
// mini onto whichever carrier was furthest right, deployment slot or not. It now requires
// the carrier to have REACHED the slot, which is a tap the sim used to accept and now
// refuses. The finish path drops a refused ability rather than failing (see
// `advanceRaidSegment`), so the two simulations would have settled different fights
// instead of erroring — which is exactly why this needs the bump rather than a quiet fix.
// v31 ZEDZOX'S TWO SPECIALS. Both change the Video Games transcript from the boss's first
// action, and both add a transcribed tap, so the bump is forced twice over.
//
//   * `turnZombie` CONVERTS instead of deleting. It used to be modelled as
//     `dealDamage(victim, victim.hp)`: your front zombie evaporated where it stood, with
//     no projectile, no animation and no attacker within reach, and went home a permanent
//     casualty. That is the "zombies keep dying suddenly for no reason" players reported
//     on this invasion, and it was never what the action does — the source name, the wiki
//     text, and an authored-but-never-spawned `VideoGameStageZombieActor` (con 10000, its
//     own idle/attack frames, listed in no stage table) all say convert. The zombie is now
//     carried out of the fight as `taken` — alive, a survivor, NOT a loss — and a pixel
//     zombie stands up mid-lane wearing its identity. Twenty taps break it open and hand
//     the zombie back (`turnedTap`). A converted body is excluded from the win condition:
//     at a million hit points a fight that had to kill it would run to the cap every time.
//   * `pixelFire` BURNS. Recovered, it lasts exactly one frame — `setOnFire` parks the
//     zombie's destination on its own position, so the burning state ticks once and
//     leaves, making the boss's headline special worth about two damage. It now burns for
//     PIXEL_FIRE_BURN_MS at the recovered 5 %/s while the zombie panics on the spot, and
//     the player can smother it with a tap (`fireTap`). A DELIBERATE divergence from
//     ENEMY_DAMAGE_RECOVERED.md, which the doc now records as such.
//
// Both taps are transcribed for the reason `wallTap` is (v14): they move the SERVER's
// simulation too, and an untranscribed one puts the two permanently out of step.
//
// The same bump covers an ELITE RE-FIT that the conversion forces. ELITE_PROFILES 3/4/5/6
// and 9 all move, so every elite transcript on those five raids changes. The old table put
// the Robots, the Aliens and the Video Games in one shared top BAND, because raid 9's
// ordinary fight measured 2.11-2.72 on the balance stick and there was no headroom above it
// to ramp into — and raid 9's own profile was kept deliberately tiny for the same reason,
// so a Brain Ticket there bought the brains rather than a different fight. That difficulty
// was the instant kill. With it gone the ordinary fight measures 1.33, and the five late
// invasions are re-fitted as a smooth RAMP in ladder order instead: Pirates 1.50, Ninjas
// 1.67, Robots 1.82, Aliens 2.04, Video Games 2.21. Each profile keeps its SHAPE — every
// multiplier's distance from 1.0 is scaled by one factor per raid — so no raid's character
// changes, only where it sits. See eliteInvasion.ts.
//
// Same cost as every bump: an invasion in flight at deploy time settles as stale_ruleset
// and pays nothing.
//
// v32 — MINI BUDDY RAMS TO CONTACT, on a player report. The move is "the brute runs forward
// with the mini aboard and stuns what it HITS", and it charged to the carrier's own
// formation SLOT instead. A Large's slot is the furthest back of any body type (v23 gave
// each body its own standoff), so with a real army the charge stopped short and the stun
// paid out at range — measured: the carrier halted 72 units behind its own front rank and
// stunned a knight 162 units away. A carrier with a passenger now drives at the enemy line
// and dismounts on contact, with the old arrival-at-slot test kept only as a backstop for a
// target that dies mid-charge.
//
// This wanted to ride along on v31 above and CANNOT, which is worth spelling out because
// the mistake is invisible: 31 was already deployed — pushed to Pages and served by the
// live Worker — by the time the ram was fixed. `session.ruleset_version !== VERSION` at
// /raid/finish is the only guard there is, so leaving the number alone does not mean "no
// bump", it means every session started before the deploy replays under rules it was not
// played under, and settles as a disagreement rather than as stale_ruleset. A transcript
// change gets its own number the moment the previous one is live, however small it is.
// v33 — A BLOCKER ONLY STOPS WHAT WAS WALKING PAST IT. An alien abductee is beamed into
// the middle of the lane and treated as a roadblock: zombies short of it stop and fight it
// (see wallInWay / SUMMON_SPAWN_X). "Short of it" was read as pure x, which swept in the
// Garden zombies — they hold at a FIXED station (GARDEN_STATION_X) far behind the front
// line and behind every blocker, so they were counted as blocked by something they can
// never walk to, never reach and never break. Both their heal timers and Resurrect were
// gated on that, so an abduction stopped the army's healing outright for as long as the
// abductee lived, and the alien boss re-summons the moment one dies. Same for the Ninja
// and Robot bosses' WALL, which spawns at supportX — also ahead of the station.
//
// The blocker now only intercepts a unit whose own destination lies beyond it, which is
// exactly the test the march already applied when clamping `destinationX`. Every zombie
// walking to the LINE is still stopped and still fights the blocker; only units already
// standing still, short of it, are let alone. Measured: no ordinary formation slot falls
// behind either blocker AND inside the combat zone, so the Garden zombies are the only
// units whose behaviour moves.
//
// Transcript-changing on the alien, Ninja and Robot invasions, hence the bump. Same cost
// as every bump: a fight in flight at deploy time settles as stale_ruleset and pays
// nothing.
// v34 — BOSS PROJECTILES SCALE WITH THE FIGHT. The authored throw damage is flat chip
// applied verbatim (`ZFFightPhysics throwProjectile:` — see BattleSim), and against
// `con x 100` hit points it had stopped being a mechanic: the Pirate boss lobbed 12.5/25/50
// once every EIGHT seconds at an army it unlocks for at level 21, and measured over a whole
// invasion its throws took 0% off a lone Garden healer — the very unit the lob is aimed at
// (`throwTarget` picks the rear-most zombie, which is the Garden support station). Lawyers
// managed 1%, Ninjas 37%, Robots 47%.
//
// Throw damage is now re-based onto the raid's own rung (RaidCatalog.fightScaledThrow),
// keeping every boss's authored SHAPE — the light/medium/heavy split, each option's
// frequency, the authored duds and the raid's own cadence — and fitting only the magnitude
// to one yardstick: FIFTEEN SECONDS of a boss holding its throws on one target must kill the
// healer a player on that rung would actually own (the most recently PURCHASABLE Garden
// zombie, gold ladder only), with no second healer supporting it. Measured after: nine of the
// ten throwing invasions take that healer from full to dead, the Robots reach 99% (their boss
// abandons the perch mid-fight and stops throwing — see projectileScale.test.ts), and no
// fight that was winnable on the elite balance stick became unwinnable. The floor never
// lowers an authored value, so the alien laser's flat 200 and Zedzox's flat 100s — the
// hardest-hitting authored throw in the game — stand exactly as the binary has them.
//
// Two things ride the same version because they are the same change:
//
//   * OLD McDONNELL'S IS FITTED TO A DPS BAND, not to the flat window. His is the one raid
//     whose throw cadence carries meaning — the ladder speeds up as it climbs, and the first
//     two clears are eased on top of that — and a fixed time-to-kill made all nine
//     combinations land on exactly 16.7 dmg/s, cancelling both ramps. Fitted to a band, the
//     slowest fight the game can present (the opening armed stage, first clear, the one
//     fight `minArmyFor` still lets a player launch with a SINGLE zombie) throws at 12 dmg/s
//     and the fastest at 20.
//   * THE ELITE PROFILES ARE RE-FITTED. `throwDamage` multiplies the ordinary throw, so
//     every Brain Ticket fight would otherwise have charged the rebalance twice — elite
//     Circus measured 343 dmg/s, deleting the healer it aims at in six tenths of a second.
//     Each profile's throw is now a step over the REBALANCED throw, in a 2x-4x band, and the
//     Circus (whose boss has no action but the throw, so the projectile was carrying real
//     difficulty rather than only looking absurd) takes the budget back in str and con to
//     hold the rung it is fitted to. See eliteInvasion.ts.
//
// Transcript-changing on every invasion whose boss throws (all but the Aliens), and on every
// elite fight, hence the bump. Same cost as every bump: an invasion in flight at deploy time
// settles as stale_ruleset and pays nothing.
// v35 — A REINFORCEMENT NO LONGER OPENS A HOLE IN THE LINE. Reported as the enemy
// stopping mid-fight whenever a Regular or a Headless was sent out, and staying stopped
// until that zombie had walked all the way up and taken the front slot.
//
// The row hangs off its front-most member's body standoff (`assignFormation`), and it was
// re-anchored the instant a lighter body was RELEASED rather than when it arrived. So the
// zombie already toe-to-toe with the wave stepped 32 units backwards to make room for one
// still three seconds of walking away — out of `engageDistance`, with nothing else in the
// enemy's reach behind it. Measured on a two-zombie fight: 3.3 seconds of a 8-second
// window with the enemy holding, and because an enemy with no target re-arms its attack
// clock every idle tick, the swings lost are worse than the gap. The binary has no such
// transient: its geometry counts the units BEHIND you (`+5*(n-1-slot)`), so joining a row
// never moves anyone back.
//
// The row now anchors on the front-most member that has actually reached the line, and a
// newcomer that outranks everyone standing walks to the line rather than past it. The
// formation the army settles into is unchanged — the Headless still leads and the heavier
// body still gives way — it just happens on the frame the newcomer arrives, with that
// newcomer in contact, so there is no moment where nobody is.
//
// Transcript-changing on every invasion (any fight where a second zombie is released
// while the first is engaged), hence the bump. Same cost as every bump: an invasion in
// flight at deploy time settles as stale_ruleset and pays nothing.
// v36 — TWO CHANGES, EITHER OF WHICH FORCES THE BUMP.
// (a) MINI BUDDY'S WINDOW IS ANY TIME BEFORE THE CARRIER HAS DEPLOYED — a Large still
// queued at the back or out being deployed both take the mount (BattleSim.canTakeMini).
// This deliberately reverts the charge-slot-only narrowing: that window was a few
// seconds per fight, easy to miss outright, and a Large that deployed un-mounted had
// spent the army's one shot at the move. A tap a v35 Worker refuses as `illegal_ability`
// (the Large still "waiting", or walking out) a v36 client accepts, and the mount
// changes who is standing where from that tick on.
// (b) A CONVERTED ZOMBIE GIVES UP ITS FORMATION SLOT (BattleSim.armyOrder now tests
// `taken`). Reported from the Video Games invasion as "the enemies stop attacking when
// my headless zombie becomes the pixelated zombie": the victim of `turnZombie` keeps
// whatever state it was in, so it kept its slot, and a Headless leads its row from the
// FRONT — the ghost went on anchoring the line it was no longer standing in. The
// survivors re-slotted behind it, one body-standoff short of the wave's 60-unit reach,
// and an enemy with no target holds and re-arms its attack clock every idle tick, so the
// wave stood there swinging at nothing for the rest of the fight (the army, whose combat
// band is 220 deep, kept hitting back — a free win every time Zedzox landed the move
// that is supposed to hurt most). Transcript-changing on every Video Games fight from
// the first conversion onward; the crab's `taken` is client-only, so no other invasion
// moves. Same cost as every bump: an invasion in flight at deploy time settles as
// stale_ruleset and pays nothing.
// v37 — MINI BUDDY PICKS ITS CARRIER IN DEPLOY ORDER. The mount went to whichever
// eligible brute `outranks` put first, and `outranks` means front-most x. Every eligible
// carrier is by definition still un-deployed, and an un-deployed zombie's x is
// `clusterHome` scatter plus an idle shuffle that re-rolls every 2.6-4.8 s — so with more
// than one brute in the party the mount landed on an arbitrary one, and on a DIFFERENT one
// depending on where in the shuffle cycle the tap arrived. The carrier is now the brute
// that will deploy next (`deployRank`), which is the pairing the player is watching when
// they tap. The mini half already resolved to the same unit (the queue is only ever drained
// from the front) and now says so explicitly. The window is unchanged — still any time
// before the carrier has deployed (v36), and still nothing that has already deployed.
// Transcript-changing on any fight with two or more eligible brutes, hence the bump. Same
// cost as every bump: an invasion in flight at deploy time settles as stale_ruleset and
// pays nothing.
// v38 — TWO PIRATE-RAID CHANGES, both transcript-changing from the first contact.
// (a) PROTECT NO LONGER SKIPS HEADLESS. The aura's damage reduction was gated
// `group === "Headless" ? 0 : protect × 0.20` at BOTH sites that compute it
// (CombatEngine build + BattleSim.refreshTeamAuras), so the game's TANK group was the
// only one that could not be shielded — and Protect is a HEADLESS ability, so it skipped
// exactly the body type that carries it. Nothing in the recovered notes justifies that.
// Every zombie now takes the aura, with one rule kept from the old behaviour: a carrier
// does not shield ITSELF, only the rest of the line (`combatStats.protectReduction`, now
// the single source both sites read). So a lone carrier still sits at zero — which is
// what the exclusion was clumsily encoding — while a real Headless line protects each of
// its members with every other carrier's share, up to the same 0.95 cap. Measured: a
// realistic mixed 16-party fields three Headless, so each takes 0.40 and Arrrnold's 5000
// lands as 3000 — survivable outright by a master Bombie's 4084.
// (b) THE DREAD PIRATE ARRRNOLD MIRRORS HIS OPPONENT'S ATTACK SPEED, as the Scallywag
// already does (`mirroredAttackIntervalSec`, max(0.5, opponentInterval²/0.8) — the boss's
// divisor is his own from v44 down). The
// binary reaches that override through the Scallywag class alone, so this half is a
// DELIBERATE DIVERGENCE — see combatStats.PIRATE_BOSS_KEY for the reasoning. It exists
// because his authored 5000-damage slam is larger than the max hit points of every
// zombie in the game (best in roster: 5513), so con buys nothing against him and the
// one-shot latch made every body die on exactly his second swing. Keying his clock to
// the front zombie's gives the matchup a dial: a slow Headless line (1.6 s) holds him to
// 3.2 s, slower than his authored 2.5 s, while a fast front line drives him toward the
// 0.5 s floor. Headless already has front priority, so the counter-play is reachable.
// Measured on a 16-strong master army at levels 21/30/45: mixed party unchanged at 15/16
// survivors, all-Headless 11/16 → 16/16, no-Headless 12/16 → 11/16. No win/loss flipped,
// and the epic-boss bounding rule (src/epicBoss/combat.test.ts) is untouched, because the
// self-shield is what would have moved it.
// Same cost as every bump: an invasion in flight at deploy time settles as stale_ruleset
// and pays nothing.
// v39 — A HELD THROW WINDS UP BEFORE IT RELEASES. Player report: "sometimes bosses don't
// play the animation for throwing objects." The throw animation is a 550 ms arm-swing the
// renderer maps over the last THROW_WINDUP_MS of the boss's action cooldown
// (BattleSim.bossThrowSwing) — but a throw that came due while no zombie was in the lane
// pinned its timer at ZERO and held ("hold the slot until someone is in the lane"), so the
// projectile launched on the very tick a target first appeared, with the swing helper
// having returned "arm at rest" for every preceding frame. Three player-visible cases, all
// the same tick: the FIRST throw of every fight (the action clock starts at 0, faithful to
// `bossActionCooldownTimer`, and nobody is deployed at t=0, so the opening throw fired the
// instant the first zombie walked out), every throw pending across a line wipe, and a
// wind-up whose last target died mid-swing (the arm snapped back to rest, then fired
// instantly on the next arrival).
//
// A waiting throw now PARKS its timer at THROW_WINDUP_MS instead of zero, re-parking every
// tick the lane stays empty (checked before the decrement, so a lane that empties
// mid-wind-up re-parks too). The moment a target enters the lane the timer runs the full
// window down to release — the exact window bossThrowSwing animates over, read from the
// same constant — so a launch with zero telegraph frames is structurally impossible.
//
// Transcript-changing on every throwing invasion (all but the Aliens): each held throw —
// which is at least the first throw of every fight — releases THROW_WINDUP_MS later than
// v38 rolled it, and every subsequent action inherits the shift. The boss's damage output
// only ever drops (throws lost to the added delay, none gained), so no fight winnable on
// v38 becomes unwinnable. Same cost as every bump: an invasion in flight at deploy time
// settles as stale_ruleset and pays nothing.
// v40 — TWO ENGAGEMENT FIXES, both surfaced by the first friend-invasion playtests but
// applying to every fight.
// (a) A GARDEN ZOMBIE THAT CANNOT HEAL FIGHTS IN THE LINE. `isGarden` used to mean the
// body type, and the body type alone bought the whole support treatment: deploy-last,
// pinned at GARDEN_STATION_X (outside the combat zone, outside every enemy's reach),
// boss throws lobbed at it. A Garden zombie whose owner has not unlocked a healing
// ability — heal is the FIFTH tier-1 unlock, so early accounts field plenty — therefore
// stood at the station doing literally nothing, and an army whose last survivor was one
// soft-locked the fight into the four-minute cap. `isGarden` is now set by
// buildPlayerUnits only when the unit actually carries heal / healAOE / ressurect;
// without one it deploys in order, takes a real slot (rear of its band — bodyOf still
// ranks the Garden body last), and swings like everyone else.
// (b) AN ENEMY BEING HIT BY A STANDING FRONT ROW FIGHTS BACK. `playerInRange` returned
// null whenever the melee band was empty, and v36 gave only KNOCKBACK enemies the
// reach-of-last-resort because only they could empty their own range. But the melee
// band also empties when the front SLOT is merely reserved: a Headless walking to the
// promotion slot (or a line re-slotted by a garden reshuffle) holds slot 0 while the
// rest of the row STANDS a row-depth back — inside the combat zone, hitting the enemy
// every swing — and the enemy stood there taking it with no target ("enemies not
// attacking despite zombies being in front of them"). A LINE enemy (not a turned pixel
// zombie, a beamed-in abductee, or a wall — those stand mid-lane and the reach would
// let them shred the army from behind: measured +35% on the ordinary Video Games p*,
// almost entirely the turned unit) with nobody in melee range now strikes the
// front-most FRONT-BAND zombie standing at its slot. Zombies mid-walk stay
// untargetable exactly as before — a line re-forming after a death, a burn or a
// conversion still walks in unpunished — so the change closes only the windows where
// a STANDING row was hitting a contractually blind enemy. Knockback enemies keep their
// broader v36 reach unchanged. Measured on the balance stick: every raid within
// +3-9% of v39 (Pirates and Video Games elites the high end), ramp order intact, and
// the elite profiles did not need to move — the balance suite passes on the same
// numbers. Both halves make fights no easier; a rare v39-marginal win may become a
// loss. Same cost as every bump: an invasion in flight at deploy time settles as
// stale_ruleset and pays nothing.
// v41 — THE PvP DEFENSE FORMATION, and the two things it needed from the sim. Only a
// friend invasion fought in "formation" defense mode is affected; every raid transcript
// is byte-identical, which is what the optional-field gating below buys and what the
// raid suites prove.
// (a) AUTHORED STATIONS AND ARRIVALS. A defender may now carry `stationX`/`stationY`
// (walk here and stand, instead of holding at the shared ENEMY_HOLD_X doorway) and
// `deployAtMs` (walk on when my own clock says so, ignoring the wave's drip budget
// entirely — such a unit neither counts toward `activeTarget` nor competes for it).
// That is what lets a farm defend itself as a FORMATION — a Headless tank holding the
// front at 820, the brute and mini behind it at 890, the line arriving as
// reinforcements — rather than as a wave trickling out of a barn three at a time.
// (b) DEFENDERS KEEP THE ABILITIES THAT RUN THEMSELVES. `toSim` no longer force-strips
// the enemy ability list (every raid enemy is authored with `abilities: []`, so raids
// do not move), and `stepHealing` runs a second pass over the enemy roster. A defending
// Garden zombie therefore HEALS, which it never did: PvP stripped every ability as
// "nobody is home to tap them", but heal needs nobody. Measured before the fix — giving
// the defense a healer made it lose 7 s FASTER, because the slot cost it a fighter and
// bought nothing. `ressurect` is deliberately still stripped on defense: it reads the
// player-side corpse backlog and a defender backlog is its own piece of work.
// A support defender left alone at the back also drops its station and walks up to the
// ordinary doorway, so a won-on-points defense ends in a fight rather than idling into
// the four-minute cap.
// Same cost as every bump: an invasion in flight at deploy time settles as
// stale_ruleset and pays nothing, and stored PvP replays recorded under 40 stop being
// watchable (the 10-per-role window washes that out within a few fights).
// v42 — THE MINI IS THE AMMUNITION, NOT A DEFENDER. In formation mode the defense's
// Small zombie no longer starts on the field: it carries `deployWithBoss` and waits
// off-field while the brute lobs it, taking the field only when the brute climbs down
// and brings it along. It is excluded from the "normals left" test that holds the boss
// on its perch (counting it there would deadlock — the descent is the very thing that
// releases it), from the wave pick, and from the army's front-line anchor while it
// waits. A defense with no brute is unaffected: with nothing to throw it, its mini
// deploys normally, or it would wait for a descent that never comes.
// The line reinforcement beat drops 15 s -> 5 s (PVP_DEFENSE_DRIP_MS), so a formation
// defense puts its Regular and Girl on the ground at 5 s and 10 s instead of 15 s and
// 30 s. Measured as the strongest available dial and the only one that answers an
// attacking army built to out-LAST a defense rather than out-damage it.
// The brute also comes DOWN sooner: it leaves the perch once no non-healer defender is
// standing on the ground, rather than waiting for every last defender (healer included)
// to die. Queued reinforcements do not hold it up, so killing the tank before the drip
// lands earns the brute early. Measured: descent moves 33.0 s -> 24.5 s on the pinned
// fight. Gated on the boss carrying defenseRole "brute", so a raid boss is untouched.
// The brute's throw also now pays BOTH zombies' swings (brute + mini) rather than the
// mini's alone: the brute supplies the arm, the mini the teeth. That is a fight-damage
// change on every formation invasion, which is the other half of why this bump exists.
// Raids are untouched again — `deployWithBoss` is absent on every authored enemy, and
// no raid boss's throw goes through pvpBossThrow.
// v43 — THE WALKING LASER, ON BOTH SIDES.
// (a) THE BOLT PAYS DOUBLE. `laserBeam`/`zomBeam` bolts were ground truth's
// "10 % of Power", which (power = str x 10) made one bolt worth exactly the firer's raw
// strength — 8 damage on the tier-3 Regular that first earns the beam, against 84 for the
// same zombie's ordinary swing. The bolt now pays 20 % of Power, twice the binary's
// (combatStats.laserHitDamage). Strength remains the only input and the firing CADENCE is
// untouched ground truth (attackSpeed/3, and /6 for the Ver.2 upgrade), so dex still
// decides how often the beam fires and still has no say in how hard one bolt lands.
// Measured against melee: the beam goes from 0.30x a front-rank zombie's own melee DPS to
// 0.60x at T3, and 0.60x to 1.20x at T4.
// This makes fights strictly EASIER for any army carrying a laser: a deliberate balance
// change, not a fix. Armies with no laser zombie replay byte-identically, and the step is
// small enough that every elite profile held its fitted rung (eliteInvasion.balance.test).
//
// (b) AND THE DEFENDER GETS ONE TOO — PvP only. The beam was the single ability a defender
// could never have: `pvp.toEnemyCopy` stripped it, and `stepLaser` runs from the zombie walk
// step, which a defender stood on an authored station never reaches. So every player-side
// damage change landed on the attacking side alone and tilted the mode a little further.
// `laserBeam`/`zomBeam` now survive into a FORMATION defense (PVP_DEFENSE_PASSIVE_ABILITIES,
// the same 'nobody has to tap it' test heal passes), fired by BattleSim.stepDefenderLaser on
// the mirror-image trigger: an attacker shoots while IT walks in, a defender shoots while
// THEY do. Same bolt, same clock, through dealEnemyDamage so Protect/Block/the one-shot
// floor all apply. Measured, break-even defense multiplier on the pinned mirror: 1.125
// before this ruleset, 1.175 with the damage buff alone, 1.101 with the defender's beam in.
// Raids are untouched: every authored enemy carries `abilities: []` (a converted pixel
// zombie included), so laserInterval returns 0 and the new call is a no-op. Classic PvP
// defenses are untouched too — they still clear every ability. Stored FORMATION replays
// recorded under 42 stop being watchable; the 10-per-role window washes that out in a few
// fights, the same as at v41.
// Same cost as every bump: an invasion in flight at deploy time settles as stale_ruleset
// and pays nothing.
// v44 — ARRRNOLD IS PRICED ON THE BODY IN FRONT OF HIM. He keeps the v38 mirror, but
// none of the Scallywag's three constants: not its divisor, not its 0.5 s floor, and not
// — the part that actually changes the fight — the thing it reads about its opponent.
//
// The minion mirrors the zombie's CURRENT cycle, which is recovered ground truth and
// stays exactly as it is. Applying that same reading to the boss made his slam get
// FASTER as the player's army got better: veterancy is +5% dex a rank, the level ramp and
// speed abilities add more, and the three dex mutations add +5 FLAT between them — every
// one of those shortens the zombie's cycle, which the square then shortens again. A fresh
// Headless bought him down to a 5 s slam; the same Headless at Master pulled him back up
// to 3.2 s. The mutations are the violent term, and they are also why this was worse for
// every OTHER body than for the counter-play one: a Headless cannot wear them at all
// (makeOwned strips them by body type), but a Large carrying all three goes from a
// 1.538 s cycle to 0.317 s, which under the old reading put Arrrnold on the Scallywag's
// 0.5 s floor — a 5000-damage one-shot twice a second. Since the slam is a one-hit kill
// on every body in the roster (5000 damage against a 5513 best-in-roster max HP), that
// meant progression bought a strictly worse matchup, and the counter-play the raid states
// out loud — "pirates clobber anything that moves too fast" — was something the player
// could not actually hold on to.
//
// He now reads the zombie's SPECIES BASE cycle: 2 s / catalog dex, with no veterancy,
// mutation, level ramp, ability buff or lineup band on it (CombatUnit.speciesCycleMs, set
// once by buildPlayerUnits from the pre-mutation, pre-scale dex; the server rebuilds the
// same field from the pinned party, so nothing new goes over the wire). What decides his
// pace is therefore WHICH BODY leads the line, and nothing else.
//
// The curve is `speciesCycle² / PIRATE_BOSS_MIRROR_DIVISOR`, on a divisor of 2² / 6.5
// ≈ 0.6154 derived from the Headless tuning point rather than authored, floored at
// PIRATE_BOSS_MIN_SLAM_SEC = 1.25 s. The floor is his own and much higher than the
// minion's 0.5 s: at one-shot damage, half a second between slams is not a fight. It
// binds from a 0.877 s species cycle (catalog dex 2.28) down.
//
// Read the result per CATALOG ENTRY, not per family. Two families are uniform and four
// are not, and that difference is the whole reason the counter-play works (measured over
// all 96 entries carrying a group and a dex):
//
//   family     n   catalog dex   slam            at the 1.25 s floor
//   Headless   7   1.0           6.50 s          0/7    <- uniform: the counter-play
//   Large      8   1.3           3.85 s          0/8    <- uniform
//   Garden     8   2.0 - 3.0     1.62 s - floor  2/8
//   Female    13   2 - 8         1.62 s - floor  12/13
//   Regular   54   1 - 8         6.50 s - floor  24/54  <- the whole span, see below
//   Small      5   4.0 - 4.4     floor           5/5
//
// Regular spans the entire range because the family holds both the mainline ladder and
// the named specials. The ladder itself is nearly flat — Tier 1 through Tier 4 and every
// crop variant are dex 2.0 (1.62 s), the Tier 5s dex 2.1 (1.47 s) — so ORDINARY
// progression barely moves him, which is the important half. The outliers are named
// zombies: Zombeach Bum is dex 1 and holds him at 6.50 s exactly like a Headless, while
// Ninjombie, Bandido, Vagabond and the rest of the fast specials sit on the floor. Zula
// Girl is the same story in the Female column (dex 2, 1.62 s, against a family that is
// otherwise floored). So a player CAN hand him a faster clock — by fielding a different,
// faster BODY, never by upgrading the one they have.
//
// Headless keeps front priority, so the counter-play is reachable, unmissable, and — the
// point of the change — permanent: all seven Headless entries are dex 1, so it holds
// whichever one is fielded and at whatever rank, and no upgrade to that zombie can undo
// it. Precisely: it is body CHOICE that is still live, not body PROGRESS.
//
// The Scallywags in that same wave still mirror effective speed, so the
// raid's "too fast" rule keeps its teeth against a decked-out army; it is now the minions
// that enforce it rather than the one-shot boss.
//
// Transcript-changing from the boss's first swing on every Pirates invasion; no other raid
// fields a mirroring enemy and no PvP defense can, so every other transcript is
// byte-identical. Measured on the balance stick (16-strong, front unit a Headless T4 —
// effective cycle 1.6 s, species cycle 2.0 s) at power 1/1.5/2/3, ordinary and elite: the
// boss lands roughly half the slams he used to (6->3 at power 1, 15->9 on the power-2
// elite, 6->3 on the power-3 elite), which is worth ONE extra survivor at three of the
// eight rungs and nothing at the other five. No win or loss flipped: weakest-winning-army
// is 0.451 ordinary / 1.581 elite before and after, to three decimals. His melee was
// always a small share of a fight the Scallywags do most of the killing in — the change is
// to the pacing of the one attack that one-shots, not to the raid's difficulty.
// The old reading is visible in that same trace: on the power-2 elite the v43 boss ran
// 3.25 s -> 2.6 s -> 0.75 s -> 2.55 s as the front slot changed hands, the 0.75 s coming
// from a fast Regular stepping up after the Headless fell. Under v44 the same fight reads
// 6.5 s while the Headless holds. Same cost as every bump: an invasion in flight at deploy
// time settles as stale_ruleset and pays nothing.
//
// v45 — three fixes to what happens AFTER a zombie is put back on the lane, two of them
// on Zombies vs Aliens. Reported together; they share the one code path (`resurrect`)
// twice over.
//
//  1. A REVIVED ZOMBIE KEEPS ITS RANK. `resurrect` used to hand the zombie a fresh
//     `formOrder` off `releaseSeq`, dropping it to the tail of the deployed block — the
//     same thing knockback, the crab and the trapeze do. Those three are SHOVES: the row
//     behind has closed over the gap while the zombie recovers, and going to the back is
//     the price. A revive is not. The zombie died, the line closed over it entirely, and
//     it comes back as a re-entry.
//     For a Headless that was the whole of its defining behaviour, gone: `armyOrder`'s
//     promotion is the source's repair pass (last ENGAGED Headless, and only while no
//     Headless holds the front five), so a revived one — still walking in from the charge
//     slot, and outranked outright if the army fields a second Headless — sat in whatever
//     depth band its tail rank gave it. With two Headless it never recovered at all.
//     It now keeps its own `formOrder` and, for a Headless, its `frontPriority`.
//  2. A REVIVED ZOMBIE RE-EARNS `passedWall`. Coming back at x=CHARGE_X puts it behind
//     anything standing mid-lane — the alien boss's abductee, or a boss wall — but the
//     "I was already past it when it landed" latch survived the death, so it walked
//     straight through the abductee and never traded a blow with it. On raid 6, whose
//     boss re-summons the moment the last abductee dies, that made the roadblock
//     clearable only by zombies that had never died.
//  3. THE SAUCER SHOOTS ANYTHING ON THE LANE. `laserTarget` drew only from ENGAGED
//     zombies — the recovered `isInMeleeRange` candidate list. A Garden zombie holds at a
//     fixed absolute x (itself a divergence) and closes on nothing, so it is never in
//     that set: an army of nothing but healers, or one whose last ordinary body has died,
//     handed the saucer an empty list on EVERY cycle. It fired nothing, they had nothing
//     hurt to heal, and the fight ran out the four-minute cap with neither side able to
//     touch the other. The engaged-only list also emptied for seconds at a time in
//     ordinary fights — between waves, and while the front rank crossed — and a boss that
//     visibly stops shooting reads as broken rather than as faithful.
//     The list is now every DEPLOYED zombie. The source's SELECTION is untouched: one
//     candidate at random, same roll, same salt, and an empty lane still refuses the shot.
//     This is not a return to the `throwTarget` bug that predated the rule — that picked
//     the REAR-MOST deployed zombie every time, so every bolt of the fight landed on the
//     support station; a random draw puts one bolt in N on a healer with N deployed.
//     Measured on the balance stick: weakest-winning-army 0.977 -> 0.991 ordinary and
//     2.119 -> 2.206 elite, no win or loss flipped at any rung, and the late-invasion
//     elite ramp still climbs in order. On the projectile stick (one healer in an
//     8-strong army) the healer goes from surviving the fight to dying to the laser
//     during it: 606 damage on a 550 bar, 577 of it before the last of the army fell.
//
// Transcript-changing from the first revive of a fight, and (3) from the saucer's first
// shot on every raid-6 invasion. Same cost as every bump: an invasion in flight at deploy
// time settles as stale_ruleset and pays nothing.
//
// v46 — authoritative front-line ordering. This supersedes v45 item 1 after the intended
// line rule was clarified:
//
//  1. Ordinary zombies are FIFO by arrival. Body-type standoff still spaces sprites but
//     can no longer reorder slots or make a later light body physically overtake an
//     earlier heavy one.
//  2. Knockback and resurrection are fresh arrivals at the tail of the ordinary line.
//  3. Every incoming Headless pushes into position zero, including one returning from
//     resurrection. Multiple Headless zombies therefore put the newest arrival first.
//     Knockback temporarily clears that priority; once recovery reaches the line, the
//     Headless pushes back into position zero.
//
// Transcript-changing whenever differently sized bodies share a band, and on knockback
// or resurrection. In-flight invasions at deploy time settle as stale_ruleset.
//
// v47 — a standing wall no longer keeps the boss on its perch. With the wave dead and
// only the carrotWall/junkWall left, the boss sat up top — untargetable, still throwing —
// while the army chewed 1500 hp of wall; worse, any zombie already past the wall when it
// was cast (`passedWall`) had nothing to attack at all (the wall behind it is latched
// away and a perched boss is not a target), so it stood idle under fire until the player
// hand-tapped the wall down. The boss now descends once the MINIONS are cleared, wall or
// no wall. The wall itself still stands and still bars un-passed zombies, and no
// replacement wall follows the boss down — every boss action is perch-gated in
// `canPerform`, unchanged since walls shipped.
// Transcript-changing only on Ninja/Robot invasions, and only in fights where the wave
// died before its boss's wall. PvP is untouched: formation defenses cannot wall, and the
// brute's descent reads its own branch of the hold condition. Same cost as every bump:
// an invasion in flight at deploy time settles as stale_ruleset and pays nothing.
//
// v48 — a weighted wave emerges in a seeded shuffle. The frequency allocation that fills
// a `population` wave emitted its list GROUPED by type in table order, and the sim
// spawns in list order, so every fight of a given invasion sent the same enemies in the
// same sequence — seven Lawyers, then three Crazed Workers, every time. The multiset is
// unchanged (counts per type exactly as authored); only the order is drawn, by the
// session-seeded RNG the Worker pins at /raid/start and the client redraws from
// (RaidCatalog.resolveStageWave). Bosses never enter the list and still resolve last.
// Transcript-changing on every fight of raids 2, 3, 4, 7, 8, 9, 10 and 11, and on Old
// McDonnell's top two rungs (stages 5-6, the only weighted ones on its ladder); a no-op
// on raid 6 (one enemy type) and on McDonnell's authored rungs 0-4 (the tutorial's
// lumberjack-last order is kept). Raid 5 (Robots) drew its whole wave already and its
// draw sequence is untouched, so it is bit-identical. PvP and Epic Boss never resolve a
// stage wave and are unaffected. Same cost as every bump: an invasion in flight at
// deploy time settles as stale_ruleset and pays nothing.
//
// v49 — Bro-Bot throws at his own pace. The Robots' three bosses shared the raid's one
// authored `throwSpeed`, so the bot whose whole special is "throws faster" (wiki: about
// one a second, against the raid's two) had no special at all. `RaidCatalog.BOSS_THROW_PACE`
// halves his interval AFTER the ruleset-34 rebalance has sized the projectile (so each
// still hits what a robot's hits; he lands twice as many) and BEFORE the elite profile,
// in both throw builders. Transcript-changing only on Zombies vs Robots fights that draw
// Bro-Bot as boss; JunkBot and BrainBot fights, every other raid, PvP and the Epic Boss
// are bit-identical. Same cost as every bump: an invasion in flight at deploy time
// settles as stale_ruleset and pays nothing.
// v50 — five special pairs reclassed (owner, 2026-09-08), and the one sim rule the new
// Doctors needed. Dr. Zombie / Omega Dr. Zombie are Garden healers with Laser Beam Ver.2
// in the Resurrect slot; Zombie Bot / Omega Zombie Bot are Headless (dex 1, tank-line
// con, Laser Beam for Turbo); MerZombie / Poseidon are brutes (Random Stun for Bash);
// Ninjombie / Master Ninjombie keep Regular with Turbo + Double Strike; Proto Zombie /
// Zombug are Minis (str/con x0.86). The sim change: a Garden holder's laser no longer
// waits for the walk — it fires from the support station while it heals, gated on a
// zombie of its own being AHEAD of it (advance or fight), see `zombieAhead`. Only a
// Garden with a laser can reach the new branch, and only the two Doctors have one; every
// fight without them replays bit-identically on the sim side, but the catalog rows the
// verifier imports (group, str/dex/con) moved for all ten, so any fight fielding one
// would disagree with a v49 server. Same cost as every bump: an invasion in flight at
// deploy time settles as stale_ruleset and pays nothing.
// v51 — Resurrect belongs to its holder, not to the Garden body. Proto Zombie and Zombug
// (Minis since v50) now carry Resurrect at tier 3 and Smash at tier 4 in place of the two
// Explodes (owner, 2026-09-08). `canResurrect` dropped its `isGarden` clause: any deployed,
// alive, unspent holder polls the corpse backlog, from the line if that is where it
// stands. Nothing else about the revive moved (most-recent corpse, once per holder, the
// revived unit comes back spent). Transcript-changing only for fights that field one of
// the two Minis; every Garden revive replays as before. Same cost as every bump: an
// invasion in flight at deploy time settles as stale_ruleset and pays nothing.
// v52 — a zombie walking in holds no place in the line (owner, 2026-09-09). `SimUnit.inLine`
// latches on arrival at the slot and `armyOrder` ranks every walker behind everyone
// standing; release order still decides the place it takes once there. Until now a
// Headless crossing the field — from the charge slot or revived at the rear — took slot
// zero at once and the standing row stepped a body standoff back to leave its spot open,
// out of the wave's melee reach, for the whole walk. The row now keeps the line and the
// newcomer pushes in when it gets there; the settled formation is unchanged. Transcript-
// changing for any fight with a reinforcement, knockback or revive, i.e. nearly all.
// v53 — a PvP formation brute is held on its perch by the LINE, not by the lawn (owner,
// 2026-09-09, off the prod launch). The descent condition read who was standing, and a
// defense with no Headless has nobody but the healer standing at the opening bell — its
// Normal and Girl are queued for the 5 s and 10 s beats — so the condition was already
// true on tick one and the brute walked its mini out of the barn before the fight began,
// with no perch phase and no throws at all. A line reinforcement still waiting on the
// drip now holds the brute up exactly as a standing one does; the healer still never
// does, and neither does the mini (the descent is what releases it). Transcript-changing
// only for friend invasions in formation mode, and within those only for defenses that
// lose (or never had) the tank before a reinforcement lands. Raids and the Epic Boss have
// no `defenseRole` at all and replay bit-identically. Same cost as every bump: a fight in
// flight at deploy time settles as stale_ruleset and pays nothing.
// v54 — the formation line reinforces at 10 s, not 5 s (owner, 2026-09-09). PVP_DEFENSE_DRIP_MS
// doubles, so a defense puts its Regular on the ground at 10 s and its Girl at 20 s. Deliberately
// a move back toward the 15 s the mode started at, and it gives back what the drop to 5 s bought:
// the mixed break-even goes 1.109 -> 1.194 (band ceiling 1.25, so still fair) but the SPREAD across
// attacker compositions more than doubles, 0.794 -> 1.154, because bodies-on-the-ground-sooner is
// the only lever the tanky-attacker case responds to and eight Headless T4 go 1.718 -> 2.190. Full
// sweep in the constant's comment. Transcript-changing for EVERY formation-mode friend invasion
// that fields a Regular or a Girl, which is nearly all of them; classic-mode PvP, raids and the
// Epic Boss have no `deployAtMs` and replay bit-identically. Same cost as every bump: a fight in
// flight at deploy time settles as stale_ruleset and pays nothing.
// v55 — two blockers can stand at once (Stage 0 of the post-45 dual invasions; see
// docs/POST_45_PROGRESSION.md). Three latent defects in the roadblock machinery, all of which
// were correct only while a wall and an abductee could never share a lane:
//   - `wallInWay` took the first blocker in ARRAY order (i.e. spawn order) rather than the
//     nearest one ahead, so a zombie standing between two could fix on the far one and walk
//     through the near one. It now takes the nearest, ties keeping array order.
//   - `passedWall` was one boolean for "I am already past a blocker", so passing either one
//     excused a zombie from BOTH. It is now `passedBlockers`, a per-blocker id list. Any
//     backwards carry clears it — the revive already did, and a teleport will have to.
//   - `isSummon` meant both "off the wave budget" and "is a roadblock", with `!isTurned`
//     patched on wherever the converted pixel zombie had to be excused. Geometry is now its
//     own flag, `isBlocker`.
// Plus `anchorsLine`, so a hazard dropped mid-lane does not drag the army's line up to meet
// it (refreshFrontLine). NO SHIPPED FIGHT CHANGES: no raid fields two blockers, no PvE fight
// authors a station, and the full raid suite — including the elite balance measurements —
// is unmoved. The bump is for the SNAPSHOT: a checkpoint written under v54 carries
// `passedWall` and no `isBlocker`, so restoring one here would put a fight back on the lane
// with nothing blocking it.
// v56 — the Lawyer boss's PLACARD (raid 12, Stage 1 of the post-45 invasions; see
// docs/POST_45_PROGRESSION.md). While a placard is up, the class it names stops attacking,
// gives up its place in the line and walks slowly backwards out of the fight; its live
// support work stops with it (no heals, no revives, no activated button), and the whole
// thing ends when the boss leaves its perch to fight.
//
// The rotation is FIXED and identical every fight, and the placard on screen is a pure
// function of the fight clock — no stored index, no roll, nothing new in the snapshot — so
// the two simulations cannot drift apart on it even in principle. It rides in the pinned
// config (`PinnedRaidConfig.sign`) alongside the wave, so a replay reads back the exact
// rotation the fight was fought under rather than re-deriving one.
//
// Touches raid 12 alone: `signFor` returns null everywhere else and the sim's whole sign
// path is behind a null config, so every other transcript is bit-identical. The bump is
// owed anyway because a v55 session carries no `sign` in its config and would replay this
// fight without one.
// v57 — the pirate captain's CHARGE and the ninja's DEX TAX (raid 13, Stage 2 of the
// post-45 invasions; see docs/POST_45_PROGRESSION.md).
//
// The captain fights on the ground as a powerful minion — the ninja holds the boss slot —
// and winds up a long slam that lands on the whole deployed line. Stuns aimed at him during
// that wind-up do NOT freeze him: they fill a POISE bar, per source (a Female proc 10%, a
// Smash 50%, a ram or a fuse the whole thing), and filling it sends him back to the start
// after a rest. That swap is the point. Everywhere else a stun is `Math.max`, which against
// a charge is an off switch rather than a counter: a girl-heavy line lands a proc about
// every 1.7 s and a wind-up would simply never complete, all fight, for free.
//
// This introduces ONE entry point for stunning an enemy (`stunEnemy`), which every
// player-side stun now routes through — the activated moves, the Mini Buddy ram and the
// Female proc. Behaviour for every other enemy is unchanged: with no charge running it is
// the same `Math.max` it always was.
//
// The dex tax re-derives the perched ninja's throw interval from the army's total attack
// speed each time he throws, so the sky tightens as the player commits more of their line.
// It reads player state, which is new for an enemy behaviour, and stays deterministic for
// the ordinary reason: it is sim state on both sides of the same pinned config.
//
// Touches raid 13 alone — `chargeFor` is null elsewhere and `dexTax` is false — so every
// other transcript is bit-identical. The bump is owed anyway: a v56 session carries neither
// the captain nor the flag in its config.
// v58 — THE LAWYER'S OBJECTION BECOMES A CHOICE (raid 12; see docs/POST_45_PROGRESSION.md).
//
// The placard used to name one class on a fixed rotation and bench it. It now holds up TWO
// thought bubbles naming two different classes, and the player taps the one that goes; from
// tier 6 each bubble holds a pair. If nobody taps, the slot takes a pinned auto-pick. So the
// mechanic stops being "survive the rotation you memorised" and becomes "give up one of
// these two, every five seconds, while the field changes under you".
//
// Three things this changes about the transcript.
//
//   * A NEW INPUT, `signPick` (offer index + which bubble). The pick is the only thing in
//     raid 12 the two simulations cannot derive independently, so it is transcribed for
//     exactly the reason `wallTap` is (v14): an untranscribed one puts them permanently out
//     of step. `offer` is carried rather than implied so a pick can only ever answer the
//     question it was actually shown.
//   * THE BENCH IS NO LONGER A PURE FUNCTION OF THE CLOCK. The sim now carries the resolved
//     picks (`signResolved`) and the uncommitted one (`signPending`), and both ride the
//     CHECKPOINT snapshot — a mid-fight segment that forgot them would resume barring the
//     wrong class.
//   * THE AUTO-PICK IS PINNED, NOT ROLLED. `signFor` pre-draws one bubble per slot from the
//     raid session seed (the same seed the Robots' wave is drawn from) into the config the
//     Worker pins at /raid/start. Nothing about an unattended slot is decided during the
//     fight, so there is nothing for the two sides to disagree about.
//
// A REFUSED `signPick` IS THE ONE REFUSAL IN THE TRANSCRIPT THAT IS NOT SELF-HARM. The other
// five are all the player helping their own army, so dropping one only ever makes the
// server's own fight harder (see `advanceRaidSegment`). A dropped pick instead lets the
// server's slot fall through to the auto-pick, which may bar a DIFFERENT class than the
// player's screen did — from there the two fights are simply different. It is dropped
// anyway, and deliberately: the alternative is failing the whole finish on a one-tick race,
// which is the bug class that cost 84 accounts their hazard-raid victories at v29. It also
// cannot be induced on purpose. Raid 12 carries neither client-only hazard (no trapeze, no
// crab), so the two sims run tick-for-tick identical and a well-formed pick made against a
// live offer is accepted on both sides; and the auto-pick a refusal would fall through to
// is unknown to the player, so there is nothing to aim a forced refusal at.
//
// Touches raid 12 alone — `signFor` is null everywhere else — so every other transcript is
// bit-identical. The bump is owed anyway: a v57 session's pinned config carries the old
// `rotation` shape and no auto-pick table at all. Same cost as every bump: an invasion in
// flight at deploy time settles as stale_ruleset and pays nothing.
// v59 — THE DUAL INVASIONS BECOME A FIGHT. Four playtest findings from raid 12, all of
// which change the transcript from tick 0, so they land together (owner, 2026-09-19).
//
//   * THE WAVE LINES UP. Raids 12-15 leave the one-at-a-time drip for the alien stage's
//     cadence (6 on the field, another slot every 10 s — `dualWaveCadence`, a deliberate
//     copy of the alien numbers rather than an alias of them). Ten of the eleven shipped
//     raids let `activeTarget` sit at 1, which against a finished roster is a queue rather
//     than a battle, and it hides the wave: you can never see how much of it is left.
//   * THE RUNG NOW SCALES THE ENEMIES. `tierProfile` is finally wired into the fight
//     through one shared `raidProfile(raidId, {elite, tier})` that the client, the Worker
//     and the Raid Lab all call. It was built at ruleset 55 and left disconnected pending
//     the harness rebuild; leaving it out meant every rung fought the authored wave, and a
//     rung-7 fight fell to an unmutated Silver roster in 44 s without a casualty. The ramp
//     is also RE-BASED so tier 1 opens above the authored fight instead of at it — still a
//     placeholder, now a playtest-set one rather than an untested 1.0.
//   * McDONNELL DOES NOT SHOVE HERE. `OldMcDonnellPunch` carries `knockBack` at frequency
//     100, so every swing he lands throws a zombie 150 units down the lane and re-slots it
//     last. Against a wave that trickles that is a duel mechanic; against a wave that LINES
//     UP it carries the zombie out of reach of the entire line, repeatedly. Stripped from
//     the farmer squad only — he keeps it on raid 1, where it has always worked.
//   * THE OBJECTION DWELL IS 8 s, up from 5. Five was long enough to read the two bubbles
//     and not long enough to think about them.
//
// Touches raids 12-15 alone: `dualWaveCadence` and `tierProfile` are gated on
// `isDualInvasion`, and the squad is raid 12's. Every other transcript is bit-identical.
// Same cost as every bump: an invasion in flight at deploy time settles as stale_ruleset
// and pays nothing.
// v60 — THE SECOND LINE (raid 14, Circus & Video Games; Stage 3 of the post-45 invasions).
//
// Everything in this fight happens behind you.
//
//   * COPIES. Every time a zombie deploys, the trapeze drops a copy of THAT zombie into
//     the army's rear — its own built stats at a tier-scaled fraction of its life, in a
//     different tint. Per deployment rather than on a timer, so the player chooses what
//     the circus gets to copy by choosing their queue order. It is the first thing in the
//     sim that makes a unit out of one of the PLAYER's, and it stays deterministic for the
//     ordinary reason: release order is sim state driven by `promote` and by focus-bubble
//     taps, and those taps are transcribed, so both sides copy the same zombie on the same
//     tick.
//   * A copy is a BLOCKER, which is what makes the rear a separate fight. A zombie swings
//     at whatever is nearest in x from wherever it stands, so an ordinary enemy dropped
//     behind the line would just be shot down from the line at no positional cost. The
//     `passedBlockers` latch means the existing line ignores it and the reinforcements
//     behind it have to cut through — and blockers are outside the win condition, so it
//     can never hang the fight.
//   * STACKS. Three midget towers, each ONE unit carrying a height rather than three
//     bodies (nine extra bodies would not settle inside four minutes). Height is DERIVED
//     from hit points — a tower carries one pool per level it has climbed and fights at
//     however many are still standing — so burst topples a level and the thing weakens as
//     it comes apart, with no second state machine.
//   * THE RINGMASTER stops waiting for his wave from rung 5: he drops on a clock into a
//     mid-lane station with `anchorsLine` false. Every other boss still waits, and this is
//     the first `bossDropAtMs` / `bossGroundStationX` in the game.
//
// Touches raid 14 alone — `copiesFor`, `stacksFor` and `ringmasterDropMs` are all null
// elsewhere — so every other transcript is bit-identical. The bump is owed anyway: a v59
// session's pinned config carries none of the three. Same cost as every bump: an invasion
// in flight at deploy time settles as stale_ruleset and pays nothing.
// v61 — THE BUBBLE (raid 15, Aliens & Robots; Stage 4, the last of the post-45 invasions).
//
// A thought bubble over the saucer charges one of five disasters in a fixed order, and the
// player holds a limited budget of CANCELS. The fixed order costs the replay no randomness
// at all; what keeps the decision live is scarcity — fewer charges than actions means a
// fixed order is a fixed MENU rather than a fixed answer.
//
//   wall     the JunkBot's blocker at `supportX`, INSIDE the player's own half, so it cuts
//            reinforcements off rather than barring a line that already walked past it
//   aoe      damage to every deployed zombie at once
//   swap     the next QUEUED alien is re-statted into something far worse — no new body,
//            so it can neither hold the boss on its perch nor spend the settle budget
//   stunAll  nothing on its own; everything when a wall is up or the portal just landed
//   portal   (rung 6+) half the deployed line back to the staging slot, its
//            `passedBlockers` cleared so the wall it has to walk back through counts again
//
// A new input, `castCancel`. Unlike `signPick` this one IS one-way self-harm in the
// ordinary sense — a refused cancel is help the server's player never receives, and the
// server simply eats a disaster the client stopped — so it is dropped and counted like the
// other taps rather than failing the finish.
//
// THE ALIEN WAVE IS RE-COMPOSED, which changes raid 15's transcript on its own. It cloned
// the alien stage's twenty-strong weighted table WITH the robots in it, and a BroBot is
// con 350 against an alien minion's 60: the fight weighed 409,000 points, nearly four times
// the settle budget, and the tier ladder had to divide by six to keep it finishable. The
// aliens are the wave now (ten of them) and the robots send ONE powerful minion on its own
// clock, exactly as the farm boss does in raid 12 and the pirate captain in 13.
//
// The alien boss's abduction stays, and lands immediately enemy-side of the bubble's wall
// instead of at the authored mid-lane spot — so wall plus abductee is one double-thick
// roadblock across the player's own lane rather than two separate nuisances.
// `summonConfigFor` is extended to raid 15 for the first time.
//
// Touches raid 15 alone — `bubbleFor` is null elsewhere, and so is the bubble wall that the
// abductee re-homing keys on. Same cost as every bump: an invasion in flight at deploy time
// settles as stale_ruleset and pays nothing.
// v62 — HEALERS ARE NO LONGER GARDENS, and the 2026-09-24 special reshuffle.
//
// `isHealer` demanded `p.isGarden`, which was a fact about which ladder shipped heals, not
// a rule about bodies — the same mistake `canResurrect` shed in v51. It is gone, and what
// replaces it is a rule about WORK: an off-Garden healer heals in the gaps between its
// swings and on its walk-in, never while it is actually fighting (`healSuppressed`, keyed
// on the "fight" state both sides enter when something is in range). A held cast is BANKED
// rather than dropped — the timer parks at exactly zero and fires on the first gap, because
// Heal All is a flat 20-second timer that would otherwise only ever land by coincidence.
//
// THIS IS A NO-OP FOR EVERY GARDEN, on both sides. `isGarden` keeps the rear station
// (CombatEngine `supportsFromRear` is unchanged) and now also exempts its holder from the
// gap rule: a station-holder heals for a living, a line-fighter heals between swings. The
// exemption is redundant for an attacking Garden, which never enters "fight" anyway, and
// load-bearing for a DEFENDING one — a PvP defender stands in a formation and does flip to
// "fight" on `playerInRange`, so without it every formation defense in the wild would have
// quietly lost its healing under assault. No existing army's transcript moves unless it
// fields one of the seven zombies below.
//
// The reshuffle itself (docs/ABILITY_IDEAS.md): fifteen prize zombies were group Regular
// and so ran the IDENTICAL stock ladder, mechanically one zombie in fifteen costumes. Seven
// keys take a SPECIAL_ABILITIES override, each moving one scarce ability onto a body that
// cannot normally hold it:
//
//   Captain / Admiral      grace + chivalry + fortitude + protect — a line commander with
//                          no attack ability of its own; all four are tier-2, so they
//                          unlock together at the Lawyers rather than laddering
//   Old McZombie           fortitude + Heal All, losing BOTH lasers; stats untouched
//   Forest Zombie          `heal` at tier 1 — the first non-Garden single-target healer
//   Brock Coley            fortitude + Bash, losing both lasers: sustained damage for burst
//   Zastronaut / Cozmonaut Turbo in place of the walking laser (both tier 3, same unlock)
//
// Same cost as every bump: an invasion in flight at deploy time settles as stale_ruleset
// and pays nothing.
// v63 — LETHALITY RE-FIT on six fights that were measurably too easy.
//
// Win rate had saturated and was hiding it: an ordinary account playing casually cleared
// the Lawyers, Ninjas, Aliens and Video Games elites 100% of the time while losing 0.2-1.0
// zombies, against a target band of 1.5-5 for their level, and raids 12 and 15 lost 0.0-0.9
// against a band of 5-10. Tuned on CASUALTIES instead, via `str` and `specialDamage` only:
// `con` and `dex` are untouched because the fight clock is already slack (so bulk buys
// duration, not casualties) and dex compounds with str, and `throwDamage` is untouched
// because the elite projectile step is fitted separately and bounded to 2-4x with a
// three-and-a-half-second floor on killing the reference healer.
//
// Raids 12 and 15 needed a per-raid factor (`dualInvasion.DUAL_LETHALITY`) because the tier
// ramp is one curve for all four dual invasions and 13 and 14 are too HARD, not too easy.
// Those two are left alone here; cutting them is a separate change.
//
// Every elite transcript on raids 2, 4, 6 and 9, and every raid 12 and 15 transcript at any
// rung, replays differently from v62.
// v64 — ZEDZOX SHOVES ON ONE SWING IN FIVE instead of on every one.
//
// The Video Games boss has a single attack entry at 100% frequency and it carries
// `knockBack`, so the derived share was 1.0; behind dexterity 10 that is a shove several
// times a second, and a zombie shoved to the back of the lane is not a zombie hitting him.
// The measurement is what settles it — this never showed up as damage, it showed up as the
// fight not ENDING. His elite deadlocked 42% of casual flights at the ordinary-account mark
// and 24% of a maxed account's, the worst stall on the ladder, and it was most of why the
// benchmark scored that invasion as brutally over-tuned rather than as unfinishable.
//
// Authored as a `knockBackChance` on the unit (prep_raids UNIT_OVERRIDES) rather than by
// splitting his attack list, because `attackName` is the first entry of that list and the
// lunge timing is its most frequent one — a split would have changed what he looks and
// sounds like in order to fix how often he shoves. CombatEngine now prefers an authored
// share over the one it derives.
//
// The burst is untouched: same damage, same attack speed, same boss actions. Only the
// cadence of the shove moves. Every raid 9 transcript, elite or not, replays differently
// from v63.
// v65 — THE PRE-DUAL RE-TUNE: mid-late difficulty no longer flatlines.
//
// Measured on real prod parties with nobody retreating, every invasion from the Robots (31)
// to the Aliens elite (44) was won 80% of the time by level-35 armies — a bracket or two
// before most of them become content. Seven profiles now carry a multiplier on top of their
// ruleset-64 numbers (eliteInvasion.PRE_DUAL_RETUNE): Robots x2, Aliens x2.5 and Video Games
// x1.5 damage on the ordinary fight; Ninjas, Robots and Aliens elites x1.5 / x1.5 / x2 damage;
// the Pirates elite x2 damage and x1.4 hit points. Throws untouched. The table is kept as
// multipliers so it can be reverted by emptying it.
//
// Every raid 5, 6 and 9 transcript and every elite raid 3, 4, 5 and 6 transcript replays
// differently from v64.
// v66 — THE DUAL INVASION TIER LADDERS, REBUILT (docs/POST_45_PROGRESSION.md Part 2B).
//
// One change per tier. The rungs used to be a straight-line ramp on every stat at once; now
// the odd rungs add or sharpen a MECHANIC and t2/t4/t6/t8 are the only STAT steps (damage on
// t2/t6, attack speed on t4/t8). Hit points are flat across the ladder until the tuning pass.
//
// Raid 15 (Aliens & Robots): the saucer casts every 10 s (7 s from t7) — walls, zombies
// portalled to the back, a summoned JunkBot (one standing at a time; the scheduled robot
// escort is gone) — against 5 cancels for the whole fight. Abductees from t3; the giant bot
// appears at t5 and with it the blast and the army stun; the t9 lockout refuses a cancel on
// the activation straight after a cancelled one; the t10 dual cast casts in pairs and a
// cancel names which of the pair (`castCancel.slot`, absent = 0). The queue swap is gone.
//
// Raid 12 (Lawyers & Farmers): the objection became RULINGS. Each 8 s offer is two bubbles
// drawn per slot from a small icon pool — Slowed, Weakened, Overruled (Bash/Smash, Explode,
// Mini Buddy), Barred (a class), Emboldened, Immunity, Order in Court — pre-drawn from the
// session seed so the two bubbles never punish the same build and no class is offered in
// two slots running. The farmer mob walks on at the fight's midpoint (half the wave down,
// `deployAtWaveFrac`) from t3; two rulings per bubble from t5; contempt (ignoring the offer
// applies both) from t7; severe scalars from t9; precedent (two slots in force) at t10.
// `signPick` is unchanged on the wire.
//
// Raid 13 (Ninjas & Pirates): the duel. The captain walks on at the midpoint behind a smoke
// bomb that pushes the army back; the rest of the wave stands down (steps behind the doorway,
// neither swings nor is targeted, and no more walk on) until he falls. A broken charge
// staggers him (x1.5 damage taken). The dex tax from t3; the ninja counters stuns onto the
// stunner (x2) from t5; his throws stun from t7; the captain and ninja swap places by smoke
// every 8 s from t9, with the ninja retreating to his perch at 30% health until the rest are
// down; iron will (a triple-depth bar that drains) at t10. `dexTax` became the `duel` config.
//
// Raid 14 (Circus & Video Games): the big top. The trapeze copies and the growing towers are
// gone. The ringmaster drops into the middle at 12 s on every rung and stands there as a
// blocker (still part of the win condition), whipping the nearest zombie on his left, and
// stunning Garden zombies only. From t3 a SIMULATED trapeze grabs the rearmost zombie and
// swings it; a new input, `trapezeTap` (the artist's id), drops it where the swing is — the
// point is sim state, so the input carries no position. Once the ringmaster falls, from t5,
// zombies are converted into a bozo stack in the middle (a blocker outside the win
// condition; knocking one off frees a zombie; captives come home as `taken`), which throws
// hammers faster the taller it is. Pixel fire walks a zombie back from t7; the cap is 6 from
// t9; conversion comes faster at t10. `copies` became the `bigTop` config.
//
// The first pass against real level-45 armies (2026-09-27) found the fights ending before
// their mechanics fired twice, so, still inside v66: the flat target rose to 175,000 wave /
// 30,000 boss (Aliens & Robots x1.5 on top), base enemy damage x1.5, the stat steps to x1.35
// damage and x1.18 speed, the pirate captain x3.5 hit points, bozos 6,000 each, the saucer's
// cancels 5 -> 3, and on raid 12 contempt moved to t3 with the farmer mob moved to t7 and
// doubled (six farmhands, twice as tough). Then the bulk moved to where each fight is: the
// wave target down to 110,000, and the key unit carrying it instead — the Lawyer 40,000,
// the ringmaster 60,000, the saucer 80,000 (replacing the fight-wide x1.5), and the pirate
// captain a flat 150,000 of his own.
//
// THE DUAL INVASIONS' CLOCK IS SIX MINUTES (every other fight keeps four). The limit is now
// part of the fight config (`timeLimitMs`, pinned like the rest), `BattleSim` stops on it,
// and the replay bounds a transcript by the SIM's own clock (`maxTicksFor`) under an
// absolute six-minute ceiling. The input cap rose 512 -> 768 and the transcript byte cap
// 32 KB -> 48 KB for the longer fights.
//
// The second pass on the six-minute clock (2026-09-27): the whip's CRACK now stuns the
// nearest un-stunned Garden on the ringmaster's left (the lash still lands on the nearest
// zombie there) and his reach is 440 (was 380, which left the healer line at x~250 just out
// of it); iron will is 1.5 bars draining 0.1/s (was 3 at 0.4/s, which no army ever broke);
// the captain carries 120,000 from t9; and raid 12's
// severe rulings (1.5 / 0.65 / 1.4) and farmer mob (x1.5) are softer.
//
// AN ARMY DOWN TO ITS GARDENS HAS LOST, on EVERY fight (owner, 2026-09-27): once nothing
// is alive on the army's side but station Gardens — none waiting to deploy, none carried
// off to come home, no Resurrect banked for a fallen zombie — the sim ends the fight there
// as an ordinary loss (`outcome.healersOnly`) instead of letting it run to the clock. A
// station Garden's laser needs a zombie ahead to fire over, so nothing it does can change
// the result. Traced on the dual invasions: every clock-out at the top rungs was this.
//
// Every transcript on raids 12-15 at every rung replays differently from v65, and so does
// any fight on any raid that reached a Gardens-only army.
// v67 — THE PRE-DUAL RE-TUNE, MOSTLY TAKEN BACK (owner, 2026-09-28).
//
// v65's damage steps on the mid-late invasions were too steep. Each one is cut to about a
// ninth of its v65 increase — Robots x1.12, Aliens x1.17, Video Games x1.06 on the ordinary
// fight; Pirates, Ninjas, Robots and Aliens elites x1.12 / x1.06 / x1.06 / x1.12 — and every
// one of those seven fights now takes x1.1 hit points (the Pirates elite down from x1.4).
// Throws still untouched. Same table: eliteInvasion.PRE_DUAL_RETUNE.
//
// Every raid 5, 6 and 9 transcript and every elite raid 3, 4, 5 and 6 transcript replays
// differently from v66.
// v68 — STATIONED SUPPORTS NO LONGER TAKE PLACES IN THE FIGHTING LINE (issue 10, 2026-09-29).
//
// The army array is the formation and `index / 5` is the damage/cadence band — and a
// Garden (`isGarden`, the support flag) counted in that array although it never stands in
// a row. Five Gardens sent first filled band 0 and pushed every fighter behind them into
// band 1, which takes the falloff AND falls outside the front band the enemy's reach of
// last resort touches (v40), so a Garden-first army was hit by nothing and hit softly.
// The line now numbers only its fighters and the supports are numbered among themselves.
//
// Any fight whose army had a Garden ahead of a fighter in deploy order replays differently
// from v67; an army with its Gardens last is unchanged.
// v69: Dr. Zombie 14/2.4/22 -> 11/2.0/18 and Omega Dr. Zombie 15/2.65/25 -> 12/2.2/20 (x0.8 str and con, dex down,
// owner 2026-10-01: "a bit strong"). Any fight fielding either Doctor replays differently from v68.
// v70 — ABILITY SLOTS FOLLOW LIFE FORCE (owner, 2026-10-02).
//
// A zombie's ability slot k now works when the farm's Life Force level is at least k; beating
// the matching invasion boss no longer unlocks anything. The gate is the SLOT, not the
// ability's own tier. The server derives the level from the objects it holds as placed, pins
// the resulting abilities into the fight's player units, and hands the same level to the
// client at /raid/start and /epic-boss/start, so both simulations open the same slots.
//
// Any fight whose army carried an ability replays differently from v69 unless the farm's
// Life Force level happens to open exactly the slots the old boss wins had.
// v71 — DUAL INVASIONS SHORTER AND DEADLIER (owner, 2026-10-10). Prod showed t10 wins taking
// 80-140 s against 30-70 s for the base and elite fights. Hit points cut ~25% (wave 110k->82k,
// key bosses and the captain likewise); base damage raised ~30% (DUAL_BASE_STR/THROW) plus a
// 1.25 lift on raid 13 so its shorter captain did not make it easier.
// v73 — GALACTIC GROUNDHOG'S AREA BLAST now damages, reorders, and throws nearby zombies
// through an airborne recovery; Headless units stay aloft longer. Hidden until enabled.
// v74 — a placed Mutant Monolith increases every mutation's combat stat bonus by 10%.
// v75 — Astronaut heads boost zombie Dex and Dino heads boost mutation stat bonuses.
// v76 — Halloween's prizes lifted to its level-20 rung: JackoZombie 12.6/2.1/19.8 -> 16/2.1/26,
// Zcarecrow 23.3/1.3/16.5 -> 31/1.3/22, Mummy 14/2/12 -> 29/2/25. Any fight fielding one replays
// differently from v75 (old saves can hold the first two). A Halloween Brain Ticket now starts
// the night chain at night 3's strength instead of applying an elite profile.
// v77 — Halloween prize abilities: JackoZombie Explode Ver.2 + Last Laugh (heal all 20% on
// death), Zcarecrow Block in place of Bash, Mummy Unwrapped (once-per-fight 50% get-up) +
// Random Stun; JackoZombie 16/2.1/26 -> 15/2.1/24. Fights fielding any of the three change.
// v78 — Halloween nights re-curved: HP (1 + n(n-1)/2) x 1.2^(n-1), damage x n (was x2.75^(n-1)
// HP, +30% damage). Any Halloween night past the first replays differently from v77. Also
// v78: the Count winds up a 3 s slam for 8x his hit on the front zombie (countSlam.ts), so
// every Halloween fight replays differently.
// v79 — Halloween hours hit harder: damage +125% an hour (was +100%), and with it the
// Count's slam. Any Halloween hour past the first replays differently from v78.
// v80 — Halloween hours re-curved for a two-minute clock: hit points two thirds of the old
// curve at a slower difficulty (Hour 12 = old rung 6.85), damage on the same slow step.
// Every Halloween hour past the first replays differently from v79. Also v80: a Brain Ticket
// chain's stage climbs past Hour 12 (Elite Hours 11-12 are stages 13-14).
// v81 — DO OR DIE (owner, 2026-10-25). A Halloween fight whose clock runs out plays one more
// minute (`doOrDieMs`, pinned) with every enemy at twice its dex, every enemy blow on a zombie
// doubled (~4x damage a second) and the boss's action clock at double speed; only running THAT
// out is the out-of-time loss. Every Halloween fight that
// reached its clock replays differently from v80.
// v82 — THE BOSS ZOMBIE'S COLOUR VARIANTS (owner, 2026-10-25). Six new abilities, all in
// BattleSim: Rage (+25% damage and speed under half Life), Berserk (+20% damage, 5% of own
// Life a second of swinging), Shield Bar (2% Life a second, soaked before Life), Support (10% of every blow
// on the front zombie), Phase (once, 1 Life and 3 s untouchable) and Teleport (skip the walk
// in). No existing zombie carries one, so those only change fights fielding an Omega, Mega or
// Secret Boss Zombie, but a v81 Worker would replay those without them. Also v82, found by
// bossVariants.stress.test: a Fortitude carrier arriving or falling no longer rescales a DEAD
// Headless's Life (ghost health on the army bar) and no longer leaves a living one at 0 Life
// (it keeps 1), so fights where a Fortitude carrier changes while a Headless is low replay
// differently from v81. And v82 (owner: "all zombie abilities should work on PvP"): a
// FORMATION defender now keeps every ability (it kept heal/healAOE/laserBeam/zomBeam), and
// the sim runs the passives for the defending side too: Protect's reduction (carried since
// v41 but never applied), Random Stun, Double Strike, Turbo/Teleport on the walk in, Unwrapped,
// Treat, a defenders' own Resurrect backlog, and Rage/Berserk/Shield Bar/Support/Phase. Taps
// are kept but never fire. Every formation PvP fight replays differently from v81; raids do
// not (no raid enemy carries an ability or a station).
// 83: Medusa Zombie's deploy powers: she freezes a perched boss for 5 s (20 s lockout) and
// stuns the first enemy she sees for 2 s. Changes every fight an army with her in it plays.
// They are her card abilities Petrify (slot 4) and Stone Gaze (slot 3), gated by Life Force.
// Zwamp Thing counts its mutations twice (mutations.MUTATION_SCALE).
// Endless only: the loaned Special deploys with the third zombie, deployment boons cut the charge
// at most 80%, Rearguard halves the line falloff, Green Thumb scales heals (CombatUnit.healMult).
// 84 (Endless only, 2026-11-11): Head Start's extras deploy WITH the army's first zombie, not
// at the bell, and stack to 9; a run's Concentration covers every floor. Invasions unchanged.
// 85 (owner, 2026-11-11): Protect has diminishing returns. Each OTHER carrier blocks 10% of the
// damage still getting through (1 - 0.9^n), uncapped (about 86.5% for a full 20-carrier army). It was a flat 20% each, cap 95%.
// Also 85, Endless only: a stunned enemy's swing clock PAUSES instead of restarting (any stun
// used to cost a whole attack cycle, so enough stunners locked an enemy out for a fight), and
// every Endless enemy shrugs off 1% more of each stun per tier, no cap, stacking with the
// stun-resist curse (applyEndlessDepthStunResist). Every Endless fight replays differently.
// Every fight with two or more Protect carriers deployed (invasions, Endless, PvP) replays
// differently from v84.
// 86 (player report, 2026-11-11): a Mini riding a Large ("carried") is not on the field. Boss
// moves that pick deployed zombies counted riders: Dr. Groundhog's launch threw every rider off
// its still-queued carrier to walk in alone, the Pirate slam hit them, the front-deployed slam
// could pick one, the Ninja flank read a rider's stale queue x as the rear and went for it, and
// a mount counted toward the loaned Special's third-deploy release. Fights with a Mini Buddy
// mounted against any of those replay differently from v85.
// 87 (player report, 2026-11-11), Endless only: the Volatile Remains curse's death blast hits
// only zombies out on the field within reach of the body (melee reach + 1.5 depth bands), not
// every living zombie including the queue. Endless runs holding that curse replay differently
// from v86.
// 88 (owner, 2026-11-11: zombies that have not deployed are immune to everything): raid 15's
// saucer bubble "stunAll" no longer stuns the queue (a queued zombie's stun never ticked down,
// so it served the whole stun on deploy), and its "aoe" no longer hits a Mini riding a queued
// Large. Melee targeting, knockback and launch also refuse a queued zombie (no reachable case
// today). Raid 15 fights at bubble tiers replay differently from v87.
// 89 (owner, 2026-11-11), Endless only: the Ninja smoke bomb winds up for 4 s at the front
// (ENDLESS_SMOKE_WINDUP_MS) before the ninja vanishes; killing it in that window stops the bomb.
// A flanking ninja that kills a Garden bombs back to the front (one Garden per bomb), and it
// lands at a fifth of its damage, ramping to full over 10 s (endlessFlankDamageScale).
// Ninja-location floors with a Garden deployed replay differently from v88.
// 90 (owner, 2026-11-11): Boundless Vitality, the Green Flower Zombie's slot-2 ability (in place
// of Fortitude). A fallen zombie holding it is reported as a SURVIVOR once the fight is over
// (BattleSim.outcome), stands back up at full Life between Endless floors (finishEndlessFight)
// and is never buried at a run's end (endlessLosses). The fight itself is unchanged; the
// settlement differs for any army fielding a Green Flower Zombie.
// 91 (owner, 2026-11-11, player reports): the Video Games ghost hits for 11 str, down from 15.
// Ruleset 85's Protect change let it hit through a Protect line far harder, and an army that had
// cleared elite Video Games ~45 times without a loss lost three carriers on its first run after.
// Rebuilt from prod, 12 is the smallest cut that clears it lossless for a competent pilot; the
// owner chose 11 for margin (tools/prep_raids.py UNIT_OVERRIDES). Every fight with a ghost replays differently from v90:
// raid 9, the Circus & Video Games dual (raid 14), and Endless video-game and alien floors.
// 92 (owner, 2026-11-12): the Video Games crew is re-balanced and each unit has a move of its
// own (src/raid/videoGameMoves.ts), wherever it fights. The dragon opens with a 2 s gout on the
// front area (10% of each zombie's max hit points, then 15% burned over 6 s; no swings for 2 s
// either side) and repeats it every 12 s; the knight raises its shield for 1.5 s and slams the
// front area every 10 s (2 s stun, twice its hit); a stun during either wind-up cancels it.
// Zedzox no longer throws debris (his turn and pixel fire keep their old rate), knocks back far
// less (0.05) and, while perched, casts every 8 s after a 3 s charge either a beam sweeping
// front to back (300) or a fireball on the front group (240, sends it flying). The knight never
// knocks back. Lower damage and more hit points on every unit (str 11.7/11.7/6.3/4.5, con
// 240/220/210/530). Raid 9, the Circus & Video Games dual (raid 14) and Endless video-game and
// alien floors replay differently from v91.
// 93 (owner, 2026-11-13): elite Zombies vs Video Games hits 10% softer (ELITE_BASE[9].str
// 6.3 -> 5.67); his specials keep their elite damage. Only elite raid 9 replays differently.
// 94 (owner, 2026-11-18, player reports "Green Flower is too weak"): the Green Flower Zombie
// trades Resurrect + Heal All for Fortitude + Resurrect II (two revives per fight, counted as
// two Resurrects on the strip). Stats unchanged. Any fight fielding a Green Flower replays
// differently from v93. Same version: a station Garden is never "in the combat zone" (it fights
// only an enemy within reach). Epic Boss fights put the zone's back edge behind the Garden
// station, so every attacking Garden fought the boss from 350 px away and never healed. Epic
// fights with a Garden replay differently; raids, Endless and PvP are unchanged.
// 95 (owner, 2026-12-11): the Christmas zombies. Slay Ride (a queued Zanta harnesses up to four
// queued reindeer, and all five deploy on the tick he does), Naughty List (+25% to bosses),
// Stampede (first five swings tripled) and Herd (+10% damage per other reindeer fielded), plus new
// stat lines. Only a fight fielding a Reindeer or Zanta replays differently.
// 96 (owner, 2026-12-26): Zanta's focus bar fills at the usual pace with a sleigh harnessed (it
// took twice as long, so tapping Slay Ride early put him out later than waiting for him did).
// The Green Flower Zombie's Heal becomes Bloom: 100% Power to every injured zombie on a short
// timer (HEAL_BLOOM_MS). Only a fight fielding a Zanta or a Green Flower replays differently.
// 97 (owner, 2026-12-26: "we never want to kill a zombie that did not die on the player's
// end"): the verifier now fights the SAME fight as the player on raids 5, 7 and 8. The
// Mega-Robot, the Beach crab and the Circus trapeze were client-only since v6, so the server
// replayed a fight in which nobody was ever carried off: a zombie dangling safely on screen
// kept fighting there, and could be recorded dead. All three are pinned at /raid/start and
// their taps are transcribed (`grabberTap`, `crabTap`, `megaBotTap`), each saying whether it
// was a mouse click (hazardTaps.ts). Those three invasions replay differently from v96.
// 98 (owner, 2026-12-26: "enemies dying so fast that the resurrect does not happen"): when a
// fight ends, every living zombie with a Resurrect still banked spends it on whoever is down,
// even one that never left the deploy queue (resurrectAtFightEnd). A retreat does not count.
// The fight itself is unchanged; only who survives it can differ from v97.
// 99 (owner, 2026-12-29), Endless only: Green Thumb strengthens every healing ability, whoever
// carries it. It reached Garden zombies alone, so Old McZombie's Heal All and the Forest
// Zombie's Heal got nothing, and JackoZombie's Treat ignored healMult altogether. Endless runs
// holding Green Thumb with one of those three in the army replay differently from v98.
export const RAID_RULESET_VERSION = 99;
export const RAID_TICK_MS = 50;
/** The ORDINARY fight's clock in ticks (four minutes). A fight carries its own
 *  (`BattleSim.timeLimitMs`, six minutes on the dual invasions); `maxTicksFor` reads it. */
export const RAID_MAX_TICKS = 4 * 60 * 1000 / RAID_TICK_MS;
/** The longest any fight may run, in ticks — the dual invasions' six minutes. */
export const RAID_ABSOLUTE_MAX_TICKS = 6 * 60 * 1000 / RAID_TICK_MS;
/** A fight's own clock in ticks, Do or Die overtime included. */
export function maxTicksFor(sim: BattleSim): number {
  return Math.min(RAID_ABSOLUTE_MAX_TICKS, Math.round(sim.fightClockMs / RAID_TICK_MS));
}
/** Raised with the six-minute clock (from 512 / 32 KB): a longer fight with rulings, cancels,
 *  trapeze drops and fire taps transcribes more inputs. Raised again with ruleset 97, when
 *  the Mega-Robot's eye taps joined the transcript: a long fight spent 704 on taps alone. */
export const RAID_MAX_INPUTS = 1024;
export const RAID_MAX_TRANSCRIPT_BYTES = 96 * 1024;

export type RaidReplayInput =
  | { seq: number; tick: number; type: "bubble"; unitId: string }
  | { seq: number; tick: number; type: "ability"; abilityKey: string }
  | { seq: number; tick: number; type: "wallTap"; unitId: string }
  | { seq: number; tick: number; type: "fireTap"; unitId: string }
  | { seq: number; tick: number; type: "turnedTap"; unitId: string }
  | { seq: number; tick: number; type: "chargeTap"; unitId: string }
  | { seq: number; tick: number; type: "signPick"; offer: number; option: number }
  | { seq: number; tick: number; type: "castCancel"; slot?: number }
  | { seq: number; tick: number; type: "trapezeTap"; unitId: string }
  | { seq: number; tick: number; type: "grabberTap"; unitId: string; mouse?: boolean }
  | { seq: number; tick: number; type: "crabTap"; unitId: string; mouse?: boolean }
  | { seq: number; tick: number; type: "megaBotTap"; mouse?: boolean }
  | { seq: number; tick: number; type: "retreat" };

/** How far the server's replay had to depart from the client's account of the fight.
 *  Both counters are ZERO for a fight the two simulations agreed on; anything else is a
 *  divergence worth watching, which is how the ruleset-14 wall desync was caught. */
export interface ReplayDivergence {
  /** Ticks simulated BEYOND the client's `finalTick` to reach an outcome. */
  overrunTicks: number;
  /** Taps dropped because the server's fight had already ended when they arrived. */
  inputsAfterFinish: number;
  /** Well-formed taps the server's own sim REFUSED — its copy of that unit was in a
   *  different state than the player's. Dropped rather than fatal on the finish path
   *  (see `advanceRaidSegment`), and counted here so the desync stays queryable. */
  refusedInputs: number;
}

export type ReplayResult =
  | { ok: true; outcome: RaidOutcome; retreated: boolean; divergence: ReplayDivergence }
  | { ok: false; error: string };

export type SegmentResult =
  | { ok: true; snapshot: BattleSimSnapshot; finished: boolean; outcome?: RaidOutcome; retreated: boolean; lastSeq: number; divergence: ReplayDivergence }
  | { ok: false; error: string };

/** Advance an existing verifier snapshot. Input ticks/sequences remain global, while
 * only the new segment is simulated. A checkpoint never accepts retreat.
 *
 * `runToCompletion` is for the FINISH path only. Until ruleset 97 the Circus trapeze and
 * the Beach crab existed only on the client, so the player's fight and the server's were not
 * the same LENGTH. They are now, and this is the safety net should the two ever part again:
 * transcript ticks are coordinates in the CLIENT's timeline, and `finalTick`
 * therefore says when the player's fight ended, which is no reason to stop the server's
 * — but stopping there is what voided ~6% of all Circus/Beach victories. So the server
 * finishes its own fight, and a tap that arrives after it has done so is dropped rather
 * than fatal. Both effects are one-way self-harm: a dropped tap is help the server's
 * player never receives, and the overrun only ever runs the server's OWN deterministic
 * simulation to its own conclusion.
 *
 * A tap the sim REFUSES (`illegal_bubble` / `illegal_ability` / `illegal_wall_tap` /
 * `illegal_fire_tap` / `illegal_turned_tap` / `illegal_sign_pick`) is dropped the same way.
 * Five of the six are for the same reason; `illegal_sign_pick` is the exception and is
 * dropped for a different one — see the v58 note at the top of this file.
 * All five are the player HELPING their own army — releasing a charged zombie, spending an
 * activated move, chipping a wall, smothering a fire, breaking a converted zombie back
 * out — so a refusal is help the server's player never receives, and every consequence
 * lands on the
 * server's own outcome: a slower fight, fewer survivors, less reward. It cannot invent a
 * win. Holding them fatal instead cost 84 accounts their hazard-raid victories outright
 * (`clientWin` concedes losses only), which is a far worse answer than settling the
 * server's honest, un-helped fight. `refusedInputs` keeps the desync signal that caught
 * the ruleset-14 wall bug. Structurally malformed input (a non-string id, an unknown
 * type, a bad tick or sequence) remains fatal — that is a broken transcript, not a
 * disagreement about state. A checkpoint passes false: mid-fight segments stay exact. */
export function advanceRaidSegment(
  sim: BattleSim,
  startTick: number,
  finalTick: number,
  startingSeq: number,
  inputs: RaidReplayInput[],
  allowRetreat: boolean,
  runToCompletion = false
): SegmentResult {
  const maxTicks = maxTicksFor(sim);
  if (!Number.isInteger(startTick) || !Number.isInteger(finalTick) || finalTick < startTick || finalTick > maxTicks) {
    return { ok: false, error: "bad_final_tick" };
  }
  if (!Array.isArray(inputs) || inputs.length > RAID_MAX_INPUTS) return { ok: false, error: "too_many_inputs" };
  if (JSON.stringify(inputs).length > RAID_MAX_TRANSCRIPT_BYTES) return { ok: false, error: "transcript_too_large" };
  let lastSeq = startingSeq;
  let lastTick = startTick;
  let sawRetreat = false;
  for (const input of inputs) {
    if (sawRetreat) return { ok: false, error: "input_after_retreat" };
    if (!input || !Number.isInteger(input.seq) || input.seq !== lastSeq + 1) return { ok: false, error: "bad_sequence" };
    if (input.seq > RAID_MAX_INPUTS) return { ok: false, error: "too_many_inputs" };
    if (!Number.isInteger(input.tick) || input.tick < lastTick || input.tick > finalTick) return { ok: false, error: "bad_input_tick" };
    if (startTick > 0 && input.tick <= startTick) return { ok: false, error: "bad_input_tick" };
    if (input.type === "retreat" && !allowRetreat) return { ok: false, error: "retreat_requires_finish" };
    if (input.type === "retreat") sawRetreat = true;
    lastSeq = input.seq;
    lastTick = input.tick;
  }
  let cursor = 0;
  let retreated = false;
  let inputsAfterFinish = 0;
  let refusedInputs = 0;
  /** A well-formed tap the sim would not take. Fatal mid-fight, dropped at the finish. */
  const refuse = (error: string): { ok: false; error: string } | null => {
    if (!runToCompletion) return { ok: false, error };
    refusedInputs++;
    return null;
  };
  for (let tick = startTick; tick <= finalTick; tick++) {
    while (cursor < inputs.length && inputs[cursor].tick === tick) {
      const input = inputs[cursor++];
      if (sim.finished) {
        // The server's fight ended before the player's did. A tap cannot change an
        // outcome that is already settled, so drop it instead of failing the finish.
        if (!runToCompletion) return { ok: false, error: "input_after_finish" };
        inputsAfterFinish++;
        continue;
      }
      if (input.type === "bubble") {
        if (typeof input.unitId !== "string") return { ok: false, error: "illegal_bubble" };
        if (!sim.popBubble(input.unitId)) {
          const fatal = refuse("illegal_bubble");
          if (fatal) return fatal;
        }
      } else if (input.type === "ability") {
        if (typeof input.abilityKey !== "string") return { ok: false, error: "illegal_ability" };
        if (!sim.activate(input.abilityKey)) {
          const fatal = refuse("illegal_ability");
          if (fatal) return fatal;
        }
      } else if (input.type === "chargeTap") {
        if (typeof input.unitId !== "string") return { ok: false, error: "illegal_charge_tap" };
        if (!sim.tapCharge(input.unitId)) {
          const fatal = refuse("illegal_charge_tap");
          if (fatal) return fatal;
        }
      } else if (input.type === "wallTap") {
        // Only a live wall takes a tap, so this can neither reach a normal enemy nor
        // outrun the wall's own hit points: `tapWall` refuses everything else.
        if (typeof input.unitId !== "string") return { ok: false, error: "illegal_wall_tap" };
        if (!sim.tapWall(input.unitId)) {
          const fatal = refuse("illegal_wall_tap");
          if (fatal) return fatal;
        }
      } else if (input.type === "fireTap") {
        // Smothering a `pixelFire` burn. `tapFire` refuses anything that is not a live
        // player zombie actually alight, so this can neither reach another unit nor
        // extinguish a fire twice.
        if (typeof input.unitId !== "string") return { ok: false, error: "illegal_fire_tap" };
        if (!sim.tapFire(input.unitId)) {
          const fatal = refuse("illegal_fire_tap");
          if (fatal) return fatal;
        }
      } else if (input.type === "turnedTap") {
        // Chipping a converted pixel zombie. `tapTurned` refuses everything that is not a
        // live turned unit, so it cannot be aimed at an ordinary enemy or the boss.
        if (typeof input.unitId !== "string") return { ok: false, error: "illegal_turned_tap" };
        if (!sim.tapTurned(input.unitId)) {
          const fatal = refuse("illegal_turned_tap");
          if (fatal) return fatal;
        }
      } else if (input.type === "signPick") {
        // Choosing which class the Lawyer boss bars. Structurally malformed is fatal, as
        // everywhere else; a well-formed pick the sim will not take is dropped and
        // counted — see the v58 note above for why that one is a real (if unreachable)
        // divergence rather than help the server's player never receives.
        if (!Number.isInteger(input.offer) || input.offer < 0) return { ok: false, error: "illegal_sign_pick" };
        if (input.option !== 0 && input.option !== 1) return { ok: false, error: "illegal_sign_pick" };
        if (!sim.pickSign(input.offer, input.option)) {
          const fatal = refuse("illegal_sign_pick");
          if (fatal) return fatal;
        }
      } else if (input.type === "castCancel") {
        // Stopping the saucer's cast (raid 15). This one IS one-way self-harm in the
        // ordinary sense — a refused cancel is help the server's player never receives,
        // and the server then eats a disaster the client stopped — so it is dropped and
        // counted like the taps above rather than failing the finish.
        // `slot` picks which of a t10 dual cast; absent means 0, which is the only slot a
        // single cast has. Anything else structurally wrong is a broken transcript.
        if (input.slot !== undefined && input.slot !== 0 && input.slot !== 1) {
          return { ok: false, error: "illegal_cancel" };
        }
        if (!sim.cancelCast(input.slot ?? 0)) {
          const fatal = refuse("illegal_cancel");
          if (fatal) return fatal;
        }
      } else if (input.type === "trapezeTap") {
        // Dropping the raid-14 trapeze's catch where the swing is. The drop point is sim
        // state on both sides, so the input names only the artist; `tapTrapeze` refuses
        // anything that is not a trapeze carrying a zombie. One-way like the taps above: a
        // refused drop is a placement the server's player never got.
        if (typeof input.unitId !== "string") return { ok: false, error: "illegal_trapeze_tap" };
        if (!sim.tapTrapeze(input.unitId)) {
          const fatal = refuse("illegal_trapeze_tap");
          if (fatal) return fatal;
        }
      } else if (input.type === "grabberTap" || input.type === "crabTap") {
        // Beating a trapeze or a crab off the zombie it holds. Both refuse anything that is
        // not a live hazard of their own, or that lands inside the tap's own cooldown.
        if (typeof input.unitId !== "string") return { ok: false, error: "illegal_rescue_tap" };
        const mouse = input.mouse === true;
        if (!(input.type === "crabTap" ? sim.tapCrab(input.unitId, mouse) : sim.tapGrabber(input.unitId, mouse))) {
          const fatal = refuse("illegal_rescue_tap");
          if (fatal) return fatal;
        }
      } else if (input.type === "megaBotTap") {
        if (!sim.tapMegaBotEyes(input.mouse === true)) {
          const fatal = refuse("illegal_rescue_tap");
          if (fatal) return fatal;
        }
      } else if (input.type === "retreat") {
        retreated = true;
      } else return { ok: false, error: "bad_input_type" };
    }
    if (retreated || sim.finished || tick === finalTick) break;
    sim.step(RAID_TICK_MS);
  }
  // Breaking on `finished` above leaves every LATER tap unvisited. They are dropped for
  // the same reason as the ones the loop did see, so count them the same way.
  if (runToCompletion) inputsAfterFinish += inputs.length - cursor;
  // Past `finalTick` the transcript is exhausted (an input beyond it is `bad_input_tick`
  // above), so this is the server finishing its own unattended fight — no player help
  // reaches it. The fight's own clock (maxTicksFor) still caps it, and `future_finish` still
  // bounds what the client may CLAIM about elapsed wall-clock time.
  let overrunTicks = 0;
  if (runToCompletion && !retreated && !sim.finished) {
    while (!sim.finished && finalTick + overrunTicks < maxTicks) {
      sim.step(RAID_TICK_MS);
      overrunTicks++;
    }
  }
  return {
    ok: true,
    snapshot: sim.snapshot(),
    finished: sim.finished || retreated,
    outcome: sim.finished || retreated ? (retreated ? { ...sim.outcome(), win: false, survivors: [] } : sim.outcome()) : undefined,
    retreated,
    lastSeq,
    divergence: { overrunTicks, inputsAfterFinish, refusedInputs },
  };
}

/** Replay only outcome-relevant input against a server-built BattleSim. Rendering and
 * wall-clock frame cadence never enter this function. */
export function replayRaid(sim: BattleSim, finalTick: number, inputs: RaidReplayInput[]): ReplayResult {
  const advanced = advanceRaidSegment(sim, 0, finalTick, 0, inputs, true, true);
  if (!advanced.ok) return advanced;
  // Now only a genuine stalemate — neither side able to finish the other inside the
  // four-minute cap — leaves the replay without an outcome.
  if (!advanced.finished || !advanced.outcome) return { ok: false, error: "truncated_transcript" };
  return { ok: true, retreated: advanced.retreated, outcome: advanced.outcome, divergence: advanced.divergence };
}
