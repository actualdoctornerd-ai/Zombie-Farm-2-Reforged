// Selling objects: a placed object, items in the shed, and Received items, one at a time
// or in bulk, online and offline.

import { msg as trMsg, t as tr } from "../../i18n";
import { PlaceableDef, canSellPlaceable } from "../../assets";
import { takeStoredObject } from "../../storedObjectOwnership";
import { describeStoredSale, planStoredSale } from "../../shedBulkSell";
import { tileCenter } from "../../iso";
import { sellBack } from "../../economy";
import { awardedSellValue } from "../../awardSellValue";
import type { FarmObjectsDeps } from "../farmObjects";

/** What this module reads from createFarmObjects()'s own scope, beside its deps. Getters, so values
 *  are read live; the writable ones are variables createFarmObjects() owns and this module assigns. */
export interface ObjectSalesShared {
  readonly receivedDef: (entry: string) => PlaceableDef | undefined;
}

export function createObjectSales(deps: FarmObjectsDeps, shared: ObjectSalesShared) {

  // Gold paid when selling a placed object. Brain prices convert at 1,000g each.
  // An award-only invasion prize has no price to derive a refund from (cost 0, which
  // floors at one gold), so its authored value wins — see raidDropValue.ts. The
  // server prices the same sale from its own copy of that table.
  const sellRefund = (def: PlaceableDef) =>
    awardedSellValue(def.key) ?? sellBack(def.cost, !!def.brainsNeeded);

  /** Functional items are permanent — except the Memorial Statue, which is bought
   *  in quantity and has to be reversible: a player who buys ten and wants two back
   *  otherwise has no way out. Its occupant is handed back to the graveyard by
   *  Field.onMemorialReleased, so a sale costs the plinth and nothing else. */
  const canSellObject = (def: PlaceableDef) => canSellPlaceable(def);

  // Sell a placed object for a refund (used by the Remove tool + object popup).
  const sellObject = (id: string) => {
    if (deps.onlineGameplayBlocked()) return;
    const def = deps.field.objectDefOf(id);
    if (def && !canSellObject(def)) return;
    const o = deps.field.objectOriginOf(id);
    deps.field.removeObject(id);
    if (!def || !o) return;
    deps.audio.play("sell");
    deps.refreshArmyCap(); // reverse functional effect
    const purchase = deps.objectPurchases.get(id);
    const boughtWithBrains = purchase ? purchase.currency === "brains" : !!def.brainsNeeded;
    const refund = purchase ? sellBack(purchase.cost, boughtWithBrains) : sellRefund(def);
    // Every online object sale must reach the ownership service, including free
    // raid/quest rewards claimed from Received. Otherwise the client removes the
    // object only from its layout and reconciliation restores the still-owned copy.
    // A legacy object the server doesn't know is rejected and its optimistic credit
    // is dropped, while its local layout removal remains saved.
    const serverObject = !!deps.economy;
    if (serverObject) {
      deps.economy!.submitObject({ type: "refund", key: def.key, instanceId: id }, { gold: refund });
    } else {
      deps.state.addGold(refund);
    }
    const c = tileCenter(o.oc, o.or);
    deps.objectPurchases.delete(id);
    deps.floatText(c.x, c.y, trMsg`+${refund}g`);
  };

  /** Gold ONE stored copy pays. Priced from what that exact copy cost — two Hedges
   *  in the same shed are not worth the same when one was a brain purchase and the
   *  other an award-only raid prize. */
  const storedRefund = (key: string, instanceId: string): number => {
    const def = deps.placeCatalog.get(key);
    if (!def) return 0;
    const purchase = deps.objectPurchases.get(instanceId);
    const boughtWithBrains = purchase ? purchase.currency === "brains" : !!def.brainsNeeded;
    return purchase ? sellBack(purchase.cost, boughtWithBrains) : sellRefund(def);
  };

  /** Resolve selected shed slots into the copies a sale may actually consume.
   *  Anything unsellable is dropped here rather than trusted from the panel, so a
   *  selection that went stale (a Pot shelved into the grid mid-select) can't talk
   *  the sale into a permanent item. */
  const planShedSale = (keys: string[]) => planStoredSale(
    keys.filter((key) => {
      const def = deps.placeCatalog.get(key);
      return !!def && canSellObject(def);
    }),
    deps.storedInstanceIds,
    storedRefund,
  );

  /** Consume one resolved copy: shed projections, placement arming, the purchase
   *  record, and the refund itself. False when that copy was already gone. */
  const sellStoredLot = (lot: { key: string; instanceId: string; refund: number }): boolean => {
    if (!takeStoredObject(deps.state, deps.storedObjectIds, lot)) return false;
    // Selling the copy that is armed for placement would otherwise leave the
    // cursor holding an object the shed no longer has.
    if (deps.retrieving?.instanceId === lot.instanceId) {
      deps.retrieving = null;
      deps.hud.setPlacing(null);
    }
    deps.objectPurchases.delete(lot.instanceId);
    if (deps.economy) {
      deps.economy.submitObject({ type: "refund", key: lot.key, instanceId: lot.instanceId }, { gold: lot.refund });
    } else deps.state.addGold(lot.refund);
    return true;
  };

  deps.hud.onSellStoredItem = async (key) => {
    if (deps.onlineGameplayBlocked()) return false;
    const def = deps.placeCatalog.get(key);
    const instanceId = deps.storedInstanceId(key);
    // A shelved Memorial Statue is always a bare plinth (its occupant went back to
    // the graveyard when it was stored), so selling it from here frees nothing.
    if (!def || !canSellObject(def)) return false;
    if (!instanceId) {
      deps.hud.showToast(tr("That item is no longer in your shed."));
      return false;
    }
    const refund = storedRefund(key, instanceId);
    if (!await deps.hud.confirmInGame(
      trMsg`Sell ${tr(def.name)}?`,
      trMsg`Sell this stored item for ${refund} gold? This cannot be undone.`,
      trMsg`Sell +${refund}g`,
    )) return false;
    if (!sellStoredLot({ key, instanceId, refund })) return false;
    deps.audio.play("sell");
    return true;
  };

  // The multi-select sale behind Storage -> Items -> Sell Multiple. Priced and
  // confirmed as ONE act (one dialog, one toast) but submitted as one refund per
  // copy, because that is what the object service owns: even a full 600-slot shed
  // is split into sendable batches by the command queue, so nothing here needs a
  // bulk command.
  deps.hud.getStoredSellTotal = (keys) => planShedSale(keys).gold;
  deps.hud.onSellStoredItems = async (keys) => {
    if (deps.onlineGameplayBlocked()) return null;
    const plan = planShedSale(keys);
    if (!plan.lots.length) {
      deps.hud.showToast(tr("Those items are no longer in your shed."));
      return null;
    }
    const what = describeStoredSale(plan.lots, (key) => deps.placeCatalog.get(key)?.name ?? key);
    if (!await deps.hud.confirmInGame(
      trMsg`Sell ${plan.lots.length} stored item${plan.lots.length === 1 ? "" : tr("s")}?`,
      trMsg`${what} — for ${plan.gold.toLocaleString()} gold. This cannot be undone.`,
      trMsg`Sell +${plan.gold.toLocaleString()}g`,
    )) return null;
    // Each copy is re-checked against the shed as it is consumed — the dialog was
    // open long enough for a reconcile or another panel to move things — and a copy
    // that has gone is skipped rather than refunded out of nothing.
    let gold = 0;
    let sold = 0;
    for (const lot of plan.lots) {
      if (!sellStoredLot(lot)) continue;
      gold += lot.refund;
      sold++;
    }
    if (!sold) {
      deps.hud.showToast(tr("Those items are no longer in your shed."));
      return null;
    }
    deps.audio.play("sell");
    const short = plan.lots.length - sold + plan.missing;
    deps.hud.showToast(
      trMsg`Sold ${sold} item${sold === 1 ? "" : tr("s")} for ${gold.toLocaleString()} gold.${tr(
      (short ? ` ${short} ${short === 1 ? "was" : "were"} no longer in your shed.` : ""))}`
    );
    return gold;
  };

  deps.hud.onSellReceived = async (index) => {
    if (deps.onlineGameplayBlocked()) return false;
    const entry = deps.state.received[index];
    const def = entry ? shared.receivedDef(entry) : undefined;
    if (!entry || !def || def.category === "functional") return false;
    const refund = sellRefund(def);
    if (!await deps.hud.confirmInGame(
      trMsg`Sell ${tr(def.name)}?`,
      trMsg`Sell this reward directly from Received for ${refund} gold? This cannot be undone.`,
      trMsg`Sell +${refund}g`,
    )) return false;
    if (deps.economy) {
      // One command, and deliberately not the claim-then-refund pair this used to be.
      // That pair minted an object between the two commands, so a farm at the object
      // cap had its claim refused ("object limit") and the refund behind it rolled back
      // as a dependency ("no longer available") — the reward could then neither be
      // placed nor sold, on exactly the full farm that needed to shed one.
      if (!deps.economy.submitStorageRefund(entry, refund)) return false;
    } else deps.state.addGold(refund);
    deps.state.takeReceivedAt(index);
    deps.audio.play("sell");
    return true;
  };

  // The multi-select sale behind Storage -> Received -> Sell Multiple. Same shape as
  // the shed's: one price, one confirm, one toast, but one refund per reward (the
  // same single `storage.refund` command a lone sale uses).
  const receivedSaleLots = (indices: number[]) => {
    const lots: { index: number; entry: string; refund: number }[] = [];
    for (const index of new Set(indices)) {
      const entry = deps.state.received[index];
      const def = entry ? shared.receivedDef(entry) : undefined;
      if (!entry || !def || def.category === "functional") continue;
      lots.push({ index, entry, refund: sellRefund(def) });
    }
    return lots;
  };
  deps.hud.getReceivedSellTotal = (indices) => receivedSaleLots(indices).reduce((a, l) => a + l.refund, 0);
  deps.hud.onSellReceivedMany = async (indices) => {
    if (deps.onlineGameplayBlocked()) return null;
    const lots = receivedSaleLots(indices);
    if (!lots.length) {
      deps.hud.showToast(tr("Those rewards are no longer in Received."));
      return null;
    }
    const total = lots.reduce((a, l) => a + l.refund, 0);
    const tally = new Map<string, number>();
    for (const l of lots) tally.set(l.entry, (tally.get(l.entry) ?? 0) + 1);
    const what = [...tally].map(([name, n]) => (n > 1 ? `${n} × ${name}` : name)).join(", ");
    if (!await deps.hud.confirmInGame(
      trMsg`Sell ${lots.length} reward${lots.length === 1 ? "" : tr("s")}?`,
      trMsg`${what} — for ${total.toLocaleString()} gold. This cannot be undone.`,
      trMsg`Sell +${total.toLocaleString()}g`,
    )) return null;
    // Highest index first so each removal leaves the lower ones where they were, and
    // each is re-checked against the bucket (the dialog was open long enough for it
    // to move); a reward that has gone is skipped rather than refunded.
    let gold = 0;
    let sold = 0;
    for (const lot of [...lots].sort((a, b) => b.index - a.index)) {
      if (deps.state.received[lot.index] !== lot.entry) continue;
      if (deps.economy) {
        if (!deps.economy.submitStorageRefund(lot.entry, lot.refund)) continue;
      } else deps.state.addGold(lot.refund);
      deps.state.takeReceivedAt(lot.index);
      gold += lot.refund;
      sold++;
    }
    if (!sold) {
      deps.hud.showToast(tr("Those rewards could not be sold."));
      return null;
    }
    deps.audio.play("sell");
    const short = lots.length - sold;
    deps.hud.showToast(
      trMsg`Sold ${sold} reward${sold === 1 ? "" : tr("s")} for ${gold.toLocaleString()} gold.${tr(
      (short ? ` ${short} could not be sold.` : ""))}`
    );
    return gold;
  };

  return { sellRefund, canSellObject, sellObject };
}
