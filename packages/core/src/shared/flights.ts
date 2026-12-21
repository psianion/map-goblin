// Flights of stairs as one shape, whatever kind they are: a span down a plateau's edge (`StairSpan`)
// or stairs drawn as a line (`StairwayChild`). Pure: the renderer, the plateau edges, the heights
// and the editor all read the same answers from here.
//
// A flight runs along its line from its high end to its low end. Its steps share that length
// evenly (`round(length / step)` of them, at least one), so the last never comes out as a sliver;
// on a curve each step is a wedge between two cross-sections of the line. With Curve off, a sharp
// bend in the line takes a flat landing and the steps on either side of it run straight.
//
// Which end is high:
// 1. Leading to another level: toward that level (the first node is always the flight's top, so
//    both twins hold the same line). The levels' heights decide up or down; with equal heights
//    the level list's order does (top first).
// 2. On its own level: the end standing on higher ground, just past it.
// 3. Level ground at both ends: the first node is the top; set to go up (`rises`), the last is.
//
// The shaded end (`far`) is the low one, but for a flight rising to the level above (or set to
// go up), whose top lightens instead. The other end is where the walk starts: it blends into the
// floor (`blend`).

import type { Level, StairLook, StairSpiral, StairwayChild } from './types';
import { pathwayLine } from './pathway';
import { interpolateCatmullRom } from '../geometry/catmullRom';

type Vec = [number, number];

/** A step's depth when neither the flight nor its kit says, cells. */
export const DEFAULT_STEP = 0.2;
/** The step depths a flight may take, cells. */
export const STEP_MIN = 0.2;
export const STEP_MAX = 1;
/** A turn at a node sharper than this, radians, takes a landing when Curve is off. */
const BEND = (2 * Math.PI) / 180;
/** How far past each end of a stairway the ground it stands on is read, cells. */
const PAST_END = 0.25;
/** The default length of a flight between floors, cells: the height difference, at least this. */
export const MIN_FLOOR_FLIGHT = 2;

/** One step: its four corners (high side left and right of travel, then low side right and left) and where it lies along the line. */
export interface Tread {
  corners: [Vec, Vec, Vec, Vec];
  /** Distance along the line from the high end to its high edge and its low edge, cells. */
  from: number;
  to: number;
}

/** A flat piece at a sharp bend: its outline, and where it lies along the line. */
export interface Landing {
  outline: Vec[];
  at: number;
}

/** A flight's geometry: no heights, no shade. */
export interface FlightShape {
  /** The centre line, high end first, flattened. */
  line: Vec[];
  /** The line's length, cells. */
  length: number;
  width: number;
  /** One step's depth as resolved, cells. */
  step: number;
  /** High end first. */
  treads: Tread[];
  landings: Landing[];
  /** Whether its line runs as a curve: steps are wedges, and there are no landings. */
  curve: boolean;
  /** Its outline: left of travel down the flight, then back up its right. */
  footprint: Vec[];
  /** Its two sides, high end first, left and right of travel down it: the footprint's two halves. */
  sides: { left: Vec[]; right: Vec[] };
}

/** A flight as it stands: its shape, its heights and its shade. */
export interface Flight extends FlightShape {
  /** The height at each end, cells, as the layer's ground reads it. */
  high: number;
  low: number;
  /** The shaded end: the low one, or the high one for a flight rising to the level above. */
  far: 'high' | 'low';
  /** 0 to 1, resolved (`autoShade` where the flight says none). */
  shade: number;
  /** 0 to 1 of the flight from the far end, resolved. */
  shadeLength: number;
  /** The flight leads to another level. */
  toLevel: 'above' | 'below' | null;
  /** 0 to 1 of a step's depth its shadow reaches (`StairLook.stepShadow`); undefined = the kit's painted size. */
  stepShadow?: number;
  /** Its railings, on its own sides (left and right of travel down it), with their look (`StairRails`). Absent = none. */
  rails?: { left: boolean; right: boolean; width?: number; style?: string };
  /** How many steps from its start (the end that is not `far`) fade in from the floor. Absent = none. */
  blend?: number;
  /**
   * The stretch of it its level shows, as distances along its line from its high end, on step
   * edges: where it overlaps a flight going the other way on its level, or as its Shown dial says
   * (`stairCuts.ts`). Its treads, landings, length and footprint stay whole. Absent = all of it.
   */
  shown?: { from: number; to: number };
  /** The outline of just the steps it shows. Present with `shown`. */
  shownFootprint?: Vec[];
}

// ─── Geometry ──────────────────────────────────────────────

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]];
const norm = (v: Vec): Vec => {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 ? [v[0] / l, v[1] / l] : [1, 0];
};

function cumulative(line: readonly Vec[]): number[] {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  return cum;
}

function pointAt(line: readonly Vec[], cum: readonly number[], s: number): Vec {
  const total = cum[cum.length - 1];
  const c = Math.min(total, Math.max(0, s));
  let k = 1;
  while (k < cum.length - 1 && cum[k] < c) k++;
  const t = (c - cum[k - 1]) / (cum[k] - cum[k - 1] || 1);
  return [line[k - 1][0] + (line[k][0] - line[k - 1][0]) * t, line[k - 1][1] + (line[k][1] - line[k - 1][1]) * t];
}

/** The line with its repeated points dropped. */
function clean(line: readonly Vec[]): Vec[] {
  const out: Vec[] = [];
  for (const p of line) if (out.length === 0 || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 1e-9) out.push([p[0], p[1]]);
  return out;
}

/**
 * The treads along one run of the line (no landing inside it), `n` of them, each between two
 * cross-sections square to the line's direction taken over a chord as long as the flight is
 * half wide, so a curve bends smoothly. A side that would step back against the direction of
 * travel on the inside of a bend is held where the last one was, so a step never folds over;
 * where the bend is tighter than half the width, two cross-sections would cross on the inside:
 * both are held at the point where they meet, the pivot, so the wedges meet there with no overlap.
 */
function runTreads(run: readonly Vec[], width: number, bounds: readonly number[], offset: number, curved: boolean, widths: readonly number[] | null): Tread[] {
  const cum = cumulative(run);
  const total = cum[cum.length - 1];
  if (total <= 1e-9 || bounds.length < 2) return [];
  const half = width / 2;
  const chord = curved ? Math.min(half, total / 2) : 1e-3;
  // Steps of their own widths stand apart: each from its own two cross-sections.
  if (widths) return ownWidthTreads(run, cum, total, bounds, offset, chord, widths);
  const out: Tread[] = [];
  let lastL: Vec | null = null;
  let lastR: Vec | null = null;
  let prev: { l: Vec; r: Vec; s: number; p: Vec } | null = null;
  for (let k = 0; k < bounds.length; k++) {
    const s = bounds[k];
    const p = pointAt(run, cum, s);
    const [tx, ty] = norm(sub(pointAt(run, cum, Math.min(total, s + chord)), pointAt(run, cum, Math.max(0, s - chord))));
    // Left of travel on screen (y down) is (ty, -tx).
    let l: Vec = [p[0] + ty * half, p[1] - tx * half];
    let r: Vec = [p[0] - ty * half, p[1] + tx * half];
    if (lastL && (l[0] - lastL[0]) * tx + (l[1] - lastL[1]) * ty < 0) l = lastL;
    if (lastR && (r[0] - lastR[0]) * tx + (r[1] - lastR[1]) * ty < 0) r = lastR;
    if (prev) {
      // Cross-sections that cross meet at their pivot: the last one's end moves there too (it is
      // the same point the step before ends on).
      for (const side of ['l', 'r'] as const) {
        const end = side === 'l' ? l : r;
        if (end === prev[side]) continue;
        const at = crossing(prev.p, prev[side], p, end);
        if (!at) continue;
        prev[side][0] = at[0];
        prev[side][1] = at[1];
        if (side === 'l') l = prev.l;
        else r = prev.r;
      }
      out.push({ corners: [prev.l, prev.r, r, l], from: offset + prev.s, to: offset + s });
    }
    prev = { l, r, s, p };
    lastL = l;
    lastR = r;
  }
  return out;
}

/** Where segments a–b and c–d cross, past their first ends; null where they do not. */
function crossing(a: Vec, b: Vec, c: Vec, d: Vec): Vec | null {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const qx = c[0] - a[0];
  const qy = c[1] - a[1];
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  return t > 1e-9 && t <= 1 && u > 1e-9 && u <= 1 ? [a[0] + rx * t, a[1] + ry * t] : null;
}

/**
 * Treads of their own widths along one run: each between its own two cross-sections, as wide as
 * `widths` says, evenly about the line; where a narrow bend would cross a tread's two sides on the
 * inside, they meet at their pivot.
 */
function ownWidthTreads(run: readonly Vec[], cum: readonly number[], total: number, bounds: readonly number[], offset: number, chord: number, widths: readonly number[]): Tread[] {
  const sections = bounds.map((s) => {
    const p = pointAt(run, cum, s);
    const t = norm(sub(pointAt(run, cum, Math.min(total, s + chord)), pointAt(run, cum, Math.max(0, s - chord))));
    return { s, p, left: [t[1], -t[0]] as Vec };
  });
  const out: Tread[] = [];
  for (let i = 0; i + 1 < sections.length; i++) {
    const [a, b] = [sections[i], sections[i + 1]];
    const h = (widths[i] ?? 0) / 2;
    const end = (x: (typeof sections)[number], sign: number): Vec => [x.p[0] + x.left[0] * h * sign, x.p[1] + x.left[1] * h * sign];
    let [hl, hr, lr, ll] = [end(a, 1), end(a, -1), end(b, -1), end(b, 1)];
    const meetL = crossing(a.p, hl, b.p, ll);
    if (meetL) hl = ll = meetL;
    const meetR = crossing(a.p, hr, b.p, lr);
    if (meetR) hr = lr = meetR;
    out.push({ corners: [hl, hr, lr, ll], from: offset + a.s, to: offset + b.s });
  }
  return out;
}

/** The least depth a step keeps between its neighbours' edges when they are set by hand, cells. */
export const STEP_EDGE_GAP = 0.1;
/** The widths a step may be given by hand, cells. */
export const STEP_WIDTH_MIN = 0.5;
export const STEP_WIDTH_MAX = 12;

/**
 * Where the steps of each run of a flight start and end, as distances along the line. Spread
 * evenly by the step size; with widths set by hand, as many steps as there are widths, shared
 * among the runs by their lengths; with edges set by hand, each edge kept inside the run it falls
 * in (a landing's half goes to the run beside it), STEP_EDGE_GAP from its neighbours.
 */
export function runBounds(runs: readonly [number, number][], length: number, step: number, edges: readonly number[] | undefined, count: number | undefined): number[][] {
  const even = (s0: number, s1: number, n: number) => Array.from({ length: n + 1 }, (_, k) => s0 + ((s1 - s0) * k) / n);
  if (edges && edges.length > 0) {
    const out = runs.map(([s0, s1]) => [s0, s1]);
    const into = runs.map(() => [] as number[]);
    for (const f of [...edges].filter((e) => Number.isFinite(e)).sort((a, b) => a - b)) {
      const d = f * length;
      // The run it falls in, a landing split at its middle between the runs beside it.
      let k = runs.findIndex(([, s1], i) => d <= (i + 1 < runs.length ? (s1 + runs[i + 1][0]) / 2 : Infinity));
      if (k < 0) k = runs.length - 1;
      into[k].push(d);
    }
    into.forEach((ds, k) => {
      const [s0, s1] = runs[k];
      const room = s1 - s0;
      const gap = Math.min(STEP_EDGE_GAP, room / (ds.length + 1));
      // Kept in order, each a gap clear of the last, and leaving room for the ones after it.
      const kept: number[] = [];
      ds.forEach((d, i) => {
        const lo = (kept.length > 0 ? kept[kept.length - 1] : s0) + gap;
        const hi = s1 - gap * (ds.length - i);
        kept.push(Math.min(hi, Math.max(lo, d)));
      });
      out[k] = [s0, ...kept, s1];
    });
    return out;
  }
  if (count && count > 0) {
    // As many steps as asked, shared among the runs by length, one at least each.
    const lens = runs.map(([s0, s1]) => Math.max(0, s1 - s0));
    const sum = lens.reduce((a, b) => a + b, 0) || 1;
    const n = Math.max(count, runs.length);
    const raw = lens.map((l) => (l / sum) * n);
    const counts = raw.map((r) => Math.max(1, Math.floor(r)));
    let left = n - counts.reduce((a, b) => a + b, 0);
    const order = raw.map((r, i) => ({ i, rest: r - Math.floor(r) })).sort((a, b) => b.rest - a.rest);
    for (let j = 0; left > 0 && order.length > 0; j = (j + 1) % order.length, left--) counts[order[j].i]++;
    for (let j = counts.length - 1; left < 0 && j >= 0; j--) {
      while (left < 0 && counts[j] > 1) {
        counts[j]--;
        left++;
      }
    }
    return runs.map(([s0, s1], k) => even(s0, s1, counts[k]));
  }
  return runs.map(([s0, s1]) => even(s0, s1, Math.max(1, Math.round((s1 - s0) / step))));
}

/** The widths a flight's steps take, high end first: each set by hand, else the flight's own. Null with none set. */
function stepWidthList(widths: readonly number[] | undefined, width: number, count: number): number[] | null {
  if (!widths || widths.length === 0) return null;
  return Array.from({ length: count }, (_, i) => {
    const w = widths[i];
    return w && Number.isFinite(w) && w > 0 ? Math.min(STEP_WIDTH_MAX, Math.max(STEP_WIDTH_MIN, w)) : width;
  });
}

/** The treads' two sides, high end first: their shared corners, or each step's own two where steps have widths of their own. */
function sides(treads: readonly Tread[], own: boolean): { left: Vec[]; right: Vec[] } {
  if (own) return { left: treads.flatMap((t) => [t.corners[0], t.corners[3]]), right: treads.flatMap((t) => [t.corners[1], t.corners[2]]) };
  return { left: [treads[0].corners[0], ...treads.map((t) => t.corners[3])], right: [treads[0].corners[1], ...treads.map((t) => t.corners[2])] };
}

/**
 * A spiral's shape: its line a true arc round its centre at `arc.r`, from `arc.a0` (its high end)
 * to `arc.a1`, its steps wedges between radii, each as wide as the flight (or as set by hand)
 * evenly about the line, no closer to the centre than the centre itself. A full turn ends on the
 * cross-section it started from, so it closes with no gap and no step laid twice.
 */
function arcShape(arc: SpiralArc, width: number, step: number, extras: FlightExtras): FlightShape | null {
  const turn = arc.a1 - arc.a0;
  const length = Math.abs(turn) * arc.r;
  if (!(width > 0) || length <= 1e-6) return null;
  const dir = turn >= 0 ? 1 : -1;
  const at = (s: number) => arc.a0 + (dir * s) / arc.r;
  const point = (a: number, r: number): Vec => [arc.cx + r * Math.cos(a), arc.cy + r * Math.sin(a)];
  const n = Math.max(2, Math.ceil(length / CURVE_SAMPLE));
  const line = Array.from({ length: n + 1 }, (_, k) => point(at((length * k) / n), arc.r));
  const bounds = runBounds([[0, length]], length, Math.max(0.05, step), extras.edges, extras.widths?.length)[0];
  const widths = stepWidthList(extras.widths, width, bounds.length - 1);
  // Left of travel is outward on a clockwise turn (screen y down), inward on the other.
  const corner = (s: number, w: number, side: 1 | -1): Vec => point(at(s), Math.max(0, arc.r + side * dir * (w / 2)));
  const treads: Tread[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const w = widths ? widths[i] : width;
    const [s0, s1] = [bounds[i], bounds[i + 1]];
    treads.push({ corners: [corner(s0, w, 1), corner(s0, w, -1), corner(s1, w, -1), corner(s1, w, 1)], from: s0, to: s1 });
  }
  // Shared corners where every step takes the flight's width.
  if (!widths) for (let i = 1; i < treads.length; i++) [treads[i].corners[0], treads[i].corners[1]] = [treads[i - 1].corners[3], treads[i - 1].corners[2]];
  const { left, right } = sides(treads, widths !== null);
  return { line, length, width, step: Math.max(0.05, step), curve: true, treads, landings: [], footprint: [...left, ...[...right].reverse()], sides: { left, right } };
}

/** The convex hull of points, counter-clockwise on screen as the shoelace counts it. */
function hull(points: readonly Vec[]): Vec[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: Vec, a: Vec, b: Vec) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-12) lower.pop();
    lower.push(p);
  }
  const upper: Vec[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-12) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

const nearestIndex = (ring: readonly Vec[], p: Vec): number => {
  let best = 0;
  ring.forEach((q, i) => {
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < Math.hypot(ring[best][0] - p[0], ring[best][1] - p[1])) best = i;
  });
  return best;
};

/** The vertices of `ring` from index `a` to index `b` walking forward, or backward, whichever misses `avoid`. */
function arcBetween(ring: readonly Vec[], a: number, b: number, avoid: number): Vec[] {
  const n = ring.length;
  const walk = (dir: 1 | -1): number[] => {
    const out = [a];
    for (let i = a; i !== b; ) {
      i = (i + dir + n) % n;
      out.push(i);
    }
    return out;
  };
  const fwd = walk(1);
  return (fwd.includes(avoid) && avoid !== a && avoid !== b ? walk(-1) : fwd).map((i) => ring[i]);
}

/** What a flight's steps carry beyond the line: steps set by hand, and a spiral's own arc. */
export interface FlightExtras {
  /** Inner step boundaries as fractions along the flight (`StairwayChild.stepEdges`). */
  edges?: readonly number[];
  /** One width a step (`StairwayChild.stepWidths`). */
  widths?: readonly number[];
  /** A spiral: its centre, the radius its line runs at, and the angles of its high and low ends, radians. */
  arc?: SpiralArc;
}

/** A spiral's arc, as a flight is laid along it. */
export interface SpiralArc {
  cx: number;
  cy: number;
  r: number;
  a0: number;
  a1: number;
}

/**
 * A flight's shape along `line` (high end first): `width` across, steps `step` deep spread evenly,
 * or as set by hand (`extras`). With `curve` off, every node turning more than BEND takes a landing
 * as deep as the flight is wide (less where the runs beside it are short), and the runs between are
 * stepped on their own. A spiral (`extras.arc`) is laid on its own circle, each step a true wedge.
 */
export function flightShape(line: readonly Vec[], width: number, step: number, curve: boolean, extras: FlightExtras = {}): FlightShape | null {
  if (extras.arc) return arcShape(extras.arc, width, step, extras);
  const pts = clean(line);
  if (pts.length < 2 || !(width > 0)) return null;
  const s = Math.max(0.05, step);
  const cum = cumulative(pts);
  const length = cum[cum.length - 1];
  if (length <= 1e-6) return null;
  const half = width / 2;
  // The bends that take landings, as node indices.
  const bends: number[] = [];
  if (!curve) {
    for (let i = 1; i < pts.length - 1; i++) {
      const a = norm(sub(pts[i], pts[i - 1]));
      const b = norm(sub(pts[i + 1], pts[i]));
      const turn = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
      if (turn > BEND) bends.push(i);
    }
  }
  if (bends.length === 0) {
    const bounds = runBounds([[0, length]], length, s, extras.edges, extras.widths?.length)[0];
    const widths = stepWidthList(extras.widths, width, bounds.length - 1);
    const treads = runTreads(pts, width, bounds, 0, curve, widths);
    if (treads.length === 0) return null;
    const { left, right } = sides(treads, widths !== null);
    return { line: pts, length, width, step: s, curve, treads, landings: [], footprint: [...left, ...[...right].reverse()], sides: { left, right } };
  }
  // Each landing reaches `reach` along the line either side of its node.
  const nodes = [0, ...bends, pts.length - 1];
  const reachOf = bends.map((b, k) => {
    const before = cum[b] - cum[nodes[k]];
    const after = cum[nodes[k + 2]] - cum[b];
    return Math.min(half, before * (k === 0 ? 0.9 : 0.45), after * (k === bends.length - 1 ? 0.9 : 0.45));
  });
  const runs = nodes.slice(0, -1).map((_, k): [number, number] => [cum[nodes[k]] + (k > 0 ? reachOf[k - 1] : 0), cum[nodes[k + 1]] - (k < bends.length ? reachOf[k] : 0)]);
  const bounds = runBounds(runs, length, s, extras.edges, extras.widths?.length);
  const allWidths = stepWidthList(extras.widths, width, bounds.reduce((n, b) => n + b.length - 1, 0));
  let laidSoFar = 0;
  const treads: Tread[] = [];
  const landings: Landing[] = [];
  const left: Vec[] = [];
  const right: Vec[] = [];
  for (let k = 0; k <= bends.length; k++) {
    const [s0, s1] = runs[k];
    const run = [pointAt(pts, cum, s0), ...pts.slice(nodes[k] + 1, nodes[k + 1]), pointAt(pts, cum, s1)];
    const own = allWidths ? allWidths.slice(laidSoFar, laidSoFar + bounds[k].length - 1) : null;
    const laid = s1 - s0 > 1e-6 ? runTreads(run, width, bounds[k].map((b) => b - s0), s0, false, own) : [];
    laidSoFar += Math.max(0, bounds[k].length - 1);
    if (laid.length > 0) {
      if (k > 0 && landings.length > 0 && left.length > 0) {
        // The landing's side between the last run's end and this run's start, each side the way that misses the other.
        const ring = landings[landings.length - 1].outline;
        const fromL = nearestIndex(ring, left[left.length - 1]);
        const fromR = nearestIndex(ring, right[right.length - 1]);
        const toL = nearestIndex(ring, laid[0].corners[0]);
        const toR = nearestIndex(ring, laid[0].corners[1]);
        left.push(...arcBetween(ring, fromL, toL, fromR).slice(1, -1));
        right.push(...arcBetween(ring, fromR, toR, fromL).slice(1, -1));
      }
      const along = sides(laid, own !== null);
      left.push(...along.left);
      right.push(...along.right);
      treads.push(...laid);
    }
    if (k < bends.length) {
      const p = pts[bends[k]];
      const din = norm(sub(p, pts[bends[k] - 1]));
      const dout = norm(sub(pts[bends[k] + 1], p));
      const r = reachOf[k];
      const nin: Vec = [din[1] * half, -din[0] * half];
      const nout: Vec = [dout[1] * half, -dout[0] * half];
      const back: Vec = [p[0] - din[0] * r, p[1] - din[1] * r];
      const ahead: Vec = [p[0] + dout[0] * r, p[1] + dout[1] * r];
      const corners: Vec[] = [
        [back[0] + nin[0], back[1] + nin[1]],
        [back[0] - nin[0], back[1] - nin[1]],
        [ahead[0] + nout[0], ahead[1] + nout[1]],
        [ahead[0] - nout[0], ahead[1] - nout[1]],
        [p[0] + nin[0], p[1] + nin[1]],
        [p[0] - nin[0], p[1] - nin[1]],
        [p[0] + nout[0], p[1] + nout[1]],
        [p[0] - nout[0], p[1] - nout[1]],
      ];
      // The outer corner, where the two runs' outer sides meet, unless the bend is so sharp it reaches far out.
      const turnSide = din[0] * dout[1] - din[1] * dout[0] < 0 ? -1 : 1;
      const cos = din[0] * dout[0] + din[1] * dout[1];
      if (cos > -0.5) {
        const k = turnSide / (1 + cos);
        corners.push([p[0] + (nin[0] + nout[0]) * k, p[1] + (nin[1] + nout[1]) * k]);
      }
      const outline = hull(corners);
      landings.push({ outline, at: cum[bends[k]] });
    }
  }
  if (treads.length === 0) return null;
  return { line: pts, length, width, step: s, curve, treads, landings, footprint: [...left, ...[...right].reverse()], sides: { left, right } };
}

// ─── Stairways ─────────────────────────────────────────────

/** How far apart a curve's flattened points lie at most, cells: closer than the smallest step, so its outer edge turns at every step. */
const CURVE_SAMPLE = 0.08;

/** A spiral's arc: its line `inner + width / 2` from the centre, from its start round its sweep. */
export function spiralArc(s: StairSpiral, width: number): SpiralArc {
  const rad = Math.PI / 180;
  return { cx: s.cx, cy: s.cy, r: Math.max(0, s.inner) + width / 2, a0: s.start * rad, a1: (s.start + s.sweep) * rad };
}

/** The sweeps a spiral may take, degrees. */
export const SPIRAL_SWEEP_MIN = 15;
export const SPIRAL_SWEEP_MAX = 360;
/** A spiral's sweep when the dock says none, degrees. */
export const SPIRAL_SWEEP = 300;

/** A spiral's nodes, as saved with it so moving, bounds and picking read them: on its line, no more than 50 degrees apart. */
export function spiralNodes(s: StairSpiral, width: number): Vec[] {
  const arc = spiralArc(s, width);
  const m = Math.max(2, Math.ceil(Math.abs(s.sweep) / 50));
  return Array.from({ length: m + 1 }, (_, k): Vec => {
    const a = arc.a0 + ((arc.a1 - arc.a0) * k) / m;
    return [arc.cx + arc.r * Math.cos(a), arc.cy + arc.r * Math.sin(a)];
  });
}

/** What a stairway's steps carry beyond its line, with its ends swapped where its last node is the high one. */
function extrasOf(c: Pick<StairwayChild, 'spiral' | 'width' | 'stepEdges' | 'stepWidths'>, reversed: boolean): FlightExtras {
  const out: FlightExtras = {};
  if (c.stepEdges?.length) out.edges = c.stepEdges;
  if (c.stepWidths?.length) out.widths = c.stepWidths;
  if (c.spiral) {
    const arc = spiralArc(c.spiral, c.width);
    out.arc = reversed ? { ...arc, a0: arc.a1, a1: arc.a0 } : arc;
  }
  return out;
}

/** A stairway's line in the order its nodes are drawn, flattened (curve through its nodes, transform folded in); a spiral's, its arc. */
export function stairwayLine(c: Pick<StairwayChild, 'contours' | 'transform' | 'curve'> & Partial<Pick<StairwayChild, 'spiral' | 'width'>>): Vec[] {
  if (c.spiral) {
    const arc = spiralArc(c.spiral, c.width ?? 1);
    const n = Math.max(2, Math.ceil((Math.abs(arc.a1 - arc.a0) * arc.r) / CURVE_SAMPLE));
    return Array.from({ length: n + 1 }, (_, k): Vec => {
      const a = arc.a0 + ((arc.a1 - arc.a0) * k) / n;
      return [arc.cx + arc.r * Math.cos(a), arc.cy + arc.r * Math.sin(a)];
    });
  }
  const nodes = pathwayLine({ contours: c.contours, transform: c.transform, curve: false, smoothness: 0 });
  if (!c.curve || nodes.length < 3) return nodes;
  // As finely as the longest stretch between nodes needs, never coarser than a path's.
  let longest = 0;
  for (let i = 1; i < nodes.length; i++) longest = Math.max(longest, Math.hypot(nodes[i][0] - nodes[i - 1][0], nodes[i][1] - nodes[i - 1][1]));
  return interpolateCatmullRom(nodes, Math.min(256, Math.max(12, Math.ceil(longest / CURVE_SAMPLE)))) as Vec[];
}

/** A flight's step depth: its own, else its kit's, else DEFAULT_STEP; kept to STEP_MIN..STEP_MAX. */
export function stepOf(look: Pick<StairLook, 'step'>, kitStep: number | undefined): number {
  const s = look.step ?? kitStep ?? DEFAULT_STEP;
  return Math.min(STEP_MAX, Math.max(STEP_MIN, Number.isFinite(s) ? s : DEFAULT_STEP));
}

/** The shapes worked out already, by what they are made from. */
const keptShapes = new Map<string, FlightShape | null>();
const KEPT_SHAPES = 512;
/** How many flight shapes were worked out afresh. Tests read it. */
export const flightWork = { shapes: 0 };

/** `flightShape`, kept while its line, width, step, curve and hand-set steps (or spiral) are the same. */
export function keptFlightShape(line: readonly Vec[], width: number, step: number, curve: boolean, extras: FlightExtras = {}): FlightShape | null {
  const key = JSON.stringify([line, width, step, curve, extras.edges ?? null, extras.widths ?? null, extras.arc ?? null]);
  if (keptShapes.has(key)) {
    const hit = keptShapes.get(key)!;
    keptShapes.delete(key);
    keptShapes.set(key, hit);
    return hit;
  }
  flightWork.shapes++;
  const value = flightShape(line, width, step, curve, extras);
  if (keptShapes.size >= KEPT_SHAPES) keptShapes.delete(keptShapes.keys().next().value!);
  keptShapes.set(key, value);
  return value;
}

/** A stairway's shape in the order its nodes are drawn: its footprint, whichever end is high. */
export function stairwayShape(c: StairwayChild, kitStep?: number): FlightShape | null {
  return keptFlightShape(stairwayLine(c), c.width, stepOf(c, kitStep), c.curve || !!c.spiral, extrasOf(c, false));
}

/** Where a level stands against another: 'above' or 'below' `from`, by height, then by the list's order (top first). */
export function levelDirection(levels: readonly Level[], fromId: string | undefined, toId: string): 'above' | 'below' | null {
  const from = levels.findIndex((l) => l.id === fromId);
  const to = levels.findIndex((l) => l.id === toId);
  if (from < 0 || to < 0 || from === to) return null;
  const dh = (levels[to].height ?? 0) - (levels[from].height ?? 0);
  if (Math.abs(dh) > 1e-9) return dh > 0 ? 'above' : 'below';
  return to < from ? 'above' : 'below';
}

/** The height between two levels, cells: 0 where either is missing. */
export function levelRise(levels: readonly Level[], fromId: string | undefined, toId: string | undefined): number {
  const from = levels.find((l) => l.id === fromId);
  const to = levels.find((l) => l.id === toId);
  return from && to ? Math.abs((to.height ?? 0) - (from.height ?? 0)) : 0;
}

/**
 * The automatic shade: 0.3 for a one-cell drop (or none), 0.15 more a cell up to 0.6; a flight
 * between floors is one flight on both levels, and takes 0.88 on both: into the level below it
 * sinks to black, up to the level above it lightens by 0.3 of that.
 */
export function autoShade(drop: number, toLevel: 'above' | 'below' | null): number {
  if (toLevel) return 0.88;
  const cells = Math.max(1, Math.round(Math.abs(drop)));
  return Math.min(0.6, 0.3 + 0.15 * (cells - 1));
}

const clamp01 = (v: number | undefined, fallback: number): number => (v === undefined || !Number.isFinite(v) ? fallback : Math.min(1, Math.max(0, v)));

/** The flight's shade dials resolved. */
export function shadeOf(look: Pick<StairLook, 'shade' | 'shadeLength'>, drop: number, toLevel: 'above' | 'below' | null): { shade: number; shadeLength: number } {
  return { shade: clamp01(look.shade, autoShade(drop, toLevel)), shadeLength: clamp01(look.shadeLength, 1) };
}

/** A flight's step shadow dial, kept to 0..1; nothing where it says none. */
function stepShadowOf(look: Pick<StairLook, 'stepShadow'>): { stepShadow?: number } {
  const v = look.stepShadow;
  return v === undefined || !Number.isFinite(v) ? {} : { stepShadow: Math.min(1, Math.max(0, v)) };
}

/** What a stairway's ends are read against: the ground under them, and the levels. */
export interface FlightContext {
  /** The height of the ground at a point, stairs left out. Absent = 0 everywhere. */
  ground?: (x: number, y: number) => number;
  /** The map's levels, and the one the stairway's layer is on. Absent = it is read as staying on its level. */
  levels?: readonly Level[];
  levelId?: string;
  /** Worked out afresh and not kept: a preview that changes with every move. */
  fresh?: boolean;
}

/** A stairway as it stands (`Flight`): its high end found, its line run high to low, its shade resolved. Null with too few nodes. */
export function stairwayFlight(c: StairwayChild, ctx: FlightContext = {}, kitStep?: number): Flight | null {
  const drawn = stairwayLine(c);
  if (drawn.length < 2) return null;
  const ground = ctx.ground ?? (() => 0);
  const toLevel = c.toLevelId && ctx.levels ? levelDirection(ctx.levels, ctx.levelId, c.toLevelId) : null;
  const end = (at: Vec, from: Vec): number => {
    const d = norm(sub(at, from));
    return ground(at[0] + d[0] * PAST_END, at[1] + d[1] * PAST_END);
  };
  const first = end(drawn[0], drawn[1]);
  const last = end(drawn[drawn.length - 1], drawn[drawn.length - 2]);
  let line = drawn;
  let high: number;
  let low: number;
  if (toLevel) {
    // The first node is the top on both levels.
    const rise = levelRise(ctx.levels!, ctx.levelId, c.toLevelId);
    if (toLevel === 'above') {
      low = last;
      high = last + rise;
    } else {
      high = first;
      low = first - rise;
    }
  } else if (Math.abs(first - last) > 1e-6) {
    if (last > first) line = [...drawn].reverse();
    high = Math.max(first, last);
    low = Math.min(first, last);
  } else {
    high = first;
    low = first;
    // Set to go up: its last node is the top, which lightens.
    if (c.rises) line = [...drawn].reverse();
  }
  const reversed = line !== drawn;
  const shape = (ctx.fresh ? flightShape : keptFlightShape)(line, c.width, stepOf(c, kitStep), c.curve || !!c.spiral, extrasOf(c, reversed));
  if (!shape) return null;
  const rising = toLevel === 'above' || (!toLevel && high === low && reversed);
  return { ...shape, high, low, far: rising ? 'high' : 'low', toLevel, ...shadeOf(c, high - low, toLevel), ...stepShadowOf(c), ...railsOf(c, reversed), blend: blendOf(c) };
}

/** The most steps a flight's start fades in over. */
export const BLEND_MAX = 3;

/** A stairway's floor blend, in steps, kept to 0..BLEND_MAX; 1 where it says none. */
export function blendOf(c: Pick<StairwayChild, 'blend'>): number {
  const v = c.blend;
  return v === undefined || !Number.isFinite(v) ? 1 : Math.min(BLEND_MAX, Math.max(0, v));
}

/** A stairway's railings on the flight's own sides: the drawn left is the flight's right where its line runs the other way. Nothing with none. */
function railsOf(c: Pick<StairwayChild, 'rails'>, reversed: boolean): { rails?: Flight['rails'] } {
  const left = !!c.rails?.left;
  const right = !!c.rails?.right;
  if (!left && !right) return {};
  const look = { ...(c.rails!.width !== undefined && { width: c.rails!.width }), ...(c.rails!.style !== undefined && { style: c.rails!.style }) };
  return { rails: reversed ? { left: right, right: left, ...look } : { left, right, ...look } };
}

/** Whether a stairway can be set to go up or down by hand: it stays on its level and its two ends stand on level ground. */
export function takesRises(c: StairwayChild, ctx: FlightContext = {}): boolean {
  if (c.toLevelId && ctx.levels && levelDirection(ctx.levels, ctx.levelId, c.toLevelId)) return false;
  const f = stairwayFlight({ ...c, rises: false }, ctx);
  return !!f && Math.abs(f.high - f.low) <= 1e-6;
}

// ─── Spans ─────────────────────────────────────────────────

/** What a span's flight is laid from (`plateaus.ts` StairFlight). */
export interface SpanFlightPlace {
  top: [Vec, Vec];
  down: Vec;
  length: number;
  /** The height at its top and how far it drops, cells. */
  high: number;
  drop: number;
}

/** A span's flight as it stands: straight, square to its top, `length` long down from it, shaded at its foot. */
export function spanFlight(f: SpanFlightPlace, look: StairLook, kitStep?: number): Flight | null {
  const [a, b] = f.top;
  const mid: Vec = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const line: Vec[] = [mid, [mid[0] + f.down[0] * f.length, mid[1] + f.down[1] * f.length]];
  const shape = keptFlightShape(line, width, stepOf(look, kitStep), false);
  if (!shape) return null;
  const drop = Math.abs(f.drop);
  return { ...shape, high: f.high, low: f.high - drop, far: 'low', toLevel: null, ...shadeOf(look, drop, null), ...stepShadowOf(look) };
}

// ─── Height part-way ───────────────────────────────────────

/** Whether a point lies inside a flight's footprint. */
export function inFlight(f: Pick<FlightShape, 'footprint'>, x: number, y: number): boolean {
  const poly = f.footprint;
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** How far along a flight's line, from its high end, the nearest point to (x, y) lies, cells. */
export function alongFlight(f: Pick<FlightShape, 'line'>, x: number, y: number): number {
  let best = Infinity;
  let at = 0;
  let s = 0;
  for (let i = 0; i + 1 < f.line.length; i++) {
    const [ax, ay] = f.line[i];
    const [bx, by] = f.line[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    const d = Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
    if (d < best) {
      best = d;
      at = s + Math.sqrt(l2) * t;
    }
    s += Math.sqrt(l2);
  }
  return at;
}

/** The height of a point inside a flight's footprint: between `high` and `low` by how far along it is. Null outside it. */
export function flightHeightAt(f: Flight, x: number, y: number): number | null {
  if (!inFlight(f, x, y)) return null;
  const t = f.length > 0 ? Math.min(1, Math.max(0, alongFlight(f, x, y) / f.length)) : 0;
  return f.high - (f.high - f.low) * t;
}

// ─── The part a level shows ────────────────────────────────

/** Whether step `t` lies inside the stretch `f` shows. */
export function treadShown(f: Pick<Flight, 'shown'>, t: Pick<Tread, 'from' | 'to'>): boolean {
  return !f.shown || (t.from >= f.shown.from - 1e-6 && t.to <= f.shown.to + 1e-6);
}

/** A flight's step edges, high end first: where each step starts, and where the last of each run ends; each with the middle of its cross-section. */
export function stepEdgesAlong(f: Pick<FlightShape, 'treads'>): { s: number; at: Vec }[] {
  const mid = (a: Vec, b: Vec): Vec => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const out: { s: number; at: Vec }[] = [];
  f.treads.forEach((t, i) => {
    out.push({ s: t.from, at: mid(t.corners[0], t.corners[1]) });
    const next = f.treads[i + 1];
    if (!next || Math.abs(next.from - t.to) > 1e-6) out.push({ s: t.to, at: mid(t.corners[3], t.corners[2]) });
  });
  return out;
}

/** The sides worked out for a shown stretch, by the flight's treads (kept with its shape) and the stretch. */
const keptShownSides = new WeakMap<readonly Tread[], Map<string, { left: Vec[]; right: Vec[] }>>();

/**
 * A flight's two sides along just the stretch it shows, high end first: its own sides where it
 * shows all. Without landings, its shown steps' own corners; with them, its sides' points that lie
 * along the stretch, the landings' with them.
 */
export function shownSides(f: Pick<Flight, 'treads' | 'landings' | 'sides' | 'line' | 'shown'>): { left: Vec[]; right: Vec[] } {
  if (!f.shown) return f.sides;
  const { from, to } = f.shown;
  const key = `${from}:${to}`;
  let kept = keptShownSides.get(f.treads);
  const hit = kept?.get(key);
  if (hit) return hit;
  let out: { left: Vec[]; right: Vec[] };
  if (f.landings.length === 0) {
    const steps = f.treads.filter((t) => treadShown(f, t));
    const along = (a: 0 | 1, b: 2 | 3): Vec[] => {
      const pts: Vec[] = [];
      for (const t of steps) for (const p of [t.corners[a], t.corners[b]]) if (pts.length === 0 || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 1e-9) pts.push(p);
      return pts;
    };
    out = { left: along(0, 3), right: along(1, 2) };
  } else {
    const within = (p: Vec) => {
      const s = alongFlight(f, p[0], p[1]);
      return s >= from - 1e-4 && s <= to + 1e-4;
    };
    out = { left: f.sides.left.filter(within), right: f.sides.right.filter(within) };
  }
  if (!kept) {
    kept = new Map();
    keptShownSides.set(f.treads, kept);
  }
  kept.set(key, out);
  return out;
}

/** `f` showing only the stretch `from` to `to` along it (step edges), its outline with it; `f` itself where that is all of it. */
export function withShown(f: Flight, from: number, to: number): Flight {
  if (from <= 1e-6 && to >= f.length - 1e-6) return f;
  const shown = { from, to };
  const { left, right } = shownSides({ ...f, shown });
  return { ...f, shown, shownFootprint: [...left, ...[...right].reverse()] };
}

/** Whether a point lies inside the steps a flight shows. */
export function inShownFlight(f: Pick<Flight, 'footprint' | 'shownFootprint'>, x: number, y: number): boolean {
  return inFlight({ footprint: f.shownFootprint ?? f.footprint }, x, y);
}

/** The stretch of a flight's line it shows, high end first: its whole line where it shows all. */
export function shownLine(f: Pick<Flight, 'line' | 'shown'>): Vec[] {
  if (!f.shown) return f.line;
  const cum = cumulative(f.line);
  const { from, to } = f.shown;
  const out: Vec[] = [pointAt(f.line, cum, from)];
  for (let i = 1; i < f.line.length - 1; i++) if (cum[i] > from && cum[i] < to) out.push(f.line[i]);
  out.push(pointAt(f.line, cum, to));
  return out;
}

/** The default length of a flight between two floors: their height difference, at least MIN_FLOOR_FLIGHT. */
export function floorFlightLength(levels: readonly Level[], fromId: string | undefined, toId: string | undefined): number {
  return Math.max(MIN_FLOOR_FLIGHT, levelRise(levels, fromId, toId));
}

/** The least room a spiral keeps between its inner and outer edges, cells. */
export const SPIRAL_MIN_WIDTH = 0.5;

/**
 * A spiral of stairs dragged from `centre` out to `edge`: the drag's reach is its outer radius and
 * its direction the start; its inner radius is `inner` where the dock sets one, else a third of the
 * outer radius, at least half a cell, and always SPIRAL_MIN_WIDTH inside the outer edge. Its width
 * is what lies between.
 */
export function spiralFromDrag(centre: Vec, edge: Vec, sweep: number, inner?: number): { spiral: StairSpiral; width: number } {
  const outer = Math.max(SPIRAL_MIN_WIDTH, Math.hypot(edge[0] - centre[0], edge[1] - centre[1]));
  const wanted = inner ?? Math.max(0.5, outer / 3);
  const r0 = Math.max(0, Math.min(outer - SPIRAL_MIN_WIDTH, wanted));
  const start = Math.atan2(edge[1] - centre[1], edge[0] - centre[0]) * (180 / Math.PI);
  const turn = Math.min(SPIRAL_SWEEP_MAX, Math.max(SPIRAL_SWEEP_MIN, sweep));
  return { spiral: { cx: centre[0], cy: centre[1], inner: r0, start: Number.isFinite(start) ? start : 0, sweep: turn }, width: outer - r0 };
}
