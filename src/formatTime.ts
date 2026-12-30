import { t as tr } from "./i18n";
// Every "how long until" the HUD shows. Three precisions, each picked for how often the
// text is redrawn and how long the wait can be.

/** "1h 03m" or "2:05" (m:ss under an hour) — a ticking countdown that rarely runs past
 *  a few hours: the invasion cooldown, a crop's grow time. Three days would read "71h 59m",
 *  so long waits use fmtWait. */
export function fmtCooldown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

/** "2d 4h" / "5h 12m" / "18m" — coarse on purpose, for waits measured in hours or days
 *  (a Black Market post's expiry, the quest board's reset), where a second-by-second
 *  countdown would be noise and force a 1Hz redraw. Minutes round up by default ("ready
 *  in 1m" never shows when it is ready); `roundDown` for a reset that has not yet
 *  happened ("resets in 0m" for its last minute). */
export function fmtWait(ms: number, roundDown = false): string {
  const minutes = Math.max(0, (roundDown ? Math.floor : Math.ceil)(ms / 60_000));
  if (minutes < 60) return tr(`${minutes}m`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tr(`${hours}h ${String(minutes % 60).padStart(2, "0")}m`);
  return tr(`${Math.floor(hours / 24)}d ${hours % 24}h`);
}

/** "45s" / "3m 20s" / "2h 5m" — a short job ticking down in an open panel (the
 *  combiner, a crop's info card). */
export function fmtTimer(ms: number): string {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return tr(`${s}s`);
  if (s < 3600) return tr(`${Math.floor(s / 60)}m ${s % 60}s`);
  return tr(`${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);
}
