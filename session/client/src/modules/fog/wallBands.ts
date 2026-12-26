// Part 1 — the wall and rock band shapes of the level shown, the shapes the engine draws a wall's
// band along, for the players' cloud to be cut by where a cleared cell touches one, or lies half a
// cell straight across a built wall's line (`discoveredWalls` in tierPlan). One source for each
// stretch of wall:
//
//   - a pack kit's rock: the layer's saved rock lines (`DungeonLayer.rockLines`), each run with the
//     half width it was laid at. A plateau cliff's own line is no wall, and a line saved without
//     its half width has no face to cut along: both are left out. A map published before the
//     half width was recorded gets it back once the table's engine draws it, which lays the kit's
//     rock again and saves its lines over the map's (wallBands.relaid.test.ts);
//   - a floor's outline wherever no rock line was laid along it: each edge with the band width of
//     the style it draws with (`wallWidth`), where that style draws a kit at all;
//   - a drawn wall: its line with its own `wallWidth`, else the layer's, where it draws a kit;
//   - a prop with "Blocks light and sight" in this seat's copy of the map: the ring it blocks
//     along (`propEdges`), filled. Sight stops at that ring, so no cell under it is ever cleared:
//     it is discovered as the server sends it, once a cleared cell lies under its box or in the
//     ring of cells round those (`propReach`), on its own side of the level's walls (`onOwnSide`).
//
// Worked out once per map and kept: a layer's bands are worked out again only when one of what
// they are read from is replaced, which on the table is a new map, a reveal, the engine saving
// the rock lines it laid, or a blocking prop arriving, moving or switched to block.

import type { AssetChild, DungeonLayer, Level, RockLine, RoomLook } from '@dnd/core/src/store/types';
import { levelOf } from '@dnd/core/src/shared/lookScope';
import { extractMoveSegments, type MoveSegment } from '@dnd/core/src/engine/lighting/raycaster';
import { blocksLightProp, propEdges, propOccluderKey } from '@dnd/core/src/shared/propOcclusion';
import { onRockEdge } from '@dnd/core/src/shared/rockLines';
import { edgeStyles, levelStyle, ringStyles, standaloneWallLook } from '@dnd/core/src/shared/wallLook';
import type { WallBand } from './tierPlan';

type Pt = readonly [number, number];

/** The bands of the level shown and their key: serialised as the key alone, which is what the mask is rebuilt on. */
export interface WallBands {
  key: number;
  bands: readonly WallBand[];
  toJSON(): number;
}

const wallBandsOf = (key: number, bands: readonly WallBand[]): WallBands => ({ key, bands, toJSON: () => key });

/** No walls at all. */
export const NO_WALLS: WallBands = wallBandsOf(0, []);

const samePoint = (a: Pt, b: Pt): boolean => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

/** A line as a band: one that ends where it starts is a ring. Null for nothing to draw. */
function bandOf(points: readonly Pt[], closed: boolean, half: number): WallBand | null {
  if (!(half > 0) || points.length < 2) return null;
  const loops = points.length > 2 && samePoint(points[0]!, points[points.length - 1]!);
  const pts = loops ? points.slice(0, -1) : points;
  return { points: pts, closed: (closed || loops) && pts.length > 2, half };
}

/** The rock a pack kit laid: every run of every wall's rock line, at its half width. */
function rockBands(rock: readonly RockLine[]): WallBand[] {
  const out: WallBand[] = [];
  for (const line of rock) {
    if (line.half === undefined) continue;
    for (const run of line.runs) {
      const band = bandOf(run, false, line.half);
      if (band) out.push({ ...band, rock: true });
    }
  }
  return out;
}

/**
 * The floor's outline where it draws a kit and no rock was laid along it: a ring drawn alike all
 * round is one ring, any other one runs of edges drawn at the same width.
 */
function outlineBands(layer: DungeonLayer, look: RoomLook | undefined, rock: readonly RockLine[]): WallBand[] {
  const rings = layer.mergedFloor ?? [];
  if (rings.length === 0) return [];
  const base = levelStyle(layer.style, look);
  const byRing = ringStyles(layer, look);
  const byEdge = edgeStyles(layer, look);
  const out: WallBand[] = [];
  rings.forEach((ring, i) => {
    const n = ring.length;
    if (n < 3) return;
    // Each edge's band width: 0 where it draws no kit, or a rock line was laid along it.
    const widths = ring.map((a, e) => {
      const style = byEdge[i]?.[e] ?? byRing[i] ?? base;
      if (!style.wallTextureSetId) return 0;
      const b = ring[(e + 1) % n]!;
      const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      return rock.some((line) => onRockEdge(mid, line)) ? 0 : style.wallWidth;
    });
    if (widths.every((w) => w === widths[0])) {
      const band = bandOf(ring, true, widths[0]! / 2);
      if (band) out.push(band);
      return;
    }
    // Walked from an edge whose width differs from the one before, so no run is split at the seam.
    const from = widths.findIndex((w, e) => w !== widths[(e + n - 1) % n]);
    let run: Pt[] = [];
    let width = 0;
    const flush = (): void => {
      const band = bandOf(run, false, width / 2);
      if (band) out.push(band);
    };
    for (let k = 0; k < n; k++) {
      const e = (from + k) % n;
      if (k === 0 || widths[e] !== width) {
        if (k > 0) flush();
        run = [ring[e]!];
        width = widths[e]!;
      }
      run.push(ring[(e + 1) % n]!);
    }
    flush();
  });
  return out;
}

/** The drawn walls that draw a kit, each at its own width. */
function drawnBands(layer: DungeonLayer, look: RoomLook | undefined): WallBand[] {
  const base = levelStyle(layer.style, look);
  const out: WallBand[] = [];
  for (const wall of layer.standaloneWalls) {
    if (wall.visible === false) continue;
    const drawn = standaloneWallLook(wall, base);
    if (!drawn.setId) continue;
    const band = bandOf(wall.points, false, drawn.width / 2);
    if (band) out.push(band);
  }
  return out;
}

/** How far into a cell a prop's box must reach for the cell to count as under it. */
const OVERLAP_EPS = 1e-6;

/**
 * The world cells whose clearing discovers a blocking prop: those its rotated box overlaps, and
 * every cell of the eight round each of them. The reach the server sends such a prop by
 * (`footprintCells` and `withRing` in session/server/src/fog/redactMap.ts), so a prop a seat
 * holds is cut as soon as it arrives.
 */
export function propReach(prop: AssetChild): [number, number][] {
  const { x, y } = prop.position;
  const hw = Math.abs(prop.width * prop.scale) / 2;
  const hh = Math.abs(prop.height * prop.scale) / 2;
  const [cos, sin] = [Math.cos(prop.rotation), Math.sin(prop.rotation)];
  const [ac, as] = [Math.abs(cos), Math.abs(sin)];
  // The box's half extents along the grid, and a cell's half extent along the box's axes.
  const [ex, ey] = [hw * ac + hh * as, hw * as + hh * ac];
  const half = (ac + as) / 2;
  const under: [number, number][] = [[Math.floor(x), Math.floor(y)]];
  for (let col = Math.floor(x - ex); col < x + ex; col++) {
    for (let row = Math.floor(y - ey); row < y + ey; row++) {
      if (col === under[0]![0] && row === under[0]![1]) continue;
      const [dx, dy] = [col + 0.5 - x, row + 0.5 - y];
      if (Math.abs(dx) >= 0.5 + ex - OVERLAP_EPS || Math.abs(dy) >= 0.5 + ey - OVERLAP_EPS) continue;
      if (Math.abs(dx * cos + dy * sin) >= hw + half - OVERLAP_EPS) continue;
      if (Math.abs(dy * cos - dx * sin) >= hh + half - OVERLAP_EPS) continue;
      under.push([col, row]);
    }
  }
  const seen = new Set<string>();
  const out: [number, number][] = [];
  for (const [col, row] of under) {
    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        const key = `${col + dc},${row + dr}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push([col + dc, row + dr]);
      }
    }
  }
  return out;
}

/** The props among a layer's children that block light and sight, each its filled ring. */
function propBands(layer: DungeonLayer): WallBand[] {
  return layer.children.filter(blocksLightProp).map((prop) => ({
    points: propEdges(prop).map((e): [number, number] => [e.x1, e.y1]),
    closed: true,
    half: 0,
    filled: true,
    reach: propReach(prop),
    at: [prop.position.x, prop.position.y],
  }));
}

const SIDE_EPS = 1e-9;

/**
 * Whether the line p→q crosses a span: p strictly on one side of it, q on the other or on it, and
 * the span's ends either side of the line or on it (`crosses` in session/server/src/fog/redactMap.ts).
 */
function crosses(px: number, py: number, qx: number, qy: number, s: MoveSegment): boolean {
  const side = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d1 = side(s.x1, s.y1, s.x2, s.y2, px, py);
  const d2 = side(s.x1, s.y1, s.x2, s.y2, qx, qy);
  if (Math.abs(d1) <= SIDE_EPS || (d1 > 0 ? d2 > SIDE_EPS : d2 < -SIDE_EPS)) return false;
  return side(px, py, qx, qy, s.x1, s.y1) * side(px, py, qx, qy, s.x2, s.y2) <= 0;
}

/**
 * A blocking prop is discovered from its own side of walls alone, as the server sends it
 * (`ownSide` in session/server/src/fog/redactMap.ts): a cell of its reach counts only when the line
 * from the prop's centre to the cell's centre crosses no wall and no shut door of the level, and
 * the cell its centre is in always counts. A cupboard against a wall has cells of the next room
 * round it, and ground cleared there cut the cupboard out of the cloud over a room nobody had seen:
 * for a seat still holding it after the room was fogged again, and for the DM's "As players see it".
 */
function onOwnSide(bands: WallBand[], layers: readonly DungeonLayer[]): WallBand[] {
  if (!bands.some((b) => b.filled)) return bands;
  const spans = extractMoveSegments([...layers]).filter((s) => s.wallKind !== undefined || s.doorId !== undefined);
  if (spans.length === 0) return bands;
  return bands.map((band) => {
    const { at, reach } = band;
    if (!band.filled || !at || !reach) return band;
    const own = reach.filter(
      ([col, row]) =>
        (col === Math.floor(at[0]) && row === Math.floor(at[1])) || !spans.some((s) => crosses(at[0], at[1], col + 0.5, row + 0.5, s)),
    );
    return own.length === reach.length ? band : { ...band, reach: own };
  });
}

/** Whether two lists hold the same points, number for number. */
const sameList = (a: readonly Pt[] | undefined, b: readonly Pt[] | undefined): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((p, i) => p[0] === b[i]![0] && p[1] === b[i]![1]));

/** Whether two layers' bands are the same in everything the mask is drawn from: exact, so no change is ever missed. */
const sameBands = (a: readonly WallBand[], b: readonly WallBand[]): boolean =>
  a.length === b.length &&
  a.every((p, i) => {
    const q = b[i]!;
    return p.closed === q.closed && p.half === q.half && p.filled === q.filled && p.rock === q.rock && sameList(p.points, q.points) && sameList(p.reach, q.reach) && p.at?.[0] === q.at?.[0] && p.at?.[1] === q.at?.[1];
  });

/** What a layer's bands are read from, by identity, and the bands they gave. */
const kept = new Map<string, { keys: readonly unknown[]; bands: WallBand[] }>();

/**
 * One layer's bands, worked out again only when something they are read from is replaced. A reveal
 * or a map fetched again replaces the layer with an equal copy: bands that come out the same are
 * the kept array still, so the mask is not redone for walls that did not change.
 */
export function layerWallBands(layer: DungeonLayer, look: RoomLook | undefined): WallBand[] {
  // The children by their blocking props alone (`propOccluderKey`: one arriving, moving or
  // switched to block). The floors' own pins are left out on purpose: the table never edits them
  // in place, and a carried torch rewrites the children on every step.
  const keys = [layer.visible, layer.mergedFloor, layer.standaloneWalls, layer.rockLines, layer.style, layer.rooms, layer.areas, look, propOccluderKey(layer.children)];
  const hit = kept.get(layer.id);
  if (hit && hit.keys.every((k, i) => k === keys[i])) return hit.bands;
  let bands: WallBand[] = [];
  if (layer.visible !== false) {
    const rock = (layer.rockLines ?? []).filter((line) => line.kind !== 'cliff');
    bands = [...rockBands(rock), ...outlineBands(layer, look, rock), ...drawnBands(layer, look), ...propBands(layer)];
  }
  if (hit && sameBands(hit.bands, bands)) bands = hit.bands;
  kept.set(layer.id, { keys, bands });
  return bands;
}

let last: { parts: readonly WallBand[][]; walls: WallBands } | null = null;
let lastKey = 0;

/**
 * The bands of every dungeon layer of the level shown, each layer in its level's look. The same
 * object, key and all, until one layer's bands change.
 */
export function levelWallBands(layers: readonly DungeonLayer[], levels: readonly Level[]): WallBands {
  const parts = layers.map((layer) => layerWallBands(layer, levelOf(levels, layer).look));
  if (last && last.parts.length === parts.length && parts.every((p, i) => p === last!.parts[i])) return last.walls;
  const bands = onOwnSide(parts.flat(), layers);
  const walls = bands.length === 0 ? NO_WALLS : wallBandsOf(++lastKey, bands);
  last = { parts, walls };
  return walls;
}
