// The fog mask's contracts, pinned against the *plan*: which cells the mask opens, on which
// level, and the feather and scrim built off it. No GPU and no Clipper — the whole point of
// splitting the compositor in two is that this half needs neither.

import { describe, expect, it } from 'vitest';
import type { Polygon } from '@dnd/core/src/geometry/GeometryEngine';
import { getCell, regionOf, setCells, type RegionMask } from '@dnd/mechanics/fog';
import {
  BLUR_SIGMA_PER_STRENGTH,
  COVER_MARGIN,
  EDGE_FEATHER_CELLS,
  FRAME_SHADOW_CELLS,
  FRAME_SHADOW_DEPTH,
  MASK_LIVE,
  OWN_CLEAR_FEATHER,
  ROCK_FIND,
  WALL_BLUR_CELLS,
  WALL_RAMP_CELLS,
  beyondCells,
  blurPasses,
  cellTexture,
  discoveredWalls,
  edgeBand,
  edgeBlurCells,
  edgeCover,
  edgeFeather,
  edgeProfile,
  edgeRampEnds,
  edgeShown,
  frameShadow,
  insetRing,
  SHUT_FADE_CELLS,
  shutRuns,
  takenBack,
  type ShutRun,
  onMapSample,
  ownClearAt,
  ownClearing,
  ownDisc,
  tierPlan,
  wallCut,
  type DrawOp,
  type DrawPlan,
  type TierTarget,
  type WallBand,
} from './tierPlan';

const FRAME = { minX: 0, minY: 0, maxX: 24, maxY: 8 };

const opsOn = (plan: DrawPlan, target: TierTarget): DrawOp[] => plan.ops.filter((op) => op.target === target);

/** Whether the mask's cells op opens a world cell: its texel is white. */
const opened = (plan: DrawPlan, col: number, row: number): boolean => {
  const op = opsOn(plan, 'mask').find((o): o is Extract<DrawOp, { kind: 'cells' }> => o.kind === 'cells');
  if (!op) return false;
  return op.cells.data[(row * op.cells.cols + col) * 4 + 3] === 255;
};

describe('tierPlan — the mask is the frame minus the cleared cells', () => {
  // The two-level fixture's question in miniature: a record per level, the plan handed one.
  const upper = setCells(regionOf(FRAME)!, [
    [2, 2],
    [3, 2],
  ]);
  const lower = setCells(regionOf(FRAME)!, [[10, 5]]);
  const cleared: Record<string, ReturnType<typeof regionOf>> = { upper, lower };

  it('opens exactly the cleared cells of the level shown and covers everything else', () => {
    const plan = tierPlan({ frame: FRAME, cleared: cleared.upper });
    expect(plan.cells).toBe(2);
    expect(opened(plan, 2, 2)).toBe(true);
    expect(opened(plan, 3, 2)).toBe(true);
    for (const [c, r] of [
      [0, 0],
      [4, 2],
      [2, 3],
      [23, 7],
    ] as const) {
      expect(opened(plan, c, r)).toBe(false);
    }
  });

  it('opens nothing of another level', () => {
    const plan = tierPlan({ frame: FRAME, cleared: cleared.upper });
    expect(getCell(cleared.lower, 10, 5)).toBe(true);
    expect(opened(plan, 10, 5)).toBe(false);
    const other = tierPlan({ frame: FRAME, cleared: cleared.lower });
    expect(opened(other, 10, 5)).toBe(true);
    expect(opened(other, 2, 2)).toBe(false);
  });

  it('draws no cells at all with nothing cleared: the whole frame is fogged', () => {
    const plan = tierPlan({ frame: FRAME });
    expect(plan.cells).toBe(0);
    expect(opsOn(plan, 'mask')).toEqual([]);
    expect(tierPlan({ frame: FRAME, cleared: regionOf(FRAME) }).cells).toBe(0);
  });

  it('covers nothing for a seat with no frame', () => {
    expect(tierPlan({ frame: null, cleared: upper })).toMatchObject({ cover: null, ops: [] });
  });

  it('covers the frame and a margin round it', () => {
    const plan = tierPlan({ frame: FRAME });
    expect(plan.cover).toEqual({
      minX: -COVER_MARGIN,
      minY: -COVER_MARGIN,
      maxX: FRAME.maxX + COVER_MARGIN,
      maxY: FRAME.maxY + COVER_MARGIN,
    });
    // Nothing cleared, so nothing past the frame reads as shown either.
    expect(plan.beyond).toEqual([]);
  });

  it('paints the seat’s own token over the record, and opens the scrim round it', () => {
    const TOKEN: Polygon = [
      [7, 6],
      [8, 6],
      [8, 7],
      [7, 7],
    ];
    const plan = tierPlan({ frame: FRAME, cleared: upper, own: [TOKEN] });
    const mask = opsOn(plan, 'mask');
    expect(mask.map((o) => o.kind)).toEqual(['cells', 'polys']);
    expect(mask[1]).toMatchObject({ kind: 'polys', polys: [TOKEN], grow: 0, blend: 'normal' });
    const scrim = opsOn(plan, 'scrim');
    expect(scrim.at(-1)).toMatchObject({ kind: 'polys', blend: 'erase', polys: [ownDisc(ownClearing(TOKEN))] });
  });

  it('builds the feather off the finished mask, and opens the scrim the band round the cleared cells', () => {
    const plan = tierPlan({ frame: FRAME, cleared: upper, band: 0.95 });
    expect(opsOn(plan, 'edge')).toEqual([{ kind: 'sprite', target: 'edge', source: 'mask', blend: 'normal', featherCells: EDGE_FEATHER_CELLS }]);
    // The two cleared cells are one run, grown by the band the cloud thins across.
    expect(opsOn(plan, 'scrim')).toEqual([
      { kind: 'rect', target: 'scrim', rect: plan.cover, color: 0x000000, blend: 'normal' },
      {
        kind: 'polys',
        target: 'scrim',
        polys: [
          [
            [2, 2],
            [4, 2],
            [4, 3],
            [2, 3],
          ],
        ],
        grow: 0.95,
        color: MASK_LIVE,
        blend: 'erase',
      },
    ]);
  });
});

describe('tierPlan — the record as a texture', () => {
  it('carries every bit of the record into texture bytes one for one', () => {
    const record = setCells(regionOf(FRAME)!, [
      [0, 0],
      [5, 3],
      [23, 7],
    ]);
    const tex = cellTexture(record)!;
    expect([tex.cols, tex.rows, tex.minX, tex.minY]).toEqual([24, 8, 0, 0]);
    const lit: string[] = [];
    for (let row = 0; row < tex.rows; row++) {
      for (let col = 0; col < tex.cols; col++) {
        const i = (row * tex.cols + col) * 4;
        if (tex.data[i + 3] === 255) lit.push(`${col},${row}`);
        // Premultiplied: a set texel is white all through, an unset one transparent black.
        expect([...tex.data.slice(i, i + 4)]).toEqual(tex.data[i + 3] === 255 ? [255, 255, 255, 255] : [0, 0, 0, 0]);
      }
    }
    expect(lit).toEqual(['0,0', '5,3', '23,7']);
  });

  it('is nothing at all for a record with no bits set', () => {
    expect(cellTexture(regionOf(FRAME))).toBeNull();
    expect(cellTexture(undefined)).toBeNull();
  });

  it('uploads it white, unblurred, the sampler being the whole smoothing', () => {
    const plan = tierPlan({ frame: FRAME, cleared: setCells(regionOf(FRAME)!, [[1, 1]]) });
    expect(opsOn(plan, 'mask')[0]).toMatchObject({ kind: 'cells', color: MASK_LIVE, blurCells: 0, blend: 'normal' });
  });
});

// ── Pass 2: the players' cloud, thinning across the painted line ─────────────
//
// The soft copy is the cell texture through its linear sampler (a ramp a cell wide) blurred by
// `edgeBlurCells`, and `edgeShown` stretches the band's ends to 0 and 1. Checked two ways: the
// analytic `edgeProfile` across a straight edge, and a texel model of the real mask blurred
// (separable Gaussian) round an L of cells and along a staircase.
describe('the players’ edge (pass 2)', () => {
  it('reads half on the painted line, full cloud a band into the fog and clear a band into the ground, at every fade', () => {
    for (const fade of [1, 1.5, 2, 3, 4]) {
      const band = edgeBand(fade);
      const ends = edgeRampEnds(fade);
      const shown = (x: number): number => edgeShown(edgeProfile(x, fade), ends);
      expect(shown(0)).toBeCloseTo(0.5, 6);
      expect(shown(-band)).toBeCloseTo(0, 6);
      expect(shown(band)).toBeCloseTo(1, 6);
      expect(shown(-band - 0.05)).toBe(0);
      expect(shown(band + 0.05)).toBe(1);
      expect(shown(-band / 2)).toBeGreaterThan(0.02);
      expect(shown(band / 2)).toBeLessThan(0.98);
    }
    // Three quarters of a cell each side at the default Edge softness.
    expect(edgeBand(2)).toBe(0.75);
  });

  it('widens with fade: a softer edge spends the band over more ground', () => {
    const at = (fade: number) => edgeShown(edgeProfile(-0.4, fade), edgeRampEnds(fade));
    expect(at(1)).toBe(0);
    expect(at(2)).toBeGreaterThan(0);
    expect(at(4)).toBeGreaterThan(at(2));
    expect(edgeBlurCells(4)).toBeGreaterThan(edgeBlurCells(2));
  });

  it('covers in full at the band’s fog end and not at all at its clear end, whatever the cloud’s density', () => {
    for (const den of [0, 0.25, 0.5, 0.75, 1]) {
      expect(edgeCover(0, den)).toBe(1);
      expect(edgeCover(1, den)).toBe(0);
      // …and only ever falls as the ground clears: the wisps move the cut, never fold it back.
      let prev = 1;
      for (let m = 0; m <= 1.0001; m += 0.005) {
        const c = edgeCover(Math.min(1, m), den);
        expect(c).toBeLessThanOrEqual(prev + 1e-12);
        prev = c;
      }
    }
    expect(edgeCover(0.5, 0.5)).toBeCloseTo(0.5, 9);
    // The density moves the half-way point about: wisps, not a blurred line.
    expect(edgeCover(0.5, 0.9)).toBeLessThan(0.4);
    expect(edgeCover(0.5, 0.1)).toBeGreaterThan(0.6);
  });

  // A texel model of the mask: `R` texels a cell, the cell texture through a linear sampler,
  // then a separable Gaussian of the soft copy's σ.
  const N = 16;
  const R = 6;
  const W = N * R;
  const softOf = (cell: (i: number, j: number) => number, fade: number): ((x: number, y: number) => number) => {
    const tent = (x: number, y: number): number => {
      const [fx, fy] = [x - 0.5, y - 0.5];
      const [i, j] = [Math.floor(fx), Math.floor(fy)];
      const [tx, ty] = [fx - i, fy - j];
      return (cell(i, j) * (1 - tx) + cell(i + 1, j) * tx) * (1 - ty) + (cell(i, j + 1) * (1 - tx) + cell(i + 1, j + 1) * tx) * ty;
    };
    const at = (a: Float64Array, x: number, y: number): number => a[Math.min(W - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))];
    const c = new Float64Array(W * W);
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) c[y * W + x] = tent((x + 0.5) / R, (y + 0.5) / R);
    const sigma = BLUR_SIGMA_PER_STRENGTH * edgeBlurCells(fade) * R;
    const rad = Math.ceil(3 * sigma);
    const k = Array.from({ length: 2 * rad + 1 }, (_, i) => Math.exp(-((i - rad) ** 2) / (2 * sigma * sigma)));
    const sum = k.reduce((p, q) => p + q, 0);
    const pass = (src: Float64Array, dx: number, dy: number): Float64Array => {
      const out = new Float64Array(W * W);
      for (let y = 0; y < W; y++)
        for (let x = 0; x < W; x++) {
          let v = 0;
          for (let i = -rad; i <= rad; i++) v += k[i + rad] * at(src, x + i * dx, y + i * dy);
          out[y * W + x] = v / sum;
        }
      return out;
    };
    const blurred = pass(pass(c, 1, 0), 0, 1);
    return (x, y) => {
      const [fx, fy] = [x * R - 0.5, y * R - 0.5];
      const [i, j] = [Math.floor(fx), Math.floor(fy)];
      const [tx, ty] = [fx - i, fy - j];
      return (at(blurred, i, j) * (1 - tx) + at(blurred, i + 1, j) * tx) * (1 - ty) + (at(blurred, i, j + 1) * (1 - tx) + at(blurred, i + 1, j + 1) * tx) * ty;
    };
  };

  it('matches the analytic profile across a straight painted edge', () => {
    // Clear west of x = 8, fogged east of it.
    const soft = softOf((i) => (i < 8 ? 1 : 0), 2);
    for (const d of [-0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75]) expect(Math.abs(soft(8 - d, 8) - edgeProfile(d, 2))).toBeLessThan(0.02);
  });

  it('leaves at most a light cloud on the centre of every painted cell of an L, and its fogged neighbours under cloud', () => {
    const lit = new Set(['6,6', '6,7', '6,8', '7,8', '8,8']);
    const soft = softOf((i, j) => (lit.has(`${i},${j}`) ? 1 : 0), 2);
    const ends = edgeRampEnds(2);
    for (const key of lit) {
      const [i, j] = key.split(',').map(Number) as [number, number];
      // An arm one cell wide has the fog half a cell off on both sides: the most cloud any painted cell keeps.
      expect(edgeCover(edgeShown(soft(i + 0.5, j + 0.5), ends), 0.5)).toBeLessThan(0.25);
    }
    // A fogged cell beside the L, and the one tucked in its corner: under the cloud at their centres.
    for (const [i, j] of [
      [5, 7],
      [6, 9],
      [7, 7],
    ] as const) {
      expect(edgeShown(soft(i + 0.5, j + 0.5), ends)).toBeLessThan(0.5);
    }
  });

  it('falls off monotone across a staircase, with no hard step', () => {
    // Cell (i, j) is clear when i + j <= 16: a 45° staircase through the middle.
    const soft = softOf((i, j) => (i < 0 || j < 0 ? 1 : i >= N || j >= N ? 0 : i + j <= N ? 1 : 0), 2);
    const ends = edgeRampEnds(2);
    const c0 = (N + 1) / 2;
    const at = (d: number, along: number): number => edgeShown(soft(c0 + (d + along) / Math.SQRT2, c0 + (d - along) / Math.SQRT2), ends);
    for (const along of [0, 0.25, 0.5, 0.75]) {
      let prev = at(-2, along);
      for (let d = -2 + 0.01; d <= 2; d += 0.01) {
        const v = at(d, along);
        expect(v).toBeLessThanOrEqual(prev + 1e-9);
        expect(prev - v).toBeLessThan(0.03);
        prev = v;
      }
    }
  });
});

// ── T13: the seat's own token, cleared round ────────────────────────────────
describe("the seat's own clearing (T13, §2.8)", () => {
  const TOKEN: Polygon = [
    [7, 22],
    [8, 22],
    [8, 23],
    [7, 23],
  ];
  const own = ownClearing(TOKEN);

  it('is centred on the token, clear over it and gone a feather past it', () => {
    expect(own).toEqual({ x: 7.5, y: 22.5, inner: 0.5, outer: 0.5 + OWN_CLEAR_FEATHER });
    expect(ownClearAt(7.5, 22.5, [own])).toBe(1);
    expect(ownClearAt(7.9, 22.5, [own])).toBe(1);
    expect(ownClearAt(7.5 + own.outer, 22.5, [own])).toBe(0);
    expect(ownClearAt(7.5, 22.5 + own.outer + 1, [own])).toBe(0);
  });

  it('is round: the same at the same distance in every direction', () => {
    for (const r of [0.6, 1, 1.5, 2, 2.4]) {
      const ring = Array.from({ length: 24 }, (_, i) => {
        const a = (2 * Math.PI * i) / 24;
        return ownClearAt(own.x + r * Math.cos(a), own.y + r * Math.sin(a), [own]);
      });
      expect(Math.max(...ring) - Math.min(...ring)).toBeLessThan(1e-9);
    }
  });

  it('is feathered: monotone outward, no step, about a cell and a half from 95 % to 5 %', () => {
    const rs = Array.from({ length: 401 }, (_, i) => i * 0.01);
    const v = rs.map((r) => ownClearAt(own.x + r, own.y, [own]));
    for (let i = 1; i < v.length; i++) {
      expect(v[i]).toBeLessThanOrEqual(v[i - 1]);
      expect(v[i - 1] - v[i]).toBeLessThan(0.02);
    }
    const first = (t: number): number => rs[v.findIndex((y) => y <= t)];
    expect(first(0.05) - first(0.95)).toBeGreaterThan(1.3);
    expect(first(0.05) - first(0.95)).toBeLessThan(1.7);
  });

  it('opens the scrim over its whole disc, centred on the token', () => {
    const disc = ownDisc(own);
    for (let i = 0; i < 64; i++) {
      const a = (2 * Math.PI * i) / 64;
      const [x, y] = [own.x + own.outer * Math.cos(a), own.y + own.outer * Math.sin(a)];
      // Inside the polygon: on the inner side of every edge of a convex, counter-clockwise ring.
      const inside = disc.every(([x1, y1], k) => {
        const [x2, y2] = disc[(k + 1) % disc.length];
        return (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1) >= -1e-9;
      });
      expect(inside).toBe(true);
    }
    const cx = disc.reduce((s, p) => s + p[0], 0) / disc.length;
    const cy = disc.reduce((s, p) => s + p[1], 0) / disc.length;
    expect(cx).toBeCloseTo(7.5, 9);
    expect(cy).toBeCloseTo(22.5, 9);
  });
});

// ── T6: a crisp map edge, a soft shadow past it ─────────────────────────────
//
// No GL in this lane, so the shader's edge is checked through its TS twins (`onMapSample`,
// `frameShadow`, `edgeFeather`) over a one-row model of the mask as texels, blurred the way
// Pixi 8.17's BlurFilter does it: five Gaussian taps a pass, the first pass `strength /
// sqrt(sum of 4^-i)` texels apart and each later pass half that (`_applyOptimized`), every tap
// a linear read. A straight edge is a 1-D question, and the blur is separable.
describe('the map edge, crisp (T6)', () => {
  const TAPS = [0.153388, 0.221461, 0.250301, 0.221461, 0.153388];
  const read = (row: readonly number[], at: number): number => {
    const c = Math.min(row.length - 1, Math.max(0, at));
    const i = Math.floor(c);
    const f = c - i;
    return row[i] * (1 - f) + row[Math.min(row.length - 1, i + 1)] * f;
  };
  const pixiBlur = (row: readonly number[], strength: number, passes: number): number[] => {
    let sum = 0;
    for (let i = 0; i < passes; i++) sum += 4 ** -i;
    let spacing = strength / Math.sqrt(sum);
    let out = [...row];
    for (let p = 0; p < passes; p++) {
      const from = out;
      out = from.map((_, i) => TAPS.reduce((v, w, k) => v + w * read(from, i + (k - 2) * spacing), 0));
      spacing /= 2;
    }
    return out;
  };

  /**
   * One row of texels from x = -8 to 8 cells at `scale` texels a cell, the map's right edge at
   * x = 0. `tier(x)` is the hard mask; the feather's source is its coverage, and with `beyond`
   * the cover past the frame counts as shown, as the plan now asks of both blurs.
   */
  const modelRow = (scale: number, tier: (x: number) => number, beyond: boolean, passes = blurPasses(scale)) => {
    const n = 16 * scale;
    const at = (i: number): number => -8 + (i + 0.5) / scale;
    const mask = Array.from({ length: n }, (_, i) => (at(i) >= 0 ? 0 : tier(at(i))));
    const coverage = Array.from({ length: n }, (_, i) => (at(i) >= 0 ? (beyond ? 1 : 0) : mask[i] > 0 ? 1 : 0));
    const edge = pixiBlur(coverage, EDGE_FEATHER_CELLS * scale, passes);
    const frame = { minX: -8, minY: -1, maxX: 0, maxY: 1 };
    /** The shader's maskAt for a world x on the row: held on the map, then the tier times its feather. */
    return (x: number): number => {
      const [sx] = onMapSample(x, 0, frame, 1.5 / scale);
      const t = (sx + 8) * scale - 0.5;
      return read(mask, t) * edgeFeather(read(edge, t));
    };
  };

  it('reads the interior tier right up to the frame: no falloff on any tier', () => {
    for (const tier of [0.5, 1]) {
      const m = modelRow(24, () => tier, true);
      for (const x of [-2, -1, -0.5, -0.1, -0.02, -0.001]) expect(m(x)).toBeCloseTo(tier, 6);
      // …where P8 read the void past the frame as hidden ground and faded every tier into it.
      const before = modelRow(24, () => tier, false, 3);
      expect(before(-0.1)).toBeLessThan(0.1 * tier);
    }
  });

  it('asks the plan to carry the cleared edge cells on past the frame, and only those', () => {
    const cleared = setCells(regionOf(FRAME)!, [
      [0, 0],
      [1, 0],
      [5, 0],
      [4, 2],
      [23, 3],
      [23, 7],
    ]);
    const plan = tierPlan({ frame: FRAME, cleared });
    const [c, f] = [plan.cover!, FRAME];
    const expected = [
      { minX: 0, minY: c.minY, maxX: 2, maxY: f.minY },
      { minX: 5, minY: c.minY, maxX: 6, maxY: f.minY },
      { minX: 23, minY: f.maxY, maxX: 24, maxY: c.maxY },
      { minX: c.minX, minY: 0, maxX: f.minX, maxY: 1 },
      { minX: f.maxX, minY: 3, maxX: c.maxX, maxY: 4 },
      { minX: f.maxX, minY: 7, maxX: c.maxX, maxY: 8 },
      { minX: c.minX, minY: c.minY, maxX: f.minX, maxY: f.minY },
      { minX: f.maxX, minY: f.maxY, maxX: c.maxX, maxY: c.maxY },
    ];
    expect(plan.beyond).toEqual(beyondCells(c, cleared));
    expect(plan.beyond).toHaveLength(expected.length);
    expect(plan.beyond).toEqual(expect.arrayContaining(expected));
    for (const r of plan.beyond!) {
      const overlapX = Math.min(r.maxX, FRAME.maxX) - Math.max(r.minX, FRAME.minX);
      const overlapY = Math.min(r.maxY, FRAME.maxY) - Math.max(r.minY, FRAME.minY);
      expect(overlapX <= 0 || overlapY <= 0).toBe(true);
    }
  });

  it('never samples the tier, the cloud or the shadow from past the frame for a point on the map', () => {
    const inset = 1.5 / 24;
    for (let x = -3; x <= 27; x += 0.25) {
      for (let y = -3; y <= 11; y += 0.25) {
        // Any point, warped any way: the tier is read on the map, the inset in from its edge.
        const [sx, sy] = onMapSample(x, y, FRAME, inset);
        expect(sx).toBeGreaterThanOrEqual(FRAME.minX + inset);
        expect(sx).toBeLessThanOrEqual(FRAME.maxX - inset);
        expect(sy).toBeGreaterThanOrEqual(FRAME.minY + inset);
        expect(sy).toBeLessThanOrEqual(FRAME.maxY - inset);
        const onMap = x >= FRAME.minX && x <= FRAME.maxX && y >= FRAME.minY && y <= FRAME.maxY;
        if (onMap) expect(frameShadow(x, y, FRAME)).toBe(0);
        // A point well on the map reads itself.
        if (x >= inset && x <= FRAME.maxX - inset && y >= inset && y <= FRAME.maxY - inset) {
          expect([sx, sy]).toEqual([x, y]);
        }
      }
    }
  });

  it('lays the shadow only past the frame, falling off smoothly over its width', () => {
    const STEP = 0.005;
    const d = Array.from({ length: Math.round(2 / STEP) + 1 }, (_, i) => i * STEP);
    const shade = d.map((t) => frameShadow(FRAME.maxX + t, 4, FRAME));
    expect(shade[0]).toBe(0); // on the edge itself: the map's, not the shadow's
    expect(shade[1]).toBeCloseTo(FRAME_SHADOW_DEPTH, 2);
    for (let i = 2; i < shade.length; i++) {
      expect(shade[i]).toBeLessThanOrEqual(shade[i - 1]);
      // No step anywhere along it: every 0.005 cell under 1% of the depth.
      expect(shade[i - 1] - shade[i]).toBeLessThan(0.01 * FRAME_SHADOW_DEPTH);
    }
    expect(frameShadow(FRAME.maxX + FRAME_SHADOW_CELLS, 4, FRAME)).toBe(0);
    expect(frameShadow(FRAME.maxX + 1.4 * FRAME_SHADOW_CELLS, 4, FRAME)).toBe(0);
    // It eases into the cloud rather than ending on a line.
    expect(frameShadow(FRAME.maxX + 0.95 * FRAME_SHADOW_CELLS, 4, FRAME)).toBeLessThan(0.01 * FRAME_SHADOW_DEPTH);
    // Rounded at a corner: the same reach diagonally as straight out.
    const r = 0.5;
    expect(frameShadow(FRAME.maxX + r / Math.SQRT2, FRAME.maxY + r / Math.SQRT2, FRAME)).toBeCloseTo(
      frameShadow(FRAME.maxX + r, 4, FRAME),
      9,
    );
  });

  // A memory running into hidden ground three cells inside the map. The analytic reference is
  // the same ramp through a true Gaussian of the blur's width (1.29 strength).
  const erf = (x: number): number => {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return x >= 0 ? y : -y;
  };
  const SIGMA = Math.sqrt(2 * (TAPS[0] * 4 + TAPS[1])) * EDGE_FEATHER_CELLS;
  const STEP = 0.005;
  const xs = Array.from({ length: Math.round(4 / STEP) + 1 }, (_, i) => -5 + i * STEP);
  const biggestStep = (m: (x: number) => number): number =>
    Math.max(...xs.slice(1).map((x, i) => m(x) - m(xs[i])));
  const smooth = biggestStep((x) => 0.5 * edgeFeather(0.5 * (1 + erf((x + 3) / (SIGMA * Math.SQRT2)))));
  const memory = (x: number): number => (x < -3 ? 0 : 0.5);

  it.each([6, 12, 24])('feathers between tiers as a clean gradient at %i texels a cell', (scale) => {
    const m = modelRow(scale, memory, true);
    expect(biggestStep(m)).toBeLessThanOrEqual(1.05 * smooth);
    for (let i = 1; i < xs.length; i++) expect(m(xs[i])).toBeGreaterThanOrEqual(m(xs[i - 1]) - 1e-12);
  });

  it('replaces a staircase: three passes at 24 texels a cell stepped every five texels', () => {
    expect(blurPasses(24)).toBe(6);
    expect(biggestStep(modelRow(24, memory, true, 3))).toBeGreaterThan(2 * smooth);
  });
});

// ── Part 1: a discovered wall, clear of the cloud ───────────────────────────
describe('a discovered wall (Part 1)', () => {
  /** A wall down the line x = 8, half a cell thick, drawn across the whole frame. */
  const WALL: WallBand = {
    points: [
      [8, 0],
      [8, 8],
    ],
    closed: false,
    half: 0.25,
  };
  /** Two cleared cells west of the wall, against it. */
  const west = setCells(regionOf(FRAME)!, [
    [7, 2],
    [7, 3],
  ]);
  type LinesOp = Extract<DrawOp, { kind: 'lines' }>;
  const linesOn = (plan: DrawPlan, target: TierTarget): LinesOp[] =>
    opsOn(plan, target).filter((o): o is LinesOp => o.kind === 'lines');

  it('cuts the stretch a cleared cell touches out of the cloud, blurred for its ramp, and out of the scrim to its edge', () => {
    const plan = tierPlan({ frame: FRAME, cleared: west, band: 0.95, walls: [WALL] });
    const [wall] = linesOn(plan, 'wall');
    // The stretches from y = 1.5 to 4.5 come within the wall's half width of the two cells' squares.
    const seen: WallBand = {
      points: [1.5, 2, 2.5, 3, 3.5, 4, 4.5].map((y): [number, number] => [8, y]),
      closed: false,
      half: 0.25,
    };
    expect(wall).toEqual({ kind: 'lines', target: 'wall', lines: [seen], blurCells: WALL_BLUR_CELLS, color: MASK_LIVE, blend: 'normal' });
    // Through the scrim exactly as drawn, after the cleared cells' own hole: no blur, so no wider.
    const scrim = opsOn(plan, 'scrim');
    expect(scrim.at(-1)).toEqual({ kind: 'lines', target: 'scrim', lines: [seen], blurCells: 0, color: MASK_LIVE, blend: 'erase' });
    // …and after the feather: the mask and its blurs never see it.
    expect(opsOn(plan, 'mask').some((o) => o.kind === 'lines')).toBe(false);
    expect(opsOn(plan, 'edge')).toHaveLength(1);
  });

  it('is discovered from either side, and not at all with no cleared cell touching it', () => {
    const east = setCells(regionOf(FRAME)!, [
      [8, 2],
      [8, 3],
    ]);
    expect(discoveredWalls([WALL], east)).toEqual(discoveredWalls([WALL], west));
    // A cell a whole cell off the wall does not touch it.
    const off = setCells(regionOf(FRAME)!, [[6, 2]]);
    expect(discoveredWalls([WALL], off)).toEqual([]);
    expect(linesOn(tierPlan({ frame: FRAME, cleared: off, walls: [WALL] }), 'wall')).toEqual([]);
    expect(linesOn(tierPlan({ frame: FRAME, walls: [WALL] }), 'scrim')).toEqual([]);
  });

  it('keeps a ring whole once every stretch of it is touched, and joins runs across its seam', () => {
    const ring: WallBand = {
      points: [
        [2, 2],
        [5, 2],
        [5, 5],
        [2, 5],
      ],
      closed: true,
      half: 0.25,
    };
    const inside: [number, number][] = [];
    for (let c = 2; c < 5; c++) for (let r = 2; r < 5; r++) inside.push([c, r]);
    expect(discoveredWalls([ring], setCells(regionOf(FRAME)!, inside))).toEqual([ring]);
    // The corner cell at the seam: one run round the corner, not two.
    const corner = discoveredWalls([ring], setCells(regionOf(FRAME)!, [[2, 2]]));
    expect(corner).toHaveLength(1);
    expect(corner[0]!.closed).toBe(false);
    expect(corner[0]!.points).toContainEqual([2, 2]);
  });

  // A pixel probe of the players' seat across the wall: the soft copy of the record (cleared west of
  // x = 8, as `edgeProfile`), and the wall target as texels `R` a cell (the stroke filled at texel
  // centres, then the wall blur's Gaussian, read through the linear sampler), put together as the
  // shader does: m = max(edgeShown, wallCut), cover = edgeCover(m, den).
  const FADE = 2;
  const ends = edgeRampEnds(FADE);
  const wallTexels = (R: number, lo = 8 - WALL.half, hi = 8 + WALL.half, inset = 0.5 / R): ((x: number) => number) => {
    const n = 16 * R;
    const raw = Array.from({ length: n }, (_, i) => {
      const c = (i + 0.5) / R;
      // Drawn half a texel in, as the compositor draws it, and filled where a texel's centre is inside.
      return c > lo + inset && c < hi - inset ? 1 : 0;
    });
    const sigma = WALL_BLUR_CELLS * BLUR_SIGMA_PER_STRENGTH * R;
    const rad = Math.ceil(4 * sigma) + 1;
    const k = Array.from({ length: 2 * rad + 1 }, (_, i) => Math.exp(-((i - rad) ** 2) / (2 * sigma * sigma)));
    const sum = k.reduce((p, q) => p + q, 0);
    const blurred = raw.map((_, i) => k.reduce((v, w, j) => v + w * (raw[Math.min(n - 1, Math.max(0, i + j - rad))] ?? 0), 0) / sum);
    return (x) => {
      const f = x * R - 0.5;
      const i = Math.floor(f);
      const t = f - i;
      const at = (j: number): number => blurred[Math.min(n - 1, Math.max(0, j))]!;
      return at(i) * (1 - t) + at(i + 1) * t;
    };
  };
  /** The players' cover today, with the record cleared west of `line`. */
  const before = (x: number, den: number, line = 8): number => edgeCover(edgeShown(edgeProfile(line - x, FADE), ends), den);
  const after = (wall: (x: number) => number, line = 8) => (x: number, den: number): number =>
    edgeCover(Math.max(edgeShown(edgeProfile(line - x, FADE), ends), wallCut(wall(x))), den);

  it.each([12, 24])('reads the wall clear to a ramp from its outer edge, and the cell beyond it as before, at %i texels a cell', (R) => {
    const probe = after(wallTexels(R));
    const outer = 8 + WALL.half;
    for (const den of [0, 0.25, 0.5, 0.75, 1]) {
      // Today the wall's outer half is under the cloud: more than half cover at its outer edge.
      expect(before(outer - 0.01, den)).toBeGreaterThan(0.5);
      // Clear from about a ramp and a texel in to the wall's line…
      for (let x = 8; x <= outer - 1.25 * WALL_RAMP_CELLS - 1 / R; x += 0.01) expect(probe(x, den)).toBeLessThan(0.05);
      // …and on and past its outer edge, the cell beyond included, exactly what it was.
      for (let x = outer; x <= 9.5; x += 0.01) expect(probe(x, den)).toBeCloseTo(before(x, den), 9);
    }
    // The ramp is a gradient, not a step: monotone, most of it spent over the ramp's width, and
    // no rise in it over 0.005 of a cell more than 0.12 (a straight ramp over 0.1 rises 0.04).
    let prev = probe(outer - 2 * WALL_RAMP_CELLS, 0.5);
    for (let x = outer - 2 * WALL_RAMP_CELLS; x <= outer + 0.05; x += 0.005) {
      const v = probe(x, 0.5);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(v - prev).toBeLessThan(0.12);
      prev = v;
    }
    expect(probe(outer - WALL_RAMP_CELLS / 2, 0.5)).toBeGreaterThan(0.05);
    expect(probe(outer - WALL_RAMP_CELLS / 2, 0.5)).toBeLessThan(before(outer, 0.5) - 0.05);
  });

  // A prop that blocks light and sight: a ring inset a fifth of a cell in the two cells (10, 2)
  // and (11, 2), which sight never clears, reached from those cells and the ring round them.
  const PROP_RING: [number, number][] = [
    [10.2, 2.2],
    [11.8, 2.2],
    [11.8, 2.8],
    [10.2, 2.8],
  ];
  const reach: [number, number][] = [];
  for (let col = 9; col <= 12; col++) for (let row = 1; row <= 3; row++) reach.push([col, row]);
  const PROP: WallBand = { points: PROP_RING, closed: true, half: 0, filled: true, reach };

  it('draws a shape half a texel in from every edge, whichever way it is wound', () => {
    for (const ring of [PROP_RING, [...PROP_RING].reverse()]) {
      const inset = insetRing(ring, 0.05);
      const xs = inset.map((p) => p[0]);
      const ys = inset.map((p) => p[1]);
      expect(Math.min(...xs)).toBeCloseTo(10.25, 9);
      expect(Math.max(...xs)).toBeCloseTo(11.75, 9);
      expect(Math.min(...ys)).toBeCloseTo(2.25, 9);
      expect(Math.max(...ys)).toBeCloseTo(2.75, 9);
    }
  });

  it('cuts a discovered blocking prop’s whole shape, filled, and nothing of one not yet discovered', () => {
    // A cleared cell beside the prop, not touching its ring: it is in the prop's reach.
    const beside = setCells(regionOf(FRAME)!, [[9, 2]]);
    const plan = tierPlan({ frame: FRAME, cleared: beside, walls: [PROP] });
    expect(linesOn(plan, 'wall')).toEqual([{ kind: 'lines', target: 'wall', lines: [PROP], blurCells: WALL_BLUR_CELLS, color: MASK_LIVE, blend: 'normal' }]);
    expect(opsOn(plan, 'scrim').at(-1)).toEqual({ kind: 'lines', target: 'scrim', lines: [PROP], blurCells: 0, color: MASK_LIVE, blend: 'erase' });
    // Two cells off: not discovered, nothing cut.
    const far = setCells(regionOf(FRAME)!, [[7, 2]]);
    expect(linesOn(tierPlan({ frame: FRAME, cleared: far, walls: [PROP] }), 'wall')).toEqual([]);
    expect(linesOn(tierPlan({ frame: FRAME, cleared: far, walls: [PROP] }), 'scrim')).toEqual([]);
  });

  // A pixel probe along y = 2.5 across the prop: the record cleared west of x = 10, the prop's
  // shape filled from x = 10.2 to 11.8 on the wall target.
  it.each([6, 12, 24])('reads a discovered prop clear through its middle, and the cells beyond its edge as before, at %i texels a cell', (R) => {
    const [lo, hi] = [10.2, 11.8];
    const probe = after(wallTexels(R, lo, hi), 10);
    for (const den of [0, 0.25, 0.5, 0.75, 1]) {
      // Today its middle is under the whole cloud: a cell and more into the fog.
      expect(before(11, den, 10)).toBe(1);
      for (let x = lo + 1.25 * WALL_RAMP_CELLS + 1 / R; x <= hi - 1.25 * WALL_RAMP_CELLS - 1 / R; x += 0.01) expect(probe(x, den)).toBeLessThan(0.05);
      // Off the shape on both sides, the cleared ground and the fogged cell beyond, as before.
      for (let x = 9; x <= lo; x += 0.01) expect(probe(x, den)).toBeCloseTo(before(x, den, 10), 9);
      for (let x = hi; x <= 13; x += 0.01) expect(probe(x, den)).toBeCloseTo(before(x, den, 10), 9);
    }
  });

  // The players' seat across the wall at x = 8 seen from the west, its east side shut: the strip
  // from a ramp back into the band (8.15) out to the cell's far edge (9), drawn to its edges, then
  // the same blur; m = max(min(edgeShown, 1 - shut), wallCut), as the shader takes them.
  it.each([6, 12, 24])('keeps the cloud whole behind a wall seen from outside, as a gradient, at %i texels a cell', (R) => {
    const wall = wallTexels(R);
    const shut = wallTexels(R, 8 + WALL.half - WALL_RAMP_CELLS, 9, 0);
    const probe = (x: number, den: number): number =>
      edgeCover(Math.max(Math.min(edgeShown(edgeProfile(8 - x, FADE), ends), 1 - wallCut(shut(x))), wallCut(wall(x))), den);
    // Today the floor just inside shows through the thinning cloud where it is thin…
    let thinnest = 1;
    for (const den of [0, 0.25, 0.5, 0.75, 1]) for (let x = 8 + WALL.half; x <= 8.6; x += 0.01) thinnest = Math.min(thinnest, before(x, den));
    expect(thinnest).toBeLessThan(0.9);
    for (const den of [0, 0.25, 0.5, 0.75, 1]) {
      // …and now the cloud is whole from just past the face through the cell behind it.
      for (let x = 8 + WALL.half + 0.05; x <= 9 - 1.25 * WALL_RAMP_CELLS; x += 0.01) expect(probe(x, den)).toBeGreaterThan(0.99);
      // The wall stays clear to about a ramp and a texel in from its faces, as before.
      for (let x = 8 - WALL.half + 1.25 * WALL_RAMP_CELLS + 1 / R; x <= 8 + WALL.half - 1.25 * WALL_RAMP_CELLS - 1 / R; x += 0.01) {
        expect(probe(x, den)).toBeLessThan(0.05);
      }
      // The seen side, west of the wall, is what it was.
      for (let x = 6; x <= 8 - WALL.half; x += 0.01) expect(probe(x, den)).toBeCloseTo(after(wall)(x, den), 9);
    }
    // No step anywhere across it: every 0.005 of a cell rises less than 0.12.
    let prev = probe(7, 0.5);
    for (let x = 7; x <= 10; x += 0.005) {
      const v = probe(x, 0.5);
      expect(Math.abs(v - prev)).toBeLessThan(0.12);
      prev = v;
    }
  });
});

// ── Part 1: rock found from further off, and the sides of walls no one has seen into ─────
describe('rock reach and shut sides (Part 1)', () => {
  const ys = (band: WallBand): number[] => band.points.map((p) => p[1]);
  /** Cleared cells (7, 2) and (7, 3): their squares end at x = 8. */
  const west = setCells(regionOf(FRAME)!, [
    [7, 2],
    [7, 3],
  ]);

  it('finds a rock stretch 0.7 of a cell from the nearest cleared square, and only the stretches that near', () => {
    expect(ROCK_FIND).toBe(0.5);
    const line: [number, number][] = [
      [8.7, 0],
      [8.7, 8],
    ];
    const rock: WallBand = { points: line, closed: false, half: 0.25, rock: true };
    const [found, ...rest] = discoveredWalls([rock], west);
    expect(rest).toEqual([]);
    // Touched from y = 1.5 to 4.5, within 0.75 of the two squares, and no further along.
    expect(found).toMatchObject({ closed: false, half: 0.25, rock: true });
    expect(ys(found!)[0]).toBe(1.5);
    expect(ys(found!).at(-1)).toBe(4.5);
    // A built wall as far off is not touched at all.
    expect(discoveredWalls([{ points: line, closed: false, half: 0.25 }], west)).toEqual([]);
  });

  /** A wall down x = 8, cleared cells west of it: the east side, inside, no one has seen into. */
  const WALL: WallBand = {
    points: [
      [8, 0],
      [8, 8],
    ],
    closed: false,
    half: 0.25,
  };
  const runsOf = (walls: readonly WallBand[], cleared: RegionMask, far = 1): ShutRun[] => shutRuns(discoveredWalls(walls, cleared), cleared, far);
  /** Whether a point lies in one of a run's quads, between its face and far lines. */
  const inTriangle = (p: readonly [number, number], t: readonly (readonly [number, number])[]): boolean => {
    const s = (k: number): number => {
      const [a, b] = [t[k]!, t[(k + 1) % 3]!];
      return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    };
    const [s0, s1, s2] = [s(0), s(1), s(2)];
    return (s0 >= -1e-12 && s1 >= -1e-12 && s2 >= -1e-12) || (s0 <= 1e-12 && s1 <= 1e-12 && s2 <= 1e-12);
  };
  const covering = (runs: readonly ShutRun[], p: readonly [number, number]): number => {
    let best = 0;
    for (const r of runs) {
      const n = r.face.length;
      for (let i = 0; i < (r.closed ? n : n - 1); i++) {
        const j = (i + 1) % n;
        if (inTriangle(p, [r.face[i]!, r.face[j]!, r.far[j]!]) || inTriangle(p, [r.face[i]!, r.far[j]!, r.far[i]!])) best = Math.max(best, (r.weight[i]! + r.weight[j]!) / 2);
      }
    }
    return best;
  };

  it('covers a shut run with one band, from a ramp back into the wall out to the far depth, fading out past the end of the found wall', () => {
    const east = runsOf([WALL], west).filter((r) => r.face.every((p) => p[0] > 8));
    expect(east).toHaveLength(1);
    const [run] = east;
    expect(run!.closed).toBe(false);
    for (const p of run!.face) expect(p[0]).toBeCloseTo(8 + 0.25 - WALL_RAMP_CELLS, 9);
    for (const p of run!.far) expect(p[0]).toBeCloseTo(9, 9);
    // Whole along the found stretch, y = 1.5 to 4.5; fading out over SHUT_FADE_CELLS past it,
    // where the found line ends.
    expect(covering(east, [8.6, 1.6])).toBe(1);
    expect(covering(east, [8.6, 4.4])).toBe(1);
    expect(covering(east, [8.6, 1.5 - SHUT_FADE_CELLS / 2])).toBeCloseTo(0.5, 1);
    expect(covering(east, [8.6, 4.5 + SHUT_FADE_CELLS + 0.05])).toBe(0);
    const ys = run!.face.map((p) => p[1]);
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThan(ys[i - 1]!);
    const w = run!.weight;
    // Laid in fine pieces through the fade (the texel model below checks the blur leaves no tread).
    for (let i = 1; i < w.length; i++) expect(Math.abs(w[i]! - w[i - 1]!)).toBeLessThan(0.04);
  });

  it('leaves no pocket inside a curved band', () => {
    // A ring of rock round (12, 4), radius 2.5, seen from all round outside it: its inside is shut.
    const ring: WallBand = {
      points: Array.from({ length: 40 }, (_, k): [number, number] => [12 + 2.5 * Math.cos((2 * Math.PI * k) / 40), 4 + 2.5 * Math.sin((2 * Math.PI * k) / 40)]),
      closed: true,
      half: 0.25,
      rock: true,
    };
    const around: [number, number][] = [];
    for (let c = 6; c < 18; c++) for (let r = 0; r < 8; r++) if (Math.hypot(c + 0.5 - 12, r + 0.5 - 4) > 3.1) around.push([c, r]);
    const cleared = setCells(regionOf(FRAME)!, around);
    const runs = runsOf([ring], cleared);
    const inner = runs.filter((r) => r.face.every((p) => Math.hypot(p[0] - 12, p[1] - 4) < 2.5));
    expect(inner).toHaveLength(1);
    expect(inner[0]!.closed).toBe(true);
    for (let k = 0; k < 720; k++) {
      const a = (2 * Math.PI * k) / 720;
      for (const r of [2.2, 2.0, 1.8, 1.6]) expect(covering(inner, [12 + r * Math.cos(a), 4 + r * Math.sin(a)])).toBe(1);
    }
  });

  it('fades inside the run where it meets a side someone has seen, never over the seen ground', () => {
    // The east side seen at rows 3 and 4: the runs either side end there, fading inside themselves.
    const seen = setCells(regionOf(FRAME)!, [
      [7, 1],
      [7, 2],
      [7, 3],
      [7, 4],
      [7, 5],
      [8, 3],
      [8, 4],
    ]);
    const east = runsOf([WALL], seen).filter((r) => r.face.every((p) => p[0] > 8));
    expect(east).toHaveLength(2);
    for (let y = 3.01; y <= 4.99; y += 0.02) expect(covering(east, [8.6, y])).toBe(0);
    expect(covering(east, [8.6, 2.9])).toBeGreaterThan(0);
    expect(covering(east, [8.6, 2.9])).toBeLessThan(0.2);
  });

  it('takes the seen ground back out, all but the squares the wall passes through or comes within half of', () => {
    // A wall through the middle of cell 8 at x = 8.4: cell 8 straddles it; cell 10 was seen deeper in.
    const wall: WallBand = {
      points: [
        [8.4, 0],
        [8.4, 8],
      ],
      closed: false,
      half: 0.25,
    };
    const cleared = setCells(regionOf(FRAME)!, [
      [8, 2],
      [10, 2],
      [7, 6],
    ]);
    const back = takenBack(discoveredWalls([wall], cleared), cleared)!;
    const texel = (c: number, r: number): number => back.data[(r * back.cols + c) * 4 + 3]!;
    expect(texel(8, 2)).toBe(0);
    expect(texel(10, 2)).toBe(255);
    // Cell 7 at row 6 ends at x = 8, 0.4 off the line: more than the half, so it is taken back.
    expect(texel(7, 6)).toBe(255);
    // The plan takes it back softly, through the cells' linear upscale, after the cover is drawn.
    const plan = tierPlan({ frame: FRAME, cleared, band: 0.95, walls: [wall] });
    const shut = opsOn(plan, 'shut');
    expect(shut.map((o) => o.kind)).toEqual(['ribbons', 'cells']);
    expect(shut[1]).toMatchObject({ kind: 'cells', cells: back, blurCells: 0, blend: 'erase' });
  });

  it('shuts nothing behind a filled prop shape', () => {
    const prop: WallBand = {
      points: [
        [10.2, 2.2],
        [11.8, 2.2],
        [11.8, 2.8],
        [10.2, 2.8],
      ],
      closed: true,
      half: 0,
      filled: true,
      reach: [[9, 2]],
    };
    const cleared = setCells(regionOf(FRAME)!, [[9, 2]]);
    expect(discoveredWalls([prop], cleared)).toHaveLength(1);
    expect(runsOf([prop], cleared)).toEqual([]);
  });

  it('draws the shut runs blurred on their own target, and closes the scrim over the same runs before the walls are cut out of it', () => {
    const plan = tierPlan({ frame: FRAME, cleared: west, band: 0.95, walls: [WALL] });
    const shut = opsOn(plan, 'shut');
    const runs = runsOf([WALL], west);
    expect(shut[0]).toEqual({ kind: 'ribbons', target: 'shut', ribbons: runs, blurCells: WALL_BLUR_CELLS, color: MASK_LIVE, blend: 'normal', floor: 0.5 });
    const back = takenBack(discoveredWalls([WALL], west), west);
    const scrim = opsOn(plan, 'scrim');
    const close = scrim.findIndex((o) => o.kind === 'ribbons');
    expect(scrim[close]).toEqual({ kind: 'ribbons', target: 'scrim', ribbons: runs, blurCells: 0, color: 0x000000, blend: 'normal', floor: 0 });
    expect(scrim.slice(close + 1)).toEqual([
      ...(back ? [{ kind: 'cells', target: 'scrim', cells: back, blurCells: 0, color: MASK_LIVE, blend: 'erase' }] : []),
      expect.objectContaining({ kind: 'lines', blend: 'erase' }),
    ]);
  });

  it('shuts the side behind a shut door, and cuts nothing for it', () => {
    const door: WallBand = {
      points: [
        [8, 2],
        [8, 3],
      ],
      closed: false,
      half: 0.25,
      doorway: true,
    };
    const plan = tierPlan({ frame: FRAME, cleared: west, band: 0.95, walls: [door] });
    expect(opsOn(plan, 'wall')).toEqual([]);
    expect(opsOn(plan, 'shut')[0]).toMatchObject({ kind: 'ribbons' });
  });

  // A texel model of the shut target and the shader's read of it: the runs' quads filled at texel
  // centres, `R` texels a cell (as opaque as the plan draws them, from the floor at weight 0), a
  // Gaussian of the wall blur, read through the linear sampler, then the cut.
  const shutModel = (runs: readonly ShutRun[], R: number, box: { minX: number; minY: number; maxX: number; maxY: number }): ((x: number, y: number) => number) => {
    const [W, H] = [(box.maxX - box.minX) * R, (box.maxY - box.minY) * R];
    const a = new Float64Array(W * H);
    for (const r of runs) {
      const n = r.face.length;
      for (let i = 0; i < (r.closed ? n : n - 1); i++) {
        const j = (i + 1) % n;
        const alpha = 0.5 + 0.5 * ((r.weight[i]! + r.weight[j]!) / 2);
        for (const t of [
          [r.face[i]!, r.face[j]!, r.far[j]!],
          [r.face[i]!, r.far[j]!, r.far[i]!],
        ]) {
          const xs = t.map((p) => p[0]);
          const ys = t.map((p) => p[1]);
          for (let py = Math.max(0, Math.floor((Math.min(...ys) - box.minY) * R)); py < Math.min(H, Math.ceil((Math.max(...ys) - box.minY) * R)); py++)
            for (let px = Math.max(0, Math.floor((Math.min(...xs) - box.minX) * R)); px < Math.min(W, Math.ceil((Math.max(...xs) - box.minX) * R)); px++) {
              // Nudged off the texel centre, so an edge two triangles share is filled once, as the GPU's fill rule has it.
              const p: [number, number] = [box.minX + (px + 0.5) / R + 1.3e-7, box.minY + (py + 0.5) / R + 0.7e-7];
              if (inTriangle(p, t)) a[py * W + px] = a[py * W + px]! + alpha * (1 - a[py * W + px]!);
            }
        }
      }
    }
    const sigma = WALL_BLUR_CELLS * BLUR_SIGMA_PER_STRENGTH * R;
    const rad = Math.ceil(4 * sigma) + 1;
    const k = Array.from({ length: 2 * rad + 1 }, (_, i) => Math.exp(-((i - rad) ** 2) / (2 * sigma * sigma)));
    const sum = k.reduce((p, q) => p + q, 0);
    const at = (src: Float64Array, x: number, y: number): number => src[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))]!;
    const pass = (src: Float64Array, dx: number, dy: number): Float64Array => {
      const out = new Float64Array(W * H);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          let v = 0;
          for (let i = -rad; i <= rad; i++) v += k[i + rad]! * at(src, x + i * dx, y + i * dy);
          out[y * W + x] = v / sum;
        }
      return out;
    };
    const blurred = pass(pass(a, 1, 0), 0, 1);
    return (x, y) => {
      const [fx, fy] = [(x - box.minX) * R - 0.5, (y - box.minY) * R - 0.5];
      const [i, j] = [Math.floor(fx), Math.floor(fy)];
      const [tx, ty] = [fx - i, fy - j];
      return wallCut((at(blurred, i, j) * (1 - tx) + at(blurred, i + 1, j) * tx) * (1 - ty) + (at(blurred, i, j + 1) * (1 - tx) + at(blurred, i + 1, j + 1) * tx) * ty);
    };
  };
  /** The biggest change between neighbouring points 0.005 of a cell apart along a path. */
  const biggestStep = (f: (x: number, y: number) => number, from: readonly [number, number], to: readonly [number, number]): number => {
    const n = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.005);
    let [prev, worst] = [f(from[0], from[1]), 0];
    for (let i = 1; i <= n; i++) {
      const v = f(from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n);
      worst = Math.max(worst, Math.abs(v - prev));
      prev = v;
    }
    return worst;
  };

  it.each([6, 12, 24])('fades a run out along the wall, round a curve and across a slanted piece without a step, at %i texels a cell', (R) => {
    // Along the wall through the run's end: whole along it, out to nothing past its fade.
    const straight = shutModel(runsOf([WALL], west), R, { minX: 6, minY: -3, maxX: 11, maxY: 8 });
    expect(straight(8.6, 3)).toBeGreaterThan(0.99);
    expect(straight(8.6, 4.5 + SHUT_FADE_CELLS + 0.2)).toBe(0);
    expect(biggestStep(straight, [8.6, 3], [8.6, 7.5])).toBeLessThan(0.02);
    // The fade spends at least the edge feather's width between 95 % and 5 %.
    let [hi, lo] = [NaN, NaN];
    for (let y = 4.5; y <= 7.5; y += 0.005) {
      const v = straight(8.6, y);
      if (Number.isNaN(hi) && v < 0.95) hi = y;
      if (Number.isNaN(lo) && v < 0.05) lo = y;
    }
    expect(lo - hi).toBeGreaterThanOrEqual(EDGE_FEATHER_CELLS);
    // Round the inside of a curved band: whole all the way, no step.
    const ring: WallBand = {
      points: Array.from({ length: 40 }, (_, k): [number, number] => [12 + 2.5 * Math.cos((2 * Math.PI * k) / 40), 4 + 2.5 * Math.sin((2 * Math.PI * k) / 40)]),
      closed: true,
      half: 0.25,
      rock: true,
    };
    const around: [number, number][] = [];
    for (let c = 6; c < 18; c++) for (let r = 0; r < 8; r++) if (Math.hypot(c + 0.5 - 12, r + 0.5 - 4) > 3.1) around.push([c, r]);
    const curved = shutModel(runsOf([ring], setCells(regionOf(FRAME)!, around)), R, { minX: 8, minY: 0, maxX: 16, maxY: 8 });
    let worst = 0;
    let [prev, least] = [curved(14, 4), 1];
    for (let k = 1; k <= 1440; k++) {
      const a = (2 * Math.PI * k) / 1440;
      const v = curved(12 + 2 * Math.cos(a), 4 + 2 * Math.sin(a));
      worst = Math.max(worst, Math.abs(v - prev));
      least = Math.min(least, v);
      prev = v;
    }
    expect(least).toBeGreaterThan(0.99);
    expect(worst).toBeLessThan(0.02);
    // Across a slanted piece, from its face out past its far edge: a gradient both sides.
    const slant: WallBand = {
      points: [
        [6, 1],
        [14, 6],
      ],
      closed: false,
      half: 0.25,
    };
    const below: [number, number][] = [];
    for (let c = 4; c < 16; c++) for (let r = 0; r < 8; r++) if ((r + 0.5 - 1) * 8 - (c + 0.5 - 6) * 5 < -2) below.push([c, r]);
    const slanted = shutModel(runsOf([slant], setCells(regionOf(FRAME)!, below)), R, { minX: 4, minY: -1, maxX: 16, maxY: 9 });
    const [nx, ny] = [-5 / Math.hypot(8, 5), 8 / Math.hypot(8, 5)];
    expect(biggestStep(slanted, [10 + nx * 0.1, 3.5 + ny * 0.1], [10 + nx * 1.4, 3.5 + ny * 1.4])).toBeLessThan(0.12);
  });
});
