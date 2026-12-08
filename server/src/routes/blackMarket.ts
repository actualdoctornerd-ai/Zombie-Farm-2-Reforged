// The Black Market: player-to-player posts, fulfilment and collection. See v3/blackMarket.ts.

import type { Context } from "hono";
import type { Bindings, Vars } from "../env";
import * as blackMarket from "../v3/blackMarket";
import { metric, mutationsHalted, slog } from "../http/context";
import type { App } from "../http/context";

const marketEnabled = (env: Bindings): boolean => env.BLACK_MARKET_ENABLED === "1";

// Posts expire after three days. The board hides a stale one from everybody the
// moment it ages out; this is where its OWNER's escrow comes back, so it runs on the
// reads they make on the way in. Failing to sweep must never fail the read itself —
// the worst case is that the escrow waits for the next visit.
//
// It is deliberately NOT run from POST /black-market/orders. The sweep bumps
// `account_version`, and create() CAS-checks the version the client fetched moments
// earlier — so sweeping there would make the very post that triggered it fail with
// `state_conflict`. Nothing is lost by leaving it out: both active-limit checks
// already ignore stale posts, so one can never block a new listing.
const sweepStaleMarketPosts = async (
  c: Context<{ Bindings: Bindings; Variables: Vars }>
): Promise<void> => {
  // The sweep returns escrow and bumps the account version — it is a MUTATION that
  // happens to hang off a read, so the closedown switch has to stop it too. Without
  // this, a frozen service would still be moving zombies and currency around, and a
  // player's export could stop matching their account.
  if (await mutationsHalted(c)) return;
  try {
    await blackMarket.expireStalePosts(c.env.DB, c.get("accountId"), Date.now());
  } catch (error) {
    slog("black_market_sweep_failed", { error: String(error) }, "warn");
  }
};

/** Every /black-market route. */
export function registerBlackMarketRoutes(app: App): void {
  app.get("/black-market/orders", async (c) => {
    if (!marketEnabled(c.env)) return c.json({ error: "black_market_disabled" }, 503);
    await sweepStaleMarketPosts(c);
    return c.json(await blackMarket.list(c.env.DB, c.get("accountId"), c.req.query(), Date.now()));
  });
  app.get("/black-market/summary", async (c) => {
    if (!marketEnabled(c.env)) return c.json({ error: "black_market_disabled" }, 503);
    await sweepStaleMarketPosts(c);
    return c.json(await blackMarket.summary(c.env.DB, c.get("accountId"), Date.now()));
  });
  app.get("/black-market/fulfillments", async (c) => {
    if (!marketEnabled(c.env)) return c.json({ error: "black_market_disabled" }, 503);
    return c.json(await blackMarket.fulfillments(c.env.DB, c.get("accountId")));
  });
  app.get("/black-market/history", async (c) => {
    if (!marketEnabled(c.env)) return c.json({ error: "black_market_disabled" }, 503);
    return c.json(await blackMarket.history(c.env.DB, c.get("accountId")));
  });
  // Collecting is no longer pure bookkeeping: it is also where the recipient takes
  // delivery of a traded zombie, which mints a roster row — hence the mutation gate.
  app.post("/black-market/orders/:id/collect", async (c) => {
    if (!marketEnabled(c.env)) return c.json({ error: "black_market_disabled" }, 503);
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const result = await blackMarket.collect(c.env.DB, c.get("accountId"), c.req.param("id"), Date.now());
    if (!("ok" in result)) return c.json({ error: result.error }, result.status);
    return c.json(result);
  });
  app.post("/black-market/orders/:id/repost", async (c) => {
    if (!marketEnabled(c.env)) return c.json({ error: "black_market_disabled" }, 503);
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const started = performance.now();
    const result = await blackMarket.repost(c.env.DB, c.get("accountId"), c.req.param("id"), Date.now());
    if (!("ok" in result)) return c.json({ error: result.error }, result.status);
    metric("black_market_repost", c.get("accountId"), started);
    return c.json(result);
  });
  app.post("/black-market/orders", async (c) => {
    if (!marketEnabled(c.env)) return c.json({ error: "black_market_disabled" }, 503);
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const started = performance.now();
    const result = await blackMarket.create(c.env.DB, c.get("accountId"),
      await c.req.json<Record<string, unknown>>().catch(() => ({})), Date.now());
    if (!("ok" in result)) return c.json({ error: result.error }, result.status);
    metric("black_market_create", c.get("accountId"), started, { kind: result.order.kind });
    return c.json(result);
  });
  app.post("/black-market/orders/:id/cancel", async (c) => {
    if (!marketEnabled(c.env)) return c.json({ error: "black_market_disabled" }, 503);
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const started = performance.now();
    const result = await blackMarket.cancel(c.env.DB, c.get("accountId"), c.req.param("id"),
      await c.req.json<Record<string, unknown>>().catch(() => ({})), Date.now());
    if (!("ok" in result)) return c.json({ error: result.error }, result.status);
    metric("black_market_cancel", c.get("accountId"), started);
    return c.json(result);
  });
  app.post("/black-market/orders/:id/fulfill", async (c) => {
    if (!marketEnabled(c.env)) return c.json({ error: "black_market_disabled" }, 503);
    if (await mutationsHalted(c)) return c.json({ error: "mutations_disabled" }, 503);
    const started = performance.now();
    const result = await blackMarket.fulfill(c.env.DB, c.get("accountId"), c.req.param("id"),
      await c.req.json<Record<string, unknown>>().catch(() => ({})), Date.now());
    if (!("ok" in result)) return c.json({ error: result.error }, result.status);
    metric("black_market_fulfill", c.get("accountId"), started, { kind: result.order.kind });
    return c.json(result);
  });
}
