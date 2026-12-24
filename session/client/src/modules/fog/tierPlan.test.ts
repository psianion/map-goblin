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
  GLOW_FRAME_CELLS,
  MASK_LIVE,
  OWN_CLEAR_FEATHER,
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
  glowWeight,
  insetRing,
  onMapSample,
  ownClearAt,
  ownClearing,
  ownDisc,
  tierPlan,
  wallCut,
  wallCutBack,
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

/** Every cell of columns `c0`–`c1` and rows `r0`–`r1`. */
const block = (c0: number, c1: number, r0: number, r1: number): [number, number][] => {
  const cells: [number, number][] = [];
  for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) cells.push([c, r]);
  return cells;
};

/** Whether a point lies in one of some rectangles along the grid. */
const inRects = (polys: readonly Polygon[], x: number, y: number): boolean =>
  polys.some((p) => {
    const [xs, ys] = [p.map((q) => q[0]), p.map((q) => q[1])];
    return x > Math.min(...xs) && x < Math.max(...xs) && y > Math.min(...ys) && y < Math.max(...ys);
  });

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
  // then a separable Gaussian of the soft copy's σ. `painted`: rectangles filled white over the
  // cells before the blur, where a texel's centre is inside one.
  const N = 16;
  const R = 6;
  const W = N * R;
  const softOf = (cell: (i: number, j: number) => number, fade: number, painted: readonly Polygon[] = []): ((x: number, y: number) => number) => {
    const tent = (x: number, y: number): number => {
      const [fx, fy] = [x - 0.5, y - 0.5];
      const [i, j] = [Math.floor(fx), Math.floor(fy)];
      const [tx, ty] = [fx - i, fy - j];
      return (cell(i, j) * (1 - tx) + cell(i + 1, j) * tx) * (1 - ty) + (cell(i, j + 1) * (1 - tx) + cell(i + 1, j + 1) * tx) * ty;
    };
    const at = (a: Float64Array, x: number, y: number): number => a[Math.min(W - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))];
    const c = new Float64Array(W * W);
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) c[y * W + x] = inRects(painted, (x + 0.5) / R, (y + 0.5) / R) ? 1 : tent((x + 0.5) / R, (y + 0.5) / R);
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

  it('leaves no more cloud inside a wall on a half-square line than inside one on a whole line, and none across the join', () => {
    // Clear from column 2 east, a wall down x = 1.5 or x = 2 with it.
    const cleared = setCells(regionOf({ minX: 0, minY: 0, maxX: N, maxY: N })!, block(2, N - 1, 0, N - 1));
    const coverWith = (x: number): ((d: number, y: number) => number) => {
      const wall: WallBand = { points: [[x, 0], [x, N]], closed: false, half: 0.25 };
      const cut = opsOn(tierPlan({ frame: { minX: 0, minY: 0, maxX: N, maxY: N }, cleared, walls: [wall] }), 'mask').flatMap((o) => (o.kind === 'polys' ? o.polys : []));
      const soft = softOf((i) => (i >= 2 ? 1 : 0), 2, cut);
      return (d, y) => edgeCover(edgeShown(soft(x + d, y), edgeRampEnds(2)), 0.5);
    };
    const [half, whole] = [coverWith(1.5), coverWith(2)];
    for (const y of [6.5, 7, 7.25, 8]) {
      let prev = 1;
      for (let d = 0.25; d <= 2; d += 0.05) {
        expect(half(d, y)).toBeLessThanOrEqual(whole(d, y) + 1e-9);
        // …and it only falls going in: no dip where the opened part meets the cleared squares.
        expect(half(d, y)).toBeLessThanOrEqual(prev + 1e-9);
        prev = half(d, y);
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

  it('warms no cloud on or past the line the party has cleared to, whole over clear ground, and round its own token', () => {
    // `here` is `edgeShown`: 0.5 on the painted line, under it anywhere in the fog.
    for (const here of [0, 0.2, 0.5]) expect(glowWeight(here, 0, 12, 4, FRAME)).toBe(0);
    expect(glowWeight(0.75, 0, 12, 4, FRAME)).toBeCloseTo(0.5, 9);
    expect(glowWeight(1, 0, 12, 4, FRAME)).toBe(1);
    expect(glowWeight(0, 1, 12, 4, FRAME)).toBe(1);
    expect(glowWeight(1, 0, 12, 4, null)).toBe(1);
  });

  it('eases the glow out over the last half square inside the frame, as one straight ramp', () => {
    for (const [at, d] of [
      [(t: number) => glowWeight(1, 0, t, 4, FRAME), 'left'],
      [(t: number) => glowWeight(1, 0, FRAME.maxX - t, 4, FRAME), 'right'],
      [(t: number) => glowWeight(1, 0, 12, t, FRAME), 'top'],
      [(t: number) => glowWeight(1, 0, 12, FRAME.maxY - t, FRAME), 'bottom'],
    ] as const) {
      expect(at(0), d).toBe(0);
      expect(at(-0.5), d).toBe(0);
      for (let t = 0; t <= GLOW_FRAME_CELLS; t += 0.05) expect(at(t), d).toBeCloseTo(t / GLOW_FRAME_CELLS, 9);
      expect(at(GLOW_FRAME_CELLS + 0.01), d).toBe(1);
    }
    expect(GLOW_FRAME_CELLS).toBe(0.5);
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

  it('finds a kit’s rock from half a cell further than its half width, and a built wall not', () => {
    // A line 0.7 of a cell east of the cleared square, whose edge is at x = 7.
    const line: WallBand = { points: [[7.7, 2], [7.7, 3]], closed: false, half: 0.25 };
    const cleared = setCells(regionOf(FRAME)!, [[6, 2]]);
    expect(discoveredWalls([line], cleared)).toEqual([]);
    expect(discoveredWalls([{ ...line, rock: true }], cleared)).toEqual([{ ...line, rock: true }]);
    // Past its half width and that reach together, the rock is not found either.
    expect(discoveredWalls([{ ...line, rock: true, points: [[7.8, 2], [7.8, 3]] }], cleared)).toEqual([]);
  });

  // The live case: a building's outer wall on a floor from 1.5 to 16.5, drawn 0.8 wide. The wall's
  // line runs through cell centres, so the party inside clears columns 1 to 15 and never column 16.
  const BIG = { minX: 0, minY: 0, maxX: 18, maxY: 32 };
  const BUILDING: WallBand = {
    points: [
      [1.5, 1.5],
      [16.5, 1.5],
      [16.5, 30.5],
      [1.5, 30.5],
    ],
    closed: true,
    half: 0.4,
  };
  const clearedTo = (lastCol: number): RegionMask => {
    const cells: [number, number][] = [];
    for (let c = 1; c <= lastCol; c++) for (let r = 4; r <= 15; r++) cells.push([c, r]);
    return setCells(regionOf(BIG)!, cells);
  };
  const ysOn = (bands: WallBand[], x: number): number[] =>
    bands.flatMap((w) => w.points.filter((p) => p[0] === x).map((p) => p[1])).sort((p, q) => p - q);
  const steps = (from: number, to: number): number[] => Array.from({ length: (to - from) * 2 + 1 }, (_, i) => from + i / 2);

  it('finds a built wall through cell centres from the cleared cell half a cell straight across, on its right side as on its left', () => {
    const found = discoveredWalls([BUILDING], clearedTo(15));
    // The right side's line is half a cell past column 15's squares, which end at x = 16.
    expect(ysOn(found, 16.5)).toEqual(steps(4, 16));
    // The left side runs through column 1's squares, found as it always was.
    expect(ysOn(found, 1.5)).toEqual(steps(3.5, 16.5));
  });

  it('does not find a built wall from a cleared cell more than half a cell short of it', () => {
    expect(ysOn(discoveredWalls([BUILDING], clearedTo(14)), 16.5)).toEqual([]);
  });

  it('finds no more of a built wall on a cell boundary than its half width does', () => {
    // A cell's own reach along the line: a stretch half a cell past the square is not found.
    const line: WallBand = { points: [[0, 12], [18, 12]], closed: false, half: 0.25 };
    for (const cell of [[5, 11], [5, 12]] as [number, number][]) {
      const found = discoveredWalls([line], setCells(regionOf(BIG)!, [cell]));
      expect(found).toEqual([{ points: steps(4.5, 6.5).map((x): [number, number] => [x, 12]), closed: false, half: 0.25 }]);
    }
  });

  it('finds a wall standing behind a built wall no deeper than before', () => {
    // Meeting the building's right side from outside, at a right angle: no cleared square comes
    // within its half width, and the cells straight across it are column 16's, never cleared.
    const behind: WallBand = { points: [[16.5, 10], [18, 10]], closed: false, half: 0.4 };
    expect(discoveredWalls([behind], clearedTo(15))).toEqual([]);
    // Meeting a wall on a cell boundary from its far side: the stretch the cleared square touches, and no more.
    const beyond: WallBand = { points: [[8, 3], [12, 3]], closed: false, half: 0.25 };
    expect(discoveredWalls([WALL, beyond], west)[1]).toEqual({ points: [[8, 3], [8.5, 3]], closed: false, half: 0.25 });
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
  const wallTexels = (R: number, lo = 8 - WALL.half, hi = 8 + WALL.half): ((x: number) => number) => {
    const n = 16 * R;
    const raw = Array.from({ length: n }, (_, i) => {
      const c = (i + 0.5) / R;
      // Drawn half a texel in, as the compositor draws it, and filled where a texel's centre is inside.
      return c > lo + 0.5 / R && c < hi - 0.5 / R ? 1 : 0;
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
});

// ── The cloud cut back to a found wall that runs through uncleared squares ──
describe('the cut-back to a found wall', () => {
  const MAP = { minX: 0, minY: 0, maxX: 18, maxY: 12 };
  const line = (...points: [number, number][]): WallBand => ({ points, closed: false, half: 0.25 });
  const recordOf = (...cells: [number, number][][]): RegionMask => setCells(regionOf(MAP)!, cells.flat());
  const cutBack = (walls: WallBand[], cleared: RegionMask): Polygon[] => wallCutBack(discoveredWalls(walls, cleared), walls, cleared);
  /** Checks what opens in every uncleared square, at the middles of a lattice of sixteenths, against `open`. */
  const expectOpen = (walls: WallBand[], cleared: RegionMask, open: (x: number, y: number) => boolean): void => {
    const polys = cutBack(walls, cleared);
    const wrong: string[] = [];
    for (let y = 1 / 32; y < MAP.maxY; y += 1 / 16) {
      for (let x = 1 / 32; x < MAP.maxX; x += 1 / 16) {
        if (getCell(cleared, Math.floor(x), Math.floor(y))) continue;
        if (inRects(polys, x, y) !== open(x, y)) wrong.push(`${x},${y}`);
      }
    }
    expect(wrong).toEqual([]);
  };
  const nothing = (): boolean => false;

  it('reaches the wall’s centre line and no farther, joined to the middle of the cleared squares, on every side', () => {
    const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    // A floor may start on the half-square line, or a hair off it.
    for (const x of [1.5, 1.53]) expect(cutBack([line([x, 0], [x, 12])], recordOf(block(2, 8, 2, 9)))).toEqual([rect(x, 2, 2.5, 10)]);
    for (const x of [16.5, 16.47]) expect(cutBack([line([x, 0], [x, 12])], recordOf(block(9, 15, 2, 9)))).toEqual([rect(15.5, 2, x, 10)]);
    expect(cutBack([line([0, 1.5], [18, 1.5])], recordOf(block(3, 8, 2, 9)))).toEqual([rect(3, 1.5, 9, 2.5)]);
    expect(cutBack([line([0, 10.5], [18, 10.5])], recordOf(block(3, 8, 2, 9)))).toEqual([rect(3, 9.5, 9, 10.5)]);
  });

  it('draws a wall on a whole-square line as it always was: not one draw more', () => {
    const wall = line([2, 0], [2, 12]);
    const cleared = recordOf(block(2, 8, 2, 9));
    expect(cutBack([wall], cleared)).toEqual([]);
    const plan = tierPlan({ frame: MAP, cleared, band: 0.95, walls: [wall] });
    expect(plan.ops.map((o) => `${o.target} ${o.kind}`)).toEqual(['mask cells', 'edge sprite', 'wall lines', 'scrim rect', 'scrim polys', 'scrim lines']);
  });

  it('opens the whole square with both sides cleared, and nothing with neither', () => {
    const wall = line([4.5, 0], [4.5, 12]);
    expectOpen([wall], recordOf(block(1, 3, 0, 11), block(5, 8, 0, 11)), (x) => x > 4 && x < 5);
    expectOpen([wall], recordOf(block(1, 2, 0, 11), block(6, 8, 0, 11)), nothing);
  });

  it('opens a room’s inside corner to both walls', () => {
    const ring: WallBand = { points: [[1.5, 1.5], [9.5, 1.5], [9.5, 8.5], [1.5, 8.5]], closed: true, half: 0.4 };
    expectOpen([ring], recordOf(block(2, 8, 2, 7)), (x, y) => x > 1.5 && x < 9.5 && y > 1.5 && y < 8.5);
  });

  it('opens the corner a room wraps round on both its sides, and nothing past either wall', () => {
    // Solid south-east of (5.5, 5.5), its walls running east and south from there.
    const cleared = recordOf(block(1, 9, 1, 4), block(1, 4, 5, 9));
    expectOpen([line([12, 5.5], [5.5, 5.5], [5.5, 12])], cleared, (x, y) => (x > 5 && x < 5.5 && y > 5 && y < 10) || (y > 5 && y < 5.5 && x > 5 && x < 10));
  });

  it('opens nothing behind a second wall that stands between the square and the cleared one’s middle', () => {
    expectOpen([line([1.5, 0], [1.5, 12]), line([2.2, 0], [2.2, 12])], recordOf(block(2, 8, 2, 9)), nothing);
  });

  it('opens nothing on the far side of a wall that ends inside a square, nor past its end', () => {
    expectOpen([line([1.5, 0], [1.5, 5.5])], recordOf(block(2, 8, 2, 9)), (x, y) => x > 1.5 && x < 2 && y > 2 && y < 5.5);
  });

  it('opens the square a wall ends in all round where the room goes round it', () => {
    // A wall reaching into a room from the north, its end at the middle of (5, 5).
    const cleared = recordOf(block(1, 4, 1, 9), block(6, 9, 1, 9), block(5, 5, 6, 9));
    expectOpen([line([5.5, 0], [5.5, 5.5])], cleared, (x, y) => x > 5 && x < 6 && y > 1 && y < 6);
  });

  it('opens nothing along a wall past the last cleared square, on either side of it', () => {
    // The wall's own column cleared as far as row 6: rows 7 on are ground nobody has seen.
    expectOpen([line([1.5, 0], [1.5, 12])], recordOf(block(1, 8, 2, 6)), nothing);
    // …nor along a wall whose squares are opened from the side.
    expectOpen([{ ...line([0, 1.5], [18, 1.5]), half: 0.5 }], recordOf(block(3, 8, 2, 9)), (x, y) => x > 3 && x < 9 && y > 1.5 && y < 2);
  });

  it('opens nothing of the room behind where two walls meet in a T', () => {
    // The room east of x = 1.5 is seen, column 1 with it; y = 7.5 runs on into the room west.
    const walls = [line([1.5, 0], [1.5, 12]), line([0, 7.5], [18, 7.5])];
    expectOpen(walls, recordOf(block(1, 8, 2, 6)), (x, y) => x > 1.5 && x < 9 && y > 7 && y < 7.5);
  });

  it('joins every cleared square an opened part reaches, to its middle', () => {
    // Column 1 cleared in rows 2 to 4 and not below: the opened part meets (1, 4) along y = 5.
    const polys = cutBack([line([1.5, 0], [1.5, 12])], recordOf(block(2, 8, 2, 9), block(1, 1, 2, 4)));
    for (const [x, y] of [[1.55, 4.55], [1.95, 4.95], [1.55, 5.05], [2.45, 5.05], [2.45, 9.95]] as const) expect(inRects(polys, x, y)).toBe(true);
    for (const [x, y] of [[1.45, 4.95], [1.45, 5.05], [1.55, 4.45]] as const) expect(inRects(polys, x, y)).toBe(false);
  });

  it('opens to a kit’s rock as to a built wall, and never past a slanting one', () => {
    const cleared = recordOf(block(2, 8, 2, 9));
    expectOpen([{ ...line([1.5, 0], [1.5, 12]), rock: true }], cleared, (x, y) => x > 1.5 && x < 2 && y > 2 && y < 10);
    const polys = cutBack([{ ...line([1.9, 0], [1.1, 12]), rock: true }], cleared);
    const lineAt = (y: number): number => 1.9 - (0.8 * y) / 12;
    for (const p of polys) for (const [x, y] of p) expect(x).toBeGreaterThanOrEqual(lineAt(y) - 1e-9);
    // …short of its line by no more than it slants over one walk's width.
    for (let y = 2.03; y < 10; y += 0.05) expect(inRects(polys, lineAt(y) + 0.01, y)).toBe(true);
  });

  it('opens nothing for a blocking prop, and nothing past one standing before a wall', () => {
    const prop = (x0: number, x1: number): WallBand => ({
      points: [[x0, 4], [x1, 4], [x1, 5], [x0, 5]],
      closed: true,
      half: 0,
      filled: true,
      reach: block(1, 3, 3, 5),
    });
    const cleared = recordOf(block(2, 8, 2, 9));
    expectOpen([prop(1.2, 1.8)], cleared, nothing);
    expectOpen([prop(1.625, 1.75), line([1.5, 0], [1.5, 12])], cleared, (x, y) => x > (y > 4 && y < 5 ? 1.75 : 1.5) && x < 2 && y > 2 && y < 10);
  });

  it('is painted into the mask before the token, erased from the scrim grown by the band, and leaves the record alone', () => {
    const wall = line([1.5, 0], [1.5, 12]);
    const cleared = recordOf(block(2, 8, 2, 9));
    const given = structuredClone(cleared);
    const token: Polygon = [
      [4, 4],
      [5, 4],
      [5, 5],
      [4, 5],
    ];
    const plan = tierPlan({ frame: MAP, cleared, own: [token], band: 0.95, walls: [wall] });
    const polys = cutBack([wall], cleared);
    expect(polys).toHaveLength(1);
    expect(opsOn(plan, 'mask').slice(1)).toEqual([
      { kind: 'polys', target: 'mask', polys, grow: 0, color: MASK_LIVE, blend: 'normal' },
      { kind: 'polys', target: 'mask', polys: [token], grow: 0, color: MASK_LIVE, blend: 'normal' },
    ]);
    expect(opsOn(plan, 'scrim')[2]).toEqual({ kind: 'polys', target: 'scrim', polys, grow: 0.95, color: MASK_LIVE, blend: 'erase' });
    expect(cleared).toEqual(given);
    expect(plan.cells).toBe(7 * 8);
  });

  it('finds a built wall’s inside corner between two found stretches, and a kit’s rock not', () => {
    // On half-square lines the last half square each side of the corner touches no cleared square.
    const corner: WallBand = { points: [[1, 8.5], [9.5, 8.5], [9.5, 1]], closed: false, half: 0.4 };
    const cleared = recordOf(block(2, 8, 2, 7));
    const found = discoveredWalls([corner], cleared);
    expect(found).toHaveLength(1);
    expect(found[0]!.points).toContainEqual([9.5, 8.5]);
    // One side of the corner unseen: the corner is not found.
    expect(discoveredWalls([corner], recordOf(block(2, 7, 2, 7))).flatMap((w) => w.points)).not.toContainEqual([9.5, 8.5]);
    // Rock is found by its own, longer reach alone.
    const rock = discoveredWalls([{ ...corner, points: [[1, 8.85], [9.85, 8.85], [9.85, 1]], rock: true }], cleared);
    expect(rock).toHaveLength(2);
    expect(rock.flatMap((w) => w.points)).not.toContainEqual([9.85, 8.85]);
  });

  describe('kept while the walls and the record are the same', () => {
    const wall = line([1.5, 0], [1.5, 12]);
    const cells = block(2, 8, 2, 9);
    /** The two results the wall work gives, as a plan draws them. */
    const workOf = (plan: DrawPlan): { found: unknown; back: unknown } => ({
      found: opsOn(plan, 'wall').find((o) => o.kind === 'lines' && o.lines),
      back: opsOn(plan, 'mask').find((o) => o.kind === 'polys'),
    });
    const arraysOf = (plan: DrawPlan): unknown[] => {
      const { found, back } = workOf(plan) as { found: Extract<DrawOp, { kind: 'lines' }>; back: Extract<DrawOp, { kind: 'polys' }> };
      return [found.lines, back.polys];
    };

    it('gives the same found walls and rectangles back for the same walls and an equal record, and draws the same', () => {
      const walls = [wall];
      const first = tierPlan({ frame: MAP, cleared: recordOf(cells), band: 0.95, walls });
      // The record is rebuilt on every pass over the scene: equal, never the same object.
      const again = tierPlan({ frame: MAP, cleared: recordOf(cells), band: 0.95, walls });
      const [a, b] = [arraysOf(first), arraysOf(again)];
      expect(b[0]).toBe(a[0]);
      expect(b[1]).toBe(a[1]);
      expect(again).toEqual(first);
    });

    it('keeps them through the seat’s own token and the band changing, and draws the new ones', () => {
      const walls = [wall];
      const token = (x: number): Polygon => [[x, 4], [x + 1, 4], [x + 1, 5], [x, 5]];
      const cleared = recordOf(cells);
      const first = tierPlan({ frame: MAP, cleared, own: [token(4)], band: 0.95, walls });
      const moved = tierPlan({ frame: MAP, cleared, own: [token(5)], band: 0.5, walls });
      expect(arraysOf(moved)[0]).toBe(arraysOf(first)[0]);
      expect(arraysOf(moved)[1]).toBe(arraysOf(first)[1]);
      expect(opsOn(moved, 'mask').at(-1)).toMatchObject({ polys: [token(5)] });
      expect(opsOn(moved, 'scrim')[2]).toMatchObject({ polys: arraysOf(first)[1], grow: 0.5 });
    });

    it('works them out afresh for one cell more, other walls or another grid, as if nothing was kept', () => {
      const walls = [wall];
      const plan = (w: WallBand[], cleared: RegionMask): DrawPlan => tierPlan({ frame: MAP, cleared, walls: w });
      // An array never handed over before has nothing kept for it.
      const fresh = (w: WallBand[], cleared: RegionMask): DrawPlan => plan([...w], cleared);
      const shifted = (by: number): RegionMask => ({ ...recordOf(cells), minX: by });
      const other = [line([1.75, 0], [1.75, 12])];
      for (const [w, cleared] of [
        [walls, recordOf(cells, [[2, 10]])],
        [walls, recordOf(cells)],
        [other, recordOf(cells)],
        [walls, shifted(-1)],
        [walls, shifted(0)],
        [walls, { ...recordOf(cells), cols: MAP.maxY, rows: MAP.maxX }],
      ] as [WallBand[], RegionMask][]) {
        const before = plan(walls, recordOf(cells));
        const got = plan(w, cleared);
        expect(got).toEqual(fresh(w, cleared));
        if (w !== walls || cleared.minX !== 0 || cleared.cols !== 18) expect(got).not.toEqual(before);
      }
      const more = arraysOf(plan(walls, recordOf(cells, [[2, 10]])))[1] as Polygon[];
      expect(inRects(more, 1.75, 10.5)).toBe(true);
      expect(inRects(arraysOf(plan(walls, recordOf(cells)))[1] as Polygon[], 1.75, 10.5)).toBe(false);
    });
  });
});
