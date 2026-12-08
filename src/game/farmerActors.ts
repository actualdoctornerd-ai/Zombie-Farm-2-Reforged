// The farmer and the pets on the farm: the farmer's look and walking speed, the
// active pet that follows the farmer, and the pets standing in Pet Pens.
import { Field } from "../Field";
import { Actor } from "../Actor";
import { PetActor } from "../PetActor";
import { WalkController } from "../WalkController";
import { GameState } from "../GameState";
import { PETS_PER_PEN } from "../net/protocol";
import type { GameAssets } from "../assets";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface FarmerActorsDeps {
  readonly assets: GameAssets;
  readonly field: Field;
  penPetActors: { pet: PetActor; pen: number }[];
  petActor: PetActor | null;
  readonly state: GameState;
}

export function createFarmerActors(deps: FarmerActorsDeps) {

  const actor = new Actor(deps.assets);
  deps.field.entityLayer.addChild(actor.container);
  let appliedHead = -1;
  let appliedBody = -1;
  const applyFarmerAppearance = () => {
    if (appliedHead === deps.state.farmerHeadId && appliedBody === deps.state.farmerBodyId) return;
    const head = deps.assets.farmer.heads.find((part) => part.id === deps.state.farmerHeadId);
    const body = deps.assets.farmer.bodies.find((part) => part.id === deps.state.farmerBodyId);
    if (!head || !body) return;
    actor.setAppearance(head.part, body.id);
    appliedHead = head.id;
    appliedBody = body.id;
  };
  deps.state.onChange(applyFarmerAppearance);
  applyFarmerAppearance();
  let appliedPet: string | null | undefined;
  let petLoadGeneration = 0;
  const applyActivePet = () => {
    if (appliedPet === deps.state.activePet) return;
    appliedPet = deps.state.activePet;
    const generation = ++petLoadGeneration;
    deps.petActor?.destroy();
    deps.petActor = null;
    if (!deps.state.activePet) return;
    const def = deps.assets.pets.pets.find((pet) => pet.key === deps.state.activePet);
    if (!def) return;
    void PetActor.load(def).then((loaded) => {
      if (generation !== petLoadGeneration || deps.state.activePet !== def.key) {
        loaded.destroy();
        return;
      }
      deps.petActor = loaded;
      deps.field.entityLayer.addChild(loaded.container);
      loaded.update(0, actor.container.x, actor.container.y);
    }).catch((error) => console.warn(`[pet] failed to load ${def.key}`, error));
  };
  deps.state.onChange(applyActivePet);
  applyActivePet();
  let appliedPenPets = "";
  let penPetLoadGeneration = 0;
  const applyPenPets = () => {
    const signature = deps.state.penPets.join("\0");
    if (signature === appliedPenPets) return;
    appliedPenPets = signature;
    const generation = ++penPetLoadGeneration;
    deps.penPetActors.forEach(({ pet }) => pet.destroy());
    deps.penPetActors = [];
    void Promise.all(deps.state.penPets.flatMap((key, slot) => {
      const def = key ? deps.assets.pets.pets.find((pet) => pet.key === key) : undefined;
      const pen = Math.floor(slot / PETS_PER_PEN);
      return def ? [PetActor.load(def).then((pet) => ({ pet, pen }))] : [];
    })).then((loaded) => {
      if (generation !== penPetLoadGeneration || deps.state.penPets.join("\0") !== signature) {
        loaded.forEach(({ pet }) => pet.destroy());
        return;
      }
      deps.penPetActors = loaded;
      for (const { pet } of loaded) deps.field.entityLayer.addChild(pet.container);
    }).catch((error) => console.warn("[pet-pen] failed to load occupants", error));
  };
  deps.state.onChange(applyPenPets);
  applyPenPets();

  const start = deps.assets.field.start;
  const walk = new WalkController(actor, deps.field, start.col, start.row);

  return { actor, applyFarmerAppearance, start, walk };
}
