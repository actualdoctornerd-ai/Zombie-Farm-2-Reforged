// The HUD's top bar: the gold, brains, XP and Life Force chips, the account name, and
// fitting the bar to the screen. Split out of hud.ts.
import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { fitRow, fitTexts } from "../fitText";
import { lifeForceProgress } from "../../lifeForce";
import { openLifeForce as openLifeForcePanel } from "../panels/lifeForce";
import { UI } from "../hudHelpers";

export function chip(_hud: Hud, icon: string): [HTMLElement, HTMLElement] {
  const c = document.createElement("div");
  c.className = "chip";
  const img = document.createElement("img");
  img.src = UI(icon);
  const val = document.createElement("span");
  c.append(img, val);
  return [c, val];
}

/** The Life Force chip: a level badge and progress bar on wide layouts, with a compact
 *  symbol and value in portrait (see hud.css). Tapping it opens the Life Force panel. */
export function buildLifeForceChip(hud: Hud): HTMLElement {
  const chip = document.createElement("div");
  chip.className = "lf-chip";
  chip.tabIndex = 0;
  chip.setAttribute("role", "button");
  const ring = document.createElement("div");
  ring.className = "lf-ring";
  hud.lfBadge = document.createElement("div");
  hud.lfBadge.className = "lf-badge";
  const track = document.createElement("div");
  track.className = "lf-track";
  hud.lfFill = document.createElement("div");
  hud.lfFill.className = "lf-fill";
  track.appendChild(hud.lfFill);
  chip.append(ring, hud.lfBadge, track);
  hud.lfChip = chip;
  const open = () => {
    hud.levelChip?.classList.remove("xp-details-open");
    openLifeForcePanel(hud.el, hud.state.lifeForce);
  };
  chip.addEventListener("click", (e) => { e.stopPropagation(); open(); });
  chip.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    open();
  });
  return chip;
}

/** Redraw the Life Force chip from the derived total (GameState.lifeForce). */
export function refreshLifeForceChip(hud: Hud) {
  if (!hud.lfChip) return;
  const p = lifeForceProgress(hud.state.lifeForce);
  const pct = Math.round(p.progress * 100);
  hud.lfBadge.textContent = tr(String(p.level));
  hud.lfFill.style.width = `${pct}%`;
  hud.lfChip.style.setProperty("--lf", `${pct}%`);
  hud.lfChip.setAttribute(
    "aria-label",
    trMsg`Life Force level ${p.level}: ${p.total.toLocaleString()}${p.next === null ? "" : trMsg` of ${p.next.toLocaleString()}`}. Opens details.`
  );
}

export function buildTopBar(hud: Hud) {
  const bar = document.createElement("div");
  bar.className = "topbar";
  const gear = document.createElement("button");
  gear.className = "gear";
  const gimg = document.createElement("img");
  gimg.src = UI("menu_settings_icon.png");
  gear.appendChild(gimg);
  gear.onclick = () => hud.openSettings();

  const chips = document.createElement("div");
  chips.className = "chips";
  const [g, gv] = hud.chip("topbar_money_icon.png");
  const [b, bv] = hud.chip("topbar_brain_icon.png");
  const [z, zv] = hud.chip("topbar_zombie_icon.png");
  hud.goldEl = gv;
  hud.brainsEl = bv;
  hud.zombiesEl = zv;
  const lv = document.createElement("div");
  lv.className = "chip level-chip";
  lv.tabIndex = 0;
  lv.setAttribute("role", "button");
  lv.setAttribute("aria-expanded", "false");
  hud.levelChip = lv;
  const star = document.createElement("img");
  star.src = UI("topbar_level_icon.png");
  star.style.height = "18px";
  // Portrait phones draw the level as a bare star that fills with XP (hud.css): a
  // dimmed copy underneath, the lit copy clipped to the progress.
  const starLit = document.createElement("img");
  starLit.src = UI("topbar_level_icon.png");
  starLit.className = "lvl-star-lit";
  star.className = "lvl-star";
  hud.levelEl = document.createElement("span");
  const track = document.createElement("div");
  track.className = "xpbar";
  hud.xpFill = document.createElement("div");
  hud.xpFill.className = "xpfill";
  track.appendChild(hud.xpFill);
  hud.xpDetails = document.createElement("div");
  hud.xpDetails.className = "xp-details";
  hud.xpDetails.setAttribute("role", "tooltip");
  lv.append(star, starLit, hud.levelEl, track, hud.xpDetails);
  const toggleXpDetails = () => {
    const open = lv.classList.toggle("xp-details-open");
    lv.setAttribute("aria-expanded", String(open));
  };
  lv.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleXpDetails();
  });
  lv.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    toggleXpDetails();
  });
  document.addEventListener("click", () => {
    lv.classList.remove("xp-details-open");
    lv.setAttribute("aria-expanded", "false");
  });
  chips.append(g, b, z, lv, buildLifeForceChip(hud));

  const spacer = document.createElement("div");
  spacer.className = "spacer";
  // Invisible developer hotspot: a transparent button tucked just to the left of
  // the nameplate. Clicking it opens the (otherwise hidden) Developer menu.
  // DEV BUILDS ONLY: `import.meta.env.DEV` is statically false in production, so
  // Vite tree-shakes this branch (and the openDevMenu it references) out of the
  // shipped bundle. The dev menu is a convenience, never a security boundary —
  // gameplay authority is being moved server-side — but it must not ship.
  const devHot = import.meta.env.DEV ? document.createElement("button") : null;
  if (devHot) {
    devHot.className = "devhot";
    devHot.title = ""; // stays invisible / unlabelled
    devHot.onclick = () => hud.openDevMenu();
  }
  const name = document.createElement("div");
  name.className = "nameplate";
  name.textContent = tr("Zombie Farmer");
  name.title = hud.playMode === "local" ? tr("Local Farm") : tr("Account");
  name.setAttribute("role", "button");
  // Clicking your name opens the Account menu (who you're signed in as + Sign
  // out). Profile SWITCHING is intentionally not exposed here for now (see
  // openProfiles) — the friend code / add / gift / visit all live in Friends.
  name.onclick = () => hud.openProfiles();
  hud.nameEl = name;
  hud.playStatusEl = document.createElement("button");
  hud.playStatusEl.className = "play-status local";
  hud.playStatusEl.textContent = tr("LOCAL FARM");
  hud.playStatusEl.setAttribute("type", "button");
  hud.playStatusEl.setAttribute("aria-label", tr("Current farm: Local Farm. Choose Local or Online."));
  hud.playStatusEl.title = tr("Choose Local or Online");
  hud.playStatusEl.onclick = () => {
    if (hud.playMode === "online" && hud.onSyncRequested) hud.onSyncRequested();
    else hud.openProfiles();
  };

  // Account button: a person icon just right of the nameplate. Opens the same
  // Account menu; stays visible on mobile (where the nameplate is hidden), so
  // Sign out is reachable on every platform.
  const prof = document.createElement("button");
  prof.className = "profbtn";
  prof.title = hud.playMode === "local" ? tr("Local Farm") : tr("Account");
  prof.setAttribute("aria-label", prof.title);
  const profImg = document.createElement("img");
  profImg.src = UI("Icon_Quest_Social.png");
  prof.appendChild(profImg);
  prof.onclick = () => hud.openProfiles();

  bar.append(gear, chips, spacer, ...(devHot ? [devHot] : []), hud.playStatusEl, name, prof);
  hud.el.appendChild(bar);
  hud.fitChips = chips;
  hud.fitVals = [hud.goldEl, hud.brainsEl, hud.zombiesEl];
  if (typeof matchMedia === "function") {
    hud.compactMq = matchMedia("(orientation: portrait) and (max-width: 430px)");
    hud.compactMq.addEventListener("change", () => hud.update());
  }
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => fitTopBar(hud, true)).observe(bar);
  refreshName(hud);
}

/** Re-fit the top-bar text. update() runs often, so skip unless the text or the bar
 *  width changed; the ResizeObserver forces a pass when the width does. */
export function fitTopBar(hud: Hud, force = false) {
  if (!hud.fitChips) return;
  const key = [...hud.fitVals, hud.nameEl].map((el) => el.textContent).join("|") + "@" + Math.round(hud.el.clientWidth);
  if (!force && key === hud.fitKey) return;
  hud.fitKey = key;
  fitRow(hud.fitChips, hud.fitVals);
  fitTexts([hud.nameEl]);
}

export function refreshAccount(hud: Hud) {
  refreshName(hud);
}

// The top-right nameplate shows the signed-in account name (falling back to the
// default "Zombie Farmer" when offline / signed out).
export function refreshName(hud: Hud) {
  if (!hud.nameEl) return;
  const acct = hud.myAccount?.();
  hud.nameEl.textContent = acct?.name || tr("Zombie Farmer");
  fitTopBar(hud);
}
