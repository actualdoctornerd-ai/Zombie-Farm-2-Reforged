// The farm's cursors and selections: the plot cursor, the till selection and its handles,
// object highlights, the placement ghost and its footprint grid. Split out of Field.ts.
import { t as tr } from "../i18n";
import type { Field } from "../Field";
import { Graphics, Sprite, Text, Texture } from "pixi.js";
import {
  multiplyObjectTint, objectTint, normalizeTurn, PlaceableDef, turnArt, turnFlip,
} from "../assets";
import { gridToScreen, HH, HW, tileCenter } from "../iso";
import { OBJECT_WASH_REMOVE, PLOT, objectFootprint } from "./model";
import type { FarmObject, TillHandleDirection, TillTarget } from "./model";
import { canPlant, isRipe, hasCrop, cropInfoAt } from "./crops";
import { objectScale, objectRenderY, flatTileOffset } from "./objectSprites";

// Plot cursor: a PLOT-sized diamond. Green when the action is valid, red when not,
// with a tool label. (No plain hover cursor — the select tool shows nothing.)
export function buildCursor(field: Field) {
  const w = PLOT * HW;
  const h = PLOT * HH;
  const diamond = (g: Graphics, color: number) => {
    g.moveTo(0, -h).lineTo(w, 0).lineTo(0, h).lineTo(-w, 0).lineTo(0, -h);
    g.fill({ color, alpha: 0.28 });
    g.stroke({ width: 4, color, alpha: 1 });
  };
  diamond(field.cursorGreen, 0x8df25a);
  diamond(field.cursorRed, 0xff5a5a);
  field.cursorLabel = new Text({
    text: "",
    style: {
      fontFamily: "system-ui, sans-serif", fontSize: 22, fontWeight: "700",
      fill: 0xffffff, stroke: { color: 0x1a2a10, width: 5 },
    },
  });
  field.cursorLabel.anchor.set(0.5, 1);
  field.cursorLabel.position.set(0, -h - 6);
  field.cursor.addChild(field.cursorGreen, field.cursorRed, field.cursorLabel);
  field.cursor.visible = false;
}

export function setCursor(field: Field, col: number, row: number, tool: "till" | "plant" | "remove" | "grow" | null) {
  field.objGhost.visible = false; // farming cursor and object ghost are exclusive
  field.footprintGrid.visible = false;
  if (tool === null) {
    field.cursor.visible = false;
    return;
  }
  let oc: number, or: number, valid: boolean;
  if (tool === "till") {
    const t = field.resolveTill(col, row);
    oc = t.oc; or = t.or; valid = t.valid;
  } else {
    const at = field.plotOriginAt(col, row);
    if (!at) {
      field.cursor.visible = false;
      return;
    }
    oc = at.oc; or = at.or;
    valid = tool === "plant" ? canPlant(field, col, row)
      // Grow tool: only a still-growing crop is a valid target.
      : tool === "grow" ? (hasCrop(field, col, row) && !isRipe(field, col, row) && !cropInfoAt(field, col, row)?.noInstaGrow)
      : true;
  }
  const c = field.plotCenterOf(oc, or);
  field.cursor.position.set(c.x, c.y);
  const showGreen = tool === "remove" ? false : valid;
  field.cursorGreen.visible = showGreen;
  field.cursorRed.visible = !showGreen;
  field.cursorLabel.visible = true;
  field.cursorLabel.text = tool === "till" ? tr("Plow") : tool === "plant" ? tr("Plant")
    : tool === "grow" ? tr("Grow") : tr("Remove");
  field.cursor.visible = true;
}

export function hideCursor(field: Field) {
  field.cursor.visible = false;
  field.objGhost.visible = false;
  field.footprintGrid.visible = false;
}

export function setPlotMoveCursor(field: Field, col: number, row: number, fromOc: number, fromOr: number): { oc: number; or: number; valid: boolean } {
  field.objGhost.visible = false; // the plot ghost and the object ghost are exclusive
  field.footprintGrid.visible = false;
  const { oc, or } = field.originFor(col, row);
  const valid = field.canMovePlotTo(fromOc, fromOr, oc, or);
  const c = field.plotCenterOf(oc, or);
  field.cursor.position.set(c.x, c.y);
  field.cursorGreen.visible = valid;
  field.cursorRed.visible = !valid;
  field.cursorLabel.visible = true;
  field.cursorLabel.text = tr("Move");
  field.cursor.visible = true;
  return { oc, or, valid };
}

/** Draw a multi-plot plow preview. Invalid plots remain visible in red and are
 * skipped when the caller commits. Touch selections also expose four handles. */
export function setTillSelection(field: Field, targets: readonly (TillTarget & { valid: boolean })[], showHandles: boolean) {
  field.cursor.visible = false;
  field.tillSelection.clear();
  field.tillSelectionHandles.clear();
  if (!targets.length) {
    field.tillSelectionLayer.visible = false;
    return;
  }
  const w = PLOT * HW;
  const h = PLOT * HH;
  for (const target of targets) {
    const c = field.plotCenterOf(target.oc, target.or);
    const color = target.valid ? 0x8df25a : 0xff5a5a;
    field.tillSelection.moveTo(c.x, c.y - h).lineTo(c.x + w, c.y)
      .lineTo(c.x, c.y + h).lineTo(c.x - w, c.y).lineTo(c.x, c.y - h)
      .fill({ color, alpha: 0.2 }).stroke({ width: 3, color, alpha: 0.95 });
  }
  if (showHandles) {
    const minOc = Math.min(...targets.map((t) => t.oc));
    const maxOc = Math.max(...targets.map((t) => t.oc));
    const minOr = Math.min(...targets.map((t) => t.or));
    const maxOr = Math.max(...targets.map((t) => t.or));
    const a = gridToScreen(minOc, minOr);
    const b = gridToScreen(maxOc + PLOT, minOr);
    const c = gridToScreen(maxOc + PLOT, maxOr + PLOT);
    const d = gridToScreen(minOc, maxOr + PLOT);
    const center = { x: (a.x + b.x + c.x + d.x) / 4, y: (a.y + b.y + c.y + d.y) / 4 };
    const sides: [TillHandleDirection, { x: number; y: number }, { x: number; y: number }][] = [
      ["row-", a, b], ["col+", b, c], ["row+", c, d], ["col-", d, a],
    ];
    for (const [direction, start, end] of sides) {
      const edge = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      const tx = end.x - start.x, ty = end.y - start.y;
      const length = Math.hypot(tx, ty);
      let ux = ty / length, uy = -tx / length;
      // Pick the perpendicular that points away from the selection's center.
      if (ux * (edge.x - center.x) + uy * (edge.y - center.y) < 0) {
        ux = -ux;
        uy = -uy;
      }
      const x = edge.x + ux * 30;
      const y = edge.y + uy * 30;
      const px = -uy, py = ux;
      field.tillSelectionHandles.set(direction, { x, y });
      field.tillSelection.circle(x, y, 18).fill({ color: 0x173510, alpha: 0.92 })
        .stroke({ width: 3, color: 0x8df25a, alpha: 0.95 });
      field.tillSelection.moveTo(x + ux * 10, y + uy * 10)
        .lineTo(x - ux * 7 + px * 8, y - uy * 7 + py * 8)
        .lineTo(x - ux * 7 - px * 8, y - uy * 7 - py * 8)
        .closePath().fill({ color: 0x8df25a });
    }
  }
  field.tillSelectionLayer.visible = true;
}

export function clearTillSelection(field: Field) {
  field.tillSelection.clear();
  field.tillSelectionHandles.clear();
  field.tillSelectionLayer.visible = false;
}

export function tillHandleAt(field: Field, x: number, y: number, radius: number): TillHandleDirection | null {
  for (const [direction, point] of field.tillSelectionHandles)
    if (Math.hypot(x - point.x, y - point.y) <= radius) return direction;
  return null;
}

export function objectHighlightArea(field: Field, id: string): { x: number; y: number; tiles: number } | null {
  const o = field.objects.get(id);
  if (!o) return null;
  const tiles = Math.max(o.def.tileW, o.def.tileH);
  const fp = objectFootprint(o.def, o.flipped);
  const base = field.footprintAnchor(o.oc, o.or, fp.w, fp.h);
  return { x: base.x, y: base.y - tiles * HH, tiles };
}

export function setObjectHighlight(field: Field, id: string | null, wash: number = OBJECT_WASH_REMOVE) {
  if (id === field.highlightedObj && wash === field.highlightWash) return;
  const applyWash = (obj: FarmObject | undefined, wash: number) => {
    if (!obj) return;
    const tint = multiplyObjectTint(objectTint(obj.def.color), wash);
    for (const sprite of [obj.sprite, obj.backSprite]) {
      if (sprite) sprite.tint = tint;
    }
    for (const child of obj.frontOverlay?.children ?? []) {
      if (child instanceof Sprite) child.tint = tint;
    }
  };
  applyWash(field.highlightedObj ? field.objects.get(field.highlightedObj) : undefined, 0xffffff);
  field.highlightedObj = id;
  field.highlightWash = wash;
  applyWash(id ? field.objects.get(id) : undefined, wash);
}

export function setObjectCursor(field: Field, def: PlaceableDef, col: number, row: number, ignoreId?: string, turn = 0): { oc: number; or: number; valid: boolean } {
  turn = normalizeTurn(def, turn);
  const flipped = turnFlip(def, turn);
  const { oc, or } = field.resolveObjectOrigin(def, col, row, flipped);
  const valid = field.canPlaceObject(oc, or, def, ignoreId, flipped);
  field.cursorGreen.visible = false;
  field.cursorRed.visible = false;
  field.cursorLabel.visible = false;
  field.cursor.position.set(0, 0); // ghost positions are world-space
  // The ghost previews the corner it would actually lay, not just a mirrored one.
  field.objGhost.texture = field.assets.objects[turnArt(def, turn).sprite]
    ?? field.assets.objects[def.sprite] ?? Texture.EMPTY;
  field.ghostTurnIndex = turn;
  const s = objectScale(field);
  field.objGhost.scale.set(flipped ? -s : s, s); // preview the chosen orientation
  const fp = objectFootprint(def, flipped);
  const a = field.footprintAnchor(oc, or, fp.w, fp.h);
  const off = flatTileOffset(field, def, oc, or, flipped, turn);
  field.ghostDef = def;
  field.ghostTile = { col, row };
  field.ghostIgnoreId = ignoreId;
  field.objGhost.position.set(a.x + off.dx, objectRenderY(field, def, a.y) + off.dy);
  field.objGhost.alpha = 0.6;
  field.objGhost.tint = multiplyObjectTint(
    objectTint(def.color),
    valid ? 0x9cffa0 : 0xff8a8a,
  );
  field.objGhost.visible = true;
  drawFootprintGrid(field, def, flipped, oc, or, ignoreId);
  field.cursor.visible = true;
  return { oc, or, valid };
}

/** One diamond per tile the object would block (its placement bounds, the same tiles
 *  canPlaceObject tests): green where the tile is free, red where something already
 *  stands or the tile is off the farm. */
export function drawFootprintGrid(field: Field, def: PlaceableDef, flipped: boolean, oc: number, or: number, ignoreId?: string) {
  const g = field.footprintGrid;
  g.clear();
  const place = field.placementBounds(def, flipped, oc, or);
  for (let r = place.or; r < place.or + place.h; r++) {
    for (let c = place.oc; c < place.oc + place.w; c++) {
      const free = c >= 0 && r >= 0 && c < field.w && r < field.h && !field.tileOccupied(c, r, ignoreId);
      const color = free ? 0x8df25a : 0xff5a5a;
      const p = tileCenter(c, r);
      g.poly([p.x, p.y - HH, p.x + HW, p.y, p.x, p.y + HH, p.x - HW, p.y])
        .fill({ color, alpha: 0.28 })
        .stroke({ width: 2, color, alpha: 0.9 });
    }
  }
  g.visible = true;
}

export function setGhostTurn(field: Field, turn: number) {
  field.ghostTurnIndex = turn;
  const def = field.ghostDef;
  if (!def || !field.ghostTile) {
    const s = objectScale(field);
    field.objGhost.scale.x = turn === 1 ? -s : s;
    return;
  }
  setObjectCursor(field, def, field.ghostTile.col, field.ghostTile.row, field.ghostIgnoreId, turn);
}

export function hideObjectCursor(field: Field) {
  field.objGhost.visible = false;
  field.footprintGrid.visible = false;
}
