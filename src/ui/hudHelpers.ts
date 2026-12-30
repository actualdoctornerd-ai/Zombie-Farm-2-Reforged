// Small shared helpers for the HUD and its panel modules (ui/panels/*): market
// price/odds formatting, the magnifier and Concentrate buttons, hold-to-repeat, and
// raid-result HTML. Pure DOM/string helpers with no Hud state.

import { html as trHtml, msg as trMsg, t as tr } from "../i18n";
import type { PlaceableDef } from "../assets";
import type { LootDrop } from "../raid/RaidManager";
import { lootDropLabel } from "../raid/RaidManager";
import { TIER_LADDER } from "../raid/dualInvasion";
import { BASE } from "../base";
import type { BlackMarketCurrency, FriendActivity, GiftReward } from "../net/protocol";
import { MAX_BOOST_BUY_COUNT } from "../net/protocol";

/** viewState key: the story invasion last selected/launched, so the list reopens on it. */
export const LAST_RAID_KEY = "raids.last";

// A unified Market grid entry (crop, zombie, or object), with what to do on pick.
export interface MktEntry {
  name: string;
  portrait: string;
  cost: number;
  level: number;
  /** Set while a prize crop's dual-invasion tier clear is still outstanding (shows the hint). */
  tierLock?: string;
  brains?: boolean; // priced in brains rather than gold
  sell?: number; // harvest value (plants and fruit trees)
  // Experience the card is advertising. Two different things wear the same badge:
  // a crop's per-harvest XP and, for anything BOUGHT, the XP the purchase itself
  // pays out. `xpHint` is what tells them apart on hover.
  xp?: number;
  xpHint?: string;
  timeLabel?: string; // catalog grow/regrowth time
  /** Life Force one placed copy adds to the farm (objects only): shown as a leaf badge. */
  lifeForce?: number;
  qty?: number; // how many units the listed price buys (boost packs)
  graveNeeded?: "Blue" | "Red" | "Silver" | "Obsidian"; // locked until this colored grave is owned
  /** Insta-Grow can't speed it (the Green Flower Zombie): a crossed-out Insta-Grow mark. */
  noInstaGrow?: boolean;
  ownedLimit?: boolean; // "1 per farm" limit reached (gift vouchers) — can't buy
  owned?: boolean;
  equipped?: boolean;
  description?: string; // "what does it do" blurb shown by the card's magnifier
  /** Artist credit for contributed art, shown under the description on the same
   *  magnifier parchment. Decor has no description of its own, so a credit is on
   *  its own enough to earn the card a magnifier. */
  credit?: string;
  /** Zombies: the magnifier opens the species' full inspect card instead of the
   *  description parchment — stats and abilities are the thing worth reading before
   *  buying, and the blurb rides along under the card. */
  inspect?: () => void;
  /** A zombie portrait: its art is padded for the inspect card, so the Market card
   *  zooms it (the `.zombie` card class) to read at the size of its neighbours. */
  zombie?: boolean;
  tint?: [number, number, number]; // multiplicative object tint from Market data
  theme?: string; // seasonal badge ("Christmas"); "" or absent for evergreen
  onPick: () => void;
}

/** The little parchment magnifier a card carries in its corner (Market) or beside
 *  its name (plant menu). Clicking it never picks the card underneath. */
export function magnifierButton(ariaLabel: string, title: string, onClick: () => void): HTMLButtonElement {
  const info = document.createElement("button");
  info.className = "mkt-info";
  info.type = "button";
  info.title = tr(title);
  info.setAttribute("aria-label", tr(ariaLabel));
  info.innerHTML =
    trHtml`<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="6.5" cy="6.5" r="4.3"/><line x1="9.7" y1="9.7" x2="14" y2="14"/></svg>`;
  info.onclick = (e) => { e.stopPropagation(); onClick(); };
  return info;
}

/** Apply cocos2d/Pixi-style multiplicative RGB tinting to a DOM image. */
export function tintMarketPortrait(img: HTMLImageElement, color?: [number, number, number]) {
  if (!color || color.every((channel) => channel === 255)) return;
  const apply = () => {
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx || !canvas.width || !canvas.height) return;
    ctx.drawImage(img, 0, 0);
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = `rgb(${color[0]} ${color[1]} ${color[2]})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Multiplication paints transparent pixels too; restore the source alpha.
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(img, 0, 0);
    img.src = canvas.toDataURL();
  };
  if (img.complete) apply();
  else img.addEventListener("load", apply, { once: true });
}

/** Player-facing "what does it do" blurb for a functional Market item, shown when the
 *  card's magnifier is tapped. Keyed off the effect flags assets.ts derives from the
 *  item key, so it always matches the item's real behaviour. */
export function functionalDescription(def: PlaceableDef): string | undefined {
  if (def.petPen)
    return "A home for up to four cosmetic pets. Tap the Pet Pen on your farm and choose Pets to pick its occupants.";
  if (def.category !== "functional") return undefined;
  if (def.armyMax)
    return `Raises your zombie army limit by ${def.armyMax}, so you can send more zombies on each invasion.`;
  if (def.plowFree) return "Plowing soil costs no gold while this stands on your farm.";
  if (def.fastWork)
    return "Farming is instant — plowing, planting, and harvesting finish with no waiting.";
  if (def.mutantMonolith)
    return "Nearby mutation crops always mutate harvested zombies. Mutations boost zombie stats by 10%, and mutant zombies grow in half the time.";
  if (def.combineFast)
    return "Speeds up the Zombie Pot: combining finishes in 15 minutes instead of an hour.";
  if (def.zombiePot)
    return "Combine two of your zombies into a brand-new one. Only one is needed; the first costs gold, later Pots cost brains.";
  if (def.zombieStorage)
    return `Stores up to ${def.zombieSlots ?? 0} spare zombies off the field, freeing up graves to plant more. Upgrade it for five more slots.`;
  if (def.zombiePatch) return "A cosy spot where your idle zombies gather to relax and nap.";
  if (def.graveColor)
    return `Unlocks planting ${def.graveColor}-class zombies — you must own this grave before you can grow them.`;
  if (def.storageSlots)
    return `A shed for objects you've packed away — holds up to ${def.storageSlots} items. Buy a bigger shed to store more.`;
  if (def.petPen)
    return "An enclosure your pets roam around in. Tap it and choose Pets to pick up to four of the pets you own — one pen is all you need.";
  if (def.key === "cameraNormal") return "A decorative camera to show off your farm.";
  return undefined;
}

export const UI = (n: string) => `${BASE}assets/ui/${n}`;

/** Gift rows the inbox shows before collapsing the rest behind "Show all N". Four
 *  keeps the section shorter than a phone screen, so "Open all" and the friends list
 *  below it both stay reachable however many gifts are waiting. */
export const INBOX_PREVIEW = 4;

/** Colour band for a friend's level chip, so the list is scannable without reading
 *  the numbers. Bands follow the game's own gates (15 = red gravestone, 25 = silver,
 *  40 = late game); an unknown level is styled as absent, never as level 0. */
export function levelTier(level: number | undefined): string {
  if (level == null) return "fr-lvl-none";
  if (level >= 40) return "fr-lvl-high";
  if (level >= 15) return "fr-lvl-mid";
  return "fr-lvl-low";
}

/** Wording for the coarse activity bucket the server discloses. Kept short because
 *  it shares one ellipsising line with the gift count on a phone, and the count is
 *  the more useful half — the full phrasing lives in the row's title attribute. */
export const ACTIVITY_LABEL: Record<FriendActivity, string> = {
  today: "seen today",
  week: "seen this week",
  away: "seen a while",
};

/** The Black Market prices each post in one currency, chosen by whoever created it, so
 *  every amount it shows has to carry which one it is. These three are the whole of it:
 *  the coin art, the wording ("500 gold" / "5 brains"), and the max the form accepts. */
export const MARKET_COIN: Record<BlackMarketCurrency, string> = {
  BRAINS: "topbar_brain_icon.png",
  GOLD: "topbar_money_icon.png",
};

export const MARKET_MAX_PRICE = 10_000_000;

/** Most boost packs one confirmation will buy. Online the whole run is ONE
 *  `power.buy` command with a count, which the server caps at the same number. */
export const BOOST_BUY_LIMIT = MAX_BOOST_BUY_COUNT;

/** How long a quantity button must be held before it starts repeating, and how
 *  fast it repeats after that. */
export const HOLD_DELAY_MS = 450;

export const HOLD_REPEAT_MS = 160;

/** A tap runs `tap`; holding the button down runs `repeat` once HOLD_DELAY_MS has
 *  passed and again every HOLD_REPEAT_MS until it is let go. The click that ends a
 *  hold is swallowed, so a hold never adds a stray single step on release. Keyboard
 *  activation fires no pointerdown, so Enter/Space always count as a tap. */
export function holdToRepeat(button: HTMLButtonElement, tap: () => void, repeat: () => void): void {
  let delay: ReturnType<typeof setTimeout> | undefined;
  let interval: ReturnType<typeof setInterval> | undefined;
  let held = false;
  const stop = () => {
    clearTimeout(delay);
    clearInterval(interval);
    delay = interval = undefined;
  };
  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || button.disabled) return;
    held = false;
    stop();
    delay = setTimeout(() => {
      held = true;
      repeat();
      interval = setInterval(() => {
        // A button that hit its limit is disabled and never sees the pointerup.
        if (button.disabled || !button.isConnected) stop();
        else repeat();
      }, HOLD_REPEAT_MS);
    }, HOLD_DELAY_MS);
  });
  for (const type of ["pointerup", "pointerleave", "pointercancel"]) button.addEventListener(type, stop);
  // A touch long-press would otherwise open the browser's context menu mid-hold.
  button.addEventListener("contextmenu", (event) => event.preventDefault());
  button.addEventListener("click", () => {
    if (held) { held = false; return; }
    tap();
  });
}

/** The Concentrate toggle's face. Shared by the raid picker and the Epic Boss picker
 *  so the two cannot drift into describing the same consumable differently. */
export const CONCENTRATE_LABEL = (owned: number) =>
  trHtml`🧠 Concentrate <span class="rb-ct">x${owned}</span>`;

/** The Concentrate toggle itself. Always offered, owned or not: hidden at zero stock it
 *  simply vanished from the picker the moment the last one was spent, which players
 *  read as the button being broken. With none owned it shows x0, greyed, and says
 *  where to get more. `onToggle` gets the new armed state. */
export function concentrateButton(owned: number, title: string, onToggle: (on: boolean) => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.className = "raid-boost-btn";
  btn.innerHTML = CONCENTRATE_LABEL(owned);
  if (owned <= 0) {
    btn.disabled = true;
    btn.title = tr("You have no Concentration. Buy more in the Market's Boosts tab.");
    return btn;
  }
  btn.title = tr(title);
  let on = false;
  btn.onclick = () => { on = !on; btn.classList.toggle("on", on); onToggle(on); };
  return btn;
}

export function marketPrice(amount: number, currency: BlackMarketCurrency): string {
  if (currency === "GOLD") return trMsg`${amount.toLocaleString()} gold`;
  return trMsg`${amount.toLocaleString()} brain${amount === 1 ? "" : "s"}`;
}

/** A 0..1 chance as a short percentage. Drop rates run from 0.8% to ~15%, so keep enough
 *  precision at the low end to tell 0.8% from 1% without printing "6.30%" at the high end. */
export function pctOdds(chance: number): string {
  const v = Math.max(0, chance) * 100;
  const s = v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2);
  return `${s.includes(".") ? s.replace(/\.?0+$/, "") : s}%`;
}

/** Player-facing wording for what a gift paid out ("a brain 🧠", "300 gold 💰"). */
export function giftRewardLabel(reward: GiftReward): string {
  if (reward.kind === "brain") {
    return reward.amount === 1 ? tr("a brain 🧠") : trMsg`${reward.amount} brains 🧠`;
  }
  return trMsg`${reward.amount.toLocaleString()} gold 💰`;
}

/** "New crop unlocked: Golden Carrot, Golden Turnip" — empty when nothing unlocked. */
export function cropUnlockHtml(names: string[]): string {
  if (!names.length) return "";
  return trHtml`<div class="rr-unlock rr-crop-unlock">New crop unlocked: ${names.map(name => tr(name)).join(", ")} — plant it from the Market.</div>`;
}

/** The toast for a refused or failed account deletion, keyed by the server's error
 *  code (or the client's own: `offline`, `http_5xx`). A pure function so the whole
 *  mapping reads in one place. The two 409s are refusals the player
 *  can clear themselves; the rest are not, and must not say "try again in a
 *  moment" — a purge that fails once fails every time until the maintainer reads
 *  the Worker log, and "in a moment" sent players back to the button all evening. */
export function deleteRefusalCopy(code: string): string {
  switch (code) {
    case "market_unsettled": return "Finish your Black Market trades first, then try again.";
    case "operation_in_progress": return "Something is still saving. Try again in a moment.";
    case "mutations_disabled": return "Deleting is paused while the service is closing down. Try again later.";
    case "rate_limited": return "Too many tries. Wait a minute, then try again.";
    case "offline": return "Couldn't reach the server. Check your connection and try again.";
    default:
      return /^(purge_failed|http_5\d\d)$/.test(code)
        ? "The server couldn't delete the farm. The error has been recorded — try again later."
        : "Couldn't delete the farm. Try again in a moment.";
  }
}

/** A dual invasion's whole tier ladder as a list: what every rung adds, with the rungs in
 *  force at `chosen` marked (0 marks none). Read by the invasion card and the Army screen's
 *  tier picker, from dualInvasion.TIER_LADDER. */
export function tierLadderList(raidId: number, chosen: number): HTMLElement {
  const list = document.createElement("ol");
  list.className = "raid-tier-list";
  (TIER_LADDER[raidId] ?? []).forEach((line, i) => {
    const item = document.createElement("li");
    const rung = i + 1;
    if (chosen > 0 && rung <= chosen) item.classList.add("in");
    if (rung === chosen) item.classList.add("chosen");
    item.textContent = trMsg`T${rung} — ${line}`;
    list.appendChild(item);
  });
  return list;
}

/** The result tally's loot row: a picture per drop (or a name chip), "—" when empty. */
export function resultLootHtml(loot: readonly LootDrop[], label: string): string {
  return `<div class="rr-row rr-loot"><span class="rr-l">${label}</span></div>` +
    (loot.length
      ? trHtml`<div class="rr-loot-items">${loot
          .map((l) => {
            const note = l.note ? trHtml`<em class="rr-loot-note">${tr(l.note)}</em>` : "";
            const title = l.note ? `${lootDropLabel(l, tr)} — ${tr(l.note)}` : lootDropLabel(l, tr);
            return l.icon
              ? trHtml`<span class="rr-loot-i" title="${title}"><img src="${l.icon}"><span>${lootDropLabel(l, tr)}</span>${note}</span>`
              : trHtml`<span class="rr-loot-i rr-loot-noimg" title="${title}">${lootDropLabel(l, tr)}${note}</span>`;
          })
          .join("")}</div>`
      : trHtml`<div class="rr-loot-none">—</div>`);
}

/** The army screens' body: a header, the card grid and a footer, appended to `panel`. */
export function armyLayout(panel: HTMLElement): {
  wrap: HTMLElement; head: HTMLElement; grid: HTMLElement; foot: HTMLElement;
} {
  const wrap = document.createElement("div");
  wrap.className = "army-wrap";
  const head = document.createElement("div");
  head.className = "army-head";
  const grid = document.createElement("div");
  grid.className = "army-grid";
  const foot = document.createElement("div");
  foot.className = "army-foot";
  wrap.append(head, grid, foot);
  panel.appendChild(wrap);
  return { wrap, head, grid, foot };
}

/** Mark each `.army-card` in `grid` as picked or not, numbering picks by attack order. */
export function markArmyCards(grid: HTMLElement, order: readonly (string | null)[]): void {
  for (const el of grid.querySelectorAll<HTMLElement>(".army-card")) {
    const pos = order.indexOf(el.dataset.id!);
    el.classList.toggle("sel", pos >= 0);
    const tick = el.querySelector<HTMLElement>(".tick");
    if (tick) tick.textContent = pos >= 0 ? tr(String(pos + 1)) : "";
  }
}

/** A row-adder for an invasion's "what a win pays" list: each call appends a labelled row
 *  to `rewards` and returns the value cell to fill. */
export function dropRowsIn(rewards: HTMLElement): (label: string) => HTMLElement {
  return (label) => {
    const row = document.createElement("div");
    row.className = "rd-drop";
    const k = document.createElement("span");
    k.className = "rd-drop-k";
    k.textContent = tr(label);
    const v = document.createElement("span");
    v.className = "rd-drop-v";
    row.append(k, v);
    rewards.appendChild(row);
    return v;
  };
}
