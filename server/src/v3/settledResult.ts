// What a finished fight keeps in `result_json`, and how a repeated finish is answered.
//
// The stored result exists so a retried /raid/finish or /epic-boss/finish gets the same
// answer instead of settling twice. It used to be the WHOLE response, including `storage`:
// a full copy of the player's shed, 16-85 KB on a developed account, written once per
// invasion and kept for 30 days. On 2026-12-28 those copies filled the production database
// to D1's 10 GB limit and every write in the game started failing.
//
// So the shed is left out of the stored copy. A repeated finish is given the account's
// CURRENT shed instead, which is also the more correct answer: the client adopts it
// wholesale, and an old snapshot would undo whatever was claimed in between.

/** `result` as it should be stored: everything but the shed. */
export function storedResultJson(result: Record<string, unknown>): string {
  const { storage: _storage, ...kept } = result;
  return JSON.stringify(kept);
}

/** The answer to a finish that was already settled. */
export async function replaySettledResult(
  db: D1Database, accountId: string, resultJson: string, now: number
): Promise<{ status: number; body: Record<string, unknown> }> {
  let kept: Record<string, unknown> = {};
  try { kept = JSON.parse(resultJson) as Record<string, unknown>; } catch { /* answered bare, as before */ }
  const row = await db.prepare("SELECT current_json FROM gameplay_documents_v3 WHERE account_id = ?")
    .bind(accountId).first<{ current_json: string }>();
  let storage: unknown;
  try { storage = (JSON.parse(row?.current_json ?? "{}") as { storage?: unknown }).storage; } catch { /* leave it out */ }
  return { status: 200, body: { ...kept, ...(storage ? { storage } : {}), serverTime: now } };
}
