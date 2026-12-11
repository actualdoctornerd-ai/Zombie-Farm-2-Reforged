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

/** Once, after the event: put the top fifty's prize zombies in their Mausoleums. Called hourly;
 *  the audit rows below are what make it happen a single time. The first one leads the batch,
 *  so a second run racing this one fails as a whole on its primary key. Every winner gets a row
 *  of their own, not just #1, because audit rows go with a deleted account: a single marker on
 *  #1 would vanish if #1 deleted their account inside the pay window, and everyone would be
 *  paid again. The check reads the whole `holly2026:prizes` id range (primary-key index). */
const PAID_ID = "holly2026:prizes";
const PAY_WINDOW_MS = 14 * 86_400_000;

export async function payHollyPrizes(
  db: D1Database, now: number, newId: () => string = () => crypto.randomUUID()
): Promise<{ accountId: string; rank: number; holly: number; prizes: string[] }[] | null> {
  if (now < CHRISTMAS_ENDS_AT || now > CHRISTMAS_ENDS_AT + PAY_WINDOW_MS) return null;
  if (await db.prepare("SELECT 1 FROM audit_events_v3 WHERE id >= ? AND id < ? LIMIT 1")
    .bind(PAID_ID, `${PAID_ID};`).first()) return null;
  const winners = (await hollyRanking(db)).slice(0, HOLLY_BOARD_SIZE).map((row, i) => ({
    accountId: row.account_id, rank: i + 1, holly: row.holly, prizes: hollyPrizes(i + 1),
  }));
  if (!winners.length) return null;
  await db.batch([
    db.prepare(`INSERT INTO audit_events_v3(id, account_id, kind, detail_json, created_at)
      VALUES (?, ?, 'holly_prizes', ?, ?)`).bind(PAID_ID, winners[0].accountId, JSON.stringify(winners), now),
    ...winners.slice(1).map((w) => db.prepare(`INSERT INTO audit_events_v3(id, account_id, kind, detail_json, created_at)
      VALUES (?, ?, 'holly_prizes', ?, ?)`).bind(`${PAID_ID}:${w.accountId}`, w.accountId, JSON.stringify(w), now)),
    ...winners.flatMap((w) => w.prizes.map((key) => db.prepare(`INSERT INTO roster_v3
      (account_id, unit_id, zombie_key, stored, created_at) VALUES (?, ?, ?, 1, ?)`)
      .bind(w.accountId, newId(), key, now))),
  ]);
  return winners;
}
