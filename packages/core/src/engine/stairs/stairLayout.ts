// A flight of stairs laid out for drawing: one mesh's worth of quads, step by step, from one
// step's picture cut out of its kit's piece. Pure: no Pixi, no catalog.
//
// Each step is sliced so nothing stretches visibly: across into its left side line, its middle
// (repeated once per cell of width, and on a curve cut into more strips so the picture bends
// without a kink) and its right side line. Along it, a kit that says where its front line ends
// (`StairsMeasure.line`) and ships its painted shadow as a strip, a sample a painted row
// (`StairsMeasure.shadow`), is cut
// three ways: the tread (stretched to whatever depth the step has), the front line (always its
// painted depth) and the shadow that line casts on the step below, drawn from the strip as a true
// ramp over the tread, as deep as the step shadow dial says (absent, its painted depth). A kit that
// says neither is cut into its top (stretched) and its lip (painted depth), and has no dial.
//
// The shade is drawn last, over every pass of the art: one quad a step, black at the step's shade
// (white at its lift on a flight rising), never a ramp inside a step: k = (distance from the
// shade's start / the shade's length)^0.85, measured at a point that slides from the first step's
// near edge to the last step's far edge, so the first step stands at the floor's own brightness and
// the last takes it all. A flight going down is darkened by `shade·k`; a rising one's top is
// brightened: an opaque kit's art itself by `0.38·shade·k` (its lines stay dark), a see-through
// kit or ink mixed toward white by `0.3·shade·k`. So every kit, drawn once or twice, and ink shade
// alike, and the floor seen through a step darkens with it. A soft dark ramp one step deep lies on
// the ground past the foot, a true gradient. Landings take the kit's landing piece, tiled a cell at
// a time and cut to the landing's outline.
//
// The start (the end that is not shaded) fades in from the floor over the flight's blend: the art,
// its lines, its shadows and its shade, one true ramp from nothing at the floor's edge, a value a
// vertex. On a curve each step is cut along its depth too, its sides on the line's true curve, so
// its rims are round.
//
// Railings lie along a flight's sides on their own two meshes: the kit's bar (or the picked style's),
// as thick as painted or as set, its art run along the side (its ends at the rail's ends, its middle repeated between), a soft
// shadow on the steps inside it, and a post at each end and each sharp bend. They shade with the
// steps they stand on and never fade.
//
// UVs are shares of the piece's whole tile (0 to 1): the renderer maps them into the texture's
// frame in its shader, so no texture is made per step and the geometry does not wait on the art.

import { alongFlight, shownSides, treadShown, type Flight, type Tread } from '../../shared/flights';

type Vec = [number, number];

/** How far in from a piece's side its painted side line reaches, and how deep a front line is, tile cells. */
export const STEP_LINE = 0.015;
/** Strips each repeat of a step's middle is cut into on a curve. */
export const CURVE_STRIPS = 4;
/** The most of a step's depth its lip may take. */
const LIP_SHARE = 0.8;
/** The shade's curve along the flight. */
const SHADE_POWER = 0.85;
/** How much of the shade a rising flight's top is mixed toward white by (a see-through kit, or ink). */
const LIFT = 0.3;
/** How much of the shade a rising flight's top brightens an opaque kit's art by. */
export const BRIGHTEN = 0.38;
/** The most strips a step on a curve is cut into along its depth, and how long each may be at its longer side, cells. */
export const RIM_STRIPS = 4;
const RIM_CHORD = 0.2;
/** A rail's art at each end, kept at its painted length, cells; the middle between is cut into this many pieces to repeat by. */
const RAIL_CAP = 0.05;
const RAIL_PIECES = 8;
/** The soft shadow a rail casts on the steps inside it: how dark it starts, and how deep it reaches, cells. */
const RAIL_SHADOW_ALPHA = 0.3;
export const RAIL_SHADOW = 0.12;
/** A rail turning more than this at a point, radians, takes a post there. */
const POST_TURN = (20 * Math.PI) / 180;
/** The shortest side a rail is laid along, cells. */
const RAIL_MIN = 0.05;
/** An ink flight's step shadow: how dark it starts at the front line, and how deep it is undialled, cells. */
const INK_SHADOW_ALPHA = 0.35;
const INK_SHADOW_DEPTH = 0.1;
/** The least of a step's depth its tread keeps beside its shadow and line. */
const TREAD_MIN = 0.05;

/** The piece one step's picture is cut from: its tile, its painted steps, and how many it paints. */
export interface StepArt {
  /** The tile's size, cells: the texture covers it whole. */
  tile: [number, number];
  /** The painted steps, cells from the tile's top-left: x0, y0, x1, y1. */
  painted: [number, number, number, number];
  steps: number;
  /** How deep a step's front line and its shadow are, cells as painted. */
  lip: number;
  /** Where the first painted step's front line ends, cells from the painted top. Absent = the kit says not: no shadow dial. */
  line?: number;
  /** The painted shadow, how dark it is from the line's end outward (0 to 1), a sample every `shadowStep` cells. */
  shadow?: number[];
  /** Cells between the shadow's samples: one painted pixel row. */
  shadowStep?: number;
  /** How many times the steps are drawn over each other (`stairPasses`). */
  passes: number;
}

/** A landing piece: its tile and what of it is painted. */
export interface LandingArt {
  tile: [number, number];
  painted: [number, number, number, number];
}

/** A railing piece, the bar or the post: its tile and its painted box, cells from the tile's top-left. */
export interface RailArt {
  tile: [number, number];
  painted: [number, number, number, number];
}

/** Triangles for one mesh: x, y and u, v per vertex, and a shade per vertex. */
export interface StairMeshData {
  positions: number[];
  uvs: number[];
  /**
   * Four per vertex: how far it has faded in (0 nothing, 1 full); on ink how white it is (0 black,
   * 1 white), on art how much brighter (or, below 0, darker) it is drawn; the ink's alpha; and 1
   * where the vertex is ink, not art.
   */
  shades: number[];
  indices: number[];
}

/** A step or landing drawn as an ink outline: with no kit, or a landing with no landing piece. */
export interface InkStep {
  outline: Vec[];
}

export interface StairLayout {
  /** The steps, their shadows and shade, and the ramp at the foot: one mesh over the step's picture. Null with nothing to draw. */
  steps: StairMeshData | null;
  /** The landings, over the landing piece. Null with none, or with no landing piece. */
  landings: StairMeshData | null;
  /** Steps and landings drawn as ink outlines. */
  ink: InkStep[];
  /** The railings' bars and their shadows, over the bar piece. Null with no rail. */
  rails: StairMeshData | null;
  /** The railings' posts, over the post piece. Null with no rail. */
  posts: StairMeshData | null;
}

/** One step's (or landing's) shade: brightness, the white it is mixed toward, and how much brighter an opaque kit's art is drawn. */
export interface StepShade {
  bright: number;
  lift: number;
  up: number;
}

type Shade4 = [number, number, number, number];
const black = (alpha: number): Shade4 => [1, 0, alpha, 1];

/** The stretch of a flight its shade is measured over: the part it shows, its far end at the cut. */
const spanOf = (f: Pick<Flight, 'length' | 'shown'>): { from: number; to: number } => f.shown ?? { from: 0, to: f.length };

/** The shade at `farDistance` cells from the far end of `f` (the cut, where it shows a part). It reaches one step at the least. */
function shadeAt(f: Pick<Flight, 'treads' | 'shade' | 'shadeLength' | 'length' | 'far' | 'shown'>, farDistance: number): StepShade {
  const { from, to } = spanOf(f);
  const length = to - from;
  const reach = Math.max(f.shadeLength * length, length / Math.max(1, f.treads.length));
  const k = reach > 1e-9 ? Math.pow(Math.min(1, Math.max(0, (reach - farDistance) / reach)), SHADE_POWER) : 0;
  return f.far === 'high' ? { bright: 1, lift: LIFT * f.shade * k, up: BRIGHTEN * f.shade * k } : { bright: 1 - f.shade * k, lift: 0, up: 0 };
}

/**
 * Each step's shade, high end first: measured at a point that slides from the first step's near
 * edge (the start's, so it takes none) to the last step's far edge (so it takes it all). Over the
 * part a flight shows (its treads only those), so the step at the cut takes it all.
 */
export function stepShades(f: Pick<Flight, 'treads' | 'shade' | 'shadeLength' | 'length' | 'far' | 'shown'>): StepShade[] {
  const n = f.treads.length;
  const { from, to } = spanOf(f);
  return f.treads.map((t, i) => {
    // Counted from the start: the high end on a flight going down, the low end on one rising.
    const j = f.far === 'low' ? i : n - 1 - i;
    const slide = n > 1 ? j / (n - 1) : 1;
    const [near, far] = f.far === 'low' ? [to - t.from, to - t.to] : [t.to - from, t.from - from];
    return shadeAt(f, near + (far - near) * slide);
  });
}

/** A shade as the ink laid over a step: black at its darkness, or white at its lift. */
const shadeInk = (s: StepShade): Shade4 => (s.lift > 0 ? [1, 1, s.lift, 1] : [1, 0, 1 - s.bright, 1]);

const lerp = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const lerp4 = (a: Shade4, b: Shade4, t: number): Shade4 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3]];
const near = (p: Vec, q: Vec) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9;

/** How far its start has faded in at `s` cells along a flight from its high end: 0 at the start, 1 from the blend's end on. */
export type Fade = (s: number) => number;

/** Where a flight's blend ends, cells from its start: `blend` steps' worth from the end that is not shaded, the whole flight at most. 0 with none. */
export function blendReach(f: Pick<Flight, 'treads' | 'length' | 'far' | 'blend'>): number {
  const n = f.blend ?? 0;
  if (!(n > 0) || f.treads.length === 0) return 0;
  const count = f.treads.length;
  const k = Math.min(count, Math.ceil(n)) - 1;
  const share = n >= count ? 1 : n - k;
  const t = f.far === 'low' ? f.treads[k] : f.treads[count - 1 - k];
  const fromStart = (s: number) => (f.far === 'low' ? s : f.length - s);
  const [a, b] = [fromStart(t.from), fromStart(t.to)];
  return Math.min(f.length, Math.min(a, b) + Math.abs(b - a) * share);
}

/** The fade a flight's blend lays: linear from the start to `blendReach`. */
function fadeOf(f: Flight): { fade: Fade; at: number | null } {
  const reach = blendReach(f);
  if (reach <= 1e-9) return { fade: () => 1, at: null };
  const fromStart = (s: number) => (f.far === 'low' ? s : f.length - s);
  return { fade: (s) => Math.min(1, Math.max(0, fromStart(s) / reach)), at: f.far === 'low' ? reach : f.length - reach };
}

/**
 * Where a flight's steps are cut along and across: each tread's two sides at a share of its depth,
 * on a curve read off the line's true curve (the centre line offset by the step's half-widths, so
 * the rim is round and meets the tread's own corners), else straight between its corners; and the
 * shares along each tread it is cut at (a curve's strips, and the blend's end).
 */
interface TreadGeo {
  /** The tread's left and right side at `b` along (0 its high edge, 1 its low). */
  sides: (ti: number, b: number) => [Vec, Vec];
  /** A point at `a` across (0 its right side, 1 its left) and `b` along. */
  point: (ti: number, a: number, b: number) => Vec;
  /** The shares along tread `ti`, inside 0..1, it is cut at. */
  cuts: (ti: number) => number[];
  /** The shares along tread `ti` a curve's strips end at, 0 and 1 included. */
  strips: (ti: number) => number[];
  fade: Fade;
}

function treadGeo(f: Flight): TreadGeo {
  const { fade, at } = fadeOf(f);
  const curve = f.curve ? curveSides(f) : null;
  const memo = f.treads.map(() => new Map<number, [Vec, Vec]>());
  const sides = (ti: number, b: number): [Vec, Vec] => {
    const m = memo[ti];
    let hit = m.get(b);
    if (!hit) {
      const [hl, hr, lr, ll] = f.treads[ti].corners;
      hit = curve ? curve(f.treads[ti], b) : [lerp(hl, ll, b), lerp(hr, lr, b)];
      m.set(b, hit);
    }
    return hit;
  };
  const stripsOf = f.treads.map((t) => {
    if (!f.curve) return [0, 1];
    const [hl, hr, lr, ll] = t.corners;
    const k = Math.min(RIM_STRIPS, Math.max(1, Math.ceil(Math.max(Math.hypot(ll[0] - hl[0], ll[1] - hl[1]), Math.hypot(lr[0] - hr[0], lr[1] - hr[1])) / RIM_CHORD)));
    return Array.from({ length: k + 1 }, (_, j) => j / k);
  });
  const cutsOf = f.treads.map((t, ti) => {
    const out = stripsOf[ti].slice(1, -1);
    const depth = t.to - t.from;
    if (at !== null && depth > 1e-9) {
      const b = (at - t.from) / depth;
      if (b > 1e-6 && b < 1 - 1e-6 && !out.some((c) => Math.abs(c - b) < 1e-6)) out.push(b);
    }
    return out.sort((x, y) => x - y);
  });
  return {
    sides,
    point: (ti, a, b) => {
      const [l, r] = sides(ti, b);
      return lerp(r, l, a);
    },
    cuts: (ti) => cutsOf[ti],
    strips: (ti) => stripsOf[ti],
    fade,
  };
}

/**
 * A curved flight's tread sides at a share of its depth: on the centre line at that distance,
 * offset along its normal by the tread's half-widths there (read off its corners), the corners
 * themselves met exactly at its two edges. A side whose two corners meet (a pivot) stays there.
 */
function curveSides(f: Flight): (t: Tread, b: number) => [Vec, Vec] {
  const line = f.line;
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const total = cum[cum.length - 1];
  const at = (s: number): Vec => {
    const c = Math.min(total, Math.max(0, s));
    let lo = 1;
    let hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < c) lo = mid + 1;
      else hi = mid;
    }
    const t = (c - cum[lo - 1]) / (cum[lo] - cum[lo - 1] || 1);
    return lerp(line[lo - 1], line[lo], t);
  };
  // The normal as the steps' cross-sections take it: over a chord as long as the flight is half wide.
  const chord = Math.min(f.width / 2, total / 2);
  const leftOf = (s: number): Vec => {
    const a = at(Math.max(0, s - chord));
    const b = at(Math.min(total, s + chord));
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
  };
  const kept = new WeakMap<Tread, (b: number) => [Vec, Vec]>();
  return (t, b) => {
    let side = kept.get(t);
    if (!side) {
      const [hl, hr, lr, ll] = t.corners;
      const [c0, c1] = [at(t.from), at(t.to)];
      const [n0, n1] = [leftOf(t.from), leftOf(t.to)];
      const off = (p: Vec, c: Vec, n: Vec) => (p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1];
      const one = (p0: Vec, p1: Vec): ((b: number) => Vec) => {
        if (near(p0, p1)) return () => p0;
        const [h0, h1] = [off(p0, c0, n0), off(p1, c1, n1)];
        // What the corners lie off the offset curve by, laid in along the depth so they are met exactly.
        const r0: Vec = [p0[0] - (c0[0] + n0[0] * h0), p0[1] - (c0[1] + n0[1] * h0)];
        const r1: Vec = [p1[0] - (c1[0] + n1[0] * h1), p1[1] - (c1[1] + n1[1] * h1)];
        return (b) => {
          if (b <= 0) return p0;
          if (b >= 1) return p1;
          const s = t.from + (t.to - t.from) * b;
          const c = at(s);
          const n = leftOf(s);
          const h = h0 + (h1 - h0) * b;
          return [c[0] + n[0] * h + r0[0] + (r1[0] - r0[0]) * b, c[1] + n[1] * h + r0[1] + (r1[1] - r0[1]) * b];
        };
      };
      const [left, right] = [one(hl, ll), one(hr, lr)];
      side = (b) => [left(b), right(b)];
      kept.set(t, side);
    }
    return side(b);
  };
}

/**
 * A quad over tread `ti`, `a` across and `b0` to `b1` along, its uv and shade given at its two
 * edges along: cut at the tread's cuts, each piece's v and shade taken between, and each vertex
 * faded as far as the blend has come there.
 */
function treadQuad(out: StairMeshData, f: Flight, g: TreadGeo, ti: number, a: [number, number], b: [number, number], u: [number, number], v: [number, number], s0: Shade4, s1: Shade4): void {
  const t = f.treads[ti];
  const [b0, b1] = b;
  const span = b1 - b0;
  if (span <= 1e-9) return;
  const marks = [b0, ...g.cuts(ti).filter((c) => c > b0 + 1e-9 && c < b1 - 1e-9), b1];
  for (let k = 0; k + 1 < marks.length; k++) {
    const [p, q] = [marks[k], marks[k + 1]];
    const [tp, tq] = [(p - b0) / span, (q - b0) / span];
    const [vp, vq] = [v[0] + (v[1] - v[0]) * tp, v[0] + (v[1] - v[0]) * tq];
    const sp = lerp4(s0, s1, tp);
    const sq = lerp4(s0, s1, tq);
    sp[0] *= g.fade(t.from + (t.to - t.from) * p);
    sq[0] *= g.fade(t.from + (t.to - t.from) * q);
    quad(out, [g.point(ti, a[0], p), g.point(ti, a[1], p), g.point(ti, a[1], q), g.point(ti, a[0], q)], [[u[0], vp], [u[1], vp], [u[1], vq], [u[0], vq]], [sp, sp, sq, sq]);
  }
}

function quad(out: StairMeshData, p: [Vec, Vec, Vec, Vec], uv: [Vec, Vec, Vec, Vec], shade: Shade4 | Shade4[]): void {
  const base = out.positions.length / 2;
  for (let i = 0; i < 4; i++) {
    out.positions.push(p[i][0], p[i][1]);
    out.uvs.push(uv[i][0], uv[i][1]);
    const s = Array.isArray(shade[0]) ? (shade as Shade4[])[i] : (shade as Shade4);
    out.shades.push(s[0], s[1], s[2], s[3]);
  }
  out.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

const NO_UV: [Vec, Vec, Vec, Vec] = [[0, 0], [0, 0], [0, 0], [0, 0]];

/** A polygon filled with one ink, as a fan. */
function fan(out: StairMeshData, poly: readonly Vec[], shade: Shade4): void {
  if (poly.length < 3) return;
  const base = out.positions.length / 2;
  for (const p of poly) {
    out.positions.push(p[0], p[1]);
    out.uvs.push(0, 0);
    out.shades.push(...shade);
  }
  for (let i = 1; i + 1 < poly.length; i++) out.indices.push(base, base + i, base + i + 1);
}

/** The columns a step is cut into across: shares of the world width and the u range of the tile each takes. */
export function stepColumns(width: number, art: StepArt, curve: boolean): { a: [number, number]; u: [number, number] }[] {
  const [x0, , x1] = art.painted;
  const side = Math.min(STEP_LINE, width / 4, (x1 - x0) / 4);
  const middle = Math.max(1e-6, width - 2 * side);
  const reps = Math.max(1, Math.round(middle));
  const strips = curve ? CURVE_STRIPS : 1;
  const u = (cells: number) => cells / art.tile[0];
  const out: { a: [number, number]; u: [number, number] }[] = [{ a: [0, side / width], u: [u(x0), u(x0 + side)] }];
  const m0 = x0 + side;
  const m1 = x1 - side;
  for (let r = 0; r < reps; r++) {
    for (let s = 0; s < strips; s++) {
      const f0 = (r + s / strips) / reps;
      const f1 = (r + (s + 1) / strips) / reps;
      out.push({ a: [(side + middle * f0) / width, (side + middle * f1) / width], u: [u(m0 + (m1 - m0) * (s / strips)), u(m0 + (m1 - m0) * ((s + 1) / strips))] });
    }
  }
  out.push({ a: [(width - side) / width, 1], u: [u(x1 - side), u(x1)] });
  return out;
}

/**
 * The rows one step's picture is cut into along, as v ranges of the tile, for a kit that says
 * nothing of its line: its top, which takes whatever depth the step has, then its lip, kept at its
 * painted depth (returned, cells). The lip is the front line and its shadow and the half of the
 * tread just before the line, where the art darkens toward it: stretched, that half drew pale
 * streaks along a deep step.
 */
export function stepRows(art: StepArt): { top: [number, number]; lip: [number, number]; lipDepth: number } {
  const [, py0, , py1] = art.painted;
  const period = (py1 - py0) / Math.max(1, art.steps);
  const lip = Math.min(Math.max(0, art.lip), LIP_SHARE * period);
  const kept = lip + (period - lip) / 2;
  // The period ends with the shadow below the front line: it starts that far into the piece.
  let y0 = py0 + Math.max(0, lip - STEP_LINE);
  if (y0 + period > py1) y0 = py1 - period;
  const v = (cells: number) => cells / art.tile[1];
  return { top: [v(y0), v(y0 + period - kept)], lip: [v(y0 + period - kept), v(y0 + period)], lipDepth: kept };
}

/**
 * The three-way cut of a kit that says where its line ends and ships its shadow strip: the clean
 * tread (the rows between one line's shadow and the next line), the front line, and the shadow's
 * painted depth, cells. Null for a kit that says neither: it is cut by `stepRows` and has no dial.
 */
export function stepCut(art: StepArt): { tread: [number, number]; line: [number, number]; lineDepth: number; shadowDepth: number } | null {
  if (!(art.line !== undefined && art.line > 0) || !art.shadow || art.shadow.length < 2 || !(art.shadowStep && art.shadowStep > 0) || art.steps < 2) return null;
  const [, py0, , py1] = art.painted;
  const period = (py1 - py0) / art.steps;
  // The picture is the painted period that starts where the first step's line ends: the shadow
  // that line casts, the clean tread, and the next step's line, ending a period on.
  const p0 = py0 + art.line;
  if (p0 + period > py1 + 1e-9) return null;
  const shadow = (art.shadow.length - 1) * art.shadowStep;
  const line = Math.max(0, art.lip - shadow);
  if (!(line > 0) || shadow + line >= period * (1 - TREAD_MIN)) return null;
  const v = (cells: number) => cells / art.tile[1];
  return { tread: [v(p0 + shadow), v(p0 + period - line)], line: [v(p0 + period - line), v(p0 + period)], lineDepth: line, shadowDepth: shadow };
}

/** How deep a step's shadow is drawn, cells: the dial's share of its depth, else `painted`; leaving its line and a little tread. */
function shadowDepthOf(f: Pick<Flight, 'stepShadow'>, depth: number, lineDepth: number, painted: number): number {
  const wanted = f.stepShadow !== undefined ? f.stepShadow * depth : painted;
  return Math.max(0, Math.min(wanted, depth - lineDepth - TREAD_MIN * depth));
}

/**
 * The landings' quads: each landing tiled with the landing piece's painted area (less its outline,
 * STEP_LINE in from each side) a cell at a time, square to the line where the landing starts, and
 * cut to the landing's outline; `look` gives each vertex its fade and brightness.
 */
function layLandings(f: Flight, art: LandingArt, look: (p: Vec) => Shade4): StairMeshData {
  const out: StairMeshData = { positions: [], uvs: [], shades: [], indices: [] };
  const [px0, py0, px1, py1] = art.painted;
  const ux = (t: number) => (px0 + STEP_LINE + (px1 - px0 - 2 * STEP_LINE) * t) / art.tile[0];
  const vy = (t: number) => (py0 + STEP_LINE + (py1 - py0 - 2 * STEP_LINE) * t) / art.tile[1];
  for (const landing of f.landings) {
    const poly = landing.outline;
    if (poly.length < 3) continue;
    // The run arriving at it: its direction is the landing's along.
    let along: Vec = [1, 0];
    for (let k = 1, s = 0; k < f.line.length; k++) {
      const dx = f.line[k][0] - f.line[k - 1][0];
      const dy = f.line[k][1] - f.line[k - 1][1];
      const seg = Math.hypot(dx, dy);
      if (seg > 1e-9) along = [dx / seg, dy / seg];
      s += seg;
      if (s >= landing.at - 1e-6) break;
    }
    const across: Vec = [along[1], -along[0]];
    const local = poly.map((p): Vec => [p[0] * across[0] + p[1] * across[1], p[0] * along[0] + p[1] * along[1]]);
    const minX = Math.min(...local.map((p) => p[0]));
    const minY = Math.min(...local.map((p) => p[1]));
    const maxX = Math.max(...local.map((p) => p[0]));
    const maxY = Math.max(...local.map((p) => p[1]));
    for (let gx = 0; minX + gx < maxX - 1e-9; gx++) {
      for (let gy = 0; minY + gy < maxY - 1e-9; gy++) {
        const cx = minX + gx;
        const cy = minY + gy;
        const piece = clipToBox(local, cx, cy, cx + 1, cy + 1);
        if (piece.length < 3) continue;
        const base = out.positions.length / 2;
        for (const [lx, ly] of piece) {
          const p: Vec = [lx * across[0] + ly * along[0], lx * across[1] + ly * along[1]];
          out.positions.push(p[0], p[1]);
          out.uvs.push(ux(lx - cx), vy(ly - cy));
          out.shades.push(...look(p));
        }
        for (let i = 1; i + 1 < piece.length; i++) out.indices.push(base, base + i, base + i + 1);
      }
    }
  }
  return out;
}

/**
 * The kit's side line along each landing's outer edges (every edge but the two where the steps
 * meet it), STEP_LINE deep inward, cut from the step picture's side column over its tread rows (a
 * plain line there). Into the steps' mesh: the landing piece is drawn under it. `look` as for the landing.
 */
function layLandingSides(out: StairMeshData, f: Flight, art: StepArt, look: (p: Vec) => Shade4): void {
  const [x0] = art.painted;
  const cut = stepCut(art);
  const rows = cut ? cut.tread : stepRows(art).top;
  const u0 = x0 / art.tile[0];
  const u1 = (x0 + STEP_LINE) / art.tile[0];
  const close = (p: Vec, q: Vec) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6;
  const onStep = (p: Vec) => f.treads.some((t) => t.corners.some((c) => close(c, p)));
  for (const landing of f.landings) {
    const poly = landing.outline;
    const n = poly.length;
    if (n < 3) continue;
    const cx = poly.reduce((s, p) => s + p[0], 0) / n;
    const cy = poly.reduce((s, p) => s + p[1], 0) / n;
    for (let i = 0; i < n; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % n];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6 || (onStep(a) && onStep(b))) continue;
      // Inward: toward the landing's middle.
      let nx = -(b[1] - a[1]) / len;
      let ny = (b[0] - a[0]) / len;
      if ((cx - a[0]) * nx + (cy - a[1]) * ny < 0) [nx, ny] = [-nx, -ny];
      const d = Math.min(STEP_LINE, len / 4);
      // As many passes as the steps take, so a see-through kit's line reads as theirs.
      const at: [Vec, Vec, Vec, Vec] = [a, b, [b[0] + nx * d, b[1] + ny * d], [a[0] + nx * d, a[1] + ny * d]];
      for (let pass = 0; pass < Math.max(1, Math.round(art.passes)); pass++) {
        quad(out, at, [[u0, rows[0]], [u0, rows[1]], [u1, rows[1]], [u1, rows[0]]], at.map(look));
      }
    }
  }
}

/** A convex polygon cut to a box (Sutherland–Hodgman). */
function clipToBox(poly: readonly Vec[], x0: number, y0: number, x1: number, y1: number): Vec[] {
  let out: Vec[] = [...poly];
  const sides: ((p: Vec) => number)[] = [(p) => p[0] - x0, (p) => x1 - p[0], (p) => p[1] - y0, (p) => y1 - p[1]];
  for (const side of sides) {
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const p = input[i];
      const q = input[(i + 1) % input.length];
      const dp = side(p);
      const dq = side(q);
      if (dp >= 0) out.push(p);
      if (dp >= 0 !== dq >= 0) out.push(lerp(p, q, dp / (dp - dq)));
    }
    if (out.length === 0) break;
  }
  return out;
}

/** The art of every step, `passes` times: cut three ways where the kit says how, else top and lip; each step drawn `up[i]` brighter. */
function layArt(mesh: StairMeshData, f: Flight, art: StepArt, g: TreadGeo, up: readonly number[]): void {
  const columns = stepColumns(f.width, art, f.curve);
  const cut = stepCut(art);
  const rows = stepRows(art);
  const passes = Math.max(1, Math.round(art.passes));
  for (let pass = 0; pass < passes; pass++) {
    for (let ti = 0; ti < f.treads.length; ti++) {
      const t = f.treads[ti];
      const depth = t.to - t.from;
      if (depth <= 1e-9) continue;
      // Along the step from its high edge (0) to its front (1).
      const bands: [number, number, [number, number]][] = cut
        ? [[0, 1 - Math.min(cut.lineDepth, depth / 2) / depth, cut.tread], [1 - Math.min(cut.lineDepth, depth / 2) / depth, 1, cut.line]]
        : (() => {
            const bLip = Math.max(0, 1 - Math.min(rows.lipDepth, LIP_SHARE * depth) / depth);
            return [[0, bLip, rows.top], [bLip, 1, rows.lip]] as [number, number, [number, number]][];
          })();
      const look: Shade4 = [1, up[ti] ?? 0, 0, 0];
      for (const { a, u } of columns) {
        for (const [b0, b1, v] of bands) treadQuad(mesh, f, g, ti, a, [b0, b1], u, v, look, look);
      }
    }
  }
}

/**
 * Each step's shadow, at its high side under the front line of the step above: the kit's strip
 * stretched over the tread as deep as the dial says, sample by sample, so its darkness runs as one
 * smooth ramp (each sample a vertex, the step between filled by the GPU's own blend); an ink
 * flight's a plain ramp from INK_SHADOW_ALPHA to nothing. A kit that says nothing of its line
 * has its shadow in its art.
 */
function layShadows(mesh: StairMeshData, f: Flight, art: StepArt | null, g: TreadGeo): void {
  const cut = art ? stepCut(art) : null;
  if (art && !cut) return;
  const strip = cut ? art!.shadow! : [INK_SHADOW_ALPHA, 0];
  const lineDepth = cut ? cut.lineDepth : 0;
  const painted = cut ? cut.shadowDepth : INK_SHADOW_DEPTH;
  const strips = f.curve ? CURVE_STRIPS * Math.max(1, Math.round(f.width)) : 1;
  for (let ti = 0; ti < f.treads.length; ti++) {
    const t = f.treads[ti];
    const depth = t.to - t.from;
    if (depth <= 1e-9) continue;
    const reach = shadowDepthOf(f, depth, lineDepth, painted) / depth;
    if (reach <= 1e-6) continue;
    for (let k = 0; k + 1 < strip.length; k++) {
      const [b0, b1] = [(reach * k) / (strip.length - 1), (reach * (k + 1)) / (strip.length - 1)];
      for (let j = 0; j < strips; j++) treadQuad(mesh, f, g, ti, [j / strips, (j + 1) / strips], [b0, b1], [0, 0], [0, 0], black(strip[k]), black(strip[k + 1]));
    }
  }
}

/** A railing's side as laid: its points from the flight's high end, each with its distance along the flight. */
interface RailPoint {
  p: Vec;
  s: number;
}

/**
 * The flight's left (or right) side as a rail runs along it: on a curve each tread's side at its
 * strips, on the true curve the steps' rims follow; else the flight's own side, landings and all.
 * A step set wider than the next steps out and back along a short cross piece.
 */
function railSide(f: Flight, g: TreadGeo, left: boolean): RailPoint[] {
  const out: RailPoint[] = [];
  const push = (p: Vec, s: number) => {
    if (out.length === 0 || !near(out[out.length - 1].p, p)) out.push({ p, s });
  };
  if (f.curve) {
    f.treads.forEach((t, ti) => {
      for (const b of g.strips(ti)) push(g.sides(ti, b)[left ? 0 : 1], t.from + (t.to - t.from) * b);
    });
    return out;
  }
  for (const p of left ? f.sides.left : f.sides.right) push(p, alongFlight(f, p[0], p[1]));
  return out;
}

/**
 * The flight's railings: along each side it has one, a strip as thick as the bar is painted (or
 * as its railings' width, the posts scaled to match), its outer edge on the side and its art run along it, the art's ends at the rail's ends and its middle
 * repeated between, cut into RAIL_PIECES pieces so a whole number of them fill the rail within a few
 * percent of their painted size; under it, a soft shadow on the steps inside, a true ramp; and a
 * post at each end and each sharp bend. Each piece is shaded as the step it stands on (`gain`).
 */
function layRails(f: Flight, g: TreadGeo, rail: { bar: RailArt; post: RailArt }, gain: (s: number) => number): { rails: StairMeshData; posts: StairMeshData } {
  const rails: StairMeshData = { positions: [], uvs: [], shades: [], indices: [] };
  const bars: StairMeshData = { positions: [], uvs: [], shades: [], indices: [] };
  const posts: StairMeshData = { positions: [], uvs: [], shades: [], indices: [] };
  const [bx0, by0, bx1, by1] = rail.bar.painted;
  // The bar runs its painted box's long way; across it, it is as thick as its short way.
  const alongY = by1 - by0 >= bx1 - bx0;
  const [p0, p1] = alongY ? [by0, by1] : [bx0, bx1];
  const [q0, q1] = alongY ? [bx0, bx1] : [by0, by1];
  // Set to a width, the bar is that thick and its posts scale with it; its art's length along it stays.
  const thick = f.rails?.width ?? q1 - q0;
  const grow = thick / (q1 - q0);
  const uvOf = (along: number, across: number): Vec => (alongY ? [across / rail.bar.tile[0], along / rail.bar.tile[1]] : [along / rail.bar.tile[0], across / rail.bar.tile[1]]);
  const [px0, py0, px1, py1] = rail.post.painted;
  const [pw, ph] = [(px1 - px0) * grow, (py1 - py0) * grow];
  const sidesOn: boolean[] = [];
  if (f.rails?.left) sidesOn.push(true);
  if (f.rails?.right) sidesOn.push(false);
  for (const left of sidesOn) {
    const path = railSide(f, g, left);
    const n = path.length;
    if (n < 2) continue;
    const cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(path[i].p[0] - path[i - 1].p[0], path[i].p[1] - path[i - 1].p[1]));
    const length = cum[n - 1];
    if (length < RAIL_MIN) continue;
    // Inward, toward the flight's middle, square to each stretch; at a point, between its two.
    const inward = (i: number): Vec => {
      const [a, b] = [path[i].p, path[i + 1].p];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const [tx, ty] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      return left ? [-ty, tx] : [ty, -tx];
    };
    const miters: Vec[] = [];
    const turns: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = inward(Math.max(0, i - 1));
      const b = inward(Math.min(n - 2, i));
      const m = Math.hypot(a[0] + b[0], a[1] + b[1]);
      const dir: Vec = m > 1e-9 ? [(a[0] + b[0]) / m, (a[1] + b[1]) / m] : b;
      const dot = Math.max(0.3, dir[0] * b[0] + dir[1] * b[1]);
      miters.push([dir[0] / dot, dir[1] / dot]);
      turns.push(Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))));
    }
    const off = (i: number, d: number): Vec => [path[i].p[0] + miters[i][0] * d, path[i].p[1] + miters[i][1] * d];
    // The shadow, on the steps inside the bar.
    for (let i = 0; i + 1 < n; i++) {
      quad(rails, [off(i, thick), off(i + 1, thick), off(i + 1, thick + RAIL_SHADOW), off(i, thick + RAIL_SHADOW)], NO_UV, [black(RAIL_SHADOW_ALPHA), black(RAIL_SHADOW_ALPHA), black(0), black(0)]);
    }
    // The art along the rail: its ends at their painted length, the middle in RAIL_PIECES pieces.
    const cap = Math.min(RAIL_CAP, (p1 - p0) / 4, length / 2);
    const middle = p1 - p0 - 2 * cap;
    const piece = middle / RAIL_PIECES;
    const room = length - 2 * cap;
    const count = room > 1e-9 ? Math.max(1, Math.round(room / piece)) : 0;
    const stretch = count > 0 ? room / (count * piece) : 1;
    // Where the art jumps back to its middle's start: every whole middle along.
    const marks = new Set<number>([0, cap, length - cap, length, ...cum]);
    for (let d = cap + middle * stretch; d < length - cap - 1e-9; d += middle * stretch) marks.add(d);
    const ds = [...marks].filter((d) => d >= 0 && d <= length).sort((a, b) => a - b);
    const artAt = (d: number, mid: number): number => {
      if (mid < cap) return p0 + d;
      if (mid > length - cap) return p1 - (length - d);
      const from = cap + Math.floor((mid - cap) / (middle * stretch)) * middle * stretch;
      return p0 + cap + (d - from) / stretch;
    };
    let seg = 0;
    const at = (d: number): { o: Vec; i: Vec; s: number } => {
      while (seg + 2 < n && cum[seg + 1] < d - 1e-9) seg++;
      const span = cum[seg + 1] - cum[seg] || 1;
      const t = Math.min(1, Math.max(0, (d - cum[seg]) / span));
      return { o: lerp(off(seg, 0), off(seg + 1, 0), t), i: lerp(off(seg, thick), off(seg + 1, thick), t), s: path[seg].s + (path[seg + 1].s - path[seg].s) * t };
    };
    for (let k = 0; k + 1 < ds.length; k++) {
      const [d0, d1] = [ds[k], ds[k + 1]];
      if (d1 - d0 <= 1e-9) continue;
      const mid = (d0 + d1) / 2;
      const [a, b] = [at(d0), at(d1)];
      const look: Shade4 = [1, gain(at(mid).s), 0, 0];
      const [v0, v1] = [artAt(d0, mid), artAt(d1, mid)];
      quad(bars, [a.o, b.o, b.i, a.i], [uvOf(v0, q1), uvOf(v1, q1), uvOf(v1, q0), uvOf(v0, q0)], look);
    }
    // The posts: at both ends and each sharp bend, on the bar's middle line, square to it.
    for (let i = 0; i < n; i++) {
      if (i > 0 && i < n - 1 && turns[i] <= POST_TURN) continue;
      const m = miters[i];
      const ml = Math.hypot(m[0], m[1]) || 1;
      const inn: Vec = [m[0] / ml, m[1] / ml];
      const tan: Vec = left ? [inn[1], -inn[0]] : [-inn[1], inn[0]];
      const c = off(i, thick / 2);
      const corner = (x: number, y: number): Vec => [c[0] + tan[0] * x + inn[0] * y, c[1] + tan[1] * x + inn[1] * y];
      const u = (x: number) => x / rail.post.tile[0];
      const v = (y: number) => y / rail.post.tile[1];
      quad(
        posts,
        [corner(-pw / 2, -ph / 2), corner(pw / 2, -ph / 2), corner(pw / 2, ph / 2), corner(-pw / 2, ph / 2)],
        [[u(px0), v(py0)], [u(px1), v(py0)], [u(px1), v(py1)], [u(px0), v(py1)]],
        [1, gain(path[i].s), 0, 0],
      );
    }
  }
  // The bars over their shadows.
  const base = rails.positions.length / 2;
  rails.positions.push(...bars.positions);
  rails.uvs.push(...bars.uvs);
  rails.shades.push(...bars.shades);
  rails.indices.push(...bars.indices.map((i) => i + base));
  return { rails, posts };
}

/**
 * A flight laid out: its steps cut from `art` (null: no kit, or a kit that lays whole pieces only,
 * and every step is an ink outline), its landings over `landing` where there is one (else ink), the
 * steps' shadows, the shade over all of it, the ramp at its foot, and its railings over `rail`
 * where it has them and the kit has the pieces.
 */
export function layStairs(whole: Flight, art: StepArt | null, landing: LandingArt | null, rail: { bar: RailArt; post: RailArt } | null = null): StairLayout {
  // A flight showing a part is laid as that part: its steps, landings and sides only there, its
  // line and distances whole, so its edges and rims are where the whole flight's are.
  const f: Flight = whole.shown
    ? { ...whole, treads: whole.treads.filter((t) => treadShown(whole, t)), landings: whole.landings.filter((l) => l.at > whole.shown!.from && l.at < whole.shown!.to), sides: shownSides(whole) }
    : whole;
  const shades = stepShades(f);
  const ink: InkStep[] = [];
  const mesh: StairMeshData = { positions: [], uvs: [], shades: [], indices: [] };
  const span = spanOf(f);
  const farOf = (at: number) => (f.far === 'low' ? span.to - at : at - span.from);
  const g = treadGeo(f);
  // A rising flight brightens an opaque kit's art itself; a see-through kit's, or ink, is mixed toward white.
  const opaque = !!art && art.passes <= 1;
  const upOf = (s: StepShade) => (opaque ? s.up : 0);
  const inkOf = (s: StepShade): Shade4 => (opaque && s.lift > 0 ? [1, 0, 0, 1] : shadeInk(s));
  if (art) layArt(mesh, f, art, g, shades.map(upOf));
  else for (const t of f.treads) ink.push({ outline: [...t.corners] });
  // The landings: over the landing piece, else ink.
  let landings: StairMeshData | null = null;
  if (f.landings.length > 0) {
    if (art && landing) {
      // A landing is shaded as one, at its place: each vertex takes its nearest landing's.
      const look = (p: Vec): Shade4 => {
        const s = alongFlight(f, p[0], p[1]);
        const at = f.landings.reduce((best, l) => (Math.abs(l.at - s) < Math.abs(best - s) ? l.at : best), f.landings[0].at);
        return [g.fade(s), upOf(shadeAt(f, farOf(at))), 0, 0];
      };
      landings = layLandings(f, landing, look);
      layLandingSides(mesh, f, art, look);
    } else for (const l of f.landings) ink.push({ outline: l.outline });
  }
  layShadows(mesh, f, art, g);
  // The shade, last, over every pass: one value a step, and each landing its place's.
  f.treads.forEach((_, i) => {
    const s = inkOf(shades[i]);
    if (s[2] > 1e-4) treadQuad(mesh, f, g, i, [1, 0], [0, 1], [0, 0], [0, 0], s, s);
  });
  for (const l of f.landings) {
    const s = inkOf(shadeAt(f, farOf(l.at)));
    if (s[2] <= 1e-4) continue;
    const from = mesh.shades.length;
    fan(mesh, l.outline, s);
    for (let v = from, k = 0; v < mesh.shades.length; v += 4, k++) mesh.shades[v] = g.fade(alongFlight(f, l.outline[k][0], l.outline[k][1]));
  }
  // The ramp past the foot: from the last step's darkness to nothing, one step deep, only where the
  // foot stands on this level's ground (a flight leading down to the level below goes on there).
  const last = f.toLevel === 'below' ? undefined : f.treads[f.treads.length - 1];
  const footDark = last ? 1 - shades[shades.length - 1].bright : 0;
  if (last && footDark > 1e-3) {
    const n = f.line.length;
    const [ex, ey] = [f.line[n - 1][0] - f.line[n - 2][0], f.line[n - 1][1] - f.line[n - 2][1]];
    const el = Math.hypot(ex, ey) || 1;
    const depth = Math.max(1e-3, last.to - last.from);
    const out: Vec = [(ex / el) * depth, (ey / el) * depth];
    const [, , lr, ll] = last.corners;
    const foot = g.fade(f.length);
    const edge: Shade4 = [foot, 0, footDark, 1];
    quad(mesh, [lr, ll, [ll[0] + out[0], ll[1] + out[1]], [lr[0] + out[0], lr[1] + out[1]]], NO_UV, [edge, edge, black(0), black(0)]);
  }
  // The railings: on a kit that has the pieces, shaded step by step as the steps (darker, or brighter
  // up a rising flight), never faded.
  let rails: StairMeshData | null = null;
  let posts: StairMeshData | null = null;
  if (art && rail && f.rails && (f.rails.left || f.rails.right)) {
    const gain = (s: number): number => {
      const i = f.treads.findIndex((t) => s >= t.from - 1e-9 && s <= t.to + 1e-9);
      const sh = i >= 0 ? shades[i] : shadeAt(f, farOf(s));
      return sh.bright - 1 + sh.up;
    };
    const laid = layRails(f, g, rail, gain);
    rails = laid.rails.indices.length > 0 ? laid.rails : null;
    posts = laid.posts.indices.length > 0 ? laid.posts : null;
  }
  return { steps: mesh.indices.length > 0 ? mesh : null, landings: landings && landings.indices.length > 0 ? landings : null, ink, rails, posts };
}
