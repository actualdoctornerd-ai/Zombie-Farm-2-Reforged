// Walking costs on the farm: terrain-priced tiles, open ground, paths and wormhole
// portals, for the path finder. Split out of Field.ts.
import type { Field } from "../Field";
import {
  COST_AVOID, COST_GROUND, COST_PATH, isGate, objectWalkCost, wormholeSide,
} from "../pathCosts";
import type { Cell, PathOptions } from "../pathfind";
import { objectFootprint } from "./model";
import type { FarmObject } from "./model";

export function tileCost(field: Field, col: number, row: number): number {
  if (!field.inBounds(col, row)) return Infinity;
  const k = `${col},${row}`;
  const owners = field.pathObject.get(k);
  let cost: number | undefined;
  let gateAtTile = false;
  if (owners) for (const owner of owners) {
    const def = field.objects.get(owner)?.def;
    if (def) {
      const objectCost = objectWalkCost(def);
      cost = cost === undefined ? objectCost : Math.max(cost, objectCost);
      gateAtTile ||= isGate(def);
    }
  }
  cost ??= COST_GROUND;
  if (!Number.isFinite(cost)) return Infinity;
  // A fence panel overhanging from a neighbour tile is as hard to cross as the
  // fence it belongs to, even though nothing "owns" this tile for placement.
  //
  // A GATE is the deliberate hole in a fence run, and the last fence in the run
  // bridges into the gate's tile (see objectAnchor) — so a gate keeps its own
  // price. Otherwise sealing a pen would seal its door too.
  const ext = field.fenceBlock.get(k);
  if (ext?.size && !gateAtTile) {
    let worst = cost;
    for (const oid of ext) {
      const o = field.objects.get(oid);
      if (o) worst = Math.max(worst, objectWalkCost(o.def));
    }
    return worst;
  }
  return cost;
}

export function isPassable(field: Field, col: number, row: number): boolean {
  return Number.isFinite(tileCost(field, col, row));
}

export function isOpenGround(field: Field, col: number, row: number): boolean {
  return tileCost(field, col, row) < COST_AVOID;
}

export function portalExit(field: Field, col: number, row: number): Cell | null {
  return portalMap(field).get(`${col},${row}`) ?? null;
}

export function hasPortals(field: Field): boolean {
  return portalMap(field).size > 0;
}

export function hasPaths(field: Field): boolean {
  if (field.paths === null) {
    field.paths = false;
    for (const o of field.objects.values()) {
      if (objectWalkCost(o.def) < COST_GROUND) { field.paths = true; break; }
    }
  }
  return field.paths;
}

export function pathOptions(field: Field): PathOptions {
  if (field.walkOpts) return field.walkOpts;
  const opts: PathOptions = {
    inBounds: (c, r) => field.inBounds(c, r),
    cost: (c, r) => tileCost(field, c, r),
    minTileCost: COST_PATH,
    // Hedges and shut gates are walls first and expensive second — see findPath.
    // Callers opt into crossing one; by default a route simply goes round or not
    // at all, which is what makes a fenced pen actually hold anything.
    avoidCost: COST_AVOID,
  };
  // Only once a pair is actually placed: `portal` costs the search its heuristic,
  // which is not a price worth paying on a farm with no wormholes on it.
  if (hasPortals(field)) opts.portal = (c, r) => portalExit(field, c, r);
  return (field.walkOpts = opts);
}

// Wormhole pads: tile -> the tile stepping onto it comes out at. Rebuilt lazily
// after any placement change (see topologyChanged).
//
// Pads pair off A-with-B in placement order, so a farm with two of each has two
// independent links rather than one four-way junction; a lone pad with no partner
// is inert decor. Both tiles of a 1x2 pad lead to the same exit — the partner's
// origin tile — and the partner leads back, which makes the link an ordinary
// bidirectional edge in the search graph.
export function portalMap(field: Field): Map<string, Cell> {
  if (field.portals) return field.portals;
  const map = new Map<string, Cell>();
  const sides: Record<"A" | "B", FarmObject[]> = { A: [], B: [] };
  for (const o of field.objects.values()) {
    const side = wormholeSide(o.def);
    if (side) sides[side].push(o);
  }
  const order = (a: FarmObject, b: FarmObject) => a.oc - b.oc || a.or - b.or;
  sides.A.sort(order);
  sides.B.sort(order);
  const pairs = Math.min(sides.A.length, sides.B.length);
  for (let i = 0; i < pairs; i++) {
    linkPad(field, map, sides.A[i], sides.B[i]);
    linkPad(field, map, sides.B[i], sides.A[i]);
  }
  return (field.portals = map);
}

export function linkPad(field: Field, map: Map<string, Cell>, from: FarmObject, to: FarmObject) {
  const exit = { col: to.oc, row: to.or };
  const fp = objectFootprint(from.def, from.flipped);
  field.forEachFootprint(from.oc, from.or, fp.w, fp.h, (t) => map.set(t, exit));
}

// Placement changed, so what is derived from it may have. Called from the one
// place every add / move / rotate / remove funnels through.
export function topologyChanged(field: Field) {
  field.topology++;
  field.portals = null;
  field.paths = null;
  // Whether the shared options carry a `portal` is derived from the pads, so the
  // options go too.
  field.walkOpts = null;
}
