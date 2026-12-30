import { html as trHtml, msg as trMsg, t as tr } from "../../i18n";
// The Storage panel (Items / Pets / Boosts / Received tabs) and its Received-tab
// reward cards. Uses the bespoke themed .st-bg / .st scaffold (not the shared
// Modal), preserved verbatim from the former Hud methods. Takes the Hud instance
// and renders into it.
import type { Hud } from "../../hud";
import { UI } from "../uiAsset";
import { BASE } from "../../base";
import { canSellPlaceable, objectTint } from "../../assets";
import type { ReceivedView } from "../hudTypes";
import { setTintedSrc } from "../tintedSprite";
import { lifeForceBadge } from "../lifeForceBadge";
import { storageBoostRows } from "../storageBoosts";
import { openShedAppearance } from "./shedAppearance";
import { openFarmLayouts } from "./farmLayouts";
import { openGrowAll } from "./growAll";
import { keepScroll, recallOneOf, remember } from "../viewState";
import { penOccupants, penOf, withPenPet, withoutPenPet } from "../../petPens";
import { PETS_PER_PEN } from "../../net/protocol";

const INSTA_PLOW_DELAY_MS = 500;
const EMPTY_SLOTS_SHOWN = 24;

const TABS = ["Items", "Pets", "Boosts", "Received"];

// `initialTab` is a deliberate destination (the Boosts hotkey, the Pet Pen's
// "Pets"); opening Storage with no argument returns to the tab last used.
// `managePen` is the index of the Pet Pen whose occupants the Pets tab picks.
export function openStorage(hud: Hud, initialTab?: string, managePen: number | false = false): void {
  document.querySelector("#hud .st-bg")?.remove();
  const bg = document.createElement("div");
  bg.className = "st-bg";
  const st = document.createElement("div");
  st.className = "st";

  const close = document.createElement("button");
  close.className = "st-close";
  const ci = document.createElement("img");
  ci.src = UI("button_close.png");
  close.appendChild(ci);
  close.onclick = () => bg.remove();

  const header = document.createElement("div");
  header.className = "st-header";
  const fl = document.createElement("img");
  fl.className = "flank";
  fl.src = BASE + "assets/ui/storage/board_items_left.png";
  const banner = document.createElement("div");
  banner.className = "st-banner";
  banner.textContent = tr("Storage");
  const fr = document.createElement("img");
  fr.className = "flank";
  fr.src = BASE + "assets/ui/storage/board_item_right.png";
  header.append(fl, banner, fr);

  const tabsEl = document.createElement("div");
  tabsEl.className = "st-tabs";
  const count = document.createElement("div");
  count.className = "st-count";
  const body = document.createElement("div");
  body.className = "st-body";

  const cardOf = (key: string) => hud.objectCards.find((c) => c.def.key === key);

  let tab = initialTab && TABS.includes(initialTab)
    ? initialTab
    : recallOneOf("storage.tab", TABS, "Items");

  // Bulk-sell state for the Items tab. Held out here so it survives the tab's own
  // re-renders (a reward landing, a sale completing) — picking twenty slots and
  // then losing them to an unrelated repaint would be worse than no feature.
  // Deliberately NOT remembered in viewState: a pending selection is a half-made
  // decision, and reopening Storage should never find the shed pre-armed to sell.
  let picking = false;
  const picked = new Set<number>();
  // The same for the Received tab, keyed by Received index. Also never remembered.
  let rcvPicking = false;
  const rcvPicked = new Set<number>();
  const render = () => {
    body.innerHTML = "";
    remember("storage.tab", tab);
    if (tab === "Items") {
      const used = hud.state.storedItemTotal();
      count.textContent = trMsg`${used} / ${hud.state.storageItemCap} slots`;
      // One slot per stored copy (stacks repeated by count), padded to capacity.
      // Built before anything else on the tab: what the grid holds decides whether
      // a bulk sale is offered at all, and which slots a selection may cover.
      const flat: string[] = [];
      for (const it of hud.state.storedItems)
        for (let k = 0; k < it.count; k++) flat.push(it.key);
      // Only something that can actually be sold. A functional building — a
      // monolith, a Zombie Pot — is permanent, so its Sell button would do nothing
      // at all, and a button that does nothing reads as a broken game.
      const sellable = (key: string) => {
        const card = cardOf(key);
        return !!card && canSellPlaceable(card.def);
      };
      const sellableSlots = flat.flatMap((key, i) => (sellable(key) ? [i] : []));
      const canBulk = !!hud.onSellStoredItems && sellableSlots.length > 0;
      // The shed can move under a selection — a reward gets shelved, a sale lands,
      // a reconcile reorders the stacks — so every render drops slots that have
      // gone or are no longer sellable rather than carrying a stale index.
      if (!canBulk) picking = false;
      for (const i of [...picked]) if (!sellableSlots.includes(i)) picked.delete(i);

      const hint = document.createElement("div");
      hint.className = "st-hint";
      hint.textContent = picking ? tr("Tap items to select them, then sell the lot in one go.") : used ? tr("Tap a stored item to place it back on the farm.") : tr("Tap an item on the farm to store it, or drop it on the shed with the Move tool.");
      body.appendChild(hint);
      // The shed's own look. This tab IS the shed — tapping it on the farm opens
      // exactly here — and the other three tabs belong to the pen, the boosts and
      // gifts, so the button is scoped to this one. Hidden until an upgrade has
      // actually left an earlier look behind to go back to. Stood down mid-select:
      // that bar is about the sale, and a second panel over it is only a way to
      // lose the selection.
      const appearance = picking ? null : hud.getShedAppearance?.();
      if (appearance && appearance.options.length > 1) {
        const skinBtn = document.createElement("button");
        skinBtn.className = "st-use";
        skinBtn.textContent = tr("Shed Appearance");
        skinBtn.title = tr("Wear the look of any shed you've owned");
        skinBtn.onclick = () => openShedAppearance(hud, appearance, render);
        body.appendChild(skinBtn);
      }
      // Saved decoration layouts. Lives here because loading one is nothing but shed
      // moves; redrawn after, since a load changes what the shed holds.
      if (!picking && hud.farmLayouts) {
        const layoutsBtn = document.createElement("button");
        layoutsBtn.className = "st-use";
        layoutsBtn.textContent = tr("Farm Layouts");
        layoutsBtn.title = tr("Save and swap where your decorations stand");
        const hooks = hud.farmLayouts;
        layoutsBtn.onclick = () => openFarmLayouts(hud, {
          ...hooks,
          load: async (id) => { const m = await hooks.load(id); render(); return m; },
        });
        body.appendChild(layoutsBtn);
      }

      // The multi-select bar: the way in when idle, and the tally + actions while
      // picking. Sticky, because a shed of 72 slots scrolls well past it and a
      // selection you cannot act on without scrolling back is a trap.
      let updateBar = () => {};
      if (canBulk) {
        const bar = document.createElement("div");
        bar.className = "st-selbar";
        if (!picking) {
          const start = document.createElement("button");
          start.className = "st-use";
          start.textContent = tr("Sell Multiple");
          start.title = tr("Pick several stored items and sell them together");
          start.onclick = () => { picking = true; picked.clear(); render(); };
          bar.appendChild(start);
        } else {
          const tally = document.createElement("div");
          tally.className = "st-seltally";
          const all = document.createElement("button");
          all.className = "st-use st-quiet";
          const sell = document.createElement("button");
          sell.className = "st-use st-sell";
          const cancel = document.createElement("button");
          cancel.className = "st-use st-quiet";
          cancel.textContent = tr("Cancel");
          cancel.onclick = () => { picking = false; picked.clear(); render(); };

          // Tap to tap, the bar is refreshed in place rather than re-rendering the
          // grid: repainting 72 tinted thumbnails per tap flickers and fights the
          // remembered scroll position.
          updateBar = () => {
            const keys = [...picked].map((i) => flat[i]);
            const gold = keys.length ? hud.getStoredSellTotal?.(keys) ?? 0 : 0;
            tally.innerHTML = keys.length ? trHtml`${keys.length} selected <span class="g">+${gold.toLocaleString()}g</span>` : tr("Nothing selected");
            const every = picked.size >= sellableSlots.length;
            all.textContent = every ? tr("Clear") : tr("Select All");
            all.title = every ? tr("Unselect everything") : tr("Select every item that can be sold");
            sell.textContent = keys.length ? trMsg`Sell ${keys.length}` : tr("Sell");
            sell.disabled = !keys.length;
          };
          all.onclick = () => {
            const every = picked.size >= sellableSlots.length;
            picked.clear();
            if (!every) for (const i of sellableSlots) picked.add(i);
            render(); // every slot's tick changes — cheaper to rebuild the grid once
          };
          sell.onclick = async () => {
            const keys = [...picked].map((i) => flat[i]);
            if (!keys.length) return;
            sell.disabled = true; // no second submission while the dialog is up
            const gold = await hud.onSellStoredItems?.(keys);
            // Backing out of the confirm leaves the selection exactly as it was, so
            // a mis-tap on Sell costs nothing; a completed sale ends the mode.
            if (gold !== null && gold !== undefined) { picking = false; picked.clear(); }
            render();
          };
          bar.append(tally, all, sell, cancel);
        }
        body.appendChild(bar);
      }

      const grid = document.createElement("div");
      grid.className = "st-grid";
      // Empty slots only as far as the eye needs them: a 600-slot shed drawn out in full is a
      // very long scroll past nothing. The header has the real count.
      const slots = Math.min(hud.state.storageItemCap, Math.max(flat.length + EMPTY_SLOTS_SHOWN, 64));
      for (let i = 0; i < Math.max(slots, flat.length); i++) {
        const slot = document.createElement("div");
        slot.className = "st-slot";
        const key = flat[i];
        if (key) {
          const img = document.createElement("img");
          // Greyscale art (a Hedge, a Crate) and every recolour take their colour
          // from the def's tint, so an untinted thumbnail is the wrong item.
          const card = cardOf(key);
          if (card) setTintedSrc(img, card.portrait, objectTint(card.def.color));
          slot.appendChild(img);
          slot.classList.add("filled");
          if (card?.def.lifeForce !== undefined) slot.appendChild(lifeForceBadge(card.def.lifeForce));
          if (picking && sellable(key)) {
            const tick = document.createElement("span");
            tick.className = "st-tick";
            const paint = () => {
              const on = picked.has(i);
              slot.classList.toggle("picked", on);
              tick.textContent = on ? "\u2713" : "";
              slot.title = on ? trMsg`${tr(card?.def.name ?? "Selected")} \u2014 tap to unselect` : trMsg`Select ${tr(card?.def.name ?? "this item")} to sell`;
            };
            slot.appendChild(tick);
            paint();
            slot.onclick = () => {
              if (picked.has(i)) picked.delete(i);
              else picked.add(i);
              paint();
              updateBar();
            };
          } else if (picking) {
            // Still shown, just out of the sale: hiding it would make the grid lie
            // about what the shed is holding.
            slot.classList.add("unpickable");
            slot.title = trMsg`${tr(card?.def.name ?? "This item")} can't be sold.`;
          } else {
            slot.title = tr("Place on farm");
            slot.onclick = () => {
              bg.remove();
              hud.onRetrieveItem?.(key);
            };
            if (sellable(key)) {
              const sell = document.createElement("button");
              sell.className = "st-slot-sell";
              sell.textContent = tr("Sell");
              sell.title = tr("Sell from storage");
              sell.onclick = async (event) => {
                event.stopPropagation();
                if (await hud.onSellStoredItem?.(key)) render();
              };
              slot.appendChild(sell);
            }
          }
        }
        grid.appendChild(slot);
      }
      body.appendChild(grid);
      updateBar();
    } else if (tab === "Pets") {
      // Pen 0 is falsy, so every test below is against null, never truthiness.
      const pen = managePen === false ? null : managePen;
      const slots = hud.state.penPets;
      count.textContent = pen !== null ? trMsg`${penOccupants(slots, pen).length} / ${PETS_PER_PEN} in Pen ${pen + 1}` : trMsg`${hud.state.ownedPets.length} pet${hud.state.ownedPets.length === 1 ? "" : tr("s")}`;
      const hint = document.createElement("div");
      hint.className = "st-hint";
      hint.textContent = hud.state.ownedPets.length ? pen !== null ? trMsg`Choose up to ${PETS_PER_PEN} pets to wander inside this pen. A pet from another pen moves here.` : tr("Tap a pet to make it your active companion.") : tr("Adopt pets from the Market's Pets tab.");
      body.appendChild(hint);
      if (pen === null && hud.state.activePet) {
        const hide = document.createElement("button");
        hide.className = "st-use";
        hide.textContent = tr("Hide Active Pet");
        hide.onclick = () => { hud.onEquipPet?.(null); render(); };
        body.appendChild(hide);
      }
      const grid = document.createElement("div");
      grid.className = "st-grid";
      for (const key of hud.state.ownedPets) {
        const pet = hud.pets.pets.find((candidate) => candidate.key === key);
        if (!pet) continue;
        const slot = document.createElement("button");
        const home = penOf(slots, key);
        const selected = pen !== null ? home === pen : hud.state.activePet === key;
        slot.className = "st-slot st-petslot" + (selected ? " filled" : "");
        slot.title = pen !== null ? selected ? trMsg`Remove ${tr(pet.name)} from pen` : home >= 0 ? trMsg`Move ${tr(pet.name)} here from Pen ${home + 1}` : trMsg`Deploy ${tr(pet.name)} in pen` : selected ? trMsg`${tr(pet.name)} (active)` : trMsg`Activate ${tr(pet.name)}`;
        const img = document.createElement("img");
        img.src = `${BASE}assets/pets/${pet.portrait}`;
        img.alt = tr(pet.name);
        slot.appendChild(img);
        // Which pen a pet already lives in, so the player can see why picking it
        // takes it out of somewhere else.
        if (home >= 0 && !selected) {
          const where = document.createElement("span");
          where.className = "st-petpen";
          where.textContent = trMsg`Pen ${home + 1}`;
          slot.appendChild(where);
        }
        slot.onclick = () => {
          if (pen !== null) {
            const next = selected ? withoutPenPet(slots, key) : withPenPet(slots, pen, key);
            if (!next) {
              hud.showToast(trMsg`This pen is full — it holds ${PETS_PER_PEN} pets.`);
              return;
            }
            hud.onSetPenPets?.(next);
          } else hud.onEquipPet?.(pet);
          render();
        };
        grid.appendChild(slot);
      }
      body.appendChild(grid);
    } else if (tab === "Boosts") {
      const total = hud.state.boostInv.reduce((a, b) => a + b.count, 0);
      count.textContent = trMsg`${total} boosts`;
      const rows = storageBoostRows(hud.boosts, hud.state.boostInv);
      if (!rows.length) {
        const e = document.createElement("div");
        e.className = "st-empty";
        e.textContent = tr("No boosts are available.");
        body.appendChild(e);
      } else {
        const list = document.createElement("div");
        list.className = "st-boostlist";
        for (const { def, count: owned } of rows) {
          const row = document.createElement("div");
          row.className = "st-boost" + (owned ? "" : " unowned");
          const img = document.createElement("img");
          img.src = `${BASE}assets/boosts/${def.icon}`;
          const info = document.createElement("div");
          info.className = "st-boost-info";
          info.innerHTML =
            trHtml`<div class="nm">${tr(def.name)} <span class="ct">x${owned}</span></div><div class="ds">${tr(def.info || def.flavorText || "")}</div>`;
          const btn = document.createElement("button");
          btn.className = "st-use";
          if (!owned) {
            btn.textContent = tr("Buy");
            btn.onclick = () => { bg.remove(); hud.openMarket("Boosts"); };
          } else if (def.effect === "grow") {
            // Insta-Grow is a manual tool, not an auto-apply: equip it so the
            // player taps each crop to ripen (rather than auto-growing nearby ones).
            btn.textContent = tr("Equip");
            btn.onclick = () => { bg.remove(); hud.setMode("instagrow"); };
            if (hud.growAll) {
              const all = document.createElement("button");
              all.className = "st-use";
              all.textContent = tr("Grow Many");
              all.title = tr("Pick which crops to grow and how many, all at once");
              all.onclick = () => openGrowAll(hud, () => bg.remove());
              row.append(img, info, all, btn);
              list.appendChild(row);
              continue;
            }
          } else if (def.usableOnFarm) {
            btn.textContent = tr("Use");
            const usable = hud.canUseBoost?.(def) ?? true;
            btn.disabled = !usable;
            if (!usable && def.effect === "plow") btn.title = tr("There are no unplowed dirt tiles.");
            btn.onclick = () => {
              if (!(hud.canUseBoost?.(def) ?? true)) return;
              if (def.effect === "plow") {
                // Reveal the farm first, then plow every eligible tile together.
                bg.remove();
                window.setTimeout(() => hud.onUseBoost?.(def), INSTA_PLOW_DELAY_MS);
                return;
              }
              hud.onUseBoost?.(def);
              render();
            };
          } else {
            // Battle boosts (Invasion Voucher / Concentration / Golden Dice) are all
            // chosen on the Invade screens, not from Storage — so just label them.
            btn.textContent = tr("At Invade");
            btn.disabled = true;
          }
          row.append(img, info, btn);
          list.appendChild(row);
        }
        body.appendChild(list);
      }
    } else {
      const views = hud.getReceived?.() ?? [];
      count.textContent = trMsg`${views.length} item${views.length === 1 ? "" : tr("s")}`;
      if (!views.length) {
        const e = document.createElement("div");
        e.className = "st-empty";
        e.textContent = tr("Rewards from raids and quests appear here.");
        body.appendChild(e);
      } else {
        const sellableIdx = views.filter((v) => v.sellable).map((v) => v.index);
        const canBulk = !!hud.onSellReceivedMany && sellableIdx.length > 0;
        // Indices shift when a reward leaves, so drop any that are gone or unsellable.
        if (!canBulk) rcvPicking = false;
        for (const i of [...rcvPicked]) if (!sellableIdx.includes(i)) rcvPicked.delete(i);

        const hint = document.createElement("div");
        hint.className = "st-hint";
        hint.textContent = rcvPicking ? tr("Tap decorations to select them, then sell the lot in one go.") : tr("Claim rewards, move zombies into the Mausoleum, place decorations, or sell decorations.");
        body.appendChild(hint);

        let updateBar = () => {};
        if (canBulk) {
          const bar = document.createElement("div");
          bar.className = "st-selbar";
          if (!rcvPicking) {
            const start = document.createElement("button");
            start.className = "st-use";
            start.textContent = tr("Sell Multiple");
            start.title = tr("Pick several received decorations and sell them together");
            start.onclick = () => { rcvPicking = true; rcvPicked.clear(); render(); };
            bar.appendChild(start);
          } else {
            const tally = document.createElement("div");
            tally.className = "st-seltally";
            const all = document.createElement("button");
            all.className = "st-use st-quiet";
            const sell = document.createElement("button");
            sell.className = "st-use st-sell";
            const cancel = document.createElement("button");
            cancel.className = "st-use st-quiet";
            cancel.textContent = tr("Cancel");
            cancel.onclick = () => { rcvPicking = false; rcvPicked.clear(); render(); };
            updateBar = () => {
              const n = rcvPicked.size;
              const gold = n ? hud.getReceivedSellTotal?.([...rcvPicked]) ?? 0 : 0;
              tally.innerHTML = n ? trHtml`${n} selected <span class="g">+${gold.toLocaleString()}g</span>` : tr("Nothing selected");
              const every = n >= sellableIdx.length;
              all.textContent = every ? tr("Clear") : tr("Select All");
              all.title = every ? tr("Unselect everything") : tr("Select every decoration that can be sold");
              sell.textContent = n ? trMsg`Sell ${n}` : tr("Sell");
              sell.disabled = !n;
            };
            all.onclick = () => {
              const every = rcvPicked.size >= sellableIdx.length;
              rcvPicked.clear();
              if (!every) for (const i of sellableIdx) rcvPicked.add(i);
              render();
            };
            sell.onclick = async () => {
              if (!rcvPicked.size) return;
              sell.disabled = true; // no second submission while the dialog is up
              const gold = await hud.onSellReceivedMany?.([...rcvPicked]);
              // Backing out keeps the selection; a completed sale ends the mode.
              if (gold !== null && gold !== undefined) { rcvPicking = false; rcvPicked.clear(); }
              render();
            };
            bar.append(tally, all, sell, cancel);
          }
          body.appendChild(bar);
        }

        const grid = document.createElement("div");
        grid.className = "rcv-grid";
        for (const v of views) {
          if (!rcvPicking) { grid.appendChild(receivedCard(hud, v, bg, render)); continue; }
          const card = receivedCard(hud, v, bg, render, true);
          if (v.sellable) {
            const tick = document.createElement("span");
            tick.className = "st-tick";
            card.appendChild(tick);
            const paint = () => {
              const on = rcvPicked.has(v.index);
              card.classList.toggle("picked", on);
              tick.textContent = on ? "✓" : "";
              card.title = on ? trMsg`${tr(v.name)} — tap to unselect` : trMsg`Select ${tr(v.name)} to sell`;
            };
            paint();
            card.onclick = () => {
              if (rcvPicked.has(v.index)) rcvPicked.delete(v.index);
              else rcvPicked.add(v.index);
              paint();
              updateBar();
            };
          } else {
            card.classList.add("unpickable");
            card.title = trMsg`${tr(v.name)} can't be sold.`;
          }
          grid.appendChild(card);
        }
        body.appendChild(grid);
        updateBar();
      }
    }
    // Each tab keeps its own place, so selling from a long Items grid or claiming a
    // reward re-renders where the player was rather than at the top.
    keepScroll(body, `storage.scroll.${tab}`);
  };

  const tabBtns: Record<string, HTMLButtonElement> = {};
  for (const name of ["Items", "Pets", "Boosts", "Received"]) {
    const b = document.createElement("button");
    b.className = "st-tab" + (name === tab ? " sel" : "");
    b.textContent = tr(name);
    b.onclick = () => {
      hud.audio.play("menuClick");
      // Switching tabs abandons a bulk selection: it is scoped to the Items grid,
      // and coming back to a shed still armed to sell would be a nasty surprise.
      if (name !== tab) { picking = false; picked.clear(); rcvPicking = false; rcvPicked.clear(); }
      tab = name;
      Object.values(tabBtns).forEach((x) => x.classList.remove("sel"));
      b.classList.add("sel");
      render();
    };
    tabBtns[name] = b;
    tabsEl.appendChild(b);
  }

  st.append(close, header, tabsEl, count, body);
  bg.appendChild(st);
  bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
  hud.el.appendChild(bg);
  render();
}

// Build one Received-tab reward card. Placeables enter placement (closing the
// panel); boosts/currency claim in place (re-rendering the tab); trophies —
// loot decor with no placeable form in this build — are display-only.
function receivedCard(
  hud: Hud, v: ReceivedView, bg: HTMLElement, rerender: () => void, selecting = false,
): HTMLElement {
  const card = document.createElement("div");
  card.className = "rcv-card" + (v.actionLabel ? "" : " trophy");
  const por = document.createElement("div");
  por.className = "rcv-por";
  if (v.icon) {
    const img = document.createElement("img");
    setTintedSrc(img, v.icon, v.tint);
    por.appendChild(img);
  }
  const nm = document.createElement("div");
  nm.className = "rcv-nm";
  nm.textContent = tr(v.name);
  card.append(por, nm);
  // Mid-select the card is only a tick target; its own buttons would fight the tap.
  if (selecting) return card;
  if (v.actionLabel) {
    const actions = document.createElement("div");
    actions.className = "rcv-actions";
    const btn = document.createElement("button");
    btn.className = "st-use rcv-act";
    btn.textContent = tr(v.actionLabel);
    if (v.kind === "placeable") {
      btn.onclick = () => { bg.remove(); hud.onPlaceReceived?.(v.index); };
    } else {
      btn.onclick = () => { hud.onClaimReceived?.(v.index); rerender(); };
    }
    actions.appendChild(btn);
    // Straight to the shed, skipping the farm. A decoration you have no room (or no
    // plan) for used to have to be placed somewhere and then stored from the object
    // sheet — two steps and a spot you did not want it in. Only offered where the
    // shed can actually take it, so it never turns into a dead button.
    if (v.kind === "placeable" && v.storable) {
      const store = document.createElement("button");
      store.className = "st-use rcv-act";
      store.textContent = tr("Store");
      store.title = tr("Put it straight into the shed");
      store.onclick = async () => {
        if (await hud.onStoreReceived?.(v.index)) rerender();
      };
      actions.appendChild(store);
    }
    if (v.sellable) {
      const sell = document.createElement("button");
      sell.className = "st-use st-sell rcv-act";
      sell.textContent = tr("Sell");
      sell.onclick = async () => {
        if (await hud.onSellReceived?.(v.index)) rerender();
      };
      actions.appendChild(sell);
    }
    card.appendChild(actions);
  } else {
    const tag = document.createElement("div");
    tag.className = "rcv-trophy";
    tag.textContent = tr("Trophy");
    card.appendChild(tag);
  }
  return card;
}
