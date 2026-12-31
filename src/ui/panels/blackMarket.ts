// Black Market panel: listings, orders, collection and History, plus the zombie picker
// used to fulfil an order. Takes the Hud instance as its first argument.

import { html as trHtml, msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { FAVORITE_EVENT, FAVORITE_LOCK_TEXT } from "../favoriteStar";
import { MARKET_COIN, MARKET_MAX_PRICE, UI, marketPrice } from "../hudHelpers";
import { RosterEntry } from "../../zombie/types";
import { bitAllowed, MUTATION_LIST, mutationBonus } from "../../zombie/mutations";
import { maskHas } from "../../zombie/mutationMask";
import { withFarmerBonuses } from "../../zombie/statDisplay";
import type { BlackMarketCurrency, BlackMarketOrderKind, BlackMarketOrderView } from "../../net/protocol";
import { BLACK_MARKET_CLASS_FILTERS, BLACK_MARKET_GROUP_FILTERS, BLACK_MARKET_MIN_LEVEL, blackMarketComposeDefaults, blackMarketPurchaseLock, matchesBlackMarketMutation, REQUESTABLE_MUTATION_MASK } from "../../blackMarketRules";
import { openModal } from "../Modal";
import { buildZombieCard, rosterInfo } from "./zombies";
import type { MenuCard, ZombieInfo } from "../hudTypes";
import { createBlackMarketOrders } from "./blackMarketOrders";
import { createBlackMarketHistory } from "./blackMarketHistory";
import { createBlackMarketFulfillments } from "./blackMarketFulfillments";

export function openBlackMarket(hud: Hud, initialKind: BlackMarketOrderKind = "BUY_ZOMBIE", selectedUnitId?: string) {
  hud.closeMarket();
  const bg = document.createElement("div");
  bg.className = "mkt-bg bm-bg";
  const panel = document.createElement("div");
  panel.className = "mkt bm";
  const title = document.createElement("div");
  title.className = "mkt-title";
  title.textContent = tr("Black Market");
  const close = document.createElement("button");
  close.className = "mkt-close";
  close.innerHTML = trHtml`<img src="${UI("button_close.png")}">`;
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
      waiting.textContent = trMsg`+${held[currency].toLocaleString()} held`;
      waiting.title = trMsg`${currency === "GOLD" ? tr("Gold") : tr("Brains")} your settled sales are holding. Collect them above.`;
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
  requestTab.textContent = tr("Requests");
  salesTab.textContent = tr("Zombie Sales");
  historyTab.textContent = tr("History");
  // Compact screens cannot show the browse list AND the compose form at once —
  // side by side they leave the list about three cards tall. There the form
  // becomes a third tab; on a roomy screen this button is hidden by CSS and the
  // form stays permanently docked beside the list.
  const composeTab = document.createElement("button");
  composeTab.className = "mkt-tab bm-tab-compose";
  composeTab.textContent = tr("Create Post");
  tabs.append(requestTab, salesTab, historyTab, composeTab);

  const toolbar = document.createElement("div");
  toolbar.className = "bm-toolbar";
  const catalog = [...new Map(hud.blackMarketZombieCards.map((card) => [card.cfg.key, card])).values()]
    .sort((a, b) => a.name.localeCompare(b.name));
  // Browsing cuts the catalog along its two axes rather than by single type: the
  // colour class (shown as "category") and the body family (shown as "class").
  const categoryFilter = document.createElement("select");
  categoryFilter.setAttribute("aria-label", tr("Zombie category filter"));
  categoryFilter.append(new Option(tr("All categories"), ""));
  for (const option of BLACK_MARKET_CLASS_FILTERS) {
    categoryFilter.append(new Option(tr(option.label), option.value));
  }
  const classFilter = document.createElement("select");
  classFilter.setAttribute("aria-label", tr("Zombie class filter"));
  classFilter.append(new Option(tr("All classes"), ""));
  for (const option of BLACK_MARKET_GROUP_FILTERS) {
    classFilter.append(new Option(tr(option.label), option.value));
  }
  // Prices in gold and prices in brains are not comparable, so "Lowest price" over a
  // mixed board would be meaningless — this narrows it to one currency.
  const currencyFilter = document.createElement("select");
  currencyFilter.setAttribute("aria-label", tr("Currency filter"));
  currencyFilter.append(new Option(tr("Gold & brains"), ""), new Option(tr("Gold only"), "GOLD"),
    new Option(tr("Brains only"), "BRAINS"));
  const sort = document.createElement("select");
  sort.setAttribute("aria-label", tr("Sort orders"));
  sort.append(new Option(tr("Newest"), "newest"), new Option(tr("Lowest price"), "price_asc"),
    new Option(tr("Highest price"), "price_desc"));
  const mineLabel = document.createElement("label");
  const mine = document.createElement("input");
  mine.type = "checkbox";
  mineLabel.append(mine, tr(" My Posts"));
  const refresh = document.createElement("button");
  refresh.className = "prof-btn play";
  refresh.textContent = tr("Refresh");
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
  composeTitle.textContent = tr("Create Post");
  const composeKind = document.createElement("select");
  composeKind.append(new Option(tr("Request a Zombie"), "BUY_ZOMBIE"), new Option(tr("Sell a Zombie"), "SELL_ZOMBIE"));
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
  mutationLabelEl.append(tr("Mutation requirement"));
  const mutationMode = document.createElement("select");
  mutationMode.append(
    new Option(tr("No mutation"), "false"),
    new Option(tr("Mutated or not"), "either"),
    new Option(tr("Any mutation"), "true"),
    new Option(tr("Specific mutations…"), "specific")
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
    label.append(input, tr(mutation.name));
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
  currencyPicker.setAttribute("aria-label", tr("Price currency"));
  currencyPicker.append(new Option(tr("Gold"), "GOLD"), new Option(tr("Brains"), "BRAINS"));
  priceRow.append(price, currencyPicker);
  priceLabel.appendChild(priceRow);
  const composeCurrency = (): BlackMarketCurrency =>
    currencyPicker.value === "BRAINS" ? "BRAINS" : "GOLD";
  const escrowNote = document.createElement("div");
  escrowNote.className = "bm-meta";
  const submit = document.createElement("button");
  submit.textContent = tr("Post Request");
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
        ? tr((storable ? "" : "This mutation can't be requested on the Black Market yet."))
        : tr("A headless zombie can't wear this mutation.");
    }
  };
  const refreshComposeStatus = () => {
    const selling = composeKind.value === "SELL_ZOMBIE";
    const purchaseLock = selling ? null : purchaseLockFor(asset.value);
    syncMutationChoices(selling); // before the mask is read below
    // A Market mutant is minted wearing its own mutation, so "none" can only mean
    // "nothing on top of it" (matchesBlackMarketMutation) and the label says so.
    mutationMode.options[0].text = cardFor(asset.value)?.zombie?.mutation
      ? tr("No extra mutations") : tr("No mutation");
    const missingMutation = !selling && mutationMode.value === "specific" &&
      selectedMutationMask() === 0;
    mutationChoices.hidden = selling || mutationMode.value !== "specific";
    priceCaption.textContent = composeCurrency() === "GOLD" ? tr("Price in gold") : tr("Price in brains");
    escrowNote.textContent = selling
      ? asset.selectedOptions[0]?.disabled || !asset.value
        ? tr("Favorites can't be sold. Tap a zombie's star to unfavorite it first.")
        : tr("This zombie leaves your roster while the post is open.")
      : (purchaseLock?.label ?tr(purchaseLock.label) : undefined)??
        (missingMutation
          ? tr("Select at least one specific mutation.")
          : mutationMode.value === "specific"
            ? tr("Same-slot choices are alternatives; choices in different slots are all required.")
            : trMsg`The full ${composeCurrency() === "GOLD" ? tr("gold") : tr("brain")} offer is removed while the request is open.`);
    escrowNote.classList.toggle("bm-lock", !!purchaseLock || missingMutation);
    submit.disabled = !asset.value || !!asset.selectedOptions[0]?.disabled || !!purchaseLock || missingMutation || !hud.socialOnline?.();
  };
  const updateCompose = () => {
    const selling = composeKind.value === "SELL_ZOMBIE";
    asset.replaceChildren();
    assetCaption.textContent = selling ? tr("Owned zombie") : tr("Zombie type");
    if (selling) {
      for (const zombie of hud.getRoster?.() ?? []) {
        const option = new Option(`${zombie.favorite ? "★ " : ""}${zombie.name} — ${zombie.typeName}${zombie.mutation ? tr(" (Mutated)") : ""}${zombie.favorite ? tr(" (favorite)") : ""}`, zombie.id);
        option.disabled = !!zombie.favorite;
        asset.appendChild(option);
      }
    } else {
      for (const card of catalog) {
        const lock = purchaseLockFor(card.cfg.key);
        const option = new Option(lock ? trMsg`${tr(card.name)} — ${tr(lock.label)}` : tr(card.name), card.cfg.key);
        asset.append(option);
      }
    }
    if (selling && composeDefaults.assetId &&
        [...asset.options].some((option) => option.value === composeDefaults.assetId && !option.disabled)) {
      asset.value = composeDefaults.assetId;
    }
    mutationLabelEl.style.display = selling ? "none" : "flex";
    submit.textContent = selling ? tr("Post Zombie Sale") : tr("Post Request");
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

  // blackMarketFulfillments.ts: The Black Market's fulfilled-orders tab: collecting payouts and zombies waiting to be claimed.
  const { renderFulfillments } = createBlackMarketFulfillments(hud, {
    get bg() { return bg; },
    get cardFor() { return cardFor; },
    get fulfillStrip() { return fulfillStrip; },
    get held() { return held; },
    get refreshBalance() { return refreshBalance; },
  });

  // blackMarketHistory.ts: The Black Market's History tab: the player's past orders and trades.
  const { renderHistory } = createBlackMarketHistory(hud, {
    get bg() { return bg; },
    get cardFor() { return cardFor; },
    get historyView() { return historyView; },
  });

  // blackMarketOrders.ts: The Black Market's order board: browsing and filtering open orders and fulfilling one.
  const { renderOrders } = createBlackMarketOrders(hud, {
    get bg() { return bg; },
    get blackMarketCardFor() { return blackMarketCardFor; },
    get cardFor() { return cardFor; },
    get categoryFilter() { return categoryFilter; },
    get chooseBlackMarketZombie() { return chooseBlackMarketZombie; },
    get classFilter() { return classFilter; },
    get currencyFilter() { return currencyFilter; },
    get kind() { return kind; },
    get list() { return list; },
    get mine() { return mine; },
    get openBlackMarketZombie() { return openBlackMarketZombie; },
    get purchaseLockFor() { return purchaseLockFor; },
    get refreshBalance() { return refreshBalance; },
    get renderFulfillments() { return renderFulfillments; },
    get renderGeneration() { return renderGeneration; }, set renderGeneration(v) { renderGeneration = v; },
    get sort() { return sort; },
  });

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
      hud.showToast(trMsg`Enter a whole ${currency === "GOLD" ? tr("gold") : tr("brain")} price between 1 and ${MARKET_MAX_PRICE.toLocaleString()}.`);
      return;
    }
    const selling = composeKind.value === "SELL_ZOMBIE";
    if (!selling) {
      const purchaseLock = purchaseLockFor(asset.value);
      if (purchaseLock) { hud.showToast(tr(purchaseLock.label)); return; }
    }
    const warning = selling
      ? "The selected zombie will be held in escrow."
      : trMsg`${marketPrice(amount, currency)} will be held in escrow.`;
    if (!await hud.confirmInGame(tr("Create Black Market post?"), tr(warning), tr("Create Post"))) return;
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
            mutated: mutationMode.value === "true" || mutationMode.value === "specific",
            ...(mutationMode.value === "either" ? { mutationAny: true } : {}),
            ...(mutationRequired ? { mutationRequired } : {}),
            price: amount,
            currency,
          });
      // Land the player back on the board the new post just joined, so on a
      // compact layout the post they created is what they see next.
      composing = false;
      viewingHistory = false;
      kind = selling ? "SELL_ZOMBIE" : "BUY_ZOMBIE";
      hud.showToast(selling ? tr("Sale posted to the Black Market!") : tr("Request posted to the Black Market!"));
      setTabs(); updateCompose(); refreshBalance(); price.value = ""; await renderOrders();
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code.startsWith("zombie_not_tradable"))
        hud.showToast(tr("That zombie type cannot be traded."));
      else if (code.startsWith("zombie_favorited"))
        hud.showToast(FAVORITE_LOCK_TEXT);
      else if (code.startsWith("zombie_unavailable"))
        hud.showToast(tr("That zombie is no longer available or is busy."));
      else if (code.startsWith("active_post_limit"))
        hud.showToast(tr("You can't have more than 10 active Black Market posts."));
      else if (code.startsWith("daily_post_limit"))
        hud.showToast(tr("You have reached today's limit of 50 Black Market posts."));
      else if (code.startsWith("insufficient_brains"))
        hud.showToast(tr("You do not have enough brains for that request."));
      else if (code.startsWith("insufficient_gold"))
        hud.showToast(tr("You do not have enough gold for that request."));
      else if (code.startsWith("black_market_locked"))
        hud.showToast(trMsg`The Black Market opens at level ${BLACK_MARKET_MIN_LEVEL}.`);
      else if (code.startsWith("black_market_level_locked"))
        hud.showToast(tr("Reach the required level before requesting this zombie."));
      else if (code.startsWith("market_unconfirmed"))
        hud.showToast(tr("The connection dropped, so this post may have gone up. Check your own posts before trying again."));
      else hud.showToast(tr("Could not create that post. Refresh and try again."));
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
      blackMarketCardFor(hud, order.zombieKey)?.zombie?.mutation ?? 0, order.mutationAny));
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
      title: tr("Choose a zombie to sell"), onClose: () => finish(null),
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
      // The card above carries the star, so a favorite can be released right here.
      const paintChoose = () => {
        const locked = !!hud.isZombieFavorite?.(zombie.id);
        choose.disabled = locked;
        choose.textContent = locked ? tr(FAVORITE_LOCK_TEXT)
          : trMsg`Sell this zombie for ${marketPrice(order.price, order.currency)}`;
      };
      paintChoose();
      row.addEventListener(FAVORITE_EVENT, paintChoose);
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
  note.textContent = tr(lockLabel ?? `${marketPrice(order.price, order.currency)} · ${order.creatorName}`);
  panel.appendChild(note);
  if (!order.mine && trade) {
    const action = document.createElement("button");
    action.className = "zbtn sell";
    action.textContent = order.kind === "SELL_ZOMBIE" ? tr("Buy this zombie") : tr("Sell a matching zombie");
    action.disabled = !!lockLabel;
    action.onclick = () => { close(); void trade(); };
    panel.appendChild(action);
  }
}
