// The Zombies menu (right bar) and the zombie inspect-card cluster, extracted
// from the Hud class: these functions take the Hud instance and render into it,
// exactly as the former methods did. The menu now has two tabs:
//   • My Zombies — the owned roster, every unit as its full inspect card.
//   • Zombie Almanac — the collection: one entry per obtainable species, shown
//     as a silhouette until one has been obtained (any acquisition counts).
// The inspect-card builders are also used by the Mausoleum grid and the Black
// Market listing views, which stay in hud.ts and import them from here.
import { html as trHtml, msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { markPrimary, openModal } from "../Modal";
import { onFirstVisible } from "../onFirstVisible";
import { hudPx } from "../uiScale";
import type { AlmanacEntryView, MenuCard, ZombieInfo } from "../hudTypes";
import { FAVORITE_LOCK_TEXT, favoriteStar } from "../favoriteStar";
import { zombieSellValue } from "../../economy";
import { BLACK_MARKET_MIN_LEVEL } from "../../blackMarketRules";
import { MAX_ZOMBIE_NAME_LENGTH, RosterEntry } from "../../zombie/types";
import { mutationBonus } from "../../zombie/mutations";
import {
  STATS, veterancy, STAT_TILE, VALUE_FILL, VALUE_END, ABILITY_FRAME, MUTATION_FRAME,
  ABILITY_POOL, unitAbilityAt, MAX_ABILITY_TIER,
} from "../../zombie/traits";
import { abilitySlotRequirement } from "../../lifeForce";
import { mutationEntries, mutationTipText } from "../../zombie/mutationDisplay";
import {
  isMutationHidden, pruneMutationVisibility, setMutationHidden, visibleMutations,
} from "../../zombie/mutationVisibility";
import { statBreakdown, withFarmerBonuses } from "../../zombie/statDisplay";
import { classTierRank } from "../../zombie/taxonomy";
import type { AlmanacGuideTopic } from "../../zombie/almanacGuide";
import { statEffectText, type MutationAlmanacEntry } from "../../zombie/mutationAlmanac";
import { SLOTS } from "../../zombie/mutations";
import { sortZombies } from "../../zombie/rosterSort";
import {
  applyRosterView, decodeRosterView, groupLabel, DEFAULT_ROSTER_VIEW, detailPicker, encodeRosterView, isNarrowing,
  rosterModes, settleRosterView, viewFromSort, viewOrdering, type RosterView, type ViewableZombie,
} from "../../zombie/rosterView";
import { getZombieSort, setZombieSort } from "../../prefs";
import { keepScroll, recall, recallOneOf, remember } from "../viewState";

// A closeable modal: the zombie's trading-card (portrait, name board, veterancy /
// type / invasions) on the LEFT, and its stats (icon row) over abilities (icon
// row) on the RIGHT. Tapping a stat or ability icon shows a small tooltip that
// any further interaction dismisses.
/** Build the inspect "card" (trading card + stats + abilities) for one zombie.
 *  Stat/ability tooltips attach to the modal backdrop so a scrolling panel
 *  cannot clip them. Shared by the single-zombie modal and the Zombies list. */
export function buildZombieCard(hud: Hud, info: ZombieInfo, host: HTMLElement): HTMLElement {
  // --- tooltip: one small popup at a time; any interaction dismisses it ---
  let tip: HTMLElement | null = null;
  const closeTip = () => { tip?.remove(); tip = null; };
  const showTip = (anchor: HTMLElement, title: string, body: string) => {
    closeTip();
    tip = document.createElement("div");
    tip.className = "ztip";
    tip.innerHTML = trHtml`<b>${tr(title)}</b><span>${body}</span>`;
    // On compact layouts the panel itself scrolls. Put the popup beside the
    // panel in its full-viewport backdrop so it can extend beyond the card.
    const portal = host.parentElement ?? host;
    portal.appendChild(tip);
    const ar = anchor.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const edge = 8;
    const gap = 8;
    const halfWidth = tipRect.width / 2;
    const anchorCenter = ar.left + ar.width / 2;
    const left = Math.min(
      window.innerWidth - edge - halfWidth,
      Math.max(edge + halfWidth, anchorCenter)
    );
    // Screen coordinates in, HUD pixels out (the UI Scale setting zooms the HUD).
    tip.style.left = `${hudPx(left)}px`;

    // Prefer the familiar above-anchor position, but flip below when needed.
    // If neither side alone is tall enough, detach just enough from the anchor
    // to keep the whole popup inside the viewport.
    const roomAbove = ar.top - gap - edge;
    const roomBelow = window.innerHeight - ar.bottom - gap - edge;
    const below = roomAbove < tipRect.height;
    tip.classList.toggle("below", below);
    if (!below) {
      tip.style.top = `${hudPx(ar.top - gap)}px`;
    } else if (roomBelow >= tipRect.height) {
      tip.style.top = `${hudPx(ar.bottom + gap)}px`;
    } else {
      tip.style.top = `${hudPx(Math.max(edge, window.innerHeight - edge - tipRect.height))}px`;
    }
    // The NEXT pointer-down anywhere closes it (this click's down already fired).
    document.addEventListener("pointerdown", closeTip, { capture: true, once: true });
  };

  const wrap = document.createElement("div");
  wrap.className = "zdetail";

  // ---- LEFT: the card ----
  const card = document.createElement("div");
  card.className = "zcard";
  const nailL = document.createElement("span");
  nailL.className = "zcard-nail tl";
  const nailR = document.createElement("span");
  nailR.className = "zcard-nail tr";
  const board = document.createElement("div");
  board.className = "zcard-board";
  board.textContent = info.name;
  card.append(nailL, nailR, board);
  if (info.id && hud.onZombieRename) {
    board.classList.add("renameable");
    board.title = tr("Click to rename");
    board.tabIndex = 0;
    const edit = () => {
      if (!board.isConnected) return;
      const input = document.createElement("input");
      input.className = "zcard-name-input";
      input.value = info.name;
      input.maxLength = MAX_ZOMBIE_NAME_LENGTH;
      board.replaceWith(input);
      let active = true;
      const cancel = () => {
        if (!active) return;
        active = false;
        input.replaceWith(board);
      };
      const commit = () => {
        if (!active) return;
        active = false;
        const renamed = hud.onZombieRename?.(info.id!, input.value);
        if (renamed) info.name = renamed;
        board.textContent = info.name;
        input.replaceWith(board);
      };
      input.onkeydown = (event) => {
        if (event.key === "Enter") { event.preventDefault(); commit(); }
        else if (event.key === "Escape") { event.preventDefault(); cancel(); }
      };
      input.onblur = commit;
      input.focus();
      input.select();
    };
    board.onclick = edit;
    board.onkeydown = (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); edit(); }
    };
  }
  const port = document.createElement("div");
  port.className = "zcard-port";
  port.style.backgroundImage = `url(${info.portrait})`;
  if (info.id) port.appendChild(favoriteStar(hud, { id: info.id, name: info.name }, "tr"));
  // Use the static catalog portrait immediately, then replace it with the cached
  // individual rig once its mutation-aware render is available. Drawn with the
  // mutations this zombie's own toggles leave visible, so the picture answers the
  // toggles directly.
  const paintPortrait = () => {
    void hud.zombieMutationPortraitOf?.(
      info.key, visibleMutations(info.id, info.mutation), info.color, () => port.isConnected,
    )
      .then((portrait) => {
        if (port.isConnected) port.style.backgroundImage = `url(${portrait})`;
      })
      .catch(() => { /* retain the static species portrait if extraction fails */ });
  };
  // Deferred until on screen — "My Zombies" stacks one of these cards per owned unit.
  if (hud.zombieMutationPortraitOf) onFirstVisible(port, paintPortrait);
  const meta = document.createElement("div");
  meta.className = "zcard-meta";
  meta.innerHTML =
    trHtml`<div class="zvet">${tr(veterancy(info.invasions))}</div><div class="ztype">${tr(info.typeName)}</div><div class="zinv">Invasions: ${info.invasions}</div>`;
  card.append(port, meta);

  // ---- RIGHT: stats (top) + abilities (bottom), both horizontal ----
  const right = document.createElement("div");
  right.className = "zright";

  const statsHdr = document.createElement("div");
  statsHdr.className = "zsec-h";
  statsHdr.textContent = tr("Stats");
  const statsRow = document.createElement("div");
  statsRow.className = "zrow zstats";
  // Each tile shows the stat's 0–100 bar with EVERY always-on bonus folded in
  // (mutation + veterancy + the zombie's own passive stat abilities); hovering opens
  // the per-modifier breakdown. See zombie/statDisplay.statBreakdown.
  const slotUnlocked = (slot: number) => hud.state.abilitySlotUnlocked(slot);
  // Which stats a mutation is boosting — those tiles render green (permanent species bonus).
  const mutBonus = mutationBonus(info.mutation, info.key);
  for (const s of STATS) {
    const bd = statBreakdown(info, s.key, slotUnlocked);
    const boosted = ((mutBonus as Record<string, number>)[s.key] ?? 0) > 0;
    const cell = document.createElement("button");
    cell.className = "zstat";
    cell.innerHTML =
      trHtml`<span class="zstat-tile" style="background-image:url(${STAT_TILE})"><img src="${s.icon}" alt=""></span><span class="zstat-val${boosted ? " boosted" : ""}" style="background-image:url(${VALUE_END}),url(${VALUE_FILL})">${bd.total}</span>`;
    cell.onclick = (e) => {
      e.stopPropagation();
      // desc, then Base → each modifier (dim if +0) → Total, as aligned rows.
      const rows = [trHtml`<span class="zbd-row"><span>Base</span><span>${bd.base}</span></span>`]
        .concat(
          bd.lines.map(
            (l) =>
              trHtml`<span class="zbd-row${l.zero ? " zbd-zero" : ""}"><span>${tr(l.label)}</span><span>${l.amount}</span></span>`
          )
        )
        .concat(trHtml`<span class="zbd-row zbd-total"><span>Total</span><span>${bd.total}</span></span>`)
        .join("");
      showTip(cell, s.label, trHtml`${tr(s.desc)}<span class="zbd">${rows}</span>`);
    };
    statsRow.appendChild(cell);
  }

  // ---- mutations: one framed icon per mutation this zombie carries ----
  // Only the boosted (green) stat tiles used to hint at these, which never said WHICH
  // mutations they were — the thing you need before pairing the zombie in the Pot.
  // Unmutated zombies (most of them) show no section at all rather than an empty row.
  const mutations = mutationEntries(info);
  const mutHdr = document.createElement("div");
  mutHdr.className = "zsec-h";
  mutHdr.textContent = mutations.length > 1 ? trMsg`Mutations (${mutations.length}/5)` : tr("Mutation");
  const mutRow = document.createElement("div");
  mutRow.className = "zrow zmuts";
  // An owned zombie can also be told which of its mutations to WEAR. The eye badge
  // on each tile hides that one vegetable on this zombie alone — the mask, and so
  // every stat and every slot it occupies, is untouched. Cards without an id (a
  // Market preview, an Almanac entry) have no unit to remember a choice against,
  // so they show the row without badges.
  const canHide = Boolean(info.id);
  for (const mutation of mutations) {
    const slot = document.createElement("div");
    slot.className = "zmut-slot";
    const cell = document.createElement("button");
    cell.className = "zmut";
    cell.style.backgroundImage = `url(${MUTATION_FRAME})`;
    cell.title = tr(mutation.name); // the name is a tap away, like the stat/ability tiles
    cell.innerHTML = trHtml`<img src="${mutation.icon}" alt="${tr(mutation.name)}">`;
    cell.onclick = (e) => {
      e.stopPropagation();
      showTip(cell, mutation.name, mutationTipText(mutation));
    };
    slot.appendChild(cell);
    if (canHide) {
      const eye = document.createElement("button");
      eye.className = "zmut-vis";
      const paint = () => {
        const hidden = isMutationHidden(info.id, mutation.bit);
        cell.classList.toggle("mut-off", hidden);
        eye.classList.toggle("off", hidden);
        eye.textContent = hidden ? "🚫" : "👁";
        eye.setAttribute("aria-pressed", String(!hidden));
        eye.title = hidden
          ? trMsg`Show ${tr(mutation.name)} on ${info.name}`
          : trMsg`Hide ${tr(mutation.name)} on ${info.name}`;
        eye.setAttribute("aria-label", tr(eye.title));
      };
      paint();
      eye.onclick = (e) => {
        e.stopPropagation();
        setMutationHidden(info.id!, mutation.bit, !isMutationHidden(info.id, mutation.bit));
        paint();
        // The card's own picture answers immediately; the farm rig (and the Army
        // screen behind it) is reassembled by the host.
        if (hud.zombieMutationPortraitOf) paintPortrait();
        hud.onZombieAppearanceChanged?.(info.id!);
      };
      slot.appendChild(eye);
    }
    mutRow.appendChild(slot);
  }

  const abilHdr = document.createElement("div");
  abilHdr.className = "zsec-h";
  abilHdr.textContent = tr("Abilities");
  const abilRow = document.createElement("div");
  abilRow.className = "zrow zabils";
  // A zombie shows its GROUP's one ability per tier, for tiers 1..(colour-class
  // rank): Green=t1, Blue=t1-2, Red=t1-3, Silver+ = t1-4 (so never more than 4).
  // An ability that's been unlocked shows the real icon; still-locked ones show a
  // padlock naming the Life Force the farm needs. Some groups (Small) have no ability at low tiers, so
  // their abilities only appear on higher-class units.
  const rank = Math.min(MAX_ABILITY_TIER, classTierRank(info.className));
  for (let t = 1; t <= rank; t++) {
    const key = unitAbilityAt(info.key, info.group, t);
    if (!key) continue; // no ability at this tier for this unit
    const meta = ABILITY_POOL[key];
    if (!meta) continue;
    const cell = document.createElement("button");
    cell.style.backgroundImage = `url(${ABILITY_FRAME})`;
    if (hud.state.abilitySlotUnlocked(t)) {
      cell.className = "zabil";
      cell.innerHTML = trHtml`<img src="${meta.icon}" alt="">`;
      cell.onclick = (e) => {
        e.stopPropagation();
        // Skip the effect line when it just repeats the name (stat buffs).
        const body = meta.effect && meta.effect !== meta.label
          ? trHtml`<span class="zeff">${tr(meta.effect)}</span> ${tr(meta.desc)}`
          : tr(meta.desc);
        showTip(cell, meta.label, body);
      };
    } else {
      cell.className = "zabil locked";
      cell.innerHTML = trHtml`<span class="zlock">🔒</span>`;
      // The gate is the SLOT's Life Force level (slot t works from level t), not the
      // ability's own tier: a named special's higher-tier move in a lower slot unlocks
      // with that slot. GameState.abilitySlotUnlocked keys off the same.
      const need = abilitySlotRequirement(t);
      cell.onclick = (e) => {
        e.stopPropagation();
        showTip(cell, meta.label,
          `Needs ${need} Life Force (level ${t}) to unlock. Your farm has ${hud.state.lifeForce}. `
          + "Place decorations to raise it.");
      };
    }
    abilRow.appendChild(cell);
  }
  if (!abilRow.childElementCount) {
    const none = document.createElement("div");
    none.className = "zabil-none";
    none.textContent = tr("No abilities at this rank.");
    abilRow.appendChild(none);
  }

  right.append(statsHdr, statsRow);
  if (mutations.length) right.append(mutHdr, mutRow);
  right.append(abilHdr, abilRow);
  wrap.append(card, right);
  return wrap;
}

export function openZombieInfo(hud: Hud, info: ZombieInfo, refresh?: () => void) {
  const { panel, close } = openModal({ host: hud.el, panelClass: "zpanel" });

  const wrap = buildZombieCard(hud, info, panel);
  panel.append(wrap);
  if (info.id) panel.appendChild(buildZombieActions(hud, info, close, refresh));
}

function buildZombieActions(hud: Hud, info: ZombieInfo, close: () => void, refresh?: () => void): HTMLElement {
  const btns = document.createElement("div");
  btns.className = "zbtns";
  const mk = (label: string, cls: string, enabled: boolean, fn: () => void | Promise<void>, reopen = true) => {
    const button = document.createElement("button");
    button.className = `zbtn ${cls}`;
    button.textContent = tr(label);
    button.disabled = !enabled;
    button.onclick = async () => {
      button.disabled = true;
      close();
      await fn();
      if (reopen) refresh?.();
    };
    return button;
  };
  if (info.stored) {
    const canDeploy = hud.canDeployZombie ? hud.canDeployZombie() : true;
    btns.appendChild(mk(canDeploy ? "Deploy to farm" : "Farm full", "deploy", canDeploy,
      () => hud.onZombieDeploy?.(info.id!)));
  } else {
    const canStore = hud.canStoreZombies ? hud.canStoreZombies() : true;
    btns.appendChild(mk("Locate", "locate", true, () => hud.onZombieLocate?.(info.id!), false));
    btns.appendChild(mk(canStore ? "Store" : "Need Mausoleum", "store", canStore,
      () => hud.onZombieStore?.(info.id!)));
  }
  const value = zombieSellValue(
    hud.zombieBaseCost?.(info.key) ?? 0,
    hud.zombieCostsBrains?.(info.key) ?? false
  );
  const sell = document.createElement("button");
  sell.className = "zbtn sell";
  sell.textContent = tr("Sell");
  sell.onclick = () => {
    close();
    openZombieSellChoices(hud, info, value, refresh);
  };
  btns.appendChild(sell);
  return btns;
}

function openZombieSellChoices(hud: Hud, info: ZombieInfo, value: number, refresh?: () => void) {
  if (!hud.socialOnline?.()) { confirmSellZombie(hud, info, value, refresh); return; }
  // The market's level floor is enforced by the Worker on every post, so a farm below
  // it can only sell for gold — skip straight to that rather than offering a choice
  // the server would refuse.
  if ((hud.getPlayerLevel?.() ?? 0) < BLACK_MARKET_MIN_LEVEL) {
    confirmSellZombie(hud, info, value, refresh);
    return;
  }
  const { panel, close } = openModal({ host: hud.el, panelClass: "confirm-panel", title: tr("Sell this zombie") });
  const message = document.createElement("p");
  message.className = "confirm-msg";
  message.textContent = tr("Sell immediately for gold, or create a Black Market post for brains.");
  const actions = document.createElement("div");
  actions.className = "zbtns";
  const gold = document.createElement("button");
  gold.className = "zbtn sell";
  gold.textContent = trMsg`Sell now +${value}g`;
  gold.onclick = () => { close(); confirmSellZombie(hud, info, value, refresh); };
  const market = document.createElement("button");
  market.className = "zbtn deploy";
  market.textContent = tr("Sell on Black Market");
  market.onclick = () => { close(); hud.openBlackMarket("SELL_ZOMBIE", info.id); };
  if (hud.isZombieFavorite?.(info.id!)) {
    market.disabled = true;
    message.textContent = trMsg`${info.name} is a favorite, so it can't go on the Black Market. Tap its star first to allow that.`;
    market.title = tr(FAVORITE_LOCK_TEXT);
  }
  actions.append(gold, market);
  panel.append(message, actions);
}

// Confirmation window for selling a zombie. Names the unit, shows the gold it
// fetches, and warns that the sale is permanent — so a valuable zombie is not
// sold by a single stray tap. Confirm sells; Cancel backs out to the roster.
function confirmSellZombie(hud: Hud, info: ZombieInfo, value: number, refresh?: () => void) {
  const { panel, close } = openModal({ host: hud.el, panelClass: "confirm-panel", title: tr("Sell this zombie?") });

  const por = document.createElement("div");
  por.className = "obj-por";
  if (info.portrait) por.style.backgroundImage = `url(${info.portrait})`;
  const msg = document.createElement("p");
  msg.className = "confirm-msg";
  msg.append(tr("Sell "));
  const zombieName = document.createElement("b"); zombieName.textContent = info.name;
  const valueText = document.createElement("b"); valueText.textContent = trMsg`+${value}g`;
  msg.append(zombieName, trMsg` (${tr(info.typeName)}) for `, valueText, "?", document.createElement("br"));
  const warning = document.createElement("span");
  warning.className = "confirm-warn";
  warning.textContent = tr("This is permanent — the zombie is gone for good.");
  msg.appendChild(warning);

  const btns = document.createElement("div");
  btns.className = "zbtns";
  const cancel = document.createElement("button");
  cancel.className = "zbtn locate";
  cancel.textContent = tr("Cancel");
  cancel.onclick = () => close();
  const confirm = document.createElement("button");
  confirm.className = "zbtn sell";
  confirm.textContent = trMsg`Sell +${value}g`;
  markPrimary(confirm); // Enter confirms this already-explicit sale
  confirm.onclick = async () => {
    confirm.disabled = true;
    close();
    await hud.onZombieSell?.(info.id!);
    refresh?.();
  };
  btns.append(cancel, confirm);

  panel.append(por, msg, btns);
}

/** Preview the inspect card for a catalog species the player does not own yet —
 *  opened by the magnifier on a Market or plant-menu gravestone so its stats and
 *  abilities can be read BEFORE buying. Same card the roster and Black Market
 *  listings use, built from catalog data: no veterancy (nothing has fought yet),
 *  and any guaranteed catalog mutation folded in exactly as the unit dug up will
 *  carry it. Stats include the player's own farmer bonuses, matching the Black
 *  Market's inspect — the numbers are what THIS farm would field.
 *
 *  Only the mutation blurb is printed under the card. Price, grow time and the
 *  unlock gate are on the gravestone the magnifier was tapped on, and repeating
 *  them here just made the card end in things the player had already read. */
export function openCatalogZombieCard(hud: Hud, card: MenuCard) {
  const zombie = card.zombie;
  if (!zombie) return;
  const bonus = mutationBonus(zombie.mutation, card.cfg.key);
  const info: ZombieInfo = withFarmerBonuses({
    name: card.name, typeName: card.name, key: card.cfg.key,
    group: zombie.group, className: zombie.className, classColor: zombie.classColor,
    str: zombie.str + bonus.str,
    dex: zombie.dex + bonus.dex,
    con: zombie.con + bonus.con,
    focus: zombie.focus, mutation: zombie.mutation, invasions: 0,
    portrait: card.portrait,
  }, hud.farmerStatMults());
  const { panel } = openModal({
    host: hud.el, bgClass: "zpreview-bg", panelClass: "zpanel", replaceSelector: ".zpreview-bg",
  });
  panel.appendChild(buildZombieCard(hud, info, panel));
  if (card.description) {
    const note = document.createElement("p");
    note.className = "alm-hint";
    note.textContent = tr(card.description);
    panel.appendChild(note);
  }
}

/** Convert a roster entry into the inspectable ZombieInfo shape. */
export function rosterInfo(hud: Hud, z: RosterEntry): ZombieInfo {
  return withFarmerBonuses({
    name: z.name, typeName: z.typeName, key: z.key, group: z.group,
    className: z.className, classColor: z.classColor,
    str: z.str, dex: z.dex, con: z.con, focus: z.focus, mutation: z.mutation,
    invasions: z.invasions,
    portrait: hud.zombiePortraitOf ? hud.zombiePortraitOf(z.key) : "",
    color: z.color,
    id: z.id, stored: z.stored,
  }, hud.farmerStatMults());
}

/** A compact framed roster tile (portrait + name + class pill). Used by the
 *  Mausoleum grid and the Almanac collection. */
export function buildRosterCard(
  hud: Hud, z: RosterEntry, onClick: () => void, opts: { details?: boolean } = {},
): HTMLElement {
  const card = document.createElement("div");
  card.className = opts.details ? "zr-card zr-card-detail" : "zr-card";
  const por = document.createElement("div");
  por.className = "zr-por"; // framed slot (matches the storage-shed item tiles)
  const portrait = hud.zombiePortraitOf ? hud.zombiePortraitOf(z.key) : "";
  const pim = document.createElement("img");
  pim.className = "zr-por-img";
  if (portrait) pim.src = portrait;
  por.appendChild(pim);
  card.appendChild(favoriteStar(hud, z));
  // Show the SAME rig the inspect card shows: the static species portrait first,
  // replaced by this individual's mutation-aware render once it is available. The
  // Mausoleum grid used to keep the species art, so a stored mutant looked plain.
  // Deferred until the tile scrolls in: a full Mausoleum builds dozens of these at
  // once, and each render is a blocking GPU readback.
  if (hud.zombieMutationPortraitOf) {
    onFirstVisible(pim, () => {
      void hud.zombieMutationPortraitOf?.(
        z.key, visibleMutations(z.id, z.mutation), z.color, () => pim.isConnected,
      )
        .then((mutated) => { if (pim.isConnected) pim.src = mutated; })
        .catch(() => { /* retain the static species portrait */ });
    });
  }
  const name = document.createElement("div");
  name.className = "zr-name";
  name.textContent = z.name;
  const cls = document.createElement("span");
  cls.className = "zr-cls";
  cls.textContent = tr(z.className);
  cls.style.background = z.classColor;
  if (!opts.details) {
    card.append(por, name, cls);
    card.onclick = onClick;
    return card;
  }
  // Detailed tile (the Mausoleum): what the inspect card would tell you, at a glance —
  // species and colour class, the four stats as the card shows them (farmer bonuses
  // and all, green where a mutation boosts them), and one icon per mutation.
  const tags = document.createElement("div");
  tags.className = "zr-tags";
  const species = document.createElement("span");
  species.className = "zr-species";
  species.textContent = tr(groupLabel(z.group));
  tags.append(species, cls);
  const info = rosterInfo(hud, z);
  const stats = document.createElement("div");
  stats.className = "zr-stats";
  const boost = mutationBonus(info.mutation, info.key) as Record<string, number>;
  for (const s of STATS) {
    const total = statBreakdown(info, s.key, (slot) => hud.state.abilitySlotUnlocked(slot)).total;
    const stat = document.createElement("span");
    stat.className = `zr-stat${(boost[s.key] ?? 0) > 0 ? " boosted" : ""}`;
    stat.title = tr(s.label);
    stat.innerHTML = `<img src="${s.icon}" alt="${tr(s.label)}">${total}`;
    stats.appendChild(stat);
  }
  card.append(por, name, tags, stats);
  const mutations = mutationEntries(info);
  if (mutations.length) {
    const muts = document.createElement("div");
    muts.className = "zr-muts";
    for (const m of mutations) {
      const icon = document.createElement("img");
      icon.src = m.icon;
      icon.alt = tr(m.name);
      icon.title = tr(m.name);
      muts.appendChild(icon);
    }
    card.appendChild(muts);
  }
  card.onclick = onClick;
  return card;
}

export type ZombiesPanelTab = "roster" | "almanac" | "mutations";

/** The view a roster panel last used this session (viewState: survives a reload in
 *  the same tab, starts clean in a new one), settled against the rows it will show
 *  now. With no session view, `fallback` (My Zombies: the device's saved order).
 *  A pick that HIDES zombies is deliberately never a device pref: one that silently
 *  came back days later would read as lost zombies. */
export function recallRosterView(
  key: string, rows: readonly ViewableZombie[], opts: { location?: boolean; fallback?: RosterView } = {},
): RosterView {
  return settleRosterView(rows, decodeRosterView(recall(key)) ?? opts.fallback ?? DEFAULT_ROSTER_VIEW, opts);
}

/** `rows` as `view` shows them: filtered, grouped, then ordered by the stat or name
 *  it asks for. Orders by the INSPECT views, not the raw roster: those carry the
 *  farmer's strength/life multipliers, so the list ranks by the number each card shows. */
export function viewRoster(hud: Hud, rows: readonly RosterEntry[], view: RosterView): RosterEntry[] {
  const shown = applyRosterView(rows, view);
  const order = viewOrdering(view);
  if (!order) return shown;
  const infos = shown.map((entry) => ({ ...rosterInfo(hud, entry), entry }));
  return sortZombies(infos, order, (slot) => hud.state.abilitySlotUnlocked(slot)).map((i) => i.entry);
}

/** "Sort by" + its detail pick, shared by My Zombies and the Mausoleum. The detail
 *  pick appears only for a choice that has details. With `location`, the Farm /
 *  Mausoleum choice is offered (My Zombies: the Mausoleum lists stored zombies
 *  only). `onChange` receives the settled view; the caller remembers it and re-renders. */
export function buildRosterViewBar(
  rows: readonly ViewableZombie[],
  view: RosterView,
  onChange: (next: RosterView) => void,
  opts: { location?: boolean } = {},
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "zl-filters";
  const settle = (next: RosterView) => onChange(settleRosterView(rows, next, opts));

  const modeWrap = document.createElement("label");
  modeWrap.className = "zl-sort";
  modeWrap.append(tr("Sort by"));
  const mode = document.createElement("select");
  mode.className = "prof-input zl-sort-select";
  mode.setAttribute("aria-label", tr("Sort zombies by"));
  for (const m of rosterModes(opts)) {
    const item = new Option(tr(m.label), m.id);
    item.selected = m.id === view.mode;
    mode.appendChild(item);
  }
  // A new choice starts on its first detail (Stats → Damage, the rest → grouped).
  mode.onchange = () => settle({ mode: mode.value as RosterView["mode"], detail: "" });
  modeWrap.appendChild(mode);
  bar.appendChild(modeWrap);

  const picker = detailPicker(rows, view.mode);
  if (picker) {
    const detail = document.createElement("select");
    detail.className = "prof-input zl-sort-select zl-detail-select";
    detail.setAttribute("aria-label", trMsg`Choose ${view.mode === "location" ? tr("farm or Mausoleum") : view.mode}`);
    if (picker.allLabel !== undefined) detail.append(new Option(picker.allLabel, ""));
    let section: HTMLOptGroupElement | null = null;
    for (const o of picker.options) {
      const item = new Option(o.count === undefined ? tr(o.label) : `${tr(o.label)} (${o.count})`, o.value);
      item.selected = o.value === view.detail;
      // Leave a choice that would show nothing visible but unpickable.
      item.disabled = o.count === 0 && o.value !== view.detail;
      if (o.section) {
        if (section?.label !== o.section) {
          section = document.createElement("optgroup");
          section.label = o.section;
          detail.appendChild(section);
        }
        section.appendChild(item);
      } else {
        section = null;
        detail.appendChild(item);
      }
    }
    detail.onchange = () => settle({ mode: view.mode, detail: detail.value });
    bar.appendChild(detail);
  }

  if (isNarrowing(view)) {
    const clear = document.createElement("button");
    clear.className = "zl-filter-clear";
    clear.textContent = tr("Show all");
    clear.onclick = () => settle({ mode: view.mode, detail: "" });
    bar.appendChild(clear);
  }
  return bar;
}

// The "Zombies" tab (right bar): "My Zombies" lists every owned zombie as its
// full inspect card (the same one shown when tapping a zombie); the "Zombie
// Almanac" is the species collection, in three groups — Normal, Special, Epic.
// `initialTab` is a deliberate destination (reopening after a zombie action);
// opening with no argument returns to whichever tab was last read.
export function openZombiesPanel(hud: Hud, initialTab?: ZombiesPanelTab) {
  // position:relative host (zl-panel) for card tooltips
  const { panel, close } = openModal({
    host: hud.el, bgClass: "zl-bg", panelClass: "zl-panel", replaceSelector: ".zl-bg",
  });

  const head = document.createElement("div");
  head.className = "zr-head";
  // Reuse the Market's screen-toggle look for the two tabs.
  const tabs = document.createElement("div");
  tabs.className = "pm-screens zl-tabs";
  const body = document.createElement("div");
  body.className = "zl-list";
  panel.append(head, tabs, body);

  const tabButtons: Record<ZombiesPanelTab, HTMLButtonElement> = {} as never;
  const show = (tab: ZombiesPanelTab) => {
    (Object.keys(tabButtons) as ZombiesPanelTab[]).forEach((key) =>
      tabButtons[key].classList.toggle("sel", key === tab));
    body.innerHTML = "";
    remember("zombies.tab", tab);
    if (tab === "roster") renderRoster();
    else if (tab === "mutations") renderMutations();
    else renderAlmanac();
    // Both lists are long, and both are rebuilt by ordinary actions (a sale, a
    // deploy, opening an Almanac entry), so each keeps its own place.
    keepScroll(body, `zombies.scroll.${tab}`);
  };
  const mkTab = (tab: ZombiesPanelTab, label: string) => {
    const b = document.createElement("button");
    b.className = "pm-screen";
    b.textContent = tr(label);
    b.onclick = () => show(tab);
    tabButtons[tab] = b;
    tabs.appendChild(b);
  };
  mkTab("roster", "My Zombies");
  mkTab("almanac", "Zombie Almanac");
  mkTab("mutations", "Mutations");

  const ROSTER_VIEW_KEY = "zombies.view.roster";

  const renderRoster = () => {
    // Show the complete owned roster here as a safety net for earned zombies. A boss
    // reward sent to storage remains visible and deployable even before the player
    // opens (or has room in) the physical Mausoleum panel.
    const roster = hud.getRoster ? hud.getRoster() : [];
    // The complete owned roster is in hand exactly here, so this is where the
    // per-zombie mutation toggles shed the entries of zombies that are gone (ids
    // are reissued, so a stale one would dress the next zombie grown).
    pruneMutationVisibility(roster.map((z) => z.id));
    const onFarm = roster.filter((r) => !r.stored).length;
    const stored = roster.length - onFarm;
    const view = recallRosterView(ROSTER_VIEW_KEY, roster,
      { location: true, fallback: viewFromSort(getZombieSort()) });
    const shown = viewRoster(hud, roster, view);
    head.innerHTML = "";
    const title = document.createElement("h2");
    title.textContent = tr("Your Zombies");
    const cnt = document.createElement("span");
    cnt.className = "zr-total";
    cnt.textContent = view.mode === "location" && view.detail === "stored"
      ? trMsg`${stored} in Mausoleum · ${onFarm} on farm`
      : trMsg`${onFarm} on farm${stored ? trMsg` · ${stored} in Mausoleum` : ""}`;
    if (isNarrowing(view) && view.mode !== "location") {
      const sub = document.createElement("span");
      sub.className = "zr-sub";
      sub.textContent = trMsg` · ${shown.length} shown`;
      cnt.appendChild(sub);
    }
    head.append(title, cnt);

    if (!roster.length) {
      const e = document.createElement("div");
      e.className = "zr-empty";
      e.textContent = tr("You do not own any zombies yet.");
      body.appendChild(e);
      return;
    }

    // Only worth showing once there is something to order.
    if (roster.length > 1) {
      head.appendChild(buildRosterViewBar(roster, view, (next) => {
        remember(ROSTER_VIEW_KEY, encodeRosterView(next));
        // A pure ordering is also this device's default for next time.
        const order = isNarrowing(next) ? null : next.mode === "default" ? "default" : viewOrdering(next);
        if (order) setZombieSort(order);
        // A new view is a new list: go back to the top of it deliberately.
        remember("zombies.scroll.roster", 0);
        show("roster");
      }, { location: true }));
    }

    for (const entry of shown) {
      const info = rosterInfo(hud, entry);
      const row = document.createElement("div");
      // Use the exact same panel/card composition as the single-zombie modal;
      // the Zombies menu only adds the vertically scrolling list around it.
      // Stored zombies get their own tint and ribbon, so a mixed list reads at a
      // glance as two kinds of zombie, not one.
      row.className = `panel zpanel zl-row${info.stored ? " zl-row-stored" : ""}`;
      if (info.stored) {
        const ribbon = document.createElement("div");
        ribbon.className = "zl-row-ribbon";
        ribbon.textContent = tr("In Mausoleum");
        row.appendChild(ribbon);
      }
      row.appendChild(buildZombieCard(hud, info, panel));
      row.appendChild(buildZombieActions(hud, info, close, () => openZombiesPanel(hud, "roster")));
      body.appendChild(row);
    }
  };

  const renderAlmanac = () => {
    const entries = hud.getAlmanac ? hud.getAlmanac() : [];
    const found = entries.filter((entry) => entry.obtained > 0).length;
    head.innerHTML = "";
    const title = document.createElement("h2");
    title.textContent = tr("Zombie Almanac");
    const cnt = document.createElement("span");
    cnt.className = "zr-total";
    cnt.textContent = trMsg`${found} / ${entries.length} discovered`;
    head.append(title, cnt);

    // Field notes sit ABOVE the collection: the three systems that actually hand out
    // the species below (the Pot, Brain Tickets, the Epic events) are what a player
    // staring at a wall of silhouettes needs, and a per-entry hint has no room for
    // them. Chips rather than prose so the grid still starts near the top.
    const topics = hud.getAlmanacGuide ? hud.getAlmanacGuide() : [];
    if (topics.length) {
      const notes = document.createElement("div");
      notes.className = "alm-notes";
      const label = document.createElement("div");
      label.className = "alm-notes-label";
      label.textContent = tr("How to find new zombies");
      notes.appendChild(label);
      for (const topic of topics) {
        const chip = document.createElement("button");
        chip.className = "alm-note";
        const title = document.createElement("b");
        title.textContent = tr(topic.title);
        const blurb = document.createElement("span");
        blurb.textContent = tr(topic.blurb);
        chip.append(title, blurb);
        chip.onclick = () => openAlmanacGuide(hud, topic);
        notes.appendChild(chip);
      }
      body.appendChild(notes);
    }

    const grid = document.createElement("div");
    grid.className = "zr-grid alm-grid";
    body.appendChild(grid);
    // Epic Boss exclusives are their own group even though the catalog files them as
    // "special", so the flag is checked before the category. Entries arrive already
    // sorted into these groups, so a change of heading opens the next section.
    let lastSection = "";
    for (const entry of entries) {
      const section = entry.epic
        ? "Epic"
        : entry.category === "normal" ? "Normal" : entry.category === "mutant" ? "Mutant" : "Special";
      if (section !== lastSection) {
        lastSection = section;
        const header = document.createElement("div");
        header.className = "alm-section";
        header.textContent = tr(section);
        grid.appendChild(header);
      }
      grid.appendChild(buildAlmanacCard(hud, entry));
    }
  };

  // The third tab: the same collection one level down. A mutation is not a creature,
  // so an entry is a mutation drawn ON a zombie — the base Regular of its own tier, so
  // the grid runs Green through Silver exactly as the species one does.
  const renderMutations = () => {
    const entries = hud.getMutationAlmanac ? hud.getMutationAlmanac() : [];
    const found = entries.filter((entry) => entry.obtained > 0).length;
    head.innerHTML = "";
    const title = document.createElement("h2");
    title.textContent = tr("Mutations");
    const cnt = document.createElement("span");
    cnt.className = "zr-total";
    cnt.textContent = trMsg`${found} / ${entries.length} discovered`;
    head.append(title, cnt);

    const note = document.createElement("div");
    note.className = "alm-notes-label mut-note";
    note.textContent = tr("Grown by planting a crop beside a zombie crop");
    body.appendChild(note);

    const grid = document.createElement("div");
    grid.className = "zr-grid alm-grid";
    body.appendChild(grid);
    // Grouped by SLOT rather than tier: one mutation per slot is the rule the whole
    // system turns on, so seeing the five ladders side by side is what tells a player
    // which of two mutations they are actually choosing between.
    let lastSlot = "";
    for (const entry of entries.slice().sort(
      (a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot) || a.tier - b.tier
    )) {
      if (entry.slot !== lastSlot) {
        lastSlot = entry.slot;
        const header = document.createElement("div");
        header.className = "alm-section";
        header.textContent = tr(entry.slotLabel);
        grid.appendChild(header);
      }
      grid.appendChild(buildMutationCard(hud, entry));
    }
  };

  show(initialTab ?? recallOneOf("zombies.tab", ["roster", "almanac", "mutations"] as const, "roster"));
}

// Undiscovered portraits must not expose the real art: a CSS filter only blacks
// out the on-screen pixels, so "Save image" / long-press would still save the
// full-colour PNG. Instead we bake a genuinely black copy through a canvas and
// use that data-URL as the img src — the silhouette IS the image.
const silhouetteCache = new Map<string, Promise<string>>();
function silhouetteOf(url: string): Promise<string> {
  let p = silhouetteCache.get(url);
  if (!p) {
    p = new Promise<string>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        ctx.globalCompositeOperation = "source-in";
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, c.width, c.height);
        resolve(c.toDataURL("image/png"));
      };
      img.onerror = () => reject(new Error(trMsg`portrait load failed: ${url}`));
      img.src = url;
    });
    silhouetteCache.set(url, p);
  }
  return p;
}

/** An <img> showing only the black silhouette of the portrait at `url`. The
 *  real art is never assigned as src, so saving the image saves the shadow. */
function silhouetteImg(url: string): HTMLImageElement {
  const pim = document.createElement("img");
  pim.className = "zr-por-img alm-sil";
  pim.draggable = false;
  if (url) silhouetteOf(url).then((src) => { pim.src = src; }).catch(() => {});
  return pim;
}

/** One Almanac tile: the species portrait (a black silhouette until obtained),
 *  its name, and the lifetime count. Tapping opens the entry detail. */
function buildAlmanacCard(hud: Hud, entry: AlmanacEntryView): HTMLElement {
  const card = document.createElement("div");
  card.className = "zr-card alm-card";
  const por = document.createElement("div");
  por.className = "zr-por";
  let pim: HTMLImageElement;
  if (entry.obtained) {
    pim = document.createElement("img");
    pim.className = "zr-por-img";
    if (entry.portrait) pim.src = entry.portrait;
  } else {
    pim = silhouetteImg(entry.portrait);
  }
  por.appendChild(pim);
  if (entry.obtained) {
    const count = document.createElement("span");
    count.className = "alm-count";
    count.textContent = trMsg`×${entry.obtained}`;
    por.appendChild(count);
  }
  const name = document.createElement("div");
  name.className = "zr-name";
  name.textContent = tr(entry.name);
  card.append(por, name);
  if (entry.obtained) {
    const cls = document.createElement("span");
    cls.className = "zr-cls";
    cls.textContent = tr(entry.className);
    cls.style.background = entry.classColor;
    card.appendChild(cls);
  } else {
    const unknown = document.createElement("span");
    unknown.className = "zr-cls alm-unknown";
    unknown.textContent = tr("Not found");
    card.appendChild(unknown);
  }
  card.onclick = () => openAlmanacEntry(hud, entry);
  return card;
}

/** The Almanac detail modal. Discovered: the full trading card with BASE stats
 *  (no modifiers) + lifetime count. Undiscovered: only how to obtain it. */
function openAlmanacEntry(hud: Hud, entry: AlmanacEntryView) {
  const { panel } = openModal({ host: hud.el, panelClass: "zpanel", bgClass: "alm-bg", replaceSelector: ".alm-bg" });

  if (entry.obtained > 0) {
    const info: ZombieInfo = {
      name: entry.name, typeName: entry.name, key: entry.key, group: entry.group,
      className: entry.className, classColor: entry.classColor,
      str: entry.str, dex: entry.dex, con: entry.con, focus: entry.focus,
      mutation: 0, invasions: 0, portrait: entry.portrait,
    };
    panel.appendChild(buildZombieCard(hud, info, panel));
    const meta = document.createElement("div");
    meta.className = "alm-meta";
    meta.innerHTML = trHtml`<b>Lifetime obtained: ${entry.obtained}</b>`;
    panel.appendChild(meta);
    const hint = document.createElement("p");
    hint.className = "alm-hint";
    hint.textContent = tr(entry.hint);
    panel.appendChild(hint);
    return;
  }

  const wrap = document.createElement("div");
  wrap.className = "alm-detail";
  const por = document.createElement("div");
  por.className = "zr-por alm-detail-por";
  por.appendChild(silhouetteImg(entry.portrait));
  const title = document.createElement("h2");
  title.textContent = tr(entry.name);
  const status = document.createElement("div");
  status.className = "alm-meta";
  status.textContent = tr("Not yet obtained");
  const hint = document.createElement("p");
  hint.className = "alm-hint";
  hint.textContent = tr(entry.hint);
  wrap.append(por, title, status, hint);
  panel.appendChild(wrap);
}

/** Paint a mutation portrait into `por`, blacked out when undiscovered.
 *
 *  Extraction blocks the main thread for ~30ms and there are sixteen of these, so the
 *  work is deferred until the tile scrolls into view and abandoned if it leaves before
 *  its turn comes up (the `wanted` test). `forceMutation` is what makes the entry show
 *  the mutation even for a player who has mutations hidden on their own army.
 *
 *  An undiscovered entry is silhouetted from the SAME extraction rather than a species
 *  portrait: the shape of the thing is the clue, and a plain zombie outline sixteen
 *  times over would tell nobody anything.
 *
 *  THE AUTHORED ICON PAINTS FIRST, and it is not decoration. Every other portrait tile
 *  in the HUD sets the static species PNG before asking for the mutation-aware render,
 *  and keeps it when that render never arrives; this tab was the only one with nothing
 *  underneath, so anything that stopped the extraction — a device whose renderer will
 *  not read pixels back, an observer that never fires — emptied all sixteen frames,
 *  which is exactly what got reported. The flask icon is a plain file: no renderer, no
 *  intersection test, no queue. It says WHICH mutation the entry is, which is more than
 *  a blank frame and more than an unmutated zombie would. */
function paintMutationPortrait(hud: Hud, por: HTMLElement, entry: MutationAlmanacEntry): void {
  const img = document.createElement("img");
  img.className = "zr-por-img";
  img.alt = "";
  // Same marker the species tiles carry. On a baked silhouette the filter is a no-op
  // — it is on for consistency, because the hover-reveal rule keyed off it must find
  // nothing to reveal either way, and because it is what blacks out the icon below if
  // this device cannot bake one.
  if (!entry.obtained) img.classList.add("alm-sil");
  por.appendChild(img);
  // The extracted portrait always wins, whenever it lands: the icon is a floor, not a
  // race. Without this an icon silhouette baked slowly could overwrite the real one.
  let extracted = false;
  // Deliberately NOT gated on por.isConnected: the card is assembled before it is
  // appended, so the icon below is painted into a tile that is not in the document
  // yet. An <img> takes its src just as well detached, and the liveness test that
  // does matter — the one that stops a queued extraction nobody is waiting for — is
  // passed to the portrait call instead.
  const show = (url: string, isPortrait: boolean) => {
    if (!url || (!isPortrait && extracted)) return;
    if (isPortrait) extracted = true;
    if (entry.obtained) { img.src = url; return; }
    void silhouetteOf(url)
      .then((black) => { if (isPortrait || !extracted) img.src = black; })
      // Baking black needs a canvas the device may not give us. Falling back to the
      // art under alm-sil's brightness(0) shows the same black shape; only "save
      // image" would reach the real pixels, and for a 40x40 icon the tile already
      // carries elsewhere that is a far better trade than an empty frame.
      .catch(() => { if (isPortrait || !extracted) img.src = url; });
  };
  show(entry.icon, false);
  if (!hud.zombieMutationPortraitOf) return;
  onFirstVisible(por, () => {
    void hud.zombieMutationPortraitOf!(
      entry.portraitZombieKey, entry.bit, undefined, () => por.isConnected, true,
    )
      .then((portrait) => show(portrait, true))
      .catch(() => { /* the authored icon painted above stands in for it */ });
  });
}

/** One Mutation Almanac tile: the mutation worn by the tier-appropriate zombie, its
 *  name, and its stat changes — silhouetted, and stats withheld, until discovered. */
function buildMutationCard(hud: Hud, entry: MutationAlmanacEntry): HTMLElement {
  const card = document.createElement("div");
  card.className = "zr-card alm-card mut-card";
  const por = document.createElement("div");
  por.className = "zr-por";
  paintMutationPortrait(hud, por, entry);
  if (entry.obtained) {
    const count = document.createElement("span");
    count.className = "alm-count";
    count.textContent = trMsg`×${entry.obtained}`;
    por.appendChild(count);
  }
  const name = document.createElement("div");
  name.className = "zr-name";
  name.textContent = entry.obtained ? tr(entry.name) : "???";
  card.append(por, name);
  if (entry.obtained) {
    const stats = document.createElement("div");
    stats.className = "mut-stats";
    stats.textContent = tr(entry.statEffects.map(statEffectText).join(", "));
    card.appendChild(stats);
  }
  const chip = document.createElement("span");
  chip.className = entry.obtained ? "zr-cls" : "zr-cls alm-unknown";
  chip.textContent = entry.obtained ? tr(entry.className) : tr("Not found");
  if (entry.obtained) chip.style.background = entry.classColor;
  card.appendChild(chip);
  card.onclick = () => openMutationEntry(hud, entry);
  return card;
}

/** The mutation detail modal. Discovered: the portrait, the slot it fills, and every
 *  stat it moves. Undiscovered: the silhouette and the obtain hint, nothing else —
 *  same bargain the species entries strike. */
function openMutationEntry(hud: Hud, entry: MutationAlmanacEntry) {
  const { panel } = openModal({
    host: hud.el, panelClass: "zpanel", bgClass: "alm-bg", replaceSelector: ".alm-bg",
  });
  const wrap = document.createElement("div");
  wrap.className = "alm-detail";
  const por = document.createElement("div");
  por.className = "zr-por alm-detail-por";
  paintMutationPortrait(hud, por, entry);
  const title = document.createElement("h2");
  title.textContent = entry.obtained ? tr(entry.name) : tr("Undiscovered mutation");
  wrap.append(por, title);

  if (!entry.obtained) {
    const status = document.createElement("div");
    status.className = "alm-meta";
    status.textContent = tr("Not yet obtained");
    const hint = document.createElement("p");
    hint.className = "alm-hint";
    hint.textContent = tr(entry.hint);
    wrap.append(status, hint);
    panel.appendChild(wrap);
    return;
  }

  const cls = document.createElement("span");
  cls.className = "zr-cls mut-detail-cls";
  cls.textContent = trMsg`${entry.className} · Tier ${entry.tier}`;
  cls.style.background = entry.classColor;
  wrap.appendChild(cls);
  panel.appendChild(wrap);

  const meta = document.createElement("div");
  meta.className = "alm-meta";
  meta.innerHTML = trHtml`<b>Slot: ${tr(entry.slotLabel)}</b>`;
  panel.appendChild(meta);

  const stats = document.createElement("p");
  stats.className = "mut-detail-stats";
  stats.textContent = tr(entry.statEffects.map(statEffectText).join("   "));
  panel.appendChild(stats);

  const slotNote = document.createElement("p");
  slotNote.className = "alm-hint";
  slotNote.textContent = trMsg`A zombie wears one mutation per slot, so this competes with every other ${tr(entry.slotLabel)} mutation — growing or combining a second one replaces it.`;
  panel.appendChild(slotNote);

  const found = document.createElement("div");
  found.className = "alm-meta";
  found.textContent = trMsg`Lifetime obtained: ${entry.obtained}`;
  panel.appendChild(found);
}

/** One field-note page: the topic's title over its paragraphs. Text only — these
 *  explain a system rather than a species, so there is nothing to illustrate, and
 *  the modal scrolls because the Pot's page is deliberately long. */
function openAlmanacGuide(hud: Hud, topic: AlmanacGuideTopic) {
  const { panel } = openModal({
    host: hud.el, panelClass: "zpanel alm-guide", bgClass: "alm-bg", replaceSelector: ".alm-bg",
  });
  const title = document.createElement("h2");
  title.textContent = tr(topic.title);
  panel.appendChild(title);
  for (const paragraph of topic.paragraphs) {
    const p = document.createElement("p");
    p.textContent = tr(paragraph);
    panel.appendChild(p);
  }
}
