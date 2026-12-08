// The army's formation: front line, hold positions, body rows and slot placement.
// Split out of BattleSim.ts.
import type { BattleSim } from "../BattleSim";
import {
  BAND_GAP, BAND_SIZE, BODY_ROW_ORDER, CENTER_Y, ENEMY_HOLD_X, EPIC_BOSS_HOLD_X, GARDEN_STATION_X,
  ROW_ANCHOR_EPS, ROW_SPREAD, SIM_PER_SOURCE_X, SIM_PER_SOURCE_Y, SLOT_X_STEP, SLOT_Y_STEP,
  SRC_BODY_STANDOFF,
} from "./constants";
import type { SimUnit } from "./units";

/** The army's line follows the FRONT-MOST defender.
 *
 *  `frontX` is normally a constant — every raid's wave holds at the same doorway, so
 *  `ENEMY_HOLD_X - engageDistance` is where the zombies stop. A formation defense
 *  breaks that assumption: its tank stands well forward of the barn, and an army
 *  anchored on the doorway would walk straight PAST it to a line behind its back.
 *
 *  So when stations are authored the line is re-derived from the front-most station
 *  still held by a live defender. It reads STATIONS rather than live positions on
 *  purpose: a reinforcement still walking in would otherwise drag the line around
 *  behind it. When the tank falls, the next station forward becomes the line and the
 *  army pushes up — which is the behaviour you want anyway. */
export function refreshFrontLine(sim: BattleSim): void {
  if (!sim.authoredStations) return;
  const holdX = sim.bossFallsFromSky ? EPIC_BOSS_HOLD_X : ENEMY_HOLD_X;
  let front = holdX;
  for (const e of sim.enemies) {
    // The perched brute is up in the air and unreachable until it climbs down, so
    // it must never pull the army's line forward onto a position it cannot fight.
    if (!e.alive || e.isSummon || e.isTurned || e.isBoss) continue;
    // Same reasoning as the perched brute: a mini still in the barn is unreachable.
    if (e.deployWithBoss && e.state === "queued") continue;
    // A hazard parked mid-lane is not a line to be met — walking the army up to it would
    // undo the distance it was dropped at. See SimUnit.anchorsLine.
    if (!e.anchorsLine) continue;
    front = Math.min(front, e.stationX ?? holdX);
  }
  sim.frontX = front - sim.engageDistance;
}

/** Where this enemy stands once it has walked in: its authored station if it has
 *  one (PvP formation defense), otherwise the shared doorway every raid uses. */
export function holdXOf(sim: BattleSim, e: SimUnit): number {
  if (e.stationX !== null) return e.stationX;
  return sim.bossFallsFromSky ? EPIC_BOSS_HOLD_X : ENEMY_HOLD_X;
}

/** Which row bucket a zombie falls in — `calculateDestinationPoint` dispatches on the
 *  concrete ZombieActor subclass, and a Cupid Garden buckets with Small, not Garden.
 *
 *  The source's `Small` bucket is folded into `Regular` here on purpose; see
 *  MINI_STANDS_WITH_REGULAR above. That takes the Cupid Gardens with it, since they
 *  bucket with Small rather than with Garden. */
export function bodyOf(_sim: BattleSim, p: SimUnit): string {
  if (/Cupid/i.test(p.sourceKey)) return "Regular";
  if (p.isHeadless) return "Headless";
  if (p.isGarden) return "Garden";
  const g = p.group ?? "";
  if (BODY_ROW_ORDER.includes(g)) return g;
  return "Regular"; // includes every Small: a Mini queues with the ordinary bodies
}

/** Build the authoritative line order. Ordinary zombies are FIFO by release
 *  (`formOrder`). Knockback and resurrection assign a fresh order at the tail. An active
 *  Headless priority overrides FIFO and puts that zombie at the very front; among
 *  Headless zombies, the newest arrival is first because it pushes into position zero.
 *
 *  A zombie still WALKING IN (`!inLine`) ranks behind everyone already standing,
 *  whatever its priority or order: it has no place in the line until it gets there,
 *  and takes its release-order place — pushing in ahead of later releases, a Headless
 *  ahead of everyone — only on arrival. Before v52 it was ranked at once: a Headless
 *  crossing the field (from the charge slot, or revived at the rear) held slot zero for
 *  the whole walk, so the standing row re-slotted a body standoff BACK to leave its
 *  spot open, out of the wave's melee reach, for as long as the walk took (seven
 *  seconds for a dex-1 Headless). Reported as zombies "reserving spots for themselves
 *  while walking in" with the enemy standing in front of an empty slot. Now the row
 *  keeps the line and the newcomer pushes its way in when it gets there — the same
 *  final formation, without the hole. Release order (not arrival order) stays the
 *  rank so a fast body released later never overtakes one sent ahead of it — the Mini
 *  rule (MINI_STANDS_WITH_REGULAR) depends on that. */
export function armyOrder(sim: BattleSim): SimUnit[] {
  // `!p.taken`: a zombie carried out of the fight (a crab's passenger, a zombie
  // Zedzox has converted) keeps whatever state it was in, and it used to keep its
  // SLOT too. The ghost anchored its row from the front — a Headless leads its row,
  // and the front fighter is exactly the zombie `turnZombie` takes — so the
  // survivors re-slotted BEHIND a unit that was no longer on the field, one
  // body-standoff short of the wave's reach, and the enemies held with nothing in
  // range for the rest of the fight ("the enemies stop attacking when my headless
  // becomes the pixel zombie").
  const committed = sim.players
    .filter((p) => p.alive && !p.taken && (p.state === "advance" || p.state === "fight"))
    .sort((a, b) => {
      if (a.inLine !== b.inLine) return a.inLine ? -1 : 1;
      if (a.frontPriority !== b.frontPriority) return a.frontPriority ? -1 : 1;
      return a.frontPriority
        ? b.formOrder - a.formOrder
        : a.formOrder - b.formOrder;
    });
  return committed;
}

/** Place the army. Band and slot both come directly from the authoritative line order;
 *  body geometry may add spacing, but it may never let a later arrival overtake an
 *  earlier one. */
export function assignFormation(sim: BattleSim) {
  const order = armyOrder(sim);
  // KNOWN STALL, NOT FIXED HERE. A Garden zombie holds GARDEN_STATION_X out of the
  // combat zone, which is right while it has somebody to support — and a dead end when
  // the healers are the only survivors: measured on raid 15, four Gardens stood at x 250
  // from second 120 to the four-minute cap while twelve enemies stood at the doorway,
  // neither side able to touch the other. Not a loss, a `truncated_transcript`.
  //
  // The obvious fix — let a Garden take an ordinary slot once every survivor is a Garden
  // — was tried and reverted: it walks the last medic into a blocker, and `stepResurrect`
  // refuses a healer with a wall in its way, so the army loses the revives that were its
  // way back. alienStage.test.ts catches exactly that. The real answer is probably in
  // `wallInWay`'s treatment of a stationed healer rather than in the formation, and it
  // belongs to the balance pass with a measurement behind it.

  // Lineup index = index in the army array. It drives the damage and cadence falloff
  // bands (combatStats), and now the formation reads from the SAME index, so the visible
  // rank and the band a zombie is punished for finally agree.
  //
  // v68: the stationed supports (`isGarden`) are NOT part of that count. They hold
  // GARDEN_STATION_X out of the combat zone and never stand in a row, but they used to
  // take array indices all the same — so five Gardens sent first filled band 0 and
  // pushed every fighter behind them into band 1: the damage/cadence falloff, and (v40)
  // the enemy's reach of last resort, which only touches the front band. "The Gardens
  // occupy the first five front-row positions" (issue 10). The line now counts only its
  // own fighters, and the supports are numbered among themselves.
  const line = order.filter((p) => !p.isGarden);
  const supports = order.filter((p) => p.isGarden);
  placeRows(sim, line);
  placeRows(sim, supports);
}

/** Number one group front to back (`lineupIndex`, the damage band) and stand it in
 *  rows of BAND_SIZE. See assignFormation, which calls this once for the fighting line
 *  and once for the stationed supports. */
export function placeRows(sim: BattleSim, order: SimUnit[]) {
  order.forEach((p, i) => {
    p.lineupIndex = i;
  });

  for (let start = 0; start < order.length; start += BAND_SIZE) {
    const band = start / BAND_SIZE;
    const members = order.slice(start, start + BAND_SIZE);
    const row = members;
    const n = row.length;
    // Source x is absolute off `zombieAttackPosition`; ours hangs off `frontX`, which is
    // derived from the raid's own hold position. Normalising on the row's front-most
    // member keeps band 0's leading slot exactly ON the old line, so the recovered
    // standoff/fan only ever adds depth BEHIND it and never pushes the whole army out of
    // contact.
    const rel = (p: SimUnit, slot: number) =>
      -(SRC_BODY_STANDOFF[bodyOf(sim, p)] ?? 0) * SIM_PER_SOURCE_X + (n - 1 - slot) * SLOT_X_STEP;
    const bandX = sim.frontX - band * BAND_GAP;
    const rels: number[] = [];
    for (let slot = 0; slot < row.length; slot++) {
      const authored = rel(row[slot], slot);
      // Body-specific standoff values are spacing hints, not another ordering system.
      // Clamp each later slot behind its predecessor so FIFO stays true on screen and
      // in `playerInRange`, which selects the physically front-most zombie.
      rels.push(slot === 0 ? authored : Math.min(authored, rels[slot - 1] - SLOT_X_STEP));
    }
    // Anchor the row on the front-most member that has actually REACHED the line —
    // not on one still walking in from the charge slot. See ROW_ANCHOR_EPS.
    const standing = rels.filter((_, i) => row[i].x >= bandX - ROW_ANCHOR_EPS);
    const relMax = Math.max(...(standing.length ? standing : rels));
    row.forEach((p, slot) => {
      // A healer keeps its station EXACTLY — no band gap, no row fan. Those terms are
      // relative to a front line it is not part of, and they dragged it ~36 units off
      // the mark. Gardens share the one x and are separated by `slotY` below.
      //
      // The `min` only bites for a zombie still crossing that outranks everyone
      // standing: with the row anchored behind it, its own offset comes out NEGATIVE
      // (a slot in front of the line). It walks to the line instead, and takes the
      // anchor with it when it gets there.
      p.slotX = p.isGarden
        ? GARDEN_STATION_X
        : Math.min(bandX, bandX - (relMax - rels[slot]) * sim.rowXFit);
      // Source: y = 4*slot - 2*n + 10, whose midpoint is y=8 for ANY n. Two adjustments:
      // we hang the row off the lane centre instead of the stage's y origin (so the +10
      // becomes +2 — the formula minus its own fixed centre — and the block stays centred
      // as the row fills), and the sign FLIPS because cocos2d y grows upward while this
      // sim's grows downward. Slot 0 therefore takes the largest y, i.e. nearest the
      // camera and drawn in front, which is what the source's explicit zOrder does too.
      // ROW_SPREAD widens the whole step for legibility; see its note.
      p.slotY = CENTER_Y
        - (SLOT_Y_STEP * slot - (SLOT_Y_STEP / 2) * n + 2 * SIM_PER_SOURCE_Y) * ROW_SPREAD;
    });
  }
}
