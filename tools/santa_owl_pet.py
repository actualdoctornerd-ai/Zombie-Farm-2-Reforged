#!/usr/bin/env python3
"""Festive Foul Owl's pet: the Tame Foul Owl with a Santa hat (owner, 2026-12-16).

Derived art, not cut from the ZF2 atlases: every frame of foulowlpetActor.png has its little
navy top hat swapped for Festive Foul Owl's own Santa hat (Zanta's, as tools/festive_owl.py
cuts it), scaled down to the pet's size. The top hat is found per frame (the topmost navy
pixels), so the new hat follows the owl through the idle bob and the flapping take-off frames.
HEADROOM rows are added on top for the taller hat (pets anchor bottom-centre in PetActor.ts, so
they do not move the owl): the hat rises 3 rows above the cell in the highest take-off frame.

prep_pets.py calls santa_owl_row() after cutting the source pets, so a full re-export keeps the
row; run this file alone to rebuild just this pet into the existing catalog.json.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "public" / "assets" / "pets"
SOURCE_KEY = "foulowlpetActor"
KEY = "foulowlpetSantaActor"
HEADROOM = 4

ZOMBIE_SHEET = HERE.parent / "public" / "assets" / "zombie" / "ZombieSheet.png"
# The pet wears Festive Foul Owl's own hat (tools/festive_owl.py): Zanta's, cut from the zombie
# sheet below its brim. Its brim runs x 2..56 of that cut, and ANCHOR is the brim's lower edge
# at its centre, which is set on the top hat's old brim line.
HAT_BOX = (435, 106, 510, 190)
HAT_BRIM = (2, 56)
HAT_ANCHOR = (29, 34)
# Zanta's hat is drawn tipped about 10 degrees (its brim drops to the right); the pet's sits level.
HAT_TILT = 10
HAT_SHIFT_X = 2  # owner, 2026-12-16: a bit further right
BRIM_PX = 26  # the pet's hat brim width: about the owl's whole head


def _zanta_hat() -> Image.Image:
    """Zanta's hat, cut exactly as festive_owl.py cuts it (brim and pompom, no strap or beard)."""
    import numpy as np
    from scipy import ndimage as nd
    hat = np.array(Image.open(ZOMBIE_SHEET).convert("RGBA").crop(HAT_BOX))
    yy, xx = np.mgrid[0:hat.shape[0], 0:hat.shape[1]]
    cut = (yy > 47) | ((yy > 44) & (xx < 56)) | ((xx > 44) & (xx < 56) & (yy > 47))
    hat[cut] = 0
    lab, n = nd.label(hat[..., 3] > 40)
    sizes = nd.sum(hat[..., 3] > 40, lab, range(1, n + 1))
    hat[(lab > 0) & (lab != 1 + int(np.argmax(sizes)))] = 0
    return Image.fromarray(hat)


_HAT: tuple[Image.Image, tuple[int, int]] | None = None


def _small_hat() -> tuple[Image.Image, tuple[int, int]]:
    """The hat at the pet's scale, and its brim anchor there. Downsampled with a plain box
    filter so it comes out as soft as the pet's own low-resolution art, not crisper."""
    global _HAT
    if _HAT is None:
        import math
        hat = _zanta_hat()
        # Level it: rotate counter-clockwise about the anchor (expanded so nothing clips), and
        # carry the anchor through the same turn.
        cx, cy = hat.width / 2, hat.height / 2
        level = hat.rotate(HAT_TILT, resample=Image.BICUBIC, expand=True)
        t = math.radians(HAT_TILT)
        dx, dy = HAT_ANCHOR[0] - cx, HAT_ANCHOR[1] - cy
        ax = level.width / 2 + dx * math.cos(t) + dy * math.sin(t)
        ay = level.height / 2 - dx * math.sin(t) + dy * math.cos(t)
        k = BRIM_PX / (HAT_BRIM[1] - HAT_BRIM[0])
        small = level.resize((max(1, round(level.width * k)), max(1, round(level.height * k))), Image.BOX)
        _HAT = small, (round(ax * k), round(ay * k))
    return _HAT


def _navy(p: tuple[int, int, int, int]) -> bool:
    r, g, b, a = p
    return a > 40 and b > r + 25 and b >= g and r + g + b < 330


def _hat_box(cell: Image.Image) -> tuple[int, int, int, int]:
    """The top hat's bounding box: navy pixels in the 14 rows below the frame's top."""
    px = cell.load()
    w, h = cell.size
    top = min(y for y in range(h) for x in range(w) if px[x, y][3] > 40)
    pts = [(x, y) for y in range(top, min(h, top + 14)) for x in range(w) if _navy(px[x, y])]
    if not pts:
        raise ValueError("no hat found in frame")
    xs = [x for x, _ in pts]
    ys = [y for _, y in pts]
    return min(xs), min(ys), max(xs), max(ys)


def _santa(cell: Image.Image) -> Image.Image:
    out = cell.copy()
    px = out.load()
    x0, y0, x1, y1 = _hat_box(cell)
    # Lift the top hat: everything that is not the owl's pale head inside its box goes.
    for y in range(max(0, y0 - 2), y1 + 1):
        for x in range(max(0, x0 - 1), min(out.width, x1 + 2)):
            r, g, b, a = px[x, y]
            if a and r + g + b < 480:
                px[x, y] = (0, 0, 0, 0)
    # Festive Foul Owl's hat, its brim settled where the top hat's brim was.
    hat, (ax, ay) = _small_hat()
    # The top hat's brim centre (its band runs right of the crown), nudged right onto the head.
    brim_x = (x0 + x1 - 3) // 2 + HAT_SHIFT_X
    out.alpha_composite(hat, (brim_x - ax, y1 + 1 - ay))
    return out


def sheet_for(src: dict) -> dict:
    """The sheet record this pet's strip has, given the Tame Foul Owl's catalog row."""
    s = src["sheet"]
    return {"file": f"{KEY}.png", "cellWidth": s["cellWidth"], "cellHeight": s["cellHeight"] + HEADROOM,
            "frameCount": s["frameCount"]}


def build_art(src: dict, out_dir: Path = OUT) -> dict:
    """Write the strip and portrait from the Tame Foul Owl's (`src` is its catalog row);
    return the sheet record."""
    sw, sh, n = src["sheet"]["cellWidth"], src["sheet"]["cellHeight"], src["sheet"]["frameCount"]
    strip = Image.open(out_dir / src["sheet"]["file"]).convert("RGBA")
    ch = sh + HEADROOM
    result = Image.new("RGBA", (sw * n, ch), (0, 0, 0, 0))
    for i in range(n):
        cell = Image.new("RGBA", (sw, ch), (0, 0, 0, 0))
        cell.alpha_composite(strip.crop((i * sw, 0, (i + 1) * sw, sh)), (0, HEADROOM))
        result.alpha_composite(_santa(cell), (i * sw, 0))
    result.save(out_dir / f"{KEY}.png", optimize=True)
    portrait = Image.open(out_dir / src["portrait"]).convert("RGBA")
    padded = Image.new("RGBA", (portrait.width, portrait.height + HEADROOM), (0, 0, 0, 0))
    padded.alpha_composite(portrait, (0, HEADROOM))
    (out_dir / "portraits").mkdir(parents=True, exist_ok=True)
    _santa(padded).save(out_dir / "portraits" / f"{KEY}.png", optimize=True)
    return sheet_for(src)


def santa_owl_row(source_row: dict, sheet: dict) -> dict:
    """The catalog row: the Tame Foul Owl's, with this pet's name, art and description."""
    row = copy.deepcopy(source_row)
    row.update(
        key=KEY,
        actorKey=KEY,
        name="Tame Festive Foul Owl",
        hidden=True,  # boss loot only (Festive Foul Owl, stage 10)
        description="A tame foul owl who has decided Christmas is fine, actually.",
        portrait=f"portraits/{KEY}.png",
        sheet=sheet,
    )
    return row


def splice(out_dir: Path = OUT) -> None:
    path = out_dir / "catalog.json"
    catalog = json.loads(path.read_text(encoding="utf-8"))
    pets = [p for p in catalog["pets"] if p["key"] != KEY]
    i = next(i for i, p in enumerate(pets) if p["key"] == SOURCE_KEY)
    sheet = build_art(pets[i], out_dir)
    pets.insert(i + 1, santa_owl_row(pets[i], sheet))
    # prep_pets.py's own order, so a full re-export and this splice agree.
    pets.sort(key=lambda pet: (pet["hidden"], pet["level"], pet["cost"], pet["name"], pet["key"]))
    catalog["pets"] = pets
    with path.open("w", encoding="utf-8", newline="") as handle:
        json.dump(catalog, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    print(f"pets: {KEY} written ({sheet['frameCount']} frames, {sheet['cellWidth']}x{sheet['cellHeight']})")


if __name__ == "__main__":
    splice()
