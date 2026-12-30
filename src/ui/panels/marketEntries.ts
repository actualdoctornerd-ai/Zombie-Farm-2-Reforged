// The Market's entries: every card the current tab and filter show, with price and lock state.

import { msg as trMsg, t as tr } from "../../i18n";
import { cropXp } from "./plantMenu";
import type { Hud } from "../../hud";
import { type MktEntry, functionalDescription } from "../hudHelpers";
import { farmerHeadHasEffect, farmerHeadXp } from "../../farmer";
import { buyXp } from "../../economy";
import { placeablePurchaseLimit } from "../../assets";
import { fmtCooldown } from "../../formatTime";
import { BASE } from "../../base";
import { compareItemMarketOrder } from "../../marketOrder";
import { decorAvailable, themeLabel, themeOf } from "../../decorThemes";
import { openCatalogZombieCard } from "./zombies";
import { TUTORIAL_FLOWER_KEY } from "../../tutorial/steps";
import type { ObjCard } from "../hudTypes";

/** What this module reads from openMarket()'s own scope, beside its hud. Getters, so values
 *  are read live; the writable ones are variables openMarket() owns and this module assigns. */
export interface MarketEntriesShared {
  readonly ITEM_CAT: Record<string, ObjCard["category"]>;
  readonly bg: HTMLDivElement;
  readonly refreshCur: () => void;
  readonly renderGrid: () => void;
  readonly renderSubs: () => void;
  readonly sub: string;
  readonly tab: string;
  readonly tutorialMarket: boolean;
}

export function createMarketEntries(hud: Hud, shared: MarketEntriesShared) {

  const entriesFor = (): MktEntry[] => {
    if (shared.tab === "Crops" && shared.sub === "Plants")
      return hud.plantCards.map((c) => ({
        name: c.name, portrait: c.portrait, cost: c.cost, level: c.level, sell: c.sell,
        tierLock: c.tierUnlock && !c.tierUnlock.met() ? c.tierUnlock.hint : undefined,
        xp: cropXp(hud, c.cfg), xpHint: "Experience each time you harvest it",
        timeLabel: c.timeLabel,
        onPick: () => { hud.setPlanting(c.cfg); shared.bg.remove(); },
      }));
    if (shared.tab === "Crops" && shared.sub === "Zombies")
      return hud.plantableZombieCards().map((c) => ({
        name: c.name, portrait: c.portrait, cost: c.cost, level: c.level, brains: c.brains,
        timeLabel: c.timeLabel,
        noInstaGrow: !!c.cfg.noInstaGrow,
        graveNeeded: c.cfg.unlockGrave,
        description: tr(c.description),
        inspect: () => openCatalogZombieCard(hud, c),
        zombie: true,
        onPick: () => { hud.setPlanting(c.cfg); shared.bg.remove(); },
      }));
    if (shared.tab === "Items") {
      let cards = hud.objectCards.filter((c) => c.category === shared.ITEM_CAT[shared.sub]);
      // Seasonal decor is sold only while its theme is on the allow-list. The
      // server enforces the same rule on the buy, so a hidden card cannot be
      // bought by other means either. Owning one is never affected.
      cards = cards.filter((c) => decorAvailable(c.def));
      if (shared.tutorialMarket) cards = cards.filter((c) => c.def.key === TUTORIAL_FLOWER_KEY);
      if (shared.sub === "Decors")
        cards = [...cards].sort((a, b) => compareItemMarketOrder(a.def, b.def));
      // Limited functional items leave the Market once the player owns the
      // allowed number. The callback counts both placed and shed-stored copies.
      cards = cards.filter((c) => placeablePurchaseLimit(c.def) === undefined ||
        !hud.objectLimitReached?.(c.def));
      // Storage sheds are a single upgradeable object: show only the NEXT tier
      // above the placed shed (all other sheds hidden). Non-shed functional
      // items are unaffected.
      if (shared.sub === "Functional") {
        const cur = hud.getShedSlots ? hud.getShedSlots() : 0;
        const sheds = cards.filter((c) => c.def.storageSlots);
        const others = cards.filter((c) => !c.def.storageSlots && !c.def.zombieStorage);
        const next = sheds
          .filter((c) => (c.def.storageSlots ?? 0) > cur)
          .sort((a, b) => (a.def.storageSlots ?? 0) - (b.def.storageSlots ?? 0))[0];
        // The Mausoleum upgrades the same way: with one placed, offer only the next
        // tier above its capacity; with none placed, only the base building (never
        // an upgrade tier, which has nothing to upgrade).
        const capacity = hud.getMausoleumTierSlots ? hud.getMausoleumTierSlots() : 0;
        const base = Math.min(...hud.objectCards
          .filter((c) => c.def.zombieStorage)
          .map((c) => c.def.zombieSlots ?? 0));
        const nextTomb = cards
          .filter((c) => c.def.zombieStorage && (c.def.zombieSlots ?? 0) > capacity &&
            (capacity > 0 || c.def.zombieSlots === base))
          .sort((a, b) => (a.def.zombieSlots ?? 0) - (b.def.zombieSlots ?? 0))[0];
        cards = [...(next ? [next] : []), ...(nextTomb ? [nextTomb] : []), ...others];
      }
      return cards.map((c) => {
        // The Zombie Pot flips to a flat 3 brains once the player has owned one
        // (see GameState.zombiePotBought); the market price must mirror the charge.
        const potPriced = !!c.def.zombiePot && hud.state.zombiePotBought;
        return {
          name: c.name, portrait: c.portrait,
          cost: potPriced ? 3 : c.cost, level: c.level,
          brains: potPriced ? true : c.brainsNeeded,
          sell: c.category === "tree" ? c.def.harvestValue : undefined,
          // Buying an item pays XP, and until now the only way to find out how much
          // was to buy one. Deliberately the same call the PURCHASE makes (main.ts
          // tryPlaceObject), against the price actually shown — so a repeat Zombie
          // Pot advertises what its 3-brain charge really pays, not the first one's.
          xp: buyXp(
            potPriced ? 3 : c.cost,
            c.def.xp,
            potPriced ? true : !!c.brainsNeeded,
            c.def.category,
          ) || undefined,
          xpHint: "Experience for buying it",
          lifeForce: c.def.lifeForce,
          timeLabel: c.category === "tree" && c.def.growMs
            ? fmtCooldown(c.def.growMs)
            : undefined,
          description: tr(functionalDescription(c.def)), credit: c.def.credit,
          tint: c.def.color,
          theme: themeLabel(themeOf(c.def)),
          onPick: async () => {
            // A shed or Mausoleum with one already placed UPGRADES IN PLACE the
            // moment the card is tapped (main.ts onBuy) — no placement step to
            // back out of — so it confirms like the other commit-on-tap
            // purchases. Every other item only arms placement here; money moves
            // when the object is actually set down, which is its own commitment.
            // The Mausoleum branch mirrors main.ts's own condition: a tier at or
            // below the placed one is a deliberate no-op there, and a confirm the
            // purchase never honours is worse than the silent nothing it replaced.
            const mausoleumCap = hud.getMausoleumTierSlots?.() ?? 0;
            const upgradesInPlace =
              (!!c.def.storageSlots && (hud.getShedSlots?.() ?? 0) > 0) ||
              (!!c.def.zombieStorage && mausoleumCap > 0 &&
                (c.def.zombieSlots ?? 0) > mausoleumCap);
            if (upgradesInPlace &&
                !await hud.confirmPurchase(c.name, c.cost, !!c.brainsNeeded)) return;
            if (hud.onBuy) hud.onBuy(c.def);
            shared.bg.remove();
          },
        };
      });
    }
    if (shared.tab === "Boosts") {
      // Buying stays in the panel (buy several). The card advertises the PACK SIZE
      // — how many uses the listed price buys — not how many you already own; the
      // owned count lives in Storage's Boosts tab, and appending it to the name
      // only put it under the magnifier button.
      // A granted-only item (the Green Flower Ticket) is never for sale.
      return hud.boosts.filter((b) => !b.notForSale).map((b) => {
        // Gift vouchers are "1 per farm": lock once you own that zombie or hold
        // the voucher (main supplies the predicate; it spans both Cupid vouchers).
        const ownedLimit = b.effect === "gift" && !!hud.giftLimitReached?.(b.key);
        return {
          name: b.name,
          qty: b.perPurchase,
          portrait: `${BASE}assets/boosts/${b.icon}`, cost: b.cost, level: b.level, brains: b.brainsNeeded,
          description: tr([b.info, b.flavorText].filter(Boolean).join(" ") || undefined),
          ownedLimit,
          onPick: async () => {
            // Gift vouchers are 1-per-farm, so they keep the plain yes/no confirm;
            // everything else gets the quantity dialog.
            const qty = b.effect === "gift"
              ? (await hud.confirmPurchase(b.name, b.cost, b.brainsNeeded) ? 1 : 0)
              : await hud.confirmBoostQuantity(b);
            if (!qty) return;
            const bought = hud.onBuyBoost ? hud.onBuyBoost(b, qty) : 0;
            if (bought) { shared.refreshCur(); shared.renderGrid(); }
            // Funds moved while the dialog was up and the run came up short — say
            // so, since the player asked for a specific number.
            if (bought < qty) {
              hud.showToast(trMsg`Bought ${bought} of ${qty} — not enough ${b.brainsNeeded ? tr("brains") : tr("gold")}.`);
            }
          },
        };
      });
    }
    if (shared.tab === "Farmer" && shared.sub === "Heads") {
      return hud.farmer.heads.map((head) => {
        const owned = hud.state.ownedFarmerHeads.includes(head.id) || !head.cost;
        return {
          name: head.name,
          portrait: `${BASE}assets/player/${head.part}`,
          cost: head.cost ?? 0,
          level: 1,
          brains: head.brains,
          // A head with a bonus can be WORN and USED separately, so its blurb says
          // where the bonus comes from rather than implying wearing it is required.
          description: head.description
            ? trMsg`${tr(head.description)} (assign it under Bonus)`
            : undefined,
          // Unowned heads advertise the XP the purchase itself pays out, the same
          // way a crop card advertises its harvest XP.
          xp: owned ? undefined : farmerHeadXp(head) || undefined,
          xpHint: "Experience for buying it",
          owned,
          equipped: hud.state.farmerHeadId === head.id,
          onPick: async () => {
            if (owned) hud.onEquipFarmerHead?.(head);
            else {
              if (!await hud.confirmPurchase(head.name, head.cost ?? 0, head.brains)) return;
              if (!hud.onBuyFarmerHead || !hud.onBuyFarmerHead(head)) return;
              // A first bonus-carrying head brings the Bonus sub-tab into being.
              shared.renderSubs();
            }
            shared.refreshCur();
            shared.renderGrid();
          },
        };
      });
    }
    if (shared.tab === "Farmer" && shared.sub === "Bonus") {
      // The FUNCTION slot: which owned head's bonus is live, independent of the
      // one being worn. Only heads that carry a bonus are listed — a cosmetic
      // here would just be a differently-spelled "no bonus".
      const worn = hud.farmer.heads.find((head) => head.id === hud.state.farmerHeadId);
      const follow: MktEntry = {
        name: "Worn Head",
        portrait: `${BASE}assets/player/${worn?.part ?? "malehead1.png"}`,
        cost: 0,
        level: 1,
        owned: true,
        description: farmerHeadHasEffect(hud.state.farmerHeadId)
          ? trMsg`Use whichever head you are wearing. Right now: ${tr(worn?.description ?? "no bonus")}.`
          : tr("Use whichever head you are wearing. The one you have on has no bonus."),
        equipped: hud.state.farmerBonusHeadId === null,
        onPick: () => { hud.onEquipFarmerBonusHead?.(null); shared.renderGrid(); },
      };
      const pinned = hud.farmer.heads
        .filter((head) => farmerHeadHasEffect(head.id) && hud.state.ownedFarmerHeads.includes(head.id))
        .map((head): MktEntry => ({
          name: head.name,
          portrait: `${BASE}assets/player/${head.part}`,
          cost: 0,
          level: 1,
          owned: true,
          description: tr(head.description),
          equipped: hud.state.farmerBonusHeadId === head.id,
          onPick: () => { hud.onEquipFarmerBonusHead?.(head.id); shared.renderGrid(); },
        }));
      return [follow, ...pinned];
    }
    if (shared.tab === "Farmer" && shared.sub === "Bodies") {
      return hud.farmer.bodies.map((body) => ({
        name: body.name,
        portrait: `${BASE}assets/player/${body.body}`,
        cost: body.cost ?? 0,
        level: 1,
        brains: body.brains,
        owned: hud.state.ownedFarmerBodies.includes(body.id) || !body.cost,
        equipped: hud.state.farmerBodyId === body.id,
        onPick: () => { hud.onEquipFarmerBody?.(body); shared.renderGrid(); },
      }));
    }
    if (shared.tab === "Pets") {
      return hud.pets.pets.filter((pet) => !pet.hidden).map((pet) => {
        const owned = hud.state.ownedPets.includes(pet.key);
        return {
          name: pet.name,
          portrait: `${BASE}assets/pets/${pet.portrait}`,
          cost: pet.cost,
          level: pet.level,
          brains: pet.brains,
          description: tr(pet.description),
          // What buying it pays out, on the card rather than after the fact. An
          // owned pet has nothing left to earn, so it shows none (same rule the
          // Farmer heads use).
          xp: owned ? undefined : pet.xp || undefined,
          xpHint: "Experience for buying it",
          owned,
          equipped: hud.state.activePet === pet.key,
          onPick: async () => {
            if (owned) hud.onEquipPet?.(pet);
            else {
              if (!await hud.confirmPurchase(pet.name, pet.cost, pet.brains)) return;
              if (!hud.onBuyPet || !hud.onBuyPet(pet)) return;
            }
            shared.refreshCur();
            shared.renderGrid();
          },
        };
      });
    }
    return [];
  };

  return { entriesFor };
}
