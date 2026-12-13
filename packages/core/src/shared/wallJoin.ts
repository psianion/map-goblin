// Joining drawn walls end to end: the Wall tool's auto-join and Select's Merge. Pure, so
// what joins, how the points run and where the hand edits land are unit-tested here; the
// command in store/commands.ts only applies the answer.

import type { DungeonStyle } from '../store/types';
import type { WallDirection, WallEdits, WallSegment } from './types';
import { standaloneWallLook } from './wallLook';
import { projectPointOntoLineSegment } from './wallSnap';

type Pt = [number, number];

/** Two endpoints closer than this are the same point (the endpoint snap lands exactly on one). */
export const JOIN_TOLERANCE = 1e-3;

const same = (a: Pt, b: Pt): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= JOIN_TOLERANCE;

function isLoop(points: readonly Pt[]): boolean {
  return points.length >= 4 && same(points[0], points[points.length - 1]);
}

function length(points: readonly Pt[]): number {
  let n = 0;
  for (let i = 1; i < points.length; i++) n += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return n;
}

const flip = (d: WallDirection): WallDirection => (d === 'left' ? 'right' : d === 'right' ? 'left' : d);

/** How `b` meets `a`: which end of each touches, or null when no endpoint is shared. */
export function sharedEnd(a: readonly Pt[], b: readonly Pt[]): { aEnd: 'start' | 'end'; bEnd: 'start' | 'end' } | null {
  if (a.length < 2 || b.length < 2 || isLoop(a) || isLoop(b)) return null;
  const ends = [
    ['end', 'start'],
    ['end', 'end'],
    ['start', 'end'],
    ['start', 'start'],
  ] as const;
  for (const [aEnd, bEnd] of ends) {
    const p = aEnd === 'start' ? a[0] : a[a.length - 1];
    const q = bEnd === 'start' ? b[0] : b[b.length - 1];
    if (same(p, q)) return { aEnd, bEnd };
  }
  return null;
}

interface Joined {
  points: Pt[];
  /** Whether `b` runs backwards in the joined line. */
  bReversed: boolean;
  /** Where each wall's stretch starts along the joined line, and how long it is. */
  a: { from: number; len: number };
  b: { from: number; len: number };
  total: number;
}

/**
 * `a` and `b` as one line, keeping `a`'s direction. Where both ends of `a` meet `b`'s, the
 * line closes into a loop whose last point is exactly its first. Null when they share no end.
 */
export function joinPoints(a: readonly Pt[], b: readonly Pt[]): Joined | null {
  const end = sharedEnd(a, b);
  if (!end) return null;
  const aLen = length(a);
  const bLen = length(b);
  // a then b: a's end meets b. b then a: a's start meets b.
  const aFirst = end.aEnd === 'end';
  const bReversed = aFirst ? end.bEnd === 'end' : end.bEnd === 'start';
  const bPts = bReversed ? [...b].reverse() : [...b];
  const points: Pt[] = (aFirst ? [...a, ...bPts.slice(1)] : [...bPts, ...a.slice(1)]).map(([x, y]) => [x, y]);
  if (points.length >= 4 && same(points[0], points[points.length - 1])) points[points.length - 1] = [points[0][0], points[0][1]];
  return {
    points,
    bReversed,
    a: { from: aFirst ? 0 : bLen, len: aLen },
    b: { from: aFirst ? aLen : 0, len: bLen },
    total: aLen + bLen,
  };
}

/** A wall's hand edits moved onto its stretch of the joined line (`t` is along the whole spine). */
function remapEdits(edits: WallEdits, span: { from: number; len: number }, total: number, reversed: boolean): WallEdits {
  const t = (v: number) => (total > 0 ? (span.from + (reversed ? 1 - v : v) * span.len) / total : v);
  return {
    nodeEdits: edits.nodeEdits?.map((e) => ({ ...e, t: t(e.t) })),
    spanEdits: edits.spanEdits?.map((e) => ({ ...e, t: t(e.t) })),
    nodeInserts: edits.nodeInserts?.map((e) => ({ ...e, t: t(e.t) })),
  };
}

const joinLists = <T>(x: T[] | undefined, y: T[] | undefined): T[] | undefined => (x || y ? [...(x ?? []), ...(y ?? [])] : undefined);

/** Why `a` and `b` cannot be one wall, said for the status line; null when they can. */
export function joinRefusal(a: WallSegment, b: WallSegment, style: DungeonStyle): string | null {
  if (a.id === b.id) return 'the same wall';
  if (a.locked || b.locked) return 'one is locked';
  const end = sharedEnd(a.points, b.points);
  if (!end) return 'not touching at an end';
  if (a.wallType !== b.wallType) return 'different types';
  const lookA = standaloneWallLook(a, style);
  const lookB = standaloneWallLook(b, style);
  if (lookA.setId !== lookB.setId) return 'different sets';
  if (Math.abs(lookA.width - lookB.width) > 1e-9) return 'different widths';
  const bReversed = end.aEnd === 'end' ? end.bEnd === 'end' : end.bEnd === 'start';
  if ((bReversed ? flip(b.direction) : b.direction) !== a.direction) return 'facing different ways';
  return null;
}

/**
 * `b` joined into `a` as one wall: `a`'s id and fields, the joined points, both walls' hand
 * edits on their own stretch. Null when they cannot join (see `joinRefusal`).
 */
export function mergeWalls(a: WallSegment, b: WallSegment, style: DungeonStyle): WallSegment | null {
  if (joinRefusal(a, b, style)) return null;
  const j = joinPoints(a.points, b.points);
  if (!j) return null;
  const ea = remapEdits(a, j.a, j.total, false);
  const eb = remapEdits(b, j.b, j.total, j.bReversed);
  const merged: WallSegment = { ...structuredClone(a), points: j.points };
  const nodeEdits = joinLists(ea.nodeEdits, eb.nodeEdits);
  const spanEdits = joinLists(ea.spanEdits, eb.spanEdits);
  const nodeInserts = joinLists(ea.nodeInserts, eb.nodeInserts);
  if (nodeEdits) merged.nodeEdits = nodeEdits;
  if (spanEdits) merged.spanEdits = spanEdits;
  if (nodeInserts) merged.nodeInserts = nodeInserts;
  return merged;
}

/**
 * A drawn wall run the other way: its points reversed, so a faced set's decorated side (on the
 * right of the way it was drawn) moves to the other side. Its one-way side and its hand edits
 * turn with it. What the wall card's Flip faces writes, as one change.
 */
export function flipWall(wall: WallSegment): Pick<WallSegment, 'points' | 'direction'> & WallEdits {
  const edits = remapEdits(wall, { from: 0, len: 1 }, 1, true);
  const out: Pick<WallSegment, 'points' | 'direction'> & WallEdits = {
    points: [...wall.points].reverse().map(([x, y]): Pt => [x, y]),
    direction: flip(wall.direction),
  };
  if (edits.nodeEdits) out.nodeEdits = edits.nodeEdits;
  if (edits.spanEdits) out.spanEdits = edits.spanEdits;
  if (edits.nodeInserts) out.nodeInserts = edits.nodeInserts;
  return out;
}

/**
 * What auto-join does with a wall about to be drawn: the walls on the layer whose free end
 * it starts or finishes on, of the same set, type and width, joined into the first of them.
 * Null when it touches none, and the new wall is drawn on its own.
 */
export function autoJoin(
  drawn: WallSegment,
  walls: readonly WallSegment[],
  style: DungeonStyle,
): { merged: WallSegment; removed: string[] } | null {
  const touching = (end: Pt) =>
    walls.find((w) => w.visible !== false && !isLoop(w.points) && (same(w.points[0], end) || same(w.points[w.points.length - 1], end)) && !joinRefusal(w, drawn, style));
  const atStart = touching(drawn.points[0]);
  const atEnd = touching(drawn.points[drawn.points.length - 1]);
  const host = atStart ?? atEnd;
  if (!host) return null;
  let merged = mergeWalls(host, drawn, style);
  if (!merged) return null;
  const removed: string[] = [];
  // Drawn from one end of a wall to its other end, the joined line has closed into a loop
  // already; between two walls, the second joins too.
  const other = atStart && atEnd && atEnd.id !== atStart.id ? atEnd : null;
  const both = other ? mergeWalls(merged, other, style) : null;
  if (both && other) {
    merged = both;
    removed.push(other.id);
  }
  return { merged, removed };
}

/** Where along `points` (arc length) the point nearest `p` lies, the stretch it is on and how far along that. */
function arcNearest(points: readonly Pt[], p: Pt): { s: number; k: number; u: number; len: number; d: number } {
  let best = { s: 0, k: -1, u: 0, len: 0, d: Infinity };
  let acc = 0;
  for (let k = 0; k < points.length - 1; k++) {
    const proj = projectPointOntoLineSegment(p, points[k], points[k + 1]);
    const len = Math.hypot(points[k + 1][0] - points[k][0], points[k + 1][1] - points[k][1]);
    if (proj.distance < best.d) best = { s: acc + proj.t * len, k, u: proj.t * len, len, d: proj.distance };
    acc += len;
  }
  return best;
}

/**
 * The hand edits of a wall `total` long that sit on its stretch `from`..`from + len` (`on`, by
 * arc length), moved onto that stretch alone: the reverse of `remapEdits`.
 */
function cutEdits(edits: WallEdits, on: (s: number) => boolean, from: number, len: number, total: number): WallEdits {
  const t = (v: number) => (len > 0 ? (v * total - from) / len : 0);
  const part = <E extends { t: number }>(list: E[] | undefined): E[] | undefined => list?.filter((e) => on(e.t * total)).map((e) => ({ ...e, t: t(e.t) }));
  return { nodeEdits: part(edits.nodeEdits), spanEdits: part(edits.spanEdits), nodeInserts: part(edits.nodeInserts) };
}

/**
 * Drawn wall `wall` cut in two at `at`, a point on its line: the part from its start to the cut
 * keeps the wall's id, the part from the cut to its end is `newId`, and both keep every field of
 * the wall. A point within `JOIN_TOLERANCE` of a corner cuts at that corner, adding no point.
 * Hand edits go to the part they sit on, moved onto it as `remapEdits` moves them onto a joined
 * line, and each door in `doors` hung on the wall goes to the part it stands on (`toB`). Null
 * where a cut does nothing: at either end, or on a loop.
 */
export function cutWall(wall: WallSegment, at: Pt, newId: string, doors: readonly { id: string; position: Pt }[] = []): { a: WallSegment; b: WallSegment; toB: string[] } | null {
  const pts = wall.points;
  if (pts.length < 2 || isLoop(pts)) return null;
  const near = arcNearest(pts, at);
  if (near.k < 0) return null;
  const total = length(pts);
  const k = near.k;
  // On a corner: split there. Anywhere else on stretch k: a new point there.
  const corner = near.u <= JOIN_TOLERANCE ? k : near.len - near.u <= JOIN_TOLERANCE ? k + 1 : -1;
  const s = corner >= 0 ? length(pts.slice(0, corner + 1)) : near.s;
  if (s <= JOIN_TOLERANCE || s >= total - JOIN_TOLERANCE) return null;
  const q: Pt = [pts[k][0] + ((pts[k + 1][0] - pts[k][0]) * near.u) / (near.len || 1), pts[k][1] + ((pts[k + 1][1] - pts[k][1]) * near.u) / (near.len || 1)];
  const copy = (list: readonly Pt[]): Pt[] => list.map(([x, y]): Pt => [x, y]);
  const aPts = corner >= 0 ? copy(pts.slice(0, corner + 1)) : [...copy(pts.slice(0, k + 1)), q];
  const bPts = corner >= 0 ? copy(pts.slice(corner)) : [[q[0], q[1]] as Pt, ...copy(pts.slice(k + 1))];
  const part = (id: string, points: Pt[], edits: WallEdits): WallSegment => {
    const out: WallSegment = { ...structuredClone(wall), id, points };
    delete out.nodeEdits;
    delete out.spanEdits;
    delete out.nodeInserts;
    if (edits.nodeEdits?.length) out.nodeEdits = edits.nodeEdits;
    if (edits.spanEdits?.length) out.spanEdits = edits.spanEdits;
    if (edits.nodeInserts?.length) out.nodeInserts = edits.nodeInserts;
    return out;
  };
  // An edit exactly on the cut stays with the first part.
  return {
    a: part(wall.id, aPts, cutEdits(wall, (v) => v <= s + 1e-9, 0, s, total)),
    b: part(newId, bPts, cutEdits(wall, (v) => v > s + 1e-9, s, total - s, total)),
    toB: doors.filter((d) => arcNearest(pts, d.position).s > s).map((d) => d.id),
  };
}

/**
 * Where a drawn wall's end dragged to `p` (its line's first or last corner, in node mode) snaps
 * so it joins another wall: the nearest free end of another drawn wall within `reach`, else the
 * nearest point on another drawn wall's line or a floor ring's outline within it. Null out of
 * reach. `wallId` is the wall being dragged; hidden walls are passed over.
 */
export function joinSnap(p: Pt, wallId: string, walls: readonly WallSegment[], rings: readonly (readonly Pt[])[], reach: number): Pt | null {
  const others = walls.filter((w) => w.id !== wallId && w.visible !== false && w.points.length >= 2);
  let end: Pt | null = null;
  let best = reach;
  for (const w of others) {
    if (isLoop(w.points)) continue;
    for (const q of [w.points[0], w.points[w.points.length - 1]]) {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d <= best) {
        best = d;
        end = [q[0], q[1]];
      }
    }
  }
  if (end) return end;
  let on: Pt | null = null;
  best = reach;
  const lines = [...others.map((w) => w.points), ...rings.filter((r) => r.length >= 3).map((r) => [...r, r[0]])];
  for (const line of lines) {
    for (let k = 0; k < line.length - 1; k++) {
      const proj = projectPointOntoLineSegment(p, line[k], line[k + 1]);
      if (proj.distance <= best) {
        best = proj.distance;
        on = proj.closest;
      }
    }
  }
  return on;
}
