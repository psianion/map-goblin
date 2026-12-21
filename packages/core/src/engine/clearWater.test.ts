// Clear water and step rings as drawn (clearWaterRenderer.ts, stepRingsRenderer.ts): clear water
// tints what is under it in multiply blend, with its rim and its lines and no shore; a piece
// stacked above it is dry; steps are rings inset into any floor piece. And the work neither
// may add: a map with neither makes no texture and no rings, and the line texture is made
// once per size, softness and seed.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { BufferImageSource, Container, Graphics, Texture, TilingSprite } from 'pixi.js';
import type { MainModule } from 'clipper2-wasm/dist/clipper2z';

const art = new Texture({ source: new BufferImageSource({ resource: new Uint8Array(8 * 8 * 4), width: 8, height: 8 }) });
const manager = {
  catalogVersion: 1,
  getPackManifests: () => [
    {
      packId: 'gg-forge',
      manifest: {
        entries: {
          wild_water_8x8_floor_A: { type: 'floor', material: 'wild_water', gridSize: '8x8', set: 'GG_Wild_Ground', tags: ['outdoor', 'water'] },
          stone_8x8_floor_A: { type: 'floor', material: 'stone', gridSize: '8x8', set: 'GG_Stone', tags: [] },
        },
      },
    },
  ],
  subscribeTextures: () => () => {},
  waitForTexture: () => Promise.resolve(null),
};
vi.mock('./assetPackInstance', () => ({ getAssetPackManager: () => manager }));
vi.mock('../assets/textureLoader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../assets/textureLoader')>()),
  resolveTexture: () => art,
  unitTexture: () => ({ texture: art, cellsWide: 1, cellsHigh: 1 }),
  load: () => Promise.resolve(),
}));

import { setClipperModule } from '../geometry/Clipper2Engine';
import type { DungeonLayer, DungeonStyle, ShapeChild } from '../store/types';
import type { Polygon } from '../types/geometry';
import { drawPiece, isWaterPiece, pieceWaterEdge, type PieceCtx } from './pieceRenderer';
import { lineTexturesMade } from './clearWaterRenderer';
import { ringSetsBuilt, stepRingsOf } from './stepRingsRenderer';
import { patchArea } from '../shared/materialPatch';

beforeAll(async () => {
  const { readFileSync } = await import('node:fs' as string);
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = readFileSync(createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  const clipper: MainModule = await mod.default({ wasmBinary });
  setClipperModule(clipper);
}, 30_000);

const STONE = 'gg-forge:stone_8x8_floor_A';
const WATER = 'gg-forge:wild_water_8x8_floor_A';
const square: Polygon = [[0, 0], [10, 0], [10, 10], [0, 10]];

let next = 0;
function piece(extra: Partial<ShapeChild> = {}): ShapeChild {
  const id = `p${next++}`;
  return {
    id, name: id, childType: 'shape', visible: true, shapeType: 'polygon', contours: [square],
    textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff',
    ...extra,
  };
}

const pool = (cw: Partial<NonNullable<ShapeChild['clearWater']>> = {}, extra: Partial<ShapeChild> = {}) =>
  piece({ ground: true, clearWater: { tint: '#4DBDFF', ...cw }, ...extra });

const style = { floorColor: '#808080' } as DungeonStyle;
const layerOf = (children: ShapeChild[]): DungeonLayer =>
  ({ id: 'l1', type: 'dungeon', children, standaloneWalls: [], mergedFloor: null, style }) as unknown as DungeonLayer;

/** Draws `shapes` in order into one host, as the floor stack does; the host. */
function drawAll(...shapes: ShapeChild[]): Container {
  const into = new Container();
  const ctx: PieceCtx = { layer: layerOf(shapes), style, floorFallback: undefined, water: [], bleedOf: () => 0, unionFilled: false, soft: new Set() };
  for (const s of shapes) drawPiece(into, s, ctx);
  return into;
}

const draw = (shape: ShapeChild): Container => drawAll(shape).children[0] as Container;
const labelled = (c: Container, label: string) => c.children.filter((ch) => ch.label === label) as Container[];

/** Every node under `c` drawn in multiply blend (set on it, or on a container holding it). */
function multiplied(c: Container): Container[] {
  const out: Container[] = [];
  const walk = (n: Container) => {
    if (n.blendMode === 'multiply') out.push(n);
    for (const ch of n.children) walk(ch as Container);
  };
  walk(c);
  return out;
}

describe('clear water', () => {
  it('draws its tint in multiply blend over its own region, then its rim and its lines, and no shore', () => {
    const drawn = draw(pool());
    expect(drawn.children.map((ch) => ch.label)).toEqual(['clear-water-tint', 'clear-water-rim', 'clear-water-lines']);
    const [tint] = labelled(drawn, 'clear-water-tint');
    expect(tint.blendMode).toBe('multiply');
    expect(tint.children[0]).toBeInstanceOf(Graphics);
    const [lines] = labelled(drawn, 'clear-water-lines');
    expect(lines.blendMode).toBe('screen');
    expect(lines.children.some((ch) => (ch as Container).children.some((g) => g instanceof TilingSprite))).toBe(true);
    expect(labelled(drawn, 'material-shore')).toHaveLength(0);
    expect(pieceWaterEdge(pool())).toBeNull();
  });

  it('takes the tint toward white as the depth goes, and scales all three by the piece’s opacity', () => {
    const full = draw(pool());
    const half = draw(pool({ depth: 0.5 }, { opacity: 0.5 }));
    const fillOf = (c: Container) => labelled(c, 'clear-water-tint')[0].children[0] as Graphics;
    expect(fillOf(full).alpha).toBe(1);
    expect(fillOf(half).alpha).toBe(0.5);
    expect(labelled(half, 'clear-water-lines')[0].children[0].children[0].alpha).toBeCloseTo(0.2 * 0.5);
  });

  it('leaves out a rim of no strength and lines of no strength', () => {
    const drawn = draw(pool({ rimShade: 0, lines: 0 }));
    expect(drawn.children.map((ch) => ch.label)).toEqual(['clear-water-tint']);
  });

  it('counts as water to another water piece (no shore between), but draws none of a textured water’s edge', () => {
    expect(isWaterPiece(pool())).toBe(true);
    expect(isWaterPiece(piece({ textureId: WATER }))).toBe(true);
    expect(isWaterPiece(piece({ textureId: STONE }))).toBe(false);
  });

  it('tints only what is under it: a piece stacked above it is drawn after it, dry', () => {
    const floor = piece({ textureId: STONE });
    const water = pool();
    const dais = piece({ ground: true, textureId: STONE, contours: [[[3, 3], [7, 3], [7, 7], [3, 7]]] });
    const host = drawAll(floor, water, dais);
    expect(host.children.map((ch) => ch.label)).toEqual([`piece-${floor.id}`, `piece-${water.id}`, `piece-${dais.id}`]);
    expect(multiplied(host.children[0] as Container)).toHaveLength(0);
    expect(multiplied(host.children[1] as Container)).toHaveLength(1);
    expect(multiplied(host.children[2] as Container)).toHaveLength(0);
  });
});

describe('step rings', () => {
  it('inset a rectangle by one step each, outer first', () => {
    const rings = stepRingsOf(piece({ steps: { count: 3, width: 1 } }));
    expect(rings.map((r) => patchArea(r))).toEqual([expect.closeTo(64, 6), expect.closeTo(36, 6), expect.closeTo(16, 6)]);
  });

  it('keep an octagon’s corners as they go in', () => {
    const oct: Polygon = Array.from({ length: 8 }, (_, k) => {
      const a = ((k * 45 - 90) * Math.PI) / 180;
      return [10 + 5 * Math.cos(a), 10 + 5 * Math.sin(a)] as [number, number];
    });
    const rings = stepRingsOf(piece({ contours: [oct], steps: { count: 2, width: 1 } }));
    expect(rings).toHaveLength(2);
    for (const r of rings) {
      expect(r).toHaveLength(1);
      expect(r[0]).toHaveLength(8);
    }
  });

  it('respect a hole: it grows as the steps go in', () => {
    const hole: Polygon = [[4, 4], [6, 4], [6, 6], [4, 6]];
    const [first] = stepRingsOf(piece({ contours: [square, hole], steps: { count: 1, width: 1 } }));
    expect(first).toHaveLength(2);
    expect(patchArea(first)).toBeCloseTo(64 - 16, 6);
  });

  it('stop at the first inset that comes out empty', () => {
    const small: Polygon = [[0, 0], [4, 0], [4, 4], [0, 4]];
    expect(stepRingsOf(piece({ contours: [small], steps: { count: 5, width: 1 } }))).toHaveLength(1);
  });

  it('draw over a ground piece’s fill: a brightening, a shade and an ink line a step', () => {
    const drawn = draw(piece({ ground: true, textureId: STONE, steps: { count: 2, width: 1 } }));
    const [steps] = drawn.children.filter((ch) => ch.label?.startsWith('steps-')) as Container[];
    expect(steps).toBeTruthy();
    const ramps: Container[] = [];
    const walk = (n: Container) => {
      if (n.label === 'ramp') ramps.push(n);
      for (const ch of n.children) walk(ch as Container);
    };
    walk(steps);
    expect(ramps).toHaveLength(2);
    // Each step's brightening and its ink line.
    expect(steps.children.filter((ch) => ch instanceof Graphics)).toHaveLength(4);
  });
});

describe('the work clear water and steps add', () => {
  it('is none for a map with neither: no line texture made, no rings worked out', () => {
    const textures = lineTexturesMade();
    const rings = ringSetsBuilt();
    drawAll(piece({ textureId: STONE }), piece({ ground: true, textureId: STONE }), piece({ ground: true, textureId: WATER }));
    expect(lineTexturesMade()).toBe(textures);
    expect(ringSetsBuilt()).toBe(rings);
  });

  it('makes one line texture per size, softness and seed, and none for a change of tint, depth, rim or strength', () => {
    const before = lineTexturesMade();
    drawAll(pool({ lineSeed: 101 }), pool({ lineSeed: 101 }));
    expect(lineTexturesMade() - before).toBe(1);
    drawAll(pool({ lineSeed: 101, tint: '#2080c0', depth: 0.4, rimShade: 0.9, rimWidth: 1.5, lines: 0.7 }));
    expect(lineTexturesMade() - before).toBe(1);
    drawAll(pool({ lineSeed: 102 }), pool({ lineSeed: 101, lineSize: 3 }), pool({ lineSeed: 101, lineSoftness: 0.2 }));
    expect(lineTexturesMade() - before).toBe(4);
  });

  it('works out a piece’s rings once per change of its outline or steps, not on a change of their look', () => {
    const shape = piece({ steps: { count: 2 } });
    const before = ringSetsBuilt();
    stepRingsOf(shape);
    stepRingsOf(shape);
    expect(ringSetsBuilt() - before).toBe(1);
    // A new piece object (immer's, on any edit) with the same outline: the line, shade and lift move nothing.
    stepRingsOf({ ...shape, steps: { count: 2, line: 0.2, shade: 0.1, lift: 0.9 } });
    expect(ringSetsBuilt() - before).toBe(1);
    stepRingsOf({ ...shape, steps: { count: 3 } });
    expect(ringSetsBuilt() - before).toBe(2);
  });
});
