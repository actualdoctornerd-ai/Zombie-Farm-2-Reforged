// The Black Market's fulfilled-orders tab: collecting payouts and zombies waiting to be claimed.

import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { MARKET_COIN, UI, marketPrice } from "../hudHelpers";
// Species-aware: an Eyebiscus wears Carrot's bit but is never called a Carrot.
import { mutationLabelFor } from "../../zombie/mutationDisplay";
import { veterancy } from "../../zombie/traits";
import type { BlackMarketCurrency, BlackMarketFulfillmentView } from "../../net/protocol";
import { onFirstVisible } from "../onFirstVisible";
import type { MenuCard } from "../hudTypes";

/** What this module reads from openBlackMarket()'s own scope, beside its hud. Getters, so values
 *  are read live; the writable ones are variables openBlackMarket() owns and this module assigns. */
export interface BlackMarketFulfillmentsShared {
  readonly bg: HTMLDivElement;
  readonly cardFor: (key: string) => MenuCard | undefined;
  readonly fulfillStrip: HTMLDivElement;
  readonly held: Record<BlackMarketCurrency, number>;
  readonly refreshBalance: () => void;
}

export function createBlackMarketFulfillments(hud: Hud, shared: BlackMarketFulfillmentsShared) {
  const renderFulfillments = async () => {
    if (!hud.socialOnline?.() || !hud.getBlackMarketFulfillments) return;
    let rows: BlackMarketFulfillmentView[];
    try { rows = await hud.getBlackMarketFulfillments(); }
    catch { return; /* best-effort: on any failure the strip just stays hidden */ }
    if (!shared.bg.isConnected) return;
    shared.fulfillStrip.replaceChildren();
    shared.fulfillStrip.hidden = !rows.length;
    for (const currency of ["GOLD", "BRAINS"] as const) {
      shared.held[currency] = rows.reduce((total, row) =>
        total + (row.awaitingPayout && row.currency === currency ? row.price : 0), 0);
    }
    shared.refreshBalance();
    if (!rows.length) return;
    // A player can be owed both currencies at once, so the headline names whichever
    // is actually waiting rather than assuming one.
    const waiting = (["GOLD", "BRAINS"] as const)
      .filter((currency) => shared.held[currency] > 0)
      .map((currency) => marketPrice(shared.held[currency], currency));
    const header = document.createElement("div");
    header.className = "bm-fulfill-title";
    header.textContent = waiting.length
      ? trMsg`Trades settled! The market is holding ${waiting.join(tr(" and "))} for you — collect it.`
      : rows.some((row) => row.awaitingClaim)
        ? tr("Trades settled! Collect to take delivery.")
        : tr("Your posts went through! Collect to dismiss.");
    const rail = document.createElement("div");
    rail.className = "bm-fulfill-rail";
    shared.fulfillStrip.append(header, rail);
    for (const entry of rows) {
      // A card either owes this player a zombie (they bought it, or their request was
      // filled) or reports brains that already landed. The zombie is minted by the
      // Collect below — until then it lives on the order, so nothing can strand it in
      // a Mausoleum the farm does not have.
      const claiming = !!entry.awaitingClaim;
      const paying = !!entry.awaitingPayout;
      const sold = entry.kind === "SELL_ZOMBIE" && !claiming;
      const zombieName = shared.cardFor(entry.zombieKey)?.name ?? entry.zombieKey;
      const card = document.createElement("div");
      card.className = "bm-card bm-fulfilled";
      const portrait = document.createElement("img");
      portrait.src = hud.zombiePortraitOf?.(entry.zombieKey) ?? shared.cardFor(entry.zombieKey)?.portrait ?? "";
      // Both directions describe one concrete unit — the sale's escrowed zombie, or
      // the one the fulfiller handed over for a request — so both get that unit's
      // mutated portrait. Trades too old to have recorded it keep the neutral
      // species portrait and say nothing about mutations.
      if (entry.mutation !== undefined && hud.zombieMutationPortraitOf) {
        onFirstVisible(portrait, () => {
          void hud.zombieMutationPortraitOf?.(entry.zombieKey, entry.mutation!, entry.color,
            () => card.isConnected)
            .then((source) => { if (card.isConnected) portrait.src = source; })
            .catch(() => { /* retain the static species portrait */ });
        });
      }
      const body = document.createElement("div");
      const name = document.createElement("div");
      name.className = "bm-name";
      name.textContent = sold ? trMsg`${zombieName} — Sold!`
        : entry.kind === "SELL_ZOMBIE" ? trMsg`${zombieName} — Purchased!`
        : trMsg`${zombieName} — Request filled!`;
      const traits = document.createElement("div");
      traits.className = "bm-fulfill-traits";
      if (entry.mutation !== undefined) {
        const bits = [mutationLabelFor(entry.zombieKey, entry.mutation) || tr("No mutations")];
        if (entry.invasions) bits.push(tr(veterancy(entry.invasions)));
        traits.textContent = tr(bits.join(" · "));
      } else {
        traits.hidden = true;
      }
      const meta = document.createElement("div");
      meta.className = "bm-meta";
      const when = new Date(entry.fulfilledAt).toLocaleDateString();
      const room = hud.canTakeZombieDelivery?.() ?? true;
      meta.textContent = sold
        ? trMsg`Bought by ${entry.fulfilledBy} · ${when}\n${paying
          ? trMsg`The market is holding ${marketPrice(entry.price, entry.currency)} — collect to bank it.`
          : trMsg`${entry.currency === "GOLD" ? tr("The gold is") : tr("The brains are")} already in your balance.`}`
        : claiming
          ? trMsg`From ${entry.fulfilledBy} · ${when}\n${room
            ? tr("Waiting for you — collect to bring it home.")
            : tr("Your farm and Mausoleum are full. Free a slot, then collect.")}`
          : trMsg`Delivered by ${entry.fulfilledBy} · ${when}\nThe zombie is already on your farm.`;
      const cost = document.createElement("div");
      cost.className = "bm-price";
      cost.append(entry.price.toLocaleString());
      const coin = document.createElement("img");
      coin.src = UI(MARKET_COIN[entry.currency]);
      cost.appendChild(coin);
      body.append(name, traits, meta, cost);
      const action = document.createElement("button");
      action.textContent = tr("Collect");
      action.onclick = async () => {
        action.disabled = true;
        try {
          const result = await hud.onCollectBlackMarketOrder?.(entry.id, claiming);
          const claimed = result?.claimed ?? null;
          card.remove();
          if (!rail.childElementCount) shared.fulfillStrip.hidden = true;
          shared.held[entry.currency] = Math.max(0, shared.held[entry.currency] - (result?.paid ?? 0));
          shared.refreshBalance();
          const coinEmoji = entry.currency === "GOLD" ? "💰" : "🧠";
          hud.showToast(sold
            ? result?.paid
              ? trMsg`Cha-ching! ${marketPrice(result.paid, entry.currency)} collected — ${zombieName} sold to ${entry.fulfilledBy}. ${coinEmoji}`
              : trMsg`Cha-ching! ${zombieName} sold to ${entry.fulfilledBy} for ${marketPrice(entry.price, entry.currency)}. ${coinEmoji}`
            : claimed?.stored
              ? trMsg`${zombieName} is resting in your Mausoleum — deploy it when there's room. 🧟`
              : trMsg`${zombieName} has joined your horde! 🧟`);
        } catch (error) {
          // The delivery is never lost: refused for room, it keeps waiting on the
          // card, so say what to do instead of the generic retry line.
          const code = error instanceof Error ? error.message : "";
          hud.showToast(code.startsWith("no_room")
            ? tr("No room! Free a farm slot (or a Mausoleum slot) and collect again.")
            : tr("Could not collect that just now. Try again in a moment."));
          action.disabled = false;
        }
      };
      card.append(portrait, body, action);
      rail.appendChild(card);
    }
  };

  return { renderFulfillments };
}
