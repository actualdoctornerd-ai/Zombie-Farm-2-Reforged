import { Container, RenderLayer, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import enemyModels from "../../public/assets/raids/enemies/models.json";
import type { RaidScene } from "./RaidScene";
import type { SimUnit } from "./BattleSim";
import { makeToken } from "./scene/tokens";
import { layoutEntrance } from "./scene/layout";

function fixture(sourceKey: string, options: Partial<SimUnit> = {}) {
  const scene = {
    raid: { id: 1 }, perchFX: 0.82, perchLayer: {}, bossBackLayer: new Container(),
    entranceLayer: new RenderLayer(), assets: { enemyModels, enemyStats: {} },
    enemyStrip: new Map([[sourceKey, Texture.EMPTY]]), enemyFrames: new Map(), bossFrames: new Map(),
    enemyTex: new Map(), tokenLayer: new Container(),
  } as unknown as RaidScene;
  const u = { sourceKey, team: "enemy", ...options } as SimUnit;
  const tok = makeToken(scene, u);
  const art = tok.enemyActor!.container;
  return { scene, u, tok, art };
}

describe("entrance plates", () => {
  it.each(["FarmStageActorFarmhand", "FarmStageActorLumberjack", "FarmStageActorBoss",
    "CityStageActorCrazedWorker", "PirateStageActorBoss", "NinjaStageActorBoy",
    "CircusStageActorMinion1", "HalloweenStageActorBoss"])("layers %s under the door, keeping its UI", key => {
    const { scene, u, tok, art } = fixture(key, { isBoss: key.endsWith("Boss") });
    if (u.isBoss) {
      layoutEntrance(scene, u, tok, false);
      expect(art.parentRenderLayer).toBeFalsy();
      scene.tokenLayer.addChild(tok.root);
    }
    layoutEntrance(scene, u, tok, true);
    expect(art.parentRenderLayer).toBeFalsy();
    layoutEntrance(scene, u, tok, false);
    layoutEntrance(scene, u, tok, false);
    expect(scene.entranceLayer!.renderLayerChildren).toEqual([art]);
    expect(tok.hp.parentRenderLayer).toBeFalsy();
    expect(tok.root.parent).toBe(scene.tokenLayer);
    scene.bossBackLayer.addChild(tok.root);
    layoutEntrance(scene, u, tok, false);
    expect(art.parentRenderLayer).toBeFalsy();
  });

  it("keeps flankers, summons, the Ringmaster and open stages outside the doorway", () => {
    for (const flags of [{ isFlanker: true }, { isSummon: true }, { isTurned: true }]) {
      const { scene, u, tok, art } = fixture("NinjaStageActorGirl", flags);
      layoutEntrance(scene, u, tok, false);
      expect(art.parentRenderLayer).toBeFalsy();
    }
    for (const key of ["CircusStageActorBoss", "RobotStageActorBroBot"]) {
      const { scene, u, tok, art } = fixture(key);
      if (key.startsWith("Robot")) scene.entranceLayer = undefined;
      layoutEntrance(scene, u, tok, false);
      expect(art.parentRenderLayer).toBeFalsy();
    }
  });
});
