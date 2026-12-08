// Friend invasions (PvP), under /raid/ so requireAuth and writer fencing apply.
// See docs/FRIEND_INVASIONS.md and v3/pvp.ts.

import type { Bindings } from "../env";
import * as v3Pvp from "../v3/pvp";
import {
  PVP_DEFENSE_MODE_DEFAULT, isPvpDefenseMode, type PvpDefenseMode,
} from "../../../src/raid/pvp";
import { mutationsHalted } from "../http/context";
import type { App } from "../http/context";

// ---- Friend invasions (PvP). Under /raid/ so requireAuth + writer fencing apply.
// PARKED behind PVP_ENABLED while the interface is redesigned (docs/FRIEND_INVASIONS.md):
// same shape as the Black Market's opt-in, and the client hides its surfaces behind
// PVP_UI_ENABLED (src/raid/pvp.ts) — flip both to bring it back.
export const pvpEnabled = (env: Bindings): boolean => env.PVP_ENABLED === "1";

/** Which defense a friend invasion fights. Exactly one mode is live at a time and the
 *  WORKER decides: it authors the pinned config to match, so no client redeploy is
 *  involved in switching. Unset or unrecognised falls back to the shipped behaviour. */
const pvpDefenseMode = (env: Bindings): PvpDefenseMode =>
  isPvpDefenseMode(env.PVP_DEFENSE_MODE) ? env.PVP_DEFENSE_MODE : PVP_DEFENSE_MODE_DEFAULT;

/** Every /raid/pvp route. */
export function registerPvpRoutes(app: App): void {
  app.post("/raid/pvp/start", async (c) => {
    if (!pvpEnabled(c.env)) return c.json({ error: "pvp_disabled" }, 503);
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Pvp.startPvp(
      c.env.DB, c.get("accountId"), body, Date.now(), pvpDefenseMode(c.env)
    );
    return c.json(result.body, result.status as 200);
  });
  app.post("/raid/pvp/finish", async (c) => {
    // Deliberately NOT gated on pvpEnabled: a fight started while the flag was on must
    // still be able to settle (and its idempotent result must stay readable) after an
    // operator flips it off — only NEW attacks are refused.
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Pvp.finishPvp(c.env.DB, c.get("accountId"), body, Date.now());
    return c.json(result.body, result.status as 200);
  });
  app.post("/raid/pvp/abandon", async (c) => {
    // Not gated on pvpEnabled or mutationsHalted, for the same reason /finish isn't and
    // then one more: this route only ever RELEASES a lock. Refusing it during a halt
    // would strand a player behind the very session they are trying to give up.
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Pvp.abandonPvp(c.env.DB, c.get("accountId"), body, Date.now());
    return c.json(result.body, result.status as 200);
  });
  app.post("/raid/pvp/collect", async (c) => {
    // Same reasoning: an earned defense reward stays claimable after the switch-off.
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Pvp.collectPvp(c.env.DB, c.get("accountId"), body, Date.now());
    return c.json(result.body, result.status as 200);
  });
  app.post("/raid/pvp/collect-all", async (c) => {
    // Same reasoning: an earned defense reward stays claimable after the switch-off.
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const result = await v3Pvp.collectAllPvp(c.env.DB, c.get("accountId"), Date.now());
    return c.json(result.body, result.status as 200);
  });
  app.get("/raid/pvp/history", async (c) => {
    const result = await v3Pvp.historyPvp(c.env.DB, c.get("accountId"), Date.now());
    return c.json(result.body, result.status as 200);
  });
  app.get("/raid/pvp/replay/:sessionId", async (c) => {
    // Reads a stored recording — stays live when the feature is off, like history.
    const result = await v3Pvp.replayPvp(c.env.DB, c.get("accountId"), c.req.param("sessionId"));
    return c.json(result.body, result.status as 200);
  });
  app.post("/raid/pvp/defense", async (c) => {
    if (!pvpEnabled(c.env)) return c.json({ error: "pvp_disabled" }, 503);
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Pvp.setDefensePvp(
      c.env.DB, c.get("accountId"), body, Date.now(), pvpDefenseMode(c.env)
    );
    return c.json(result.body, result.status as 200);
  });
  app.get("/raid/pvp/defense", async (c) => {
    if (!pvpEnabled(c.env)) return c.json({ error: "pvp_disabled" }, 503);
    const result = await v3Pvp.getDefensePvp(c.env.DB, c.get("accountId"), pvpDefenseMode(c.env));
    return c.json(result.body, result.status as 200);
  });
  app.post("/raid/pvp/preview", async (c) => {
    if (!pvpEnabled(c.env)) return c.json({ error: "pvp_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Pvp.previewPvp(
      c.env.DB, c.get("accountId"), body, Date.now(), pvpDefenseMode(c.env)
    );
    return c.json(result.body, result.status as 200);
  });
  // Fight your own defense. Read-only: it opens no session and writes nothing, which is
  // why it is not gated on mutationsHalted the way /start is — there is no mutation to
  // halt, and a halt that also blocked practice would be stopping the one PvP action
  // that cannot affect anyone's account.
  app.post("/raid/pvp/practice", async (c) => {
    if (!pvpEnabled(c.env)) return c.json({ error: "pvp_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Pvp.practicePvp(
      c.env.DB, c.get("accountId"), body, Date.now(), pvpDefenseMode(c.env)
    );
    return c.json(result.body, result.status as 200);
  });
}
