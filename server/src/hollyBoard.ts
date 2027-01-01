// The Christmas 2026 Holly leaderboard and its New Year prizes (src/christmasEvent.ts).
//
// The score is `hollyHarvested` on each account's gameplay document: the Worker counts it as
// it replays harvests (v3/engineRules.ts rewardHarvest), so a client cannot report one, and it
// stops rising by itself when the event ends. Nothing is stored beyond that, so the board
// needs no table: it is one query, held for a minute per Worker instance.
import { CHRISTMAS_ENDS_AT } from "../../src/decorThemes";
import { HOLLY_BOARD_SIZE, hollyPrizes } from "../../src/christmasEvent";
import { endlessBestTierOf } from "../../src/raid/endlessPerks";
import { encodeReceivedZombie } from "../../src/zombie/receivedReward";
import { placedCapacity, zombieDefaultMutation, type MutableGameplayState } from "./v3/engineRules";

export interface HollyRow { account_id: string; username: string | null; holly: number }

const CACHE_MS = 60_000;
let cached: { at: number; db: D1Database; rows: HollyRow[] } | null = null;

/** Every farmer with a Holly Berry to their name, best first. */
export async function hollyRanking(db: D1Database): Promise<HollyRow[]> {
  const result = await db.prepare(`SELECT g.account_id, a.username,
      CAST(json_extract(g.current_json, '$.hollyHarvested') AS INTEGER) AS holly
    FROM gameplay_documents_v3 g JOIN accounts a ON a.id = g.account_id
    WHERE json_extract(g.current_json, '$.hollyHarvested') > 0
    ORDER BY holly DESC, g.account_id`).all<HollyRow>();
  return result.results ?? [];
}

export async function hollyBoard(db: D1Database, accountId: string, now: number) {
  if (!cached || cached.db !== db || now - cached.at >= CACHE_MS) {
    cached = { at: now, db, rows: await hollyRanking(db) };
  }
  const { rows } = cached;
  const mine = rows.findIndex((row) => row.account_id === accountId);
  return {
    endsAt: CHRISTMAS_ENDS_AT,
    entries: rows.slice(0, HOLLY_BOARD_SIZE).map((row, i) => ({
      rank: i + 1,
      name: row.username ?? "Player", // chosen display name only (no PII)
      holly: row.holly,
      ...(i === mine ? { self: true as const } : {}),
    })),
    me: mine >= 0 ? { rank: mine + 1, holly: rows[mine].holly } : null,
  };
}

/** Hourly Holly snapshot, for telling a farm bot from a dedicated player.
 *
 *  Harvests are not logged one by one, so `hollyHarvested` alone shows only a running total:
 *  a farm-only bot (no invasions, so no `raid_start` cadence to read) cannot be told apart
 *  from a player who plays a lot. One `holly_snapshot` audit row per account per hour turns
 *  that total into a timeline: Holly rising in every hour of a 24 h stretch is a bot, and
 *  the Insta-Grow count beside it shows whether a fast hour was paid for with boosts.
 *
 *  Only accounts whose gameplay document was written since the last run get a row (an
 *  idle account's total cannot have moved), so the table grows with activity, not with
 *  the player count. One INSERT ... SELECT per run; the hour-bucketed id makes a repeated
 *  run a no-op. Runs until an hour after the event ends, to capture the final hour. */
const SNAPSHOT_ID = "holly2026:snap";
const SNAPSHOT_LOOKBACK_MS = 70 * 60_000; // the hourly cron, plus slack for drift
const HOUR_MS = 3_600_000;

export async function snapshotHolly(db: D1Database, now: number): Promise<number | null> {
  if (now > CHRISTMAS_ENDS_AT + HOUR_MS) return null;
  const hour = new Date(Math.floor(now / HOUR_MS) * HOUR_MS).toISOString().slice(0, 13);
  const result = await db.prepare(`INSERT OR IGNORE INTO audit_events_v3(id, account_id, kind, detail_json, created_at)
    SELECT ? || ':' || account_id, account_id, 'holly_snapshot',
      json_object('holly', CAST(json_extract(current_json, '$.hollyHarvested') AS INTEGER),
        'ig', COALESCE(CAST(json_extract(current_json, '$.inventory.insta_grow') AS INTEGER), 0)), ?
    FROM gameplay_documents_v3
    WHERE updated_at > ? AND json_extract(current_json, '$.hollyHarvested') > 0`)
    .bind(`${SNAPSHOT_ID}:${hour}`, now, now - SNAPSHOT_LOOKBACK_MS).run();
  return result.meta?.changes ?? 0;
}

/** After the event: give the winners their prize zombies. Called hourly.
 *
 *  A prize goes in the Mausoleum while it has a free slot, and the rest wait in Received, which
 *  has no limit. A farm with no Mausoleum has no slots, so all of its prizes go to Received.
 *
 *  Each winner is paid in a batch of their own that leads with their audit row
 *  (`holly2026:prizes:<accountId>`), so a winner is paid once: a run that finds the row skips
 *  them, and a run racing another fails that winner's batch on the primary key. The audit row is
 *  only written if the account is as it was when its room was counted and no request of the
 *  player's is part-way through (one could save its older copy of Received over the prize), and
 *  everything else in the batch depends on that row. A winner skipped this way is paid by the
 *  next hourly run.
 *
 *  Up to 1,000 winners would overrun the Worker's D1 query budget in one invocation, so a run
 *  pays at most PER_RUN of them, best rank first, at no more than 4 statements each. Holly stops
 *  counting at the end, so only an account deletion inside the window could shift a later,
 *  unpaid place. */
const PAID_ID = "holly2026:prizes";
const PAY_WINDOW_MS = 14 * 86_400_000;
const PER_RUN = 200;

interface RoomRow {
  account_id: string; account_version: number; core_json: string; objects_json: string | null; crypt: number;
}

/** Each account's free Mausoleum slots, and the account version they were counted at. */
async function mausoleumRoom(db: D1Database, accountIds: string[]) {
  const result = await db.prepare(`SELECT r.account_id, r.account_version,
      g.current_json AS core_json, o.current_json AS objects_json,
      (SELECT COUNT(*) FROM roster_v3 u WHERE u.account_id = r.account_id AND u.stored = 1
        AND (u.locked_by_raid IS NULL OR u.locked_by_raid NOT LIKE 'pot:%')) AS crypt
    FROM json_each(?) ids
    JOIN account_runtime_v3 r ON r.account_id = ids.value
    JOIN gameplay_documents_v3 g ON g.account_id = r.account_id
    LEFT JOIN object_documents_v3 o ON o.account_id = r.account_id`)
    .bind(JSON.stringify(accountIds)).all<RoomRow>();
  return new Map((result.results ?? []).map((row) => {
    const core = JSON.parse(row.core_json);
    const { storage } = placedCapacity({
      ...core,
      endlessBestTier: endlessBestTierOf(core),
      objects: { version: 0, objects: JSON.parse(row.objects_json ?? "[]") },
    } as MutableGameplayState);
    return [row.account_id, { version: row.account_version, free: Math.max(0, storage - row.crypt) }];
  }));
}

export async function payHollyPrizes(
  db: D1Database, now: number, newId: () => string = () => crypto.randomUUID()
): Promise<{ accountId: string; rank: number; holly: number; prizes: string[] }[] | null> {
  if (now < CHRISTMAS_ENDS_AT || now > CHRISTMAS_ENDS_AT + PAY_WINDOW_MS) return null;
  const paidRows = await db.prepare("SELECT id FROM audit_events_v3 WHERE id >= ? AND id < ?")
    .bind(PAID_ID, `${PAID_ID};`).all<{ id: string }>();
  const paid = new Set((paidRows.results ?? []).map((row) => row.id));
  const winners = (await hollyRanking(db)).slice(0, HOLLY_BOARD_SIZE).map((row, i) => ({
    accountId: row.account_id, rank: i + 1, holly: row.holly, prizes: hollyPrizes(i + 1),
  })).filter((w) => !paid.has(`${PAID_ID}:${w.accountId}`)).slice(0, PER_RUN);
  if (!winners.length) return null;
  const rooms = await mausoleumRoom(db, winners.map((w) => w.accountId));
  const done: typeof winners = [];
  for (const w of winners) {
    const room = rooms.get(w.accountId);
    if (!room) continue;
    const units = w.prizes.map((key) => ({ id: newId(), key, mutation: zombieDefaultMutation(key), invasions: 0 }));
    const stored = units.slice(0, room.free);
    const received = units.slice(room.free);
    const auditId = `${PAID_ID}:${w.accountId}`;
    // The unit ids make this text unique to this attempt, so the guard below can never be
    // satisfied by the row another run wrote.
    const detail = JSON.stringify({ ...w, stored: stored.map((u) => u.id), received: received.map((u) => u.id) });
    const guard = "EXISTS (SELECT 1 FROM audit_events_v3 WHERE id = ? AND detail_json = ?)";
    const statements = [
      db.prepare(`INSERT INTO audit_events_v3(id, account_id, kind, detail_json, created_at)
        SELECT ?, account_id, 'holly_prizes', ?, ? FROM account_runtime_v3
        WHERE account_id = ? AND account_version = ?
          AND (active_batch_id IS NULL OR active_batch_expires_at <= ?)`)
        .bind(auditId, detail, now, w.accountId, room.version, now),
      // Sends an open game back for a fresh copy of the farm, prizes included.
      db.prepare(`UPDATE account_runtime_v3 SET account_version = account_version + 1, updated_at = ?
        WHERE account_id = ? AND ${guard}`).bind(now, w.accountId, auditId, detail),
    ];
    if (stored.length) statements.push(db.prepare(`INSERT INTO roster_v3
        (account_id, unit_id, zombie_key, mutation, stored, created_at)
        SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.key'), json_extract(value, '$.mutation'), 1, ?
        FROM json_each(?) WHERE ${guard}`)
      .bind(w.accountId, now, JSON.stringify(stored), auditId, detail));
    if (received.length) statements.push(db.prepare(`UPDATE gameplay_documents_v3
        SET current_json = json_patch(current_json, ?), updated_at = ? WHERE account_id = ? AND ${guard}`)
      .bind(JSON.stringify({ storage: { received: Object.fromEntries(received.map((u) => [encodeReceivedZombie(u), 1])) } }),
        now, w.accountId, auditId, detail));
    try {
      const committed = await db.batch(statements);
      if ((committed[0]?.meta.changes ?? 0) === 1) done.push(w);
    } catch {
      // Already paid by a run racing this one (primary key), or the account just went away.
    }
  }
  return done.length ? done : null;
}
