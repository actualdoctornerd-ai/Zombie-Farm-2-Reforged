// Which decor is on sale right now.
//
// Every placeable carries at most one `theme` label (authored in
// tools/prep_placeables.py — the source data has none). A row with no label is
// `evergreen` and always sold. A labelled row is sold only while its label is on
// ACTIVE_THEMES.
//
// The allow-list is deliberately a plain array rather than a date computation.
// Whatever eventually drives it — fixed calendar windows, a server-pushed list, an
// enableDate-style field — it drives THIS array, and every call site is already
// correct. Editing it is the whole gating action.
//
// Client and server both import this, so the market and the buy command agree.
// See docs/DECOR_RESTORATION_PLAN.md (D2).

export const EVERGREEN = "evergreen";

/** Every theme label in the catalog, for validation and for the market's badge. */
export const DECOR_THEMES = [
  "christmas", "winter", "newYear", "lunarNewYear", "valentines", "easter",
  "stPatricks", "halloween", "harvest", "independence", "anniversary", "summer",
  "pirate",
] as const;

/** Human-readable label for the market card badge. */
const THEME_LABELS: Record<string, string> = {
  christmas: "Christmas",
  winter: "Winter",
  newYear: "New Year",
  lunarNewYear: "Lunar New Year",
  valentines: "Valentine's",
  easter: "Easter",
  stPatricks: "St. Patrick's",
  halloween: "Halloween",
  harvest: "Harvest",
  independence: "Independence Day",
  anniversary: "Anniversary",
  summer: "Summer",
  pirate: "Pirate",
};

/**
 * Themes currently on sale. EDITING THIS ARRAY IS THE GATING ACTION — add
 * "christmas" and every Christmas decor returns to the market, on both the client
 * and the server, with no other change.
 *
 * Gating applies to BUYING only. An owned seasonal decor still places, stores and
 * re-places whatever the season, so nobody loses a farm they built.
 */
// Halloween ended 2026-11-10 (owner): its decor, Candy Corn and its invasion all went off sale
// with this one line. Put "halloween" back to bring the whole event back.
// Christmas is on (owner, 2026-12-11) until the event ends on January 1st: its decor, the
// winter decor and Holly Berry are on sale, and gifts pay double (server logic.ts).
export const ACTIVE_THEMES: readonly string[] = [EVERGREEN, "christmas", "winter"];

/** When the Christmas event ends on its own: midnight Pacific as 2027 begins, so it is
 *  already January 1st for everyone in the Americas and Europe. */
export const CHRISTMAS_ENDS_AT = Date.UTC(2027, 0, 1, 8);

/** Themes that go off sale by themselves, with no deploy. A theme with no entry runs until
 *  it is taken off ACTIVE_THEMES. */
export const THEME_ENDS_AT: Readonly<Record<string, number>> = {
  christmas: CHRISTMAS_ENDS_AT,
  winter: CHRISTMAS_ENDS_AT,
};

/** Invasions that belong to a holiday, by raid id: playable only while their theme is on
 *  ACTIVE_THEMES, on both the client and the server, and left off the invasion list
 *  otherwise. Empty since 2026-11-11 (owner): the Halloween invasion (raid 16, Count von
 *  Uberbiss) stays year-round, with its rewards cut (halloweenNights.HALLOWEEN_REWARD_SCALE),
 *  while its decor and Candy Corn stay off sale. Put `16: "halloween"` back to season it. */
export const SEASONAL_INVASION_THEMES: Readonly<Record<number, string>> = {};

/** Is this invasion in season? Every invasion not tied to a holiday always is. */
export function invasionInSeason(raidId: number): boolean {
  const theme = SEASONAL_INVASION_THEMES[raidId];
  return !theme || themeAvailable(theme);
}

/** Quests that can only be done on a holiday invasion, by quest id: off the quest rail (and
 *  frozen, progress kept) while that invasion is out of season, on the client and the server.
 *  48 Down for the Count, 49 Six Feet Under (its coffins), 50 Uber Loser: all raid 16. */
export const SEASONAL_QUEST_INVASIONS: Readonly<Record<string, number>> = { 48: 16, 49: 16, 50: 16 };

/** The Christmas event's quests (quests_reforged.json): Festive Foul Owl's two prizes, Tis the
 *  Season, Holiday Fear, Holiday Cheer and the five rungs of Holly Jolly Christmas. */
export const CHRISTMAS_QUEST_IDS: ReadonlySet<string> = new Set([
  "20100", "20101", "20110", "20111", "20112", "20113", "20114", "20115", "20116", "20117",
  // Local farms only: the Holly milestones (christmasEvent.ts LOCAL_HOLLY_MILESTONES).
  "20130", "20131", "20132",
]);

/** Is this quest in season? Every quest not tied to a holiday invasion always is. */
export function questInSeason(questId: string): boolean {
  if (CHRISTMAS_QUEST_IDS.has(questId)) return themeAvailable("christmas");
  const raidId = SEASONAL_QUEST_INVASIONS[questId];
  return raidId === undefined || invasionInSeason(raidId);
}

/** This row's label, defaulting to evergreen when the field is absent. */
export function themeOf(def: { theme?: string } | undefined | null): string {
  return def?.theme || EVERGREEN;
}

/** Is this theme currently buyable? On ACTIVE_THEMES, and not past its end date. */
export function themeAvailable(theme: string, now = Date.now()): boolean {
  const key = theme || EVERGREEN;
  return ACTIVE_THEMES.includes(key) && now < (THEME_ENDS_AT[key] ?? Infinity);
}

/** Can this catalog row be bought right now? */
export function decorAvailable(def: { theme?: string } | undefined | null): boolean {
  return themeAvailable(themeOf(def));
}

/** Badge text for a themed market card ("" for evergreen). */
export function themeLabel(theme: string): string {
  return theme && theme !== EVERGREEN ? THEME_LABELS[theme] ?? theme : "";
}
