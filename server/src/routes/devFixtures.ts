// Dev-only fixtures the integration suite uses to stage state. Every path sits behind the
// `/dev/*` gate index.ts registers first, so with DEV_AUTH off none of them exists.

import * as db from "../db";
import { levelForXp, XP_THRESHOLDS } from "../levels";
import { requireAuth } from "../http/middleware";
import type { App } from "../http/context";

/** The `/dev/fixture/*` routes. */
export function registerDevFixtureRoutes(app: App): void {
  // Local integration fixture. This route is inert in production (DEV_AUTH=0) and
  // exists so tests can establish trusted authoritative state without reopening the
  // permanently-closed client import endpoints.
  app.post("/dev/fixture/roster", requireAuth, async (c) => {
    const body = await c.req.json<{ units?: unknown; remove?: unknown }>()
      .catch(() => ({ units: [], remove: [] }));
    // `remove` deletes roster rows outright — the fixture stand-in for a zombie lost,
    // sold, or perished elsewhere, so tests can exercise a defense whose members are
    // gone (or go missing MID-invasion) without staging the raid that kills them.
    const remove = Array.isArray(body.remove)
      ? body.remove.filter((id): id is string => typeof id === "string" && !!id).slice(0, 200)
      : [];
    if (remove.length) {
      const placeholders = remove.map(() => "?").join(",");
      await c.env.DB.prepare(
        `DELETE FROM roster_v3 WHERE account_id = ? AND unit_id IN (${placeholders})`)
        .bind(c.get("accountId"), ...remove).run();
    }
    const count = await db.grantRosterFixture(c.env.DB, c.get("accountId"), body.units);
    return c.json({ count });
  });
  // Bury zombies directly. The only production path into fallen_v3 is losing a raid,
  // which needs a full verified replay that actually kills someone — far more moving
  // parts than the memorial behaviour under test.
  app.post("/dev/fixture/fallen", requireAuth, async (c) => {
    const body = await c.req.json<{ units?: unknown }>().catch(() => ({ units: [] }));
    const units = Array.isArray(body.units) ? body.units.slice(0, 200) : [];
    const accountId = c.get("accountId");
    let count = 0;
    for (const entry of units) {
      const unit = entry as Record<string, unknown>;
      if (typeof unit.id !== "string" || typeof unit.key !== "string") continue;
      await c.env.DB.prepare(`INSERT INTO fallen_v3
      (account_id, unit_id, zombie_key, name, mutation, invasions, color, died_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, unit_id) DO UPDATE SET name = excluded.name`)
        .bind(accountId, unit.id, unit.key, typeof unit.name === "string" ? unit.name : null,
          Number(unit.mutation ?? 0), Number(unit.invasions ?? 0), null,
          Number(unit.diedAt ?? Date.now())).run();
      count++;
    }
    return c.json({ count });
  });
  app.post("/dev/fixture/balance", requireAuth, async (c) => {
    const body = await c.req.json<{ gold?: number; brains?: number; xp?: number }>()
      .catch((): { gold?: number; brains?: number; xp?: number } => ({}));
    const gold = Math.max(0, Math.min(100_000_000, Math.floor(Number(body.gold ?? 400))));
    const brains = Math.max(0, Math.min(10_000_000, Math.floor(Number(body.brains ?? 20))));
    const xp = Math.max(0, Math.min(10_000_000, Math.floor(Number(body.xp ?? 0))));
    if (![gold, brains, xp].every(Number.isSafeInteger)) return c.json({ error: "bad_fixture_balance" }, 400);
    await c.env.DB.prepare(`UPDATE balances SET gold=?, brains=?, xp=?, claimed_level=? WHERE account_id=?`)
      .bind(gold, brains, xp, levelForXp(xp), c.get("accountId")).run();
    return c.json({ gold, brains, xp });
  });
  // Put an account at a LEVEL without disturbing its wallet. `/dev/fixture/balance`
  // rewrites the whole balances row (its unset fields fall back to defaults), so a suite
  // that needs a level floor met — the Black Market's, say — cannot use it without also
  // resetting the gold and brains the test just staged. This moves xp alone. Dev-only:
  // with DEV_AUTH="0" (the deployed value) this route does not exist.
  app.post("/dev/fixture/level", requireAuth, async (c) => {
    const body = await c.req.json<{ level?: number }>().catch((): { level?: number } => ({}));
    const level = Math.max(1, Math.min(XP_THRESHOLDS.length, Math.floor(Number(body.level ?? 1))));
    if (!Number.isSafeInteger(level)) return c.json({ error: "bad_fixture_level" }, 400);
    const xp = XP_THRESHOLDS[level - 1];
    await c.env.DB.prepare("UPDATE balances SET xp=?, claimed_level=? WHERE account_id=?")
      .bind(xp, level, c.get("accountId")).run();
    return c.json({ level, xp });
  });
  app.post("/dev/fixture/orphan-gift-grant", requireAuth, async (c) => {
    const body = await c.req.json<{ giftId?: string; settled?: boolean }>()
      .catch((): { giftId?: string; settled?: boolean } => ({}));
    const accountId = c.get("accountId");
    const gift = typeof body.giftId === "string"
      ? await db.claimableGift(c.env.DB, body.giftId, accountId) : null;
    if (!gift) return c.json({ error: "gift_not_found" }, 404);
    const grantId = crypto.randomUUID();
    const now = Date.now();
    const statements = [c.env.DB.prepare(`INSERT OR IGNORE INTO grants
    (id,account_id,kind,amount,source_gift_id,created_at,settled_at)
    VALUES (?,?,'brain',1,?,?,?)`).bind(
        grantId, accountId, gift.id, now, body.settled ? now : null
      )];
    if (body.settled) {
      statements.push(c.env.DB.prepare(`UPDATE balances SET brains=brains+1 WHERE account_id=?
      AND EXISTS(SELECT 1 FROM grants WHERE id=?)`).bind(accountId, grantId));
    }
    const result = await c.env.DB.batch(statements);
    return c.json({ inserted: (result[0]?.meta.changes ?? 0) === 1, settled: !!body.settled });
  });
  // Fill MY friends list with placeholder friends so the suite can sit an account
  // exactly at the friend cap without signing in fifty of them. friendships.b_id is a
  // foreign key, so each edge needs a real accounts row behind it — they are created
  // here alongside it. The edge is written ONE WAY (me -> placeholder): only
  // countFriends(me) needs to move, and a one-way row keeps the placeholders themselves
  // at zero friends so they never perturb the other side of a cap check. Dev-only:
  // absent when DEV_AUTH="0" (the deployed value).
  app.post("/dev/fixture/friends-fill", requireAuth, async (c) => {
    const body = await c.req.json<{ count?: number }>().catch((): { count?: number } => ({}));
    const me = c.get("accountId");
    const want = Number.isFinite(body.count) ? Math.max(0, Math.floor(body.count as number)) : 0;
    const now = Date.now();
    const stmts = Array.from({ length: Math.min(want, 500) }, (_, i) => {
      const id = `fixture-friend-${me}-${i}`;
      return [
        c.env.DB.prepare(
          `INSERT OR IGNORE INTO accounts (id, google_sub, username, friend_code, created_at, last_online_at)
         VALUES (?, ?, 'Placeholder', ?, ?, ?)`
        ).bind(id, `sub-${id}`, `ZF-FIXT${i.toString(36).toUpperCase().padStart(5, "0")}${me.slice(0, 4)}`, now, now),
        c.env.DB.prepare(
          "INSERT OR IGNORE INTO friendships (a_id, b_id, created_at) VALUES (?, ?, ?)"
        ).bind(me, id, now),
      ];
    }).flat();
    if (stmts.length) await c.env.DB.batch(stmts);
    return c.json({ ok: true, count: await db.countFriends(c.env.DB, me) });
  });
  // Backdate an unopened gift I SENT into an earlier day bucket, so the suite can clear
  // the once-a-day rule without waiting for midnight and check that the unopened-gift
  // rule still holds on its own. Dev-only: absent when DEV_AUTH="0" (the deployed value).
  app.post("/dev/fixture/gift-backdate", requireAuth, async (c) => {
    const body = await c.req.json<{ toAccountId?: string; days?: number }>()
      .catch((): { toAccountId?: string; days?: number } => ({}));
    const accountId = c.get("accountId");
    if (typeof body.toAccountId !== "string") return c.json({ error: "bad_request" }, 400);
    const days = Number.isFinite(body.days) ? Math.max(1, Math.floor(body.days as number)) : 1;
    const shift = days * 86_400_000;
    const res = await c.env.DB.prepare(
      `UPDATE gifts SET day_bucket = day_bucket - ?, created_at = created_at - ?
     WHERE from_id = ? AND to_id = ? AND claimed_at IS NULL`
    ).bind(days, shift, accountId, body.toAccountId).run();
    return c.json({ ok: true, moved: res.meta.changes ?? 0, days });
  });
  // Age one of MY OWN open Black Market posts, so the suite can exercise the three-day
  // expiry and the repost cooldown without waiting for them. `created_at` is the single
  // column both rules read, which is exactly why this fixture is one UPDATE. Dev-only:
  // with DEV_AUTH="0" (the deployed value) this route does not exist.
  app.post("/dev/fixture/market-backdate", requireAuth, async (c) => {
    const body = await c.req.json<{ orderId?: string; ageMs?: number }>()
      .catch((): { orderId?: string; ageMs?: number } => ({}));
    if (typeof body.orderId !== "string") return c.json({ error: "bad_request" }, 400);
    const ageMs = Math.max(0, Math.floor(Number(body.ageMs ?? 0)));
    if (!Number.isSafeInteger(ageMs)) return c.json({ error: "bad_request" }, 400);
    const res = await c.env.DB.prepare(
      `UPDATE black_market_orders SET created_at = ? WHERE id = ? AND creator_account_id = ?`
    ).bind(Date.now() - ageMs, body.orderId, c.get("accountId")).run();
    return c.json({ ok: true, moved: res.meta.changes ?? 0 });
  });
  // Overwrite the contents a gift in MY inbox was sent with, so the integration suite can
  // exercise a known payout instead of whatever the send-time roll produced. Dev-only:
  // with DEV_AUTH="0" (the deployed value) this route does not exist.
  app.post("/dev/fixture/gift-reward", requireAuth, async (c) => {
    const body = await c.req.json<{ giftId?: string; kind?: string; amount?: number }>()
      .catch((): { giftId?: string; kind?: string; amount?: number } => ({}));
    const accountId = c.get("accountId");
    const kind = body.kind === "gold" ? "gold" : "brain";
    const amount = Number.isFinite(body.amount) ? Math.max(0, Math.floor(body.amount as number)) : 1;
    const gift = typeof body.giftId === "string"
      ? await db.claimableGift(c.env.DB, body.giftId, accountId) : null;
    if (!gift) return c.json({ error: "gift_not_found" }, 404);
    await c.env.DB.prepare(
      "UPDATE gifts SET reward_kind=?, reward_amount=? WHERE id=? AND to_id=? AND claimed_at IS NULL"
    ).bind(kind, amount, gift.id, accountId).run();
    return c.json({ ok: true, kind, amount });
  });
}
