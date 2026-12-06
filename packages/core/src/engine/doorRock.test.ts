// The rock closing in on a door across a cave passage (doorRock.ts): laid from each wall line the
// door's piece meets to the door's gap edge with that wall's own kit, drawn under the passage's
// rock and clipped at the wall line, blocking nothing.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../assets/textureLoader', async (importOriginal) => {
  const { Texture, TextureSource } = await import('pixi.js');
  const loaded = new Texture({ source: new TextureSource({ width: 200, height: 200 }) });
  const actual = await importOriginal<typeof import('../assets/textureLoader')>();
  return { ...actual, resolveTexture: () => loaded, load: () => Promise.resolve(loaded) };
});
// Counted, so a layer with no door on its own piece can be shown to do no added work.
vi.mock('./lighting/raycaster', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lighting/raycaster')>();
  return { ...actual, blockingLinesOf: vi.fn(actual.blockingLinesOf) };
});
vi.mock('./caveBandRenderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./caveBandRenderer')>();
  return { ...actual, layBandChain: vi.fn(actual.layBandChain) };
});

import { Container } from 'pixi.js';
import type { MainModule } from 'clipper2-wasm/dist/clipper2z';
import { setClipperModule } from '../geometry/Clipper2Engine';
import { resetAssetPackManager, seedPack, seedTestWallSets } from '../testing/seedCatalog';
import { layBandChain, seatLine } from './caveBandRenderer';
import { blockingLinesOf, extractMoveSegments } from './lighting/raycaster';
import { rebuildDungeonLayer } from './floorWallRenderer';
import { computeMergedFloor } from './mergedFloor';
import { CLOSING_ROCK, closingRocks, closingShadow, type ClosingRock } from './doorRock';
import { resolveDoors, resolveWalls } from '../shared/wallResolve';
import type { LayerEntry } from './sceneGraph';
import type { BandMeasure, ManifestEntry } from './packManifest';
import { useStore } from '../store/store';
import type { DoorChild, DungeonLayer, RockLine, ShapeChild, WallSegment } from '../store/types';

beforeAll(async () => {
  const { readFileSync } = await import('node:fs' as string);
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = readFileSync(createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  const clipper: MainModule = await mod.default({ wasmBinary });
  setClipperModule(clipper);
}, 30_000);

const SET = 'Test_Kit';
const STONE = 'GG_Test';

function entry(material: string, gridSize: string, band: BandMeasure): ManifestEntry {
  return { type: 'object', material, gridSize, pieceType: 'object', variant: 'A', set: SET, tags: [], band };
}

/** The kit's floor shadow, so the closing rock casts one. */
const SHADOW = { shadowReach: 0.4, shadowStrength: 0.6 };

function seedKits(): void {
  seedTestWallSets([STONE]);
  seedPack('test-pack', {
    run_2x2_A: entry('run', '2x2', { joints: [[-0.065, 0.983], [-0.065, -0.988]], turnDeg: 0, ...SHADOW }),
    run_2x4_A: entry('run', '2x4', { joints: [[-0.065, 1.983], [-0.065, -1.988]], turnDeg: 0, ...SHADOW }),
    turn_in_2x2_A: entry('turn_in', '2x2', { joints: [[-0.506, 0.983], [0.983, -0.506]], turnDeg: 90, ...SHADOW }),
    turn_out_2x2_A: entry('turn_out', '2x2', { joints: [[-0.025, 0.983], [-0.988, 0.02]], turnDeg: -90, ...SHADOW }),
    tip_1x2_A: entry('tip', '1x2', { joints: [[0, 0.98], [0, 0]], turnDeg: 0, end: true, ...SHADOW }),
  });
}

function makeEntry(id: string): LayerEntry {
  const sublayers = Object.fromEntries(
    ['ground', 'floor', 'materials', 'water', 'paths', 'plateauTops', 'plateauEdges', 'shadows', 'grid', 'walls', 'wallMarks', 'doors', 'objects', 'imageGrid', 'labels'].map((k) => [k, new Container()]),
  );
  return { id, type: 'dungeon', container: new Container(), sublayers, renderTexture: null, textureSprite: null, dirtyFlag: false } as unknown as LayerEntry;
}

type Pt = [number, number];
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const floor = (id: string, ring: Pt[], styleOverrides: Record<string, unknown>): ShapeChild =>
  ({ id, name: id, childType: 'shape', shapeType: 'rectangle', visible: true, locked: false, contours: [ring], roughnessEnabled: false, styleOverrides }) as unknown as ShapeChild;
const piece = (id: string, points: Pt[], extra: Partial<WallSegment> = {}): WallSegment => ({ id, points, wallType: 'normal', direction: 'both', color: '#000000', roughness: 0, ...extra });
const door = (id: string, wallId: string, position: Pt, width: number, extra: Partial<DoorChild> = {}): DoorChild =>
  ({ id, name: id, childType: 'door', visible: true, wallId, position, angle: Math.PI / 2, width, style: 'double', state: 'closed', isSecret: false, freestanding: true, ...extra }) as DoorChild;

const dungeon = (): DungeonLayer => useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;

/**
 * Double 4's layout: two stone rooms joined by a passage of the kit from x 10 to 20 whose walls
 * are y = 5 and y = 7, drawn edge by edge, its rock's faces about a quarter cell in from them.
 * The doors and pieces given stand in it; the passage's rock is laid at `width`.
 */
function setUp(doors: DoorChild[], pieces: WallSegment[], width = 0.5): DungeonLayer {
  useStore.setState((s) => {
    const l = s.layers.find((la) => la.id === dungeon().id) as DungeonLayer;
    l.children = [floor('room-a', rect(0, 0, 10, 12), { wallTextureSetId: STONE }), floor('passage', rect(10, 5, 20, 7), { wallTextureSetId: SET, wallWidth: width }), floor('room-b', rect(20, 0, 30, 12), { wallTextureSetId: STONE }), ...doors];
    l.standaloneWalls = pieces;
    l.mergedFloor = null;
    l.style = { ...l.style, wallTextureSetId: STONE, wallWidth: 0.5 };
    delete l.rockLines;
  });
  useStore.setState((s) => {
    const l = s.layers.find((la) => la.id === dungeon().id) as DungeonLayer;
    l.mergedFloor = computeMergedFloor(l);
  });
  return dungeon();
}

/** Rebuilt twice, so the doors are drawn against the rock lines the first rebuild wrote. */
function rebuilt(entry = makeEntry(dungeon().id)): { layer: DungeonLayer; entry: LayerEntry; rocks: ClosingRock[] } {
  rebuildDungeonLayer(dungeon(), entry);
  rebuildDungeonLayer(dungeon(), entry);
  const layer = dungeon();
  return { layer, entry, rocks: closingRocks(layer, resolveDoors(layer, resolveWalls(layer))) };
}

/** Along the rock's line out from the door's centre: where its art starts and ends. */
const artSpan = (r: ClosingRock): [number, number] => {
  const s = seatLine(r.placed).map((p) => (p[0] - r.centre[0]) * r.out[0] + (p[1] - r.centre[1]) * r.out[1]);
  return [Math.min(...s), Math.max(...s)];
};

/** Across the rock's line: how far its seat lies to one side of the door's line, on average. */
const artSide = (r: ClosingRock): number => {
  const s = seatLine(r.placed).map((p) => (p[0] - r.centre[0]) * -r.out[1] + (p[1] - r.centre[1]) * r.out[0]);
  return s.reduce((x, y) => x + y, 0) / s.length;
};

/** Along the rock's line out from the door's centre: where what it keeps starts and ends. */
const keptSpan = (r: ClosingRock): [number, number] => {
  const s = r.keep.map((p) => (p[0] - r.centre[0]) * r.out[0] + (p[1] - r.centre[1]) * r.out[1]);
  return [Math.min(...s), Math.max(...s)];
};

/** Out along the rock's line from the door's centre: where it crosses the wall's own saved rock line (x = 15). */
function rockCentre(layer: DungeonLayer, r: ClosingRock): number {
  const y = r.centre[1] + r.out[1] * r.wallLine;
  const line = layer.rockLines!.find((l) => Math.abs(l.edge[0][1] - y) < 1e-6)!;
  let centre = NaN;
  for (const run of line.runs) for (let i = 0; i + 1 < run.length; i++) {
    const [a, b] = [run[i], run[i + 1]];
    if ((a[0] - 15) * (b[0] - 15) <= 0 && a[0] !== b[0]) centre = a[1] + ((15 - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
  }
  return (centre - r.centre[1]) * r.out[1];
}

/** The door's piece from (15, 5.53) to (15, 6.47): a 0.94 door, as Double 4. */
const D4 = (): [DoorChild, WallSegment] => [door('d4', 'p4', [15, 6], 0.94), piece('p4', [[15, 5.53], [15, 6.47]], { textureSetId: SET })];

describe('the rock closing in on a door across a cave passage', () => {
  beforeEach(() => {
    resetAssetPackManager();
    useStore.getState().resetToDefault();
    seedKits();
  });

  it('is laid on both sides, its rock’s centre on the door’s line, from inside the gap out under the wall’s rock, kept from the gap edge to that rock’s centre', () => {
    const [d, p] = D4();
    setUp([d], [p]);
    const { layer, rocks } = rebuilt();
    expect(rocks).toHaveLength(2);
    for (const r of rocks) {
      expect(r.setId).toBe(SET);
      expect(r.gapEdge).toBeCloseTo(0.47, 9);
      expect(r.wallLine).toBeCloseTo(1, 9);
      // Kept out to where the door's line crosses the wall's saved rock line.
      expect(r.reach).toBeCloseTo(rockCentre(layer, r), 9);
      expect(keptSpan(r)).toEqual([expect.closeTo(r.gapEdge, 9), expect.closeTo(r.reach, 9)]);
      const [near, far] = artSpan(r);
      expect(near).toBeLessThanOrEqual(r.gapEdge - r.across / 2 + 0.01);
      expect(far).toBeGreaterThanOrEqual(r.reach - 0.01);
      expect(Math.abs(artSide(r))).toBeLessThan(0.02);
    }
  });

  it.each([0.5, 1, 1.5])('covers the stretch from the wall rock’s face to the gap edge with its body, laid at width %s', (width) => {
    const [d, p] = D4();
    setUp([d], [p], width);
    const { layer, rocks } = rebuilt();
    expect(rocks).toHaveLength(2);
    for (const r of rocks) {
      const face = rockCentre(layer, r) - r.across / 2;
      const [near, far] = artSpan(r);
      expect(near).toBeLessThanOrEqual(Math.min(face, r.gapEdge));
      expect(far).toBeGreaterThanOrEqual(Math.max(face, r.gapEdge, r.reach - 0.01));
    }
  });

  it('reaches a rock line lying wholly out past its wall line, one lying in from it, and the wall line where none is crossed', () => {
    const [d, p] = D4();
    const line = (y: number, half: number, edgeY: number): RockLine => ({ edge: [[10, edgeY], [20, edgeY]], closed: false, runs: [[[10, y], [20, y]]], half });
    // North: rock 4.1 to 4.7, all of it out past the wall line y = 5. South: rock 6.5 to 6.9, in from y = 7.
    const lined = { ...setUp([d], [p]), rockLines: [line(4.4, 0.3, 5), line(6.7, 0.2, 7)] };
    const [north, south] = [...closingRocks(lined, resolveDoors(lined, resolveWalls(lined)))].sort((x, y) => x.out[1] - y.out[1]);
    expect(north.reach).toBeCloseTo(1.6, 9);
    expect(keptSpan(north)).toEqual([expect.closeTo(0.47, 9), expect.closeTo(1.6, 9)]);
    // Its body runs unbroken from inside the gap (y 5.53) to past the rock's centre (y 4.4): over the floor at 4.7 to 5.53.
    expect(artSpan(north)[0]).toBeLessThanOrEqual(0.47);
    expect(artSpan(north)[1]).toBeGreaterThanOrEqual(1.6 - 0.01);
    expect(south.reach).toBeCloseTo(0.7, 9);
    expect(keptSpan(south)).toEqual([expect.closeTo(0.47, 9), expect.closeTo(0.7, 9)]);
    const bare = { ...lined, rockLines: undefined };
    for (const r of closingRocks(bare, resolveDoors(bare, resolveWalls(bare)))) {
      expect(r.reach).toBeCloseTo(r.wallLine, 9);
      expect(keptSpan(r)[1]).toBeCloseTo(1, 9);
    }
  });

  it('casts its floor shadow only along what it keeps', () => {
    const [d, p] = D4();
    setUp([d], [p]);
    const { rocks } = rebuilt();
    const ramp = closingShadow(rocks)!;
    expect(ramp).not.toBeNull();
    expect(ramp.field.alpha.some((v) => v > 0)).toBe(true);
    expect(ramp.clip).toHaveLength(rocks.length);
    rocks.forEach((r, i) => {
      const along = ramp.clip![i].map((q) => (q[0] - r.centre[0]) * r.out[0] + (q[1] - r.centre[1]) * r.out[1]);
      expect(Math.min(...along)).toBeCloseTo(r.gapEdge, 9);
      expect(Math.max(...along)).toBeCloseTo(r.reach, 9);
    });
  });

  it('is drawn first in the walls, under the passage’s own rock, and taken out again on the next rebuild', () => {
    const [d, p] = D4();
    setUp([d], [p]);
    const { entry } = rebuilt();
    const walls = entry.sublayers!.walls;
    expect(walls.children[0].label).toBe(CLOSING_ROCK);
    expect(walls.children.filter((c) => c.label === CLOSING_ROCK)).toHaveLength(1);
    expect(walls.children.length).toBeGreaterThan(1);
    // The door gone: no closing rock left behind.
    setUp([], [p]);
    rebuildDungeonLayer(dungeon(), entry);
    expect(walls.children.some((c) => c.label === CLOSING_ROCK)).toBe(false);
  });

  it('lays nothing at an end meeting a stone wall', () => {
    const [d, p] = D4();
    // A stone wall across the passage just past the door's far end.
    setUp([d], [p, piece('stone', [[14, 6.8], [16, 6.8]], { textureSetId: STONE })]);
    const { rocks } = rebuilt();
    expect(rocks).toHaveLength(1);
    expect(rocks[0].out[1]).toBeLessThan(0);
  });

  it('lays rock up to an Opening’s own edges: it has no posts', () => {
    setUp([door('o', 'po', [15, 6], 1, { style: 'archway', bare: true })], [piece('po', [[15, 5.5], [15, 6.5]], { textureSetId: SET })]);
    const { rocks } = rebuilt();
    expect(rocks).toHaveLength(2);
    for (const r of rocks) {
      expect(r.gapEdge).toBeCloseTo(0.5, 9);
      expect(keptSpan(r)[0]).toBeCloseTo(0.5, 9);
      expect(artSpan(r)[0]).toBeLessThanOrEqual(0.5);
    }
  });

  it('lays nothing for a door with no wall within a cell', () => {
    setUp([door('free', 'pf', [5, 6], 1)], [piece('pf', [[5, 5.5], [5, 6.5]], { textureSetId: SET })]);
    expect(rebuilt().rocks).toHaveLength(0);
  });

  it('blocks nothing: the door and its joins still close the passage wall line to wall line, and no rock line is stored for it', () => {
    const [d, p] = D4();
    setUp([], [p]);
    const without = rebuilt().layer.rockLines;
    setUp([d], [p]);
    const { layer } = rebuilt();
    expect(layer.rockLines).toEqual(without);
    const across = extractMoveSegments([layer]).filter((s) => s.doorId === 'd4');
    const ys = across.flatMap((s) => [s.y1, s.y2]);
    expect(Math.min(...ys)).toBeCloseTo(5, 9);
    expect(Math.max(...ys)).toBeCloseTo(7, 9);
  });

  it('does no added work on a layer with no door on its own piece', () => {
    // A door hung on the passage's own wall, and none on a piece of its own.
    setUp([door('w', '', [15, 5], 1, { angle: 0, freestanding: undefined })], []);
    const { layer } = rebuilt();
    vi.mocked(blockingLinesOf).mockClear();
    vi.mocked(layBandChain).mockClear();
    expect(closingRocks(layer, resolveDoors(layer, resolveWalls(layer)))).toEqual([]);
    expect(blockingLinesOf).not.toHaveBeenCalled();
    expect(layBandChain).not.toHaveBeenCalled();
  });
});
