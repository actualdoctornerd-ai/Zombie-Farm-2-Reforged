// The quest systems: story quests and periodic (daily/weekly) quests, the
// quest-complete celebration queue, and the zombie rewards quests and raids grant.
import {
  holidayDecorPlaced, HOLLY_CROP_KEY, localHollyMilestoneQuests, TIS_THE_SEASON_QUEST_ID,
} from "../christmasEvent";
import { ZombieDef, zombiePortrait, type GameAssets } from "../assets";
import { Field } from "../Field";
import { WalkController } from "../WalkController";
import { ZombieField } from "../zombie/ZombieField";
import type { OwnedZombie } from "../zombie/types";
import { encodeReceivedZombie } from "../zombie/receivedReward";
import { GameState } from "../GameState";
import { Hud, QuestCompleteView, QuestReward } from "../hud";
import * as profiles from "../save/profiles";
import * as api from "../net/api";
import { EconomyClient } from "../net/economy";
import { QuestBus } from "../quest/events";
import { QuestSystem } from "../quest/QuestSystem";
import { almanacZombieCount, uniquePlacedItems } from "../quest/questProgress";
import { omniAlmanacClassifier } from "../quest/omniFarmer";
import { PeriodicQuestSystem } from "../quest/periodic/PeriodicQuestSystem";
import { QuestDef, questBonusRewardInfo, questItemRewardsInfo, questRewardInfo, questUnlockInfo } from "../quest/types";
import type { LootDrop } from "../raid/RaidManager";
import { BASE } from "../base";

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface QuestWiringDeps {
  readonly assets: GameAssets;
  readonly economy: EconomyClient | null;
  readonly field: Field;
  readonly hud: Hud;
  readonly onlineFarm: boolean;
  readonly questBus: QuestBus;
  readonly raidActive: boolean;
  refreshQuestGauges: (() => void) | null;
  readonly startFestiveOwlOffline: (() => void) | null;
  readonly state: GameState;
  readonly walk: WalkController;
  readonly zombieDefs: Map<string, ZombieDef>;
  readonly zombies: ZombieField;
}

export function createQuestWiring(deps: QuestWiringDeps) {

  // Quest-complete celebration, styled like the level-up popup. Quests can finish in
  // bursts (several at once on a raid return), so completions QUEUE and show one at a
  // time; the HUD calls onQuestCompleteClosed when each is dismissed to feed the next.
  const uiIcon = (name: string) => `${BASE}assets/ui/${name}`;
  const questRewards = (def: QuestDef): QuestReward[] => {
    const reward = questRewardInfo(def);
    const bonus = questBonusRewardInfo(def);
    const unlock = questUnlockInfo(def);
    return [
      ...(reward ? [{ icon: uiIcon(reward.icon), label: reward.label }] : []),
      // The completion popup lists every line the quest actually paid, so an
      // achievement that hands over a brain as well as XP shows both.
      ...(bonus ? [{ icon: uiIcon(bonus.icon), label: bonus.label }] : []),
      ...questItemRewardsInfo(def).map((item) => ({ icon: uiIcon(item.icon), label: item.label })),
      // ...and what it opened up (Omni-Farmer: the 90x90 farm in the Market).
      ...(unlock ? [{ icon: uiIcon(unlock.icon), label: `Unlocks ${unlock.label}` }] : []),
    ];
  };
  const questCompleteQueue: QuestCompleteView[] = [];
  let questCompleteShowing = false;
  const showNextQuestComplete = () => {
    const next = questCompleteQueue.shift();
    if (!next) { questCompleteShowing = false; return; }
    questCompleteShowing = true;
    deps.hud.openQuestComplete(next);
  };
  deps.hud.onQuestCompleteClosed = showNextQuestComplete;
  const celebrateQuest = (def: QuestDef) => {
    questCompleteQueue.push({
      icon: def.sprite,
      title: def.title,
      message: def.messageComplete,
      rewards: questRewards(def),
    });
    // A battle owns the screen (and online a raid quest completes the moment
    // /raid/finish answers, while the result panel is still up), so hold the
    // celebration until the player is back on the farm. Closing the raid result
    // flushes the queue.
    if (!questCompleteShowing && !deps.raidActive) showNextQuestComplete();
  };
  const flushQuestCompletions = () => {
    if (!questCompleteShowing) showNextQuestComplete();
  };

  /**
   * Place a zombie earned outside the crop cycle (quest, voucher, rare raid drop).
   * A full active farm files it in Received instead of destroying it; claiming it
   * from there later costs a real Mausoleum slot.
   *
   * Returns the deployed unit, or null when the award went to Received.
   *
   * ONLINE the Received bucket is server-owned: the authoritative grant already
   * writes its own marker, and a locally minted one would be erased by the next
   * storage sync (and could not be claimed, since the server has never seen that
   * id). So the local marker is written only when this client owns storage.
   */
  const grantEarnedZombie = (key: string): OwnedZombie | null => {
    if (deps.zombies.canAdd()) return deps.zombies.grantReward(key, deps.walk.tile.col, deps.walk.tile.row);
    if (!deps.onlineFarm) {
      // Earned is earned: the Almanac counts the species here rather than waiting for
      // the claim, so the collection never differentiates by which bucket holds a unit.
      const mutation = deps.zombieDefs.get(key)?.mutation ?? 0;
      deps.state.recordZombieDiscovered(key, mutation);
      deps.state.receiveItem(encodeReceivedZombie({
        id: crypto.randomUUID(), key, mutation, invasions: 0,
      }));
    }
    return null;
  };

  /** Put a server-awarded zombie on the results panel, where the player actually
   *  looks. A prize that could not go straight onto the farm used to be announced
   *  only by a toast fired the instant before the panel covered it — for an Epic
   *  Boss milestone that meant the event's signature zombie arrived unannounced.
   *  Also counts the species for the Almanac when it went to Received: nothing
   *  claims it into the roster, so no other path would. */
  const rewardZombieDrop = (
    unit: { key: string; stored: boolean; received?: boolean; mutation?: number }
  ): LootDrop => {
    // A Received prize keeps the mask the server minted it with; falling back to the
    // species default covers a prize the caller described without one.
    if (unit.received) {
      deps.state.recordZombieDiscovered(unit.key, unit.mutation ?? deps.zombieDefs.get(unit.key)?.mutation ?? 0);
    }
    return {
      name: deps.zombieDefs.get(unit.key)?.name ?? "Reward zombie",
      icon: zombiePortrait(unit.key),
      qty: 1,
      note: unit.received ? "Waiting in Received" : unit.stored ? "Sent to the Mausoleum" : undefined,
    };
  };

  // The data-driven quest engine (all 96 quests from quests.json). Rewards route to
  // GameState / the roster; the HUD rail and the completion popup come from `hud`.
  const omniAlmanacClass = omniAlmanacClassifier(deps.assets.zombies);
  const decorThemeByKey = new Map(deps.assets.placeables.map((p) => [p.key, p.theme]));
  // A local farm also gets the Holly milestones (Blitzen, Prancer, Jack Frost), which stand in
  // for the leaderboard it cannot join. Online they do not exist: the Worker owns quests there.
  const lastHollyRung = deps.assets.quests["20117"];
  const questCatalog = deps.onlineFarm || !lastHollyRung
    ? deps.assets.quests
    : { ...deps.assets.quests, ...localHollyMilestoneQuests(lastHollyRung) };
  const quests = new QuestSystem(
    new Map(Object.entries(questCatalog)), deps.state, deps.questBus,
    {
      // Signed-in quest progress follows accepted server commands. Advancing from
      // local notifications would permanently complete quests for actions the
      // server later rejected or rolled back.
      authoritative: deps.onlineFarm,
      // Online: the server grants the quest's currency reward (and any level-up brains)
      // authoritatively and idempotently; return true so QuestSystem skips the local add
      // (which the spend-only economy endpoint would reject anyway). Offline: `economy`
      // is null → return false → currency is granted locally as before.
      grantReward: (def) => {
        if (!deps.economy) return false;
        deps.economy.submitQuest(def.id);
        return true;
      },
      grantItem: (key) => {
        // A boost by display name lands in the boost inventory (Invasion Voucher, Golden
        // Dice, the Green Flower Ticket), mirroring the Worker's grantQuestItem.
        const boost = deps.assets.boosts.find((b) => b.name === key);
        if (boost) deps.state.addBoost(boost.key);
        else deps.state.receiveItem(key);
      },
      grantZombie: (key) => { grantEarnedZombie(key); },
      completed: (def) => {
        celebrateQuest(def);
        // A local farm's Festive Foul Owl arrives here; online the Worker sends him.
        if (def.id === TIS_THE_SEASON_QUEST_ID && !deps.onlineFarm) deps.startFestiveOwlOffline?.();
      },
      requestAuthoritativeCompletionCheck: () => {
        // Some effects post their quest notification just before enqueueing their
        // semantic command. The microtask lets that stack finish, then drains both
        // pending and in-flight command lanes without treating the preview as truth.
        queueMicrotask(() => { void deps.economy?.settleBeforeDependency().catch(() => {}); });
      },
      render: (views) => deps.hud.setQuests(views),
      // Omni-Farmer's live objectives (quest/questProgress.ts). The Worker reads the
      // same two numbers from its own object document and the saved Almanac.
      gauges: () => ({
        uniqueItemsPlaced: uniquePlacedItems(
          Array.from(deps.field.placedKeys(), (key) => ({ key, placed: true }))
        ),
        holidayDecorPlaced: holidayDecorPlaced(
          Array.from(deps.field.placedKeys(), (key) => ({ key, placed: true })),
          (key) => decorThemeByKey.get(key)
        ),
        // Online the Worker counts these two and its quest counts carry them. A local farm
        // has no friends to send to, so the gifts are waived there.
        ...(deps.onlineFarm ? {} : {
          hollyHarvested: deps.state.stats.harvested[HOLLY_CROP_KEY] ?? 0,
          giftsSent: 5,
        }),
        almanacZombies: almanacZombieCount(deps.state.zombieDiscovered, omniAlmanacClass),
      }),
    }
  );
  deps.refreshQuestGauges = () => { quests.refreshGauges(); };

  // Daily / weekly quests. The SAME generator runs on both sides of the build split:
  // offline this object is the authority (it generates the board, counts bus events
  // and pays the XP), online the server owns all three and this only draws what the
  // latest projection said. `authoritative` is what picks between the two.
  const periodicQuests = new PeriodicQuestSystem(
    deps.state,
    // Seeds the roll. Online that is the account; offline the active profile's save
    // key, which is the only thing that is stable for the life of a local farm.
    () => (deps.onlineFarm ? api.getSession()?.accountId ?? "anon" : profiles.activeSaveKey()),
    deps.questBus,
    {
      authoritative: deps.onlineFarm,
      submitClaim: (scope, questId, xp) => deps.economy?.submitPeriodicQuestClaim(scope, questId, xp) ?? false,
      submitAuthor: (scope, level) => deps.economy?.submitPeriodicQuestAuthor(scope, level) ?? false,
      // Same shape as the catalog quests' completion check: let the posting stack
      // finish enqueueing its command, then drain the lane.
      requestConfirmation: () => {
        queueMicrotask(() => { void deps.economy?.settleBeforeDependency().catch(() => {}); });
      },
      claimed: (text, xp) => deps.hud.showToast(`${text} — +${xp} XP`),
      render: (views) => deps.hud.setPeriodicQuests(views),
    }
  );
  deps.hud.onPeriodicQuestClaim = (scope, questId) => periodicQuests.claim(scope, questId);
  // The panel's "Resets in …" is minute-resolution, and offline the day has to roll
  // over inside a long session rather than only at the next launch. One minute covers
  // both; nothing here is expensive enough to want a tighter or looser tick.
  setInterval(() => {
    periodicQuests.refresh();
    deps.hud.setPeriodicQuests(periodicQuests.views());
  }, 60_000);

  return { flushQuestCompletions, grantEarnedZombie, rewardZombieDrop, quests, periodicQuests };
}
