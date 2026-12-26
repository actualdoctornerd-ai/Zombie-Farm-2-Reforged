// Putting a server-owned object back on the farm when the field holds no position for it.
//
// Positions live only in the presentation layout, so the object reconcile meets objects it
// cannot place: ones this document never loaded, ones that came out of the shed while it was
// closed, ones whose tile is taken. Every one of them used to go to the first free tile from
// (0,0), which is how a whole decorated farm ended up packed into the corner (player reports
// 2026-11-18 and 2026-12-26). Now the saved position is asked for first, and an object whose
// old spot is taken goes to the closest free tile to it.

import type { PlaceableDef } from "../assets";
import { savedTurn, type Field } from "../Field";
import { resolveObjectSkin } from "../objectSkins";

export interface OrphanObject {
  instanceId: string;
  def: PlaceableDef;
  readyAt?: number;
  /** The spot it was just refused, when the field did have one for it. */
  near?: { oc: number; or: number; turn?: number; rotation?: number };
}

export interface SavedSpot {
  oc: number;
  or: number;
  turn?: number;
  rotation?: number;
  skin?: string;
}

export interface RehomeResult {
  /** Objects given a tile the saved layout does not know: the caller must persist it. */
  moved: number;
  /** Objects the farm has no room for at all. */
  noRoom: OrphanObject[];
}

export function rehomeObjects(
  field: Pick<Field, "placeObject" | "findFreeOrigin" | "setObjectSkin">,
  orphans: readonly OrphanObject[],
  savedSpot: (instanceId: string) => SavedSpot | undefined,
  opts: {
    /** Commands still on their way to the server. A spot that is taken now may be emptied by
     *  one of them (a layout load, half sent), so a blocked object waits for the next pass. */
    commandsPending: boolean;
    catalog?: Iterable<PlaceableDef>;
  },
): RehomeResult {
  const catalog = [...(opts.catalog ?? [])];
  const wearSkin = (orphan: OrphanObject) => {
    const skin = savedSpot(orphan.instanceId)?.skin;
    if (skin) field.setObjectSkin(orphan.instanceId, resolveObjectSkin(orphan.def, skin, catalog));
  };
  // Every known position first, so that no object looking for a free tile can take one that
  // belongs to another further down the list.
  const homeless: OrphanObject[] = [];
  for (const orphan of orphans) {
    const spot = savedSpot(orphan.instanceId);
    if (spot && field.placeObject(orphan.def, spot.oc, spot.or, orphan.instanceId, orphan.readyAt,
      savedTurn(orphan.def, spot))) wearSkin(orphan);
    else homeless.push(orphan);
  }
  let moved = 0;
  const noRoom: OrphanObject[] = [];
  for (const orphan of homeless) {
    const old = savedSpot(orphan.instanceId) ?? orphan.near;
    if (old && opts.commandsPending) continue;
    const spot = field.findFreeOrigin(orphan.def, false, old);
    if (!spot) { noRoom.push(orphan); continue; }
    if (!field.placeObject(orphan.def, spot.oc, spot.or, orphan.instanceId, orphan.readyAt)) continue;
    wearSkin(orphan);
    moved++;
  }
  return { moved, noRoom };
}
