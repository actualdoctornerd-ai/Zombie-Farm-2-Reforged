// Night lighting: the dark mask with its carved lights, the farmer's lantern, and
// the day/night mode the HUD sets.

import { Application, Container, type Renderer, type ContainerChild } from "pixi.js";
import { Field } from "../Field";
import { Actor } from "../Actor";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { NightLayer, makeLight } from "../lighting";
import { setDayNightMode, isLocalNight, type DayNightMode, setFarmerLantern, setFarmerLanternTap } from "../prefs";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface NightLightingDeps {
  readonly actor: Actor;
  readonly app: Application<Renderer>;
  dayNightMode: DayNightMode;
  readonly dressBackdrop: () => void;
  readonly duskShown: boolean;
  readonly field: Field;
  readonly hud: Hud;
  isNight: boolean;
  lanternOn: boolean;
  lanternTapEnabled: boolean;
  readonly sceneryLights: Container<ContainerChild>;
  readonly state: GameState;
  readonly wantDusk: () => boolean;
  readonly world: Container<ContainerChild>;
}

export function createNightLighting(deps: NightLightingDeps) {
  // Selling or shelving a statue must not take its occupant with it.
  deps.field.onMemorialReleased = (fallen) => deps.state.releaseFallen(fallen);

  // Night lighting layer: a dark mask with the lights erased out of it (revealing
  // the daytime scene under each light — never a glare), above the farm/entities
  // but below the job labels & cursor (UI stays readable). Toggled from the HUD's
  // Developer menu for now (a real day/night cycle comes later).
  const night = new NightLayer();
  night.lights.addChild(deps.field.objectLights); // glowing objects' lights
  night.lights.addChild(deps.sceneryLights); // and the surroundings' own street lamps
  // Farmer lantern: two point lights (ZF2 addPlayerLight: radius 200 & 350, white).
  // Alpha here = how strongly the light carves the darkness away (reveals daytime).
  const lanternInner = makeLight(200, 0xfff0c8, 1.0);
  const lanternOuter = makeLight(350, 0xffe6b0, 0.55);
  night.lights.addChild(lanternOuter, lanternInner);
  deps.world.addChild(night);
  const setNight = (on: boolean) => {
    // A browser may preserve the JS objects while discarding their GPU render
    // target in the background. Rebuild on an off->on transition so a cold night
    // load never inherits an empty light map.
    if (on && !deps.isNight) night.resetRenderTarget();
    deps.isNight = on;
    night.visible = on;
    deps.actor.setLanternVisible(on && deps.lanternOn);
    lanternInner.visible = on && deps.lanternOn;
    lanternOuter.visible = on && deps.lanternOn;
    // Leave the viewport FILLER (the area beyond the hills backdrop) at its daytime
    // colour in both modes — it's the exact mid-hill colour of the current skin's
    // backdrop (surroundings.ts `filler`). At night the NightLayer's dark overlay
    // covers the whole screen, so it darkens this filler by the SAME amount as the
    // hills; they read as one continuous surface instead of the hills floating over
    // a near-black void.
  };
  const syncEnvironment = () => {
    setNight(deps.dayNightMode === "night" || (deps.dayNightMode === "auto" && isLocalNight()));
    // The clock can cross into or out of the dusk window while the farm is open, so
    // the horizon is re-dressed here too rather than only when the skin changes.
    if (deps.wantDusk() !== deps.duskShown) deps.dressBackdrop();
  };
  deps.hud.getNight = () => deps.isNight;
  deps.hud.onSetNight = (on) => setNight(on); // retained for the developer menu
  /** Turn the farmer's lantern on/off. Re-runs setNight so the lamp sprite, the two
   *  point lights and the light map all change together on the same frame. */
  const setLantern = (on: boolean) => {
    if (on === deps.lanternOn) return;
    deps.lanternOn = on;
    setFarmerLantern(on);
    if (deps.isNight) night.resetRenderTarget(); // the carved holes just changed
    setNight(deps.isNight);
  };
  deps.hud.getFarmerLantern = () => deps.lanternOn;
  deps.hud.onSetFarmerLantern = setLantern;
  deps.hud.getFarmerLanternTap = () => deps.lanternTapEnabled;
  deps.hud.onSetFarmerLanternTap = (on) => {
    deps.lanternTapEnabled = on;
    setFarmerLanternTap(on);
  };
  deps.hud.getDayNightMode = () => deps.dayNightMode;
  deps.hud.onSetDayNightMode = (mode) => {
    deps.dayNightMode = mode;
    setDayNightMode(mode);
    syncEnvironment();
  };
  syncEnvironment();
  // Auto mode crosses the 7am/7pm boundary without requiring a reload.
  window.setInterval(() => {
    if (deps.dayNightMode === "auto") syncEnvironment();
  }, 60_000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      if (deps.isNight) night.resetRenderTarget();
      if (deps.dayNightMode === "auto") syncEnvironment();
    }
  });
  deps.app.canvas.addEventListener("webglcontextrestored", () => {
    night.resetRenderTarget();
    syncEnvironment();
  });

  return { night, lanternInner, lanternOuter, setNight, setLantern };
}
