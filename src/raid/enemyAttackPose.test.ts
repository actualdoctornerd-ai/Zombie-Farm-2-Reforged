import { Container, Texture } from "pixi.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import stats from "../../public/assets/raids/enemy_stats.json";
import attacks from "../../public/assets/raids/attacks.json";
import models from "../../public/assets/raids/enemies/models.json";
import clips from "../../public/assets/raids/enemies/clips.json";
import { buildUnitsForKeys } from "./CombatEngine";
import { toSim } from "./sim/units";
import { EnemyActor } from "./EnemyActor";
import type { EnemyModel } from "../assets";
import { setRigClips, type ClipSet } from "./clipRuntime";
import { pivotPoint } from "./rigClips.js";
import { makeToken } from "./scene/tokens";
import { animateEnemyRig } from "./scene/unitRigs";
import type { LayoutFrame } from "./scene/layout";
import type { RaidScene } from "./RaidScene";

// Start with an actual combat unit. Passing a name straight to EnemyActor bypasses
// the loss of the attack name when the combat builder averages a unit's attacks.
function draw(key: string, explicit = "", omitCatalogEntry = false) {
  const scene = {
    sim: { duel: null },
    assets: { enemyStats: stats, raidAttacks: attacks, enemyModels: models },
    enemyStrip: new Map([[key, Texture.EMPTY]]), enemyTex: new Map(),
    enemyFrames: new Map(), tokenLayer: new Container(),
  } as unknown as RaidScene;
  const [unit] = buildUnitsForKeys([key], null, scene.assets.enemyStats, scene.assets.raidAttacks);
  const u = toSim(unit, 0);
  u.state = "fight";
  if (explicit) u.attackName = explicit;
  if (omitCatalogEntry) scene.assets.enemyStats = {};
  const original = u.attackName;
  const tok = makeToken(scene, u);
  const update = vi.spyOn(tok.enemyActor!, "update");
  animateEnemyRig(scene, { dtSec: 0 } as LayoutFrame, u, tok, 1, 0, 0, u.timerMs, false);
  expect(u.attackName).toBe(original);
  return update.mock.calls[0][2]!;
}

describe("raid enemy attack presentation", () => {
  beforeEach(() => setRigClips("enemy", clips as unknown as ClipSet));
  afterEach(() => setRigClips("enemy", null));

  it.each([
    ["FarmStageActorLumberjack", "LumberjackSlice"],
    ["TreeWorldStageMantisActor", "SpecialMinion2Attack1"],
    ["ValentinesDayStageActorMinion3", "SpecialMinion3Attack1"],
  ])("selects the named primary clip for %s", (key, name) => {
    expect(draw(key)).toMatchObject({ attackName: name, atkProg: name === "LumberjackSlice" ? 0.25 : 0 });
  });

  it("uses the same name for the procedural pose and its pre-strike rest phase", () => {
    const pose = draw("CircusStageActorMinion2");
    expect(pose.attackName).toBe("MidgetStackAttack");
    expect(pose.atkProg).toBeCloseTo(1 - pose.damageTiming);
  });

  it("honours an explicit move and starts a poke at rest", () => {
    expect(draw("FarmStageActorLumberjack", "LumberjackSpecial").attackName).toBe("LumberjackSpecial");
    expect(draw("FarmStageActorFarmhand")).toMatchObject({
      attackName: "FarmhandPoke", atkProg: 1 - attacks.FarmhandPoke.damageTiming,
    });
  });

  it("keeps the tines level through a horizontal thrust, with the hand on the shaft", () => {
    const key = "FarmStageActorFarmhand";
    const actor = new EnemyActor(Texture.EMPTY, models[key] as EnemyModel, key);
    const [, , , fork, , hand] = (actor.container.children[0] as Container).children;
    const poke = (t: number) => {
      actor.update(0, false, { attackName: "FarmhandPoke", atkProg: (t + 0.67) % 1, damageTiming: 0.33 });
      return fork.toGlobal({ x: 0, y: -70 });
    };
    const rest = poke(0);
    for (let i = 0; i <= 40; i++) {
      const tip = poke(i / 40);
      expect(tip.y).toBeCloseTo(rest.y);
      // Palm centre (7.5, 26) in the unrotated 47 x 37 arm texture.
      const grip = fork.toLocal({ x: 7.5 - 23.5, y: 26 }, hand);
      expect(Math.abs(grip.x)).toBeLessThan(7);
      expect(grip.y).toBeGreaterThan(-18);
      expect(grip.y).toBeLessThan(74);
    }
    expect(poke(0.25).x).toBeCloseTo(rest.x - 30);
    expect(poke(0.33).x).toBeLessThan(rest.x - 18);
    expect(poke(0.5).x).toBeCloseTo(rest.x);
  });

  it("raises the blade above the head, then brings it down at contact", () => {
    const key = "FarmStageActorLumberjack";
    const actor = new EnemyActor(Texture.EMPTY, models[key] as EnemyModel, key);
    const rig = actor.container.children[0] as Container;
    const blade = (atkProg: number) => {
      actor.update(0, false, { attackName: "LumberjackSlice", atkProg, damageTiming: 0.75 });
      // Blade centre in the axe-bearing forearm, relative to its anchor.
      return rig.children[5].toGlobal({ x: 13 - 44 * 0.74, y: 13 - 88 * 0.82 });
    };
    const raised = blade(0.75);
    const down = blade(1);
    const followThrough = blade(0.15);
    expect(raised.y).toBeLessThan(0);
    expect(down.y - raised.y).toBeGreaterThan(55);
    expect(followThrough.y - down.y).toBeGreaterThan(40);
    expect(followThrough.y - raised.y).toBeGreaterThan(100);
    expect(down.x).toBeLessThan(raised.x);
    expect(blade(0).y).toBeCloseTo(down.y);
    const [, , , , head, fist, sleeve] = rig.children;
    expect(fist.zIndex).toBeGreaterThan(head.zIndex);
    expect(fist.zIndex).toBeLessThan(sleeve.zIndex);
  });

  it("keeps the worker's glasses on his head and the bat handle in his fist", () => {
    const key = "CityStageActorCrazedWorker";
    const actor = new EnemyActor(Texture.EMPTY, models[key] as EnemyModel, key);
    const rig = actor.container.children[0] as Container;
    // Capture model order before sorting, then test actual display order.
    const parts = [...rig.children];
    rig.sortChildren();
    for (const accessory of [parts[8], parts[9]]) {
      expect(rig.getChildIndex(accessory)).toBeLessThan(rig.getChildIndex(parts[6]));
    }
    expect(rig.getChildIndex(parts[6])).toBeLessThan(rig.getChildIndex(parts[7]));
    for (let i = 0; i <= 40; i++) {
      actor.update(0.025, false, { attackName: "CrazedWorkerAttack", atkProg: i / 40, damageTiming: 1 });
      const bridge = parts[5].toLocal({ x: 0, y: 0 }, parts[8]);
      expect(bridge.x).toBeCloseTo(1.3);
      expect(bridge.y).toBeCloseTo(26.2);
      const grip = parts[7].toLocal({ x: 44 - 27, y: 40 }, parts[6]);
      expect(grip.x).toBeCloseTo(8 - 26.5);
      expect(grip.y).toBeCloseTo(39);
    }
  });

  it.each(["NinjaStageActorBoss", "TreeWorldStageBossActor", "TreeWorldStageMantisActor"] as const)(
    "uses the rear shoulder label for both clips and procedural motion on %s", key => {
      const model = models[key] as EnemyModel;
      const pivot = model.pivots!.find(p => p.name === "shoulder-back")!;
      expect(pivotPoint(model, "auto", true)).toEqual({ x: pivot.x, y: pivot.y });
      setRigClips("enemy", null);
      const actor = new EnemyActor(Texture.EMPTY, model, key);
      const rig = actor.container.children[0] as Container;
      const i = model.parts.findIndex(p => p.group === "arm" && p.back);
      const rear = rig.children[i];
      const joint = rear.toLocal(pivot, rig);
      actor.update(0.1, false, { atkProg: 0.64, damageTiming: 0.5 });
      const posed = rig.toLocal(joint, rear);
      expect(posed.x).toBeCloseTo(pivot.x);
      expect(posed.y).toBeCloseTo(pivot.y);
    },
  );

  it("keeps the generic fallback when a rig has no catalog entry", () => {
    const pose = draw("FarmStageActorLumberjack", "", true);
    expect(pose.attackName).toBeFalsy();
    expect(pose.atkProg).toBe(0);
  });
});
