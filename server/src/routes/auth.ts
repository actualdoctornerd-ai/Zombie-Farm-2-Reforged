// POST /auth: Google (or dev) sign-in, answered with our own session token.

import { verifyGoogleIdToken, mintSession, devKeyAccepted, type GoogleIdentity } from "../auth";
import * as db from "../db";
import { readServiceState, signInAllowed, signupsAllowed } from "../serviceState";
import { deviceLabel } from "../logic";
import { rateLimit, slog } from "../http/context";
import type { App } from "../http/context";

/** Sign-in. Registered before requireAuth: this is the one route that issues a session. */
export function registerAuthRoute(app: App): void {
  // ---- POST /auth: Google (or dev) sign-in -> our session token -----------
  // 60/min/IP (the RL_60 binding in prod). Tolerates a shared NAT/CGNAT egress;
  // Google-token verification is the real gate; dev sign-in is off in prod (DEV_AUTH
  // unset) and needs DEV_AUTH_KEY on staging (see devKeyAccepted).
  app.post("/auth", rateLimit("RL_AUTH", "auth", 60, 60_000), async (c) => {
    const body = await c.req.json<{
      idToken?: string;
      devSub?: string;
      devName?: string;
      devKey?: string;
    }>().catch(() => ({}) as Record<string, never>);

    let who: GoogleIdentity;
    if (body.idToken) {
      try {
        who = await verifyGoogleIdToken(body.idToken, c.env.GOOGLE_CLIENT_ID);
      } catch {
        slog("auth_token_invalid", {}); // rejected Google ID token — warn (rate-alert)
        return c.json({ error: "invalid_google_token" }, 401);
      }
    } else if (c.env.DEV_AUTH === "1" && body.devSub) {
      // Local/dev only: skip Google so the flow can be automated end-to-end. The
      // server is the gate — a prod Worker has DEV_AUTH unset, so this is unreachable
      // regardless of what any client sends; staging also demands its DEV_AUTH_KEY.
      if (!await devKeyAccepted(c.env, body.devKey ?? c.req.header("X-Dev-Key"))) {
        slog("dev_key_rejected", { route: "auth" }, "alert");
        return c.json({ error: "dev_key_required" }, 401);
      }
      who = { sub: `dev:${body.devSub}` };
    } else if (body.devSub) {
      // A devSub sent to a non-dev server = someone probing the dev bypass. High signal.
      slog("dev_auth_rejected", {}, "alert");
      return c.json({ error: "missing_id_token" }, 400);
    } else {
      return c.json({ error: "missing_id_token" }, 400);
    }

    const now = Date.now();
    // Closedown gate. `closed` shuts the door on everyone; the two middle modes keep it
    // open for the existing player base (they still need to read their farm to move it
    // to Local Farm) while refusing to register anyone new.
    const service = await readServiceState(c.env.DB, now);
    if (!signInAllowed(service)) {
      return c.json({ error: "service_closed", notice: service.notice }, 503);
    }
    const acct = await db.upsertAccount(c.env.DB, who, now, signupsAllowed(service));
    if (!acct) {
      slog("signup_refused", { mode: service.mode }, "info");
      return c.json({ error: "signups_closed", notice: service.notice }, 403);
    }
    const label = deviceLabel(c.req.header("User-Agent"));
    const sessionId = await db.createSession(c.env.DB, acct.id, now, label);
    const token = await mintSession(acct.id, sessionId, c.env.SESSION_SECRET);
    return c.json({
      token,
      accountId: acct.id,
      serviceMode: service.mode,
      serviceNotice: service.notice,
      // `username` is null until the player picks one (client shows the picker then).
      // No name/email is ever returned — the system stores no personal data.
      username: acct.username,
      friendCode: acct.friend_code,
    });
  });
}
