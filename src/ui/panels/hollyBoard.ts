// The Holly leaderboard: the Christmas event's thousand best Holly growers and what each place
// wins at New Year. Shown inside the Holly Jolly Christmas quests and from Social → Holly
// Leaderboard (which still works after the last quest is done). Rendering only: the server ranks it
// (GET /leaderboard/holly) and src/christmasEvent.ts decides the prizes.
import { t as tr, msg as trMsg } from "../../i18n";
import type { Hud } from "../../hud";
import type { HollyBoard } from "../../net/api";
import { zombiePortrait } from "../../assets";
import { HOLLY_BOARD_SIZE, HOLLY_JOLLY_QUEST_IDS, hollyPrizes } from "../../christmasEvent";
import {
  BLITZEN_ZOMBIE_KEY, JACK_FROST_KEY, PRANCER_ZOMBIE_KEY, RUDOLPH_ZOMBIE_KEY,
} from "../../zombie/christmasZombies";
import { formatCount } from "../../statsView";
import { openModal } from "../Modal";

const PRIZE_NAMES: Record<string, string> = {
  [BLITZEN_ZOMBIE_KEY]: "Blitzen Zombie", [RUDOLPH_ZOMBIE_KEY]: "Rudolph Zombie",
  [PRANCER_ZOMBIE_KEY]: "Prancer Zombie", [JACK_FROST_KEY]: "Jack Frost",
};

/** "19 days left", "5 hours left"; "" once the event is over. */
export function hollyTimeLeft(ms: number): string {
  if (ms <= 0) return "";
  const hours = Math.ceil(ms / 3_600_000);
  if (hours >= 48) return trMsg`${Math.floor(hours / 24)} days left`;
  return hours === 1 ? tr("1 hour left") : trMsg`${hours} hours left`;
}

export function openHollyBoardPanel(hud: Hud): void {
  const { panel } = openModal({
    host: hud.el, bgClass: "lb-bg holly-bg", panelClass: "lb-panel",
    title: tr("Holly Leaderboard"), replaceSelector: ".lb-bg",
  });
  panel.append(...hollyBoardBody(hud));
}

/** The leaderboard inside a Holly Jolly Christmas quest's detail popup. Null when the quest is
 *  some other one, or this is the offline build (there is nobody to rank against). The quest
 *  popup re-renders on every quest event, so the caller keeps this one element rather than
 *  building (and re-fetching) a new one each time. */
export function hollyQuestBoard(hud: Hud, questId: string): HTMLElement | null {
  if (!HOLLY_JOLLY_QUEST_IDS.includes(questId) || !hud.getHollyBoard || !(hud.socialOnline?.() ?? false)) return null;
  const section = document.createElement("div");
  section.className = "qholly";
  const heading = document.createElement("div");
  heading.className = "qreward-title";
  heading.textContent = tr("Holly Leaderboard");
  section.append(heading, ...hollyBoardBody(hud, true));
  return section;
}

/** Status line + ranked rows, filled in once GET /leaderboard/holly answers. */
function hollyBoardBody(hud: Hud, compact = false): HTMLElement[] {
  const status = document.createElement("div");
  status.className = "lb-status";
  status.setAttribute("role", "status");
  status.textContent = tr("Counting Holly Berries…");
  const list = document.createElement("div");
  list.className = "prof-list lb-list" + (compact ? " holly-quest-list" : "");

  const row = (rank: number, name: string, value: string, self: boolean, prizes: string[]) => {
    const el = document.createElement("div");
    el.className = "prof-row lb-row";
    if (self) el.classList.add("lb-self");
    const place = document.createElement("span");
    place.className = "lb-rank";
    place.textContent = `#${rank}`;
    const who = document.createElement("span");
    who.className = "lb-name";
    who.textContent = name; // a player's own name
    const won = document.createElement("span");
    won.className = "holly-prizes";
    for (const key of prizes) {
      const label = tr(PRIZE_NAMES[key] ?? "");
      const img = document.createElement("img");
      img.loading = "lazy"; // up to 1,000 rows, most of them off screen
      img.src = zombiePortrait(key);
      img.alt = img.title = label;
      won.appendChild(img);
    }
    const count = document.createElement("span");
    count.className = "lb-value";
    count.textContent = value;
    el.append(place, who, won, count);
    list.appendChild(el);
  };

  const render = (board: HollyBoard) => {
    const left = hollyTimeLeft(board.endsAt - Date.now());
    status.textContent = left
      ? trMsg`Top ${formatCount(HOLLY_BOARD_SIZE)} win these zombies at New Year · ${left}`
      : tr("Final standings. Prizes are in the winners' Mausoleums.");
    // Every prize is worth seeing early on, so the first ten rows show even when unclaimed.
    for (let rank = 1; rank <= Math.max(10, board.entries.length); rank++) {
      const entry = board.entries[rank - 1];
      row(rank, entry?.name.trim() || tr(entry ? "Player" : "Nobody yet"),
        entry ? formatCount(entry.holly) : "0", !!entry?.self, hollyPrizes(rank));
    }
    if (board.me && board.me.rank > HOLLY_BOARD_SIZE) {
      row(board.me.rank, tr("You"), formatCount(board.me.holly), true, []);
    }
  };
  (hud.getHollyBoard?.() ?? Promise.reject(new Error("offline"))).then(
    (board) => { if (list.isConnected) render(board); },
    () => { status.textContent = tr("Couldn't load the leaderboard. Close and try again."); },
  );
  return [status, list];
}
