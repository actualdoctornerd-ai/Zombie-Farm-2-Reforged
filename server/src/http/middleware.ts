// The middleware index.ts wires in front of the routes: session auth, the writer fence's
// credential and scope, and the social-write halt.

import type { MiddlewareHandler } from "hono";
import { verifySession } from "../auth";
import * as db from "../db";
import * as writer from "../v3/writer";
import { mutationsHalted, slog, type AppEnv } from "./context";

// ---- Session auth (index.ts applies it per path prefix) ------------------
// Verifies the JWT signature/expiry AND that the session is still live (not
// revoked) — the second check is what makes sign-out / logout-all effective before
// the token would naturally expire.
export const requireAuth: MiddlewareHandler<AppEnv> = async (
  c,
  next
) => {
  const hdr = c.req.header("Authorization") ?? "";
  const token = hdr.startsWith("Bearer ") ? hdr.slice(7) : "";
  const claims = token ? await verifySession(token, c.env.SESSION_SECRET) : null;
  if (!claims) {
    slog("auth_denied", { stage: "token" }, "info"); // bad/expired/absent JWT — routine
    return c.json({ error: "unauthorized" }, 401);
  }
  const accountId = await db.sessionAccount(c.env.DB, claims.sessionId, Date.now());
  if (!accountId || accountId !== claims.accountId) {
    // A validly-signed token whose session is gone: revoked, idle-expired, or a
    // mismatch. A spike here can mean a leaked-token replay after a revoke.
    slog("auth_denied", { stage: "session" }, "info");
    return c.json({ error: "unauthorized" }, 401); // revoked / unknown session
  }
  c.set("accountId", accountId);
  c.set("sessionId", claims.sessionId);
  await next();
};

export const writerCredential = (c: Parameters<MiddlewareHandler<AppEnv>>[0]): writer.WriterCredential | null => {
  const clientId = c.req.header("X-Writer-Client") ?? "";
  const token = c.req.header("X-Writer-Token") ?? "";
  const generation = Number(c.req.header("X-Writer-Generation"));
  return clientId.length >= 8 && clientId.length <= 128 && token.length >= 32 && token.length <= 256 &&
    Number.isSafeInteger(generation) && generation >= 0 ? { clientId, token, generation } : null;
};

/** Releasing a lock is not a mutation to fence. `/raid/pvp/abandon` closes the caller's
 *  own live invasion and grants nothing, and the tabs that need it most — one whose
 *  writer lease was taken by a newer tab, one firing a keepalive on pagehide with no
 *  credential to send — are precisely the ones the fence refuses. Fencing it made the
 *  route answer 423 in exactly the situation it exists for, leaving the session stuck
 *  for the full TTL. Same reasoning as /writer/release, which was never fenced either. */
const WRITER_FENCE_EXEMPT = new Set(["/raid/pvp/abandon", "/endless/abandon"]);

export const writerProtectedMutation = (method: string, path: string): boolean => {
  if (method === "PUT" && path === "/presentation") return true;
  if (method !== "POST") return false;
  if (WRITER_FENCE_EXEMPT.has(path)) return false;
  return path === "/commands" || path === "/gifts" ||
    path.startsWith("/raid/") || path.startsWith("/epic-boss/") || path.startsWith("/black-market/") ||
    (path.startsWith("/endless/") && path !== "/endless/active");
};

/** Answers 503 to a friend or gift write while mutations are halted (see mutationsHalted);
 *  index.ts lists the paths. */
export const haltSocialMutations: MiddlewareHandler<AppEnv> = async (
  c,
  next
) => {
  if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
  await next();
};

/** Run `work` to its end even if the player's connection drops partway through.
 *
 *  Cloudflare cancels a request whose client has gone, `finally` blocks included. For a
 *  writer-protected route that left `active_batch_id` set, and every raid start in the
 *  next two minutes was answered `operation_in_progress` (players' reports, 2026-12-28).
 *  Nothing here changes what a connected client receives. */
export function surviveDisconnect<T>(
  c: { executionCtx: { waitUntil(promise: Promise<unknown>): void } },
  work: () => Promise<T>,
): Promise<T> {
  const running = work();
  // The caller still sees a failure through `running`; this copy only keeps it alive.
  const settled = running.then(() => undefined, () => undefined);
  // Hono throws on `executionCtx` when a request is dispatched without one (unit tests).
  try { c.executionCtx.waitUntil(settled); } catch { /* nothing to keep alive */ }
  return running;
}
