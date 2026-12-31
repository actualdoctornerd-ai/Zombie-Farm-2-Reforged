// The Black Market's order board: browsing and filtering open orders and fulfilling one.

import { html as trHtml, msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { FAVORITE_LOCK_TEXT } from "../favoriteStar";
import { MARKET_COIN, UI, marketPrice } from "../hudHelpers";
import { RosterEntry } from "../../zombie/types";
// Species-aware: an Eyebiscus wears Carrot's bit but is never called a Carrot.
import { mutationLabelFor } from "../../zombie/mutationDisplay";
import { veterancy } from "../../zombie/traits";
import type { BlackMarketCurrency, BlackMarketOrderView } from "../../net/protocol";
import { BLACK_MARKET_MIN_LEVEL, blackMarketMutationRequirementLabel, type BlackMarketPurchaseLock } from "../../blackMarketRules";
import { onFirstVisible } from "../onFirstVisible";
import type { MenuCard } from "../hudTypes";
import { fmtWait } from "../../formatTime";
import type { BlackMarketOrderKind } from "../../net/protocol";

/** What this module reads from openBlackMarket()'s own scope, beside its hud. Getters, so values
 *  are read live; the writable ones are variables openBlackMarket() owns and this module assigns. */
export interface BlackMarketOrdersShared {
  readonly bg: HTMLDivElement;
  readonly blackMarketCardFor: (hud: Hud, zombieKey: string) => MenuCard | undefined;
  readonly cardFor: (key: string) => MenuCard | undefined;
  readonly categoryFilter: HTMLSelectElement;
  readonly chooseBlackMarketZombie: (hud: Hud, order: BlackMarketOrderView) => Promise<RosterEntry | null>;
  readonly classFilter: HTMLSelectElement;
  readonly currencyFilter: HTMLSelectElement;
  readonly kind: BlackMarketOrderKind;
  readonly list: HTMLDivElement;
  readonly mine: HTMLInputElement;
  readonly openBlackMarketZombie: (hud: Hud, order: BlackMarketOrderView, lockLabel?: string, trade?: () => Promise<void>) => void;
  readonly purchaseLockFor: (key: string) => BlackMarketPurchaseLock | null;
  readonly refreshBalance: () => void;
  readonly renderFulfillments: () => Promise<void>;
  renderGeneration: number;
  readonly sort: HTMLSelectElement;
}

export function createBlackMarketOrders(hud: Hud, shared: BlackMarketOrdersShared) {

  const renderOrders = async () => {
    const generation = ++shared.renderGeneration;
    shared.list.innerHTML = trHtml`<div class="bm-empty">Refreshing market…</div>`;
    if (!hud.socialOnline?.() || !hud.getBlackMarketOrders) {
      shared.list.innerHTML = trHtml`<div class="bm-empty">Sign in to use the Black Market.</div>`;
      return;
    }
    try {
      const result = await hud.getBlackMarketOrders({
        kind: shared.kind, zombieClass: shared.categoryFilter.value || undefined,
        zombieGroup: shared.classFilter.value || undefined,
        currency: (shared.currencyFilter.value || undefined) as BlackMarketCurrency | undefined,
        sort: shared.sort.value as "newest" | "price_asc" | "price_desc", mine: shared.mine.checked,
      });
      if (generation !== shared.renderGeneration || !shared.bg.isConnected) return;
      // Both countdowns are differences between two SERVER timestamps, so they are
      // measured against the server's clock. Reading the device's would let a
      // skewed phone report a fresh post as expired (or the reverse).
      const serverNow = result.summary?.serverTime ?? Date.now();
      shared.list.replaceChildren();
      if (!result.orders.length) {
        const empty = document.createElement("div"); empty.className = "bm-empty";
        empty.textContent = tr("No matching posts yet."); shared.list.appendChild(empty); return;
      }
      for (const order of result.orders) {
        const marketCard = document.createElement("div");
        marketCard.className = `bm-card${order.mine ? " mine" : ""}`;
        const portrait = document.createElement("img");
        portrait.src = hud.zombiePortraitOf?.(order.zombieKey) ?? shared.cardFor(order.zombieKey)?.portrait ?? "";
        // A sale represents one concrete owned zombie, so its portrait should use
        // that unit's complete mutation mask. Keep the catalog image as an
        // immediate/failure fallback; wanted orders can describe alternatives and
        // therefore deliberately retain the neutral species portrait.
        if (order.kind === "SELL_ZOMBIE" && hud.zombieMutationPortraitOf) {
          onFirstVisible(portrait, () => {
            void hud.zombieMutationPortraitOf?.(order.zombieKey, order.mutation ?? 0, order.color,
              // A refreshed board or a closed panel both retire this card, and both
              // happen constantly here (every filter, sort and trade rebuilds the list).
              () => generation === shared.renderGeneration && marketCard.isConnected)
              .then((source) => {
                if (generation === shared.renderGeneration && marketCard.isConnected) portrait.src = source;
              })
              .catch(() => { /* retain the static species portrait */ });
          });
        }
        const body = document.createElement("div");
        const name = document.createElement("div"); name.className = "bm-name";
        name.textContent = tr(shared.cardFor(order.zombieKey)?.name ?? order.zombieKey);
        const meta = document.createElement("div"); meta.className = "bm-meta";
        const mutationText = order.kind === "BUY_ZOMBIE"
          ? order.mutationRequired
            ? trMsg`Requested mutations: ${blackMarketMutationRequirementLabel(order.mutationRequired, tr)}`
            : trMsg`Requested mutation: ${order.mutationAny ? tr("Mutated or not") : order.mutated ? tr("Any mutation")
              : shared.cardFor(order.zombieKey)?.zombie?.mutation ? tr("No extra mutations") : tr("None")}`
          : trMsg`Mutated: ${order.mutated
            ? `${tr("Yes")}${order.mutation ? ` — ${mutationLabelFor(order.zombieKey, order.mutation)}` : ""}`
            : tr("No")}${order.invasions ? ` · ${tr(veterancy(order.invasions))}` : ""}`;
        // Every post now has a shelf life, so every card says how much of it is
        // left — a listing quietly vanishing three days on would otherwise look
        // like it had been taken down. An older Worker sends no `expiresAt`, and
        // then the line is simply omitted.
        //
        // An EXPIRED post can only reach this board one way: it is the caller's own
        // sale, and the sweep could not hand the zombie back because their farm and
        // Mausoleum are both full (see blackMarket.list). Say exactly that, because
        // the fix is theirs to make and Cancel Post is the button that finishes it.
        const expiresIn = order.expiresAt === undefined
          ? ""
          : order.expiresAt <= serverNow
            ? tr(" · EXPIRED — free a farm or Mausoleum slot to take this zombie back")
            : trMsg` · expires in ${fmtWait(order.expiresAt - serverNow)}`;
        marketCard.classList.toggle(
          "bm-expired", order.expiresAt !== undefined && order.expiresAt <= serverNow
        );
        meta.textContent =
          trMsg`${mutationText}\n${order.mine ? tr("Your post") : order.creatorName}${expiresIn}`;
        const cost = document.createElement("div"); cost.className = "bm-price";
        cost.append(order.price.toLocaleString());
        const coin = document.createElement("img"); coin.src = UI(MARKET_COIN[order.currency]); cost.appendChild(coin);
        body.append(name, meta, cost); marketCard.append(portrait, body);
        // Filled in for other players' listings: inspecting one offers the trade.
        let inspectLock: string | undefined;
        let inspectTrade: (() => Promise<void>) | undefined;
        if (order.mine) {
          // Bump: re-dates the post so it leads "newest" again and its three days
          // start over. Offered only once the cooldown has passed — a disabled
          // button that names the wait is clearer than hiding it and leaving the
          // player to guess whether the feature exists. An already-expired post is
          // NOT bumpable (the server refuses it): it is waiting to be cancelled,
          // not to be put back on the front page.
          const expired = order.expiresAt !== undefined && order.expiresAt <= serverNow;
          if (hud.onRepostBlackMarketOrder && order.repostableAt !== undefined && !expired) {
            const wait = order.repostableAt - serverNow;
            const bump = document.createElement("button");
            bump.className = "bm-repost";
            bump.textContent = wait > 0 ? trMsg`Bump in ${fmtWait(wait)}` : tr("Bump to Top");
            bump.disabled = wait > 0;
            bump.title = tr("Move this post back to the top of Newest and restart its three days.");
            bump.onclick = async (event) => {
              event.stopPropagation();
              bump.disabled = true;
              try {
                await hud.onRepostBlackMarketOrder?.(order.id);
                hud.showToast(tr("Post bumped to the top — it has three more days."));
                await renderOrders();
              } catch (error) {
                const code = error instanceof Error ? error.message : "";
                hud.showToast(code.startsWith("repost_cooldown")
                  ? tr("That post was bumped too recently — try again later.")
                  : tr("Could not bump that post. Refresh and try again."));
                await renderOrders();
              }
            };
            marketCard.appendChild(bump);
          }
          const action = document.createElement("button");
          action.className = "cancel"; action.textContent = tr("Cancel Post");
          action.onclick = async (event) => {
            event.stopPropagation();
            if (!await hud.confirmInGame(tr("Cancel this post?"), tr("The escrowed zombie or payment will be returned."), tr("Cancel Post"))) return;
            action.disabled = true;
            try {
              await hud.onCancelBlackMarketOrder?.(order.id);
              shared.refreshBalance();
              hud.showToast(tr("Post cancelled — your escrow was returned."));
              await renderOrders();
            }
            catch (error) {
              // A cancel hands the escrowed zombie straight back — there is no waiting
              // card to hold it — so it is refused outright when there is nowhere to
              // put it. The post survives, so say what to free rather than "try again".
              const code = error instanceof Error ? error.message : "";
              hud.showToast(code.startsWith("no_room")
                ? tr("Your farm and Mausoleum are full — free a slot before taking this zombie back.")
                : tr("Could not cancel that post. Refresh and try again."));
              action.disabled = false;
            }
          };
          marketCard.appendChild(action);
        } else {
          const purchaseLock = order.kind === "SELL_ZOMBIE" ? shared.purchaseLockFor(order.zombieKey) : null;
          if (purchaseLock) {
            marketCard.classList.add("locked");
            const lockNote = document.createElement("div");
            lockNote.className = "bm-lock";
            lockNote.textContent = tr(purchaseLock.label);
            body.appendChild(lockNote);
          }
          const completeTrade = async (rowAction?: HTMLButtonElement) => {
            if (purchaseLock) { hud.showToast(tr(purchaseLock.label)); return; }
            let unitId: string | undefined;
            const asking = marketPrice(order.price, order.currency);
            let detail = trMsg`Spend ${asking} for this zombie?`;
            // Buying with nowhere to put it is allowed — the zombie waits on the
            // Collect card rather than being forced somewhere — but say so up front
            // instead of letting it look like the purchase went nowhere.
            if (order.kind === "SELL_ZOMBIE" && hud.canTakeZombieDelivery?.() === false) {
              detail += tr("\n\nYour farm and Mausoleum are full, so it will wait to be collected until you free a slot.");
            }
            if (order.kind === "BUY_ZOMBIE") {
              const match = await shared.chooseBlackMarketZombie(hud, order);
              if (!match) { hud.showToast(tr("You do not own a matching available zombie.")); return; }
              unitId = match.id; detail = trMsg`Trade ${match.name} for ${asking}?`;
            }
            if (!await hud.confirmInGame(tr("Complete this trade?"), tr(detail), tr("Trade"))) return;
            if (rowAction) rowAction.disabled = true;
            try {
              await hud.onFulfillBlackMarketOrder?.(order, unitId);
              shared.refreshBalance();
              const zombieName = shared.cardFor(order.zombieKey)?.name ?? order.zombieKey;
              hud.showToast(order.kind === "SELL_ZOMBIE"
                ? trMsg`Bought ${zombieName} for ${asking} — collect it above! 🧟`
                : trMsg`Sold your ${zombieName} for ${asking}! ${order.currency === "GOLD" ? "💰" : "🧠"}`);
              await renderOrders();
              // The purchase now waits as a collectable delivery, so surface its card
              // straight away rather than at the next time the panel opens.
              await shared.renderFulfillments();
            }
            catch (error) {
              const code = error instanceof Error ? error.message : "";
              if (code.startsWith("insufficient_brains") || code.startsWith("insufficient_gold"))
                hud.showToast(trMsg`You need ${asking} to buy this zombie.`);
              else if (code.startsWith("black_market_locked"))
                hud.showToast(trMsg`The Black Market opens at level ${BLACK_MARKET_MIN_LEVEL}.`);
              else if (code.startsWith("black_market_level_locked"))
                hud.showToast(tr("Reach the required level before purchasing this zombie."));
              else if (code.startsWith("counterparty_busy"))
                hud.showToast(tr("The seller is syncing. Try the trade again in a moment."));
              else if (code.startsWith("zombie_favorited")) hud.showToast(FAVORITE_LOCK_TEXT);
              // No answer came back even after retrying, so nobody knows yet whether it went
              // through. Never call that a failure: a player who already paid would try again.
              else if (code.startsWith("market_unconfirmed"))
                hud.showToast(tr("The connection dropped, so this trade may have gone through. Check your balance and the Collect cards before trying again."));
              else hud.showToast(tr("That trade is no longer available. Market refreshed."));
              shared.refreshBalance();
              await renderOrders();
              await shared.renderFulfillments();
            }
          };
          // Sale listings carry no row-level Buy button: tapping the listing opens
          // the zombie card, and the purchase happens from there. Wanted posts keep
          // their row action.
          if (order.kind === "BUY_ZOMBIE") {
            const action = document.createElement("button");
            action.textContent = tr("Sell Matching Zombie");
            action.onclick = (event) => { event.stopPropagation(); void completeTrade(action); };
            marketCard.appendChild(action);
          }
          inspectLock = purchaseLock?.label;
          inspectTrade = completeTrade;
        }
        // Only a listing whose species is in the trading catalog can be inspected;
        // the rest must not advertise a tap that would do nothing.
        if (shared.blackMarketCardFor(hud, order.zombieKey)) {
          const inspect = () => shared.openBlackMarketZombie(hud, order, inspectLock, inspectTrade);
          marketCard.classList.add("inspect");
          marketCard.tabIndex = 0;
          marketCard.onclick = inspect;
          marketCard.onkeydown = (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            inspect();
          };
        }
        shared.list.appendChild(marketCard);
      }
    } catch {
      if (generation === shared.renderGeneration) shared.list.innerHTML = trHtml`<div class="bm-empty">Black Market is unavailable right now.</div>`;
    }
  };

  return { renderOrders };
}
