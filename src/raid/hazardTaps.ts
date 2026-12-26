// How hard a rescue hazard is to tap apart, by what the player is tapping WITH.
//
// The Trapeze Artist, the Beach crab and the Mega-Robot's eyes are the hazards you beat with
// your finger rather than with your army. The authored numbers are a touch interaction —
// `damageSelf_100` with `tapDelay 0.25` between registered taps, i.e. four taps a second.
//
// A mouse is not a finger, and the difference is not a matter of taste:
//
//  - A finger taps a phone about four times a second, which is exactly what the authored
//    0.25 s gate is built around. A mouse goes two to three times faster, so at the same
//    gate MOST of a player's clicks land inside the cooldown and are thrown away. That is
//    the "there is a delay before my clicks register — one to three clicks, depending on
//    how fast I'm clicking" report: the faster you click, the more of them vanish.
//  - Seven deliberate mouse clicks per hazard, several hazards a fight, is simply a lot of
//    clicking for one rescue.
//
// So the mouse profile does two separate things: `damageScale` halves how many clicks a
// hazard COSTS, and `cooldownMs` makes sure the clicks the player makes are the ones that
// count. Touch keeps the authored values untouched.
//
// THE PROFILE IS A PROPERTY OF THE TAP, NOT OF THE FIGHT (ruleset 97). The server simulates
// these hazards and replays every tap on them, and it has no device to ask. So the hazard
// itself has one hit-point total everywhere, and each transcribed tap says whether it was a
// mouse (`mouse: true` on the replay input). Never read `isMobile()` anywhere a simulation
// is built: that would hand the two sides different fights.
import { isMobile } from "../platform";

export interface HazardTapProfile {
  /** Minimum gap before the next tap registers, in ms. */
  cooldownMs: number;
  /** Multiplier on what one tap takes off the hazard. */
  damageScale: number;
}

/** The authored interaction: `tapDelay 0.25`, one tap's worth of damage. */
export const TOUCH_TAPS: HazardTapProfile = { cooldownMs: 250, damageScale: 1 };

/** Mouse: half the clicks, and a gate under a fast clicker's own interval (~8/s) so the
 *  clicks they make all land instead of being eaten by the touch-paced cooldown. */
export const MOUSE_TAPS: HazardTapProfile = { cooldownMs: 120, damageScale: 2 };

export const hazardTapProfile = (mouse: boolean): HazardTapProfile => mouse ? MOUSE_TAPS : TOUCH_TAPS;

/** Whether this device's taps count as mouse clicks. For the live scene's tap handlers ONLY
 *  (see above): the answer travels to the server on the tap. */
export const tapsAreMouse = (): boolean => typeof window !== "undefined" && !isMobile();
