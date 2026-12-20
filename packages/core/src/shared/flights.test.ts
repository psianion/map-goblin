import { describe, expect, it } from 'vitest';
import type { Level, StairwayChild } from './types';
import {
  autoShade,
  floorFlightLength,
  flightHeightAt,
  flightShape,
  inFlight,
  levelDirection,
  spanFlight,
  stairwayFlight,
  spiralFromDrag,
  spiralNodes,
  stepOf,
  STEP_EDGE_GAP,
  STEP_MAX,
  STEP_MIN,
  STEP_WIDTH_MAX,
  STEP_WIDTH_MIN,
  takesRises,
} from './flights';

type Vec = [number, number];

const way = (nodes: Vec[], extra: Partial<StairwayChild> = {}): StairwayChild => ({
  id: 'w',
  name: 'Stairs',
  childType: 'stairway',
  visible: true,
  contours: [nodes],
  width: 2,
  curve: false,
  ...extra,
});

const depth = (t: { from: number; to: number }) => t.to - t.from;

describe('steps along a flight', () => {
  it('lays round(length / step) steps, at least one, spread evenly so none is a sliver', () => {
    const shape = flightShape([[0, 0], [0, 3.1]], 2, 0.5, false)!;
    expect(shape.treads).toHaveLength(6);
    for (const t of shape.treads) expect(depth(t)).toBeCloseTo(3.1 / 6, 9);
    expect(flightShape([[0, 0], [0, 0.1]], 2, 0.5, false)!.treads).toHaveLength(1);
  });

  it('keeps each step square across the line, as wide as the flight', () => {
    const shape = flightShape([[0, 0], [4, 0]], 2, 1, false)!;
    const [hl, hr, lr, ll] = shape.treads[0].corners;
    // Travelling east, left of travel on screen is north (y down).
    expect(hl).toEqual([0, -1]);
    expect(hr).toEqual([0, 1]);
    expect(lr[0]).toBeCloseTo(1);
    expect(ll[1]).toBeCloseTo(-1);
  });

  it('cuts a curve into wedges between cross-sections, never folding on the inside', () => {
    const arc: Vec[] = Array.from({ length: 25 }, (_, k) => [3 * Math.cos((Math.PI * k) / 24), 3 * Math.sin((Math.PI * k) / 24)]);
    const shape = flightShape(arc, 2, 0.5, true)!;
    expect(shape.landings).toHaveLength(0);
    for (const t of shape.treads) {
      const [hl, hr, lr, ll] = t.corners;
      const outer = Math.hypot(hl[0] - ll[0], hl[1] - ll[1]);
      const inner = Math.hypot(hr[0] - lr[0], hr[1] - lr[1]);
      // One side is longer than the other: a wedge.
      expect(Math.abs(outer - inner)).toBeGreaterThan(0.05);
      expect(Math.min(outer, inner)).toBeGreaterThan(0);
    }
  });

  it('outlines the flight down its left and back up its right', () => {
    const shape = flightShape([[0, 0], [0, 4]], 2, 1, false)!;
    expect(shape.footprint).toHaveLength(10);
    expect(inFlight(shape, 0.5, 2)).toBe(true);
    expect(inFlight(shape, 1.5, 2)).toBe(false);
    expect(inFlight(shape, 0, 4.5)).toBe(false);
  });

  it('lays a landing at a sharp bend with Curve off, and steps each run on its own', () => {
    const shape = flightShape([[0, 0], [0, 5], [5, 5]], 2, 0.5, false)!;
    expect(shape.landings).toHaveLength(1);
    // The landing is the square where the two runs meet.
    const xs = shape.landings[0].outline.map((p) => p[0]);
    const ys = shape.landings[0].outline.map((p) => p[1]);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((v) => +v.toFixed(6))).toEqual([-1, 1, 4, 6]);
    // Each run is 4 cells after the landing takes its half: 8 steps each.
    expect(shape.treads).toHaveLength(16);
    expect(inFlight(shape, 0, 5)).toBe(true);
    expect(inFlight(shape, 3, 5)).toBe(true);
    expect(inFlight(shape, 3, 3)).toBe(false);
    // With Curve on, the same line has no landing.
    expect(flightShape([[0, 0], [0, 5], [5, 5]], 2, 0.5, true)!.landings).toHaveLength(0);
  });

  it('keeps a step to the dials’ range, its kit’s own where it says none', () => {
    expect(stepOf({}, undefined)).toBe(0.2);
    expect(stepOf({}, 0.4)).toBe(0.4);
    expect(stepOf({ step: 0.05 }, 0.4)).toBe(STEP_MIN);
    expect(stepOf({ step: 3 }, 0.4)).toBe(STEP_MAX);
  });
});

describe('which end is high', () => {
  const ground = (_x: number, y: number) => (y < 0 ? 2 : 0);

  it('on its own level: the end on higher ground, whichever node it is', () => {
    const f = stairwayFlight(way([[0, 4], [0, 0]]), { ground })!;
    expect(f.line[0][1]).toBe(0);
    expect([f.high, f.low]).toEqual([2, 0]);
    expect(f.far).toBe('low');
  });

  it('on level ground at both ends: the first node is the top', () => {
    const f = stairwayFlight(way([[0, 4], [0, 8]]), { ground })!;
    expect(f.line[0]).toEqual([0, 4]);
    expect(f.high).toBe(f.low);
  });

  it('leading to another level: toward it, by the levels’ heights, then by their order', () => {
    const levels: Level[] = [
      { id: 'up', name: 'First floor', height: 3 },
      { id: 'ground', name: 'Ground' },
      { id: 'cellar', name: 'Cellar', height: -3 },
    ];
    const toUp = stairwayFlight(way([[0, 4], [0, 8]], { toLevelId: 'up' }), { ground, levels, levelId: 'ground' })!;
    expect(toUp.toLevel).toBe('above');
    expect(toUp.far).toBe('high');
    expect(toUp.line[0]).toEqual([0, 4]);
    expect(toUp.high - toUp.low).toBe(3);
    const toCellar = stairwayFlight(way([[0, 4], [0, 8]], { toLevelId: 'cellar' }), { ground, levels, levelId: 'ground' })!;
    expect(toCellar.toLevel).toBe('below');
    expect(toCellar.far).toBe('low');
    expect(toCellar.shade).toBe(0.88);
    // Equal heights: the list's order, top first.
    const flat: Level[] = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
    expect(levelDirection(flat, 'b', 'a')).toBe('above');
    expect(levelDirection(flat, 'a', 'b')).toBe('below');
    expect(floorFlightLength(levels, 'ground', 'up')).toBe(3);
    expect(floorFlightLength(flat, 'a', 'b')).toBe(2);
  });

  it('on level ground set to go up: its last node is the top, which lightens, and its first is where it starts', () => {
    const up = stairwayFlight(way([[0, 4], [0, 8]], { rises: true }), { ground })!;
    expect(up.line[0]).toEqual([0, 8]);
    expect(up.far).toBe('high');
    expect(up.high).toBe(up.low);
    expect(takesRises(way([[0, 4], [0, 8]]), { ground })).toBe(true);
    // Between two ground heights, or to another level, it works the way out itself.
    const slope = stairwayFlight(way([[0, 4], [0, -4]], { rises: true }), { ground })!;
    expect([slope.far, slope.line[0][1]]).toEqual(['low', -4]);
    expect(takesRises(way([[0, 4], [0, -4]]), { ground })).toBe(false);
    const levels: Level[] = [{ id: 'up', name: 'First floor', height: 3 }, { id: 'ground', name: 'Ground' }];
    expect(takesRises(way([[0, 4], [0, 8]], { toLevelId: 'up' }), { ground, levels, levelId: 'ground' })).toBe(false);
  });

  it('keeps each railing on the side it was drawn on, whichever end is high, and blends one step unless set', () => {
    const drawn = { rails: { left: true } };
    expect(stairwayFlight(way([[0, 4], [0, 8]], drawn), { ground })!.rails).toEqual({ left: true, right: false });
    // Run the other way, the drawn left is the flight's right.
    expect(stairwayFlight(way([[0, 4], [0, 8]], { ...drawn, rises: true }), { ground })!.rails).toEqual({ left: false, right: true });
    expect(stairwayFlight(way([[0, 4], [0, 8]]), { ground })!.rails).toBeUndefined();
    expect(stairwayFlight(way([[0, 4], [0, 8]]), { ground })!.blend).toBe(1);
    expect(stairwayFlight(way([[0, 4], [0, 8]], { blend: 9 }), { ground })!.blend).toBe(3);
    expect(spanFlight({ top: [[0, 0], [2, 0]], down: [0, 1], length: 1, high: 1, drop: 1 }, {})!.blend).toBeUndefined();
  });
});

describe('height part-way and the shade', () => {
  it('stands a point inside a flight between its ends by how far along it is', () => {
    const f = spanFlight({ top: [[0, 0], [2, 0]], down: [0, 1], length: 4, high: 2, drop: 2 }, {})!;
    expect(flightHeightAt(f, 1, 0.001)).toBeCloseTo(2, 2);
    expect(flightHeightAt(f, 1, 2)).toBeCloseTo(1, 9);
    expect(flightHeightAt(f, 1, 3.999)).toBeCloseTo(0, 2);
    expect(flightHeightAt(f, 3, 2)).toBeNull();
  });

  it('takes the automatic shade from the drop, deeper into the level below', () => {
    expect(autoShade(0, null)).toBe(0.3);
    expect(autoShade(1, null)).toBe(0.3);
    expect(autoShade(2, null)).toBeCloseTo(0.45);
    expect(autoShade(5, null)).toBe(0.6);
    expect(autoShade(5, 'below')).toBe(0.88);
    const own = spanFlight({ top: [[0, 0], [2, 0]], down: [0, 1], length: 4, high: 2, drop: 2 }, { shade: 0.2, shadeLength: 0.5 })!;
    expect([own.shade, own.shadeLength]).toEqual([0.2, 0.5]);
  });
});

describe('curves, after the first look', () => {
  /** Whether segments a–b and c–d cross inside both (touching at an end does not count). */
  const cross = (a: Vec, b: Vec, c: Vec, d: Vec): boolean => {
    const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
    if (Math.abs(den) < 1e-12) return false;
    const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den;
    const u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / den;
    return t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6;
  };

  it('never lets two steps’ edges cross on the inside of a bend tighter than half the width', () => {
    // Two cells wide round a half circle of radius 0.6: the inside would fold.
    const arc: Vec[] = Array.from({ length: 49 }, (_, k) => [0.6 * Math.cos((Math.PI * k) / 48), 0.6 * Math.sin((Math.PI * k) / 48)]);
    const shape = flightShape(arc, 2, 0.2, true)!;
    const edges = [[shape.treads[0].corners[0], shape.treads[0].corners[1]], ...shape.treads.map((t) => [t.corners[3], t.corners[2]])] as [Vec, Vec][];
    for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < Math.min(edges.length, i + 4); j++) expect(cross(edges[i][0], edges[i][1], edges[j][0], edges[j][1])).toBe(false);
  });

  it('flattens a curved stairway finely enough that its outer edge turns at every step', () => {
    const line = (stairwayFlight(way([[0, 0], [6, 0], [6, 6]], { curve: true }), {})!).line;
    for (let i = 1; i < line.length; i++) expect(Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1])).toBeLessThan(0.2);
  });

  it('gives both ends of a flight between floors the automatic 0.88', () => {
    expect(autoShade(2, 'above')).toBe(0.88);
    expect(autoShade(2, 'below')).toBe(0.88);
  });
});

describe('spirals from their own settings', () => {
  const spiral = (inner: number, sweep: number, extra: Partial<StairwayChild> = {}) =>
    way([], { spiral: { cx: 0, cy: 0, inner, start: 0, sweep }, width: 2, curve: true, step: 0.25, ...extra });
  const r = (p: Vec) => Math.hypot(p[0], p[1]);

  it('runs its line half the width out from the inner radius, and lays true wedges between its radii', () => {
    const f = stairwayFlight(spiral(1, 90), {})!;
    for (const p of f.line) expect(r(p)).toBeCloseTo(2, 9);
    for (const t of f.treads) {
      const radii = t.corners.map(r).sort((a, b) => a - b);
      expect(radii[0]).toBeCloseTo(1, 9);
      expect(radii[3]).toBeCloseTo(3, 9);
    }
    // Saved nodes come from the same settings: on the line, no more than 50 degrees apart.
    const nodes = spiralNodes({ cx: 0, cy: 0, inner: 1, start: 0, sweep: 90 }, 2);
    expect(nodes).toHaveLength(3);
    for (const p of nodes) expect(r(p)).toBeCloseTo(2, 9);
  });

  it('fans to its centre with inner 0, the outline still whole', () => {
    const f = stairwayFlight(spiral(0, 180), {})!;
    expect(f.treads.length).toBeGreaterThan(10);
    for (const t of f.treads) expect(Math.min(...t.corners.map(r))).toBeCloseTo(0, 9);
    expect(inFlight(f, 0.5, 0.5)).toBe(true);
    expect(inFlight(f, 0.5, -0.5)).toBe(false);
  });

  it('takes a sweep of 15 degrees, and closes a full turn with no gap and no step twice', () => {
    expect(stairwayFlight(spiral(1, 15), {})!.treads.length).toBeGreaterThanOrEqual(1);
    const f = stairwayFlight(spiral(1, 360), {})!;
    const first = f.treads[0].corners;
    const last = f.treads[f.treads.length - 1].corners;
    // The last step ends on the cross-section the first began on.
    expect(Math.hypot(last[3][0] - first[0][0], last[3][1] - first[0][1])).toBeLessThan(1e-9);
    expect(Math.hypot(last[2][0] - first[1][0], last[2][1] - first[1][1])).toBeLessThan(1e-9);
    const total = f.treads.reduce((s, t) => s + (t.to - t.from), 0);
    expect(total).toBeCloseTo(2 * Math.PI * 2, 9);
    // Anywhere in the ring is on it, the hole is not.
    expect(inFlight(f, 0, 2)).toBe(true);
    expect(inFlight(f, -2, 0.01)).toBe(true);
    expect(inFlight(f, 0.2, 0.2)).toBe(false);
  });

  it('makes a spiral from a drag: outer radius the reach, inner a third of it at least half a cell', () => {
    expect(spiralFromDrag([0, 0], [6, 0], 300)).toEqual({ spiral: { cx: 0, cy: 0, inner: 2, start: 0, sweep: 300 }, width: 4 });
    expect(spiralFromDrag([0, 0], [0, 1.2], 300).spiral.inner).toBe(0.5);
    expect(spiralFromDrag([0, 0], [0, 3], 720, 0).spiral).toMatchObject({ inner: 0, sweep: 360, start: 90 });
  });
});

describe('steps set by hand', () => {
  const at = (t: { from: number; to: number }) => [+t.from.toFixed(9), +t.to.toFixed(9)];

  it('moves a step’s front edge on a straight flight: that step grows, the next shrinks, the count holds', () => {
    const shape = flightShape([[0, 0], [0, 4]], 2, 1, false, { edges: [0.25, 0.6, 0.75] })!;
    expect(shape.treads.map(at)).toEqual([[0, 1], [1, 2.4], [2.4, 3], [3, 4]]);
  });

  it('keeps an edge STEP_EDGE_GAP from its neighbours and inside the flight', () => {
    const shape = flightShape([[0, 0], [0, 2]], 1, 1, false, { edges: [0.5, 0.5, 2] })!;
    const edges = shape.treads.slice(0, -1).map((t) => t.to);
    expect(edges[1] - edges[0]).toBeCloseTo(STEP_EDGE_GAP, 9);
    expect(edges[2]).toBeLessThanOrEqual(2 - STEP_EDGE_GAP + 1e-9);
    expect(shape.treads).toHaveLength(4);
  });

  it('follows the edges on a curve and on a spiral', () => {
    const arc: Vec[] = Array.from({ length: 25 }, (_, k) => [3 * Math.cos((Math.PI * k) / 24), 3 * Math.sin((Math.PI * k) / 24)]);
    const curved = flightShape(arc, 2, 1, true, { edges: [0.5] })!;
    expect(curved.treads).toHaveLength(2);
    expect(curved.treads[0].to / curved.length).toBeCloseTo(0.5, 9);
    const spiral = stairwayFlight(way([], { spiral: { cx: 0, cy: 0, inner: 1, start: 0, sweep: 180 }, width: 2, curve: true, stepEdges: [0.25] }), {})!;
    expect(spiral.treads).toHaveLength(2);
    expect(spiral.treads[0].to / spiral.length).toBeCloseTo(0.25, 9);
  });

  it('keeps edges out of a landing, each in the run it falls in', () => {
    // Two runs of 4 cells with a two-cell landing between; an edge asked inside it lands on the run beside it.
    const shape = flightShape([[0, 0], [0, 5], [5, 5]], 2, 1, false, { edges: [0.1, 0.48, 0.8] })!;
    expect(shape.landings).toHaveLength(1);
    for (const t of shape.treads) {
      const mid = (t.from + t.to) / 2;
      expect(mid < 4 || mid > 6).toBe(true);
    }
    expect(shape.treads).toHaveLength(5);
  });

  it('gives each step its own width, evenly about the line, and the outline follows', () => {
    const shape = flightShape([[0, 0], [0, 3]], 2, 1, false, { widths: [0, 4, 0] })!;
    const spans = shape.treads.map((t) => Math.hypot(t.corners[0][0] - t.corners[1][0], t.corners[0][1] - t.corners[1][1]));
    expect(spans.map((v) => +v.toFixed(9))).toEqual([2, 4, 2]);
    expect(inFlight(shape, 1.8, 1.5)).toBe(true);
    expect(inFlight(shape, 1.8, 0.5)).toBe(false);
    // Widths are kept to their range.
    const wide = flightShape([[0, 0], [0, 2]], 2, 1, false, { widths: [40, 0.1] })!;
    const w = wide.treads.map((t) => Math.hypot(t.corners[0][0] - t.corners[1][0], t.corners[0][1] - t.corners[1][1]));
    expect(w.map((v) => +v.toFixed(9))).toEqual([STEP_WIDTH_MAX, STEP_WIDTH_MIN]);
  });

  it('keeps the count of hand-set widths whatever the length, and widths on a spiral and with landings', () => {
    expect(flightShape([[0, 0], [0, 9]], 2, 1, false, { widths: [0, 3, 0] })!.treads).toHaveLength(3);
    const spiral = stairwayFlight(way([], { spiral: { cx: 0, cy: 0, inner: 1, start: 0, sweep: 90 }, width: 2, curve: true, stepWidths: [0, 1] }), {})!;
    const radii = spiral.treads[1].corners.map((p) => Math.hypot(p[0], p[1])).sort((a, b) => a - b);
    expect([radii[0], radii[3]].map((v) => +v.toFixed(9))).toEqual([1.5, 2.5]);
    const bent = flightShape([[0, 0], [0, 5], [5, 5]], 2, 1, false, { widths: [0, 0, 3, 0, 0, 0, 0, 0] })!;
    expect(bent.treads).toHaveLength(8);
    expect(bent.landings).toHaveLength(1);
  });
});
