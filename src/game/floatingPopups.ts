// World-space feedback popups: the pooled floating "+31g" texts, purchase XP,
// harvest icons and the Epic Boss token pop.

import { motion } from "../motion";
import { t as tr } from "../i18n";
import { Assets, Container, Graphics, Sprite, Text, TextStyle, Texture, type TextureSource, type ContainerChild } from "pixi.js";
import { Field, type HarvestResult } from "../Field";
import { Hud } from "../hud";
import { purchaseXpFeedback } from "../purchaseFeedback";
import { BASE } from "../base";
import type { GameAssets } from "../assets";

/** A floating world-space popup ("+31g"), pooled and reused by floatText. */
export type Float = { view: Container; text: Text; icon: Sprite; ttl: number; delay: number };

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface FloatingPopupsDeps {
  readonly assets: GameAssets;
  readonly feedbackIcons: { gold: Texture<TextureSource<any>>; brains: Texture<TextureSource<any>>; xp: Texture<TextureSource<any>>; };
  readonly field: Field;
  readonly hud: Hud;
  readonly world: Container<ContainerChild>;
}

export function createFloatingPopups(deps: FloatingPopupsDeps) {
  // One shared style rather than a fresh literal per popup: Pixi keys its rasterised
  // text cache on the style, so sharing one instance keeps every "+31g" hitting the
  // same cached texture. Never mutate it.
  const FLOAT_STYLE = new TextStyle({
    fontFamily: "system-ui, sans-serif", fontSize: 20, fontWeight: "700",
    fill: 0xffd24a, stroke: { color: 0x3a2400, width: 4 },
  });
  const FLOAT_ICON = 25; // px; re-applied on every reuse, since a texture swap resizes
  const floats: Float[] = [];
  // Retired popups are reused instead of destroyed. Insta-Harvest pops every plot's
  // OWN numbers in a single frame — up to three per plot, plus one per ripe tree — so
  // a full farm builds hundreds at once. Beyond the allocation churn, destroying a
  // Text drops its rasterised texture, which meant the next identical "+31g" had to be
  // measured and re-rendered from scratch. The pool is capped so one huge harvest
  // doesn't leave that many text textures resident afterwards.
  const FLOAT_POOL_MAX = 96;
  const floatPool: Float[] = [];
  const makeFloat = (): Float => {
    const text = new Text({ text: "", style: FLOAT_STYLE });
    text.anchor.set(0.5, 0.5);
    const icon = new Sprite();
    icon.anchor.set(0.5);
    const view = new Container();
    view.addChild(icon, text);
    return { view, text, icon, ttl: 0, delay: 0 };
  };
  const floatText = (x: number, y: number, msg: string, delay = 0) => {
    const currency = /[+-]\d+g\b/.test(msg) ? "gold"
      : /[+-]\d+b\b/.test(msg) ? "brains"
      : /[+-]\d+xp\b/.test(msg) ? "xp" : null;
    const readable = msg
      .replace(/([+-]\d+)g\b/g, "$1 gold")
      .replace(/([+-]\d+)b\b/g, "$1 brains")
      .replace(/([+-]\d+)xp\b/g, "$1 XP");
    const f = floatPool.pop() ?? makeFloat();
    f.text.text = tr(readable);
    if (currency) {
      f.icon.texture = deps.feedbackIcons[currency];
      f.icon.width = f.icon.height = FLOAT_ICON;
      f.icon.visible = true;
      const totalW = f.text.width + 31;
      f.icon.x = -totalW / 2 + 12;
      f.text.x = 15;
    } else {
      f.icon.visible = false;
      f.text.x = 0;
    }
    f.view.position.set(x, y);
    f.view.alpha = 1;
    f.view.visible = delay <= 0;
    f.ttl = 1.1;
    f.delay = delay;
    deps.world.addChild(f.view);
    floats.push(f);
  };

  // Purchases made on the farm use the same delayed world-space XP reward as a
  // crop harvest. Instant purchases made inside a modal (currently pets) use a
  // visible HUD toast instead, since the modal obscures the world layer.
  const showPurchaseXp = (xp: number, at?: { x: number; y: number }) => {
    const feedback = purchaseXpFeedback(xp);
    if (!feedback) return;
    if (at) floatText(at.x, at.y, tr(feedback.floating), 0.42);
    else deps.hud.showToast(feedback.toast);
  };

  // The harvested crop itself pops free and flies upward, echoing the original
  // game's collection feedback. Zombie harvests already visibly produce the new
  // full-size unit, so this collection fly-up is reserved for vegetable crops.
  const harvestFx: {
    view: Sprite; age: number; x: number; y: number;
    dx: number; rise: number; spin: number; baseScale: number;
  }[] = [];
  const popHarvestIcon = (result: HarvestResult, x: number, y: number) => {
    if (result.zombieKey || !motion.farm) return;
    const texture = deps.assets.cropIcon[result.icon];
    if (!texture) return;
    const count = Math.random() < 0.5 ? 4 : 5;
    for (let i = 0; i < count; i++) {
      const view = new Sprite(texture);
      view.anchor.set(0.5);
      const maxSide = Math.max(texture.width, texture.height, 1);
      const baseScale = (34 + Math.random() * 6) / maxSide;
      view.scale.set(baseScale);
      const centered = i - (count - 1) / 2;
      const startX = x + centered * 5 + (Math.random() - 0.5) * 5;
      const startY = y + Math.abs(centered) * 2 + (Math.random() - 0.5) * 4;
      view.position.set(startX, startY);
      view.rotation = (Math.random() - 0.5) * 0.3;
      deps.field.labelLayer.addChild(view);
      harvestFx.push({
        view, age: 0, x: startX, y: startY,
        dx: centered * 15 + (Math.random() - 0.5) * 10,
        rise: 105 + Math.random() * 25,
        spin: (Math.random() - 0.5) * 2.2,
        baseScale,
      });
    }
  };

  // Boss Tokens use the active boss's transparent face portrait. At 52px they are
  // effectively the same size as the farmer's 53x55 head art. They emerge from the
  // harvested plot with a small overshoot, then hover briefly over a soft gold glow.
  const bossTokenFx: { view: Container; glow: Graphics; age: number; x: number; y: number }[] = [];
  const popBossToken = (x: number, y: number, bossId: string, portrait: string) => {
    const url = `${BASE}assets/epic-bosses/${bossId}/${portrait}`;
    void Assets.load<Texture>(url).then((texture) => {
      const view = new Container();
      const glow = new Graphics()
        .circle(0, 0, 29)
        .fill({ color: 0xffdc55, alpha: 0.22 })
        .stroke({ color: 0xffef91, width: 2, alpha: 0.48 });
      const face = new Sprite(texture);
      face.anchor.set(0.5);
      face.width = 52;
      face.height = 52;
      view.addChild(glow, face);
      view.position.set(x, y + 10);
      view.scale.set(0.16);
      deps.field.labelLayer.addChild(view);
      bossTokenFx.push({ view, glow, age: 0, x, y });
    }).catch(() => { /* a missing portrait should never interrupt harvesting */ });
  };

  return { floats, FLOAT_POOL_MAX, floatPool, floatText, showPurchaseXp, harvestFx, popHarvestIcon, bossTokenFx, popBossToken };
}
