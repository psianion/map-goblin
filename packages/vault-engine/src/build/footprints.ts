// packages/engine/src/build/footprints.ts
//
// A prop's painted outline, for blocking light, sight and movement along the art rather than
// its whole picture. `traceOutline` is pure: alpha at half, the outer contour of the largest
// opaque piece, simplified to at most 12 points that never cut into the paint. `traceFootprints`
// runs it over every prop of a built pack and `withFootprints` writes the rings into the
// manifest as `footprint.poly`, in cells from the entry's centre.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { ManifestEntry, PackManifest } from '../schemas/pack-manifest.js';

type Point = [number, number];

/** The most points an outline keeps. */
export const MAX_OUTLINE_POINTS = 12;
/** A pixel at least this opaque is paint. */
const OPAQUE = 128;
/** The art is traced with its longer side at most this many samples. */
const MAX_SAMPLES = 256;
/** How far, in samples, the outline may stand off the paint before it falls back to the box. */
const GROWTHS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 7, 8, 10, 12, 14, 16, 20, 24, 28, 32, 40, 48, 56, 64];
/**
 * The outline thinning starts from, in samples: the piece grown far enough that every diagonal
 * neighbour of its paint is in, so no corner of the paint sits on the outline.
 */
const START_GROWTH = 1.5;
/** The starting outline keeps within this of its staircase, in samples: still clear of the paint. */
const START_DROP = 0.5;
/** Where no ring within the tolerance holds, the simplification keeps within this share of the growth. */
const KEEP_WITHIN = 0.9;
/**
 * Every corner of the paint stands at least this far inside the ring, in samples: more than the
 * thousandth of a cell the ring is rounded to, so rounding never puts the ring on the paint.
 */
const CLEARANCE = 0.1;
const PAD = Math.ceil(GROWTHS[GROWTHS.length - 1]!) + 2;

/**
 * How far the ring may stand off the paint to save points, in cells: a straight-sided crate
 * comes out at four points and an L-shaped table at six, while a round or ragged piece keeps up
 * to twelve. 0.06 is a quarter of the 0.25 a blocking edge already reaches into the walk grid,
 * so it moves which cells a prop closes by little, and 12 px at the pack's 200 px a cell.
 */
export const OUTLINE_TOLERANCE_CELLS = 0.06;
/** The cell the pack standard paints at, px (core's GRID_CELL_PX). */
const CELL_PX = 200;

/** Pixels as sharp's `raw()` hands them over: rows of RGBA. */
export interface RgbaImage {
  data: Uint8Array;
  width: number;
  height: number;
}

/**
 * The outline of the largest opaque piece of `image`, in its pixels from the top-left corner,
 * one ring of 3 to 12 points with every opaque pixel of that piece inside it. Null when
 * nothing in the image is opaque.
 *
 * The ring has as few points as hold the paint while standing no more than `tolerance` pixels
 * off it (OUTLINE_TOLERANCE_CELLS at the pack standard's 200 px a cell, by default): the piece
 * is grown a little and its outline thinned while it still holds, past the tolerance only as far
 * as the cap needs. Where thinning cannot bring it to 12 points, the piece is grown by the
 * smallest of GROWTHS that lets the simplification stay within it, so the ring keeps the shape's
 * turns and never cuts a corner off the paint.
 */
export function traceOutline(image: RgbaImage, tolerance = OUTLINE_TOLERANCE_CELLS * CELL_PX): Point[] | null {
  const k = Math.max(1, Math.ceil(Math.max(image.width, image.height) / MAX_SAMPLES));
  const sw = Math.ceil(image.width / k);
  const sh = Math.ceil(image.height / k);
  const W = sw + 2 * PAD;
  const H = sh + 2 * PAD;

  // A sample is paint when any pixel it covers is: the outline is traced on a mask that is
  // never smaller than the art.
  const paint = new Uint8Array(W * H);
  for (let y = 0; y < image.height; y++) {
    const row = (Math.floor(y / k) + PAD) * W + PAD;
    for (let x = 0; x < image.width; x++) {
      if (image.data[(y * image.width + x) * 4 + 3]! >= OPAQUE) paint[row + Math.floor(x / k)] = 1;
    }
  }

  const piece = largestPiece(paint, W, H);
  if (!piece) return null;
  const inPiece = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && piece.mask[y * W + x] === 1;
  const own = traceRing(inPiece, piece.top);
  const dist = squaredDistance(piece.mask, W, H);

  const toImage = ([x, y]: Point): Point => [(x - PAD) * k, (y - PAD) * k];
  const grownOutline = (r: number): Point[] => {
    const r2 = r * r;
    const grown = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && dist[y * W + x]! <= r2;
    let top = piece.top;
    // The grown piece's first sample in reading order sits up to `r` rows above the piece's.
    for (let y = Math.max(0, top[1] - Math.ceil(r)); y <= top[1]; y++) {
      const x = firstIn(grown, y, W);
      if (x >= 0) {
        top = [x, y];
        break;
      }
    }
    return traceRing(grown, top);
  };
  const holds = (ring: Point[]) => isSimple(ring) && own.every((p) => clearInside(ring, p));
  const fits = (ring: Point[]) => ring.length >= 3 && ring.length <= MAX_OUTLINE_POINTS;

  // The piece grown by START_GROWTH, its outline thinned only by moves that grow the ring, so it
  // goes on holding the paint: points dropped while the ring stays within the tolerance, then,
  // for round or ragged art, the cheapest drops on down to the cap.
  const start = simplify(grownOutline(START_GROWTH), START_DROP);
  if (holds(start)) {
    const ring = thin(start, tolerance / k, dist, W);
    if (fits(ring)) return ring.map(toImage);
  }

  for (const r of GROWTHS) {
    const ring = simplify(grownOutline(r), r * KEEP_WITHIN);
    if (fits(ring) && holds(ring)) return ring.map(toImage);
  }
  // Nothing simpler held: the piece's box, grown by a sample.
  const xs = own.map((p) => p[0]);
  const ys = own.map((p) => p[1]);
  const [x0, y0, x1, y1] = [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1];
  return ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as Point[]).map(toImage);
}

/** The largest 8-connected run of paint, as its own mask, with its first sample in reading order. */
function largestPiece(paint: Uint8Array, W: number, H: number): { mask: Uint8Array; top: Point } | null {
  const label = new Int32Array(W * H);
  let best = -1;
  let bestSize = 0;
  let bestStart = -1;
  let next = 0;
  const stack: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (!paint[i] || label[i]) continue;
    next++;
    label[i] = next;
    stack.push(i);
    let size = 0;
    while (stack.length) {
      const j = stack.pop()!;
      size++;
      const x = j % W;
      const y = (j - x) / W;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const n = ny * W + nx;
          if (paint[n] && !label[n]) {
            label[n] = next;
            stack.push(n);
          }
        }
      }
    }
    if (size > bestSize) {
      bestSize = size;
      best = next;
      bestStart = i;
    }
  }
  if (best < 0) return null;
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (label[i] === best) mask[i] = 1;
  return { mask, top: [bestStart % W, Math.floor(bestStart / W)] };
}

function firstIn(inside: (x: number, y: number) => boolean, y: number, W: number): number {
  for (let x = 0; x < W; x++) if (inside(x, y)) return x;
  return -1;
}

/**
 * The outer boundary of the run of samples holding `start` (its first in reading order), along
 * the samples' edges, clockwise on screen with the run on the right. Corners in sample units.
 */
function traceRing(inside: (x: number, y: number) => boolean, start: Point): Point[] {
  // Directions east, south, west, north (y down); the run lies on the right of each step.
  const DX = [1, 0, -1, 0];
  const DY = [0, 1, 0, -1];
  let [x, y] = start;
  let d = 0;
  const out: Point[] = [];
  const x0 = x;
  const y0 = y;
  do {
    out.push([x, y]);
    // The two samples ahead of this corner: on the left and on the right of the way on.
    const rx = -DY[d]!;
    const ry = DX[d]!;
    const ax = x + 0.5 * DX[d]!;
    const ay = y + 0.5 * DY[d]!;
    const left = inside(Math.floor(ax - 0.5 * rx), Math.floor(ay - 0.5 * ry));
    const right = inside(Math.floor(ax + 0.5 * rx), Math.floor(ay + 0.5 * ry));
    if (left) d = (d + 3) % 4;
    else if (!right) d = (d + 1) % 4;
    x += DX[d]!;
    y += DY[d]!;
  } while (x !== x0 || y !== y0 || out.length < 2);
  return dropStraights(out);
}

/** The ring without the corners it runs straight through. */
function dropStraights(ring: Point[]): Point[] {
  const n = ring.length;
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const a = ring[(i + n - 1) % n]!;
    const b = ring[i]!;
    const c = ring[(i + 1) % n]!;
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0) out.push(b);
  }
  return out;
}

/**
 * Felzenszwalb's exact squared distance from every sample to the nearest one of `mask`, in
 * samples: a run grown by `r` is every sample within `r * r` of it.
 */
function squaredDistance(mask: Uint8Array, W: number, H: number): Float64Array {
  const INF = 1e20;
  const out = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = mask[i] ? 0 : INF;
  const n = Math.max(W, H);
  const f = new Float64Array(n);
  const dOut = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const pass = (len: number) => {
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
      while (s <= z[k]!) {
        k--;
        s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) {
      while (z[k + 1]! < q) k++;
      dOut[q] = (q - v[k]!) * (q - v[k]!) + f[v[k]!]!;
    }
  };
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = out[y * W + x]!;
    pass(H);
    for (let y = 0; y < H; y++) out[y * W + x] = dOut[y]!;
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[x] = out[y * W + x]!;
    pass(W);
    for (let x = 0; x < W; x++) out[y * W + x] = dOut[x]!;
  }
  return out;
}

/** Douglas–Peucker over a closed ring: every corner dropped lies within `eps` of the ring kept. */
function simplify(ring: Point[], eps: number): Point[] {
  const n = ring.length;
  if (n <= 3) return ring;
  // Split the ring at its first corner and the corner farthest from it.
  let far = 0;
  let farD = -1;
  for (let i = 1; i < n; i++) {
    const d = (ring[i]![0] - ring[0]![0]) ** 2 + (ring[i]![1] - ring[0]![1]) ** 2;
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[far] = 1;
  const run = (a: number, b: number) => {
    // Corners a < i < b along the ring (b may wrap past n).
    const stack: [number, number][] = [[a, b]];
    while (stack.length) {
      const [s, e] = stack.pop()!;
      let worst = -1;
      let worstD = eps;
      for (let i = s + 1; i < e; i++) {
        const d = toSegment(ring[i % n]!, ring[s % n]!, ring[e % n]!);
        if (d > worstD) {
          worstD = d;
          worst = i;
        }
      }
      if (worst < 0) continue;
      keep[worst % n] = 1;
      stack.push([s, worst], [worst, e]);
    }
  };
  run(0, far);
  run(far, n);
  return ring.filter((_, i) => keep[i]);
}

function toSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

/** Whether no two edges of the ring that do not share a corner touch. */
function isSimple(ring: Point[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsTouch(ring[i]!, ring[(i + 1) % n]!, ring[j]!, ring[(j + 1) % n]!)) return false;
    }
  }
  return true;
}

function cross(o: Point, a: Point, b: Point): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function onSegment(p: Point, a: Point, b: Point): boolean {
  return Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
}

function segmentsTouch(a: Point, b: Point, c: Point, d: Point): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (
    (d1 === 0 && onSegment(a, c, d)) ||
    (d2 === 0 && onSegment(b, c, d)) ||
    (d3 === 0 && onSegment(c, a, b)) ||
    (d4 === 0 && onSegment(d, a, b))
  );
}

/** Whether `p` lies inside the ring, at least CLEARANCE from its edge. */
function clearInside(ring: Point[], p: Point): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j]!;
    const b = ring[i]!;
    if (toSegment(p, a, b) < CLEARANCE) return false;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * How far an edge stands off the paint at its farthest, in samples: walked in half-sample steps,
 * each step's distance to the nearest piece sample (`dist`, squared, between sample centres) less
 * the half sample from that sample's centre to its edge.
 */
function standOff(a: Point, b: Point, dist: Float64Array, W: number, limit = Infinity): number {
  let worst = 0;
  const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5));
  for (let s = 0; s <= steps && worst <= limit; s++) {
    const x = a[0] + ((b[0] - a[0]) * s) / steps;
    const y = a[1] + ((b[1] - a[1]) * s) / steps;
    // The sample whose centre is nearest the point, and the way from that centre to the point.
    const sx = Math.min(W - 1, Math.max(0, Math.round(x - 0.5)));
    const sy = Math.max(0, Math.round(y - 0.5));
    const d = Math.sqrt(dist[sy * W + sx]!) + Math.hypot(x - (sx + 0.5), y - (sy + 0.5)) - 0.5;
    if (d > worst) worst = d;
  }
  return worst;
}

/**
 * A clockwise ring (on screen) with points dropped one at a time, each drop the one whose new
 * edges stand least far off the paint, while that is within `tol` samples, and on past it while
 * the ring has more than MAX_OUTLINE_POINTS. Only drops that grow the ring are made, so a ring
 * that held the paint still does: a point where the ring turns inward is dropped for the chord
 * across it, and an edge is dropped for the corner where the edges either side of it meet.
 */
function thin(start: Point[], tol: number, dist: Float64Array, W: number): Point[] {
  let ring = start;
  while (ring.length > 3) {
    const n = ring.length;
    // Within the cap, a drop that stands further off than the tolerance is not made: stop
    // measuring it there. A meeting corner never lands further out than a quarter of the grid.
    const limit = n > MAX_OUTLINE_POINTS ? Infinity : tol;
    const reach = n > MAX_OUTLINE_POINTS ? W / 4 : 2 * tol;
    // Each move: the point to drop, the point to put at the one before it (if any), how far off.
    const moves: { drop: number; at?: Point; off: number }[] = [];
    for (let i = 0; i < n; i++) {
      const a = ring[(i + n - 1) % n]!;
      const b = ring[i]!;
      const c = ring[(i + 1) % n]!;
      const d = ring[(i + 2) % n]!;
      // An inward turn (a left turn on screen, the ring running clockwise): the chord a-c grows it.
      if (cross(a, b, c) <= 0) moves.push({ drop: i, off: standOff(a, c, dist, W, limit) });
      // The edge b-c, dropped for where a-b and d-c meet beyond b and c, outside the edge.
      const meet = meetBeyond(a, b, c, d);
      if (meet && cross(b, c, meet) <= 0 && Math.hypot(meet[0] - b[0], meet[1] - b[1]) <= reach) {
        moves.push({ drop: (i + 1) % n, at: meet, off: Math.max(standOff(a, meet, dist, W, limit), standOff(meet, d, dist, W, limit)) });
      }
    }
    moves.sort((x, y) => x.off - y.off);
    let next: Point[] | null = null;
    for (const m of moves) {
      if (m.off > tol && n <= MAX_OUTLINE_POINTS) break;
      const tried = ring.map((p, j): Point => (m.at && j === (m.drop + n - 1) % n ? m.at : p)).filter((_, j) => j !== m.drop);
      // The rest of the ring is as it was: only the new edges can cross it.
      const at = (m.drop + n - 1) % n;
      const before = at < m.drop ? at : at - 1;
      if (newEdgesClear(tried, m.at ? [before - 1, before] : [before])) {
        next = tried;
        break;
      }
    }
    if (!next) break;
    ring = next;
  }
  return ring;
}

/** Whether the edges of `ring` starting at the indices `edges` (negative wraps) touch no edge they do not share a corner with. */
function newEdgesClear(ring: Point[], edges: number[]): boolean {
  const n = ring.length;
  for (const raw of edges) {
    const i = ((raw % n) + n) % n;
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    for (let j = 0; j < n; j++) {
      if (j === i || j === (i + 1) % n || (j + 1) % n === i) continue;
      if (segmentsTouch(a, b, ring[j]!, ring[(j + 1) % n]!)) return false;
    }
  }
  return true;
}

/** Where the line a-b carried on past b meets the line d-c carried on past c; null if they do not. */
function meetBeyond(a: Point, b: Point, c: Point, d: Point): Point | null {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const vx = c[0] - d[0];
  const vy = c[1] - d[1];
  const den = ux * vy - uy * vx;
  if (Math.abs(den) < 1e-12) return null;
  // b + t·u = c + s·v
  const t = ((c[0] - b[0]) * vy - (c[1] - b[1]) * vx) / den;
  const s = ((c[0] - b[0]) * uy - (c[1] - b[1]) * ux) / den;
  return t >= 0 && s >= 0 ? [b[0] + t * ux, b[1] + t * uy] : null;
}

// ─── Over a built pack ────────────────────────────────────

/**
 * The entries of `manifest` the editor offers as props, which are the ones the prop card can
 * switch to block. Core's `propEntries` rule, read within the one pack: object entries, less a
 * wall set's, less a band kit's rock. A band kit is a set of `cave` objects that are not props
 * holding every family the walk lays, or a set whose measured entries (`band`) hold a straight
 * to run on, whose band is then its measured entries alone. Entries already carrying a round
 * footprint keep it and are left out.
 */
export function propEntryKeys(manifest: PackManifest): string[] {
  const all = Object.values(manifest.entries);
  const wallSets = new Set(all.flatMap((e) => (e.type === 'wall' && e.set ? [e.set] : [])));
  const caveFamilies = new Map<string, Set<string>>();
  for (const e of all) {
    if (e.type !== 'object' || !e.set || !e.tags.includes('cave') || e.tags.includes('prop')) continue;
    const families = caveFamilies.get(e.set) ?? new Set<string>();
    families.add(e.material);
    caveFamilies.set(e.set, families);
  }
  const caveKits = new Set(
    [...caveFamilies].filter(([, f]) => ['wall_short', 'inside_bend', 'outside_bend'].every((m) => f.has(m))).map(([s]) => s),
  );
  const run = (b: NonNullable<ManifestEntry['band']>) => b.turnDeg === 0 && !b.end && !b.connector && !b.step && !b.entrance && !b.transition;
  const measured = new Set(all.flatMap((e) => (e.set && e.band && run(e.band) ? [e.set] : [])));
  const inBand = (e: ManifestEntry, set: string) =>
    (caveKits.has(set) || measured.has(set)) && !e.tags.includes('prop') && (!measured.has(set) || !!e.band);
  return Object.entries(manifest.entries)
    .filter(([, e]) => e.type === 'object' && !(e.set && (inBand(e, e.set) || wallSets.has(e.set))) && e.footprint?.radius === undefined)
    .map(([key]) => key);
}

/** The loose file of an entry: its `material_gridSize_variant` with a hash suffix. */
function looseFile(manifest: PackManifest, entry: ManifestEntry): string | undefined {
  const stem = `${entry.material}_${entry.gridSize}_${entry.variant}`;
  return Object.keys(manifest.files).find((f) => f.replace(/-[^-]*$/, '') === stem);
}

/**
 * The picture an entry draws as, as the editor shows it: its atlas frame or loose file, cut to
 * its `contentRect` when it has one. Null when the pack folder lacks the file.
 */
async function entryPicture(packDir: string, manifest: PackManifest, entry: ManifestEntry): Promise<RgbaImage | null> {
  const file = entry.atlas ?? looseFile(manifest, entry);
  if (!file) return null;
  let bytes: Buffer;
  try {
    bytes = await readFile(join(packDir, file));
  } catch {
    return null;
  }
  let img = sharp(bytes).ensureAlpha();
  const meta = await sharp(bytes).metadata();
  const frame = entry.atlas && entry.frame ? entry.frame : { x: 0, y: 0, w: meta.width ?? 0, h: meta.height ?? 0 };
  const cut = entry.contentRect
    ? { x: frame.x + entry.contentRect.x, y: frame.y + entry.contentRect.y, w: entry.contentRect.w, h: entry.contentRect.h }
    : frame;
  img = img.extract({ left: cut.x, top: cut.y, width: cut.w, height: cut.h });
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
}

/** The cells an entry's picture is drawn over: its frame, else its grid cells. */
function naturalCells(entry: ManifestEntry): [number, number] {
  const [gw, gh] = entry.gridSize.split('x').map((n) => parseInt(n, 10));
  return [(entry.frame?.w ?? (gw ?? 1) * CELL_PX) / CELL_PX, (entry.frame?.h ?? (gh ?? 1) * CELL_PX) / CELL_PX];
}

/**
 * An entry's outline in cells from its centre: the picture is drawn over the entry's natural
 * size (its frame, else its grid cells), whatever size the picture itself is.
 */
export function outlineInCells(outline: Point[], picture: { width: number; height: number }, entry: ManifestEntry): Point[] {
  const [cw, ch] = naturalCells(entry);
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return outline.map(([x, y]) => [round((x / picture.width - 0.5) * cw), round((y / picture.height - 0.5) * ch)]);
}

export interface TraceReport {
  /** Entry key → its outline in cells. */
  polys: Map<string, Point[]>;
  /** Prop entries whose picture is not in the pack folder. */
  missing: string[];
  /** Prop entries with nothing opaque to trace. */
  empty: string[];
}

/** Traces every prop entry (`propEntryKeys`) of the built pack in `packDir`. */
export async function traceFootprints(packDir: string, manifest: PackManifest): Promise<TraceReport> {
  const report: TraceReport = { polys: new Map(), missing: [], empty: [] };
  for (const key of propEntryKeys(manifest)) {
    const entry = manifest.entries[key]!;
    const picture = await entryPicture(packDir, manifest, entry);
    if (!picture) {
      report.missing.push(key);
      continue;
    }
    // The tolerance in the picture's own pixels, along its finer side when it is drawn stretched.
    const [cw, ch] = naturalCells(entry);
    const outline = traceOutline(picture, OUTLINE_TOLERANCE_CELLS * Math.min(picture.width / cw, picture.height / ch));
    if (!outline) {
      report.empty.push(key);
      continue;
    }
    report.polys.set(key, outlineInCells(outline, picture, entry));
  }
  return report;
}

/** `manifest` with each traced entry's `footprint.poly` set; every other entry as it was. */
export function withFootprints(manifest: PackManifest, polys: ReadonlyMap<string, Point[]>): PackManifest {
  const entries: PackManifest['entries'] = {};
  for (const [key, entry] of Object.entries(manifest.entries)) {
    const poly = polys.get(key);
    entries[key] = poly ? { ...entry, footprint: { ...entry.footprint, poly } } : entry;
  }
  return { ...manifest, entries };
}
