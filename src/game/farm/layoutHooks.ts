// Saved farm layouts (Storage, then Farm Layouts): loading one by moving objects between
// the farm and the shed, and listing, saving, renaming and deleting them. The rules are
// in src/farmLayouts.ts.

import { msg as trMsg, t as tr } from "../../i18n";
import { turnFlip, ensureObjectTextures, PlaceableDef } from "../../assets";
import { objectFootprint } from "../../Field";
import { takeStoredObject } from "../../storedObjectOwnership";
import * as profiles from "../../save/profiles";
import * as api from "../../net/api";
import { captureLayout, cleanLayoutName, isLayout, layoutsSynced, loadLayouts, markLayoutsSynced, MAX_LAYOUTS, planLayout, saveLayouts, type LayoutItem, type PlacedNow, type SavedLayout } from "../../farmLayouts";
import type { FarmObjectsDeps } from "../farmObjects";
import type { StoreBlock } from "../../storeRules";

/** What this module reads from createFarmObjects()'s own scope, beside its deps. Getters, so values
 *  are read live; the writable ones are variables createFarmObjects() owns and this module assigns. */
export interface LayoutHooksShared {
  readonly objectStoreRefusal: (id: string, def: PlaceableDef) => StoreBlock | null;
  readonly storeObject: (id: string) => boolean;
}

export function createLayoutHooks(deps: FarmObjectsDeps, shared: LayoutHooksShared) {

  // ---- saved farm layouts (Storage → Farm Layouts; rules in farmLayouts.ts) ----
  // A load is only shed moves: off-layout objects are stored, the layout's own come
  // back out. Interleaved — after each store, everything that now fits is placed —
  // so the shed never has to hold the whole farm at once. Every move goes through
  // storeObject / takeStoredObject, the same doors the Store button and the shed use,
  // so a load can only ever move objects the farm owns between the farm and the shed.
  const layoutFarmId = () =>
    deps.onlineFarm ? `online:${api.getSession()?.accountId ?? "anon"}` : `local:${profiles.activeSaveKey()}`;
  const placedForLayout = (): PlacedNow[] => deps.field.serializeObjects().flatMap((o) => {
    const def = deps.field.objectDefOf(o.id);
    if (!def) return [];
    const block = shared.objectStoreRefusal(o.id, def);
    // An enshrined statue stays put: shelving it would send its zombie back to the
    // graveyard, which a layout swap should never do behind the player's back.
    const fixed = block === "holds" || block === "potInUse" ||
      (!!def.memorial && !!deps.field.memorialOccupant(o.id));
    return [{ id: o.id, key: def.key, oc: o.oc, or: o.or, turn: deps.field.objectTurnOf(o.id), fixed }];
  });
  const isFixedLayoutKey = (key: string) => {
    const def = deps.placeCatalog.get(key);
    return !def || !!def.storageSlots || !!def.zombieStorage;
  };
  const planFor = (layout: SavedLayout) => planLayout(
    layout.items, placedForLayout(),
    Object.fromEntries(deps.state.storedItems.map((i) => [i.key, i.count])),
    deps.state.storedItemTotal(), isFixedLayoutKey,
  );
  const footprintTiles = (item: LayoutItem): { col: number; row: number }[] => {
    const def = deps.placeCatalog.get(item.key);
    if (!def) return [];
    const fp = objectFootprint(def, turnFlip(def, item.turn));
    const tiles: { col: number; row: number }[] = [];
    for (let r = item.or; r < item.or + fp.h; r++)
      for (let c = item.oc; c < item.oc + fp.w; c++) tiles.push({ col: c, row: r });
    return tiles;
  };
  const layoutTargetsOverlap = (id: string, targets: readonly LayoutItem[]) => {
    const o = deps.field.objectOriginOf(id);
    const def = deps.field.objectDefOf(id);
    if (!o || !def) return false;
    const fp = objectFootprint(def, turnFlip(def, deps.field.objectTurnOf(id)));
    return targets.some((t) => footprintTiles(t).some(({ col, row }) =>
      col >= o.oc && col < o.oc + fp.w && row >= o.or && row < o.or + fp.h));
  };
  /** Put one layout entry down from the shed, if a copy is there and its spot is free.
   *  The object goes down FIRST and only then leaves the shed's books; a placement
   *  that fails takes nothing out, and one whose shed copy has gone is taken back up.
   *  Either way the object ends up in exactly one place. */
  const placeLayoutItem = (item: LayoutItem): boolean => {
    const def = deps.placeCatalog.get(item.key);
    if (!def) return false;
    const ids = deps.storedInstanceIds(item.key);
    const instanceId = item.id && ids.includes(item.id) ? item.id : ids[0];
    if (!instanceId) return false;
    if (!deps.field.canPlaceObject(item.oc, item.or, def, undefined, turnFlip(def, item.turn))) return false;
    const placedId = deps.field.placeObject(def, item.oc, item.or, instanceId, undefined, item.turn);
    if (!placedId) return false;
    if (!takeStoredObject(deps.state, deps.storedObjectIds, { key: item.key, instanceId })) {
      deps.field.removeObject(placedId);
      return false;
    }
    deps.economy?.submitObjectStatus(instanceId, "placed");
    return true;
  };
  let layoutLoading = false;
  const loadFarmLayout = async (layout: SavedLayout): Promise<string> => {
    if (layoutLoading) return "A layout is already loading.";
    if (deps.onlineGameplayBlocked()) return "Can't change the farm right now.";
    layoutLoading = true;
    try {
      deps.hud.setMode("walk"); // drop anything in hand or armed for placement first
      // Art first: an object placed before its texture has loaded stands there
      // invisible until the next reload.
      const defs = [...new Set(layout.items.map((i) => i.key))]
        .map((key) => deps.placeCatalog.get(key)).filter((d): d is PlaceableDef => !!d);
      await Promise.all(defs.map((def) => ensureObjectTextures(deps.assets, def).catch(() => undefined)));
      // Planned AFTER the await, against the farm as it is now.
      const plan = planFor(layout);
      if (plan.shedAfter > deps.state.storageItemCap) return "Not enough shed room for that swap.";
      const pending = plan.place.slice();
      // Shelve what is in the way of the layout first, so its spots open soonest.
      const toStore = plan.store.slice().sort((a, b) =>
        Number(layoutTargetsOverlap(b, pending)) - Number(layoutTargetsOverlap(a, pending)));
      let stored = 0;
      let placed = 0;
      const placeWhatFits = () => {
        for (let i = 0; i < pending.length; ) {
          if (placeLayoutItem(pending[i])) { pending.splice(i, 1); placed++; }
          else i++;
        }
      };
      placeWhatFits();
      while (toStore.length) {
        const id = toStore.shift()!;
        if (shared.storeObject(id)) stored++;
        else if (deps.state.storedItemTotal() >= deps.state.storageItemCap) break; // shed full: stop
        placeWhatFits();
      }
      placeWhatFits();
      deps.refreshArmyCap();
      deps.audio.play("place");
      // Now, not on the next autosave: a load is hundreds of commands that go out over
      // minutes, and a reload in between has only this write to put things back by.
      deps.saveManager.flushCritical();
      // What did not go down stays safely in the shed. Say why: a plot standing on
      // its spot (plots stay where they are), or something else in the way.
      const onPlot = pending.filter((item) =>
        footprintTiles(item).some(({ col, row }) => !!deps.field.plotOriginAt(col, row))).length;
      const blocked = pending.length - onPlot;
      const skipped = plan.missing.length + plan.stuck.length;
      return trMsg`Loaded "${layout.name}": ${placed} placed, ${stored} stored${
        (onPlot ? trMsg` · ${onPlot} left in the shed — a plot covers their spot` : "") }${
        (blocked ? trMsg` · ${blocked} left in the shed — something else is in the way` +
          (toStore.length ? tr(" (the shed filled up)") : "") : "") }${
        (skipped ? trMsg` · ${skipped} skipped (no longer owned, or can't move)` : "") }.`;
    } finally {
      layoutLoading = false;
    }
  };

  // The list itself. Online the server holds it (GET/PUT /farm-layouts) so every device
  // shares one list; this device keeps a copy that stands in when the server can't be
  // reached. Every write re-reads the server's list first and edits THAT, so a layout
  // saved on another device since this panel opened is not overwritten.
  let layoutCache: SavedLayout[] = [];
  const fetchLayouts = async (): Promise<{ list: SavedLayout[]; server: boolean }> => {
    const farmId = layoutFarmId();
    const local = loadLayouts(farmId);
    if (!deps.onlineFarm) return { list: local, server: false };
    try {
      const remote = (await api.farmLayoutsGet()).layouts.filter(isLayout);
      if (!layoutsSynced(farmId)) {
        // First contact: hand over what this device saved on its own, merged by id.
        const merged = [...remote, ...local.filter((l) => !remote.some((r) => r.id === l.id))]
          .slice(0, MAX_LAYOUTS);
        if (merged.length !== remote.length) await api.farmLayoutsPut(merged);
        markLayoutsSynced(farmId);
        saveLayouts(farmId, merged);
        return { list: merged, server: true };
      }
      saveLayouts(farmId, remote);
      return { list: remote, server: true };
    } catch {
      return { list: local, server: false };
    }
  };
  /** Apply `edit` to the freshest list and store it. Returns an error, or null. */
  const writeLayouts = async (edit: (list: SavedLayout[]) => SavedLayout[] | string): Promise<string | null> => {
    const farmId = layoutFarmId();
    const { list, server } = await fetchLayouts();
    const next = edit(list.slice());
    if (typeof next === "string") return next;
    layoutCache = next;
    const kept = saveLayouts(farmId, next);
    if (!deps.onlineFarm) return kept ? null : "This device refused to save the layout.";
    if (!server) return "Couldn't reach the server — saved on this device only for now.";
    try {
      await api.farmLayoutsPut(next);
      return null;
    } catch {
      return "Couldn't reach the server — saved on this device only for now.";
    }
  };
  if (!deps.visiting) deps.hud.farmLayouts = {
    sync: async () => {
      const { list, server } = await fetchLayouts();
      layoutCache = list;
      return deps.onlineFarm && !server ? "Showing this device's copy — the server can't be reached." : null;
    },
    list: () => layoutCache.map((l) =>
      ({ id: l.id, name: l.name, savedAt: l.savedAt, count: l.items.length })),
    placedCount: () => deps.field.serializeObjects().length,
    preview: (id) => {
      const layout = layoutCache.find((l) => l.id === id);
      if (!layout) return null;
      const p = planFor(layout);
      return { keep: p.keep.length, store: p.store.length, place: p.place.length,
        missing: p.missing.length, stuck: p.stuck.length,
        shedAfter: p.shedAfter, shedCap: deps.state.storageItemCap };
    },
    save: (name, replaceId) => {
      const items = captureLayout(placedForLayout());
      return writeLayouts((layouts) => {
        const clean = cleanLayoutName(name) || `Layout ${layouts.length + 1}`;
        const entry: SavedLayout = { id: replaceId ?? crypto.randomUUID(), name: clean, savedAt: Date.now(), items };
        const at = replaceId ? layouts.findIndex((l) => l.id === replaceId) : -1;
        if (at >= 0) layouts[at] = entry;
        else if (layouts.length >= MAX_LAYOUTS) return `You can keep ${MAX_LAYOUTS} layouts — overwrite or delete one.`;
        else layouts.push(entry);
        return layouts;
      });
    },
    load: async (id) => {
      const layout = layoutCache.find((l) => l.id === id);
      return layout ? loadFarmLayout(layout) : "That layout is gone.";
    },
    remove: async (id) => {
      const err = await writeLayouts((layouts) => layouts.filter((l) => l.id !== id));
      if (err) deps.hud.showToast(err);
    },
  };
}
