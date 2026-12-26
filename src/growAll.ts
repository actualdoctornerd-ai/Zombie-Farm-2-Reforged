// The Grow Many window's arithmetic: which growing crops Insta-Grow can work on, grouped by
// type, and how a stack of uses is shared out between them. No DOM, no Pixi.

export interface GrowablePlot {
  oc: number;
  or: number;
  key: string;
  name: string;
  isZombie: boolean;
  remainingMs: number;
}

export interface GrowGroup {
  key: string;
  name: string;
  isZombie: boolean;
  /** Longest wait first: with fewer uses than plots, those are the ones worth a use. */
  plots: { oc: number; or: number; remainingMs: number }[];
}

/** Every growing type on the farm: vegetables, then zombies, each longest wait first. */
export function groupGrowable(plots: readonly GrowablePlot[]): GrowGroup[] {
  const groups = new Map<string, GrowGroup>();
  for (const plot of plots) {
    let group = groups.get(plot.key);
    if (!group) groups.set(plot.key, group = { key: plot.key, name: plot.name, isZombie: plot.isZombie, plots: [] });
    group.plots.push({ oc: plot.oc, or: plot.or, remainingMs: plot.remainingMs });
  }
  for (const group of groups.values()) group.plots.sort((a, b) => b.remainingMs - a.remainingMs);
  return [...groups.values()].sort((a, b) =>
    Number(a.isZombie) - Number(b.isZombie) || b.plots[0].remainingMs - a.plots[0].remainingMs);
}

export const usesOf = (amounts: ReadonlyMap<string, number>): number =>
  [...amounts.values()].reduce((sum, n) => sum + n, 0);

/** Everything, or as far down the list as the uses reach. */
export function growAllAmounts(groups: readonly GrowGroup[], owned: number): Map<string, number> {
  const amounts = new Map<string, number>();
  let left = Math.max(0, owned);
  for (const group of groups) {
    const n = Math.min(group.plots.length, left);
    amounts.set(group.key, n);
    left -= n;
  }
  return amounts;
}

/** The amount one type may be set to: never more than are growing, nor than the uses the
 *  other types have left over. */
export function clampAmount(
  groups: readonly GrowGroup[], amounts: ReadonlyMap<string, number>, key: string, want: number, owned: number,
): number {
  const group = groups.find((g) => g.key === key);
  if (!group) return 0;
  const others = usesOf(amounts) - (amounts.get(key) ?? 0);
  return Math.max(0, Math.min(Math.floor(want) || 0, group.plots.length, owned - others));
}

/** The plots an order comes to, against the farm as it is NOW (a crop may have ripened or
 *  been pulled while the window was open). */
export function plotsForAmounts(
  groups: readonly GrowGroup[], amounts: ReadonlyMap<string, number>, owned: number,
): { oc: number; or: number }[] {
  return groups
    .flatMap((group) => group.plots.slice(0, Math.max(0, amounts.get(group.key) ?? 0)))
    .slice(0, Math.max(0, owned))
    .map(({ oc, or }) => ({ oc, or }));
}
