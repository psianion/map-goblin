// A floor's painted border where it meets another floor: no band along the seam (no wall hides
// its outer edge there, and it would cover the blend), the band kept along its walled edges, and
// laid with the floor's own look.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { BufferImageSource, Container, Texture } from 'pixi.js';
import type { MainModule } from 'clipper2-wasm/dist/clipper2z';

const art = new Texture({ source: new BufferImageSource({ resource: new Uint8Array(8 * 8 * 4), width: 8, height: 8 }) });
const painted = vi.fn();
vi.mock('../assets/textureLoader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../assets/textureLoader')>()),
  resolveTexture: () => art,
}));
vi.mock('./softPiece', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./softPiece')>()),
  paintRamp: (...args: unknown[]) => painted(...args),
}));

import { clipper2Engine, setClipperModule } from '../geometry/Clipper2Engine';
import type { DungeonLayer, ShapeChild } from '../store/types';
import type { Polygon } from '../types/geometry';
import { inRingsEvenOdd } from '../shared/pieces';
import { drawPieceBorder } from './pieceRenderer';
import type { Ramp } from './rampMask';
import type { RampFill } from './softPiece';

beforeAll(async () => {
  const { readFileSync } = await import('node:fs' as string);
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = readFileSync(createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  const clipper: MainModule = await mod.default({ wasmBinary });
  setClipperModule(clipper);
}, 30_000);

beforeEach(() => painted.mockClear());

function floor(id: string, ring: Polygon, extra: Partial<ShapeChild> = {}): ShapeChild {
  return {
    id, name: id, childType: 'shape', visible: true, shapeType: 'polygon', contours: [ring],
    textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff',
    ...extra,
  };
}

const layerOf = (children: ShapeChild[]) => ({ id: 'l1', type: 'dungeon', children, standaloneWalls: [] }) as unknown as DungeonLayer;

/** A tinted, turned stone room with a dirt border, and a cave poking into its east side. */
const room = floor('room', [[0, 0], [10, 0], [10, 10], [0, 10]], { edgePaint: 'dirt', edgePaintWidth: 0.75, textureTint: '#c08040', textureScale: 2, textureFillRotation: 30 });
const cave = floor('cave', [[8, 3], [16, 3], [16, 7], [8, 7]], { edgeMaterial: 'GG_Cave_Ink', styleOverrides: { wallTextureSetId: '' } });

function paintedBorder(layer: DungeonLayer): { ramp: Ramp; fill: Extract<RampFill, { texture: Texture }> } {
  drawPieceBorder(new Container(), layer, room);
  expect(painted).toHaveBeenCalledTimes(1);
  const [, ramp, fill] = painted.mock.calls[0] as [Container, Ramp, Extract<RampFill, { texture: Texture }>];
  return { ramp, fill };
}

describe('a painted border at a seam', () => {
  it('is clear along the stretch that lies in the other floor, and kept along the walled edges', () => {
    const { ramp } = paintedBorder(layerOf([room, cave]));
    const clip = ramp.clip!;
    // Along the seam, inside the cave.
    for (const y of [3.5, 5, 6.5]) expect(inRingsEvenOdd(9.8, y, clip)).toBe(false);
    // Along the room's own walled edges.
    for (const p of [[0.2, 5], [5, 0.2], [9.8, 1], [9.8, 9]] as [number, number][]) expect(inRingsEvenOdd(p[0], p[1], clip)).toBe(true);
  });

  it('is not cut again when only a floor far from it changes, nor when the far end of the neighbour does', () => {
    const tunnel = (x: number) => floor('cave', [[8, 3], [x, 3], [x, 7], [8, 7]], { edgeMaterial: 'GG_Cave_Ink', styleOverrides: { wallTextureSetId: '' } });
    const far = (y: number) => floor('far', [[40, y], [50, y], [50, 50], [40, 50]]);
    paintedBorder(layerOf([room, tunnel(16), far(40)]));
    const calls = (['union', 'difference', 'intersection', 'inflate'] as const).map((m) => vi.spyOn(clipper2Engine, m));
    for (const [x, y] of [[16, 41], [18, 42], [20, 40]]) {
      painted.mockClear();
      paintedBorder(layerOf([room, tunnel(x), far(y)]));
    }
    expect(calls.reduce((n, spy) => n + spy.mock.calls.length, 0)).toBe(0);
    calls.forEach((spy) => spy.mockRestore());
  });

  it('runs all round a floor with no other floor near it', () => {
    const { ramp } = paintedBorder(layerOf([room, floor('far', [[40, 40], [50, 40], [50, 50], [40, 50]])]));
    expect(inRingsEvenOdd(9.8, 5, ramp.clip!)).toBe(true);
  });

  it('is laid with the floor’s own tint, scale and turn', () => {
    const { fill } = paintedBorder(layerOf([room]));
    expect(fill.look.tint).toBe(0xc08040);
    expect(fill.look.scale).toBe(2);
    expect(fill.look.rotation).toBe(30);
  });
});
