// Launching a story invasion: the server gate, the fight, settling it, and the
// Halloween night ladder's continue and revival offers.
import { msg as trMsg, t as tr } from "../../i18n";
import { zombiePortrait } from "../../assets";
import { Hud } from "../../hud";
import * as api from "../../net/api";
import { serverTimestampToClient } from "../../net/clock";
import type { LootDrop, RaidSetup } from "../../raid/RaidManager";
import { FIRST_NIGHT, MAX_NIGHT, NIGHT_CONTINUE_WINDOW_MS, hasNights, nightLabel, nightPrompt } from "../../raid/halloweenNights";
import { LaunchGate } from "../../raid/launchGate";
import { RaidScene } from "../../raid/RaidScene";
import { reconcilePartySelection } from "../../raid/partySelection";
import { postRaidWinQuests } from "../../raid/questEvents";
import { invasionSettlementNotice } from "../../raid/settlementNotice";
import { hasSeenHazardTip, markHazardTipSeen, hasSeenRaidTip, markRaidTipSeen } from "../../prefs";
import { raidTip } from "../../raid/raidTips";
import { TUTORIAL_BATTLE_TIP } from "../../tutorial/steps";
import { isTouch } from "../../platform";
import { promptReload } from "../../pwa";
import { recordDiagnostic } from "../../diagnostics";
import { crumb } from "../../breadcrumbs";
import type { BattleLaunchDeps } from "../battleLaunch";

// Casualties of a sitting's nights, held back while the chain goes on and offered
// together once it ends, so a revival dialog never sits on top of the next battle. The
// server's offers do not expire, so nothing is lost by waiting.
export interface PendingRevival {
  casualtyParty: RaidSetup["party"];
  settlementPromise: Promise<api.RaidFinishResult> | null;
}

/** What this module reads from createBattleLaunch()'s own scope, beside its deps. Getters, so values
 *  are read live; the writable ones are variables createBattleLaunch() owns and this module assigns. */
export interface RaidLaunchShared {
  readonly abandonBattle: () => void;
  readonly clearRaidExpiry: () => void;
  readonly launchGate: LaunchGate;
  raidSessionId: string | null;
  readonly withBattleLoadTimeout: (build: Promise<RaidScene>) => Promise<RaidScene>;
}

export function createRaidLaunch(deps: BattleLaunchDeps, shared: RaidLaunchShared) {
  // ---- Halloween nights (src/raid/halloweenNights.ts) ----
  // A won Halloween invasion offers to go on into the next night with its survivors.
  // `nightContinue` is the accepted offer, waiting for the result panel to close; the next
  // night launches from that close, once the last battle is torn down.
  let nightContinue: {
    raidId: number; night: number; sessionId?: string; partyIds: string[]; concentration: boolean;
    elite: boolean; dice: number;
    /** This launch is already the one retry a failed night gets (see nightLaunchFailed). */
    retried?: boolean;
  } | null = null;
  let deferredRevivals: PendingRevival[] = [];
  /** A night offer is on screen: whoever answers it decides whether the chain ends, and
   *  with it whether the deferred revivals are offered now. */
  let nightOfferOpen = false;
  const offerRevivals = (entries: PendingRevival[]) => {
    const withDead = entries.filter((entry) => entry.casualtyParty.length);
    if (!withDead.length) return;
    const viewOf = (zombie: RaidSetup["party"][number]) => ({
      id: zombie.id,
      key: zombie.key,
      name: zombie.name,
      typeName: zombie.typeName,
      portrait: zombiePortrait(zombie.key),
      mutation: zombie.mutation,
      color: zombie.color,
    });
    if (deps.economy && withDead.every((entry) => entry.settlementPromise)) {
      // The battle is gone and the farm is visible before this event opens. Settlement
      // captured each casualty server-side, so resolving the offer remains safe even if a
      // finish response arrived after the player tapped.
      void Promise.all(withDead.map((entry) => entry.settlementPromise!
        .then((settled) => ({ entry, settled }))
        .catch(() => null))).then((rows) => {
        // Both come from a settlement that actually replayed the fight: an expired one
        // offers no revival and reports no balance to spend from.
        const live = rows.filter((row): row is NonNullable<typeof row> =>
          !!row && !!row.settled.revival && !!row.settled.balance);
        if (!live.length) return;
        const party = live.flatMap((row) => row.entry.casualtyParty);
        const brains = live[live.length - 1].settled.balance!.brains;
        deps.hud.openZombieRevival(party.map(viewOf), brains, async (reviveIds) => {
          const chosen = new Set(reviveIds);
          // One server offer per fight: settle each with its own share of the choice.
          for (const { entry, settled } of live) {
            const mine = entry.casualtyParty.filter((zombie) => chosen.has(zombie.id)).map((zombie) => zombie.id);
            const revived = await deps.economy!.resolveRaidRevival(settled.revival!.sessionId, mine);
            const accepted = new Set(revived.revivedIds);
            deps.zombies.reviveCasualties(entry.casualtyParty.filter((zombie) => accepted.has(zombie.id)));
          }
          deps.saveManager.save();
          return true;
        });
      }).catch(() => { /* the settlement observer already recovered/reported */ });
    } else if (!deps.onlineFarm) {
      const party = withDead.flatMap((entry) => entry.casualtyParty);
      deps.hud.openZombieRevival(party.map(viewOf), deps.state.brains, (reviveIds) => {
        if (!deps.state.spendBrains(reviveIds.length, "zombie_revive")) return false;
        const accepted = new Set(reviveIds);
        deps.zombies.reviveCasualties(party.filter((zombie) => accepted.has(zombie.id)));
        deps.saveManager.save();
        return true;
      });
    }
  };
  /** The launch options for a night. The Golden Dice and Concentration night 1 was launched
   *  with last the whole invasion: carried, not spent again (the server re-pins them too). */
  const nightLaunchOpts = (next: NonNullable<typeof nightContinue>) => ({
    night: next.night,
    continueFrom: next.sessionId,
    concentration: next.concentration,
    chainElite: next.elite,
    chainDice: next.dice,
  });
  /** Put the next night to the player. Accepting closes the result panel (which tears the
   *  battle down and then launches the night); if the player already closed it, the night
   *  launches straight away. */
  const offerNight = (
    raidId: number, night: number, partyIds: string[], concentration: boolean, elite: boolean, dice: number,
    sessionId?: string, retry = false
  ) => {
    if (!partyIds.length || night > MAX_NIGHT) return;
    const prompt = retry
      ? {
        title: "The party stalled...",
        body: `${nightLabel(night, elite)} couldn't start, most likely a connection hiccup. ` +
          "Your zombies are still waiting and nothing was spent. Try again?",
      }
      : nightPrompt(night, elite);
    // Online the server refuses a night started after the window; offline nothing else
    // would, so the prompt itself goes stale.
    const offeredAt = Date.now();
    nightOfferOpen = true;
    void deps.hud.offerNight(prompt.title, prompt.body, nightLabel(night, elite)).then((onward) => {
      nightOfferOpen = false;
      const stale = !sessionId && Date.now() - offeredAt > NIGHT_CONTINUE_WINDOW_MS;
      if (stale) deps.hud.showToast(tr("The party's over. Your zombies headed home."));
      if (!onward || stale) {
        // Heading home ends the chain. With the result panel still up its close offers the
        // revivals; with it already closed, nobody else will.
        if (!deps.raidActive) offerRevivals(deferredRevivals.splice(0));
        return;
      }
      const next = { raidId, night, sessionId, partyIds, concentration, elite, dice, retried: retry };
      if (deps.raidActive && deps.hud.raidResultOpen()) {
        nightContinue = next;
        deps.hud.closeRaidResult();
      } else if (!deps.raidActive) {
        // Only this launch's own refusal may count as retryable, not one left over from an
        // earlier invasion (a busy launch gate never reaches launchRaid to clear it).
        lastLaunchRetryable = false;
        void shared.launchGate.run(async () => launchRaid(raidId, partyIds, nightLaunchOpts(next)), false)
          .then((launched) => {
            if (!launched) nightLaunchFailed(next);
          });
      }
    });
  };
  /** A night's launch was refused. A refusal that only means "not right now" (the
   *  connection dropped, the Worker hiccuped) must not end the chain: the won session it
   *  continues stays claimable server-side for NIGHT_CONTINUE_WINDOW_MS, so put the same
   *  night back to the player, once. Anything final (the night passed or was taken, a zombie
   *  went missing) ends the chain and offers the deferred revivals, as before. */
  let lastLaunchRetryable = false;
  const nightLaunchFailed = (next: NonNullable<typeof nightContinue>) => {
    const retryable = lastLaunchRetryable;
    lastLaunchRetryable = false;
    // ONE retry for now: a second failure ends the chain as before.
    if (retryable && next.sessionId && !next.retried) {
      offerNight(next.raidId, next.night, next.partyIds, next.concentration, next.elite, next.dice,
        next.sessionId, true);
      return;
    }
    offerRevivals(deferredRevivals.splice(0));
  };

  deps.hud.onLaunchRaid = (raidId, partyIds, opts) =>
    shared.launchGate.run(async () => launchRaid(raidId, partyIds, opts), false);
  const launchRaid: NonNullable<Hud["onLaunchRaid"]> = async (raidId, partyIds, opts) => {
    // The gate above already refused a re-entrant tap; this is the ordinary "a fight
    // is on" / "relaunch too soon" check. Everything below it that drops the fence on
    // the live session (raidSessionId, the expiry, setLiveRaid) now only runs for a
    // launch that is actually going ahead.
    lastLaunchRetryable = false;
    if (deps.raidActive || Date.now() < deps.raidLaunchLockedUntil) return false;
    shared.raidSessionId = null;
    shared.clearRaidExpiry();
    deps.economy?.setLiveRaid(null);
    // ONLINE: the server owns the between-raids cooldown. Ask it to authorize the
    // launch; if it's still on cooldown (and no voucher bypass), decline so the army
    // screen stays up. On success beginRaid runs with serverAuthorized so it doesn't
    // re-gate the (now server-owned) cooldown.
    if (deps.onlineFarm) {
      try {
        const selectedNames = new Map(deps.zombies.roster().map((z) => [z.id, z.name]));
        await deps.economy?.settleBeforeDependency();
        const settled = reconcilePartySelection(
          partyIds,
          deps.zombies.roster().filter((z) => !z.stored),
          (id) => deps.economy?.authoritativeUnitId(id) ?? id,
          deps.raids.partyView().cap
        );
        if (settled.missingIds.length) {
          const names = settled.missingIds.map((id) => selectedNames.get(id) ?? "A selected zombie");
          deps.hud.showToast(trMsg`${names.join(", ")} ${names.length === 1 ? tr("is") : tr("are")} no longer available. Please choose your army again.`);
          return false;
        }
        partyIds = settled.ids;
        // Golden Dice are consumed SERVER-side here (the loot roll's luck is pinned to
        // the session), so send how many the player asked for and adopt what it charged.
        const gate = await api.raidStart(
          !!opts.useVoucher,
          raidId,
          partyIds,
          !!opts.concentration,
          Math.max(0, Math.floor(opts.dice ?? 0)),
          !!opts.brainTicket,
          Math.max(0, Math.floor(opts.tier ?? 0)),
          opts.continueFrom
        );
        if (!gate.ok) {
          // Distinguish the server's refusals: the client already hides locked raids and
          // blocks a second launch, so `locked` / `raid_in_progress` mean the client and
          // server disagree — say so plainly rather than blaming the cooldown.
          if (gate.error === "locked") {
            deps.hud.showToast(trMsg`That invasion unlocks at level ${gate.unlockLevel ?? "?"}.`);
          } else if (gate.error === "raid_in_progress") {
            deps.hud.showToast(tr("Another invasion is already in progress. If you aren't in one, reload the game."));
          } else if (gate.error === "no_voucher") {
            deps.hud.showToast(tr("No Invasion Voucher to skip the cooldown."));
          } else if (gate.error === "no_brain_ticket") {
            deps.hud.showToast(tr("No Brain Ticket for an elite invasion."));
          } else if (gate.error === "elite_unavailable") {
            deps.hud.showToast(tr("This invasion has tiers instead of Brain Tickets."));
          } else if (gate.error === "tier_locked") {
            deps.hud.showToast(trMsg`Tier ${gate.unlockedTier ?? 1} is as far as you have climbed here.`);
          } else if (gate.error?.startsWith("night_") || gate.error === "bad_continue") {
            deps.hud.showToast(tr("The party's over. Invade again to start a new one."));
          } else {
            const mins = Math.ceil((gate.cooldownRemaining ?? 0) / 60000);
            deps.hud.showToast(trMsg`Invasion on cooldown — about ${mins} min left.`);
          }
          return false;
        }
        shared.raidSessionId = gate.sessionId ?? null;
        // Fence the live session against the abandoned-raid recovery: from here until
        // its finish is submitted, no bootstrap may retreat it out from under the
        // player (see EconomyClient.recoverResumableRaid).
        deps.economy?.setLiveRaid(shared.raidSessionId);
        // Adopt the session's deadline. /raid/start has always returned it and the
        // client has always ignored it, which is why a fight frozen in a background
        // tab could sail past the TTL and settle for nothing with no warning at all.
        deps.raidExpiresAt = gate.expiresAt == null
          ? null
          : serverTimestampToClient(gate.expiresAt, gate.serverTime ?? Date.now());
        deps.raidExpiryAnnounced = "ok";
        deps.raidLaunchLockedUntil = Math.max(
          deps.raidLaunchLockedUntil,
          gate.earliestFinishAt == null
            ? Date.now() + 15_000
            : serverTimestampToClient(gate.earliestFinishAt, gate.serverTime ?? Date.now())
        );
        if (gate.inventory) deps.economy?.adoptRaidStartInventory(gate.inventory);
        if (gate.lastRaidAt != null) deps.state.syncRaidCooldown(serverTimestampToClient(
          gate.lastRaidAt,
          gate.serverTime ?? Date.now(),
        ));
        opts = {
          ...opts,
          serverAuthorized: true,
          bypassed: !!gate.bypassed,
          serverDice: gate.dice ?? 0,
          serverBrainDrop: gate.brainDrop ?? 0,
          // The server opened the pinned fight's ability slots with this Life Force level.
          serverLifeForceLevel: gate.lifeForceLevel,
          serverElite: !!gate.elite,
          // The Halloween night the server pinned (continuations only).
          night: gate.night ?? opts.night,
          // The server pinned its wave from this same id, so a raid with per-fight
          // randomness (the Robots' random boss) resolves identically on both sides.
          waveSeed: shared.raidSessionId ?? undefined,
        };
      } catch (error) {
        if (error instanceof api.ApiError) {
          const body = (error.body ?? {}) as { cooldownRemaining?: number; unlockLevel?: number };
          if (error.code === "cooldown") {
            deps.hud.showToast(trMsg`Invasion on cooldown — about ${Math.ceil((body.cooldownRemaining ?? 0) / 60000)} min left.`);
          } else if (error.code === "locked") deps.hud.showToast(trMsg`That invasion unlocks at level ${body.unlockLevel ?? "?"}.`);
          else if (error.code === "raid_in_progress") deps.hud.showToast(tr("Another invasion is already in progress. If you aren't in one, reload the game."));
          else if (error.code === "no_voucher") deps.hud.showToast(tr("No Invasion Voucher to skip the cooldown."));
          else if (error.code === "no_brain_ticket") deps.hud.showToast(tr("No Brain Ticket for an elite invasion."));
          else if (error.code === "elite_unavailable") deps.hud.showToast(tr("This invasion has tiers instead of Brain Tickets."));
          else if (error.code === "tier_locked") deps.hud.showToast(tr("You have not unlocked that tier yet."));
          else if (error.code.startsWith("night_") || error.code === "bad_continue") {
            deps.hud.showToast(tr("The party's over. Invade again to start a new one."));
          }
          else if (error.code === "stale_ruleset") {
            // This tab predates the deployed Worker, so the server refuses to pin a fight
            // it and the client would simulate differently. Nothing is consumed and no
            // cooldown starts — but without this branch the player just sees "could not
            // start that invasion" and has no way to know a reload fixes it.
            deps.hud.showToast(tr("The game has updated. Reload to keep raiding."), 6000);
            promptReload("The game has updated. Reload to keep raiding.");
          }
          else if (error.code === "operation_in_progress") deps.hud.showToast(tr("Your farm is still saving. Try again in a moment."));
          else if (error.code === "offline") deps.hud.showToast(tr("Couldn't reach the server. Check your connection, then try again."));
          else deps.hud.showToast(trMsg`The server could not start that invasion (${error.code}).`);
          // A dropped connection, a Worker hiccup or a rate-limit blip refuses nothing for
          // good: a Halloween night may simply be asked for again (see retryNightLaunch).
          lastLaunchRetryable = error.status === 0 || error.status >= 500 ||
            error.code === "state_conflict" || (error.status === 429 && error.code !== "cooldown");
        } else {
          deps.hud.showToast(tr("Gameplay is paused until the server reconnects."));
          lastLaunchRetryable = true;
        }
        return false;
      }
    }
    const setup = deps.raids.beginRaid(raidId, partyIds, opts);
    // Offline play has no server timestamp, but uses the same gentle relaunch delay.
    if (setup && !deps.onlineFarm) deps.raidLaunchLockedUntil = Date.now() + 15_000;
    if (!setup) {
      // The server already opened a session but no battle will run, so drop the fence:
      // this one really IS abandoned and recovery should be free to close it.
      deps.economy?.setLiveRaid(null);
      return false; // gated (cooldown/army) — the army screen stays up
    }
    // NOTE: the elite warning is NOT here. It used to be a one-off Tim notice fired at
    // this point — after the ticket was charged and the session opened — so its only
    // button was OK and the player was marched into the fight either way. It is now a
    // real confirm on the Army screen, asked before this function is ever called (see
    // Hud.openRaidArmy), where "no" still means no.
    //
    // First invasion that actually fields a hazard: hazards are the one part of a
    // fight the player has to handle by hand, and nothing on screen says so. Ask the
    // resolved setup rather than the raid's data flags — raids 2/10/11 declare a grab
    // or an obstacle they have no implementation for, and the wall is per-STAGE, so
    // only this tells us a hazard will really show up.
    // Zedzox's fire and his pixel zombies are the same kind of thing — something on the
    // field you answer with your finger rather than with the army — so they belong to the
    // same tip. They read differently enough to be worth their own words, though: nothing
    // gets grabbed and nothing blocks the lane, and a player told to expect that would be
    // waiting for the wrong thing. `turnedTemplate` is the tell (only raid 9 has one).
    const tapHazard = setup.grabber || setup.crab || setup.wallTemplate || setup.turnedTemplate;
    if (!hasSeenHazardTip() && tapHazard) {
      markHazardTipSeen();
      const verb = isTouch() ? "Tap" : "Click";
      await deps.hud.timSays(
        setup.turnedTemplate
          ? "Careful now! This one fights DIRTY. He'll set yer zombies alight,\n" +
            "and he'll turn one right around against ya.\n" +
            `${verb} the fire to beat it out. ${verb} the pixel one\n` +
            "till it breaks, and ya get yer zombie back!"
          : "Careful now! This invasion's got HAZARDS. They'll grab yer zombies\n" +
            `right off the field, or block the way forward.\n${verb} one to damage it. ` +
            "Keep at it and it'll go away!"
      );
    }
    // The tutorial's fight: Tim says where the two things a first-timer has to find are, the
    // thought bubble that sends a zombie out and the special-move buttons. He speaks once the
    // scene is on screen (below), so the player can see what he is talking about.
    const tutorialFightTip = !!deps.tutorial?.inFirstFight;
    // Some invasions run on a rule nothing on the battlefield states — the Pirates'
    // Scallywag mirrors whatever attack speed you bring it. Tim gives that warning
    // once, before the first attempt, instead of the game only admitting it in the
    // defeat text after the fight has already been paid for.
    const tip = raidTip(raidId);
    if (tip && !hasSeenRaidTip(raidId)) {
      markRaidTipSeen(raidId);
      await deps.hud.timSays(tip);
    }
    deps.pauseFarmJobs();
    deps.raidActive = true;
    deps.world.visible = false;
    deps.hud.setRaiding(true); // battle scene takes over the screen
    const battleName = hasNights(setup.raid.id) && (setup.night > FIRST_NIGHT || setup.elite)
      ? `${setup.raid.name}: ${nightLabel(setup.night, setup.elite)}`
      : setup.raid.name;
    deps.hud.setBattleLoading(true, `Loading ${battleName}…`); // ...which is blank until it lands
    crumb("battle:launch", `${setup.raid.name} · ${setup.playerUnits.length} zombies`);
    deps.audio.enterRaid(setup.raid.music); // swap farm bed for this stage's battle BGM
    const epoch = shared.launchGate.stamp();
    shared.withBattleLoadTimeout(RaidScene.create(deps.app, {
      raid: setup.raid,
      assets: deps.assets,
      playerUnits: setup.playerUnits,
      enemyUnits: setup.enemyUnits,
      bossThrow: setup.bossThrow,
      bossSpecials: setup.bossSpecials,
      grabber: setup.grabber,
      crab: setup.crab,
      megaBot: setup.megaBot,
      summon: setup.summon,
      waveCadence: setup.waveCadence,
      wallTemplate: setup.wallTemplate,
      turnedTemplate: setup.turnedTemplate,
      sign: setup.sign,
      duel: setup.duel,
      bigTop: setup.bigTop,
      bubble: setup.bubble,
      bubbleWall: setup.bubbleWall,
      timeLimitMs: setup.timeLimitMs,
      doOrDieMs: setup.doOrDieMs,
      bossDropAtMs: setup.bossDropAtMs,
      bossGroundStationX: setup.bossGroundStationX,
      brainDrop: setup.brainDrop,
      concentration: setup.concentration,
      onStrike: (strike) => deps.audio.fightStrike(strike),
      onBrainRelease: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onZombieDeploy: (sourceKey) => deps.audio.brainForZombie(sourceKey),
      onVictory: () => deps.audio.playRaidVictory(),
      // ZF2's startEnrage puts up doOrDieSprite and swaps the battle bed for enrageBGM.
      onDoOrDie: () => deps.audio.enterRaid("enrageBGM.mp3"),
      confirmRetreat: () => setup.night > FIRST_NIGHT
        ? deps.hud.confirmInGame(
          trMsg`Retreat from ${nightLabel(setup.night, setup.elite)}?`,
          tr("This hour will count as a loss. Everything the earlier hours paid is already yours."),
          tr("Retreat")
        )
        : deps.hud.confirmInGame(tr("Retreat from invasion?"), tr("This invasion will count as a loss."), tr("Retreat")),
      onCheckpoint: undefined,
      onFinish: (outcome, finalTick, inputs) => {
        // The fight is over, so the TTL has nothing left to warn about: whatever the
        // settlement below returns is now the story, told by invasionSettlementNotice.
        shared.clearRaidExpiry();
        // ONLINE: the server prices the base win gold + first-clear XP AND rolls the
        // loot. finishRaid() credits none of it locally — it hands the reward back as
        // `serverReward`, which we submit through the balance client (POST /raid/finish).
        // That call also starts the server-owned cooldown and returns the authoritative
        // balance + lastRaidAt + the rolled drop, which the client reconciles.
        const online = deps.onlineFarm && !!shared.raidSessionId && !!deps.economy;
        const view = deps.raids.finishRaid(
          setup.raid, setup.party, outcome, setup.dice, online,
          setup.brainDrop, setup.brainEligible, setup.elite, setup.tier, setup.night
        );
        // The survivors in formation order: who fights the next night, if there is one.
        const survivorOrder = (survivors: string[]) =>
          setup.party.map((zombie) => zombie.id).filter((id) => survivors.includes(id));
        // Practice (raid/practice.ts) loses nobody for real, so there is nobody to revive.
        const casualtyParty = view.practice
          ? []
          : setup.party.filter((zombie) => outcome.losses.includes(zombie.id));
        let settlementPromise: Promise<api.RaidFinishResult> | null = null;
        if (online) {
          const sid = shared.raidSessionId!;
          shared.raidSessionId = null;
          const sr = view.serverReward;
          // The server's drop arrives after the result panel has opened, so patch it in
          // when it lands (the panel shows an empty Loot row until then).
          deps.economy!.onRaidSettled = (res) => {
            deps.economy!.onRaidSettled = null;
            // A session can be settled by something OTHER than the fight just played:
            // a boot-time abandon from another device that took the writer, or a raid
            // that outlived its 15-minute server TTL. /raid/finish then answers 200
            // with the ALREADY-STORED result, and patching those zeros in silently is
            // what let a won invasion read "0 gold, 0 brains, no loot" with nothing to
            // report. Say what happened instead of quietly overwriting the victory.
            // Pass the WHOLE result: the TTL branch is recognisable only by `expired`,
            // since its stored body carries no outcome for a rule to compare against.
            const settlement = invasionSettlementNotice(outcome, res);
            if (settlement) {
              deps.hud.setRaidResultNotice(settlement.notice);
              deps.hud.showToast(tr(settlement.toast), 8000);
            }
            if (res.outcome) deps.zombies.applyServerRaidOutcome(res.outcome.survivors, res.outcome.losses);
            // Online the tutorial's invade beat no longer rides the local quest event,
            // so advance it from the verified outcome as soon as it lands (closing the
            // result panel is the other, later, chance).
            deps.tutorial?.onRaidResolved();
            const drops: LootDrop[] = res.loot
              ? [{ name: res.loot.name, icon: deps.raids.lootIconFor(res.loot.name), qty: res.loot.qty ?? 1 }]
              : [];
            for (const extra of res.extraLoot ?? []) {
              drops.push({ name: extra.name, icon: deps.raids.lootIconFor(extra.name), qty: 1 });
            }
            if (res.newZombie) {
              if (!res.newZombie.received) {
                deps.zombies.grantReward(
                  res.newZombie.key,
                  deps.walk.tile.col,
                  deps.walk.tile.row,
                  res.newZombie.id,
                  res.newZombie.stored
                );
              }
              drops.push(deps.rewardZombieDrop(res.newZombie));
              deps.hud.showToast(
                trMsg`${tr(deps.zombieDefs.get(res.newZombie.key)?.name ?? "Rare zombie")} joined your ${res.newZombie.received ? tr("Received storage") : res.newZombie.stored ? tr("Mausoleum") : tr("farm")}!`
              );
            }
            deps.hud.setRaidResultLoot(drops, res.gold);
            deps.hud.setRaidResultBrains(res.brains ?? 0);
            if (res.cropUnlocks?.length) {
              deps.hud.setRaidResultCropUnlocks(res.cropUnlocks.map(
                (key) => deps.assets.plants.find((p) => p.key === key)?.name ?? key));
            }
            // "The night is still young": offered only on the server's word, which also
            // says who came home to fight it.
            if (res.nightOffer && res.outcome) {
              offerNight(setup.raid.id, res.nightOffer.night, survivorOrder(res.outcome.survivors),
                setup.concentration, res.nightOffer.elite ?? setup.elite, setup.dice, res.nightOffer.sessionId);
            }
          };
          // Submit win OR loss: a loss still finishes the session to start the cooldown.
          settlementPromise = deps.economy!.submitRaid(sid, finalTick, inputs, outcome, {
            gold: sr?.gold ?? 0,
            xp: sr?.xp ?? 0,
          });
          // submitRaid persists this transcript before its first await, so recovery now
          // resends the REAL fight rather than needing the fence.
          deps.economy!.setLiveRaid(null);
          // Always observe settlement, even when there were no casualties or the
          // player has not closed the result panel yet. If every idempotent retry
          // fails, a bootstrap still recovers any commit whose response was lost.
          void settlementPromise.catch(async (error) => {
            deps.economy!.onRaidSettled = null;
            const code = error instanceof api.ApiError ? error.code : "unknown_error";
            const verificationMessage = code === "truncated_transcript"
              ? "The invasion result could not be verified. No rewards were granted, and the normal invasion cooldown still applies."
              : code === "stale_ruleset"
                ? "The game was updated during this invasion. Its result could not be settled, and the normal invasion cooldown still applies."
                : null;
            try {
              await deps.economy!.refreshAuthoritative();
              deps.hud.showToast(tr(verificationMessage ?? `Invasion settlement failed (${code}). Your farm was resynced.`), 6000);
            } catch {
              deps.hud.showToast(
                verificationMessage
                  ? trMsg`${verificationMessage} Reconnecting will resync your farm.`
                  : trMsg`Invasion settlement failed (${code}). Reconnecting will resync your farm.`,
                6000
              );
            }
          });
        } else if (deps.onlineFarm && shared.raidSessionId) {
          // Signed in but no balance client (shouldn't happen): report finish for the
          // cooldown only; rewards were credited locally by finishRaid above.
          const sid = shared.raidSessionId;
          shared.raidSessionId = null;
          void api
            .raidFinish(sid, finalTick, inputs, outcome)
            .then((r) => {
              // An expired settlement starts no cooldown and sends no stamp to adopt.
              if (r.lastRaidAt == null) return;
              deps.state.syncRaidCooldown(serverTimestampToClient(
                r.lastRaidAt,
                r.serverTime ?? Date.now(),
              ));
            })
            .catch(() => {});
        }
        // OFFLINE the client is the authority, so it makes the night offer itself.
        if (!online && !view.practice && outcome.win && hasNights(setup.raid.id) && outcome.survivors.length) {
          queueMicrotask(() => offerNight(
            setup.raid.id, setup.night + 1, survivorOrder(outcome.survivors), setup.concentration, setup.elite, setup.dice));
        }
        deps.hud.openRaidResult(view, () => {
          if (deps.raidScene) {
            deps.app.stage.removeChild(deps.raidScene.container);
            deps.raidScene.destroy();
            deps.raidScene = null;
          }
          deps.raidActive = false;
          deps.resumeFarmJobs();
          deps.world.visible = true;
          deps.hud.setRaiding(false);
          deps.audio.exitRaid(); // battle over — hand the farm bed back
          // The win's XP (first clear or the repeat trickle) may have crossed a level
          // while the battle owned the screen. Celebrate it here, on the farm, with the
          // topbar visible again — and BEFORE the quest events below, which can grant XP
          // of their own and level the player a second time. Flushing first keeps the two
          // popups in the order they were earned.
          deps.flushLevelUps();
          // OFFLINE, advance raid quests only now that we're back on the farm. Online
          // the server already counted this win and its questChanges have been applied,
          // so posting again would count it twice (see src/raid/questEvents.ts).
          // `elite` and the fight's technique record ride along from the setup and the
          // sim outcome rather than through RaidResultView — the result PANEL has no use
          // for either, and widening its view type to carry quest plumbing would be the
          // wrong seam.
          // Practice advances no quest.
          if (!view.practice) {
            postRaidWinQuests(
              deps.questBus,
              { ...view, elite: setup.elite, feats: outcome.feats },
              setup.raid.name,
              deps.onlineFarm
            );
          }
          deps.tutorial?.onRaidResolved(); // finish post-win if the quest event did not
          // Any quest that completed during the battle celebrates now, on the farm.
          deps.flushQuestCompletions();

          // This fight's casualties join any the sitting's earlier nights left behind.
          deferredRevivals.push({ casualtyParty, settlementPromise });
          const next = nightContinue;
          nightContinue = null;
          if (next) {
            // On into the next night; the revival offer waits for the chain to end. If the
            // launch is refused (the night passed, a zombie went missing), end it here.
            lastLaunchRetryable = false; // see offerNight: only this launch's refusal counts
            void shared.launchGate.run(async () => launchRaid(next.raidId, next.partyIds, nightLaunchOpts(next)), false)
              .then((launched) => {
                if (!launched) nightLaunchFailed(next);
              });
            return;
          }
          // Online, a won Halloween night closed before its settlement landed does not know
          // yet whether a next night is on offer. Wait for it, so the revival dialog cannot
          // open under a night that launches straight after; an offer that does appear
          // takes the revivals over (offerNight).
          if (settlementPromise && outcome.win && hasNights(setup.raid.id)) {
            void settlementPromise.catch(() => null).then(() => {
              if (!nightOfferOpen && !deps.raidActive) offerRevivals(deferredRevivals.splice(0));
            });
            return;
          }
          offerRevivals(deferredRevivals.splice(0));
        });
      },
    })).then((scene) => {
      deps.hud.setBattleLoading(false);
      crumb("battle:ready", setup.raid.name); // ...and the gap to the launch crumb is the load
      if (!deps.raidActive || !shared.launchGate.isCurrent(epoch)) return scene.destroy(); // finished/aborted before load done
      deps.raidScene = scene;
      deps.app.stage.addChild(scene.container);
      if (tutorialFightTip) void deps.hud.timSays(TUTORIAL_BATTLE_TIP, "Let's go!");
      // Debug handle — dev builds only (window.ZF doesn't exist in prod). Guarded
      // so the missing global can't throw in production.
      if (import.meta.env.DEV) {
        (window as unknown as { ZF?: Record<string, unknown> }).ZF!.raidScene = scene;
      }
    }).catch((error) => {
      // The farm went into battle mode before this load was awaited, and every path
      // that takes it back out lives inside the scene's own onFinish — which a scene
      // that never built will never call. Hand the farm back here instead of leaving
      // the player on a frozen blank screen with only a reload to escape.
      // See the epic-boss chain: the catch is what removes this from the automatic
      // unhandledrejection capture, so it is recorded by hand instead.
      recordDiagnostic({
        at: Date.now(), kind: "error", where: "invasion-scene",
        message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      console.warn("[invasion] battle scene failed to load", error);
      crumb("battle:failed", setup.raid.name);
      shared.abandonBattle();
      // Same drop as the gated-launch path above: the server has a session open that
      // no battle will ever settle, so clear the fence and let the next invasion's
      // recovery retreat it (see EconomyClient.recoverResumableRaid). Until then the
      // party stays locked, so say so rather than inviting an immediate retry.
      shared.raidSessionId = null;
      shared.clearRaidExpiry();
      deps.economy?.setLiveRaid(null);
      deps.hud.showToast(
        tr("The battle could not be loaded. Your army is released when you next invade."),
        6000
      );
    });
    return true;
  };

  return { offerRevivals };
}
