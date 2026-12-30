// The friend-invasions panel's Defense tab and the defense formation editor.

import { msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { favoriteStar } from "../favoriteStar";
import { markPrimary, openModal } from "../Modal";
import type { RosterEntry } from "../../zombie/types";
import {
  compactOrder, selectedCount, toggleSlot, type OrderSlots,
} from "../../raid/attackOrderSlots";
import { roleForGroup, PVP_DEFENSE_CAP, type PvpDefenseRole } from "../../raid/pvp";
import type { PvpDefenderPreviewView } from "./invasions";

/** What this module reads from openInvasionsPanel()'s own scope, beside its hud. Getters, so values
 *  are read live; the writable ones are variables openInvasionsPanel() owns and this module assigns. */
export interface InvasionsDefenseShared {
  readonly DEFENSE_ROLES: readonly PvpDefenseRole[];
  readonly ROLE_NAME: Readonly<Record<string, string>>;
  readonly TIER_STARS: (tier: number) => string;
  readonly body: HTMLDivElement;
  readonly close: () => void;
  readonly defenseStrip: (hud: Hud, defenders: PvpDefenderPreviewView[]) => HTMLElement;
  readonly formationList: (hud: Hud, defenders: PvpDefenderPreviewView[]) => HTMLElement;
  readonly paintPortrait: (el: HTMLElement, hud: Hud, z: RosterEntry) => void;
}

export function createInvasionsDefense(hud: Hud, shared: InvasionsDefenseShared) {

  // ---- Defense ----------------------------------------------------------------

  const renderDefense = () => {
    const holder = document.createElement("div");
    holder.className = "pvp-list";
    holder.textContent = tr("Loading your defense…");
    shared.body.appendChild(holder);
    void (async () => {
      const view = await (hud.getPvpDefense?.() ?? Promise.resolve(null));
      if (!holder.isConnected) return;
      holder.innerHTML = "";
      if (!view) {
        holder.textContent = tr("Couldn't load your defense — try again in a moment.");
        return;
      }
      const formation = view.mode === "formation";
      const note = document.createElement("p");
      note.className = "rd-intro";
      note.textContent = formation
        ? trMsg`When a friend invades, these zombies defend your farm — one of each kind, each with a job. Zombies play nice with each other, so no losses are permanent.`
        : trMsg`When a friend invades, these zombies defend your farm. Zombies play nice with each other, so no losses are permanent. Arrange your own line-up, or let the farm field its strongest automatically.`;
      holder.appendChild(note);

      if (view.error === "no_defense") {
        const empty = document.createElement("div");
        empty.className = "zr-empty";
        empty.textContent = tr("You need at least one zombie before anyone can invade you.");
        holder.appendChild(empty);
        return;
      }
      if (view.defense) {
        const summary = document.createElement("div");
        summary.className = "zteam-row pvp-row";
        const info = document.createElement("div");
        info.className = "zteam-info";
        const head = document.createElement("div");
        head.className = "zteam-nm";
        head.textContent = formation
          ? trMsg`Your farm's defenders (${view.defense.defenders.length})`
          : view.defense.authored
            ? trMsg`Your arranged defense (${view.defense.defenders.length})`
            : trMsg`Auto defense: your strongest ${view.defense.defenders.length}`;
        const sub = document.createElement("div");
        sub.className = "zteam-sub";
        sub.textContent =
          trMsg`Tier ${view.defense.tier} ${shared.TIER_STARS(view.defense.tier)} defense. Stronger defenders give more boosts — hold the farm and the reward is yours.`;
        info.append(head, sub, formation
          ? shared.formationList(hud, view.defense.defenders)
          : shared.defenseStrip(hud, view.defense.defenders));
        summary.appendChild(info);
        holder.appendChild(summary);
      }

      const actions = document.createElement("div");
      actions.className = "zbtns";
      const edit = document.createElement("button");
      edit.className = "zbtn deploy";
      edit.textContent = formation
        ? tr((view.defense?.authored ? "Choose defenders" : "Pick your defenders"))
        : tr((view.defense?.authored ? "Edit line-up" : "Arrange a line-up"));
      edit.onclick = () => openDefenseEditor(hud, view.unitIds, formation, () => {
        shared.body.innerHTML = "";
        renderDefense();
      });
      actions.appendChild(edit);
      // Fight it yourself. Only offered once a defense exists — there is nothing to
      // test before that, and the server would refuse with `no_defense` anyway.
      if (view.defense && hud.onTestPvpDefense) {
        const test = document.createElement("button");
        test.className = "zbtn store";
        test.textContent = tr("⚔ Test your defense");
        test.onclick = () => {
          shared.close();
          hud.onTestPvpDefense?.();
        };
        actions.appendChild(test);
      }
      if (view.defense?.authored) {
        const auto = document.createElement("button");
        auto.className = "zbtn store";
        auto.textContent = tr("Use strongest automatically");
        auto.onclick = async () => {
          auto.disabled = true;
          const err = await (hud.onSavePvpDefense?.([]) ?? Promise.resolve("offline"));
          if (err) { hud.showToast(tr("Couldn't update the defense.")); auto.disabled = false; return; }
          hud.showToast(tr("Defense set to automatic — your strongest stand guard."));
          shared.body.innerHTML = "";
          renderDefense();
        };
        actions.appendChild(auto);
      }
      holder.appendChild(actions);
    })();
  };

  function openDefenseEditor(
    hudRef: Hud,
    currentIds: string[],
    /** Formation mode fills one job per class, so the picker enforces one per class.
     *  CLASSIC mode fields the saved order as-is, any six — the same restriction there
     *  would refuse a playable line-up, so the editor keeps its old free-pick shape. */
    formation: boolean,
    afterSave: () => void
  ) {
    const roster = hudRef.getRoster?.() ?? [];
    const { panel: editorPanel, close: closeEditor } = openModal({
      host: hudRef.el, bgClass: "pvp-edit-bg", replaceSelector: ".pvp-edit-bg",
    });
    const wrap = document.createElement("div");
    wrap.className = "army-wrap zteam-edit";
    const head = document.createElement("div");
    head.className = "army-head";
    const grid = document.createElement("div");
    grid.className = "army-grid";
    const foot = document.createElement("div");
    foot.className = "army-foot";
    wrap.append(head, grid, foot);
    editorPanel.append(wrap);

    const cap = PVP_DEFENSE_CAP;
    const ownedIds = new Set(roster.map((z) => z.id));
    const byId = new Map(roster.map((z) => [z.id, z]));
    const roleOf = (id: string) => roleForGroup(byId.get(id)?.group);
    // ONE PER JOB. Each class fills its own job, so a second Regular has nowhere to
    // stand — picking one REPLACES the Regular already chosen rather than being
    // refused, which is the difference between a rule you can feel and one that just
    // says no. The server enforces the same thing per CLASS (`duplicate_class`), and
    // one class now maps to exactly one job, so the two rules are the same rule.
    let order: OrderSlots = [];
    for (const id of currentIds) {
      if (!ownedIds.has(id)) continue;
      if (formation) {
        const role = roleOf(id);
        if (!role || order.some((held) => held && roleOf(held) === role)) continue;
      }
      if (order.length < cap) order.push(id);
    }

    const title = document.createElement("h2");
    title.textContent = tr("Arrange your defense");
    const counter = document.createElement("span");
    counter.className = "army-count";
    head.append(title, counter);
    const blurb = document.createElement("p");
    blurb.className = "zteam-note";
    blurb.textContent = formation
      ? tr("One of each class — they each fill their own job.")
      : tr("They walk out in the order you pick.");
    head.append(blurb);

    const save = document.createElement("button");
    save.className = "raid-go";
    markPrimary(save);

    const refresh = () => {
      const n = selectedCount(order);
      const filled = new Set(order.filter(Boolean).map((id) => roleOf(id!)));
      counter.textContent = formation ? trMsg`${n} / ${cap} jobs filled` : trMsg`${n} / ${cap} standing`;
      counter.classList.toggle("short", !n);
      const empty = shared.DEFENSE_ROLES.filter((role) => !filled.has(role));
      if (formation) {
        blurb.textContent = empty.length === shared.DEFENSE_ROLES.length
          ? tr("One of each class — they each fill their own job.")
          : empty.length
            ? trMsg`No one on: ${empty.map((role) => shared.ROLE_NAME[role]).join(", ")}.`
            : tr("Every job filled — a full formation.");
      }
      for (const card of grid.querySelectorAll<HTMLElement>(".army-card")) {
        const id = card.dataset.id!;
        const at = order.indexOf(id);
        const role = roleOf(id);
        card.classList.toggle("sel", at >= 0);
        // Someone else already holds this job: still clickable (it swaps), but shown
        // as taken so the one-per-class rule is visible before the click, not after.
        card.classList.toggle("taken", formation && at < 0 && !!role && filled.has(role));
        const tick = card.querySelector<HTMLElement>(".tick");
        if (tick) tick.textContent = at >= 0 ? tr(String(at + 1)) : "";
      }
      save.textContent = n ? trMsg`Save defense of ${n}` : tr("Pick at least one");
      save.disabled = !n;
    };

    if (!roster.length) {
      const empty = document.createElement("div");
      empty.className = "zr-empty";
      empty.textContent = tr("You do not own any zombies yet.");
      grid.appendChild(empty);
    }
    // Any owned zombie can stand in the defense — resting ones included: the
    // defense is a plan the server snapshots, not who happens to be on the lawn.
    // Ordered by job, so the grid itself reads as one job per class.
    const roleRank = (group: string | undefined) => {
      const role = roleForGroup(group);
      const at = role ? shared.DEFENSE_ROLES.indexOf(role) : -1;
      return at < 0 ? shared.DEFENSE_ROLES.length : at; // a class with no job sorts last
    };
    const ranked = [...roster].sort((a, b) =>
      roleRank(a.group) - roleRank(b.group)
      || a.typeName.localeCompare(b.typeName) || a.name.localeCompare(b.name));
    for (const z of ranked) {
      const card = document.createElement("div");
      card.className = "army-card";
      card.dataset.id = z.id;
      const por = document.createElement("div");
      por.className = "army-por";
      shared.paintPortrait(por, hudRef, z);
      const nm = document.createElement("div");
      nm.className = "army-nm";
      nm.textContent = z.name;
      const ty = document.createElement("div");
      ty.className = "army-ty";
      ty.textContent = tr(z.typeName);
      const job = document.createElement("div");
      job.className = "army-st pvp-job";
      const role = roleForGroup(z.group);
      job.textContent = formation ? (role ? shared.ROLE_NAME[role] : tr("No job")) : "";
      const where = document.createElement("div");
      where.className = "army-st zteam-where";
      where.textContent = z.stored ? tr("Resting") : tr("On farm");
      const tick = document.createElement("span");
      tick.className = "tick";
      card.append(tick, por, nm, ty, job, where, favoriteStar(hudRef, z));
      card.onclick = () => {
        if (!formation) { order = toggleSlot(order, z.id, cap); refresh(); return; }
        const mine = roleForGroup(z.group);
        if (!mine) return; // no job to stand in
        if (order.includes(z.id)) order = order.filter((id) => id !== z.id);
        // Taking a job the player already filled REPLACES its holder, so a click
        // always does something rather than silently failing at the cap.
        else order = [...order.filter((id) => !id || roleOf(id) !== mine), z.id].slice(0, cap);
        refresh();
      };
      grid.appendChild(card);
    }

    const strongest = document.createElement("button");
    strongest.className = "raid-quick";
    strongest.textContent = formation ? tr("One of each class") : tr("Fill with current farm");
    strongest.onclick = () => {
      if (!formation) {
        order = roster.filter((z) => !z.stored).slice(0, cap).map((z) => z.id);
        refresh();
        return;
      }
      // First zombie of each JOB, in job order — the same shape the server's auto
      // snapshot builds, so "fill" and "leave it to the game" agree.
      const picked = new Map<string, string>();
      for (const z of ranked) {
        const role = roleForGroup(z.group);
        if (role && !picked.has(role)) picked.set(role, z.id);
      }
      order = [...picked.values()].slice(0, cap);
      refresh();
    };
    const clear = document.createElement("button");
    clear.className = "raid-quick";
    clear.textContent = tr("Clear");
    clear.onclick = () => { order = []; refresh(); };

    save.onclick = async () => {
      const ids = compactOrder(order);
      if (!ids.length) return;
      save.disabled = true;
      const err = await (hudRef.onSavePvpDefense?.(ids) ?? Promise.resolve("offline"));
      if (err) {
        hudRef.showToast(err === "duplicate_class"
          ? tr("Only one zombie of each class can stand — they each fill their own job.")
          : tr("Couldn't save the defense — try again in a moment."));
        save.disabled = false;
        return;
      }
      hudRef.showToast(tr("Defense saved — that's the order they'll stand in."));
      closeEditor();
      afterSave();
    };

    foot.append(strongest, clear, save);
    refresh();
  }

  return { renderDefense };
}
