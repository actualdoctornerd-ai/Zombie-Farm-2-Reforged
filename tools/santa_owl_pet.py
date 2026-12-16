#!/usr/bin/env python3
"""Festive Foul Owl's pet: the Tame Foul Owl with a Santa hat (owner, 2026-12-16).

Derived art, not cut from the ZF2 atlases: every frame of foulowlpetActor.png has its little
navy top hat swapped for a Santa hat (red cone flopping back, white fur band, pompom). The hat
is found per frame (the topmost navy pixels), so it follows the owl through the idle bob and
the flapping take-off frames. The strip gains HEADROOM rows on top for the taller hat; the pet
sprite is anchored bottom-centre (PetActor.ts), so that does not move the owl.

prep_pets.py calls santa_owl_row() after cutting the source pets, so a full re-export keeps the
row; run this file alone to rebuild just this pet into the existing catalog.json.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "public" / "assets" / "pets"
SOURCE_KEY = "foulowlpetActor"
KEY = "foulowlpetSantaActor"
HEADROOM = 6

RED = (206, 36, 44, 255)
RED_LIGHT = (238, 84, 80, 255)
RED_DARK = (148, 20, 32, 255)
FUR = (246, 246, 240, 255)
FUR_SHADE = (204, 210, 214, 255)
OUTLINE = (52, 14, 22, 255)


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
    draw = ImageDraw.Draw(out)
    band_top = y1 - 3
    left, right = x0 - 1, x1 + 1
    # The cone: from the band up past the old crown, tip flopping back over the right side.
    cone_l, cone_r = left + 1, right - 1
    tip = (right + 2, y0 - 3)
    bend = (right - 2, y0 - 5)
    cone = [(cone_l, band_top + 1), (cone_l + 3, y0), (bend[0] - 4, bend[1]), bend, tip,
            (cone_r, y0 + 3), (cone_r, band_top + 1)]
    draw.polygon(cone, fill=RED, outline=OUTLINE)
    # Light on the leading (left) face, shade under the fold.
    draw.line([(cone_l + 2, band_top - 1), (cone_l + 4, y0 - 1), (bend[0] - 4, bend[1] + 1)], fill=RED_LIGHT)
    draw.line([(cone_r - 1, band_top), (cone_r - 1, y0 + 3)], fill=RED_DARK)
    # Fur band over the brim, with a soft lower edge.
    draw.rounded_rectangle([left, band_top, right, y1 + 1], radius=2, fill=FUR, outline=OUTLINE)
    draw.line([(left + 2, y1), (right - 2, y1)], fill=FUR_SHADE)
    # Pompom on the tip.
    cx, cy = tip
    draw.ellipse([cx - 3, cy - 3, cx + 3, cy + 3], fill=FUR, outline=OUTLINE)
    draw.point([(cx + 1, cy + 1), (cx, cy + 2)], fill=FUR_SHADE)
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
