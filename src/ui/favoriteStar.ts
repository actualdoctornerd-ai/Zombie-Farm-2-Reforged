// The favorite star: one small button on every picture of a zombie the player owns.
//
// Pressing it marks that ONE zombie (not its species) as a favorite, and a favorite cannot be
// sold on the Black Market until it is unstarred. The mark is saved with the zombie's name
// (rosterLayout in the presentation blob; ownedZombies offline), so it follows the account.
// The lock is the player's own guard against a mis-tap, so it is enforced on this side:
// socialHooks.ts refuses the sale whatever screen it was started from.
import { msg as trMsg } from "../i18n";
import type { Hud } from "../hud";

/** Bubbles from a star after it changes, so a screen showing something derived from it (the
 *  "Sell this zombie" button) can repaint. */
export const FAVORITE_EVENT = "zombiefavorite";

/** Shown wherever a favorite is refused. */
export const FAVORITE_LOCK_TEXT = "Favorite: tap its star to allow a sale";

const STAR = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.2l3 6.3 6.9.9-5.1 4.8 1.3 6.8-6.1-3.4-6.1 3.4 1.3-6.8L2.1 9.4 9 8.5z"/></svg>`;

function paint(star: HTMLElement, name: string, on: boolean): void {
  star.classList.toggle("on", on);
  star.setAttribute("aria-pressed", String(on));
  star.title = on ? trMsg`${name} is a favorite. Tap to unstar.` : trMsg`Make ${name} a favorite`;
  star.setAttribute("aria-label", star.title);
}

/** The star for one owned zombie. `place` picks the corner (see .zfav in hud.css). */
export function favoriteStar(
  hud: Hud, z: { id: string; name: string }, place: "tl" | "tr" = "tl",
): HTMLButtonElement {
  const star = document.createElement("button");
  star.type = "button";
  star.className = `zfav ${place}`;
  star.dataset.zfav = z.id;
  star.dataset.zname = z.name;
  star.innerHTML = STAR;
  paint(star, z.name, !!hud.isZombieFavorite?.(z.id));
  // The tiles act on press (pick, inspect, remove): none of that is what a star tap means.
  star.onclick = (event) => {
    event.stopPropagation();
    const on = !hud.isZombieFavorite?.(z.id);
    if (!hud.onZombieFavorite?.(z.id, on)) return;
    // The same zombie can be on screen twice: its card over its Mausoleum tile.
    for (const twin of hud.el.querySelectorAll<HTMLElement>(".zfav")) {
      if (twin.dataset.zfav === z.id) paint(twin, twin.dataset.zname ?? z.name, on);
    }
    star.dispatchEvent(new CustomEvent(FAVORITE_EVENT, { bubbles: true }));
  };
  star.onkeydown = (event) => event.stopPropagation();
  return star;
}
