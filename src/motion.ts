// What this device animates: the live copy of the Performance switches in Settings.
//
// The switches are read by things that run every frame for every zombie, and a localStorage
// read is far too slow for that, so this module holds them in memory and writes through to
// prefs. Client-only, and purely visual: no simulation, job or server code may read it.
import {
  getBattleAnimations, getFarmAnimations, setBattleAnimations, setFarmAnimations,
} from "./prefs";

export const motion = {
  /** Idle zombies and pets move about, decorations run, harvests throw their icons. */
  farm: getFarmAnimations(),
  /** Invasion particles, screen shake and idle swaying. Attacks and wind-ups always show. */
  battle: getBattleAnimations(),
};

export function setFarmMotion(on: boolean): void {
  motion.farm = on;
  setFarmAnimations(on);
}

export function setBattleMotion(on: boolean): void {
  motion.battle = on;
  setBattleAnimations(on);
}
