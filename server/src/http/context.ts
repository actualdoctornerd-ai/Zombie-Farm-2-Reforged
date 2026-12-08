// Plumbing every route module shares: the security log line, request metrics, the rate
// limiter, the write gate and the feature switches. Nothing here registers a route.

import type { Context, Hono, MiddlewareHandler } from "hono";
import type { Bindings, Vars, RateLimiter } from "../env";
import * as db from "../db";
import { mutationsAllowed, readServiceState } from "../serviceState";

/** The Worker's bindings and per-request variables, as every route sees them. */
export type AppEnv = { Bindings: Bindings; Variables: Vars };
/** The one Hono app index.ts builds; route modules register onto it. */
export type App = Hono<AppEnv>;

/** Severity for a security log line, so an alerting rule can filter cheaply on the
 *  `lvl` field. info = routine/operational; warn = a rejected/abnormal request worth
 *  a rate/threshold alert; alert = a strong signal that should page a human. Which
 *  event is which — and the alert thresholds — are documented in docs/RUNBOOK.md. */
type SecLvl = "info" | "warn" | "alert";

/** One structured security-relevant log line (Cloudflare captures stdout). Kept
 *  free of PII — ids only — so logs are safe to retain and alert on. The stable
 *  shape is `{ sec: <event>, lvl: <severity>, ... }`; alerts key off sec + lvl. */
export function slog(event: string, detail: Record<string, unknown> = {}, lvl: SecLvl = "warn"): void {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ sec: event, lvl, ...detail }));
}

// ---- rate limiting ------------------------------------------------------
type RLTier = "RL_AUTH" | "RL_WRITE" | "RL_READ";

/** Rate-limit middleware: at most `max` requests per minute on this route, per
 *  account. Uses the Cloudflare Rate Limiting binding named for the limit (`RL_<max>`,
 *  no D1 write); falls back to a D1 fixed-window counter at the same limit when that
 *  binding isn't configured (offline / degraded). Keys by the authenticated account
 *  when available, else the caller IP — so place AFTER requireAuth on protected
 *  routes, or standalone (pre-auth, IP-keyed) on /auth.
 *
 *  Every `max` used here needs a matching `RL_<max>` binding in BOTH wrangler.toml
 *  environments, with period 60 — rateLimitBindings.test.ts fails otherwise. Until
 *  2026-10-31 each tier had ONE binding (60/120/300) and `max` shaped only the D1
 *  fallback, so in prod e.g. /presentation took 120/min, not the 5 then written here.
 *  `tier` now only selects the local-test override below.
 *
 *  NOTE: rate limiting is a throttle, never a correctness control — security
 *  invariants (gift uniqueness, grants, save CAS) stay enforced by D1 constraints. */
export function rateLimit(
  tier: RLTier,
  name: string,
  max: number,
  windowMs: number
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const who = c.get("accountId") || `ip:${c.req.header("cf-connecting-ip") ?? "?"}`;
    const key = `${name}:${who}`;
    // Per-tier limit override (e.g. RL_AUTH_MAX), set ONLY in .dev.vars for local/test.
    // When present it FORCES the D1-counter path with that cap, bypassing the CF binding
    // — `wrangler dev` simulates the binding at the wrangler.toml limit, so overriding
    // only the fallback wouldn't take effect. This lets the integration suite's many
    // isolated sign-ins from one IP run un-throttled. Prod never sets these vars, so prod
    // always uses the binding below and the real limits are untouched.
    const override = c.env[`${tier}_MAX` as keyof typeof c.env] as string | undefined;
    const binding = override ? undefined : (c.env[`RL_${max}`] as RateLimiter | undefined);
    let ok: boolean;
    let retryAfterMs = windowMs;
    if (binding) {
      ok = (await binding.limit({ key })).success;
    } else {
      const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
      const cap = override ? Number(override) : max;
      ok = (await db.bumpRateLimit(c.env.DB, key, windowStart)) <= cap;
      retryAfterMs = Math.max(1, windowStart + windowMs - Date.now());
    }
    if (!ok) {
      slog("rate_limited", { route: name, who });
      c.header("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
      return c.json({ error: "rate_limited", retryAfterMs }, 429);
    }
    await next();
  };
}

export const accountHash = (value: string): string => {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0");
};

export const metric = (route: string, accountId: string, started: number, detail: Record<string, unknown> = {}): void => {
  // Successful routine metrics can be sampled by the log pipeline; errors retain
  // their full security lines through slog(). No raw account id is emitted.
  console.log(JSON.stringify({
    metric: "gameplay_request",
    route,
    calls: 1,
    build: "v3",
    accountHash: accountHash(accountId),
    cpuMs: Math.max(0, performance.now() - started),
    ...detail,
  }));
};

// The single "is the economy accepting writes?" question, asked by every mutation
// route. Two independent levers, either of which halts writes: MUTATIONS_DISABLED (a
// Worker var — the incident lever, needs a deploy) and the D1 service mode (the
// planned-closedown lever the admin console flips). Reads are deliberately unaffected:
// in `export_only` a player must still be able to load their farm to move it to Local
// Farm. The service read is memoised per isolate, so this is not a D1 hit per request.
export const mutationsHalted = async (
  c: Context<AppEnv>
): Promise<boolean> =>
  c.env.MUTATIONS_DISABLED === "1" || !mutationsAllowed(await readServiceState(c.env.DB));

export function endlessEnabled(env: Bindings): boolean {
  return env.ENDLESS_ENABLED === "1";
}
