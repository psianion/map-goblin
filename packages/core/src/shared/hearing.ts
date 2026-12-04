// How a placed sound is heard (table sound plan 2.3). Pure: walls and doors in, gains out.
// Map units are cells. A sound that is not heard through walls travels the open path from
// its cell, round corners and through open doors; one that is fades with straight distance
// and is muffled when a wall or a closed door stands in the direct line.

import { buildOcclusionSegments, type OcclusionSegment } from './occlusion';
import type { DoorChild, WallSegment } from './types';

/** How much quieter a through-walls sound is behind a wall. */
export const MUFFLED_GAIN = 0.6;

const DIAGONAL = Math.SQRT2;

/** The segments that stop sound: walls and closed doors. Open doors, archways and windows let it by. */
export function soundSegments(walls: WallSegment[], doors: DoorChild[]): OcclusionSegment[] {
  return buildOcclusionSegments(walls, doors).filter((s) => s.blocksSound);
}

/** Path length from a sound to each cell around it, in cells. */
export interface ReachField {
  /** The cell of the field's first column and row. */
  x0: number;
  y0: number;
  size: number;
  /** Row-major; Infinity where the sound does not reach. */
  dist: Float64Array;
}

export interface HeardSound {
  x: number;
  y: number;
  /** Absent = the first level. */
  levelId?: string;
  /** 0..1 */
  volume: number;
  /** Cells. */
  range: number;
  throughWalls: boolean;
}

export interface Listener {
  x: number;
  y: number;
  /** Absent = the first level; compared with the sound's as given. */
  levelId?: string;
}

/** The path length to the cell holding (x, y), or Infinity outside the field. */
export function pathAt(field: ReachField, x: number, y: number): number {
  const cx = Math.floor(x) - field.x0;
  const cy = Math.floor(y) - field.y0;
  if (cx < 0 || cy < 0 || cx >= field.size || cy >= field.size) return Infinity;
  return field.dist[cy * field.size + cx];
}

/**
 * Flood over cells from the source, 8 neighbours, a straight step 1 and a diagonal √2. A
 * step is closed when the line between the two cell centres crosses a segment; a diagonal
 * also needs both of its straight steps open. Cut at `range`.
 */
export function reach(
  source: { x: number; y: number },
  range: number,
  segments: readonly OcclusionSegment[],
): ReachField {
  const r = Math.ceil(range);
  const size = 2 * r + 1;
  const x0 = Math.floor(source.x) - r;
  const y0 = Math.floor(source.y) - r;
  const dist = new Float64Array(size * size).fill(Infinity);
  const lines = linesNear(segments, x0, y0, x0 + size, y0 + size);
  const near = linesByCell(lines, x0, y0, size);

  // A step between two neighbouring cell centres lies inside those two cells' squares, so only
  // the lines that touch either square can cross it.
  const open = (ax: number, ay: number, bx: number, by: number): boolean => {
    const px = x0 + ax + 0.5;
    const py = y0 + ay + 0.5;
    const qx = x0 + bx + 0.5;
    const qy = y0 + by + 0.5;
    return !crossesSome(lines, near[ay * size + ax], px, py, qx, qy) && !crossesSome(lines, near[by * size + bx], px, py, qx, qy);
  };

  const heap = new MinHeap();
  const start = r * size + r;
  dist[start] = 0;
  heap.push(0, start);
  while (heap.size > 0) {
    const d = heap.topKey();
    const at = heap.pop();
    if (d > dist[at]) continue;
    const cx = at % size;
    const cy = (at - cx) / size;
    const east = cx + 1 < size && open(cx, cy, cx + 1, cy);
    const west = cx > 0 && open(cx, cy, cx - 1, cy);
    const south = cy + 1 < size && open(cx, cy, cx, cy + 1);
    const north = cy > 0 && open(cx, cy, cx, cy - 1);
    const step = (nx: number, ny: number, w: number) => {
      const nd = d + w;
      if (nd > range) return;
      const n = ny * size + nx;
      if (nd < dist[n]) {
        dist[n] = nd;
        heap.push(nd, n);
      }
    };
    if (east) step(cx + 1, cy, 1);
    if (west) step(cx - 1, cy, 1);
    if (south) step(cx, cy + 1, 1);
    if (north) step(cx, cy - 1, 1);
    if (east && south && open(cx, cy, cx + 1, cy + 1)) step(cx + 1, cy + 1, DIAGONAL);
    if (east && north && open(cx, cy, cx + 1, cy - 1)) step(cx + 1, cy - 1, DIAGONAL);
    if (west && south && open(cx, cy, cx - 1, cy + 1)) step(cx - 1, cy + 1, DIAGONAL);
    if (west && north && open(cx, cy, cx - 1, cy - 1)) step(cx - 1, cy - 1, DIAGONAL);
  }
  return { x0, y0, size, dist };
}

/**
 * What one listener hears of one sound. Through walls off: a straight fade from the sound's
 * volume to silence at its range, along the open path (`field` from `reach`). Through walls
 * on: the fade uses straight distance, and a wall or closed door in the direct line muffles
 * it and makes it `MUFFLED_GAIN` as loud. Another level hears nothing.
 */
export function heard(
  sound: HeardSound,
  listener: Listener,
  field: ReachField | null,
  segments: readonly OcclusionSegment[],
): { gain: number; muffled: boolean } {
  const silent = { gain: 0, muffled: false };
  if ((sound.levelId ?? null) !== (listener.levelId ?? null)) return silent;
  if (!sound.throughWalls) {
    const d = field ? pathAt(field, listener.x, listener.y) : Infinity;
    return d < sound.range ? { gain: sound.volume * (1 - d / sound.range), muffled: false } : silent;
  }
  const d = Math.hypot(listener.x - sound.x, listener.y - sound.y);
  if (d >= sound.range) return silent;
  const gain = sound.volume * (1 - d / sound.range);
  const lines = linesNear(
    segments,
    Math.min(sound.x, listener.x),
    Math.min(sound.y, listener.y),
    Math.max(sound.x, listener.x),
    Math.max(sound.y, listener.y),
  );
  return crossesAny(lines, sound.x, sound.y, listener.x, listener.y)
    ? { gain: gain * MUFFLED_GAIN, muffled: true }
    : { gain, muffled: false };
}

/** Every run of every segment whose box touches the given box, flat as ax, ay, bx, by. */
function linesNear(
  segments: readonly OcclusionSegment[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): Float64Array {
  const out: number[] = [];
  for (const s of segments) {
    for (let i = 1; i < s.points.length; i++) {
      const [ax, ay] = s.points[i - 1];
      const [bx, by] = s.points[i];
      if (Math.max(ax, bx) < minX || Math.min(ax, bx) > maxX) continue;
      if (Math.max(ay, by) < minY || Math.min(ay, by) > maxY) continue;
      out.push(ax, ay, bx, by);
    }
  }
  return Float64Array.from(out);
}

/** Whether the segment p→q properly crosses the line that starts at `lines[i]`. */
function crosses(lines: Float64Array, i: number, px: number, py: number, qx: number, qy: number): boolean {
  const ax = lines[i];
  const ay = lines[i + 1];
  const bx = lines[i + 2];
  const by = lines[i + 3];
  const d1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const d2 = (bx - ax) * (qy - ay) - (by - ay) * (qx - ax);
  if ((d1 > 0 && d2 > 0) || (d1 < 0 && d2 < 0) || d1 === d2) return false;
  const d3 = (qx - px) * (ay - py) - (qy - py) * (ax - px);
  const d4 = (qx - px) * (by - py) - (qy - py) * (bx - px);
  return !((d3 > 0 && d4 > 0) || (d3 < 0 && d4 < 0));
}

/** Whether the segment p→q properly crosses any of the lines. */
function crossesAny(lines: Float64Array, px: number, py: number, qx: number, qy: number): boolean {
  for (let i = 0; i < lines.length; i += 4) if (crosses(lines, i, px, py, qx, qy)) return true;
  return false;
}

/** Whether the segment p→q properly crosses any of the lines at the given offsets. */
function crossesSome(lines: Float64Array, at: readonly number[] | undefined, px: number, py: number, qx: number, qy: number): boolean {
  if (!at) return false;
  for (const i of at) if (crosses(lines, i, px, py, qx, qy)) return true;
  return false;
}

/**
 * For each cell of a `size`-square field at (x0, y0), the offsets in `lines` of the lines whose
 * box touches that cell's square, edges included: a wall on a cell border is listed on both sides.
 */
function linesByCell(lines: Float64Array, x0: number, y0: number, size: number): (number[] | undefined)[] {
  const near: (number[] | undefined)[] = new Array(size * size);
  const clamp = (v: number): number => Math.min(size - 1, Math.max(0, v));
  for (let i = 0; i < lines.length; i += 4) {
    const minX = Math.min(lines[i], lines[i + 2]) - x0;
    const maxX = Math.max(lines[i], lines[i + 2]) - x0;
    const minY = Math.min(lines[i + 1], lines[i + 3]) - y0;
    const maxY = Math.max(lines[i + 1], lines[i + 3]) - y0;
    for (let cy = clamp(Math.ceil(minY) - 1); cy <= clamp(Math.floor(maxY)); cy++) {
      for (let cx = clamp(Math.ceil(minX) - 1); cx <= clamp(Math.floor(maxX)); cx++) {
        (near[cy * size + cx] ??= []).push(i);
      }
    }
  }
  return near;
}

/** A binary heap of cell indices keyed by path length. */
class MinHeap {
  private keys: number[] = [];
  private items: number[] = [];

  get size(): number {
    return this.items.length;
  }

  topKey(): number {
    return this.keys[0];
  }

  push(key: number, item: number): void {
    const keys = this.keys;
    const items = this.items;
    let i = items.length;
    keys.push(key);
    items.push(item);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      keys[i] = keys[parent];
      items[i] = items[parent];
      i = parent;
    }
    keys[i] = key;
    items[i] = item;
  }

  pop(): number {
    const keys = this.keys;
    const items = this.items;
    const top = items[0];
    const lastKey = keys.pop()!;
    const lastItem = items.pop()!;
    const n = items.length;
    if (n === 0) return top;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= n) break;
      const c = l + 1 < n && keys[l + 1] < keys[l] ? l + 1 : l;
      if (keys[c] >= lastKey) break;
      keys[i] = keys[c];
      items[i] = items[c];
      i = c;
    }
    keys[i] = lastKey;
    items[i] = lastItem;
    return top;
  }
}
