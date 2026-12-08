// Farm surroundings: the road, springs, paths, skyline and the foliage ring around the
// farm, plus the far-scenery strip below the camera box. Built once at boot and rebuilt
// when the ground skin or farm bounds change.

import { Container, Sprite, Texture } from "pixi.js";
import { ensureObjectTexture, PlaceableDef } from "../assets";
import { pickPiece, type PathSpec, type RoadSpec, type SceneryPiece, type SkylineSpec, type SpringSpec, themeObjectFiles } from "../surroundings";
import { Field } from "../Field";
import { gridToScreen, TILE_H, TILE_W, HW, HH } from "../iso";
import { setFootprint } from "../depthSort";
import { makeLight, OBJECT_GLOWS } from "../lighting";
import { FARM_BG_DENSITY, type FarmBackground, isLocalDusk, type DayNightMode } from "../prefs";
import type { GameAssets } from "../assets";
import type { SurroundingsTheme } from "../surroundings";
import type { ContainerChild } from "pixi.js";

/** Where the road sits this build. Shared so the scatter can keep off it. */
export interface RoadGeometry {
  row: number; colMin: number; colMax: number;
  nearVerge: number; farVerge: number; crossCol: number;
}

/** Everything this module reads from main()'s scope. Getters, so values are read live;
 *  the writable ones are variables main() still owns and this module assigns. */
export interface FarmSceneryDeps {
  readonly assets: GameAssets;
  readonly background: Sprite;
  readonly boundB: number;
  readonly boundL: number;
  readonly boundR: number;
  readonly dayNightMode: DayNightMode;
  readonly displayedFarmBackground: FarmBackground;
  readonly field: Field;
  growFarScenery: (toY: number) => void;
  readonly placeCatalog: Map<string, PlaceableDef>;
  readonly reachB: number;
  readonly surroundings: SurroundingsTheme;
  readonly world: Container<ContainerChild>;
}

export function createFarmScenery(deps: FarmSceneryDeps) {

  /** Scenery on the land BELOW the camera's box — the deep strip a zoomed-out portrait
   *  phone sees past `boundB` (see cameraFloor). Drawn straight over the entity layer
   *  rather than inside it, and correct because everything here is strictly SOUTH of
   *  everything in that layer: a point south of every farm tile, object, actor and
   *  near-ring tree is in front of all of them by the isometric rule, so there is
   *  nothing here to interleave.
   *
   *  That is worth a whole layer because the entity layer's topological sort is O(n²)
   *  and reruns whenever an actor crosses a tile. Filling this strip from the same
   *  lattice quadrupled its child count — 3.8ms a sort on a desktop, for scenery no
   *  one can ever walk behind. Paint order in here is settled by key, not by the sort. */
  const farScenery = new Container();
  deps.world.addChild(farScenery);

  // Plant/harvest job diamonds draw above entities so tall ripe crops do not clip
  // them. Plow markers live beside plotLayer inside Field, under actors/crops.
  deps.world.addChild(deps.field.highlightLayer);

  // Fertilize leaf FX draw above crops/actors (below night so they dim at dusk).
  deps.world.addChild(deps.field.fxLayer);

  // Decorative scenery on the land AROUND the farm — never on a farm tile. It's
  // added to the depth-sorted entity layer (zIndex = grid depth) so trees south of
  // the farm draw in front of it and northern ones behind, matching placed trees.
  // Purely visual: not registered in the tile grid, so it blocks nothing.
  //
  // Rebuildable: a Farm Size upgrade grows field.w/h, so the ring must move outward
  // (old foliage would otherwise end up sitting ON the newly-added farm tiles). We
  // track the sprites and regenerate them against the current bounds. The RNG is
  // seeded per field size so a given farm size always yields the same stable layout.
  //
  // WHAT gets scattered comes from the applied ground skin (see surroundings.ts):
  // grass keeps the temperate trees/shrubs, the sandy skin gets palms and a
  // shipwrecked pirate's cargo, and so on.
  let foliage: Sprite[] = [];
  /** The far strip's pieces, held with the depth key that orders them, so a later
   *  growth can splice new rows into the paint order without disturbing the ones
   *  already standing. */
  let farPieces: { key: number; sp: Sprite }[] = [];
  /** The first lattice row the far sweep has NOT emitted yet. Growth resumes here. */
  let farNextV = 0;
  /** Night lights cast by the surroundings' own lamps. A sibling of the placed
   *  objects' `field.objectLights` under the night layer, and world-positioned the
   *  same way — separate only because these belong to the ring and have to be torn
   *  down with it, whereas an object's light lives and dies with the object. */
  const sceneryLights = new Container();
  // How far below the backdrop's base the skyline stands. Far enough that the poles
  // read as planted on the land rather than growing out of the hills, close enough
  // that they still sit against them.
  const SKYLINE_DROP = 34;
  /** Is the sunset horizon the one to show? Only in `auto` — a player who has pinned
   *  the farm to day or night has said what they want the sky to be. */
  const wantDusk = () =>
    !!deps.surroundings.dusk && deps.dayNightMode === "auto" && isLocalDusk();
  // Bumped by every build so a texture load that finishes after a later rebuild
  // (or a theme switch) resolves into a no-op instead of a duplicate ring.
  let foliageGeneration = 0;

  /** Lay a street across the surrounding land, and line its two verges.
   *
   *  The carriageway runs down a single grid ROW, which in iso is the down-right
   *  diagonal — the direction the road art's own lane markings are painted along.
   *  Laid the other way the dashes would run ACROSS the road.
   *
   *  Surface pieces go into the ground-object layer rather than the entity layer, so
   *  everything on the verges (and anything that ever walks past) draws over the
   *  asphalt instead of sorting against it. Verge pieces are ordinary scenery and go
   *  where the scatter's pieces go. Everything is pushed into `foliage`, which is
   *  what a rebuild tears down — a road that outlived its skin would be worse than
   *  no road at all. */
  const buildRoad = (
    road: RoadSpec, geom: RoadGeometry, objScale: number,
    pieceTexture: (p: SceneryPiece) => Texture | null, rnd: () => number,
  ) => {
    const def = deps.placeCatalog.get(road.key);
    const surface = def && deps.assets.objects[def.sprite];
    if (!def || !surface) return; // catalog or texture not resolved yet
    const cross = deps.placeCatalog.get(road.crossingKey);
    const crossTex = cross && deps.assets.objects[cross.sprite];
    const { row: roadRow, colMin, colMax, crossCol } = geom;
    const lay = (
      piece: SceneryPiece, tex: Texture, col: number, row: number,
      w: number, h: number, scale: number, dy = 0,
    ) => {
      const sp = new Sprite(tex);
      sp.anchor.set(0.5, 1);
      sp.scale.set(piece.flip ? -scale : scale, scale);
      sp.position.set(((col + (w - 1) / 2) - (row + (h - 1) / 2)) * HW,
        gridToScreen(col + w - 1, row + h - 1).y + TILE_H + dy);
      return sp;
    };
    // Road art is anchored by its authored flat-tile pivot, not bottom-centred like
    // everything else — the same rule Field.flatTileOffset applies to a placed one.
    // A constant offset cannot open a seam (pieces still step exactly 2*HW across),
    // but it decides where the asphalt sits relative to the ROWS, and the verges are
    // positioned by row: get it wrong and the kerbs crowd one side of the street and
    // leave a gap on the other. For a 2x2 it reduces to a vertical nudge.
    const kerbDy = def.nativeH * objScale * (def.anchorY ?? 0);
    const surfacePiece = { file: def.sprite };
    const paveTo = (sp: Sprite) => { deps.field.groundObjectLayer.addChild(sp); foliage.push(sp); };
    for (let col = colMin; col <= colMax; col += 2) {
      // The crossing replaces one straight rather than sitting beside it, so the run
      // stays in step and the junction lands on the lay instead of half a tile off.
      const useCross = col === crossCol && cross && crossTex;
      paveTo(useCross
        ? lay({ file: cross!.sprite }, crossTex!, col, roadRow, 2, 2, objScale,
          cross!.nativeH * objScale * (cross!.anchorY ?? 0))
        : lay(surfacePiece, surface, col, roadRow, 2, 2, objScale, kerbDy));
    }
    // The branch off the crossing, running AWAY from the farm down a fixed column.
    // Same art MIRRORED: a horizontal flip of an iso diamond swaps the two axes, so
    // the lane markings turn with the road instead of running across it.
    // Run it past everything the camera can REVEAL, which is not the same as its pan
    // box: minSceneZoom has a width term and deliberately no height one, so a tall
    // viewport zoomed right out ends up taller than the box and the whole surplus is
    // let down BELOW it (see cameraFloor). `reachB` is that floor, and the street has
    // to reach the same place the scatter does or it stops in mid-air.
    //
    // Laid once, unlike the scatter, which can be grown a row at a time afterwards.
    // It can afford to be: `reachB` is measured worst-case over both orientations, so
    // the only thing that outgrows a built road is a desktop window being dragged
    // taller — and a window wide enough to be a desktop is width-bound at a zoom that
    // never reveals past boundB in the first place.
    //
    // The main road needs no such margin: the width term means the view is never
    // WIDER than the box, so its two tiles of overshoot always clear the screen.
    const branchEnd = Math.ceil((deps.reachB + TILE_H) / HH) - crossCol + 4;
    for (let row = roadRow + 2; row <= branchEnd; row += 2) {
      paveTo(lay({ file: def.sprite, flip: true }, surface, crossCol, row, 2, 2,
        objScale, kerbDy));
    }
    const place = (piece: SceneryPiece, col: number, row: number) => {
      const tex = pieceTexture(piece);
      if (!tex) return;
      const sp = lay(piece, tex, col, row, 1, 1, objScale * (piece.scale ?? 1));
      setFootprint(sp, col, row, col, row);
      deps.field.entityLayer.addChild(sp);
      foliage.push(sp);
      return sp;
    };
    /** Light a lamp after dark. A street light exists to light a street, so one that
     *  goes dark at night is the same mistake as one standing in an empty lot.
     *
     *  Same glow table, radius and reveal strength as a PLACED object of that art
     *  (Field.attachObjectLight), so a Street Light bought from the Market and one
     *  standing on this kerb cast identical light. The vertical rule is that method's
     *  too — 0.35 of the light's own diameter above the ground point. The horizontal
     *  nudge is the one thing extra: the art hangs its lamp on an arm about a third of
     *  its width off the pole, and `flip` says which way that arm is pointing, so the
     *  pool lands under the head instead of under the post. */
    const lightLamp = (piece: SceneryPiece, sp: Sprite, tex: Texture) => {
      const glow = OBJECT_GLOWS[piece.file.replace(/\.png$/, "")];
      if (!glow) return;
      const l = makeLight(glow.radius, glow.color, 0.7);
      const scale = objScale * (piece.scale ?? 1);
      l.position.set(sp.x + (piece.flip ? -1 : 1) * tex.width * scale * 0.35,
        sp.y - l.height * 0.35);
      sceneryLights.addChild(l);
    };
    // Lamps march: an even stride down one kerb, skipping the junction so none
    // stands in the mouth of the side road.
    if (road.lamps.length && road.lampSpacing >= 1) {
      let i = 0;
      for (let col = colMin; col <= colMax; col += road.lampSpacing, i++) {
        if (Math.abs(col - crossCol) <= 2) continue;
        const piece = road.lamps[i % road.lamps.length];
        const sp = place(piece, col, geom.nearVerge);
        const tex = pieceTexture(piece);
        if (sp && tex) lightLamp(piece, sp, tex);
      }
    }
    // Litter does not march. Clumps are dropped at random along the far side and a
    // handful of pieces scattered around each, because that is how waste actually
    // accumulates — someone tips a load and it spreads from where it landed.
    if (road.litter.length) {
      const spread = Math.max(4, (colMax - colMin) / (road.litterClumps * 2));
      for (let c = 0; c < road.litterClumps; c++) {
        const cc = colMin + rnd() * (colMax - colMin);
        const cr = geom.farVerge + rnd() * 2;
        for (let k = 0; k < road.litterPerClump; k++) {
          const col = Math.round(cc + (rnd() - 0.5) * spread);
          const row = Math.round(Math.max(geom.farVerge, cr + (rnd() - 0.5) * 3));
          if (Math.abs(col - crossCol) <= 2) continue; // keep the side road clear
          place(road.litter[Math.floor(rnd() * road.litter.length)], col, row);
        }
      }
    }
  };

  /** Top of the scatterable land: the grass just below the hill bases. Shared by
   *  every pass that fills that band, so they cannot disagree about where it starts. */
  const treeTopY = () => deps.background.position.y + 6;

  /** Drop a scenery piece at a world point, depth-sorted on the tile it stands on. */
  const dropPiece = (
    piece: SceneryPiece, tex: Texture, wx: number, wy: number, scale: number,
  ) => {
    const sp = new Sprite(tex);
    sp.anchor.set(0.5, 1);
    sp.scale.set(piece.flip ? -scale : scale, scale);
    sp.position.set(wx, wy);
    const v = (wy - HH) / HH, u = wx / HW;
    const col = Math.round((u + v) / 2), row = Math.round((v - u) / 2);
    setFootprint(sp, col, row, col, row);
    deps.field.entityLayer.addChild(sp);
    foliage.push(sp);
  };

  /** Landmarks with the wood held back around them. Returns each one's clearing as a
   *  world-space circle, which the scatter and the trails both steer around.
   *
   *  Sited by rejection sampling rather than by an authored position: the land around
   *  the farm changes size with it, so any fixed spot would drift out of the ring on a
   *  bigger farm. Attempts are bounded — on a small farm there may genuinely be
   *  nowhere left that satisfies every rule, and the honest answer then is fewer
   *  springs, not one jammed against the fence. */
  const buildSprings = (
    spec: SpringSpec, objScale: number,
    pieceTexture: (p: SceneryPiece) => Texture | null,
    rnd: () => number, distOutside: (c: number, r: number) => number,
  ): { x: number; y: number; r: number }[] => {
    const clearings: { x: number; y: number; r: number }[] = [];
    const radius = spec.clearing * HW;
    for (let i = 0; i < spec.count; i++) {
      // The piece is chosen BEFORE the position, because how tall it is decides where
      // it may stand. Every scenery sprite is drawn upward from its ground point, so
      // a piece whose ground point sits at the top of the band still covers the hills
      // above it. For a tree that is right — it is standing in front of them. For a
      // POND it is not: flat water cannot climb a hillside, and one drawn over the
      // slope reads as pinned to it. So the whole sprite is kept below the horizon.
      const piece = spec.pieces[Math.floor(rnd() * spec.pieces.length)];
      const tex = pieceTexture(piece);
      if (!tex) break; // art still loading; the rebuild will place it
      const scale = objScale * (piece.scale ?? 1);
      const top = treeTopY() + tex.height * scale;
      if (top >= deps.boundB) break; // nowhere it could stand clear of the hills
      for (let attempt = 0; attempt < 200; attempt++) {
        const wx = deps.boundL + rnd() * (deps.boundR - deps.boundL);
        const wy = top + rnd() * (deps.boundB - top);
        const v = (wy - HH) / HH, u = wx / HW;
        const col = (u + v) / 2, row = (v - u) / 2;
        if (distOutside(col, row) < spec.minDistance) continue;
        // Two springs on top of each other are one big pond, so keep them apart by
        // both their clearings.
        if (clearings.some((c) => Math.hypot(c.x - wx, c.y - wy) < radius * 2)) continue;
        dropPiece(piece, tex, wx, wy, scale);
        clearings.push({ x: wx, y: wy, r: radius });
        break;
      }
    }
    return clearings;
  };

  /** Stone trails winding through the land.
   *
   *  Each is a random walk: a heading that turns a little at every step, which is the
   *  cheapest thing that reads as a path someone wore rather than a line someone
   *  drew. Steps that land on the farm, its margin or a spring are skipped rather
   *  than ending the trail, so a path can pass behind an obstacle and pick up again
   *  on the far side. */
  const buildPaths = (
    spec: PathSpec, objScale: number,
    pieceTexture: (p: SceneryPiece) => Texture | null,
    rnd: () => number, distOutside: (c: number, r: number) => number,
    clearings: { x: number; y: number; r: number }[], margin: number,
  ) => {
    // Starts are STRATIFIED, not simply random: the band is cut into a coarse grid
    // and each trail begins in its own cell. A dozen independent uniform draws
    // reliably leaves half the wood untouched and stacks three trails in one corner
    // — the clustering is what random looks like, and it reads as a few gravel
    // patches rather than as paths running through the place.
    const top = treeTopY();
    const cols = Math.ceil(Math.sqrt(spec.count));
    const rows = Math.ceil(spec.count / cols);
    for (let t = 0; t < spec.count; t++) {
      let wx = deps.boundL + ((t % cols) + rnd()) * (deps.boundR - deps.boundL) / cols;
      let wy = top + (Math.floor(t / cols) + rnd()) * (deps.boundB - top) / rows;
      let heading = rnd() * Math.PI * 2;
      for (let s = 0; s < spec.length; s++) {
        heading += (rnd() - 0.5) * 2 * spec.wander;
        // Iso is half as tall as it is wide, so a heading walked in raw screen space
        // would make every trail look like it runs downhill. Squash y to match.
        wx += Math.cos(heading) * spec.step;
        wy += Math.sin(heading) * spec.step * (HH / HW);
        if (wx < deps.boundL || wx > deps.boundR || wy < top || wy > deps.boundB) break;
        const v = (wy - HH) / HH, u = wx / HW;
        if (distOutside((u + v) / 2, (v - u) / 2) < margin) continue;
        if (clearings.some((c) => Math.hypot(c.x - wx, c.y - wy) < c.r)) continue;
        const piece = spec.pieces[Math.floor(rnd() * spec.pieces.length)];
        const tex = pieceTexture(piece);
        if (!tex) return;
        dropPiece(piece, tex, wx, wy, objScale * (piece.scale ?? 1));
      }
    }
  };

  /** A line of pieces marching across the screen just below the hills.
   *
   *  A HORIZONTAL screen line is not a grid row — rows run diagonally. It is a line
   *  of constant col+row, which is exactly a constant world y, so this walks world x
   *  directly and converts back only to work out what tile each piece stands on for
   *  the depth sort. */
  const buildSkyline = (
    spec: SkylineSpec, objScale: number,
    pieceTexture: (p: SceneryPiece) => Texture | null,
  ) => {
    if (!spec.pieces.length || spec.spacing < 1) return;
    const y = deps.background.position.y + SKYLINE_DROP;
    const step = spec.spacing * HW;
    let i = 0;
    // Anchored to a multiple of the step rather than to boundL, so growing the farm
    // widens the line instead of shuffling every pole along it.
    for (let x = Math.ceil(deps.boundL / step) * step; x <= deps.boundR; x += step, i++) {
      const piece = spec.pieces[i % spec.pieces.length];
      const tex = pieceTexture(piece);
      if (!tex) continue;
      const sp = new Sprite(tex);
      sp.anchor.set(0.5, 1);
      const s = objScale * (piece.scale ?? 1);
      sp.scale.set(piece.flip ? -s : s, s);
      sp.position.set(x, y);
      const v = (y - HH) / HH, u = x / HW;
      const col = Math.round((u + v) / 2), row = Math.round((v - u) / 2);
      setFootprint(sp, col, row, col, row);
      deps.field.entityLayer.addChild(sp);
      foliage.push(sp);
    }
  };

  const buildFoliage = () => {
    const generation = ++foliageGeneration;
    // Far pieces are in `foliage` too, so this destroys them; the strip's own
    // bookkeeping has to be wound back with it or growth would resume mid-air.
    for (const s of foliage) { s.parent?.removeChild(s); s.destroy(); }
    foliage = [];
    farPieces = [];
    farNextV = 0;
    for (const l of sceneryLights.removeChildren()) l.destroy();
    // Theme pieces are ordinary object art, which loads lazily. Draw with whatever
    // is already resident, and rebuild once the rest of this theme's art arrives.
    // The road SURFACE is named by catalog key rather than filename (the layout
    // needs its footprint, not just its art), so it is resolved here and added to
    // the same preload — otherwise the first build of an urban farm lays verges
    // down an invisible street and never comes back to fill it in.
    const roadSprite = deps.surroundings.road
      ? deps.placeCatalog.get(deps.surroundings.road.key)?.sprite : undefined;
    const wanted = themeObjectFiles(deps.surroundings);
    if (roadSprite) wanted.push(roadSprite);
    const missing = wanted.filter((f) => !deps.assets.objects[f]);
    if (missing.length) {
      void Promise.all(missing.map((f) => ensureObjectTexture(deps.assets, f).catch(() => null)))
        .then(() => { if (generation === foliageGeneration) buildFoliage(); });
    }
    const pieceTexture = (p: SceneryPiece): Texture | null =>
      (p.scenery ? deps.assets.scenery[p.file] : deps.assets.objects[p.file]) ?? null;
    const objScale = TILE_W / deps.assets.field.tileW;
    let seed = 20240706 ^ (deps.field.w << 8) ^ deps.field.h;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    // How many tiles a point lies OUTSIDE the farm rectangle (0 = inside it).
    const distOutside = (c: number, r: number) =>
      Math.max(0, Math.max(-c, c - (deps.field.w - 1)), Math.max(-r, r - (deps.field.h - 1)));
    const MARGIN = 2.5; // clear grass between the farm edge and the nearest foliage

    // Fill the WORLD-SPACE rectangle the camera can reveal at max zoom-out
    // ([boundL..boundR] x [treeTop..boundB]) instead of a grid-space diamond ring —
    // that ring is why the far screen corners used to sit on bare grass when fully
    // zoomed out. We sweep the rotated (u,v) lattice (u = col-row, v = col+row),
    // which maps straight onto that rect:  worldX = u*HW,  worldY = v*HH + HH.
    //
    // This NEAR band stops at the pan bound `boundB`, and so depends only on the farm
    // and the skin — never on the viewport. The land past boundB, which only a view
    // taller than the world box can see, is the far strip: same lattice, same stream,
    // swept separately by `growFarScenery` so a viewport that grows extends it instead
    // of rebuilding everything above it. Springs and trails stay in the near band —
    // their counts are authored, and spreading a fixed dozen ponds over three times
    // the area just thins out the ring nobody has to zoom out to see.
    //
    // Everything past boundB goes to `farScenery` instead of the depth-sorted entity
    // layer, paint-ordered by the same depth key the sort would give it. For a POINT
    // footprint that key is just `col + row`, which is `jv` — and among points,
    // ascending key IS a valid topological order (a lower c+r means a lower c or a
    // lower r, which is the separating rule), so this is not an approximation.
    const treeTop = treeTopY();
    const uMin = Math.floor(deps.boundL / HW) - 2, uMax = Math.ceil(deps.boundR / HW) + 2;
    const vMin = Math.floor((treeTop - HH) / HH) - 2;
    const vMax = Math.ceil((deps.boundB - HH) / HH) + 2;
    const STEP = 2;

    // The street, if this skin has one. Laid FIRST so the scatter below can be told
    // to keep off it — a bin standing in the middle of the carriageway would undo
    // the one thing a road is here to do, which is look deliberate.
    const road = deps.surroundings.road;
    // The road piece is 2x2, so the carriageway covers rows [row, row+1]. Columns
    // span the reachable rect: worldX = (col - row) * HW, so at a fixed row the
    // visible column range falls straight out of the camera's x bounds.
    //
    // The two verges are NOT symmetric about the carriageway, and cannot be. Road art
    // is pinned by its authored flat-tile pivot, which sits below the footprint's
    // bottom-centre — so the asphalt is drawn about a third of a row further toward
    // the far side than its rows suggest. Two clear rows on the near side put the
    // lamps off the kerb; on the far side it takes three.
    const roadRow = deps.field.h - 1 + (road?.offset ?? 0);
    const geom = {
      row: roadRow,
      colMin: Math.floor(roadRow + deps.boundL / HW) - 2,
      colMax: Math.ceil(roadRow + deps.boundR / HW) + 2,
      nearVerge: roadRow - 2,
      farVerge: roadRow + 3,
      // The crossing sits where the road passes directly below the middle of the
      // farm (world x is 0 where col == row), snapped onto the two-tile lay so the
      // piece lands in step with the straights either side of it.
      crossCol: 0,
    };
    geom.crossCol = geom.colMin + 2 * Math.round((roadRow - geom.colMin) / 2);
    // Rows the scatter must leave alone: the carriageway and both verges, which the
    // road dresses itself, plus the corridor the branch runs down.
    const onRoad = (col: number, row: number) => {
      if (!road) return false;
      if (row >= geom.nearVerge && row <= geom.farVerge) return true;
      return row > geom.farVerge && Math.abs(col - geom.crossCol) <= 2.5;
    };
    if (road) buildRoad(road, geom, objScale, pieceTexture, rnd);
    if (deps.surroundings.skyline) buildSkyline(deps.surroundings.skyline, objScale, pieceTexture);
    // Springs before trails before the scatter, strictly: each pass needs more room
    // than the one after it, so the one that needs the most gets to choose first and
    // the rest steer around what is already down.
    const clearings = deps.surroundings.springs
      ? buildSprings(deps.surroundings.springs, objScale, pieceTexture, rnd, distOutside)
      : [];
    if (deps.surroundings.paths) {
      buildPaths(deps.surroundings.paths, objScale, pieceTexture, rnd, distOutside,
        clearings, MARGIN);
    }
    // Farm Background setting scales the tree count: Deep Forest = full, Woodland
    // ~half, Light Meadow ~a tenth. Same seed, so the sparser sets are subsets of
    // the denser ones and switching just thins/thickens the same forest. The theme
    // scales it again — a paved lot or an airless moon stays sparse at every
    // setting (surroundings.ts `density`).
    const accept = 0.34 * FARM_BG_DENSITY[deps.displayedFarmBackground] *
      (deps.surroundings.density ?? 1);
    const treeShare = deps.surroundings.treeShare ?? 0.5;
    /** One lattice point's piece, or null where the gates reject it.
     *
     *  Shared by both sweeps so a tree cannot change species or size depending on
     *  which pass laid it down, and — because every path through here draws exactly
     *  five numbers before it can bail — so that the stream stays in step whichever
     *  pass walks a row. That is what lets the far strip be grown a few rows at a
     *  time and still land the layout one single sweep would have produced.
     *
     *  There is no bottom bound in here: each sweep owns its own, and the far one's
     *  is a lattice row rather than a world y. */
    const scatterAt = (u: number, v: number) => {
      const ju = u + (rnd() - 0.5) * STEP * 1.3; // jitter off the lattice
      const jv = v + (rnd() - 0.5) * STEP * 1.3;
      const wx = ju * HW, wy = jv * HH + HH;
      const col = (ju + jv) / 2, row = (jv - ju) / 2;
      const d = distOutside(col, row);
      const r1 = rnd(), r2 = rnd(), r3 = rnd(); // consume RNG evenly (stable layout)
      // Gate: inside the reachable rect (slight overshoot so edges fully cover) and
      // off the farm + its clearing margin.
      if (wx < deps.boundL - HW || wx > deps.boundR + HW || wy < treeTop) return null;
      if (d < MARGIN) return null;
      // the street dresses its own carriageway, verges and branch
      if (onRoad(col, row)) return null;
      // A spring is meant to be somewhere the wood stops, so nothing fills it in.
      if (clearings.some((c) => Math.hypot(c.x - wx, c.y - wy) < c.r)) return null;
      // Woodland fill: the far band is `treeShare` trees and the rest props, and
      // everything nearer the clearing edge is a prop. `accept` sets how much of
      // the lattice is populated at all.
      if (r1 >= accept) return null;
      const isTree = d >= 4.5 && r2 < treeShare;
      // Piece choice is hashed off the lattice point, not drawn from `rnd`: the
      // draws left also set the SIZE, so sharing one would tie every big piece to
      // the same object. Sizes are multiples of the piece's NATIVE object scale,
      // so a scenery palm matches a placed one exactly.
      const piece = pickPiece(isTree ? deps.surroundings.trees : deps.surroundings.props, u, v);
      const tex = pieceTexture(piece);
      if (!tex) return null; // theme art still loading — the rebuild above fills it in
      const s = objScale * (piece.scale ?? 1) *
        (isTree ? 0.85 + r3 * 0.30 : 0.80 + r3 * 0.35);
      const sp = new Sprite(tex);
      sp.anchor.set(0.5, 1);
      // A flipped piece mirrors about its own vertical axis. The anchor is already
      // horizontally centred, so a negative x scale turns the art in place — it
      // does not shift off its ground point (see SceneryPiece.flip).
      sp.scale.set(piece.flip ? -s : s, s);
      sp.position.set(wx, wy);
      foliage.push(sp);
      return { key: jv, wy, col, row, sp };
    };

    /** Put a piece in the depth-sorted layer, on a point footprint so it sorts with
     *  trees and actors. */
    const placeNear = (hit: { col: number; row: number; sp: Sprite }) => {
      const fc = Math.round(hit.col), fr = Math.round(hit.row);
      setFootprint(hit.sp, fc, fr, fc, fr);
      deps.field.entityLayer.addChild(hit.sp);
    };
    /** Child order is paint order in `farScenery`, so lay the strip down back to
     *  front. The lattice is walked v-major, but the jitter is wider than the step,
     *  so rows interleave and emission order alone would leave a tree behind its
     *  neighbour — and they interleave ACROSS a growth boundary too, which is why the
     *  whole strip is re-ordered rather than the new rows simply appended. Reordering
     *  moves children that already exist; it does not rebuild any of them. */
    const sortFar = () => {
      farPieces.sort((a, b) => a.key - b.key);
      for (const f of farPieces) farScenery.addChild(f.sp);
    };

    // The near band. Its overshoot rows run a little past boundB, and whatever lands
    // there is already far-strip material — handing it straight over keeps the two
    // sweeps contiguous, with no seam of bare ground along the join.
    let nextV = vMin;
    for (; nextV <= vMax; nextV += STEP) {
      for (let u = uMin; u <= uMax; u += STEP) {
        const hit = scatterAt(u, nextV);
        if (!hit) continue;
        if (hit.wy > deps.boundB + HH) farPieces.push({ key: hit.key, sp: hit.sp });
        else placeNear(hit);
      }
    }
    farNextV = nextV;
    sortFar();

    deps.growFarScenery = (toY: number) => {
      const toV = Math.ceil((toY - HH) / HH) + 2;
      if (toV < farNextV) return; // already grown past there
      let v = farNextV;
      for (; v <= toV; v += STEP) {
        for (let u = uMin; u <= uMax; u += STEP) {
          const hit = scatterAt(u, v);
          // Everything down here is south of boundB by construction, so it is all
          // far-strip material — there is no near/far test left to make.
          if (hit) farPieces.push({ key: hit.key, sp: hit.sp });
        }
      }
      farNextV = v;
      sortFar();
    };
    deps.growFarScenery(deps.reachB);
  };

  return { sceneryLights, wantDusk, buildFoliage };
}
