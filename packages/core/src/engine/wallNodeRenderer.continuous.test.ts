// Continuous, coloured wall sets as drawn: art that carries its own colour is not
// tinted, and walls that meet get a joint piece laid over both.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('pixi.js', () => {
  class MockContainer {
    label = '';
    destroyed = false;
    alpha = 1;
    visible = true;
    children: MockContainer[] = [];
    addChild(...cs: MockContainer[]): MockContainer {
      this.children.push(...cs);
      return cs[0];
    }
    addChildAt(c: MockContainer, i: number): MockContainer {
      this.children.splice(i, 0, c);
      return c;
    }
    removeChildAt(i: number): MockContainer {
      return this.children.splice(i, 1)[0];
    }
    removeChildren(): MockContainer[] {
      const out = this.children;
      this.children = [];
      return out;
    }
    destroy(): void {
      this.destroyed = true;
    }
  }
  class MockSprite extends MockContainer {
    texture: unknown;
    rotation = 0;
    tint = 0;
    anchor = { x: 0.5, y: 0.5, set(x: number, y?: number): void { this.x = x; this.y = y ?? x; } };
    position = { x: 0, y: 0, set(x: number, y: number): void { this.x = x; this.y = y; } };
    scale = { x: 1, y: 1, set(x: number, y: number): void { this.x = x; this.y = y; } };
    constructor(texture?: unknown) {
      super();
      this.texture = texture;
    }
  }
  class MockGraphics extends MockContainer {
    /** The last polygon drawn, flat x, y pairs: a mitred stone's mask. */
    points: number[] = [];
    clear(): this {
      return this;
    }
    poly(points: number[] = []): this {
      this.points = points;
      return this;
    }
    fill(): this {
      return this;
    }
  }
  class MockRectangle {
    constructor(public x: number, public y: number, public width: number, public height: number) {}
  }
  /** A window onto a source: a cut piece keeps its source's id there. */
  class MockTexture {
    source: string;
    frame: MockRectangle;
    constructor(o: { source: string; frame: MockRectangle }) {
      this.source = o.source;
      this.frame = o.frame;
    }
    get width(): number { return this.frame.width; }
    get height(): number { return this.frame.height; }
  }
  return { Container: MockContainer, Sprite: MockSprite, Graphics: MockGraphics, Rectangle: MockRectangle, Texture: MockTexture };
});

vi.mock('../assets/textureLoader', () => ({
  resolveTexture: (id: string) => ({ id, width: 200, height: 200, source: id, frame: { x: 0, y: 0, width: 200, height: 200 } }),
  load: vi.fn(() => Promise.resolve(null)),
}));

import { Container, Sprite } from 'pixi.js';
import { buildPieceSpecs, clipDoorGaps, cutAtEnds, doorBoxes, GAP_TUCK, renderNodeWalls, ringSideEnds, seedForPoints, withoutDoorGaps } from './wallNodeRenderer';
import { layoutWall, nodeSpriteScale, pieceWorldLength, type WallNode } from './wallLayout';
import { findWallMeetings, type JointSpine } from './wallJoints';
import { resetAssetPackManager, seedPack, seedTestWallSets } from '../testing/seedCatalog';
import type { ManifestEntry } from './packManifest';
import type { DungeonStyle, WallSegment } from '../store/types';

function set(id: string, tags: string[]): Record<string, ManifestEntry> {
  const piece = (stem: string, pieceType: string, w: number, extra: Partial<ManifestEntry> = {}): [string, ManifestEntry] => [
    `${id}_${stem}`,
    {
      type: 'wall',
      material: `${id}_${stem}`,
      gridSize: `${Math.round(w / 200)}x1`,
      pieceType,
      variant: 'A',
      frame: { x: 0, y: 0, w, h: 200 },
      set: id,
      tags: [],
      ...extra,
    },
  ];
  return Object.fromEntries([
    piece('Straight_2x1', 'straight', 400, { contentRect: { x: 0, y: 66, w: 400, h: 68 }, tags }),
    piece('Straight_1x1', 'straight', 200, { contentRect: { x: 0, y: 66, w: 200, h: 68 }, tags }),
    piece('Corner_A_1x1', 'corner', 200),
    piece('Ending_A_1x1', 'ending', 200),
    piece('Joint_A_1x1', 'joint', 200, { tags: ['cross'] }),
    piece('Joint_B_1x1', 'joint', 200, { tags: ['tee'] }),
  ]);
}

const OUTLINE = 'Test_Outline';
const PLAIN = 'Test_Plain';
const PACK = 'test-walls';

beforeEach(() => seedPack(PACK, { ...set(OUTLINE, ['continuous', 'colored']), ...set(PLAIN, []) }));
afterEach(() => resetAssetPackManager());

type Spr = { tint: number; texture: { id: string } };
type JointSpr = Spr & { scale: { x: number; y: number } };
const sprites = (c: Container) => c.children as unknown as Spr[];
const style = (setId: string) => ({ wallTextureSetId: setId, wallTextureTint: '#884422', wallWidth: 0.5 }) as DungeonStyle;
const wall = (id: string, points: [number, number][]): WallSegment => ({ id, points }) as WallSegment;

describe('renderNodeWalls: coloured and continuous sets', () => {
  it('draws a coloured set untinted whatever the look, and a plain set in the look’s tint', () => {
    const coloured = new Container();
    renderNodeWalls(coloured, [[[0, 0], [8, 0], [8, 8], [0, 8]]], [wall('w1', [[0, 20], [10, 20]])], style(OUTLINE));
    expect(sprites(coloured).length).toBeGreaterThan(0);
    expect(new Set(sprites(coloured).map((s) => s.tint))).toEqual(new Set([0xffffff]));

    const plain = new Container();
    renderNodeWalls(plain, [[[0, 0], [8, 0], [8, 8], [0, 8]]], [wall('w1', [[0, 20], [10, 20]])], style(PLAIN));
    expect(new Set(sprites(plain).map((s) => s.tint))).toEqual(new Set([0x884422]));
  });

  it('lays a tee over a T, on top, and drops the end cap of the wall that ends there', () => {
    const c = new Container();
    renderNodeWalls(c, [], [wall('bar', [[0, 0], [10, 0]]), wall('stem', [[5, 6], [5, 0]])], style(OUTLINE));
    const ids = sprites(c).map((s) => s.texture.id);
    expect(ids.filter((id) => id === `${PACK}:${OUTLINE}_Joint_B_1x1`)).toHaveLength(1);
    expect(ids[ids.length - 1]).toBe(`${PACK}:${OUTLINE}_Joint_B_1x1`);
    // Two caps on the bar, one on the stem's free end.
    expect(ids.filter((id) => id === `${PACK}:${OUTLINE}_Ending_A_1x1`)).toHaveLength(3);
    // The tee is all there is to it: neither wall is cut.
    expect((c.children as unknown as { label: string }[]).filter((s) => s.label === 'clipped-stone')).toHaveLength(0);
  });

  it('lays a tee between walls of different widths, its stem at the ending wall’s width and its bar at the other’s', () => {
    const TEE = `${PACK}:${OUTLINE}_Joint_B_1x1`;
    const jointOf = (c: Container) => (c.children as unknown as JointSpr[]).find((s) => s.texture.id === TEE)!;
    // Both walls at the layer's 0.5: the piece's scale at that width, the same on both axes.
    const even = new Container();
    renderNodeWalls(even, [], [wall('bar', [[0, 0], [10, 0]]), wall('stem', [[5, 6], [5, 0]])], style(OUTLINE));
    const base = jointOf(even).scale;
    expect(base.x).toBeCloseTo(base.y);

    const c = new Container();
    const thick = { ...wall('bar', [[0, 0], [10, 0]]), width: 0.8 };
    const thin = { ...wall('stem', [[5, 6], [5, 0]]), width: 0.3 };
    renderNodeWalls(c, [], [thick, thin], style(OUTLINE));
    const ids = sprites(c).map((s) => s.texture.id);
    expect(ids.filter((id) => id === TEE)).toHaveLength(1);
    const { scale } = jointOf(c);
    // Stem thickness (x) follows the ending wall, bar thickness (y) the wall it ends on.
    expect(scale.x).toBeCloseTo((base.x * 0.3) / 0.5);
    expect(scale.y).toBeCloseTo((base.y * 0.8) / 0.5);
    // Two caps on the bar, one on the stem's free end.
    expect(ids.filter((id) => id === `${PACK}:${OUTLINE}_Ending_A_1x1`)).toHaveLength(3);
  });

  it('lays half a tee where a thin wall ends on a thick wall’s corner, and a whole one mid-leg', () => {
    const TEE = `${PACK}:${OUTLINE}_Joint_B_1x1`;
    type TeeSpr = {
      texture: { source: string; frame: { x: number; y: number; width: number; height: number } };
      anchor: { x: number; y: number };
      position: { x: number; y: number };
      scale: { x: number; y: number };
      rotation: number;
    };
    const tees = (c: Container) => (c.children as unknown as TeeSpr[]).filter((s) => s.texture?.source === TEE);
    /** The corners of a sprite's drawn rectangle, in world cells. */
    const corners = (s: TeeSpr): [number, number][] =>
      [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
        const lx = (u - s.anchor.x) * s.texture.frame.width * s.scale.x;
        const ly = (v - s.anchor.y) * s.texture.frame.height * s.scale.y;
        const [c, n] = [Math.cos(s.rotation), Math.sin(s.rotation)];
        return [s.position.x + lx * c - ly * n, s.position.y + lx * n + ly * c];
      });
    const thick = { ...wall('thick', [[1.5, 12], [9, 12], [9, 10], [11, 10], [11, 12], [16.5, 12]]), width: 0.8 };
    const up = { ...wall('up', [[11, 10], [11, 1.5]]), width: 0.3 };
    const mid = { ...wall('mid', [[5, 6], [5, 12]]), width: 0.3 };
    const c = new Container();
    renderNodeWalls(c, [], [thick, up, mid], style(OUTLINE));
    const laid = tees(c);
    expect(laid).toHaveLength(2);
    const half = laid.find((s) => Math.abs(s.position.x - 11) < 1e-9)!;
    const whole = laid.find((s) => Math.abs(s.position.x - 5) < 1e-9)!;
    // The whole tee as it always was: the full tile, anchored on its middle.
    expect(whole.texture.frame).toMatchObject({ x: 0, y: 0, width: 200, height: 200 });
    expect(whole.anchor).toMatchObject({ x: 0.5, y: 0.5 });
    // The half tee keeps the whole tee's pose and scales, cut to the up wall's side of the bar's
    // centre line (y = 10, the up wall running to y = 1.5) and t/2 + (T - t)/4 either side of x = 11.
    expect(half.scale.x).toBeCloseTo(whole.scale.x);
    expect(half.scale.y).toBeCloseTo(whole.scale.y);
    expect(half.position.y).toBeCloseTo(10);
    const reach = 0.3 / 2 + (0.8 - 0.3) / 4;
    const box = corners(half);
    for (const [x, y] of box) {
      expect(y).toBeLessThanOrEqual(10 + 1e-9);
      expect(Math.abs(x - 11)).toBeLessThanOrEqual(reach + 1e-9);
    }
    expect(Math.max(...box.map(([x]) => x)) - Math.min(...box.map(([x]) => x))).toBeCloseTo(2 * reach);
    // Drawn again without the corner, the pooled sprite takes the whole tile back.
    renderNodeWalls(c, [], [thick, mid], style(OUTLINE));
    for (const s of tees(c)) {
      expect(s.texture.frame).toMatchObject({ width: 200, height: 200 });
      expect(s.anchor).toMatchObject({ x: 0.5, y: 0.5 });
    }
  });

  it('lays a cross between walls of different widths, each arm at its own wall’s width', () => {
    const CROSS = `${PACK}:${OUTLINE}_Joint_A_1x1`;
    const jointOf = (c: Container) => (c.children as unknown as JointSpr[]).find((s) => s.texture.id === CROSS)!;
    const even = new Container();
    renderNodeWalls(even, [], [wall('a', [[0, 0], [10, 0]]), wall('b', [[5, -5], [5, 5]])], style(OUTLINE));
    const base = jointOf(even).scale;

    const c = new Container();
    renderNodeWalls(c, [], [{ ...wall('a', [[0, 0], [10, 0]]), width: 0.8 }, { ...wall('b', [[5, -5], [5, 5]]), width: 0.3 }], style(OUTLINE));
    const { scale } = jointOf(c);
    // The cross lies along the first wall: its y follows that wall, its x the second.
    expect(scale.x).toBeCloseTo((base.x * 0.3) / 0.5);
    expect(scale.y).toBeCloseTo((base.y * 0.8) / 0.5);
  });

  it('draws a mitred stone as a sprite under a mask, every other stone as a plain sprite, and reuses both', () => {
    const c = new Container();
    const bend = wall('bend', [[0, 0], [6, 0], [3, 5.196]]);
    renderNodeWalls(c, [], [bend], style(OUTLINE));
    const kids = c.children as unknown as { label: string; mask?: unknown; children: unknown[] }[];
    const clipped = kids.filter((k) => k.label === 'clipped-stone');
    expect(clipped).toHaveLength(2);
    for (const k of clipped) {
      expect(k.children).toHaveLength(2);
      expect(k.children[0]).toBeInstanceOf(Sprite);
      expect(k.mask).toBe(k.children[1]);
    }
    expect(kids.filter((k) => k.label !== 'clipped-stone').every((k) => k instanceof Sprite)).toBe(true);
    // A redraw that changes nothing keeps every object it drew.
    const before = [...c.children];
    renderNodeWalls(c, [], [bend], style(OUTLINE));
    expect(c.children).toEqual(before);
    expect(c.children.every((k, i) => k === before[i])).toBe(true);
  });

  it('keeps every stone of a five-sided room inside its corners when a door is hung mid-side', () => {
    // A continuous set whose longest straight runs four and a half cells at this width, so
    // one stone spans the door and reaches most of the way to both corners.
    const LONG = 'Test_Long';
    const piece = (stem: string, pieceType: string, w: number, rect?: { x: number; y: number; w: number; h: number }): [string, ManifestEntry] => [
      `${LONG}_${stem}`,
      { type: 'wall', material: `${LONG}_${stem}`, gridSize: `${Math.round(w / 200)}x1`, pieceType, variant: 'A', frame: { x: 0, y: 0, w, h: 200 }, set: LONG, tags: ['continuous'], ...(rect && { contentRect: rect }) },
    ];
    seedPack('test-long', Object.fromEntries([
      piece('Straight_3x1', 'straight', 600, { x: 0, y: 67, w: 600, h: 66 }),
      piece('Straight_1x1', 'straight', 200, { x: 0, y: 67, w: 200, h: 66 }),
      piece('Corner_A_1x1', 'corner', 200),
      piece('Ending_A_1x1', 'ending', 200),
    ]));
    const room: [number, number][] = [[27, 16.96], [27, 22.97], [16.98, 22.97], [16.98, 15.02], [24.98, 15.02]];
    const specs = buildPieceSpecs(LONG);
    const specById = new Map(specs.map((s) => [s.id, s]));
    const auto = layoutWall(room, true, specs, { wallWidth: 0.5, seed: seedForPoints(room), continuous: true });
    const nodes = withoutDoorGaps(auto, [{ wallId: 'floor:0:2', position: [16.98, 19], width: 1, ring: 0 }], specById, 0.5, ringSideEnds(room));
    expect(nodes).not.toBe(auto);
    // Each straight stone's two ends, along the side it stands on, lie between that side's
    // corners, give or take the tenth of a cell the layout laps a stone under a corner piece.
    const beyond: number[] = [];
    for (const node of nodes) {
      const spec = specById.get(node.pieceId);
      if (!spec || spec.role !== 'straight') continue;
      const half = (pieceWorldLength(spec, 0.5) * node.scale * node.sizeScale) / 2;
      const u = [Math.cos(node.angle), Math.sin(node.angle)];
      // The side it stands on: the one its axis runs along, nearest its middle.
      const side = room
        .map((a, k) => {
          const b = room[(k + 1) % room.length];
          const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const t = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
          const s = Math.max(0, Math.min(L, (node.x - a[0]) * t[0] + (node.y - a[1]) * t[1]));
          const parallel = Math.abs(t[0] * u[1] - t[1] * u[0]) < 0.1;
          return { a, L, t, d: parallel ? Math.hypot(node.x - a[0] - t[0] * s, node.y - a[1] - t[1] * s) : Infinity };
        })
        .reduce((p, q) => (q.d < p.d ? q : p));
      const { L, t } = side;
      for (const k of [-1, 1]) {
        const end = [node.x + u[0] * half * k, node.y + u[1] * half * k];
        const s = (end[0] - side.a[0]) * t[0] + (end[1] - side.a[1]) * t[1];
        if (s < -0.15) beyond.push(-s);
        if (s > L + 0.15) beyond.push(s - L);
      }
    }
    expect(beyond).toEqual([]);
  });

  describe('cut at a door (clipDoorGaps)', () => {
    const specs = () => buildPieceSpecs(OUTLINE);
    const byId = () => new Map(specs().map((s) => [s.id, s]));
    const lay = (pts: [number, number][], width: number) => layoutWall(pts, false, specs(), { wallWidth: width, seed: seedForPoints(pts), continuous: true });
    /** How much of a stone shows along axis `u` from `a`: its length, less what its clips square to `u` cut off. */
    const shown = (n: WallNode, width: number, a: [number, number], u: [number, number]): [number, number] => {
      const half = (pieceWorldLength(byId().get(n.pieceId)!, width) * n.scale * n.sizeScale) / 2;
      const c = (n.x - a[0]) * u[0] + (n.y - a[1]) * u[1];
      let [lo, hi] = [c - half, c + half];
      for (const k of n.clips ?? []) {
        const at = (k.x - a[0]) * u[0] + (k.y - a[1]) * u[1];
        const dir = k.nx * u[0] + k.ny * u[1];
        if (dir > 0.999) lo = Math.max(lo, at);
        if (dir < -0.999) hi = Math.min(hi, at);
      }
      return [lo, hi];
    };
    const along = (n: WallNode, u: [number, number]) => Math.abs(Math.cos(n.angle) * u[1] - Math.sin(n.angle) * u[0]) < 1e-6;
    /** Whether a stone draws at a point: inside its box (a corner's or cap's whole tile, taken as square) and every clip. */
    const drawsAt = (n: WallNode, width: number, x: number, y: number): boolean => {
      const spec = byId().get(n.pieceId)!;
      const [sx, sy] = nodeSpriteScale(n, spec, width);
      const padded = spec.role === 'corner' || spec.role === 'ending';
      const [hl, ht] = [(spec.lengthPx * sx) / 2, ((padded ? spec.lengthPx : spec.thicknessPx) * sy) / 2];
      const [c, s] = [Math.cos(n.angle), Math.sin(n.angle)];
      const p = (x - n.x) * c + (y - n.y) * s;
      const q = -(x - n.x) * s + (y - n.y) * c;
      return Math.abs(p) <= hl && Math.abs(q) <= ht && (n.clips ?? []).every((k) => (x - k.x) * k.nx + (y - k.y) * k.ny >= 0);
    };
    const coveredAt = (nodes: WallNode[], width: number, x: number, y: number) => nodes.some((n) => drawsAt(n, width, x, y));
    /** The points of a fine grid inside the box `lo`..`hi` where any stone draws. */
    const drawnIn = (nodes: WallNode[], width: number, lo: [number, number], hi: [number, number]): [number, number][] => {
      const hits: [number, number][] = [];
      for (let i = 0; i < 40; i++) {
        for (let j = 0; j < 20; j++) {
          const x = lo[0] + ((i + 0.5) / 40) * (hi[0] - lo[0]);
          const y = lo[1] + ((j + 0.5) / 20) * (hi[1] - lo[1]);
          if (coveredAt(nodes, width, x, y)) hits.push([x, y]);
        }
      }
      return hits;
    };

    it.each([
      [0.5, 1.16], [1, 1.16], [1.5, 1.16], [0.5, 2.16], [1, 2.16], [1.5, 2.16],
    ])('runs the wall %s wide right up to both edges of a %s gap, and leaves nothing in it', (width, gap) => {
      for (const [pts, mid] of [
        [[[0, 0], [12, 0]], [5.5, 0]],
        // A slanted stretch, as a dragged corner leaves one.
        [[[0, 0], [8, 6]], [4, 3]],
      ] as [[number, number][], [number, number]][]) {
        const L = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
        const u: [number, number] = [(pts[1][0] - pts[0][0]) / L, (pts[1][1] - pts[0][1]) / L];
        const s = Math.hypot(mid[0], mid[1]);
        // The gap's edges, the posts' outer faces, less the tuck the band runs on under each post.
        const [g0, g1] = [s - gap / 2 + GAP_TUCK, s + gap / 2 - GAP_TUCK];
        const out = clipDoorGaps(lay(pts, width), [{ wallId: 'w', position: mid, width: gap }], pts, false, byId(), width);
        const spans = out.filter((n) => along(n, u)).map((n) => shown(n, width, pts[0], u)).filter(([lo, hi]) => hi - lo > 1e-9);
        // Nothing shows inside the opening.
        for (const [lo, hi] of spans) expect(hi <= g0 + 1e-9 || lo >= g1 - 1e-9, `${lo}..${hi}`).toBe(true);
        // The wall on each side ends exactly there.
        expect(Math.max(...spans.filter(([lo]) => lo < g0).map(([, hi]) => hi))).toBeCloseTo(g0, 9);
        expect(Math.min(...spans.filter(([, hi]) => hi > g1).map(([lo]) => lo))).toBeCloseTo(g1, 9);
        // And has no hole anywhere between its ends and the opening.
        const sorted = [...spans].sort((p, q) => p[0] - q[0]);
        const covers = (from: number, to: number): boolean => {
          let reach = from;
          for (const [lo, hi] of sorted) {
            if (hi <= reach) continue;
            if (lo > reach + 1e-9) break;
            reach = hi;
          }
          return reach >= to - 1e-9;
        };
        expect(covers(0, g0)).toBe(true);
        expect(covers(g1, L)).toBe(true);
      }
    });

    it('is how a drawn continuous wall is cut; a set without the trait is cut as before', () => {
      const gaps = [{ wallId: 'w1', position: [5.2, 20] as [number, number], width: 1.16 }];
      const cut = (setId: string) => {
        const c = new Container();
        renderNodeWalls(c, [], [wall('w1', [[0, 20], [10, 20]])], style(setId), gaps);
        return (c.children as unknown as { label: string }[]).filter((s) => s.label === 'clipped-stone').length;
      };
      expect(cut(OUTLINE)).toBeGreaterThan(0);
      expect(cut(PLAIN)).toBe(0);
    });

    it('takes nothing from the leg round the corner when the door stands right up to it, and cuts the corner join out of the opening', () => {
      const pts: [number, number][] = [[0, 0], [6, 0], [6, 6]];
      const auto = lay(pts, 0.5);
      // The gap's far edge (the post's outer face) on the other leg's face, 0.25 short of the corner.
      const gap = { wallId: 'w', position: [5.75 - 0.58, 0] as [number, number], width: 1.16 };
      const out = clipDoorGaps(auto, [gap], pts, false, byId(), 0.5);
      // Every stone of the other leg comes through as it was.
      for (const n of auto.filter((m) => m.kind !== 'corner' && !along(m, [1, 0]))) expect(out).toContain(n);
      // The corner join's tile reaches into the opening: it is cut out of it and kept round it.
      const corner = auto.find((m) => m.kind === 'corner')!;
      expect(out).not.toContain(corner);
      expect(out.filter((n) => n.kind === 'corner' && n.x === corner.x && n.y === corner.y).length).toBeGreaterThan(0);
      expect(drawnIn(out, 0.5, [4.6, -0.25], [5.74, 0.25])).toEqual([]);
      // The door's stretch ends on the gap's near edge, and nothing of it shows across the opening.
      const spans = out.filter((n) => n.kind !== 'corner' && along(n, [1, 0])).map((n) => shown(n, 0.5, [0, 0], [1, 0])).filter(([lo, hi]) => hi - lo > 1e-9);
      expect(Math.max(...spans.filter(([lo]) => lo < 4.6).map(([, hi]) => hi))).toBeCloseTo(4.59 + GAP_TUCK, 9);
      for (const [lo, hi] of spans) expect(hi <= 4.59 + GAP_TUCK + 1e-9 || lo >= 5.75 - GAP_TUCK - 1e-9, `${lo}..${hi}`).toBe(true);
    });

    describe('a door against a wall corner', () => {
      const W = 0.5;
      const pts: [number, number][] = [[1.5, 12], [9, 12], [9, 10], [11, 10], [11, 12], [16.5, 12]];
      // A second wall ending on the corner the door runs up to.
      const up: [number, number][] = [[11, 1.5], [11, 10]];
      // A Single door a cell wide on (9,10)->(11,10); with its frame's posts the gap is 1.16.
      const door = (at: [number, number]) => ({ wallId: 'w', position: at, width: 1.16 });
      const BOX: [[number, number], [number, number]] = [[9.93, 9.75], [11.07, 10.25]];
      const missing = (nodes: WallNode[], points: [number, number][]) => points.filter(([x, y]) => !coveredAt(nodes, W, x, y));
      const grid = (xs: number[], y0: number, y1: number): [number, number][] => {
        const out: [number, number][] = [];
        for (let y = y0; y <= y1 + 1e-9; y += 0.1) for (const x of xs) out.push([x, y]);
        return out;
      };

      it('leaves no art of its wall, the corner or the leg round it in the opening', () => {
        const out = clipDoorGaps(lay(pts, W), [door([10.5, 10])], pts, false, byId(), W);
        expect(drawnIn(out, W, ...BOX)).toEqual([]);
      });

      it('keeps the leg below the opening, the corner’s outer sliver and the wall left of the left post', () => {
        const out = clipDoorGaps(lay(pts, W), [door([10.5, 10])], pts, false, byId(), W);
        expect(missing(out, grid([10.8, 11, 11.2], 10.3, 11.9))).toEqual([]);
        expect(missing(out, grid([11.1, 11.2], 9.8, 10.2))).toEqual([]);
        const left: [number, number][] = [];
        for (let x = 9; x <= 9.9 + 1e-9; x += 0.1) for (const y of [9.8, 10, 10.2]) left.push([x, y]);
        expect(missing(out, left)).toEqual([]);
      });

      it('cuts a wall ending on the corner out of the opening and keeps the rest of it', () => {
        const boxes = doorBoxes([door([10.5, 10])], pts, false, W, 'w');
        expect(boxes).toHaveLength(1);
        const auto = lay(up, W);
        const out = clipDoorGaps(auto, [], up, false, byId(), W, boxes);
        expect(drawnIn(out, W, ...BOX)).toEqual([]);
        expect(missing(out, grid([10.8, 11, 11.2], 1.6, 9.7))).toEqual([]);
        // Its stones clear of the opening come back as themselves.
        const clear = out.filter((n) => auto.includes(n));
        expect(clear.length).toBeGreaterThan(0);
        expect(clear.length).toBeLessThan(auto.length);
      });

      it('a door clear of every corner and other wall cuts what it cut before, and nothing else', () => {
        const auto = lay(pts, W);
        const at: [number, number] = [5, 12];
        const out = clipDoorGaps(auto, [door(at)], pts, false, byId(), W);
        // As before this change: 16 nodes, 13 of them the laid stones themselves, and the two
        // stones the opening crosses cut on its edges (one beyond the near edge, one both sides).
        expect(out).toHaveLength(16);
        expect(out.filter((n) => auto.includes(n))).toHaveLength(13);
        const cut = out.filter((n) => !auto.includes(n));
        expect(cut.map((n) => n.clips!.map((k) => [+k.x.toFixed(9), k.y, k.nx + 0, k.ny + 0]))).toEqual([
          [[4.43, 12, -1, 0]],
          [[4.43, 12, -1, 0]],
          [[5.57, 12, 1, 0]],
        ]);
        expect(cut.map((n) => ({ ...n, clips: undefined }))).toEqual([auto[1], auto[2], auto[2]].map((n) => ({ ...n, clips: undefined })));
        // The wall ending on the corner is handed the opening and keeps every stone as it was.
        const upAuto = lay(up, W);
        const upOut = clipDoorGaps(upAuto, [], up, false, byId(), W, doorBoxes([door(at)], pts, false, W, 'w'));
        expect(upOut).toHaveLength(upAuto.length);
        upOut.forEach((n, i) => expect(n).toBe(upAuto[i]));
      });

      it('a door between the two corners still cuts the corner joins whose tiles reach into it, and nothing else new', () => {
        const auto = lay(pts, W);
        const out = clipDoorGaps(auto, [door([10, 10])], pts, false, byId(), W);
        expect(drawnIn(out, W, [9.43, 9.75], [10.57, 10.25])).toEqual([]);
        // Before this change the one stone between the corners was dropped and both corners kept whole.
        const onStretch = (n: WallNode) => Math.abs(n.y - 10) < 1e-9;
        const joins = auto.filter((n) => n.kind === 'corner' && onStretch(n));
        expect(joins).toHaveLength(2);
        const dropped = auto.filter((n) => n.kind === 'straight' && onStretch(n));
        expect(out.filter((n) => auto.includes(n))).toEqual(auto.filter((n) => !joins.includes(n) && !dropped.includes(n)));
        for (const j of joins) expect(out.some((n) => n.x === j.x && n.y === j.y && n.clips?.length)).toBe(true);
      });

      it('is handed to every other continuous wall on the layer when drawn', () => {
        const clipped = (walls: WallSegment[]) => {
          const c = new Container();
          renderNodeWalls(c, [], walls, style(OUTLINE), [{ ...door([10.5, 10]), wallId: 'w1' }]);
          return (c.children as unknown as { label: string }[]).filter((s) => s.label === 'clipped-stone').length;
        };
        const alone = clipped([wall('w1', pts)]);
        expect(clipped([wall('w1', pts), wall('w2', up)])).toBeGreaterThan(alone + clipped([wall('w2', up)]));
      });
    });
  });

  // A continuous set's drawn wall is edited as its line, so an offset stored on one of its
  // stones from before that is not drawn: the art stays on the line the wall blocks along.
  it('lays a continuous wall holding old stone offsets on its line, and a stone wall with them', () => {
    const pts: [number, number][] = [[0, 20], [10, 20]];
    const shifted = (setId: string): WallSegment => {
      const auto = layoutWall(pts, false, buildPieceSpecs(setId), { wallWidth: 0.5, seed: seedForPoints(pts), continuous: setId === OUTLINE });
      return { ...wall('w1', pts), nodeEdits: auto.map((n) => ({ t: n.t, dx: 0, dy: 2 })) };
    };
    const ys = (setId: string): number[] => {
      const c = new Container();
      renderNodeWalls(c, [], [shifted(setId)], style(setId));
      return (c.children as unknown as { position: { y: number } }[]).map((s) => s.position.y);
    };
    const line = ys(OUTLINE);
    expect(line.length).toBeGreaterThan(0);
    for (const y of line) expect(y).toBeCloseTo(20, 6);
    expect(ys(PLAIN).some((y) => Math.abs(y - 22) < 1e-6)).toBe(true);
  });

  it('lays no joint piece for a set without the continuous trait', () => {
    const c = new Container();
    renderNodeWalls(c, [], [wall('bar', [[0, 0], [10, 0]]), wall('stem', [[5, 6], [5, 0]])], style(PLAIN));
    // The stem's stones at the bar's face are cut there, under a mask: no texture of their own.
    const ids = sprites(c).map((s) => s.texture?.id ?? '');
    expect(ids.some((id) => id.includes('Joint'))).toBe(false);
    // Two caps on the bar, one on the stem's free end: the end inside the bar's band draws none.
    expect(ids.filter((id) => id === `${PACK}:${PLAIN}_Ending_A_1x1`)).toHaveLength(3);
  });

  describe('where a wall’s end meets another wall (cutAtEnds)', () => {
    const byId = (setId = OUTLINE) => new Map(buildPieceSpecs(setId).map((s) => [s.id, s]));
    /** A wall as laid, its caps left off. */
    const lay = (pts: [number, number][], width: number, setId = OUTLINE) =>
      layoutWall(pts, false, buildPieceSpecs(setId), { wallWidth: width, seed: seedForPoints(pts), continuous: setId === OUTLINE }).filter((n) => n.kind !== 'ending');
    const spine = (points: [number, number][], width: number, setId: string): JointSpine => ({ points, width, setId, closed: false });
    /** Whether a stone draws at a point: inside its box and every clip. */
    const drawsAt = (n: WallNode, width: number, x: number, y: number, setId = OUTLINE): boolean => {
      const spec = byId(setId).get(n.pieceId)!;
      const [sx, sy] = nodeSpriteScale(n, spec, width);
      const [hl, ht] = [(spec.lengthPx * sx) / 2, (spec.thicknessPx * sy) / 2];
      const [c, s] = [Math.cos(n.angle), Math.sin(n.angle)];
      const p = (x - n.x) * c + (y - n.y) * s;
      const q = -(x - n.x) * s + (y - n.y) * c;
      return Math.abs(p) <= hl && Math.abs(q) <= ht && (n.clips ?? []).every((k) => (x - k.x) * k.nx + (y - k.y) * k.ny >= 0);
    };
    const covered = (nodes: WallNode[], width: number, x: number, y: number) => nodes.some((n) => drawsAt(n, width, x, y));
    const grid = (lo: [number, number], hi: [number, number], step = 0.05): [number, number][] => {
      const out: [number, number][] = [];
      for (let x = lo[0]; x <= hi[0] + 1e-9; x += step) for (let y = lo[1]; y <= hi[1] + 1e-9; y += step) out.push([x, y]);
      return out;
    };
    /** Each wall's art, cut where it meets the others. */
    const cutAll = (walls: { pts: [number, number][]; width: number; setId: string }[]) => {
      const { cuts } = findWallMeetings(walls.map((w) => spine(w.pts, w.width, w.setId)));
      return walls.map((w, i) => cutAtEnds(lay(w.pts, w.width), cuts.filter((c) => c.spine === i), byId(), w.width, true));
    };

    it('stops a wall of another set at the near face of the wall it ends on, square or slanted, and runs it right up to it', () => {
      for (const from of [[5, 6], [8, 5], [1, 3]] as [number, number][]) {
        const [, stem] = cutAll([{ pts: [[0, 0], [10, 0]], width: 0.8, setId: PLAIN }, { pts: [from, [5, 0.1]], width: 0.5, setId: OUTLINE }]);
        // Nothing inside the bar's band.
        expect(grid([3, -0.4], [7, 0.39]).filter(([x, y]) => covered(stem, 0.5, x, y))).toEqual([]);
        // And no gap between the face and the rest of the wall, along its line.
        const u = [5 - from[0], 0.1 - from[1]];
        const t = (0.42 - from[1]) / u[1];
        for (const k of [t, t - 0.05, t * 0.9]) expect(covered(stem, 0.5, from[0] + u[0] * k, from[1] + u[1] * k), `${from} at ${k}`).toBe(true);
      }
    });

    it('cuts a hand-set wall ending on another on the face, and leaves out a stone wholly inside the band', () => {
      // Its tip deep in the bar's band, so its last stone lies mostly inside it.
      const pts: [number, number][] = [[5, 6], [5, -0.39]];
      const { cuts } = findWallMeetings([spine([[0, 0], [10, 0]], 0.8, OUTLINE), spine(pts, 0.5, PLAIN)]);
      const auto = lay(pts, 0.5, PLAIN);
      const out = cutAtEnds(auto, cuts, byId(PLAIN), 0.5, false);
      const drawn = (x: number, y: number) => out.some((n) => drawsAt(n, 0.5, x, y, PLAIN));
      expect(grid([4.8, -0.4], [5.2, 0.39]).filter(([x, y]) => drawn(x, y))).toEqual([]);
      expect(drawn(5, 0.41)).toBe(true);
      expect(out.some((n) => n.clips?.length)).toBe(true);
      // A stone wholly inside the band is left out.
      const inside = { ...auto[0], x: 5, y: 0, scale: 0.1 };
      expect(cutAtEnds([inside], cuts, byId(PLAIN), 0.5, false)).toEqual([]);
    });

    it('cuts two ends of one width on the diagonal: the corner filled, each point drawn by one wall only', () => {
      const [a, b] = cutAll([{ pts: [[0, 0], [5, 0]], width: 0.5, setId: OUTLINE }, { pts: [[5, 0], [5, 5]], width: 0.5, setId: PLAIN }]);
      const inL = ([x, y]: [number, number]) => (Math.abs(y) <= 0.24 && x <= 5.24) || (Math.abs(x - 5) <= 0.24 && y >= -0.24);
      for (const p of grid([4, -0.24], [5.24, 1]).filter(inL)) {
        // On the diagonal itself both may draw.
        if (Math.abs(p[0] - 5 + p[1]) < 0.01) continue;
        expect([covered(a, 0.5, ...p), covered(b, 0.5, ...p)].filter(Boolean), `${p}`).toHaveLength(1);
      }
      // Nothing past the outer corner.
      expect(covered(a, 0.5, 5.3, -0.1) || covered(b, 0.5, 5.1, -0.3)).toBe(false);
    });

    it('stops the thinner of two walls sharing an end at the thicker one’s face', () => {
      const [, thin] = cutAll([{ pts: [[0, 0], [5, 0]], width: 0.8, setId: OUTLINE }, { pts: [[5, 0], [5, 5]], width: 0.3, setId: PLAIN }]);
      // The thinner draws nothing inside the thicker one's band, and reaches its face.
      expect(grid([4.8, -0.5], [5.2, 0.39]).filter(([x, y]) => covered(thin, 0.3, x, y))).toEqual([]);
      expect(covered(thin, 0.3, 5, 0.41)).toBe(true);
    });

    it('lays the thicker of two walls sharing an end on its own line run on to the outer corner, its end piece there', () => {
      type Placed = { label: string; texture?: { id: string }; position: { x: number; y: number } };
      const c = new Container();
      renderNodeWalls(c, [], [{ ...wall('thick', [[0, 0], [5, 0]]), width: 0.8 }, { ...wall('thin', [[5, 0], [5, 5]]), width: 0.3 }], style(OUTLINE));
      const kids = c.children as unknown as Placed[];
      const caps = kids.filter((s) => s.texture?.id === `${PACK}:${OUTLINE}_Ending_A_1x1`).map((s) => [+s.position.x.toFixed(9), +s.position.y.toFixed(9)]);
      // The thicker one's cap at the outer corner (the thinner one's outer face, x = 5.15), both far ends' caps, none at the shared end.
      expect(caps.sort()).toEqual([[0, 0], [5, 5], [5.15, 0]]);
      // Square on, nothing of the thicker one is cut: the thinner one's outer face is its new end.
      // Only the thinner one's stone at the thicker one's face is.
      const clipped = kids.filter((s) => s.label === 'clipped-stone') as unknown as { children: Placed[] }[];
      for (const k of clipped) expect(k.children[0].position.x).toBeCloseTo(5);
    });

    it('cuts the thicker one on the thinner one’s outer face where that slants across its new end', () => {
      const c = new Container();
      renderNodeWalls(c, [], [{ ...wall('thick', [[0, 0], [5, 0]]), width: 0.8 }, { ...wall('thin', [[5, 0], [8, 4]]), width: 0.3 }], style(OUTLINE));
      const clipped = (c.children as unknown as { label: string; children: { position: { y: number } }[] }[]).filter((s) => s.label === 'clipped-stone');
      expect(clipped.some((k) => Math.abs(k.children[0].position.y) < 1e-9)).toBe(true);
    });

    it('laps the wall drawn first under the other where two of one set and width run straight on, with no cut and no caps there', () => {
      const ids = (walls: WallSegment[]) => {
        const c = new Container();
        renderNodeWalls(c, [], walls, style(OUTLINE));
        return (c.children as unknown as { label: string; texture?: { id: string }; position: { x: number } }[]).map((s) => (s.label === 'clipped-stone' ? 'clipped' : `${s.texture?.id}@${s.position.x.toFixed(3)}`));
      };
      const out = ids([wall('a', [[0, 0], [5, 0]]), wall('b', [[5, 0], [10, 0]])]);
      expect(out).not.toContain('clipped');
      expect(out.filter((id) => id.includes('Ending'))).toEqual([`${PACK}:${OUTLINE}_Ending_A_1x1@0.000`, `${PACK}:${OUTLINE}_Ending_A_1x1@10.000`]);
    });

    it('lays a continuous set’s own corner piece where two of its walls share an end, on top, as one wall lays it, with no caps there', () => {
      const CORNER = `${PACK}:${OUTLINE}_Corner_A_1x1`;
      const ENDING = `${PACK}:${OUTLINE}_Ending_A_1x1`;
      type Placed = { texture: { id: string }; position: { x: number; y: number }; rotation: number };
      const c = new Container();
      renderNodeWalls(c, [], [wall('a', [[0, 0], [5, 0]]), wall('b', [[5, 0], [5, 5]])], style(OUTLINE));
      const placed = c.children as unknown as Placed[];
      const ids = placed.map((s) => s.texture?.id);
      expect(ids.filter((id) => id === CORNER)).toHaveLength(1);
      expect(ids[ids.length - 1]).toBe(CORNER);
      expect(ids.filter((id) => id === ENDING)).toHaveLength(2);
      const one = layoutWall([[0, 0], [5, 0], [5, 5]], false, buildPieceSpecs(OUTLINE), { wallWidth: 0.5, seed: 1, continuous: true }).find((n) => n.kind === 'corner')!;
      const laid = placed[placed.length - 1];
      expect(laid.position.x).toBeCloseTo(one.x);
      expect(laid.position.y).toBeCloseTo(one.y);
      expect(laid.rotation).toBeCloseTo(one.angle);
    });

    it('lays a hand-set wall’s corner stone where two of its walls share an end, with no caps there, and only drops the caps running straight on', () => {
      const ids = (walls: WallSegment[]) => {
        const c = new Container();
        renderNodeWalls(c, [], walls, style(PLAIN));
        return (c.children as unknown as { label: string; texture?: { id: string } }[]).map((s) => s.label === 'clipped-stone' ? 'clipped' : s.texture?.id);
      };
      const turned = ids([wall('a', [[0, 0], [5, 0]]), wall('b', [[5, 0], [5, 5]])]);
      expect(turned.filter((id) => id === `${PACK}:${PLAIN}_Corner_A_1x1`)).toHaveLength(1);
      expect(turned.filter((id) => id === `${PACK}:${PLAIN}_Ending_A_1x1`)).toHaveLength(2);
      const straight = ids([wall('a', [[0, 0], [5, 0]]), wall('b', [[5, 0], [10, 0]])]);
      expect(straight.some((id) => id?.includes('Corner'))).toBe(false);
      expect(straight.filter((id) => id === `${PACK}:${PLAIN}_Ending_A_1x1`)).toHaveLength(2);
      expect(straight).not.toContain('clipped');
    });

    it('drops the cap of a wall ending on a wall of another set, and cuts it', () => {
      const c = new Container();
      renderNodeWalls(c, [], [wall('bar', [[0, 0], [10, 0]]), { ...wall('stem', [[5, 6], [5, 0]]), textureSetId: OUTLINE }], style(PLAIN));
      const kids = c.children as unknown as { label: string; texture?: { id: string } }[];
      expect(kids.filter((s) => s.texture?.id === `${PACK}:${OUTLINE}_Ending_A_1x1`)).toHaveLength(1);
      expect(kids.filter((s) => s.texture?.id === `${PACK}:${PLAIN}_Ending_A_1x1`)).toHaveLength(2);
      expect(kids.filter((s) => s.label === 'clipped-stone').length).toBeGreaterThan(0);
    });
  });
});

// Sets shaped like the packs walls are drawn with: a continuous set whose straights sit in the
// middle third of a padded tile, with two free-standing corners, three placed ones, an end piece
// and four joint pieces; and a hand-set stone set. What reaches the draw step where they meet.
describe('renderNodeWalls: what is drawn where walls of pack-shaped sets meet', () => {
  function packShaped(id: string, pack: string): void {
    const piece = (stem: string, pieceType: string, w: number, tags: string[] = [], rect?: { x: number; y: number; w: number; h: number }): [string, ManifestEntry] => [
      `${id}_${stem}`,
      { type: 'wall', material: `${id}_${stem}`, gridSize: `${Math.round(w / 200)}x1`, pieceType, variant: 'A', frame: { x: 0, y: 0, w, h: 200 }, set: id, tags: ['fantasy', 'colored', 'continuous', ...tags], ...(rect && { contentRect: rect }) },
    ];
    seedPack(pack, Object.fromEntries([
      piece('Straight_A_3x1', 'straight', 600, [], { x: 0, y: 67, w: 600, h: 66 }),
      piece('Straight_B_2x1', 'straight', 400, [], { x: 0, y: 67, w: 400, h: 66 }),
      piece('Straight_C_1x1', 'straight', 200, [], { x: 0, y: 67, w: 200, h: 66 }),
      piece('Straight_D_1x1', 'straight', 200, [], { x: 0, y: 67, w: 100, h: 66 }),
      piece('Connector_A_1x1', 'connector', 200, [], { x: 56, y: 67, w: 89, h: 66 }),
      piece('Corner_A_1x1', 'corner', 200, ['sharp', 'standalone']),
      piece('Corner_B_1x1', 'corner', 200, ['rounded', 'standalone']),
      piece('Corner_C_1x1', 'corner', 200, ['sharp']),
      piece('Corner_D_1x1', 'corner', 200, ['rounded']),
      piece('Ending_A_1x1', 'ending', 200),
      piece('Joint_A_1x1', 'joint', 200, ['cross']),
      piece('Joint_B_1x1', 'joint', 200, ['tee']),
      piece('Joint_C_1x1', 'joint', 200),
      piece('Joint_D_1x1', 'joint', 200),
    ]));
  }
  const WOOD = 'Shaped_Wood';
  const STONE = 'Shaped_Stone';
  const FIELD = 'Shaped_Field';
  beforeEach(() => {
    packShaped(WOOD, 'shaped-wood');
    packShaped(STONE, 'shaped-stone');
    seedTestWallSets([FIELD], 'shaped-field');
  });

  type Spr = { label: string; texture?: { id: string }; position: { x: number; y: number }; children: { texture: { id: string }; position: { x: number; y: number }; points: number[] }[] };
  const pinned = (id: string, set: string, width: number, points: [number, number][]): WallSegment => ({ ...wall(id, points), textureSetId: set, width });
  /** The test scene's cases 5, 7, 8 and 11, drawn together as the editor draws a layer. */
  function draw(): Spr[] {
    const c = new Container();
    renderNodeWalls(c, [], [
      pinned('c5-0', WOOD, 0.5, [[11.5, 14], [16.5, 14]]),
      pinned('c5-1', FIELD, 0.5, [[14, 16.5], [14, 14]]),
      pinned('c7-0', WOOD, 0.25, [[11.5, 20], [14, 20]]),
      pinned('c7-1', STONE, 1, [[14, 20], [14, 22.5]]),
      pinned('c8-0', WOOD, 0.5, [[17.5, 20], [20, 20]]),
      pinned('c8-1', STONE, 0.5, [[20, 20], [20, 22.5]]),
      pinned('c11-0', FIELD, 0.5, [[5.5, 26], [8, 26]]),
      pinned('c11-1', STONE, 1, [[8, 26], [8, 28.5]]),
    ], style(FIELD));
    return c.children as unknown as Spr[];
  }
  /** Each cut stone near (x, y): its art and the corners of the mask it is drawn under. */
  const cutNear = (kids: Spr[], x: number, y: number, set: string) =>
    kids
      .filter((k) => k.label === 'clipped-stone')
      .map((k) => ({ id: k.children[0].texture.id, at: k.children[0].position, mask: k.children[1].points }))
      .filter((k) => k.id.includes(set) && Math.hypot(k.at.x - x, k.at.y - y) < 3);
  const corners = (flat: number[]): [number, number][] => flat.flatMap((v, i) => (i % 2 ? [] : [[v, flat[i + 1]] as [number, number]]));
  const endsAt = (kids: Spr[], set: string, x: number, y: number) =>
    kids.filter((k) => k.texture?.id.includes(`${set}_Ending`) && Math.hypot(k.position.x - x, k.position.y - y) < 1e-6).length;

  it('case 5: cuts the hand-set wall ending on the wood on the wood’s face, and draws no cap there', () => {
    const kids = draw();
    const cut = cutNear(kids, 14, 14.5, FIELD);
    expect(cut.length).toBeGreaterThan(0);
    for (const k of cut) for (const [, y] of corners(k.mask)) expect(y).toBeGreaterThanOrEqual(14.25 - 1e-6);
    expect(endsAt(kids, FIELD, 14, 14)).toBe(0);
  });

  it('case 7: stops the thin wood at the stone’s face, and ends the stone with its end piece at the outer corner', () => {
    const kids = draw();
    const cut = cutNear(kids, 13.5, 20, WOOD);
    expect(cut.length).toBeGreaterThan(0);
    for (const k of cut) for (const [x] of corners(k.mask)) expect(x).toBeLessThanOrEqual(13.5 + 1e-6);
    expect(endsAt(kids, WOOD, 14, 20)).toBe(0);
    expect(endsAt(kids, STONE, 14, 19.875)).toBe(1);
  });

  it('case 8: cuts the wood and the stone of one width on the diagonal, each on its own side', () => {
    const kids = draw();
    const wood = cutNear(kids, 20, 20, WOOD);
    const stone = cutNear(kids, 20, 20, STONE);
    expect(wood.length).toBeGreaterThan(0);
    expect(stone.length).toBeGreaterThan(0);
    for (const k of wood) for (const [x, y] of corners(k.mask)) expect(x + y).toBeLessThanOrEqual(40 + 1e-6);
    for (const k of stone) for (const [x, y] of corners(k.mask)) expect(x + y).toBeGreaterThanOrEqual(40 - 1e-6);
    expect(endsAt(kids, WOOD, 20, 20) + endsAt(kids, STONE, 20, 20)).toBe(0);
  });

  it('case 11: cuts the hand-set wall, the thinner, on the stone’s face, and ends the stone at the outer corner', () => {
    const kids = draw();
    const cut = cutNear(kids, 7.5, 26, FIELD);
    expect(cut.length).toBeGreaterThan(0);
    for (const k of cut) for (const [x] of corners(k.mask)) expect(x).toBeLessThanOrEqual(7.5 + 1e-6);
    expect(endsAt(kids, FIELD, 8, 26)).toBe(0);
    expect(endsAt(kids, STONE, 8, 25.75)).toBe(1);
  });
});
