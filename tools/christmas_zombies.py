"""The Christmas event's zombies: the Reindeer family, Jack Frost,
and the sleigh they ride in on (Slay Ride).

A reimplementation addition. Every zombie here is an ordinary rig (models.json) with a
few of the mainline atlas's own attachments repainted, exactly like the Obsidian tier
(tools/obsidian_zombies.py), whose helpers this borrows. Picked with the owner on
2026-12-11: the plain Reindeer is brown all over with a nose as brown as its antlers,
which is what lets Rudolph's glowing nose be the thing that tells him apart.

The Reindeer overrides its OWN mainline rig: its manifest is keyed ZombieActorRegular3Tier5
and based on that same model, so ZombieSheet.png is never repainted.

    cd tools && python -c "import christmas_zombies as c, prep_assets as p; c.derive(); p.pack_special_zombies()"

The sleigh is the holiday decor's, flipped to face the enemy and sheared so its long axis
runs level, then cut in two so Zanta sits between the seat and the presents.
"""
import colorsys
import json
import math
import os
import shutil

from PIL import Image, ImageDraw, ImageFilter

import obsidian_zombies as base

ZOMBIE = base.ZOMBIE
PUBLIC = os.path.dirname(ZOMBIE)

REINDEER = "ZombieActorRegular3Tier5"
ZANTA = "ZombieActorLarge3Tier5"
SKIN = (194, 255, 95)
BROWN = (150, 100, 55)
GLOW_RED = (255, 40, 30)
NOSE = (26, 62)  # the nose's centre inside the 66x68 reindeerFeature


def _shade(colour, v, ref):
    """`colour` at brightness v/ref, lifting toward white past it, so the authored
    shading survives a repaint that also changes how bright the paint is."""
    k = v / ref
    if k <= 1:
        return tuple(int(c * k) for c in colour)
    return tuple(int(c + (255 - c) * min(1, (k - 1) * 0.6)) for c in colour)


def _repaint(im, pick):
    im = im.convert("RGBA").copy()
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = px[x, y]
            if not a:
                continue
            h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            if v < 0.16:
                continue  # the ink outline
            out = pick(x, y, h, s, v)
            if out:
                px[x, y] = (*out, a)
    return im


def antlers(look):
    """reindeerFeature: antlers, headband, bells, ears and nose, each by region + hue."""
    tip = look.get("tip")

    def pick(x, y, h, s, v):
        red = h < 0.06 or h > 0.92
        if y >= 55 and x < 40 and red:
            return _shade(look["nose"], v, 0.75)
        if 0.25 < h < 0.5:
            return _shade(look["band"], v, 0.35)
        if 0.09 < h < 0.2 and s > 0.4:
            return _shade(look["bell"], v, 0.85) if "bell" in look else None
        if 32 < y < 48 and (x < 15 or x > 46) and red and (s < 0.62 or y > 35):
            return _shade(look["ear"], v, 0.5)
        if red and s > 0.45:
            c = look["antler"]
            if tip and y < 18:  # fade to the tip colour up the antler
                t = min(1, (18 - y) / 12)
                c = tuple(int(a + (b - a) * t) for a, b in zip(c, tip))
            return _shade(c, v, 0.72)
        return None
    return pick


def fur(look):
    def pick(x, y, h, s, v):
        if 0.09 < h < 0.2 and s > 0.4:
            return _shade(look["bell"], v, 0.85) if "bell" in look else None
        if (h < 0.09 or h > 0.9) and s > 0.2:
            c = look["fur"]
            return _shade(c, v, 0.6)
        return None
    return pick


def santa(look):
    """Zanta's suit and hat: the red cloth, the white fur, and the gold buckle."""
    def pick(x, y, h, s, v):
        if (h < 0.05 or h > 0.93) and s > 0.4:
            c = look["cloth"]
            if "hem" in look and y > 20:  # frost creeping up from the hem
                t = min(1, (y - 20) / 12)
                c = tuple(int(a + (b - a) * t) for a, b in zip(c, look["hem"]))
            return _shade(c, v, 0.75)
        if 0.09 < h < 0.2 and s > 0.4:
            return _shade(look["buckle"], v, 0.85)
        if s < 0.2 and v > 0.45:
            return _shade(look["trim"], v, 0.95)
        return None
    return pick


# Blitzen and Prancer are two of Santa's own team, so the leaderboard prizes still read as
# reindeer: Blitzen wears storm-grey fur and lightning-yellow antlers.
REINDEER_LOOKS = [
    {"key": REINDEER, "stem": "reindeer_zombie", "color": SKIN,
     "antler": BROWN, "nose": BROWN, "band": (40, 110, 60), "ear": BROWN, "fur": (140, 88, 48)},
    {"key": "ZombieActorRegularRudolph", "stem": "rudolph_zombie", "color": SKIN,
     "antler": BROWN, "nose": GLOW_RED, "band": (170, 24, 28), "ear": BROWN, "fur": (150, 78, 40),
     "glow": GLOW_RED},
    {"key": "ZombieActorRegularBlitzen", "stem": "blitzen_zombie", "color": (150, 190, 210),
     "antler": (120, 110, 130), "tip": (255, 240, 120), "nose": (255, 225, 70), "band": (60, 70, 110),
     "bell": (255, 240, 150), "ear": (110, 105, 125), "fur": (92, 96, 120), "glow": (255, 225, 70)},
    # Prancer is the showy one: a white coat, a purple bridle and gold antlers.
    {"key": "ZombieActorRegularPrancer", "stem": "prancer_zombie", "color": (235, 240, 200),
     "antler": (240, 190, 70), "tip": (255, 248, 220), "nose": (200, 60, 90), "band": (120, 20, 110),
     "ear": (225, 215, 200), "fur": (240, 236, 225)},
]
# Sketches the owner was shown and did not need built; `sheet()` draws them.
REINDEER_SKETCHES = [
    {"name": "Vixen (fox)", "color": SKIN, "antler": (190, 95, 40), "tip": (255, 245, 235),
     "nose": (40, 32, 30), "band": (60, 60, 60), "ear": (200, 100, 45), "fur": (205, 100, 40)},
    {"name": "Cupid (rose)", "color": (255, 190, 215), "antler": (190, 110, 120), "tip": (255, 190, 210),
     "nose": (255, 70, 130), "band": (230, 60, 110), "ear": (235, 140, 160), "fur": (215, 100, 135),
     "glow": (255, 70, 130)},
    {"name": "Arctic caribou", "color": (185, 225, 235), "antler": (150, 130, 115), "tip": (250, 253, 255),
     "nose": (70, 90, 120), "band": (45, 95, 160), "bell": (225, 235, 245), "ear": (205, 215, 225),
     "fur": (222, 230, 238)},
]
ZANTA_LOOKS = [
    # Not a Zanta at all to look at (owner): Zanta's rig and kit, in frost, with a shock of
    # ice for hair and icicles for a beard where the hat and whiskers were.
    {"key": "ZombieActorLargeJackFrost", "stem": "jack_frost", "color": (165, 220, 245),
     "cloth": (95, 165, 225), "trim": (235, 248, 255), "buckle": (190, 240, 255),
     "hem": (240, 250, 255), "ice": True},
]
SANTA_PARTS = ["santaBody", "santaHatFeature", "santaFootF", "santaFootB"]


def _glow_nose(im, colour):
    """A soft light painted round the nose. Baked into the art, because the rig draws
    these parts untinted and unlit, so it shines the same on the farm, at night and in a
    portrait. Grows the part by GLOW_PAD on each side; the pivot is moved to match."""
    pad = GLOW_PAD
    out = Image.new("RGBA", (im.width + 2 * pad, im.height + 2 * pad))
    cx, cy = NOSE[0] + pad, NOSE[1] + pad
    halo = Image.new("RGBA", out.size)
    px = halo.load()
    for y in range(out.height):
        for x in range(out.width):
            k = max(0.0, 1 - math.hypot(x - cx, y - cy) / 17)
            if k:
                px[x, y] = (*colour, int(200 * k ** 1.6))
    out.alpha_composite(halo)
    out.alpha_composite(im, (pad, pad))
    d = ImageDraw.Draw(out)
    d.ellipse((cx - 4, cy - 4, cx - 1, cy - 2), fill=(255, 255, 240, 220))
    return out


GLOW_PAD = 14


ICE_PAD = 14  # head room the hair needs above the hat it replaces


def frost_head():
    """Jack Frost's hair and beard, drawn on santaHatFeature's own canvas (75x84, plus
    ICE_PAD above) so they sit on the head where the hat and whiskers did."""
    S = 6
    w, h = 75, 84 + ICE_PAD
    ink, deep, pale, shine = (16, 28, 48), (92, 168, 226), (186, 228, 250), (250, 254, 255)
    # Each spike: base left, tip, base right. Back to front; hair sweeps back, beard hangs.
    hair = [
        ((40, 54), (71, 57), (49, 63)), ((36, 47), (73, 40), (50, 58)), ((30, 43), (66, 19), (48, 53)),
        ((22, 43), (50, 4), (42, 51)), ((14, 45), (31, 1), (33, 50)), ((6, 49), (13, 11), (25, 50)),
        ((2, 55), (3, 25), (15, 50)), ((10, 48), (22, 24), (27, 50)), ((24, 47), (41, 25), (42, 53)),
    ]
    beard = [((8, 82), (9, 96), (17, 83)), ((36, 78), (41, 92), (46, 74)), ((28, 80), (33, 97), (39, 78)),
             ((14, 82), (19, 98), (25, 82)), ((21, 81), (26, 98), (32, 80))]
    # The hairline: jagged, low at the temples like the hat's brim was.
    brim = [(3, 51), (5, 46), (12, 42), (28, 40), (42, 44), (50, 53), (52, 62), (48, 58), (46, 64),
            (42, 52), (37, 54), (32, 48), (26, 52), (21, 47), (15, 52), (11, 47), (6, 54)]
    chin = [(7, 79), (20, 81), (33, 78), (44, 70), (48, 73), (45, 80), (34, 86), (19, 87), (8, 85)]
    im = Image.new("RGBA", (w * S, h * S))
    d = ImageDraw.Draw(im)

    def up(pts):
        return [(x * S, y * S) for x, y in pts]

    def spike(a, t, b):
        d.line(up([a, t, b]), fill=ink, width=int(2.6 * S), joint="curve")
        d.polygon(up([a, t, b]), fill=pale)
        mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        d.polygon(up([mid, t, b]), fill=deep)  # the far facet, in shade
        q = (a[0] + (mid[0] - a[0]) * 0.55, a[1] + (mid[1] - a[1]) * 0.55)
        d.polygon(up([(a[0] + (t[0] - a[0]) * 0.15, a[1] + (t[1] - a[1]) * 0.15), t, q]), fill=shine)

    for s in hair:
        spike(*s)
    d.line(up(brim + brim[:1]), fill=ink, width=int(2.2 * S), joint="curve")
    d.polygon(up(brim), fill=pale)
    d.polygon(up([(6, 47), (13, 44), (28, 42), (41, 46), (46, 52), (36, 48), (26, 46), (14, 48)]), fill=shine)
    for s in beard:
        spike(*s)
    d.line(up(chin + chin[:1]), fill=ink, width=int(2.2 * S), joint="curve")
    d.polygon(up(chin), fill=shine)
    return im.resize((w, h), Image.LANCZOS)


def _parts_of(look, kind, models, frames, sheet):
    """[(file, image, donor part)] for one look."""
    out = []
    if kind == "reindeer":
        donor = {p["file"]: p for p in models[REINDEER]["parts"]}
        head = _repaint(base._frame(sheet, frames, "reindeerFeature"), antlers(look))
        p = dict(donor["reindeerFeature"])
        if "glow" in look:
            w, h = head.size
            head = _glow_nose(head, look["glow"])
            p["ax"] = (p["ax"] * w + GLOW_PAD) / head.width
            p["ay"] = (p["ay"] * h + GLOW_PAD) / head.height
        out.append(("reindeerFeature", head, p))
        out.append(("reindeerBody", _repaint(base._frame(sheet, frames, "reindeerBody"), fur(look)),
                    donor["reindeerBody"]))
    else:
        donor = {p["file"]: p for p in models[ZANTA]["parts"]}
        for f in SANTA_PARTS:
            if look.get("ice") and f == "santaHatFeature":
                head = frost_head()
                p = dict(donor[f])
                p["ay"] = (p["ay"] * (head.height - ICE_PAD) + ICE_PAD) / head.height
                out.append((f, head, p))
                continue
            out.append((f, _repaint(base._frame(sheet, frames, f), santa(look)), donor[f]))
    return out


def _write(look, kind, models, frames, sheet):
    rig = REINDEER if kind == "reindeer" else ZANTA
    folder = os.path.join(ZOMBIE, look["stem"])
    if os.path.isdir(folder):
        shutil.rmtree(folder)
    os.makedirs(folder)
    parts = []
    for file, im, p in _parts_of(look, kind, models, frames, sheet):
        im.save(os.path.join(folder, file + ".png"))
        parts.append({"file": file + ".png", "group": p["group"], "px": p["px"], "py": p["py"],
                      "ax": p["ax"], "ay": p["ay"], "z": p["z"], "scale": p.get("scale", 1)})
    manifest = {"name": look["stem"], "base": rig, "neck": models[rig]["neck"],
                "color": list(look["color"]), "floatingHead": False, "parts": parts}
    json.dump(manifest, open(os.path.join(folder, "manifest.json"), "w"), indent=1)
    spec = {"key": look["key"], "stem": look["stem"], "base": rig, "color": look["color"]}
    # base._portrait decides brute eyes from the key, and Jack Frost says Large.
    base._portrait(spec, manifest, models, frames, sheet)
    print(f"zombie: christmas {look['key']} on {rig} ({len(parts)} parts)")


TIER = [{"stem": l["stem"], "key": l["key"]} for l in REINDEER_LOOKS + ZANTA_LOOKS]


def derive():
    models, frames, sheet = base._load()
    for look in REINDEER_LOOKS:
        _write(look, "reindeer", models, frames, sheet)
    for look in ZANTA_LOOKS:
        _write(look, "zanta", models, frames, sheet)
    sleigh()
    icons()
    quest_icons()


# ---- The sleigh ----------------------------------------------------------------------
SLEIGH_SHEAR = 0.47   # levels the iso art's long axis
SLEIGH_STRETCH = 1.15
# The half that draws OVER Zanta, as a polygon on the flipped 153x131 decor art: the near
# side panel, the runners and the presents nearest the camera.
SLEIGH_FRONT = [
    (0, 20), (20, 22), (28, 26), (30, 15), (40, 10), (52, 11), (54, 27), (63, 30), (66, 41),
    (72, 42), (80, 34), (98, 33), (99, 46), (105, 48), (110, 43), (126, 45), (126, 66),
    (153, 100), (153, 131), (0, 131),
]


def _shear(im):
    S = 4
    big = im.resize((im.width * S, im.height * S), Image.LANCZOS)
    dy = int(big.width * SLEIGH_SHEAR)
    out = big.transform((big.width, big.height + dy), Image.AFFINE,
                        (1, 0, 0, SLEIGH_SHEAR, 1, -dy), Image.BICUBIC)
    return out.resize((int(out.width * SLEIGH_STRETCH), out.height), Image.LANCZOS)


def sleigh_layers():
    art = Image.open(os.path.join(PUBLIC, "objects", "sleigh.png")).convert("RGBA")
    art = art.transpose(Image.FLIP_LEFT_RIGHT)
    mask = Image.new("L", art.size, 0)
    ImageDraw.Draw(mask).polygon(SLEIGH_FRONT, fill=255)
    front = Image.new("RGBA", art.size)
    front.paste(art, (0, 0), mask)
    whole, front = _shear(art), _shear(front)
    box = whole.getbbox()
    w = 190  # the size it ships at
    h = round(w * (box[3] - box[1]) / (box[2] - box[0]))
    return [i.crop(box).resize((w, h), Image.LANCZOS) for i in (whole, front)]


def sleigh():
    out = os.path.join(PUBLIC, "raids", "sleigh")
    os.makedirs(out, exist_ok=True)
    back, front = sleigh_layers()
    # The WHOLE sleigh is the back layer: the front cut only repeats the near half over
    # the rider, so the two can never show a seam.
    back.save(os.path.join(out, "sleigh_back.png"))
    front.save(os.path.join(out, "sleigh_front.png"))
    print(f"sleigh: {back.size}")


# ---- Ability icons (32x32, black tiles like every ability_*.png) ----------------------
def icons():
    out = os.path.join(PUBLIC, "ui", "ability")

    def tile(*layers):
        im = Image.new("RGBA", (32, 32), (0, 0, 0, 255))
        for layer, size, at in layers:
            im.alpha_composite(layer.resize(size, Image.LANCZOS), at)
        return im

    def head(key):
        return Image.open(os.path.join(ZOMBIE, "portrait", key + ".png")).convert("RGBA") \
            .transpose(Image.FLIP_LEFT_RIGHT).crop((34, 38, 126, 130))

    deer, rudolph = head(REINDEER), head("ZombieActorRegularRudolph")
    whole, _ = sleigh_layers()
    tile((whole, (30, 20), (1, 6))).save(os.path.join(out, "ability_slayRide.png"))
    tile((deer, (20, 20), (12, 0)), (deer, (20, 20), (0, 3)),
         (rudolph, (24, 24), (5, 8))).save(os.path.join(out, "ability_herd.png"))
    charge = tile((deer, (26, 26), (6, 3)))
    d = ImageDraw.Draw(charge)
    for y, x0 in ((8, 2), (15, 0), (22, 2)):
        d.line((x0, y, x0 + 7, y), fill=(255, 225, 90, 255), width=2)
    charge.save(os.path.join(out, "ability_stampede.png"))
    big = Image.new("RGBA", (128, 128), (0, 0, 0, 255))
    d = ImageDraw.Draw(big)
    d.rounded_rectangle((24, 12, 104, 116), 8, fill=(246, 232, 196, 255), outline=(150, 110, 60, 255), width=6)
    for y in (42, 64):
        d.line((38, y, 90, y), fill=(120, 90, 60, 255), width=7)
    d.line((44, 80, 84, 106), fill=(215, 30, 35, 255), width=11)
    d.line((84, 80, 44, 106), fill=(215, 30, 35, 255), width=11)
    d.rectangle((24, 12, 104, 28), fill=(200, 30, 35, 255))
    big.resize((32, 32), Image.LANCZOS).save(os.path.join(out, "ability_naughtyList.png"))


# ---- Quest icons ---------------------------------------------------------------------
def quest_icons():
    ui = os.path.join(PUBLIC, "ui")

    def save(im, name):
        im = im.crop(im.getbbox())
        im.thumbnail((64, 64), Image.LANCZOS)
        out = Image.new("RGBA", (64, 64))
        out.alpha_composite(im, ((64 - im.width) // 2, (64 - im.height) // 2))
        out.save(os.path.join(ui, f"Icon_Quest_{name}.png"))

    def face(key):
        return Image.open(os.path.join(ZOMBIE, "portrait", key + ".png")).convert("RGBA")

    save(face("ZombieActorRegular3Tier5"), "Reindeer")
    save(face("ZombieActorRegularRudolph"), "Rudolph")
    save(face("ZombieActorLarge3Tier5"), "Zanta")
    save(Image.open(os.path.join(PUBLIC, "epic-bosses", "festive-foul-owl", "portrait.png")).convert("RGBA"),
         "FestiveOwl")
    save(Image.open(os.path.join(PUBLIC, "crops", "holly_stage2.png")).convert("RGBA"), "Holly")


if __name__ == "__main__":
    derive()
