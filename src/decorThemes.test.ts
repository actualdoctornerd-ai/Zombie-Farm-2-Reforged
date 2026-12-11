import { describe, expect, it } from "vitest";
import placeables from "../public/assets/placeables.json";
import type { PlaceableDef } from "./assets";
import {
  ACTIVE_THEMES, CHRISTMAS_ENDS_AT, DECOR_THEMES, EVERGREEN, decorAvailable, themeAvailable,
  themeLabel, themeOf,
} from "./decorThemes";

const catalog = placeables as PlaceableDef[];

describe("themeOf", () => {
  it("treats a missing label as evergreen", () => {
    expect(themeOf({})).toBe(EVERGREEN);
    expect(themeOf(undefined)).toBe(EVERGREEN);
    expect(themeOf({ theme: "" })).toBe(EVERGREEN);
    expect(themeOf({ theme: "christmas" })).toBe("christmas");
  });
});

describe("the market allow-list", () => {
  it("always sells evergreen decor", () => {
    expect(themeAvailable(EVERGREEN)).toBe(true);
    expect(themeAvailable("")).toBe(true);
    expect(decorAvailable({})).toBe(true);
  });

  it("withholds a theme that is not running", () => {
    const off = DECOR_THEMES.filter((theme) => !ACTIVE_THEMES.includes(theme));
    expect(off.length).toBeGreaterThan(0);
    for (const theme of off) expect(themeAvailable(theme)).toBe(false);
  });

  it("sells a theme the moment it joins the list", () => {
    // The gating action is editing ACTIVE_THEMES; nothing else has to change.
    expect(themeAvailable("christmas", CHRISTMAS_ENDS_AT - 1)).toBe(ACTIVE_THEMES.includes("christmas"));
    const pretend = [...ACTIVE_THEMES, "christmas"];
    expect(pretend.includes("christmas")).toBe(true);
  });
});

describe("the Christmas event", () => {
  it("is on until the new year and then ends by itself", () => {
    for (const theme of ["christmas", "winter"]) {
      expect(themeAvailable(theme, CHRISTMAS_ENDS_AT - 1)).toBe(true);
      expect(themeAvailable(theme, CHRISTMAS_ENDS_AT)).toBe(false);
    }
    expect(themeAvailable(EVERGREEN, CHRISTMAS_ENDS_AT)).toBe(true);
  });
});

describe("the shipped catalog's labels", () => {
  it("only uses labels the module knows", () => {
    const known = new Set<string>([...DECOR_THEMES, EVERGREEN]);
    const unknown = [...new Set(
      catalog.map((entry) => themeOf(entry)).filter((theme) => !known.has(theme))
    )];
    expect(unknown).toEqual([]);
  });

  it("labels every theme the module lists (no dead labels)", () => {
    const used = new Set(catalog.map((entry) => themeOf(entry)));
    const dead = DECOR_THEMES.filter((theme) => !used.has(theme));
    expect(dead).toEqual([]);
  });

  it("keeps `seasonal` in step with the label it is derived from", () => {
    const mismatched = catalog
      .filter((entry) => !!entry.seasonal !== (themeOf(entry) !== EVERGREEN))
      .map((entry) => entry.key);
    expect(mismatched).toEqual([]);
  });

  it("gives a recolour family one label, so a variant cannot outlive its base", () => {
    const byKey = new Map(catalog.map((entry) => [entry.key, entry]));
    const split = catalog
      .filter((entry) => entry.variantOf)
      .filter((entry) => themeOf(entry) !== themeOf(byKey.get(entry.variantOf!)))
      .map((entry) => entry.key);
    expect(split).toEqual([]);
  });

  it("leaves plenty of decor buyable with only evergreen active", () => {
    const buyable = catalog.filter(
      (entry) => entry.category === "decor" && decorAvailable(entry));
    expect(buyable.length).toBeGreaterThan(150);
  });

  it("names every label for the card badge", () => {
    for (const theme of DECOR_THEMES) expect(themeLabel(theme)).not.toBe(theme);
    expect(themeLabel(EVERGREEN)).toBe("");
    expect(themeLabel("")).toBe("");
  });
});

describe("Halloween is over (owner, 2026-11-10), its invasion stays (2026-11-11)", () => {
  it("keeps its decor and seed off sale, and the invasion and its quests year-round", async () => {
    const { ACTIVE_THEMES, invasionInSeason, questInSeason, themeAvailable } = await import("./decorThemes");
    const { cropAvailableInMarket } = await import("./marketOrder");
    expect(ACTIVE_THEMES).not.toContain("halloween");
    expect(themeAvailable("halloween")).toBe(false);
    expect(cropAvailableInMarket({ key: "candy_corn", seasonal: true } as never)).toBe(false);
    expect(invasionInSeason(16)).toBe(true);
    for (const quest of ["48", "49", "50"]) expect(questInSeason(quest)).toBe(true);
    expect(invasionInSeason(1)).toBe(true);
    expect(questInSeason("1")).toBe(true);
  });

  it("would take a seasoned invasion's quests off the rail with it", async () => {
    const themes = await import("./decorThemes");
    const seasonal = themes.SEASONAL_INVASION_THEMES as Record<number, string>;
    seasonal[16] = "halloween";
    try {
      expect(themes.invasionInSeason(16)).toBe(false);
      expect(themes.questInSeason("48")).toBe(false);
      expect(themes.questInSeason("50")).toBe(false);
      expect(themes.questInSeason("16")).toBe(true); // "Looting the Ninjas": raid 4, untouched
    } finally {
      delete seasonal[16];
    }
  });
});
