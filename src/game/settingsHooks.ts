// The Settings menu's live display options: night lighting, the farm background, zombie
// appearance, and the raid boost counts the pickers show.
import type { Application, Renderer } from "pixi.js";
import { ZombieField } from "../zombie/ZombieField";
import { Hud } from "../hud";
import { SaveManager } from "../save/SaveManager";
import { setFarmBackground, setFrameRate, type FarmBackground, zombieAppearancePrefs, setZombieBodyColorMode, setShowZombieMutations } from "../prefs";
import type { RaidManager } from "../raid/RaidManager";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface SettingsHooksDeps {
  readonly app: Application<Renderer>;
  readonly buildFoliage: () => void;
  displayedFarmBackground: FarmBackground;
  readonly hud: Hud;
  readonly isNight: boolean;
  readonly raids: RaidManager;
  readonly saveManager: SaveManager;
  readonly setNight: (on: boolean) => void;
  readonly zombies: ZombieField;
}

export function createSettingsHooks(deps: SettingsHooksDeps) {

  // Night lighting toggle (Developer menu). Was the N key; now driven from the HUD.
  deps.hud.getNight = () => deps.isNight;
  deps.hud.onSetNight = (on) => deps.setNight(on);

  // Frame rate (Settings): the ticker takes the new cap from its next frame.
  deps.hud.onSetFrameRate = (rate) => {
    setFrameRate(rate);
    deps.app.ticker.maxFPS = Number(rate);
  };

  // Farm Background picker (Settings): re-seed & rebuild the foliage ring live at
  // the new density — no reload, same spirit as the night toggle.
  deps.hud.getFarmBackground = () => deps.displayedFarmBackground;
  deps.hud.onSetFarmBackground = (bg) => {
    deps.displayedFarmBackground = bg;
    setFarmBackground(bg);
    deps.buildFoliage();
    deps.saveManager.save();
  };

  // Zombie appearance (Settings): both toggles are device-local display choices, so
  // they are persisted to prefs and applied live. The farm's standing zombies are
  // reassembled here; portraits re-render on demand because MutationPortraits keys its
  // cache by the appearance it draws, and raid actors are built fresh on entry.
  deps.hud.getZombieAppearance = () => zombieAppearancePrefs();
  deps.hud.onSetZombieAppearance = (prefs) => {
    setZombieBodyColorMode(prefs.bodyColor);
    setShowZombieMutations(prefs.showMutations);
    deps.zombies.refreshAppearance();
  };
  // Per-zombie mutation toggles (the eye badges on a zombie's card) land the same
  // way: the choice is already persisted, so all that is left is to reassemble the
  // standing rigs. Portraits re-render on demand and raid actors are built fresh
  // on entry, exactly as with the Settings switches above.
  deps.hud.onZombieAppearanceChanged = () => deps.zombies.refreshAppearance();

  deps.hud.getRaidBoosts = (raidId) => ({
    concentration: deps.raids.concentrationCount(),
    dice: deps.raids.diceCount(),
    maxDice: deps.raids.maxDiceFor(raidId),
    brainTickets: deps.raids.brainTicketCount(),
  });
  // The Epic Boss picker's one consumable — same stock, read through the same manager.
  deps.hud.getEpicBossConcentration = () => deps.raids.concentrationCount();
}
