// Invasions against the game: story raids, Endless runs and Epic Boss events. Each start
// pins a fight; each finish settles a verified replay of it.

import { devKeyAccepted } from "../auth";
import * as v3Raid from "../v3/raid";
import * as v3EpicBoss from "../v3/epicBoss";
import * as v3Endless from "../v3/endless";
import { mutationsHalted, slog } from "../http/context";
import type { App } from "../http/context";

/** /raid/start|finish|revive and the Endless run lifecycle. */
export function registerInvasionRoutes(app: App): void {
  app.post("/raid/start", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    await v3EpicBoss.expireLiveEpicBoss(c.env.DB, c.get("accountId"), Date.now());
    const configured = Number(c.env.RAID_COOLDOWN_MS);
    const result = await v3Raid.startRaid(
      c.env.DB,
      c.get("accountId"),
      body,
      Date.now(),
      Number.isFinite(configured) && configured >= 0 ? configured : undefined
    );
    if (result.status === 200) return c.json(result.body);
    if (result.status === 400) return c.json(result.body, 400);
    if (result.status === 403) return c.json(result.body, 403);
    if (result.status === 426) return c.json(result.body, 426);
    if (result.status === 429) return c.json(result.body, 429);
    return c.json(result.body, 409);
  });
  app.post("/raid/finish", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Raid.finishRaid(c.env.DB, c.get("accountId"), body, Date.now());
    if (result.status === 200) return c.json(result.body);
    if (result.status === 400) return c.json(result.body, 400);
    if (result.status === 404) return c.json(result.body, 404);
    if (result.status === 422) return c.json(result.body, 422);
    if (result.status === 425) {
      const retryAfterMs = Number(result.body.retryAfterMs ?? 0);
      c.header("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
      return c.json(result.body, 425);
    }
    return c.json(result.body, 409);
  });
  app.post("/raid/revive", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Raid.resolveRevival(c.env.DB, c.get("accountId"), body, Date.now());
    if (result.status === 200) return c.json(result.body);
    if (result.status === 400) return c.json(result.body, 400);
    if (result.status === 404) return c.json(result.body, 404);
    return c.json(result.body, 409);
  });
  // ---- Endless run lifecycle. The score write is coupled to the verified terminal
  // transition in v3/endless; clients never submit a floor or army as score data. ----
  app.post("/endless/start", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch((): Record<string, unknown> => ({}));
    // A dev-only starting location (local and staging test runs). It is honoured only where
    // dev sign-in is: DEV_AUTH=1 plus, on staging, the dev key. Prod has DEV_AUTH unset, so
    // there it is dropped and logged as a probe.
    let dev: { startLocation?: unknown } = {};
    if (body.devStartLocation !== undefined) {
      const devKey = typeof body.devKey === "string" ? body.devKey : c.req.header("X-Dev-Key");
      if (c.env.DEV_AUTH === "1" && await devKeyAccepted(c.env, devKey)) dev = { startLocation: body.devStartLocation };
      else slog("dev_key_rejected", { route: "endless_start" }, "alert");
    }
    const result = await v3Endless.startEndless(c.env.DB, c.get("accountId"), body, Date.now(), dev);
    return c.json(result.body, result.status as 200);
  });
  app.post("/endless/finish", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Endless.finishEndlessWave(c.env.DB, c.get("accountId"), body, Date.now());
    return c.json(result.body, result.status as 200);
  });
  app.post("/endless/choose", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3Endless.chooseEndlessBossReward(c.env.DB, c.get("accountId"), body, Date.now());
    return c.json(result.body, result.status as 200);
  });
  app.post("/endless/abandon", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<{ sessionId?: unknown }>().catch(() => ({} as { sessionId?: unknown }));
    const result = await v3Endless.abandonEndless(c.env.DB, c.get("accountId"), body.sessionId, Date.now());
    return c.json(result.body, result.status as 200);
  });
  app.get("/endless/active", async (c) => {
    const result = await v3Endless.activeEndless(c.env.DB, c.get("accountId"));
    return c.json(result.body, result.status as 200);
  });
}

/** The Epic Boss event: activate, start, finish, end. */
export function registerEpicBossRoutes(app: App): void {
  app.post("/epic-boss/activate", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body: { activationId?: unknown; bossId?: unknown } =
      await c.req.json<{ activationId?: unknown; bossId?: unknown }>().catch(() => ({}));
    const activationId = typeof body.activationId === "string" && body.activationId ? body.activationId : crypto.randomUUID();
    const now = Date.now();
    const result = await v3EpicBoss.activate(c.env.DB, c.get("accountId"), activationId, body.bossId, now);
    // serverTime anchors the run's authoritative epochs for the client's clock translation.
    if (result.status === 200) return c.json({ ...result.body, serverTime: now });
    if (result.status === 400) return c.json(result.body, 400);
    if (result.status === 403) return c.json(result.body, 403);
    return c.json(result.body, 409);
  });
  app.post("/epic-boss/end", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body: { runId?: unknown } = await c.req.json<{ runId?: unknown }>().catch(() => ({}));
    const now = Date.now();
    const result = await v3EpicBoss.end(c.env.DB, c.get("accountId"), body.runId, now);
    if (result.status === 200) return c.json({ ...result.body, serverTime: now });
    if (result.status === 400) return c.json(result.body, 400);
    return c.json(result.body, 409);
  });
  app.post("/epic-boss/start", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body: { orderedUnitIds?: unknown; payment?: unknown; rulesetVersion?: unknown; concentration?: unknown } =
      await c.req.json<{ orderedUnitIds?: unknown; payment?: unknown; rulesetVersion?: unknown; concentration?: unknown }>().catch(() => ({}));
    const now = Date.now();
    await v3Raid.expireLiveRaid(c.env.DB, c.get("accountId"), now);
    const result = await v3EpicBoss.start(
      c.env.DB, c.get("accountId"), body.orderedUnitIds, body.payment, now, body.rulesetVersion,
      body.concentration
    );
    if (result.status === 200) return c.json({ ...result.body, serverTime: now });
    if (result.status === 400) return c.json(result.body, 400);
    // Not folded into the 409 default: the client's reload prompt is keyed on the status as
    // well as the code, and a 409 reads as "try again", which a stale bundle never can.
    if (result.status === 426) return c.json(result.body, 426);
    if (result.status === 429) return c.json(result.body, 429);
    return c.json(result.body, 409);
  });
  app.post("/epic-boss/finish", async (c) => {
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const result = await v3EpicBoss.finish(c.env.DB, c.get("accountId"), body, Date.now());
    if (result.status === 200) return c.json(result.body);
    if (result.status === 400) return c.json(result.body, 400);
    if (result.status === 404) return c.json(result.body, 404);
    if (result.status === 422) return c.json(result.body, 422);
    return c.json(result.body, 409);
  });
}
