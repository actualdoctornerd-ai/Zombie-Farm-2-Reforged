import { describe, expect, it } from "vitest";
import { clampAmount, groupGrowable, growAllAmounts, plotsForAmounts, usesOf, type GrowablePlot } from "./growAll";

const plot = (key: string, oc: number, remainingMs: number, isZombie = false): GrowablePlot =>
  ({ key, name: key, oc, or: 0, isZombie, remainingMs });
const FARM = [
  plot("zombie", 0, 9000, true), plot("carrot", 4, 100), plot("corn", 8, 500),
  plot("carrot", 12, 300), plot("carrot", 16, 200),
];

describe("Grow Many", () => {
  const groups = groupGrowable(FARM);

  it("lists each growing type once, vegetables before zombies, longest wait first", () => {
    expect(groups.map((g) => [g.key, g.plots.length])).toEqual([["corn", 1], ["carrot", 3], ["zombie", 1]]);
    expect(groups[1].plots.map((p) => p.oc)).toEqual([12, 16, 4]);
  });

  it("starts with the whole farm selected when there is enough, and stops where it runs out", () => {
    expect(usesOf(growAllAmounts(groups, 99))).toBe(5);
    expect([...growAllAmounts(groups, 3)]).toEqual([["corn", 1], ["carrot", 2], ["zombie", 0]]);
    expect(usesOf(growAllAmounts(groups, 0))).toBe(0);
  });

  it("never lets the total pass what is owned, nor a type pass what is planted", () => {
    const amounts = new Map([["corn", 1], ["carrot", 1], ["zombie", 0]]);
    expect(clampAmount(groups, amounts, "carrot", 9, 99)).toBe(3);
    expect(clampAmount(groups, amounts, "carrot", 9, 3)).toBe(2);
    expect(clampAmount(groups, amounts, "zombie", -1, 3)).toBe(0);
    expect(clampAmount(groups, amounts, "zombie", Number.NaN, 3)).toBe(0);
    expect(clampAmount(groups, amounts, "gone", 1, 3)).toBe(0);
  });

  it("spends a short order on the plots with the longest wait", () => {
    expect(plotsForAmounts(groups, new Map([["carrot", 2]]), 99)).toEqual([{ oc: 12, or: 0 }, { oc: 16, or: 0 }]);
    expect(plotsForAmounts(groups, new Map([["corn", 1], ["carrot", 3]]), 2)).toHaveLength(2);
  });
});
