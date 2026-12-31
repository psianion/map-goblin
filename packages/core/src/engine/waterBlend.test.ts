// A water body whose waters differ, drawn as one surface (waterBlend.ts, clearWaterRenderer.ts):
// each water's share of it eases into the next one's and never at the bank, see-through water
// over water darkens nothing twice, the colours are mixed before they are laid, and a change
// redoes only what follows from it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BufferImageSource, Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { MainModule } from 'clipper2-wasm/dist/clipper2z';

const art = new Texture({ source: new BufferImageSource({ resource: new Uint8Array(8 * 8 * 4), width: 8, height: 8 }) });
vi.mock('../assets/textureLoader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../assets/textureLoader')>()),
  resolveTexture: () => art,
  load: () => Promise.resolve(),
}));

import { setClipperModule } from '../geometry/Clipper2Engine';
import type { DungeonLayer, ShapeChild } from '../store/types';
import type { Polygon } from '../types/geometry';
import { clearWaterLook, presetLook, waterBodies, waterGround, waterShader, type WaterPreset } from '../shared/clearWater';
import { DEPTH_EASE, depthField, depthFieldsMade, drawLayerWater } from './clearWaterRenderer';
import { sampleRamp } from './rampMask';
import { setSoftPieceEngine } from './softPiece';
import { insideTexels } from './softMask';
import { bodyField, bodyFieldsBuilt, bodyPaint, bodyPicturesShaded, bodyWeights, JOIN_FADE, keptOf, netsOf, shadeColours, shadeRim, type BodyPaint } from './waterBlend';

beforeAll(async () => {
  const { readFileSync } = await import('node:fs' as string);
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = readFileSync(createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  const clipper: MainModule = await mod.default({ wasmBinary });
  setClipperModule(clipper);
  // A live GL context, as far as the soft pieces ask.
  live();
}, 30_000);
afterAll(() => setSoftPieceEngine(null));

const live = () =>
  setSoftPieceEngine({
    renderer: () => ({ gl: { isContextLost: () => false } }),
    renderToTexture: () => {},
    canvas: () => {
      throw new Error('no canvas');
    },
  } as never);

const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
let next = 0;
const water = (preset: WaterPreset, ring: Polygon, extra: Partial<ShapeChild> = {}): ShapeChild => {
  const id = `w${next++}`;
  return {
    id, name: id, childType: 'shape', visible: true, shapeType: 'polygon', contours: [ring],
    textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff',
    ground: true, clearWater: presetLook(preset), ...extra,
  };
};
const pit = (ring: Polygon, height = -1): ShapeChild => ({ ...water('pool', ring, { height }), clearWater: undefined });
const layerOf = (children: ShapeChild[]): DungeonLayer => ({ id: 'l1', type: 'dungeon', children, standaloneWalls: [], mergedFloor: null, style: {} }) as unknown as DungeonLayer;

/** The one body of `children` as worked out, its waters topmost first. */
function bodyOf(...children: ShapeChild[]) {
  const layer = layerOf(children);
  const { waters, edge } = [...waterBodies(layer).values()][0];
  const grounds = waters.map((w) => waterGround(layer, w));
  const field = bodyField(edge, grounds, depthField)!;
  const { grid } = field;
  const kept = waters.map((w, i) => keptOf({ outline: grounds[i].outline, soft: w.soft ?? 0, fades: [] }, grid));
  const weights = bodyWeights(field, waters.map((w) => w.opacity ?? 1), kept);
  const looks = waters.map((w) => clearWaterLook(w.clearWater!));
  const paint = bodyPaint(field, weights, kept);
  const multiplyOn = (p: BodyPaint) => {
    const out = new Uint8Array(p.depth.length * 4);
    shadeColours(p, looks, out, new Uint8Array(out.length));
    return out;
  };
  const rim = new Uint8Array(field.depth.length * 4);
  shadeRim(field, weights, looks, rim);
  const inside = (rings: Polygon[], g = grid) => insideTexels(rings, g.x, g.y, g.res, g.width, g.height);
  const sum = weights[0].map((_, k) => weights.reduce((n, w) => n + w[k], 0));
  return { field, grid, weights, paint, multiply: multiplyOn(paint), multiplyOn, rim, nets: netsOf(looks), edge, sum, wet: inside(edge), inside, at: (values: Float32Array, x: number, y: number) => sampleRamp({ grid, alpha: values }, x, y) };
}

/** A look's multiply colour at a depth, as bytes. */
function lone(preset: WaterPreset, depth: number): number[] {
  const s = [0, 0, 0, 0, 0, 0, 0];
  waterShader(clearWaterLook(presetLook(preset)))(depth, s);
  return s.slice(0, 3).map((c) => Math.round(255 * c));
}
const texel = (pixels: Uint8Array, k: number) => [...pixels.slice(k * 4, k * 4 + 3)];

/** Values along a line every 1/32 cell. */
const along = (read: (x: number) => number, from: number, to: number) => Array.from({ length: Math.round((to - from) * 32) + 1 }, (_, i) => read(from + i / 32));

describe('the shares of a mixed body', () => {
  it.each([
    ['share an edge', rect(10, 0, 20, 10), 10],
    ['overlap', rect(8, 0, 18, 10), 8],
  ])('run from all of one water to all of the other with no jump where two %s', (_, ring, joint) => {
    const { weights, sum, wet, at } = bodyOf(water('pool', rect(0, 0, 10, 10)), water('pond', ring));
    const [over, under] = weights;
    for (let k = 0; k < wet.length; k++) if (wet[k]) expect(sum[k]).toBeCloseTo(1, 5);
    const run = along((x) => at(over, x, 5), joint - JOIN_FADE, joint + JOIN_FADE);
    expect(run[0]).toBeCloseTo(0, 5);
    expect(run[run.length - 1]).toBeCloseTo(1, 5);
    for (let i = 1; i < run.length; i++) {
      expect(run[i]).toBeGreaterThanOrEqual(run[i - 1] - 1e-5);
      // Twice the steepest an ease over the band runs, for what the lower one gives up as well.
      expect(run[i] - run[i - 1]).toBeLessThan((2 * 1.5) / JOIN_FADE / 32 + 0.01);
    }
    // All of the one water right up to the bank.
    expect(at(under, 0.03, 5)).toBeCloseTo(1, 5);
    expect(at(over, joint + 9.9, 5)).toBeCloseTo(1, 5);
  });

  it('show only the upper water along a bank both reach', () => {
    // Two rectangles with one top edge and one bottom edge, overlapping from 8 to 14.
    const { weights, at } = bodyOf(water('pool', rect(0, 0, 14, 10)), water('pond', rect(8, 0, 20, 10)));
    for (const y of [0.03, 0.4, 5, 9.6, 9.97]) for (const x of [9, 11, 13, 14, 15, 19]) expect(at(weights[0], x, y), `${x},${y}`).toBeCloseTo(1, 5);
  });
});

describe('see-through water over water', () => {
  it('is the same water: the lone colour at every spot of the full-strength one, its edge included, paler outside it', () => {
    const under = rect(0, 0, 10, 10);
    const { multiply, paint, sum, inside, wet, grid } = bodyOf(water('pool', under), water('pool', rect(6, 3, 16, 7), { opacity: 0.5 }));
    const full = lone('pool', 0.5);
    const own = inside([under]);
    for (let k = 0; k < own.length; k++) {
      if (!own[k]) continue;
      expect(sum[k]).toBeCloseTo(1, 5);
    }
    const painted = inside([under], paint.grid);
    for (let k = 0; k < painted.length; k++) if (painted[k] && texel(multiply, k).some((c, i) => c !== full[i])) expect.fail(`texel ${k} is ${texel(multiply, k)}, not ${full}`);
    // Past the band outside the lower water: half as strong.
    for (let k = 0; k < wet.length; k++) if (wet[k] && grid.x + ((k % grid.width) + 0.5) / grid.res > 10 + JOIN_FADE / 2 + 0.1) expect(sum[k]).toBeCloseTo(0.5, 5);
  });

  it('eases to its own strength outside the lower one, and a soft one eases to nothing', () => {
    const half = bodyOf(water('pool', rect(0, 0, 10, 10)), water('pool', rect(6, 3, 16, 7), { opacity: 0.5 }));
    const run = along((x) => half.at(half.sum, x, 5), 9.5, 11.5);
    for (let i = 1; i < run.length; i++) expect(Math.abs(run[i] - run[i - 1])).toBeLessThan(0.05);
    const soft = bodyOf(water('pool', rect(0, 0, 10, 10)), water('pool', rect(6, 3, 16, 7), { soft: 1 }));
    expect(soft.at(soft.sum, 6.5, 5)).toBeCloseTo(1, 5);
    expect(soft.at(soft.sum, 15.98, 5)).toBeLessThan(0.15);
  });
});

describe('the colours of a mixed body', () => {
  it('are the lone water’s where two of one look lie at one depth, mid-joint too, and the mean of two looks on an overlap’s edge', () => {
    const same = bodyOf(water('sea', rect(0, 0, 10, 10)), water('sea', rect(10, 0, 20, 10)));
    const sea = lone('sea', 0.5);
    const painted = same.inside(same.edge, same.paint.grid);
    for (let k = 0; k < painted.length; k++) if (painted[k] && texel(same.multiply, k).some((c, i) => c !== sea[i])) expect.fail(`texel ${k}`);

    const two = bodyOf(water('pool', rect(0, 0, 10, 10)), water('swamp', rect(6, 0, 16, 10)));
    const [a, b] = [lone('pool', 0.5), lone('swamp', 0.5)];
    for (let c = 0; c < 3; c++) {
      const channel = Float32Array.from({ length: two.multiply.length / 4 }, (_, k) => two.multiply[k * 4 + c]);
      expect(Math.abs(sampleRamp({ grid: two.paint.grid, alpha: channel }, 6, 5) - (a[c] + b[c]) / 2)).toBeLessThan(3);
    }
  });

  it('ease a sunk water’s depth into the one beside it', () => {
    const { field, at } = bodyOf(water('pool', rect(0, 0, 10, 10)), water('pool', rect(10, 0, 20, 10), { height: -1 }));
    expect(at(field.depth, 9, 5)).toBeCloseTo(0.5, 5);
    expect(at(field.depth, 12, 5)).toBeCloseTo(1.5, 5);
    const run = along((x) => at(field.depth, x, 5), 9.5, 11.5);
    for (let i = 1; i < run.length; i++) expect(run[i] - run[i - 1]).toBeLessThan(1.5 / DEPTH_EASE / 32 + 0.03);
  });

  it('ease a dark rim out along the bank into water with none, and lay waters of one net as one', () => {
    const { rim, nets, grid } = bodyOf(water('pool', rect(0, 0, 10, 10)), water('pond', rect(10, 0, 20, 10)));
    const shade = Float32Array.from({ length: grid.width * grid.height }, (_, k) => rim[k * 4 + 3] / 255);
    const bank = (x: number) => sampleRamp({ grid, alpha: shade }, x, 0.05);
    expect(bank(5)).toBeGreaterThan(0.45);
    expect(bank(15)).toBe(0);
    const run = along(bank, 8, 12);
    for (let i = 1; i < run.length; i++) expect(run[i]).toBeLessThanOrEqual(run[i - 1] + 1 / 255);
    expect(nets).toHaveLength(2);
    const retinted = water('pool', rect(10, 0, 20, 10), { clearWater: { tint: '#336699' } });
    expect(bodyOf(water('pool', rect(0, 0, 10, 10)), retinted).nets).toHaveLength(1);
  });

  it('are the same painted on every other texel, as on all of them, across joints and a step in depth', () => {
    const { field, weights, paint, multiply, multiplyOn, grid, wet } = bodyOf(water('pool', rect(0, 0, 14, 20)), water('pond', rect(8, 0, 20, 14), { height: -1 }), water('swamp', rect(6, 6, 20, 20)));
    expect(paint.grid.res).toBe(grid.res / 2);
    const all = multiplyOn({ grid, depth: field.depth, weights });
    let most = 0;
    let [off, of] = [0, 0];
    for (let c = 0; c < 3; c++) {
      const half = Float32Array.from({ length: multiply.length / 4 }, (_, k) => multiply[k * 4 + c]);
      for (let k = 0; k < wet.length; k++) {
        if (!wet[k]) continue;
        const x = grid.x + ((k % grid.width) + 0.5) / grid.res;
        const y = grid.y + (Math.floor(k / grid.width) + 0.5) / grid.res;
        const by = Math.abs(sampleRamp({ grid: paint.grid, alpha: half }, x, y) - all[k * 4 + c]);
        most = Math.max(most, by);
        of++;
        if (by >= 2) off++;
      }
    }
    // Of 255: under 2 but for a few texels in the inner corner of a step in depth.
    expect(off / of).toBeLessThan(0.0005);
    expect(most).toBeLessThan(5);
  });
});

const draw = (...children: ShapeChild[]): Container => {
  const host = new Container();
  drawLayerWater(host, layerOf(children), new Set());
  return host;
};
const labels = (host: Container) => host.children.map((c) => c.label.replace(/-w\d.*/, ''));
function sprites(c: Container): Sprite[] {
  return c.children.flatMap((ch) => [...(ch instanceof Sprite ? [ch] : []), ...sprites(ch as Container)]);
}

describe('what is drawn', () => {
  const a = rect(0, 0, 10, 10);
  const b = rect(8, 0, 18, 10);

  it('is one surface for a body of two looks, strengths or depths, and each water’s own for one look at one depth or a water alone', () => {
    expect(labels(draw(water('pool', a), water('pool', b)))).toEqual(['water', 'water']);
    expect(labels(draw(water('pool', a)))).toEqual(['water']);
    expect(labels(draw(water('pool', a), water('pond', rect(20, 0, 30, 10))))).toEqual(['water', 'water']);
    for (const upper of [water('pond', b), water('pool', b, { opacity: 0.5 }), water('pool', b, { soft: 1 }), water('pool', b, { height: -1 })]) {
      const host = draw(water('pool', a, { shallowLine: true }), upper);
      expect(labels(host)).toEqual(['water-body', 'water', 'water']);
      const [surface, lower] = host.children as Container[];
      expect(surface.children.map((c) => c.label)).toEqual(expect.arrayContaining(['clear-water-tint', 'clear-water-rim', 'clear-water-lines']));
      expect(surface.children.find((c) => c.label === 'clear-water-tint')!.blendMode).toBe('multiply');
      expect(lower.children.map((c) => c.label)).toEqual(['clear-water-edge']);
    }
  });

  it('is cut hard with no GL', () => {
    setSoftPieceEngine(null);
    expect(labels(draw(water('pool', a), water('pond', b)))).toEqual(['water', 'water']);
    live();
  });

  it('colours nothing past a water’s outline where it is wet all over ground of two heights, alone and in a body', () => {
    const high = (ring: Polygon) => water('pool', ring, { clearWater: { ...presetLook('pool'), level: 1 } });
    for (const [children, x1] of [[[pit(rect(3, 3, 6, 6)), high(a)], 10], [[pit(rect(3, 3, 6, 6)), high(a), high(b)], 18]] as const) {
      const host = draw(...children);
      const tint = (host.children[0] as Container).children.find((c) => c.label === 'clear-water-tint') as Container;
      const [sprite] = sprites(tint);
      // The sprite's box reaches past the outline; its cut does not.
      expect(sprite.x).toBeLessThan(0);
      const cut = (sprite.parent!.mask as Graphics).getLocalBounds();
      expect([cut.minX, cut.minY, cut.maxX, cut.maxY]).toEqual([0, 0, x1, 10]);
    }
  });
});

describe('the work a mixed body adds', () => {
  it('is a field once, only the pictures a changed look or strength shows in, and nothing for a prop moved or a piece elsewhere', () => {
    const lower = water('pool', rect(0, 0, 10, 10));
    const upper = water('pond', rect(8, 0, 18, 10));
    const prop = { id: 'o1', childType: 'object', visible: true, x: 1, y: 1 } as unknown as ShapeChild;
    const count = () => [bodyFieldsBuilt(), depthFieldsMade(), bodyPicturesShaded()];
    const added = (...children: ShapeChild[]) => {
      const before = count();
      draw(...children);
      return count().map((n, i) => n - before[i]);
    };
    // Its colours, its rim and two nets of lines.
    expect(added(lower, upper, prop)).toEqual([1, 1, 4]);
    expect(added(lower, upper, { ...prop, x: 5 } as ShapeChild)).toEqual([0, 0, 0]);
    expect(added(lower, upper, prop, { ...pit(rect(40, 40, 50, 50)) })).toEqual([0, 0, 0]);
    // Colour, Clarity, rim, lines and strength: new piece objects, the same regions.
    for (const [cw, pictures] of [[{ clarity: 0.2 }, 1], [{ rimShade: 0.9 }, 1], [{ rimShade: 0.9, rimWidth: 2 }, 1], [{ lines: 0.6 }, 1], [{ tint: '#336699' }, 2]] as const) {
      draw(lower, upper);
      expect(added(lower, { ...upper, clearWater: { ...upper.clearWater!, ...cw } }), JSON.stringify(cw)).toEqual([0, 0, pictures]);
    }
    draw(lower, upper);
    expect(added(lower, { ...upper, opacity: 0.5 })).toEqual([0, 0, 4]);
    // An outline changed.
    expect(added(lower, { ...upper, contours: [rect(9, 0, 19, 10)] })).toEqual([1, 1, 4]);
  });

  it('writes a slider’s steps into the textures it has: none made, none let go, only the changed ones uploaded', () => {
    const lower = water('pool', rect(0, 0, 10, 10));
    const upper = water('pond', rect(8, 0, 18, 10));
    const host = new Container();
    const at = (clarity: number) => {
      drawLayerWater(host, layerOf([lower, { ...upper, clearWater: { ...upper.clearWater!, clarity } }]), new Set());
      return sprites(host.children[0] as Container).map((s) => s.texture);
    };
    const first = at(0.6);
    const uploads = first.map((texture) => vi.spyOn(texture.source, 'update'));
    const bytes = [...(first[1].source.resource as Uint8Array)];
    for (const clarity of [0.5, 0.4, 0.3]) expect(at(clarity)).toEqual(first);
    // The tint and the body colour (which this deep is all Clarity changes), and not the rim.
    expect(uploads.map((u) => u.mock.calls.length)).toEqual([3, 3, 0]);
    expect([...(first[1].source.resource as Uint8Array)]).not.toEqual(bytes);
    for (const texture of first) expect(texture.destroyed).toBe(false);
  });

  it('is none for one look at one depth, a water alone, or no water', () => {
    const before = [bodyFieldsBuilt(), bodyPicturesShaded()];
    draw(water('pool', rect(0, 0, 10, 10)), water('pool', rect(8, 0, 18, 10)));
    draw(water('pond', rect(0, 0, 10, 10)));
    draw(pit(rect(0, 0, 10, 10)));
    expect([bodyFieldsBuilt(), bodyPicturesShaded()]).toEqual(before);
  });
});
