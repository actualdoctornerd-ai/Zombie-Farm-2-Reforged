// The per-frame game loop (app.ticker) and the tab-visibility catch-up that keeps
// farm jobs and saves current while the page is hidden.

import { msg as trMsg, t as tr } from "../i18n";
import { Application, Container, Graphics, Sprite, Text, type Renderer, type ContainerChild } from "pixi.js";
import { Field } from "../Field";
import { Actor } from "../Actor";
import { PetActor } from "../PetActor";
import { ZombieField } from "../zombie/ZombieField";
import { Hud } from "../hud";
import { SaveManager } from "../save/SaveManager";
import * as api from "../net/api";
import { RaidManager } from "../raid/RaidManager";
import { RaidScene } from "../raid/RaidScene";
import {
  invasionExpiryMessage,
  invasionExpiryState,
  type InvasionExpiryState,
} from "../raid/sessionExpiry";
import { NightLayer } from "../lighting";
import { startAnnouncementWatcher } from "../net/announcements";
import { openAnnouncement, openAnnouncementHistory } from "../ui/panels/announcements";
import { TutorialController } from "../tutorial/TutorialController";
import type { Float } from "./floatingPopups";
import { motion } from "../motion";

// ---- game loop ----
// Persistent combine-timer bar that floats over the placed Zombie Pot while a
// combine runs (offline-safe: it reflects the pot's absolute finish time).
export type PotBarView = { bar: Container; fill: Graphics; label: Text };

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface GameLoopDeps {
  readonly FLOAT_POOL_MAX: number;
  readonly actor: Actor;
  readonly advanceFarmJobsToNow: (forceSilent?: boolean) => void;
  readonly app: Application<Renderer>;
  readonly bossTokenFx: { view: Container; glow: Graphics; age: number; x: number; y: number }[];
  readonly cameraKeys: Set<string>;
  readonly edgePan: () => { x: number; y: number };
  readonly clampCamera: () => void;
  cropHoverRefresh: number;
  readonly field: Field;
  readonly floatPool: Float[];
  readonly floats: Float[];
  readonly harvestFx: {
    view: Sprite; age: number; x: number; y: number;
    dx: number; rise: number; spin: number; baseScale: number;
  }[];
  hoveredCrop: { col: number; row: number; wx: number; wy: number; x: number; y: number } | null;
  readonly hud: Hud;
  readonly isNight: boolean;
  readonly lanternInner: Sprite;
  readonly lanternOuter: Sprite;
  readonly night: NightLayer;
  readonly penPetActors: { pet: PetActor; pen: number }[];
  readonly petActor: PetActor | null;
  readonly raidActive: boolean;
  readonly raidExpiresAt: number | null;
  raidExpiryAnnounced: InvasionExpiryState;
  readonly raidScene: RaidScene | null;
  readonly raids: RaidManager;
  readonly saveManager: SaveManager;
  readonly tutorial: TutorialController;
  readonly visiting: boolean;
  readonly world: Container<ContainerChild>;
  readonly zombies: ZombieField;
}

export function createGameLoop(deps: GameLoopDeps) {
  const potBars = new Map<string, PotBarView>();
  const makePotBar = (): PotBarView => {
    const bar = new Container();
    bar.visible = false;
    const fill = new Graphics();
    const label = new Text({
      text: "",
      style: {
        fontFamily: "system-ui, sans-serif", fontSize: 12, fontWeight: "700",
        fill: 0xffffff, stroke: { color: 0x0a1406, width: 3 },
      },
    });
    const W = 88, H = 16, PAD = 2;
    const bg = new Graphics();
    bg.roundRect(-W / 2, -H / 2, W, H, 4)
      .fill({ color: 0x1a1a24, alpha: 0.9 })
      .stroke({ width: 2, color: 0x05050a });
    fill.roundRect(0, 0, W - 2 * PAD, H - 2 * PAD, 3).fill({ color: 0x8ad14a });
    fill.position.set(-W / 2 + PAD, -H / 2 + PAD);
    fill.scale.x = 0;
    label.anchor.set(0.5, 0.5);
    bar.addChild(bg, fill, label);
    deps.field.labelLayer.addChild(bar);
    return { bar, fill, label };
  };

  // requestAnimationFrame normally stops in a hidden tab. Keep the small farm-job
  // pipeline alive on a coarse timer so plant commands reach the authoritative
  // server near their logical completion time instead of being held until the tab
  // is visible again. Browsers may throttle this timer (which is fine because the
  // elapsed-time replay closes the gap), and fully suspended tabs still catch up
  // through the visibility handler below.
  window.setInterval(() => {
    if (document.hidden) deps.advanceFarmJobsToNow(true);
  }, 1000);

  // Watch the live session's TTL on WALL clock, which is the one thing the fight
  // itself cannot see (its dt is clamped per frame and stops entirely while hidden).
  // Checked from the ticker on purpose: the first frame after the player comes back
  // is exactly the moment they need to hear that the session ran out while away.
  const checkRaidExpiry = () => {
    if (!deps.raidActive || deps.raidExpiresAt == null) return;
    const expiry = invasionExpiryState(deps.raidExpiresAt, Date.now());
    if (expiry === deps.raidExpiryAnnounced) return;
    deps.raidExpiryAnnounced = expiry;
    const message = invasionExpiryMessage(expiry, deps.raidExpiresAt - Date.now());
    if (message) deps.hud.showToast(message, 8000);
  };

  deps.app.ticker.add((ticker) => {
    const dt = Math.min(ticker.deltaMS / 1000, 0.05);
    if (deps.raidScene) deps.raidScene.update(dt); // live battle drives itself
    checkRaidExpiry();
    deps.advanceFarmJobsToNow(); // wall-clock-safe queued work + farmer movement
    // While a battle owns the screen the farm world is fully hidden, so every
    // visual update below (depth sorts, rig posing, occlusion masks, the night
    // light-map render) would be discarded work. Crop growth is wall-clock based,
    // so the first frame after the raid snaps everything to its true state.
    if (deps.raidActive) return;
    const modalOpen = !!deps.hud.el.querySelector(".panelbg, .mkt-bg, .st-bg, .pm-bg");
    if (modalOpen && deps.hoveredCrop) {
      deps.hoveredCrop = null;
      deps.hud.showCropHover(null);
    }
    if (!modalOpen) {
      const speed = 520 * dt;
      const edge = deps.tutorial.active ? { x: 0, y: 0 } : deps.edgePan();
      const dx = (deps.cameraKeys.has("a") ? speed : 0) - (deps.cameraKeys.has("d") ? speed : 0) - edge.x * speed;
      const dy = (deps.cameraKeys.has("w") ? speed : 0) - (deps.cameraKeys.has("s") ? speed : 0) - edge.y * speed;
      if (dx || dy) {
        deps.world.position.x += dx;
        deps.world.position.y += dy;
        deps.clampCamera();
      }
    }
    deps.cropHoverRefresh -= dt;
    if (deps.hoveredCrop && deps.cropHoverRefresh <= 0) {
      deps.hud.showCropHover(
        deps.field.cropInfoAt(deps.hoveredCrop.col, deps.hoveredCrop.row) ??
          deps.field.treeInfoAtPoint(deps.hoveredCrop.wx, deps.hoveredCrop.wy),
        deps.hoveredCrop.x,
        deps.hoveredCrop.y,
      );
      deps.cropHoverRefresh = 0.25;
    }
    for (let i = deps.bossTokenFx.length - 1; i >= 0; i--) {
      const fx = deps.bossTokenFx[i];
      fx.age += dt;
      const rise = Math.min(1, fx.age / 0.42);
      const easedRise = 1 - Math.pow(1 - rise, 3);
      // Back-ease scale supplies the slight "harvested zombie" pop/settle.
      const back = 1.70158;
      const scale = rise < 1
        ? 1 + (back + 1) * Math.pow(rise - 1, 3) + back * Math.pow(rise - 1, 2)
        : 1;
      fx.view.scale.set(Math.max(0.16, scale));
      fx.view.position.set(fx.x, fx.y + 10 - 62 * easedRise - (rise === 1 ? Math.sin((fx.age - 0.42) * 7) * 2 : 0));
      const pulse = 1 + Math.sin(fx.age * 10) * 0.06;
      fx.glow.scale.set(pulse);
      fx.glow.alpha = 0.82 + Math.sin(fx.age * 10) * 0.12;
      if (fx.age > 1.25) fx.view.alpha = Math.max(0, 1 - (fx.age - 1.25) / 0.4);
      if (fx.age < 1.65) continue;
      fx.view.destroy({ children: true });
      deps.bossTokenFx.splice(i, 1);
    }
    deps.petActor?.update(dt, deps.actor.container.x, deps.actor.container.y);
    // A pet whose pen is not on the farm (never bought, or put in storage) hides.
    const pens = deps.field.petPens();
    const insideByPen = new Map<string, Container[]>();
    for (const { pet, pen } of deps.penPetActors) {
      const home = pens[pen];
      pet.container.visible = !!home;
      if (!home) continue;
      pet.updateInPen(motion.farm ? dt : 0, home.bounds); // 0: placed in its pen, but standing still
      const inside = insideByPen.get(home.id);
      if (inside) inside.push(pet.container);
      else insideByPen.set(home.id, [pet.container]);
    }
    deps.zombies.update(dt);
    deps.zombies.setInvasionReady(!deps.raidActive && deps.raids.cooldownRemaining() <= 0);
    deps.field.updatePetPenOcclusion(insideByPen);
    // What the camera can see, in world coordinates. The Sakura skin's falling
    // blossom is seeded across this rather than across the farm, so its on-screen
    // density stays the same however much land you own and however far you zoom.
    const viewTL = deps.world.toLocal({ x: 0, y: 0 });
    const viewBR = deps.world.toLocal({ x: deps.app.screen.width, y: deps.app.screen.height });
    deps.field.setViewBounds(viewTL.x, viewTL.y, viewBR.x, viewBR.y);
    deps.field.update(dt);
    // Farmer's lantern light follows the lamp carried in his hand, only at night.
    if (deps.isNight) {
      const { x: lx, y: ly } = deps.actor.lanternWorldPosition();
      deps.lanternInner.position.set(lx, ly);
      deps.lanternOuter.position.set(lx, ly);
      // Rebuild the light-map (dark mask with the lights erased into it) and lay it
      // over the farm. Runs before the automatic stage render (lower ticker priority),
      // so the map the display sprite shows is this frame's.
      deps.night.update(deps.app.renderer, deps.world);
    }
    // Each physical Zombie Pot owns its own job and progress bar.
    const placedPotIds = new Set(deps.field.zombiePotIds());
    for (const [id, view] of potBars) {
      if (placedPotIds.has(id)) continue;
      deps.field.labelLayer.removeChild(view.bar);
      view.bar.destroy({ children: true });
      potBars.delete(id);
    }
    for (const potId of placedPotIds) {
      const pot = deps.zombies.potFor(potId);
      // The pot itself shows what it is doing: lid clamped on while the combine
      // cooks, the new zombie's arm out once it is done (source art, one tile per
      // state). Cheap to call every frame — it only repaints on a state change.
      deps.field.setObjectWork(potId, pot.busy ? (pot.ready ? "ready" : "busy") : null);
      let view = potBars.get(potId);
      if (!view) { view = makePotBar(); potBars.set(potId, view); }
      const wp = deps.field.objectWorkPoint(potId);
      view.bar.visible = !!wp && pot.busy;
      if (!wp || !pot.busy) continue;
      view.bar.position.set(wp.x, wp.y - 92);
      view.fill.scale.x = pot.ready ? 1 : pot.progress();
      const secs = Math.ceil(pot.remainingMs() / 1000);
      view.label.text = pot.ready ? tr("Ready!") : secs < 60 ? trMsg`${secs}s` : trMsg`${Math.floor(secs / 60)}m`;
    }
    // animate floating popups (rise + fade)
    for (let i = deps.floats.length - 1; i >= 0; i--) {
      const f = deps.floats[i];
      if (f.delay > 0) {
        f.delay -= dt;
        if (f.delay > 0) continue;
        f.view.visible = true;
      }
      f.ttl -= dt;
      f.view.y -= 26 * dt;
      f.view.alpha = Math.min(1, f.ttl);
      if (f.ttl <= 0) {
        deps.world.removeChild(f.view);
        deps.floats.splice(i, 1);
        // Back to the pool for the next popup; only the overflow is really destroyed.
        if (deps.floatPool.length < deps.FLOAT_POOL_MAX) deps.floatPool.push(f);
        else f.view.destroy({ children: true });
      }
    }
    for (let i = deps.harvestFx.length - 1; i >= 0; i--) {
      const fx = deps.harvestFx[i];
      fx.age += dt;
      const p = Math.min(1, fx.age / 1.05);
      const eased = 1 - Math.pow(1 - p, 3);
      fx.view.position.set(
        fx.x + fx.dx * p + Math.sin(p * Math.PI) * Math.sign(fx.dx || 1) * 5,
        fx.y - fx.rise * eased,
      );
      fx.view.rotation += fx.spin * dt;
      fx.view.scale.set(fx.baseScale * (1 + p * 0.32));
      fx.view.alpha = p < 0.68 ? 1 : 1 - (p - 0.68) / 0.32;
      if (p < 1) continue;
      fx.view.destroy();
      deps.harvestFx.splice(i, 1);
    }
  });

  // When the tab returns to the foreground after being backgrounded, the render loop
  // has been throttled/paused so on-screen crop growth is stale until the next frame.
  // Growth itself is wall-clock based (Field derives crop age from plantedAt), so a
  // single update(0) snaps every crop to its true current stage right away instead of
  // waiting on the first (possibly delayed) rAF tick, then we persist the fresh state.
  document.addEventListener("visibilitychange", () => {
    // Settle the job clock on both edges. On hide this captures the final sliver
    // after the last frame; on show it consumes the entire suspended interval.
    deps.advanceFarmJobsToNow(true);
    if (document.hidden) {
      // Save after catch-up, not before it. Mobile browsers may freeze the page
      // before a debounced state-change timer gets another chance to run.
      deps.saveManager.flushCritical();
      return;
    }
    deps.field.update(0);
    deps.saveManager.save();
  });
  window.addEventListener("pagehide", () => {
    deps.advanceFarmJobsToNow(true);
    deps.field.update(0);
    deps.saveManager.flushCritical();
  });
  window.addEventListener("focus", () => deps.advanceFarmJobsToNow(true));

  // Operator announcements (server/scripts/announce.mjs): shown once per device, one at a
  // time, whenever the player is not mid-raid, in the tutorial, visiting a friend or looking
  // at another dialog. An offline build has no service to ask, so it neither checks nor
  // offers the Settings row.
  if (api.isConfigured()) {
    const announcements = startAnnouncementWatcher({
      show: (announcement, index, total) => openAnnouncement(deps.hud.el, announcement, index, total),
      isBusy: () => deps.raidActive || deps.tutorial.active || deps.visiting || !!deps.hud.el.querySelector(".panelbg"),
    });
    deps.hud.onOpenAnnouncements = () => {
      void announcements.refresh().then((list) => openAnnouncementHistory(deps.hud.el, list));
    };
  }
}
