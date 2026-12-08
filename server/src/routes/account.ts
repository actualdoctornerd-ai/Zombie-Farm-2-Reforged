// The signed-in account: profile, display name, sessions and self-service deletion.

import { mintSession } from "../auth";
import * as db from "../db";
import { validateUsername } from "../logic";
import { attemptPurge, operationInProgress, unsettledMarketOrders } from "../accountDeletion";
import { accountHash, mutationsHalted, slog } from "../http/context";
import type { App } from "../http/context";

/** /me, /username, /session/*, /logout and /account/delete. */
export function registerAccountRoutes(app: App): void {
  // ---- GET /me ------------------------------------------------------------
  app.get("/me", async (c) => {
    const acct = await db.accountById(c.env.DB, c.get("accountId"));
    if (!acct) return c.json({ error: "not_found" }, 404);
    return c.json({
      accountId: acct.id,
      username: acct.username,
      name: acct.username ?? "Player", // effective display name (never from Google)
      friendCode: acct.friend_code,
    });
  });
  // ---- POST /username: set the player-chosen display name -----------------
  app.post("/username", async (c) => {
    const { username } = await c.req
      .json<{ username: string }>()
      .catch(() => ({ username: "" }));
    const result = validateUsername(username ?? "");
    if ("refused" in result) {
      // `bad_username` is kept for the shape failure so an older client's handling
      // of it is unchanged; a content refusal is a NEW code, because "2-20 letters
      // and numbers" is unhelpful advice to someone whose name was legal but not
      // allowed. The reason is returned but deliberately not itemised further — the
      // filter's word lists are not something to hand back a probe at 10/min.
      if (result.refused === "shape") return c.json({ error: "bad_username" }, 400);
      return c.json({ error: "blocked_username", reason: result.refused }, 400);
    }
    await db.setUsername(c.env.DB, c.get("accountId"), result.name);
    return c.json({ username: result.name });
  });
  // ---- session management -------------------------------------------------
  // Renew a live session's access token (rotates expiry without a fresh Google
  // round-trip). The session row is unchanged, so revocation still applies.
  app.post("/session/refresh", async (c) => {
    const token = await mintSession(c.get("accountId"), c.get("sessionId"), c.env.SESSION_SECRET);
    return c.json({ token });
  });
  // Sign out this device (revoke just this session).
  app.post("/logout", async (c) => {
    await db.revokeSession(c.env.DB, c.get("sessionId"), Date.now());
    return c.json({ ok: true });
  });
  // ---- POST /account/delete: self-service account deletion ----------------
  // Removes the account and every row that references it. The Google id is freed
  // with the row, so signing in again lands on `/auth`'s ordinary create path and
  // produces a brand-new account — see `accountDeletion.ts` for why that is the
  // whole "start fresh" implementation.
  //
  // NOT registered as a writer-protected mutation on purpose. That middleware wraps
  // the handler in beginOperation/endOperation, and `endOperation` writes to
  // `account_runtime_v3` — a row this handler has just deleted, whose foreign key
  // would then refuse the write. The serialization it provides is done here
  // instead, by refusing while an operation is genuinely in flight.
  //
  // The body must carry `confirm: "DELETE"`. The UI already asks twice; this is so
  // the destructive route cannot be triggered by a bare replayed POST.
  app.post("/account/delete", async (c) => {
    const { confirm } = await c.req
      .json<{ confirm: string }>()
      .catch(() => ({ confirm: "" }));
    if (confirm !== "DELETE") return c.json({ error: "confirm_required" }, 400);

    // Halted with every other gameplay write. During an incident an irreversible
    // purge is the last thing that should still run, and in `export_only` — the
    // beta-to-release handoff — a player deleting instead of exporting would lose
    // the farm the window exists to hand them.
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);

    const accountId = c.get("accountId");
    const now = Date.now();

    if (await operationInProgress(c.env.DB, accountId, now)) {
      return c.json({ error: "operation_in_progress", retryAfterMs: 250 }, 409);
    }

    // Refuse rather than strand a counterparty mid-trade — the player is told to
    // finish up in the Black Market and come back.
    const unsettled = await unsettledMarketOrders(c.env.DB, accountId);
    if (unsettled > 0) return c.json({ error: "market_unsettled", orders: unsettled }, 409);

    const purge = await attemptPurge(c.env.DB, accountId);
    if (!purge.ok) {
      // The batch is atomic, so nothing was deleted: the account is intact and the
      // player is told a server error was recorded, not "try again in a moment" —
      // a purge that fails once fails every time until someone reads this line. It
      // carries the database's own message because that message IS the diagnosis:
      // "no such table" means `schema.sql` and the migration chain have drifted
      // apart again (see `test/schemaParity.test.ts`).
      slog("account_delete_failed", { account: accountHash(accountId), reason: purge.reason });
      return c.json({ error: "purge_failed" }, 500);
    }

    // Logged AFTER the purge succeeds, so the line means what it says. It is not an
    // audit row — `audit_events_v3` cascades with the account, so a row written
    // there would delete itself — and it is deliberately the only trace that
    // survives, carrying the hashed id rather than the id, so it identifies a
    // deletion without preserving the account it just erased.
    slog("account_deleted", { account: accountHash(accountId) }, "info");
    return c.json({ ok: true, statements: purge.statements });
  });
  // Sign out everywhere (revoke every session for the account) — emergency control.
  app.post("/session/logout-all", async (c) => {
    await db.revokeAllSessions(c.env.DB, c.get("accountId"), Date.now());
    slog("logout_all", { account: c.get("accountId") }, "info");
    return c.json({ ok: true });
  });
  // List this account's live devices/sessions for the Account menu. Marks which row
  // is the CURRENT session so the UI can label it and refuse to self-revoke.
  app.get("/session/list", async (c) => {
    const sessions = await db.listSessions(c.env.DB, c.get("accountId"), Date.now());
    const current = c.get("sessionId");
    return c.json({
      sessions: sessions.map((s) => ({
        id: s.id,
        createdAt: s.created_at,
        lastUsedAt: s.last_used_at,
        label: s.label,
        current: s.id === current,
      })),
    });
  });
  // Revoke ONE other device by id. Account-scoped in the query (can't revoke a session
  // you don't own → 404), and refuses the current session (use /logout for that, so the
  // client can also clear its local token). 404 on unknown/foreign/already-revoked.
  app.post("/session/revoke", async (c) => {
    const { sessionId } = await c.req
      .json<{ sessionId: string }>()
      .catch(() => ({ sessionId: "" }));
    if (typeof sessionId !== "string" || !sessionId) return c.json({ error: "bad_session" }, 400);
    if (sessionId === c.get("sessionId")) return c.json({ error: "is_current" }, 400);
    const ok = await db.revokeSessionForAccount(c.env.DB, sessionId, c.get("accountId"), Date.now());
    if (!ok) return c.json({ error: "not_found" }, 404);
    return c.json({ ok: true });
  });
}
