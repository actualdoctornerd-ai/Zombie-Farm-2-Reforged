import { Container, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import models from "../../public/assets/raids/enemies/models.json";
import type { EnemyModel } from "../assets";
import { EnemyActor } from "./EnemyActor";
import type { RaidScene } from "./RaidScene";
import type { SimUnit } from "./BattleSim";
import { syncProjectiles } from "./scene/effects";

function setup(key: keyof typeof models, w: number, h: number) {
  const actor = new EnemyActor(Texture.EMPTY, models[key] as EnemyModel, key);
  const scale = Math.min(w / 480, h / 320);
  const left = (w - 480 * scale) / 2;
  const top = (h - 320 * scale) / 2;
  const pr = { id: "a", sprite: "bucket", x: 300, y: 120, vx: -10, vy: -2, gravity: 20, rot: 0, rotSpeed: -7, spriteSize: 20 };
  const scene = {
    app: { screen: { width: w, height: h } },
    sim: { players: [], projectiles: [pr], elapsed: 100, throwCount: 1,
      boss: { id: "b", state: "structure", sourceKey: key }, bossThrow: { options: [{ sprite: pr.sprite }] } },
    projLayer: new Container(), projSprites: new Map(), projTex: new Map([[pr.sprite, Texture.EMPTY]]),
    tokens: new Map([["b", { enemyActor: actor, root: { scale: { x: scale / 1.6 }, x: left + 380 * scale, y: top + 170 * scale },
      hpCenterX: 80, topY: -160 }]]), projZombieDraw: new Map(),
    throwArcs: new Map(), drawnThrowCount: 0, simAccumulatorMs: 0, bossHandX: 10, bossHandY: 30,
    scaleX: () => scale * 0.384, sizeScale: () => scale / 1.6, mapX: (x: number) => x, mapProjY: (y: number) => y,
  } as unknown as RaidScene;
  return { scene, actor, pr, left, top, scale };
}

describe("ordinary throws start in front of the body", () => {
  it.each([
    "FarmStageActorBoss", "CityStageActorBoss", "PirateStageActorBoss", "NinjaStageActorBoss",
    "RobotStageActorBrainBot", "RobotStageActorBroBot", "RobotStageActorJunkBot",
    "TreeWorldStageBossActor", "CircusStageActorBoss", "BeachStageActorBoss",
    "ValentinesDayStageActorBoss", "HalloweenStageActorBoss",
  ] as const)("keeps %s independent of arm pose and letterboxing", (key) => {
    for (const [w, h] of [[960, 540], [390, 844]]) {
      const { scene, actor, pr, left, top, scale } = setup(key, w, h);
      actor.update(0.05, false, { clip: "throw", atkProg: 0.28, damageTiming: 0.9 });
      syncProjectiles(scene);
      const sp = scene.projSprites.get(pr.id)!;
      const x = (sp.x - left) / scale, y = (sp.y - top) / scale;
      expect(x).toBeLessThan(430);
      expect(x).toBeGreaterThan(380);
      if (["HalloweenStageActorBoss", "NinjaStageActorBoss", "BeachStageActorBoss"].includes(key)) {
        expect(x).toBeLessThan(390);
      }
      expect(y).toBeGreaterThan(70);
      expect(y).toBeLessThan(170);
      scene.tokens.get("b")!.root.x -= 40 * scale;
      actor.update(0.25, false, { clip: "throw", atkProg: 0.46, damageTiming: 0.9 });
      syncProjectiles(scene);
      expect((sp.x - left) / scale).toBeCloseTo(x);
      expect((sp.y - top) / scale).toBeCloseTo(y);
      const arc = scene.throwArcs.get(pr.id)!;
      scene.sim.elapsed = arc.start + arc.duration;
      syncProjectiles(scene);
      expect(sp.x).toBeCloseTo(left + arc.aimX * scale);
      expect(sp.y).toBeCloseTo(280);
      scene.sim.projectiles.length = 0;
      syncProjectiles(scene);
      expect(scene.throwArcs.size).toBe(0);
    }
  });

  it.each([-420, -10, 60])("keeps constant horizontal travel and gravity at vx=%i", vx => {
    const { scene, pr } = setup("FarmStageActorBoss", 480, 320);
    Object.assign(pr, { x: 830, y: -170, vx, vy: -260, gravity: 820 });
    syncProjectiles(scene);
    const arc = scene.throwArcs.get(pr.id)!;
    const seconds = arc.duration / 1000;
    expect(pr.y + (pr.vy + pr.gravity * 0.025) * seconds + 0.5 * pr.gravity * seconds ** 2).toBeCloseTo(280);
    expect(arc.aimX).toBeCloseTo(pr.x + vx * seconds);
    const sp = scene.projSprites.get(pr.id)!;
    const x: number[] = [], y: number[] = [];
    for (let ms = 0; ms <= 1000; ms += 10) {
      scene.sim.elapsed = arc.start + ms - ms % 50;
      scene.simAccumulatorMs = ms % 50;
      syncProjectiles(scene);
      x.push(sp.x);
      y.push(sp.y);
    }
    for (let i = 2; i < x.length; i++) {
      expect(x[i] - x[i - 1]).toBeCloseTo(x[1] - x[0], 8);
      expect(y[i] - 2 * y[i - 1] + y[i - 2]).toBeCloseTo(y[2] - 2 * y[1] + y[0], 8);
      expect((y[i] - 2 * y[i - 1] + y[i - 2]) / 0.01 ** 2).toBeCloseTo(820 * 0.384, 6);
    }
  });

  it("moves later releases with the perch but keeps gravity across short and long flights", () => {
    const { scene, pr } = setup("PirateStageActorBoss", 480, 320);
    Object.assign(pr, { x: 830, y: -170, vx: -360, vy: -410, gravity: 820 });
    syncProjectiles(scene);
    const first = scene.throwArcs.get(pr.id)!;
    scene.sim.throwCount++;
    scene.tokens.get("b")!.root.x -= 39;
    Object.assign(pr, { id: "second", vx: -40, vy: 180 });
    syncProjectiles(scene);
    const second = scene.throwArcs.get(pr.id)!;
    expect(second.x).toBeCloseTo(first.x - 39);
    expect(first.vy).toBeLessThan(0);
    expect(second.vy).toBeGreaterThan(0);
    expect(second.gravity).toBe(first.gravity);
  });

  it("varies the horizontal aim over a parked Garden without changing the sim or tracking after release", () => {
    const run = (id: string) => {
      const { scene, pr } = setup("FarmStageActorBoss", 480, 320);
      const victim = { id: "z", state: "advance", alive: true, isGarden: true, sourceKey: "ZombieActorGardenTier4",
        x: 250, y: 280 } as SimUnit;
      scene.sim.players.push(victim);
      const token = { ...scene.tokens.get("b")!, topY: -72, root: new Container() };
      token.root.position.set(127, 312);
      scene.tokens.set(victim.id, token);
      Object.assign(pr, { id, x: 830, y: -170, vx: -352, vy: -403, gravity: 820 });
      const original = { ...pr };
      syncProjectiles(scene);
      const arc = scene.throwArcs.get(id)!;
      expect(Math.abs(arc.aimX - 127)).toBeLessThanOrEqual(4);
      expect(arc.aimY).toBeCloseTo(312 - 72 / 1.6 * 0.8);
      expect(arc.duration).toBe(1600);
      token.root.position.set(302, 196);
      scene.sim.elapsed += arc.duration;
      syncProjectiles(scene);
      const sp = scene.projSprites.get(id)!;
      expect(sp.x).toBeCloseTo(arc.aimX);
      expect(sp.y).toBeCloseTo(arc.aimY);
      expect(pr).toEqual(original);
      return arc;
    };
    const first = run("proj0"), next = run("proj1");
    expect(first).toEqual(run("proj0"));
    expect(next.aimX).not.toBeCloseTo(first.aimX);
    expect(next.vy).toBe(first.vy);
  });

  it("uses the rendered perch scale at release without a placement table", () => {
    const { scene, pr } = setup("FarmStageActorBoss", 480, 320);
    const boss = scene.tokens.get("b")!;
    boss.root.scale.x *= 0.8;
    syncProjectiles(scene);
    const arc = scene.throwArcs.get(pr.id)!;
    expect(arc.x).toBeCloseTo(380 + 80 * 0.5 - 80 * 0.27);
    expect(arc.y).toBeCloseTo(170 - 80 * 0.54);
  });

  it("excludes lasers, other hazards and existing flights", () => {
    const { scene, pr } = setup("FarmStageActorBoss", 960, 540);
    pr.gravity = 0;
    syncProjectiles(scene);
    expect(scene.throwArcs.size).toBe(0);
    pr.gravity = 20;
    scene.sim.throwCount++;
    syncProjectiles(scene);
    expect(scene.throwArcs.size).toBe(0);
    pr.id = "b";
    pr.sprite = "hazard";
    scene.projTex.set(pr.sprite, Texture.EMPTY);
    scene.sim.throwCount++;
    syncProjectiles(scene);
    expect(scene.throwArcs.size).toBe(0);
  });
});
