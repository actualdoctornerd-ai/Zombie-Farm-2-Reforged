// The Black Market's History tab: the player's past orders and trades.

import { html as trHtml, msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { MARKET_COIN, UI } from "../hudHelpers";
// Species-aware: an Eyebiscus wears Carrot's bit but is never called a Carrot.
import { mutationLabelFor } from "../../zombie/mutationDisplay";
import { veterancy } from "../../zombie/traits";
import type { BlackMarketHistoryResponse } from "../../net/protocol";
import { onFirstVisible } from "../onFirstVisible";
import type { MenuCard } from "../hudTypes";

/** What this module reads from openBlackMarket()'s own scope, beside its hud. Getters, so values
 *  are read live; the writable ones are variables openBlackMarket() owns and this module assigns. */
export interface BlackMarketHistoryShared {
  readonly bg: HTMLDivElement;
  readonly cardFor: (key: string) => MenuCard | undefined;
  readonly historyView: HTMLDivElement;
}

export function createBlackMarketHistory(hud: Hud, shared: BlackMarketHistoryShared) {

  const renderHistory = async () => {
    shared.historyView.innerHTML = trHtml`<div class="bm-empty">Opening the ledger…</div>`;
    if (!hud.socialOnline?.() || !hud.getBlackMarketHistory) {
      shared.historyView.innerHTML = trHtml`<div class="bm-empty">Sign in to see your trade history.</div>`;
      return;
    }
    let result: BlackMarketHistoryResponse;
    try { result = await hud.getBlackMarketHistory(); }
    catch {
      shared.historyView.innerHTML = trHtml`<div class="bm-empty">The ledger is unavailable right now.</div>`;
      return;
    }
    if (!shared.bg.isConnected) return;
    shared.historyView.replaceChildren();
    const nameOf = (key: string) => shared.cardFor(key)?.name ?? key;

    const statsRow = document.createElement("div");
    statsRow.className = "bm-stats";
    const stat = (text: string) => {
      const chip = document.createElement("div");
      chip.className = "bm-stat";
      chip.textContent = tr(text);
      statsRow.appendChild(chip);
    };
    const { sold, bought, mostTraded } = result.stats;
    // Gold and brains never sum, so each total lists whichever currencies it actually
    // contains — a brains-only trader's chips read exactly as they did before gold.
    const earnings = (totals: { brains: number; gold: number }) => {
      const parts: string[] = [];
      if (totals.gold) parts.push(`${totals.gold.toLocaleString()} 💰`);
      if (totals.brains || !totals.gold) parts.push(`${totals.brains.toLocaleString()} 🧠`);
      return parts.join(" · ");
    };
    stat(`🧟 Sold ${sold.count} · earned ${earnings(sold)}`);
    stat(`🛒 Bought ${bought.count} · spent ${earnings(bought)}`);
    for (const best of [sold.best, sold.bestGold]) {
      if (!best) continue;
      stat(`🏆 Best sale: ${nameOf(best.zombieKey)} for ${best.price.toLocaleString()} ${best.currency === "GOLD" ? "💰" : "🧠"}`);
    }
    if (mostTraded) stat(`⭐ Most traded: ${nameOf(mostTraded.zombieKey)} ×${mostTraded.count}`);
    shared.historyView.appendChild(statsRow);

    if (!result.entries.length) {
      const empty = document.createElement("div");
      empty.className = "bm-empty";
      empty.textContent = tr("No completed trades yet. Post something on the market!");
      shared.historyView.appendChild(empty);
      return;
    }
    const ledger = document.createElement("div");
    ledger.className = "bm-ledger";
    shared.historyView.appendChild(ledger);
    for (const entry of result.entries) {
      const row = document.createElement("div");
      row.className = "bm-ledger-row";
      const portrait = document.createElement("img");
      portrait.src = hud.zombiePortraitOf?.(entry.zombieKey) ?? shared.cardFor(entry.zombieKey)?.portrait ?? "";
      if (entry.mutation && hud.zombieMutationPortraitOf) {
        onFirstVisible(portrait, () => {
          void hud.zombieMutationPortraitOf?.(entry.zombieKey, entry.mutation!, entry.color,
            () => row.isConnected)
            .then((source) => { if (row.isConnected) portrait.src = source; })
            .catch(() => { /* retain the static species portrait */ });
        });
      }
      const body = document.createElement("div");
      body.className = "bm-meta";
      const title = document.createElement("div");
      title.className = "bm-name";
      // Four trade shapes: my sale sold / I bought their sale / my request was
      // filled / I filled their request.
      title.textContent = entry.earned
        ? entry.mine
          ? trMsg`Sold ${nameOf(entry.zombieKey)} to ${entry.counterparty}`
          : trMsg`Filled ${entry.counterparty}'s request — ${nameOf(entry.zombieKey)}`
        : entry.mine
          ? trMsg`${entry.counterparty} filled your request — ${nameOf(entry.zombieKey)}`
          : trMsg`Bought ${nameOf(entry.zombieKey)} from ${entry.counterparty}`;
      const detailBits = [new Date(entry.fulfilledAt).toLocaleDateString()];
      if (entry.mutation) detailBits.push(mutationLabelFor(entry.zombieKey, entry.mutation));
      if (entry.invasions) detailBits.push(tr(veterancy(entry.invasions)));
      const detail = document.createElement("div");
      detail.textContent = tr(detailBits.join(" · "));
      body.append(title, detail);
      const delta = document.createElement("div");
      delta.className = entry.earned ? "bm-ledger-gain" : "bm-ledger-loss";
      delta.append(`${entry.earned ? "+" : "−"}${entry.price.toLocaleString()}`);
      const coin = document.createElement("img");
      coin.src = UI(MARKET_COIN[entry.currency]);
      delta.appendChild(coin);
      row.append(portrait, body, delta);
      ledger.appendChild(row);
    }
  };

  return { renderHistory };
}
