// Dual-invasion mechanics in the sim: the captain duel, slam charges, stacks, the focus
// bubble casts and the judge's sign/rulings. Split out of BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import {
  autoPickFor, OVERRULED_ABILITIES, RULING_EMBOLDEN, RULING_SLOW, RULING_WEAKEN, rulingKey,
  rulingsFor, signOfferAt, POISE_THRESHOLD, PORTAL_FRACTION, type BubbleAction, type BubbleConfig,
  type Ruling, type SignOffer,
} from "../dualInvasion";
import {
  BOSS_STRUCT_X, BOSS_STRUCT_Y, CENTER_Y, CHARGE_X, DEATH_BLAST_REACH, SIGN_RETREAT_SPEED,
} from "./constants";
import type { SimUnit } from "./units";
import { cycleMs } from "./targeting";
import { uninterruptible, dealDamage, frontAreaPlayers } from "./combat";
import { freeBozos } from "./bigTop";
import { holdXOf } from "./formation";
import { spawnEnemy } from "./boss";

/** The pirate captain (raid 13), or null on every other fight. */
export function captain(sim: BattleSim): SimUnit | null {
  if (!sim.duel) return null;
  return sim.enemies.find((e) => !!e.chargeCfg) ?? null;
}

/** The captain has walked on and is still standing: the duel is on. */
export function captainOut(sim: BattleSim): boolean {
  const c = captain(sim);
  return !!c && c.alive && c.state !== "queued";
}

/** Whether this enemy is standing down for the duel: an ordinary wave body while the
 *  captain is out. Never the captain, the boss, a wall or anything summoned. */
export function standsDown(sim: BattleSim, e: SimUnit): boolean {
  if (!sim.duel || e.chargeCfg || e.isBoss || e.isWall || e.isSummon || e.isTurned) return false;
  return captainOut(sim);
}

/** The smoke bomb: every deployed zombie out on the lane is pushed back, clear of the
 *  doorway. Healers at the rear station and zombies still filing out of the queue are
 *  left where they are — this is room for a duel, not a rout. */
export function smokeBomb(sim: BattleSim) {
  const push = sim.duel?.smokePushX ?? 0;
  sim.smokeSeq++;
  if (push <= 0) return;
  for (const p of sim.players) {
    if (!p.alive || p.taken || (p.state !== "advance" && p.state !== "fight")) continue;
    if (p.x <= sim.supportX + 0.5) continue;
    p.x = Math.max(sim.supportX, p.x - push);
    p.prevX = p.x;
    p.vx = 0;
    p.inLine = false;
    p.state = "advance";
    p.windupKey = null;
    p.windupMs = 0;
  }
}

/** The smoke swap (raid 13, t9+): while the captain is out, he and the ninja trade places
 *  every `swapMs`. The ninja comes down to the captain's spot and fights; the captain goes
 *  up to the perch, where nothing can reach him and his charge waits. */
export function stepDuel(sim: BattleSim, dtMs: number) {
  const cfg = sim.duel;
  const boss = sim.boss;
  if (!cfg || !boss) return;
  const cap = captain(sim);
  const capOnDuty = !!cap && cap.alive && (cap.state === "hold" || cap.state === "fight" || cap.state === "structure");
  // The captain gone: the ninja does not stay down in his place.
  if (!capOnDuty) {
    if (sim.ninjaDown) duelSwap(sim, false);
    return;
  }
  if (!cfg.swapMs || sim.ninjaRetreated || !boss.alive) return;
  if (sim.swapTimerMs <= 0) sim.swapTimerMs = cfg.swapMs;
  sim.swapTimerMs -= dtMs;
  if (sim.swapTimerMs > 0) return;
  sim.swapTimerMs = cfg.swapMs;
  duelSwap(sim, !sim.ninjaDown);
}

/** Put the ninja on the ground (`down`) or back on his perch, and the captain in the
 *  other place. */
export function duelSwap(sim: BattleSim, down: boolean) {
  const boss = sim.boss;
  const cap = captain(sim);
  if (!boss || down === sim.ninjaDown) return;
  sim.smokeSeq++;
  if (down) {
    if (!cap || !cap.alive) return;
    sim.duelGroundX = cap.x;
    cap.state = "structure";
    cap.x = BOSS_STRUCT_X;
    cap.y = BOSS_STRUCT_Y;
    boss.state = "hold";
    boss.x = sim.duelGroundX;
    boss.y = CENTER_Y;
    sim.ninjaDown = true;
  } else {
    boss.state = "structure";
    boss.x = boss.stationX ?? BOSS_STRUCT_X;
    boss.y = boss.stationY ?? BOSS_STRUCT_Y;
    if (cap && cap.alive && cap.state === "structure") {
      cap.state = "hold";
      cap.x = sim.duelGroundX || holdXOf(sim, cap);
      cap.y = CENTER_Y;
    }
    sim.ninjaDown = false;
  }
  for (const u of [boss, cap]) {
    if (!u) continue;
    u.prevX = u.x;
    u.prevY = u.y;
    u.vx = 0;
    u.vy = 0;
    u.timerMs = cycleMs(sim, u, null);
  }
}

/** A filled bar: the wind-up is abandoned and he has to start again, after a rest. */
export function breakCharge(_sim: BattleSim, u: SimUnit) {
  u.chargeMs = 0;
  u.poise = 0;
  u.chargeFrac = 0;
  u.chargeRestMs = u.chargeCfg?.recoveryMs ?? 0;
  // A broken charge STAGGERS him: the window the duel is built around (raid 13).
  u.staggerMs = u.chargeCfg?.staggerMs ?? 0;
  u.chargeBreakSeq++;
}

/** Advance the pirate captain's slam charge by one tick. Named apart from `stepCharge`,
 *  which is the ZOMBIE side's focus bar and an unrelated thing that shares the word.
 *
 *  He only winds up while ENGAGED — a charge that ran while he was still walking in would
 *  land its slam on a line that had not met him yet, and the player would have had no
 *  window in which to answer it. */
export function stepSlamCharge(sim: BattleSim, u: SimUnit, dtMs: number) {
  const cfg = u.chargeCfg;
  if (!cfg || !u.alive) return;
  if (u.staggerMs > 0) u.staggerMs = Math.max(0, u.staggerMs - dtMs);
  if (u.chargeLockMs > 0) u.chargeLockMs = Math.max(0, u.chargeLockMs - dtMs);
  if (u.chargeRestMs > 0) {
    u.chargeRestMs = Math.max(0, u.chargeRestMs - dtMs);
    return;
  }
  if (u.stunMs > 0) return; // an ordinary stun landed between charges: he is not winding up
  if (u.chargeMs <= 0) {
    if (u.state !== "fight" && u.state !== "hold") return;
    // A front-area move (the Video Games gout and shield slam, ruleset 92) waits for a zombie
    // to be in reach: an enemy standing ready with nobody in front of it would otherwise
    // spend its opening gout, or a slam, on empty ground.
    if (cfg.target === "front-area" &&
        frontAreaPlayers(sim, u, sim.engageDistance + DEATH_BLAST_REACH).length === 0) return;
    u.chargeMs = cfg.windupMs;
    u.poise = 0;
  }
  u.chargeMs = Math.max(0, u.chargeMs - dtMs);
  u.chargeFrac = cfg.windupMs > 0 ? 1 - u.chargeMs / cfg.windupMs : 0;
  // Iron will (raid 13, t10): the bar drains unless it keeps being filled, so the stuns
  // that break it have to land together.
  if (cfg.poiseDrainPerSec > 0 && u.poise > 0) {
    u.poise = Math.max(0, u.poise - (cfg.poiseDrainPerSec * dtMs) / 1000);
  }
  if (u.chargeMs > 0) return;
  if (cfg.target === "front-area") {
    // The Video Games gout and shield slam (ruleset 92): every deployed zombie within reach
    // of the front, the same reach the Volatile Remains blast uses (the front line and the
    // band behind it). A flat part, a share of each zombie's OWN hit points, a stun, and
    // a burn left behind, each optional (ChargeConfig).
    const reach = sim.engageDistance + DEATH_BLAST_REACH;
    for (const p of frontAreaPlayers(sim, u, reach)) {
      const dmg = cfg.damage * u.chargeTapScale + (cfg.burstPct ?? 0) * p.maxHp;
      if (dmg > 0) sim.dealEnemyDamage(p, dmg);
      p.struckThisTick = true;
      if (!p.alive) continue;
      if (cfg.stunMs && !uninterruptible(sim, p)) p.stunMs = Math.max(p.stunMs, cfg.stunMs);
      if (cfg.burnPct && cfg.burnMs) {
        // A fresh gout re-lights the burn rather than stacking a second one.
        p.dotMs = cfg.burnMs;
        p.dotPerMs = (cfg.burnPct * p.maxHp) / cfg.burnMs;
      }
    }
    u.chargeLockMs = cfg.lockoutMs ?? 0;
  } else if (cfg.target === "front-deployed") {
    const target = sim.players
      .filter((p) => p.alive && !p.taken && sim.onField(p))
      .sort((a, b) => b.x - a.x)[0];
    if (target) sim.dealEnemyDamage(target, cfg.damage * u.chargeTapScale);
  } else {
    // Pirate's standard slam hits every deployed zombie; Endless bruisers can opt into
    // a telegraphed single-target hit to produce focused casualties instead of a wipe.
    for (const p of sim.players) {
      if (!p.alive || p.taken) continue;
      if (!sim.onField(p)) continue;
      sim.dealEnemyDamage(p, cfg.damage);
    }
  }
  u.chargeFrac = 0;
  u.poise = 0;
  u.chargeTapScale = 1;
  u.chargeRestMs = cfg.recoveryMs;
  u.chargeSlamSeq++;
}

/** How tall a circus stack is FIGHTING at right now: how many of its own hit-point
 *  pools are still standing, capped by how far it has climbed. 1 for everything that is
 *  not a stack, so every caller can multiply by it unconditionally.
 *
 *  Derived rather than stored, which is what makes toppling free: damage lands on one
 *  pool and the height follows it down in the same tick, with nothing to keep in step. */
export function stackHeight(_sim: BattleSim, u: SimUnit): number {
  if (u.stackBaseHp <= 0) return 1;
  return Math.max(1, Math.min(u.stackMax, Math.ceil(u.hp / u.stackBaseHp)));
}

/** Grow the towers, and record a topple when one has lost a level since last tick.
 *
 *  A stack only climbs while it is STANDING ON THE FIELD — a tower still queued at the
 *  doorway that grew on the clock would walk on at full height, which removes the whole
 *  race the mechanic is: the player is supposed to be able to reach it before it tops
 *  out. */
export function stepStacks(sim: BattleSim, dtMs: number) {
  for (const e of sim.enemies) {
    if (e.stackBaseHp <= 0) continue;
    const height = stackHeight(sim, e);
    if (height < e.stackSeen) {
      e.stackToppleSeq++;
      // A bozo knocked off the stack is one of yours coming back (raid 14).
      if (e.isBozoStack) freeBozos(sim, e, height);
    }
    e.stackSeen = height;
    if (!e.alive || e.state === "queued" || e.stackGrowMs <= 0) continue;
    if (e.stackMax >= e.stackCeiling) continue;
    e.stackTimerMs -= dtMs;
    if (e.stackTimerMs > 0) continue;
    e.stackTimerMs += e.stackGrowMs;
    e.stackMax++;
    // Another midget climbs on: the tower gains a whole pool, both in what it can lose
    // and in what it currently has. A stack the player has already knocked down to one
    // level therefore rebuilds from where it stands rather than from full.
    e.maxHp += e.stackBaseHp;
    e.hp += e.stackBaseHp;
    e.stackSeen = stackHeight(sim, e);
  }
}

export function bubbleCast(sim: BattleSim): { actions: BubbleAction[]; cancelled: number | null } | null {
  const cfg = sim.bubbleCfg;
  if (!cfg || !cfg.cycle.length || sim.bubbleCastMs <= 0) return null;
  if (!sim.boss || !sim.boss.alive) return null;
  const n = cfg.dualCast ? 2 : 1;
  const actions: BubbleAction[] = [];
  for (let k = 0; k < n; k++) actions.push(cfg.cycle[(sim.bubbleIndex + k) % cfg.cycle.length]);
  return { actions, cancelled: sim.bubbleCancelledSlot };
}

export function bubbleAction(sim: BattleSim): BubbleAction | null {
  const cast = bubbleCast(sim);
  if (!cast) return null;
  const i = cast.actions.findIndex((_, k) => k !== cast.cancelled);
  return i < 0 ? null : cast.actions[i];
}

export function bubbleProgress(sim: BattleSim): number {
  const cfg = sim.bubbleCfg;
  if (!cfg || !bubbleCast(sim) || cfg.castMs <= 0) return 0;
  return Math.max(0, Math.min(1, 1 - sim.bubbleCastMs / cfg.castMs));
}

export function cancelsLeft(sim: BattleSim): number {
  return sim.bubbleCfg ? sim.cancels : 0;
}

export function bubbleGiantBot(sim: BattleSim): boolean {
  return !!sim.bubbleCfg?.giantBot;
}

export function cancelLocked(sim: BattleSim): boolean {
  const cfg = sim.bubbleCfg;
  return !!cfg && cfg.lockout && sim.lastCancelActivation === sim.bubbleActivation - 1;
}

export function chargeStatus(sim: BattleSim): {
    id: string;
    windupMsLeft: number;
    windupTotalMs: number;
    poise: number;
    threshold: number;
  } | null {
  for (const e of sim.enemies) {
    if (!e.chargeCfg || e.chargeCfg.interruptible || !e.alive || e.chargeMs <= 0) continue;
    return {
      id: e.id,
      windupMsLeft: e.chargeMs,
      windupTotalMs: e.chargeCfg.windupMs,
      poise: e.poise,
      threshold: e.chargeCfg.poiseThreshold ?? POISE_THRESHOLD,
    };
  }
  return null;
}

export function hasCharge(sim: BattleSim): boolean {
  return sim.enemies.some((e) => !!e.chargeCfg && !e.chargeCfg.interruptible && e.alive);
}

export function chargerOnField(sim: BattleSim): boolean {
  return sim.enemies.some((e) => !!e.chargeCfg && !e.chargeCfg.interruptible && e.alive && e.state !== "queued");
}

export function cancelCast(sim: BattleSim, slot = 0): boolean {
  const cfg = sim.bubbleCfg;
  if (!cfg || sim.finished) return false;
  const cast = bubbleCast(sim);
  if (!cast || sim.cancels <= 0 || cancelLocked(sim)) return false;
  if (!Number.isInteger(slot) || slot < 0 || slot >= cast.actions.length) return false;
  if (cast.cancelled !== null) return false; // one cancel per activation
  sim.cancels--;
  sim.lastCancelActivation = sim.bubbleActivation;
  sim.bubbleCancelSeq++;
  if (cast.actions.length > 1) {
    sim.bubbleCancelledSlot = slot;
    return true;
  }
  endActivation(sim, cfg);
  return true;
}

/** Close the activation on the table: the cycle moves past it and the quiet begins. */
export function endActivation(sim: BattleSim, cfg: BubbleConfig) {
  sim.bubbleCastMs = 0;
  sim.bubbleIndex += cfg.dualCast ? 2 : 1;
  sim.bubbleActivation++;
  sim.bubbleCancelledSlot = null;
  sim.bubbleGapMs = cfg.gapMs;
}

/** Run the bubble's clock: quiet, then a charge, then the thing happens.
 *
 *  Gated on a LIVE BOSS rather than on its perch, unlike every other boss action. The
 *  saucer never comes down — it is a sky perch — and a bubble is something it is
 *  thinking, not something it is standing up to do. */
export function stepBubble(sim: BattleSim, dtMs: number) {
  const cfg = sim.bubbleCfg;
  if (!cfg || !cfg.cycle.length) return;
  if (!sim.boss || !sim.boss.alive) return;
  if (sim.bubbleGapMs > 0) {
    sim.bubbleGapMs -= dtMs;
    if (sim.bubbleGapMs <= 0) sim.bubbleCastMs = cfg.castMs;
    return;
  }
  if (sim.bubbleCastMs <= 0) { sim.bubbleCastMs = cfg.castMs; return; }
  sim.bubbleCastMs -= dtMs;
  if (sim.bubbleCastMs > 0) return;
  const n = cfg.dualCast ? 2 : 1;
  for (let k = 0; k < n; k++) {
    if (k === sim.bubbleCancelledSlot) continue;
    fireBubble(sim, cfg, cfg.cycle[(sim.bubbleIndex + k) % cfg.cycle.length]);
  }
  endActivation(sim, cfg);
  sim.bubbleFireSeq++;
}

/** What each cast does. Each one is deliberately modest — the fight's difficulty is in
 *  choosing which to eat, not in any single one being unanswerable. */
export function fireBubble(sim: BattleSim, cfg: BubbleConfig, action: BubbleAction) {
  switch (action) {
    case "wall": {
      // The same blocker the boss specials drop, at the same place and with the same
      // "already past it" latch — see the `wall` case in runSpecial. It lands at
      // `supportX`, INSIDE the player's half, so it cuts reinforcements off rather than
      // barring the line that has already gone by.
      const wt = sim.bubbleWall;
      if (!wt || sim.enemies.some((e) => e.alive && e.isWall)) break;
      const wall = spawnEnemy(sim, wt);
      wall.isWall = true;
      wall.isBlocker = true;
      wall.state = "hold";
      wall.x = sim.supportX;
      wall.y = CENTER_Y;
      wall.prevX = wall.x;
      wall.prevY = wall.y;
      wall.vx = 0;
      wall.vy = 0;
      for (const p of sim.players) {
        if (p.alive && p.x > wall.x + 0.5) p.passedBlockers.push(wall.id);
      }
      break;
    }
    case "aoe": {
      // Everything that has left the staging area, at once. Through `dealDamage` so the
      // one-shot floor still applies: this is meant to hurt an army, not delete one.
      // `onField`, not a hand-written state list: that one let a Mini riding a queued
      // Large ("carried") take the full blast before it ever deployed.
      for (const p of sim.players) {
        if (!p.alive || p.taken || !sim.onField(p)) continue;
        dealDamage(sim, p, cfg.aoeDamage, false);
      }
      break;
    }
    case "robot": {
      // A JunkBot beamed down at the doorway. It walks on at once (its own `deployAtMs`,
      // like the farmer squad), and it is a real minion: it holds the saucer's wave open
      // until it is killed. Capped, because every one is hit points outside the settle
      // budget.
      const template = cfg.robot;
      if (!template) break;
      const alive = sim.enemies.filter((e) => e.alive && e.isBubbleRobot).length;
      if (alive >= cfg.robotMaxAlive) break;
      const bot = spawnEnemy(sim, template);
      bot.isBubbleRobot = true;
      bot.deployAtMs = sim.elapsed;
      break;
    }
    case "stunAll": {
      // Nothing on its own. Everything when a wall is standing, or when the portal just
      // put half the army at the back — which is the overlap the design asked for.
      // Deployed zombies only. A queued zombie's stun never counts down (only the
      // deployed branch ticks it), so it used to walk on and serve the whole stun then.
      for (const p of sim.players) {
        if (!p.alive || p.taken || !sim.onField(p)) continue;
        p.stunMs = Math.max(p.stunMs, cfg.stunMs);
      }
      break;
    }
    case "portal": {
      // Half the deployed line, back to the staging slot. Taken from the FRONT, because
      // the front is what the player spent the fight building — and because sending the
      // back half backwards would do nothing at all.
      //
      // They keep their place in the queue (`inLine` goes, `formOrder` stays), so they
      // walk back up rather than re-charging: the cost is the walk, and the wall that is
      // now between them and the fight.
      const out = sim.players
        .filter((p) => p.alive && !p.taken && (p.state === "advance" || p.state === "fight"))
        .sort((a, b) => b.x - a.x);
      const take = Math.floor(out.length * PORTAL_FRACTION);
      for (const p of out.slice(0, take)) {
        p.x = CHARGE_X;
        p.y = CENTER_Y;
        p.prevX = p.x;
        p.prevY = p.y;
        p.vx = 0;
        p.vy = 0;
        p.inLine = false;
        p.state = "advance";
        // Everything it had walked past is behind it again — including the wall this
        // action exists to make matter.
        p.passedBlockers.length = 0;
      }
      if (take > 0) sim.portalSeq++;
      break;
    }
  }
}

/** Whether the rulings are running at all: a raid that has them, with its lawyer still on
 *  the perch. THEY COME DOWN WITH THE BOSS — boss actions are perch-gated, and this is the
 *  Lawyer boss's: once its wave is cleared and it climbs down to fight, the bubbles stop
 *  and every ruling lifts. That is the intended finale, the pressure lifting at exactly the
 *  moment the last thing standing is the lawyer. */
export function signRunning(sim: BattleSim): boolean {
  const cfg = sim.signCfg;
  if (!cfg || !cfg.offers.length || cfg.dwellMs <= 0) return false;
  const boss = sim.boss;
  return !!boss && boss.alive && boss.state === "structure";
}

/** Close every slot the clock has run past, taking the player's pick where they made
 *  one and the pinned auto-pick (both bubbles, under contempt) where they did not — then
 *  re-derive what is in force.
 *
 *  Driven off `elapsed` and NOT off the boss's perch: the offers keep turning over
 *  underneath a descended lawyer even though nothing is in force. A `while` rather than an
 *  `if` because nothing promises a step is shorter than a dwell. */
export function stepSign(sim: BattleSim): void {
  const cfg = sim.signCfg;
  if (!cfg || !cfg.offers.length || cfg.dwellMs <= 0) return;
  const slot = Math.floor(sim.elapsed / cfg.dwellMs);
  while (sim.signResolved.length < slot) {
    sim.signResolved.push(sim.signPending ?? autoPickFor(cfg, sim.signResolved.length));
    sim.signPending = null;
  }
  refreshRulings(sim);
}

export function signOffer(sim: BattleSim): SignOffer | null {
  const cfg = sim.signCfg;
  if (!cfg || !signRunning(sim)) return null;
  return signOfferAt(cfg, sim.signResolved.length);
}

export function signOfferIndex(sim: BattleSim): number | null {
  return signOffer(sim) ? sim.signResolved.length : null;
}

export function signPick(sim: BattleSim): number | null {
  return signOffer(sim) ? sim.signPending : null;
}

export function hasSign(sim: BattleSim): boolean {
  return !!sim.signCfg && sim.signCfg.offers.length > 0;
}

export function signContempt(sim: BattleSim): boolean {
  return !!sim.signCfg?.contempt;
}

/** Ms left to choose. Zero when nothing is being asked. */
export function signChooseMsLeft(sim: BattleSim): number {
  const cfg = sim.signCfg;
  if (!cfg || !signOffer(sim)) return 0;
  return Math.max(0, cfg.dwellMs - (sim.elapsed % cfg.dwellMs));
}

export function signChooseFrac(sim: BattleSim): number {
  const cfg = sim.signCfg;
  if (!cfg || cfg.dwellMs <= 0) return 0;
  return Math.max(0, Math.min(1, signChooseMsLeft(sim) / cfg.dwellMs));
}

export function pickSign(sim: BattleSim, offer: number, option: number): boolean {
  if (!signOffer(sim)) return false;
  if (!Number.isInteger(offer) || offer !== sim.signResolved.length) return false;
  if (option !== 0 && option !== 1) return false;
  if (sim.signPending !== null) return false;
  sim.signPending = option;
  return true;
}

export function activeRulings(sim: BattleSim): readonly Ruling[] {
  return sim.rulings;
}

/** Re-derive `rulings` and the effects they add up to. Pure function of the resolved
 *  picks, the clock and the lawyer's perch, so it needs no snapshot slot of its own. */
export function refreshRulings(sim: BattleSim): void {
  const cfg = sim.signCfg;
  const out: Ruling[] = [];
  if (cfg && signRunning(sim)) {
    const slot = sim.signResolved.length;
    for (let back = 1; back <= Math.max(1, cfg.inForce) && slot - back >= 0; back++) {
      const resolved = slot - back;
      for (const r of rulingsFor(signOfferAt(cfg, resolved), sim.signResolved[resolved])) {
        if (!out.some((o) => rulingKey(o) === rulingKey(r))) out.push(r);
      }
    }
  }
  sim.rulings = out;
  const severe = !!cfg?.severe;
  const has = (kind: string) => out.some((r) => r.kind === kind);
  sim.rulingFx = {
    slow: has("slowed") ? (severe ? RULING_SLOW.severe : RULING_SLOW.normal) : 1,
    weaken: has("weakened") ? (severe ? RULING_WEAKEN.severe : RULING_WEAKEN.normal) : 1,
    embolden: has("emboldened") ? (severe ? RULING_EMBOLDEN.severe : RULING_EMBOLDEN.normal) : 1,
    immune: has("immunity"),
    noHeal: has("orderInCourt"),
    overruled: new Set(out.filter((r) => r.kind === "overruled")
      .flatMap((r) => OVERRULED_ABILITIES[r.ability ?? ""] ?? [])),
    barred: out.filter((r) => r.kind === "barred").map((r) => r.group!),
  };
}

export function signedGroups(sim: BattleSim): readonly string[] {
  return sim.rulingFx.barred;
}

/** Whether this zombie is currently benched by a Barred ruling. Enemies never are. */
export function isSigned(sim: BattleSim, u: SimUnit): boolean {
  if (u.team !== "player" || !u.group) return false;
  const groups = sim.rulingFx.barred;
  return groups.length > 0 && groups.includes(u.group);
}

/** A benched zombie's walk-off: it gives up its place in the line and trudges back
 *  toward the staging slot.
 *
 *  It RETREATS rather than standing still, which is the difference between "this class
 *  is disabled" and "this class has left", and it is the whole read of the mechanic —
 *  the hole in the line is visible from across the field. Bounded at CHARGE_X so nobody
 *  walks off the map, and slow (SIGN_RETREAT_SPEED) so a five-second bench does not
 *  teleport the front rank to the back and cost more than it is meant to. */
export function walkOffSigned(_sim: BattleSim, u: SimUnit, dtMs: number) {
  u.inLine = false;
  u.walkingThisTick = true;
  const step = (SIGN_RETREAT_SPEED * dtMs) / 1000;
  u.x = Math.max(CHARGE_X, u.x - step);
  const dy = u.homeY - u.y;
  if (Math.abs(dy) > 1) u.y += Math.sign(dy) * Math.min(Math.abs(dy), step);
}
