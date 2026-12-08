// The farmer's heads, bodies and pets: equipping and buying them.
import { GameState } from "../GameState";
import { Hud } from "../hud";
import { EconomyClient } from "../net/economy";
import { farmerHeadXp } from "../farmer";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface FarmerWardrobeDeps {
  readonly economy: EconomyClient | null;
  readonly hud: Hud;
  readonly showPurchaseXp: (xp: number, at?: { x: number; y: number; }) => void;
  readonly state: GameState;
  readonly visiting: boolean;
}

export function createFarmerWardrobe(deps: FarmerWardrobeDeps) {

  deps.hud.onEquipFarmerHead = (head) => {
    if (deps.economy && !deps.economy.submitFarmerEquip(head.id)) return;
    deps.state.equipFarmerHead(head.id);
  };
  deps.hud.onEquipFarmerBody = (body) => { deps.state.equipFarmerBody(body.id); };
  deps.hud.onEquipFarmerBonusHead = (headId) => {
    if (deps.economy && !deps.economy.submitFarmerBonus(headId)) return;
    deps.state.equipFarmerBonusHead(headId);
  };
  deps.hud.onBuyFarmerHead = (head) => {
    const cost = head.cost ?? 0;
    if (!cost) {
      deps.state.unlockFarmerHead(head.id, head.bodyId);
      deps.state.equipFarmerHead(head.id);
      return true;
    }
    const currency = head.brains ? "brains" : "gold";
    if ((currency === "brains" ? deps.state.brains : deps.state.gold) < cost) return false;
    // Buying a head pays out XP scaled off its price, exactly as buying a Market
    // object or a pet does. Online the server recomputes it from the same catalog
    // row; the optimistic amount here only decides what the bar shows meanwhile.
    const xp = farmerHeadXp(head);
    if (deps.economy) {
      if (!deps.economy.submitFarmerBuy(head.id, currency, cost, xp)) return false;
    } else {
      const paid = currency === "brains"
        ? deps.state.spendBrains(cost, "purchase")
        : deps.state.spendGold(cost, "purchase");
      if (!paid) return false;
      if (xp > 0) deps.state.addXp(xp, "purchase");
    }
    deps.state.unlockFarmerHead(head.id, head.bodyId);
    deps.state.equipFarmerHead(head.id);
    deps.economy?.submitFarmerEquip(head.id);
    // Bought from inside the Market modal, so the world-space float would be
    // hidden behind it — the toast is the visible half (see showPurchaseXp).
    deps.showPurchaseXp(xp);
    return true;
  };
  deps.hud.onEquipPet = (pet) => {
    const key = pet?.key ?? null;
    if (deps.visiting) return;
    if (deps.economy && !deps.economy.submitPetEquip(key)) return;
    deps.state.equipPet(key);
  };
  deps.hud.onSetPenPets = (slots) => {
    if (deps.economy && !deps.economy.submitPenPets(slots)) return;
    deps.state.setPenPets(slots);
  };
}
