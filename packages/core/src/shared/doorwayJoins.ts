// Doorway joins: a door on its own piece closes the passage it stands across.
//
// A free-standing door hangs on a short drawn wall of its own (`isOwnPiece`), cut back to the
// faces of the rock either side, so its two ends stop short of the walls they meet. Drawn, that
// is right; as blocking lines it leaves a slit at each end that a token, an eye or a light goes
// through. So each end of the piece joins the wall it meets within a cell, along the piece's
// line, and the stretch between is the doorway's too. Read from the map each time: nothing is
// stored, so every saved map is joined as it is.
//
// Pure: takes a layer and the wall segments already built for it.

import type { DungeonLayer } from '../store/types';
import type { DoorChild, WallSegment } from './types';
import { isOwnPiece } from './doorwaySeal';

type Pt = [number, number];

/** How far past an end of a door's piece a wall may lie and still be joined to it, cells. */
export const JOIN_REACH = 1;
/** A wall closer to parallel with the piece than this (sine) is never joined. */
const PARALLEL = 0.02;
/** A wall nearer an end than this already meets it. */
const TOUCH = 1e-6;

/** One door on its own piece and, for each end of the piece, the stretch to the wall it joins. */
export interface DoorwayJoin {
  door: DoorChild;
  piece: WallSegment;
  /** By the piece's `points[0]` and `points[1]`: `[end, hit]`, or null where no wall is in reach. */
  ends: [[Pt, Pt] | null, [Pt, Pt] | null];
}

/**
 * The joins of every door on `layer` that stands on its own piece, shown or not: from each end
 * of the piece outward along it, the nearest crossing of one of `wallSegments` (not the piece
 * itself, not nearly parallel) within JOIN_REACH. A layer with no door on its own piece returns
 * at once, testing no segment.
 */
export function doorwayJoins(
  layer: DungeonLayer,
  wallSegments: readonly { points: Pt[]; sourceId: string }[],
): DoorwayJoin[] {
  const own: { door: DoorChild; piece: WallSegment }[] = [];
  for (const c of layer.children ?? []) {
    if (c.childType !== 'door' || !(c as DoorChild).wallId) continue;
    const piece = isOwnPiece(layer, c.id);
    if (piece) own.push({ door: c as DoorChild, piece });
  }
  if (own.length === 0) return [];

  const out: DoorwayJoin[] = [];
  for (const { door, piece } of own) {
    const ends = pieceJoins(piece.points[0] as Pt, piece.points[1] as Pt, wallSegments, [piece.id, door.id]);
    if (ends) out.push({ door, piece, ends });
  }
  return out;
}

/**
 * The joins of a piece from `a` to `b`, by `doorwayJoins`'s rule, whether or not it is on a layer
 * yet (the Door tool's preview of one it would place). Segments named in `skip` are passed over.
 * Null for a piece of no length.
 */
export function pieceJoins(
  a: Pt,
  b: Pt,
  wallSegments: readonly { points: Pt[]; sourceId: string }[],
  skip: readonly string[],
): DoorwayJoin['ends'] | null {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len === 0) return null;
  const dir: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  return [reach(a, [-dir[0], -dir[1]], wallSegments, skip), reach(b, dir, wallSegments, skip)];
}

/** A line crossing a piece's line this near an end, either side of it, touches that end, cells. */
const TOUCHING = 1e-3;

/**
 * Where each end of a piece from `a` to `b` meets a blocking line: a line that touches the end
 * (within TOUCHING either side of it, along the piece) or the nearest one within JOIN_REACH beyond
 * it, as `pieceJoins` reaches it. By `a` and `b`: the point on the line, or null where none is met.
 * Unlike `pieceJoins`, an end already on a wall meets it. Null for a piece of no length.
 */
export function pieceMeets(
  a: Pt,
  b: Pt,
  wallSegments: readonly { points: Pt[]; sourceId: string }[],
  skip: readonly string[],
): [Pt | null, Pt | null] | null {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len === 0) return null;
  const dir: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const meet = (end: Pt, d: Pt): Pt | null => {
    const t = nearest(end, d, wallSegments, skip, -TOUCHING);
    return t === null ? null : [end[0] + d[0] * t, end[1] + d[1] * t];
  };
  return [meet(a, [-dir[0], -dir[1]]), meet(b, dir)];
}

/**
 * The stretch from `end` along unit `dir` to the nearest segment it crosses within JOIN_REACH, or
 * null. Segments named by `skip` (the piece's own) are passed over.
 */
function reach(
  end: Pt,
  dir: Pt,
  segments: readonly { points: Pt[]; sourceId: string }[],
  skip: readonly string[],
): [Pt, Pt] | null {
  const t = nearest(end, dir, segments, skip, TOUCH);
  return t === null ? null : [end, [end[0] + dir[0] * t, end[1] + dir[1] * t]];
}

/**
 * How far from `end` along unit `dir` the nearest crossing of `segments` lies, past `from` and
 * within JOIN_REACH, or null. Segments named by `skip` are passed over.
 */
function nearest(
  end: Pt,
  dir: Pt,
  segments: readonly { points: Pt[]; sourceId: string }[],
  skip: readonly string[],
  from: number,
): number | null {
  // The box the stretch lies in: a run wholly to one side of it is not crossed.
  const back = Math.min(from, 0);
  const sx = end[0] + dir[0] * back;
  const sy = end[1] + dir[1] * back;
  const fx = end[0] + dir[0] * JOIN_REACH;
  const fy = end[1] + dir[1] * JOIN_REACH;
  const [minX, maxX] = sx < fx ? [sx, fx] : [fx, sx];
  const [minY, maxY] = sy < fy ? [sy, fy] : [fy, sy];
  let best = Infinity;
  for (const seg of segments) {
    if (seg.sourceId === skip[0] || seg.sourceId === skip[1]) continue;
    const pts = seg.points;
    for (let i = 0; i + 1 < pts.length; i++) {
      const p = pts[i];
      const q = pts[i + 1];
      if ((p[0] < minX && q[0] < minX) || (p[0] > maxX && q[0] > maxX)) continue;
      if ((p[1] < minY && q[1] < minY) || (p[1] > maxY && q[1] > maxY)) continue;
      const rx = q[0] - p[0];
      const ry = q[1] - p[1];
      const denom = dir[0] * ry - dir[1] * rx;
      // Sine under PARALLEL (or a run of no length): squared, so no root is taken.
      if (denom * denom <= PARALLEL * PARALLEL * (rx * rx + ry * ry)) continue;
      const qx = p[0] - end[0];
      const qy = p[1] - end[1];
      const t = (qx * ry - qy * rx) / denom;
      const s = (qx * dir[1] - qy * dir[0]) / denom;
      if (s < 0 || s > 1 || t <= from || t > JOIN_REACH) continue;
      if (t < best) best = t;
    }
  }
  return best === Infinity ? null : best;
}
