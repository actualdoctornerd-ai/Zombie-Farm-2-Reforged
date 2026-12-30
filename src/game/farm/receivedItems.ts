// Received items and the shed's retrieve button: listing what the farm has been given,
// claiming, placing or storing it, and taking a stored item back out.

import { t as tr } from "../../i18n";
import { ensureObjectTextures, PlaceableDef, zombiePortrait, raidRewardImage, objectTint } from "../../assets";
import { parseReceivedZombie } from "../../zombie/receivedReward";
import { ReceivedView } from "../../hud";
import { BASE } from "../../base";
import type { FarmObjectsDeps } from "../farmObjects";

/** What this module reads from createFarmObjects()'s own scope, beside its deps. Getters, so values
 *  are read live; the writable ones are variables createFarmObjects() owns and this module assigns. */
export interface ReceivedItemsShared {
  readonly canStore: (def: PlaceableDef) => boolean;
}

export function createReceivedItems(deps: FarmObjectsDeps, shared: ReceivedItemsShared) {
  deps.hud.onRetrieveItem = async (key) => {
    if (deps.onlineGameplayBlocked()) return;
    const def = deps.placeCatalog.get(key);
    if (!def) return;
    // Resolve the copy being taken out BEFORE entering placement: a shed slot with
    // no identity behind it would otherwise flick placement mode on and straight
    // back off, which reads as the panel closing and nothing happening.
    const instanceId = deps.storedInstanceId(key);
    if (!instanceId) {
      deps.hud.showToast(tr("That item is no longer in your shed."));
      return;
    }
    await ensureObjectTextures(deps.assets, def);
    deps.hud.setPlacing(def); // enter placement mode (fires onModeChange first)
    deps.retrieving = { key, instanceId }; // ...then arm retrieval so onModeChange doesn't clear it
  };

  // ---- Received rewards: resolve the raw key list into displayable cards ----
  // Entries are heterogeneous strings: boost names, a brains-currency drop, and
  // decorations. A decoration resolves to a placeable by display name, or (when
  // the placeable's name differs from the reward's) via the drop's `tile` key —
  // so nearly every loot/reward decor can now be placed. Anything that still
  // resolves to no placeable (e.g. the Rusty Fragment key-piece) is a trophy.
  const receivedDef = (entry: string): PlaceableDef | undefined =>
    deps.placeByName.get(entry) ?? deps.placeCatalog.get(deps.assets.drops[entry]?.tile ?? "");
  const receivedViews = (): ReceivedView[] =>
    deps.state.received.map((entry, index): ReceivedView => {
      const zombie = parseReceivedZombie(entry);
      if (zombie) {
        const def = deps.zombieDefs.get(zombie.key);
        return {
          index, name: def?.name ?? "Zombie reward", icon: zombiePortrait(zombie.key),
          kind: "zombie",
          // Names the destination the claim will actually pick (see onClaimReceived).
          actionLabel: deps.zombies.canAdd() ? "Deploy to farm" : "Store in Mausoleum",
        };
      }
      const boost = deps.assets.boosts.find((b) => b.name === entry);
      if (boost)
        return { index, name: entry, icon: `${BASE}assets/boosts/${boost.icon}`, kind: "boost", actionLabel: "Claim" };
      const drop = deps.assets.drops[entry];
      if (drop?.brains)
        return { index, name: entry, icon: BASE + "assets/ui/topbar_brain_icon.png", kind: "brains", actionLabel: "Claim" };
      const pdef = receivedDef(entry);
      const dropArt = raidRewardImage(deps.assets, entry);
      if (pdef)
        return {
          index, name: entry, icon: dropArt || `${BASE}assets/objects/${pdef.sprite}`,
          // Only the catalog sprite carries the def's tint; a loot atlas image is
          // already coloured and must not be multiplied again.
          tint: dropArt ? undefined : objectTint(pdef.color),
          kind: "placeable", actionLabel: "Place",
          sellable: pdef.category !== "functional",
          // Asked of the def rather than of a placed object, because there is no
          // object yet — same rule, one step earlier (see canStore).
          storable: shared.canStore(pdef),
        };
      return { index, name: entry, icon: dropArt, kind: "trophy", actionLabel: "" };
    });
  deps.hud.getReceived = receivedViews;

  // Claim a boost/currency reward: apply its effect, then remove it from Received.
  deps.hud.onClaimReceived = (index) => {
    if (deps.onlineGameplayBlocked()) return;
    const entry = deps.state.received[index];
    if (entry == null) return;
    const zombie = parseReceivedZombie(entry);
    if (zombie) {
      // Deploy onto the farm whenever the army has room, and fall back to the
      // Mausoleum only when it does not — mirrors the Worker's storage.claim, so both
      // sides agree on where the unit lands (client zombieMax already carries the
      // placed army bonus online). A full crypt must not strand an earned reward
      // while there is a free army slot standing empty.
      const deploy = deps.zombies.canAdd();
      if (!deploy && !deps.field.mausoleumId()) { deps.hud.showToast(tr("Place a Mausoleum before claiming this zombie.")); return; }
      if (!deploy && deps.zombies.mausoleumFull) { deps.hud.showToast(tr("Make room in the Mausoleum first.")); return; }
      if (deps.economy && !deps.economy.submitStorageClaim(entry, {})) return;
      // The Almanac counted this species when the reward was EARNED; claiming only
      // moves it, so counting again here would inflate the lifetime tally.
      deps.zombies.grantReward(zombie.key, deps.walk.tile.col, deps.walk.tile.row, zombie.id, !deploy,
        { recordDiscovery: false });
      deps.state.takeReceivedAt(index);
      deps.saveManager.flushCritical();
      return;
    }
    const boost = deps.assets.boosts.find((b) => b.name === entry);
    if (boost) {
      // ONLINE: atomically consume Received into the server-owned boost inventory.
      // OFFLINE: the local save owns both buckets.
      if (deps.economy) {
        if (!deps.economy.submitStorageClaim(entry, { inventoryKey: boost.key })) return;
      } else deps.state.addBoost(boost.key);
      deps.state.takeReceivedAt(index);
      return;
    }
    const drop = deps.assets.drops[entry];
    if (drop?.brains) {
      const amt = parseInt(entry, 10);
      if (deps.economy) {
        // The v3 server deliberately refuses legacy premium-currency entries.
        if (!deps.economy.submitStorageClaim(entry, {})) return;
      } else if (amt > 0) deps.state.addBrains(amt);
      deps.state.takeReceivedAt(index);
    }
  };
  deps.hud.onPlaceReceived = async (index) => {
    if (deps.onlineGameplayBlocked()) return;
    const entry = deps.state.received[index];
    const def = entry ? receivedDef(entry) : undefined;
    if (!def) return;
    await ensureObjectTextures(deps.assets, def);
    deps.hud.setPlacing(def);
    deps.receiving = index; // arm after setPlacing so onModeChange doesn't clear it
  };

  return { receivedDef };
}
