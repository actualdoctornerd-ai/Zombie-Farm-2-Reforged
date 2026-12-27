import { Container, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import models from "../../public/assets/raids/enemies/models.json";
import stats from "../../public/assets/raids/enemy_stats.json";
import type { EnemyModel } from "../assets";
import { EnemyActor, THROW_GRIPS } from "./EnemyActor";
import type { RaidScene } from "./RaidScene";
import { syncProjectiles } from "./scene/effects";

describe("perched throw release", () => {
  const throwers = Object.entries(stats)
    .filter(([, def]) => "bossActions" in def && def.bossActions.some(a => a.name === "throw"))
    .map(([key]) => key);
  it.each(throwers)("uses a grip on the arm of %s", key => {
    const [i, x, y] = THROW_GRIPS[key];
    const p = models[key as keyof typeof models].parts[i];
    expect(p.group).toBe("arm");
    expect(x).toBeGreaterThan(0);
    expect(y).toBeGreaterThan(0);
    expect(x).toBeLessThan(p.rw);
    expect(y).toBeLessThan(p.rh);
  });

  it("starts on the posed hand, separates on recovery and leaves the landing unchanged", () => {
    const key = "FarmStageActorBoss";
    const actor = new EnemyActor(Texture.EMPTY, models[key] as EnemyModel, key);
    const stage = new Container();
    const layer = stage.addChild(new Container());
    stage.addChild(actor.container);
    actor.container.position.set(285, 72);
    actor.container.scale.set(0.75);
    actor.update(0.05, false, { clip: "throw", atkProg: 0.928, damageTiming: 0.9 });
    const hand = actor.throwGrip(layer)!;
    expect(hand.x).toBeLessThan(actor.container.x + models[key].neck.x * 0.75 - 25);
    const pr = { id: "a", sprite: "bucket", x: 300, y: 120, vx: -10, vy: -2, gravity: 20, rot: 0, spriteSize: 20 };
    const scene = {
      sim: { projectiles: [pr], elapsed: 100, throwCount: 1, boss: { id: "b", state: "structure" },
        bossThrow: { options: [{ sprite: pr.sprite }] } },
      projLayer: layer, projSprites: new Map(), projTex: new Map([[pr.sprite, Texture.EMPTY]]),
      tokens: new Map([["b", { enemyActor: actor }]]), projZombieDraw: new Map(),
      throwOffsets: new Map(), drawnThrowCount: 0, simAccumulatorMs: 0,
      scaleX: () => 1, sizeScale: () => 1, mapX: (x: number) => x, mapProjY: (y: number) => y,
    } as unknown as RaidScene;
    syncProjectiles(scene);
    const sp = scene.projSprites.get(pr.id)!;
    expect(sp.x).toBeCloseTo(hand.x);
    expect(sp.y).toBeCloseTo(hand.y);
    actor.update(0.05, false);
    syncProjectiles(scene);
    expect(sp.x).toBeCloseTo(hand.x);
    scene.sim.elapsed += 450;
    syncProjectiles(scene);
    expect(sp.x).toBe(pr.x);
    expect(sp.y).toBe(pr.y);
    scene.sim.projectiles.length = 0;
    syncProjectiles(scene);
    expect(scene.throwOffsets.size).toBe(0);
  });
});
