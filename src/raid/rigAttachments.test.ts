// @ts-ignore - as in attackRestPose.test.ts, Node types are test-environment only
import { readFileSync } from "node:fs";
import { Texture } from "pixi.js";
import { afterEach, describe, expect, it } from "vitest";
import type { EnemyModel } from "../assets";
import { EnemyActor } from "./EnemyActor";
import { setRigClips } from "./clipRuntime";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf-8"));
const models: Record<string, EnemyModel> = read("../../public/assets/raids/enemies/models.json");
const clips = read("../../public/assets/raids/enemies/clips.json");

// Compare actual attachment points in packed texture pixels, independently
// of where the rig puts each sprite's anchor.
function rig(key: string) {
  const model = models[key];
  const actor = new EnemyActor(Texture.EMPTY, model, key);
  const sprites = actor.container.children[0].children;
  function point(index: number, x: number, y: number) {
    const p = model.parts[index];
    return sprites[index].toGlobal({ x: x - p.ax * p.rw, y: y - p.ay * p.rh });
  }
  return { actor, sprites, point };
}

describe("enemy attachments", () => {
  afterEach(() => setRigClips("enemy", null));

  it("rotates only the front arm through 130 degrees and brings it back", () => {
    const actor = new EnemyActor(Texture.EMPTY, models.FarmStageActorBoss as EnemyModel, "FarmStageActorBoss");
    const parts = actor.container.children[0].children;
    const far = parts[0].rotation, near = parts[5].rotation;
    expect(far).toBeCloseTo(-Math.PI / 2);
    expect(near).toBeCloseTo(-Math.PI / 2);
    const sleeve = parts[5].position.clone();
    for (const [time, angle] of [[0, 0], [0.25, 130], [1, 0]]) {
      actor.update(0, false, { clip: "throw", atkProg: 0.28 + time * 0.72, damageTiming: 0.9 });
      expect(parts[5].rotation - near).toBeCloseTo(angle * Math.PI / 180);
      expect(parts[0].rotation).toBeCloseTo(far);
      expect(parts[5].x).toBeCloseTo(sleeve.x);
      expect(parts[5].y).toBeCloseTo(sleeve.y);
      expect(actor.container.children[0].x).toBeCloseTo(0);
    }
  });

  it("keeps the base of SquiDude's raised tentacle on his body", () => {
    const { actor, point } = rig("BeachStageActorBoss");
    for (let i = 0; i <= 100; ++i) {
      const atkProg = i / 100;
      for (const attack of [null, { atkProg, damageTiming: 0.7, attackName: "SpecialBossAttack" },
        { atkProg, damageTiming: 0.9, clip: "throw" }]) {
        actor.update(1 / 60, false, attack);
        const tentacle = point(1, 23.8, 70.47);
        const body = point(2, 14.8, 61.47);
        expect(Math.hypot(tentacle.x - body.x, tentacle.y - body.y)).toBeLessThan(0.05);
      }
    }
  });

  it.each(["shipped", "fallback"])("keeps BroBot's independent spins joined at the elbow (%s)", (mode) => {
    if (mode === "shipped") setRigClips("enemy", clips);
    const { actor, sprites, point } = rig("RobotStageActorBroBot");
    let relativeTurn = 0;
    for (let i = 0; i <= 200; ++i) {
      actor.update(0, false, { atkProg: i / 200, damageTiming: 1, attackName: "BroBotAttack" });
      const upper = point(7, 29, 76.5);
      const lower = point(8, 51.3, 10.5);
      expect(Math.hypot(upper.x - lower.x, upper.y - lower.y)).toBeLessThan(0.05);
      relativeTurn = Math.max(relativeTurn, Math.abs(sprites[7].rotation - sprites[8].rotation));
    }
    expect(relativeTurn).toBeGreaterThan(1);
  });

  it("steps both pairs of raccoon legs in opposition", () => {
    const { actor, sprites } = rig("TreeWorldStageRaccoonActor");
    actor.update(0.3, true);
    for (const [far, near] of [[0, 3], [1, 4]]) {
      expect(sprites[near].rotation * sprites[far].rotation).toBeLessThan(0);
    }
  });
});
