// The Christmas 2026 Holly leaderboard and its New Year prizes (src/christmasEvent.ts).
//
// The score is `hollyHarvested` on each account's gameplay document: the Worker counts it as
// it replays harvests (v3/engineRules.ts rewardHarvest), so a client cannot report one, and it
// stops rising by itself when the event ends. Nothing is stored beyond that, so the board
// needs no table: it is one query, held for a minute per Worker instance.
import { CHRISTMAS_ENDS_AT } from "../../src/decorThemes";
import { HOLLY_BOARD_SIZE, hollyPrizes } from "../../src/christmasEvent";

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

/** After the event: put the winners' prize zombies in their Mausoleums. Called hourly.
 *
 *  Each winner is paid in a batch of their own that leads with their audit row
 *  (`holly2026:prizes:<accountId>`), so a winner is paid once: a run that finds the row skips
 *  them, and a run racing another fails that winner's batch on the primary key. With up to 1,000
 *  winners (~2,300 writes) one invocation would overrun the Worker's D1 query budget, so a run
 *  pays at most PER_RUN of them, best rank first, and the next hourly run carries on. The top
 *  200 (every tier above Rudolph, ~680 writes) are therefore paid in the first run, before anything can
 *  move the ranking: Holly stops counting at the end, and only an account deletion inside the
 *  window could shift a later, unpaid place. */
const PAID_ID = "holly2026:prizes";
const PAY_WINDOW_MS = 14 * 86_400_000;
const PER_RUN = 200;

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
  const done: typeof winners = [];
  for (const w of winners) {
    try {
      await db.batch([
        db.prepare(`INSERT INTO audit_events_v3(id, account_id, kind, detail_json, created_at)
          VALUES (?, ?, 'holly_prizes', ?, ?)`).bind(`${PAID_ID}:${w.accountId}`, w.accountId, JSON.stringify(w), now),
        ...w.prizes.map((key) => db.prepare(`INSERT INTO roster_v3
          (account_id, unit_id, zombie_key, stored, created_at) VALUES (?, ?, ?, 1, ?)`)
          .bind(w.accountId, newId(), key, now)),
      ]);
      done.push(w);
    } catch {
      // Already paid by a run racing this one (primary key), or the account just went away.
    }
  }
  return done.length ? done : null;
}
