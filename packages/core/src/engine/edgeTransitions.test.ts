// The Blend seam between two walled floors: a textured second floor ramps in over the seam in
// its own texture, laid as the floor lays it; a plain one keeps the flat wash; the strip lies
// where it always did.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import type { MainModule } from 'clipper2-wasm/dist/clipper2z';
import { setClipperModule } from '../geometry/Clipper2Engine';

// What a floor is filled with, as the floor renderer resolves it: a texture once its art is in,
// a stand-in colour while it is on its way (`late:` ids here), a plain colour without one.
const armLateTextureRebuild = vi.fn();
vi.mock('./floorWallRenderer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./floorWallRenderer')>()),
  armLateTextureRebuild: (...a: unknown[]) => armLateTextureRebuild(...a),
  shapeFloorFill: (shape: { textureId?: string }) =>
    !shape.textureId
      ? { kind: 'solid', color: 0x777777 }
      : shape.textureId.startsWith('late:')
        ? { kind: 'solid', color: 0x777777, waitFor: shape.textureId }
        : { kind: 'texture', texture: { label: shape.textureId, width: 1000 } },
}));

import { Container } from 'pixi.js';
import { detectEdgeTransitions, renderEdgeTransitions, seamPaints, seamRampOf, washStrips } from './edgeTransitions';
import { createDungeonLayer } from '../store/factories';
import { insideRings, rampAlphaAt } from './rampMask';
import type { DungeonLayer, ShapeChild } from '../store/types';

beforeAll(async () => {
  const fs = (await import('node:fs' as string)) as { readFileSync(p: string): Uint8Array };
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = fs.readFileSync(createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  setClipperModule((await mod.default({ wasmBinary })) as MainModule);
}, 30_000);

function floor(id: string, contour: [number, number][], over: Partial<ShapeChild> = {}): ShapeChild {
  return {
    id,
    name: id,
    childType: 'shape',
    visible: true,
    shapeType: 'polygon',
    contours: [contour],
    textureScale: 1,
    textureOffsetX: 0,
    textureOffsetY: 0,
    textureFillRotation: 0,
    textureTint: '#ffffff',
    ...over,
  } as ShapeChild;
}

/** Two rooms side by side, meeting along x = 4: the first textured, the second as `b` says. */
function pair(b: Partial<ShapeChild>): DungeonLayer {
  const layer = createDungeonLayer('Floors', 'lvl');
  layer.style = { ...layer.style, showEdgeTransitions: true, edgeTransitionWidth: 0.5 };
  layer.children = [
    floor('a', [[0, 0], [4, 0], [4, 4], [0, 4]], { textureId: 'p:oak_light' }),
    floor('b', [[4, 0], [8, 0], [8, 4], [4, 4]], b),
  ];
  return layer;
}

describe('the Blend seam', () => {
  it('ramps a textured second floor in over the seam, in its own texture as the floor lays it: no flat band', () => {
    const layer = pair({ textureId: 'p:oak_dark', textureScale: 1.5, textureOffsetX: 0.25, textureOffsetY: 0.5, textureFillRotation: 90, textureTint: '#c08040' });
    const paints = seamPaints(layer);
    expect(paints).toHaveLength(1);
    const p = paints[0];
    expect(p.kind).toBe('texture');
    if (p.kind !== 'texture') return;
    expect((p.texture as unknown as { label: string }).label).toBe('p:oak_dark');
    expect(p.look).toEqual({ scale: 1.5, rotation: 90, offsetX: 0.25, offsetY: 0.5, tint: 0xc08040, alpha: undefined });
    // Clear on the first floor's side, full on the second's, rising all the way across.
    const across = [3.78, 3.85, 3.92, 4, 4.08, 4.15, 4.22].map((x) => rampAlphaAt(p.ramp, [x, 2]));
    expect(across[0]).toBeLessThan(0.05);
    expect(across[across.length - 1]).toBeGreaterThan(0.95);
    expect(across[3]).toBeCloseTo(0.5, 1);
    for (let i = 1; i < across.length; i++) expect(across[i]).toBeGreaterThan(across[i - 1]);
  });

  it('lies where the wash did, as wide, and nowhere else', () => {
    const layer = pair({ textureId: 'p:oak_dark' });
    const [p] = seamPaints(layer);
    const [strip] = washStrips(layer);
    expect(p.strip.polygons).toEqual(strip.polygons);
    if (p.kind !== 'texture') throw new Error('textured');
    expect(p.ramp.clip).toEqual(strip.polygons);
    // A quarter cell either side of the seam, and not past it.
    expect(insideRings(strip.polygons, [3.8, 2])).toBe(true);
    expect(insideRings(strip.polygons, [4.2, 2])).toBe(true);
    expect(insideRings(strip.polygons, [3.7, 2])).toBe(false);
    expect(insideRings(strip.polygons, [4.3, 2])).toBe(false);
    expect(rampAlphaAt(p.ramp, [4.3, 2])).toBe(0);
  });

  it('keeps the flat wash exactly for a second floor of a plain colour', () => {
    const layer = pair({ textureId: undefined, textureTint: '#336699' });
    const paints = seamPaints(layer);
    expect(paints.map((p) => p.kind)).toEqual(['wash']);
    const strips = detectEdgeTransitions(layer.children as ShapeChild[], 0.5);
    expect(paints[0].strip.polygons).toEqual(strips[0].polygons);
    expect(paints[0].strip.colorB).toBe('#336699');
  });

  it('ramps the stand-in colour in while the second floor’s art is on its way, and redraws once it lands', () => {
    const layer = pair({ textureId: 'late:oak_dark' });
    const [p] = seamPaints(layer);
    expect(p.kind).toBe('standIn');
    if (p.kind !== 'standIn') return;
    expect(p.waitFor).toBe('late:oak_dark');
    expect(p.color).toBe(0x777777);
    expect(seamRampOf(p.strip, 0.5)).toBe(p.ramp);
    renderEdgeTransitions(new Container(), layer);
    expect(armLateTextureRebuild).toHaveBeenCalledWith(layer.id, 'late:oak_dark');
  });
});
