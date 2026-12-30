// Market panel: the tabbed shop (items, zombies, upgrades, grounds/climates) and the
// Epic Boss army picker opened from it. Takes the Hud instance as its first argument.
import { html as trHtml, msg as trMsg, t as tr, matchesLocalizedText } from "../../i18n";
import type { Hud } from "../../hud";
import { favoriteStar } from "../favoriteStar";
import { type MktEntry, UI, armyLayout, concentrateButton, magnifierButton, tintMarketPortrait } from "../hudHelpers";
import { FarmSizeUpgrade, ClimateUpgrade, upgradeIcon } from "../../assets";
import { EPIC_BOSS_FIGHT_BRAIN_COST, type EpicBossPayment } from "../../epicBoss/tokens";
import { visibleMutations } from "../../zombie/mutationVisibility";
import { accountEndlessBestTier } from "../../raid/endlessPerks";
import { isMobile } from "../../platform";
import { marketPageSize } from "../../marketPageSize";
import { BASE } from "../../base";
import { orderPartyRoster } from "../../raid/partySelection";
import { compactOrder, fillSlots, selectedCount, toggleSlot, type OrderSlots } from "../../raid/attackOrderSlots";
import { bindBackdropDismiss, openModal } from "../Modal";
import { onFirstVisible } from "../onFirstVisible";
import { keepScroll, recallNumber, recallOneOf, remember } from "../viewState";
import { lifeForceBadge } from "../lifeForceBadge";
import type { ObjCard } from "../hudTypes";
import { createMarketEntries } from "./marketEntries";

// `initialTab` is a deliberate destination (Storage's "Buy", an Epic Boss card, the
// tutorial) and always wins; opening the Market with no argument returns to
// whichever shelf it was last left on.
export function openMarket(hud: Hud, initialTab?: string) {
  hud.closeMarket();
  const tutorialMarket = hud.el.classList.contains("tutorial") &&
    hud.tutorialMenuTarget === "Market";
  if (tutorialMarket) initialTab = "Items";
  const bg = document.createElement("div");
  bg.className = "mkt-bg" + (tutorialMarket ? " tut-market" : "");
  const mkt = document.createElement("div");
  mkt.className = "mkt";

  const title = document.createElement("div");
  title.className = "mkt-title";
  title.textContent = tr("Market");

  const close = document.createElement("button");
  close.className = "mkt-close";
  const ci = document.createElement("img");
  ci.src = UI("button_close.png");
  close.appendChild(ci);
  close.onclick = () => bg.remove();
  if (tutorialMarket) close.style.display = "none";

  const cur = document.createElement("div");
  cur.className = "mkt-cur";
  cur.innerHTML =
    trHtml`<span><img src="${UI("topbar_money_icon.png")}">${hud.state.gold}</span><span><img src="${UI("topbar_brain_icon.png")}">${hud.state.brains}</span>`;

  const tabsEl = document.createElement("div");
  tabsEl.className = "mkt-tabs";
  const subsEl = document.createElement("div");
  subsEl.className = "mkt-subtabs";

  // Search row: filters the current tab/sub's cards by name (esp. the big decor
  // list). Hidden on tabs with a bespoke layout.
  const searchRow = document.createElement("div");
  searchRow.className = "mkt-search-row";
  const searchInput = document.createElement("input");
  searchInput.className = "mkt-search";
  searchInput.type = "search";
  searchInput.placeholder = tr("Search…");
  searchInput.setAttribute("aria-label", tr("Search the market"));
  const searchToggle = document.createElement("button");
  searchToggle.className = "mkt-search-toggle";
  searchToggle.type = "button";
  searchToggle.title = tr("Search the market");
  searchToggle.setAttribute("aria-label", tr("Search the market"));
  searchToggle.setAttribute("aria-expanded", "false");
  searchToggle.innerHTML =
    trHtml`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"></circle><path d="m15.5 15.5 5 5"></path></svg>`;
  searchRow.append(searchInput, searchToggle);
  title.appendChild(searchRow);

  const grid = document.createElement("div");
  grid.className = "mkt-grid";

  // Pager: pages the grid so a category never needs a long scroll. Reuses the
  // market's own arrow art (the right arrow is mirrored for "previous").
  let search = "";
  let page = 0;
  const pager = document.createElement("div");
  pager.className = "mkt-pager";
  const prevBtn = document.createElement("button");
  prevBtn.className = "mkt-page-arrow left";
  prevBtn.innerHTML = trHtml`<img src="${UI("market/arrow_right.png")}" alt="Previous">`;
  const nextBtn = document.createElement("button");
  nextBtn.className = "mkt-page-arrow";
  nextBtn.innerHTML = trHtml`<img src="${UI("market/arrow_right.png")}" alt="Next">`;
  const pageInfo = document.createElement("span");
  pageInfo.className = "mkt-pageinfo";
  pager.append(prevBtn, pageInfo, nextBtn);

  const SUBTABS: Record<string, string[]> = {
    Crops: ["Plants", "Zombies"],
    Items: ["Functional", "Decors", "Fruit Trees"],
    Upgrade: ["Farm Size", "Ground"],
    Boosts: [],
    Farmer: ["Heads", "Bodies"],
    Pets: [],
    "Epic Boss": [],
  };
  const ITEM_CAT: Record<string, ObjCard["category"]> = {
    Functional: "functional", Decors: "decor", "Fruit Trees": "tree",
  };
  // Farmer grows a third sub-tab only once the player owns a head that DOES
  // something: with a wardrobe of pure cosmetics there is no bonus to assign, so
  // the choice never appears. Computed per render, so buying the first one right
  // here reveals it without reopening the Market.
  const subsFor = (name: string): string[] =>
    name === "Farmer" && hud.state.hasBonusHead()
      ? [...SUBTABS.Farmer, "Bonus"]
      : SUBTABS[name];
  let tab = initialTab && SUBTABS[initialTab]
    ? initialTab
    : recallOneOf("market.tab", Object.keys(SUBTABS), "Crops");
  const firstSub = subsFor(tab);
  let sub = firstSub.length ? recallOneOf(`market.sub.${tab}`, firstSub, firstSub[0]) : "";
  if (tutorialMarket) sub = "Decors"; // the scripted Market shows one Daisy and nothing else

  // One key per (tab, sub-tab, search) view: the page the player was on and how far
  // that page was scrolled are remembered per shelf, so page 15 of Decors is still
  // page 15 of Decors after a trip through Boosts. The tutorial's single-card
  // Market is a scripted view, never a place to come back to, so it records nothing.
  const viewKey = () => `${tab}|${sub}|${search.trim().toLowerCase()}`;
  const pageKey = () => `market.page.${viewKey()}`;
  const scrollKey = () => `market.scroll.${viewKey()}|${page}`;
  const recordView = tutorialMarket ? () => {} : () => {
    remember("market.tab", tab);
    if (sub) remember(`market.sub.${tab}`, sub);
    remember(pageKey(), page);
  };
  if (!tutorialMarket) page = recallNumber(pageKey(), 0);

  // marketEntries.ts: The Market's entries: every card the current tab and filter show, with price and lock state.
  const { entriesFor } = createMarketEntries(hud, {
    get ITEM_CAT() { return ITEM_CAT; },
    get bg() { return bg; },
    get refreshCur() { return refreshCur; },
    get renderGrid() { return renderGrid; },
    get renderSubs() { return renderSubs; },
    get sub() { return sub; },
    get tab() { return tab; },
    get tutorialMarket() { return tutorialMarket; },
  });

  // Keep the currency line in sync after an in-panel purchase.
  const refreshCur = () => {
    cur.innerHTML =
      trHtml`<span><img src="${UI("topbar_money_icon.png")}">${hud.state.gold}</span><span><img src="${UI("topbar_brain_icon.png")}">${hud.state.brains}</span>`;
  };

  // Search + pagination apply only to the card-list tabs; Upgrade and Epic Boss
  // have bespoke layouts.
  const searchable = () => tab !== "Upgrade" && tab !== "Epic Boss";

  // How many cards a page holds. Read from the laid-out grid so it tracks the
  // responsive column count + row height. Roomy layouts (desktop/tablet, ≥3
  // columns) page to exactly the rows that fit, so the grid never scrolls. Narrow
  // phone layouts (1–2 columns) fit too few per row, so they instead get a small
  // touch-scrollable minimum rather than exploding into dozens of near-empty pages
  // — natural on touch, and the themed thin scrollbar keeps it tidy.
  const pageSize = (): number => {
    const cs = getComputedStyle(grid);
    const cols = Math.max(1, cs.gridTemplateColumns.split(" ").filter(Boolean).length);
    const rowH = parseFloat(cs.gridAutoRows) || 122;
    const gap = parseFloat(cs.rowGap || "9") || 9;
    const avail = grid.clientHeight;
    return marketPageSize({
      mobile: isMobile(), columns: cols, rowHeight: rowH, gap, availableHeight: avail,
    });
  };

  const renderGrid = () => {
    grid.innerHTML = "";
    // Farm Size lays out as 2 columns so each row is one tier (gold | brains);
    // Ground uses the normal card grid.
    grid.classList.toggle("mkt-grid--upgrade", tab === "Upgrade" && sub === "Farm Size");
    grid.classList.toggle("mkt-grid--epic", tab === "Epic Boss");
    // Search + pager only ride the card-list tabs.
    const canSearch = searchable() && !tutorialMarket;
    searchRow.style.display = canSearch ? "flex" : "none";
    if (tab === "Upgrade") {
      pager.style.display = "none";
      if (sub === "Ground") renderGroundGrid(hud, grid, refreshCur, renderGrid);
      else renderUpgradeGrid(hud, grid, refreshCur, renderGrid);
      recordView();
      keepScroll(grid, scrollKey());
      return;
    }
    if (tab === "Epic Boss") {
      pager.style.display = "none";
      renderEpicBossGrid(hud, grid, refreshCur, renderGrid);
      recordView();
      keepScroll(grid, scrollKey());
      return;
    }
    const all = entriesFor();
    const q = search.trim().toLowerCase();
    const entries = q ? all.filter((en) => matchesLocalizedText(en.name, q)) : all;

    // Size each page to exactly the rows that fit the visible grid, so the grid
    // itself never has to scroll (the whole point of paginating). Measured from the
    // laid-out grid: column count + fixed row height come from the responsive CSS,
    // so this adapts to desktop/tablet/phone breakpoints automatically. Falls back
    // to a full 2-desktop-rows page if the grid isn't measurable yet.
    const perPage = pageSize();
    const pages = Math.max(1, Math.ceil(entries.length / perPage));
    if (page >= pages) page = pages - 1;
    if (page < 0) page = 0;
    const shown = entries.slice(page * perPage, page * perPage + perPage);

    if (!entries.length) {
      const e = document.createElement("div");
      e.className = "mkt-empty";
      // Distinguish "no search hits" from a genuinely empty tab.
      e.textContent = q
        ? trMsg`No items match “${search.trim()}”.`
        : tr("Coming soon.");
      grid.appendChild(e);
    } else {
      for (const en of shown) grid.appendChild(buildMarketCard(hud, en));
    }

    // Pager: only when this tab is paged AND there's more than one page.
    const showPager = canSearch && pages > 1;
    pager.style.display = showPager ? "flex" : "none";
    if (showPager) {
      pageInfo.textContent = trMsg`${page + 1} / ${pages}`;
      prevBtn.disabled = page <= 0;
      nextBtn.disabled = page >= pages - 1;
    }
    // Recorded after the clamp above, so a remembered page that no longer exists
    // (a narrower window, a shorter catalog) is corrected rather than kept.
    recordView();
    keepScroll(grid, scrollKey());
  };

  prevBtn.onclick = () => { if (page > 0) { page--; hud.audio.play("menuClick"); renderGrid(); } };
  nextBtn.onclick = () => { page++; hud.audio.play("menuClick"); renderGrid(); };
  // Desktop wheel navigation mirrors the pager arrows. Trackpads can emit many
  // tiny events, so require a deliberate accumulated gesture before changing one
  // page and reset the gesture immediately afterward.
  let wheelDelta = 0;
  mkt.addEventListener("wheel", (event) => {
    if (isMobile() || pager.style.display === "none") return;
    const target = event.target as HTMLElement;
    if (target.closest("input,select,textarea,.bm-list,.bm-mutation-choices")) return;
    wheelDelta += Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (Math.abs(wheelDelta) < 45) return;
    event.preventDefault();
    if (wheelDelta > 0 && !nextBtn.disabled) nextBtn.click();
    else if (wheelDelta < 0 && !prevBtn.disabled) prevBtn.click();
    wheelDelta = 0;
  }, { passive: false });
  // Live-filter as the player types; every keystroke returns to the first page.
  const collapseSearch = () => {
    searchRow.classList.remove("expanded");
    mkt.classList.remove("search-expanded");
    searchToggle.setAttribute("aria-expanded", "false");
  };
  searchToggle.onclick = () => {
    searchRow.classList.add("expanded");
    mkt.classList.add("search-expanded");
    searchToggle.setAttribute("aria-expanded", "true");
    searchInput.focus();
  };
  searchInput.onblur = () => collapseSearch();
  searchInput.onkeydown = (event) => {
    if (event.key !== "Escape") return;
    if (searchInput.value) {
      searchInput.value = "";
      search = "";
      // Back to the unfiltered shelf — and to the page it was left on.
      page = recallNumber(pageKey(), 0);
      searchRow.classList.remove("has-query");
      renderGrid();
    } else {
      collapseSearch();
      searchToggle.focus();
    }
  };
  searchInput.oninput = () => {
    search = searchInput.value;
    page = 0;
    searchRow.classList.toggle("has-query", !!search);
    renderGrid();
  };

  const renderSubs = () => {
    subsEl.innerHTML = "";
    const list = tutorialMarket ? [] : subsFor(tab); // the scripted Market has one shelf
    subsEl.style.display = list.length ? "flex" : "none";
    for (const s of list) {
      const b = document.createElement("button");
      b.className = "mkt-subtab" + (s === sub ? " sel" : "");
      b.textContent = tr(s);
      b.onclick = () => {
        hud.audio.play("menuClick");
        sub = s;
        page = recallNumber(pageKey(), 0);
        renderSubs();
        renderGrid();
      };
      subsEl.appendChild(b);
    }
  };

  let selectedTabButton: HTMLButtonElement | null = null;
  for (const name of ["Crops", "Items", "Upgrade", "Boosts", "Farmer", "Pets", "Epic Boss"]) {
    const b = document.createElement("button");
    b.className = "mkt-tab" + (name === tab ? " sel" : "");
    if (name === tab) selectedTabButton = b;
    b.textContent = tr(name);
    b.onclick = () => {
      hud.audio.play("menuClick");
      tab = name;
      // Each category reopens on the sub-tab and page it was last browsing.
      const subs = subsFor(name);
      sub = subs.length ? recallOneOf(`market.sub.${name}`, subs, subs[0]) : "";
      // A new category starts a fresh search.
      search = "";
      searchInput.value = "";
      page = recallNumber(pageKey(), 0);
      searchRow.classList.remove("has-query");
      tabsEl.querySelectorAll(".mkt-tab").forEach((e) => e.classList.remove("sel"));
      b.classList.add("sel");
      renderSubs();
      renderGrid();
    };
    tabsEl.appendChild(b);
  }

  mkt.append(title, close, cur, tabsEl, subsEl, grid, pager);
  if (tutorialMarket) {
    tabsEl.style.display = "none";
    subsEl.style.display = "none";
  }
  bg.appendChild(mkt);
  if (!tutorialMarket) bindBackdropDismiss(bg, () => bg.remove());
  hud.el.appendChild(bg);
  renderSubs();
  renderGrid();
  // An initially selected category can be beyond the edge of the compact,
  // horizontally scrollable phone tab rail (for example, Epic Boss).
  requestAnimationFrame(() => selectedTabButton?.scrollIntoView({
    behavior: "instant", block: "nearest", inline: "center",
  }));
}

export function renderEpicBossGrid(hud: Hud, grid: HTMLElement, refreshCur: () => void, rerender: () => void) {
  const views = hud.getEpicBossView?.() ?? [];
  if (!views.length) { grid.innerHTML = trHtml`<div class="mkt-empty">Coming soon.</div>`; return; }
  const fmt = (ms: number) => {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const days = Math.floor(total / 86400), hours = Math.floor(total % 86400 / 3600);
    const mins = Math.floor(total % 3600 / 60), secs = total % 60;
    return days ? tr(`${days}d ${hours}h`) : hours ? tr(`${hours}h ${mins}m`) : `${mins}:${String(secs).padStart(2, "0")}`;
  };
  for (const view of views) {
  const run = view.run;
  const card = document.createElement("div");
  card.className = "epic-market-card";
  // Every boss has one crop it cannot leave alone (epicBoss/favoriteCrops.ts). Shown
  // on the active card too — during the event that crop is where the extra Boss
  // Tokens come from, which is exactly when the player wants to be told.
  card.innerHTML = trHtml`<img class="epic-market-portrait" src="${view.portrait}" alt=""><div class="epic-market-copy"><h2><img src="${view.questIcon}" alt=""> ${tr(view.name)}</h2>${
    (view.active && run
      ? trHtml`<b>Level ${run.level}/${view.maxLevel}</b><div>Event: ${fmt(view.eventRemainingMs)}</div>` +
        trHtml`<div class="epic-hp"><span style="width:${Math.max(0, Math.min(100, run.currentHp / Math.max(1, run.maxHp) * 100))}%"></span></div>` +
        trHtml`<div>${run.currentHp.toLocaleString()} / ${run.maxHp.toLocaleString()} life</div>` +
        trHtml`<div><b>${run.tokenCount}</b> Boss Token${run.tokenCount === 1 ? "" : "s"}</div>` +
        (view.encounterRemainingMs ? trHtml`<div>HP resets in ${fmt(view.encounterRemainingMs)}</div>` : "")
      : trHtml`<p>Start a 14-day, ${view.maxLevel}-level Epic Boss event.</p>` +
        trHtml`<p class="${view.levelLocked ? "epic-wait" : ""}">Available at player level ${view.unlockLevel}.</p>` +
        (view.reconstructed ? trHtml`<p class="epic-wait">Recovered static battle art.</p>` : "") +
        (view.completed ? trHtml`<p>Previous run completed!</p>` : view.expired ? trHtml`<p>Previous run expired.</p>` : "")) }${ (view.favoriteCrop
      ? trHtml`<p class="epic-market-favorite">Favourite crop: <b>${tr(view.favoriteCrop)}</b>` +
        (view.active
          ? trHtml` — harvest it during the event for more Boss Tokens.</p>`
          : trHtml` — harvesting it may lure this boss to the farm.</p>`)
      : "") }<details><summary>Possible rewards</summary><div>${view.rewards.map((reward) => tr(reward)).join("<br>")}</div>${
      (view.zombieRewards.length
        ? trHtml`<p class="epic-zombie-rewards"><b>Special zombie milestones</b><br>${view.zombieRewards.map((reward) => tr(reward)).join("<br>")}</p>`
        : "") }</details></div>`;
  const action = document.createElement("button");
  action.className = "raid-go epic-market-action";
  if (view.active) {
    action.textContent = trMsg`Fight · 1 Token or ${EPIC_BOSS_FIGHT_BRAIN_COST} Brains`;
    action.disabled = !(run?.tokenCount) && hud.state.brains < EPIC_BOSS_FIGHT_BRAIN_COST;
    action.onclick = () => openEpicBossArmy(hud);
  } else {
    action.innerHTML = view.blocked ? tr("Another boss event is active") :
      view.levelLocked ? trHtml`Requires Level ${view.unlockLevel}` :
      trHtml`Start Event · ${view.costBrains} <img src="${UI("topbar_brain_icon.png")}" alt="brains">`;
    action.disabled = view.blocked || view.levelLocked || hud.state.brains < view.costBrains;
    action.onclick = async () => {
      if (!await hud.confirmInGame(
        trMsg`Start ${tr(view.name)}?`,
        trMsg`Spend ${view.costBrains} brains to start ${tr(view.name)} for 14 days?`,
        tr("Start Event")
      )) return;
      if (await hud.onActivateEpicBoss?.(view.id)) { refreshCur(); rerender(); }
    };
  }
  const actions = document.createElement("div");
  actions.className = "epic-market-actions";
  actions.appendChild(action);
  if (view.active) {
    const end = document.createElement("button");
    end.className = "raid-quick";
    end.textContent = tr("End Event");
    end.onclick = async () => {
      if (!await hud.confirmInGame(
        trMsg`End ${tr(view.name)}?`,
        tr("This ends the event immediately. Current boss progress will be lost and the activation cost will not be refunded."),
        tr("End Event")
      )) return;
      action.disabled = true;
      end.disabled = true;
      if (await hud.onEndEpicBoss?.()) { refreshCur(); rerender(); }
      else { action.disabled = false; end.disabled = false; }
    };
    actions.appendChild(end);
  }
  card.appendChild(actions);
  grid.appendChild(card);
  }
}

export function openEpicBossArmy(hud: Hud) {
  const party = hud.getRaidParty?.();
  const { panel, close } = openModal({
    host: hud.el, bgClass: "army-bg", replaceSelector: ".army-bg", backdropClose: false,
  });
  if (!party?.eligible.length) { panel.insertAdjacentHTML("beforeend", trHtml`<h2>Choose your army</h2><p>You have no deployed zombies.</p>`); return; }
  // Slotted attack order, same as the invasion picker: un-picking leaves the slot
  // empty and the next tap fills the lowest one (see raid/attackOrderSlots).
  let order: OrderSlots = [];
  const preferred = hud.getEpicBossView?.().find((view) => view.active)?.run?.attackOrder ?? [];
  const eligible = orderPartyRoster(party.eligible, preferred);
  const { head, grid: cards, foot } = armyLayout(panel);
  const start = document.createElement("button"); start.className = "raid-go";
  const pay = document.createElement("select"); pay.className = "raid-quick";
  let payment: EpicBossPayment = (hud.getEpicBossView?.().find((view) => view.active)?.run?.tokenCount ?? 0) > 0
    ? "token" : "brains";
  let launching = false; // see openRaidArmy — the same re-enabled-button trap
  const refresh = () => {
    const bossName = hud.getEpicBossView?.().find((view) => view.active)?.name ?? "Epic Boss";
    const tokens = hud.getEpicBossView?.().find((view) => view.active)?.run?.tokenCount ?? 0;
    pay.innerHTML = trHtml`<option value="token"${tokens < 1 ? " disabled" : ""}>Use Boss Token (${tokens})</option><option value="brains"${hud.state.brains < EPIC_BOSS_FIGHT_BRAIN_COST ? " disabled" : ""}>Use ${EPIC_BOSS_FIGHT_BRAIN_COST} Brains (${hud.state.brains})</option>`;
    if (payment === "token" && tokens < 1) payment = "brains";
    if (payment === "brains" && hud.state.brains < EPIC_BOSS_FIGHT_BRAIN_COST && tokens > 0) payment = "token";
    pay.value = payment;
    const canPay = payment === "token" ? tokens > 0 : hud.state.brains >= EPIC_BOSS_FIGHT_BRAIN_COST;
    const n = selectedCount(order);
    head.innerHTML = trHtml`<h2>Send your army — ${tr(bossName)}</h2><span class="army-count">${n}/${party.cap} · min 1</span>`;
    start.textContent = n ? trMsg`Fight with ${n}` : tr("Choose a zombie");
    start.disabled = !n || !canPay || launching;
    cards.querySelectorAll<HTMLElement>(".army-card").forEach((el) => { const at = order.indexOf(el.dataset.id!); el.classList.toggle("sel", at >= 0); const tick = el.querySelector<HTMLElement>(".tick"); if (tick) tick.textContent = at >= 0 ? tr(String(at + 1)) : ""; });
  };
  for (const z of eligible) {
    const card = document.createElement("div"); card.className = "army-card"; card.dataset.id = z.id;
    const tick = document.createElement("span"); tick.className = "tick";
    const portrait = document.createElement("div"); portrait.className = "army-por";
    if (z.portrait) portrait.style.backgroundImage = `url(${z.portrait})`;
    if (hud.zombieMutationPortraitOf) {
      onFirstVisible(portrait, () => {
        void hud.zombieMutationPortraitOf?.(
          z.key, visibleMutations(z.id, z.mutation), z.color, () => portrait.isConnected,
        )
          .then((image) => { if (portrait.isConnected) portrait.style.backgroundImage = `url(${image})`; })
          .catch(() => { /* retain the static species portrait */ });
      });
    }
    const name = document.createElement("div"); name.className = "army-nm"; name.textContent = z.name;
    const type = document.createElement("div"); type.className = "army-ty"; type.textContent = tr(z.typeName);
    card.append(tick, portrait, name, type, favoriteStar(hud, z));
    card.onclick = () => { order = toggleSlot(order, z.id, party.cap); refresh(); };
    cards.appendChild(card);
  }
  const pick = document.createElement("button"); pick.className = "raid-quick"; pick.textContent = tr("Pick for me");
  // Concentration, the one battle consumable an epic fight can take. The fight
  // already runs with no butterflies, so what this buys here is what the raid
  // version buys: the brain bubble fills and goes on its own.
  const concStock = hud.getEpicBossConcentration?.() ?? 0;
  let useConcentration = false;
  foot.appendChild(concentrateButton(concStock,
    "Skip the brain bubble: zombies charge and advance on their own.",
    (on) => { useConcentration = on; }));
  pay.onchange = () => { payment = pay.value as EpicBossPayment; refresh(); };
  pick.onclick = () => {
    order = fillSlots(order, preferred, eligible.map((z) => z.id), party.cap);
    refresh();
  };
  start.onclick = async () => {
    // Any gaps left while picking are closed here: the fight gets a continuous order.
    const attackOrder = compactOrder(order);
    if (!attackOrder.length || !hud.onLaunchEpicBoss) return;
    launching = true;
    refresh();
    if (await hud.onLaunchEpicBoss(attackOrder, payment, useConcentration)) {
      close();
      hud.closeMarket();
    } else { launching = false; refresh(); }
  };
  foot.append(pick, pay, start); refresh();
}

/** Rebuild an open Epic Boss picker after authoritative roster settlement. */
export function refreshEpicBossArmy(hud: Hud) {
  if (document.querySelector("#hud .army-bg")) openEpicBossArmy(hud);
}

export function buildMarketCard(hud: Hud, en: MktEntry): HTMLElement {
  const locked = hud.state.level < en.level || !!en.tierLock;
  // Colored-grave gate: this zombie class can't be planted until you own it.
  const graveLock = !locked && !!en.graveNeeded && !!hud.hasGrave && !hud.hasGrave(en.graveNeeded);
  // "1 per farm" gift-voucher limit: already own that zombie (or hold the voucher).
  const limitLock = !locked && !graveLock && !!en.ownedLimit;
  const curAmt = en.brains ? hud.state.brains : hud.state.gold;
  const poor = !en.owned && !locked && !graveLock && !limitLock && curAmt < en.cost;
  const card = document.createElement("div");
  card.className = "mkt-card" + (en.zombie ? " zombie" : "") +
    (en.owned ? " owned" : "") + (en.equipped ? " equipped" : "") +
    (locked || poor || graveLock || limitLock ? " locked" : "");

  const hd = document.createElement("div");
  hd.className = "hd";
  hd.textContent = tr(en.name);

  const body = document.createElement("div");
  body.className = "mkt-body";
  // Seasonal decor is only on the shelf while its theme is active — say which,
  // so a card the player will not find again next week reads as limited.
  if (en.theme) {
    const badge = document.createElement("div");
    badge.className = "mkt-theme";
    badge.textContent = tr(en.theme);
    body.appendChild(badge);
  }
  const img = document.createElement("img");
  img.className = "mkt-portrait";
  img.loading = "lazy"; // only fetch portraits as cards scroll into view
  img.decoding = "async";
  img.src = en.portrait;
  tintMarketPortrait(img, en.tint);
  body.appendChild(img);
  if (en.sell !== undefined) {
    const s = document.createElement("div");
    s.className = "mkt-sell";
    s.innerHTML = trHtml`<img src="${UI("topbar_money_icon.png")}">+${en.sell}`;
    body.appendChild(s);
  }
  // XP, so a card's payoff can be judged on level progress and not just gold: a
  // crop's per-harvest award, or what BUYING the item pays out. Zombie crops
  // deliberately don't set it (see the Crops/Zombies entries).
  if (en.xp) {
    const x = document.createElement("div");
    x.className = "mkt-xp";
    x.innerHTML = trHtml`<img src="${UI("topbar_exp_icon.png")}">+${en.xp}`;
    x.title = tr(en.xpHint ?? "Experience");
    body.appendChild(x);
  }
  // Pack size: how many uses the price below buys (Insta-Grow sells 20 at a time).
  if (en.qty !== undefined) {
    const q = document.createElement("div");
    q.className = "mkt-qty";
    q.textContent = trMsg`x${en.qty}`;
    q.title = trMsg`${en.qty} per purchase`;
    body.appendChild(q);
  }
  if (en.timeLabel) {
    const t = document.createElement("div");
    t.className = "mkt-time";
    t.innerHTML = trHtml`<img src="${UI("icon_time.png")}">${tr(en.timeLabel)}`;
    if (en.noInstaGrow) t.appendChild(hud.noInstaGrowMark("card"));
    body.appendChild(t);
  }
  const cost = document.createElement("div");
  cost.className = "mkt-cost";
  const coin = en.brains ? "topbar_brain_icon.png" : "topbar_money_icon.png";
  cost.innerHTML = en.equipped
    ? tr(`✓ Equipped`)
    : en.owned
      ? tr(`Equip`)
    : locked
    ? (en.tierLock ? trMsg`🔒 ${tr(en.tierLock)}` : trMsg`🔒 Lvl ${en.level}`)
    : graveLock
      ? trHtml`🔒 ${tr(en.graveNeeded)} Grave`
      : limitLock
        ? tr(`✓ Owned`)
        : trHtml`${en.cost}<img src="${UI(coin)}">`;
  body.appendChild(cost);

  card.append(hd, body);
  // Life Force: what this object adds to the farm while it is placed. On the card itself
  // (not the stats grid) so every object shows it, trees and decor alike.
  if (en.lifeForce !== undefined) card.appendChild(lifeForceBadge(en.lifeForce));
  // Magnifier: a small "what is this?" button. Zombies open their inspect card;
  // everything else pops the description parchment. Present even on locked cards so
  // players can study an item — or a zombie's stats — before they unlock it.
  if (en.inspect) {
    card.appendChild(magnifierButton(
      trMsg`See ${tr(en.name)}'s card`, "See this zombie's card", en.inspect));
  } else if (en.description || en.credit) {
    // A credited item may have no description at all (decor never does), so the
    // label asks about the item rather than about what it does.
    card.appendChild(en.description
      ? magnifierButton(trMsg`What does ${tr(en.name)} do?`, "What does this do?",
        () => showItemInfo(hud, en))
      : magnifierButton(trMsg`About ${tr(en.name)}`, "About this item",
        () => showItemInfo(hud, en)));
  }
  if (!en.equipped && !locked && !poor && !graveLock && !limitLock) card.onclick = en.onPick;
  return card;
}

// Small parchment popup describing a Market item, opened from a card's magnifier.
export function showItemInfo(hud: Hud, en: MktEntry) {
  document.querySelector("#hud .info-bg")?.remove();
  const bg = document.createElement("div");
  bg.className = "info-bg";
  const box = document.createElement("div");
  box.className = "info-box";
  const close = document.createElement("button");
  close.className = "info-close";
  const ci = document.createElement("img");
  ci.src = UI("button_close.png");
  close.appendChild(ci);
  close.onclick = () => bg.remove();
  const img = document.createElement("img");
  img.className = "info-img";
  img.src = en.portrait;
  const name = document.createElement("div");
  name.className = "info-name";
  name.textContent = tr(en.name);
  box.append(close, img, name);
  // Decor carries a credit but no blurb; an empty .info-desc would still spend a
  // row of the box's flex gap, so it is only added when there is something in it.
  if (en.description) {
    const desc = document.createElement("div");
    desc.className = "info-desc";
    desc.textContent = tr(en.description);
    box.appendChild(desc);
  }
  // Artist credit for contributed art. Its own line under the blurb rather than
  // appended to it: it is about who drew the thing, not about the thing.
  if (en.credit) {
    const credit = document.createElement("div");
    credit.className = "info-credit";
    credit.textContent = tr(en.credit);
    box.appendChild(credit);
  }
  bg.appendChild(box);
  bindBackdropDismiss(bg, () => bg.remove());
  hud.el.appendChild(bg);
  hud.audio.play("menuClick");
}

// The Market Upgrade tab: for each Farm Size tier, a gold card AND a brains card
// (six cards for three tiers). Tiers are bought in order (30 -> 40 -> 50 -> 60);
// buying either currency's card grows the farm, which makes both of that tier's
// cards read as owned. The cards carry the sizes, so there is no current-size
// banner — only the maxed-out farm still needs a line of its own.
export function renderUpgradeGrid(hud: Hud, grid: HTMLElement, refreshCur: () => void, rerender: () => void) {
  const current = hud.getMapSize ? hud.getMapSize() : 30;
  const maxed = hud.farmUpgrades.every((u) => u.size <= current);
  if (maxed) {
    const status = document.createElement("div");
    status.className = "mkt-upgrade-status";
    status.textContent = tr("Your farm is as big as it gets!");
    grid.appendChild(status);
  }
  // Next buyable tier = smallest size still larger than the current farm.
  const next = hud.farmUpgrades.filter((u) => u.size > current)
    .sort((a, b) => a.size - b.size)[0];
  // Show ONLY that next tier, as a gold card + a brains card side by side.
  // Already-owned smaller farms and not-yet-reachable larger tiers are omitted
  // (when maxed, `next` is undefined and just the status banner shows).
  if (next)
    for (const currency of ["gold", "brains"] as const)
      grid.appendChild(buildUpgradeCard(hud, next, currency, current, next, refreshCur, rerender));
}

export function buildUpgradeCard(hud: Hud, u: FarmSizeUpgrade, currency: "gold" | "brains", current: number, next: FarmSizeUpgrade | undefined, refreshCur: () => void, rerender: () => void): HTMLElement {
  const price = currency === "gold" ? u.gold : u.brains;
  const coin = currency === "gold" ? "topbar_money_icon.png" : "topbar_brain_icon.png";
  const funds = currency === "gold" ? hud.state.gold : hud.state.brains;
  const owned = u.size <= current;
  const isNext = !!next && u.size === next.size;
  const levelOk = hud.state.level >= u.level;
  // Endless's farm size waits on its tier as well as the level (raid/endlessPerks.ts).
  const endlessOk = !u.endlessTier || accountEndlessBestTier() >= u.endlessTier;
  // A quest's farm size waits on that quest being complete (quest/omniFarmer.ts).
  const questOk = !u.quest || !!hud.isQuestComplete?.(u.quest);
  const buyable = isNext && levelOk && endlessOk && questOk && funds >= price; // next tier, this currency affordable
  const locked = !owned && !buyable;

  const card = document.createElement("div");
  card.className = "mkt-card" + (owned ? " owned" : locked ? " locked" : "");

  const hd = document.createElement("div");
  hd.className = "hd";
  hd.textContent = tr(u.name);

  const body = document.createElement("div");
  body.className = "mkt-body";
  const img = document.createElement("img");
  img.loading = "lazy";
  img.decoding = "async";
  img.src = upgradeIcon(u.icon);
  const size = document.createElement("div");
  size.className = "mkt-upgrade-size";
  size.textContent = trMsg`${u.size}×${u.size}`;
  body.append(img, size);

  const cost = document.createElement("div");
  cost.className = "mkt-cost";
  if (owned) {
    cost.textContent = tr("✓ Owned");
  } else if (!endlessOk) {
    cost.innerHTML = trMsg`🔒 Clear Endless Tier ${u.endlessTier}`;
  } else if (!questOk) {
    cost.textContent = trMsg`🔒 Complete ${hud.questTitle?.(u.quest!) ?? tr("its quest")}`;
  } else if (!levelOk) {
    cost.innerHTML = trHtml`🔒 Lvl ${u.level}`;
  } else if (!isNext) {
    cost.innerHTML = trHtml`🔒 Get ${tr(next?.info ?? "previous")} first`;
  } else {
    cost.innerHTML = trHtml`${price.toLocaleString()}<img src="${UI(coin)}">`;
  }
  body.appendChild(cost);

  card.append(hd, body);
  if (buyable)
    card.onclick = async () => {
      if (!await hud.confirmPurchase(`${tr(u.name)} (${u.size}×${u.size})`, price, currency === "brains")) return;
      card.style.pointerEvents = "none";
      if (hud.onBuyUpgrade && await hud.onBuyUpgrade(u.size, currency)) {
        refreshCur();
        rerender();
      } else card.style.pointerEvents = "";
    };
  return card;
}

// The Market Upgrade → Ground tab: one card per ground/climate skin. Grassy is
// the free default; others cost gold and, once bought, can be re-applied for free.
export function renderGroundGrid(hud: Hud, grid: HTMLElement, refreshCur: () => void, rerender: () => void) {
  const current = hud.getClimate ? hud.getClimate() : "grass";
  const status = document.createElement("div");
  status.className = "mkt-upgrade-status";
  const cur = hud.climates.find((c) => c.terrain === current);
  status.innerHTML = trHtml`Current ground <b>${tr(cur?.name ?? "Grassy Ground")}</b>`;
  grid.appendChild(status);
  for (const c of hud.climates) grid.appendChild(buildClimateCard(hud, c, refreshCur, rerender));
}

export function buildClimateCard(hud: Hud, c: ClimateUpgrade, refreshCur: () => void, rerender: () => void): HTMLElement {
  const current = hud.getClimate ? hud.getClimate() : "grass";
  const owned = c.terrain === "grass" || (hud.ownsClimate?.(c.terrain) ?? false);
  const applied = current === c.terrain;
  const levelOk = hud.state.level >= c.level;
  const price = c.gold;
  const buyable = !owned && levelOk && hud.state.gold >= price;
  const locked = !owned && !buyable;

  const card = document.createElement("div");
  card.className = "mkt-card" + (applied ? " owned" : locked ? " locked" : "");

  const hd = document.createElement("div");
  hd.className = "hd";
  hd.textContent = tr(c.name);

  const body = document.createElement("div");
  body.className = "mkt-body";
  // Preview = the actual iso ground tile (always present under /assets/ground).
  const img = document.createElement("img");
  img.loading = "lazy";
  img.decoding = "async";
  img.src = `${BASE}assets/ground/${c.terrain}_0.png`;
  img.style.width = "72px";
  img.style.imageRendering = "pixelated";
  body.appendChild(img);

  const cost = document.createElement("div");
  cost.className = "mkt-cost";
  if (applied) {
    cost.textContent = tr("✓ In Use");
  } else if (owned) {
    cost.textContent = tr("Apply");
  } else if (!levelOk) {
    cost.innerHTML = trHtml`🔒 Lvl ${c.level}`;
  } else {
    cost.innerHTML = trHtml`${price.toLocaleString()}<img src="${UI("topbar_money_icon.png")}">`;
  }
  body.appendChild(cost);

  card.append(hd, body);
  if (applied) {
    // no-op: already the active ground
  } else if (owned) {
    card.onclick = () => { hud.onApplyClimate?.(c); refreshCur(); rerender(); };
  } else if (buyable) {
    card.onclick = async () => {
      if (!await hud.confirmPurchase(c.name, price)) return;
      card.style.pointerEvents = "none";
      if (hud.onBuyClimate && await hud.onBuyClimate(c)) { refreshCur(); rerender(); }
      else card.style.pointerEvents = "";
    };
  }
  return card;
}
