// A painted cave as real floors. With the Material brush's "Paint a real floor" on, a stroke
// lands as floor shapes rather than a paint-only patch, so the union, walls, rooms, doors,
// light, fog and the table see it like any floor. The floor texture is pinned to the
// material's fill. With Border on the shape carries the material as its edge marker
// (`edgeMaterial`): the cave owns its edge, so its rock (materialRenderer.ts) and its wall
// (`resolveWalls`, kind `cave`) follow its own outline even where it lies inside another
// floor and no union ring runs, except along the stretches that lie in another floor which
// does not hold it whole (`caveSeams`), where the two open to each other; with Border off it
// is a plain floor pinned to no stone.
// A 3.10 patch whose edge was a wall loads as the same floors (`wallPatchesToFloors`); the
// shape and load functions need no Clipper, so they run at load as well as in the tool.

import type { Polygon } from '../types/geometry';
import type { AnyChild, ShapeChild, ThresholdSegment } from './types';
import { DEFAULT_TEXTURE_SCALE } from './types';
import type { Layer } from '../store/types';
import { simplifyPath } from '../geometry/simplify';
import { clipper2Engine } from '../geometry/Clipper2Engine';
import { cutCorners, patchArea } from './materialPatch';
import { floorPieces, isSliverRing } from './floorPieces';
import { nextAuthoredName } from './authoredName';
import { flattenRing } from './bezier';
import { applyShapeTransform } from './plateaus';
import { inRingsEvenOdd } from './pieces';

/** How closely a smoothed ring keeps to the painted one before it is rounded, in cells (the patch's rule). */
const SMOOTH_SIMPLIFY = 0.2;
/** Corner-cutting passes: each rounds every corner further (the patch's rule). */
const SMOOTH_PASSES = 3;
/** The rounded ring thinned again, so a cave ring carries a few hundred points rather than thousands. */
const SMOOTH_THIN = 0.04;

/** What a cave floor is pinned to. */
export interface CaveLook {
  /** The band set the floor's rock is laid with ('GG_Cave_Ink'). */
  material: string;
  /** The material's fill, a pack-scoped floor texture id; undefined when none is known. */
  fill: string | undefined;
  /** Off, the floor is pinned to no stone at all. */
  border: boolean;
  /** The floor's own opacity (the brush's Strength); absent = full. */
  opacity?: number;
  /** The floor's height, cells (the brush's Height); absent = 0. */
  height?: number;
}

/** Douglas-Peucker over a closed ring: its seam point is kept, so the ring stays closed. */
function simplifyRing(ring: Polygon, epsilon: number): Polygon {
  if (ring.length < 4) return ring;
  const open = simplifyPath([...ring, ring[0]].map(([x, y]) => ({ x, y })), epsilon);
  const out = open.slice(0, -1).map((p): [number, number] => [p.x, p.y]);
  return out.length >= 3 ? out : ring;
}

/** How closely smoothing keeps to a stroke of a brush of `radius` cells: a quarter of the radius for a brush under 0.8 cells, so a fine stroke is not crushed. */
export function smoothKeep(radius: number): number {
  return Math.min(SMOOTH_SIMPLIFY, 0.25 * radius);
}

/** A ring smoothed as a patch is (simplified within `keep` cells, corners cut), then thinned again in proportion. Winding is kept. */
export function smoothCaveRing(ring: Polygon, keep = SMOOTH_SIMPLIFY): Polygon {
  let out = simplifyRing(ring, keep);
  if (out.length < 3) return ring;
  for (let k = 0; k < SMOOTH_PASSES; k++) out = cutCorners(out);
  return simplifyRing(out, SMOOTH_THIN * (keep / SMOOTH_SIMPLIFY));
}

/**
 * Rings (outer rings and holes, wound opposite ways, as Clipper and a patch leave them) as
 * floor contours: one entry per outer ring, `[outer, ...holes]`, each ring smoothed first
 * with `smooth`, keeping within `keep` cells of it.
 */
export function caveFloorContours(rings: readonly Polygon[], smooth: boolean, keep?: number): Polygon[][] {
  return floorPieces(smooth ? rings.map((r) => smoothCaveRing(r, keep)) : [...rings]);
}

/** The edge marker a cave floor carries: the material with Border on, none without. */
function edgeOf(look: CaveLook): string | undefined {
  return look.border ? look.material : undefined;
}

/**
 * A floor shape for `contours`, pinned to the look. It pins no stone on the union's ring
 * (`wallTextureSetId: ''`): with Border on its rock and wall follow its own outline instead
 * (`edgeMaterial`, see `caveEdges`), so they are there even inside another floor.
 */
export function caveFloorShape(contours: Polygon[], look: CaveLook, id: string, name: string): ShapeChild {
  const shape: ShapeChild = {
    id,
    name,
    childType: 'shape',
    visible: true,
    shapeType: 'polygon',
    contours,
    textureScale: DEFAULT_TEXTURE_SCALE,
    textureOffsetX: 0,
    textureOffsetY: 0,
    textureFillRotation: 0,
    textureTint: '#ffffff',
    styleOverrides: { wallTextureSetId: '' },
  };
  if (look.fill) shape.textureId = look.fill;
  const edge = edgeOf(look);
  if (edge) shape.edgeMaterial = edge;
  if (look.opacity !== undefined) shape.opacity = look.opacity;
  if (look.height) shape.height = look.height;
  return shape;
}

/** Whether `shape` is a cave floor of `look` (same fill, edge marker, opacity and height), so a stroke merges with it. */
export function hasCaveLook(shape: ShapeChild, look: CaveLook): boolean {
  return (
    shape.textureId === look.fill &&
    shape.edgeMaterial === edgeOf(look) &&
    shape.styleOverrides?.wallTextureSetId === '' &&
    (shape.opacity ?? 1) === (look.opacity ?? 1) &&
    (shape.height || 0) === (look.height || 0)
  );
}

/* ── A cave's own edge ────────────────────────────────────── */

/** A layer's caves of one material and rock width: the outline rings of the union of its marked floors. */
export interface CaveEdge {
  material: string;
  /** How wide its rock is laid, cells: the floors' own pin (`styleOverrides.wallWidth`). Absent = the layer's wall width. */
  width?: number;
  /** Outer rings and holes, as the union leaves them. */
  rings: Polygon[];
}

/** A floor ring's edge this near a cave's outline lies on it. */
const ON_CAVE_EDGE = 0.02;
/** The id stem of the thin cut a cave's edge makes in the room faces. */
const CAVE_CUT_ID = 'cave-edge';

/** A shape's rings as its floor is drawn: flattened, with its transform baked in. */
export function drawnShapeRings(shape: ShapeChild): Polygon[] {
  return shape.contours.map((r, i) => {
    const flat = flattenRing(r, shape.tangents?.[i]);
    return shape.transform ? applyShapeTransform(flat, shape.transform) : flat;
  });
}

/** A floor's own wall width (`styleOverrides.wallWidth`), cells; undefined while it follows its layer. */
export function wallWidthPin(shape: Pick<ShapeChild, 'styleOverrides'>): number | undefined {
  const pin = shape.styleOverrides?.wallWidth;
  return typeof pin === 'number' ? pin : undefined;
}

const edgeMemo = new Map<string, { children: unknown; out: CaveEdge[] }>();

/**
 * The caves on a layer whose rock and wall follow their own outline: per material and
 * rock width, the union of the visible floors marked with it (`edgeMaterial`). A lone
 * floor's rings are taken as they are; several are unioned (Clipper; without it they stay
 * side by side). Memoised on the layer's children.
 */
export function caveEdges(layer: { id: string; children: readonly AnyChild[] }): CaveEdge[] {
  const hit = edgeMemo.get(layer.id);
  if (hit && hit.children === layer.children) return hit.out;
  const groups = new Map<string, { material: string; width: number | undefined; shapes: ShapeChild[] }>();
  for (const c of layer.children) {
    if (c.childType !== 'shape' || c.visible === false) continue;
    const shape = c as ShapeChild;
    // A ground piece's rock rim is paint: no wall runs along it and no room is cut by it.
    if (!shape.edgeMaterial || shape.ground) continue;
    const width = wallWidthPin(shape);
    const key = `${shape.edgeMaterial}@${width ?? ''}`;
    const group = groups.get(key);
    if (group) group.shapes.push(shape);
    else groups.set(key, { material: shape.edgeMaterial, width, shapes: [shape] });
  }
  const out: CaveEdge[] = [];
  for (const { material, width, shapes } of groups.values()) {
    // Each floor's region is normalised (its holes cut, wound the one way) before the union:
    // a floor wound the other way round from its neighbour cancelled it where they overlapped
    // under the non-zero rule, leaving rock rings and stems through the middle of the cave.
    // A sliver ring the brush left (a speck of a hole) lays no rock and stands as no wall.
    const rings = (
      shapes.length === 1
        ? drawnShapeRings(shapes[0]).filter((r) => r.length >= 3)
        : clipper2Engine.union(
            shapes.flatMap((s) => {
              const [outer, ...holes] = drawnShapeRings(s);
              return !outer ? [] : clipper2Engine.difference([outer], holes);
            }),
            [],
          )
    ).filter((r) => !isSliverRing(r));
    if (rings.length > 0) out.push(width === undefined ? { material, rings } : { material, width, rings });
  }
  edgeMemo.set(layer.id, { children: layer.children, out });
  return out;
}

/**
 * The id of a cave's wall: `cave:{material}:{ring}`, rebuilt on every resolve. Caves that
 * pin a rock width are a group of their own, so theirs reads `cave:{material}@{width}:{ring}`.
 */
export function caveWallId(cave: Pick<CaveEdge, 'material' | 'width'>, ring: number): string {
  return `cave:${cave.material}${cave.width === undefined ? '' : `@${cave.width}`}:${ring}`;
}

function nearSegment([px, py]: [number, number], [ax, ay]: [number, number], [bx, by]: [number, number]): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/** Whether `p` lies on any cave's outline (within a hair), so a floor ring's edge there is the cave's wall already. */
export function onCaveEdge(p: [number, number], edges: readonly CaveEdge[]): boolean {
  for (const { rings } of edges) {
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        if (nearSegment(p, ring[i], ring[(i + 1) % ring.length]) < ON_CAVE_EDGE) return true;
      }
    }
  }
  return false;
}

/* ── Openings in a cave's rock ────────────────────────────── */

/**
 * How far a cave's rock reaches from its edge, cells. An erase this near the edge is on the
 * rock, and an edge this near an opening region is open.
 */
export const CAVE_ROCK_REACH = 0.6;
/** Paint closes an opening this much past the rock's reach, so no edge of the paint is left on the rim of what remains. */
const CLOSE_MARGIN = 0.05;
/** Opening regions smaller than this, in square cells, are gone. */
const MIN_OPENING = 0.02;

/**
 * Whether the cave ring edge `a` → `b` is open: its midpoint lies in one of the layer's
 * opening regions (`DungeonLayer.caveOpenings`: the erase strokes that crossed the rock),
 * or within the rock's reach of one. An open edge carries no rock and is no wall, so the
 * cave is open to the ground outside there.
 */
export function caveEdgeOpen(a: [number, number], b: [number, number], openings: readonly Polygon[] | undefined): boolean {
  if (!openings || openings.length === 0) return false;
  const m: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let inside = false;
  for (const ring of openings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      if (nearSegment(m, ring[j], ring[i]) < CAVE_ROCK_REACH) return true;
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > m[1] !== yj > m[1] && m[0] < ((xj - xi) * (m[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** A cave ring's seams: per edge (from vertex `e` to `e + 1`), the parameter spans of it that lie in another floor. */
export type RingSeams = [number, number][][];

interface SeamData {
  children: unknown;
  out: (RingSeams[] | null)[];
  /** Per cave, the region its seam bridges are read against: its rings, and any sliver pockets at its seams wound like them. */
  bridged: Polygon[][];
  /** Per cave, the sliver pockets at its seams, wound positively. */
  pockets: Polygon[][];
}

const seamMemo = new Map<string, SeamData>();

/**
 * Where each cave of `caveEdges(layer)` meets another floor: per cave (index-aligned with
 * `caveEdges`), per ring, per edge, the stretches of the edge that lie inside or on the edge of
 * another visible walled floor of the layer, one not of the cave's own kit and width. A floor
 * that holds a ring wholly is no seam for it: a cave inside a room keeps its whole edge. A sliver
 * pocket left between the ring and such a floor (`isSliverRing`, as the merged floor drops it) is
 * seam too, so its edge stands as no stub of wall. Along a seam the cave has no rock and no wall.
 * Null for a cave with no seam. Boxes are compared first, so a cave with no floor near it costs no
 * Clipper call. Memoised on the layer's children.
 */
export function caveSeams(layer: { id: string; children: readonly AnyChild[] }): (RingSeams[] | null)[] {
  return seamData(layer).out;
}

function seamData(layer: { id: string; children: readonly AnyChild[] }): SeamData {
  const hit = seamMemo.get(layer.id);
  if (hit && hit.children === layer.children) return hit;
  const caves = caveEdges(layer);
  const floors = caves.length === 0 ? [] : layer.children.filter((c): c is ShapeChild => c.childType === 'shape' && c.visible !== false && !(c as ShapeChild).ground);
  const bridged: Polygon[][] = [];
  const cavePocketList: Polygon[][] = [];
  const out = caves.map((cave, c): RingSeams[] | null => {
    bridged[c] = cave.rings;
    cavePocketList[c] = [];
    const others = floors
      .filter((s) => s.edgeMaterial !== cave.material || wallWidthPin(s) !== cave.width)
      .map(floorOutline)
      .filter((f): f is FloorOutline => f !== null);
    if (others.length === 0) return null;
    let any = false;
    const seams = cave.rings.map((ring): RingSeams => {
      const box = boxOf([ring]);
      const near = others.filter((f) => boxesMeet(f.box, box));
      if (near.length === 0) return ring.map(() => []);
      const spansIn = (regions: readonly SeamRegion[]): RingSeams => ring.map((a, e) => seamSpans(a, ring[(e + 1) % ring.length], regions));
      let regions = near.map(floorRegion);
      let spans = spansIn(regions);
      // A floor holding the whole ring is no seam: the ring keeps its edge. Only a ring lying
      // wholly in those floors can be held by one, so the others are measured no further.
      if (spans.every((s) => s.length === 1 && s[0][0] <= 1e-9 && s[0][1] >= 1 - 1e-9)) {
        regions = regions.filter((region) => patchArea(clipper2Engine.difference([ring], region.rings)) >= 1e-6);
        if (regions.length === 0) return ring.map(() => []);
        spans = spansIn(regions);
      }
      if (!spans.some((s) => s.length > 0)) return spans;
      any = true;
      // The sliver pockets between this ring and those floors are seam as well. A pocket lies
      // between two stretches of seam, so a ring with one stretch has none.
      if (seamRuns(spans) < 2) return spans;
      const pockets = sliverPockets(ring, regions.flatMap((g) => g.rings));
      if (pockets.length === 0) return spans;
      spans = spansIn([...regions, ...pockets.map((p) => seamRegion([p]))]);
      const sign = Math.sign(signedArea(cave.rings.reduce((m, r) => (Math.abs(signedArea(r)) > Math.abs(signedArea(m)) ? r : m))));
      bridged[c] = [...bridged[c], ...pockets.map((p) => (Math.sign(signedArea(p)) === sign ? p : [...p].reverse()))];
      cavePocketList[c].push(...pockets);
      return spans;
    });
    return any ? seams : null;
  });
  const data = { children: layer.children, out, bridged, pockets: cavePocketList };
  seamMemo.set(layer.id, data);
  return data;
}

/** A walled floor's own outline as drawn, and its box. */
interface FloorOutline {
  shape: ShapeChild;
  rings: Polygon[];
  box: [number, number, number, number];
}

const outlineMemo = new WeakMap<ShapeChild, FloorOutline | null>();

/** `shape`'s outline (`drawnShapeRings`) and box, or null with no ring. Kept per floor: a drag moves one floor, not its neighbours. */
function floorOutline(shape: ShapeChild): FloorOutline | null {
  if (outlineMemo.has(shape)) return outlineMemo.get(shape)!;
  const rings = drawnShapeRings(shape).filter((r) => r.length >= 3);
  const out = rings.length === 0 ? null : { shape, rings, box: boxOf(rings) };
  outlineMemo.set(shape, out);
  return out;
}

/** A region a seam is read against (`seamSpans`): its rings, read even-odd, and their box. */
interface SeamRegion {
  rings: Polygon[];
  box: [number, number, number, number];
}

const seamRegion = (rings: Polygon[]): SeamRegion => ({ rings, box: boxOf(rings) });

const regionMemo = new WeakMap<FloorOutline, SeamRegion>();

/** A floor's region, wound positively, its own holes cut (with Clipper only where it has any). Kept per floor. */
function floorRegion(f: FloorOutline): SeamRegion {
  let hit = regionMemo.get(f);
  if (!hit) {
    const [outer, ...holes] = f.rings;
    hit = seamRegion(holes.length > 0 ? clipper2Engine.difference([outer], holes) : [signedArea(outer) >= 0 ? outer : [...outer].reverse()]);
    regionMemo.set(f, hit);
  }
  return hit;
}

/** How many separate stretches of seam a ring has, round its seam too. */
function seamRuns(spans: RingSeams): number {
  const n = spans.length;
  const last = spans[n - 1];
  let prevEndsAtOne = !!last?.length && last[last.length - 1][1] >= 1 - 1e-9;
  let runs = 0;
  for (let e = 0; e < n; e++) {
    for (const [t0, t1] of spans[e]) {
      if (!(t0 <= 1e-9 && prevEndsAtOne)) runs++;
      prevEndsAtOne = t1 >= 1 - 1e-9;
    }
    if (spans[e].length === 0) prevEndsAtOne = false;
  }
  return runs;
}

const pocketOwnerMemo = new WeakMap<readonly AnyChild[], Map<string, Polygon[]>>();

/**
 * The sliver pockets at the layer's cave seams (`caveSeams`), by the id of the cave floor that
 * paints each: the one of its cave's floors whose own outline runs along most of the pocket's
 * edge. Painted as that floor, they close the junction with no chip of ground showing. Empty
 * with none. Memoised on the layer's children.
 */
export function cavePockets(layer: { id: string; children: readonly AnyChild[] }): Map<string, Polygon[]> {
  const hit = pocketOwnerMemo.get(layer.children);
  if (hit) return hit;
  const out = new Map<string, Polygon[]>();
  const { pockets } = seamData(layer);
  caveEdges(layer).forEach((cave, c) => {
    if (!pockets[c]?.length) return;
    const own = layer.children.filter(
      (s): s is ShapeChild => s.childType === 'shape' && s.visible !== false && !s.ground && s.edgeMaterial === cave.material && wallWidthPin(s) === cave.width,
    );
    for (const pocket of pockets[c]) {
      let best: { id: string; on: number } | null = null;
      for (const s of own) {
        const rings = drawnShapeRings(s);
        const on = pocket.filter((p) => rings.some((r) => nearRing(p[0], p[1], r, ON_CAVE_EDGE))).length;
        if (on > 0 && (!best || on >= best.on)) best = { id: s.id, on };
      }
      if (best) out.set(best.id, [...(out.get(best.id) ?? []), pocket]);
    }
  });
  pocketOwnerMemo.set(layer.children, out);
  return out;
}

/**
 * The sliver pockets left between `ring` and the floor regions `inside` (positively wound, as
 * Clipper hands them back): each hole of their union that is a sliver (`isSliverRing`), the
 * union's merged floor drops it too. Wound positively, as the regions are.
 */
function sliverPockets(ring: Polygon, inside: Polygon[]): Polygon[] {
  const own = signedArea(ring) >= 0 ? ring : [...ring].reverse();
  const merged = clipper2Engine.union([own, ...inside], []);
  return merged.filter((h) => signedArea(h) < 0 && isSliverRing(h)).map((h) => [...h].reverse());
}

/**
 * The stretches of edge `a` → `b` in the floor regions `regions` (each a floor's rings, read
 * even-odd), as parameter intervals: the edge cut where it crosses their own outlines, so each
 * stretch ends exactly on one, and a piece kept where its middle lies in a region or within
 * FLOOR_OPEN_REACH of its edge, so an edge lying along another floor's edge counts too. Only
 * regions whose box comes near the edge are read. Pieces that run on into each other are one
 * stretch. No Clipper call.
 */
function seamSpans(a: [number, number], b: [number, number], regions: readonly SeamRegion[]): [number, number][] {
  const r = FLOOR_OPEN_REACH;
  const [x0, x1] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]];
  const [y0, y1] = a[1] < b[1] ? [a[1], b[1]] : [b[1], a[1]];
  const near: SeamRegion[] = [];
  for (const g of regions) if (g.box[0] <= x1 + r && g.box[2] >= x0 - r && g.box[1] <= y1 + r && g.box[3] >= y0 - r) near.push(g);
  if (near.length === 0) return [];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const cuts = [0, 1];
  for (const g of near) {
    for (const ring of g.rings) {
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i];
        const q = ring[(i + 1) % ring.length];
        if ((p[0] < x0 && q[0] < x0) || (p[0] > x1 && q[0] > x1) || (p[1] < y0 && q[1] < y0) || (p[1] > y1 && q[1] > y1)) continue;
        const ex = q[0] - p[0];
        const ey = q[1] - p[1];
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / den;
        const u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / den;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
      }
    }
  }
  cuts.sort((m, n) => m - n);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [t0, t1] = [cuts[i], cuts[i + 1]];
    if (t1 - t0 < 1e-9) continue;
    const t = (t0 + t1) / 2;
    const mx = a[0] + dx * t;
    const my = a[1] + dy * t;
    if (!near.some((g) => inRingsEvenOdd(mx, my, g.rings) || g.rings.some((ring) => nearRing(mx, my, ring, r)))) continue;
    const last = out[out.length - 1];
    if (last && t0 - last[1] < 1e-9) last[1] = t1;
    else out.push([t0, t1]);
  }
  return out;
}

/** Whether (x, y) lies within `reach` of an edge of the closed ring `ring`. Plain numbers in, so it stays cheap whatever calls it. */
function nearRing(x: number, y: number, ring: readonly (readonly [number, number])[], reach: number): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const ax = ring[i][0];
    const ay = ring[i][1];
    const bx = ring[(i + 1) % n][0];
    const by = ring[(i + 1) % n][1];
    if ((x < ax - reach && x < bx - reach) || (x > ax + reach && x > bx + reach) || (y < ay - reach && y < by - reach) || (y > ay + reach && y > by + reach)) continue;
    const ex = bx - ax;
    const ey = by - ay;
    const len2 = ex * ex + ey * ey;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / len2)) : 0;
    const qx = ax + ex * t - x;
    const qy = ay + ey * t - y;
    if (qx * qx + qy * qy <= reach * reach) return true;
  }
  return false;
}

function boxOf(rings: readonly Polygon[]): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings) {
    for (const [x, y] of r) {
      if (x < b[0]) b[0] = x;
      if (y < b[1]) b[1] = y;
      if (x > b[2]) b[2] = x;
      if (y > b[3]) b[3] = y;
    }
  }
  return b;
}

/** Whether two boxes meet, a seam's reach apart counting. */
const boxesMeet = (a: [number, number, number, number], b: [number, number, number, number]): boolean =>
  a[0] <= b[2] + FLOOR_OPEN_REACH && a[2] >= b[0] - FLOOR_OPEN_REACH && a[1] <= b[3] + FLOOR_OPEN_REACH && a[3] >= b[1] - FLOOR_OPEN_REACH;

/**
 * A cave's seams (`caveSeams`) as gaps in its rock, in the shape a door's gap takes and no
 * longer than `OPEN_GAP` each, as `caveOpeningGaps` hands them: its rock stops at each.
 */
export function caveSeamGaps(cave: CaveEdge, seams: readonly RingSeams[] | null): { wallId: string; position: [number, number]; width: number; mouth: true }[] {
  if (!seams) return [];
  const gaps: { wallId: string; position: [number, number]; width: number; mouth: true }[] = [];
  cave.rings.forEach((ring, r) => {
    ring.forEach((a, e) => {
      const b = ring[(e + 1) % ring.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (const [t0, t1] of seams[r]?.[e] ?? []) {
        const n = Math.max(1, Math.ceil(((t1 - t0) * len) / OPEN_GAP));
        for (let k = 0; k < n; k++) {
          const t = t0 + ((t1 - t0) * (k + 0.5)) / n;
          gaps.push({ wallId: caveWallId(cave, r), position: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], width: ((t1 - t0) * len) / n, mouth: true });
        }
      }
    });
  });
  return gaps;
}

/**
 * The stretches of a cave ring that stand as wall: the ring closed (its first point
 * repeated) while no edge of it is open, else one open line per run of edges between
 * openings. None for a ring open all round. With `seams` (the ring's, from `caveSeams`) the
 * stretches of its edges on another floor are open too, cut at their ends.
 */
export function caveWallRuns(ring: Polygon, openings: readonly Polygon[] | undefined, seams?: RingSeams): Polygon[] {
  const n = ring.length;
  const open = ring.map((a, i) => caveEdgeOpen(a, ring[(i + 1) % n], openings));
  if (seams?.some((s) => s.length > 0)) return seamedWallRuns(ring, open, seams);
  if (!open.includes(true)) return [[...ring, ring[0]]];
  const runs: Polygon[] = [];
  // Read from just past an opening, so no run is split across the ring's seam.
  const start = open.indexOf(true) + 1;
  let run: Polygon | null = null;
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    if (open[i]) {
      if (run) runs.push(run);
      run = null;
      continue;
    }
    run ??= [ring[i]];
    run.push(ring[(i + 1) % n]);
  }
  if (run) runs.push(run);
  return runs;
}

/** `caveWallRuns` with seams: each edge stands where it is neither open nor on a seam, cut exactly at a seam's ends. */
function seamedWallRuns(ring: Polygon, open: boolean[], seams: RingSeams): Polygon[] {
  const n = ring.length;
  const at = (i: number, t: number): [number, number] => {
    const [a, b] = [ring[i], ring[(i + 1) % n]];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  // The standing pieces of every edge, in ring order.
  const pieces: { i: number; t0: number; t1: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (open[i]) continue;
    let from = 0;
    for (const [s0, s1] of seams[i] ?? []) {
      if (s0 - from > 1e-9) pieces.push({ i, t0: from, t1: s0 });
      from = Math.max(from, s1);
    }
    if (1 - from > 1e-9) pieces.push({ i, t0: from, t1: 1 });
  }
  const m = pieces.length;
  const follows = (p: { i: number; t1: number }, q: { i: number; t0: number }): boolean => p.t1 >= 1 - 1e-9 && q.t0 <= 1e-9 && q.i === (p.i + 1) % n;
  // Read from a piece that starts a run, so no run is split across the ring's seam.
  const start = pieces.findIndex((q, k) => !follows(pieces[(k - 1 + m) % m], q));
  if (start < 0) return m === 0 ? [] : [[...ring, ring[0]]];
  const runs: Polygon[] = [];
  let run: Polygon | null = null;
  for (let k = 0; k < m; k++) {
    const q = pieces[(start + k) % m];
    if (!run || !follows(pieces[(start + k - 1 + m) % m], q)) {
      if (run) runs.push(run);
      run = [at(q.i, q.t0)];
    }
    run.push(at(q.i, q.t1));
  }
  if (run) runs.push(run);
  return runs;
}

/** An open edge is handed to the rock's walk in gaps no longer than this, so a long edge's gap reaches no rock but its own. */
const OPEN_GAP = 0.5;

/**
 * A cave's open edges as gaps in its rock, in the shape a door's gap takes (a point on the
 * edge and the width it clears): the band walk stops its rock at them and closes each run on
 * its own tip, as it does either side of a door.
 */
export function caveOpeningGaps(cave: CaveEdge, openings: readonly Polygon[] | undefined): { wallId: string; position: [number, number]; width: number; mouth: true }[] {
  if (!openings || openings.length === 0) return [];
  const gaps: { wallId: string; position: [number, number]; width: number; mouth: true }[] = [];
  cave.rings.forEach((ring, r) => {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      if (!caveEdgeOpen(a, b, openings)) return;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.max(1, Math.ceil(len / OPEN_GAP));
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        gaps.push({ wallId: caveWallId(cave, r), position: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], width: len / n, mouth: true });
      }
    });
  });
  return gaps;
}

/** A floor ring's edge this near an opening region is open there, cells. */
const FLOOR_OPEN_REACH = 0.05;

const openReachMemo = new WeakMap<readonly Polygon[], { rings: Polygon[]; box: [number, number, number, number] }>();

/** The opening regions grown by `FLOOR_OPEN_REACH`, and their bounds. Memoised on the regions. */
function openReach(openings: readonly Polygon[]): { rings: Polygon[]; box: [number, number, number, number] } {
  let hit = openReachMemo.get(openings);
  if (hit) return hit;
  const rings = clipper2Engine.inflate([...openings], FLOOR_OPEN_REACH);
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings) {
    for (const [x, y] of ring) {
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    }
  }
  hit = { rings, box };
  openReachMemo.set(openings, hit);
  return hit;
}

/**
 * The stretches of the floor ring edge `a` → `b` that lie inside one of the layer's opening
 * regions, or within `FLOOR_OPEN_REACH` of one, as parameter intervals along it. Along them a
 * cave-edged room has no rock and no wall. Empty with no openings.
 */
export function floorEdgeOpenSpans(a: [number, number], b: [number, number], openings: readonly Polygon[] | undefined): [number, number][] {
  if (!openings || openings.length === 0) return [];
  const { rings, box } = openReach(openings);
  if (Math.max(a[0], b[0]) < box[0] || Math.min(a[0], b[0]) > box[2] || Math.max(a[1], b[1]) < box[1] || Math.min(a[1], b[1]) > box[3]) return [];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  // Cut the edge where it crosses any ring, then keep the pieces whose middle is inside (even-odd).
  const cuts = [0, 1];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      const ex = q[0] - p[0];
      const ey = q[1] - p[1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / den;
      const u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / den;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
    }
  }
  cuts.sort((m, n) => m - n);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [t0, t1] = [cuts[i], cuts[i + 1]];
    if (t1 - t0 < 1e-9) continue;
    const mx = a[0] + dx * ((t0 + t1) / 2);
    const my = a[1] + dy * ((t0 + t1) / 2);
    let inside = false;
    for (const ring of rings) {
      for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) {
        const [xk, yk] = ring[k];
        const [xj, yj] = ring[j];
        if (yk > my !== yj > my && mx < ((xj - xk) * (my - yk)) / (yj - yk) + xk) inside = !inside;
      }
    }
    if (!inside) continue;
    const last = out[out.length - 1];
    if (last && t0 - last[1] < 1e-9) last[1] = t1;
    else out.push([t0, t1]);
  }
  return out;
}

/**
 * A floor ring's open stretches (`floorEdgeOpenSpans`) as gaps in its rock, in the shape a
 * door's gap takes and no longer than `OPEN_GAP` each, as `caveOpeningGaps` hands them.
 */
export function ringOpeningGaps(
  ring: Polygon,
  r: number,
  openings: readonly Polygon[] | undefined,
): { wallId: string; position: [number, number]; width: number; ring: number; mouth: true }[] {
  if (!openings || openings.length === 0) return [];
  const gaps: { wallId: string; position: [number, number]; width: number; ring: number; mouth: true }[] = [];
  ring.forEach((a, e) => {
    const b = ring[(e + 1) % ring.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (const [t0, t1] of floorEdgeOpenSpans(a, b, openings)) {
      const n = Math.max(1, Math.ceil(((t1 - t0) * len) / OPEN_GAP));
      for (let k = 0; k < n; k++) {
        const t = t0 + ((t1 - t0) * (k + 0.5)) / n;
        gaps.push({ wallId: `floor:${r}:${e}`, position: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], width: ((t1 - t0) * len) / n, ring: r, mouth: true });
      }
    }
  });
  return gaps;
}

/**
 * Each mouth erased into a layer's floor rings and painted caves, as the straight line across it
 * from where its rock stops on one side to where it starts again on the other: the open edges of
 * a ring (`floorEdgeOpenSpans`, or a painted cave's open edges) run together, their first and last
 * point. Where the Door tool hangs a door across a mouth. And where a cave crosses into another
 * floor (`caveSeams`), the line across that opening: each stretch of the other floor's outline
 * that lies in the cave, where its wall is cut. None with neither.
 */
export function mouthBridges(layer: { id: string; children: readonly AnyChild[]; mergedFloor?: Polygon[] | null; caveOpenings?: Polygon[] }): [[number, number], [number, number]][] {
  const openings = layer.caveOpenings;
  const seamed = seamBridges(layer);
  if (!openings || openings.length === 0) return seamed;
  const out: [[number, number], [number, number]][] = [...seamed];
  for (const ring of layer.mergedFloor ?? []) bridgeRuns(ring, (a, b) => floorEdgeOpenSpans(a, b, openings), out);
  for (const cave of caveEdges(layer)) for (const ring of cave.rings) bridgeRuns(ring, (a, b) => (caveEdgeOpen(a, b, openings) ? [[0, 1]] : []), out);
  return out;
}

/** Seam bridges, each with the cave it opens. */
interface SeamBridges {
  lines: [[number, number], [number, number]][];
  caves: CaveEdge[];
}

const seamBridgeMemo = new WeakMap<readonly AnyChild[], SeamBridges>();
const exactBridgeMemo = new WeakMap<readonly AnyChild[], SeamBridges>();

/** `mouthBridges` at a cave's seams: the stretches of each other walled floor's outline lying in a cave it crosses. Memoised on the layer's children. */
function seamBridges(layer: { id: string; children: readonly AnyChild[] }): [[number, number], [number, number]][] {
  let hit = seamBridgeMemo.get(layer.children);
  // The bridges the Door tool hangs doors across reach FLOOR_OPEN_REACH past each wall end.
  if (!hit) seamBridgeMemo.set(layer.children, (hit = bridgesAcross(layer, (region) => (a, b) => floorEdgeOpenSpans(a, b, region))));
  return hit.lines;
}

/** The seam bridges ending exactly where the walls either side end: cut at the cave's own outline. Memoised on the layer's children; no Clipper call. */
function exactSeamBridges(layer: { id: string; children: readonly AnyChild[] }): SeamBridges {
  let hit = exactBridgeMemo.get(layer.children);
  if (!hit) {
    exactBridgeMemo.set(
      layer.children,
      (hit = bridgesAcross(layer, (region) => {
        const regions = [seamRegion(region)];
        return (a, b) => seamSpans(a, b, regions);
      })),
    );
  }
  return hit;
}

/** Every seam bridge on the layer, as `spansIn` (given the cave's region) reads each other floor's edges. */
function bridgesAcross(
  layer: { id: string; children: readonly AnyChild[] },
  spansIn: (region: Polygon[]) => (a: [number, number], b: [number, number]) => [number, number][],
): SeamBridges {
  const out: [[number, number], [number, number]][] = [];
  const caves: CaveEdge[] = [];
  const { out: seams, bridged } = seamData(layer);
  caveEdges(layer).forEach((cave, c) => {
    if (!seams[c]) return;
    // Read against the cave and the sliver pockets at its seams: one bridge across a ragged end.
    const spans = spansIn(bridged[c]);
    const box = boxOf(cave.rings);
    for (const s of layer.children) {
      if (s.childType !== 'shape' || s.visible === false || s.ground || (s.edgeMaterial === cave.material && wallWidthPin(s) === cave.width)) continue;
      const f = floorOutline(s);
      if (!f || !boxesMeet(f.box, box)) continue;
      for (const ring of f.rings) bridgeRuns(ring, spans, out);
    }
    while (caves.length < out.length) caves.push(cave);
  });
  return { lines: out, caves };
}

/** A pointer this near the line across a mouth is over it, cells: where the Door tool hangs a door across it. */
export const MOUTH_REACH = 0.75;

/**
 * The seam bridge (`mouthBridges` at a cave's seams) nearest `p` within MOUTH_REACH of it, from
 * one wall end exactly to the other, and the cave it opens; null where there is none.
 */
export function seamBridgeAt(
  layer: { id: string; children: readonly AnyChild[] },
  p: [number, number],
): { line: [[number, number], [number, number]]; cave: CaveEdge } | null {
  const { lines, caves } = exactSeamBridges(layer);
  let best: { line: [[number, number], [number, number]]; cave: CaveEdge; d: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const [[ax, ay], [bx, by]] = lines[i];
    const [ex, ey] = [bx - ax, by - ay];
    const len2 = ex * ex + ey * ey;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * ex + (p[1] - ay) * ey) / len2)) : 0;
    const d = Math.hypot(ax + ex * t - p[0], ay + ey * t - p[1]);
    if (d <= MOUTH_REACH && (!best || d < best.d)) best = { line: lines[i], cave: caves[i], d };
  }
  return best && { line: best.line, cave: best.cave };
}

/** The open stretches of `ring` (`spans` per edge), run together, as lines from each run's first point to its last, onto `out`. */
function bridgeRuns(ring: Polygon, spans: (a: [number, number], b: [number, number]) => [number, number][], out: [[number, number], [number, number]][]): void {
  const n = ring.length;
  // Every open stretch, in ring order: [edge, t0, t1].
  const open: [number, number, number][] = [];
  for (let e = 0; e < n; e++) for (const [t0, t1] of spans(ring[e], ring[(e + 1) % n])) open.push([e, t0, t1]);
  if (open.length === 0 || open.length === n * 1 && open.every(([, t0, t1]) => t0 < 1e-9 && t1 > 1 - 1e-9)) return;
  // An open stretch reaches FLOOR_OPEN_REACH past the erased region: one ending that near a
  // corner of the ring ends on the corner, where the rock stops.
  const at = ([e, t]: [number, number]): [number, number] => {
    const [a, b] = [ring[e], ring[(e + 1) % n]];
    const p: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    for (const q of [a, b]) if (Math.hypot(p[0] - q[0], p[1] - q[1]) <= FLOOR_OPEN_REACH + 1e-6) return [q[0], q[1]];
    return p;
  };
  // Join stretches that run on into each other, round the ring's seam too.
  const runs: { from: [number, number]; to: [number, number] }[] = [];
  for (const [e, t0, t1] of open) {
    const last = runs[runs.length - 1];
    if (last && t0 < 1e-9 && last.to[1] > 1 - 1e-9 && last.to[0] === (e - 1 + n) % n) last.to = [e, t1];
    else runs.push({ from: [e, t0], to: [e, t1] });
  }
  if (runs.length > 1) {
    const first = runs[0];
    const last = runs[runs.length - 1];
    if (first.from[1] < 1e-9 && first.from[0] === 0 && last.to[0] === n - 1 && last.to[1] > 1 - 1e-9) {
      first.from = last.from;
      runs.pop();
    }
  }
  for (const r of runs) out.push([at(r.from), at(r.to)]);
}

/** Signed area of a ring, by the shoelace sum. */
function signedArea(ring: Polygon): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    a += ring[i][0] * ring[j][1] - ring[j][0] * ring[i][1];
  }
  return a / 2;
}

/**
 * `rings` (outer rings and their holes, as Clipper hands them back) with every hole filled:
 * the outer rings alone, wound the way the largest is.
 */
function holesFilled(rings: Polygon[]): Polygon[] {
  if (rings.length < 2) return rings;
  const areas = rings.map(signedArea);
  const largest = areas.reduce((best, a) => (Math.abs(a) > Math.abs(best) ? a : best), 0);
  return clipper2Engine.union(
    rings.filter((_, i) => Math.sign(areas[i]) === Math.sign(largest)),
    [],
  );
}

/**
 * The layer's opening regions once an erase stroke over `area` has crossed a cave's rock, or
 * null when the stroke opens nothing: it lies wholly inside the cave (a hole, rocked round
 * as ever) or nowhere near one. A stroke that only brushes the rock from outside, cutting no
 * floor, counts: the rock rides outside the floor's edge. `rooms` are the regions of the
 * layer's cave-edged rooms (the editor knows which those are): a stroke opens one when it
 * cuts its floor and reaches outside it, with no reach beyond the floor. Outside means past
 * the cave's or room's outer edge: a stroke over a hole erased in it before runs over its own
 * cut, and is still a hole.
 */
export function openCaveAt(
  layer: { id: string; children: readonly AnyChild[]; caveOpenings?: Polygon[] },
  area: Polygon[],
  rooms: Polygon[] = [],
): Polygon[] | null {
  if (area.length === 0) return null;
  const caves = holesFilled(caveEdges(layer).flatMap((c) => c.rings));
  rooms = holesFilled(rooms);
  const crossesCave =
    caves.length > 0 &&
    patchArea(clipper2Engine.difference(area, caves)) >= 1e-6 &&
    patchArea(clipper2Engine.intersection(clipper2Engine.inflate(area, CAVE_ROCK_REACH), caves)) >= 1e-6;
  const crossesRoom =
    rooms.length > 0 &&
    patchArea(clipper2Engine.difference(area, rooms)) >= 1e-6 &&
    patchArea(clipper2Engine.intersection(area, rooms)) >= 1e-6;
  if (!crossesCave && !crossesRoom) return null;
  return clipper2Engine.union([...(layer.caveOpenings ?? []), ...area], []);
}

/** Whether a stroke over `area` is on a cave: on its floor, or within its rock's reach of it. */
export function strokeOnCave(layer: { id: string; children: readonly AnyChild[] }, area: Polygon[]): boolean {
  const caves = caveEdges(layer).flatMap((c) => c.rings);
  if (caves.length === 0 || area.length === 0) return false;
  return patchArea(clipper2Engine.intersection(clipper2Engine.inflate(area, CAVE_ROCK_REACH), caves)) >= 1e-6;
}

/**
 * The opening regions left once cave floor is painted over `area`: the paint, and the rock's
 * reach round it, come out of them, so rock returns wherever the outline now runs through
 * painted ground; regions painted away whole go. `openings` itself when the paint touches none.
 */
export function closeCaveOpenings(openings: Polygon[] | undefined, area: Polygon[]): Polygon[] | undefined {
  if (!openings || openings.length === 0 || area.length === 0) return openings;
  const painted = clipper2Engine.inflate(area, CAVE_ROCK_REACH + CLOSE_MARGIN);
  if (patchArea(clipper2Engine.intersection(openings, painted)) < 1e-6) return openings;
  const left = clipper2Engine.difference(openings, painted);
  return patchArea(left) < MIN_OPENING ? undefined : left;
}

/**
 * The opening regions still within the rock's reach of an edge of `edges` (the rings of the
 * layer's painted caves and cave-edged rooms); the rest go. `openings` itself when all stay.
 */
export function openingsNear(openings: Polygon[] | undefined, edges: Polygon[]): Polygon[] | undefined {
  if (!openings || openings.length === 0) return openings;
  const pieces = floorPieces(openings);
  const kept = pieces.filter((piece) => {
    if (edges.length === 0) return false;
    const reach = clipper2Engine.inflate(piece, CAVE_ROCK_REACH);
    // An edge runs through the reach: it holds some of the floor and leaves some out.
    return patchArea(clipper2Engine.intersection(reach, edges)) >= 1e-6 && patchArea(clipper2Engine.difference(reach, edges)) >= 1e-6;
  });
  if (kept.length === pieces.length) return openings;
  return kept.length > 0 ? kept.flat() : undefined;
}

/** Each cave ring as a thin cutter (a threshold's width), so the room faces split along a cave's edge. */
export function caveCutters(layer: { id: string; children: readonly AnyChild[] }): ThresholdSegment[] {
  return caveEdges(layer).flatMap((cave) =>
    cave.rings.map((ring, i) => ({ id: `${CAVE_CUT_ID}:${caveWallId(cave, i)}`, points: [...ring, ring[0]] })),
  );
}

/** Floors for a whole patch's rings, named on from `children` (`Cave N`). */
export function caveFloors(
  rings: readonly Polygon[],
  smooth: boolean,
  look: CaveLook,
  children: readonly Pick<AnyChild, 'name'>[],
  newId: () => string,
): ShapeChild[] {
  const named: Pick<AnyChild, 'name'>[] = [...children];
  return caveFloorContours(rings, smooth).map((contours) => {
    const shape = caveFloorShape(contours, look, newId(), nextAuthoredName(named, 'Cave'));
    named.push(shape);
    return shape;
  });
}

interface LoadedPatch {
  id: string;
  material: string;
  rings: Polygon[];
  smooth: boolean;
  border: boolean;
  wall?: boolean;
}

/**
 * A 3.10 map's patches whose edge was a wall, as the floors the brush now paints: each such
 * patch becomes floor shapes (appended to its layer's children) and is dropped; every other
 * patch stays. `fillOf` names a material's fill from the pack catalog; a patch whose fill it
 * cannot name yet is left as it is, so a map opened before the packs land converts once they
 * do (the caller runs this again then). Hands back `layers` itself when nothing changed.
 */
export function wallPatchesToFloors<L extends Layer>(
  layers: L[],
  fillOf: (material: string) => string | undefined,
  newId: () => string = () => crypto.randomUUID(),
): L[] {
  let changed = false;
  const out = layers.map((layer) => {
    if (layer.type !== 'dungeon') return layer;
    const patches = (layer.materials ?? []) as LoadedPatch[];
    // A cave painted before the marker pinned the band on the union ring instead: the same
    // floor, moved onto the marker so it keeps its rock on top of another floor too.
    const bandPin = (c: AnyChild): string | null => {
      if (c.childType !== 'shape' || c.edgeMaterial) return null;
      const pin = c.styleOverrides?.wallTextureSetId;
      return typeof pin === 'string' && pin !== '' && !!c.textureId && fillOf(pin) === c.textureId ? pin : null;
    };
    if (!patches.some((p) => p.wall === true && fillOf(p.material)) && !layer.children.some((c) => bandPin(c) !== null)) return layer;
    changed = true;
    const children: AnyChild[] = layer.children.map((c): AnyChild => {
      const pin = bandPin(c);
      if (pin === null || c.childType !== 'shape') return c;
      return { ...c, edgeMaterial: pin, styleOverrides: { ...c.styleOverrides, wallTextureSetId: '' } };
    });
    const kept: LoadedPatch[] = [];
    for (const p of patches) {
      const fill = p.wall === true ? fillOf(p.material) : undefined;
      if (!fill) {
        kept.push(p);
        continue;
      }
      children.push(...caveFloors(p.rings, p.smooth, { material: p.material, fill, border: p.border }, children, newId));
    }
    return { ...layer, children, materials: kept.length > 0 ? kept : undefined } as L;
  });
  return changed ? out : layers;
}
