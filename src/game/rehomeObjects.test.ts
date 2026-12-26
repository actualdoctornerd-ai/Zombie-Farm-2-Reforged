import { describe, expect, it, vi } from "vitest";
import type { PlaceableDef } from "../assets";
import { Field } from "../Field";
import { rehomeObjects, type SavedSpot } from "./rehomeObjects";

// Player reports 2026-11-18 and 2026-12-26: "my farm stuffed everything into a corner".
const def = { key: "daisy", name: "Daisy", tileW: 1, tileH: 1 } as PlaceableDef;
const orphan = (instanceId: string) => ({ instanceId, def });

/** A 20x20 farm of 1x1 tiles that records where things land. */
function farm(taken: [number, number][] = []) {
  const tiles = new Map(taken.map(([c, r]) => [`${c},${r}`, "blocker"]));
  const at = new Map<string, string>();
  const field: Field = Object.create(Field.prototype);
  Object.assign(field, { w: 20, h: 20, tilePlot: new Map(), reserved: new Set(), tileObject: tiles });
  field.setObjectSkin = vi.fn() as never;
  field.placeObject = ((d: PlaceableDef, oc: number, or: number, id: string) => {
    if (!field.canPlaceObject(oc, or, d)) return null;
    tiles.set(`${oc},${or}`, id);
    at.set(id, `${oc},${or}`);
    return id;
  }) as never;
  return { field, at };
}
const spots = (entries: Record<string, SavedSpot>) => (id: string) => entries[id];
const settled = { commandsPending: false };

describe("rehomeObjects", () => {
  it("puts every object back on its saved spot, not in the corner", () => {
    const { field, at } = farm();
    const result = rehomeObjects(field, [orphan("a"), orphan("b")],
      spots({ a: { oc: 12, or: 7 }, b: { oc: 15, or: 3 } }), settled);
    expect(Object.fromEntries(at)).toEqual({ a: "12,7", b: "15,3" });
    expect(result).toEqual({ moved: 0, noRoom: [] }); // nothing new to save
  });

  it("does not let a lost object take a spot that belongs to a later one", () => {
    const { field, at } = farm();
    rehomeObjects(field, [orphan("lost"), orphan("b")], spots({ b: { oc: 0, or: 0 } }), settled);
    expect(at.get("b")).toBe("0,0");
    expect(at.get("lost")).toBe("1,0");
  });

  it("puts an object whose spot is taken beside it", () => {
    const { field, at } = farm([[10, 10]]);
    const result = rehomeObjects(field, [orphan("a")], spots({ a: { oc: 10, or: 10 } }), settled);
    const [c, r] = at.get("a")!.split(",").map(Number);
    expect(Math.abs(c - 10) + Math.abs(r - 10)).toBe(1);
    expect(result.moved).toBe(1);
  });

  it("waits, rather than moving it, while commands that may clear the spot are unsent", () => {
    const { field, at } = farm([[10, 10]]);
    const saved = spots({ a: { oc: 10, or: 10 } });
    expect(rehomeObjects(field, [orphan("a")], saved, { commandsPending: true })).toEqual({ moved: 0, noRoom: [] });
    expect(at.size).toBe(0);
  });

  it("reports what the farm has no room for", () => {
    const { field } = farm(Array.from({ length: 400 }, (_, i) => [i % 20, Math.floor(i / 20)]));
    expect(rehomeObjects(field, [orphan("a")], spots({}), settled).noRoom).toHaveLength(1);
  });
});
