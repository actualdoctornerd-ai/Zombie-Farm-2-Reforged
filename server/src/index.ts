// Zombie Farm API — Cloudflare Worker (Hono + D1).
//
// Identity: Google Sign-In verified once (auth.ts), then our own revocable session
// (a sessions row + a signed access-token JWT carrying its id).
// Ground truth: the protocol-v3 gameplay projection (v3/db.ts — bootstrap, command
// batches, presentation), the friend graph (consent-based: requests -> accept), and the
// gift ledger (a UNIQUE index, not a read-then-insert). Nothing client-authored is
// trusted for balances, roster, farm, or raid results.
//
// Hardening added in the Track-A security pass (see SECURITY.md):
//   • per-account / per-IP rate limiting on sensitive routes;
//   • consent friendships with accept / remove / block, non-oracle add, long codes;
//   • atomic gift send + idempotent, grant-backed claim;
//   • server-revocable sessions with logout / logout-all.
// The protocol-v2 save blob and its sync/action routes were retired with migration
// 0020 (tables dropped); their paths answer 410 (see `retiredV2`).
//
// Layout: this file is the request PIPELINE, read top to bottom in the order Hono runs
// it — CORS, the public probes, the body ceiling, sign-in, the auth gates, the /dev gate,
// every rate limit, the writer fence and the social-write halt — and then the route
// modules (routes/*.ts), each registered with `registerX(app)` at the point its routes
// must sit in that order. Shared plumbing (logging, metrics, the rate limiter, the write
// gate) lives in http/context.ts; middleware bodies in http/middleware.ts; request shape
// checks in http/requestValidation.ts.
//
// This module is the Worker ENTRY: workerd treats every named export as a handler, so it
// exports nothing but the default handler (workerEntryExports.test.ts).
import { Hono } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import type { Bindings } from "./env";
import { devKeyAccepted } from "./auth";
import * as db from "./db";
import { readServiceState } from "./serviceState";
import { readAnnouncements } from "./announcements";
import { payHollyPrizes, snapshotHolly } from "./hollyBoard";
import { runUsageBreaker } from "./usageBreaker";
import { runOversightReport } from "./oversightReport";
import { RAID_RULESET_VERSION } from "./raidVerifier";
import { MAX_PRESENTATION_BYTES, REQUEST_ENVELOPE_BYTES } from "./presentationLimits";
import { CLIENT_INTEGRITY_VERSION, GAMEPLAY_PROTOCOL } from "../../src/net/protocol";
import * as writer from "./v3/writer";
import {
  haltSocialMutations, requireAuth, surviveDisconnect, writerCredential, writerProtectedMutation,
} from "./http/middleware";
import {
  accountHash, endlessEnabled, rateLimit, slog, type App, type AppEnv,
} from "./http/context";
import { registerAuthRoute } from "./routes/auth";
import { registerDevFixtureRoutes } from "./routes/devFixtures";
import { registerWriterRoutes } from "./routes/writer";
import { registerGameplayRoutes } from "./routes/gameplay";
import { registerBlackMarketRoutes } from "./routes/blackMarket";
import { registerEpicBossRoutes, registerInvasionRoutes } from "./routes/invasions";
import { registerPvpRoutes } from "./routes/pvp";
import { registerAccountRoutes } from "./routes/account";
import { registerSocialRoutes } from "./routes/social";

const app: App = new Hono<AppEnv>();

// ---- CORS ---------------------------------------------------------------
// Bearer-token auth (no cookies), so a simple origin allowlist is enough. NOTE:
// CORS is a browser-origin policy, NOT an anti-cheat or anti-bot control — a custom
// client can still call with a valid token, which is why the real controls are
// validation + rate limits + server ownership.
app.use("*", (c, next) =>
  cors({
    origin: [c.env.ALLOWED_ORIGIN, "http://localhost:5173", "http://localhost:4173"],
    allowMethods: ["GET", "POST", "PUT", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type", "X-Integrity-Version", "X-Client-Build",
      "X-Writer-Client", "X-Writer-Generation", "X-Writer-Token"],
    maxAge: 86400,
  })(c, next)
);

// Unauthenticated health probe. `raidRulesetVersion` is published here so the client
// deploy can refuse to publish a bundle whose raid ruleset the live Worker doesn't serve
// yet — see the preflight step in .github/workflows/deploy.yml.
// Unauthenticated health probe, and the one status surface the game's START SCREEN
// can read before anyone signs in — that is what lets it say "Online Farm is closed"
// instead of failing at the Google button. `service` keeps its literal string value:
// the admin console's uptime probe matches on it.
app.get("/", async (c) => {
  const state = await readServiceState(c.env.DB);
  return c.json({
    ok: true,
    service: "zombiefarm",
    protocolVersion: GAMEPLAY_PROTOCOL,
    raidRulesetVersion: RAID_RULESET_VERSION,
    serviceMode: state.mode,
    serviceNotice: state.notice,
  });
});

// Operator-authored announcements the client shows once per device (see announcements.ts).
// Unauthenticated and public like `/`: nothing here is per player, so it can be read before
// sign-in and by Local Farm players. Cacheable for a minute — a post can wait that long.
app.get("/announcements", async (c) => {
  const announcements = await readAnnouncements(c.env.DB);
  c.header("Cache-Control", "public, max-age=60");
  return c.json({ announcements });
});

// Hard body ceiling on EVERY route, applied before any handler parses. Blocks multi-MB
// payloads as a cheap DoS guard; every route but /presentation has a tiny body. Derived
// from the presentation ceiling plus request envelope — see presentationLimits.ts, which
// also explains why those constants do not live in this file. (It used to be sized
// against the v2 `PUT /save` cap, a route removed in 2026-09.)
app.use("*", bodyLimit({
  maxSize: MAX_PRESENTATION_BYTES + REQUEST_ENVELOPE_BYTES,
  onError: (c) => c.json({ error: "too_large" }, 413),
}));

registerAuthRoute(app);

app.use("/me", requireAuth);
app.use("/username", requireAuth);
app.use("/session/*", requireAuth);
app.use("/account/*", requireAuth);
app.use("/logout", requireAuth);
app.use("/friends", requireAuth);
app.use("/friends/*", requireAuth);
app.use("/gifts", requireAuth);
app.use("/gifts/*", requireAuth);
app.use("/raid/*", requireAuth);
app.use("/endless/*", requireAuth);
// Endless Mode is parked unless ENDLESS_ENABLED is "1" (see wrangler.toml): the routes
// answer as if they did not exist, so a hand-made request reaches nothing.
app.use("/endless/*", async (c, next) => {
  if (!endlessEnabled(c.env)) return c.json({ error: "not_found" }, 404);
  await next();
});
app.use("/leaderboard/endless", async (c, next) => {
  if (!endlessEnabled(c.env)) return c.json({ error: "not_found" }, 404);
  await next();
});
app.use("/epic-boss/*", requireAuth);
app.use("/bootstrap", requireAuth);
app.use("/commands", requireAuth);
app.use("/presentation", requireAuth);
app.use("/farm-layouts", requireAuth);
app.use("/writer/*", requireAuth);
app.use("/black-market", requireAuth);
app.use("/black-market/*", requireAuth);
app.use("/leaderboard/*", requireAuth);

// Protocol v2's save/sync/action surface is retired: migration 0020 dropped every table
// its handlers read, and the handlers themselves are gone. The explicit 410 (behind
// auth, like the routes were) keeps a stale client failing closed on "update required"
// instead of silently diverging on a 404.
const retiredV2 = [
  "/save", "/state", "/economy/sync", "/economy/apply", "/quest/state", "/quest/complete",
  "/farm/actions", "/farm/sync", "/inventory/sync", "/inventory/actions",
  "/object/sync", "/object/actions", "/roster/sync", "/roster/actions",
  "/shop/state", "/shop/size", "/shop/climate", "/storage/sync", "/storage/actions",
  "/raid/state", "/raid/sync", "/raid/checkpoint",
];
for (const path of retiredV2) {
  app.use(path, requireAuth, async (c) =>
    c.json({ error: "update_required", protocolVersion: GAMEPLAY_PROTOCOL }, 410));
}

/** Every `/dev/*` route in one gate, registered BEFORE any of them so it runs first.
 *
 *  These fixtures set balances to 100M gold and mint arbitrary rosters — a production
 *  Worker must not expose one. Each route used to carry its own copy of this check as
 *  its first line: eight identical lines, all correct, and nothing at all stopping the
 *  ninth route from being added without one. The gate belongs to the PREFIX, not to
 *  each handler, so omission stops being possible.
 *
 *  Ahead of the route-level `requireAuth` too, deliberately: with DEV_AUTH off these
 *  paths should be indistinguishable from any other unrouted URL, rather than
 *  answering 401 and confirming something is there. Covered by devRoutes.test.ts.
 *
 *  NOTE for anything added near here: this module is the Worker ENTRY, so workerd
 *  treats every named export as a handler and refuses to boot on one it cannot call
 *  ("Incorrect type for map entry ... not of type 'function or ExportedHandler'").
 *  Exporting a plain constant from this file kills the Worker at startup — which is
 *  invisible to the unit suite and caught only by the integration harness. */
app.use("/dev/*", async (c, next) => {
  if (c.env.DEV_AUTH !== "1") return c.json({ error: "not_found" }, 404);
  if (!await devKeyAccepted(c.env, c.req.header("X-Dev-Key"))) {
    slog("dev_key_rejected", { route: "dev" }, "alert");
    return c.json({ error: "not_found" }, 404);
  }
  await next();
});

registerDevFixtureRoutes(app);

// Per-account rate limits (run after requireAuth so they key on the account).
// Writes → RL_WRITE tier; reads/polling → RL_READ tier (looser). Coverage now
// includes authenticated READS and refresh, not just writes, so a valid bot can't
// exhaust the free tier through "harmless" polling. Security invariants remain on
// D1 constraints regardless of the throttle.
app.use("/username", rateLimit("RL_WRITE", "username", 10, 60_000));
// Deleting an account is a once-ever action; a tight limit costs a real player
// nothing and stops a stolen token being used to hammer the purge path.
app.use("/account/delete", rateLimit("RL_WRITE", "account_delete", 5, 60_000));
app.use("/friends/add", rateLimit("RL_WRITE", "friend_add", 20, 60_000));
app.use("/friends/accept", rateLimit("RL_WRITE", "friend_accept", 60, 60_000));
app.use("/friends/reject", rateLimit("RL_WRITE", "friend_reject", 60, 60_000));
app.use("/friends/remove", rateLimit("RL_WRITE", "friend_remove", 60, 60_000));
app.use("/friends/block", rateLimit("RL_WRITE", "friend_block", 60, 60_000));
app.use("/friends/code/rotate", rateLimit("RL_WRITE", "code_rotate", 5, 60_000));
app.use("/gifts", rateLimit("RL_WRITE", "gift_send", 60, 60_000));
app.use("/gifts/claim", rateLimit("RL_WRITE", "gift_claim", 120, 60_000));
app.use("/raid/start", rateLimit("RL_WRITE", "raid_start", 60, 60_000));
app.use("/endless/start", rateLimit("RL_WRITE", "endless_start", 10, 60_000));
app.use("/endless/finish", rateLimit("RL_WRITE", "endless_finish", 60, 60_000));
app.use("/endless/choose", rateLimit("RL_WRITE", "endless_choose", 30, 60_000));
app.use("/endless/abandon", rateLimit("RL_WRITE", "endless_abandon", 30, 60_000));
app.use("/endless/active", rateLimit("RL_READ", "endless_active", 60, 60_000));
app.use("/raid/pvp/start", rateLimit("RL_WRITE", "pvp_start", 30, 60_000));
app.use("/raid/pvp/finish", rateLimit("RL_WRITE", "pvp_finish", 30, 60_000));
app.use("/raid/pvp/abandon", rateLimit("RL_WRITE", "pvp_abandon", 30, 60_000));
app.use("/raid/pvp/collect", rateLimit("RL_WRITE", "pvp_collect", 60, 60_000));
app.use("/raid/pvp/collect-all", rateLimit("RL_WRITE", "pvp_collect_all", 30, 60_000));
app.use("/raid/pvp/history", rateLimit("RL_READ", "pvp_history", 120, 60_000));
app.use("/raid/pvp/replay/*", rateLimit("RL_READ", "pvp_replay", 60, 60_000));
app.use("/raid/pvp/defense", rateLimit("RL_WRITE", "pvp_defense", 60, 60_000));
// Preview builds a full defense snapshot from D1 — read-only but not free.
app.use("/raid/pvp/preview", rateLimit("RL_READ", "pvp_preview", 60, 60_000));
// A read rate: practice writes nothing, but it does build a full pinned fight (two
// roster reads plus the defense snapshot), so it is not free to serve.
app.use("/raid/pvp/practice", rateLimit("RL_READ", "pvp_practice", 30, 60_000));
app.use("/raid/finish", rateLimit("RL_WRITE", "raid_finish", 60, 60_000));
app.use("/raid/revive", rateLimit("RL_WRITE", "raid_revive", 60, 60_000));
app.use("/epic-boss/*", rateLimit("RL_WRITE", "epic_boss", 60, 60_000));
app.use("/logout", rateLimit("RL_WRITE", "logout", 30, 60_000));
app.use("/session/logout-all", rateLimit("RL_WRITE", "logout_all", 10, 60_000));
app.use("/session/revoke", rateLimit("RL_WRITE", "session_revoke", 30, 60_000));
app.use("/session/list", rateLimit("RL_READ", "session_list", 120, 60_000));
app.use("/bootstrap", rateLimit("RL_READ", "bootstrap_v3", 30, 60_000));
app.use("/writer/status", rateLimit("RL_READ", "writer_status", 60, 60_000));
app.use("/commands", rateLimit("RL_WRITE", "commands_v3", 120, 60_000));
app.use("/presentation", rateLimit("RL_WRITE", "presentation_v3", 120, 60_000));
// Read on opening the Farm Layouts panel, written on save/overwrite/delete.
app.use("/farm-layouts", rateLimit("RL_WRITE", "farm_layouts", 30, 60_000));
app.use("/writer/*", rateLimit("RL_WRITE", "writer_v3", 20, 60_000));
const blackMarketReadLimit = rateLimit("RL_READ", "black_market_read", 180, 60_000);
const blackMarketWriteLimit = rateLimit("RL_WRITE", "black_market_write", 60, 60_000);
app.use("/black-market/*", (c, next) =>
  (c.req.method === "GET" ? blackMarketReadLimit : blackMarketWriteLimit)(c, next));
// Reads + refresh (RL_READ): /me, GET /save shares the /save write limiter above,
// friend lists, a friend's farm, requests, inbox, token refresh.
app.use("/me", rateLimit("RL_READ", "me", 300, 60_000));
app.use("/friends", rateLimit("RL_READ", "friends_list", 300, 60_000));
app.use("/friends/requests", rateLimit("RL_READ", "friends_reqs", 300, 60_000));
app.use("/friends/:id/save", rateLimit("RL_READ", "friend_farm", 120, 60_000));
app.use("/leaderboard/friends", rateLimit("RL_READ", "leaderboard", 120, 60_000));
app.use("/leaderboard/endless", rateLimit("RL_READ", "endless_leaderboard", 120, 60_000));
app.use("/leaderboard/holly", rateLimit("RL_READ", "holly_leaderboard", 120, 60_000));
app.use("/gifts/inbox", rateLimit("RL_READ", "inbox", 300, 60_000));
app.use("/session/refresh", rateLimit("RL_READ", "refresh", 60, 60_000));

// The writer lease routes sit ahead of the fence below: acquiring or releasing the lease
// is how a tab gets past it.
registerWriterRoutes(app);

// Activity-triggered exclusive writer fencing. Legacy clients remain usable only
// during the short observe rollout; upgraded clients are always fenced.
app.use("*", async (c, next) => {
  if (!writerProtectedMutation(c.req.method, c.req.path)) return next();
  const upgraded = c.req.header("X-Integrity-Version") === String(CLIENT_INTEGRITY_VERSION);
  if (!upgraded) {
    if (c.env.WRITER_LEASE_MODE === "enforce") {
      return c.json({ error: "client_upgrade_required", integrityVersion: CLIENT_INTEGRITY_VERSION }, 426);
    }
    return next();
  }
  const credential = writerCredential(c);
  if (c.req.path === "/commands") {
    if (!await writer.validate(c.env.DB, c.get("accountId"), c.get("sessionId"), credential, Date.now())) {
      return c.json({ error: "writer_replaced" }, 423);
    }
    return next();
  }
  // Everything from taking the account's marker to clearing it outlives a dropped
  // connection (see surviveDisconnect), so a player who loses signal is not locked out.
  return surviveDisconnect(c, async () => {
    const operationId = crypto.randomUUID();
    const began = await writer.beginOperation(
      c.env.DB, c.get("accountId"), c.get("sessionId"), credential, operationId, Date.now()
    );
    if (began === "writer_replaced") return c.json({ error: "writer_replaced" }, 423);
    if (began === "operation_in_progress") {
      slog("writer_operation_rejected", {
        account: accountHash(c.get("accountId")),
        path: c.req.path,
        reason: began,
      }, "warn");
      return c.json({ error: "operation_in_progress", retryAfterMs: 250 }, 409);
    }
    try {
      await next();
    } finally {
      await writer.endOperation(c.env.DB, c.get("accountId"), operationId, Date.now());
    }
  });
});
// The friend graph and gifts are account state too, and a gift claimed after a player
// exported their farm would silently make their exported copy wrong. Freeze them on the
// same gate as gameplay. Registered as middleware because reads on the same prefixes
// (GET /friends, GET /gifts/inbox) must stay open.
for (const path of [
  "/friends/add",
  "/friends/accept",
  "/friends/reject",
  "/friends/remove",
  "/friends/block",
  "/friends/code/rotate",
  "/gifts",
  "/gifts/claim",
]) {
  app.post(path, haltSocialMutations);
}

// The routes, after every middleware above.
registerGameplayRoutes(app);
registerBlackMarketRoutes(app);
registerInvasionRoutes(app);
registerPvpRoutes(app);
registerEpicBossRoutes(app);
registerAccountRoutes(app);
registerSocialRoutes(app);

// ---- scheduled cleanup (cron; see wrangler.toml [triggers]) -------------
const DAY = 24 * 60 * 60 * 1000;
async function runCleanup(env: Bindings, now: number): Promise<void> {
  const sessions = await db.purgeDeadSessions(env.DB, now - DAY, now - 8 * DAY);
  const buckets = await db.purgeOldRateBuckets(env.DB, now - 60 * 60 * 1000);
  const requests = await db.purgeOldFriendRequests(env.DB, now - 30 * DAY);
  const raidSessions = await env.DB.prepare(
    "DELETE FROM raid_sessions_v3 WHERE finished_at IS NOT NULL AND finished_at < ?"
  ).bind(now - 30 * DAY).run();
  // v3 intentionally keeps premium, purchase/refund, zombie-lifecycle, and raid audit
  // events durable. Routine crop receipts no longer exist and therefore need no purge.
  slog("cleanup", { sessions, buckets, requests, raidSessions: raidSessions.meta.changes ?? 0 }, "info");
}

/** The daily cleanup cron, as written in wrangler.toml [triggers]. Every cron other
 *  than these two (the hourly one) runs only the usage breaker. */
const CLEANUP_CRON = "17 3 * * *";
/** Weekly oversight report (src/oversightReport.ts), Mondays 06:07 UTC. Read-only; it
 *  emails the owner when the REPORT_EMAIL binding is configured. */
const OVERSIGHT_REPORT_CRON = "7 6 * * 1";

// Export both the HTTP handler and the cron handler. Cloudflare calls `scheduled`
// on the wrangler.toml crons; everything else is the Hono app.
export default {
  fetch: (req: Request, env: Bindings, ctx: ExecutionContext) => app.fetch(req, env, ctx),
  scheduled: (event: ScheduledEvent, env: Bindings, ctx: ExecutionContext) => {
    if (event.cron === CLEANUP_CRON) ctx.waitUntil(runCleanup(env, Date.now()));
    else if (event.cron === OVERSIGHT_REPORT_CRON) ctx.waitUntil(runOversightReport(env, Date.now(), slog).then(() => undefined));
    else {
      // Holly prizes first paid in the hour after New Year (hollyBoard.ts); a no-op otherwise.
      ctx.waitUntil(payHollyPrizes(env.DB, Date.now()).then((paid) => {
        if (paid) slog("holly_prizes_paid", { winners: paid.length }, "info");
      }));
      // Hourly Holly timeline for bot detection (hollyBoard.ts); stops after the event.
      ctx.waitUntil(snapshotHolly(env.DB, Date.now()).then((rows) => {
        if (rows !== null) slog("holly_snapshot", { rows }, "info");
      }, (error) => slog("holly_snapshot_failed", { error: String(error) }, "warn")));
      ctx.waitUntil(runUsageBreaker(env, Date.now(), slog).then(() => undefined));
    }
  },
};
