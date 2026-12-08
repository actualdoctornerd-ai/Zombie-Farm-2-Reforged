// The level-up popup: what each new level unlocks, queued while a raid or dialog is up.
import { zombiePortrait, objectTint, type GameAssets } from "../assets";
import { effectiveUnlockLevel } from "../raid/practice";
import { GameState } from "../GameState";
import { Hud, LevelUpUnlock } from "../hud";
import { AudioManager } from "../audio";
import { BASE } from "../base";
import { timUnlockNoticesFor } from "../tutorial/unlockNotices";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface LevelUpsDeps {
  readonly assets: GameAssets;
  readonly audio: AudioManager;
  readonly hud: Hud;
  readonly onlineFarm: boolean;
  pendingLevelUp: { from: number; to: number } | null;
  readonly raidActive: boolean;
  readonly state: GameState;
}

export function createLevelUps(deps: LevelUpsDeps) {
  deps.hud.setBoosts(deps.assets.boosts);

  // Level-up popup: gather everything the new level(s) opened up — invasions,
  // market items, boosts — and show the celebratory unlock screen.
  const raidImg = (f: string) => `${BASE}assets/raids/images/${f}`;
  const presentLevelUp = (from: number, to: number) => {
    const unlocks: LevelUpUnlock[] = [];
    for (const r of deps.assets.raids) {
      const unlockAt = effectiveUnlockLevel(r);
      if (unlockAt > from && unlockAt <= to) {
        const f = r.bossPortrait || r.enemyIcon;
        unlocks.push({ icon: f ? raidImg(f) : "", name: r.name, kind: "Invasion" });
      }
    }
    for (const o of deps.assets.placeables) {
      if (o.level > from && o.level <= to)
        unlocks.push({
          icon: `${BASE}assets/objects/${o.sprite}`, tint: objectTint(o.color),
          name: o.name, kind: "Item",
        });
    }
    for (const b of deps.assets.boosts) {
      if (b.level > from && b.level <= to)
        unlocks.push({ icon: `${BASE}assets/boosts/${b.icon}`, name: b.name, kind: "Boost" });
    }
    if (from < 20 && to >= 20) {
      unlocks.push({
        icon: zombiePortrait("ZombieActorZomBetty"),
        name: "Special zombies can now be purchased on the Black Market",
        kind: "Black Market",
      });
    }
    // Levels that open a whole SYSTEM (the Zombie Pot, daily quests, the Black
    // Market) get a Tim Buckwheat explanation once the celebration is dismissed —
    // the popup lists what appeared; Tim says what it means. Chained off onClose
    // so he never covers the popup, and sequentially so two crossings in one jump
    // cannot stack two Tims (showTimNotice replaces rather than stacks).
    const timNotices = timUnlockNoticesFor(from, to, deps.onlineFarm);
    deps.hud.openLevelUp(
      { level: to, unlocks },
      timNotices.length
        ? () => {
            void (async () => {
              for (const message of timNotices) await deps.hud.timSays(message, "Got it!");
            })();
          }
        : undefined
    );
    deps.audio.play("levelUp");
  };
  deps.state.onLevelUpCb = (from, to) => {
    if (deps.raidActive) {
      deps.pendingLevelUp = deps.pendingLevelUp
        ? { from: Math.min(deps.pendingLevelUp.from, from), to: Math.max(deps.pendingLevelUp.to, to) }
        : { from, to };
      return;
    }
    presentLevelUp(from, to);
  };

  return { presentLevelUp };
}
