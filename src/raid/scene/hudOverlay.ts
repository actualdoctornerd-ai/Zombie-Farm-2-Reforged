// The battle HUD drawn over the field each frame: the focus bubble, both team bars, the fight
// clock, the rulings and saucer panels, the duel's smoke, and the ability column. Called from
// layout() (./layout.ts) after every unit has been placed.

import type { RaidScene } from "../RaidScene";
import type { SafeAreaInsets } from "../../safeArea";
import { abilityColumnStep, type RaidHudLayout } from "../raidHudLayout";
import { rulingKey } from "../dualInvasion";
import {
  ABILITY_ACTIVE_GAP, ABILITY_ACTIVE_R, ABILITY_ACTIVE_STEP, ABILITY_PASSIVE_GAP,
  ABILITY_PASSIVE_R, ABILITY_PASSIVE_STEP, ABILITY_TINT_ARMED, ABILITY_TINT_RECHARGING,
  ABILITY_TINT_UNAVAILABLE, BUBBLE_CANCEL_W, BUBBLE_DX, BUBBLE_FOOT_H, BUBBLE_HEAD_H, BUBBLE_LABEL,
  BUBBLE_PANEL_W, BUBBLE_ROW_H, BUBBLE_SCALE, DO_OR_DIE_BANNER_MS, DO_OR_DIE_FADE_MS,
  ENRAGE_WARN_MS, PLAYER_COLOR, SIGN_BENCH_H, SIGN_BUBBLE_GAP, SIGN_BUBBLE_H, SIGN_BUBBLE_W,
  SMOKE_CLOUD_PUFFS, rulingLabel,
} from "./constants";
import { setBubbleInteractive, setAbilityFace, buildRulingIcon, syncBubbleBot } from "./controls";

/** The focus bubble over a charging zombie. */
export function layoutFocusBubble(scene: RaidScene, dtSec: number): void {
  // Focus bubble: hover it over the charging zombie while it's distracted (butterfly)
  // or fully charged and awaiting release (brain); hide it otherwise.
  const bub = scene.phase === "fight" && !scene.sim.finished ? scene.sim.chargingBubble() : null;
  const thinking = scene.phase === "fight" && !scene.sim.finished
    ? scene.sim.units.find((unit) => unit.team === "player" && unit.alive &&
        unit.state === "charging" && !unit.distracted && !unit.awaitRelease)
    : undefined;
  const bubbleId = bub?.id ?? thinking?.id;
  const bubTok = bubbleId ? scene.tokens.get(bubbleId) : undefined;
  if (bubbleId && bubTok) {
    scene.bubbleUnitId = bubbleId;
    scene.bubble.visible = true;
    // Same bubble art in all three states — only what's inside it changes.
    const tex = !bub
      ? scene.bubbleTexHmm
      : bub.kind === "brain" ? scene.bubbleTexBrain : scene.bubbleTexButterfly;
    if (tex) scene.bubbleSprite.texture = tex;
    const szs = scene.sizeScale();
    scene.bubbleSprite.scale.set(-BUBBLE_SCALE * szs, BUBBLE_SCALE * szs); // track unit size
    scene.bubbleSprite.visible = true;
    // Only a distracted / awaiting-release bubble can be popped. The thinking
    // bubble is pure feedback: leaving it interactive would show a tap affordance
    // that does nothing and would swallow taps meant for the zombie under it.
    setBubbleInteractive(scene, !!bub);
    const bob = Math.sin(scene.phaseT / 260) * 3 * szs;
    scene.bubble.position.set(
      bubTok.root.x + BUBBLE_DX * szs,
      bubTok.root.y - (bubTok.base + 34) * szs + bob
    );
    const s = scene.bubble.scale.x;
    scene.bubble.scale.set(s + (1 - s) * Math.min(1, dtSec * 14)); // ease tap-feedback back
  } else {
    scene.bubble.visible = false;
    scene.bubbleSprite.visible = true;
    setBubbleInteractive(scene, false);
    scene.bubble.scale.set(1);
    scene.bubbleUnitId = null;
  }
}

/** Both team health bars and their portraits, top corners. */
export function layoutTeamBars(
  scene: RaidScene, hudLayout: RaidHudLayout, resized: boolean, W: number, H: number,
  safeArea: SafeAreaInsets, totals: ReturnType<RaidScene["sim"]["teamTotals"]>,
): void {
  // Team bars, top corners.
  const barW = hudLayout.barWidth;
  const barH = 17;
  const topY = hudLayout.topY;
  const topHudH = hudLayout.topHudHeight;
  const end = hudLayout.headerWidth;
  if (resized) {
    scene.topHudBack.clear()
      .rect(0, 0, end, topHudH).fill({ color: 0x15130f, alpha: 0.78 })
      .rect(0, topHudH - 4, end, 4).fill({ color: 0x090a08, alpha: 0.5 })
      .moveTo(0, topHudH - 1).lineTo(end, topHudH - 1)
      .stroke({ width: 2, color: 0xc7b78b, alpha: 0.48 });
    scene.pWrap.position.set(hudLayout.leftBarX, topY);
    scene.eWrap.position.set(hudLayout.rightBarX, topY);
    // Portraits stay inside side notches in landscape and disappear on cramped
    // mobile portrait raids; the health bars and counts remain available.
    scene.pFace.position.set(hudLayout.leftFaceX, hudLayout.faceY);
    scene.eFace.position.set(hudLayout.rightFaceX, hudLayout.faceY);
    scene.pFace.visible = !hudLayout.hidePortraits;
    scene.eFace.visible = !hudLayout.hidePortraits;
    const clockX = end === W ? W / 2 : (hudLayout.leftBarX + barW + hudLayout.rightBarX) / 2;
    scene.roundLabel.position.set(clockX, topY);
    scene.doOrDieBanner.position.set(W / 2, H * 0.42);
    scene.doOrDieBanner.scale.set(Math.min(1, (W * 0.6) / Math.max(1, scene.doOrDieBanner.width / scene.doOrDieBanner.scale.x)));
    // Below the whole top block, not 22px under the countdown: at that height it landed
    // on top of the enemy's name label, which sits under the right-hand bar.
    scene.signPanel.position.set(W / 2, hudLayout.topHudHeight + 4);
    scene.bubblePanel.position.set((W - BUBBLE_PANEL_W) / 2, hudLayout.topHudHeight + 4);
    scene.retreatBtn.position.set(
      W - hudLayout.retreatRightMargin - scene.retreatBtn.width,
      H - scene.retreatBtn.height - hudLayout.retreatBottomMargin,
    );
    // Passive icons sit directly under the player's health bar; the button column
    // hangs below them (or takes their place when the army carries no passives).
    scene.passiveAbilityStrip.position.set(
      hudLayout.abilityLeft + ABILITY_PASSIVE_R,
      topHudH + ABILITY_PASSIVE_GAP + ABILITY_PASSIVE_R,
    );
    const columnTop = topHudH + ABILITY_ACTIVE_R + (scene.hasPassiveAbilities
      ? ABILITY_PASSIVE_GAP + 2 * ABILITY_PASSIVE_R + 10
      : ABILITY_ACTIVE_GAP);
    scene.activeAbilityStrip.position.set(hudLayout.abilityLeft + ABILITY_ACTIVE_R, columnTop);
    // Four buttons is the worst case an army can ask for, and four at the authored
    // pitch overhang a landscape phone's home indicator — so the pitch, not the
    // column, gives way. Re-spaced only on a resize: slot INDEXES are fixed at build
    // time, so nothing here can slide a different move under a waiting thumb.
    const step = abilityColumnStep(
      scene.activeAbilityCount,
      columnTop,
      H - safeArea.bottom - 8,
      ABILITY_ACTIVE_R,
      ABILITY_ACTIVE_STEP,
    );
    for (const c of scene.abilityCells) if (c.activated) c.cell.y = c.slot * step;
  }
  // Both team bars read green when full (drain as the team loses HP).
  scene.drawTeamBar(
    scene.pBar, scene.pFill, barW, barH,
    totals.playerHp / totals.playerMax, PLAYER_COLOR, scene.pBarState,
  );
  scene.drawTeamBar(
    scene.eBar, scene.eFill, barW, barH,
    totals.enemyHp / totals.enemyMax, PLAYER_COLOR, scene.eBarState,
  );
  scene.pLabel.text = `Zombies  ${totals.playerAlive}`;
  scene.eLabel.text = `${scene.raid.bossName || "Enemies"}  ${totals.enemyAlive}`;
  if (end < W) {
    const natural = scene.eLabel.width / scene.eLabel.scale.x;
    scene.eLabel.scale.set(Math.min(1, (barW + 20) / Math.max(1, natural)));
  } else if (resized) scene.eLabel.scale.set(1);
  scene.eLabel.x = barW - scene.eLabel.width;
}

/** The fight clock, the enrage warning and the DO OR DIE overtime banner. */
export function layoutFightClock(scene: RaidScene, hudLayout: RaidHudLayout): void {
  // THE FIGHT CLOCK, and the enrage warning beside it.
  //
  // The clock is the primary reading because it is the one that ends the battle: at 0:00
  // the fight stops where it stands and the player loses (BattleSim.RAID_TIME_LIMIT_MS).
  // It used to be invisible, and the countdown in this spot was the ENRAGE timer — which
  // reads like a fight timer, runs out three minutes early, and then leaves the slot
  // blank for the rest of the battle. A player could be sixty seconds from losing a fight
  // they were winning with nothing on screen saying so.
  //
  // Enrage keeps its warning, but only when it is imminent, and as a suffix: two live
  // countdowns side by side is how the old one got misread in the first place. It is
  // dropped entirely on a cramped phone HUD, where the centre has no room beside the
  // health bars and the clock is the half that matters.
  const leftMs = scene.sim.timeRemainingMs();
  const leftS = Math.ceil(leftMs / 1000);
  const mmss = `${Math.floor(leftS / 60)}:${String(leftS % 60).padStart(2, "0")}`;
  // DO OR DIE (Halloween): the clock ran out and the overtime minute is counting down
  // with the enemy at double speed. "DO OR DIE" lands centre screen in bold and fades;
  // the clock slot keeps just the time, flashing red, so it never spills onto the bars.
  // The banner is timed on SIM time, so a paused or replayed fight shows it the same way.
  const overtimeMs = scene.sim.doOrDie ? scene.sim.doOrDieMs - leftMs : -1;
  const bannerAlpha = overtimeMs < 0 || overtimeMs > DO_OR_DIE_BANNER_MS
    ? 0
    : Math.min(1, (DO_OR_DIE_BANNER_MS - overtimeMs) / DO_OR_DIE_FADE_MS);
  if (bannerAlpha > 0 && !scene.doOrDieBanner.visible) {
    // Re-added so it draws over everything built after it (the ability strip, panels).
    scene.container.addChild(scene.doOrDieBanner);
  }
  scene.doOrDieBanner.visible = bannerAlpha > 0;
  scene.doOrDieBanner.alpha = bannerAlpha;
  if (scene.sim.doOrDie && !scene.sim.finished && !scene.doOrDieAnnounced) {
    scene.doOrDieAnnounced = true;
    scene.onDoOrDie?.();
  }
  if (scene.sim.doOrDie) {
    const on =Math.floor(performance.now() / 300) % 2 === 0;
    scene.roundLabel.text = `⏱ ${mmss}`;
    scene.roundLabel.style.fill = on ? 0xff2a2a : 0x8a0000;
    scene.roundLabel.scale.set(on ? 1.15 : 1);
  } else {
    scene.roundLabel.scale.set(1);
    const clock = `⏱ ${mmss}`;
    const enrageMs = scene.sim.roundRemainingMs();
    let warn = "";
    if (!hudLayout.hidePortraits) {
      if (scene.sim.enraged) warn = "   ⚠ ENRAGED";
      else if (enrageMs > 0 && enrageMs <= ENRAGE_WARN_MS) {
        warn = `   ⚠ ${Math.ceil(enrageMs / 1000)}s`;
      }
    }
    scene.roundLabel.text = clock + warn;
    scene.roundLabel.style.fill = leftS <= 15
      ? 0xff5a3c
      : leftS <= 60 ? 0xffcc33
      : scene.sim.enraged ? 0xffb0a0 : 0xffffff;
  }
  if (hudLayout.headerWidth < scene.app.screen.width) {
    const gap = hudLayout.rightBarX - hudLayout.leftBarX - hudLayout.barWidth - 16;
    if (scene.roundLabel.width > gap) scene.roundLabel.scale.set(scene.roundLabel.scale.x * gap / scene.roundLabel.width);
  }
}

/** The rulings panel (the placard invasion's sign offer). */
export function layoutRulings(scene: RaidScene): void {
  // The rulings. `signOffer` is null on every invasion without one, so the panel
  // simply never appears anywhere else.
  const offer = scene.sim.signOffer();
  scene.signPanel.visible = !!offer;
  if (offer) {
    const inForce = scene.sim.activeRulings();
    const picked = scene.sim.signPick();
    const key = `${offer.map((b) => b.map(rulingKey).join("+")).join("|")}|` +
      `${inForce.map(rulingKey).join("+")}|${picked}`;
    if (key !== scene.signKey) {
      scene.signKey = key;
      scene.signBench.text = inForce.length
        ? `⚖ IN FORCE: ${inForce.map(rulingLabel).join(" · ")}`
        : scene.sim.signContempt()
          ? "⚖ RULING — CHOOSE ONE, OR BOTH APPLY"
          : "⚖ RULING — CHOOSE ONE";
      for (let i = 0; i < 2; i++) {
        const bubble = scene.signBubbles[i];
        // Three looks, and the middle one earns its keep: once a choice is made the
        // panel has to keep SHOWING it, because the consequence does not arrive until
        // the next slot and a player who cannot see what they picked learns nothing
        // from what happens to them eight seconds later.
        const chosen = picked === i;
        const spent = picked !== null && !chosen;
        bubble.bg.clear()
          .roundRect(0, 0, SIGN_BUBBLE_W, SIGN_BUBBLE_H, 8)
          .fill({ color: chosen ? 0x8a6a1f : 0x241f18, alpha: spent ? 0.45 : 0.92 })
          .stroke({
            width: chosen ? 3 : 2,
            color: chosen ? 0xffd479 : 0xc7b78b,
            alpha: spent ? 0.3 : 0.85,
          });
        // ONE ICON PER RULING — one below the paired rung, two from it — spaced evenly
        // across the bubble's width.
        bubble.faces.removeChildren().forEach((child) => child.destroy({ children: true }));
        const rulings = offer[i];
        rulings.forEach((ruling, slot) => {
          const icon = buildRulingIcon(scene, ruling);
          if (!icon) return;
          icon.position.set(
            (SIGN_BUBBLE_W * (slot + 1)) / (rulings.length + 1),
            SIGN_BUBBLE_H / 2,
          );
          bubble.faces.addChild(icon);
        });
        bubble.faces.alpha = spent ? 0.45 : 1;
        // An answered offer stops taking taps at the source as well as in the sim, so a
        // stray thumb cannot record a refusal into the transcript.
        bubble.root.eventMode = picked === null ? "static" : "none";
      }
    }
    // The countdown runs every frame — it is the only part of the panel that moves, and
    // it is what turns "choose one" into "choose one NOW".
    const left = scene.sim.signChooseFrac();
    const timerW = 2 * SIGN_BUBBLE_W + SIGN_BUBBLE_GAP;
    const timerY = SIGN_BENCH_H + SIGN_BUBBLE_H + 4;
    scene.signTimer.clear()
      .rect(-timerW / 2, timerY, timerW, 3)
      .fill({ color: 0x000000, alpha: 0.35 })
      .rect(-timerW / 2, timerY, timerW * left, 3)
      .fill({ color: left < 0.3 ? 0xff5a3c : 0xffd479, alpha: 0.9 });
  }
}

/** The duel's smoke bomb (raid 13) on every captain/ninja swap. */
export function layoutDuelSmoke(scene: RaidScene): void {
  // The duel's smoke (raid 13): a bomb when the captain walks on and on every swap. Puffed
  // over the captain and the ninja, wherever the swap has just put them.
  if (scene.sim.smokeSeq !== scene.smokeSeen) {
    scene.smokeSeen = scene.sim.smokeSeq;
    if (scene.smokeCfg) {
      const cloud = (at: { x: number; y: number }) => {
        const szs = scene.sizeScale();
        for (let i = 0; i < SMOKE_CLOUD_PUFFS; i++) {
          const a = (i / SMOKE_CLOUD_PUFFS) * Math.PI * 2;
          scene.particles.burst(scene.smokeCfg!, at.x + Math.cos(a) * 26 * szs, at.y + Math.sin(a) * 14 * szs, 1.1);
        }
      };
      for (const u of scene.sim.units) {
        // A ninja that just bombed BACK to the front (it killed a Garden): a cloud where it
        // stood in the backline and one where it reappears.
        const back = !u.isFlanker ? scene.flankAt.get(u.id) : undefined;
        if (back) {
          scene.flankAt.delete(u.id);
          if (u.alive) {
            cloud(back);
            cloud({ x: scene.mapX(u.x), y: scene.mapY(u.y) - 30 * scene.sizeScale() });
          }
          continue;
        }
        if (!u.alive || (!u.chargeCfg && !u.isFlanker && !(u.isBoss && u.team === "enemy"))) continue;
        const tok = scene.tokens.get(u.id);
        if (!tok) continue;
        const from = u.isFlanker ? scene.smokeFrom.get(u.id) : undefined;
        if (!from) {
          scene.particles.burst(scene.smokeCfg, tok.root.x, tok.root.y - 30, 2);
          continue;
        }
        // An Endless ninja's bomb: a full cloud where it vanished AND where it lands.
        scene.smokeFrom.delete(u.id);
        cloud(from);
        cloud({ x: scene.mapX(u.x), y: scene.mapY(u.y) - 30 * scene.sizeScale() });
      }
    }
  }
}

/** The saucer's bubble panel (the alien invasion's cast). */
export function layoutSaucerBubble(scene: RaidScene): void {
  // The saucer's bubble. `bubbleCast` is null on every invasion without one, so the
  // panel simply never appears anywhere else.
  const cast = scene.sim.bubbleCast();
  scene.bubblePanel.visible = !!cast;
  if (cast) {
    const left = scene.sim.cancelsLeft();
    const locked = scene.sim.cancelLocked();
    const rows = cast.actions.length;
    const key = `${cast.actions.join(",")}|${cast.cancelled}|${left}|${locked}`;
    if (key !== scene.bubbleKey) {
      scene.bubbleKey = key;
      const panelH = BUBBLE_HEAD_H + rows * BUBBLE_ROW_H + BUBBLE_FOOT_H;
      scene.bubbleBg.clear()
        .roundRect(0, 0, BUBBLE_PANEL_W, panelH, 8)
        .fill({ color: 0x1b2430, alpha: 0.92 })
        .stroke({ width: 2, color: 0x8fd0ff, alpha: 0.85 });
      scene.bubbleHead.text = locked
        ? "🔒 LOCKED — you cancelled the last one"
        : left > 0 ? `☄ INCOMING · ${left} cancel${left === 1 ? "" : "s"} left` : "☄ INCOMING · no cancels left";
      const canCancel = left > 0 && !locked && cast.cancelled === null;
      for (let slot = 0; slot < scene.bubbleRows.length; slot++) {
        const row = scene.bubbleRows[slot];
        row.root.visible = slot < rows;
        if (slot >= rows) continue;
        const cancelled = cast.cancelled === slot;
        row.label.text = `${BUBBLE_LABEL[cast.actions[slot]]}${cancelled ? "  ✖" : ""}`;
        row.label.alpha = cancelled ? 0.45 : 1;
        const live = canCancel && !scene.playback;
        row.btnText.text = cancelled ? "stopped" : "✖ Cancel";
        // Greyed rather than hidden when a cancel is not available: "you cannot stop this
        // one" is a thing the player needs to see, and a button that vanishes mid-fight
        // reads as a bug rather than as a consequence.
        row.btnBg.clear()
          .roundRect(0, 0, BUBBLE_CANCEL_W, 24, 6)
          .fill({ color: live ? 0x2a4a63 : 0x2a2a2a, alpha: 0.92 })
          .stroke({ width: 2, color: live ? 0x8fd0ff : 0x555555, alpha: 0.8 });
        row.btn.eventMode = live ? "static" : "none";
        row.btn.alpha = live ? 1 : 0.55;
      }
    }
    // The charge bar runs every frame — it is the reaction window, and the only part of
    // the panel that moves.
    const filled = scene.sim.bubbleProgress();
    const barY = BUBBLE_HEAD_H + rows * BUBBLE_ROW_H + 4;
    scene.bubbleBar.clear()
      .rect(10, barY, BUBBLE_PANEL_W - 20, 5)
      .fill({ color: 0x000000, alpha: 0.4 })
      .rect(10, barY, (BUBBLE_PANEL_W - 20) * filled, 5)
      .fill({ color: filled > 0.7 ? 0xff5a3c : 0x8fd0ff, alpha: 0.95 });
  }
  syncBubbleBot(scene);
}

/** The Retreat button and the activated/passive ability column. */
export function layoutAbilityColumn(scene: RaidScene, dtSec: number, resized: boolean): void {
  // Retreat occupies the bottom-right action slot used by the farm quest control,
  // which is hidden while a battle owns the screen.
  scene.retreatBtn.visible = (scene.phase === "intro" || scene.phase === "fight")
    && !scene.sim.finished && !scene.retreatRequested;

  // Activated buttons never move and never leave; they only darken. Three states,
  // read off the sim:
  //   armed       — a zombie can perform it this instant; a tap lands.
  //   recharging  — its zombie is in position, but is mid wind-up or cooling down.
  //   unavailable — nobody is in position to perform it at all.
  // `present` (in position) is deliberately steadier than `ready` (tap lands now):
  // driving the look off `ready` alone would strobe the column between swings and
  // leave nothing to time a wind-up into. Every button stays tappable in all three
  // states — a tap the sim refuses is simply a no-op.
  // Passive icons still appear only once a carrier has advanced onto the field;
  // they aren't tap targets, so re-packing that row is harmless.
  // All of it is throttled: this changes on sim events, not per render frame.
  scene.abilityRefreshMs -= dtSec * 1000;
  if (scene.abilityRefreshMs <= 0 || resized) {
    scene.abilityRefreshMs = 150;
    // Keyed on the group's first (highest-tier) key, which is the cell's own `key` —
    // so a stacked button reads one status covering both of its moves.
    const status = new Map(scene.sim.activatedGroupStatus().map((s) => [s.keys[0], s]));
    const teamStatus = new Map(scene.sim.teamAbilityStatus().map((s) => [s.key, s.count]));
    let passiveSlot = 0;
    scene.abilityCells.forEach((c) => {
      let count: number;
      if (c.activated) {
        const st = status.get(c.key);
        count = st?.ready ?? 0;
        c.cell.tint = count > 0
          ? ABILITY_TINT_ARMED
          : st?.present ? ABILITY_TINT_RECHARGING : ABILITY_TINT_UNAVAILABLE;
        // Show the move a tap would spend. A one-move button never changes face.
        if (st) setAbilityFace(scene, c, st.key);
      } else {
        count = teamStatus.get(c.key) ?? 0;
        c.cell.visible = count > 0;
        if (!c.cell.visible) return;
        c.cell.x = passiveSlot++ * ABILITY_PASSIVE_STEP;
      }
      // One is the common case and needs no number; the badge is there to say
      // "more than one of these is available right now".
      //
      // Resurrect is the exception: its count is revives LEFT, a resource that counts
      // down and does not come back, so the last one is the number the player most
      // needs to see. It keeps its badge all the way down to 1.
      const showBadge = count > 1 || (c.key === "ressurect" && count > 0);
      if (c.badge) {
        c.badge.text = String(count);
        c.badge.visible = showBadge;
      }
      if (c.badgeDot) c.badgeDot.visible = showBadge;
    });
  }
  scene.abilityCells.forEach((c) => {
    if (c.cell.scale.x < 1) c.cell.scale.set(Math.min(1, c.cell.scale.x + dtSec * 4)); // ease tap-press back
  });
}
