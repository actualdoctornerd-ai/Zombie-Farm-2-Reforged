// The server must bury exactly the zombies the player saw die, and no others.
//
// Raids 5, 7 and 8 carry the three rescue hazards (Mega-Robot, Beach crab, Circus trapeze).
// Each is flown with a player who sometimes taps and sometimes does not, by finger and by
// mouse, and the transcript is replayed on a fresh fight built from the JSON the server
// pins. Every zombie has to end the same way on both sides, whatever the hazards did.
import { describe, expect, it } from "vitest";
import zombiesJson from "../../public/assets/zombies.json";
import { buildFight } from "./buildFight";
import { buildPlayerUnits } from "./CombatEngine";
import { makeOwned } from "../zombie/types";
import { harnessFight } from "./harness/raidFight";
import { RAID_TICK_MS, maxTicksFor, replayRaid, type RaidReplayInput } from "./replay";

const DEFS = ["ZombieActorRegularTier1", "ZombieActorLargeTier1", "ZombieActorGardenTier1",
  "ZombieActorHeadlessTier1", "ZombieActorSmallTier1"]
  .map((key) => (zombiesJson as { key: string }[]).find((z) => z.key === key)!);

const army = (level: number, size: number) => buildPlayerUnits(
  Array.from({ length: size }, (_, i) =>
    makeOwned(`z${i}`, DEFS[i % DEFS.length] as unknown as Parameters<typeof makeOwned>[1], 0, 0, 5, 0)),
  { abilitySlotUnlocked: () => true, playerLevel: level });

/** Deterministic coin, so a failure names a seed that reproduces it. */
const roll = (seed: number, tick: number) => {
  const x = Math.sin(seed * 127.1 + tick * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

function fly(raidId: number, seed: number, size: number) {
  const spec = harnessFight({
    raidId, playerUnits: army(25 + (seed % 3) * 8, size), hazards: true, waveSeed: `hz:${seed}`,
    concentration: seed % 2 === 0,
  }).spec;
  const pinned = JSON.parse(JSON.stringify(spec)) as typeof spec; // what D1 stores
  const sim = buildFight(spec);
  const mouse = seed % 2 === 1;
  const eagerness = [0, 0.15, 0.6][seed % 3];
  const inputs: RaidReplayInput[] = [];
  let everHeld = 0;
  let tick = 0;
  const note = (input: object) => inputs.push({ ...input, seq: inputs.length + 1, tick } as RaidReplayInput);
  for (; tick < maxTicksFor(sim) && !sim.finished; tick++) {
    if (sim.players.some((p) => p.state === "grabbed")) everHeld++;
    const bubble = sim.chargingBubble();
    if (bubble && sim.popBubble(bubble.id)) note({ type: "bubble", unitId: bubble.id });
    if (roll(seed, tick) < eagerness) {
      const grabber = sim.grabbers[0];
      const crab = sim.activeCrabs()[0];
      if (grabber && sim.tapGrabber(grabber.id, mouse)) note({ type: "grabberTap", unitId: grabber.id, mouse });
      if (crab && sim.tapCrab(crab.id, mouse)) note({ type: "crabTap", unitId: crab.id, mouse });
      if (sim.tapMegaBotEyes(mouse)) note({ type: "megaBotTap", mouse });
    }
    if (inputs.length > 700) break;
    sim.step(RAID_TICK_MS);
  }
  return { sim, tick, inputs, pinned, everHeld };
}

describe("the server fights the same rescue hazards as the player", () => {
  for (const [raidId, name] of [[5, "Robots"], [7, "Beach"], [8, "Circus"]] as const) {
    it(`${name}: the same zombies come home, over many fights`, () => {
      let held = 0, tapped = 0, lost = 0;
      for (let seed = 0; seed < 12; seed++) {
        const flown = fly(raidId, seed, 8 + (seed % 3) * 6);
        const replayed = replayRaid(buildFight(flown.pinned), flown.tick, flown.inputs);
        expect(replayed.ok, `seed ${seed}: ${replayed.ok ? "" : replayed.error}`).toBe(true);
        if (!replayed.ok) return;
        const mine = flown.sim.outcome();
        expect(replayed.outcome.losses, `seed ${seed}`).toEqual(mine.losses);
        expect(replayed.outcome.survivors, `seed ${seed}`).toEqual(mine.survivors);
        expect(replayed.outcome.win, `seed ${seed}`).toBe(mine.win);
        expect(replayed.divergence, `seed ${seed}`)
          .toEqual({ overrunTicks: 0, inputsAfterFinish: 0, refusedInputs: 0 });
        held += flown.everHeld;
        tapped += flown.inputs.filter((i) => /^(grabber|crab|megaBot)Tap$/.test(i.type)).length;
        lost += mine.losses.length;
      }
      // The hazards really were in these fights, and somebody really was tapping them.
      expect(tapped).toBeGreaterThan(0);
      if (raidId !== 5) expect(held).toBeGreaterThan(0);
      expect(lost).toBeGreaterThan(0);
    }, 60_000);
  }

  it("a fight replayed WITHOUT its hazards buries the wrong zombies (the bug this fixed)", () => {
    let wronglyBuried = 0;
    for (let seed = 0; seed < 12; seed++) {
      for (const raidId of [7, 8]) {
        const flown = fly(raidId, seed, 8 + (seed % 3) * 6);
        const old = replayRaid(
          buildFight({ ...flown.pinned, grabber: null, crab: null, megaBot: null }), flown.tick,
          flown.inputs.filter((i) => i.type === "bubble").map((i, n) => ({ ...i, seq: n + 1 })));
        if (!old.ok) continue;
        const died = flown.sim.outcome().losses;
        wronglyBuried += old.outcome.losses.filter((id) => !died.includes(id)).length;
      }
    }
    expect(wronglyBuried).toBeGreaterThan(0);
  }, 60_000);
});
