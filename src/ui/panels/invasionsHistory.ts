// The friend-invasions panel's History tab: past attacks and defenses, and their replays.

import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { markPrimary } from "../Modal";
import type { PvpFightRowView, PvpOverviewView, PvpRewardView, PvpStatLineView } from "./invasions";

/** What this module reads from openInvasionsPanel()'s own scope, beside its hud. Getters, so values
 *  are read live; the writable ones are variables openInvasionsPanel() owns and this module assigns. */
export interface InvasionsHistoryShared {
  readonly ago: (ms: number) => string;
  readonly body: HTMLDivElement;
  readonly close: () => void;
  readonly loadOverview: (force?: boolean) => Promise<void>;
  readonly overview: PvpOverviewView | null;
  readonly paintHistoryBadge: () => void;
  readonly rewardLabel: (hud: Hud, rewards: PvpRewardView[]) => string;
}

export function createInvasionsHistory(hud: Hud, shared: InvasionsHistoryShared) {

  // ---- History ----------------------------------------------------------------

  const renderHistory = () => {
    const holder = document.createElement("div");
    holder.className = "pvp-list";
    holder.textContent = tr("Loading…");
    shared.body.appendChild(holder);
    void shared.loadOverview().then(() => {
      if (!holder.isConnected) return;
      holder.innerHTML = "";
      if (!shared.overview) {
        holder.textContent = tr("Couldn't load the invasion history — try again in a moment.");
        return;
      }
      const view = shared.overview;

      // Claim banner — the whole backlog, however old the fights.
      if (view.claim.count > 0) {
        const banner = document.createElement("div");
        banner.className = "zteam-row pvp-row pvp-claim";
        const info = document.createElement("div");
        info.className = "zteam-info";
        const head = document.createElement("div");
        head.className = "zteam-nm";
        head.textContent = trMsg`🛡 ${view.claim.count} defense${view.claim.count === 1 ? "" : tr("s")} held — reward waiting`;
        const sub = document.createElement("div");
        sub.className = "zteam-sub";
        sub.textContent = shared.rewardLabel(hud, view.claim.rewards) || tr("Boost bundle");
        info.append(head, sub);
        const claim = document.createElement("button");
        claim.className = "zbtn deploy";
        claim.textContent = tr("Claim all");
        markPrimary(claim);
        claim.onclick = async () => {
          claim.disabled = true;
          const got = await (hud.onClaimAllPvpDefense?.() ?? Promise.resolve(null));
          if (!got || !got.claimed) {
            hud.showToast(tr("Nothing could be claimed just now."));
            claim.disabled = false;
            return;
          }
          hud.showToast(trMsg`Defense rewards claimed: ${shared.rewardLabel(hud, got.rewards)}!`, 6000);
          await shared.loadOverview(true);
          shared.body.innerHTML = "";
          renderHistory();
        };
        banner.append(info, claim);
        holder.appendChild(banner);
      }

      // Stats: lifetime and the trailing week, both roles.
      const stats = document.createElement("div");
      stats.className = "pvp-stats";
      const line = (label: string, s: PvpStatLineView) =>
        `${label}: attacks ${s.attackWins}W–${s.attackLosses}L · defenses ${s.defenseWins}W–${s.defenseLosses}L`;
      const lifetime = document.createElement("div");
      lifetime.className = "zteam-sub";
      lifetime.textContent = tr(line("All time", view.stats.lifetime));
      const week = document.createElement("div");
      week.className = "zteam-sub";
      week.textContent = tr(line("Last 7 days", view.stats.week));
      stats.append(lifetime, week);
      holder.appendChild(stats);

      const section = (label: string, rows: PvpFightRowView[], role: "attacker" | "defender") => {
        const hd = document.createElement("div");
        hd.className = "fr-inbox-h";
        hd.textContent = tr(label);
        holder.appendChild(hd);
        if (!rows.length) {
          const empty = document.createElement("div");
          empty.className = "zr-empty";
          empty.textContent = role === "attacker"
            ? tr("No attacks yet — scout a friend in the Attack tab.")
            : tr("Nobody has invaded your farm yet.");
          holder.appendChild(empty);
          return;
        }
        for (const row of rows) {
          const el = document.createElement("div");
          el.className = "zteam-row pvp-row";
          const info = document.createElement("div");
          info.className = "zteam-info";
          const nm = document.createElement("div");
          nm.className = "zteam-nm";
          const who = document.createElement("b");
          who.textContent = row.otherName; // account-controlled → textContent
          const youWon = role === "attacker" ? row.attackerWon : !row.attackerWon;
          // Both roles state the verdict in as many words. The defense rows used to
          // describe the EVENT and leave the reader to infer the result from it
          // ("raided your farm" = you lost) while the attack rows right above said
          // "victory"/"repelled" outright — which is why players reported that the
          // history does not tell them whether an invasion beat their defense.
          const verdict = document.createElement("b");
          verdict.className = `pvp-verdict ${youWon ? "won" : "lost"}`;
          if (role === "attacker") {
            verdict.textContent = row.attackerWon ? tr("VICTORY") : tr("REPELLED");
            nm.append(tr("⚔ You invaded "), who, " — ", verdict);
          } else {
            verdict.textContent = row.attackerWon ? tr("DEFENSE LOST") : tr("DEFENSE HELD");
            nm.append("🛡 ", who, tr(" invaded you — "), verdict);
          }
          const sub = document.createElement("div");
          sub.className = "zteam-sub";
          const paid = youWon
            ? (row.rewarded ? (row.claimableTier ? "reward waiting" : "rewarded") : "past the daily cap — no reward")
            : "";
          // The two scores come down with every row and were being dropped on the
          // floor. They are the only thing that says HOW close it was, and the only
          // way to see that without them was to sit through the replay.
          const score = trMsg`⚔ ${row.attackScore} vs 🛡 ${row.defenseScore}`;
          sub.textContent = [shared.ago(row.finishedAt), score, paid].filter(Boolean).join(" · ");
          info.append(nm, sub);
          el.appendChild(info);
          if (row.replayAvailable) {
            const watch = document.createElement("button");
            watch.className = "zbtn store";
            watch.textContent = tr("▶ Watch");
            watch.onclick = () => {
              shared.close();
              hud.onWatchPvpReplay?.(row.sessionId);
            };
            el.appendChild(watch);
          }
          holder.appendChild(el);
        }
      };
      section("⚔ Your attacks", view.attacks, "attacker");
      section("🛡 Invasions against you", view.defenses, "defender");
      // Looked at — put the dot out. Stamped from the list actually on screen (not
      // from the boot value), because a fight that settled since boot is now visible
      // here too, and leaving the mark behind it would re-light the dot next launch.
      hud.markInvasionsSeen(view.defenses[0]?.finishedAt ?? null);
      shared.paintHistoryBadge();
    });
  };

  return { renderHistory };
}
