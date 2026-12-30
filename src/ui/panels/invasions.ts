// The Invasions panel (Social → Invasions): friend PvP's home.
//
// Three tabs, market-styled:
//   • Attack  — scout a friend's defense (score → reward tier, their line-up)
//               before committing, then launch the invasion.
//   • Defense — arrange your OWN defense: which owned zombies stand, in what
//               order (slot 1 emerges first), or fall back to the automatic
//               strongest pick. Shows your defense as attackers will meet it.
//   • History — the last 10 attacks and 10 defenses (watchable while their
//               recording survives), lifetime + trailing-week stats, and the
//               accumulated defense-reward backlog with one Claim-all button.
//
// The panel only ever asks the Hud hooks for things; every server call lives in
// main.ts. Nothing here runs unless PVP_UI_ENABLED let the entry point render.
import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { openModal } from "../Modal";
import { onFirstVisible } from "../onFirstVisible";
import type { RosterEntry } from "../../zombie/types";
import { visibleMutations } from "../../zombie/mutationVisibility";
import { PVP_ARMY_SIZE, PVP_DEFENSE_ROLES, PVP_MIN_LEVEL } from "../../raid/pvp";
import { hasSeenPvpTip, markPvpTipSeen } from "../../prefs";
import { setBadge } from "../badge";
import { createInvasionsHistory } from "./invasionsHistory";
import { createInvasionsDefense } from "./invasionsDefense";

/** Tim's one-off briefing, given the first time the Invasions panel opens. Defending
 *  is the one thing in the game the player never actually plays — the farm fights on
 *  its own while they are away — so the two rules that make the Defense tab make sense
 *  (one zombie per class, and nothing is ever lost) are said out loud once rather than
 *  left to be inferred from a screen of empty jobs. See prefs.hasSeenPvpTip. */
const PVP_INTRO_TIP =
  "Invadin' a neighbor is one thing, but defendin' yer OWN patch works a little different.\n" +
  "Yer army doesn't march out. The farm holds the line without ya, so pick yer strongest of EACH kind.\n" +
  "Don't fret, it's all in good fun. No zombie's ever lost defendin' the place. " +
  "They get right back up and dust themselves off!";

// ---- view types (structurally matched by net/api's results; main.ts passes the
// server payloads straight through) --------------------------------------------

export interface PvpRewardView { key: string; qty: number }

export interface PvpFightRowView {
  sessionId: string;
  otherName: string;
  finishedAt: number;
  attackerWon: boolean;
  attackScore: number;
  defenseScore: number;
  rewarded: boolean;
  claimableTier?: number;
  replayAvailable?: boolean;
}

export interface PvpStatLineView {
  attackWins: number;
  attackLosses: number;
  defenseWins: number;
  defenseLosses: number;
}

export interface PvpOverviewView {
  attacks: PvpFightRowView[];
  defenses: PvpFightRowView[];
  stats: { lifetime: PvpStatLineView; week: PvpStatLineView };
  claim: { count: number; rewards: PvpRewardView[]; more?: boolean };
  rewardedWinsToday: number;
  rewardedDefensesToday: number;
  rewardedWinsPerDay: number;
  rewardedDefensesPerDay: number;
}

export interface PvpDefenderPreviewView {
  key: string;
  name: string;
  mutation?: number;
  color?: [number, number, number];
  role?: string;
}

export interface PvpScoutView {
  error?: string;
  defenderName?: string;
  defenseScore?: number;
  attackerTier?: number;
  defenders?: PvpDefenderPreviewView[];
  authored?: boolean;
  pairAttacksToday?: number;
  pairAttackLimit?: number;
}

export interface PvpDefenseInfoView {
  mode?: string;
  unitIds: string[];
  defense: {
    score: number;
    tier: number;
    defenders: PvpDefenderPreviewView[];
    authored: boolean;
  } | null;
  error?: string;
}

// -------------------------------------------------------------------------------

const TIER_STARS = (tier: number) => "★".repeat(Math.max(1, Math.min(5, tier)));

function ago(ms: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return tr("just now");
  if (s < 3600) return trMsg`${Math.floor(s / 60)}m ago`;
  if (s < 86400) return trMsg`${Math.floor(s / 3600)}h ago`;
  return trMsg`${Math.floor(s / 86400)}d ago`;
}

function rewardLabel(hud: Hud, rewards: PvpRewardView[]): string {
  const name = (key: string) => tr(hud.boosts.find((b) => b.key === key)?.name ?? key);
  return rewards.map((r) => (r.qty > 1 ? `${name(r.key)} ×${r.qty}` : name(r.key))).join(", ");
}

/** Species-portrait pip strip for a defense line-up (emergence order). These are
 *  OTHER people's zombies (or built units), so only the static species portrait is
 *  available — no per-unit mutation render. */
function defenseStrip(hud: Hud, defenders: PvpDefenderPreviewView[]): HTMLElement {
  const strip = document.createElement("div");
  strip.className = "zteam-strip";
  for (const d of defenders) {
    const pip = document.createElement("div");
    pip.className = "zteam-pip";
    pip.title = tr(d.name);
    const portrait = hud.zombiePortraitOf?.(d.key) ?? "";
    if (portrait) pip.style.backgroundImage = `url(${portrait})`;
    strip.appendChild(pip);
  }
  return strip;
}

/** The jobs a formation defense fills, front to back — ONE PER CLASS, which is why
 *  there are six of them and not five: Headless tanks, Large is the brute, Small its
 *  ammunition, Garden heals, and Normal and Girl are a reinforcement job EACH. Those
 *  two do identical work, and are still two jobs rather than one job with two holders
 *  (owner's ruling) — which is also what lets the picker count jobs and be right, since
 *  the job list and the class list are now the same six things. */
const DEFENSE_ROLES = PVP_DEFENSE_ROLES;

/** The job's NAME, for the picker ("who stands here"). ROLE_LABEL below says what the
 *  job DOES, which is what a finished line-up wants to show instead. */
const ROLE_NAME: Readonly<Record<string, string>> = {
  tank: "Front line",
  brute: "Heavy",
  mini: "Ammo",
  line: "Reinforcement (Normal)",
  girl: "Reinforcement (Girl)",
  support: "Healer",
};

const ROLE_LABEL: Readonly<Record<string, string>> = {
  tank: "Holds the front",
  brute: "Heavy hitter",
  mini: "Little terror",
  line: "Normal reinforcement",
  girl: "Girl reinforcement",
  support: "Heals the line",
};

/** The formation, one row per job: portrait, who is filling it, what it does. */
function formationList(hud: Hud, defenders: PvpDefenderPreviewView[]): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "pvp-roles";
  for (const d of defenders) {
    const row = document.createElement("div");
    row.className = "pvp-role";
    const pip = document.createElement("div");
    pip.className = "zteam-pip";
    const portrait = hud.zombiePortraitOf?.(d.key) ?? "";
    if (portrait) pip.style.backgroundImage = `url(${portrait})`;
    const text = document.createElement("div");
    text.className = "pvp-role-text";
    const who = document.createElement("div");
    who.className = "pvp-role-name";
    who.textContent = tr(d.name);
    const job = document.createElement("div");
    job.className = "zteam-sub";
    job.textContent = tr(ROLE_LABEL[d.role ?? ""] ?? "Defender");
    text.append(who, job);
    row.append(pip, text);
    wrap.appendChild(row);
  }
  return wrap;
}

/** Portrait tile for an OWN roster entry (mutation-aware, deferred). */
function paintPortrait(el: HTMLElement, hud: Hud, z: RosterEntry): void {
  const portrait = hud.zombiePortraitOf ? hud.zombiePortraitOf(z.key) : "";
  if (portrait) el.style.backgroundImage = `url(${portrait})`;
  if (!hud.zombieMutationPortraitOf) return;
  onFirstVisible(el, () => {
    void hud.zombieMutationPortraitOf?.(
      z.key, visibleMutations(z.id, z.mutation), z.color, () => el.isConnected,
    )
      .then((image) => { if (el.isConnected) el.style.backgroundImage = `url(${image})`; })
      .catch(() => { /* retain the static species portrait */ });
  });
}

export function openInvasionsPanel(hud: Hud) {
  const { panel, close } = openModal({
    host: hud.el, bgClass: "pvp-bg", panelClass: "pvp-panel",
    title: tr("Invasions"), replaceSelector: ".pvp-bg",
  });

  if (!hud.socialOnline?.()) {
    const note = document.createElement("p");
    note.className = "rd-intro";
    note.textContent = tr("Friend invasions are an online feature — sign in from the Friends panel to take part.");
    panel.appendChild(note);
    return;
  }
  const myLevel = hud.getPlayerLevel?.() ?? 0;
  if (myLevel < PVP_MIN_LEVEL) {
    const note = document.createElement("p");
    note.className = "rd-intro";
    note.textContent = trMsg`Friend invasions open at level ${PVP_MIN_LEVEL} — get the farm going first!`;
    panel.appendChild(note);
    return;
  }

  const tabs = document.createElement("div");
  tabs.className = "mkt-tabs pvp-tabs";
  const body = document.createElement("div");
  body.className = "pvp-body";
  panel.append(tabs, body);

  // First open only: Tim explains defending before the player meets the Defense tab.
  // Fired after the panel is built (Tim layers over it at z-index 44), and never
  // awaited — the tabs stay usable behind him and the notice dismisses itself.
  if (!hasSeenPvpTip()) {
    markPvpTipSeen();
    void hud.timSays(PVP_INTRO_TIP, "Got it!");
  }

  // The overview backs the Attack pips AND the whole History tab; fetched once per
  // panel open, re-fetched after anything that changes it (a claim).
  let overview: PvpOverviewView | null = null;
  let overviewPending: Promise<void> | null = null;
  const loadOverview = (force = false): Promise<void> => {
    if (overview && !force) return Promise.resolve();
    overviewPending ??= (async () => {
      try { overview = (await hud.getPvpOverview?.()) ?? null; }
      catch { /* keep whatever we had */ }
      overviewPending = null;
    })();
    return overviewPending;
  };

  let current = "Attack";
  const tabButtons = new Map<string, HTMLButtonElement>();
  for (const name of ["Attack", "Defense", "History"] as const) {
    const tab = document.createElement("button");
    tab.className = "mkt-tab";
    tab.textContent = tr(name);
    tab.onclick = () => { current = name; render(); };
    tabButtons.set(name, tab);
    tabs.appendChild(tab);
  }

  // The panel opens on Attack, so an invasion the player has not seen would sit one
  // tab away with nothing pointing at it. The dot rides the History tab until they go
  // there — the same dot, from the same state, as the one on the dock behind them.
  const paintHistoryBadge = () => {
    const tab = tabButtons.get("History");
    if (!tab) return;
    const on = hud.socialBadges().invaded;
    setBadge(tab, on, on ? "your farm was invaded" : "");
  };

  const render = () => {
    for (const [name, tab] of tabButtons) tab.classList.toggle("sel", name === current);
    body.innerHTML = "";
    if (current === "Attack") renderAttack();
    else if (current === "Defense") renderDefense();
    else renderHistory();
    paintHistoryBadge();
  };

  // ---- Attack -----------------------------------------------------------------

  const renderAttack = () => {
    const pips = document.createElement("div");
    pips.className = "pvp-pips";
    body.appendChild(pips);
    const paintPips = () => {
      if (!overview) { pips.textContent = tr("Loading…"); return; }
      pips.textContent =
        trMsg`Rewarded wins today: ${overview.rewardedWinsToday}/${overview.rewardedWinsPerDay}${tr(overview.rewardedWinsToday >= overview.rewardedWinsPerDay
          ? " — the rest are for bragging rights."
          : "")}`;
    };
    paintPips();
    void loadOverview().then(() => { if (pips.isConnected) paintPips(); });

    // Online mode only reaches here, so getFriends IS the server list — no offline
    // placeholder rows to filter. A friend with an unknown cached level stays
    // invadable; the server's own gate answers if they are actually too new.
    const friends = hud.getFriends?.() ?? [];
    if (!friends.length) {
      const empty = document.createElement("div");
      empty.className = "zr-empty";
      empty.textContent = tr("No friends yet — add some in the Friends panel, then come invade them (kindly).");
      body.appendChild(empty);
      return;
    }
    const list = document.createElement("div");
    list.className = "pvp-list";
    body.appendChild(list);
    for (const f of friends) {
      const row = document.createElement("div");
      row.className = "zteam-row pvp-row";
      const info = document.createElement("div");
      info.className = "zteam-info";
      const nm = document.createElement("div");
      nm.className = "zteam-nm";
      nm.textContent = f.name; // account-controlled → textContent
      info.appendChild(nm);
      const sub = document.createElement("div");
      sub.className = "zteam-sub";
      sub.textContent = f.level != null ? trMsg`Level ${f.level}` : "";
      info.appendChild(sub);
      const detail = document.createElement("div");
      detail.className = "pvp-scout";
      info.appendChild(detail);

      const actions = document.createElement("div");
      actions.className = "zbtns zteam-actions";
      const locked = f.level != null && f.level < PVP_MIN_LEVEL;
      const scout = document.createElement("button");
      scout.className = "zbtn store";
      scout.textContent = tr("Scout");
      const invade = document.createElement("button");
      invade.className = "zbtn deploy";
      invade.textContent = tr("Invade ⚔");
      invade.title = trMsg`Send ${PVP_ARMY_SIZE} zombies at ${f.name}'s defense. Nobody gets hurt for real — stronger defenders give more boosts.`;
      if (locked) {
        scout.disabled = true;
        invade.disabled = true;
        sub.textContent = trMsg`Level ${f.level} — their farm opens for invasions at level ${PVP_MIN_LEVEL}.`;
      }
      scout.onclick = async () => {
        scout.disabled = true;
        detail.textContent = tr("Scouting…");
        const view = await (hud.onScoutPvpDefense?.(f.id) ?? Promise.resolve(null));
        scout.disabled = false;
        detail.innerHTML = "";
        if (!view || view.error) {
          detail.textContent =
            view?.error === "no_defense" ? tr("No zombies on their farm — nothing to fight!")
            : view?.error === "defender_level" ? trMsg`Their farm opens for invasions at level ${PVP_MIN_LEVEL}.`
            : tr("Scouting failed — try again in a moment.");
          return;
        }
        const tier = view.attackerTier ?? 1;
        const line = document.createElement("div");
        line.className = "zteam-sub";
        line.textContent =
          trMsg`Tier ${tier} ${TIER_STARS(tier)} defense · ${view.defenders?.length ?? 0} defenders · ${view.authored ? tr("arranged") : tr("auto")}${(view.pairAttacksToday ?? 0) > 0
            ? trMsg` · ${view.pairAttacksToday}/${view.pairAttackLimit} attacks today`
            : ""}`;
        detail.appendChild(line);
        if (view.defenders?.length) detail.appendChild(defenseStrip(hud, view.defenders));
      };
      invade.onclick = () => {
        close();
        hud.onInvadeFriend?.(f.id, f.name);
      };
      actions.append(scout, invade);
      row.append(info, actions);
      list.appendChild(row);
    }
  };

  // invasionsDefense.ts: The friend-invasions panel's Defense tab and the defense formation editor.
  const { renderDefense } = createInvasionsDefense(hud, {
    get DEFENSE_ROLES() { return DEFENSE_ROLES; },
    get ROLE_NAME() { return ROLE_NAME; },
    get TIER_STARS() { return TIER_STARS; },
    get body() { return body; },
    get close() { return close; },
    get defenseStrip() { return defenseStrip; },
    get formationList() { return formationList; },
    get paintPortrait() { return paintPortrait; },
  });

  // invasionsHistory.ts: The friend-invasions panel's History tab: past attacks and defenses, and their replays.
  const { renderHistory } = createInvasionsHistory(hud, {
    get ago() { return ago; },
    get body() { return body; },
    get close() { return close; },
    get loadOverview() { return loadOverview; },
    get overview() { return overview; },
    get paintHistoryBadge() { return paintHistoryBadge; },
    get rewardLabel() { return rewardLabel; },
  });

  render();
  void loadOverview();
  // Pull a fresh friends list (levels included) and repaint the Attack tab if the
  // player is still looking at it — the cached list can predate this session.
  void hud.refreshFriends?.().then(() => {
    if (current === "Attack" && body.isConnected) render();
  }).catch(() => { /* cached list stands */ });
}
