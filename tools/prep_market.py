#!/usr/bin/env python3
"""Enrich the crop/zombie catalog JSON with authoritative economy data.

Source of truth: ZF2R_extracted/data/json/gameplay/Market.json (the game's own
market table). This joins the CURATED catalog (the subset of crops/zombies that
already have extracted sprite art, in public/assets/plants.json + zombies.json)
against Market.json and writes back the authoritative fields:

  plants:  cost, sell (=price), growMs (=growTime*1000), level (unlock), xp
  zombies: cost, growMs, level, xp, brainsNeeded, category,
           + group/className/classColor (taxonomy) + str/dex/con/focus (UnitStats)

The curated SET and order (which crops have art) are preserved as-is; only the
per-entry economy numbers are refreshed from source. Re-runnable / idempotent.

Three Reforged retunes override the source and are applied AFTER the join, so a
re-run cannot revert them: brain prices (all catalogs), the regular crops'
level/cost/sell/xp rebalance, and the market mutants' unlock levels + colour
class. All of them live in tools/reforge_economy.py.

Run from the repo root (the folder containing ZF2R_extracted/ and zombiefarm/):
    python zombiefarm/tools/prep_market.py
"""
import json
import os
import re
import sys

from reforge_economy import (
    CROP_REBALANCE, MUTANT_BIT_REBALANCE, MUTANT_CLASS_REBALANCE, MUTANT_REBALANCE,
    SPECIAL_STAT_REBALANCE,
    brain_price, merge_prize_crops, rebalance_crop, rebalance_mutant, rebalance_mutant_bit,
    rebalance_mutant_class, rebalance_special_stats,
)

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
GAMEPLAY = os.path.join(ROOT, "ZF2R_extracted", "data", "json", "gameplay", "Market.json")
UNITSTATS = os.path.join(ROOT, "ZF2R_extracted", "data", "json", "gameplay", "UnitStats.json")
SPECIAL_ZOMBIES = os.path.join(ROOT, "ZF2R_extracted", "data", "json", "gameplay", "Zombies.json")
ASSETS = os.path.join(ROOT, "zombiefarm", "public", "assets")
PLANTS = os.path.join(ASSETS, "plants.json")
ZOMBIES = os.path.join(ASSETS, "zombies.json")

CATMAP = {"zombie": "normal", "special": "special", "mutation": "mutant"}

# The reforged Market deliberately exposes only this small permanent set of
# plantable named specials. Other Special-category zombies retain their quest,
# event, voucher, or collection routes but do not appear as zombie crops.
GREEN_FLOWER = {
    "className": "Silver", "classColor": "#cfd4dd", "tier": 4,
    "str": 5.5, "dex": 2.0, "con": 4.5, "focus": 70.0,
    "cost": 0, "brainsNeeded": False, "growMs": 86400000,
    "ticket": "green_flower_ticket", "noInstaGrow": True,
}

MARKET_SPECIALS = {
    "Bombie",
    "Crazy Zombie",
    "Cupid Zombie",
    "Dapper Zombie",
    "Granny Zombie",
}

# ---- Authored (Reforged-only) zombies ----------------------------------------
# Species with no row in ZF2's Market.json or UnitStats.json at all, so the source
# join above cannot produce them. Kept as complete literals: a re-run rewrites the
# row from here rather than dropping it, and `specialSprite` keeps it out of the
# source-enrichment loop (which would otherwise report it as unmatched and exit 1).
#
# Video Game Zombie — the pixel zombie of the "Zombies vs Video Games" invasion
# (raid 9, unlock level 43) as a playable species: THAT INVASION'S RARE ZOMBIE
# (src/raid/zombieDrops.ts, 2% like the Aliens' — it is never planted, hence
# marketHidden; the brain cost is its sell/Black Market value). A SPECIAL like the
# other invasion prizes (category "special", Special class, group Regular): Pot slot 1
# only, level-20 Black Market gate. (It shipped as a normal-category zombie; the owner
# reclassified it 2026-09-08.) Its elite is the Boss Zombie below. Stats: the Crazy Zombie's shape
# (19 / 2 / 28 / 100, dex one step up) scaled x1.48 by the prize re-fit (see
# SPECIAL_STAT_REBALANCE in reforge_economy.py) so that, wearing the damage set, it
# sat ON the prize line at level 43 (~2,028), then its con cut by a fifth (43 -> 34,
# owner's call 2026-09-08) and every stat rounded to a whole number: ~1,850 with the
# damage set, well under the Vagabond (~2,085).
# Its art is a frame strip, exported by tools/prep_assets.py export_video_game_zombie.
AUTHORED_ZOMBIES = [
    {
        "key": "ZombieActorRegularVideoGame", "name": "Video Game Zombie",
        "cost": 6, "growMs": 86_400_000, "category": "special", "level": 43, "xp": 2,
        "brainsNeeded": True, "group": "Regular",
        "className": "Special", "classColor": "#c077ff",
        "str": 30, "dex": 2.1, "con": 34, "focus": 100.0,
        "mutation": 0, "tier": 5, "specialSprite": "video_game_zombie.png",
        "rewardOnly": False, "marketHidden": True,
    },
    # The Video Games' promoted (Brain Ticket) prize: the pixel zombie's palette swap
    # (tools/prep_assets.py DERIVED_FLIPBOOK_ZOMBIES), the way a game's final boss is
    # the same sprite in a stronger colour. Priced like the other promoted prizes
    # (twice the base zombie). Stats: the Video Game Zombie's shape x1.125 (str) —
    # the elite rule's 200 above the prize line — with its con then cut by a fifth
    # like the base's (48 -> 39, owner's call 2026-09-08), whole numbers throughout:
    # ~2,035 with the damage set, a hair under the Vagabond (~2,085). The rarest zombie
    # in the game (4.5% on a ticket win of the hardest raid).
    {
        "key": "ZombieActorRegularFinalBoss", "name": "Boss Zombie",
        "cost": 12, "growMs": 86_400_000, "category": "special", "level": 43, "xp": 2,
        "brainsNeeded": True, "group": "Regular",
        "className": "Special", "classColor": "#c077ff",
        "str": 33, "dex": 2.1, "con": 39, "focus": 100.0,
        "mutation": 0, "tier": 5, "specialSprite": "final_boss_zombie.png",
        "rewardOnly": False, "marketHidden": True,
    },
    # The Boss Zombie's three uncommon colour variants (owner, 2026-10-25): each is a 1-in-7
    # roll of the Boss Zombie's own drop (src/raid/zombieDrops.ts), a palette swap of it
    # (tools/prep_assets.py DERIVED_FLIPBOOK_ZOMBIES) and a SIDEGRADE of the Vagabond, reshaped
    # around its abilities (src/zombie/traits.ts SPECIAL_ABILITIES). Priced as the Boss Zombie.
    # On the damage-set yardstick (videoGameZombie.test.ts; the Vagabond ~2,085):
    #   Omega (red)    glass cannon, ~2,110: low con, a lot of str; Rage + Berserk.
    #   Mega (blue)    tank, ~1,870: high con, low str; Shield Bar + Support. Held ~10% under
    #                  because the shield is worth more than a stat line — at 46 con it still
    #                  out-survived every other candidate in the harness (fitted 2026-10-25).
    #   Secret (silver) fast, ~2,055: low str and con, twice the dex; Teleport + Phase.
    {
        "key": "ZombieActorRegularOmegaBoss", "name": "Omega Boss Zombie",
        "cost": 12, "growMs": 86_400_000, "category": "special", "level": 43, "xp": 2,
        "brainsNeeded": True, "group": "Regular",
        "className": "Special", "classColor": "#c077ff",
        "str": 55, "dex": 2.1, "con": 25, "focus": 100.0,
        "mutation": 0, "tier": 5, "specialSprite": "omega_boss_zombie.png",
        "rewardOnly": False, "marketHidden": True,
    },
    {
        "key": "ZombieActorRegularMegaBoss", "name": "Mega Boss Zombie",
        "cost": 12, "growMs": 86_400_000, "category": "special", "level": 43, "xp": 2,
        "brainsNeeded": True, "group": "Regular",
        "className": "Special", "classColor": "#c077ff",
        "str": 22, "dex": 2.1, "con": 46, "focus": 100.0,
        "mutation": 0, "tier": 5, "specialSprite": "mega_boss_zombie.png",
        "rewardOnly": False, "marketHidden": True,
    },
    {
        "key": "ZombieActorRegularSecretBoss", "name": "Secret Boss Zombie",
        "cost": 12, "growMs": 86_400_000, "category": "special", "level": 43, "xp": 2,
        "brainsNeeded": True, "group": "Regular",
        "className": "Special", "classColor": "#c077ff",
        "str": 25, "dex": 4.2, "con": 31, "focus": 100.0,
        "mutation": 0, "tier": 5, "specialSprite": "secret_boss_zombie.png",
        "rewardOnly": False, "marketHidden": True,
    },
    # The Aliens' promoted invasion prize: a derived recolour of the Zastronaut
    # (tools/prep_assets.py DERIVED_SPECIAL_ZOMBIES), so it has no source row. Priced
    # and levelled like the other promoted prizes (Sheriff: twice the base zombie).
    # Stats follow the invasion-prize re-fit (see SPECIAL_STAT_REBALANCE in
    # reforge_economy.py): the elite Aliens prize, fitted 200 above the Epic line at
    # level 36 (x2.16 of its first-pass 10.5 / 3.67 / 17.2, the Zastronaut +20%) and
    # then held a step UNDER the Boss Zombie, the harder invasion's elite prize
    # (owner's call, 2026-09-08) — 21 / 3.67 / 34 against its 33 / 2.1 / 39.
    {
        "key": "ZombieActorZosmonaut", "name": "Cozmonaut",
        "cost": 10, "growMs": 86_400_000, "category": "special", "level": 25, "xp": 1,
        "brainsNeeded": True, "group": "Regular",
        "className": "Special", "classColor": "#c077ff",
        "str": 21, "dex": 3.67, "con": 34, "focus": 100.0,
        "mutation": 0, "tier": 5, "specialSprite": "zosmonaut.png",
        "rewardOnly": False, "marketHidden": True,
    },
    # The Zombozo: a Mini zombie in the Circus's little clown's costume, cut from the
    # enemy art (tools/prep_assets.py CUT_SPECIAL_ZOMBIES). Proposed as the Circus
    # invasion's rare zombie. Its shape is the Zombricaun's, the Small family's other
    # tier-5 (7.5 / 4.4 / 8.8), scaled x1.13 by the invasion-prize re-fit (see
    # SPECIAL_STAT_REBALANCE in reforge_economy.py) to sit on the prizes' line at the
    # Circus's level 12 AS A MINI: the line is taken at the Mini family's 0.86 of the
    # Regular one, the ratio the Small tier-5 holds against the Regular tier-5 on the
    # same yardstick. Level = the Circus's unlock level.
    {
        "key": "ZombieActorZombozo", "name": "Zombozo",
        "cost": 5, "growMs": 86_400_000, "category": "special", "level": 12, "xp": 1,
        "brainsNeeded": True, "group": "Small",
        "className": "Special", "classColor": "#c077ff",
        "str": 8, "dex": 4.5, "con": 10, "focus": 100.0,
        "mutation": 0, "tier": 5, "specialSprite": "zombozo.png",
        "rewardOnly": False, "marketHidden": True,
    },
    # The Christmas event (owner, 2026-12-11): the Reindeer family, tanky Regulars with no
    # laser, and Zanta, a brute who hits nearly as hard as the top prizes once mutated
    # (~1,895 on the damage-set yardstick; the Vagabond ~2,085). Rudolph is the Reindeer with
    # better stats; Blitzen, Prancer and Jack Frost are Holly leaderboard prizes.
    # Art: tools/christmas_zombies.py. Abilities: SPECIAL_ABILITIES in src/zombie/traits.ts.
    # Reindeer str is 72% of where it started and Zanta's 90% (owner, 2026-12-11): Stampede's
    # five tripled swings carry the opening, and past about a minute a sleigh army falls behind
    # a Vagabond army. The rarer reindeer stay the stronger ones.
    {"key": "ZombieActorRegular3Tier5", "name": "Reindeer Zombie", "cost": 5, "growMs": 86400000, "category": "special", "level": 20, "xp": 2, "brainsNeeded": True, "group": "Regular", "className": "Special", "classColor": "#c077ff", "str": 11.5, "dex": 2.1, "con": 34, "focus": 100.0, "mutation": 0, "tier": 5, "specialSprite": "reindeer_zombie.png", "rewardOnly": False, "marketHidden": True},
    {"key": "ZombieActorLarge3Tier5", "name": "Zanta Clause", "cost": 10, "growMs": 86400000, "category": "special", "level": 20, "xp": 2, "brainsNeeded": True, "group": "Large", "className": "Special", "classColor": "#c077ff", "str": 49.5, "dex": 1.3, "con": 25, "focus": 100.0, "mutation": 0, "tier": 5, "rewardOnly": False, "marketHidden": True},
    {"key": "ZombieActorRegularRudolph", "name": "Rudolph Zombie", "cost": 8, "growMs": 86400000, "category": "special", "level": 20, "xp": 2, "brainsNeeded": True, "group": "Regular", "className": "Special", "classColor": "#c077ff", "str": 13, "dex": 2.1, "con": 37, "focus": 100.0, "mutation": 0, "tier": 5, "specialSprite": "rudolph_zombie.png", "rewardOnly": False, "marketHidden": True},
    {"key": "ZombieActorRegularBlitzen", "name": "Blitzen Zombie", "cost": 10, "growMs": 86400000, "category": "special", "level": 20, "xp": 2, "brainsNeeded": True, "group": "Regular", "className": "Special", "classColor": "#c077ff", "str": 13.7, "dex": 2.1, "con": 39, "focus": 100.0, "mutation": 0, "tier": 5, "specialSprite": "blitzen_zombie.png", "rewardOnly": False, "marketHidden": True},
    {"key": "ZombieActorRegularPrancer", "name": "Prancer Zombie", "cost": 11, "growMs": 86400000, "category": "special", "level": 20, "xp": 2, "brainsNeeded": True, "group": "Regular", "className": "Special", "classColor": "#c077ff", "str": 14.4, "dex": 2.1, "con": 40, "focus": 100.0, "mutation": 0, "tier": 5, "specialSprite": "prancer_zombie.png", "rewardOnly": False, "marketHidden": True},
    {"key": "ZombieActorLargeJackFrost", "name": "Jack Frost", "cost": 12, "growMs": 86400000, "category": "special", "level": 20, "xp": 2, "brainsNeeded": True, "group": "Large", "className": "Special", "classColor": "#c077ff", "str": 58, "dex": 1.3, "con": 26, "focus": 100.0, "mutation": 0, "tier": 5, "specialSprite": "jack_frost.png", "rewardOnly": False, "marketHidden": True},
    # The Obsidian tier: six GRAVESTONE zombies above the Silvers, one unlocking per
    # level from 40 to 45 in the Silvers' order (Garden, Large, Small, Girl, Headless,
    # Regular), planted once the Obsidian Grave is placed (tools/prep_placeables.py).
    # Designed with the owner 2026-09-24; art from tools/obsidian_zombies.py. Keys say
    # Tier6 because the source spent Tier5 on the seasonal specials (Zombotron...).
    # Stats: each beats the strongest zombie a player can PLANT in its body type on
    # sqrt(DPS x HP) (Cupid, Dapper, Granny, Bombie, Crazy; the Small has none, so the
    # Imp) and stays under the Aliens' and Video Games' prizes (regular and elite),
    # the rare drops on offer at these levels. (The Zombinator does out-score the
    # level 25-31 prizes: Deputy, MerZombie, Zombie Bot, Omega Zombie Bot.) Dex matches the family's ordinary ladder except the Nightshade's 3: a
    # heal is half the healer's power once per 2/dex s, and the Cupid (13.5 / 3)
    # already out-heals every ordinary Garden, so the Nightshade needed its speed.
    # Gold, not brains, like every ordinary gravestone zombie; roughly twice the
    # Silver's price, with longer grows.
    {
        "key": "ZombieActorGardenTier6", "name": "Nightshade Zombie",
        "cost": 450, "growMs": 86_400_000, "category": "normal", "level": 40, "xp": 2,
        "brainsNeeded": False, "group": "Garden",
        "className": "Obsidian", "classColor": "#9480c8",
        "str": 14, "dex": 3, "con": 16, "focus": 75.0,
        "mutation": 0, "tier": 6, "specialSprite": "nightshade_zombie.png",
        "rewardOnly": False, "marketHidden": False,
    },
    {
        "key": "ZombieActorLargeTier6", "name": "ZomTitan",
        "cost": 250, "growMs": 28_800_000, "category": "normal", "level": 41, "xp": 1,
        "brainsNeeded": False, "group": "Large",
        "className": "Obsidian", "classColor": "#9480c8",
        "str": 25, "dex": 1.3, "con": 18, "focus": 80.0,
        "mutation": 0, "tier": 6, "specialSprite": "zomtitan.png",
        "rewardOnly": False, "marketHidden": False,
    },
    {
        "key": "ZombieActorSmallTier6", "name": "Zemon",
        "cost": 170, "growMs": 1_800_000, "category": "normal", "level": 42, "xp": 1,
        "brainsNeeded": False, "group": "Small",
        "className": "Obsidian", "classColor": "#9480c8",
        "str": 10.5, "dex": 4, "con": 11, "focus": 95.0,
        "mutation": 0, "tier": 6, "specialSprite": "zemon.png",
        "rewardOnly": False, "marketHidden": False,
    },
    {
        "key": "ZombieActorGirlTier6", "name": "Zomchantress",
        "cost": 140, "growMs": 21_600_000, "category": "normal", "level": 43, "xp": 1,
        "brainsNeeded": False, "group": "Female",
        "className": "Obsidian", "classColor": "#9480c8",
        "str": 10.5, "dex": 3.5, "con": 16.5, "focus": 90.0,
        "mutation": 0, "tier": 6, "specialSprite": "zomchantress.png",
        "rewardOnly": False, "marketHidden": False,
    },
    {
        "key": "ZombieActorHeadlessTier6", "name": "Plasmahead",
        "cost": 125, "growMs": 21_600_000, "category": "normal", "level": 44, "xp": 1,
        "brainsNeeded": False, "group": "Headless",
        "className": "Obsidian", "classColor": "#9480c8",
        "str": 12.5, "dex": 1, "con": 33, "focus": 95.0,
        "mutation": 0, "tier": 6, "specialSprite": "plasmahead.png",
        "rewardOnly": False, "marketHidden": False,
    },
    {
        "key": "ZombieActorRegularTier6", "name": "Zombinator",
        "cost": 110, "growMs": 21_600_000, "category": "normal", "level": 45, "xp": 1,
        "brainsNeeded": False, "group": "Regular",
        "className": "Obsidian", "classColor": "#9480c8",
        "str": 20, "dex": 2, "con": 30, "focus": 85.0,
        "mutation": 0, "tier": 6, "specialSprite": "zombinator.png",
        "rewardOnly": False, "marketHidden": False,
    },
]

# Brain prices take the shared brainflation retune (see tools/reforge_economy.py).
# Without it this script silently reverted the retune on every re-run, snapping all
# 55 brains-priced zombies back to their ZF2 values (5 -> 50, 20 -> 200, 40 -> 400).
# The permanent plantable specials are priced flat rather than from source.
MARKET_SPECIAL_BRAIN_COST = 5

# ---- Zombie taxonomy (Phase 3) ---------------------------------------------
# Keys look like ZombieActor<Group><Tier?><Suffix?>. The GROUP token (with a
# trailing seasonal-variant digit stripped) maps to a display family; the Tier
# number maps to a colour CLASS. Named variants with no Tier (Crazy, Cupid) are
# the "Yellow" uniques. This mirrors src/zombie/taxonomy.ts.
GROUP_FAMILY = {
    "Regular": "Regular", "Girl": "Female", "Small": "Small",
    "Large": "Large", "Headless": "Headless", "Garden": "Garden",
}
TIER_CLASS = {
    "1": ("Green", "#7bd84a"),
    "2": ("Blue", "#5aa8ff"),
    "3": ("Red", "#ff5a4a"),
    "4": ("Silver", "#cfd4dd"),
    "5": ("Special", "#c077ff"),
    # The gravestone tier above the Silvers (tools/obsidian_zombies.py).
    "6": ("Obsidian", "#9480c8"),
}
YELLOW = ("Yellow", "#ffd24a")


def classify(key):
    """(group, className, classColor) from a ZombieActor key."""
    body = re.sub(r"^ZombieActor", "", key)
    # Family = the leading group token (longest known prefix wins so "Regular"
    # matches before nothing); seasonal variant digits (Regular2) are ignored.
    group = "Regular"
    for fam in sorted(GROUP_FAMILY, key=len, reverse=True):
        if body.startswith(fam):
            group = GROUP_FAMILY[fam]
            break
    m = re.search(r"Tier(\d)", body)
    tier = m.group(1) if m else None
    if tier and tier in TIER_CLASS:
        cls, color = TIER_CLASS[tier]
    else:
        cls, color = YELLOW  # no tier -> named unique (Crazy, Cupid, ...)
    return group, cls, color


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def main():
    market = load(GAMEPLAY)["Entries"]
    unitstats = load(UNITSTATS)
    plant_src = {
        e["name"]: e
        for e in market
        if e.get("category") == "crop" and e.get("subCategory") == "plant"
    }
    zombie_src = {}
    for e in market:
        if e.get("category") == "crop" and e.get("subCategory") in CATMAP:
            # First entry per unitKey wins (duplicates share level/xp).
            zombie_src.setdefault(e.get("unitKey"), e)

    missing = []

    # ---- plants: join by display name ----
    # The prize crops (reforge_economy.PRIZE_CROPS) are not in Market.json, so they skip
    # the join; they are merged back from their own table just before the sort below.
    plants = [p for p in load(PLANTS) if not p.get("prize")]
    rebalanced = 0
    for p in plants:
        s = plant_src.get(p["name"])
        if not s:
            missing.append(f"plant {p['name']}")
            continue
        p["cost"] = s.get("cost", p.get("cost", 0))
        p["sell"] = s.get("price", p.get("sell", 0))
        p["growMs"] = (s.get("growTime") or 900) * 1000
        p["level"] = s.get("level", 1)
        p["xp"] = s.get("xp", 1)
        # The regular crops take the rebalance (see tools/reforge_economy.py) LAST,
        # so it wins over the source values just read. Grow time is not rebalanced.
        # Without this the join above would revert the whole thing on every re-run.
        rebalanced += rebalance_crop(p["key"], p)
        # Standalone 27-58px produce art used by the source Market and harvest
        # pickup animation. This is intentionally distinct from the full plot art.
        p["icon"] = s["spriteSheet"]

    unknown = set(CROP_REBALANCE) - {p["key"] for p in plants}
    if unknown:
        # A typo or a renamed key would otherwise be a silent no-op that quietly
        # leaves that crop on its ZF2 economy.
        print("ERROR rebalance keys not in plants.json:", *sorted(unknown), sep="\n  ")
        sys.exit(1)

    # ---- zombies: join by unitKey (== catalog key) ----
    zombies = load(ZOMBIES)
    remutanted = 0
    rebit = 0
    reclassed = 0
    named = load(SPECIAL_ZOMBIES)["Entries"]
    # Named specials use dedicated rigs rather than the shared ZombieSheet model.
    # `reward_only` is deliberately narrower than the source's market visibility:
    # Epic-event prizes are earned, while the other named premium specials retain
    # their authored Market route.
    for source_name, key, sprite, group, reward_only in [
        ("Bombie", "ZombieActorBombie", "bombie.png", "Headless", False),
        ("Brock Coley", "ZombieActorBrockColey", "brock_coley.png", "Regular", True),
        ("Dapper Zombie", "ZombieActorDapper", "dapper_zombie.png", "Large", False),
        ("Deputy Zombie", "ZombieActorDeputy", "deputy_zombie.png", "Regular", False),
        ("Forest Zombie", "ZombieActorForest", "forest_zombie.png", "Female", False),
        ("George Washington", "ZombieActorGeorgeWashington", "george_washington.png", "Regular", False),
        ("Granny Zombie", "ZombieActorGranny", "granny_zombie.png", "Female", False),
        ("John Hancock", "ZombieActorJohnHancock", "john_hancock.png", "Regular", False),
        ("Madame Zombie", "ZombieActorMadame", "madame_zombie.png", "Female", True),
        ("Master Ninjombie", "ZombieActorMasterNinjombie", "master_ninjombie.png", "Regular", False),
        ("Medusa Zombie", "ZombieActorMedusa", "medusa_zombie.png", "Female", False),
        ("MerZombie", "ZombieActorMerZombie", "merzombie.png", "Large", False),
        ("Mummy Zombie", "ZombieActorMummy", "mummy_zombie.png", "Regular", False),
        ("Ninjombie", "ZombieActorNinjombie", "ninjombie.png", "Regular", False),
        ("Old McZombie", "ZombieActorOldMcZombie", "old_mczombie.png", "Regular", False),
        ("Omega Dr. Zombie", "ZombieActorOmegaDrZombie", "omega_dr_zombie.png", "Garden", True),
        ("Omega Zombie Bot", "ZombieActorOmegaZombieBot", "omega_zombie_bot.png", "Headless", False),
        ("Poseidon Zombie", "ZombieActorPoseidon", "poseidon_zombie.png", "Large", False),
        ("Proto Zombie", "ZombieActorProto", "proto_zombie.png", "Small", True),
        ("Sheriff Zombie", "ZombieActorSheriff", "sheriff_zombie.png", "Regular", False),
        ("Skittles Zombie", "ZombieActorSkittles", "skittles_zombie.png", "Regular", False),
        ("Zastronaut", "ZombieActorZastronaut", "zastronaut.png", "Regular", False),
        ("ZomBetty", "ZombieActorZomBetty", "zombetty.png", "Female", False),
        ("ZomBloke", "ZombieActorZomBloke", "zombloke.png", "Regular", False),
        ("ZomHelga", "ZombieActorZomHelga", "zomhelga.png", "Female", False),
        ("Zombeach Bum", "ZombieActorZombeachBum", "zombeach_bum.png", "Regular", False),
        ("Zombie Bot", "ZombieActorZombieBot", "zombie_bot.png", "Headless", False),
        ("Zombug", "ZombieActorZombug", "zombug.png", "Small", True),
        ("Zomdini", "ZombieActorZomdini", "zomdini.png", "Regular", True),
        ("Zomtar", "ZombieActorZomtar", "zomtar.png", "Regular", True),
        ("Zula Girl", "ZombieActorZulaGirl", "zula_girl.png", "Female", False),
        ("Zwamp Thing", "ZombieActorZwampThing", "zwamp_thing.png", "Regular", False),
        ("Dr. Zombie", "ZombieActorDrZombie", "dr_zombie.png", "Garden", True),
        ("Bandido Zombie", "ZombieActorBandido", "bandido_zombie.png", "Regular", True),
        ("Vagabond Zombie", "ZombieActorVagabond", "vagabond_zombie.png", "Regular", True),
        ("Captain Zombie", "ZombieActorCaptain", "captain_zombie.png", "Regular", True),
        ("Admiral Zombie", "ZombieActorAdmiral", "admiral_zombie.png", "Regular", True),
        ("Christmas Ghost Zombie", "ZombieActorChristmasGhost", "christmas_ghost_zombie.png", "Regular", True),
        ("Scrooge Zombie", "ZombieActorScrooge", "scrooge_zombie.png", "Regular", True),
        ("Diva Zombie", "ZombieActorDiva", "diva_zombie.png", "Female", True),
    ]:
        source = named[source_name]
        info, stats = source["marketInfo"], source["unitStats"]
        row = next((z for z in zombies if z["key"] == key), None)
        brains = bool(info["brainsNeeded"])
        data = {
            "key": key, "name": source_name,
            # These rows skip the main enrichment loop below, so they take the
            # reforged brain price here.
            "cost": brain_price(info["cost"], source_name) if brains else info["cost"],
            "growMs": 86_400_000,
            "category": "special", "level": info["level"], "xp": info["xp"],
            "brainsNeeded": brains, "group": group,
            "className": "Special", "classColor": "#c077ff", "str": stats["str"],
            "dex": stats["dex"], "con": stats["con"], "focus": stats["focus"],
            "mutation": 0, "tier": stats["tier"], "specialSprite": sprite,
            "rewardOnly": reward_only,
        }
        # Applied after the source unitStats read, for the same reason the crop and
        # mutant rebalances are: the join above would otherwise revert it.
        rebalance_special_stats(key, data)
        if row: row.update(data)
        else: zombies.append(data)
    for data in AUTHORED_ZOMBIES:
        row = next((z for z in zombies if z["key"] == data["key"]), None)
        if row: row.update(data)
        else: zombies.append(dict(data))
    for z in zombies:
        if z.get("specialSprite"):
            continue
        s = zombie_src.get(z["key"])
        if not s:
            missing.append(f"zombie {z['key']} ({z['name']})")
            continue
        z["cost"] = s.get("cost", z.get("cost", 0))
        z["growMs"] = (s.get("growTime") or 86400) * 1000
        z["level"] = s.get("level", 1)
        # Market mutants unlock AHEAD of the crop that grows their mutation (see
        # tools/reforge_economy.py). Applied after the source read for the same
        # reason as the crops: the join above would otherwise revert it.
        remutanted += rebalance_mutant(z["key"], z)
        # Some mutant rows reuse crop-scale XP values (hundreds). Harvesting a
        # zombie unit awards 1-2 XP throughout the playable zombie catalog.
        raw_xp = int(s.get("xp", 2) or 1)
        z["xp"] = raw_xp if raw_xp in (1, 2) else 1
        z["brainsNeeded"] = bool(s.get("brainsNeeded", False))
        # Source prices are ZF2's. Brains-priced units take the reforged tenth.
        if z["brainsNeeded"]:
            z["cost"] = brain_price(z["cost"], z["key"])
        z["category"] = CATMAP.get(s.get("subCategory"), z.get("category", "normal"))
        z["marketHidden"] = bool(s.get("dontShowInMarket", False))
        # Market mutant zombies carry a mutation BITMASK (power of two) in the
        # source `mutation` field (e.g. Carrot=4, Tomato=1). Bake it so a grown
        # market mutant gets its mutation guaranteed. Non-mutants have no bit (0).
        z["mutation"] = int(s.get("mutation") or 0)
        # ...except for the two Tier-4 mutants, whose source bit belongs to a LOWER
        # tier's mutation. Applied after the source read for the same reason the level
        # rebalance is: the join above would otherwise revert it.
        rebit += rebalance_mutant_bit(z["key"], z)
        # NOTE: Market.json's authored bonus line ("+3 speed") is deliberately NOT
        # baked. It is in RAW stat points, while the game shows every stat normalized
        # against a fixed reference (see traits.STAT_DISPLAY_MAX) — "+1 speed" reads as
        # +23 Speed on the card. The client derives the displayed bonus from the mask
        # instead: zombie/statDisplay.mutationMarketDescription.
        z.pop("marketInfo", None)
        # Taxonomy (group + colour class) derived from the key.
        group, cls, color = classify(z["key"])
        z["group"] = group
        z["className"] = cls
        z["classColor"] = color
        # Combat stats from UnitStats (str/dex/con; focus where present).
        us = unitstats.get(z["key"], {})
        z["str"] = round(float(us.get("str", 1)), 2)
        z["dex"] = round(float(us.get("dex", 1)), 2)
        z["con"] = round(float(us.get("con", 1)), 2)
        z["focus"] = round(float(us.get("focus", 0)), 2)
        # Tier (0..5) drives Zombie Pot species selection: when two non-veggie
        # parents are combined, the higher-tier one wins (see determineBaseClass,
        # recovered from the binary — docs/mechanics/BINARY_RE_METHODOLOGY.md).
        z["tier"] = int(us.get("tier", 0))
        # Crazy Zombie is functionally a tier-5 Special. Its source UnitStats tier
        # value is an erroneous 0, so keep the corrected gameplay classification.
        if z["key"] == "ZombieActorRegularCrazy":
            z["tier"] = 5
        # Two invasion prizes live in UnitStats rather than Zombies.json (the Teddy and
        # the Diver are seasonal tier-5s), so the prize re-fit has to reach them here.
        rebalance_special_stats(z["key"], z)
        # Re-levelled market mutants wear the colour of the band they now sit in.
        # Runs after BOTH classify() and the UnitStats tier read because it
        # overrides both, keeping colour and tier number in agreement.
        reclassed += rebalance_mutant_class(z["key"], z)
        # NOTE: abilities are NOT baked here. In ZF2 a zombie's abilities are
        # assigned by compiled logic (initActorSpecificAbilities group aura +
        # getRandomAbilityToUnlock veterancy unlocks), not by the asset data, so
        # the runtime derives the group aura from the taxonomy (see traits.ts).
        z.pop("abilities", None)

    # The pink Cupid variant has a dedicated actor model but no standalone Market
    # crop row; it is exclusively granted by the 2012 Valentine Gift voucher.
    for z in zombies:
        if z["key"] == "ZombieActorGardenCupidPink":
            z["name"] = "Pink Cupid Zombie"
            z["category"] = "special"
            z["marketHidden"] = True

    # Normalize the permanent Special tab: exactly five plantable zombies, all
    # unlocked at level 20 for 50 brains. rewardOnly remains the stronger flag
    # for Epic Boss prizes because it also prevents Zombie Pot duplication.
    for z in zombies:
        if z.get("category") != "special":
            continue
        is_market_special = z["name"] in MARKET_SPECIALS
        z["marketHidden"] = not is_market_special
        if is_market_special:
            z["cost"] = MARKET_SPECIAL_BRAIN_COST
            z["level"] = 20
            z["brainsNeeded"] = True
            z["rewardOnly"] = False

    # The Green Flower Zombie is the Omni-Farmer quest's prize (owner, 2026-11-11): planted
    # only with the Green Flower Ticket (boosts.json), which is what lists it in the Market.
    # Silver rank like the Zombee, a little less Constitution, a day to grow and Insta-Grow
    # can't speed it. Its ability ladder is SPECIAL_ABILITIES in src/zombie/traits.ts.
    # Applied AFTER the special normalisation above, which would otherwise reset it.
    for z in zombies:
        if z["key"] == "ZombieActorGardenTier3GreenFlower":
            z.update(GREEN_FLOWER)

    unknown_specials = set(SPECIAL_STAT_REBALANCE) - {z["key"] for z in zombies}
    if unknown_specials:
        # A renamed key would otherwise silently leave that special on its ZF2 stats.
        print("ERROR special stat rebalance keys not in zombies.json:",
              *sorted(unknown_specials), sep="\n  ")
        sys.exit(1)

    unknown_mutants = (set(MUTANT_REBALANCE) | set(MUTANT_CLASS_REBALANCE)) - {z["key"] for z in zombies}
    if unknown_mutants:
        # A typo or a renamed key would otherwise silently leave that mutant on its
        # ZF2 unlock level, back behind the crop it is supposed to lead.
        print("ERROR mutant rebalance keys not in zombies.json:", *sorted(unknown_mutants), sep="\n  ")
        sys.exit(1)

    # Permanent crops first, then holiday/seasonal crops; unlock level orders each
    # group. Python's stable sort retains authored order for complete ties.
    plants = merge_prize_crops(plants)  # also applies the sort below
    plants.sort(key=lambda p: (bool(p.get("seasonal", False)), p.get("level", 1)))
    zombies.sort(key=lambda z: z.get("level", 1))

    # Trailing newline so a re-run is a byte-for-byte no-op against the committed
    # assets rather than showing a permanent one-line diff.
    with open(PLANTS, "w", encoding="utf-8") as f:
        json.dump(plants, f, indent=1)
        f.write("\n")
    with open(ZOMBIES, "w", encoding="utf-8") as f:
        json.dump(zombies, f, indent=1)
        f.write("\n")

    print(f"plants:  {len(plants)} enriched, {rebalanced} rebalanced "
          f"(levels {min(p['level'] for p in plants)}"
          f"-{max(p['level'] for p in plants)})")
    print(f"zombies: {len(zombies)} enriched, {remutanted} mutants re-levelled, "
          f"{reclassed} re-classed, {rebit} re-bitted "
          f"(levels {min(z['level'] for z in zombies)}"
          f"-{max(z['level'] for z in zombies)})")
    if missing:
        print("WARNING unmatched (left unchanged):", *missing, sep="\n  ")
        sys.exit(1)
    print("done")


if __name__ == "__main__":
    main()
