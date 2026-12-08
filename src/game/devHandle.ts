// The DEV-only window.ZF handle: live game state plus test helpers (instant raids,
// boost grants, zombie spawning). Vite drops it from production builds.

import { Application, Container, type Renderer, type ContainerChild } from "pixi.js";
import { ensureObjectTextures, PlaceableDef, BoostDef, type GameAssets } from "../assets";
import { Field, CARROT, CropConfig } from "../Field";
import { Actor } from "../Actor";
import { WalkController } from "../WalkController";
import { ZombieField } from "../zombie/ZombieField";
import { isCombinePromotion } from "../zombie/combineSpecies";
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { JobSystem } from "../JobSystem";
import { AudioManager } from "../audio";
import { SaveManager } from "../save/SaveManager";
import { QuestBus, QuestEvent } from "../quest/events";
import { QuestSystem } from "../quest/QuestSystem";
import { PeriodicQuestSystem } from "../quest/periodic/PeriodicQuestSystem";
import { RaidManager } from "../raid/RaidManager";
import { screenToGrid } from "../iso";
import { TutorialController } from "../tutorial/TutorialController";
import { TutStep } from "../tutorial/steps";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface DevHandleDeps {
  readonly actor: Actor;
  readonly app: Application<Renderer>;
  readonly assets: GameAssets;
  readonly audio: AudioManager;
  readonly boostCatalog: Map<string, BoostDef>;
  readonly catalog: Map<string, CropConfig>;
  readonly clampCamera: () => void;
  readonly combinedPotSubjects: (pot: { keyA: string; keyB: string; maskA: number; maskB: number; }) => { subject: string; aliases: string[]; };
  readonly field: Field;
  readonly hud: Hud;
  readonly jobs: JobSystem;
  readonly periodicQuests: PeriodicQuestSystem;
  readonly placeCatalog: Map<string, PlaceableDef>;
  readonly questBus: QuestBus;
  readonly quests: QuestSystem;
  readonly raids: RaidManager;
  readonly saveManager: SaveManager;
  readonly state: GameState;
  readonly syncWorldToFarm: () => void;
  readonly tutorial: TutorialController;
  readonly unitSubjectAliasesOf: (unit: { getData(): { key: string; mutation: number; }; } | { key: string; mutation: number; } | null | undefined) => readonly string[];
  readonly walk: WalkController;
  readonly world: Container<ContainerChild>;
  readonly zombies: ZombieField;
}

export function createDevHandle(deps: DevHandleDeps) {

  // Live game-state handle + mutation helpers for local testing (instant raids,
  // boost grants, zombie spawning, placement, combine, raid wins). DEV BUILDS
  // ONLY: `import.meta.env.DEV` is statically false in production, so Vite
  // tree-shakes this entire object — and the helpers it closes over — out of the
  // shipped bundle. It was never a security boundary (a determined player can edit
  // browser state regardless), but it must not be handed to every player. Real
  // integrity comes from server-side validation/authority.
  if (import.meta.env.DEV) (window as any).ZF = { app: deps.app, world: deps.world, field: deps.field, actor: deps.actor, walk: deps.walk, zombies: deps.zombies, state: deps.state, hud: deps.hud, jobs: deps.jobs, audio: deps.audio, save: deps.saveManager, quests: deps.quests, questBus: deps.questBus, periodicQuests: deps.periodicQuests, raids: deps.raids, screenToGrid, CARROT,
    placeables: deps.placeCatalog,
    boosts: deps.boostCatalog,
    // Seed/zombie-crop configs by key, so a test can plant one without the menu.
    crops: deps.catalog,
    // Instantly resolve a raid for testing (e.g. ZF.runRaid(1) with 8+ zombies).
    runRaid: (id: number) => deps.raids.start(id, deps.raids.partyView().defaultSelectedIds),
    // Grant a boost for testing (e.g. ZF.giveBoost("instaGrow", 3)).
    giveBoost: (key: string, n = 1) => deps.state.addBoost(key, n),
    // Mark a tier boss beaten so its abilities unlock across the roster.
    winRaid: (tier: number) => deps.state.completeRaid(String(tier)),
    // Grow the farm as the Farm Size upgrade does, so the surroundings (backdrop,
    // camera bounds, scenery ring, and the road laid across it) rebuild for the new
    // size. The ring's extents are derived from those bounds, so this is the only
    // honest way to check them at 40/50/60/70 without buying four upgrades.
    growFarm: (size: number) => {
      deps.field.resizeAuthoritative(size, size);
      deps.syncWorldToFarm();
      deps.clampCamera();
      return { w: deps.field.w, h: deps.field.h };
    },
    // Debug: place a catalog object by key (loads its texture first).
    place: async (key: string, oc: number, or: number) => {
      const def = deps.placeCatalog.get(key);
      if (!def) return null;
      await ensureObjectTextures(deps.assets, def);
      return deps.field.placeObject(def, oc, or);
    },
    // Debug: spawn a zombie of `key` carrying mutation mask `mask` (bit OR), for
    // testing mutation rendering. e.g. ZF.spawnMutant("ZombieActorRegularTier1", 2|64).
    spawnMutant: (key: string, mask: number) =>
      deps.zombies.spawn(key, deps.walk.tile.col, deps.walk.tile.row, mask),
    // Zombie Pot: start combining two owned zombies by id (needs a placed Zombie
    // Pot). e.g. ZF.combine("z1","z2"). Returns whether it started.
    combine: (idA: string, idB: string) => {
      return deps.zombies.combine(idA, idB);
    },
    // Collect a finished combine beside the Pot (or into storage if capped).
    collectCombine: () => {
      const pending = deps.zombies.combinePot.pending;
      const combined = pending ? deps.combinedPotSubjects(pending) : null;
      const at = deps.zombies.objectArrivalTile(deps.field.zombiePotId());
      const z = deps.zombies.collectCombine(at.col, at.row);
      if (z) {
        if (combined?.subject) {
          deps.questBus.post(QuestEvent.CombinerCombined, combined.subject, 1, combined.aliases);
        }
        deps.questBus.post(QuestEvent.CombinerCollected, z.typeName, 1, deps.unitSubjectAliasesOf(z));
        if (!pending || isCombinePromotion(z.key, pending.keyA, pending.keyB)) {
          deps.questBus.post(QuestEvent.CombinerHarvested, z.typeName, 1, deps.unitSubjectAliasesOf(z));
        }
      }
      return z;
    },
    // Inspect the running combine: { busy, ready, remainingMs, pending }.
    potStatus: () => ({
      busy: deps.zombies.combinePot.busy,
      ready: deps.zombies.combineReady,
      remainingMs: deps.zombies.combinePot.remainingMs(),
      pending: deps.zombies.combinePot.pending,
    }),
    // Guided tutorial: the controller + dev controls.
    tutorial: deps.tutorial,
    tut: {
      start: () => deps.tutorial.restart(),
      goto: (n: number) => deps.tutorial.jumpTo(n as TutStep),
      reset: () => deps.tutorial.clearPersisted(),
      steps: TutStep,
    } };
}
