// Where walls of an outlined (continuous) set meet: a T, where one drawn wall ends on
// another wall's side, and a cross, where two drawn walls pass through each other.
//
// Pure geometry, no Pixi: the renderer lays a joint piece on top of both walls at each
// joint found here, and drops the ending wall's end cap at a T. Neither wall is cut.
//
// Every other place a drawn wall's end meets a wall (`findWallMeetings`): an end inside another
// wall's band, of any set or width, and two ends on one point. There the ends are cut instead.

import type { WallClip } from './wallLayout';
import { JOIN_TOLERANCE } from '../shared/wallJoin';

/** One wall's spine, as the joint search needs it. */
export interface JointSpine {
  points: readonly (readonly [number, number])[];
  /** The wall set the spine resolves to. Joints only form between spines of one set. */
  setId: string;
  /** Wall width, cells. Spines of different widths still join; the piece is stretched to both. */
  width: number;
  /** A loop: no ends, so it never ends on another wall. */
  closed: boolean;
  /** A floor ring's outline rather than a drawn wall: a T may end on it, it never crosses. */
  ring?: boolean;
  /**
   * A ring whose edges are not all one look: each edge's own width (edge `e` runs from point `e`
   * to the next), null for an edge no wall ends on (a cave band). `width` stands for the rest.
   */
  edgeWidths?: readonly (number | null)[];
}

/** A door opening, as the joint search needs it. */
export interface JointGap {
  position: readonly [number, number];
  width: number;
}

export interface WallJoint {
  kind: 'tee' | 'cross';
  x: number;
  y: number;
  /**
   * Rotation of the joint piece. A tee is authored with its bar along x and its stem
   * toward +y, so this turns the stem along the ending wall; a cross lies along `spine`.
   */
  angle: number;
  /** The ending wall of a tee, or the first wall of a cross (index into the input). */
  spine: number;
  /** The wall the tee ends on, or the second wall of a cross. */
  other: number;
  /** Which end of `spine` a tee is at: 0 its first point, 1 its last. */
  end?: 0 | 1;
  /** A tee only: the wall ended on turns here, so only the ending wall's side of the piece is laid. */
  half?: boolean;
}

/** How far from a right angle two walls may meet and still take a joint piece. */
const SQUARE_TOL = 15 * (Math.PI / 180);
const SQUARE_SIN = Math.sin(SQUARE_TOL);

interface Seg {
  ax: number;
  ay: number;
  /** Unit direction. */
  ux: number;
  uy: number;
  len: number;
  /** Arc length along the spine at `a`. */
  s: number;
  /** The edge it is: from point `e` to the next. */
  e: number;
}

function segmentsOf(spine: JointSpine): { segs: Seg[]; total: number } {
  const pts = spine.points;
  const n = pts.length;
  const count = spine.closed ? n : n - 1;
  const segs: Seg[] = [];
  let s = 0;
  for (let i = 0; i < count; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % n];
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-9) continue;
    segs.push({ ax, ay, ux: (bx - ax) / len, uy: (by - ay) / len, len, s, e: i });
    s += len;
  }
  return { segs, total: s };
}

/** True when arc position `s` is clear of an open spine's ends by `clear`. */
function awayFromEnds(spine: JointSpine, s: number, total: number, clear: number): boolean {
  return spine.closed || (s >= clear && s <= total - clear);
}

function inGap(x: number, y: number, gaps: readonly JointGap[]): boolean {
  return gaps.some((g) => Math.hypot(x - g.position[0], y - g.position[1]) < g.width / 2);
}

const alike = (a: JointSpine, b: JointSpine): boolean => a.setId === b.setId;

/**
 * A tee whose foot lies at a turn of the wall it ends on: within half that wall's width of an
 * end of segment `k` (the foot `u` along it) where the neighbouring segment does not run on in
 * line. Where both walls are as wide and the neighbour goes on the way the ending wall points
 * (`d`, outward), the two make one straight wall with the segment as its stem, so the tee is laid
 * at the corner turned that way. Anywhere else at a turn it is marked `half`. A foot clear of
 * every turn keeps the tee as it is.
 */
function teeAtTurn(tee: WallJoint, ending: JointSpine, d: [number, number], other: JointSpine, segs: Seg[], k: number, u: number): WallJoint {
  const g = segs[k];
  const n = segs.length;
  for (const atEnd of [0, 1] as const) {
    if ((atEnd === 0 ? u : g.len - u) >= other.width / 2) continue;
    const j = atEnd === 0 ? k - 1 : k + 1;
    const nk = other.closed ? (j + n) % n : j;
    if (nk < 0 || nk >= n || nk === k) continue;
    const nb = segs[nk];
    if (Math.abs(g.ux * nb.uy - g.uy * nb.ux) < 1e-9) continue;
    // The neighbour leg as it leaves the corner.
    const [lx, ly] = atEnd === 0 ? [-nb.ux, -nb.uy] : [nb.ux, nb.uy];
    const inLine = Math.abs(lx * d[1] - ly * d[0]) <= SQUARE_SIN && lx * d[0] + ly * d[1] > 0;
    if (Math.abs(ending.width - other.width) < 1e-9 && inLine) {
      const [cx, cy] = atEnd === 0 ? [g.ax, g.ay] : [g.ax + g.ux * g.len, g.ay + g.uy * g.len];
      // The stem (+y as authored) runs along the segment, away from the corner.
      const [sx, sy] = atEnd === 0 ? [g.ux, g.uy] : [-g.ux, -g.uy];
      return { ...tee, x: cx, y: cy, angle: Math.atan2(sy, sx) - Math.PI / 2 };
    }
    return { ...tee, half: true };
  }
  return tee;
}

/**
 * The joint pieces a layer's walls take. A tee where an open drawn wall's end lies within
 * half the width of another spine, away from that spine's ends (turned or halved at a turn of
 * that spine, see `teeAtTurn`); a cross where two drawn
 * walls cross away from both their ends. Both only near a right angle, between spines of
 * one set (their widths may differ), and never inside a door opening.
 */
export function findWallJoints(spines: readonly JointSpine[], gaps: readonly JointGap[] = []): WallJoint[] {
  const shapes = spines.map(segmentsOf);
  const out: WallJoint[] = [];

  // ── Tees ──
  spines.forEach((spine, w) => {
    if (spine.ring || spine.closed || shapes[w].segs.length === 0) return;
    const pts = spine.points;
    for (const end of [0, 1] as const) {
      const [px, py] = end === 0 ? pts[0] : pts[pts.length - 1];
      // Outward at the end: from the wall's body toward its tip.
      const seg = end === 0 ? shapes[w].segs[0] : shapes[w].segs[shapes[w].segs.length - 1];
      const dx = end === 0 ? -seg.ux : seg.ux;
      const dy = end === 0 ? -seg.uy : seg.uy;
      let best: WallJoint | null = null;
      let bestDist = Infinity;
      /** Where the chosen tee's foot is: the wall ended on, its segment, and how far along it. */
      let foot: { o: number; k: number; u: number } | null = null;
      for (let o = 0; o < spines.length; o++) {
        const other = spines[o];
        if (o === w || !alike(spine, other)) continue;
        const { segs, total } = shapes[o];
        for (let k = 0; k < segs.length; k++) {
          const g = segs[k];
          const u = Math.min(Math.max((px - g.ax) * g.ux + (py - g.ay) * g.uy, 0), g.len);
          const dist = Math.hypot(px - (g.ax + g.ux * u), py - (g.ay + g.uy * u));
          // The tip lies inside the band of the wall it ends on, so the stem covers its end.
          if (dist > other.width / 2 || dist >= bestDist) continue;
          if (Math.abs(dx * g.ux + dy * g.uy) > SQUARE_SIN) continue;
          if (!awayFromEnds(other, g.s + u, total, spine.width)) continue;
          // Where the ending wall's line meets the other spine.
          const denom = dx * g.uy - dy * g.ux;
          const t = ((g.ax - px) * g.uy - (g.ay - py) * g.ux) / denom;
          const x = px + dx * t;
          const y = py + dy * t;
          if (inGap(x, y, gaps)) continue;
          bestDist = dist;
          // The stem (+y as authored) points back along the ending wall.
          best = { kind: 'tee', x, y, angle: Math.atan2(-dy, -dx) - Math.PI / 2, spine: w, other: o, end };
          foot = { o, k, u };
        }
      }
      if (best && foot) out.push(teeAtTurn(best, spine, [dx, dy], spines[foot.o], shapes[foot.o].segs, foot.k, foot.u));
    }
  });

  // ── Crosses ──
  for (let i = 0; i < spines.length; i++) {
    if (spines[i].ring) continue;
    for (let j = i + 1; j < spines.length; j++) {
      if (spines[j].ring || !alike(spines[i], spines[j])) continue;
      const clear = spines[i].width;
      for (const a of shapes[i].segs) {
        for (const b of shapes[j].segs) {
          const denom = a.ux * b.uy - a.uy * b.ux;
          if (Math.abs(denom) < 1e-9) continue;
          if (Math.abs(a.ux * b.ux + a.uy * b.uy) > SQUARE_SIN) continue;
          const qx = b.ax - a.ax;
          const qy = b.ay - a.ay;
          const ta = (qx * b.uy - qy * b.ux) / denom;
          const tb = (qx * a.uy - qy * a.ux) / denom;
          // Half-open, so a crossing on a shared vertex counts once.
          if (ta < 0 || ta >= a.len || tb < 0 || tb >= b.len) continue;
          if (!awayFromEnds(spines[i], a.s + ta, shapes[i].total, clear)) continue;
          if (!awayFromEnds(spines[j], b.s + tb, shapes[j].total, clear)) continue;
          const x = a.ax + a.ux * ta;
          const y = a.ay + a.uy * ta;
          if (inGap(x, y, gaps)) continue;
          out.push({ kind: 'cross', x, y, angle: Math.atan2(a.uy, a.ux), spine: i, other: j });
        }
      }
    }
  }
  return out;
}

// ── Where a wall's end meets another wall ──

/**
 * What the meeting search tested, for the tests to read: `boxes`, the segments an end was tried
 * against by box (those filed in its cell of the grid); `segments`, those past the box.
 */
export const meetWork = { boxes: 0, segments: 0 };

/** The side of a cell of the grid the meeting search files wall segments in, cells. */
const MEET_CELL = 4;

/**
 * What is kept of a wall's art near one of its ends where that end meets another wall: near
 * (`x`, `y`) the art is kept where it lies in any one of `keep`, each a set of half-planes all
 * kept (`WallClip`), no two sets overlapping. Art further than `reach` from the point, past its
 * own size, is left alone. `extend` is how far past the end its art must run on to fill a corner.
 */
export interface EndCut {
  spine: number;
  end: 0 | 1;
  x: number;
  y: number;
  /** The end's way out: from the wall's body toward its tip. */
  dx: number;
  dy: number;
  reach: number;
  keep: WallClip[][];
  extend: number;
  /** The thicker of two walls sharing an end: run on by laying its own line `extend` longer, its end look and all. */
  lengthen?: true;
}

/** Two walls of one set and one width whose ends meet at one point: laid as that set lays a corner of its own. */
export interface SharedCorner {
  a: number;
  endA: 0 | 1;
  b: number;
  endB: 0 | 1;
  x: number;
  y: number;
  /** Each end's way out, from its wall's body toward the point. */
  wayA: [number, number];
  wayB: [number, number];
  /** Both ends cut on the diagonal between them, for a turn no piece of the set takes. Absent past a mitre's sharpest turn. */
  mitre?: [EndCut, EndCut];
}

export interface WallMeetings {
  cuts: EndCut[];
  corners: SharedCorner[];
}

/** The sharpest turn two ends are mitred or run on at, as wallLayout's MITRE_TURN_MAX; past it they are left as they are. */
const MEET_TURN_MAX = 135 * (Math.PI / 180);
/** A wall this near parallel (sine) to the one its end lies on runs along it rather than ending on it. */
const ALONG_SIN = 0.02;
/** The shallowest slant (sine) an ending wall's reach is measured at, so a long slant is cut only so far back. */
const SLANT_SIN = 0.1;

interface WallEnd {
  spine: number;
  end: 0 | 1;
  x: number;
  y: number;
  dx: number;
  dy: number;
}

const clipAt = (x: number, y: number, nx: number, ny: number): WallClip => ({ x, y, nx, ny });

/** Both ends cut on the diagonal between them, each run on past the point to where its outer side meets the other's. */
function mitreCuts(p: WallEnd, q: WallEnd, width: number, turn: number): [EndCut, EndCut] {
  // Across the way from one into the other, as wallLayout mitres a turn of one wall.
  const l = Math.hypot(p.dx - q.dx, p.dy - q.dy);
  const tx = (p.dx - q.dx) / l;
  const ty = (p.dy - q.dy) / l;
  const extend = (width / 2) * Math.tan(turn / 2);
  const reach = extend + 2 * width;
  return [
    { spine: p.spine, end: p.end, x: p.x, y: p.y, dx: p.dx, dy: p.dy, reach, keep: [[clipAt(p.x, p.y, -tx, -ty)]], extend },
    { spine: q.spine, end: q.end, x: p.x, y: p.y, dx: q.dx, dy: q.dy, reach, keep: [[clipAt(p.x, p.y, tx, ty)]], extend },
  ];
}

/**
 * Where drawn walls' ends meet other walls, for every pair of sets and widths the joint pieces
 * do not cover (cave bands and walls light passes through are left out by the caller):
 *
 * - An open end inside another spine's band (within half that edge's width of its line, at any
 *   slant short of running along it, never past the other wall's open end) is cut on that wall's
 *   near face, the side its body comes from. At a turn of the wall ended on, on the faces of both
 *   legs, so none of it shows inside either band.
 * - Two ends on one point: walls of one set and width are handed back as a `SharedCorner`.
 *   Equal widths of different sets are cut on the diagonal between them. Otherwise the thicker
 *   runs on past the point to the thinner one's outer face and is cut there, and the thinner is
 *   cut on the thicker one's near face. Three or more ends on one point are left as they are.
 *
 * None inside a door opening. `except` names ends (`spine:end`) already taken, by a tee.
 */
export function findWallMeetings(spines: readonly JointSpine[], gaps: readonly JointGap[] = [], except: ReadonlySet<string> = new Set()): WallMeetings {
  const out: WallMeetings = { cuts: [], corners: [] };
  const shapes = spines.map(segmentsOf);
  const widthOf = (o: number, e: number): number | null => {
    const edges = spines[o].edgeWidths;
    return edges ? (edges[e] ?? null) : spines[o].width;
  };

  const ends: WallEnd[] = [];
  spines.forEach((sp, w) => {
    const { segs } = shapes[w];
    if (sp.ring || sp.closed || segs.length === 0) return;
    const [first, last] = [segs[0], segs[segs.length - 1]];
    const [x0, y0] = sp.points[0];
    const [x1, y1] = sp.points[sp.points.length - 1];
    ends.push({ spine: w, end: 0, x: x0, y: y0, dx: -first.ux, dy: -first.uy }, { spine: w, end: 1, x: x1, y: y1, dx: last.ux, dy: last.uy });
  });
  if (ends.length === 0) return out;

  // Ends filed by the cell they lie in, so the ends on one point are found without trying every pair.
  const cellKey = (x: number, y: number): string => `${Math.floor(x)},${Math.floor(y)}`;
  const cells = new Map<string, number[]>();
  ends.forEach((p, i) => {
    const key = cellKey(p.x, p.y);
    const list = cells.get(key);
    if (list) list.push(i);
    else cells.set(key, [i]);
  });
  const onPoint = (p: WallEnd): number[] => {
    const found: number[] = [];
    for (let cx = -1; cx <= 1; cx++) {
      for (let cy = -1; cy <= 1; cy++) {
        for (const j of cells.get(cellKey(p.x + cx, p.y + cy)) ?? []) {
          if (Math.hypot(ends[j].x - p.x, ends[j].y - p.y) <= JOIN_TOLERANCE) found.push(j);
        }
      }
    }
    return found;
  };

  // ── Two ends on one point ──
  const shared = new Set<number>();
  ends.forEach((p, i) => {
    const group = onPoint(p);
    if (group.length < 2) return;
    // Any end on a shared point is settled here, or left as it is: never cut on the other's band too.
    for (const j of group) shared.add(j);
    if (group.length !== 2) return;
    const j = group[0] === i ? group[1] : group[0];
    const q = ends[j];
    if (j < i || q.spine === p.spine) return;
    if (except.has(`${p.spine}:${p.end}`) || except.has(`${q.spine}:${q.end}`) || inGap(p.x, p.y, gaps)) return;
    const [A, B] = [spines[p.spine], spines[q.spine]];
    // How far the way turns from one wall into the other: 0 straight on.
    const turn = Math.acos(Math.min(1, Math.max(-1, -(p.dx * q.dx + p.dy * q.dy))));
    const evenWidth = Math.abs(A.width - B.width) < 1e-9;
    if (A.setId === B.setId && evenWidth) {
      out.corners.push({
        a: p.spine,
        endA: p.end,
        b: q.spine,
        endB: q.end,
        x: p.x,
        y: p.y,
        wayA: [p.dx, p.dy],
        wayB: [q.dx, q.dy],
        ...(turn <= MEET_TURN_MAX && { mitre: mitreCuts(p, q, A.width, turn) }),
      });
      return;
    }
    if (turn > MEET_TURN_MAX) return;
    if (evenWidth || Math.abs(p.dx * q.dy - p.dy * q.dx) < ALONG_SIN) {
      // Straight on, unlike widths have no outer corner to run on to: cut square between them.
      out.cuts.push(...mitreCuts(p, q, Math.max(A.width, B.width), turn));
      return;
    }
    const [thick, thin] = A.width > B.width ? [p, q] : [q, p];
    const [W, w] = [spines[thick.spine].width, spines[thin.spine].width];
    // The thinner stops at the thicker one's near face, as if the thicker ran on through the point.
    let [nx, ny] = [-thick.dy, thick.dx];
    if (-(thin.dx * nx + thin.dy * ny) < 0) [nx, ny] = [-nx, -ny];
    const sin = Math.abs(thick.dx * thin.dy - thick.dy * thin.dx);
    out.cuts.push({
      ...thin,
      x: p.x,
      y: p.y,
      reach: (W / 2 + w / 2) / Math.max(sin, SLANT_SIN) + W + w,
      keep: [[clipAt(p.x + (nx * W) / 2, p.y + (ny * W) / 2, nx, ny)]],
      extend: 0,
    });
    // The thicker runs on to the thinner one's outer face, and stops on it.
    let [mx, my] = [-thin.dy, thin.dx];
    if (thick.dx * mx + thick.dy * my < 0) [mx, my] = [-mx, -my];
    const cos = thick.dx * mx + thick.dy * my;
    const extend = (w / 2 + (Math.abs(nx * mx + ny * my) * W) / 2) / cos;
    out.cuts.push({
      ...thick,
      x: p.x,
      y: p.y,
      reach: extend + 2 * W,
      keep: [[clipAt(p.x + (mx * w) / 2, p.y + (my * w) / 2, -mx, -my)]],
      extend,
      lengthen: true,
    });
  });

  // ── An end inside another wall's band ──
  // Each segment's box, grown by half its width, filed in every cell of a grid it covers: an end
  // is tried only against the segments filed in its own cell, so walls far apart never meet here.
  const filed = new Map<string, { o: number; k: number; x0: number; y0: number; x1: number; y1: number }[]>();
  spines.forEach((_, o) => {
    shapes[o].segs.forEach((g, k) => {
      const wk = widthOf(o, g.e);
      if (wk === null) return;
      const [bx, by] = [g.ax + g.ux * g.len, g.ay + g.uy * g.len];
      const box = { o, k, x0: Math.min(g.ax, bx) - wk / 2, y0: Math.min(g.ay, by) - wk / 2, x1: Math.max(g.ax, bx) + wk / 2, y1: Math.max(g.ay, by) + wk / 2 };
      for (let cx = Math.floor(box.x0 / MEET_CELL); cx <= Math.floor(box.x1 / MEET_CELL); cx++) {
        for (let cy = Math.floor(box.y0 / MEET_CELL); cy <= Math.floor(box.y1 / MEET_CELL); cy++) {
          const key = `${cx},${cy}`;
          const list = filed.get(key);
          if (list) list.push(box);
          else filed.set(key, [box]);
        }
      }
    });
  });
  const hits: { p: WallEnd; o: number; k: number; u: number }[] = [];
  ends.forEach((p, i) => {
    if (shared.has(i) || except.has(`${p.spine}:${p.end}`)) return;
    let best: { o: number; k: number; u: number; dist: number } | null = null;
    for (const box of filed.get(`${Math.floor(p.x / MEET_CELL)},${Math.floor(p.y / MEET_CELL)}`) ?? []) {
      const { o, k } = box;
      if (o === p.spine) continue;
      meetWork.boxes++;
      if (p.x < box.x0 || p.x > box.x1 || p.y < box.y0 || p.y > box.y1) continue;
      meetWork.segments++;
      const other = spines[o];
      const { segs } = shapes[o];
      const g = segs[k];
      const wk = widthOf(o, g.e)!;
      const raw = (p.x - g.ax) * g.ux + (p.y - g.ay) * g.uy;
      // Past the other wall's open end: the two only come near each other.
      if (!other.closed && ((k === 0 && raw < 0) || (k === segs.length - 1 && raw > g.len))) continue;
      const u = Math.min(Math.max(raw, 0), g.len);
      const dist = Math.hypot(p.x - (g.ax + g.ux * u), p.y - (g.ay + g.uy * u));
      if (dist > wk / 2 || (best && dist >= best.dist)) continue;
      best = { o, k, u, dist };
    }
    if (best) hits.push({ p, o: best.o, k: best.k, u: best.u });
  });

  for (const { p, o, k, u } of hits) {
    // Two walls each ending on the other where they come together are a near miss of a shared
    // end, not a wall ending on another: cut both and a corner goes missing.
    const self = spines[p.spine];
    if (hits.some((h) => h.p.spine === o && h.o === p.spine && Math.hypot(h.p.x - p.x, h.p.y - p.y) < 2 * Math.max(self.width, spines[o].width))) continue;
    const other = spines[o];
    const { segs } = shapes[o];
    const g = segs[k];
    const wk = widthOf(o, g.e)!;
    const [fx, fy] = [g.ax + g.ux * u, g.ay + g.uy * u];
    const sin = Math.abs(p.dx * g.uy - p.dy * g.ux);
    if (sin < ALONG_SIN || inGap(fx, fy, gaps)) continue;
    const reachFor = (w: number): number => (w / 2 + self.width / 2) / Math.max(sin, SLANT_SIN) + w + self.width;

    // At a turn of the wall ended on (the foot within half its width of a corner where the next
    // leg does not run on in line), the faces of both legs bound what is kept.
    let corner: { cx: number; cy: number; dA: [number, number]; dB: [number, number]; wB: number } | null = null;
    for (const atEnd of [0, 1] as const) {
      if ((atEnd === 0 ? u : g.len - u) >= wk / 2) continue;
      const j = atEnd === 0 ? k - 1 : k + 1;
      const nk = other.closed ? (j + segs.length) % segs.length : j;
      if (nk < 0 || nk >= segs.length || nk === k) continue;
      const nb = segs[nk];
      const wB = widthOf(o, nb.e);
      if (wB === null || Math.abs(g.ux * nb.uy - g.uy * nb.ux) < 1e-9) continue;
      corner = atEnd === 0
        ? { cx: g.ax, cy: g.ay, dA: [g.ux, g.uy], dB: [-nb.ux, -nb.uy], wB }
        : { cx: g.ax + g.ux * g.len, cy: g.ay + g.uy * g.len, dA: [-g.ux, -g.uy], dB: [nb.ux, nb.uy], wB };
      break;
    }

    if (!corner) {
      let [nx, ny] = [-g.uy, g.ux];
      if (-(p.dx * nx + p.dy * ny) < 0) [nx, ny] = [-nx, -ny];
      out.cuts.push({ ...p, reach: reachFor(wk), keep: [[clipAt(fx + (nx * wk) / 2, fy + (ny * wk) / 2, nx, ny)]], extend: 0 });
      continue;
    }
    const { cx, cy, dA, dB, wB } = corner;
    // Lying along the other leg, it runs along that wall rather than ending on it.
    if (Math.abs(p.dx * dB[1] - p.dy * dB[0]) < ALONG_SIN) continue;
    // Each leg's normal toward the other leg: the inside of the turn.
    const inward = (a: [number, number], b: [number, number]): [number, number] => {
      const d = a[0] * b[0] + a[1] * b[1];
      const [x, y] = [b[0] - d * a[0], b[1] - d * a[1]];
      const l = Math.hypot(x, y);
      return [x / l, y / l];
    };
    const nA = inward(dA, dB);
    const nB = inward(dB, dA);
    // Which side of each leg the ending wall's body is on, seen from the corner.
    const back = wk + wB + self.width;
    const [vx, vy] = [p.x - p.dx * back - cx, p.y - p.dy * back - cy];
    const sA = vx * nA[0] + vy * nA[1];
    const sB = vx * nB[0] + vy * nB[1];
    const inner = (n: [number, number], w: number): WallClip => clipAt(cx + (n[0] * w) / 2, cy + (n[1] * w) / 2, n[0], n[1]);
    const outer = (n: [number, number], w: number): WallClip => clipAt(cx - (n[0] * w) / 2, cy - (n[1] * w) / 2, -n[0], -n[1]);
    let keep: WallClip[][];
    if (sA >= 0 && sB >= 0) {
      // Inside the turn: inside both inner faces.
      keep = [[inner(nA, wk), inner(nB, wB)]];
    } else if (sA < 0 && sB < 0) {
      // Round the outside of the turn: outside either outer face, as two pieces that do not overlap.
      const a = outer(nA, wk);
      keep = [[a], [{ ...a, nx: -a.nx, ny: -a.ny }, outer(nB, wB)]];
    } else {
      // Beside one leg, beyond the corner from the other: that leg's outer face alone.
      keep = [sA < 0 ? [outer(nA, wk)] : [outer(nB, wB)]];
    }
    out.cuts.push({ ...p, reach: reachFor(Math.max(wk, wB)), keep, extend: 0 });
  }
  return out;
}
