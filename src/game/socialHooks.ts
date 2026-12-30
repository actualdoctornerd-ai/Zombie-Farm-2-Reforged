// The HUD's account and social handlers: friends, friend requests, gifts, the Black Market,
// sign-out and account deletion, offline and online, plus the boot-time inbox toasts.
import { msg as trMsg, t as tr } from "../i18n";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { SaveManager } from "../save/SaveManager";
import * as api from "../net/api";
import { errCode } from "../net/epicBossFinish";
import * as auth from "../net/auth";
import { enterVisit } from "../net/visit";
import { EconomyClient } from "../net/economy";
import { completeMarketTrade } from "./marketTrade";
import { serverTimestampToClient } from "../net/clock";
import { crumb } from "../breadcrumbs";
import type { PlayMode } from "../playMode";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface SocialHooksDeps {
  readonly economy: EconomyClient | null;
  readonly hud: Hud;
  readonly onlineFarm: boolean;
  readonly playMode: PlayMode;
  readonly saveManager: SaveManager;
  readonly state: GameState;
}

export function createSocialHooks(deps: SocialHooksDeps) {

  // ---- friends: OFFLINE path (local stub, autosaved via GameState.onChange).
  // Used when no server is configured or the player is signed out. ----
  deps.hud.getFriends = () => deps.state.friends;
  deps.hud.onAddFriend = (name) => deps.state.addFriend(name);
  deps.hud.onRemoveFriend = (id) => { deps.state.removeFriend(id); };
  deps.hud.onGiftBrain = (id) => deps.state.giftBrain(id);

  // ---- friends: ONLINE path (server ground truth via net/api + net/auth).
  // The whole block is inert when no server is configured; every hook falls back
  // to the offline path above. state.friends doubles as the display cache. ----
  let inboxCache: { id: string; fromName: string }[] = [];
  let requestsCache: { fromAccountId: string; name: string }[] = [];

  deps.hud.onlineAvailable = () => deps.playMode === "online" && auth.isOnlineAvailable();
  deps.hud.socialOnline = () => deps.onlineFarm && auth.isSignedIn();
  deps.hud.myAccount = () => {
    const s = api.getSession();
    return s ? { name: api.displayName(s), friendCode: s.friendCode } : null;
  };
  deps.hud.refreshAccount(); // now that myAccount is wired, show the real name in the nameplate
  deps.hud.renderAuthButton = (el) => void auth.renderSignInButton(el);
  deps.hud.onSignOut = async () => {
    deps.saveManager.save(); // flush latest to the server first
    try { await deps.economy?.flush(); } catch { /* the durable outbox will retry next sign-in */ }
    deps.saveManager.suspend();
    await auth.signOut();
    location.reload(); // back to the sign-in gate
  };
  // Permanent deletion, both modes. Written as ONE mode-branched assignment on
  // purpose: the hooks in this block are assigned unconditionally (they check the
  // mode when CALLED, not here), so a second unguarded `hud.onDeleteAccount = …`
  // earlier in the file would simply be overwritten — which is exactly what the
  // first version of this did, leaving Local Farm's delete button quietly calling
  // the server and failing.
  deps.hud.onDeleteAccount = deps.playMode === "local" ? async () => {
    // No account and no server call: on this side the farm IS the save, so
    // clearing it (and the backup, which `clear` handles) is the whole operation.
    // Reloading then boots the ordinary new-game path.
    deps.saveManager.suspend(); // one-way, but the next line is the delete — nothing to save
    deps.saveManager.clear();
    location.reload();
    return null;
  } : async () => {
    try {
      await api.deleteAccount();
    } catch (e) {
      // Refused — a live trade, or a batch still in flight. Nothing was deleted and
      // the farm is genuinely still playable, so leave the autosave alone and let the
      // dialog explain. Two things have to hold for "still playable" to be true, and
      // both are one-way if they are got wrong: `suspend()` is deliberately NOT called
      // before this point, and `api.deleteAccount` deliberately does not release the
      // writer lease before the call — releasing it here would leave a surviving farm
      // unable to write, behind a takeover gate it has no reason to be behind.
      //
      // The code rides the diagnostics trail: a player who reports "it says come
      // back later" can paste a crumb that says WHICH refusal, or that the server
      // itself failed (`purge_failed`, which is the maintainer's problem, not theirs).
      const code = errCode(e);
      crumb("account:delete-refused", code);
      return code;
    }
    // Past here the account is gone and the session with it. Stop the autosave so
    // no pending flush fires at a server row that no longer exists, then reload
    // into the sign-in gate — where the same Google account signs in to a brand-new
    // farm, because the server freed the id along with the row.
    deps.saveManager.suspend();
    location.reload();
    return null;
  };
  deps.hud.onSetUsername = async (name) => {
    try {
      await api.setUsername(name);
      deps.hud.refreshAccount();
      return null;
    } catch (e) {
      // Not errCode: a content refusal carries a `reason` in the body, and dropping
      // it here is what left Settings explaining a blocked name as a network fault.
      return {
        code: errCode(e),
        reason: e instanceof api.ApiError
          ? (e.body as { reason?: string } | null)?.reason
          : undefined,
      };
    }
  };
  deps.hud.getBlackMarketOrders = (query) => api.blackMarketOrders(query);
  deps.hud.onCreateBlackMarketOrder = async (input) => {
    if (!deps.economy) throw new Error("online_gameplay_unavailable");
    if (input.kind === "SELL_ZOMBIE" && deps.hud.isZombieFavorite?.(input.unitId)) throw new Error("zombie_favorited");
    const economy = deps.economy;
    const expectedAccountVersion = await economy.prepareExternalMutation();
    const operationId = crypto.randomUUID();
    const order = input.kind === "SELL_ZOMBIE"
      ? { ...input, unitId: economy.authoritativeUnitId(input.unitId), operationId, expectedAccountVersion }
      : { ...input, operationId, expectedAccountVersion };
    // Posting escrows the zombie or the payment, so a lost reply is as misleading here as on a sale.
    return completeMarketTrade({
      send: () => api.createBlackMarketOrder(order),
      adopt: async () => { await economy.refreshAuthoritative(); deps.saveManager.flushCritical(); },
      wait: (ms) => new Promise<void>((resolve) => window.setTimeout(resolve, ms)),
    });
  };
  deps.hud.onCancelBlackMarketOrder = async (orderId) => {
    if (!deps.economy) throw new Error("online_gameplay_unavailable");
    const expectedAccountVersion = await deps.economy.prepareExternalMutation();
    const result = await api.cancelBlackMarketOrder(orderId, crypto.randomUUID(), expectedAccountVersion);
    // A cancelled request hands its escrowed payment back. That payment booked as
    // spending in the lifetime tally when the post went up (the balance fell), and the
    // refund would book as income — a post that never traded counted on both sides.
    // Hand the spend booking back as the refunded balance is adopted.
    const escrow = result.order.kind === "BUY_ZOMBIE" ? result.order.price : 0;
    await deps.economy.refreshAuthoritative(escrow ? {
      unbook: {
        gold: result.order.currency === "GOLD" ? -escrow : 0,
        brains: result.order.currency === "BRAINS" ? -escrow : 0,
      },
    } : {});
    deps.saveManager.flushCritical();
    return result;
  };
  // A repost only re-dates the caller's own listing — no escrow, no currency, no
  // roster — so unlike every other market action it needs no CAS boundary and no
  // authoritative refresh afterwards.
  deps.hud.onRepostBlackMarketOrder = async (orderId) => {
    if (!deps.economy) throw new Error("online_gameplay_unavailable");
    return api.repostBlackMarketOrder(orderId);
  };
  deps.hud.onFulfillBlackMarketOrder = async (order, unitId) => {
    if (!deps.economy) throw new Error("online_gameplay_unavailable");
    if (unitId && deps.hud.isZombieFavorite?.(unitId)) throw new Error("zombie_favorited");
    const economy = deps.economy;
    const expectedAccountVersion = await economy.prepareExternalMutation();
    const operationId = crypto.randomUUID();
    const soldId = unitId ? economy.authoritativeUnitId(unitId) : undefined;
    return completeMarketTrade({
      send: () => api.fulfillBlackMarketOrder(order.id, operationId, expectedAccountVersion, soldId),
      adopt: async () => { await economy.refreshAuthoritative(); deps.saveManager.flushCritical(); },
      wait: (ms) => new Promise<void>((resolve) => window.setTimeout(resolve, ms)),
    });
  };
  deps.hud.getBlackMarketFulfillments = async () => (await api.blackMarketFulfillments()).fulfillments;
  deps.hud.onCollectBlackMarketOrder = async (orderId, awaitingClaim) => {
    // A card that owes this account a zombie mints it here, so that side needs the
    // same writer preparation as any other external mutation. A pure acknowledgment
    // (the payment-earned card) still does not.
    if (awaitingClaim) await deps.economy?.prepareExternalMutation();
    // The BALANCE has to move on screen either way: a sale's payment is PAID OUT by
    // this call (the market held it until now), and a filled request's was credited
    // at settlement — an event this client never observed. Without adopting a fresh
    // balance neither shows up until the next bootstrap or command batch.
    const result = await api.collectBlackMarketOrder(orderId);
    // Exactly one of these is set, by the post's own currency; the panel already knows
    // which coin the card was priced in, so it only needs the amount.
    const paid = result.brainsPaid ?? result.goldPaid ?? 0;
    // A claimed zombie arrives as a roster row this client has never seen, and a payout
    // bumps the account version server-side (it moves real currency). Both need the
    // authoritative refresh rather than the cheap balance adopt: adopting a balance
    // alone would leave this client's expectedAccountVersion one behind, so its very
    // next command batch would 409 into a conflict rebase.
    if (result.claimed || paid) await deps.economy?.refreshAuthoritative();
    // Remain compatible while the manually deployed Worker rolls forward: an older
    // one omits the balance, so pay for a second round-trip only in that case.
    else if (result.balance) deps.economy?.adoptExternalBalance(result.balance);
    else await deps.economy?.refreshAuthoritative();
    return { claimed: result.claimed ?? null, paid };
  };
  deps.hud.getBlackMarketHistory = () => api.blackMarketHistory();
  deps.hud.refreshFriends = async () => {
    const list = await api.getFriends();
    deps.state.friends = list.map(api.toFriend); // server list becomes the cache
  };
  // The friend leaderboard (Social → Leaderboard). A plain passthrough: the panel
  // owns its loading/error states, and the ranking is pure (social/leaderboard.ts).
  deps.hud.getFriendLeaderboard = () => api.getFriendLeaderboard();
  deps.hud.getHollyBoard = () => api.getHollyBoard();
  deps.hud.getEndlessLeaderboard = (mode, board) => api.getEndlessLeaderboard(mode, board);
  deps.hud.onAddFriendCode = async (code) => {
    try {
      await api.addFriend(code);
      await deps.hud.refreshFriends?.();
      return null;
    } catch (e) {
      return errCode(e);
    }
  };
  deps.hud.onGiftBrainOnline = async (friendId) => {
    try {
      const result = await api.sendGift(friendId);
      // Remain compatible while the manually deployed Worker rolls forward.
      if (result.balance) deps.economy?.adoptExternalBalance(result.balance, result.accountVersion, result.serverTime);
      if (result.lastRaidAt != null) deps.state.syncRaidCooldown(serverTimestampToClient(
        result.lastRaidAt,
        result.serverTime ?? Date.now(),
      ));
      return null;
    } catch (e) {
      return errCode(e);
    }
  };
  // ---- friend requests (consent flow) ----
  deps.hud.refreshRequests = async () => {
    const reqs = await api.getFriendRequests();
    requestsCache = reqs.map((r) => ({ fromAccountId: r.fromAccountId, name: r.name }));
  };
  deps.hud.getRequests = () => requestsCache;
  deps.hud.onAcceptRequest = async (fromAccountId) => {
    try {
      await api.acceptFriend(fromAccountId);
      await deps.hud.refreshFriends?.();
      return null;
    } catch (e) {
      return errCode(e);
    }
  };
  deps.hud.onRejectRequest = async (accountId) => {
    try { await api.rejectFriend(accountId); } catch { /* best-effort */ }
  };
  deps.hud.onRemoveFriend = async (id) => {
    // Online: unfriend server-side then refresh. Offline path handled above.
    if (deps.onlineFarm) await api.removeFriendOnline(id);
    else deps.state.removeFriend(id);
  };
  deps.hud.onBlockFriend = async (accountId) => {
    await api.blockFriend(accountId);
  };
  deps.hud.onRotateCode = async () => {
    try { return await api.rotateFriendCode(); } catch { return null; }
  };
  deps.hud.onListSessions = () => api.listSessions();
  deps.hud.onRevokeSession = async (id) => {
    try { await api.revokeSession(id); return true; } catch { return false; }
  };
  // Visit a friend's farm: stash the target and reload into read-only visit mode
  // (see net/visit.ts + the visit branch at load time above).
  deps.hud.onVisitFriend = (friendId, name) => enterVisit({ id: friendId, name });
  deps.hud.refreshInbox = async () => {
    const gifts = await api.getInbox();
    inboxCache = gifts.map((g) => ({ id: g.id, fromName: g.fromName }));
  };
  deps.hud.getInbox = () => inboxCache;
  deps.hud.onClaimGift = async (id, opts) => {
    try {
      // Gift claims are server-fenced independently of the gameplay writer. Do not
      // let a paused queue or a writer lease held by another tab block acceptance.
      const claimed = deps.economy ? await deps.economy.claimGift(id) : await api.claimGift(id);
      // "Open all" suppresses this and refreshes once at the end: one pull per gift
      // would double the request count of a bulk open for no benefit.
      if (opts?.refreshInbox !== false) {
        try { await deps.hud.refreshInbox?.(); }
        catch (refreshError) { console.warn("[gift] inbox refresh failed", errCode(refreshError)); }
      }
      // The server decides (and reports) the contents. A claim that credited nothing
      // (already opened on another device) has no reward to reveal — say so rather
      // than guessing at a payout the player never received.
      if (!claimed.credited) return null;
      return claimed.reward ?? { kind: "brain" as const, amount: 1 };
    } catch (e) {
      const code = errCode(e);
      console.warn("[gift] claim failed", code);
      const reason: Record<string, string> = {
        operation_in_progress: "your farm is still saving; try again in a moment",
        rate_limited: "too many requests; wait a minute and try again",
        offline: "the game server could not be reached",
        unauthorized: "your session expired; sign in again",
        no_session: "you need to sign in again",
        client_upgrade_required: "reload the page to update the game",
      };
      return `Couldn't claim gift: ${reason[code] ?? code}.`;
    }
  };

  // (Sign-in is handled by the pre-game gate; sign-out reloads via onSignOut.)

  // On boot, if signed in, renew the access token (keeps a long-lived tab fresh
  // against the shorter session TTL) and surface any waiting gifts / friend
  // requests with a gentle toast.
  if (deps.onlineFarm) {
    // Bootstrap already supplied session gameplay/social summaries. Full friend
    // and inbox data remains on-demand when those menus open.
    void deps.hud.refreshInbox?.().then(() => {
      const n = deps.hud.getInbox?.().length ?? 0;
      if (n) deps.hud.showToast(trMsg`You have ${n} gift${n === 1 ? "" : "s"} waiting! 🎁`);
      deps.hud.refreshSocialBadges();
    }).catch(() => { /* best-effort toast; offline boot must not surface an error */ });
    void deps.hud.refreshRequests?.().then(() => {
      const n = deps.hud.getRequests?.().length ?? 0;
      if (n) deps.hud.showToast(trMsg`You have ${n} friend request${n === 1 ? "" : "s"}! 👋`);
      deps.hud.refreshSocialBadges();
    }).catch(() => { /* best-effort toast; offline boot must not surface an error */ });
    void deps.hud.getBlackMarketFulfillments?.().then((rows) => {
      const n = rows.length;
      if (!n) return;
      // A zombie waiting to be claimed is the more urgent of the two — it is not on the
      // farm yet — so it names the toast whenever the batch contains one.
      const zombies = rows.filter((row) => row.awaitingClaim).length;
      if (zombies) deps.hud.showToast(zombies === 1
        ? tr("A Black Market zombie is waiting for you! Visit the market to collect. 🧟")
        : trMsg`${zombies} Black Market zombies are waiting for you! Visit the market to collect. 🧟`);
      else {
        // Name the money when the market is holding some: this toast used to promise a
        // "collect" that only dismissed a notice, because the payment had already landed.
        // Sales can be priced in either currency, so both are named when both are owed.
        const owed = (["GOLD", "BRAINS"] as const)
          .map((currency) => ({
            currency,
            amount: rows.reduce((total, row) =>
              total + (row.awaitingPayout && row.currency === currency ? row.price : 0), 0),
          }))
          .filter((entry) => entry.amount > 0)
          .map((entry) => entry.currency === "GOLD"
            ? `${entry.amount.toLocaleString()} gold`
            : `${entry.amount.toLocaleString()} brain${entry.amount === 1 ? "" : "s"}`);
        deps.hud.showToast(owed.length
          ? trMsg`${owed.join(" and ")} from your Black Market sales are waiting! Visit the market to collect. 💰`
          : n === 1
            ? tr("One of your Black Market posts was fulfilled! Visit the market to collect. 💰")
            : trMsg`${n} of your Black Market posts were fulfilled! Visit the market to collect. 💰`);
      }
    }).catch(() => { /* best-effort toast; a market-disabled server must not surface an error */ });
  }

}
