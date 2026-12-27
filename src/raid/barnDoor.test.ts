import { Container, Graphics, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import enemyModels from "../../public/assets/raids/enemies/models.json";
import type { RaidScene } from "./RaidScene";
import type { SimUnit } from "./BattleSim";
import { makeToken } from "./scene/tokens";
import { SIZE_REF_SCALE } from "./scene/constants";

function draw(sourceKey: string, mask?: Graphics, isSummon = false) {
  const scene = {
    barnDoorMask: mask, assets: { enemyModels, enemyStats: {} },
    enemyStrip: new Map([[sourceKey, Texture.EMPTY]]), enemyFrames: new Map(),
    enemyTex: new Map(), tokenLayer: new Container(),
  } as unknown as RaidScene;
  return makeToken(scene, { sourceKey, team: "enemy", isSummon } as SimUnit);
}

describe("farm doorway", () => {
  it.each([
    ["FarmStageActorFarmhand", 5], ["FarmStageActorLumberjack", 37],
  ] as const)("keeps %s and its HP bar aligned at the door", (key, shift) => {
    const mask = new Graphics();
    const outside = draw(key);
    const atDoor = draw(key, mask);
    expect(atDoor.enemyActor!.container.mask).toBe(mask);
    expect(atDoor.root.mask).toBeUndefined();
    expect(outside.enemyActor!.container.x - atDoor.enemyActor!.container.x).toBeCloseTo(shift * SIZE_REF_SCALE);
    expect(outside.hpCenterX - atDoor.hpCenterX).toBeCloseTo(shift * SIZE_REF_SCALE);
    expect(atDoor.topY).toBe(outside.topY);
    expect(draw(key, mask, true).enemyActor!.container.x).toBe(outside.enemyActor!.container.x);
  });

  it("leaves unrelated enemies in front of the scenery", () => {
    expect(draw("CityStageActorLawyer", new Graphics()).enemyActor!.container.mask).toBeUndefined();
  });
});
