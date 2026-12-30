// Zombie Pot (combiner): pick two zombies, preview odds, combine.
// Takes the Hud instance as its first argument.

import { html as trHtml, msg as trMsg, t as tr } from "../../i18n";
import type { Hud } from "../../hud";
import { favoriteStar } from "../favoriteStar";
import { UI, magnifierButton } from "../hudHelpers";
import { RosterEntry } from "../../zombie/types";
// Species-aware: an Eyebiscus wears Carrot's bit but is never called a Carrot.
import { mutationLabelFor } from "../../zombie/mutationDisplay";
import { COMBINE_SPECIAL_LEVEL } from "../../zombie/combineSpecies";
import { bindBackdropDismiss } from "../Modal";
import { onFirstVisible } from "../onFirstVisible";
import { keepScroll } from "../viewState";
import { rosterInfo } from "./zombies";
import { fmtTimer } from "../../formatTime";

// ---- Zombie Pot: combine two zombies (tap the placed Zombie Pot) ----
export function openCombiner(hud: Hud) {
  // Stop the outgoing panel's ticker before its DOM goes: removing the element
  // leaves its 250ms interval alive on a detached tree for the rest of the session,
  // and each reopen used to add another.
  hud.combinerStop?.();
  document.querySelector("#hud .cmb-bg")?.remove();
  const bg = document.createElement("div");
  bg.className = "panelbg cmb-bg";
  const panel = document.createElement("div");
  panel.className = "panel";
  const x = document.createElement("button");
  x.className = "panelclose";
  const xi = document.createElement("img");
  xi.src = UI("button_close.png");
  x.appendChild(xi);
  x.onclick = () => { stop(); bg.remove(); };
  const wrap = document.createElement("div");
  wrap.className = "cmb";
  panel.append(x, wrap);
  bg.appendChild(panel);
  bindBackdropDismiss(bg, () => { stop(); bg.remove(); });
  hud.el.appendChild(bg);

  const portraitOf = (key: string) => hud.zombiePortraitOf?.(key) ?? "";
  // A heavily mutated zombie can be unrecognisable — a pumpkin head and a celery
  // arm hide most of the body. Every tile in this panel names the SPECIES as well,
  // so the player can tell what they are actually putting in (tester request).
  const typeNameOf = (key: string) =>
    hud.blackMarketZombieCards.find((card) => card.cfg.key === key)?.name
    ?? hud.zombieCards.find((card) => card.cfg.key === key)?.name
    ?? key;
  const typeLine = (text: string) => {
    const el = document.createElement("div");
    el.className = "cmb-sty";
    el.textContent = tr(text);
    return el;
  };
  // Marks a tile whose zombie is resting in the Mausoleum rather than on the farm.
  // Both can be combined, so the badge is the only thing telling them apart.
  const storedTag = () => {
    const el = document.createElement("div");
    el.className = "cmb-zstored";
    el.textContent = tr("Stored");
    el.title = tr("Resting in the Mausoleum");
    return el;
  };
  // The same corner magnifier the Market cards carry: it opens this individual's
  // inspect card so its class, stats, mutations and abilities can be read before it
  // goes in the pot. Deliberately WITHOUT the card's Store/Sell/Deploy row (`id`
  // omitted) — acting on a zombie from inside the picker would leave it selected in
  // a slot while it left the roster.
  const inspectButton = (z: RosterEntry) =>
    magnifierButton(trMsg`See ${z.name}'s card`, "See this zombie's card",
      () => hud.openZombieInfo({ ...rosterInfo(hud, z), id: undefined }));
  const showPortrait = (
    el: HTMLElement,
    key: string,
    mutation: number,
    color?: [number, number, number],
  ) => {
    const fallback = portraitOf(key) || portraitOf("ZombieActorRegularTier1");
    if (fallback) el.style.backgroundImage = `url(${fallback})`;
    if (!hud.zombieMutationPortraitOf) return;
    // Only the tiles the player scrolls to pay for a portrait: the picker lists the
    // whole roster (farm + Mausoleum) but shows about a fifth of it at a time.
    onFirstVisible(el, () => {
      void hud.zombieMutationPortraitOf?.(key, mutation, color, () => el.isConnected)
        .then((portrait) => {
          if (el.isConnected) el.style.backgroundImage = `url(${portrait})`;
        })
        .catch(() => { /* retain the static species portrait */ });
    });
  };

  // Selection state for the idle (pick-two) view.
  let pickA: string | null = null;
  let pickB: string | null = null;
  let timer: number | undefined;
  const stop = () => { if (timer !== undefined) { clearInterval(timer); timer = undefined; } };
  // Registered once for the panel's lifetime, NOT cleared inside stop(): the views
  // call stop() themselves before installing a fresh interval, so clearing the
  // handle there would leave the newest ticker unreachable — which is the leak this
  // is here to prevent. A stale handle is harmless; stop() is idempotent.
  hud.combinerStop = stop;

  // The Pot is a building as well as a workshop, and tapping it opens THIS panel
  // rather than the object sheet — so this is the only way through to moving or
  // shelving the thing itself. Deliberately quieter than Combine/Collect: it is
  // about the furniture, not about what is cooking in it.
  const objectOptionsButton = () => {
    const b = document.createElement("button");
    b.className = "zbtn locate cmb-options";
    b.textContent = tr("Move / Store pot");
    b.onclick = () => { stop(); bg.remove(); hud.onPotObjectOptions?.(); };
    return b;
  };

  // --- BUSY view: the two parents + a progress bar while the combine runs,
  //     then the finished zombie on its own once it is ready to collect. ---
  const renderBusy = () => {
    const st = hud.getPotStatus?.();
    if (!st || !st.busy) { stop(); renderIdle(); return; }
    // Which of the two layouts is on screen. The combine can finish under the
    // ticking timer, so tick() rebuilds when this flips.
    const done = !!st.result;
    wrap.innerHTML = "";
    const head = document.createElement("div");
    head.className = "cmb-head";
    head.innerHTML = trHtml`<h2>Zombie Pot</h2>`;
    const t = document.createElement("span");
    t.className = "cmb-time";
    head.appendChild(t);

    const note = document.createElement("div");
    note.className = "cmb-note";

    // Latched across the async collect so the 250ms tick can't re-enable the
    // button under an in-flight hand-off and collect the same job twice. Shared by
    // both destinations so the crypt button cannot double-collect the farm's job.
    let collecting = false;
    const collect = async (button: HTMLButtonElement, toCrypt: boolean) => {
      if (collecting) return;
      collecting = true;
      button.disabled = true;
      const name = await hud.onCollectCombine?.(toCrypt);
      // Collected: the pot is empty again, so go back to the pick-two view.
      if (name) { stop(); renderIdle(); return; }
      collecting = false;
    };
    const go = document.createElement("button");
    go.className = "cmb-go";
    go.textContent = tr("Collect");
    go.onclick = () => void collect(go, false);
    // The Mausoleum is a real destination for the child, so a full farm no longer
    // strands a finished combine. Only shown while a crypt slot is actually free.
    const toCrypt = document.createElement("button");
    toCrypt.className = "cmb-go cmb-store";
    toCrypt.textContent = tr("To Mausoleum");
    toCrypt.onclick = () => void collect(toCrypt, true);

    // Finish the wait from the panel you are already looking at. The Insta-Grow tool
    // has always worked on a running pot, but only by closing this panel, equipping
    // the tool and tapping the building. Only offered while the combine is still
    // RUNNING and the player owns a use — there is nothing to hurry once it is ready.
    const growBoost = hud.getSpeedGrowBoost?.();
    const hurry = document.createElement("button");
    hurry.className = "cmb-go cmb-hurry";
    hurry.onclick = () => {
      if (!hud.onPotInstaGrow?.()) return;
      renderBusy(); // the job is ready now: swap straight to the collect layout
    };

    let fill: HTMLElement | null = null;
    if (done) {
      // Nothing goes in the pot any more — show only what came out of it.
      const result = document.createElement("div");
      result.className = "cmb-result";
      const p = document.createElement("div");
      p.className = "cmb-rpor";
      showPortrait(p, st.result!.key, st.result!.mutation, st.result!.color);
      const n = document.createElement("div");
      n.className = "cmb-rn";
      n.textContent = st.result!.name;
      const mut = document.createElement("div");
      mut.className = "cmb-rm";
      mut.textContent = tr(mutationLabelFor(st.result!.key, st.result!.mutation) || "no mutations");
      result.append(p, n, typeLine(typeNameOf(st.result!.key)), mut);
      const buttons = document.createElement("div");
      buttons.className = "cmb-actions";
      buttons.append(go, toCrypt);
      wrap.append(head, result, note, buttons);
      if (hud.onPotObjectOptions) wrap.append(objectOptionsButton());
    } else {
      // Show the two parents going in (from the pending job's keys + masks).
      const slots = document.createElement("div");
      slots.className = "cmb-slots";
      const parent = (key: string, mask: number, color?: [number, number, number]) => {
        const d = document.createElement("div");
        d.className = "cmb-slot filled";
        const p = document.createElement("div");
        p.className = "cmb-por";
        showPortrait(p, key, mask, color);
        const mut = document.createElement("div");
        mut.className = "cmb-sm";
        mut.textContent = tr(mutationLabelFor(key, mask) || "no mutations");
        d.append(p, typeLine(typeNameOf(key)), mut);
        return d;
      };
      const plus = document.createElement("div");
      plus.className = "cmb-plus";
      plus.textContent = "+";
      slots.append(parent(st.pending!.keyA, st.pending!.maskA, st.pending!.colorA), plus,
        parent(st.pending!.keyB, st.pending!.maskB, st.pending!.colorB));

      const bar = document.createElement("div");
      bar.className = "cmb-prog";
      fill = document.createElement("i");
      bar.appendChild(fill);
      const buttons = document.createElement("div");
      buttons.className = "cmb-actions";
      buttons.append(go, toCrypt);
      if (growBoost && hud.onPotInstaGrow) buttons.appendChild(hurry);
      wrap.append(head, slots, bar, note, buttons);
      if (hud.onPotObjectOptions) wrap.append(objectOptionsButton());
    }

    const tick = () => {
      const s = hud.getPotStatus?.();
      if (!s || !s.busy) { stop(); renderIdle(); return; }
      // The combine finished while this view was up: swap in the result layout.
      if (!!s.result !== done) { renderBusy(); return; }
      if (fill) {
        const prog = s.totalMs > 0 ? (s.totalMs - s.remainingMs) / s.totalMs : 1;
        fill.style.width = `${Math.min(100, prog * 100)}%`;
      }
      t.textContent = s.ready ? tr("Ready!") : fmtTimer(s.remainingMs);
      note.textContent = s.ready
        ? tr("The combine is done — collect your new zombie.")
        : trMsg`Combining… ${fmtTimer(s.remainingMs)} left` + (s.monolith ? tr(" (Monolith: ×½)") : "");
      if (s.ready && !s.canCollect) {
        note.textContent = s.canStore
          ? tr("Farm full — send your new zombie to the Mausoleum.")
          : tr("Farm and Mausoleum full — free a zombie slot to collect.");
      }
      go.disabled = collecting || !s.ready || !s.canCollect;
      // Hidden rather than disabled with no Mausoleum: an always-dead second button
      // reads as a bug, and the crypt is a real choice only once one is placed.
      toCrypt.style.display = s.canStore ? "" : "none";
      toCrypt.disabled = collecting || !s.ready;
      if (growBoost) {
        // The count is live: spending the last one elsewhere (or here) retires the
        // button rather than leaving an offer the player can no longer take.
        const held = growBoost.count();
        hurry.innerHTML =
          trHtml`<img class="cmb-hurry-i" src="${growBoost.icon}" alt=""> ${tr(growBoost.name)}<span class="cmb-hurry-ct">x${held}</span>`;
        hurry.title = trMsg`Finish this combine now for one ${tr(growBoost.name)}.`;
        hurry.style.display = held > 0 && !s.ready ? "" : "none";
      }
    };
    tick();
    stop();
    timer = window.setInterval(tick, 250);
  };

  // --- IDLE view: pick two zombies, then Combine ---
  const renderIdle = () => {
    stop();
    const st = hud.getPotStatus?.();
    if (st?.busy) { renderBusy(); return; }
    wrap.innerHTML = "";
    // The Mausoleum feeds the Pot directly: a stored zombie can go in without being
    // deployed first (it is consumed either way, and deploying it just to combine it
    // needed a free army slot the player often did not have). Each stored tile is
    // badged so it is clear where the zombie is coming from.
    // Any zombie fits either slot: slot 1 is the child's species, slot 2 a mutation
    // donor that is used up.
    const roster = hud.getRoster?.() ?? [];
    const head = document.createElement("div");
    head.className = "cmb-head";
    head.innerHTML = trHtml`<h2>Zombie Pot</h2>`;
    const time = document.createElement("span");
    time.className = "cmb-time";
    time.textContent = st?.monolith ? tr("15 min · Monolith ×¼") : tr("1 hour");
    head.appendChild(time);

    const slots = document.createElement("div");
    slots.className = "cmb-slots";
    const slotEl = (which: "A" | "B") => {
      const id = which === "A" ? pickA : pickB;
      const d = document.createElement("div");
      d.className = "cmb-slot" + (id ? " filled" : "");
      const z = roster.find((r) => r.id === id);
      if (z) {
        const p = document.createElement("div");
        p.className = "cmb-por";
        showPortrait(p, z.key, z.mutation, z.color);
        const n = document.createElement("div");
        n.className = "cmb-sn";
        n.textContent = z.name;
        const mut = document.createElement("div");
        mut.className = "cmb-sm";
        mut.textContent = tr(mutationLabelFor(z.key, z.mutation) || "no mutations");
        d.append(p, n, typeLine(z.typeName), mut, inspectButton(z), favoriteStar(hud, z));
        if (z.stored) d.appendChild(storedTag());
        d.title = tr("Tap to remove");
        d.onclick = () => { if (which === "A") pickA = null; else pickB = null; renderIdle(); };
      } else {
        const h = document.createElement("div");
        h.className = "cmb-hint";
        h.textContent = which === "A" ? tr("Slot 1: keeps its species") : tr("Slot 2: gives its mutations");
        d.appendChild(h);
      }
      return d;
    };
    const plus = document.createElement("div");
    plus.className = "cmb-plus";
    plus.textContent = "+";
    slots.append(slotEl("A"), plus, slotEl("B"));

    const ruleNote = document.createElement("div");
    ruleNote.className = "cmb-rule-note";
    ruleNote.textContent = trMsg`The new zombie is always Slot 1's species, Specials included; Slot 2 only passes on its mutations and is used up. Two zombies of the same type breed up a colour: Green to Blue, then Blue to Red, once you own that grave — and two Reds become a Silver at level ${COMBINE_SPECIAL_LEVEL}+.`;

    const list = document.createElement("div");
    list.className = "cmb-list";
    if (roster.length < 2) {
      const e = document.createElement("div");
      e.className = "cmb-empty";
      e.textContent = tr("You need at least two zombies to combine. Grow more first!");
      list.appendChild(e);
    } else {
      for (const z of roster) {
        const chosen = z.id === pickA || z.id === pickB;
        const c = document.createElement("div");
        c.className = "cmb-z" + (chosen ? " chosen" : "");
        const p = document.createElement("div");
        p.className = "cmb-zpor";
        showPortrait(p, z.key, z.mutation, z.color);
        const n = document.createElement("div");
        n.className = "cmb-zn";
        n.textContent = z.name;
        const ty = document.createElement("div");
        ty.className = "cmb-zty";
        ty.textContent = tr(z.typeName);
        c.append(p, n, ty, inspectButton(z), favoriteStar(hud, z));
        if (z.stored) c.appendChild(storedTag());
        if (z.mutation) {
          const m = document.createElement("div");
          m.className = "cmb-zmut";
          m.textContent = tr("M");
          m.title = tr(mutationLabelFor(z.key, z.mutation));
          c.appendChild(m);
        }
        if (!chosen) {
          c.onclick = () => {
            if (!pickA) pickA = z.id;
            else if (!pickB) pickB = z.id;
            renderIdle();
          };
        }
        list.appendChild(c);
      }
    }

    const go = document.createElement("button");
    go.className = "cmb-go";
    go.textContent = tr("Combine");
    go.disabled = !(pickA && pickB);
    go.onclick = async () => {
      if (!pickA || !pickB) return;
      go.disabled = true;
      // Slot 2 is used up, and a Special there is almost always a mis-tap on a rare
      // zombie the player meant to keep (or meant for slot 1, where it survives as
      // the child's species). Ask before it goes.
      const donor = roster.find((z) => z.id === pickB);
      if (donor && hud.isSpecialZombie?.(donor.key) && !await hud.confirmInGame(
        trMsg`Use up ${donor.name}?`,
        trMsg`${donor.name} is a Special ${tr(donor.typeName)}. In Slot 2 it only passes on its mutations and is gone for good. Put it in Slot 1 to keep its species.`,
        tr("Combine anyway")
      )) { go.disabled = false; return; }
      const ok = await hud.onCombine?.(pickA, pickB);
      if (ok) { pickA = pickB = null; renderBusy(); }
      else renderIdle();
    };
    wrap.append(head, slots, ruleNote, list, go);
    if (hud.onPotObjectOptions) wrap.append(objectOptionsButton());
    // Picking a zombie re-renders this whole view, and the picker is as long as the
    // roster — without this, every tap threw a player scrolled deep into their army
    // back to the first tile. Restored after the list is in the document: an
    // unattached element cannot be scrolled.
    keepScroll(list, "pot.picker");
  };

  const st0 = hud.getPotStatus?.();
  if (st0?.busy) renderBusy(); else renderIdle();
}
