import { Container, RenderLayer, Text, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import enemyModels from "../../public/assets/raids/enemies/models.json";
import enemies from "../../public/assets/raids/enemy_stats.json";
import type { RaidScene } from "./RaidScene";
import { ENEMY_HOLD_X, ENEMY_SPAWN_X, type SimUnit } from "./BattleSim";
import { ENGAGE } from "./sim/constants";
import { RINGMASTER_STATION_X } from "./dualInvasion";
import { makeToken } from "./scene/tokens";
import { BOSS_H, SIZE_REF_SCALE } from "./scene/constants";
import { enemyPlacement, entranceShift, laneShift, stationShift } from "./scene/enemyPlacement";
import { animateEnemyRig, animateFrameActor } from "./scene/unitRigs";
import { layoutEntrance, type LayoutFrame } from "./scene/layout";

function draw(sourceKey: string, isBoss: boolean, overrides: Partial<SimUnit> = {}, stage = 2) {
  const scene = {
    raid: { id: 12, stageOf: stage }, perchFX: 0.9, bossFrames: new Map(),
    assets: { enemyModels, enemyStats: {} }, enemyStrip: new Map([[sourceKey, Texture.EMPTY]]),
    enemyFrames: new Map(), enemyTex: new Map(), tokenLayer: new Container(),
  } as unknown as RaidScene;
  return makeToken(scene, { id: "enemy-1", sourceKey, team: "enemy", isBoss, ...overrides } as SimUnit);
}

describe("enemy staging in the 480 point frame", () => {
  it("keeps the Ringmaster as far from his attackers mid-lane as at the doorway", () => {
    const fit = draw("CircusStageActorBoss", true, {}, 8).placement!;
    // Screen gap between him and a zombie in contact, less the plain sim distance.
    const gap = (x: number) => stationShift(fit, 8, x) - laneShift(8, x - ENGAGE);
    expect(gap(RINGMASTER_STATION_X)).toBeCloseTo(gap(ENEMY_HOLD_X));
    // The ordinary circus invasion and every walk in are untouched.
    for (const x of [ENEMY_HOLD_X, 1000, ENEMY_SPAWN_X]) {
      expect(stationShift(fit, 8, x)).toBeCloseTo(entranceShift(fit, x));
    }
  });

  const rigs = Object.keys(enemies).filter(k => k in enemyModels);
  it.each(rigs)("bounds the resting body and bar of %s without clamping the entrance", key => {
    const tok = draw(key, "bossActions" in enemies[key as keyof typeof enemies]);
    const actor = tok.enemyActor!.container;
    const b = actor.getLocalBounds();
    const left = (actor.x + b.x * actor.scale.x) / SIZE_REF_SCALE;
    const right = (actor.x + b.maxX * actor.scale.x) / SIZE_REF_SCALE;
    const fit = tok.placement!;
    const hold = 408.96 + fit.ground;
    const start = 478.08 + fit.start;
    expect(hold + right * fit.groundScale).toBeLessThanOrEqual(480.01);
    expect(hold + (tok.hpCenterX + tok.base) * fit.groundScale / SIZE_REF_SCALE).toBeLessThanOrEqual(480.01);
    expect(432 + fit.perch + right * fit.perchScale).toBeLessThanOrEqual(480.01);
    expect(start + left * fit.groundScale).toBeGreaterThanOrEqual(479.99);
    expect(entranceShift(fit, ENEMY_SPAWN_X)).toBeCloseTo(fit.start);
    expect(entranceShift(fit, ENEMY_HOLD_X)).toBeCloseTo(fit.ground);
    expect(entranceShift(fit, (ENEMY_HOLD_X + ENEMY_SPAWN_X) / 2)).toBeCloseTo((fit.ground + fit.start) / 2);
    expect(entranceShift(fit, 640)).toBe(fit.ground);
  });

  it.each([
    [2, "CityStageActorBoss", 409.575, 30.575, 52.5],
    [3, "PirateStageActorBoss", 415.07, 17.527, 63],
    [4, "NinjaStageActorBoss", 423.484, 42.406, 51.8],
  ] as const)("fits the head to stage %i independently of the ground pose", (stage, key, x, y, width) => {
    const tok = draw(key, true, {}, stage);
    const rig = tok.enemyActor!.container;
    const head = enemyModels[key].parts.find(p => p.group === "head")!;
    const fit = tok.placement!;
    const k = fit.perchScale / SIZE_REF_SCALE;
    const left = 432 + fit.perch;
    expect(left + (rig.x + head.px * rig.scale.x) * k).toBeCloseTo(x, 1);
    expect(fit.roofY! + (rig.y + head.py * rig.scale.y) * k).toBeCloseTo(y, 1);
    expect(head.rw * rig.scale.x * k).toBeCloseTo(width);
    expect(left + (fit.roofBarX! + tok.base) * k).toBeLessThanOrEqual(478.01);
    expect(x + width).toBeLessThan(480);
    // Even a weapon wider than the roof must not move the head.
    const wide = enemyPlacement(stage, key, 0.9, {
      width: 380, halfBar: 80, hpX: 190, rig: { x: rig.x, y: rig.y, scale: rig.scale.x },
    });
    expect(wide.perch).toBeCloseTo(fit.perch);
    expect(wide.perchScale).toBeCloseTo(fit.perchScale);
    expect(wide.ground).not.toBeCloseTo(fit.ground);
    const fallback = draw(key, false, {}, stage).placement!;
    expect(fallback.roofY).toBeUndefined();
    expect(draw(key, true, {}, 1).placement!.roofY).toBeUndefined();
  });

  it("keeps the duel captain out of the ship's boss perch", () => {
    const captain = draw("PirateStageActorBoss", false, {}, 4);
    expect(captain.placement!.roofY).toBeUndefined();
    expect(captain.placement!.perchScale).toBe(1);
  });

  it("keeps the Count at the balcony opening at full height", () => {
    const tok = draw("HalloweenStageActorBoss", true, {}, 16);
    const fit = tok.placement!;
    const k = fit.perchScale / SIZE_REF_SCALE;
    const rig = tok.enemyActor!.container;
    const root = 432 + fit.perch;
    expect(root + rig.getLocalBounds().minX * rig.scale.x * k).toBeCloseTo(395);
    expect(fit.perchScale).toBe(1);
    expect(fit.roofY).toBe(140);
    expect(fit.groundScale).toBe(0.91);
  });

  it.each([
    [4, "NinjaStageActorBoss"], [16, "HalloweenStageActorBoss"],
  ] as const)("separates the roof bar from the stage %i foreground and restores it on return", (stage, key) => {
    const tok = draw(key, true, {}, stage);
    tok.hpText = tok.root.addChild(new Text());
    const layer = new RenderLayer();
    const scene = { roofBarLayer: layer } as RaidScene;
    const fit = tok.placement!;
    for (const state of ["structure", "descending", "emerging", "hold", "structure"] as const) {
      layoutEntrance(scene, { isBoss: true, state } as SimUnit, tok, false);
      const above = state === "structure" || state === "descending";
      for (const item of [tok.hp, tok.hpText]) {
        expect(item.parentRenderLayer === layer).toBe(above);
        expect(item.x).toBeCloseTo(above ? fit.roofBarX! : tok.hpCenterX);
      }
      expect(tok.enemyActor!.container.parentRenderLayer).not.toBe(layer);
    }
    expect(432 + fit.perch + (fit.roofBarX! + tok.base) * fit.perchScale / SIZE_REF_SCALE).toBeCloseTo(478);
  });

  it.each([
    [5, "RobotStageActorJunkBot", 42], [5, "RobotStageActorBroBot", 96.915],
    [5, "RobotStageActorBrainBot", 46.12],
  ] as const)("sets %s / %s on the same platform independently of arm reach", (stage, key, pivot) => {
    const tok = draw(key, true, {}, stage);
    const fit = tok.placement!;
    const rig = tok.enemyActor!.container;
    expect(432 + fit.perch + (rig.x + pivot * rig.scale.x) * fit.perchScale / SIZE_REF_SCALE).toBeCloseTo(436);
    expect(fit.roofY).toBe(147);
    expect(-tok.topY * fit.perchScale).toBeCloseTo(BOSS_H * 0.93);
    expect(fit.groundScale).toBe(1);
  });

  it("lifts the board over the tower without enlarging the ground fighter", () => {
    const tok = draw("BeachStageActorBoss", true, {}, 7);
    const fit = tok.placement!;
    expect(-tok.topY * fit.perchScale).toBeCloseTo(BOSS_H * 0.92);
    expect(-tok.topY * fit.groundScale).toBeCloseTo(BOSS_H * 0.78);
    expect(fit.roofY).toBe(144);
  });

  it("matches McDonnell's turn and return strides and keeps the barn roof at its own height", () => {
    const tok = draw("FarmStageActorBoss", true, {}, 1);
    const fit = tok.placement!;
    expect(fit.perchScale).toBeGreaterThan(fit.groundScale);
    expect(fit.exitDistance / (ENEMY_SPAWN_X - 848)).toBeCloseTo(0.384);
    expect(fit.start).toBeCloseTo(fit.ground);
    expect(432 + fit.perch + (tok.hpCenterX / SIZE_REF_SCALE + 3) * fit.perchScale).toBeCloseTo(450);
  });

  it.each([[1, 380], [10, 373], [8, 328]])("pairs the player line with the door on stage %i", (stage, x) => {
    expect(385.92 + laneShift(stage, 880)).toBeCloseTo(x);
    expect(laneShift(stage, 220)).toBe(0);
    expect(laneShift(stage, 448)).toBe(0);
    expect(laneShift(stage, 820)).toBeCloseTo(laneShift(stage, 880));
  });

  it("does not shift summoned, converted or wall targets", () => {
    for (const flags of [{ isSummon: true }, { isTurned: true }, { isWall: true }]) {
      expect(draw("CityStageActorLawyer", false, flags).placement).toBeUndefined();
    }
  });

  it("keeps the weapon and bar on the same side during a duel retreat", () => {
    const sourceKey = "NinjaStageActorGirl";
    const tok = draw(sourceKey, false);
    const u = { sourceKey, state: "hold", alive: true, vx: 100, chargeFrac: 0 } as SimUnit;
    const scene = { sim: { duel: { standDownX: 140 } } } as RaidScene;
    animateEnemyRig(scene, { dtSec: 0 } as LayoutFrame, u, tok, 1, 0, 0, 0, true);
    expect(tok.enemyActor!.container.children[0].scale.x).toBeGreaterThan(0);
  });

  it("keeps the window fit throughout Zedzox's spell and recovery", () => {
    const sourceKey = "VideoGameStageBossActor";
    const tex = Texture.EMPTY;
    const scene = {
      raid: { id: 9 }, perchFX: 0.95, bossFrames: new Map(), assets: { enemyModels },
      enemyStrip: new Map(), enemyTex: new Map(), tokenLayer: new Container(),
      enemyFrames: new Map([[sourceKey, { idle: [tex], attack: [tex] }]]),
    } as unknown as RaidScene;
    const u = { sourceKey, team: "enemy", alive: true, state: "structure", isBoss: true,
      magicCfg: {}, chargeFrac: 1 } as SimUnit;
    const tok = makeToken(scene, u);
    const scale = tok.placement!.perchScale;
    expect(scale).toBe(1);
    expect(-tok.topY * scale).toBeCloseTo(BOSS_H * 0.85);
    expect(0.95 * 480 + tok.placement!.perch + (-tok.topY * 45 / 96) / SIZE_REF_SCALE).toBeCloseTo(479);
    tok.root.scale.set(scale);
    for (const fraction of [0.01, 0.7, 1, 0]) {
      u.chargeFrac = fraction;
      animateFrameActor(scene, { dtSec: 0.05 } as LayoutFrame, u, tok, 0, 1);
      expect(tok.root.scale.x).toBeCloseTo(scale);
    }
  });
});
