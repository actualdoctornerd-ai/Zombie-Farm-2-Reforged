// Zombie abilities in the sim: activated abilities (windup, cooldowns, groups), team
// auras, Mini Buddy, resurrection and healing. Split out of BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import { ACTIVATED_ABILITY, resurrectCharges } from "../../zombie/abilities";
import { getsBackUp } from "../../zombie/boundlessVitality";
import {
  deriveAttackIntervalMs, deriveHitDamage, deriveMaxHp, protectReduction, POWER_PER_STR,
} from "../combatStats";
import {
  CENTER_Y, CHARGE_X, COMBAT_ZONE_DEPTH, ENEMY_SPAWN_X, HEAL_AOE_MS, HEAL_BLOOM_MS, HEAL_BLOOM_POWER_MULT, HEAL_POWER_MULT, MINI_CARRIER_STUN_MS,
  MINI_ENEMY_STUN_MS, MINI_MOUNT_MS, SLAY_RIDE_STUN_MS_PER_REINDEER, SLAY_RIDE_TEAM, advanceSpeed,
} from "./constants";
import type { SimUnit } from "./units";
import { isSigned } from "./dualMechanics";
import { targetEnemy, wallInWay, blockerGap, cycleMs } from "./targeting";
import { bossMult, dealDamage, resurrect, stunEnemy } from "./combat";

/** Whether a move has any carrier inside its DISPLAY window — the span over which
 *  the battle strip keeps its button on screen. Wider than `readyToActivate`
 *  (which also demands off-cooldown and not-already-winding-up) precisely so the
 *  button stays put while its zombie charges and recharges.
 *
 *  Mini Buddy is the exception: its window is "an un-mounted Large short of
 *  deployment, with a Mini still behind it" — and it has no cooldown to wait out,
 *  so "on screen" and "a tap lands" are the same instant. Same predicate as
 *  `readyToActivate`, deliberately. */
export function abilityPresent(sim: BattleSim, key: string): boolean {
  if (key === "attachMini") return sim.players.some((p) => sim.canTakeMini(p));
  if (key === "slayRide") return sim.players.some((p) => sim.canSlayRide(p));
  return sim.players.some(
    (p) => inAttackPosition(sim, p) &&
      p.abilities.includes(key) && !p.usedAbilities.includes(key)
  );
}

export function activatedStatus(sim: BattleSim): { key: string; ready: number; present: boolean }[] {
  return sim.activatedKeys.map((key) => ({
    key,
    ready: sim.players.filter((p) => readyToActivate(sim, p, key)).length,
    present: abilityPresent(sim, key),
  }));
}

export function nextInGroup(sim: BattleSim, group: string[]): string {
  for (const key of group) if (sim.players.some((p) => readyToActivate(sim, p, key))) return key;
  for (const key of group) if (abilityPresent(sim, key)) return key;
  return group[0];
}

export function activatedGroupStatus(sim: BattleSim): { keys: string[]; key: string; ready: number; present: boolean }[] {
  return sim.activatedGroups.map((keys) => ({
    keys,
    key: nextInGroup(sim, keys),
    ready: sim.players.filter((p) => keys.some((k) => readyToActivate(sim, p, k))).length,
    present: keys.some((k) => abilityPresent(sim, k)),
  }));
}

export function teamAbilityStatus(sim: BattleSim): { key: string; count: number }[] {
  const deployed = sim.players.filter(
    (p) => p.alive && (p.state === "advance" || p.state === "fight")
  );
  return sim.teamKeys.map((key) => ({
    key,
    count: key === "ressurect"
      ? resurrectsLeft(sim)
      : deployed.filter((p) => p.abilities.includes(key)).length,
  }));
}

export function teamTotals(sim: BattleSim): {
    playerHp: number; playerMax: number; playerAlive: number;
    enemyHp: number; enemyMax: number; enemyAlive: number;
  } {
  let playerHp = 0, playerMax = 0, playerAlive = 0;
  let enemyHp = 0, enemyMax = 0, enemyAlive = 0;
  for (const u of sim.units) {
    // Totals count every unit, including a zombie still waiting to charge and an
    // enemy still queued off-screen.
    if (u.team === "player") {
      playerHp += Math.max(0, u.hp);
      playerMax += u.maxHp;
      if (u.alive) playerAlive++;
    } else {
      if (u.alive) enemyAlive++;
      if (u.isWall || u.isSummon) continue;
      enemyHp += Math.max(0, u.hp);
      enemyMax += u.maxHp;
    }
  }
  return {
    playerHp, playerMax: Math.max(1, playerMax), playerAlive,
    enemyHp, enemyMax: Math.max(1, enemyMax), enemyAlive,
  };
}

/** Recompute type auras from currently deployed carriers. Their source behavior
 *  adds percentages, so two holders contribute +20%, three +30%, and so on. */
export function refreshTeamAuras(sim: BattleSim): void {
  const counts = new Map(teamAbilityStatus(sim).map(({ key, count }) => [key, count]));
  const chivalry = counts.get("chivalry") ?? 0;
  const grace = counts.get("grace") ?? 0;
  const protect = counts.get("protect") ?? 0;
  const fortitude = counts.get("tankHitPointsBuff") ?? 0;
  for (const p of sim.players) {
    const stats = p.teamAuraStats;
    p.damageReduction = protectReduction(protect, p.abilities.includes("protect"));
    if (!stats) continue;
    const statCarriers = p.group === "Female" ? chivalry : p.group === "Regular" ? grace : 0;
    const lifeCarriers = statCarriers + (p.group === "Headless" ? fortitude : 0);
    const oldMaxHp = p.maxHp;
    const oldCooldown = p.cooldownMs;
    const str = stats.baseStr + stats.strPerCarrier * statCarriers;
    const dex = stats.baseDex + stats.dexPerCarrier * statCarriers;
    const con = stats.baseCon + stats.conPerCarrier * lifeCarriers;
    p.maxHp = Math.max(1, Math.round(deriveMaxHp(con)));
    // The dead stay at 0: a Fortitude carrier arriving used to hand every fallen Headless the
    // Life difference, which the army bar (teamTotals) then counted as ghost health. The
    // living keep at least 1: a carrier FALLING takes the bonus back, and that could leave a
    // zombie standing at 0 Life (alive, and fighting) until the next hit of any size.
    if (p.alive) p.hp = Math.max(1, Math.min(p.maxHp, p.hp + (p.maxHp - oldMaxHp)));
    p.power = str * POWER_PER_STR;
    p.damage = Math.max(1, Math.round(deriveHitDamage(p.power, p.attackMultiplier)));
    p.cooldownMs = deriveAttackIntervalMs(dex, "player");
    if (oldCooldown > 0 && p.timerMs > 0) p.timerMs *= p.cooldownMs / oldCooldown;
    p.moveSpeed = advanceSpeed(dex) * p.walkingSpeedMult;
  }
}

/** Which of two eligible zombies performs an activated move: the front-most, since it
 *  is nearest the enemy and already in the thick of it. There is no revived-exploder
 *  tiebreak to make — a revived zombie comes back with its one-use moves already spent
 *  (see `resurrect`), so it never re-enters this queue at all.
 *
 *  MINI BUDDY IS THE EXCEPTION (v37). It is the one move performed OFF the field, by a
 *  pair that has not deployed, and a waiting zombie's x is where it happens to be
 *  milling in the back group — `clusterHome` scatter plus a shuffle that re-rolls every
 *  few seconds. Ranking those by x hands the mount to an arbitrary Large that also
 *  changes with the clock. Take the carrier in the order it will DEPLOY instead: the
 *  brute going out next gets the mini going out next, which is the pairing the player
 *  is looking at when they tap. */
export function outranks(sim: BattleSim, candidate: SimUnit, current: SimUnit, key: string): boolean {
  if (key === "attachMini" || key === "slayRide") return sim.deployRank(candidate) < sim.deployRank(current);
  return candidate.x > current.x;
}

export function activate(sim: BattleSim, key: string): boolean {
  if (sim.finished) return false;
  const ab = ACTIVATED_ABILITY[key];
  if (!ab) return false;
  let pick: SimUnit | null = null;
  for (const p of sim.players) {
    if (!readyToActivate(sim, p, key)) continue;
    if (!pick || outranks(sim, p, pick, key)) pick = p;
  }
  if (!pick) return false;
  if (key === "attachMini") {
    const mini = sim.availableMini();
    if (!mini) return false;
    pick.buddyId = mini.id;
    mini.buddyCarrierId = pick.id;
    mini.buddyMountMs = MINI_MOUNT_MS;
    mini.state = "carried";
    mini.distracted = false;
    mini.awaitRelease = false;
    pick.usedAbilities.push(key);
    return true;
  }
  if (key === "slayRide") {
    const team = sim.availableReindeer().slice(0, SLAY_RIDE_TEAM);
    team.forEach((deer, i) => {
      deer.sleighLeadId = pick.id;
      deer.sleighSlot = i + 1;
      // One pulled out of the charge slot starts its focus over; Zanta's is the one that counts.
      deer.state = "waiting";
      deer.charge = 0;
      deer.distractStep = 0;
      deer.distracted = false;
      deer.awaitRelease = false;
    });
    pick.usedAbilities.push(key);
    return true;
  }
  if (key === "block") {
    pick.blockMs = 1000;
    pick.abilityCdMs = ab.cooldownMs;
    return true;
  }
  pick.windupKey = key;
  const windup = Math.max(1, pick.cooldownMs * ab.speedMultiplier * ab.damageTiming);
  pick.windupMs = windup;
  pick.windupTotal = windup;
  pick.abilityCdMs = ab.cooldownMs;
  // A one-use move is spent when the player COMMITS it, not when it pays off. The
  // wind-up is cancellable — knockback, pixelFire, and the two carry-off grabs all
  // clear `windupKey` — and Explode carries no cooldown to cover the gap, so marking
  // it at the payoff handed the move straight back every time its charge was
  // interrupted.
  if (ab.useOnce) pick.usedAbilities.push(key);
  return true;
}

/** Advance a charging zombie; on completion deliver the payoff blow. While it
 *  charges it makes no normal attacks (the wind-up is the trade-off) — the
 *  else-branch in the advance step is the only place `tryAttack` runs, so a unit
 *  holding a `windupKey` cannot land an ordinary swing at all.
 *
 *  `foe` is null when a suicide fuse burns down with nothing in front of the zombie.
 *  That is not an error case: the blast still goes off on schedule, and an area hit
 *  over an empty field simply damages nobody. Only a single-target payoff needs a
 *  target, and no suicide move has one. */
export function stepWindup(sim: BattleSim, p: SimUnit, foe: SimUnit | null, dtMs: number) {
  p.windupMs -= dtMs;
  if (p.windupMs > 0) return;
  const key = p.windupKey!;
  const ab = ACTIVATED_ABILITY[key]!;
  const dmg = Math.max(1, Math.round(p.damage * ab.damageFactor));
  if (ab.aoe) {
    for (const e of sim.enemies) {
      if (!e.alive || e.state === "queued" || e.state === "structure" || e.state === "descending") continue;
      // A converted pixel zombie is not a target for the army's damage, by blast any
      // more than by melee (see targetEnemy). It is one of YOUR zombies with a million
      // hit points, answerable only to taps; letting a blast chip it would put ability
      // kills and `playerDamage` against a unit the army is not supposed to be fighting.
      if (e.isTurned) continue;
      if (e.isBoss && !ab.hitBoss && (key === "explode" || key === "explodeV2")) continue;
      const hit = Math.max(1, Math.round(dmg * bossMult(p, e)));
      recordAbilityKill(sim, key, e, () => dealDamage(sim, e, hit, true));
      if (ab.stunMs) stunEnemy(sim, e, ab.stunMs, key, p);
      sim.playerDamage += hit;
    }
  } else if (foe) {
    const hit = Math.max(1, Math.round(dmg * bossMult(p, foe)));
    recordAbilityKill(sim, key, foe, () => dealDamage(sim, foe, hit, true));
    if (ab.stunMs) stunEnemy(sim, foe, ab.stunMs, key, p);
    sim.playerDamage += hit;
  }
  p.struckThisTick = true;
  sim.attacksLanded++;
  p.windupKey = null;
  p.windupMs = 0;
  // `useOnce` was already spent at activate() — a cancelled charge must not refund it.
  p.timerMs = cycleMs(sim, p, null); // resume normal attacks after a beat
  // Explode is a SUICIDE move: the zombie goes up with the blast and is a casualty of
  // the raid. Killed AFTER the payoff so the blast it just delivered still counts, and
  // through `dealDamage` rather than around it, so a Garden holder's Resurrect gets its
  // shot at the exploder exactly as it would at any other casualty.
  if (ab.suicide) {
    p.explodeFxSeq++;
    dealDamage(sim, p, p.hp, false);
  }
}

/** Slay Ride's crash (owner, 2026-12-11): "a big burst of damage that deploys a bunch of dudes
 *  at once". The sleigh blows up on what it hits like a Mini's Explode with no fuse and no
 *  casualty, and EVERY rider counts: each reindeer pulling it and Zanta add an Explode's 10x
 *  of their own hit (Zanta's Naughty List included), to every enemy on the field, with
 *  Explode Ver.2's reach so a boss takes it too. The stun is the sleigh's own, a second per
 *  reindeer, on the enemy it ran into. Riders = every unit still holding this ride's claim. */
export function sleighCrash(sim: BattleSim, p: SimUnit, foe: SimUnit): void {
  const factor = ACTIVATED_ABILITY.explodeV2!.damageFactor;
  const riders = sim.players.filter((q) => q.alive && q.sleighStun);
  for (const e of sim.enemies) {
    if (!e.alive || e.state === "queued" || e.state === "structure" || e.state === "descending") continue;
    if (e.isTurned) continue; // one of YOUR zombies, as for Explode
    const hit = Math.max(1, Math.round(riders.reduce((sum, q) => sum + q.damage * factor * bossMult(q, e), 0)));
    recordAbilityKill(sim, "slayRide", e, () => dealDamage(sim, e, hit, true));
    sim.playerDamage += hit;
  }
  stunEnemy(sim, foe, SLAY_RIDE_STUN_MS_PER_REINDEER * p.sleighTeam, "slayRide", p);
  foe.explodeFxSeq++;
  p.struckThisTick = true;
}

/** Run `deal` and note it if it was the blow that finished `target`.
 *
 *  Attribution is deliberately "was alive before, dead after" rather than anything
 *  the damage numbers imply: an area blast can land on an enemy already burning or
 *  mid-cascade, and only the transition actually identifies the killer. */
export function recordAbilityKill(sim: BattleSim, key: string, target: SimUnit, deal: () => void): void {
  const wasAlive = target.alive;
  deal();
  if (wasAlive && !target.alive) {
    sim.feats.abilityKills.push({ ability: key, boss: target.isBoss });
  }
}

/** What a Mini Buddy carrier is CHARGING AT: the nearest enemy that has actually come
 *  out and is standing on the field. Null when there is nothing to ram yet, in which
 *  case the carrier walks to its formation slot as usual and waits — it should not go
 *  and stand on the doorway a queued enemy has yet to walk through.
 *
 *  A blocker in the lane (a boss wall, an alien abductee) is a legitimate ram target;
 *  the caller clamps the destination to it anyway. A converted pixel zombie is NOT —
 *  `targetEnemy` refuses it, and this uses the same rule so the pair never charge a
 *  hazard the army is not supposed to be fighting. */
export function ramTargetFor(sim: BattleSim, carrier: SimUnit): SimUnit | null {
  const foe = targetEnemy(sim, carrier);
  if (!foe || (foe.state !== "hold" && foe.state !== "fight")) return null;
  return foe;
}

/** Dismount a Mini Buddy at the line. The shipped ram stuns the enemy for two
 *  seconds and the carrier for one; both zombies then remain in combat. */
export function deployMiniBuddy(sim: BattleSim, carrier: SimUnit, foe: SimUnit | null) {
  if (!carrier.buddyId) return;
  const mini = sim.players.find((p) => p.id === carrier.buddyId);
  carrier.buddyId = null;
  carrier.abilityCdMs = 0;
  carrier.stunMs = Math.max(carrier.stunMs, MINI_CARRIER_STUN_MS);
  if (foe) stunEnemy(sim, foe, MINI_ENEMY_STUN_MS, "attachMini", carrier);
  if (!mini || !mini.alive) return;
  mini.buddyCarrierId = null;
  mini.buddyMountMs = 0;
  mini.x = carrier.x - 10;
  mini.y = carrier.y;
  mini.prevX = mini.x;
  mini.prevY = mini.y;
  mini.charge = 1;
  mini.formOrder = carrier.formOrder + 0.25;
  mini.inLine = carrier.inLine; // put down beside its carrier: in line if the carrier is
  mini.state = "advance";
  mini.timerMs = cycleMs(sim, mini, null);
}

export function resurrectsLeft(sim: BattleSim): number {
  let left = 0;
  for (const p of sim.players) {
    if (canResurrect(sim, p)) left += resurrectCharges(p.abilities) - p.resurrectsUsed;
  }
  return left;
}

/** Spend one of a holder's banked revives; the latch closes on the last one. */
export function spendResurrect(_sim: BattleSim, holder: SimUnit): void {
  holder.resurrectsUsed++;
  if (holder.resurrectsUsed >= resurrectCharges(holder.abilities)) holder.resurrectUsed = true;
}

/** GROUND TRUTH (`-[ZombieActorGarden canRez]` 0x7c745): the ability must be `active`
 *  and `unlocked`, which is the source game's way of spelling "carried and not yet
 *  spent" — `ressurectZombie:` sets `setConsumed:YES` / `setActive:NO` on tag 29 the
 *  moment it fires, so each holder revives exactly once per fight.
 *
 *  The holder is whoever CARRIES the ability, not the Garden body (v51): the source
 *  only ever handed Resurrect to Gardens, so `canRez` living on ZombieActorGarden was
 *  a fact about its ladder, not a rule about bodies. Since the Minis Proto Zombie and
 *  Zombug carry it at tier 3, a holder standing in the LINE polls the corpse backlog
 *  from there — same window (deployed, alive, unspent), same most-recent-corpse pick —
 *  and it stays a fighter: no support station, no deploy-last (CombatEngine's
 *  `supportsFromRear` is still Garden-only on purpose). */
export function canResurrect(_sim: BattleSim, p: SimUnit): boolean {
  return (
    p.alive && !p.taken &&
    (p.state === "advance" || p.state === "fight") &&
    resurrectCharges(p.abilities) > 0 && !p.resurrectUsed
  );
}

/** Poll Resurrect against the corpse backlog, the way `-[ZombieActorGarden fightUpdate:]`
 *  (0x7bf39) does: every holder in a position to cast checks `canRez` each frame rather
 *  than reacting to a death event. Two consequences the instant-on-death model missed —
 *  a holder deployed after a casualty still brings that casualty back, and the target is
 *  the MOST RECENT corpse at cast time (`ressurectZombie:` reads the last element of
 *  `defeatedZombies` and ignores its own argument), not whoever happened to die last tick.
 *
 *  Returns the holders that cast this step. The source game gives Resurrect and Heal ONE
 *  shared cast slot and checks `canRez` first (0x7c0a8, before the `canHeal` branch), so
 *  a holder that revives does not also heal on the same beat. */
export function stepResurrect(sim: BattleSim): Set<string> {
  const cast = new Set<string>();
  if (!sim.fallen.length) return cast;
  for (const healer of sim.players) {
    if (!sim.fallen.length) break;
    if (!canResurrect(sim, healer) || wallInWay(sim, healer)) continue;
    if (isSigned(sim, healer)) continue; // benched: it is walking away, not reviving
    const corpseId = sim.fallen[sim.fallen.length - 1];
    const corpse = sim.players.find((p) => p.id === corpseId);
    if (!corpse) {
      sim.fallen.pop(); // unreachable in practice; never let a bad id wedge the backlog
      continue;
    }
    resurrect(sim, healer, corpse);
    cast.add(healer.id);
  }
  return cast;
}

/** Settle the backlog when the fight is over (owner, 2026-12-26, ruleset 98): every revive
 *  still banked is spent on whoever is still down. `stepResurrect` only sees holders already
 *  out on the field, before the tick's blows land, so a fight won quickly used to bury
 *  zombies a healer still queued at the back could have saved, along with anyone who fell on
 *  the deciding tick. The fight is over, so where the holder stands does not matter: queued,
 *  stunned, behind a wall or carried off, it casts as long as it is alive and unspent.
 *
 *  Zombies that will be lost come first, latest to fall first as in battle. One that gets up
 *  by itself (Boundless Vitality) is never worth a revive, and a loaned zombie goes last.
 *  A revived holder is spent, so nothing chains. A retreat never gets here: the army ran. */
export function resurrectAtFightEnd(sim: BattleSim): void {
  const corpses = sim.fallen
    .map((id) => sim.players.find((p) => p.id === id))
    .filter((p): p is SimUnit => !!p && !p.alive && !getsBackUp(p.abilities))
    .reverse()
    .sort((a, b) => Number(!!a.loaned) - Number(!!b.loaned));
  if (!corpses.length) return;
  const holders = sim.players.filter((p) => p.alive && !p.resurrectUsed && resurrectCharges(p.abilities) > 0);
  let revived = 0;
  for (const healer of holders) {
    while (!healer.resurrectUsed && corpses.length) {
      const corpse = corpses.shift()!;
      resurrect(sim, healer, corpse);
      // Every revive lands on the charge spot. In battle they walk off it one by one; here
      // they would march out stacked on top of each other, so they file up behind it.
      corpse.x = corpse.prevX = CHARGE_X - REVIVE_FILE_GAP * revived;
      corpse.y = corpse.prevY = CENTER_Y + (revived % 2 ? REVIVE_FILE_GAP / 2 : 0);
      revived++;
    }
  }
}

/** Spacing between zombies stood up together by `resurrectAtFightEnd` (sim px). */
const REVIVE_FILE_GAP = 44;

/** A PvP DEFENDER's Resurrect: a living defending holder brings back the most recent
 *  fallen defender at full Life. It walks back in from the edge to its station (or
 *  Teleports there), with its one-use moves spent, exactly like a revived attacker. */
export function stepDefenderResurrect(sim: BattleSim): Set<string> {
  const cast = new Set<string>();
  if (!sim.fallenDefenders.length) return cast;
  for (const healer of sim.enemies) {
    if (!sim.fallenDefenders.length) break;
    if (!healer.alive || healer.resurrectUsed || !resurrectCharges(healer.abilities)) continue;
    if (healer.state !== "hold" && healer.state !== "fight") continue;
    const corpseId = sim.fallenDefenders.pop()!;
    const corpse = sim.enemies.find((e) => e.id === corpseId);
    if (!corpse || corpse.alive) continue;
    spendResurrect(sim, healer);
    corpse.alive = true;
    corpse.hp = corpse.maxHp;
    corpse.state = "emerging";
    corpse.x = ENEMY_SPAWN_X;
    corpse.y = corpse.stationY ?? CENTER_Y;
    corpse.prevX = corpse.x;
    corpse.prevY = corpse.y;
    corpse.stunMs = 0;
    corpse.shield = 0;
    for (const key of corpse.abilities) {
      if (ACTIVATED_ABILITY[key]?.useOnce && !corpse.usedAbilities.includes(key)) corpse.usedAbilities.push(key);
    }
    if (resurrectCharges(corpse.abilities)) corpse.resurrectUsed = true;
    corpse.healFxSeq++;
    cast.add(healer.id);
  }
  return cast;
}

/** Authentic Garden support, now carried by whoever holds the ability. Heal selects
 *  the most injured OTHER deployed zombie with missing Life and restores 50% of the
 *  healer's Power. Heal All independently fires every 20 seconds for the same amount.
 *  Bloom is a Heal All that comes round every HEAL_BLOOM_MS and waits for a wound: due with
 *  nobody hurt, it holds the cast, where Heal All spends it and starts the 20 seconds again.
 *  An off-Garden holder is held back while it is swinging — see healSuppressed. */
export function stepHealing(sim: BattleSim, dtMs: number, rezCast: ReadonlySet<string>, roster: SimUnit[] = sim.players) {
  // Order in Court (raid 12): no healing lands on the army while the ruling stands.
  // Resurrect is stepped separately and is untouched — the ruling is about healing.
  if (roster === sim.players && sim.rulingFx.noHeal) return;
  const deployed = roster.filter(
    (p) => p.alive &&
      // "hold" is the enemy side's standing state; no player is ever in it, so this
      // is byte-identical for raids and for the attacking army.
      (p.state === "advance" || p.state === "fight" || p.state === "hold")
  );
  for (const healer of deployed) {
    if (!sim.isHealer(healer)) continue;
    // Benched by the placard. This is the half of "no abilities" the walk-off branch
    // cannot cover: healing is stepped from here over the whole roster, not from the
    // unit's own march, so a sad Garden zombie would otherwise keep topping the line up
    // from the back — which is exactly the support the sign is supposed to remove.
    if (isSigned(sim, healer)) continue;
    if (rezCast.has(healer.id)) continue; // spent this beat's cast on the revive
    // A lane blocker takes priority over Garden support work. Note that `wallInWay` no
    // longer counts a blocker a healer was never marching past (see there): at its
    // station a Garden zombie keeps healing straight through an abductee or a wall, and
    // this gate only trips if one ever ends up close enough to be fighting one.
    if (wallInWay(sim, healer)) {
      healer.healTimerMs = Math.max(healer.healTimerMs, 250);
      continue;
    }
    const amount = Math.max(1, Math.round(healer.power * HEAL_POWER_MULT * healer.healMult));
    // A held cast is BANKED, not dropped: the timer still runs down, then parks at zero
    // until the first gap and fires the moment one opens. Resetting it instead would all
    // but silence a front-line carrier — Heal All is a flat 20-second timer, so it would
    // only ever land when its expiry happened to coincide with a gap. Parking at exactly
    // zero (rather than letting it run negative) keeps the held state a single value, so
    // a checkpoint taken mid-hold replays identically however long the hold ran.
    const held = sim.healSuppressed(healer);

    if (healer.abilities.includes("heal")) {
      healer.healTimerMs -= dtMs;
      if (healer.healTimerMs <= 0 && held) healer.healTimerMs = 0;
      else if (healer.healTimerMs <= 0) {
        const candidates = deployed.filter(
          (p) => p.id !== healer.id && p.hp > 0 && p.hp < p.maxHp
        );
        if (candidates.length) {
          const target = candidates.reduce(
            (a, b) => b.hp / b.maxHp < a.hp / a.maxHp ? b : a
          );
          target.hp = Math.min(target.maxHp, target.hp + amount);
          target.healFxSeq++;
          healer.healCastSeq++;
          healer.healTimerMs = healer.cooldownMs;
        } else {
          healer.healTimerMs = 250;
        }
      }
    }

    const bloom = healer.abilities.includes("healBloom");
    if (bloom || healer.abilities.includes("healAOE")) {
      healer.healAoeTimerMs -= dtMs;
      if (healer.healAoeTimerMs <= 0 && held) healer.healAoeTimerMs = 0;
      else if (healer.healAoeTimerMs <= 0) {
        const damaged = deployed.filter((p) => p.hp > 0 && p.hp < p.maxHp);
        const each = bloom
          ? Math.max(1, Math.round(healer.power * HEAL_BLOOM_POWER_MULT * healer.healMult)) : amount;
        for (const target of damaged) {
          target.hp = Math.min(target.maxHp, target.hp + each);
          target.healFxSeq++;
        }
        if (damaged.length) healer.healCastSeq++;
        if (bloom) healer.healAoeTimerMs = damaged.length ? HEAL_BLOOM_MS : 250;
        else healer.healAoeTimerMs += HEAL_AOE_MS;
      }
    }
  }
}

/** A player unit is READY for an activated move when it's alive, in the thick of
 *  the fight, off cooldown, and not already charging one.
 *
 *  A SUICIDE move (Explode) reads "in the thick of the fight" as position alone —
 *  the same test the button's own display window uses — rather than demanding an
 *  enemy be standing there this instant. It is a fuse the player lights on their own
 *  timing: waiting for a target defeats the purpose, and `state` flips out of "fight"
 *  in every gap between one enemy dying and the next walking on, which made the one
 *  move you most want to pre-time the one move you could not. */
export function readyToActivate(sim: BattleSim, p: SimUnit, key: string): boolean {
  if (p.usedAbilities.includes(key)) return false;
  // Overruled (raid 12): the move is off the table while the ruling stands. Here rather
  // than at the tap so the strip's button goes dark with it.
  if (sim.rulingFx.overruled.has(key)) return false;
  // A benched zombie offers no button. Checked here rather than at the tap so the strip's
  // ready-count drops with it — a button that lights up and then refuses is worse than a
  // button that visibly goes away.
  if (isSigned(sim, p)) return false;
  // Mini Buddy is the one move performed OFF the field, so it does not go through
  // the in-position test below at all — see `canTakeMini` for its window (any
  // time before the carrier has deployed).
  if (key === "attachMini") return sim.canTakeMini(p);
  if (key === "slayRide") return sim.canSlayRide(p);
  // Strictly a WIDENING for suicide moves: everything that could be lit before still
  // can, plus the standing-in-position-with-nothing-to-hit case.
  const engaged = p.state === "fight" ||
    (!!ACTIVATED_ABILITY[key]?.suicide && inAttackPosition(sim, p));
  return (
    p.alive &&
    p.team === "player" &&
    p.abilities.includes(key) &&
    engaged &&
    !p.windupKey &&
    p.abilityCdMs <= 0
  );
}

/** A deployed zombie that has reached striking range — IN POSITION to attack,
 *  whether or not an enemy happens to be standing in front of it this instant.
 *
 *  This is the sim's own attack gate (see the advance step: `inCombatZone ||
 *  atBlockingWall`) with the enemy-arrived clause dropped. That clause is what
 *  flips `state` back to "advance" in every gap between one enemy dying and the
 *  next walking on, so a button driven off `state === "fight"` strobed on and off
 *  and left the player nothing steady to time a wind-up into. Position alone only
 *  moves forward, so it holds still. */
export function inAttackPosition(sim: BattleSim, p: SimUnit): boolean {
  if (!p.alive || p.team !== "player") return false;
  if (p.state !== "advance" && p.state !== "fight") return false;
  const wall = wallInWay(sim, p);
  if (wall) return Math.abs(wall.x - p.x) <= blockerGap(sim, wall) + 2;
  return p.x >= sim.frontX - COMBAT_ZONE_DEPTH;
}
