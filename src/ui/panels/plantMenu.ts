// Plant menu: the crop/zombie seed picker opened on an empty plot, and its cards.
// Takes the Hud instance as its first argument.

import { html as trHtml, msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { UI, magnifierButton } from "../hudHelpers";
import { CropConfig } from "../../Field";
import { harvestXp } from "../../farmRewards";
import { bindBackdropDismiss } from "../Modal";
import { keepScroll, recallOneOf, remember } from "../viewState";
import { openCatalogZombieCard } from "./zombies";
import type { MenuCard } from "../hudTypes";

// Slide-in picker from the left (opened by the select tool on tilled ground).
// Two screens (Plants / Zombies); the Zombies screen has NORMAL/SPECIAL/MUTANT
// tabs. Picking a card calls onPick(cfg) and closes the menu.
export function openPlantMenu(hud: Hud, onPick: (cfg: CropConfig) => void, opts?: { onlyKey?: string }) {
  document.querySelector("#hud .pm-bg")?.remove(); // only one at a time
  const bg = document.createElement("div");
  bg.className = "pm-bg";
  const pm = document.createElement("div");
  pm.className = "pm";
  // Guided-tutorial mode: constrain the menu to a single plantable (the base
  // Zombie) — the screen/subtab toggles are hidden and every other card is
  // locked, so the player can only pick the tutorial's target.
  const onlyKey = opts?.onlyKey;

  const close = document.createElement("button");
  close.className = "pm-close";
  const ci = document.createElement("img");
  ci.src = UI("button_close.png");
  close.appendChild(ci);
  close.onclick = () => bg.remove();
  if (onlyKey) close.style.display = "none"; // no bailing out of the tutorial pick

  // Plants / Zombies screen toggle.
  const screens = document.createElement("div");
  screens.className = "pm-screens";
  const subtabs = document.createElement("div");
  subtabs.className = "pm-subtabs";
  const list = document.createElement("div");
  list.className = "pm-list";

  // The tutorial's constrained menu is a scripted view, so it neither reads nor
  // writes the remembered screen/category.
  const CATS = ["normal", "special", "mutant"] as const;
  let zcat: "normal" | "special" | "mutant" =
    onlyKey ? "normal" : recallOneOf("plantmenu.cat", CATS, "normal");

  const pick = (card: MenuCard) => {
    onPick(card.cfg);
    bg.remove();
  };
  const renderList = (cards: MenuCard[], view: string) => {
    list.innerHTML = "";
    // In tutorial mode, lock every card except the target so only it is tappable.
    for (const c of cards)
      list.appendChild(buildCard(hud, c, pick, !!onlyKey && c.cfg.key !== onlyKey));
    if (onlyKey) list.scrollTop = 0;
    else keepScroll(list, `plantmenu.scroll.${view}`);
  };
  const showZombieTabs = (on: boolean) => (subtabs.style.display = on ? "flex" : "none");

  const showPlants = () => {
    showZombieTabs(false);
    if (!onlyKey) remember("plantmenu.screen", "Plants");
    renderList(hud.plantCards, "Plants");
  };
  const showZombies = () => {
    showZombieTabs(true);
    subtabs.querySelectorAll(".pm-subtab").forEach((e) =>
      e.classList.toggle("sel", (e as HTMLElement).dataset.cat === zcat)
    );
    if (!onlyKey) {
      remember("plantmenu.screen", "Zombies");
      remember("plantmenu.cat", zcat);
    }
    renderList(hud.plantableZombieCards().filter((z) => z.category === zcat), `Zombies.${zcat}`);
  };

  const screenBtns: Record<string, HTMLButtonElement> = {};
  const mkScreen = (label: string, on: () => void) => {
    const b = document.createElement("button");
    b.className = "pm-screen";
    b.textContent = tr(label);
    b.onclick = () => {
      Object.values(screenBtns).forEach((x) => x.classList.remove("sel"));
      b.classList.add("sel");
      on();
    };
    screenBtns[label] = b;
    screens.appendChild(b);
  };
  mkScreen("Plants", showPlants);
  mkScreen("Zombies", showZombies);

  (["normal", "special", "mutant"] as const).forEach((cat) => {
    const b = document.createElement("button");
    b.className = "pm-subtab";
    b.dataset.cat = cat;
    b.textContent = tr(cat.toUpperCase());
    b.onclick = () => { zcat = cat; showZombies(); };
    subtabs.appendChild(b);
  });

  pm.append(close, screens, subtabs, list);
  bg.appendChild(pm);
  // In tutorial mode the backdrop tap must NOT dismiss (there's no other way
  // to reopen the constrained menu); otherwise tapping outside closes it.
  if (!onlyKey) bindBackdropDismiss(bg, () => bg.remove());
  hud.el.appendChild(bg);

  if (onlyKey) {
    // Tutorial: skip the Plants/Zombies chrome — show only the list holding the target
    // (the Zombie, or the Carrot beside it), everything else locked, and hide the
    // toggles/subtabs.
    screens.style.display = "none";
    if (hud.plantCards.some((c) => c.cfg.key === onlyKey)) {
      showPlants();
    } else {
      zcat = "normal";
      showZombies();
    }
    subtabs.style.display = "none";
    return;
  }
  // Open on whichever screen was last used (Plants the first time).
  const screen = recallOneOf("plantmenu.screen", ["Plants", "Zombies"] as const, "Plants");
  screenBtns[screen].classList.add("sel");
  if (screen === "Zombies") showZombies();
  else showPlants();
}

/** XP one harvest of this crop pays out — the same number JobSystem awards, so a
 *  placed Plowing Monolith (which moves the plow XP onto the harvest) is included. */
export function cropXp(hud: Hud, cfg: CropConfig): number {
  return harvestXp(cfg.xp ?? 0, !!hud.hasPlowFree?.());
}

export function buildCard(hud: Hud, c: MenuCard, onPick: (c: MenuCard) => void, forceLock = false): HTMLElement {
  const tierLocked = !!c.tierUnlock && !c.tierUnlock.met();
  const levelLocked = hud.state.level < c.level || tierLocked;
  // Colored-grave gate for zombie crops (Blue/Red/Silver need the grave placed).
  const graveLock = !levelLocked && !!c.cfg.unlockGrave && !!hud.hasGrave &&
    !hud.hasGrave(c.cfg.unlockGrave);
  const locked = levelLocked || graveLock || forceLock;
  const card = document.createElement("div");
  card.className = `${locked ? "pm-card locked" : "pm-card"}${c.cfg.isZombie ? " zombie" : ""}`;

  const name = document.createElement("div");
  name.className = "pm-name";
  name.textContent = tr(c.name);
  // Zombies carry the same magnifier as their Market cards, so the picker opened
  // from a plot can show what a gravestone grows into before it is planted. It sits
  // beside the name here: this card's corners already hold the time/cost readouts.
  if (c.cfg.isZombie && c.zombie) {
    const info = magnifierButton(trMsg`See ${tr(c.name)}'s card`, "See this zombie's card",
      () => openCatalogZombieCard(hud, c));
    info.classList.add("pm-info");
    name.appendChild(info);
  }

  const port = document.createElement("div");
  port.className = "pm-port";
  const pimg = document.createElement("img");
  pimg.src = c.portrait;
  port.appendChild(pimg);

  const right = document.createElement("div");
  right.className = "pm-right";
  if (c.sell !== undefined) {
    const s = document.createElement("span");
    s.innerHTML = trHtml`<img src="${UI("topbar_money_icon.png")}">+${c.sell}`;
    right.appendChild(s);
  }
  // Plants only: zombie crops earn XP too, but growing one is about the unit you
  // dig up, so quoting a yield on those cards points at the wrong thing.
  const cardXp = c.cfg.isZombie ? 0 : cropXp(hud, c.cfg);
  if (cardXp) {
    const x = document.createElement("span");
    x.className = "pm-xp";
    x.innerHTML = trHtml`<img src="${UI("topbar_exp_icon.png")}">+${cardXp}`;
    right.appendChild(x);
  }
  const t = document.createElement("span");
  t.innerHTML = trHtml`<img src="${UI("icon_time.png")}">${tr(c.timeLabel)}`;
  if (c.cfg.noInstaGrow) t.appendChild(hud.noInstaGrowMark("card"));
  right.appendChild(t);

  const cost = document.createElement("div");
  cost.className = "pm-cost";
  // Locked cards show the requirement (level or grave) instead of a buyable cost.
  cost.innerHTML = levelLocked
    ? trHtml`<span class="pm-lock">🔒 ${tierLocked ? tr(c.tierUnlock!.hint) : trHtml`Lvl ${c.level}`}</span>`
    : graveLock
      ? trHtml`<span class="pm-lock">🔒 ${tr(c.cfg.unlockGrave)} Grave</span>`
      : trHtml`${c.cost}<img src="${UI(c.brains ? "topbar_brain_icon.png" : "topbar_money_icon.png")}">`;

  card.append(name, port, right, cost);
  if (!locked) card.onclick = () => onPick(c);
  return card;
}
