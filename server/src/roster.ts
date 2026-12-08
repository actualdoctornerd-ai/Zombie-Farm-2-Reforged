// Pure rules for server-owned roster actions — no D1, no Hono. Unit-tested;
// db.applyRosterActions supplies the current roster + balance and persists effects.
//
// A `combine` is expressed as a `casualty` (the two parents) plus a `grant` (the
// result), so there's no separate combine type here.
import {
  isKnownZombie, isRewardOnlyZombie, legalMutation, sanitizeMutationMask, MAX_INVASIONS,
} from "./rosterCatalog";



/** A validated unit to record. */
export type UnitPlan =
  | { ok: true; unitId: string; key: string; mutation: number; invasions: number }
  | { ok: false; error: string };

function boundInt(v: unknown, max: number): number {
  return Number.isInteger(v) && (v as number) >= 0 ? Math.min(max, v as number) : 0;
}

/** Validate a unit for a TRUSTED write (save migration seed). The unit id must be a
 *  non-empty string and the key a real catalog zombie; mutation/invasions are clamped
 *  to plausibility bounds. The unit's stats aren't stored (they derive from the key),
 *  so a fabricated stat line is irrelevant — only the key drives value, and it must be
 *  legal. Not reachable from a public action — only seedRoster calls it. */
export function validateUnit(
  unitId: unknown,
  key: unknown,
  mutation?: unknown,
  invasions?: unknown
): UnitPlan {
  if (typeof unitId !== "string" || !unitId) return { ok: false, error: "bad_unit" };
  if (typeof key !== "string" || !isKnownZombie(key)) return { ok: false, error: "bad_key" };
  if (isRewardOnlyZombie(key)) return { ok: false, error: "reward_only" };
  return {
    ok: true,
    unitId,
    key,
    // Headless species drop head/hair-eye bits here too, so a migrated save can't
    // carry an illegal mask the client would refuse to render.
    mutation: legalMutation(key, sanitizeMutationMask(mutation)),
    invasions: boundInt(invasions, MAX_INVASIONS),
  };
}

/** Bound a list of unit ids (dedup, drop non-strings, cap length) for a veteran /
 *  casualty batch. */
export function cleanIds(ids: unknown, cap = 64): string[] {
  if (!Array.isArray(ids)) return [];
  const seen = new Set<string>();
  for (const x of ids) {
    if (typeof x === "string" && x && !seen.has(x)) seen.add(x);
    if (seen.size >= cap) break;
  }
  return [...seen];
}
