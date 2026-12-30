import { describe, expect, it } from "vitest";
import { EDGE_ZONE, EDGE_ZONE_OVER_UI, edgeScrollVector } from "./edgeScroll";

const at = (x: number, y: number, zone = EDGE_ZONE) => edgeScrollVector(x, y, 1000, 600, zone);

describe("edge scrolling", () => {
  it("stays still away from the edges", () => {
    expect(at(500, 300)).toEqual({ x: 0, y: 0 });
    expect(at(EDGE_ZONE, 300)).toEqual({ x: 0, y: 0 });
  });

  it("is at full speed on the outermost pixel of every side", () => {
    expect(at(0, 300)).toEqual({ x: -1, y: 0 });
    expect(at(999, 300)).toEqual({ x: 1, y: 0 });
    expect(at(500, 0)).toEqual({ x: 0, y: -1 });
    expect(at(500, 599)).toEqual({ x: 0, y: 1 });
  });

  it("pans diagonally in a corner, and slower further in", () => {
    expect(at(0, 599)).toEqual({ x: -1, y: 1 });
    expect(at(EDGE_ZONE / 2, 300).x).toBeCloseTo(-0.5);
  });

  it("leaves a mouse over the toolbar alone until it touches the very edge", () => {
    expect(at(500, 580, EDGE_ZONE_OVER_UI)).toEqual({ x: 0, y: 0 });
    expect(at(500, 599, EDGE_ZONE_OVER_UI)).toEqual({ x: 0, y: 1 });
  });
});
