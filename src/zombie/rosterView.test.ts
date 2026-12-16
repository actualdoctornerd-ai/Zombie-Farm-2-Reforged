import { describe, it, expect } from "vitest";
import {
  applyRosterView, decodeRosterView, DEFAULT_ROSTER_VIEW, detailPicker, encodeRosterView, isNarrowing,
  rosterModes, settleRosterView, viewFromSort, viewOrdering, type ViewableZombie,
} from "./rosterView";

const z = (key: string, typeName: string, group: string, className: string, stored = false): ViewableZombie =>
  ({ key, typeName, group, className, stored });
const rows: ViewableZombie[] = [
  z("ZombieActorGardenTier1", "Garden Zombie", "Garden", "Green", true),
  z("ZombieActorRegularTier4", "Silver Zombie", "Regular", "Silver"),
  z("ZombieActorGirlTier1", "Girl Zombie", "Female", "Green", true),
  z("ZombieActorRegularTier1", "Zombie", "Regular", "Green"),
  z("ZombieActorRegularCrazy", "Crazy Zombie", "Regular", "Yellow"),
  z("ZombieActorRegularTier1", "Zombie", "Regular", "Green"),
];
const keys = (list: ViewableZombie[]) => list.map((r) => rows.indexOf(r));

describe("roster view", () => {
  it("offers Farm / Mausoleum only where zombies can be in either place", () => {
    expect(rosterModes().map((m) => m.label)).toEqual(["Default", "Stats", "Class", "Species", "Name"]);
    expect(rosterModes({ location: true }).map((m) => m.id)).toContain("location");
  });

  it("default and name keep every zombie in roster order here (name is the caller's order)", () => {
    expect(applyRosterView(rows, DEFAULT_ROSTER_VIEW)).toEqual(rows);
    expect(viewOrdering({ mode: "name", detail: "" })).toBe("name");
    expect(viewOrdering(DEFAULT_ROSTER_VIEW)).toBeNull();
  });

  it("stats is an ordering over the four stats and invasions", () => {
    expect(detailPicker(rows, "stats")!.options.map((o) => o.label))
      .toEqual(["Damage", "Speed", "Life", "Focus", "Invasions"]);
    const view = settleRosterView(rows, { mode: "stats", detail: "" });
    expect(view).toEqual({ mode: "stats", detail: "str" });
    expect(isNarrowing(view)).toBe(false);
    expect(viewOrdering({ mode: "stats", detail: "invasions" })).toBe("invasions");
  });

  it("class: grouped up the ladder, or one class shows only that class", () => {
    expect(detailPicker(rows, "class")!.options.map((o) => [o.label, o.count]))
      .toEqual([["Green", 4], ["Silver", 1], ["Yellow", 1]]);
    expect(keys(applyRosterView(rows, { mode: "class", detail: "" }))).toEqual([0, 2, 3, 5, 1, 4]);
    expect(keys(applyRosterView(rows, { mode: "class", detail: "Silver" }))).toEqual([1]);
    expect(isNarrowing({ mode: "class", detail: "Silver" })).toBe(true);
  });

  it("species: the headline species, with exact types under any that has several", () => {
    const opts = detailPicker(rows, "species")!.options;
    expect(opts.map((o) => [o.section, o.label, o.count])).toEqual([
      ["Normal", "Normal", 4],
      ["Normal", "Crazy Zombie", 1],
      ["Normal", "Silver Zombie", 1],
      ["Normal", "Zombie", 2],
      ["Girl", "Girl", 1],
      ["Garden", "Garden", 1],
    ]);
    expect(keys(applyRosterView(rows, { mode: "species", detail: "" }))).toEqual([1, 3, 4, 5, 2, 0]);
    expect(keys(applyRosterView(rows, { mode: "species", detail: "g:Regular" }))).toEqual([1, 3, 4, 5]);
    expect(keys(applyRosterView(rows, { mode: "species", detail: "k:ZombieActorRegularTier1" }))).toEqual([3, 5]);
  });

  it("farm / Mausoleum: both (farm first), or one side only", () => {
    expect(keys(applyRosterView(rows, { mode: "location", detail: "" }))).toEqual([1, 3, 4, 5, 0, 2]);
    expect(keys(applyRosterView(rows, { mode: "location", detail: "stored" }))).toEqual([0, 2]);
    expect(keys(applyRosterView(rows, { mode: "location", detail: "farm" }))).toEqual([1, 3, 4, 5]);
  });

  it("settling widens a pick the rows lost, and drops Farm / Mausoleum where it is not offered", () => {
    expect(settleRosterView(rows, { mode: "class", detail: "Obsidian" })).toEqual({ mode: "class", detail: "" });
    expect(settleRosterView(rows.filter((r) => !r.stored), { mode: "location", detail: "stored" }, { location: true }))
      .toEqual({ mode: "location", detail: "" });
    expect(settleRosterView(rows, { mode: "location", detail: "farm" })).toEqual(DEFAULT_ROSTER_VIEW);
    expect(settleRosterView(rows, { mode: "species", detail: "k:ZombieActorRegularCrazy" }))
      .toEqual({ mode: "species", detail: "k:ZombieActorRegularCrazy" });
  });

  it("reads the older one-step sort pref", () => {
    expect(viewFromSort("default")).toEqual(DEFAULT_ROSTER_VIEW);
    expect(viewFromSort("name")).toEqual({ mode: "name", detail: "" });
    expect(viewFromSort("focus")).toEqual({ mode: "stats", detail: "focus" });
  });

  it("round-trips through a string and survives junk", () => {
    const v = { mode: "species" as const, detail: "g:Garden" };
    expect(decodeRosterView(encodeRosterView(v))).toEqual(v);
    expect(decodeRosterView(undefined)).toBeNull();
    expect(decodeRosterView("{nope")).toBeNull();
    expect(decodeRosterView('{"mode":"attic"}')).toBeNull();
  });
});
