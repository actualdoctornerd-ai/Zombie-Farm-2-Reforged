// The right-click tool wheel on the farm: its items and opening it.

import { Application, type Renderer } from "pixi.js";
import { PlaceableDef } from "../assets";
import { Hud, type Mode } from "../hud";
import { AudioManager } from "../audio";
import { getRightClickMode } from "../prefs";
import { TutorialController } from "../tutorial/TutorialController";
import { isTouchPointer } from "../touchInput";
import { installGhostClickGuard } from "../ghostClick";
import {
  openToolWheel, heldObjectName, rotateRowFor,
  type ToolWheelHandle, type ToolWheelItem,
} from "../ui/toolWheel";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface ToolWheelDeps {
  readonly app: Application<Renderer>;
  readonly audio: AudioManager;
  readonly carrying: { id: string; def: PlaceableDef; turn: number } | null;
  readonly hud: Hud;
  readonly pressPointerType: string;
  readonly raidActive: boolean;
  readonly rotateCurrent: () => void;
  readonly tutorial: TutorialController;
  readonly visiting: boolean;
}

export function createToolWheel(deps: ToolWheelDeps) {

  // Right-click anywhere on the farm opens the tool menu (and suppresses the
  // browser menu). It opens on Select, so the old right-click-to-cancel reflex is
  // still one Enter away; the wheel scrolls to anything else.
  let toolWheel: ToolWheelHandle | null = null;
  const closeToolWheel = () => { toolWheel?.close(); toolWheel = null; };
  // Equip a tool without the toolbar's toggle behaviour: choosing the tool you are
  // already holding, from a menu, must keep it — not silently unequip it.
  const equipTool = (m: Mode) => { if (deps.hud.mode !== m) deps.hud.setMode(m); };
  const toolWheelItems = (): ToolWheelItem[] => {
    // The rotate row is context-sensitive here for the same reason the toolbar button
    // and the 3 key are: with something in hand, all three turn THAT. See rotateRowFor.
    const held = heldObjectName(deps.hud.mode, deps.hud.placing?.name, deps.carrying?.def.name);
    const rotate = rotateRowFor(held);
    const rotateRow: ToolWheelItem = held
      ? { ...rotate, icon: "button_rotate.png", hint: "3", onPick: () => deps.rotateCurrent() }
      : { ...rotate, icon: "button_rotate.png", hint: "3",
          active: deps.hud.mode === "rotate", onPick: () => equipTool("rotate") };
    return [
      { id: "walk", label: "Select", icon: "button_multitool.png", hint: "1",
        active: deps.hud.mode === "walk", onPick: () => equipTool("walk") },
      { id: "move", label: "Move", icon: "button_move.png", hint: "2",
        active: deps.hud.mode === "move", onPick: () => equipTool("move") },
      rotateRow,
      { id: "till", label: "Plow", icon: "button_plow.png", hint: "4",
        active: deps.hud.mode === "till", onPick: () => equipTool("till") },
      { id: "remove", label: "Remove", icon: "button_sell.png", hint: "5",
        active: deps.hud.mode === "remove", onPick: () => equipTool("remove") },
      { id: "store", label: "Store", icon: "button_storage.png", hint: "6",
        active: deps.hud.mode === "store", onPick: () => equipTool("store") },
      { id: "plant", label: "Plant…", icon: "button_plant.png", hint: "P",
        active: deps.hud.mode === "plant",
        onPick: () => deps.hud.openPlantMenu((cfg) => deps.hud.setPlanting(cfg)) },
    ];
  };
  // A tap that opens a panel must not also click what the panel put under the finger.
  installGhostClickGuard(deps.app.canvas);
  deps.app.canvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (deps.tutorial.active || deps.visiting || deps.raidActive) return;
    // Touch long-press already means "inspect"; a phone gets the × cancel button
    // instead, so never let a synthesized contextmenu open the menu there.
    if (isTouchPointer(deps.pressPointerType)) return;
    if (toolWheel) { closeToolWheel(); return; }
    // Settings → Controls picks what right-click means: the tool menu (default) or
    // the older reflex of jumping straight back to the Select tool. Read per event
    // so a change in Settings applies to the very next right-click. A panel standing
    // over the farm closes first in either mode.
    if (getRightClickMode() === "select") { deps.hud.cancelFromRightClick(); return; }
    if (deps.hud.closeTopOverlay()) return;
    toolWheel = openToolWheel(deps.hud.el, {
      x: e.clientX, y: e.clientY, items: toolWheelItems(),
      onSound: () => deps.audio.play("menuClick"),
      onClose: () => { toolWheel = null; },
    });
  });
}
