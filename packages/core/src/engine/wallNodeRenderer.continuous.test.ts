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
    clear(): this {
      return this;
    }
    poly(): this {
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
import { buildPieceSpecs, renderNodeWalls, ringSideEnds, seedForPoints, withoutDoorGaps } from './wallNodeRenderer';
import { layoutWall, pieceWorldLength } from './wallLayout';
import { resetAssetPackManager, seedPack } from '../testing/seedCatalog';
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

  it('lays no joint piece for a set without the continuous trait', () => {
    const c = new Container();
    renderNodeWalls(c, [], [wall('bar', [[0, 0], [10, 0]]), wall('stem', [[5, 6], [5, 0]])], style(PLAIN));
    const ids = sprites(c).map((s) => s.texture.id);
    expect(ids.some((id) => id.includes('Joint'))).toBe(false);
    expect(ids.filter((id) => id === `${PACK}:${PLAIN}_Ending_A_1x1`)).toHaveLength(4);
  });
});
