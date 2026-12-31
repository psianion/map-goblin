// Clear water and step rings as drawn (clearWaterRenderer.ts, stepRingsRenderer.ts): clear water
// lies in the water sublayer, not the floor stack, and is wet where the ground under it lies
// below its level (shared/clearWater.ts): there it tints in multiply blend, with its rim, its
// lines and a shore only when one is stored; what stands at or above the level stays dry. Steps
// are rings inset into any floor piece. And the work neither may add: a map with neither makes
// no texture, no depth field and no rings, and the line texture is made once per size, softness
// and seed.
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { BufferImageSource, Container, Graphics, Sprite, Texture, TilingSprite } from 'pixi.js';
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
          wild_dirt_8x8_floor_A: { type: 'floor', material: 'wild_dirt', gridSize: '8x8', set: 'GG_Wild_Ground', tags: ['outdoor', 'dirt'] },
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

import type { DungeonLayer, DungeonStyle, PlateauChild, ShapeChild } from '../store/types';
import type { Polygon } from '../types/geometry';
import { drawPiece, type PieceCtx } from './pieceRenderer';
import { depthFieldsMade, drawLayerWater, lineTexturesMade } from './clearWaterRenderer';
import { ringSetsBuilt, stepRingsOf } from './stepRingsRenderer';
import { patchArea } from '../shared/materialPatch';
import { clearWaterLook, clearWaterPropTint, clearWatersOf, clearWaterWetAt, PLAIN_DEPTH, waterBodies, waterGround, waterGroupingsMade, waterMultiplyColor, waterShader } from '../shared/clearWater';
import { clipper2Engine, setClipperModule } from '../geometry/Clipper2Engine';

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
const layerOf = (children: (ShapeChild | PlateauChild)[]): DungeonLayer =>
  ({ id: 'l1', type: 'dungeon', children, standaloneWalls: [], mergedFloor: null, style }) as unknown as DungeonLayer;
const plateau = (id: string, ring: Polygon, height: number): PlateauChild =>
  ({ id, name: id, childType: 'plateau', visible: true, contours: [ring], height, edge: 'slope' }) as PlateauChild;
const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Draws `shapes` in order into one host, as the floor stack does; the host. */
function drawAll(...shapes: ShapeChild[]): Container {
  const into = new Container();
  const ctx: PieceCtx = { layer: layerOf(shapes), style, floorFallback: undefined, bleedOf: () => 0, unionFilled: false, soft: new Set() };
  for (const s of shapes) drawPiece(into, s, ctx);
  return into;
}

/** Draws a layer's water as its water sublayer holds it; the sublayer. */
function drawWater(...children: (ShapeChild | PlateauChild)[]): Container {
  const host = new Container();
  drawLayerWater(host, layerOf(children), new Set());
  return host;
}

/** The first water piece drawn, as its container. */
const draw = (...children: (ShapeChild | PlateauChild)[]): Container => drawWater(...children).children[0] as Container;
const labelled = (c: Container, label: string) => c.children.filter((ch) => ch.label === label) as Container[];

/** Every node under `c` that is an instance of `kind`. */
function under<T>(c: Container, kind: new (...args: never[]) => T): T[] {
  const out: T[] = [];
  const walk = (n: Container) => {
    if (n instanceof kind) out.push(n as T);
    for (const ch of n.children) walk(ch as Container);
  };
  walk(c);
  return out;
}

describe('clear water', () => {
  it('draws its tint in multiply blend where it is wet, then its rim and its lines, and no shore unless one is stored', () => {
    const drawn = draw(pool());
    expect(drawn.children.map((ch) => ch.label)).toEqual(['clear-water-tint', 'clear-water-rim', 'clear-water-lines']);
    const [tint] = labelled(drawn, 'clear-water-tint');
    expect(tint.blendMode).toBe('multiply');
    expect(tint.children[0]).toBeInstanceOf(Graphics);
    const [lines] = labelled(drawn, 'clear-water-lines');
    expect(lines.blendMode).toBe('screen');
    expect(lines.children.some((ch) => (ch as Container).children.some((g) => g instanceof TilingSprite))).toBe(true);
    expect(labelled(drawn, 'material-shore')).toHaveLength(0);
  });

  it('draws the flat pool of old: half a square deep at Clarity 1 is the plain multiply and no body colour', () => {
    const look = clearWaterLook({ tint: '#4DBDFF', depth: 0.7 });
    const s = [0, 0, 0, 0, 0, 0, 0];
    waterShader(look)(PLAIN_DEPTH, s);
    const plain = waterMultiplyColor(look);
    expect(s.slice(0, 3).map((c) => Math.round(255 * c))).toEqual([(plain >> 16) & 255, (plain >> 8) & 255, plain & 255]);
    expect(s[6]).toBe(0);
    expect(drawWater(pool({ depth: 0.7 })).children[0].children.map((ch) => ch.label)).not.toContain('clear-water-body');
  });

  it('takes a stronger tint and, as Clarity drops, more body colour the deeper it is', () => {
    const at = (clarity: number, depth: number) => {
      const s = [0, 0, 0, 0, 0, 0, 0];
      waterShader(clearWaterLook({ tint: '#4DBDFF', clarity }))(depth, s);
      return s;
    };
    expect(at(1, 2)[0]).toBeLessThan(at(1, 1)[0]);
    expect(at(1, 2)[6]).toBeGreaterThan(at(1, 1)[6]);
    expect(at(0.2, 2)[6]).toBeGreaterThan(at(1, 2)[6]);
    // Below Clarity 1 a small wash lies over even the shallowest water.
    expect(at(0.5, PLAIN_DEPTH)[6]).toBeGreaterThan(0);
    expect(at(0.5, PLAIN_DEPTH)[6]).toBeLessThan(0.1);
  });

  it('takes the tint toward white as the depth goes, and scales all of it by the piece’s opacity', () => {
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

  it('draws its stored shore on the land side with a waterline, and the shallow line when asked', () => {
    const drawn = draw(pool({}, { shore: 'default', shallowLine: true }));
    expect(drawn.children.map((ch) => ch.label)).toEqual(['material-shore', 'clear-water-tint', 'clear-water-rim', 'clear-water-lines', 'material-shallow-line', 'material-waterline']);
    expect(labelled(draw(pool({}, { shore: 'none' })), 'material-shore')).toHaveLength(0);
  });

  it('is not drawn in the floor stack: what lies over it there is under it on screen', () => {
    const floor = piece({ textureId: STONE });
    const water = pool();
    const host = drawAll(floor, water);
    expect(host.children.map((ch) => ch.label)).toEqual([`piece-${floor.id}`]);
  });
});

describe('where clear water is wet', () => {
  const pit = (h: number, ring = rect(3, 3, 7, 7)) => piece({ ground: true, textureId: STONE, height: h, contours: [ring] });

  it('fills flat ground half a square deep, and follows its own Height: a piece of -1 is its own sunk bed', () => {
    const flat = pool();
    expect(waterGround(layerOf([flat]), flat)).toMatchObject({ level: 0.5, depth: 0.5 });
    const sunk = pool({}, { height: -1 });
    expect(waterGround(layerOf([sunk]), sunk)).toMatchObject({ level: -0.5, depth: 0.5 });
    const set = pool({ level: 2 });
    expect(waterGround(layerOf([set]), set)).toMatchObject({ level: 2, depth: 2 });
  });

  it('leaves an island in it dry without rising to it, the order of the pieces aside', () => {
    const water = pool();
    const island = pit(1);
    // The island stacked under the water in the list is as dry as one over it.
    for (const children of [[island, water], [water, island]]) {
      const ground = waterGround(layerOf(children), water);
      expect(ground.level).toBe(0.5);
      expect(ground.depth).toBe(0.5);
      expect(patchArea(ground.wet)).toBeCloseTo(100 - 16, 6);
    }
  });

  it('fills a pit to the lowest ground on its own edge: a raised patch in it or a ledge across its edge does not lift it', () => {
    const water = pool();
    const hole = pit(-1);
    const patch = pit(0.5, rect(1, 1, 2, 2));
    const ledge = pit(1, rect(8, 4, 12, 6));
    const ground = waterGround(layerOf([hole, patch, ledge, water]), water);
    expect(ground.level).toBe(0);
    expect(patchArea(ground.wet)).toBeCloseTo(16, 6);
  });

  it('is wet only in a pit when its level is the floor’s, and over the floor too when it is set higher', () => {
    const water = pool();
    const hole = pit(-1);
    const auto = waterGround(layerOf([hole, water]), water);
    expect(auto.level).toBe(0);
    expect(patchArea(auto.wet)).toBeCloseTo(16, 6);
    const high = pool({ level: 0.5 });
    const over = waterGround(layerOf([hole, high]), high);
    expect(over.wet).toBe(over.outline);
    expect(over.depth).toBeNull();
  });

  it('reads the Elevation’s pits: a slope basin one level down with a deeper hollow in it', () => {
    const water = pool();
    const layer = layerOf([plateau('a', rect(1, 1, 9, 9), -1), plateau('b', rect(3, 3, 7, 7), -2), water]);
    const ground = waterGround(layer, water);
    expect(ground.level).toBe(0);
    expect(patchArea(ground.wet)).toBeCloseTo(64, 4);
    expect(ground.depth).toBeNull();
  });

  it('draws water of several depths from its depth field, cut to where it is wet', () => {
    const water = pool();
    const drawn = draw(pit(-1), water, pit(-2, rect(4, 4, 6, 6)));
    const [tint] = labelled(drawn, 'clear-water-tint');
    expect(under(tint, Sprite)).toHaveLength(1);
    expect(under(labelled(drawn, 'clear-water-body')[0], Sprite)).toHaveLength(1);
    // The pit is wet, the floor round it dry: both sprites are cut to it.
    expect(tint.children[0].mask).toBeInstanceOf(Graphics);
  });

  it('draws nothing where it is dry throughout', () => {
    const water = pool({ level: -1 });
    expect(draw(water).children).toHaveLength(0);
  });

  it('keeps out of range values to their range on load, and a broken level back to automatic', () => {
    expect(clearWaterLook({ tint: '#4DBDFF', clarity: 3, level: 40 })).toMatchObject({ clarity: 1, level: 10 });
    expect(clearWaterLook({ tint: '#4DBDFF', level: Number.NaN }).level).toBeUndefined();
  });
});

describe('props under clear water', () => {
  it('take the water’s colour at their own spot’s depth, and none where it is dry', () => {
    const water = pool();
    const island = pit(1);
    const layer = layerOf([water, island]);
    const waters = clearWatersOf(layer.children);
    // On the island, at the level: dry.
    expect(clearWaterPropTint('#ffffff', layer, waters, 5, 5)).toBeNull();
    // Off the island, a square deep.
    const wet = clearWaterPropTint('#ffffff', layer, waters, 1, 1);
    expect(wet).not.toBeNull();
    expect(wet).not.toBe('#ffffff');
    // Past the water's outline: none.
    expect(clearWaterPropTint('#ffffff', layer, waters, 20, 20)).toBeNull();
  });

  function pit(h: number) {
    return piece({ ground: true, textureId: STONE, height: h, contours: [rect(3, 3, 7, 7)] });
  }
});

describe('waters that touch', () => {
  /** A pool over a rectangle. */
  const at = (ring: Polygon, extra: Partial<ShapeChild> = {}, cw: Partial<NonNullable<ShapeChild['clearWater']>> = {}) => pool(cw, { contours: [ring], ...extra });
  const levels = (children: (ShapeChild | PlateauChild)[], ...waters: ShapeChild[]) => waters.map((w) => waterGround(layerOf(children), w).level);
  /** The waters drawn as part of a body of several. */
  const joined = (...children: ShapeChild[]) => [...waterBodies(layerOf(children)).keys()];
  /** How many waters tint a point. */
  const tintsAt = (host: Container, x: number, y: number) =>
    host.children.filter((p) => under(labelled(p as Container, 'clear-water-tint')[0], Graphics).some((g) => g.containsPoint({ x, y } as never))).length;

  it('are one body when they overlap or share an edge, directly or through another; not apart, nor met at a corner', () => {
    const a = at(rect(0, 0, 10, 10));
    const overlaps = at(rect(8, 0, 18, 10));
    const shares = at(rect(10, 0, 20, 10));
    const apart = at(rect(12, 0, 20, 10));
    const corner = at(rect(10, 10, 20, 20));
    expect(joined(a, overlaps)).toHaveLength(2);
    expect(joined(a, shares)).toHaveLength(2);
    expect(joined(a, apart)).toHaveLength(0);
    expect(joined(a, corner)).toHaveLength(0);
    // Boxes that meet while the outlines do not.
    expect(joined(at([[0, 0], [10, 0], [0, 10]]), at([[10, 3], [10, 10], [3, 10]]))).toHaveLength(0);

    const chain = [a, at(rect(9, 0, 15, 10)), at(rect(14, 0, 20, 10))];
    const parts = waterBodies(layerOf(chain));
    expect(parts.size).toBe(3);
    const [edge] = [...parts.values()].map((p) => p.edge);
    for (const p of parts.values()) expect(p.edge).toBe(edge);
    expect(patchArea(edge)).toBeCloseTo(200, 6);
  });

  it.each([
    ['sharing an edge', rect(10, 0, 20, 10)],
    ['partly overlapping', rect(8, 0, 18, 10)],
    ['wholly inside', rect(3, 3, 7, 7)],
  ])('stand at the highest surface of their Heights: a piece of -1 %s one of 0 is the same water, 1.5 deep', (_, ring) => {
    const flat = at(rect(0, 0, 10, 10));
    const sunk = at(ring, { height: -1 });
    for (const children of [[flat, sunk], [sunk, flat]]) {
      expect(levels(children, flat, sunk)).toEqual([0.5, 0.5]);
      const layer = layerOf(children);
      expect(waterGround(layer, sunk).depth).toBe(1.5);
      // The flat one is wet all over, the sunk part under it too.
      expect(waterGround(layer, flat).wet).toBe(waterGround(layer, flat).outline);
      expect(waterBodies(layer).size).toBe(2);
      expect(clearWaterWetAt(layer, flat, 1, 1)).toBe(true);
      expect(clearWaterPropTint('#ffffff', layer, clearWatersOf(children), 5, 5)).not.toBeNull();
    }
  });

  it('still count the Height of what is no water: a pit under one of them fills to its edge as before', () => {
    const pit = piece({ ground: true, textureId: STONE, height: -1, contours: [rect(3, 3, 7, 7)] });
    const a = at(rect(0, 0, 10, 10));
    const b = at(rect(2, 2, 8, 8));
    // Each fills the pit to the floor round it.
    expect(levels([pit, a, b], a, b)).toEqual([0, 0]);
  });

  it('take the one level set by hand among them; two different ones stay two bodies', () => {
    const set = at(rect(0, 0, 10, 10), {}, { level: 2 });
    const auto = at(rect(8, 0, 18, 10));
    const far = at(rect(16, 0, 26, 10), { height: -1 });
    expect(levels([set, auto, far], set, auto, far)).toEqual([2, 2, 2]);

    const other = at(rect(8, 0, 18, 10), {}, { level: 1 });
    expect(levels([set, other], set, other)).toEqual([2, 1]);
    expect(joined(set, other)).toHaveLength(0);
    // Automatic water between the two keeps its own.
    const between = at(rect(4, 8, 14, 18));
    expect(levels([set, other, between], set, other, between)).toEqual([2, 1, 0.5]);
  });

  it('tint no spot twice, and a soft or see-through one on top is not cut out of the one under it', () => {
    const a = at(rect(0, 0, 10, 10));
    const b = at(rect(8, 0, 18, 10));
    const host = drawWater(a, b);
    for (const [x, n] of [[4, 1], [9, 1], [14, 1], [20, 0]]) expect(tintsAt(host, x, 5), `at ${x}`).toBe(n);
    for (const extra of [{ soft: 1 }, { opacity: 0.5 }, { fades: [{ rings: [rect(9, 1, 10, 2)], feather: 0, strength: 0.5 }] as unknown as ShapeChild['fades'] }]) {
      const over = { ...b, ...extra };
      const under = waterBodies(layerOf([a, over])).get(a)!;
      expect(patchArea(under.shown)).toBeCloseTo(100, 6);
    }
    expect(tintsAt(drawWater(a, { ...b, opacity: 0.5 }), 9, 5)).toBe(2);
  });

  it('lay one net of lines over a spot: the lower one’s are cut to where it shows', () => {
    const a = at(rect(0, 0, 10, 10));
    const b = at(rect(8, 0, 18, 10));
    const [lower, upper] = drawWater(a, b).children as Container[];
    const cutOf = (p: Container) => {
      const [cut] = under(labelled(p, 'clear-water-lines')[0], Graphics).map((g) => g.getLocalBounds());
      return [cut.minX, cut.maxX];
    };
    expect(cutOf(lower)).toEqual([0, 8]);
    expect(cutOf(upper)).toEqual([8, 18]);
  });

  it('draw nothing of one wholly under the others but its shore', () => {
    const small = at(rect(2, 2, 4, 4), { shallowLine: true });
    const [covered] = drawWater(small, at(rect(0, 0, 10, 10))).children as Container[];
    expect(covered.children.map((c) => c.label)).toEqual(['clear-water-tint']);
    expect(labelled(covered, 'clear-water-tint')[0].children).toHaveLength(0);
  });

  it('run the rim, the shallow line and the waterline along the whole body’s edge, each cut to where its own water shows', () => {
    const a = at(rect(0, 0, 10, 10), { shore: 'default', shallowLine: true });
    const b = at(rect(8, 0, 18, 10), { shore: 'default', shallowLine: true });
    const host = drawWater(a, b);
    const shows = [[0, 8], [8, 18]];
    host.children.forEach((p, i) => {
      const [rim] = labelled(p as Container, 'clear-water-rim');
      // One field over both waters, not one round each.
      const [ramp] = under(rim, Sprite);
      expect(ramp.x).toBeLessThan(0);
      expect(ramp.x + ramp.width).toBeGreaterThan(18);
      const [edge] = labelled(p as Container, 'clear-water-edge');
      const along = (edge.children[0] as Container).children;
      expect(along.map((c) => c.label)).toEqual(['material-shallow-line', 'material-waterline']);
      expect(along[1].getLocalBounds().minX).toBeCloseTo(0, 1);
      expect(along[1].getLocalBounds().maxX).toBeCloseTo(18, 1);
      const cut = (edge.mask as Graphics).getLocalBounds();
      expect(cut.minX).toBeCloseTo(shows[i][0], 0);
      expect(cut.maxX).toBeCloseTo(shows[i][1], 0);
    });
  });

  it('draw exactly as before where a water touches no other', () => {
    const alone = at(rect(0, 0, 10, 10), { shore: 'default', shallowLine: true });
    const beside = at(rect(20, 0, 30, 10));
    const [drawn] = drawWater(alone, beside).children as Container[];
    expect(drawn.children.map((ch) => ch.label)).toEqual(['material-shore', 'clear-water-tint', 'clear-water-rim', 'clear-water-lines', 'material-shallow-line', 'material-waterline']);
    const ground = waterGround(layerOf([alone]), alone);
    expect(waterGround(layerOf([alone, beside]), alone)).toBe(ground);
    expect(ground.wet).toBe(ground.outline);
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
    const drawn = drawAll(piece({ ground: true, textureId: STONE, steps: { count: 2, width: 1 } })).children[0] as Container;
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
  it('is none for a map with neither: no line texture made, no depth field, no rings worked out, nothing in the water sublayer', () => {
    const textures = lineTexturesMade();
    const rings = ringSetsBuilt();
    const fields = depthFieldsMade();
    const shapes = [piece({ textureId: STONE }), piece({ ground: true, textureId: STONE, height: -1 }), piece({ ground: true, textureId: WATER })];
    drawAll(...shapes);
    expect(drawWater(...shapes).children).toHaveLength(0);
    expect(lineTexturesMade()).toBe(textures);
    expect(ringSetsBuilt()).toBe(rings);
    expect(depthFieldsMade()).toBe(fields);
  });

  it('works out a depth field once per water and ground, and not again for a change of its colour or lines', () => {
    const water = pool();
    const hole = piece({ ground: true, textureId: STONE, height: -1, contours: [rect(3, 3, 7, 7)] });
    const high = { ...water, clearWater: { ...water.clearWater!, level: 0.5 } };
    const before = depthFieldsMade();
    drawWater(hole, high);
    drawWater(hole, high);
    expect(depthFieldsMade() - before).toBe(1);
    // A new piece object (immer's, on any edit) with a new colour and lines: the same ground.
    drawWater(hole, { ...high, clearWater: { ...high.clearWater, tint: '#336699', lines: 0.5, clarity: 0.3 } });
    expect(depthFieldsMade() - before).toBe(1);
    // The ground under it moved.
    drawWater({ ...hole, height: -2 }, high);
    expect(depthFieldsMade() - before).toBe(2);
  });

  it('groups the waters once, and not again for a prop moved, a colour, a Height or a level changed; a map with no water never does', () => {
    const before = waterGroupingsMade();
    drawWater(piece({ textureId: STONE }), piece({ ground: true, textureId: STONE }));
    drawWater(pool());
    expect(waterGroupingsMade()).toBe(before);

    const a = pool({}, { contours: [rect(0, 0, 10, 10)] });
    const b = pool({}, { contours: [rect(8, 0, 18, 10)] });
    const prop = { id: 'o1', childType: 'object', visible: true, x: 1, y: 1 } as unknown as ShapeChild;
    drawWater(a, b, prop);
    const parts = waterBodies(layerOf([a, b, prop]));
    const calls = (['union', 'difference', 'intersection'] as const).map((k) => vi.spyOn(clipper2Engine, k));
    const inflate = vi.spyOn(clipper2Engine, 'inflate');
    // New arrays and new piece objects, as any edit hands out: a prop moved, a colour changed.
    const recoloured = { ...b, clearWater: { ...b.clearWater!, tint: '#336699', lines: 0.5 } };
    const again = waterBodies(layerOf([a, recoloured, { ...prop, x: 5 } as ShapeChild]));
    expect(waterGroupingsMade() - before).toBe(1);
    for (const c of [...calls, inflate]) {
      expect(c).not.toHaveBeenCalled();
      c.mockRestore();
    }
    // The same arrays: the rim's ramp and the cuts are kept with them.
    expect(again.get(a)!.edge).toBe(parts.get(a)!.edge);
    expect(again.get(a)!.shown).toBe(parts.get(a)!.shown);
    drawWater(a, { ...b, height: -1 });
    drawWater(a, { ...b, clearWater: { ...b.clearWater!, level: 2 } });
    expect(waterGroupingsMade() - before).toBe(1);
    // An outline changed.
    drawWater(a, { ...b, contours: [rect(9, 0, 19, 10)] });
    expect(waterGroupingsMade() - before).toBe(2);
  });

  it('makes one line texture per size, softness and seed, and none for a change of tint, depth, rim or strength', () => {
    const before = lineTexturesMade();
    drawWater(pool({ lineSeed: 101 }), pool({ lineSeed: 101 }));
    expect(lineTexturesMade() - before).toBe(1);
    drawWater(pool({ lineSeed: 101, tint: '#2080c0', depth: 0.4, rimShade: 0.9, rimWidth: 1.5, lines: 0.7, clarity: 0.4 }));
    expect(lineTexturesMade() - before).toBe(1);
    drawWater(pool({ lineSeed: 102 }), pool({ lineSeed: 101, lineSize: 3 }, { contours: [rect(20, 0, 30, 10)] }), pool({ lineSeed: 101, lineSoftness: 0.2 }, { contours: [rect(40, 0, 50, 10)] }));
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
