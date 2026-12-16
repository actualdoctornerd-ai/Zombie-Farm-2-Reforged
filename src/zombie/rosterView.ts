// ---------------------------------------------------------------------------
// Owned-roster view: "Sort by" + a detail pick (My Zombies + the Mausoleum)
// ---------------------------------------------------------------------------
// Purely a display choice: nothing here touches the save. Kept out of the DOM code
// so the rules are testable.
//
// One control, two steps. The player picks WHAT to sort by; most choices then offer
// a second pick with the details:
//   • Default  — creation order. No detail.
//   • Stats    — Damage / Speed / Life / Focus / Invasions: an ORDER, best first.
//   • Class    — the colour class (Green, Blue, ... Special). "All" groups
//                the list by class; one class SHOWS ONLY that class.
//   • Species  — the six headline species (Normal, Girl, Large, Garden, Headless,
//                Mini), each with its exact types under it. "All" groups
//                the list; a headline or an exact type SHOWS ONLY those zombies.
//   • Farm / Mausoleum (My Zombies only) — "Both" puts the farm first; "On Farm"
//                or "Mausoleum" SHOWS ONLY that side.
//   • Name     — A to Z. No detail.
// A pick that excludes zombies (one class, one species, one side) is a filter; a
// pick that only reorders keeps every zombie. Options only ever list what is in
// the rows being viewed: a choice that could only show an empty list is noise.
//
// Stats and Name orderings need the displayed stat totals (farmer bonuses folded
// in), so the caller applies those with rosterSort.sortZombies on its inspect views;
// everything else is applied here.
import { BLACK_MARKET_GROUP_FILTERS } from "../blackMarketRules";
import { STATS } from "./traits";
import type { ZombieSort } from "./rosterSort";

export type RosterMode = "default" | "stats" | "class" | "species" | "location" | "name";

export interface RosterView {
  mode: RosterMode;
  /** Per mode: stats → a stat key or "invasions"; class → a className or "" (grouped);
   *  species → "g:<group>" / "k:<key>" or "" (grouped); location → "farm" / "stored"
   *  or "" (both, farm first). Ignored by default and name. */
  detail: string;
}

export const DEFAULT_ROSTER_VIEW: RosterView = { mode: "default", detail: "" };

export type ViewableZombie = {
  key: string; typeName: string; group: string; className: string; stored?: boolean;
};

export interface RosterModeOption { id: RosterMode; label: string }

const MODES: (RosterModeOption & { location?: boolean })[] = [
  { id: "default", label: "Default" },
  { id: "stats", label: "Stats" },
  { id: "class", label: "Class" },
  { id: "species", label: "Species" },
  { id: "location", label: "Farm / Mausoleum", location: true },
  { id: "name", label: "Name" },
];

/** The "Sort by" choices. `location` is off where every row sits in one place. */
export function rosterModes(opts: { location?: boolean } = {}): RosterModeOption[] {
  return MODES.filter((m) => !m.location || opts.location).map(({ id, label }) => ({ id, label }));
}

function isMode(value: unknown): value is RosterMode {
  return MODES.some((m) => m.id === value);
}

export const STAT_DETAILS: { value: ZombieSort; label: string }[] = [
  ...STATS.map((s) => ({ value: s.key as ZombieSort, label: s.label })),
  { value: "invasions", label: "Invasions" },
];

/** The colour-class ladder, low to high, then the off-ladder classes. A class the
 *  list does not know sorts after these, by name, so no zombie is ever unreachable. */
export const CLASS_ORDER: readonly string[] = ["Green", "Blue", "Red", "Silver", "Obsidian", "Yellow", "Special"];

export interface DetailOption {
  value: string;
  label: string;
  /** Zombies this pick shows (absent on pure orderings). */
  count?: number;
  /** Heading the option sits under (the species list groups exact types under their
   *  headline species). */
  section?: string;
}

export interface DetailPicker {
  /** The "keep everyone" choice (value ""), when the mode has one. */
  allLabel?: string;
  options: DetailOption[];
}

function classRank(name: string): number {
  const i = CLASS_ORDER.indexOf(name);
  return i < 0 ? CLASS_ORDER.length : i;
}

const GROUP_LABEL = new Map(BLACK_MARKET_GROUP_FILTERS.map((o) => [o.value, o.label]));
const GROUP_ORDER: string[] = BLACK_MARKET_GROUP_FILTERS.map((o) => o.value);

function groupRank(group: string): number {
  const i = GROUP_ORDER.indexOf(group);
  return i < 0 ? GROUP_ORDER.length : i;
}

/** A body family's player-facing name (Regular → Normal, Small → Mini, ...). */
export function groupLabel(group: string): string {
  return GROUP_LABEL.get(group) ?? (group || "Other");
}

function countBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
  return counts;
}

/** The second pick for `mode` over `rows`, or null when the mode has none. */
export function detailPicker(rows: readonly ViewableZombie[], mode: RosterMode): DetailPicker | null {
  switch (mode) {
    case "stats":
      return { options: STAT_DETAILS.map((s) => ({ value: s.value, label: s.label })) };
    case "class": {
      const counts = countBy(rows, (z) => z.className);
      const options = [...counts]
        .sort(([a], [b]) => classRank(a) - classRank(b) || a.localeCompare(b))
        .map(([name, count]) => ({ value: name, label: name || "Other", count }));
      return { allLabel: "All", options };
    }
    case "species": {
      const groups = countBy(rows, (z) => z.group);
      const options: DetailOption[] = [];
      for (const [group, count] of [...groups].sort(([a], [b]) => groupRank(a) - groupRank(b) || a.localeCompare(b))) {
        const label = groupLabel(group);
        options.push({ value: `g:${group}`, label, count, section: label });
        const types = new Map<string, { name: string; count: number }>();
        for (const z of rows) {
          if (z.group !== group) continue;
          const seen = types.get(z.key);
          if (seen) seen.count++;
          else types.set(z.key, { name: z.typeName || z.key, count: 1 });
        }
        // A headline with a single type already IS that type: no second line for it.
        if (types.size < 2) continue;
        for (const [key, t] of [...types].sort(([ak, a], [bk, b]) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || ak.localeCompare(bk))) {
          options.push({ value: `k:${key}`, label: t.name, count: t.count, section: label });
        }
      }
      return { allLabel: "All", options };
    }
    case "location": {
      const stored = rows.filter((z) => z.stored).length;
      return {
        allLabel: "Both",
        options: [
          { value: "farm", label: "On Farm", count: rows.length - stored },
          { value: "stored", label: "Mausoleum", count: stored },
        ],
      };
    }
    default:
      return null;
  }
}

/** True when the view hides zombies (one class, one species, one side). */
export function isNarrowing(view: RosterView): boolean {
  return !!view.detail && (view.mode === "class" || view.mode === "species" || view.mode === "location");
}

function matches(z: ViewableZombie, view: RosterView): boolean {
  switch (view.mode) {
    case "class": return z.className === view.detail;
    case "species":
      return view.detail.startsWith("g:") ? z.group === view.detail.slice(2) : z.key === view.detail.slice(2);
    case "location": return !!z.stored === (view.detail === "stored");
    default: return true;
  }
}

/** Apply the filtering and grouping parts of `view`. Stats and Name orderings are
 *  left to the caller (see the header). Never mutates `rows`; a grouping keeps each
 *  group in the roster's own order. */
export function applyRosterView<T extends ViewableZombie>(rows: readonly T[], view: RosterView): T[] {
  if (isNarrowing(view)) return rows.filter((z) => matches(z, view));
  const rank = view.mode === "class" ? (z: T) => classRank(z.className)
    : view.mode === "species" ? (z: T) => groupRank(z.group)
    : view.mode === "location" ? (z: T) => (z.stored ? 1 : 0)
    : null;
  if (!rank) return [...rows];
  // Unknown classes/groups share a rank, so break that tie by name to keep them together.
  const tie = view.mode === "class" ? (z: T) => z.className : view.mode === "species" ? (z: T) => z.group : () => "";
  return rows
    .map((row, i) => ({ row, i, r: rank(row), t: tie(row) }))
    .sort((a, b) => a.r - b.r || a.t.localeCompare(b.t) || a.i - b.i)
    .map((d) => d.row);
}

/** The ZombieSort that finishes the view (Stats / Name), or null when the order
 *  from applyRosterView stands. */
export function viewOrdering(view: RosterView): ZombieSort | null {
  if (view.mode === "name") return "name";
  if (view.mode === "stats") return view.detail as ZombieSort;
  return null;
}

/** Make `view` valid for `rows`: an unknown mode becomes Default, a stat mode gets
 *  a stat, and a filter the rows can no longer satisfy (the last of a class was
 *  sold, the last stored zombie deployed) widens to that mode's grouped view, so a
 *  remembered pick never strands the player on an empty list. */
export function settleRosterView(
  rows: readonly ViewableZombie[], view: RosterView, opts: { location?: boolean } = {},
): RosterView {
  const mode = isMode(view.mode) && rosterModes(opts).some((m) => m.id === view.mode) ? view.mode : "default";
  const picker = detailPicker(rows, mode);
  if (!picker) return { mode, detail: "" };
  const hit = picker.options.find((o) => o.value === view.detail);
  if (hit && (hit.count === undefined || hit.count > 0)) return { mode, detail: view.detail };
  return { mode, detail: picker.allLabel !== undefined ? "" : picker.options[0]?.value ?? "" };
}

/** The view a device's saved order (the older one-step sort pref) stands for. */
export function viewFromSort(sort: ZombieSort): RosterView {
  if (sort === "default") return DEFAULT_ROSTER_VIEW;
  if (sort === "name") return { mode: "name", detail: "" };
  return { mode: "stats", detail: sort };
}

/** Round-trip through viewState's string store. */
export function encodeRosterView(view: RosterView): string {
  return JSON.stringify({ mode: view.mode, detail: view.detail });
}

export function decodeRosterView(raw: string | undefined): RosterView | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<RosterView> | null;
    if (!parsed || !isMode(parsed.mode)) return null;
    return { mode: parsed.mode, detail: typeof parsed.detail === "string" ? parsed.detail : "" };
  } catch {
    return null;
  }
}
