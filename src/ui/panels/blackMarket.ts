// Black Market panel: listings, orders, collection and History, plus the zombie picker
// used to fulfil an order. Takes the Hud instance as its first argument.

import type { Hud } from "../../hud";
import { MARKET_COIN, MARKET_MAX_PRICE, UI, marketPrice } from "../hudHelpers";
import { RosterEntry } from "../../zombie/types";
import { bitAllowed, MUTATION_LIST, mutationBonus } from "../../zombie/mutations";
// Species-aware: an Eyebiscus wears Carrot's bit but is never called a Carrot.
import { mutationLabelFor } from "../../zombie/mutationDisplay";
import { maskHas } from "../../zombie/mutationMask";
import { withFarmerBonuses } from "../../zombie/statDisplay";
import { veterancy } from "../../zombie/traits";
import type { BlackMarketCurrency, BlackMarketFulfillmentView, BlackMarketHistoryResponse, BlackMarketOrderKind, BlackMarketOrderView } from "../../net/protocol";
import { BLACK_MARKET_CLASS_FILTERS, BLACK_MARKET_GROUP_FILTERS, BLACK_MARKET_MIN_LEVEL, blackMarketComposeDefaults, blackMarketMutationRequirementLabel, blackMarketPurchaseLock, matchesBlackMarketMutation, REQUESTABLE_MUTATION_MASK } from "../../blackMarketRules";
import { openModal } from "../Modal";
import { onFirstVisible } from "../onFirstVisible";
import { buildZombieCard, rosterInfo } from "./zombies";
import type { MenuCard, ZombieInfo } from "../hudTypes";
import { fmtWait } from "../../formatTime";

export function openBlackMarket(hud: Hud, initialKind: BlackMarketOrderKind = "BUY_ZOMBIE", selectedUnitId?: string) {
  hud.closeMarket();
  const bg = document.createElement("div");
  bg.className = "mkt-bg bm-bg";
  const panel = document.createElement("div");
  panel.className = "mkt bm";
  const title = document.createElement("div");
  title.className = "mkt-title";
  title.textContent = "Black Market";
  const close = document.createElement("button");
  close.className = "mkt-close";
  close.innerHTML = `<img src="${UI("button_close.png")}">`;
  close.onclick = () => bg.remove();
  const balance = document.createElement("div");
  balance.className = "mkt-cur";
  // What the market is holding: settled sales this player has not collected yet, per
  // currency. Shown beside the matching balance so the money is visibly SOMEWHERE
  // while it waits.
  const held: Record<BlackMarketCurrency, number> = { BRAINS: 0, GOLD: 0 };
  const refreshBalance = () => {
    balance.replaceChildren();
    // Both wallets are always shown: a post can be priced in either, so "can I afford
    // this?" is a question about whichever one the listing in front of them uses.
    for (const currency of ["GOLD", "BRAINS"] as const) {
      const span = document.createElement("span");
      const coin = document.createElement("img");
      coin.src = UI(MARKET_COIN[currency]);
      span.append(coin, (currency === "GOLD" ? hud.state.gold : hud.state.brains).toLocaleString());
      balance.appendChild(span);
      if (held[currency] <= 0) continue;
      const waiting = document.createElement("span");
      waiting.className = "bm-held";
      waiting.textContent = `+${held[currency].toLocaleString()} held`;
      waiting.title = `${currency === "GOLD" ? "Gold" : "Brains"} your settled sales are holding. Collect them above.`;
      balance.appendChild(waiting);
    }
  };
  refreshBalance();

  const tabs = document.createElement("div");
  tabs.className = "mkt-tabs";
  const requestTab = document.createElement("button");
  const salesTab = document.createElement("button");
  const historyTab = document.createElement("button");
  requestTab.className = salesTab.className = historyTab.className = "mkt-tab";
  requestTab.textContent = "Requests";
  salesTab.textContent = "Zombie Sales";
  historyTab.textContent = "History";
  // Compact screens cannot show the browse list AND the compose form at once —
  // side by side they leave the list about three cards tall. There the form
  // becomes a third tab; on a roomy screen this button is hidden by CSS and the
  // form stays permanently docked beside the list.
  const composeTab = document.createElement("button");
  composeTab.className = "mkt-tab bm-tab-compose";
  composeTab.textContent = "Create Post";
  tabs.append(requestTab, salesTab, historyTab, composeTab);

  const toolbar = document.createElement("div");
  toolbar.className = "bm-toolbar";
  const catalog = [...new Map(hud.blackMarketZombieCards.map((card) => [card.cfg.key, card])).values()]
    .sort((a, b) => a.name.localeCompare(b.name));
  // Browsing cuts the catalog along its two axes rather than by single type: the
  // colour class (shown as "category") and the body family (shown as "class").
  const categoryFilter = document.createElement("select");
  categoryFilter.setAttribute("aria-label", "Zombie category filter");
  categoryFilter.append(new Option("All categories", ""));
  for (const option of BLACK_MARKET_CLASS_FILTERS) {
    categoryFilter.append(new Option(option.label, option.value));
  }
  const classFilter = document.createElement("select");
  classFilter.setAttribute("aria-label", "Zombie class filter");
  classFilter.append(new Option("All classes", ""));
  for (const option of BLACK_MARKET_GROUP_FILTERS) {
    classFilter.append(new Option(option.label, option.value));
  }
  // Prices in gold and prices in brains are not comparable, so "Lowest price" over a
  // mixed board would be meaningless — this narrows it to one currency.
  const currencyFilter = document.createElement("select");
  currencyFilter.setAttribute("aria-label", "Currency filter");
  currencyFilter.append(new Option("Gold & brains", ""), new Option("Gold only", "GOLD"),
    new Option("Brains only", "BRAINS"));
  const sort = document.createElement("select");
  sort.setAttribute("aria-label", "Sort orders");
  sort.append(new Option("Newest", "newest"), new Option("Lowest price", "price_asc"),
    new Option("Highest price", "price_desc"));
  const mineLabel = document.createElement("label");
  const mine = document.createElement("input");
  mine.type = "checkbox";
  mineLabel.append(mine, " My Posts");
  const refresh = document.createElement("button");
  refresh.className = "prof-btn play";
  refresh.textContent = "Refresh";
  toolbar.append(categoryFilter, classFilter, currencyFilter, sort, mineLabel, refresh);

  // Fulfilled posts awaiting collection. The trade already settled server-side
  // (brains/zombie landed when the counterparty accepted); this strip is where
  // the post's creator finally hears about it and dismisses the notice.
  const fulfillStrip = document.createElement("div");
  fulfillStrip.className = "bm-fulfillments";
  fulfillStrip.hidden = true;

  // The trade ledger. Replaces the browse content while the History tab is
  // selected; the toolbar's filters only apply to open orders, so it hides too.
  const historyView = document.createElement("div");
  historyView.className = "bm-history";
  historyView.hidden = true;

  const content = document.createElement("div");
  content.className = "bm-content";
  const list = document.createElement("div");
  list.className = "bm-list";
  const compose = document.createElement("div");
  compose.className = "bm-compose";
  const composeTitle = document.createElement("h3");
  composeTitle.textContent = "Create Post";
  const composeKind = document.createElement("select");
  composeKind.append(new Option("Request a Zombie", "BUY_ZOMBIE"), new Option("Sell a Zombie", "SELL_ZOMBIE"));
  const composeDefaults = blackMarketComposeDefaults(
    initialKind,
    selectedUnitId,
    (hud.getRoster?.() ?? []).map((zombie) => zombie.id),
  );
  composeKind.value = composeDefaults.kind;
  const assetLabel = document.createElement("label");
  const assetCaption = document.createElement("span");
  const asset = document.createElement("select");
  assetLabel.append(assetCaption, asset);
  const mutationLabelEl = document.createElement("label");
  mutationLabelEl.append("Mutation requirement");
  const mutationMode = document.createElement("select");
  mutationMode.append(
    new Option("No mutation", "false"),
    new Option("Any mutation", "true"),
    new Option("Specific mutations…", "specific")
  );
  const mutationChoices = document.createElement("div");
  mutationChoices.className = "bm-mutation-choices";
  mutationChoices.hidden = true;
  const mutationChecks = MUTATION_LIST.map((mutation) => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    // The bit rides on the checkbox because that is what the order stores; the form
    // itself is built from the catalog, so a new mutation appears here for free.
    input.value = String(mutation.bit);
    label.append(input, mutation.name);
    mutationChoices.appendChild(label);
    return input;
  });
  mutationLabelEl.append(mutationMode, mutationChoices);
  const priceLabel = document.createElement("label");
  const priceCaption = document.createElement("span");
  priceLabel.appendChild(priceCaption);
  const priceRow = document.createElement("div");
  priceRow.className = "bm-price-row";
  const price = document.createElement("input");
  price.type = "number"; price.min = "1"; price.max = String(MARKET_MAX_PRICE); price.step = "1";
  // Gold first, and the default: it is the currency players actually hold in quantity,
  // and the one this ceiling is scaled for. Brains posts stay available for anyone
  // who wants to trade in the scarce currency instead.
  const currencyPicker = document.createElement("select");
  currencyPicker.setAttribute("aria-label", "Price currency");
  currencyPicker.append(new Option("Gold", "GOLD"), new Option("Brains", "BRAINS"));
  priceRow.append(price, currencyPicker);
  priceLabel.appendChild(priceRow);
  const composeCurrency = (): BlackMarketCurrency =>
    currencyPicker.value === "BRAINS" ? "BRAINS" : "GOLD";
  const escrowNote = document.createElement("div");
  escrowNote.className = "bm-meta";
  const submit = document.createElement("button");
  submit.textContent = "Post Request";
  compose.append(composeTitle, composeKind, assetLabel, mutationLabelEl, priceLabel, escrowNote, submit);
  content.append(list, compose);

  let kind = initialKind;
  let composing = false;
  let viewingHistory = false;
  let renderGeneration = 0;
  const cardFor = (key: string) => catalog.find((entry) => entry.cfg.key === key);
  const purchaseLockFor = (key: string) => {
    const card = cardFor(key);
    if (!card) return null;
    return blackMarketPurchaseLock(
      { key: card.cfg.key, category: card.category, unlockGrave: card.cfg.unlockGrave },
      hud.state.level
    );
  };
  const selectedMutationMask = () => mutationChecks.reduce(
    (mask, input) => input.checked ? mask | Number(input.value) : mask,
    0
  );
  // A request nobody could ever fill is worth blocking before the player escrows
  // brains on it: a headless zombie has no head to wear a head or hair mutation on,
  // and a mutation added after the orders table was built can't be stored at all.
  const syncMutationChoices = (selling: boolean) => {
    const headless = cardFor(asset.value)?.zombie?.group === "Headless";
    for (const input of mutationChecks) {
      const bit = Number(input.value);
      const wearable = selling || bitAllowed(bit, headless);
      const storable = maskHas(REQUESTABLE_MUTATION_MASK, bit);
      const blocked = !wearable || !storable;
      if (blocked) input.checked = false;
      input.disabled = blocked;
      const label = input.parentElement as HTMLLabelElement | null;
      label?.classList.toggle("bm-choice-off", blocked);
      if (!label) continue;
      label.title = wearable
        ? (storable ? "" : "This mutation can't be requested on the Black Market yet.")
        : "A headless zombie can't wear this mutation.";
    }
  };
  const refreshComposeStatus = () => {
    const selling = composeKind.value === "SELL_ZOMBIE";
    const purchaseLock = selling ? null : purchaseLockFor(asset.value);
    syncMutationChoices(selling); // before the mask is read below
    // A Market mutant is minted wearing its own mutation, so "none" can only mean
    // "nothing on top of it" (matchesBlackMarketMutation) and the label says so.
    mutationMode.options[0].text = cardFor(asset.value)?.zombie?.mutation
      ? "No extra mutations" : "No mutation";
    const missingMutation = !selling && mutationMode.value === "specific" &&
      selectedMutationMask() === 0;
    mutationChoices.hidden = selling || mutationMode.value !== "specific";
    priceCaption.textContent = composeCurrency() === "GOLD" ? "Price in gold" : "Price in brains";
    escrowNote.textContent = selling
      ? "This zombie leaves your roster while the post is open."
      : purchaseLock?.label ??
        (missingMutation
          ? "Select at least one specific mutation."
          : mutationMode.value === "specific"
            ? "Same-slot choices are alternatives; choices in different slots are all required."
            : `The full ${composeCurrency() === "GOLD" ? "gold" : "brain"} offer is removed while the request is open.`);
    escrowNote.classList.toggle("bm-lock", !!purchaseLock || missingMutation);
    submit.disabled = !asset.value || !!purchaseLock || missingMutation || !hud.socialOnline?.();
  };
  const updateCompose = () => {
    const selling = composeKind.value === "SELL_ZOMBIE";
    asset.replaceChildren();
    assetCaption.textContent = selling ? "Owned zombie" : "Zombie type";
    if (selling) {
      for (const zombie of hud.getRoster?.() ?? []) {
        const option = new Option(`${zombie.name} — ${zombie.typeName}${zombie.mutation ? " (Mutated)" : ""}`, zombie.id);
        asset.appendChild(option);
      }
    } else {
      for (const card of catalog) {
        const lock = purchaseLockFor(card.cfg.key);
        const option = new Option(lock ? `${card.name} — ${lock.label}` : card.name, card.cfg.key);
        asset.append(option);
      }
    }
    if (selling && composeDefaults.assetId &&
        [...asset.options].some((option) => option.value === composeDefaults.assetId)) {
      asset.value = composeDefaults.assetId;
    }
    mutationLabelEl.style.display = selling ? "none" : "flex";
    submit.textContent = selling ? "Post Zombie Sale" : "Post Request";
    refreshComposeStatus();
  };

  const setTabs = () => {
    requestTab.classList.toggle("sel", !composing && !viewingHistory && kind === "BUY_ZOMBIE");
    salesTab.classList.toggle("sel", !composing && !viewingHistory && kind === "SELL_ZOMBIE");
    historyTab.classList.toggle("sel", !composing && viewingHistory);
    composeTab.classList.toggle("sel", composing);
    // Only the compact layout acts on this; the wide one shows both halves.
    panel.classList.toggle("bm-composing", composing);
    toolbar.hidden = viewingHistory && !composing;
    content.hidden = viewingHistory && !composing;
    historyView.hidden = !(viewingHistory && !composing);
  };
  const renderFulfillments = async () => {
    if (!hud.socialOnline?.() || !hud.getBlackMarketFulfillments) return;
    let rows: BlackMarketFulfillmentView[];
    try { rows = await hud.getBlackMarketFulfillments(); }
    catch { return; /* best-effort: on any failure the strip just stays hidden */ }
    if (!bg.isConnected) return;
    fulfillStrip.replaceChildren();
    fulfillStrip.hidden = !rows.length;
    for (const currency of ["GOLD", "BRAINS"] as const) {
      held[currency] = rows.reduce((total, row) =>
        total + (row.awaitingPayout && row.currency === currency ? row.price : 0), 0);
    }
    refreshBalance();
    if (!rows.length) return;
    // A player can be owed both currencies at once, so the headline names whichever
    // is actually waiting rather than assuming one.
    const waiting = (["GOLD", "BRAINS"] as const)
      .filter((currency) => held[currency] > 0)
      .map((currency) => marketPrice(held[currency], currency));
    const header = document.createElement("div");
    header.className = "bm-fulfill-title";
    header.textContent = waiting.length
      ? `Trades settled! The market is holding ${waiting.join(" and ")} for you — collect it.`
      : rows.some((row) => row.awaitingClaim)
        ? "Trades settled! Collect to take delivery."
        : "Your posts went through! Collect to dismiss.";
    const rail = document.createElement("div");
    rail.className = "bm-fulfill-rail";
    fulfillStrip.append(header, rail);
    for (const entry of rows) {
      // A card either owes this player a zombie (they bought it, or their request was
      // filled) or reports brains that already landed. The zombie is minted by the
      // Collect below — until then it lives on the order, so nothing can strand it in
      // a Mausoleum the farm does not have.
      const claiming = !!entry.awaitingClaim;
      const paying = !!entry.awaitingPayout;
      const sold = entry.kind === "SELL_ZOMBIE" && !claiming;
      const zombieName = cardFor(entry.zombieKey)?.name ?? entry.zombieKey;
      const card = document.createElement("div");
      card.className = "bm-card bm-fulfilled";
      const portrait = document.createElement("img");
      portrait.src = hud.zombiePortraitOf?.(entry.zombieKey) ?? cardFor(entry.zombieKey)?.portrait ?? "";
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
      name.textContent = sold ? `${zombieName} — Sold!`
        : entry.kind === "SELL_ZOMBIE" ? `${zombieName} — Purchased!`
        : `${zombieName} — Request filled!`;
      const traits = document.createElement("div");
      traits.className = "bm-fulfill-traits";
      if (entry.mutation !== undefined) {
        const bits = [mutationLabelFor(entry.zombieKey, entry.mutation) || "No mutations"];
        if (entry.invasions) bits.push(veterancy(entry.invasions));
        traits.textContent = bits.join(" · ");
      } else {
        traits.hidden = true;
      }
      const meta = document.createElement("div");
      meta.className = "bm-meta";
      const when = new Date(entry.fulfilledAt).toLocaleDateString();
      const room = hud.canTakeZombieDelivery?.() ?? true;
      meta.textContent = sold
        ? `Bought by ${entry.fulfilledBy} · ${when}\n${paying
          ? `The market is holding ${marketPrice(entry.price, entry.currency)} — collect to bank it.`
          : `${entry.currency === "GOLD" ? "The gold is" : "The brains are"} already in your balance.`}`
        : claiming
          ? `From ${entry.fulfilledBy} · ${when}\n${room
            ? "Waiting for you — collect to bring it home."
            : "Your farm and Mausoleum are full. Free a slot, then collect."}`
          : `Delivered by ${entry.fulfilledBy} · ${when}\nThe zombie is already on your farm.`;
      const cost = document.createElement("div");
      cost.className = "bm-price";
      cost.append(entry.price.toLocaleString());
      const coin = document.createElement("img");
      coin.src = UI(MARKET_COIN[entry.currency]);
      cost.appendChild(coin);
      body.append(name, traits, meta, cost);
      const action = document.createElement("button");
      action.textContent = "Collect";
      action.onclick = async () => {
        action.disabled = true;
        try {
          const result = await hud.onCollectBlackMarketOrder?.(entry.id, claiming);
          const claimed = result?.claimed ?? null;
          card.remove();
          if (!rail.childElementCount) fulfillStrip.hidden = true;
          held[entry.currency] = Math.max(0, held[entry.currency] - (result?.paid ?? 0));
          refreshBalance();
          const coinEmoji = entry.currency === "GOLD" ? "💰" : "🧠";
          hud.showToast(sold
            ? result?.paid
              ? `Cha-ching! ${marketPrice(result.paid, entry.currency)} collected — ${zombieName} sold to ${entry.fulfilledBy}. ${coinEmoji}`
              : `Cha-ching! ${zombieName} sold to ${entry.fulfilledBy} for ${marketPrice(entry.price, entry.currency)}. ${coinEmoji}`
            : claimed?.stored
              ? `${zombieName} is resting in your Mausoleum — deploy it when there's room. 🧟`
              : `${zombieName} has joined your horde! 🧟`);
        } catch (error) {
          // The delivery is never lost: refused for room, it keeps waiting on the
          // card, so say what to do instead of the generic retry line.
          const code = error instanceof Error ? error.message : "";
          hud.showToast(code.startsWith("no_room")
            ? "No room! Free a farm slot (or a Mausoleum slot) and collect again."
            : "Could not collect that just now. Try again in a moment.");
          action.disabled = false;
        }
      };
      card.append(portrait, body, action);
      rail.appendChild(card);
    }
  };

  const renderHistory = async () => {
    historyView.innerHTML = `<div class="bm-empty">Opening the ledger…</div>`;
    if (!hud.socialOnline?.() || !hud.getBlackMarketHistory) {
      historyView.innerHTML = `<div class="bm-empty">Sign in to see your trade history.</div>`;
      return;
    }
    let result: BlackMarketHistoryResponse;
    try { result = await hud.getBlackMarketHistory(); }
    catch {
      historyView.innerHTML = `<div class="bm-empty">The ledger is unavailable right now.</div>`;
      return;
    }
    if (!bg.isConnected) return;
    historyView.replaceChildren();
    const nameOf = (key: string) => cardFor(key)?.name ?? key;

    const statsRow = document.createElement("div");
    statsRow.className = "bm-stats";
    const stat = (text: string) => {
      const chip = document.createElement("div");
      chip.className = "bm-stat";
      chip.textContent = text;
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
    historyView.appendChild(statsRow);

    if (!result.entries.length) {
      const empty = document.createElement("div");
      empty.className = "bm-empty";
      empty.textContent = "No completed trades yet. Post something on the market!";
      historyView.appendChild(empty);
      return;
    }
    const ledger = document.createElement("div");
    ledger.className = "bm-ledger";
    historyView.appendChild(ledger);
    for (const entry of result.entries) {
      const row = document.createElement("div");
      row.className = "bm-ledger-row";
      const portrait = document.createElement("img");
      portrait.src = hud.zombiePortraitOf?.(entry.zombieKey) ?? cardFor(entry.zombieKey)?.portrait ?? "";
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
          ? `Sold ${nameOf(entry.zombieKey)} to ${entry.counterparty}`
          : `Filled ${entry.counterparty}'s request — ${nameOf(entry.zombieKey)}`
        : entry.mine
          ? `${entry.counterparty} filled your request — ${nameOf(entry.zombieKey)}`
          : `Bought ${nameOf(entry.zombieKey)} from ${entry.counterparty}`;
      const detailBits = [new Date(entry.fulfilledAt).toLocaleDateString()];
      if (entry.mutation) detailBits.push(mutationLabelFor(entry.zombieKey, entry.mutation));
      if (entry.invasions) detailBits.push(veterancy(entry.invasions));
      const detail = document.createElement("div");
      detail.textContent = detailBits.join(" · ");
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

  const renderOrders = async () => {
    const generation = ++renderGeneration;
    list.innerHTML = `<div class="bm-empty">Refreshing market…</div>`;
    if (!hud.socialOnline?.() || !hud.getBlackMarketOrders) {
      list.innerHTML = `<div class="bm-empty">Sign in to use the Black Market.</div>`;
      return;
    }
    try {
      const result = await hud.getBlackMarketOrders({
        kind, zombieClass: categoryFilter.value || undefined,
        zombieGroup: classFilter.value || undefined,
        currency: (currencyFilter.value || undefined) as BlackMarketCurrency | undefined,
        sort: sort.value as "newest" | "price_asc" | "price_desc", mine: mine.checked,
      });
      if (generation !== renderGeneration || !bg.isConnected) return;
      // Both countdowns are differences between two SERVER timestamps, so they are
      // measured against the server's clock. Reading the device's would let a
      // skewed phone report a fresh post as expired (or the reverse).
      const serverNow = result.summary?.serverTime ?? Date.now();
      list.replaceChildren();
      if (!result.orders.length) {
        const empty = document.createElement("div"); empty.className = "bm-empty";
        empty.textContent = "No matching posts yet."; list.appendChild(empty); return;
      }
      for (const order of result.orders) {
        const marketCard = document.createElement("div");
        marketCard.className = `bm-card${order.mine ? " mine" : ""}`;
        const portrait = document.createElement("img");
        portrait.src = hud.zombiePortraitOf?.(order.zombieKey) ?? cardFor(order.zombieKey)?.portrait ?? "";
        // A sale represents one concrete owned zombie, so its portrait should use
        // that unit's complete mutation mask. Keep the catalog image as an
        // immediate/failure fallback; wanted orders can describe alternatives and
        // therefore deliberately retain the neutral species portrait.
        if (order.kind === "SELL_ZOMBIE" && hud.zombieMutationPortraitOf) {
          onFirstVisible(portrait, () => {
            void hud.zombieMutationPortraitOf?.(order.zombieKey, order.mutation ?? 0, order.color,
              // A refreshed board or a closed panel both retire this card, and both
              // happen constantly here (every filter, sort and trade rebuilds the list).
              () => generation === renderGeneration && marketCard.isConnected)
              .then((source) => {
                if (generation === renderGeneration && marketCard.isConnected) portrait.src = source;
              })
              .catch(() => { /* retain the static species portrait */ });
          });
        }
        const body = document.createElement("div");
        const name = document.createElement("div"); name.className = "bm-name";
        name.textContent = cardFor(order.zombieKey)?.name ?? order.zombieKey;
        const meta = document.createElement("div"); meta.className = "bm-meta";
        const mutationText = order.kind === "BUY_ZOMBIE"
          ? order.mutationRequired
            ? `Requested mutations: ${blackMarketMutationRequirementLabel(order.mutationRequired)}`
            : `Requested mutation: ${order.mutated ? "Any mutation"
              : cardFor(order.zombieKey)?.zombie?.mutation ? "No extra mutations" : "None"}`
          : `Mutated: ${order.mutated
            ? `Yes${order.mutation ? ` — ${mutationLabelFor(order.zombieKey, order.mutation)}` : ""}`
            : "No"}${order.invasions ? ` · ${veterancy(order.invasions)}` : ""}`;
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
            ? " · EXPIRED — free a farm or Mausoleum slot to take this zombie back"
            : ` · expires in ${fmtWait(order.expiresAt - serverNow)}`;
        marketCard.classList.toggle(
          "bm-expired", order.expiresAt !== undefined && order.expiresAt <= serverNow
        );
        meta.textContent =
          `${mutationText}\n${order.mine ? "Your post" : order.creatorName}${expiresIn}`;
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
            bump.textContent = wait > 0 ? `Bump in ${fmtWait(wait)}` : "Bump to Top";
            bump.disabled = wait > 0;
            bump.title = "Move this post back to the top of Newest and restart its three days.";
            bump.onclick = async (event) => {
              event.stopPropagation();
              bump.disabled = true;
              try {
                await hud.onRepostBlackMarketOrder?.(order.id);
                hud.showToast("Post bumped to the top — it has three more days.");
                await renderOrders();
              } catch (error) {
                const code = error instanceof Error ? error.message : "";
                hud.showToast(code.startsWith("repost_cooldown")
                  ? "That post was bumped too recently — try again later."
                  : "Could not bump that post. Refresh and try again.");
                await renderOrders();
              }
            };
            marketCard.appendChild(bump);
          }
          const action = document.createElement("button");
          action.className = "cancel"; action.textContent = "Cancel Post";
          action.onclick = async (event) => {
            event.stopPropagation();
            if (!await hud.confirmInGame("Cancel this post?", "The escrowed zombie or payment will be returned.", "Cancel Post")) return;
            action.disabled = true;
            try {
              await hud.onCancelBlackMarketOrder?.(order.id);
              refreshBalance();
              hud.showToast("Post cancelled — your escrow was returned.");
              await renderOrders();
            }
            catch (error) {
              // A cancel hands the escrowed zombie straight back — there is no waiting
              // card to hold it — so it is refused outright when there is nowhere to
              // put it. The post survives, so say what to free rather than "try again".
              const code = error instanceof Error ? error.message : "";
              hud.showToast(code.startsWith("no_room")
                ? "Your farm and Mausoleum are full — free a slot before taking this zombie back."
                : "Could not cancel that post. Refresh and try again.");
              action.disabled = false;
            }
          };
          marketCard.appendChild(action);
        } else {
          const purchaseLock = order.kind === "SELL_ZOMBIE" ? purchaseLockFor(order.zombieKey) : null;
          if (purchaseLock) {
            marketCard.classList.add("locked");
            const lockNote = document.createElement("div");
            lockNote.className = "bm-lock";
            lockNote.textContent = purchaseLock.label;
            body.appendChild(lockNote);
          }
          const completeTrade = async (rowAction?: HTMLButtonElement) => {
            if (purchaseLock) { hud.showToast(purchaseLock.label); return; }
            let unitId: string | undefined;
            const asking = marketPrice(order.price, order.currency);
            let detail = `Spend ${asking} for this zombie?`;
            // Buying with nowhere to put it is allowed — the zombie waits on the
            // Collect card rather than being forced somewhere — but say so up front
            // instead of letting it look like the purchase went nowhere.
            if (order.kind === "SELL_ZOMBIE" && hud.canTakeZombieDelivery?.() === false) {
              detail += "\n\nYour farm and Mausoleum are full, so it will wait to be collected until you free a slot.";
            }
            if (order.kind === "BUY_ZOMBIE") {
              const match = await chooseBlackMarketZombie(hud, order);
              if (!match) { hud.showToast("You do not own a matching available zombie."); return; }
              unitId = match.id; detail = `Trade ${match.name} for ${asking}?`;
            }
            if (!await hud.confirmInGame("Complete this trade?", detail, "Trade")) return;
            if (rowAction) rowAction.disabled = true;
            try {
              await hud.onFulfillBlackMarketOrder?.(order, unitId);
              refreshBalance();
              const zombieName = cardFor(order.zombieKey)?.name ?? order.zombieKey;
              hud.showToast(order.kind === "SELL_ZOMBIE"
                ? `Bought ${zombieName} for ${asking} — collect it above! 🧟`
                : `Sold your ${zombieName} for ${asking}! ${order.currency === "GOLD" ? "💰" : "🧠"}`);
              await renderOrders();
              // The purchase now waits as a collectable delivery, so surface its card
              // straight away rather than at the next time the panel opens.
              await renderFulfillments();
            }
            catch (error) {
              const code = error instanceof Error ? error.message : "";
              if (code.startsWith("insufficient_brains") || code.startsWith("insufficient_gold"))
                hud.showToast(`You need ${asking} to buy this zombie.`);
              else if (code.startsWith("black_market_locked"))
                hud.showToast(`The Black Market opens at level ${BLACK_MARKET_MIN_LEVEL}.`);
              else if (code.startsWith("black_market_level_locked"))
                hud.showToast("Reach the required level before purchasing this zombie.");
              else if (code.startsWith("counterparty_busy"))
                hud.showToast("The seller is syncing. Try the trade again in a moment.");
              else hud.showToast("That trade is no longer available. Market refreshed.");
              await renderOrders();
            }
          };
          // Sale listings carry no row-level Buy button: tapping the listing opens
          // the zombie card, and the purchase happens from there. Wanted posts keep
          // their row action.
          if (order.kind === "BUY_ZOMBIE") {
            const action = document.createElement("button");
            action.textContent = "Sell Matching Zombie";
            action.onclick = (event) => { event.stopPropagation(); void completeTrade(action); };
            marketCard.appendChild(action);
          }
          inspectLock = purchaseLock?.label;
          inspectTrade = completeTrade;
        }
        // Only a listing whose species is in the trading catalog can be inspected;
        // the rest must not advertise a tap that would do nothing.
        if (blackMarketCardFor(hud, order.zombieKey)) {
          const inspect = () => openBlackMarketZombie(hud, order, inspectLock, inspectTrade);
          marketCard.classList.add("inspect");
          marketCard.tabIndex = 0;
          marketCard.onclick = inspect;
          marketCard.onkeydown = (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            inspect();
          };
        }
        list.appendChild(marketCard);
      }
    } catch {
      if (generation === renderGeneration) list.innerHTML = `<div class="bm-empty">Black Market is unavailable right now.</div>`;
    }
  };

  requestTab.onclick = () => { composing = false; viewingHistory = false; kind = "BUY_ZOMBIE"; setTabs(); void renderOrders(); };
  salesTab.onclick = () => { composing = false; viewingHistory = false; kind = "SELL_ZOMBIE"; setTabs(); void renderOrders(); };
  historyTab.onclick = () => { composing = false; viewingHistory = true; setTabs(); void renderHistory(); };
  composeTab.onclick = () => { composing = true; setTabs(); };
  for (const control of [categoryFilter, classFilter, currencyFilter, sort, mine]) control.onchange = () => void renderOrders();
  refresh.onclick = () => { void renderOrders(); void renderFulfillments(); };
  composeKind.onchange = updateCompose;
  asset.onchange = refreshComposeStatus;
  currencyPicker.onchange = refreshComposeStatus;
  mutationMode.onchange = refreshComposeStatus;
  for (const input of mutationChecks) input.onchange = refreshComposeStatus;
  submit.onclick = async () => {
    const amount = Number(price.value);
    const currency = composeCurrency();
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > MARKET_MAX_PRICE) {
      hud.showToast(`Enter a whole ${currency === "GOLD" ? "gold" : "brain"} price between 1 and ${MARKET_MAX_PRICE.toLocaleString()}.`);
      return;
    }
    const selling = composeKind.value === "SELL_ZOMBIE";
    if (!selling) {
      const purchaseLock = purchaseLockFor(asset.value);
      if (purchaseLock) { hud.showToast(purchaseLock.label); return; }
    }
    const warning = selling
      ? "The selected zombie will be held in escrow."
      : `${marketPrice(amount, currency)} will be held in escrow.`;
    if (!await hud.confirmInGame("Create Black Market post?", warning, "Create Post")) return;
    submit.disabled = true;
    try {
      const mutationRequired = mutationMode.value === "specific"
        ? selectedMutationMask()
        : undefined;
      await hud.onCreateBlackMarketOrder?.(selling
        ? { kind: "SELL_ZOMBIE", unitId: asset.value, price: amount, currency }
        : {
            kind: "BUY_ZOMBIE",
            zombieKey: asset.value,
            mutated: mutationMode.value !== "false",
            ...(mutationRequired ? { mutationRequired } : {}),
            price: amount,
            currency,
          });
      // Land the player back on the board the new post just joined, so on a
      // compact layout the post they created is what they see next.
      composing = false;
      viewingHistory = false;
      kind = selling ? "SELL_ZOMBIE" : "BUY_ZOMBIE";
      hud.showToast(selling ? "Sale posted to the Black Market!" : "Request posted to the Black Market!");
      setTabs(); updateCompose(); refreshBalance(); price.value = ""; await renderOrders();
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code.startsWith("zombie_not_tradable"))
        hud.showToast("That zombie type cannot be traded.");
      else if (code.startsWith("zombie_unavailable"))
        hud.showToast("That zombie is no longer available or is busy.");
      else if (code.startsWith("active_post_limit"))
        hud.showToast("You can't have more than 10 active Black Market posts.");
      else if (code.startsWith("daily_post_limit"))
        hud.showToast("You have reached today's limit of 50 Black Market posts.");
      else if (code.startsWith("insufficient_brains"))
        hud.showToast("You do not have enough brains for that request.");
      else if (code.startsWith("insufficient_gold"))
        hud.showToast("You do not have enough gold for that request.");
      else if (code.startsWith("black_market_locked"))
        hud.showToast(`The Black Market opens at level ${BLACK_MARKET_MIN_LEVEL}.`);
      else if (code.startsWith("black_market_level_locked"))
        hud.showToast("Reach the required level before requesting this zombie.");
      else hud.showToast("Could not create that post. Refresh and try again.");
    }
    finally { refreshComposeStatus(); }
  };

  setTabs(); updateCompose();
  panel.append(title, close, balance, tabs, toolbar, fulfillStrip, content, historyView);
  bg.appendChild(panel);
  hud.el.appendChild(bg);
  void renderOrders();
  void renderFulfillments();
}

/** Show every owned unit that satisfies a wanted order and return the one the
 * player explicitly chooses. */
export function chooseBlackMarketZombie(hud: Hud, order: BlackMarketOrderView): Promise<RosterEntry | null> {
  const matches = (hud.getRoster?.() ?? []).filter((zombie) => zombie.key === order.zombieKey &&
    matchesBlackMarketMutation(zombie.mutation, order.mutated, order.mutationRequired,
      blackMarketCardFor(hud, order.zombieKey)?.zombie?.mutation ?? 0));
  if (!matches.length) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    let closeModal = () => {};
    const finish = (value: RosterEntry | null) => {
      if (settled) return;
      settled = true;
      closeModal();
      resolve(value);
    };
    const modal = openModal({
      host: hud.el, bgClass: "bm-pick-bg", panelClass: "zl-panel",
      title: "Choose a zombie to sell", onClose: () => finish(null),
    });
    closeModal = modal.close;
    const list = document.createElement("div");
    list.className = "zl-list";
    for (const zombie of matches) {
      const row = document.createElement("div");
      row.className = "zl-row";
      row.appendChild(buildZombieCard(hud, rosterInfo(hud, zombie), modal.panel));
      const choose = document.createElement("button");
      choose.className = "zbtn sell";
      choose.textContent = `Sell this zombie for ${marketPrice(order.price, order.currency)}`;
      choose.onclick = () => finish(zombie);
      row.appendChild(choose);
      list.appendChild(row);
    }
    modal.panel.appendChild(list);
  });
}

/** The trading-catalog card backing a listing's species, or undefined when that
 * species carries no inspectable stats (the listing is then display-only). */
export function blackMarketCardFor(hud: Hud, zombieKey: string): MenuCard | undefined {
  const card = hud.blackMarketZombieCards.find((entry) => entry.cfg.key === zombieKey);
  return card?.zombie ? card : undefined;
}

/** Inspect market zombies with the viewing player's own unlocked abilities and
 * purchase requirements. Locked listings remain inspectable. */
export function openBlackMarketZombie(hud: Hud, order: BlackMarketOrderView, lockLabel?: string, trade?: () => Promise<void>) {
  const card = blackMarketCardFor(hud, order.zombieKey);
  const zombie = card?.zombie;
  if (!card || !zombie) return;
  const mask = order.kind === "SELL_ZOMBIE" ? order.mutation ?? 0 : order.mutationRequired ?? 0;
  const bonus = mutationBonus(mask, card.cfg.key);
  const info: ZombieInfo = withFarmerBonuses({
    name: card.name, typeName: card.name, key: card.cfg.key,
    group: zombie.group, className: zombie.className, classColor: zombie.classColor,
    str: zombie.str + bonus.str,
    dex: zombie.dex + bonus.dex,
    con: zombie.con + bonus.con,
    focus: zombie.focus, mutation: mask, invasions: order.invasions ?? 0,
    portrait: card.portrait,
  }, hud.farmerStatMults());
  const { panel, close } = openModal({
    host: hud.el, bgClass: "bm-zombie-bg", panelClass: "zpanel",
  });
  panel.appendChild(buildZombieCard(hud, info, panel));
  const note = document.createElement("div");
  note.className = lockLabel ? "bm-lock" : "bm-meta";
  note.textContent = lockLabel ?? `${marketPrice(order.price, order.currency)} · ${order.creatorName}`;
  panel.appendChild(note);
  if (!order.mine && trade) {
    const action = document.createElement("button");
    action.className = "zbtn sell";
    action.textContent = order.kind === "SELL_ZOMBIE" ? "Buy this zombie" : "Sell a matching zombie";
    action.disabled = !!lockLabel;
    action.onclick = () => { close(); void trade(); };
    panel.appendChild(action);
  }
}
