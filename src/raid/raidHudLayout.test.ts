import { describe, expect, it } from "vitest";
import { clearRaidPerch, computeRaidHudLayout } from "./raidHudLayout";

const noInsets = { top: 0, right: 0, bottom: 0, left: 0 };

describe("raid HUD layout", () => {
  it("keeps the header off a high perch without moving the controls", () => {
    const hud = computeRaidHudLayout(844, 390, { ...noInsets, left: 47, right: 47 }, true);
    const original = { ...hud };
    clearRaidPerch(hud, 640, 32);
    expect(hud.headerWidth).toBeLessThan(640);
    expect(hud.rightFaceX + 24).toBeLessThan(hud.headerWidth);
    expect(hud.rightBarX - hud.leftBarX - hud.barWidth).toBeGreaterThanOrEqual(170);
    expect(hud.leftBarX).toBeGreaterThanOrEqual(55);
    expect(hud.retreatRightMargin).toBe(original.retreatRightMargin);
    expect(hud.abilityLeft).toBe(original.abilityLeft);
  });

  it("retains the full header when a perch already clears it", () => {
    const hud = computeRaidHudLayout(960, 540, noInsets, false);
    const original = { ...hud };
    clearRaidPerch(hud, 690, 90);
    expect(hud).toEqual(original);
  });

  it("keeps raid chrome outside notches and the home indicator", () => {
    const layout = computeRaidHudLayout(
      844,
      390,
      { top: 0, right: 47, bottom: 21, left: 47 },
      true,
    );

    expect(layout.leftBarX).toBeGreaterThanOrEqual(55);
    expect(layout.rightBarX + layout.barWidth).toBeLessThanOrEqual(844 - 55);
    expect(layout.leftFaceX).toBeGreaterThanOrEqual(47 + 25);
    expect(layout.rightFaceX).toBeLessThanOrEqual(844 - 47 - 25);
    expect(layout.retreatBottomMargin).toBe(39);
  });

  it("places the top row below an iPhone portrait safe area and hides portraits", () => {
    const layout = computeRaidHudLayout(
      430,
      932,
      { top: 59, right: 0, bottom: 34, left: 0 },
      true,
    );

    expect(layout.topY).toBeGreaterThanOrEqual(68);
    expect(layout.topHudHeight).toBeGreaterThan(layout.topY);
    expect(layout.hidePortraits).toBe(true);
    expect(layout.retreatBottomMargin).toBe(52);
  });

  it("retains portraits on desktop and mobile landscape", () => {
    expect(computeRaidHudLayout(1200, 800, noInsets, false).hidePortraits).toBe(false);
    expect(computeRaidHudLayout(844, 390, noInsets, true).hidePortraits).toBe(false);
  });
});
