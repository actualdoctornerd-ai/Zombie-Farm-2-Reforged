import { Container, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import type { RaidScene } from "./RaidScene";
import { syncGrabbers } from "./scene/hazardViews";

describe("trapeze grip in the rendered stage", () => {
  it.each([0.5, 1, 2])("holds the crown on a vertical lift and tilted swing at scale %s", scale => {
    const root = new Container();
    root.position.set(310, 420);
    root.scale.set(scale);
    const tok = { root, topY: -91 };
    const player = { id: "z", sourceKey: "ZombieActorRegularTier1" };
    const g = { id: "g", state: "swoop", rot: 0, targetId: "z", grabbedId: "",
      pauseMs: 0, swingTotalMs: 500, swingStartDeg: 0, hp: 100, maxHp: 100 };
    const scene = {
      app: { screen: { width: 640, height: 640 } },
      grabLayer: new Container(), grabSprites: new Map(), grabTex: Texture.EMPTY,
      tokens: new Map([["z", tok]]), sizeScale: () => scale,
      sim: { players: [player], grabbers: [g], elapsed: 1000 },
    } as unknown as RaidScene;
    const check = () => {
      syncGrabbers(scene);
      const { body } = scene.grabSprites.get("g")!;
      const hands = body.toGlobal({ x: 350, y: 45 - 31 });
      expect(hands.x).toBeCloseTo(root.x, 3);
      const aboveFeet = (root.y - hands.y) / scale;
      expect(aboveFeet).toBeGreaterThan(-tok.topY * 0.75);
      expect(aboveFeet).toBeLessThan(-tok.topY);
    };
    check();
    const pendulum = scene.grabSprites.get("g")!.pendulum;
    const contact = pendulum.rotation;
    Object.assign(g, { targetId: null, grabbedId: "z", state: "carry" });
    g.rot = 120;
    check();
    expect(pendulum.rotation).toBeCloseTo(contact);
    scene.sim.elapsed += 150;
    check();
    expect(pendulum.rotation).toBeCloseTo((contact + 2 * Math.PI / 3) / 2);
    scene.sim.elapsed += 150;
    for (const angle of [90, 60, 120]) {
      g.rot = angle;
      root.position.set(370, 310);
      for (const height of [61, 91, 116]) {
        tok.topY = -height;
        check();
        expect(pendulum.rotation).toBeCloseTo(angle * Math.PI / 180);
      }
    }
    scene.sim.grabbers.length = 0;
    syncGrabbers(scene);
    expect(scene.grabSprites.size).toBe(0);
  });
});
