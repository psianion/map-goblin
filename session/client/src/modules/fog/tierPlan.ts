// The fog mask as a *description* of draws, computed without a GPU and without Clipper.
//
// This is the pure half of the tier compositor. The mask is the frame minus the cleared cells of
// the level shown: the cleared record goes into `mask` as one texel per cell, the feather is
// `mask` blurred into `edge`, and the scrim is a flat black backstop with the cleared cells,
// grown by the band the players' cloud thins across, erased out of it. A seat's own token is painted back over all of that, so a player always sees their own.
//
// No Pixi in here. `tierCompositor.ts` is the executor and holds every Pixi object.

import type { Polygon } from '@dnd/core/src/geometry/GeometryEngine';
import { toBytes, type RegionMask } from '@dnd/mechanics/fog';
import type { Bounds } from './FogRenderer';
import { cellRuns, regionCells, type CellRun } from './fog';

/**
 * The mask's live tier. White, as it has always been.
 *
 * Stated here rather than imported so this module keeps its promise of pulling in no Pixi —
 * `livingFog.ts` owns the shader and imports the renderer. `tierPlan.test.ts` pins the two
 * against each other, which is the only place the equality actually has to hold.
 */
export const MASK_LIVE = 0xffffff;

/**
 * P8 — how far, in cells, every boundary with hidden ground feathers inward.
 *
 * The cloud used to meet the seen ground on a hard line: the shader read hidden texels flat at
 * 0 and floored every shown texel at the memory grey, so the step from hidden to shown was the
 * mask's own edge — the sweep's polygon to the pixel, or the record's cells through a one-cell
 * bilinear tent. The `edge` target is the mask's coverage blurred by this much, and the shader
 * scales the tier by `edgeFeather` of it, so the cover thins from dense to the tier's own mist
 * over this distance instead. Inward only: at the boundary itself the factor is 0, so nothing
 * outside what the geometry shows is ever lifted. Every grown edge (a sweep, a held room) spends
 * it inside the `FOG_FEATHER` band it already carries; a record edge, inside the extra cell the
 * record keeps past the ground. The cost: a region much narrower than twice this stays misty.
 *
 * T8 — this is a Pixi BlurFilter strength (σ = `BLUR_SIGMA_PER_STRENGTH` × it): 0.9 puts the
 * fade from 5 % to 95 % over about 1.5 cells, and the Gaussian is what takes the record's cell
 * staircase out of the edge (`shownAt`).
 */
export const EDGE_FEATHER_CELLS = 0.9;

/** Pixi's 5-tap BlurFilter, all passes together: σ in texels per unit of `strength`. */
export const BLUR_SIGMA_PER_STRENGTH = Math.sqrt(2 * (0.221461 + 4 * 0.153388));

/** Where `edgeFeather` starts: a blurred straight edge reads exactly half here, on the line. */
export const EDGE_FEATHER_FROM = 0.5;

/**
 * The feather factor for a blurred coverage value — the shader's `edgeAt`, written once here so
 * a test can read it. 0 at and outside the boundary, 1 a feather deep, smooth at both ends.
 */
export function edgeFeather(coverage: number): number {
  const t = Math.min(1, Math.max(0, (coverage - EDGE_FEATHER_FROM) / (1 - EDGE_FEATHER_FROM)));
  return t * t * (3 - 2 * t);
}

/**
 * Pass 2 — how far the players' cloud runs each side of the painted line, in cells per unit of
 * the look's Edge softness (`fade`): full strength this far inside the fog, gone this far inside
 * the clear ground, half strength on the line itself. 0.75 a side at the default 2.
 */
export const EDGE_BAND_PER_FADE = 0.375;

/** The band's half width for a look's `fade`, in cells. */
export const edgeBand = (fade: number): number => EDGE_BAND_PER_FADE * fade;

/** Pass 2 — the most the cloud's edge wanders off the painted line, either way, in cells. */
export const EDGE_WANDER = 0.2;

/** The smallest blur the soft copy gets, as a Gaussian σ in cells: enough to round a cell's corner. */
const EDGE_MIN_SIGMA = 0.1;

/**
 * The soft copy's blur for a look (the player seat's `maskSoft`, the mask's red channel blurred):
 * a BlurFilter strength in cells. The cell texture through the linear sampler is already a ramp
 * a cell wide (variance 1/12), so the blur adds what takes the whole to a Gaussian of half the
 * band, and no less than `EDGE_MIN_SIGMA`.
 */
export function edgeBlurCells(fade: number): number {
  const sigma = edgeBand(fade) / 2;
  return Math.sqrt(Math.max(sigma * sigma - 1 / 12, EDGE_MIN_SIGMA ** 2)) / BLUR_SIGMA_PER_STRENGTH;
}

/**
 * The soft copy across a straight painted edge, `x` cells past it into the clear ground: the cell
 * texture's one-cell linear ramp through the blur's Gaussian. 0.5 on the line, by symmetry.
 */
export function edgeProfile(x: number, fade: number): number {
  const sigma = edgeBlurCells(fade) * BLUR_SIGMA_PER_STRENGTH;
  const STEPS = 200;
  let sum = 0;
  let weight = 0;
  for (let i = 0; i <= STEPS; i++) {
    const t = -4 * sigma + (8 * sigma * i) / STEPS;
    const w = Math.exp(-(t * t) / (2 * sigma * sigma));
    sum += w * Math.min(1, Math.max(0, x - t + 0.5));
    weight += w;
  }
  return sum / weight;
}

/** The soft-copy values at the band's two ends, for a look's `fade`: the shader's `uEdgeRamp`. */
export function edgeRampEnds(fade: number): [number, number] {
  const lo = edgeProfile(-edgeBand(fade), fade);
  return [lo, 1 - lo];
}

/**
 * Pass 2 — how clear a point reads on the player's seat, 0 under full cloud to 1 clear, from the
 * soft copy there: the band's ends stretched to 0 and 1. The shader's one-tier `maskAt`.
 */
export function edgeShown(soft: number, ends: readonly [number, number]): number {
  return Math.min(1, Math.max(0, (soft - ends[0]) / (ends[1] - ends[0])));
}

/**
 * Pass 2 — how far the cloud's own density pushes the cut about inside the band, so it thins out
 * as wisps and not as a blurred line. Under a half, so the cover still only falls as ground clears.
 */
export const EDGE_WISP = 0.45;

/**
 * Pass 2 — the players' cloud over a point that reads `shown` clear (`edgeShown`, after the
 * wander) where the cloud's density is `den`: full at 0, gone at 1, and the density's push fading
 * to nothing at both ends. The shader's one-tier cover.
 */
export function edgeCover(shown: number, den: number): number {
  const e = shown + (den - 0.5) * EDGE_WISP * 4 * shown * (1 - shown);
  const t = Math.min(1, Math.max(0, e));
  return 1 - t * t * (3 - 2 * t);
}

/** T13 — how far past the token's own edge its clearing fades out, in cells (5–95 % over ~1.5). */
export const OWN_CLEAR_FEATHER = 2;

/** T13 — one of the seat's own tokens as the shader clears it: clear to `inner`, gone by `outer`. */
export interface OwnClearing {
  x: number;
  y: number;
  inner: number;
  outer: number;
}

/** T13 — a token footprint (§2.8) as its round clearing, centred on the footprint. */
export function ownClearing(footprint: Polygon): OwnClearing {
  const xs = footprint.map((p) => p[0]);
  const ys = footprint.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const inner = Math.max(maxX - minX, maxY - minY) / 2;
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, inner, outer: inner + OWN_CLEAR_FEATHER };
}

/**
 * T13 — how clear the seat's own tokens leave a point: 1 over the token, easing to 0 at `outer`.
 * The shader's `ownAt`, taken after the coastline warp, so the clearing stays on the token.
 */
export function ownClearAt(x: number, y: number, own: readonly OwnClearing[]): number {
  let best = 0;
  for (const o of own) {
    const t = Math.min(1, Math.max(0, (Math.hypot(x - o.x, y - o.y) - o.inner) / Math.max(o.outer - o.inner, 1e-3)));
    best = Math.max(best, 1 - t * t * (3 - 2 * t));
  }
  return best;
}

/**
 * T13 — the ground a clearing may show, as a polygon round its outer circle (circumscribed, so
 * it covers the whole disc): the scrim's hole under it.
 */
export function ownDisc(o: OwnClearing, sides = 32): Polygon {
  const r = o.outer / Math.cos(Math.PI / sides);
  return Array.from({ length: sides }, (_, i) => {
    const a = (2 * Math.PI * i) / sides;
    return [o.x + r * Math.cos(a), o.y + r * Math.sin(a)] as [number, number];
  });
}

/**
 * T6 — how many passes a mask blur of `strength` texels needs to come out a gradient.
 *
 * Pixi 8's BlurFilter samples five taps per pass, the first pass `strength / 1.15` texels
 * apart and each later one half the last. A hard edge through it is a staircase whose treads
 * are the last pass's spacing: P8's feather (24 texels at three passes) stepped every five
 * texels, which read as low-res pixels, and the coastline warp slid the steps about. Enough
 * passes to bring the last spacing under one texel leave the linear sampler a ramp. Paid per
 * mask rebuild, never per frame.
 */
export function blurPasses(strength: number): number {
  let sum = 1;
  for (let passes = 1; passes < 8; passes++) {
    if (strength / Math.sqrt(sum) / 2 ** (passes - 1) <= 1) return passes;
    sum += 4 ** -passes;
  }
  return 8;
}

/** T6 — how far past the map's edge its shadow on the cloud reaches, in cells. */
export const FRAME_SHADOW_CELLS = 1.25;

/** T6 — how far the cloud right against the edge is pulled toward its shaded base. */
export const FRAME_SHADOW_DEPTH = 0.5;

/**
 * T6 — the map's shadow on the cloud at a point: 0 anywhere on the map, `FRAME_SHADOW_DEPTH`
 * on its edge, easing out to 0 at `FRAME_SHADOW_CELLS` past it (rounded at the corners). The
 * shader's `frameShadow`, written once here so a test can read it.
 */
export function frameShadow(x: number, y: number, frame: Bounds): number {
  const dx = Math.max(frame.minX - x, x - frame.maxX, 0);
  const dy = Math.max(frame.minY - y, y - frame.maxY, 0);
  const d = Math.hypot(dx, dy);
  if (d <= 0) return 0;
  const t = 1 - Math.min(1, d / FRAME_SHADOW_CELLS);
  return FRAME_SHADOW_DEPTH * t * t;
}

/** How far inside the map's frame the torch glow eases out, in cells. */
export const GLOW_FRAME_CELLS = 0.5;

/**
 * How much of the torch glow a point of the cloud takes: `here` is how clear the ground reads
 * there (`edgeShown`) and `own` the seat's own clearing. None on the painted line and past it, so
 * the cloud over ground the party has not explored keeps the fog's own colour, and whole where the
 * ground reads clear. Eased out over the last `GLOW_FRAME_CELLS` inside the frame, so the glow does
 * not end on a line there. The shader's weight on `glow`.
 */
export function glowWeight(here: number, own: number, x: number, y: number, frame: Bounds | null): number {
  const clear = Math.min(1, Math.max(0, 2 * Math.max(here, own) - 1));
  if (!frame) return clear;
  const d = Math.min(x - frame.minX, frame.maxX - x, y - frame.minY, frame.maxY - y);
  return clear * Math.min(1, Math.max(0, d / GLOW_FRAME_CELLS));
}

/**
 * T6 — where the shader reads the tier for a point: held on the map, `inset` in from its edge.
 * Neither the bilinear tap nor the coastline warp can then pull the void past the frame in
 * over the map; the cover past the edge is the shader's own hard cut instead. The shader's
 * `onMapSample`.
 */
export function onMapSample(x: number, y: number, frame: Bounds, inset: number): [number, number] {
  return [
    Math.min(frame.maxX - inset, Math.max(frame.minX + inset, x)),
    Math.min(frame.maxY - inset, Math.max(frame.minY + inset, y)),
  ];
}

/**
 * A wall's or a cave's rock band as the engine draws it: its centre line, and how far its face
 * lies either side of that line, in cells (`wallBands.ts` names where each comes from).
 */
export interface WallBand {
  points: readonly (readonly [number, number])[];
  closed: boolean;
  half: number;
  /**
   * A prop that blocks light and sight: `points` is the ring it blocks along, cut filled and whole
   * once one of the `reach` cells is cleared, and `half` is unused.
   */
  filled?: boolean;
  /** The world cells, `[col, row]`, whose clearing discovers a filled shape. */
  reach?: readonly (readonly [number, number])[];
  /** A filled shape's centre, in cells: its reach is counted on this side of walls (`wallBands.ts`). */
  at?: readonly [number, number];
  /**
   * A pack kit's rock, laid along a line that wanders off the floor's edge: found from
   * `ROCK_FIND` further than its own half width.
   */
  rock?: boolean;
}

/** Part 1 — how far in from a discovered wall's edge the cut runs from none to whole, in cells. */
export const WALL_RAMP_CELLS = 0.1;

/**
 * The blur the wall cut is drawn with, a BlurFilter strength in cells: through `wallCut`, a
 * Gaussian's edge takes the cut from 5 % to 95 % over 1.35 σ, which is `WALL_RAMP_CELLS`.
 */
export const WALL_BLUR_CELLS = WALL_RAMP_CELLS / 1.35 / BLUR_SIGMA_PER_STRENGTH;

/** Where the wall cut starts: the blurred band reads half on its own edge. */
export const WALL_CUT_FROM = 0.5;

/**
 * Part 1 — how much of the cloud a discovered wall takes away at a point, from the blurred band
 * there: none on and outside the band's edge, all of it a ramp in. The shader's `wallAt`. Inward
 * only, so the ground beyond the wall keeps the cloud it has.
 */
export function wallCut(coverage: number): number {
  const t = Math.min(1, Math.max(0, (coverage - WALL_CUT_FROM) / (1 - WALL_CUT_FROM)));
  return t * t * (3 - 2 * t);
}

/**
 * A closed ring moved `d` in from every edge (its vertices where the moved edges meet, held to
 * three times `d` from the vertex at a sharp corner). A target fills the texels whose centres are
 * inside what it is drawn, so a shape drawn half a texel in never fills past its own edge.
 */
export function insetRing(ring: readonly (readonly [number, number])[], d: number): [number, number][] {
  const n = ring.length;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = [ring[i]!, ring[(i + 1) % n]!];
    area += a[0] * b[1] - b[0] * a[1];
  }
  // The inward normal of the edge from `a` to `b`: left of travel on a ring wound with positive area.
  const side = area > 0 ? 1 : -1;
  const normal = (a: readonly [number, number], b: readonly [number, number]): [number, number] => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(-(b[1] - a[1]) / len) * side, ((b[0] - a[0]) / len) * side];
  };
  return ring.map((p, i) => {
    const [n0, n1] = [normal(ring[(i + n - 1) % n]!, p), normal(p, ring[(i + 1) % n]!)];
    const [bx, by] = [n0[0] + n1[0], n0[1] + n1[1]];
    const cos = (bx * n0[0] + by * n0[1]) / (Math.hypot(bx, by) || 1);
    // Along the two normals' bisector, as far as puts both moved edges through the point.
    const reach = Math.min(d / Math.max(cos, 1e-6), 3 * d);
    const len = Math.hypot(bx, by) || 1;
    return [p[0] + (bx / len) * reach, p[1] + (by / len) * reach];
  });
}

/**
 * Part 1 — how much further than its half width a kit's rock is found from, in cells. A cell is
 * cleared only when its centre is seen, so where a cave's edge runs through a cell whose centre is
 * in the rock, the nearest cleared square lies up to this far short of the rock's own line.
 */
export const ROCK_FIND = 0.5;

/**
 * Part 1 — how far straight across a built wall's line, either side, a cleared cell finds it, in
 * cells. Where the line runs through cell centres (a floor's outer edge at x.5), the cells it runs
 * through are not cleared, so the nearest cleared square lies half a cell short of it. Probed
 * across a stretch's middle only, so no more of the wall along it, nor of a wall standing behind
 * it, is found; a hair over half, so a line at x.5 reaches the cell before the boundary.
 */
export const WALL_ACROSS = 0.5 + 1e-6;

/** Part 1 — how long a stretch of band is when asking whether a cleared cell touches it, in cells. */
export const WALL_STRETCH = 0.5;

/** How far the segment `a`→`b` comes to the cell square at (`x`, `y`), one cell a side. */
function cellDistance(x: number, y: number, a: readonly [number, number], b: readonly [number, number]): number {
  // Clipped against the square (Liang–Barsky): any part inside is no distance at all.
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  let [t0, t1] = [0, 1];
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    return t0 <= t1;
  };
  if (clip(-dx, a[0] - x) && clip(dx, x + 1 - a[0]) && clip(-dy, a[1] - y) && clip(dy, y + 1 - a[1])) return 0;
  const toSquare = (p: readonly [number, number]): number =>
    Math.hypot(Math.max(x - p[0], 0, p[0] - x - 1), Math.max(y - p[1], 0, p[1] - y - 1));
  const l2 = dx * dx + dy * dy;
  const toSegment = (px: number, py: number): number => {
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2));
    return Math.hypot(px - (a[0] + dx * t), py - (a[1] + dy * t));
  };
  return Math.min(toSquare(a), toSquare(b), toSegment(x, y), toSegment(x + 1, y), toSegment(x, y + 1), toSegment(x + 1, y + 1));
}

/**
 * Part 1 — the stretches of `walls` a cleared cell touches, from either side: each band cut into
 * stretches of at most `WALL_STRETCH`, a stretch kept when a cleared cell's square comes within
 * the band's half width of it (`ROCK_FIND` more for a kit's rock) or, for a built wall, when the
 * cell `WALL_ACROSS` straight across the stretch's middle is cleared, and the kept stretches joined
 * back into runs. Where a built wall turns, the two stretches meeting there are kept when the next
 * one along on both sides is: on half-square lines a room's inside corner lies further than the
 * half width from any cleared square. A ring kept whole
 * stays a ring. A sight-blocking prop's shape is kept whole once a cell of its reach is cleared.
 */
export function discoveredWalls(walls: readonly WallBand[], cleared: RegionMask | undefined): WallBand[] {
  if (walls.length === 0 || !cleared || cleared.cols <= 0 || cleared.rows <= 0) return [];
  const bytes = toBytes(cleared.bits);
  const { minX, minY, cols, rows } = cleared;
  const clear = (col: number, row: number): boolean => {
    if (col < 0 || row < 0 || col >= cols || row >= rows) return false;
    const bit = row * cols + col;
    return (bytes[bit >>> 3]! & (1 << (bit & 7))) !== 0;
  };
  const touched = (a: readonly [number, number], b: readonly [number, number], half: number): boolean => {
    const [c0, c1] = [Math.floor(Math.min(a[0], b[0]) - half - minX), Math.floor(Math.max(a[0], b[0]) + half - minX)];
    const [r0, r1] = [Math.floor(Math.min(a[1], b[1]) - half - minY), Math.floor(Math.max(a[1], b[1]) + half - minY)];
    for (let row = Math.max(0, r0); row <= Math.min(rows - 1, r1); row++) {
      for (let col = Math.max(0, c0); col <= Math.min(cols - 1, c1); col++) {
        if (clear(col, row) && cellDistance(minX + col, minY + row, a, b) <= half) return true;
      }
    }
    return false;
  };
  // The cell straight across the stretch's middle, on either side of its line.
  const across = (a: readonly [number, number], b: readonly [number, number]): boolean => {
    const [mx, my] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [nx, ny] = [(-(b[1] - a[1]) / len) * WALL_ACROSS, ((b[0] - a[0]) / len) * WALL_ACROSS];
    return clear(Math.floor(mx + nx - minX), Math.floor(my + ny - minY)) || clear(Math.floor(mx - nx - minX), Math.floor(my - ny - minY));
  };
  const out: WallBand[] = [];
  for (const wall of walls) {
    const n = wall.points.length;
    if (wall.filled) {
      if (n >= 3 && wall.reach?.some(([col, row]) => clear(Math.floor(col + 0.5 - minX), Math.floor(row + 0.5 - minY)))) out.push(wall);
      continue;
    }
    if (n < 2 || !(wall.half > 0)) continue;
    // The band's stretches in order, each with whether it is touched.
    const stretches: { a: readonly [number, number]; b: readonly [number, number]; seen: boolean }[] = [];
    const edges = wall.closed ? n : n - 1;
    // Where each edge's stretches start in the list, and the list's end.
    const starts: number[] = [];
    for (let i = 0; i < edges; i++) {
      starts.push(stretches.length);
      const [p, q] = [wall.points[i]!, wall.points[(i + 1) % n]!];
      const k = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / WALL_STRETCH));
      for (let j = 0; j < k; j++) {
        const a: [number, number] = j === 0 ? [p[0], p[1]] : [p[0] + ((q[0] - p[0]) * j) / k, p[1] + ((q[1] - p[1]) * j) / k];
        const b: [number, number] = j === k - 1 ? [q[0], q[1]] : [p[0] + ((q[0] - p[0]) * (j + 1)) / k, p[1] + ((q[1] - p[1]) * (j + 1)) / k];
        stretches.push({ a, b, seen: wall.rock ? touched(a, b, wall.half + ROCK_FIND) : touched(a, b, wall.half) || across(a, b) });
      }
    }
    starts.push(stretches.length);
    if (!wall.rock) {
      const corners: number[] = [];
      for (let i = wall.closed ? 0 : 1; i < edges; i++) {
        const before = (i + edges - 1) % edges;
        const [end, start] = [starts[before + 1]! - 1, starts[i]!];
        if (end - starts[before]! < 1 || starts[i + 1]! - start < 2) continue;
        if (stretches[end]!.seen || stretches[start]!.seen || !stretches[end - 1]!.seen || !stretches[start + 1]!.seen) continue;
        const [p, at, q] = [wall.points[before]!, wall.points[i]!, wall.points[(i + 1) % n]!];
        const [ux, uy, vx, vy] = [at[0] - p[0], at[1] - p[1], q[0] - at[0], q[1] - at[1]];
        // A point on a straight run is no turn.
        if (Math.abs(ux * vy - uy * vx) > 1e-6 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) corners.push(end, start);
      }
      for (const i of corners) stretches[i]!.seen = true;
    }
    if (stretches.every((s) => s.seen)) {
      out.push(wall);
      continue;
    }
    // A ring is walked from a stretch that follows an untouched one, so no run is split at its seam.
    const from = wall.closed ? stretches.findIndex((s, i) => s.seen && !stretches[(i + stretches.length - 1) % stretches.length]!.seen) : 0;
    if (from < 0) continue;
    let run: (readonly [number, number])[] = [];
    for (let i = 0; i < stretches.length; i++) {
      const s = stretches[(from + i) % stretches.length]!;
      if (s.seen) {
        if (run.length === 0) run.push(s.a);
        run.push(s.b);
      } else if (run.length > 0) {
        out.push({ points: run, closed: false, half: wall.half });
        run = [];
      }
    }
    if (run.length > 0) out.push({ points: run, closed: false, half: wall.half });
  }
  return out;
}

/** How many walks go in across each edge of a square a found wall runs through (`wallCutBack`). */
export const CUT_BACK_WALKS = 8;

/** How near a square's edge a line counts as lying on it, in cells. */
const ON_EDGE = 1e-6;

/** Whether the segment `a`→`b` runs through the inside of the cell square at (`x`, `y`), not along its edge. */
function runsThrough(x: number, y: number, a: readonly [number, number], b: readonly [number, number]): boolean {
  let t0 = 0;
  let t1 = 1;
  for (let axis = 0; axis < 2; axis++) {
    const lo = (axis === 0 ? x : y) + ON_EDGE;
    const hi = lo + 1 - 2 * ON_EDGE;
    const d = b[axis]! - a[axis]!;
    if (d === 0) {
      if (a[axis]! <= lo || a[axis]! >= hi) return false;
      continue;
    }
    const u = (lo - a[axis]!) / d;
    const v = (hi - a[axis]!) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
  }
  return t1 > t0;
}

/** One edge of a wall's line or a prop's ring, in cells of the record's grid. */
interface Segment {
  a: readonly [number, number];
  b: readonly [number, number];
  prop: boolean;
}

/** Hands every edge of a band to `visit`, once for each cell of the grid it runs in or along the edge of. */
function eachCell(wall: WallBand, { minX, minY, cols, rows }: RegionMask, visit: (col: number, row: number, s: Segment) => void): void {
  const n = wall.points.length;
  if (n < 2 || !(wall.filled || wall.half > 0)) return;
  const edges = wall.closed ? n : n - 1;
  for (let i = 0; i < edges; i++) {
    const p = wall.points[i]!;
    const q = wall.points[(i + 1) % n]!;
    const s: Segment = { a: [p[0] - minX, p[1] - minY], b: [q[0] - minX, q[1] - minY], prop: wall.filled === true };
    const c0 = Math.max(0, Math.floor(Math.min(s.a[0], s.b[0]) - ON_EDGE));
    const c1 = Math.min(cols - 1, Math.floor(Math.max(s.a[0], s.b[0]) + ON_EDGE));
    const r0 = Math.max(0, Math.floor(Math.min(s.a[1], s.b[1]) - ON_EDGE));
    const r1 = Math.min(rows - 1, Math.floor(Math.max(s.a[1], s.b[1]) + ON_EDGE));
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) visit(col, row, s);
  }
}

/** Whether two records lie on the same grid. */
const sameGrid = (a: RegionMask, b: RegionMask): boolean => a.minX === b.minX && a.minY === b.minY && a.cols === b.cols && a.rows === b.rows;

let lastNear: { walls: readonly WallBand[]; grid: RegionMask; near: Map<number, Segment[]> } | null = null;

/**
 * The level's wall segments in or on the edge of each cell of the grid. Kept until the walls or
 * the grid are others: what is cleared does not come into it.
 */
function segmentsByCell(walls: readonly WallBand[], grid: RegionMask): Map<number, Segment[]> {
  if (lastNear && lastNear.walls === walls && sameGrid(lastNear.grid, grid)) return lastNear.near;
  const near = new Map<number, Segment[]>();
  for (const wall of walls) {
    eachCell(wall, grid, (col, row, s) => {
      const list = near.get(row * grid.cols + col);
      if (list) list.push(s);
      else near.set(row * grid.cols + col, [s]);
    });
  }
  lastNear = { walls, grid: { ...grid }, near };
  return near;
}

/**
 * The ground to draw clear between the cleared cells and the found walls beside them, as
 * rectangles. A cell is cleared only when its centre is seen, so where a wall's line runs through
 * a cell, the part of the room on the near side of it stays in the record's fog: a band of cloud
 * along the inside of the wall. The record keeps it; only the drawing is cut back.
 *
 * Each uncleared cell a found wall's line runs through is walked into, square to its edge, from
 * the middle of every cleared cell beside it, up to the first wall line of the level, found or
 * not, or the first sight-blocking prop. Never past the line: the wall's own body is cut out of the
 * cloud on its own shape (`wallCut`), and the cloud at its outer face stays whole. A walk that meets
 * no wall runs along one, and past the last cleared cell that is ground nobody has seen: it opens
 * only what such a walk from another side reaches too. Where a wall runs through the cleared cell
 * a walk starts in, along the walk, the cell is seen from one side of it only, so the walk counts
 * when the next cell on its own side of that wall is cleared.
 *
 * Then once more, from the opened part of each such cell into the next cell a wall runs through:
 * a room's inside corner, which no cleared cell lies beside.
 *
 * The record's texel reads half on a cleared cell's edge, so what opens runs on to the middle of
 * every cleared cell it meets, or the join would draw as a line of cloud.
 */
export function wallCutBack(found: readonly WallBand[], walls: readonly WallBand[], cleared: RegionMask | undefined): Polygon[] {
  if (found.length === 0 || !cleared || cleared.cols <= 0 || cleared.rows <= 0) return [];
  const bytes = toBytes(cleared.bits);
  const { minX, minY, cols, rows } = cleared;
  const inGrid = (col: number, row: number): boolean => col >= 0 && row >= 0 && col < cols && row < rows;
  const clear = (col: number, row: number): boolean => {
    if (!inGrid(col, row)) return false;
    const bit = row * cols + col;
    return (bytes[bit >>> 3]! & (1 << (bit & 7))) !== 0;
  };
  // Everything below is in cells of the grid.
  const cut = new Set<number>();
  for (const wall of found) {
    if (wall.filled) continue;
    eachCell(wall, cleared, (col, row, s) => {
      const key = row * cols + col;
      if (!cut.has(key) && !clear(col, row) && runsThrough(col, row, s.a, s.b)) cut.add(key);
    });
  }
  if (cut.size === 0) return [];
  const near = segmentsByCell(walls, cleared);
  const segments = (col: number, row: number): readonly Segment[] => near.get(row * cols + col) ?? [];

  /** A way into a cell: along x or y (`axis`), towards more or less of it (`dir`). */
  interface Way {
    axis: 0 | 1;
    dir: 1 | -1;
  }
  const WAYS: readonly Way[] = [
    { axis: 0, dir: 1 },
    { axis: 0, dir: -1 },
    { axis: 1, dir: 1 },
    { axis: 1, dir: -1 },
  ];
  /** The walk at `mid` across an edge, from `from` past it: how deep the nearest line lies over the walk's width, or null for none in the cell. */
  const walk = (list: readonly Segment[], { axis, dir }: Way, edge: number, lo: number, hi: number, from: number): number | null => {
    const across = 1 - axis;
    const mid = (lo + hi) / 2;
    let stop: number | null = null;
    for (const { a, b } of list) {
      const ua = a[across]!;
      const ub = b[across]!;
      const least = Math.min(ua, ub);
      const most = Math.max(ua, ub);
      if (least === most || mid < least || mid > most) continue;
      const depth = (u: number): number => (a[axis] + ((u - ua) / (ub - ua)) * (b[axis] - a[axis]) - edge) * dir;
      const met = depth(mid);
      if (met < from - ON_EDGE || met > 1 + ON_EDGE) continue;
      const nearest = Math.min(depth(Math.max(lo, least)), depth(Math.min(hi, most)));
      if (stop === null || nearest < stop) stop = nearest;
    }
    return stop === null ? null : Math.min(1, stop);
  };
  /** The walls that run through a cleared cell along the walks out of it. */
  const alongside = (col: number, row: number, { axis }: Way): Segment[] =>
    segments(col, row).filter(
      ({ a, b, prop }) => !prop && Math.abs(b[axis] - a[axis]) >= Math.abs(b[1 - axis]! - a[1 - axis]!) && runsThrough(col, row, a, b),
    );
  /** Whether the cleared cell at (`col`, `row`) is seen where a walk out of it at `mid` starts, on its side of the walls `beside` it. */
  const lends = (col: number, row: number, { axis }: Way, mid: number, beside: readonly Segment[]): boolean =>
    beside.every(({ a, b }) => {
      const across = 1 - axis;
      const t = Math.min(1, Math.max(0, ((axis === 0 ? col : row) + 0.5 - a[axis]) / (b[axis] - a[axis])));
      const side = Math.sign(mid - (a[across]! + t * (b[across]! - a[across]!)));
      return side !== 0 && (axis === 0 ? clear(col, row + side) : clear(col + side, row));
    });
  /** How many walks the edge from `base` needs: one where every line lies straight across the whole of it, or off it. */
  const walksOver = (list: readonly Segment[], { axis }: Way, base: number): number => {
    const across = 1 - axis;
    for (const { a, b } of list) {
      const least = Math.min(a[across]!, b[across]!);
      const most = Math.max(a[across]!, b[across]!);
      if (least === most || most <= base || least >= base + 1) continue;
      if (a[axis] !== b[axis] || least > base || most < base + 1) return CUT_BACK_WALKS;
    }
    return 1;
  };

  /** What opens inside each cell, per round. */
  const first = new Map<number, Bounds[]>();
  const second = new Map<number, Bounds[]>();
  const open = (into: Map<number, Bounds[]>, key: number, rect: Bounds): void => {
    const list = into.get(key);
    const last = list?.[list.length - 1];
    // Neighbouring walks as deep as each other are one rectangle.
    if (last && last.minX === rect.minX && last.maxX === rect.maxX && last.maxY === rect.minY) last.maxY = rect.maxY;
    else if (last && last.minY === rect.minY && last.maxY === rect.maxY && last.maxX === rect.minX) last.maxX = rect.maxX;
    else if (list) list.push(rect);
    else into.set(key, [rect]);
  };
  /** The rectangle a walk over `lo`–`hi` opens, `depth` in from the edge. */
  const walked = ({ axis, dir }: Way, edge: number, lo: number, hi: number, depth: number): Bounds => {
    const [from, to] = dir > 0 ? [edge, edge + depth] : [edge - depth, edge];
    return axis === 0 ? { minX: from, minY: lo, maxX: to, maxY: hi } : { minX: lo, minY: from, maxX: hi, maxY: to };
  };
  const edgeOf = (col: number, row: number, { axis, dir }: Way): number => (axis === 0 ? col : row) + (dir > 0 ? 0 : 1);

  const keys = [...cut].sort((p, q) => p - q);
  for (const key of keys) {
    const [col, row] = [key % cols, Math.floor(key / cols)];
    // The walks that met no wall, by the way they came in.
    const free = WAYS.map((way) => {
      const met = new Array<boolean>(CUT_BACK_WALKS).fill(false);
      const [c, r] = way.axis === 0 ? [col - way.dir, row] : [col, row - way.dir];
      if (!clear(c, r)) return met;
      const list = [...segments(c, r), ...segments(col, row)];
      const edge = edgeOf(col, row, way);
      const base = way.axis === 0 ? row : col;
      const beside = alongside(c, r, way);
      const walks = beside.length > 0 ? CUT_BACK_WALKS : walksOver(list, way, base);
      for (let i = 0; i < walks; i++) {
        const lo = base + i / walks;
        const hi = base + (i + 1) / walks;
        if (!lends(c, r, way, (lo + hi) / 2, beside)) continue;
        const depth = walk(list, way, edge, lo, hi, -0.5);
        if (depth === null) met.fill(true, walks === 1 ? 0 : i, walks === 1 ? CUT_BACK_WALKS : i + 1);
        else if (depth > ON_EDGE) open(first, key, walked(way, edge, lo, hi, depth));
      }
      return met;
    });
    if (free.filter((met) => met.includes(true)).length < 2) continue;
    const spans = (on: (i: number) => boolean): [number, number][] =>
      cellRuns({ col: 0, row: 0, cols: CUT_BACK_WALKS, rows: 1 }, on).map(([i, , n]) => [i / CUT_BACK_WALKS, (i + n) / CUT_BACK_WALKS]);
    const [west, east, north, south] = free as [boolean[], boolean[], boolean[], boolean[]];
    const whole: [number, number][] = [[0, 1]];
    for (const [xs, ys] of [
      [spans((i) => north[i]! || south[i]!), spans((i) => west[i]! || east[i]!)],
      [whole, spans((i) => west[i]! && east[i]!)],
      [spans((i) => north[i]! && south[i]!), whole],
    ] as const) {
      for (const [x0, x1] of xs) for (const [y0, y1] of ys) open(first, key, { minX: col + x0, minY: row + y0, maxX: col + x1, maxY: row + y1 });
    }
  }
  for (const [key, rects] of first) {
    for (const way of WAYS) {
      const [col, row] = way.axis === 0 ? [(key % cols) + way.dir, Math.floor(key / cols)] : [key % cols, Math.floor(key / cols) + way.dir];
      if (!inGrid(col, row) || clear(col, row)) continue;
      const edge = edgeOf(col, row, way);
      const reaching = rects.filter((r) => Math.abs((way.axis === 0 ? (way.dir > 0 ? r.maxX : r.minX) : way.dir > 0 ? r.maxY : r.minY) - edge) <= ON_EDGE);
      if (reaching.length === 0) continue;
      const list = segments(col, row);
      if (!list.some((s) => !s.prop && runsThrough(col, row, s.a, s.b))) continue;
      const base = way.axis === 0 ? row : col;
      const walks = walksOver(list, way, base);
      for (const rect of reaching) {
        const from = way.axis === 0 ? rect.minY : rect.minX;
        const to = way.axis === 0 ? rect.maxY : rect.maxX;
        for (let i = 0; i < walks; i++) {
          const lo = Math.max(from, base + i / walks);
          const hi = Math.min(to, base + (i + 1) / walks);
          if (hi - lo <= ON_EDGE) continue;
          const depth = walk(list, way, edge, lo, hi, 0);
          if (depth !== null && depth > ON_EDGE) open(second, row * cols + col, walked(way, edge, lo, hi, depth));
        }
      }
    }
  }

  const out: Bounds[] = [];
  const add = (rect: Bounds): void => {
    // A band along a wall is one long rectangle, not one a cell, and a corner walked into from both
    // sides is drawn once.
    for (const o of out) {
      if (o.minX <= rect.minX && o.maxX >= rect.maxX && o.minY <= rect.minY && o.maxY >= rect.maxY) return;
      if (o.minX === rect.minX && o.maxX === rect.maxX && o.maxY === rect.minY) {
        o.maxY = rect.maxY;
        return;
      }
      if (o.minY === rect.minY && o.maxY === rect.maxY && o.maxX === rect.minX) {
        o.maxX = rect.maxX;
        return;
      }
    }
    out.push({ ...rect });
  };
  for (const round of [first, second]) {
    for (const [key, rects] of round) {
      const [col, row] = [key % cols, Math.floor(key / cols)];
      for (const r of rects) {
        const west = r.minX - col <= ON_EDGE && clear(col - 1, row) ? 0.5 : 0;
        const east = col + 1 - r.maxX <= ON_EDGE && clear(col + 1, row) ? 0.5 : 0;
        const north = r.minY - row <= ON_EDGE && clear(col, row - 1) ? 0.5 : 0;
        const south = row + 1 - r.maxY <= ON_EDGE && clear(col, row + 1) ? 0.5 : 0;
        // Each way on its own: together they would reach into the cell across the corner.
        if (west + east > 0 || north + south === 0) add({ ...r, minX: r.minX - west, maxX: r.maxX + east });
        if (north + south > 0) add({ ...r, minY: r.minY - north, maxY: r.maxY + south });
      }
    }
  }
  return out.map((r): Polygon => [
    [minX + r.minX, minY + r.minY],
    [minX + r.maxX, minY + r.minY],
    [minX + r.maxX, minY + r.maxY],
    [minX + r.minX, minY + r.maxY],
  ]);
}

let lastWork: { walls: readonly WallBand[]; cleared: RegionMask; found: WallBand[]; back: Polygon[] } | null = null;

/**
 * The found walls and the cut-back to them, kept from the last plan while the walls are the same
 * array and the record is equal: most rebuilds on a seat are its own token stepping, which touches
 * neither. The walls go by identity, since `levelWallBands` hands out a new array whenever a band
 * changes; the record by value, since the scene makes a new one each time. Both are worked out
 * from these two alone, so nothing else can leave a kept result stale.
 */
function wallWork(walls: readonly WallBand[], cleared: RegionMask | undefined): { found: readonly WallBand[]; back: readonly Polygon[] } {
  if (walls.length === 0 || !cleared) return { found: [], back: [] };
  if (lastWork && lastWork.walls === walls && sameGrid(lastWork.cleared, cleared) && lastWork.cleared.bits === cleared.bits) return lastWork;
  const found = discoveredWalls(walls, cleared);
  lastWork = { walls, cleared: { ...cleared }, found, back: wallCutBack(found, walls, cleared) };
  return lastWork;
}

/** The two native blends P0 proved into a RenderTexture on 8.17. Nothing else is allowed. */
export type Blend = 'normal' | 'erase';

/**
 * The render targets a plan draws into, in the order they must be executed — a target may
 * only ever sample one that comes before it.
 *
 * - `mask`: the texture the cloud shader samples, and the stencil the tokens and doors wear.
 *   Clears *transparent*, so alpha carries shown-ness and an erased texel reads 0 in `.r`.
 * - `edge`: the mask's coverage blurred, for the shader's inward feather.
 * - `wall`: the discovered walls and rock bands, blurred for their cut's ramp (Part 1). The
 *   shader takes them out of the cloud after the feather, where they are, unwarped.
 * - `scrim`: the flat black backstop, with the cleared cells grown by the band erased out of it,
 *   and the discovered walls.
 */
export type TierTarget = 'mask' | 'edge' | 'wall' | 'scrim';

export const TARGET_ORDER: readonly TierTarget[] = ['mask', 'edge', 'wall', 'scrim'];

/**
 * The cleared record as texture bytes: one RGBA texel per cell, opaque white where the bit is
 * set and transparent black where it is not.
 *
 * Premultiplied by construction (both values are fixed points of the multiply), which is what
 * makes the linear upscale correct — a texture with unpremultiplied colour under a transparent
 * texel bleeds that colour into its neighbours.
 *
 * Texel (col, row) is the world square `[minX + col, minX + col + 1] × [minY + row, ...]`, the
 * `cellsCoveredByPolygon` convention, so a brushed cell and a swept cell are the same cell.
 */
export interface CellTexture {
  data: Uint8Array;
  cols: number;
  rows: number;
  minX: number;
  minY: number;
}

export type DrawOp =
  /** Flat colour over a world rect — the cover fills. */
  | { kind: 'rect'; target: TierTarget; rect: Bounds; color: number; blend: Blend }
  /**
   * Polygons filled and, when `grow > 0`, stroked round-joined at `2 * grow` — which is the
   * polygon ⊕ disc(grow).
   */
  | {
      kind: 'polys';
      target: TierTarget;
      polys: readonly Polygon[];
      grow: number;
      color: number;
      blend: Blend;
      /** The stroke alone, no fill: the band within `grow` of each ring. */
      outline?: boolean;
    }
  /**
   * Bands stroked along their lines, each `2 * half` wide with butt ends (a filled one filled
   * instead), and blurred by `blurCells` when it is over 0. The executor draws them half a texel
   * in from their edges (`insetRing`), so no texel past a band's edge is filled.
   */
  | { kind: 'lines'; target: TierTarget; lines: readonly WallBand[]; blurCells: number; color: number; blend: Blend }
  /** The record's cells, linearly upscaled. */
  | {
      kind: 'cells';
      target: TierTarget;
      cells: CellTexture;
      blurCells: number;
      color: number;
      blend: Blend;
    }
  /**
   * One target composited into another over the whole cover. With `featherCells` the source is
   * read as coverage (shown or not) and blurred by that many cells.
   */
  | { kind: 'sprite'; target: TierTarget; source: TierTarget; blend: Blend; featherCells?: number };

export interface DrawPlan {
  /** The world rect every target covers: the frame, grown by `COVER_MARGIN`. Null: no frame. */
  cover: Bounds | null;
  ops: readonly DrawOp[];
  /** How many cells the record clears — `__fogProbe.clearedCells`. */
  cells: number;
  /**
   * The cover past the map's edge (`outsideFrame`), which both blurred copies (`maskSoft` and the
   * `edge` feather) read as shown. The mask itself stays empty there; the blurs only stop fading
   * the cleared ground toward the edge, where the shader cuts the cover hard instead.
   */
  beyond?: readonly Bounds[];
}

/** What the compositor needs to know about a seat's fog. */
export interface TierScene {
  /** The map frame (`fogFrame`). Null ⇒ nothing is drawn. */
  frame: Bounds | null;
  /** The cleared cells of the level shown, on the frame's grid. Absent: nothing cleared. */
  cleared?: RegionMask;
  /** This seat's own tokens' footprints: always clear, whatever the record says. */
  own?: readonly Polygon[];
  /**
   * How far the cloud thins past the painted line into the fog (`edgeBand`): the scrim opens
   * this far round the cleared cells, so nothing black shows through the thinning cloud.
   */
  band?: number;
  /**
   * Part 1 — every wall and rock band of the level shown (`wallBands.ts`): those a cleared cell
   * touches are cut out of the cloud and the scrim.
   */
  walls?: readonly WallBand[];
}

/** How far past the frame the targets reach, in cells: room for the feather to run out. */
export const COVER_MARGIN = 2;

const usable = (polys: readonly Polygon[]): Polygon[] => polys.filter((p) => p.length >= 3);

/**
 * The cover outside the frame, as up to four strips — what the blurs read as shown, so cleared
 * ground running up to the map's edge does not fade toward it.
 */
export function outsideFrame(cover: Bounds, frame: Bounds): Bounds[] {
  return [
    { minX: cover.minX, minY: cover.minY, maxX: cover.maxX, maxY: frame.minY },
    { minX: cover.minX, minY: frame.maxY, maxX: cover.maxX, maxY: cover.maxY },
    { minX: cover.minX, minY: frame.minY, maxX: frame.minX, maxY: frame.maxY },
    { minX: frame.maxX, minY: frame.minY, maxX: cover.maxX, maxY: frame.maxY },
  ].filter((r) => r.maxX > r.minX && r.maxY > r.minY);
}

/**
 * The cover past the map's edge that the blurs read as shown: the strip beside each run of
 * cleared cells along the edge, and a corner square where the corner cell is cleared. The edge
 * cells are carried on outward, so cleared ground running up to the edge does not fade toward it
 * and fogged ground there is not lifted by it.
 */
export function beyondCells(cover: Bounds, cleared: RegionMask | undefined): Bounds[] {
  if (!cleared || cleared.cols <= 0 || cleared.rows <= 0) return [];
  const bytes = toBytes(cleared.bits);
  const { minX, minY, cols, rows } = cleared;
  const [maxX, maxY] = [minX + cols, minY + rows];
  const clear = (col: number, row: number): boolean => {
    const bit = row * cols + col;
    return (bytes[bit >>> 3]! & (1 << (bit & 7))) !== 0;
  };
  const along = (n: number, at: (i: number) => boolean): CellRun[] => cellRuns({ col: 0, row: 0, cols: n, rows: 1 }, (i) => at(i));
  const out: Bounds[] = [
    ...along(cols, (c) => clear(c, 0)).map(([c, , n]) => ({ minX: minX + c, minY: cover.minY, maxX: minX + c + n, maxY: minY })),
    ...along(cols, (c) => clear(c, rows - 1)).map(([c, , n]) => ({ minX: minX + c, minY: maxY, maxX: minX + c + n, maxY: cover.maxY })),
    ...along(rows, (r) => clear(0, r)).map(([r, , n]) => ({ minX: cover.minX, minY: minY + r, maxX: minX, maxY: minY + r + n })),
    ...along(rows, (r) => clear(cols - 1, r)).map(([r, , n]) => ({ minX: maxX, minY: minY + r, maxX: cover.maxX, maxY: minY + r + n })),
  ];
  if (clear(0, 0)) out.push({ minX: cover.minX, minY: cover.minY, maxX: minX, maxY: minY });
  if (clear(cols - 1, 0)) out.push({ minX: maxX, minY: cover.minY, maxX: cover.maxX, maxY: minY });
  if (clear(0, rows - 1)) out.push({ minX: cover.minX, minY: maxY, maxX: minX, maxY: cover.maxY });
  if (clear(cols - 1, rows - 1)) out.push({ minX: maxX, minY: maxY, maxX: cover.maxX, maxY: cover.maxY });
  return out;
}

/**
 * The record's bits, one RGBA texel per cell. Null when there is no record or nothing set in
 * it — an empty record is no draw at all rather than a transparent one.
 */
export function cellTexture(region: RegionMask | undefined): CellTexture | null {
  if (!region || region.cols <= 0 || region.rows <= 0) return null;
  const bytes = toBytes(region.bits);
  const count = region.cols * region.rows;
  const data = new Uint8Array(count * 4);
  let any = false;
  for (let bit = 0; bit < count; bit++) {
    if ((bytes[bit >>> 3] & (1 << (bit & 7))) === 0) continue;
    any = true;
    data.fill(255, bit * 4, bit * 4 + 4);
  }
  return any ? { data, cols: region.cols, rows: region.rows, minX: region.minX, minY: region.minY } : null;
}

/**
 * The whole fog mask, as draws: the cleared cells and the ground between them and the found walls
 * beside them (`wallCutBack`), the seat's own tokens over them, the feather
 * off the finished mask, the walls a cleared cell touches, and the scrim opened over the same
 * cleared cells grown by the band the cloud thins across and over those walls, so the two cannot
 * disagree about where a hole is. A pass that does not run leaves the scrim opaque: fog fails dark.
 */
export function tierPlan(scene: TierScene): DrawPlan {
  const cells = regionCells(scene.cleared);
  const frame = scene.frame;
  if (!frame) return { cover: null, ops: [], cells };
  const cover = {
    minX: frame.minX - COVER_MARGIN,
    minY: frame.minY - COVER_MARGIN,
    maxX: frame.maxX + COVER_MARGIN,
    maxY: frame.maxY + COVER_MARGIN,
  };
  const own = usable(scene.own ?? []);
  const cleared = cellTexture(scene.cleared);
  // Part 1 — the walls a cleared cell touches, and what is drawn clear up to them.
  const { found: walls, back } = wallWork(scene.walls ?? [], scene.cleared);
  const ops: DrawOp[] = [];
  if (cleared) ops.push({ kind: 'cells', target: 'mask', cells: cleared, blurCells: 0, color: MASK_LIVE, blend: 'normal' });
  if (back.length > 0) ops.push({ kind: 'polys', target: 'mask', polys: back, grow: 0, color: MASK_LIVE, blend: 'normal' });
  if (own.length > 0) ops.push({ kind: 'polys', target: 'mask', polys: own, grow: 0, color: MASK_LIVE, blend: 'normal' });
  ops.push({ kind: 'sprite', target: 'edge', source: 'mask', blend: 'normal', featherCells: EDGE_FEATHER_CELLS });
  // …the walls on their own, for the cut after the feather.
  if (walls.length > 0) ops.push({ kind: 'lines', target: 'wall', lines: walls, blurCells: WALL_BLUR_CELLS, color: MASK_LIVE, blend: 'normal' });
  ops.push({ kind: 'rect', target: 'scrim', rect: cover, color: 0x000000, blend: 'normal' });
  if (cleared && scene.cleared) {
    const { minX, minY } = scene.cleared;
    const runs = cellRuns({ col: 0, row: 0, cols: cleared.cols, rows: cleared.rows }, (col, row) => cleared.data[(row * cleared.cols + col) * 4 + 3] === 255);
    const polys = runs.map(([col, row, n]): Polygon => [
      [minX + col, minY + row],
      [minX + col + n, minY + row],
      [minX + col + n, minY + row + 1],
      [minX + col, minY + row + 1],
    ]);
    ops.push({ kind: 'polys', target: 'scrim', polys, grow: scene.band ?? 0, color: MASK_LIVE, blend: 'erase' });
  }
  if (back.length > 0) ops.push({ kind: 'polys', target: 'scrim', polys: back, grow: scene.band ?? 0, color: MASK_LIVE, blend: 'erase' });
  // …and the own clearing's disc, so its feather fades into the map, not into the backstop.
  if (own.length > 0) {
    ops.push({ kind: 'polys', target: 'scrim', polys: own.map((f) => ownDisc(ownClearing(f))), grow: 0, color: MASK_LIVE, blend: 'erase' });
  }
  // …and the discovered walls, to their exact edge: the cloud over that edge is still whole.
  if (walls.length > 0) ops.push({ kind: 'lines', target: 'scrim', lines: walls, blurCells: 0, color: MASK_LIVE, blend: 'erase' });
  return { cover, ops, cells, beyond: beyondCells(cover, scene.cleared) };
}
