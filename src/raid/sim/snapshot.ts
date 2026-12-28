// BattleSim.snapshot() / restore(): the full serialisable state of a fight, used to resume
// a battle and by the replay tests. Split out of BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import { activatedGroupsOf } from "../../zombie/abilities";
import { ENRAGE_THROW_MULT, GRABBER_CONTACT_DEG, HEAL_AOE_MS, STAMPEDE_HITS, laserInterval } from "./constants";
import type { BattleSimSnapshot } from "./units";
import { refreshRulings } from "./dualMechanics";

export function snapshot(sim: BattleSim): BattleSimSnapshot {
  return {
    units: sim.units.map((u) => ({
      ...u,
      abilities: [...u.abilities],
      passedBlockers: [...u.passedBlockers],
      teamAuraStats: u.teamAuraStats ? { ...u.teamAuraStats } : null,
    })),
    projectiles: sim.projectiles.map((p) => ({ ...p })),
    bossId: sim.boss?.id ?? null,
    actionCd: sim.actionCd,
    nextAction: sim.nextAction ? { ...sim.nextAction } : null,
    actionCount: sim.actionCount,
    throwCount: sim.throwCount,
    releaseSeq: sim.releaseSeq,
    projSeq: sim.projSeq,
    elapsed: sim.elapsed,
    emergeCooldown: sim.emergeCooldown,
    attacksLanded: sim.attacksLanded,
    playerDamage: sim.playerDamage,
    feats: {
      abilityKills: sim.feats.abilityKills.map((kill) => ({ ...kill })),
      resurrections: sim.feats.resurrections.map((rez) => ({ ...rez })),
    },
    fallen: [...sim.fallen],
    fallenDefenders: [...sim.fallenDefenders],
    roundLeft: sim.roundLeft,
    enraged: sim._enraged,
    specialCast: sim.specialCast,
    pendingSpecial: sim.pendingSpecial ? { ...sim.pendingSpecial } : null,
    bossFreezeMs: sim.bossFreezeMs,
    bossFreezeLockMs: sim.bossFreezeLockMs,
    summonQueue: [...sim.summonQueue],
    dripLeft: sim.dripLeft,
    activeTarget: sim.activeTarget,
    spawnSeq: sim.spawnSeq,
    activatedKeys: [...sim.activatedKeys],
    signResolved: [...sim.signResolved],
    signPending: sim.signPending,
    swapTimerMs: sim.swapTimerMs,
    trapezeTimerMs: sim.trapezeTimerMs,
    convertTimerMs: sim.convertTimerMs,
    fireTimerMs: sim.fireTimerMs,
    hammerTimerMs: sim.hammerTimerMs,
    bozoIds: [...sim.bozoIds],
    ninjaDown: sim.ninjaDown,
    duelGroundX: sim.duelGroundX,
    ninjaRetreated: sim.ninjaRetreated,
    smokeSeq: sim.smokeSeq,
    bubbleIndex: sim.bubbleIndex,
    bubbleCastMs: sim.bubbleCastMs,
    bubbleGapMs: sim.bubbleGapMs,
    cancels: sim.cancels,
    bubbleActivation: sim.bubbleActivation,
    bubbleCancelledSlot: sim.bubbleCancelledSlot,
    lastCancelActivation: sim.lastCancelActivation,
    grabbers: sim.grabbers.map((g) => ({ ...g })),
    grabberTimer: sim.grabberTimer,
    grabSeq: sim.grabSeq,
    crabs: sim.crabs.map((c) => ({ ...c })),
    crabTimer: sim.crabTimer,
    crabSeq: sim.crabSeq,
    megaBot: sim.megaBot ? { ...sim.megaBot } : null,
    endlessMechanicTimers: { ...sim.endlessMechanicTimers },
    endlessMechanicCount: sim.endlessMechanicCount,
  };
}

export function restore(sim: BattleSim, snapshot: BattleSimSnapshot): void {
  sim.units.splice(0, sim.units.length, ...snapshot.units.map((u) => ({
    ...u,
    abilities: [...u.abilities],
    teamAuraStats: u.teamAuraStats ? { ...u.teamAuraStats } : null,
    attackMultiplier: u.attackMultiplier ?? Math.max(0.1, u.power ? u.damage / u.power : 1),
    walkingSpeedMult: u.walkingSpeedMult ?? 1,
    damageFxTaken: u.damageFxTaken ?? 0,
    healCastSeq: u.healCastSeq ?? 0,
    healAoeTimerMs: u.healAoeTimerMs ??
      (u.abilities.includes("healAOE") ? HEAL_AOE_MS : 0),
    laserTimerMs: u.laserTimerMs ?? laserInterval(u.abilities, u.cooldownMs),
    laserFxSeq: u.laserFxSeq ?? 0,
    laserTargetId: u.laserTargetId ?? null,
    walkingThisTick: u.walkingThisTick ?? false,
    abilityRollSeq: u.abilityRollSeq ?? 0,
    blockMs: u.blockMs ?? 0,
    blastAirMs: u.blastAirMs ?? 0,
    blastAirTotalMs: u.blastAirTotalMs ?? 0,
    blastAirHeight: u.blastAirHeight ?? 0,
    blastSpin: u.blastSpin ?? 0,
    usedAbilities: [...(u.usedAbilities ?? [])],
    resurrectUsed: u.resurrectUsed ?? false,
    reviveFxSeq: u.reviveFxSeq ?? 0,
    resurrectsUsed: u.resurrectsUsed ?? (u.resurrectUsed ? 1 : 0),
    unwrapUsed: u.unwrapUsed ?? false,
    unwrapFxSeq: u.unwrapFxSeq ?? 0,
    lastLaughFxSeq: u.lastLaughFxSeq ?? 0,
    shield: u.shield ?? 0,
    phaseUsed: u.phaseUsed ?? false,
    phaseMs: u.phaseMs ?? 0,
    phaseFxSeq: u.phaseFxSeq ?? 0,
    teleportPending: u.teleportPending ?? false,
    teleportFxSeq: u.teleportFxSeq ?? 0,
    stampedeHits: u.stampedeHits ?? (u.abilities.includes("stampede") ? STAMPEDE_HITS : 0),
    sleighLeadId: u.sleighLeadId ?? null,
    sleighSlot: u.sleighSlot ?? 0,
    sleighing: u.sleighing ?? false,
    sleighStun: u.sleighStun ?? false,
    sleighTeam: u.sleighTeam ?? 0,
    power: u.power ?? u.damage,
    // An old checkpoint parked at the 1-HP floor has necessarily consumed
    // its protection. New checkpoints persist the explicit latch.
    oneShotProtectionUsed: u.oneShotProtectionUsed ?? (u.team === "player" && u.hp <= 1),
    frontPriority: u.frontPriority ?? false,
    inLine: u.inLine ?? false,
    knockBackToX: u.knockBackToX ?? 0,
    knockBackSpeed: u.knockBackSpeed ?? 0,
    passedBlockers: [...(u.passedBlockers ?? [])],
    chargeCfg: u.chargeCfg ?? null,
    stunResist: u.stunResist ?? 0,
    chargeTapScale: u.chargeTapScale ?? 1,
    stoneMs: u.stoneMs ?? 0,
    gazeReady: u.gazeReady ?? false,
    chargeMs: u.chargeMs ?? 0,
    poise: u.poise ?? 0,
    chargeRestMs: u.chargeRestMs ?? 0,
    chargeFrac: u.chargeFrac ?? 0,
    chargeBreakSeq: u.chargeBreakSeq ?? 0,
    chargeSlamSeq: u.chargeSlamSeq ?? 0,
    staggerMs: u.staggerMs ?? 0,
    chargeLockMs: u.chargeLockMs ?? 0,
    dotMs: u.dotMs ?? 0,
    dotPerMs: u.dotPerMs ?? 0,
    magicCfg: u.magicCfg ?? null,
    magicCdMs: u.magicCdMs ?? 0,
    magicCastMs: u.magicCastMs ?? 0,
    magicKind: u.magicKind ?? 0,
    magicCount: u.magicCount ?? 0,
    magicSweepMs: u.magicSweepMs ?? 0,
    magicHit: [...(u.magicHit ?? [])],
    magicSeq: u.magicSeq ?? 0,
    isSummon: u.isSummon ?? false,
    // A checkpoint written before the split cannot reach here — the session handshake
    // rejects its ruleset — so this is the same belt-and-braces default as isTurned
    // below: a restored fight in which nothing is standing in the lane.
    isBlocker: u.isBlocker ?? false,
    stationX: u.stationX ?? null,
    stationY: u.stationY ?? null,
    deployAtMs: u.deployAtMs ?? null,
    deployAtWaveFrac: u.deployAtWaveFrac ?? null,
    waveBody: u.waveBody ?? false,
  deployWithBoss: u.deployWithBoss ?? false,
    defenseRole: u.defenseRole ?? null,
    anchorsLine: u.anchorsLine ?? true,
    stackBaseHp: u.stackBaseHp ?? 0,
    stackMax: u.stackMax ?? 1,
    stackTimerMs: u.stackTimerMs ?? 0,
    stackGrowMs: u.stackGrowMs ?? 0,
    stackCeiling: u.stackCeiling ?? 1,
    stackSeen: u.stackSeen ?? 1,
    stackToppleSeq: u.stackToppleSeq ?? 0,
    swapped: u.swapped ?? false,
    isBozoStack: u.isBozoStack ?? false,
    burnWalk: u.burnWalk ?? false,
    isBubbleRobot: u.isBubbleRobot ?? false,
    // A checkpoint from before the conversion / burn can only exist on a ruleset the
    // session handshake already rejects, so these defaults are belt-and-braces: they
    // restore a fight in which nobody is on fire and nobody has been turned, which is
    // exactly what such a snapshot described.
    isTurned: u.isTurned ?? false,
    isFlanker: u.isFlanker ?? false,
    smokeWindupMs: u.smokeWindupMs ?? 0,
    flankMs: u.flankMs ?? 0,
    turnedFromId: u.turnedFromId ?? null,
    burnMs: u.burnMs ?? 0,
    burnDir: u.burnDir ?? 1,
    burnAnchorX: u.burnAnchorX ?? u.x,
    knockBackChance: u.knockBackChance ?? (u.knockBack ? 1 : 0),
    stunChance: u.stunChance ?? (u.stunInflictMs > 0 ? 1 : 0),
    curseStunChance: u.curseStunChance ?? 0,
    curseStunMs: u.curseStunMs ?? 0,
    curseShoveChance: u.curseShoveChance ?? 0,
    mirrorsOpponentSpeed: u.mirrorsOpponentSpeed ?? false,
    mirrorPace: u.mirrorPace ?? 1,
    loaned: !!u.loaned,
    healMult: u.healMult ?? 1,
  })));
  sim.players = sim.units.filter((u) => u.team === "player");
  sim.enemies = sim.units.filter((u) => u.team === "enemy");
  sim.boss = snapshot.bossId ? sim.units.find((u) => u.id === snapshot.bossId) ?? null : null;
  sim.projectiles.splice(0, sim.projectiles.length, ...snapshot.projectiles.map((p) => ({ ...p })));
  sim.actionCd = snapshot.actionCd ?? 0;
  sim.nextAction = snapshot.nextAction ? { ...snapshot.nextAction } : null;
  sim.actionCount = snapshot.actionCount ?? 0;
  sim.throwCount = snapshot.throwCount;
  sim.releaseSeq = snapshot.releaseSeq;
  sim.projSeq = snapshot.projSeq;
  sim.elapsed = snapshot.elapsed;
  sim.emergeCooldown = snapshot.emergeCooldown;
  sim.attacksLanded = snapshot.attacksLanded;
  sim.playerDamage = snapshot.playerDamage;
  sim.feats = {
    abilityKills: (snapshot.feats?.abilityKills ?? []).map((kill) => ({ ...kill })),
    resurrections: (snapshot.feats?.resurrections ?? []).map((rez) => ({ ...rez })),
  };
  // A snapshot with no explicit backlog is reconstructed from the units themselves: every
  // player zombie already down is a corpse Resurrect could still claim. Deployment order
  // is the best available stand-in for the order they fell in.
  sim.fallen = snapshot.fallen
    ? [...snapshot.fallen]
    : sim.players.filter((p) => !p.alive && !p.taken).map((p) => p.id);
  sim.fallenDefenders = [...(snapshot.fallenDefenders ?? [])];
  sim.roundLeft = snapshot.roundLeft;
  // Enrage shortens the throw interval on the config, which the snapshot does not carry.
  if (snapshot.enraged && !sim._enraged && sim.bossThrow) sim.bossThrow.intervalMs *= ENRAGE_THROW_MULT;
  sim._enraged = snapshot.enraged;
  sim.specialCast = snapshot.specialCast;
  sim.pendingSpecial = snapshot.pendingSpecial ? { ...snapshot.pendingSpecial } : null;
  sim.bossFreezeMs = snapshot.bossFreezeMs ?? 0;
  sim.bossFreezeLockMs = snapshot.bossFreezeLockMs ?? 0;
  // A checkpoint that predates the abductee queue restores the ctor's seed order, which
  // is the same thing a fresh sim would hold — such a snapshot can only exist on a
  // ruleset the session handshake already rejects, so it never reaches a live fight.
  sim.summonQueue = snapshot.summonQueue
    ? [...snapshot.summonQueue]
    : sim.summonCfg?.queue.map((u) => u.sourceKey) ?? [];
  sim.dripLeft = snapshot.dripLeft ?? sim.cadence.dripMs;
  sim.activeTarget = snapshot.activeTarget ?? 1;
  sim.spawnSeq = snapshot.spawnSeq;
  sim.activatedKeys.splice(0, sim.activatedKeys.length, ...snapshot.activatedKeys);
  // Purely derived, so it is not in the snapshot — re-derive it from the keys that are.
  sim.activatedGroups.splice(0, sim.activatedGroups.length, ...activatedGroupsOf(sim.activatedKeys));
  sim.signResolved = [...(snapshot.signResolved ?? [])];
  sim.signPending = snapshot.signPending ?? null;
  sim.swapTimerMs = snapshot.swapTimerMs ?? 0;
  sim.trapezeTimerMs = snapshot.trapezeTimerMs ?? 0;
  sim.convertTimerMs = snapshot.convertTimerMs ?? 0;
  sim.fireTimerMs = snapshot.fireTimerMs ?? 0;
  sim.hammerTimerMs = snapshot.hammerTimerMs ?? 0;
  sim.bozoIds = [...(snapshot.bozoIds ?? [])];
  sim.ninjaDown = snapshot.ninjaDown ?? false;
  sim.duelGroundX = snapshot.duelGroundX ?? 0;
  sim.ninjaRetreated = snapshot.ninjaRetreated ?? false;
  sim.smokeSeq = snapshot.smokeSeq ?? 0;
  sim.bubbleIndex = snapshot.bubbleIndex ?? 0;
  sim.bubbleCastMs = snapshot.bubbleCastMs ?? 0;
  sim.bubbleGapMs = snapshot.bubbleGapMs ?? sim.bubbleCfg?.gapMs ?? 0;
  sim.cancels = snapshot.cancels ?? sim.bubbleCfg?.cancels ?? 0;
  sim.bubbleActivation = snapshot.bubbleActivation ?? 0;
  sim.bubbleCancelledSlot = snapshot.bubbleCancelledSlot ?? null;
  sim.lastCancelActivation = snapshot.lastCancelActivation ?? -2;
  sim.grabbers.splice(
    0,
    sim.grabbers.length,
    ...(snapshot.grabbers ?? []).map((g) => ({
      ...g,
      swingStartDeg: g.swingStartDeg ?? g.rot,
      contactDeg: g.contactDeg ?? GRABBER_CONTACT_DEG,
      swingTotalMs: g.swingTotalMs ?? Math.max(1, g.pauseMs),
      targetId: g.targetId ?? null,
      swingMs: g.swingMs ?? 0,
    }))
  );
  sim.grabberTimer = snapshot.grabberTimer ?? sim.grabberTimer;
  sim.grabSeq = snapshot.grabSeq ?? sim.grabSeq;
  sim.crabs.splice(0, sim.crabs.length, ...(snapshot.crabs ?? []).map((c) => ({ ...c })));
  sim.crabTimer = snapshot.crabTimer ?? sim.crabTimer;
  sim.crabSeq = snapshot.crabSeq ?? sim.crabSeq;
  // Absent (a server-built snapshot) → the local robot carries on unchanged.
  if (snapshot.megaBot && sim.megaBot) sim.megaBot = { ...snapshot.megaBot };
  sim.endlessMechanicTimers = { ...(snapshot.endlessMechanicTimers ?? {}) };
  sim.endlessMechanicCount = snapshot.endlessMechanicCount ?? 0;
  // Derived from the resolved picks, so re-derived rather than restored.
  refreshRulings(sim);
}
