// A floor ring drawn edge by edge (floors pinned unlike one another) lays a measured kit's rock
// stretch by stretch, and a rebuild writes one open rock line per stretch (`DungeonLayer.rockLines`).
// Only the Door tool reads them: a door across such a passage is cut back to the rock's faces,
// half the rock as laid along the wall each end meets, while light, sight, movement and the
// doorway joins keep to the drawn edge exactly as with no line stored.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../assets/textureLoader', async (importOriginal) => {
  const { Texture, TextureSource } = await import('pixi.js');
  const loaded = new Texture({ source: new TextureSource({ width: 200, height: 200 }) });
  const actual = await importOriginal<typeof import('../assets/textureLoader')>();
  return { ...actual, resolveTexture: () => loaded, load: () => Promise.resolve(loaded) };
});

import { Container } from 'pixi.js';
import type { MainModule } from 'clipper2-wasm/dist/clipper2z';
import { setClipperModule } from '../geometry/Clipper2Engine';
import { resetAssetPackManager, seedPack, seedTestWallSets } from '../testing/seedCatalog';
import { bandPiecesFor, kitRockWidth } from '../assets/caveWallKit';
import { bandSize } from '../assets/packCatalog';
import { orientRings } from './caveBandRenderer';
import { rebuildDungeonLayer } from './floorWallRenderer';
import { computeMergedFloor } from './mergedFloor';
import { blockingLinesOf, extractMoveSegments, extractWallSegments, layerBlockingLines, layerJoins } from './lighting/raycaster';
import { JOIN_REACH, pieceMeets } from '../shared/doorwayJoins';
import { DoorTool, toRockFaces } from './tools/DoorTool';
import { doorStanding } from '../shared/freestandingDoor';
import { cliffOccluders } from '../shared/plateaus';
import { resolveWalls } from '../shared/wallResolve';
import type { LayerEntry } from './sceneGraph';
import type { BandMeasure, ManifestEntry } from './packManifest';
import { useStore } from '../store/store';
import type { DoorChild, DungeonLayer, PlateauChild, RockLine, ShapeChild, WallSegment } from '../store/types';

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

function seedKits(cave = true): void {
  seedTestWallSets([STONE]);
  if (!cave) return;
  seedPack('test-pack', {
    run_2x2_A: entry('run', '2x2', { joints: [[-0.065, 0.983], [-0.065, -0.988]], turnDeg: 0 }),
    run_2x4_A: entry('run', '2x4', { joints: [[-0.065, 1.983], [-0.065, -1.988]], turnDeg: 0 }),
    turn_in_2x2_A: entry('turn_in', '2x2', { joints: [[-0.506, 0.983], [0.983, -0.506]], turnDeg: 90 }),
    turn_out_2x2_A: entry('turn_out', '2x2', { joints: [[-0.025, 0.983], [-0.988, 0.02]], turnDeg: -90 }),
    tip_1x2_A: entry('tip', '1x2', { joints: [[0, 0.98], [0, 0]], turnDeg: 0, end: true }),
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
  ({
    id,
    name: id,
    childType: 'shape',
    shapeType: 'rectangle',
    visible: true,
    locked: false,
    contours: [ring],
    roughnessEnabled: false,
    styleOverrides,
  }) as unknown as ShapeChild;

/** Its rock half as wide again as the layer's, so the met wall's width is not the layer's. */
const PASSAGE_WIDTH = 1;
const LAYER_WIDTH = 0.5;

const dungeon = (): DungeonLayer => useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;

/**
 * Two stone rooms joined by a passage 3 cells deep from x 10 to 20 (y 3 to 6) pinned the kit: the
 * outline is one ring drawn edge by edge, with two cave stretches, along y = 3 and y = 6 (or `south`).
 */
function setUp(passage: Record<string, unknown> = { wallTextureSetId: SET, wallWidth: PASSAGE_WIDTH }, rooms: Record<string, unknown> = { wallTextureSetId: STONE }, extra: DungeonLayer['children'] = [], south = 6): DungeonLayer {
  useStore.setState((s) => {
    const l = s.layers.find((la) => la.id === dungeon().id) as DungeonLayer;
    l.children = [floor('room-a', rect(0, 0, 10, 10), rooms), floor('passage', rect(10, 3, 20, south), passage), floor('room-b', rect(20, 0, 30, 10), rooms), ...extra];
    l.mergedFloor = null;
    l.style = { ...l.style, wallTextureSetId: STONE, wallWidth: LAYER_WIDTH };
    delete l.rockLines;
  });
  useStore.setState((s) => {
    const l = s.layers.find((la) => la.id === dungeon().id) as DungeonLayer;
    l.mergedFloor = computeMergedFloor(l);
  });
  return dungeon();
}

const rebuild = (): DungeonLayer => {
  rebuildDungeonLayer(dungeon(), makeEntry(dungeon().id));
  return dungeon();
};

/** A line's drawn edge as a sorted list of points: the same stretch either way round. */
const edgeKey = (line: RockLine): string => JSON.stringify([...line.edge].sort((p, q) => p[0] - q[0] || p[1] - q[1]));

/** Where `line`'s runs cross x = `x`, nearest `y`. */
function crossAt(line: RockLine, x: number, y: number): number {
  let best = Infinity;
  for (const run of line.runs) {
    for (let i = 0; i + 1 < run.length; i++) {
      const [p, q] = [run[i], run[i + 1]];
      if ((p[0] - x) * (q[0] - x) > 0 || p[0] === q[0]) continue;
      const at = p[1] + ((x - p[0]) / (q[0] - p[0])) * (q[1] - p[1]);
      if (Math.abs(at - y) < Math.abs(best - y)) best = at;
    }
  }
  return best;
}

/** Half the kit's rock as laid at `width`. */
const halfRock = (width: number): number => (kitRockWidth(bandPiecesFor(SET)) * bandSize(SET, width)) / 2;

describe('rock lines of a ring drawn edge by edge', () => {
  beforeEach(() => {
    resetAssetPackManager();
    useStore.getState().resetToDefault();
  });

  it('writes one open line per stretch of the kit’s rock, its edge the stretch as drawn, and nothing new the second time', () => {
    seedKits();
    setUp();
    const lines = rebuild().rockLines!;
    expect(lines).toHaveLength(2);
    expect(lines.map(edgeKey).sort()).toEqual([JSON.stringify([[10, 3], [20, 3]]), JSON.stringify([[10, 6], [20, 6]])]);
    for (const line of lines) {
      expect(line.closed).toBe(false);
      expect(line.kind).toBeUndefined();
      expect(line.runs.length).toBeGreaterThan(0);
      const y = line.edge[0][1];
      expect(line.runs.flat().every(([, py]) => Math.abs(py - y) < 1)).toBe(true);
    }
    rebuild();
    expect(dungeon().rockLines).toBe(lines);
  });

  it('records on each stretch’s line half its rock’s width as laid there', () => {
    seedKits();
    setUp();
    for (const line of rebuild().rockLines!) expect(line.half).toBeCloseTo(halfRock(PASSAGE_WIDTH), 9);
  });

  it('a ring drawn whole in the kit still writes its one closed line round the ring', () => {
    seedKits();
    setUp({ wallTextureSetId: SET }, { wallTextureSetId: SET });
    const lines = rebuild().rockLines!;
    expect(lines).toHaveLength(1);
    expect(lines[0].closed).toBe(true);
    expect(lines[0].edge).toEqual(orientRings(dungeon().mergedFloor!)[0].map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]));
  });

  it('replaces the lines when the stretch’s look changes, and drops them when its kit goes', () => {
    seedKits();
    setUp();
    const before = rebuild().rockLines!;
    setUp({ wallTextureSetId: SET, wallWidth: LAYER_WIDTH });
    const after = rebuild().rockLines!;
    expect(after).toHaveLength(2);
    expect(after.map(edgeKey).sort()).toEqual(before.map(edgeKey).sort());
    expect(after).not.toEqual(before);
    setUp({ wallTextureSetId: STONE });
    expect(rebuild().rockLines).toBeUndefined();
  });

  it('keeps the stretches’ saved lines when the kit is not installed, and writes nothing', () => {
    seedKits();
    setUp();
    const laid = rebuild().rockLines!;
    expect(laid).toHaveLength(2);
    resetAssetPackManager();
    seedKits(false);
    rebuild();
    expect(dungeon().rockLines).toBe(laid);
    // A map opened without the pack keeps the line it was saved with.
    const saved: RockLine = { edge: [[20, 3], [10, 3]], closed: false, runs: [[[20, 2.9], [10, 2.9]]] };
    setUp();
    useStore.setState((s) => {
      (s.layers.find((la) => la.id === dungeon().id) as DungeonLayer).rockLines = [saved];
    });
    rebuild();
    expect(dungeon().rockLines).toEqual([saved]);
  });
});

describe('a ring drawn edge by edge blocks as its drawn edge, lines or none', () => {
  beforeEach(() => {
    resetAssetPackManager();
    useStore.getState().resetToDefault();
  });

  it('gives the same walls, moves, blocking lines, joins and standing with the stretches’ lines stored as without', () => {
    seedKits();
    // A door across the passage on its own piece, and a raised band along its north rock.
    const piece: WallSegment = { id: 'piece', points: [[15, 3.2], [15, 5.8]], wallType: 'normal', direction: 'both', color: '#000000', roughness: 0 };
    const door = { id: 'door', name: 'Door', childType: 'door', visible: true, wallId: 'piece', position: [15, 4.5], angle: Math.PI / 2, width: 2.6, style: 'single', state: 'closed', isSecret: false, freestanding: true } as DoorChild;
    const plateau = { id: 'plat', name: 'plat', childType: 'plateau', visible: true, contours: [rect(12, 3, 14, 4)], height: 2, edge: 'cliff' } as PlateauChild;
    setUp(undefined, undefined, [door, plateau]);
    useStore.setState((s) => {
      (s.layers.find((la) => la.id === dungeon().id) as DungeonLayer).standaloneWalls = [piece];
    });
    const lined = rebuild();
    expect(lined.rockLines?.filter((l) => !l.closed)).toHaveLength(2);
    expect(cliffOccluders(lined).length).toBeGreaterThan(0);
    const bare: DungeonLayer = { ...lined, rockLines: undefined };

    for (const kind of ['light', 'sight'] as const) expect(extractWallSegments([lined], kind)).toEqual(extractWallSegments([bare], kind));
    expect(extractMoveSegments([lined])).toEqual(extractMoveSegments([bare]));
    expect(layerBlockingLines(lined)).toEqual(layerBlockingLines(bare));
    expect(layerJoins(lined)).toEqual(layerJoins(bare));
    expect(doorStanding(lined, door)).toBe(doorStanding(bare, door));
    expect(doorStanding(lined, door)).toBe('passage');
  });
});

describe('a door across a passage of a ring drawn edge by edge', () => {
  beforeEach(() => {
    resetAssetPackManager();
    useStore.getState().resetToDefault();
  });

  /** The two rock faces across the passage at x = 15: each stretch's rock centre, less half its rock as laid. */
  function faces(layer: DungeonLayer): [number, number] {
    const [north, south] = [...layer.rockLines!].sort((p, q) => p.edge[0][1] - q.edge[0][1]);
    const half = halfRock(PASSAGE_WIDTH);
    return [crossAt(north, 15, 3) + half, crossAt(south, 15, 6) - half];
  }

  it('is cut back to the rock’s faces, half the rock as laid along the wall each end meets', () => {
    seedKits();
    setUp();
    const layer = rebuild();
    const walls = resolveWalls(layer);
    const along = (y: number) => walls.find((w) => w.kind === 'floor' && w.points.every((p) => p[1] === y && p[0] >= 10 && p[0] <= 20))!;
    const span = { centre: [15, 4.5] as Pt, angle: Math.PI / 2, width: 3, wallA: along(3), wallB: along(6) };
    const [top, bottom] = faces(layer);
    // The layer's width would leave a different face: the passage lays its rock at its own.
    expect(halfRock(PASSAGE_WIDTH)).not.toBeCloseTo(halfRock(LAYER_WIDTH), 2);
    const cut = toRockFaces(span, layer);
    expect(cut.centre[0]).toBeCloseTo(15);
    expect(cut.centre[1] - cut.width / 2).toBeCloseTo(top, 5);
    expect(cut.centre[1] + cut.width / 2).toBeCloseTo(bottom, 5);
    expect(cut.width).toBeLessThan(3);
  });

  /** The door the Door tool places with a click at (15, `y`), and the ends of its piece along y. */
  function place(settings: Partial<ReturnType<typeof useStore.getState>['tools']['settings']>, y = 4.5): { door: DoorChild; ys: number[] } {
    useStore.getState().updateToolSettings({ doorFreestanding: false, ...settings });
    const tool = new DoorTool(new Container());
    tool.onPointerMove({ x: 15, y });
    tool.onPointerDown({ x: 15, y });
    tool.onPointerUp({ x: 15, y });
    const door = dungeon().children.find((c): c is DoorChild => c.childType === 'door')!;
    const piece = dungeon().standaloneWalls.find((w) => w.id === door.wallId)!;
    return { door, ys: piece.points.map((p) => p[1]).sort((p, q) => p - q) };
  }

  it('is placed by the Door tool at the Width setting, centred between the rock’s faces', () => {
    seedKits();
    setUp();
    const layer = rebuild();
    const [top, bottom] = faces(layer);
    // A gap wider than a Single's Width of 1 and narrower than a Double's least of 2.
    expect(bottom - top).toBeGreaterThan(1);
    expect(bottom - top).toBeLessThan(2);
    const { door, ys } = place({ doorStyle: 'single', doorWidth: 1 });
    expect(door.freestanding).toBe(true);
    // The walls 3 apart: 1 wide joins both only centred, each end a hair under a reach from its wall.
    expect(door.width).toBeCloseTo(1, 6);
    expect(ys[1] - ys[0]).toBeCloseTo(1, 6);
    expect((ys[0] + ys[1]) / 2).toBeCloseTo((top + bottom) / 2, 5);
  });

  it('fills the gap between the faces when the style’s least or the Width setting is wider', () => {
    for (const settings of [{ doorStyle: 'double' as const, doorWidth: 1 }, { doorStyle: 'single' as const, doorWidth: 3 }]) {
      seedKits();
      setUp();
      const layer = rebuild();
      const [top, bottom] = faces(layer);
      const { door, ys } = place(settings);
      expect(door.width).toBeCloseTo(bottom - top, 5);
      expect(ys[0]).toBeCloseTo(top, 5);
      expect(ys[1]).toBeCloseTo(bottom, 5);
      resetAssetPackManager();
      useStore.getState().resetToDefault();
    }
  });

  it('is placed as before where one end meets a stone wall: cut back to the rock’s face at the other only', () => {
    seedKits();
    setUp();
    useStore.setState((s) => {
      (s.layers.find((la) => la.id === dungeon().id) as DungeonLayer).standaloneWalls = [{ id: 'stone', points: [[14, 5.8], [16, 5.8]], wallType: 'normal', direction: 'both', color: '#000000', roughness: 0, textureSetId: STONE }];
    });
    const layer = rebuild();
    const [top] = faces(layer);
    const { door, ys } = place({ doorStyle: 'single', doorWidth: 1 }, 4.4);
    // From the north rock's face to the stone wall's face (the layer's wall width, half each side),
    // not to a face of the south rock standing within reach behind the stone wall.
    expect(ys[0]).toBeCloseTo(top, 5);
    expect(ys[1]).toBeCloseTo(5.8 - LAYER_WIDTH / 2, 5);
    expect(door.width).toBeGreaterThan(1);
  });

  /** Hand-saved stretch lines along the passage's walls at y 3 and `south`, each its rock's y and half. */
  function withLines(south: number, north: [number, number], far: [number, number]): void {
    const line = (edgeY: number, [y, half]: [number, number]): RockLine => ({ edge: [[10, edgeY], [20, edgeY]], closed: false, runs: [[[10, y], [20, y]]], half });
    useStore.setState((s) => {
      (s.layers.find((la) => la.id === dungeon().id) as DungeonLayer).rockLines = [line(3, north), line(south, far)];
    });
  }

  it('moves a door the least that keeps both its ends joined where centring it between the faces would not', () => {
    seedKits();
    // Walls 2.5 apart; the south rock lies out past its wall: faces at 3.3 and 6.0, their middle 4.65.
    setUp(undefined, undefined, [], 5.5);
    withLines(5.5, [3, 0.3], [6.3, 0.3]);
    const { door, ys } = place({ doorStyle: 'single', doorWidth: 1 }, 4.25);
    // Centred between the faces its north end would stand 1.15 from its wall: moved to 4.5, it joins.
    expect(door.width).toBeCloseTo(1, 6);
    expect(ys[0]).toBeCloseTo(4, 6);
    expect(ys[1]).toBeCloseTo(5, 6);
    expect(ys[0] - 3).toBeLessThanOrEqual(JOIN_REACH);
    expect(5.5 - ys[1]).toBeLessThanOrEqual(JOIN_REACH);
    const piece = dungeon().standaloneWalls.find((w) => w.id === door.wallId)!;
    expect(pieceMeets(piece.points[0], piece.points[1], blockingLinesOf(dungeon()), [piece.id, door.id])!.every((m) => m !== null)).toBe(true);
  });

  it('widens a door the least that joins both walls where they stand further apart than its width and two reaches', () => {
    seedKits();
    // Walls 3.5 apart, faces at 3.2 and 6.3.
    setUp(undefined, undefined, [], 6.5);
    withLines(6.5, [3, 0.2], [6.5, 0.2]);
    const { door, ys } = place({ doorStyle: 'single', doorWidth: 1 }, 4.75);
    expect(door.width).toBeCloseTo(1.5, 6);
    expect(ys[0]).toBeCloseTo(4, 6);
    expect(ys[1]).toBeCloseTo(5.5, 6);
  });
});
