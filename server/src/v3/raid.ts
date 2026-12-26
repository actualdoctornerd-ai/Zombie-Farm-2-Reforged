import { BRAIN_TICKET_KEY, DICE_KEY, CONCENTRATION_KEY, VOUCHER_KEY, MAX_STACK } from "../boostCatalog";
import { XP_THRESHOLDS, levelForXp, levelUpBrains } from "../levels";
import { ownedLootCounter, resolveLoot, rollExtraLoot, rollLoot } from "../loot";
import { raidEcon, raidUnlocked, winGold } from "../raidCatalog";
import { invasionWinXp } from "../../../src/raid/repeatXp";
import { applyQuestEvents, CONFIG_SPENT, MEMORIAL_GRAVEYARD_CAP } from "./engine";
import { applyPeriodicEvents, refreshPeriodicState, xpToNextLevel } from "../../../src/quest/periodic/generate";
import type { PeriodicQuestState } from "../../../src/quest/periodic/types";
import type { PeriodicQuestProjection, QuestProjection } from "../../../src/net/protocol";
import type { RaidOutcome } from "../../../src/raid/types";
import raidRows from "../../../public/assets/raids/raids.json";
import { activeBonusHeadId, farmerCooldownMs } from "../../../src/farmer";
import { buildPinnedV3Raid, verifyRaid, RAID_RULESET_VERSION, type PinnedRaidConfig, type RaidReplayInput } from "../raidVerifier";
import { rollBrainDrop, rollBrainDropWithPity, nextBrainDryStreak, firstClearBrains } from "../../../src/raid/brainDrops";
import { brainDropLifeForceMultiplier } from "../../../src/lifeForce";
import { ELITE_BRAIN_LUCK } from "../../../src/raid/eliteInvasion";
import { newlyUnlockedCrops } from "../../../src/cropUnlocks";
import { acceptsBrainTicket } from "../../../src/raid/dualInvasion";
import { effectiveUnlockLevel, isPracticeRaid } from "../../../src/raid/practice";
import { settleRaidZombieDrop, RARE_INVASION_ZOMBIE_SUBJECT } from "../../../src/raid/zombieDrops";
import { settleBossStatue } from "../../../src/raid/bossStatues";
import { raidFeatQuestEvents } from "../../../src/raid/featQuestEvents";
import objectRows from "../../../public/assets/placeables.json";
import { shouldStoreEpicReward } from "../../../src/epicBoss/rewards";
import { encodeReceivedZombie } from "../../../src/zombie/receivedReward";
import { isLiveSessionCollision } from "./liveSessionRace";
import { FIRST_NIGHT, MAX_NIGHT, NIGHT_CONTINUE_WINDOW_MS, clampNight, hasNights, invasionRewardScale, nightBrainLuck, nightGoldShare, nightZombieLuck } from "../../../src/raid/halloweenNights";

const DEFAULT_COOLDOWN_MS = 2 * 60 * 60 * 1000;
/** How long an invasion session may sit open before it is treated as ABANDONED and
 *  its roster released. That is the whole job, and the only one it can do well.
 *
 *  It used to void the fight as well — a finish arriving after it was answered 200 with
 *  `{expired:true}` and nothing else, no replay, whatever the battle had done. That
 *  predates deterministic replay and outlived its reason. Nothing about a LATE
 *  transcript is easier to forge than a prompt one: the fight is replayed byte-for-byte
 *  from the `config_json` pinned at /raid/start, `pacedTick` still refuses a finalTick
 *  ahead of wall clock, and `RAID_MAX_TICKS` caps any replay at four simulated minutes
 *  however long the session has been open. So the clock was gating rewards it was not
 *  protecting.
 *
 *  Meanwhile an honest player reaches it easily, because the fight does NOT run on wall
 *  clock — it is driven by the Pixi ticker, so a backgrounded tab or a locked phone
 *  freezes the battle while this keeps counting. Prod bore that out: 11 sessions across
 *  11 accounts in 8 days, 18 to 785 minutes late, one apiece. Not a client defect;
 *  people walking away mid-fight and coming back.
 *
 *  Fifteen minutes is RIGHT for the job that remains, and deliberately not raised:
 *  a player who abandoned a fight wants their zombies back promptly, and the lock is
 *  the real correctness boundary — while it is held, nothing else can have touched
 *  those units, which is exactly the condition under which a late settlement is safe to
 *  pay. `finishRaid` therefore keys on the lock (`finished_at IS NULL`), not the clock. */
const RAID_TTL_MS = 15 * 60 * 1000;
const EARLIEST_FINISH_MS = 15_000;

interface CoreState {
  inventory: Record<string, number>;
  storage: { received: Record<string, number>; stored: Record<string, number> };
  farmerHeadId?: number;
  farmerBonusHeadId?: number | null;
  zombieMax?: number;
  [key: string]: unknown;
}

interface UnitRow { unit_id: string }
interface RaidStateRow {
  last_started_at: number;
  progress_json: string;
  brain_dry_streak: number;
  zombie_dry_json: string;
  /** Dual-invasion ladder: {"<raidId>": highest tier CLEARED}. See migration 0058. */
  tier_json: string;
}
interface QuestRow { version: number; current_json: string }
interface SessionRow {
  id: string;
  raid_id: string;
  roster_json: string;
  boosts_json: string;
  config_json: string;
  ruleset_version: number;
  started_at: number;
  earliest_finish_at: number;
  expires_at: number;
  finished_at: number | null;
  result_json: string | null;
}

interface CasualtySnapshot {
  id: string;
  key: string;
  mutation: number;
  invasions: number;
  stored: boolean;
  createdAt: number;
}

export interface RaidRevivalOffer {
  sessionId: string;
  zombies: CasualtySnapshot[];
  costPerZombie: 1;
}

const parse = <T>(value: string, fallback: T): T => {
  try { return JSON.parse(value) as T; } catch { return fallback; }
};
const raidNames = new Map((raidRows as { id: number; name: string }[]).map((r) => [r.id, r.name]));
const objectArmyCapacity = new Map(
  (objectRows as Array<{ key: string; armyMax?: number }>).map((o) => [o.key, o.armyMax ?? 0])
);

/** The win's brain drop. Rolled once at /raid/start — the client shows the pickup during
 *  the fight — and PINNED in the session's `boosts_json` so /raid/finish pays exactly what
 *  was shown, then credited only after the replay verifies the boss died.
 *
 *  It used to be DERIVED from the session id instead of stored, which made the amount a
 *  pure function of a value handed to the client at /raid/start: a player could compute
 *  the pending roll before choosing to fight. The pin costs a field and closes that.
 *
 *  `dryStreak` is the account's brain-eligible invasions since its last brain
 *  (raid_state_v3.brain_dry_streak): at the threshold the roll's zero is floored to one
 *  brain. Silent by design — the pinned amount is the only thing that reaches the client,
 *  and a floored drop looks exactly like a rolled one. */
function rollPinnedBrainDrop(
  recommendedLevel: number,
  hasBoss: boolean,
  dryStreak: number,
  luck: number
): number {
  return hasBoss ? rollBrainDropWithPity(recommendedLevel, dryStreak, Math.random, luck) : 0;
}

/** Brain drop for a session opened BEFORE the amount was pinned (legacy derivation, kept
 *  only so in-flight sessions still pay what their /raid/start response promised). Those
 *  expire within RAID_TTL_MS of the deploy, after which this is dead. */
function legacyBrainDrop(sessionId: string, recommendedLevel: number, hasBoss: boolean): number {
  if (!hasBoss) return 0;
  let salt = 17;
  return rollBrainDrop(recommendedLevel, () => {
    let h = 2166136261 ^ salt++;
    for (let i = 0; i < sessionId.length; i++) {
      h ^= sessionId.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) / 0x1_0000_0000;
  });
}

/** Releases a settled invasion's roster and ticks veterancy in ONE write per zombie.
 *
 *  Every survivor's row used to be written TWICE per invasion — once to bump `invasions`,
 *  once to drop the lock — which across the beta was 420k of 5.9M rows written, about 7% of
 *  the entire D1 write bill, for nothing the unlock was not already carrying.
 *
 *  The CASE is load-bearing and must not be simplified into a blanket `+ 1`. By the time
 *  this runs the casualties are already deleted, so the rows still locked by this session
 *  are everyone who was NOT killed — a SUPERSET of `survivors`. A retreat brings zombies
 *  home that the replay does not count as survivors, and a concession fallback empties
 *  `survivors` outright while still releasing the whole roster. Those come home WITHOUT a
 *  veterancy tick. Veterancy is +5% a rank, so a blanket bump would quietly inflate the
 *  army on every retreat.
 *
 *  Binds in order: the survivor ids, then accountId, sessionId, and whatever `guard` takes.
 *  Exported so raidSettlementWrites.test.ts can run this exact string against real SQLite —
 *  the risk here is in the SQL, not in the surrounding TypeScript. */
export function releaseRosterSql(survivors: string[], guard: string): string {
  const veterancy = survivors.length
    ? `invasions + CASE WHEN unit_id IN (${survivors.map(() => "?").join(",")}) THEN 1 ELSE 0 END`
    : "invasions";
  return `UPDATE roster_v3 SET locked_by_raid = NULL, invasions = ${veterancy}
    WHERE account_id = ? AND locked_by_raid = ? AND ${guard}`;
}

/** `clientLosses` off a finish request: undefined = refuse the request, null = none sent. */
export function readClientLosses(value: unknown): string[] | null | undefined {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > 64 || value.some((id) => typeof id !== "string")) return undefined;
  return [...new Set(value as string[])];
}

/** Who a settled raid deletes, from the replay's dead and the player's own. `clientLosses` is
 *  null for a client that sent none. The reasoning is in finishRaid; epicBoss.ts settles its dead the same way. */
export function mergeRaidLosses(
  replayLosses: string[], replayEscaped: string[], clientLosses: string[] | null
): { losses: string[]; spared: string[]; concededDeaths: string[]; flawless: boolean } {
  const claimed = new Set(clientLosses ?? []);
  const concededDeaths = replayEscaped.filter((id) => claimed.has(id));
  const spared = clientLosses ? replayLosses.filter((id) => !claimed.has(id)) : [];
  return {
    losses: [...replayLosses.filter((id) => !spared.includes(id)), ...concededDeaths],
    spared, concededDeaths,
    flawless: replayLosses.length === 0 && concededDeaths.length === 0,
  };
}

export async function expireLiveRaid(db: D1Database, accountId: string, now: number): Promise<void> {
  const expired = await db.prepare(`SELECT id FROM raid_sessions_v3
    WHERE account_id = ? AND finished_at IS NULL AND expires_at <= ?`)
    .bind(accountId, now).first<{ id: string }>();
  if (!expired) return;
  await db.batch([
    db.prepare(`UPDATE raid_sessions_v3 SET finished_at = ?, config_json = ${CONFIG_SPENT}
      WHERE id = ? AND finished_at IS NULL`).bind(now, expired.id),
    db.prepare("UPDATE roster_v3 SET locked_by_raid = NULL WHERE account_id = ? AND locked_by_raid = ?").bind(accountId, expired.id),
  ]);
}

/** A Halloween night's continuation, checked against the WON session it follows
 *  (src/raid/halloweenNights.ts). Everything that makes a night legal is server state:
 *  the earlier session must be this account's, this raid's, settled as a win, not yet
 *  continued, and recent; and the army must be drawn from the zombies that settlement
 *  brought home. The claim itself happens atomically inside startRaid's batch. */
async function resolveNightContinuation(
  db: D1Database,
  accountId: string,
  raidId: number,
  continueFrom: unknown,
  requested: string[],
  now: number
): Promise<
  | { ok: true; sessionId: string; night: number; elite: boolean; dice: number; concentration: boolean }
  | { ok: false; status: number; error: string }
> {
  if (typeof continueFrom !== "string" || !continueFrom || !hasNights(raidId)) {
    return { ok: false, status: 400, error: "bad_continue" };
  }
  const previous = await db.prepare(`SELECT raid_id, boosts_json, result_json, finished_at
    FROM raid_sessions_v3 WHERE id = ? AND account_id = ?`)
    .bind(continueFrom, accountId)
    .first<{ raid_id: string; boosts_json: string; result_json: string | null; finished_at: number | null }>();
  if (!previous || Number(previous.raid_id) !== raidId) return { ok: false, status: 404, error: "bad_continue" };
  const boosts = parse<{
    night?: number; continuedBy?: string; practice?: boolean; elite?: boolean; dice?: number; concentration?: boolean;
  }>(previous.boosts_json, {});
  const result = parse<{ outcome?: { win?: boolean; survivors?: string[] } }>(previous.result_json ?? "", {});
  if (!previous.result_json || previous.finished_at == null || result.outcome?.win !== true || boosts.practice) {
    return { ok: false, status: 409, error: "night_unavailable" };
  }
  if (boosts.continuedBy) return { ok: false, status: 409, error: "night_taken" };
  if (now - previous.finished_at > NIGHT_CONTINUE_WINDOW_MS) return { ok: false, status: 409, error: "night_expired" };
  const night = clampNight(boosts.night ?? FIRST_NIGHT) + 1;
  if (night > MAX_NIGHT) return { ok: false, status: 409, error: "night_unavailable" };
  const survivors = new Set(result.outcome.survivors ?? []);
  if (requested.some((id) => !survivors.has(id))) return { ok: false, status: 409, error: "bad_roster" };
  // A Brain Ticket run stays elite all the way down: the ticket was paid once, at night 1.
  // So do the Golden Dice and Concentration night 1 was launched with: they were paid for the
  // whole invasion, and every night re-pins them (owner, 2026-10-24).
  return {
    ok: true, sessionId: continueFrom, night, elite: boosts.elite === true,
    dice: Math.max(0, Math.min(10, Math.trunc(Number(boosts.dice) || 0))),
    concentration: boosts.concentration === true,
  };
}

export async function startRaid(
  db: D1Database,
  accountId: string,
  body: { raidId?: unknown; orderedUnitIds?: unknown; useVoucher?: unknown; brainTicket?: unknown; concentration?: unknown; dice?: unknown; rulesetVersion?: unknown; tier?: unknown; continueFrom?: unknown },
  now: number,
  cooldownMs = DEFAULT_COOLDOWN_MS
): Promise<{ status: number; body: Record<string, unknown> }> {
  await expireLiveRaid(db, accountId, now);
  const raidId = Number(body.raidId);
  const econ = raidEcon(raidId);
  const requested = Array.isArray(body.orderedUnitIds)
    ? body.orderedUnitIds.filter((id): id is string => typeof id === "string" && !!id)
    : [];
  if (!econ) return { status: 400, body: { ok: false, error: "bad_raid" } };
  if (!requested.length) return { status: 400, body: { ok: false, error: "bad_roster" } };
  if (body.rulesetVersion !== RAID_RULESET_VERSION) {
    return { status: 426, body: { ok: false, error: "stale_ruleset", rulesetVersion: RAID_RULESET_VERSION } };
  }
  await db.prepare("INSERT OR IGNORE INTO raid_state_v3(account_id) VALUES (?)").bind(accountId).run();
  // A HALLOWEEN NIGHT (src/raid/halloweenNights.ts): the next round of a won Halloween
  // invasion, fought by its survivors. It is part of the sitting the first fight paid the
  // cooldown for, so it waits on no cooldown and spends nothing: the voucher, ticket, Golden
  // Dice and Concentration night 1 was launched with carry through the whole chain.
  let night = FIRST_NIGHT;
  let chainFrom: string | null = null;
  let chainElite = false;
  let chainDice = 0;
  let chainConcentration = false;
  if (body.continueFrom !== undefined) {
    const continued = await resolveNightContinuation(db, accountId, raidId, body.continueFrom, requested, now);
    if (!continued.ok) return { status: continued.status, body: { ok: false, error: continued.error } };
    if (body.brainTicket === true) return { status: 409, body: { ok: false, error: "elite_unavailable" } };
    night = continued.night;
    chainFrom = continued.sessionId;
    chainElite = continued.elite;
    chainDice = continued.dice;
    chainConcentration = continued.concentration;
  }
  // PRACTICE (src/raid/practice.ts): the dual invasions cost and pay nothing while the
  // ladders are tuned — no cooldown, no voucher, no dice, no Concentration. Refusing the
  // consumables here (rather than charging them) is what keeps practice free.
  const practice = isPracticeRaid(raidId);
  const concentration = chainFrom ? chainConcentration : body.concentration === true && !practice;
  // Minted before the wave is pinned: it doubles as the seed for any per-fight
  // randomness in the wave (the Robots' random boss), and the client redraws the same
  // wave from the session id this response returns.
  const sessionId = crypto.randomUUID();
  // The gameplay document is read BEFORE the wave is pinned, because whether the player
  // owns a Brain Ticket decides whether the pinned wave is the elite one. Owning none is
  // not settled here — it is refused alongside the other inventory gates below, with the
  // wave pinned as an ordinary invasion that is then never used.
  const coreRow = await db.prepare("SELECT current_json FROM gameplay_documents_v3 WHERE account_id = ?")
    .bind(accountId).first<{ current_json: string }>();
  const wantsElite = body.brainTicket === true;
  // The dual invasions refuse a Brain Ticket: their tier ladder is the difficulty selector
  // (src/raid/dualInvasion.ts). Refused BEFORE the wave is pinned and before any inventory
  // is touched, so nothing is spent — and refused here rather than only in the client,
  // because "the button is hidden" is not a rule.
  if (wantsElite && !acceptsBrainTicket(raidId)) {
    return { status: 409, body: { ok: false, error: "elite_unavailable" } };
  }
  const ticketsOwned = parse<CoreState>(coreRow?.current_json ?? "", { inventory: {}, storage: { received: {}, stored: {} } })
    .inventory[BRAIN_TICKET_KEY] ?? 0;
  const elite = chainFrom ? chainElite : wantsElite && ticketsOwned >= 1;
  const pinned = await buildPinnedV3Raid(
    db, accountId, raidId, body.orderedUnitIds, concentration, sessionId, elite, body.tier, night
  );
  if (!pinned.ok) {
    const status = pinned.error === "locked" || pinned.error === "tier_locked" ? 403
      : pinned.error === "bad_raid" || pinned.error === "bad_roster" ? 400 : 409;
    return {
      status,
      body: {
        ok: false, error: pinned.error,
        ...(pinned.unlockedTier !== undefined ? { unlockedTier: pinned.unlockedTier } : {}),
      },
    };
  }
  // The rung the pin settled on — validated against this account's ladder and baked into
  // the config, including the placard rotation derived from it. Everything downstream
  // (the session's boosts_json, the settlement that credits the clear) uses THIS, never
  // the number the request asked for.
  const tier = pinned.config.tier ?? 0;
  const [balance, raidState, live, liveEpic, roster] = await Promise.all([
    db.prepare("SELECT gold, brains, xp FROM balances WHERE account_id = ?").bind(accountId).first<{ gold: number; brains: number; xp: number }>(),
    db.prepare("SELECT last_started_at, progress_json, brain_dry_streak, tier_json FROM raid_state_v3 WHERE account_id = ?")
      .bind(accountId).first<Pick<RaidStateRow, "last_started_at" | "progress_json" | "brain_dry_streak" | "tier_json">>(),
    db.prepare("SELECT id FROM raid_sessions_v3 WHERE account_id = ? AND finished_at IS NULL").bind(accountId).first<{ id: string }>(),
    db.prepare("SELECT id FROM epic_boss_sessions_v3 WHERE account_id = ? AND finished_at IS NULL").bind(accountId).first<{ id: string }>(),
    db.prepare(`SELECT unit_id FROM roster_v3 WHERE account_id = ? AND locked_by_raid IS NULL AND stored = 0
      AND unit_id IN (${requested.map(() => "?").join(",")})`).bind(accountId, ...requested).all<UnitRow>(),
  ]);
  if (!balance || !coreRow || !raidState) return { status: 409, body: { ok: false, error: "state_conflict" } };
  if (live || liveEpic) return { status: 409, body: { ok: false, error: "raid_in_progress" } };
  if (!raidUnlocked(econ, levelForXp(balance.xp), raidId)) {
    return { status: 403, body: { ok: false, error: "locked",
      unlockLevel: effectiveUnlockLevel({ id: raidId, unlockLevel: econ.unlockLevel }) } };
  }
  if ((roster.results ?? []).length !== requested.length) return { status: 409, body: { ok: false, error: "bad_roster" } };
  const core = parse<CoreState>(coreRow.current_json, { inventory: {}, storage: { received: {}, stored: {} } });
  const activeCooldownMs = farmerCooldownMs(cooldownMs, activeBonusHeadId(core.farmerHeadId ?? 1, core.farmerBonusHeadId));
  const remaining = practice || chainFrom ? 0 : Math.max(0, raidState.last_started_at + activeCooldownMs - now);
  const useVoucher = body.useVoucher === true;
  // A Brain Ticket covers the wait as well as the difficulty — charging a voucher on top
  // of it would bill the player twice for one bypass.
  if (wantsElite && !elite) return { status: 409, body: { ok: false, error: "no_brain_ticket" } };
  const voucherBypass = remaining > 0 && !elite;
  if (remaining && !useVoucher && !elite) return { status: 429, body: { ok: false, error: "cooldown", cooldownRemaining: remaining } };
  if (voucherBypass && (core.inventory[VOUCHER_KEY] ?? 0) < 1) return { status: 409, body: { ok: false, error: "no_voucher" } };
  const dice = practice ? 0 : chainFrom ? chainDice : Math.max(0, Math.min(10, Math.trunc(Number(body.dice) || 0)));
  // A night re-pins what night 1 paid for; only a fresh launch is charged.
  if (!chainFrom && (core.inventory[DICE_KEY] ?? 0) < dice) return { status: 409, body: { ok: false, error: "insufficient_dice" } };
  if (!chainFrom && concentration && (core.inventory[CONCENTRATION_KEY] ?? 0) < 1) return { status: 409, body: { ok: false, error: "no_concentration" } };
  // Re-read from `core` rather than trusting the count taken before the pin: this is the
  // copy that gets written back, so the debit has to come off it.
  // A night of an elite chain inherits the ticket night 1 paid for; it spends none.
  if (elite && !chainFrom && (core.inventory[BRAIN_TICKET_KEY] ?? 0) < 1) return { status: 409, body: { ok: false, error: "no_brain_ticket" } };
  if (elite && !chainFrom) core.inventory[BRAIN_TICKET_KEY]--;
  if (voucherBypass) core.inventory[VOUCHER_KEY]--;
  if (dice && !chainFrom) core.inventory[DICE_KEY] -= dice;
  if (concentration && !chainFrom) core.inventory[CONCENTRATION_KEY]--;
  const brainDrop = practice ? 0 : rollPinnedBrainDrop(
    econ.recLevel,
    pinned.config.enemyUnits.some((unit) => unit.isBoss),
    raidState.brain_dry_streak ?? 0,
    (elite ? ELITE_BRAIN_LUCK : 1) * brainDropLifeForceMultiplier(pinned.lifeForceLevel) *
      (hasNights(raidId) ? nightBrainLuck(night) : 1)
  );
  const expiresAt = now + RAID_TTL_MS;
  const earliestFinishAt = now + EARLIEST_FINISH_MS;
  // A night CLAIMS the session it continues, once: stamp it with this session's id, and let
  // every other write in the batch go through only if that stamp is this session's. Two
  // continuations of one win can both pass resolveNightContinuation's read; only one stamp
  // lands, and the loser's batch writes nothing.
  const nightGuard = chainFrom
    ? " AND EXISTS (SELECT 1 FROM raid_sessions_v3 c WHERE c.id = ? AND json_extract(c.boosts_json, '$.continuedBy') = ?)"
    : "";
  const nightBinds = chainFrom ? [chainFrom, sessionId] : [];
  const sessionBoosts = {
    dice, concentration, brainDrop, elite, tier, ...(practice ? { practice: true } : {}),
    ...(chainFrom ? { night, chainFrom } : {}),
  };
  const statements: D1PreparedStatement[] = [
    ...(chainFrom ? [db.prepare(`UPDATE raid_sessions_v3
      SET boosts_json = json_set(boosts_json, '$.continuedBy', ?)
      WHERE id = ? AND account_id = ? AND json_extract(boosts_json, '$.continuedBy') IS NULL`)
      .bind(sessionId, chainFrom, accountId)] : []),
    db.prepare(`INSERT INTO raid_sessions_v3
      (id, account_id, raid_id, roster_json, boosts_json, config_json, ruleset_version, started_at, earliest_finish_at, expires_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE 1${nightGuard}`)
      .bind(sessionId, accountId, String(raidId), JSON.stringify(requested),
        JSON.stringify(sessionBoosts),
        JSON.stringify(pinned.config), RAID_RULESET_VERSION, now, earliestFinishAt, expiresAt, ...nightBinds),
    // Practice starts no cooldown and spends nothing, so neither row is touched. A night
    // rides the cooldown its first fight started, so it leaves the clock alone too.
    ...(practice ? [] : [
      ...(chainFrom ? [] : [
        db.prepare("UPDATE raid_state_v3 SET last_started_at = ? WHERE account_id = ?").bind(now, accountId),
      ]),
      db.prepare(`UPDATE gameplay_documents_v3 SET current_json = ?, updated_at = ? WHERE account_id = ?${nightGuard}`)
        .bind(JSON.stringify(core), now, accountId, ...nightBinds),
    ]),
    db.prepare(`INSERT INTO audit_events_v3(id,account_id,kind,detail_json,created_at)
      SELECT ?,?, 'raid_start', ?, ? WHERE 1${nightGuard}`)
      .bind(crypto.randomUUID(), accountId, JSON.stringify({ sessionId, raidId, roster: requested, dice, concentration, elite, tier, bypassed: remaining > 0, ...(practice ? { practice: true } : {}), ...(chainFrom ? { night, chainFrom } : {}) }), now, ...nightBinds),
  ];
  // One statement for the whole army. `locked_by_raid IS NULL` still gates each row
  // individually, so a unit locked between the pre-check above and this write is skipped
  // exactly as it was when this ran a statement per zombie — the set of rows written is
  // unchanged, only the number of round trips inside the batch.
  statements.push(db.prepare(`UPDATE roster_v3 SET locked_by_raid = ?
    WHERE account_id = ? AND locked_by_raid IS NULL
      AND unit_id IN (${requested.map(() => "?").join(",")})${nightGuard}`)
    .bind(sessionId, accountId, ...requested, ...nightBinds));
  try {
    const committed = await db.batch(statements);
    // The claim (statement 0) did not land: another continuation already took this win.
    if (chainFrom && (committed[0]?.meta.changes ?? 0) !== 1) {
      return { status: 409, body: { ok: false, error: "night_taken" } };
    }
  } catch (error) {
    // Two starts tied: both read "no live session" above, and idx_raid_v3_live refused
    // the second insert. The same answer the read gives, not a 500 (liveSessionRace.ts).
    if (isLiveSessionCollision(error)) return { status: 409, body: { ok: false, error: "raid_in_progress" } };
    throw error;
  }
  return { status: 200, body: { ok: true, sessionId, bypassed: remaining > 0, dice,
    concentration, elite, brainDrop, inventory: core.inventory,
    // Practice leaves the player's cooldown exactly where it was, and so does a Halloween
    // night: the chain runs on night 1's cooldown, which the night never re-stamps.
    lastRaidAt: practice || chainFrom ? raidState.last_started_at : now, expiresAt, earliestFinishAt,
    serverTime: now, ...(practice ? { practice: true } : {}),
    // The Life Force level the pinned fight's ability slots were opened with; the client
    // fights with the same number (see RaidSetupOpts.serverLifeForceLevel).
    lifeForceLevel: pinned.lifeForceLevel,
    ...(chainFrom ? { night } : {}),
    rulesetVersion: RAID_RULESET_VERSION } };
}

async function closeInvalidRaid(
  db: D1Database,
  accountId: string,
  sessionId: string,
  now: number,
  rejection?: { raidId: string; error: string; finalTick: unknown; clientWin: unknown; inputCount: number }
): Promise<void> {
  const statements = [
    db.prepare(`UPDATE raid_sessions_v3 SET finished_at=?, config_json=${CONFIG_SPENT}
      WHERE id=? AND account_id=? AND finished_at IS NULL`)
      .bind(now, sessionId, accountId),
    db.prepare("UPDATE roster_v3 SET locked_by_raid=NULL WHERE account_id=? AND locked_by_raid=?")
      .bind(accountId, sessionId),
  ];
  if (rejection) statements.push(
    db.prepare(`INSERT INTO audit_events_v3(id,account_id,kind,detail_json,created_at)
      VALUES(?,?, 'raid_finish_rejected', ?, ?)`)
      .bind(crypto.randomUUID(), accountId, JSON.stringify({ sessionId, ...rejection }), now)
  );
  await db.batch(statements);
}

export async function finishRaid(
  db: D1Database,
  accountId: string,
  body: { sessionId?: unknown; finalTick?: unknown; inputs?: unknown; clientWin?: unknown; clientLosses?: unknown },
  now: number
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (typeof body.sessionId !== "string" || !body.sessionId) return { status: 400, body: { error: "bad_session" } };
  // CONCESSION ONLY. The server's replay stays authoritative for the reward;
  // this flag is ANDed with it below, so a client can only ever turn its own win into a
  // loss (pure self-harm — it forfeits gold, XP, brains, loot and the first clear). It
  // is a safety net: since ruleset 97 both sides fight the same fight, hazards included, and
  // an honest client has nothing to concede. Absent (older clients) = no concession.
  if (body.clientWin !== undefined && typeof body.clientWin !== "boolean") {
    return { status: 400, body: { error: "bad_client_win" } };
  }
  const conceded = body.clientWin === false;
  // Deaths the LIVE fight suffered that the server's replay did not. Same
  // one-way rule as `clientWin` (see the merge below). Bounded by the army cap so a
  // malformed body can't build an unbounded IN (...) clause downstream.
  const clientLosses = readClientLosses(body.clientLosses);
  if (clientLosses === undefined) return { status: 400, body: { error: "bad_client_losses" } };
  const session = await db.prepare("SELECT * FROM raid_sessions_v3 WHERE id = ? AND account_id = ?")
    .bind(body.sessionId, accountId).first<SessionRow>();
  if (!session) return { status: 404, body: { error: "bad_session" } };
  if (session.result_json) {
    return { status: 200, body: { ...parse<Record<string, unknown>>(session.result_json, {}), serverTime: now } };
  }
  if (session.finished_at) return { status: 409, body: { error: "already_finished" } };
  // NO expiry gate here on purpose — see RAID_TTL_MS. A session still holding its
  // roster lock is settled on its merits however late it arrives; one whose lock has
  // already been released by `expireLiveRaid` was caught by the `finished_at` check
  // above and answers 409, because those units are free again and may since have fought
  // elsewhere, which makes retroactive casualties and veterancy unsound rather than
  // merely generous.
  const locked = parse<string[]>(session.roster_json, []);
  if (session.ruleset_version !== RAID_RULESET_VERSION) {
    await closeInvalidRaid(db, accountId, session.id, now, {
      raidId: session.raid_id, error: "stale_ruleset", finalTick: body.finalTick,
      clientWin: body.clientWin, inputCount: Array.isArray(body.inputs) ? body.inputs.length : 0,
    });
    return { status: 409, body: { error: "stale_ruleset", rulesetVersion: RAID_RULESET_VERSION } };
  }
  const pacedTick = Math.floor((now - session.started_at) / 50) + 40;
  if (Number(body.finalTick) > pacedTick) return { status: 422, body: { error: "future_finish" } };
  let config: PinnedRaidConfig;
  try { config = JSON.parse(session.config_json) as PinnedRaidConfig; }
  catch {
    await closeInvalidRaid(db, accountId, session.id, now, {
      raidId: session.raid_id, error: "bad_session_config", finalTick: body.finalTick,
      clientWin: body.clientWin, inputCount: Array.isArray(body.inputs) ? body.inputs.length : 0,
    });
    return { status: 409, body: { error: "bad_session_config" } };
  }
  if (!Array.isArray(config.playerUnits) || !Array.isArray(config.enemyUnits) ||
      !Array.isArray(config.rosterIds) || config.rosterIds.length !== locked.length) {
    await closeInvalidRaid(db, accountId, session.id, now, {
      raidId: session.raid_id, error: "bad_session_config", finalTick: body.finalTick,
      clientWin: body.clientWin, inputCount: Array.isArray(body.inputs) ? body.inputs.length : 0,
    });
    return { status: 409, body: { error: "bad_session_config" } };
  }
  const verified = verifyRaid(config, body.finalTick as number, body.inputs as RaidReplayInput[]);
  // How far the replay had to depart from the client's account of the fight. Zero on a
  // fight both simulations agreed on, so a non-zero rate on a raid is the signal that
  // caught the ruleset-14 wall desync — keep it queryable rather than player-facing.
  const divergence = verified.ok &&
    (verified.divergence.overrunTicks || verified.divergence.inputsAfterFinish ||
     verified.divergence.refusedInputs)
    ? verified.divergence
    : null;
  // Should the two simulations ever part, the visible fight can finish while the server is
  // still fighting
  // (`truncated_transcript`) or may disagree about a post-divergence interaction. A
  // client concession is pure self-harm, so accept only those divergence-shaped replay
  // failures as a zero-reward loss. Structural transcript failures remain rejected.
  // The three `illegal_*` entries are kept for older clients only: since the finish path
  // started dropping refused taps (see advanceRaidSegment) the replay no longer returns
  // them, and a WIN that used to die here now settles on the server's own fight.
  const concessionReplayErrors = new Set([
    "truncated_transcript", "illegal_bubble", "illegal_ability", "illegal_wall_tap",
    "input_after_finish",
  ]);
  const concessionFallbackError = !verified.ok && conceded && concessionReplayErrors.has(verified.error)
    ? verified.error
    : null;
  if (!verified.ok && !concessionFallbackError) {
    await closeInvalidRaid(db, accountId, session.id, now, {
      raidId: session.raid_id, error: verified.error, finalTick: body.finalTick,
      clientWin: body.clientWin, inputCount: Array.isArray(body.inputs) ? body.inputs.length : 0,
    });
    return { status: 422, body: { error: verified.error } };
  }
  let replaySurvivors: string[];
  let replayLosses: string[];
  let retreated: boolean;
  let replayOutcome: RaidOutcome;
  if (concessionFallbackError) {
    // Do not award unverifiable survivor veterancy. Claimed deaths are applied below;
    // every other locked unit simply returns home unchanged.
    replaySurvivors = locked;
    replayLosses = [];
    retreated = false;
    replayOutcome = { win: false, rounds: 0, survivors: [], losses: [], enemiesBeaten: 0, playerDamage: 0 };
  } else {
    const accepted = verified as Extract<typeof verified, { ok: true }>;
    replaySurvivors = accepted.outcome.survivors;
    replayLosses = accepted.outcome.losses;
    retreated = accepted.retreated;
    replayOutcome = accepted.outcome;
    const accounted = new Set([...replaySurvivors, ...replayLosses]);
    if ([...accounted].some((id) => !locked.includes(id)) || (!retreated && accounted.size !== locked.length)) {
      await closeInvalidRaid(db, accountId, session.id, now, {
        raidId: session.raid_id, error: "replay_roster_mismatch", finalTick: body.finalTick,
        clientWin: body.clientWin, inputCount: Array.isArray(body.inputs) ? body.inputs.length : 0,
      });
      return { status: 422, body: { error: "replay_roster_mismatch" } };
    }
    const replayEscaped = retreated ? locked.filter((id) => !replayLosses.includes(id)) : replaySurvivors;
    if (new Set([...replayEscaped, ...replayLosses]).size !== locked.length ||
        replayEscaped.some((id) => replayLosses.includes(id))) {
      return { status: 400, body: { error: "bad_roster_partition" } };
    }
  }
  const replayEscaped = retreated ? locked.filter((id) => !replayLosses.includes(id)) : replaySurvivors;
  // Fold in the client's CONCEDED deaths. Same one-way rule as `clientWin`: a zombie the
  // server's replay brought home may be reported dead, and
  // only from this raid's locked roster. Every consequence is self-harm — fewer survivors
  // means less win gold, no perfect-game bonus, no veterancy tick, and a casualty that costs
  // brains to revive — so it needs no authority beyond a membership check. Ids the server
  // already counted dead, or that it never locked, are ignored rather than rejected: a
  // divergent client shouldn't be able to fail its own settlement.
  // And the other way about, for the one thing that cannot be given back: a zombie the
  // player's own fight brought home is NEVER deleted on the replay's word alone (owner,
  // 2026-12-26). Since ruleset 97 the two sides fight the same fight, so this list is empty
  // for every honest client, and anything in it is a simulation bug or an edited request:
  // it is written to the audit row as `divergence.sparedLosses` either way. Sparing buys
  // nothing else. A spared zombie is not a survivor, so it earns no win gold and no
  // veterancy, and the fight still counts as imperfect. What an edited request could gain is
  // the one brain a revival costs. Older clients send no list, and get no sparing.
  const { losses, spared, concededDeaths, flawless } =
    mergeRaidLosses(replayLosses, replayEscaped, clientLosses);
  const escaped = replayEscaped.filter((id) => !concededDeaths.includes(id));
  const survivors = concessionFallbackError
    ? []
    : retreated ? replaySurvivors.filter((id) => !concededDeaths.includes(id)) : escaped;
  // AND, never OR: the client may only drag a win down to a loss (see `conceded` above).
  const win = !retreated && replayOutcome.win && !conceded;
  // PRACTICE (src/raid/practice.ts): the fight was verified above like any other, and now
  // settles for nothing either way — see settlePractice.
  if (parse<{ practice?: boolean }>(session.boosts_json, {}).practice) {
    return settlePractice(db, accountId, session, locked, { ...replayOutcome, win, survivors, losses }, now);
  }
  const raidId = Number(session.raid_id);
  const econ = raidEcon(raidId);
  if (!econ) return { status: 409, body: { error: "bad_raid" } };
  // Materialise the daily/weekly document before reading it. Every OTHER writer of it
  // reaches it through ensureV3 (bootstrap, a command batch, a presentation write); the
  // raid path deliberately loads no projection, so this is the one place that can meet
  // an account which has never had the row created. A missing row is read as null below
  // and answered `state_conflict` — i.e. a won invasion paying nothing — so it is worth
  // one statement to make impossible. Same INSERT OR IGNORE `startRaid` already does for
  // raid_state_v3, and a no-op once 0049's backfill has run.
  await db.prepare(`INSERT OR IGNORE INTO periodic_quest_documents_v3
    (account_id, updated_at) VALUES (?, ?)`).bind(accountId, now).run();
  const [balance, coreRow, raidState, questRow, periodicRow, casualtyRows, presentationRow, objectRow, rosterCounts] = await Promise.all([
    db.prepare("SELECT gold, brains, xp, claimed_level FROM balances WHERE account_id = ?").bind(accountId).first<{ gold: number; brains: number; xp: number; claimed_level: number }>(),
    db.prepare("SELECT current_json FROM gameplay_documents_v3 WHERE account_id = ?").bind(accountId).first<{ current_json: string }>(),
    db.prepare("SELECT last_started_at, progress_json, brain_dry_streak, zombie_dry_json, tier_json FROM raid_state_v3 WHERE account_id = ?").bind(accountId).first<RaidStateRow>(),
    db.prepare("SELECT version, current_json FROM quest_documents_v3 WHERE account_id = ?").bind(accountId).first<QuestRow>(),
    db.prepare("SELECT version, current_json FROM periodic_quest_documents_v3 WHERE account_id = ?").bind(accountId).first<QuestRow>(),
    losses.length
      ? db.prepare(`SELECT unit_id, zombie_key, mutation, invasions, stored, created_at, color FROM roster_v3
          WHERE account_id = ? AND locked_by_raid = ? AND unit_id IN (${losses.map(() => "?").join(",")})`)
        .bind(accountId, session.id, ...losses)
        .all<{ unit_id: string; zombie_key: string; mutation: number; invasions: number; stored: number;
          created_at: number; color: string | null }>()
      : Promise.resolve({ results: [] }),
    // Individual zombie NAMES live only in the client's presentation blob, keyed by
    // unit id. This is the last moment they can be captured: the roster row is about
    // to be deleted, and with it the id that entry hangs off. Read only when someone
    // actually died. A missing name is harmless — the client falls back to the same
    // deterministic default it uses for an unnamed living unit.
    losses.length
      ? db.prepare("SELECT current_json FROM presentations_v3 WHERE account_id = ?")
        .bind(accountId).first<{ current_json: string }>()
      : Promise.resolve(null),
    db.prepare("SELECT current_json FROM object_documents_v3 WHERE account_id = ?")
      .bind(accountId).first<{ current_json: string }>(),
    db.prepare("SELECT stored, COUNT(*) AS count FROM roster_v3 WHERE account_id = ? GROUP BY stored")
      .bind(accountId).all<{ stored: number; count: number }>(),
  ]);
  if (!balance || !coreRow || !raidState || !questRow || !periodicRow || !objectRow) {
    return { status: 409, body: { error: "state_conflict" } };
  }
  const core = parse<CoreState>(coreRow.current_json, { inventory: {}, storage: { received: {}, stored: {} } });
  const objects = parse<Array<{ catalogKey: string; status: string }>>(objectRow.current_json, []);
  const progress = parse<Record<string, number>>(raidState.progress_json, {});
  // Wins of each raid since it last handed over its rare zombie (silent pity — never sent
  // to the client, see zombieDrops.ts). Only raids that HAVE a rare zombie ever appear as
  // keys, and a story invasion's elite prize keeps its own key (raidZombieDryKey).
  const zombieDry = parse<Record<string, number>>(raidState.zombie_dry_json, {});
  const firstClear = win && !(progress[String(raidId)] > 0);
  const boosts = parse<{ dice?: number; brainDrop?: number; elite?: boolean; tier?: number; night?: number }>(session.boosts_json, {});
  // The Halloween night this was (1 for every ordinary fight): the rare zombie is that many
  // times likelier, and a won Halloween night offers the next one (halloweenNights.ts).
  const night = clampNight(boosts.night ?? FIRST_NIGHT);
  // Hours 2+ pay a rising share of the win gold and roll no Bonus Gold (halloweenNights.ts).
  const laterNight = night > FIRST_NIGHT;
  // Halloween pays a quarter less across the board (invasionRewardScale; 1 elsewhere).
  const rewardScale = invasionRewardScale(raidId);
  const baseGold = win ? Math.round(winGold(econ, survivors.length / locked.length) * nightGoldShare(night) * rewardScale) : 0;
  // Elite is read back from the SESSION, not from this request: the ticket was charged
  // and the wave scaled at /raid/start, so that is where the fact lives.
  const eliteLuck = boosts.elite ? ELITE_BRAIN_LUCK : 1;
  // The first clear pays the enemy's authored bonus; every later win pays the small
  // per-raid trickle, x4 on a Brain Ticket (repeatXp.ts). Priced here from the raid id
  // and the SESSION's elite flag — never from anything the client sent — so a repeat
  // win cannot be re-billed as a first clear.
  const xp = win ? Math.round(invasionWinXp(raidId, econ.xp, firstClear, !!boosts.elite) * rewardScale) : 0;
  const pinnedBrains = Number.isFinite(boosts.brainDrop)
    ? Math.max(0, Math.trunc(boosts.brainDrop as number))
    : null;
  const hasBoss = config.enemyUnits.some((unit) => unit.isBoss);
  const rolledBrains = !win ? 0
    : pinnedBrains ?? legacyBrainDrop(session.id, econ.recLevel, hasBoss);
  // The first-ever clear of an invasion pays a guaranteed brain on top of the roll
  // (2 from the Pirates' unlock level up — see firstClearBrains). Derived from the
  // server's own progress_json + catalog, never the request, and paid even on a
  // boss-less stage: it rewards the clear, not the boss.
  const brains = rolledBrains + (firstClear ? firstClearBrains(econ.unlockLevel) : 0);
  // Advance the silent brain pity counter. Only a WIN against a boss was a real chance at
  // a brain, so only that settles the streak — a loss (paid nothing) and a boss-less stage
  // (can't roll brains) leave it exactly where it was. The streak settles on the ROLLED
  // drop alone: the one-time first-clear grant is deterministic, not a lucky roll, and
  // must not push the RNG guarantee further out for the ladder-climbing players who are
  // exactly the ones collecting first clears.
  const brainDryStreak = win && hasBoss
    ? nextBrainDryStreak(raidState.brain_dry_streak ?? 0, rolledBrains)
    : Math.max(0, Math.trunc(raidState.brain_dry_streak ?? 0));
  // `qty` is present only for a bundled boost drop; the client shows it as "x10".
  let loot: { name: string; kind: "gold" | "boost" | "item"; qty?: number } | null = null;
  let newZombie: { id: string; key: string; stored: boolean; received?: boolean } | null = null;
  let newZombieName: string | null = null;
  let lootGold = 0;
  // Faction banners ride ALONGSIDE the ordinary drop (rollExtraLoot), so they get their own list.
  const extraLoot: { name: string; kind: "item" }[] = [];
  // The ladder. A win at the PINNED tier (never one the finish request names) advances the
  // rung, and only upwards: replaying a tier already cleared pays its rewards again but
  // cannot move the ladder, which is what makes every unlocked tier freely replayable.
  const tiers = parse<Record<string, number>>(raidState.tier_json ?? "{}", {});
  const pinnedTier = Math.max(0, Math.floor(boosts.tier ?? 0));
  const tiersBefore = { ...tiers };
  if (win && pinnedTier > 0) {
    tiers[String(raidId)] = Math.max(Math.floor(tiers[String(raidId)] ?? 0), pinnedTier);
  }
  // Crops this clear just opened (src/cropUnlocks.ts). Derived from the ladder itself, so
  // a replayed tier � which cannot move the ladder � never announces anything twice.
  const cropUnlocks = newlyUnlockedCrops(tiersBefore, tiers);
  if (win) {
    progress[String(raidId)] = (progress[String(raidId)] ?? 0) + 1;
    // Ownership spans Received + the shed + placed objects, so a `unique` really does drop
    // once (see ownedLootCounter) and the rarest tier walks down to a repeatable one
    // afterwards. Reading Received alone made every unique re-droppable the moment it was
    // claimed, which is exactly when it leaves Received.
    //
    // A Boss Statue settles first and REPLACES the drop when it pays (src/raid/bossStatues.ts):
    // handed over at the 15th / 50th win, then a 2% / 1% chance. Its "handed over" flags ride
    // in zombieDry (written back below with the rare-zombie streaks), and the win count is
    // the server's own progress, already advanced for this win above.
    // Halloween's are earned on the HOUR (stage) won instead (bossStatues EVENT_STATUE_HOURS).
    const statue = settleBossStatue(
      raidId, progress[String(raidId)], zombieDry, Math.random(), Math.random(), night, boosts.elite === true,
    );
    Object.assign(zombieDry, statue.flags);
    const name = statue.drop
      ?? rollLoot(raidId, boosts.dice ?? 0, ownedLootCounter(core.storage, objects), Math.random(), Math.random(), laterNight);
    const grant = resolveLoot(name, econ.recLevel);
    if (grant.kind === "gold") { lootGold = Math.round(grant.gold * rewardScale); loot = { name: grant.name, kind: "gold" }; }
    else if (grant.kind === "boost") {
      // Bundled drops (Insta-Grow x10) stack in one go, clamped like every other inventory
      // grant so the count stays inside the plausibility bound.
      core.inventory[grant.key] = Math.min(MAX_STACK, (core.inventory[grant.key] ?? 0) + grant.qty);
      loot = { name: grant.name, kind: "boost", qty: grant.qty };
    }
    else if (grant.kind === "item") { core.storage.received[grant.name] = (core.storage.received[grant.name] ?? 0) + 1; loot = { name: grant.name, kind: "item" }; }
    for (const banner of rollExtraLoot(raidId, Math.random)) {
      core.storage.received[banner] = (core.storage.received[banner] ?? 0) + 1;
      extraLoot.push({ name: banner, kind: "item" });
    }
    // Same PINNED dice the item roll uses: they widen the rare-zombie chance too, and the
    // count came from /raid/start (already charged), never from this request. The SESSION's
    // elite flag picks the fight: on a story invasion a Brain Ticket rolls for BOTH prizes and
    // feeds BOTH dry-win streaks. One shared helper settles all of it, so this path and the
    // client's offline one stay identical; raids with no rare zombie never get a key at all.
    const settled = settleRaidZombieDrop(raidId, !!boosts.elite, zombieDry, {
      roll: Math.random(), baseRoll: Math.random(), dice: boosts.dice ?? 0,
      luck: eliteLuck, stageLuck: nightZombieLuck(night), pickRoll: Math.random(),
    });
    const zombieDrop = settled.drop;
    Object.assign(zombieDry, settled.dry);
    if (zombieDrop) {
      const activeCapacity = (core.zombieMax ?? 16) + objects.reduce(
        (total, object) => total +
          (object.status === "placed" ? objectArmyCapacity.get(object.catalogKey) ?? 0 : 0),
        0
      );
      const activeCount = Math.max(
        0,
        (rosterCounts.results.find((row) => !row.stored)?.count ?? 0) - losses.length
      );
      newZombie = {
        id: crypto.randomUUID(),
        key: zombieDrop.key,
        stored: shouldStoreEpicReward(activeCount, activeCapacity),
      };
      if (newZombie.stored) {
        newZombie.received = true;
        const marker = encodeReceivedZombie({ id: newZombie.id, key: newZombie.key, mutation: 0, invasions: 0 });
        core.storage.received[marker] = 1;
      }
      newZombieName = zombieDrop.name;
    }
  }
  const nextBalance = { gold: balance.gold + baseGold + lootGold, brains: balance.brains + brains, xp: balance.xp + xp };
  const questData = parse<{ completed: string[]; progress: QuestProjection["progress"] }>(
    questRow.current_json, { completed: [], progress: [] }
  );
  const quests: QuestProjection = { version: questRow.version, ...questData };
  const raidName = raidNames.get(raidId) ?? String(raidId);
  const questEvents = win ? [
    { type: "kInvasionSuccessfulNotification", subject: raidName },
    ...(flawless ? [{ type: "kInvasionPerfectGameNotification", subject: raidName }] : []),
    // The rare invasion zombie also answers to a generic alias, so ONE quest can ask for
    // "a rare zombie from an invasion" without naming which of the four. A blank subject
    // would not do: it is the format's wildcard and would count Bonus Gold as well.
    ...(loot ? [{ type: "kLootItemWonNotification", subject: loot.name }] : []),
    ...extraLoot.map((entry) => ({ type: "kLootItemWonNotification", subject: entry.name })),
    ...(newZombieName
      ? [{ type: "kLootItemWonNotification", subject: newZombieName, aliases: [RARE_INVASION_ZOMBIE_SUBJECT] }]
      : []),
    // Elite + technique events, derived by the SAME shared function the offline build
    // uses. `outcome.feats` comes from the server's own replay of this fight, so none of
    // it is client-asserted.
    ...raidFeatQuestEvents({
      win: true,
      perfect: flawless,
      elite: !!boosts.elite,
      raidName,
      feats: replayOutcome.feats,
    }),
  ] : [];
  const questChanges = applyQuestEvents(nextBalance, quests, questEvents, {
    inventory: core.inventory,
    storage: core.storage,
  });
  // Daily/weekly quests count invasions too, and this is the only path a win travels —
  // raids deliberately bypass the command lane. Roll the sets forward first (a raid can
  // easily be the first thing a player does after midnight) using the level they held
  // BEFORE this win, so the board they were playing against is the one that pays.
  const periodicLevel = levelForXp(balance.xp);
  const periodic: PeriodicQuestState = parse<PeriodicQuestState>(
    periodicRow.current_json, { daily: null, weekly: null }
  );
  const periodicBefore = JSON.stringify(periodic);
  refreshPeriodicState(periodic, {
    accountId,
    level: periodicLevel,
    xpToNext: xpToNextLevel(periodicLevel, XP_THRESHOLDS),
    now,
  });
  applyPeriodicEvents(periodic, questEvents);
  // Then roll forward again at the level this win LEFT them on. A raid is the one
  // path that can cross level 5 (or 15) without a command batch, and without this the
  // scope it unlocked waited for the next batch or a reload, exactly the lag the
  // command lane used to have (see quest.periodic_author in engine.ts).
  const levelAfterWin = levelForXp(nextBalance.xp);
  if (levelAfterWin > periodicLevel) {
    refreshPeriodicState(periodic, {
      accountId,
      level: levelAfterWin,
      xpToNext: xpToNextLevel(levelAfterWin, XP_THRESHOLDS),
      now,
    });
  }
  const periodicChanged = periodicBefore !== JSON.stringify(periodic);
  const periodicQuests: PeriodicQuestProjection = {
    version: periodicRow.version + (periodicChanged ? 1 : 0),
    daily: periodic.daily,
    weekly: periodic.weekly,
  };
  const levelBefore = levelForXp(balance.xp);
  const levelAfter = levelForXp(nextBalance.xp);
  const lastRaidAt = levelAfter > levelBefore ? 0 : raidState.last_started_at;
  nextBalance.brains += levelUpBrains(levelBefore, levelAfter);
  // Report the SETTLED result, not the raw replay: on a concession the reward pipeline
  // above already treated this as a loss, so the echoed outcome must agree or the
  // client's result panel would claim a win it was not paid for.
  const outcome = { ...replayOutcome, win, survivors, losses };
  // unit id -> the name its owner gave it, harvested from the presentation blob
  // before the roster row that entry is keyed to disappears.
  const casualtyNames = new Map<string, string>();
  if (presentationRow) {
    const layout = parse<{ rosterLayout?: { id?: unknown; name?: unknown }[] }>(
      presentationRow.current_json, {}
    ).rosterLayout;
    for (const entry of Array.isArray(layout) ? layout : []) {
      if (typeof entry?.id === "string" && typeof entry.name === "string" && entry.name) {
        casualtyNames.set(entry.id, entry.name.slice(0, 24));
      }
    }
  }
  const casualties: CasualtySnapshot[] = (casualtyRows.results ?? []).map((row) => ({
    id: row.unit_id,
    key: row.zombie_key,
    mutation: row.mutation,
    invasions: row.invasions,
    stored: !!row.stored,
    createdAt: row.created_at,
  }));
  const revival: RaidRevivalOffer | null = casualties.length
    ? { sessionId: session.id, zombies: casualties, costPerZombie: 1 }
    : null;
  const settlementId = crypto.randomUUID();
  // "The night is still young": a won Halloween night that brought anyone home may go on.
  // The offer is advisory; /raid/start re-checks every condition when it is taken up.
  const nightOffer = win && hasNights(raidId) && survivors.length > 0 && night < MAX_NIGHT
    ? { night: night + 1, sessionId: session.id, elite: !!boosts.elite }
    : null;
  const result = { settlementId, lastRaidAt, serverTime: now, balance: nextBalance, gold: baseGold + lootGold,
    brains, xp: nextBalance.xp - balance.xp, firstClear, loot, extraLoot, newZombie, outcome, questChanges,
    inventory: core.inventory, storage: core.storage, raidProgress: progress, raidTiers: tiers, cropUnlocks, revival,
    periodicQuests, ...(night > FIRST_NIGHT ? { night } : {}), ...(nightOffer ? { nightOffer } : {}),
    rulesetVersion: RAID_RULESET_VERSION };
  const resultJson = JSON.stringify(result);
  const guard = "EXISTS (SELECT 1 FROM raid_sessions_v3 s WHERE s.id = ? AND s.result_json = ?)";
  const statements: D1PreparedStatement[] = [
    db.prepare(`UPDATE raid_sessions_v3 SET finished_at = ?, result_json = ?, config_json = ${CONFIG_SPENT}
      WHERE id = ? AND finished_at IS NULL`)
      .bind(now, resultJson, session.id),
    db.prepare(`UPDATE balances SET gold = ?, brains = ?, xp = ?, claimed_level = ?
      WHERE account_id = ? AND ${guard}`)
      .bind(nextBalance.gold, nextBalance.brains, nextBalance.xp, levelForXp(nextBalance.xp), accountId, session.id, resultJson),
    db.prepare(`UPDATE gameplay_documents_v3 SET current_json = ?, updated_at = ?
      WHERE account_id = ? AND ${guard}`)
      .bind(JSON.stringify(core), now, accountId, session.id, resultJson),
    db.prepare(`UPDATE raid_state_v3 SET progress_json = ?, last_started_at = ?, brain_dry_streak = ?,
      zombie_dry_json = ?, tier_json = ? WHERE account_id = ? AND ${guard}`)
      .bind(JSON.stringify(progress), lastRaidAt, brainDryStreak, JSON.stringify(zombieDry),
        JSON.stringify(tiers), accountId, session.id, resultJson),
    db.prepare(`UPDATE quest_documents_v3 SET version = version + 1, current_json = ?, updated_at = ?
      WHERE account_id = ? AND ${guard}`)
      .bind(JSON.stringify({ completed: quests.completed, progress: quests.progress }), now, accountId, session.id, resultJson),
    db.prepare(`UPDATE periodic_quest_documents_v3 SET version = version + ?, current_json = ?, updated_at = ?
      WHERE account_id = ? AND ${guard}`)
      .bind(periodicChanged ? 1 : 0, JSON.stringify({ daily: periodic.daily, weekly: periodic.weekly }),
        now, accountId, session.id, resultJson),
    db.prepare(`INSERT INTO audit_events_v3(id,account_id,kind,detail_json,created_at)
      SELECT ?, ?, 'raid_finish', ?, ? WHERE ${guard}`)
      .bind(settlementId, accountId, JSON.stringify({ sessionId: session.id, raidId, win, survivors, losses,
        gold: baseGold + lootGold, brains, xp, ...(night > FIRST_NIGHT ? { night } : {}), ...(concessionFallbackError ? { concessionFallbackError } : {}),
        ...(divergence || spared.length
          ? { divergence: { ...divergence, ...(spared.length ? { sparedLosses: spared } : {}) } } : {}) }), now,
        session.id, resultJson),
  ];
  if (revival) statements.push(db.prepare(`INSERT OR IGNORE INTO raid_revivals_v3
    (session_id, account_id, casualties_json, created_at) VALUES (?, ?, ?, ?)`)
    .bind(session.id, accountId, JSON.stringify(casualties), now));
  // The graveyard. Written here, at the one moment a zombie stops existing, so a
  // Memorial Statue has something to carve. Anyone the player then buys back at the
  // revival offer is deleted again in resolveRevival — they are not dead after all.
  for (const row of casualtyRows.results ?? []) {
    statements.push(db.prepare(`INSERT INTO fallen_v3
      (account_id, unit_id, zombie_key, name, mutation, invasions, color, died_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard}
      ON CONFLICT(account_id, unit_id) DO NOTHING`)
      .bind(accountId, row.unit_id, row.zombie_key, casualtyNames.get(row.unit_id) ?? null,
        row.mutation, row.invasions, row.color, now, session.id, resultJson));
  }
  // Keep the graveyard bounded. Only UNENSHRINED rows are candidates: a statue is a
  // monument, and a player who raids for a year must not come back to find the farm
  // covered in bare plinths. Runs after the inserts above, so a settlement that
  // overflows the cap drops the oldest rather than refusing the newest.
  //
  // "Oldest" is COALESCE(released_at, died_at), matching the bootstrap's ORDER BY in
  // v3/db.ts: a zombie taken back off a statue rejoins the graveyard at the top and
  // is aged out by the NEXT sixty losses, not deleted by the first settlement after
  // the statue was sold.
  if (casualties.length) statements.push(db.prepare(`DELETE FROM fallen_v3
    WHERE account_id = ? AND memorial_object_id IS NULL AND unit_id NOT IN (
      SELECT unit_id FROM fallen_v3 WHERE account_id = ? AND memorial_object_id IS NULL
      ORDER BY COALESCE(released_at, died_at) DESC, unit_id LIMIT ?
    ) AND ${guard}`)
    .bind(accountId, accountId, MEMORIAL_GRAVEYARD_CAP, session.id, resultJson));
  // The casualties, in one statement rather than one apiece. Same rows deleted; the win is
  // that a full army costs the batch one statement instead of twenty. Bounded by ARMY_CAP,
  // like the `IN (...)` the roster pre-check at /raid/start already builds.
  if (losses.length) statements.push(db.prepare(`DELETE FROM roster_v3
    WHERE account_id = ? AND locked_by_raid = ?
      AND unit_id IN (${losses.map(() => "?").join(",")}) AND ${guard}`)
    .bind(accountId, session.id, ...losses, session.id, resultJson));
  if (newZombie && !newZombie.received) statements.push(db.prepare(`INSERT INTO roster_v3
    (account_id, unit_id, zombie_key, mutation, invasions, stored, created_at)
    SELECT ?, ?, ?, 0, 0, ?, ? WHERE ${guard}`)
    .bind(accountId, newZombie.id, newZombie.key, newZombie.stored ? 1 : 0, now, session.id, resultJson));
  statements.push(db.prepare(releaseRosterSql(survivors, guard))
    .bind(...survivors, accountId, session.id, session.id, resultJson));
  const committed = await db.batch(statements);
  if ((committed[0]?.meta.changes ?? 0) !== 1) {
    const raced = await db.prepare("SELECT result_json FROM raid_sessions_v3 WHERE id = ?").bind(session.id).first<{ result_json: string | null }>();
    return raced?.result_json
      ? { status: 200, body: { ...parse<Record<string, unknown>>(raced.result_json, {}), serverTime: now } }
      : { status: 409, body: { error: "state_conflict" } };
  }
  return { status: 200, body: result };
}

/** Settle a PRACTICE fight (src/raid/practice.ts): verified like any other, and then it
 *  costs and pays nothing. No gold, XP, brains, loot, rare zombie or veterancy; no quest,
 *  pity or tier progress; no cooldown; and nobody dies for real — every zombie comes home,
 *  so there is no graveyard entry and no revival offer. The losses the fight WOULD have
 *  cost are reported back as `practiceLosses`, because that number is the feedback. */
async function settlePractice(
  db: D1Database,
  accountId: string,
  session: SessionRow,
  locked: string[],
  outcome: RaidOutcome,
  now: number
): Promise<{ status: number; body: Record<string, unknown> }> {
  const [balance, raidState] = await Promise.all([
    db.prepare("SELECT gold, brains, xp FROM balances WHERE account_id = ?").bind(accountId)
      .first<{ gold: number; brains: number; xp: number }>(),
    db.prepare("SELECT last_started_at, progress_json, tier_json FROM raid_state_v3 WHERE account_id = ?")
      .bind(accountId).first<Pick<RaidStateRow, "last_started_at" | "progress_json" | "tier_json">>(),
  ]);
  if (!balance || !raidState) return { status: 409, body: { error: "state_conflict" } };
  const settlementId = crypto.randomUUID();
  const result = {
    settlementId, practice: true, lastRaidAt: raidState.last_started_at, serverTime: now,
    balance: { gold: balance.gold, brains: balance.brains, xp: balance.xp },
    gold: 0, brains: 0, xp: 0, firstClear: false, loot: null, newZombie: null,
    // Everyone comes home: the outcome the client applies has no losses. What the fight
    // would have cost rides separately, for the result panel.
    outcome: { ...outcome, survivors: [...locked], losses: [] },
    practiceLosses: outcome.losses,
    raidProgress: parse<Record<string, number>>(raidState.progress_json, {}),
    raidTiers: parse<Record<string, number>>(raidState.tier_json ?? "{}", {}),
    revival: null, rulesetVersion: RAID_RULESET_VERSION,
  };
  const resultJson = JSON.stringify(result);
  const guard = "EXISTS (SELECT 1 FROM raid_sessions_v3 s WHERE s.id = ? AND s.result_json = ?)";
  const committed = await db.batch([
    db.prepare(`UPDATE raid_sessions_v3 SET finished_at = ?, result_json = ?, config_json = ${CONFIG_SPENT}
      WHERE id = ? AND finished_at IS NULL`)
      .bind(now, resultJson, session.id),
    // Home unchanged: the lock comes off and NOTHING else moves — no veterancy.
    db.prepare(`UPDATE roster_v3 SET locked_by_raid = NULL
      WHERE account_id = ? AND locked_by_raid = ? AND ${guard}`)
      .bind(accountId, session.id, session.id, resultJson),
    db.prepare(`INSERT INTO audit_events_v3(id,account_id,kind,detail_json,created_at)
      SELECT ?, ?, 'raid_finish', ?, ? WHERE ${guard}`)
      .bind(settlementId, accountId, JSON.stringify({ sessionId: session.id, raidId: Number(session.raid_id),
        practice: true, win: outcome.win, wouldHaveLost: outcome.losses }), now, session.id, resultJson),
  ]);
  if ((committed[0]?.meta.changes ?? 0) !== 1) {
    const raced = await db.prepare("SELECT result_json FROM raid_sessions_v3 WHERE id = ?").bind(session.id)
      .first<{ result_json: string | null }>();
    return raced?.result_json
      ? { status: 200, body: { ...parse<Record<string, unknown>>(raced.result_json, {}), serverTime: now } }
      : { status: 409, body: { error: "state_conflict" } };
  }
  return { status: 200, body: result };
}

/** Resolve the single post-battle revival offer. The first accepted request is final:
 * omitted casualties remain deleted, while each selected zombie costs one brain and
 * is restored from the server-owned snapshot captured during raid settlement. */
export async function resolveRevival(
  db: D1Database,
  accountId: string,
  body: { sessionId?: unknown; reviveIds?: unknown },
  now: number
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (typeof body.sessionId !== "string" || !body.sessionId) return { status: 400, body: { error: "bad_session" } };
  type OfferRow = { casualties_json: string; revived_json: string | null; resolved_at: number | null };
  // An invasion's offer, or the one an Endless run's end writes (migration 0063): the same
  // shape in two tables, since each session id references its own session table.
  let table: "raid_revivals_v3" | "endless_revivals_v3" = "raid_revivals_v3";
  let row = await db.prepare(`SELECT casualties_json, revived_json, resolved_at FROM raid_revivals_v3
    WHERE session_id = ? AND account_id = ?`).bind(body.sessionId, accountId).first<OfferRow>();
  if (!row) {
    table = "endless_revivals_v3";
    row = await db.prepare(`SELECT casualties_json, revived_json, resolved_at FROM endless_revivals_v3
      WHERE session_id = ? AND account_id = ?`).bind(body.sessionId, accountId).first<OfferRow>();
  }
  if (!row) return { status: 404, body: { error: "bad_session" } };
  const casualties = parse<CasualtySnapshot[]>(row.casualties_json, []);
  const requested = Array.isArray(body.reviveIds)
    ? [...new Set(body.reviveIds.filter((id): id is string => typeof id === "string"))]
    : [];
  const allowed = new Set(casualties.map((z) => z.id));
  if (requested.some((id) => !allowed.has(id))) return { status: 400, body: { error: "bad_revive_ids" } };

  if (row.resolved_at != null) {
    const balance = await db.prepare("SELECT gold, brains, xp FROM balances WHERE account_id = ?")
      .bind(accountId).first<{ gold: number; brains: number; xp: number }>();
    return { status: 200, body: { ok: true, revivedIds: parse<string[]>(row.revived_json ?? "[]", []), balance } };
  }
  const balance = await db.prepare("SELECT gold, brains, xp FROM balances WHERE account_id = ?")
    .bind(accountId).first<{ gold: number; brains: number; xp: number }>();
  if (!balance) return { status: 409, body: { error: "state_conflict" } };
  const cost = requested.length;
  if (balance.brains < cost) return { status: 409, body: { error: "insufficient_brains", balance } };
  const revived = casualties.filter((z) => requested.includes(z.id));
  const resolutionId = crypto.randomUUID();
  const guard = `EXISTS (SELECT 1 FROM ${table} r
    WHERE r.session_id = ? AND r.account_id = ? AND r.resolution_id = ?)`;
  const statements: D1PreparedStatement[] = [
    db.prepare(`UPDATE ${table} SET revived_json = ?, resolution_id = ?, resolved_at = ?
      WHERE session_id = ? AND account_id = ? AND resolved_at IS NULL
        AND EXISTS (SELECT 1 FROM balances WHERE account_id = ? AND brains >= ?)`)
      .bind(JSON.stringify(requested), resolutionId, now, body.sessionId, accountId, accountId, cost),
    db.prepare(`UPDATE balances SET brains = brains - ? WHERE account_id = ? AND brains >= ? AND ${guard}`)
      .bind(cost, accountId, cost, body.sessionId, accountId, resolutionId),
  ];
  for (const zombie of revived) {
    statements.push(
      db.prepare(`INSERT INTO roster_v3
        (account_id, unit_id, zombie_key, mutation, invasions, stored, locked_by_raid, created_at)
        SELECT ?, ?, ?, ?, ?, ?, NULL, ? WHERE ${guard}`)
        .bind(accountId, zombie.id, zombie.key, zombie.mutation, zombie.invasions,
          zombie.stored ? 1 : 0, zombie.createdAt, body.sessionId, accountId, resolutionId)
    );
    // Bought back, so not dead after all: out of the graveyard. Settlement wrote the
    // row a moment ago, and leaving it would let a Memorial Statue remember a zombie
    // that is standing on the farm.
    statements.push(
      db.prepare(`DELETE FROM fallen_v3 WHERE account_id = ? AND unit_id = ? AND ${guard}`)
        .bind(accountId, zombie.id, body.sessionId, accountId, resolutionId)
    );
  }
  statements.push(db.prepare(`INSERT INTO audit_events_v3(id,account_id,kind,detail_json,created_at)
    SELECT ?, ?, 'raid_revive', ?, ? WHERE ${guard}`)
    .bind(crypto.randomUUID(), accountId, JSON.stringify({ sessionId: body.sessionId, revivedIds: requested, cost }), now,
      body.sessionId, accountId, resolutionId));
  const committed = await db.batch(statements);
  if ((committed[0]?.meta.changes ?? 0) !== 1) return resolveRevival(db, accountId, body, now);
  return { status: 200, body: {
    ok: true,
    revivedIds: requested,
    balance: { ...balance, brains: balance.brains - cost },
  } };
}
