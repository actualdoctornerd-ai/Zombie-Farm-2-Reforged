// The Zombie Pot's HUD handlers: its status, insta-grow, combining two zombies and
// collecting the result.
import { msg as trMsg, t as tr } from "../i18n";
import { PlaceableDef, BoostDef } from "../assets";
import { Field } from "../Field";
import { ZombieField } from "../zombie/ZombieField";
import { POT_DURATION_MS } from "../zombie/ZombiePot";
import { isCombinePromotion } from "../zombie/combineSpecies";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import { EconomyClient } from "../net/economy";
import { QuestBus, QuestEvent } from "../quest/events";
import { tileCenter } from "../iso";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface ZombiePotHooksDeps {
  readonly activePotId: string | null;
  readonly audio: AudioManager;
  readonly combinedPotSubjects: (pot: { keyA: string; keyB: string; maskA: number; maskB: number; }) => { subject: string; aliases: string[]; };
  readonly economy: EconomyClient | null;
  readonly field: Field;
  readonly floatText: (x: number, y: number, msg: string, delay?: number) => void;
  readonly growBoostDef: () => BoostDef | null;
  readonly hud: Hud;
  readonly onlineGameplayBlocked: () => boolean;
  readonly openObjectActionsFor: (oid: string, def: PlaceableDef) => void;
  readonly questBus: QuestBus;
  readonly saveManager: SaveManager;
  readonly state: GameState;
  readonly unitSubjectAliasesOf: (unit: { getData(): { key: string; mutation: number; }; } | { key: string; mutation: number; } | null | undefined) => readonly string[];
  readonly zombies: ZombieField;
}

export function createZombiePotHooks(deps: ZombiePotHooksDeps) {

  // ---- Zombie Pot (combiner) ----
  const potBaseMs = () => POT_DURATION_MS;
  deps.hud.getPotStatus = () => {
    const pot = deps.activePotId ? deps.zombies.potFor(deps.activePotId) : deps.zombies.combinePot;
    return {
      busy: pot.busy,
      ready: pot.ready,
      remainingMs: pot.remainingMs(),
      totalMs: pot.totalMs(),
      monolith: deps.field.hasCombineMonolith(), // Clay Monolith speeds the pot timer
      canCollect: deps.zombies.canAdd(),
      // The Pot can hand the child straight to the Mausoleum, so a full farm no
      // longer strands a finished combine.
      canStore: deps.zombies.canStoreCombine(),
      pending: pot.pending
        ? {
            keyA: pot.pending.keyA, keyB: pot.pending.keyB,
            maskA: pot.pending.maskA, maskB: pot.pending.maskB,
            colorA: pot.pending.colorA, colorB: pot.pending.colorB,
          }
        : null,
      // Only set once the combine is done: the panel then shows the finished
      // zombie in place of the two parents until it is collected.
      result: deps.zombies.combinePreview(deps.activePotId ?? undefined),
    };
  };
  // The Zombie Pot panel's own Insta-Grow. Deliberately the SAME steps the tool takes
  // when you tap the building (see tryInstaGrow): finish the job, spend the use through
  // the server when online, play the cue, save. Nothing is spent unless the pot really
  // had a running combine to finish.
  deps.hud.onPotInstaGrow = () => {
    if (deps.onlineGameplayBlocked()) return false;
    const def = deps.growBoostDef();
    if (!def || deps.state.boostCount(def.key) <= 0) return false;
    const potId = deps.activePotId ?? deps.field.zombiePotId();
    if (!potId || !deps.zombies.finishCombineNow(potId)) return false;
    if (deps.state.onInventory) {
      deps.state.onInventory({ type: "use", key: def.key, target: "zombie_pot" }, { count: -1 });
    } else deps.state.useBoost(def.key);
    deps.audio.play("instaGrow");
    const point = deps.field.objectWorkPoint(potId);
    if (point) deps.floatText(point.x, point.y - 48, tr("Ready!"));
    deps.saveManager.save();
    return true;
  };
  // Reach the ordinary Move / Rotate / Store sheet for the Pot the panel is open on.
  // Tapping a Pot opens the combiner, so without this the building itself could only
  // be moved with the Move tool and could never be shelved at all.
  deps.hud.onPotObjectOptions = () => {
    const potId = deps.activePotId ?? deps.field.zombiePotId();
    const def = potId ? deps.field.objectDefOf(potId) : null;
    if (potId && def) deps.openObjectActionsFor(potId, def);
  };
  deps.hud.onCombine = async (idA, idB) => {
    if (deps.onlineGameplayBlocked()) return false;
    if (!deps.activePotId) return false;
    try { if (deps.economy) [idA, idB] = await deps.economy.settleUnitIds([idA, idB]); }
    catch { deps.hud.showToast(tr("Could not confirm those zombies. Please reconnect.")); return false; }
    const ok = deps.zombies.combine(idA, idB, potBaseMs(), deps.activePotId);
    if (ok) {
      deps.saveManager.flushCritical();
    }
    return ok;
  };
  deps.hud.onCollectCombine = async (stored) => {
    if (deps.onlineGameplayBlocked()) return null;
    if (!deps.activePotId) return null;
    const targetPotId = deps.activePotId;
    const pending = deps.zombies.potFor(targetPotId).pending;
    const combined = pending ? deps.combinedPotSubjects(pending) : null;
    // The child climbs out of the POT it was brewed in, not out of the farmer.
    const at = deps.zombies.objectArrivalTile(targetPotId);
    const z = deps.zombies.collectCombine(at.col, at.row, targetPotId, { stored });
    if (z) {
      if (combined?.subject) {
        deps.questBus.post(QuestEvent.CombinerCombined, combined.subject, 1, combined.aliases);
      }
      // Fires for every collection — promotion or not, farm or Mausoleum — so a
      // "collect N from the Pot" objective counts what its wording says.
      deps.questBus.post(QuestEvent.CombinerCollected, z.typeName, 1, deps.unitSubjectAliasesOf(z));
      // Only a species neither parent was counts as "combined for" — see
      // isCombinePromotion. A job with no snapshot to compare against keeps the
      // old unconditional behavior rather than silently losing quest progress.
      if (!pending || isCombinePromotion(z.key, pending.keyA, pending.keyB)) {
        deps.questBus.post(QuestEvent.CombinerHarvested, z.typeName, 1, deps.unitSubjectAliasesOf(z));
      }
      const c = tileCenter(z.col, z.row);
      deps.floatText(c.x, c.y, z.mutation ? trMsg`${z.name}!` : z.name);
      // No toast naming the result: the Pot's ready view already shows the finished
      // zombie — portrait, name and inherited mutations — before it is collected.
      try { await deps.economy?.settleBeforeDependency(); }
      catch { deps.hud.showToast(tr("The combine result is waiting for the server to reconnect.")); }
      deps.zombies.confirmCombineCollection(targetPotId);
      deps.saveManager.flushCritical();
    } else if (deps.zombies.combineReadyFor(targetPotId) &&
               (stored ? deps.zombies.canStoreCombine() : deps.zombies.canAdd())) {
      // The job is still ready and the chosen destination has room, so this was not the
      // ordinary "wait for a slot" refusal — the collection could not be handed to the
      // server (or its species no longer resolves). collectCombine has already put the
      // job back; say so rather than letting the button appear dead.
      deps.hud.showToast(tr("That combine could not be confirmed just now — it is still in the Pot. Try again in a moment."));
    }
    return z ? z.name : null;
  };
}
