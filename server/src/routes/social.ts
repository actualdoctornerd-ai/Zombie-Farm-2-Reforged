// Friends, the friend and Endless leaderboards, and gifts.

import { hollyBoard } from "../hollyBoard";
import type { SaveGame } from "../env";
import * as db from "../db";
import {
  dayBucket, normalizeFriendCode, friendActivity, leaderboardStatsFromJson, type GiftReward,
} from "../logic";
import { levelForXp } from "../levels";
import * as v3 from "../v3/db";
import { endlessWeekSeed } from "../../../src/raid/endless";
import { normalizePenSlots } from "../../../src/petPens";
import { minProtocolVersion } from "./gameplay";
import { slog } from "../http/context";
import type { App } from "../http/context";

// ---- abuse caps ---------------------------------------------------------
const MAX_FRIENDS = db.MAX_FRIENDS; // graph size cap per account (bounds accepting, not receiving)
const MAX_PENDING_REQUESTS = 200; // incoming requests we'll hold for a recipient
const MAX_INBOX = 200; // unclaimed gifts we'll hold / return

// ---- new-account server defaults ----------------------------------------
// The fixed starting state a NEW account (or any account when save-import is closed)
// receives. A client can never declare its own starting balance — that was the
// self-seed exploit. Mirrors the client's fresh-game values (GameState defaults) so a
// legitimately new player starts identically.
// A new account's one brain is theirs to spend; the tutorial's Insta-Grows come as free
// inventory instead (v3/engine.freshGameplayState).
// KEEP IN SYNC with GameState.brains and v3/engine.freshGameplayState.
const STARTER_BALANCE = { gold: 400, brains: 1, xp: 0 } as const;

/** /friends*, /leaderboard/* and /gifts*. */
export function registerSocialRoutes(app: App): void {
  // ---- GET /friends -------------------------------------------------------
  app.get("/friends", async (c) => {
    const accountId = c.get("accountId");
    const now = Date.now();
    const [friends, gifted, pending, received] = await Promise.all([
      db.listFriends(c.env.DB, accountId),
      db.giftedRecipientIds(c.env.DB, accountId, dayBucket(now)),
      db.pendingGiftRecipientIds(c.env.DB, accountId),
      db.giftsReceivedFrom(c.env.DB, accountId),
    ]);
    return c.json(
      friends.map((f) => ({
        accountId: f.id,
        name: f.username ?? "Player", // chosen display name only (no PII)
        friendCode: f.friend_code,
        level: levelForXp(f.xp),
        // The head they're WEARING, so the row can show their face. Cosmetic and
        // self-chosen — never the bonus head, which is a gameplay choice of theirs.
        headId: f.head_id ?? undefined,
        // "Can't gift them right now", for either reason. giftPending distinguishes the
        // two so the UI can explain which one is in the way.
        giftOnCooldown: gifted.has(f.id) || pending.has(f.id),
        giftPending: pending.has(f.id) && !gifted.has(f.id),
        // Lifetime gifts THEY sent ME — my own data about my own inbox, so no
        // disclosure about them beyond what they chose to send.
        giftsReceived: received.get(f.id) ?? 0,
        // Coarse bucket only: friendActivity never lets the raw last-online instant
        // off the server (see logic.ts).
        activity: friendActivity(f.last_online_at, now),
      }))
    );
  });
  // ---- GET /leaderboard/friends: the friend-only leaderboard --------------
  // The caller plus every accepted friend, each with the display identity the
  // friends list already discloses (chosen name, worn head, derived level) and a
  // fixed projection of the lifetime tally their client publishes in its
  // presentation blob (`ui.stats`). Read-only and fun-only: the counters are
  // client-authored display data, nothing here or downstream reads them back as
  // truth, and they are shown only to people the account accepted as friends.
  // Ranking happens client-side — rank depends on which stat is being ranked by.
  app.get("/leaderboard/friends", async (c) => {
    const accountId = c.get("accountId");
    const rows = await db.listFriendLeaderboard(c.env.DB, accountId);
    return c.json({
      entries: rows.map((row) => ({
        accountId: row.id,
        name: row.username ?? "Player", // chosen display name only (no PII)
        self: row.id === accountId ? true : undefined,
        headId: row.head_id ?? undefined,
        level: levelForXp(row.xp),
        // null = no tally published yet (older client, or never synced) — the UI
        // says so instead of scoring silence as a farm that has done nothing.
        stats: leaderboardStatsFromJson(row.stats_json),
      })),
    });
  });
  // ---- GET /leaderboard/endless: global top 25 per mode ------------------
  // Public top-25 data is written only from server-verified Endless completions;
  // the Endless hub presents this route separately for each mode.
  app.get("/leaderboard/endless", async (c) => {
    const requested = c.req.query("mode") ?? "endless";
    if (requested !== "endless" && requested !== "nightmare") {
      return c.json({ error: "bad_mode" }, 400);
    }
    const weekly = c.req.query("board") === "weekly";
    const rows = await db.listEndlessLeaderboard(c.env.DB, requested, weekly ? endlessWeekSeed(Date.now()) : undefined);
    return c.json({
      mode: requested,
      board: weekly ? "weekly" : "all-time",
      entries: rows.map((row, i) => ({
        rank: i + 1,
        name: row.username ?? "Player",
        deepestFloor: row.deepest_floor,
        durationMs: row.duration_ms,
        army: (() => {
          try {
            const parsed = JSON.parse(row.army_json) as unknown;
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        })(),
        achievedAt: row.achieved_at,
      })),
    });
  });
  // ---- GET /leaderboard/holly: the Christmas event's top 50 ---------------
  app.get("/leaderboard/holly", async (c) =>
    c.json(await hollyBoard(c.env.DB, c.get("accountId"), Date.now())));
  // ---- GET /friends/requests: pending incoming friend requests ------------
  app.get("/friends/requests", async (c) => {
    const reqs = await db.incomingRequests(c.env.DB, c.get("accountId"), MAX_PENDING_REQUESTS);
    return c.json(reqs);
  });
  // ---- GET /friends/:id/save: read-only peek at a friend's farm -----------
  // Powers "visit a friend's farm". Only a confirmed friend may read, and only a
  // stripped v3 projection is returned. Economy, inventory, quest, and social data are
  // not exposed; only the read-only world needed by visit mode is materialized.
  app.get("/friends/:id/save", async (c) => {
    const me = c.get("accountId");
    const target = c.req.param("id");
    if (!target || target === me) return c.json({ error: "bad_request" }, 400);
    if (!(await db.areFriends(c.env.DB, me, target))) {
      return c.json({ error: "not_friends" }, 403);
    }
    const boot = await v3.bootstrap(c.env.DB, target, Date.now(), false, minProtocolVersion(c.env));
    const targetAccount = await db.accountById(c.env.DB, target);
    const p = boot.presentation.data as {
      farm?: { climate?: string; background?: string; zombiePatchGathered?: boolean };
      objectLayout?: { id: string; key?: string; oc: number; or: number; rotation?: number;
        turn?: number; skin?: string }[];
      rosterLayout?: { id: string; name?: string; pos?: { col: number, row: number }; color?: [number, number, number] }[];
    };
    const objectLayout = new Map((p.objectLayout ?? []).map((o) => [o.id, o]));
    const rosterLayout = new Map((p.rosterLayout ?? []).map((u) => [u.id, u]));
    // Statue occupants only. The rest of the graveyard is this account's private list
    // of its dead and is deliberately not disclosed to a visitor — what a memorial
    // shows is what standing on the farm shows.
    const enshrined = new Map((boot.gameplay.fallen ?? [])
      .filter((unit) => !!unit.memorialObjectId)
      .map((unit) => [unit.memorialObjectId!, unit]));
    const background = p.farm?.background;
    const safeBackground = background === "deep-forest" || background === "woodland" || background === "light-meadow"
      ? background
      : "woodland";
    const activePet = boot.gameplay.activePet;
    const penPets = normalizePenSlots(boot.gameplay.penPets);
    const visiblePets = [...new Set([...(activePet ? [activePet] : []), ...penPets.filter(Boolean)])];
    const save: SaveGame = {
      version: 1,
      savedAt: boot.serverTime,
      player: { name: targetAccount?.username ?? "Player", gold: 0, brains: 0, xp: 0,
        zombieMax: boot.gameplay.zombieMax, zombieCount: boot.gameplay.roster.filter((u) => !u.stored).length,
        petCollection: { owned: visiblePets, active: activePet, pen: penPets } },
      farm: {
        fieldId: "default", w: boot.gameplay.farmSize, h: boot.gameplay.farmSize,
        climate: p.farm?.climate ?? "grass",
        background: safeBackground,
        zombiePatchGathered: p.farm?.zombiePatchGathered === true,
        plots: Object.entries(boot.gameplay.farm.plots).map(([key, plot]) => {
          const [oc, or] = key.split(":").map(Number);
          if (plot.state === "plowed") return { oc, or, state: "plowed" as const };
          if (plot.state === "spent") return { oc, or, state: plot.zombie ? "hole" as const : "dirt" as const };
          return { oc, or, state: "planted" as const, crop: { key: plot.cropKey, isZombie: plot.zombie,
            plantedAt: plot.plantedAt, growMs: plot.growMs, fertilized: plot.fertilized } };
        }),
      },
      objects: boot.gameplay.objects.objects.flatMap((obj) => {
        if (obj.status !== "placed") return [];
        const layout = objectLayout.get(obj.instanceId);
        return [{ id: obj.instanceId, key: obj.catalogKey, oc: layout?.oc ?? 0, or: layout?.or ?? 0,
          rotation: layout?.rotation, turn: layout?.turn, skin: layout?.skin, readyAt: obj.readyAt,
          // A visitor sees the zombie carved on each Memorial Statue. This comes from
          // the authoritative graveyard rather than the owner's presentation blob,
          // which is the reason the graveyard is server-side at all: the blob is not
          // consulted here, so a client-held occupant would show every visitor a bare
          // plinth — and would let a tampered client display a zombie that never was.
          ...(enshrined.has(obj.instanceId) ? { memorial: enshrined.get(obj.instanceId) } : {}) }];
      }).concat([...objectLayout.values()].flatMap((layout) =>
        layout.key === "storage01" && !boot.gameplay.objects.objects.some((obj) => obj.instanceId === layout.id)
          ? [{ id: layout.id, key: layout.key, oc: layout.oc, or: layout.or,
            rotation: layout.rotation, turn: layout.turn, skin: layout.skin, readyAt: undefined }]
          : [])),
      ownedZombies: boot.gameplay.roster.map((unit) => {
        const layout = rosterLayout.get(unit.id);
        return { id: unit.id, key: unit.key, name: layout?.name, mutation: unit.mutation, invasions: unit.invasions,
          stored: unit.stored, pos: layout?.pos,
          // Authoritative tint first — a traded zombie's colour lives on the roster row,
          // not in the id-keyed layout hint (see migration 0041).
          color: unit.color ?? layout?.color };
      }),
      raids: { completed: boot.gameplay.raids.progress, lastRaidAt: boot.gameplay.raids.lastRaidAt, attackOrder: [] },
    };
    return c.json({ save });
  });
  // ---- POST /friends/add: REQUEST a friendship by code --------------------
  // Consent-based: this files a pending request; the recipient must accept before any
  // edge exists. Deliberately a NON-ORACLE — it returns the same generic { ok: true }
  // whether or not the code maps to an account (and for blocked/self/duplicate),
  // so it can't be used to enumerate accounts or confirm a code. Combined with the
  // long codes and rate limiting, discovery-by-code is no longer practical.
  app.post("/friends/add", async (c) => {
    const { code } = await c.req.json<{ code: string }>().catch(() => ({ code: "" }));
    const norm = normalizeFriendCode(code ?? "");
    const me = c.get("accountId");
    const generic = c.json({ ok: true });
    if (!norm) return generic;
    const other = await db.accountByFriendCode(c.env.DB, norm);
    if (!other || other.id === me) return generic;
    if (await db.blockedEitherWay(c.env.DB, me, other.id)) return generic;
    if (await db.areFriends(c.env.DB, me, other.id)) return generic;
    // If they already asked me, accept immediately (mutual intent) — but only if the
    // friendship would actually fit. A full list may still RECEIVE: when either of us
    // is at the cap their request simply stays pending in my inbox, to be accepted once
    // room is made. Without this check adding-them-back would be a way around the cap.
    // Still a non-oracle: the response is generic either way, so nothing about their
    // account (or mine) is disclosed here.
    if (await db.requestExists(c.env.DB, other.id, me)) {
      const [mine, theirs] = await Promise.all([
        db.countFriends(c.env.DB, me),
        db.countFriends(c.env.DB, other.id),
      ]);
      if (mine < MAX_FRIENDS && theirs < MAX_FRIENDS) {
        await db.acceptRequest(c.env.DB, me, other.id, Date.now());
      }
      return generic;
    }
    const pending = await db.countIncomingRequests(c.env.DB, other.id);
    if (pending >= MAX_PENDING_REQUESTS) return generic; // silently drop; don't leak
    await db.createFriendRequest(c.env.DB, me, other.id, Date.now());
    return generic;
  });
  // ---- POST /friends/accept: accept a pending request ---------------------
  app.post("/friends/accept", async (c) => {
    const { fromAccountId } = await c.req
      .json<{ fromAccountId: string }>()
      .catch(() => ({ fromAccountId: "" }));
    const me = c.get("accountId");
    if (!fromAccountId || fromAccountId === me) return c.json({ error: "bad_request" }, 400);
    // Accepting is what the cap bounds — the request itself was allowed in and stays in
    // the inbox on refusal, so nothing is lost by trying. BOTH sides are checked because
    // acceptRequest writes the friendship in both directions: if the requester filled up
    // while their request sat here, accepting would push THEM past the cap.
    const [mine, theirs] = await Promise.all([
      db.countFriends(c.env.DB, me),
      db.countFriends(c.env.DB, fromAccountId),
    ]);
    if (mine >= MAX_FRIENDS) return c.json({ error: "friends_full" }, 409);
    if (theirs >= MAX_FRIENDS) return c.json({ error: "requester_full" }, 409);
    const ok = await db.acceptRequest(c.env.DB, me, fromAccountId, Date.now());
    if (!ok) return c.json({ error: "no_request" }, 404);
    const other = await db.accountById(c.env.DB, fromAccountId);
    return c.json({
      friend: other
        ? { accountId: other.id, name: other.username ?? "Player", friendCode: other.friend_code }
        : null,
    });
  });
  // ---- POST /friends/reject: decline / withdraw a pending request ---------
  app.post("/friends/reject", async (c) => {
    const { accountId } = await c.req.json<{ accountId: string }>().catch(() => ({ accountId: "" }));
    const me = c.get("accountId");
    if (!accountId) return c.json({ error: "bad_request" }, 400);
    await db.deleteRequest(c.env.DB, me, accountId);
    return c.json({ ok: true });
  });
  // ---- POST /friends/remove: unfriend -------------------------------------
  app.post("/friends/remove", async (c) => {
    const { accountId } = await c.req.json<{ accountId: string }>().catch(() => ({ accountId: "" }));
    const me = c.get("accountId");
    if (!accountId) return c.json({ error: "bad_request" }, 400);
    await db.removeFriendship(c.env.DB, me, accountId);
    return c.json({ ok: true });
  });
  // ---- POST /friends/block: block an account ------------------------------
  app.post("/friends/block", async (c) => {
    const { accountId } = await c.req.json<{ accountId: string }>().catch(() => ({ accountId: "" }));
    const me = c.get("accountId");
    if (!accountId || accountId === me) return c.json({ error: "bad_request" }, 400);
    await db.addBlock(c.env.DB, me, accountId, Date.now());
    return c.json({ ok: true });
  });
  // ---- POST /friends/code/rotate: get a fresh friend code -----------------
  app.post("/friends/code/rotate", async (c) => {
    const code = await db.rotateFriendCode(c.env.DB, c.get("accountId"));
    return c.json({ friendCode: code });
  });
  // ---- POST /gifts: send a brain (2 free, then 100 gold; +5 XP each) --------
  app.post("/gifts", async (c) => {
    const { toAccountId } = await c.req
      .json<{ toAccountId: string }>()
      .catch(() => ({ toAccountId: "" }));
    const me = c.get("accountId");
    if (!toAccountId || toAccountId === me) return c.json({ error: "bad_request" }, 400);
    if (!(await db.areFriends(c.env.DB, me, toAccountId))) {
      return c.json({ error: "not_friends" }, 403);
    }
    if (await db.blockedEitherWay(c.env.DB, me, toAccountId)) {
      return c.json({ error: "not_friends" }, 403);
    }
    if ((await db.countUnclaimedTo(c.env.DB, toAccountId)) >= MAX_INBOX) {
      return c.json({ error: "recipient_inbox_full" }, 409);
    }
    const now = Date.now();
    const result = await db.sendGiftWithReward(
      c.env.DB, me, toAccountId, dayBucket(now), now, { ...STARTER_BALANCE }
    );
    if (result.status === "already_gifted_today") {
      return c.json({ error: "already_gifted_today" }, 429);
    }
    if (result.status === "gift_pending") {
      return c.json({ error: "gift_pending" }, 409);
    }
    if (result.status === "insufficient_gold") {
      return c.json({ error: "insufficient_gold" }, 409);
    }
    if (result.status !== "sent") return c.json({ error: "operation_in_progress" }, 409);
    return c.json({
      ok: true,
      xpAwarded: db.GIFT_XP_REWARD,
      giftsSentToday: result.sentToday,
      balance: result.balance,
      accountVersion: result.accountVersion,
      lastRaidAt: result.lastRaidAt,
      serverTime: now,
    });
  });
  // ---- GET /gifts/inbox ---------------------------------------------------
  app.get("/gifts/inbox", async (c) => {
    const gifts = await db.inbox(c.env.DB, c.get("accountId"), MAX_INBOX);
    return c.json(gifts);
  });
  // ---- POST /gifts/claim: atomically credit the gift's contents (idempotent) ----
  // Grant creation, balance credit, and inbox removal commit in one D1 batch. The
  // UNIQUE source_gift_id constraint gives concurrent claims exactly one winner.
  // Contents were rolled when the gift was SENT; the only open-time decision is the
  // once-a-day guaranteed brain (see db.claimGiftReward).
  //
  app.post("/gifts/claim", async (c) => {
    const { giftId } = await c.req.json<{ giftId: string }>().catch(() => ({ giftId: "" }));
    const me = c.get("accountId");
    const now = Date.now();

    const gift = await db.claimableGift(c.env.DB, giftId, me);
    const respond = async (
      alreadyClaimed: boolean,
      credited: boolean,
      reward: GiftReward | null = null
    ) => {
      const [balance, runtime] = await Promise.all([
        db.getOrSeedBalance(c.env.DB, me, { ...STARTER_BALANCE }),
        c.env.DB.prepare("SELECT account_version FROM account_runtime_v3 WHERE account_id = ?")
          .bind(me).first<{ account_version: number }>(),
      ]);
      return c.json({
        save: null,
        rev: 0,
        alreadyClaimed,
        credited,
        reward,
        balance,
        accountVersion: runtime?.account_version ?? 0,
      });
    };
    if (!gift) return respond(true, false); // already claimed / not mine / unknown

    const grantId = crypto.randomUUID();
    const claim = await db.claimGiftReward(c.env.DB, gift.id, me, grantId, now, { ...STARTER_BALANCE });
    if (!claim.claimed) {
      // A raid/epic/command settlement may temporarily own the account fence. Do not
      // report the gift as claimed when it is still waiting in the inbox.
      if (await db.claimableGift(c.env.DB, gift.id, me)) {
        const runtime = await c.env.DB.prepare(`SELECT active_batch_id, active_batch_expires_at
        FROM account_runtime_v3 WHERE account_id = ?`).bind(me)
          .first<{ active_batch_id: string | null; active_batch_expires_at: number }>();
        slog("gift_claim_deferred", {
          account: me,
          gift: gift.id,
          activeBatch: runtime?.active_batch_id ?? null,
          activeBatchExpiresAt: runtime?.active_batch_expires_at ?? 0,
        }, "warn");
        return c.json({ error: "operation_in_progress" }, 409);
      }
      return respond(true, false);
    }

    return respond(false, true, claim.reward);
  });
}
