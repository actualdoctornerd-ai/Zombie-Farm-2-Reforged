// Grow Many: Insta-Grow on a whole selection of crops at once (Storage, Boosts, Grow Many).
// The window is src/ui/panels/growAll.ts and the arithmetic src/growAll.ts.
import { msg as trMsg, t as tr } from "../i18n";
import { groupGrowable, plotsForAmounts, type GrowGroup } from "../growAll";
import { FARM_BULK_LIMIT } from "../net/protocol";
import type { BoostsDeps } from "./boosts";

export function createGrowMany(
  deps: BoostsDeps, boostKey: string, blocked: () => boolean,
): { groups: () => GrowGroup[]; grow: (amounts: ReadonlyMap<string, number>) => number } {
  const groups = () => groupGrowable(deps.field.serialize().flatMap((plot) => {
    const info = plot.crop ? deps.field.cropInfoAt(plot.oc, plot.or) : null;
    if (!plot.crop || !info || info.ripe || info.noInstaGrow) return [];
    return [{ oc: plot.oc, or: plot.or, key: plot.crop.key, name: info.name,
      isZombie: info.isZombie, remainingMs: info.remainingMs }];
  }));
  const grow = (amounts: ReadonlyMap<string, number>): number => {
    if (blocked()) { deps.hud.showToast(tr("Can't change the farm right now.")); return 0; }
    const grown = deps.field.growPlots(plotsForAmounts(groups(), amounts, deps.state.boostCount(boostKey)));
    if (!grown.length) return 0;
    if (deps.state.onInventory) {
      // One command per board's worth: a use each would spend the Worker's per-minute budget
      // on a single press. The largest farms hold more plots than one command may name.
      for (let i = 0; i < grown.length; i += FARM_BULK_LIMIT) {
        const plots = grown.slice(i, i + FARM_BULK_LIMIT);
        deps.state.onInventory({ type: "use", key: boostKey, plots }, { count: -plots.length });
      }
    } else deps.state.useBoost(boostKey, grown.length);
    deps.audio.play("instaGrow");
    deps.hud.showToast(trMsg`${grown.length} crop${grown.length === 1 ? "" : "s"} grown!`);
    deps.saveManager.save();
    return grown.length;
  };
  return { groups, grow };
}
