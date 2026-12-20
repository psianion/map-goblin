// Plateaus: relief drawn over floors or terrain, stacked inside one another, and the bands
// of equal height they merge into. Pure: the renderer, the lights, the table and the card
// all read the same answers from here. Plateaus never touch the floor union, walls or rooms.
//
// The rules:
// - A plateau's height is its own level above the ground, wherever it is drawn: a +1 inside a
//   +1 stands at 1, a +1 inside a +3 is a dip down to 1, a -1 is below the ground.
// - A plateau's parent is the innermost plateau on the same layer whose outline holds its
//   centroid (ties: the smallest area). Where plateaus overlap, the most deeply nested wins,
//   the higher on a tie (`surfaceOwnerAt`).
// - Plateaus merge only with plateaus of the same level: one band per level, nested or not.
// - The drop at a point of a band's edge is the band's level minus the level of the surface
//   just outside: positive faces outward (a plateau), negative inward (a pit, or a dip below
//   the plateau it is drawn in).
// - A floor or Material brush patch may carry a height of its own: a point stands at the
//   plateau surface under it plus the height of the topmost floor or patch covering it
//   (`elevationAt`). That height draws a shadow and nothing else: no wall, no room.

import type { DungeonLayer } from '../store/types';
import type { AnyChild, CliffEntrance, CrossingKind, Level, PlateauChild, RingGeometry, ShapeChild, StairSpan, StairwayChild } from './types';
import { flightHeightAt, spanFlight, stairwayFlight, stairwayShape, type Flight } from './flights';
import { patchCovers, patchOutline, type MaterialPatch } from './materialPatch';
import type { Polygon } from '../types/geometry';
import { clipper2Engine } from '../geometry/Clipper2Engine';
import { flattenRing } from './bezier';
import { ringOwner } from './wallLook';
import { DEFAULT_SIGHT_DROP_CELLS } from './crossingKinds';
import { alongRock } from './rockLines';

export type EdgeKind = PlateauChild['edge'];

/** Brightness added to a band's floor per cell of height, and the most it adds. */
export const TIER_STEP = 0.07;
export const TIER_CAP = 0.35;

/** How far outside an edge the surface below it is probed, in cells. */
const PROBE = 0.05;

/**
 * How near a plateau's own outline a point of its band's ring counts as on it. The ring
 * comes out of a union snapped to 0.01 (Clipper2Engine's precision), so a point of it can
 * sit that far off the outline it was cut from.
 */
const UNION_SNAP = 0.02;

type Transform = NonNullable<RingGeometry['transform']>;

/** A shape's transform applied to ring points: scale, then rotate, then translate. */
export function applyShapeTransform(pts: Polygon, t: Transform): Polygon {
  return pts.map(([x, y]) => {
    let px = x * t.scale[0];
    let py = y * t.scale[1];
    const cos = Math.cos(t.rotate);
    const sin = Math.sin(t.rotate);
    const rx = px * cos - py * sin;
    const ry = px * sin + py * cos;
    px = rx + t.translate[0];
    py = ry + t.translate[1];
    return [px, py] as [number, number];
  });
}

/** Ring `i` of a ring child in world space: curves flattened, transform applied. */
export function shapeRing(shape: RingGeometry, i = 0): Polygon {
  let pts = flattenRing(shape.contours[i], shape.tangents?.[i]);
  if (shape.transform) pts = applyShapeTransform(pts, shape.transform);
  return pts;
}

/** The edge a plateau's ring meets lower ground with. */
export const edgeOf = (plateau: Pick<PlateauChild, 'edge'>): EdgeKind => plateau.edge ?? 'cliff';

/** A plateau's own height in whole cells; 0 when it has none. */
export const ownHeight = (plateau: Pick<PlateauChild, 'height'>): number =>
  Number.isFinite(plateau.height) ? Math.round(plateau.height) : 0;

/** The layer's visible plateaus. */
export function plateausOf(layer: Pick<DungeonLayer, 'children'>): PlateauChild[] {
  return layer.children.filter((c): c is PlateauChild => c.childType === 'plateau' && c.visible);
}

/** True when any visible plateau on the layer has a height: the only case anything here changes. */
export function hasPlateaus(layer: Pick<DungeonLayer, 'children'>): boolean {
  return layer.children.some((c) => c.childType === 'plateau' && c.visible && ownHeight(c) !== 0);
}

function signedArea(poly: Polygon): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

function centroidOf(poly: Polygon): [number, number] {
  const a = signedArea(poly);
  if (Math.abs(a) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (const [x, y] of poly) {
      sx += x;
      sy += y;
    }
    return [sx / poly.length, sy / poly.length];
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    const c = x1 * y2 - x2 * y1;
    cx += (x1 + x2) * c;
    cy += (y1 + y2) * c;
  }
  return [cx / (6 * a), cy / (6 * a)];
}

export function pointInPoly(x: number, y: number, poly: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Inside a set of rings by even-odd: holes count as outside. */
function inRings(x: number, y: number, rings: readonly Polygon[]): boolean {
  let n = 0;
  for (const r of rings) if (r.length >= 3 && pointInPoly(x, y, r)) n++;
  return n % 2 === 1;
}

// ─── Nesting ───────────────────────────────────────────────

export interface PlateauInfo {
  shape: PlateauChild;
  /** The raised plateau this one stands on, or null on the ground. */
  parent: PlateauChild | null;
  /** The raised plateaus from the outermost down to this one (itself included when it has a height). */
  chain: PlateauChild[];
  /** Its level in cells: its own `height`; one with none stands at its parent's level. */
  height: number;
  /** The plateau's outline, flattened and transformed. */
  outline: Polygon;
  /** Its outline and holes, flattened and transformed: what it holds, by even-odd. */
  rings: Polygon[];
  area: number;
}

/** Where two plateaus or bands hold the same point: the more deeply nested, then the higher. */
export interface Precedence {
  depth: number;
  height: number;
}

/** A plateau's precedence: the length of its chain, then its level. */
export const precedenceOf = (info: Pick<PlateauInfo, 'chain' | 'height'>): Precedence => ({ depth: info.chain.length, height: info.height });

/** Positive when `a` wins over `b` where both hold a point, negative when `b` does, 0 on a tie. */
export const byPrecedence = (a: Precedence, b: Precedence): number => a.depth - b.depth || a.height - b.height;

/**
 * Each visible plateau's place in the stack: parent, chain and level. A plateau only ever
 * stands in a larger one (or an equal one drawn before it), so a chain always ends.
 */
export function plateauChains(shapes: readonly PlateauChild[]): Map<string, PlateauInfo> {
  const live = shapes.filter((s) => s.visible !== false && (s.contours[0]?.length ?? 0) >= 3);
  const geo = live.map((s) => {
    const outline = shapeRing(s, 0);
    return { s, outline, area: Math.abs(signedArea(outline)), c: centroidOf(outline) };
  });
  const raised = geo.map((g, i) => ({ ...g, i })).filter((g) => ownHeight(g.s) !== 0);

  const parentOf = new Map<string, PlateauChild | null>();
  geo.forEach((g, i) => {
    let best: (typeof raised)[number] | null = null;
    for (const h of raised) {
      if (h.s === g.s) continue;
      const larger = h.area > g.area + 1e-9 || (Math.abs(h.area - g.area) <= 1e-9 && h.i < i);
      if (!larger || !pointInPoly(g.c[0], g.c[1], h.outline)) continue;
      if (!best || h.area < best.area - 1e-9) best = h;
    }
    parentOf.set(g.s.id, best ? best.s : null);
  });

  const out = new Map<string, PlateauInfo>();
  const visit = (k: number): PlateauInfo => {
    const g = geo[k];
    const hit = out.get(g.s.id);
    if (hit) return hit;
    const parent = parentOf.get(g.s.id) ?? null;
    const up = parent ? visit(geo.findIndex((x) => x.s === parent)) : null;
    const chain = [...(up?.chain ?? []), ...(ownHeight(g.s) !== 0 ? [g.s] : [])];
    const info: PlateauInfo = {
      shape: g.s,
      parent,
      chain,
      height: ownHeight(g.s) !== 0 ? ownHeight(g.s) : (up?.height ?? 0),
      outline: g.outline,
      rings: [g.outline, ...g.s.contours.slice(1).map((_, k) => shapeRing(g.s, k + 1))],
      area: g.area,
    };
    out.set(g.s.id, info);
    return info;
  };
  geo.forEach((_, k) => visit(k));
  return out;
}

// ─── Bands ─────────────────────────────────────────────────

export interface BandEdge {
  /** The band's plateau this edge belongs to. */
  owner: PlateauChild | null;
  edge: EdgeKind;
  /** Band level minus the surface just outside, in cells. */
  drop: number;
  /**
   * A negative drop up to the ground or to a plateau of the owner's own chain: the rim of a
   * pit or a dip, which shades and walls its own band. False otherwise (a pit against another
   * plateau it merely meets: that one's edge is drawn).
   */
  dug: boolean;
  /**
   * Inside one of its owner's stair spans: crossed freely, hides nothing, lays no cliff. Also on the
   * whole cells a cliff entrance's mouth frees with a walled floor behind it (`EntranceInfo.walk`):
   * crossed freely there, though only its hollow (`hollow`) hides nothing. Absent elsewhere.
   */
  stairs?: true;
  /** Inside one of its owner's cliff entrances: the entrance's piece lies there, not the cliff's rock. Absent elsewhere. */
  entrance?: true;
  /** Across the hollow of one of its owner's cliff entrances with a walled floor behind it: hides nothing. Absent elsewhere. */
  hollow?: true;
}

export interface PlateauBand {
  /** Level, cells. */
  height: number;
  /** Longest raised chain among its plateaus: bands draw in this order, then by height. */
  depth: number;
  shapes: PlateauChild[];
  /**
   * The union of the band's plateaus, holes subtracted. Wound so the band's outside is on the
   * LEFT of travel (outer rings positive, holes negative): the cave kit's void side.
   */
  rings: Polygon[];
  /**
   * Where the surface is at the band's level (`surfaceHeightAt`): its plateaus less whatever
   * wins over them, wound as `rings`. What stands at this level, not what lies under it.
   */
  surface: Polygon[];
  /** Per ring, per edge (vertex i to i + 1, wrapping). */
  edges: BandEdge[][];
}

export interface LayerPlateaus {
  infos: Map<string, PlateauInfo>;
  /** Raised bands in draw order (depth, then height). Empty on a flat layer. */
  bands: PlateauBand[];
  /** Every cliff entrance with a drop under its span, in band order. */
  entrances: EntranceInfo[];
}

/** Union of rings: outers unioned, holes subtracted. */
export function unionShapes(shapes: readonly RingGeometry[]): Polygon[] {
  const outer: Polygon[] = [];
  const holes: Polygon[] = [];
  for (const s of shapes) {
    for (let i = 0; i < s.contours.length; i++) (i === 0 ? outer : holes).push(shapeRing(s, i));
  }
  if (outer.length === 0) return [];
  // Each outer ring is cleaned on its own first (wound the one way, a ring that crosses
  // itself untangled): under the non-zero rule two overlapping rings wound opposite ways
  // cancelled where they overlapped, as the caves' did (caveFloor.ts).
  const clean = outer.flatMap((r) => clipper2Engine.union([r], []));
  let merged = outer.length === 1 ? clean : clipper2Engine.union(clean, []);
  if (holes.length > 0) merged = clipper2Engine.difference(merged, holes);
  return merged;
}

/** Wind rings so whatever is outside the set lies on the left of travel. */
export function orient(rings: Polygon[]): Polygon[] {
  return rings.map((r, i) => {
    if (r.length < 3) return r;
    let depth = 0;
    for (let j = 0; j < rings.length; j++) if (j !== i && rings[j].length >= 3 && pointInPoly(r[0][0], r[0][1], rings[j])) depth++;
    const hole = depth % 2 === 1;
    return signedArea(r) > 0 !== hole ? r : [...r].reverse();
  });
}

/**
 * The plateau whose surface a point stands on: the deepest raised plateau holding it (the
 * higher on a tie, which is the band drawn over the other), else null, the ground.
 */
export function surfaceOwnerAt(infos: Map<string, PlateauInfo>, x: number, y: number): PlateauInfo | null {
  let best: PlateauInfo | null = null;
  for (const info of infos.values()) {
    if (info.chain.length === 0) continue;
    if (!inRings(x, y, info.rings)) continue;
    if (!best || byPrecedence(precedenceOf(info), precedenceOf(best)) > 0) best = info;
  }
  return best;
}

/** The surface's level at a point: its owner's (`surfaceOwnerAt`), else the ground, 0. */
export function surfaceHeightAt(infos: Map<string, PlateauInfo>, x: number, y: number): number {
  return surfaceOwnerAt(infos, x, y)?.height ?? 0;
}

type Box = { x0: number; y0: number; x1: number; y1: number };

function boxOf(rings: readonly Polygon[]): Box {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const r of rings) {
    for (const [x, y] of r) {
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x);
      b.y1 = Math.max(b.y1, y);
    }
  }
  return b;
}

const boxesMeet = (a: Box, b: Box) => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;

/**
 * Each level's surface (`PlateauBand.surface`): the raised plateaus painted in precedence
 * order, lowest first, each one's outline added to its own level and taken from every other,
 * so a point ends on the level `surfaceHeightAt` gives it.
 */
function levelSurfaces(infos: Map<string, PlateauInfo>): Map<number, Polygon[]> {
  const ranked = [...infos.values()].filter((i) => i.chain.length > 0).sort((a, b) => byPrecedence(precedenceOf(a), precedenceOf(b)));
  const levels = new Map<number, { rings: Polygon[]; box: Box }>();
  for (const info of ranked) {
    const own = unionShapes([info.shape]).filter((r) => r.length >= 3);
    if (own.length === 0) continue;
    const box = boxOf(own);
    for (const [level, s] of levels) {
      if (level === info.height || s.rings.length === 0 || !boxesMeet(s.box, box)) continue;
      s.rings = clipper2Engine.difference(s.rings, own);
    }
    const mine = levels.get(info.height);
    if (!mine) levels.set(info.height, { rings: own, box });
    else {
      mine.rings = clipper2Engine.union([...mine.rings, ...own], []);
      mine.box = boxOf([...mine.rings, ...own]);
    }
  }
  return new Map([...levels].map(([level, s]) => [level, orient(s.rings.filter((r) => r.length >= 3))]));
}

/** A crossing this near either end of an edge, cells, is the end itself: no split. */
const SPLIT_END = 1e-6;

/**
 * `ring` with a point added wherever one of `others` (closed rings) properly crosses one of its
 * edges, in order along the edge. Only collinear points are added, so the outline is the same;
 * a ring nothing crosses comes back as it is.
 */
export function splitAtCrossings(ring: Polygon, others: readonly Polygon[]): Polygon {
  const box = (r: Polygon) => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of r) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    return { x0, y0, x1, y1 };
  };
  const mine = box(ring);
  const near = others.filter((o) => {
    if (o.length < 3) return false;
    const b = box(o);
    return b.x0 <= mine.x1 && b.x1 >= mine.x0 && b.y0 <= mine.y1 && b.y1 >= mine.y0;
  });
  if (near.length === 0) return ring;
  const out: Polygon = [];
  let split = false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    out.push(a);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-12) continue;
    const ts: number[] = [];
    for (const o of near) {
      for (let j = 0; j < o.length; j++) {
        const hit = segHit(a, b, o[j], o[(j + 1) % o.length]);
        if (!hit) continue;
        const oLen = Math.hypot(o[(j + 1) % o.length][0] - o[j][0], o[(j + 1) % o.length][1] - o[j][1]);
        // A proper crossing: inside both edges, not at an end of either.
        if (hit.t * len <= SPLIT_END || (1 - hit.t) * len <= SPLIT_END) continue;
        if (hit.u * oLen <= SPLIT_END || (1 - hit.u) * oLen <= SPLIT_END) continue;
        ts.push(hit.t);
      }
    }
    if (ts.length === 0) continue;
    ts.sort((p, q) => p - q);
    let last = 0;
    for (const t of ts) {
      if ((t - last) * len <= SPLIT_END) continue;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      last = t;
      split = true;
    }
  }
  return split ? out : ring;
}

// ─── Stairs ────────────────────────────────────────────────

/**
 * The line a stair span covers: its plateau's ring as drawn (`shapeRing`), walked from `from` to
 * `to` along its length from the ring's first point. Empty when the ring is not there or the span
 * has no length.
 */
export function stairLine(plateau: PlateauChild, span: Pick<StairSpan, 'ring' | 'from' | 'to'>): Polygon {
  if ((plateau.contours[span.ring]?.length ?? 0) < 3 || !(span.to > span.from)) return [];
  const ring = shapeRing(plateau, span.ring);
  const n = ring.length;
  const out: Polygon = [];
  let s = 0;
  for (let i = 0; i < n && s < span.to; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [lo, hi] = [Math.max(span.from, s), Math.min(span.to, s + len)];
    if (len > 1e-12 && hi > lo + 1e-9) {
      const at = (d: number): [number, number] => [a[0] + ((b[0] - a[0]) * (d - s)) / len, a[1] + ((b[1] - a[1]) * (d - s)) / len];
      if (out.length === 0) out.push(at(lo));
      out.push(at(hi));
    }
    s += len;
  }
  return out;
}

/** How near a stair line a point counts as on it, cells: the union's snap. */
const onLine = (p: readonly [number, number], line: Polygon): boolean => {
  for (let k = 0; k + 1 < line.length; k++) if (segDistance(p, line[k], line[k + 1]) <= UNION_SNAP) return true;
  return false;
};

function segDistance(p: readonly [number, number], a: readonly [number, number], b: readonly [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

/**
 * `ring` with each of `points` that lies on one of its edges (within the union's snap, not at
 * either end) added there, on the edge, in order along it. The outline stays the same; a ring
 * none lies on comes back as it is.
 */
function splitAtPoints(ring: Polygon, points: readonly (readonly [number, number])[]): Polygon {
  const out: Polygon = [];
  let split = false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    out.push(a);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-12) continue;
    const ts: number[] = [];
    for (const p of points) {
      const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (len * len);
      if (t * len <= UNION_SNAP || (1 - t) * len <= UNION_SNAP) continue;
      if (Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len > UNION_SNAP) continue;
      ts.push(t);
    }
    ts.sort((p, q) => p - q);
    let last = 0;
    for (const t of ts) {
      if ((t - last) * len <= SPLIT_END) continue;
      out.push([a[0] + dx * t, a[1] + dy * t]);
      last = t;
      split = true;
    }
  }
  return split ? out : ring;
}

/** One flight of stairs as it stands: on the low side of its span, its top on the edge. */
export interface StairFlight {
  plateau: PlateauChild;
  span: StairSpan;
  /** The top step's edge, along the span, in the band ring's order. */
  top: [Vec, Vec];
  /** Unit vector from the top toward the foot: off the edge onto the low ground. */
  down: Vec;
  /** How far down it runs, cells: the span's own length, else the largest |drop| along the span. */
  length: number;
  edge: EdgeKind;
  /** The height at its top, cells: the higher of the band and the ground past its edge. */
  high: number;
  /** How far it drops from there, cells: the largest |drop| along the span. */
  drop: number;
}

/**
 * Every flight of stairs on a layer: one per span with a drop under it (a span wholly covered by
 * a higher plateau, or flush with the ground outside, has none). Where the low side lies past the
 * layer's floor and the other side on it (an edge along a room's wall), the flight is turned onto
 * the floor inside the room.
 */
export function stairFlights(layer: Pick<DungeonLayer, 'children'> & { mergedFloor?: Polygon[] | null }): StairFlight[] {
  if (!hasPlateaus(layer) || !layer.children.some((c) => c.childType === 'plateau' && (c.stairs?.length ?? 0) > 0)) return [];
  const out: StairFlight[] = [];
  for (const band of layerPlateaus(layer).bands) {
    for (const s of band.shapes) {
      for (const span of s.stairs ?? []) {
        const line = stairLine(s, span);
        if (line.length < 2) continue;
        let best: { drop: number; a: Vec; b: Vec } | null = null;
        band.rings.forEach((ring, ri) => {
          band.edges[ri].forEach((e, i) => {
            if (!e.stairs || e.owner !== s) return;
            const a = ring[i];
            const b = ring[(i + 1) % ring.length];
            if (!onLine([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], line)) return;
            if (!best || Math.abs(e.drop) > Math.abs(best.drop)) best = { drop: e.drop, a: [a[0], a[1]], b: [b[0], b[1]] };
          });
        });
        if (!best) continue;
        const { drop, a, b } = best as { drop: number; a: Vec; b: Vec };
        const [p, q] = [line[0], line[line.length - 1]];
        // The flight lies square across the chord between the span's ends, so it is exactly as wide
        // as the gap cut for it, on a diagonal or curved stretch as on a straight one.
        const chord = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const [ux, uy] = chord > 1e-9 ? [(q[0] - p[0]) / chord, (q[1] - p[1]) / chord] : [(b[0] - a[0]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1), (b[1] - a[1]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1)];
        // Outside is the left of travel along the ring: (dy, -dx), the chord turned the ring's way.
        // A plateau's low side is outside, a pit's inside.
        const way = ux * (b[0] - a[0]) + uy * (b[1] - a[1]) >= 0 ? 1 : -1;
        const left: Vec = [uy * way, -ux * way];
        let down: Vec = drop > 0 ? left : [-left[0], -left[1]];
        const floor = layer.mergedFloor;
        if (floor && floor.length > 0) {
          const mid: Vec = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
          const onFloor = (k: number): boolean => {
            const x = mid[0] + down[0] * k;
            const y = mid[1] + down[1] * k;
            return floor.reduce((hit, ring) => (ring.length >= 3 && pointInPoly(x, y, ring) ? !hit : hit), false);
          };
          if (!onFloor(0.5) && onFloor(-0.5)) down = [-down[0], -down[1]];
        }
        // The span's ends in the ring's order.
        const forward = (q[0] - p[0]) * (b[0] - a[0]) + (q[1] - p[1]) * (b[1] - a[1]) >= 0;
        out.push({
          plateau: s,
          span,
          top: forward ? [[p[0], p[1]], [q[0], q[1]]] : [[q[0], q[1]], [p[0], p[1]]],
          down,
          length: span.length !== undefined && span.length > 0 ? span.length : Math.abs(drop),
          edge: edgeOf(s),
          high: drop > 0 ? band.height : band.height - drop,
          drop: Math.abs(drop),
        });
      }
    }
  }
  return out;
}

// ─── Cliff entrances ───────────────────────────────────────

/** How near the mouth, on its high side, a walled floor's area must come to stand behind it, cells. */
export const ENTRANCE_BEHIND = 0.5;

/** An entrance's hollow along its ring, kept to its span: its own, else the span's middle third. */
export function entranceMouth(span: Pick<CliffEntrance, 'from' | 'to' | 'mouth'>): [number, number] {
  const m = span.mouth;
  if (m && m[1] > m[0] && m[0] < span.to && m[1] > span.from) return [Math.max(span.from, m[0]), Math.min(span.to, m[1])];
  const third = (span.to - span.from) / 3;
  return [span.from + third, span.to - third];
}

/** How much of a whole cell of its span a mouth's hollow must cover to free that cell to walk, cells. */
export const ENTRANCE_WALK = 0.3;

/**
 * The stretch of an entrance's span a token walks through, as lengths along the ring: every whole
 * cell of the span (from its start) its hollow covers by ENTRANCE_WALK or more, else the one it
 * covers most. Walking goes by whole cells; sight and light keep to the hollow.
 */
export function entranceWalk(span: Pick<CliffEntrance, 'from' | 'to'>, mouth: [number, number]): [number, number] {
  const cells = Math.max(1, Math.round(span.to - span.from));
  const cover = Array.from({ length: cells }, (_, k) => Math.max(0, Math.min(mouth[1], span.from + k + 1) - Math.max(mouth[0], span.from + k)));
  const free = cover.map((c, k) => (c >= ENTRANCE_WALK - 1e-9 ? k : -1)).filter((k) => k >= 0);
  const most = cover.indexOf(Math.max(...cover));
  const [lo, hi] = free.length > 0 ? [free[0], free[free.length - 1]] : [most, most];
  return [span.from + lo, Math.min(span.to, span.from + hi + 1)];
}

/** One cliff entrance as it stands on its band. */
export interface EntranceInfo {
  plateau: PlateauChild;
  span: CliffEntrance;
  /** The line its span covers (`stairLine`), in its plateau's ring order. */
  line: Polygon;
  /** The line its hollow covers, the same way. */
  mouth: Polygon;
  /** The whole cells of its span the hollow frees to walk (`ENTRANCE_WALK`), the same way. */
  walk: Polygon;
  /** The band edge it lies along, in the band ring's order, and that edge's drop. */
  edge: [Vec, Vec];
  drop: number;
  /**
   * A walled floor's area comes within ENTRANCE_BEHIND of the mouth on its high side, the low side
   * just outside it not being on that floor: the mouth is crossed freely, hides nothing and opens
   * the floor's wall. Not stored: drawing or taking away the floor opens or closes it.
   */
  behind: boolean;
}

/** The layer's walled floors (visible, not ground), each as its rings, holes included. */
function walledFloors(children: readonly AnyChild[]): Polygon[][] {
  const out: Polygon[][] = [];
  for (const c of children) {
    if (c.childType !== 'shape' || c.visible === false || c.ground || (c.contours[0]?.length ?? 0) < 3) continue;
    out.push(c.contours.map((_, k) => shapeRing(c, k)));
  }
  return out;
}

/** Whether a walled floor stands behind the straight mouth p–q, `high` the unit normal to its high side. */
function floorBehind(floors: readonly Polygon[][], p: Vec, q: Vec, high: Vec): boolean {
  const at = (t: number, d: number): Vec => [p[0] + (q[0] - p[0]) * t + high[0] * d, p[1] + (q[1] - p[1]) * t + high[1] * d];
  const low = at(0.5, -0.25);
  const samples: Vec[] = [];
  for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) for (const d of [PROBE, ENTRANCE_BEHIND / 2, ENTRANCE_BEHIND]) samples.push(at(t, d));
  return floors.some((rings) => !inRings(low[0], low[1], rings) && samples.some(([x, y]) => inRings(x, y, rings)));
}

const memo = new WeakMap<readonly unknown[], LayerPlateaus>();

/** The layer's nesting and bands, built from its plateau children, cached on its children array. */
export function layerPlateaus(layer: Pick<DungeonLayer, 'children'>): LayerPlateaus {
  const hit = memo.get(layer.children);
  if (hit) return hit;
  const shapes = plateausOf(layer);
  const infos = plateauChains(shapes);
  const byHeight = new Map<number, PlateauChild[]>();
  for (const s of shapes) {
    const info = infos.get(s.id);
    if (!info || info.chain.length === 0) continue;
    const list = byHeight.get(info.height);
    if (list) list.push(s);
    else byHeight.set(info.height, [s]);
  }

  // Every band's rings first, then each ring's edges split where another band's ring crosses
  // them, so a stretch half under a higher band is probed as two pieces, each at its own middle.
  const built = [...byHeight].map(([height, members]) => ({ height, members, rings: orient(unionShapes(members).filter((r) => r.length >= 3)) }));
  const surfaces = built.length > 0 ? levelSurfaces(infos) : new Map<number, Polygon[]>();
  /** The raised plateau a surface owner stands for: itself, or for one with no height its parent. */
  const raisedOf = (info: PlateauInfo | null) => info?.chain[info.chain.length - 1] ?? null;
  const bands: PlateauBand[] = [];
  const entrances: EntranceInfo[] = [];
  let floors: Polygon[][] | null = null;
  // Stairs drawn as a line open every raised edge they cross: each band ring is split where a
  // stairway's footprint crosses it, and the edges inside are flagged as a span's are.
  const ways = built.length > 0 ? stairwayFootprints(layer.children) : [];
  for (const { height, members, rings: own } of built) {
    const others = [...built.filter((b) => b.height !== height).flatMap((b) => b.rings), ...ways];
    const crossed = others.length === 0 ? own : own.map((r) => splitAtCrossings(r, others));
    // Each stair span as the line it covers, and the ring split at its ends, so its edges are its own.
    const spans = members.flatMap((s) => (s.stairs ?? []).map((span) => ({ s, line: stairLine(s, span) }))).filter((x) => x.line.length >= 2);
    // Each cliff entrance likewise, and its hollow, split at its ends too.
    const mouths = members
      .flatMap((s) => (s.entrances ?? []).map((span) => {
        const [m0, m1] = entranceMouth(span);
        const [w0, w1] = entranceWalk(span, [m0, m1]);
        return { s, span, line: stairLine(s, span), mouth: stairLine(s, { ring: span.ring, from: m0, to: m1 }), walk: stairLine(s, { ring: span.ring, from: w0, to: w1 }) };
      }))
      .filter((x) => x.line.length >= 2 && x.mouth.length >= 2 && x.walk.length >= 2);
    // A stairway's footprint corners lying on a ring split it too: a crossing there is no proper one.
    const ends = [...[...spans, ...mouths.flatMap((x) => [x, { line: x.mouth }, { line: x.walk }])].flatMap(({ line }) => [line[0], line[line.length - 1]]), ...ways.flat()];
    const rings = ends.length === 0 ? crossed : crossed.map((r) => splitAtPoints(r, ends));
    const depth = Math.max(...members.map((s) => infos.get(s.id)?.chain.length ?? 1));
    // Each member by its outline as drawn (curves flattened, transform applied), so a curved
    // or moved plateau owns its own edges.
    const drawn = members.map((s) => ({ s, contours: [infos.get(s.id)?.outline ?? shapeRing(s, 0)] }));
    const edges = rings.map((r) =>
      r.map((a, i) => {
        const b = r[(i + 1) % r.length];
        const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const owner = members.length === 1 ? members[0] : (ringOwner([a, mid, b], drawn, UNION_SNAP)?.s ?? null);
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        // Outside is on the left of travel: (dy, -dx) in screen space, y down.
        const nx = ((b[1] - a[1]) / len) * PROBE;
        const ny = (-(b[0] - a[0]) / len) * PROBE;
        // The surface just inside less the surface just outside. Where another plateau wins
        // over the band its edge is covered: no drop there, so nothing is drawn or crossed.
        const covered = surfaceHeightAt(infos, mid[0] - nx, mid[1] - ny) !== height;
        const outside = covered ? null : surfaceOwnerAt(infos, mid[0] + nx, mid[1] + ny);
        let drop = covered ? 0 : height - (outside?.height ?? 0);
        // Rising to the ground, or to a plateau the owner is drawn in: a pit's or a dip's rim.
        const up = raisedOf(outside);
        const dug =
          drop < 0 &&
          (!up || (owner ? (infos.get(owner.id)?.chain ?? []) : members.flatMap((m) => infos.get(m.id)?.chain ?? [])).includes(up));
        // A raised plateau has no edge facing up unless it is dug into the higher ground (a dip):
        // against a plateau it merely meets the edge is the other's.
        if (drop < 0 && owner && ownHeight(owner) > 0 && !dug) drop = 0;
        const stairs = drop !== 0 && !!owner && (spans.some((x) => x.s === owner && onLine(mid, x.line)) || ways.some((w) => pointInPoly(mid[0], mid[1], w)));
        const entrance = drop !== 0 && !!owner && !stairs && mouths.some((x) => x.s === owner && onLine(mid, x.line));
        return { owner, edge: owner ? edgeOf(owner) : 'cliff', drop, dug: drop < 0 && dug, ...(stairs && { stairs: true }), ...(entrance && { entrance: true }) } as BandEdge;
      }),
    );
    // An entrance stands where its hollow has a drop under it. With a walled floor just behind the
    // hollow, its edges are crossed freely and hide nothing, as stairs are.
    for (const x of mouths) {
      let at: { ri: number; i: number } | null = null;
      rings.forEach((r, ri) =>
        r.forEach((a, i) => {
          const e = edges[ri][i];
          if (at || !e.entrance || e.owner !== x.s) return;
          const b = r[(i + 1) % r.length];
          if (onLine([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], x.mouth)) at = { ri, i };
        }),
      );
      if (!at) continue;
      const { ri, i } = at as { ri: number; i: number };
      const r = rings[ri];
      const [a, b] = [r[i], r[(i + 1) % r.length]];
      const drop = edges[ri][i].drop;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      // Outside is the left of travel: a plateau's high side is the right, a pit's the left.
      const high: Vec = drop > 0 ? [-(b[1] - a[1]) / len, (b[0] - a[0]) / len] : [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
      const [p, q] = [x.mouth[0], x.mouth[x.mouth.length - 1]];
      const behind = floorBehind((floors ??= walledFloors(layer.children)), [p[0], p[1]], [q[0], q[1]], high);
      if (behind) {
        rings.forEach((rr, rj) =>
          rr.forEach((c, k) => {
            const e = edges[rj][k];
            const d = rr[(k + 1) % rr.length];
            if (!e.entrance || e.owner !== x.s) return;
            const at: Vec = [(c[0] + d[0]) / 2, (c[1] + d[1]) / 2];
            if (onLine(at, x.walk)) e.stairs = true;
            if (onLine(at, x.mouth)) e.hollow = true;
          }),
        );
      }
      entrances.push({ plateau: x.s, span: x.span, line: x.line, mouth: x.mouth, walk: x.walk, edge: [[a[0], a[1]], [b[0], b[1]]], drop, behind });
    }
    bands.push({ height, depth, shapes: members, rings, surface: surfaces.get(height) ?? [], edges });
  }
  bands.sort((a, b) => a.depth - b.depth || a.height - b.height);

  const out: LayerPlateaus = { infos, bands, entrances };
  memo.set(layer.children, out);
  return out;
}

/** True when a point lies on a band (inside its union). */
export function inBand(band: PlateauBand, x: number, y: number): boolean {
  return inRings(x, y, band.rings);
}

// ─── Edges, sight and crossing ─────────────────────────────

/** One run of consecutive band-ring edges with the same owner, kind and drop sign. */
export interface EdgeRun {
  band: PlateauBand;
  ring: number;
  owner: PlateauChild | null;
  edge: EdgeKind;
  /** Largest |drop| along the run, signed by the run's side (all its edges share a sign). */
  drop: number;
  /** Each segment's own drop, in order along `points` (one per segment: points.length - 1 open, points.length closed). */
  drops: number[];
  /** The run's points, in the ring's own (outside-left) order. Closed runs repeat no point. */
  points: Polygon;
  /** The whole ring is this one run. */
  closed: boolean;
  /** The ring's index of the run's first edge: the edges either side of it are the ring's next ones. */
  start: number;
  /** The rim of a pit or a dip (`BandEdge.dug`): it shades its own band. */
  dug: boolean;
}

/**
 * A band's rings cut into runs where the owner, the edge kind or the side of the drop
 * changes. Edges with no drop (flush with the ground outside) are left out.
 */
export function edgeRuns(band: PlateauBand): EdgeRun[] {
  const runs: EdgeRun[] = [];
  band.rings.forEach((ring, ri) => {
    const edges = band.edges[ri];
    const n = ring.length;
    const keyOf = (e: BandEdge) => (e.drop === 0 ? null : `${e.owner?.id}|${e.edge}|${Math.sign(e.drop)}|${e.dug}`);
    const keys = edges.map(keyOf);
    if (keys.every((k) => k !== null && k === keys[0])) {
      const drop = edges.reduce((m, e) => (Math.abs(e.drop) > Math.abs(m) ? e.drop : m), 0);
      runs.push({ band, ring: ri, owner: edges[0].owner, edge: edges[0].edge, drop, drops: edges.map((e) => e.drop), points: ring, closed: true, start: 0, dug: edges[0].dug });
      return;
    }
    // Start where the key changes so no run straddles the seam.
    let start = keys.findIndex((k, i) => k !== keys[(i - 1 + n) % n]);
    if (start < 0) start = 0;
    let cur: { key: string; from: number; drop: number; e: BandEdge } | null = null;
    const flush = (to: number) => {
      if (!cur) return;
      const pts: Polygon = [];
      const drops: number[] = [];
      for (let k = cur.from; k <= to + 1; k++) pts.push(ring[k % n]);
      for (let k = cur.from; k <= to; k++) drops.push(edges[k % n].drop);
      runs.push({ band, ring: ri, owner: cur.e.owner, edge: cur.e.edge, drop: cur.drop, drops, points: pts, closed: false, start: cur.from % n, dug: cur.e.dug });
      cur = null;
    };
    for (let k = start; k < start + n; k++) {
      const i = k % n;
      const key = keys[i];
      if (cur && key !== cur.key) flush(k - 1);
      if (key === null) continue;
      if (!cur) cur = { key, from: k, drop: 0, e: edges[i] };
      if (Math.abs(edges[i].drop) > Math.abs(cur.drop)) cur.drop = edges[i].drop;
    }
    flush(start + n - 1);
  });
  return runs;
}

/**
 * Whether a raised edge hides what is above it from below. The shape's override decides
 * when it has one; otherwise a cliff hides once its drop reaches the map's threshold, and
 * slopes and bare edges never do.
 */
export function edgeHides(
  owner: Pick<PlateauChild, 'sightOverride'> | null,
  edge: EdgeKind,
  drop: number,
  sightDropCells: number = DEFAULT_SIGHT_DROP_CELLS,
): boolean {
  if (owner?.sightOverride === 'hide') return true;
  if (owner?.sightOverride === 'show') return false;
  return edge === 'cliff' && Math.abs(drop) >= Math.max(1, sightDropCells);
}

/** The largest |drop| along the edges a shape owns, for the card's Auto answer. */
export function shapeDrop(layer: Pick<DungeonLayer, 'children'>, plateauId: string): number {
  let most = 0;
  for (const band of layerPlateaus(layer).bands) {
    for (const ring of band.edges) {
      for (const e of ring) if (e.owner?.id === plateauId && Math.abs(e.drop) > Math.abs(most)) most = e.drop;
    }
  }
  return most;
}

/** The crossing kind an edge kind takes when its shape names none. */
export function defaultCrossingId(edge: EdgeKind): string {
  return edge === 'cliff' ? 'climb' : edge === 'slope' ? 'difficult' : 'free';
}

/** A shape's crossing kind id: its own, else its edge kind's default. */
export function crossingIdOf(shape: Pick<PlateauChild, 'crossingId' | 'edge'>): string {
  return shape.crossingId ?? defaultCrossingId(edgeOf(shape));
}

/** The brightness a band's floor is lifted (or, below ground, lowered) by: ±7 % a cell, capped. */
export function tierLift(height: number): number {
  return Math.max(-TIER_CAP, Math.min(TIER_CAP, height * TIER_STEP));
}

// ─── Sight ─────────────────────────────────────────────────

type Vec = [number, number];

/** A raised edge that hides its top from below: blocks only an origin on its `direction` side. */
export interface CliffOccluder {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** The low side, walking (x1, y1) → (x2, y2) in screen space: what `blocksFrom` reads. */
  direction: 'left' | 'right';
}

/**
 * The raised edges of a layer that hide what is above them from below (`edgeHides`), counting
 * cliffs from `minDrop` cells up, as one-way segments blocking from the low side. Sight and
 * light both pass the map's `sightDropCells`, so a lamp below lights the tops an eye sees. A plateau's ring has its low side on the left of
 * travel (outside); a pit's on the right. Where a ring runs along a measured kit's rock line
 * (`DungeonLayer.rockLines`) it blocks on the rock (`alongRock`), each piece as its drawn edge would.
 */
export function cliffOccluders(
  layer: Pick<DungeonLayer, 'children' | 'rockLines'>,
  minDrop: number = DEFAULT_SIGHT_DROP_CELLS,
): CliffOccluder[] {
  if (!hasPlateaus(layer)) return [];
  const out: CliffOccluder[] = [];
  for (const band of layerPlateaus(layer).bands) {
    band.rings.forEach((ring, ri) => {
      const edges = band.edges[ri];
      // A flight of stairs hides nothing: the eye sees up it.
      // A cave mouth hides nothing across its hollow alone, however many cells it frees to walk.
      const hides = edges.map((e) => e.drop !== 0 && !(e.stairs && !e.entrance) && !e.hollow && edgeHides(e.owner, e.edge, e.drop, minDrop));
      if (!hides.some(Boolean)) return;
      const { points, segs } = alongRock(ring, true, layer.rockLines);
      segs.forEach((i, j) => {
        if (!hides[i]) return;
        const a = points[j];
        const b = points[(j + 1) % points.length];
        out.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1], direction: edges[i].drop > 0 ? 'left' : 'right' });
      });
    });
  }
  return out;
}

// ─── The table: where a token stands, and what it crosses ──

// ─── Floor pieces with a height ────────────────────────────

/** What a piece's height reads from a layer: its children. */
export type GroundLayer = Pick<DungeonLayer, 'children'> & {
  /** Patches a document still carries: the server reads a stored map as it was uploaded, before any load turns them into pieces. */
  materials?: readonly Pick<MaterialPatch, 'rings' | 'smooth' | 'height' | 'material' | 'ground'>[];
  /** The layer's floor union: a piece kept to the floors (`keptToFloors`) stands only where the floor is. */
  mergedFloor?: DungeonLayer['mergedFloor'];
};

/** A piece's height, cells: whole or half steps, kept to GROUND_HEIGHT_MIN..GROUND_HEIGHT_MAX. */
export const GROUND_HEIGHT_MIN = -10;
export const GROUND_HEIGHT_MAX = 10;
export const GROUND_HEIGHT_STEP = 0.5;

export function groundHeightOf(height: number | undefined): number {
  if (height === undefined || !Number.isFinite(height)) return 0;
  const clamped = Math.max(GROUND_HEIGHT_MIN, Math.min(GROUND_HEIGHT_MAX, height));
  return Math.round(clamped / GROUND_HEIGHT_STEP) * GROUND_HEIGHT_STEP;
}

const isFloor = (c: AnyChild): c is ShapeChild => c.childType === 'shape' && c.visible !== false;

/** True when any visible piece on the layer has a height: the only case the ground answers anything but 0. */
export function hasGroundHeight(layer: GroundLayer): boolean {
  return layer.children.some((c) => isFloor(c) && groundHeightOf(c.height) !== 0) || (layer.materials ?? []).some((p) => groundHeightOf(p.height) !== 0);
}

/**
 * The heights of every piece covering a point, added up: pieces stack, so ground of height 0
 * on a floor of +1 stands at 1. Each is measured where it is drawn (a piece kept to the
 * floors only where the floor is); 0 where none covers it.
 */
export function groundHeightAt(layer: GroundLayer, x: number, y: number): number {
  if (!hasGroundHeight(layer)) return 0;
  let height = 0;
  const floor = layer.mergedFloor;
  for (const c of layer.children) {
    if (!isFloor(c) || c.contours.length === 0 || groundHeightOf(c.height) === 0) continue;
    if (!inRings(x, y, c.contours.map((_, k) => shapeRing(c, k)))) continue;
    if (c.keptToFloors && floor && floor.length > 0 && !inRings(x, y, floor)) continue;
    height += groundHeightOf(c.height);
  }
  for (const p of layer.materials ?? []) {
    if (groundHeightOf(p.height) !== 0 && patchCovers(p, layer.mergedFloor, x, y)) height += groundHeightOf(p.height);
  }
  return height;
}

/** A piece with a height: how high, and its outline wound with the outside on the left of travel. */
export interface GroundRelief {
  height: number;
  rings: Polygon[];
}

/** Every visible piece on the layer with a height, in their order, as drawn. */
export function groundReliefs(layer: GroundLayer): GroundRelief[] {
  if (!hasGroundHeight(layer)) return [];
  const out: GroundRelief[] = [];
  for (const c of layer.children) {
    const height = isFloor(c) ? groundHeightOf(c.height) : 0;
    if (height === 0 || !isFloor(c)) continue;
    const rings = orient(unionShapes([c]).filter((r) => r.length >= 3));
    if (rings.length > 0) out.push({ height, rings });
  }
  for (const p of layer.materials ?? []) {
    const height = groundHeightOf(p.height);
    if (height === 0) continue;
    const rings = orient(patchOutline(p).filter((r) => r.length >= 3));
    if (rings.length > 0) out.push({ height, rings });
  }
  return out;
}

/** The layer's visible stairways. */
export const stairwaysOf = (children: readonly AnyChild[]): StairwayChild[] =>
  children.filter((c): c is StairwayChild => c.childType === 'stairway' && c.visible !== false);

/** Each visible stairway's footprint (`FlightShape.footprint`), in the order its nodes are drawn. */
export function stairwayFootprints(children: readonly AnyChild[]): Polygon[] {
  const out: Polygon[] = [];
  for (const c of stairwaysOf(children)) {
    const shape = stairwayShape(c);
    if (shape && shape.footprint.length >= 3) out.push(shape.footprint);
  }
  return out;
}

/** The plateau surface under a point plus every floor and patch covering it: stairs left out. */
export function groundAt(layer: GroundLayer, x: number, y: number): number {
  const plateau = hasPlateaus(layer) ? surfaceHeightAt(layerPlateaus(layer).infos, x, y) : 0;
  return plateau + groundHeightAt(layer, x, y);
}

const flightsHere = new WeakMap<readonly unknown[], boolean>();

/** Whether any flight of stairs stands on the layer: a stairway, or a plateau with spans. Kept on its children. */
function hasFlights(children: readonly AnyChild[]): boolean {
  let hit = flightsHere.get(children);
  if (hit === undefined) flightsHere.set(children, (hit = children.some((c) => c.childType === 'stairway' || (c.childType === 'plateau' && (c.stairs?.length ?? 0) > 0))));
  return hit;
}

const flightMemo = new WeakMap<readonly unknown[], { levels: readonly Level[] | undefined; levelId: string | undefined; value: Flight[] }>();

/**
 * Every flight on a layer as it stands, spans and stairways, cached on its children. The levels
 * tell a stairway leading to another level which way it runs; without them it is read as staying
 * on its own level.
 */
export function layerFlights(layer: GroundLayer & { levelId?: string }, levels?: readonly Level[]): Flight[] {
  const hit = flightMemo.get(layer.children);
  if (hit && hit.levels === levels && hit.levelId === layer.levelId) return hit.value;
  const value: Flight[] = [];
  for (const f of stairFlights(layer)) {
    const flight = spanFlight(f, f.span);
    if (flight) value.push(flight);
  }
  const ground = (x: number, y: number) => groundAt(layer, x, y);
  for (const c of stairwaysOf(layer.children)) {
    const flight = stairwayFlight(c, { ground, levels, levelId: layer.levelId });
    if (flight) value.push(flight);
  }
  flightMemo.set(layer.children, { levels, levelId: layer.levelId, value });
  return value;
}

/**
 * How high a point stands: the plateau surface under it plus every floor and patch covering it;
 * inside a flight of stairs, part-way between its ends by how far along it the point is.
 */
export function elevationAt(layer: GroundLayer & { levelId?: string }, x: number, y: number, levels?: readonly Level[]): number {
  if (hasFlights(layer.children)) {
    for (const f of layerFlights(layer, levels)) {
      const h = flightHeightAt(f, x, y);
      if (h !== null) return h;
    }
  }
  return groundAt(layer, x, y);
}

/** The same across a level's layers: the topmost layer that raises or sinks the point decides. */
export function elevationAtLayers(layers: readonly (GroundLayer & { levelId?: string })[], x: number, y: number, levels?: readonly Level[]): number {
  for (let i = layers.length - 1; i >= 0; i--) {
    const h = elevationAt(layers[i], x, y, levels);
    if (h !== 0) return h;
  }
  return 0;
}

/**
 * What the table plays at a raised edge right now: per target (a plateau's id) the crossing
 * kind the DM picked live, and per kind whether it refuses a move. Both
 * fall back to the map's own.
 */
export interface CrossingOverrides {
  edges?: Readonly<Record<string, string>>;
  blocks?: Readonly<Record<string, boolean>>;
}

/** One raised edge a move goes over. */
export interface Crossing {
  position: Vec;
  /** What was crossed: an edge kind. */
  via: 'cliff' | 'slope' | 'none';
  /** The plateau whose crossing rule applies. */
  targetId: string;
  kindId: string;
  /** The kind as the map lists it, or null when the id names none. */
  kind: CrossingKind | null;
  /** The kind refuses a player's move (the live switch if the DM flipped it). */
  blocks: boolean;
  /** Show the chip: always on a cliff; elsewhere only when the kind is not Free. */
  chip: boolean;
  /** The move went from the high side to the low side. */
  down: boolean;
  /** 0..1 along the move. */
  at: number;
  /** Down a flight of stairs: free, whatever the plateau's kind. Absent elsewhere. */
  stairs?: true;
}

export const FREE_CROSSING = 'free';

function segHit(p: Vec, q: Vec, a: Vec, b: Vec): { t: number; u: number } | null {
  const rx = q[0] - p[0];
  const ry = q[1] - p[1];
  const sx = b[0] - a[0];
  const sy = b[1] - a[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((a[0] - p[0]) * sy - (a[1] - p[1]) * sx) / den;
  const u = ((a[0] - p[0]) * ry - (a[1] - p[1]) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, u } : null;
}

/**
 * Every raised edge (cliff, slope or bare) the straight move `from` → `to` crosses on one
 * layer, in order along the move, with the crossing rule that applies there: the edge's
 * plateau's (its own, a live override, or the edge kind's default). Walls are the walls'
 * business and are not listed.
 */
export function crossingsAlong(
  layer: Pick<DungeonLayer, 'children'>,
  from: Vec,
  to: Vec,
  kinds: readonly CrossingKind[],
  overrides: CrossingOverrides = {},
): Crossing[] {
  if (!hasPlateaus(layer) || (from[0] === to[0] && from[1] === to[1])) return [];
  const out: Crossing[] = [];
  for (const band of layerPlateaus(layer).bands) {
    band.rings.forEach((ring, ri) => {
      band.edges[ri].forEach((e, i) => {
        if (e.drop === 0 || !e.owner) return;
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const hit = segHit(from, to, a, b);
        if (!hit) return;
        const position: Vec = [from[0] + (to[0] - from[0]) * hit.t, from[1] + (to[1] - from[1]) * hit.t];
        // Outside is the left of travel along the ring: (dy, -dx). Moving outward on a plateau
        // (or inward into a pit) is going down.
        const outward = (to[0] - from[0]) * (b[1] - a[1]) - (to[1] - from[1]) * (b[0] - a[0]) > 0;
        const down = e.drop > 0 ? outward : !outward;
        const targetId = e.owner.id;
        const via = e.edge as Crossing['via'];
        if (out.some((o) => o.targetId === targetId && Math.abs(o.at - hit.t) < 1e-6)) return;
        // Stairs are always free: no chip, and no live or map kind applies there.
        if (e.stairs) {
          out.push({ position, via, targetId, kindId: FREE_CROSSING, kind: kinds.find((k) => k.id === FREE_CROSSING) ?? null, blocks: false, chip: false, down, at: hit.t, stairs: true });
          return;
        }
        const kindId = overrides.edges?.[targetId] ?? crossingIdOf(e.owner);
        const kind = kinds.find((k) => k.id === kindId) ?? null;
        const blocks = overrides.blocks?.[kindId] ?? kind?.blocks ?? false;
        out.push({ position, via, targetId, kindId, kind, blocks, chip: via === 'cliff' || kindId !== FREE_CROSSING, down, at: hit.t });
      });
    });
  }
  return out.sort((p, q) => p.at - q.at);
}

/** `crossingsAlong` over a level's layers. */
export function crossingsAlongLayers(
  layers: readonly Pick<DungeonLayer, 'children'>[],
  from: Vec,
  to: Vec,
  kinds: readonly CrossingKind[],
  overrides: CrossingOverrides = {},
): Crossing[] {
  return layers.flatMap((l) => crossingsAlong(l, from, to, kinds, overrides)).sort((p, q) => p.at - q.at);
}

/** A raised top that hides from below: its height and its outline (outer rings only). */
export interface HiddenTop {
  height: number;
  rings: Polygon[];
}

/**
 * The plateau tops on a layer that an eye on lower ground cannot see: every band with an
 * edge that falls away from it far enough to hide (`edgeHides`, drop > 0; a pit hides nothing
 * from above). The table's fog keeps these under cover for a seat with no eye up there.
 */
export function hiddenTops(
  layer: Pick<DungeonLayer, 'children'>,
  sightDropCells: number = DEFAULT_SIGHT_DROP_CELLS,
): HiddenTop[] {
  if (!hasPlateaus(layer)) return [];
  const out: HiddenTop[] = [];
  for (const band of layerPlateaus(layer).bands) {
    const hides = band.edges.some((ring) =>
      ring.some((e) => e.drop > 0 && edgeHides(e.owner, e.edge, e.drop, sightDropCells)),
    );
    if (!hides) continue;
    const rings = band.rings.filter((r) => signedArea(r) > 0);
    if (rings.length > 0) out.push({ height: band.height, rings });
  }
  return out;
}
