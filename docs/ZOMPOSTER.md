# The Zomposter — endgame resource sink (design draft v2, 2026-12-12)

Owner idea: a building where level-45 players pour surplus **XP, gold or brains** (XP the
best rate). Every time it fills it pays one **Black Gold** (BG), which buys permanent
rewards. It is a stopgap until levels 46-50, and it stays useful after them.

**Owner calls so far (2026-12-12):**
- No limit on how many BG anyone can earn.
- The bin fill tops out at **50k zompost**.
- The 155M-gold account is botted; ignore it.
- A 7th veterancy rank is fine (10 ranks is the long-term plan).
- Zombeach Bum, Zula Girl, ZomHelga and Skittles come from here, rebalanced to be
  **strong**.
- Skittles is a **custom** zombie.
- It should raise army power "a decent amount". Unfinished endgame content (dual tiers,
  L46-50) will be tuned around it.

## 1. Where the endgame is (prod D1, read-only, 2026-12-11/12)

There are 91 accounts at L45 and **57 of them were active in the last 14 days**. Only 16
are active at L40-44.

| L45, active 14 d | p25 | median | p75 | p90 |
|---|---|---|---|---|
| Gold on hand | 612k | **1.74M** | 3.6M | 8.9M |
| Brains on hand | 26 | **69** | 240 | 934 |
| XP past the L45 line | 28k | **77k** | 165k | 427k |

**Last 7 days of L45 invasions.** One invasion pays about **6,000 gold, 230 XP and 0.9
brains**.

| Raider | Invasions / week | Gold / week | XP / week | Brains / week |
|---|---|---|---|---|
| Typical | ~20 | ~60-170k | ~1.5-10k | ~20-35 |
| Top quarter | ~100-300 | 0.65-1.25M | 30-100k | 100-330 |
| Two grinders | 1,500+ | 6-9M | 170-220k | 800-1,450 |

**Already unlocked:**
- **Farm size:** 29 are at 90x90.
- **Endless T8 (Legend, +30% veterancy):** 42 players.
- **Dual tiers:** nobody has cleared one, because the duals are practice-only. So prize
  crops have no route today.

## 2. Intake and the bin

| Deposit | Zompost |
|---|---|
| 1 XP (only XP past the L45 line) | **1** |
| 40 gold | 1 |
| 1 brain | 150 |

**XP never costs levels.** The Worker keeps an `xp_composted` counter and leaves
`balances.xp` alone. The XP you can compost is `xp − 218,000 − xp_composted`. Levels
keep reading total XP, so nobody falls behind on L46-50 when those ship.

**Bin size:**
- The first fill is **20,000 zompost**, then each fill costs **+20%**: 20k, 24k, 28.8k,
  34.6k, 41.5k, then **50k flat** forever.
- The first five fills total ~149k zompost.

| Player | Stockpile at launch | Fills at once | Then |
|---|---|---|---|
| Median | ~130k zompost | **4** | ~1 BG per month (~11k zompost/wk) |
| Top quarter | 0.4-1M zompost | 8-20 | 1-3 BG a week |
| Grinders | — | — | 5-8 BG a week |

**Uncapped BG means every power reward must have rising costs** (section 4). Unlimited
deposits flow into a **lifetime "Compost Level"** shown on the profile and friend board
(fun-only), plus cosmetics. That gives whales somewhere to go that is not raw power.

## 3. Ten reward lines

### 3.1 Compost specials (new acquisition routes)

All four are **Compost-only**. They are `rewardOnly`, they take mutations like Epics do,
and they can't be listed on the Black Market (otherwise a grinder becomes everyone's
supplier).

The target band is the endgame specials. On √(str·dex·con):
- Vagabond (20/8/21) = **58**
- Madame (19/8/20) = 55
- the boss variants ≈ 0.85-0.95 of the Vagabond

Today's rows are leftover seasonal stats: Zombeach Bum 28/1/15 = 20, Zula Girl 14/2/12 =
18, ZomHelga 6/5.67/12 = 20.

| Zombie | Group | Proposed str/dex/con | Ladder | Role / kit (slots 1-4) | Cost |
|---|---|---|---|---|---|
| **Zombeach Bum** | Regular | 26 / 5 / 22 | 56 | **Bruiser.** Big swings, slow. buffAllStats · chivalry · **doubleStrike** · **rage** | 4 BG |
| **Zula Girl** | Female | 17 / 10 / 18 | 55 | **Fastest striker in the game.** attackSpeedBuff · grace · **doubleStrike** · **stampede** (opening burst) | 4 BG |
| **ZomHelga** | Female | 14 / 6 / 30 | 50 | **Valkyrie tank** (the first real Female tank). attackSpeedBuff · grace · **shieldBar** · **support** | 4 BG |
| **Skittles** | any | **custom**, see 3.2 | ≤ 54 | build-your-own | 6 BG |

Every kit reuses abilities that already exist in `ABILITY_POOL`, so no new sim code is
needed. Each one sits just under the Vagabond on raw stats. They are distinct niches,
not upgrades. Owner may want signature abilities instead; Helga's Valkyrie is the
obvious candidate.

### 3.2 Skittles: the custom zombie

When you redeem one, you **build** it:

- **Species:** any of the **6 main species** (owner, 2026-12-16): Regular, Female, Large,
  Headless, Small or Garden. Species sets the rig, the formation row, the damage band
  and Mini Buddy eligibility. The look is that species' Silver body, with Skittles'
  candy-green skin and a flavour-coloured candy shell (mock-ups on the canvas).
- **Stats:** split a budget. **str + con + 2×dex = 52**. Each stat is at least 2, dex is
  at most 8. That is about 0.9 of a Vagabond's 57 on the same scale.
  - All-in str: 40/2/8.
  - Wall: 2/2/46.
  - Balanced: 20/5/22.
- **Abilities:** pick one per slot from a menu.
  - **Fighters (Regular, Female, Large, Headless, Small):**
    - **Slot 1:** buffAllStats, attackSpeedBuff, powerBuff, hitPointsBuff.
    - **Slot 2:** chivalry, grace, protect, tankHitPointsBuff (attachMini only on
      Large).
    - **Slot 3:** stun, bash, laserBeam, turboSpeed, doubleStrike, rage, shieldBar,
      teleport.
    - **Slot 4:** bashV2, zomBeam, block, doubleStrike, berserk, support, phase,
      unwrapped.
  - **Garden Skittles:** picks from **healer abilities only**: heal or hitPointsBuff,
    tankHitPointsBuff or protect, ressurect or shieldBar, healAOE or support. **No
    lasers.** A custom healer with a laser kit is the combination that breaks things.
  - **Never offered:** Resurrect II, Boundless Vitality, Slay Ride, Petrify, Explode.
    These are signature abilities, or one-of-a-kind effects whose balance depends on
    scarcity.
- **Flavour:** the colour you pick **is** its signature ability (section 3.2b). Every
  species has a default flavour, but you can choose any.
- **Respec:** 1 BG to rebuild it. That is a permanent, honest sink.

Server-side, the build is stored per unit (`roster_v3.custom_json`, migration). The sim
reads it at `buildPlayerUnits`. A Pot slot-1 Skittles keeps its build. Skittles can't be
traded.

### 3.2b Skittles' signature: brainstorm (owner to pick)

The signature ability is a **5th, always-on slot** that no other zombie has, and it
doesn't use up one of the four picks. Each option is aimed at roughly one tier-3
ability's worth of power.

**A. Taste the Rainbow: the flavour IS the ability (recommended).** The candy colour
you pick sets a small unique effect. That makes the colour a real build decision, and
lets an army hold up to six Skittles that all play differently.

| Flavour | Default species | Effect |
|---|---|---|
| Cherry (red) | Regular | **Sugar Rush:** +30% attack speed for the first 8 s after it deploys |
| Grape (purple) | Female | **Grape Juice:** heals the zombie in front of it for 8% of the damage it deals |
| Orange | Large | **Hard Candy:** takes 25% less damage from boss throws and projectiles |
| Lemon (yellow) | Headless | **Sour Puss:** each hit makes its target deal 5% less damage, stacking to 3 |
| Blue Raspberry | Small | **Brain Freeze:** 8% chance a hit freezes the target for 1.5 s |
| Strawberry (pink) | Garden | **Sugar Coat:** once per fight, the first ally that would fall is left at 1 Life behind a shield worth 20% of its Life |
| Lime (green) | any | **Sticky:** the first hit on each new enemy slows its attacks by 20% for 4 s |

**B. Candy Shell.** The first 3 hits on Skittles do nothing. The shell visibly cracks,
then breaks. Simple and readable, but it does the same job as Phase / Unwrapped.

**C. Rainbow Burst.** When Skittles falls it bursts. Every living zombie gets +15%
damage for 10 s, and enemies within reach are stunned for 1 s. That turns its death
into a moment, but it rewards losing it, which runs against the loss-less target.

**D. Copycat Candy.** It copies the slot-4 ability of the zombie deployed just before it.
Deep for theorycrafters, but opaque in the moment, and it multiplies the strongest
signatures.

**E. Share the Pack.** On deploy, 3 random allies each get a random flavour from table A
for the whole fight. Fun and swingy. Seeded per session so replays verify, but it
can't be planned around.

**Recommendation: A.** It gives the colour picker a purpose and makes six Skittles
genuinely different. Each flavour is a small, one-line hook (most reuse existing sim
pieces: stun, heal-on-hit, damage reduction, buff timers). It also leaves C as a fun
later ability for a different zombie.

### 3.3 Veterancy ranks 7 and 8 (owner-approved 2026-12-13)

| Rank | Name (draft) | Cost | Needs |
|---|---|---|---|
| 7 | Mythic | 6 BG | Legend (Endless T8) or rank 6 bought here |
| 8 | Eternal | 12 BG | rank 7 |

**Rank 6 for anyone without Endless T8 costs 4 BG.** That way the Zomposter never
skips Endless, it is just a second road there. **Ranks 9-10 are deliberately NOT here.**
Hold them for the L46-50 / dual t10 rewards, so that content has its own power to hand
out. Everything here caps at **rank 8 = +40%**, against +30% today.

### 3.4 Tonics: per-zombie upgrades with choices

One BG buys **3 tonics**. Each zombie has **3 tonic slots**. A slot holds ONE tonic and
can be overwritten by spending another tonic. That makes tonics a **build decision**,
not a stack-everything treadmill.

**Stat tonics:**
- **Brawn:** +8% str.
- **Hide:** +8% con.
- **Reflex:** +4% dex, half-rate because dex is the dangerous stat.

**Trait tonics:** small, situational, and the interesting part.

| Tonic | Effect |
|---|---|
| **Second Wind** | First time below 25% Life, heal 15% (once per fight) |
| **Trailblazer** | Deploys 1.5 s earlier in the queue (helps rear Gardens that the deploy queue starves) |
| **Thick Skull** | Immune to the first stun each fight |
| **Bounty Hunter** | +10% gold from invasions it survives (economy) |
| **Brain Sniffer** | +2% brain chance per invasion it's deployed in, max 3 per army (economy) |
| **Green Thumb** | Gardens only: +3% fertilize chance (economy) |

- **Power ceiling** from 3 stat slots: about +24% on one stat, or a spread like
  +8/+8/+4.
- **A tonic stays with the zombie through Pot slot 1** and is lost if the zombie is
  eaten in slot 2, sold or traded.
- **Why not just "+X% forever":** the 3-slot overwrite cap bounds power, and the trait
  menu makes a maxed army a set of choices.

### 3.5 Economy boosts (account-wide, permanent, laddered; owner-approved 2026-12-13)

Each line has 5 ranks, costing **2 / 3 / 5 / 8 / 13 BG** (Fibonacci). A full line is
31 BG.

| Boost | Per rank | At max | Note |
|---|---|---|---|
| **Brain Luck** | +4% invasion brain chance | +20% (~+0.2 brains/invasion) | brains are premium, so small steps |
| **Harvest Bonus** | +6% crop sell price | +30% | crops net little at L45; harmless |
| **Green XP** | +6% crop XP | +30% | **flag:** speeds L46-50; fine if intended |
| **Spoils** | +3% invasion gold | +15% | feeds back into compost; kept small |
| **Pot Luck** | +3% Pot tier-5 promotion chance (25% base) | +15% | |

### 3.6 Brain Tree (owner-approved 2026-12-13)

A placeable tree, harvested **once every 48 h for 1 brain**. The clock is server-owned
and does **not** bank (an unharvested tree just waits, ripe), so it rewards checking in,
not hoarding.

- **Cap: 5 trees.** The 1st tree costs 3 BG, the 2nd 5, the 3rd 8, the 4th 13 and the
  5th 21.
- Five trees pay about **17-18 brains a week**, roughly half of a typical raider's
  invasion brains.
- No compost loop: a tree's ~3.5 brains a week compost back for only ~500 zompost.
- **Art:** five looks, one per tree you own, so a full grove reads as an achievement
  (see the mock-up page).

### 3.6b Endless shed storage (owner-approved 2026-12-13)

The gold shed ladder ends at storage17 (600 slots, 1.725M). Past that, **1 BG buys +16
shed slots, flat, with no limit**.

- Item storage only. The Mausoleum / zombie crypt is NOT part of this.
- It needs storage17 placed.
- It stacks with Endless T6/T9+ shed slots.
- `shedCapacityOf` adds `compostShedSlots` on top of the placed shed's tier, as Endless
  already does.
- Storage isn't power, so this is the safe bottomless sink the uncapped BG needs.

### 3.7 100x100 farm

**3 BG** to unlock, then you buy it for **6M gold / 40 brains** (ladder 4M/30 → 6M/40).
It needs 90x90 owned. This settles the "final is 100x100" question.

### 3.8 Prize crops

**2 BG each** unlocks planting, as the alternate route to the dual t5/t10 clears. It
lets prize crops ship now: `cropUnlocked` reads `tiers OR compost`. Follow the
PRIZE_CROPS.md checklist (ruleset bump plus harness).

### 3.9 Consumables (the bottomless, power-free sink)

| Item | Cost |
|---|---|
| Rich Compost ×10 (next harvest on a plot is fertilized) | 1 BG |
| Pot Catalyst (one combine finishes instantly and rolls promotion twice) | 1 BG |
| Fresh Start (wipe a zombie's tonic slots, refunds nothing) | free |

### 3.10 Cosmetics (bottomless)

- **Zombie dye:** custom tint on any unit (the `color` column already exists). 1 BG.
- **Zomposter skins and farm decor:** a golden bin, a steaming heap that grows with
  Compost Level, and so on.
- **Titles by Compost Level:** Mulcher → Rotmonger → Compost Baron.

## 4. Power budget: how strong a maxed account gets

Take a fully invested army against today's L45 + Legend:

| Source | Effect | Multiplier on str×con |
|---|---|---|
| Ranks 7-8 | 1.40 / 1.30 on each stat | ~1.16x |
| 3 stat tonics per zombie | ~+16% on str×con for a mixed build | ~1.16x |
| Compost specials | sidegrades, no ceiling change | ~1.0x |
| **Total** | | **~1.35x effective** |

That is "decent, not insane": about one tier of difficulty. Ordinary invasions are
already beaten at expert, so nothing shipped changes.

**Tune the dual t5-t10 and L46-50 content against two reference armies:**
- an **L45 + Legend** army
- a **Rank 8 + tonics** army

The 1.17x headroom measured above the hardest fight shows a maxed composter WILL
trivialise duals tuned to today's armies. That is why they should be tuned after this
ships.

**PvP (friend invasions)** is fun-only. The asymmetry there is accepted; say so in the
announcement.

## 5. Implementation sketch (not started)

**State:**
- Gameplay core doc fields, no migration needed: `compostCp`, `compostFills`,
  `blackGold`, `xpComposted`, `compostLevel`, `vetBought`, `econRanks{}`, `unlocks{}`,
  `brainTrees[]` (each with a `nextAt`).
- **Migration:** `roster_v3.tonics_json` and `roster_v3.custom_json`.

**Commands:** `compost.deposit`, `compost.redeem`, `compost.tonic`, `compost.build`
(Skittles) and `brainTree.harvest`. All are Worker-validated and ledgered.

**Ruleset bump:** tonics, vet ranks 7-8, new special stats and the Skittles build are all
sim inputs.
- `maxVetRank = 5 + endless + compost`. Extend `VET_RANKS` and `VET_THRESHOLDS` to 8.
- Trait tonics need small sim hooks. Second Wind / Thick Skull / Trailblazer are new;
  the economy ones are settlement-only.

**Release:** Worker first, as usual. The new specials and Skittles also need art (rig
check) and almanac rows.

## 6. Open questions for the owner

1. **Green XP boost:** OK that it speeds the climb through L46-50?
2. **Signature abilities** for Zombeach Bum / Zula Girl / ZomHelga, or do the
   existing-ability kits do?
3. **Shed price:** 1 BG per +16 slots flat, or rising slowly?
