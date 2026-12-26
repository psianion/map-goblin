// Part 1 — where each wall and rock band the cloud is cut by comes from: one source a stretch.

import { describe, expect, it } from 'vitest';
import type { AssetChild, DungeonLayer, RockLine, WallSegment } from '@dnd/core/src/store/types';
import { propEdges } from '@dnd/core/src/shared/propOcclusion';
import { NO_WALLS, layerWallBands, levelWallBands } from './wallBands';

const SQUARE: [number, number][] = [
  [0, 0],
  [6, 0],
  [6, 4],
  [0, 4],
];

let seq = 0;
const layerOf = (extra: Partial<DungeonLayer> = {}): DungeonLayer =>
  ({
    id: `walls-${seq++}`,
    type: 'dungeon',
    visible: true,
    children: [],
    standaloneWalls: [],
    mergedFloor: [SQUARE],
    style: { wallTextureSetId: 'GG_Fieldstone', wallWidth: 0.5 },
    ...extra,
  }) as unknown as DungeonLayer;

const wall = (points: [number, number][], extra: Partial<WallSegment> = {}): WallSegment =>
  ({ id: `w${seq++}`, points, wallType: 'normal', direction: 'both', color: '#000000', roughness: 0, ...extra }) as WallSegment;

describe('the wall bands of a layer', () => {
  it('lays a floor outline drawn with a kit as a ring at half its wall width', () => {
    expect(layerWallBands(layerOf(), undefined)).toEqual([{ points: SQUARE, closed: true, half: 0.25 }]);
    // An outline that draws no kit has no band to cut.
    expect(layerWallBands(layerOf({ style: { wallTextureSetId: '', wallWidth: 0.5 } as DungeonLayer['style'] }), undefined)).toEqual([]);
  });

  it('takes a pack kit’s rock from its saved line, at the half it was laid at, and not the outline under it', () => {
    const rock: RockLine = { edge: SQUARE, closed: true, runs: [[[-0.3, -0.3], [6.3, -0.3], [6.3, 4.3], [-0.3, 4.3], [-0.3, -0.3]]], half: 0.6 };
    const cliff: RockLine = { kind: 'cliff', edge: [[10, 0], [12, 0]], closed: false, runs: [[[10, 0], [12, 0]]] };
    const bands = layerWallBands(layerOf({ rockLines: [rock, cliff] }), undefined);
    expect(bands).toEqual([{ points: rock.runs[0]!.slice(0, -1), closed: true, half: 0.6, rock: true }]);
  });

  it('leaves a rock line saved without its half width uncut, and the outline it was laid along with it', () => {
    // A map published before the half width was recorded: the table's engine lays it again
    // (wallBands.relaid.test.ts); no width is guessed here.
    const old: RockLine = { edge: SQUARE, closed: true, runs: [[[-0.3, -0.3], [6.3, -0.3], [6.3, 4.3], [-0.3, 4.3], [-0.3, -0.3]]] };
    expect(layerWallBands(layerOf({ rockLines: [old] }), undefined)).toEqual([]);
  });

  it('keeps the outline on the edges no rock was laid along, as runs', () => {
    const top: RockLine = { edge: [[0, 0], [6, 0]], closed: false, runs: [[[0, -0.2], [6, -0.2]]], half: 0.5 };
    const bands = layerWallBands(layerOf({ rockLines: [top] }), undefined);
    expect(bands).toEqual([
      { points: [[0, -0.2], [6, -0.2]], closed: false, half: 0.5, rock: true },
      { points: [[6, 0], [6, 4], [0, 4], [0, 0]], closed: false, half: 0.25 },
    ]);
  });

  it('lays a drawn wall at its own width, else the layer’s, and leaves a hidden one out', () => {
    const own = wall([[10, 0], [10, 5]], { width: 1 });
    const layers = wall([[12, 0], [12, 5]]);
    const hidden = wall([[14, 0], [14, 5]], { visible: false });
    const bands = layerWallBands(layerOf({ mergedFloor: [], standaloneWalls: [own, layers, hidden] }), undefined);
    expect(bands).toEqual([
      { points: own.points, closed: false, half: 0.5 },
      { points: layers.points, closed: false, half: 0.25 },
    ]);
  });

  it('runs unbroken across a door in the wall, shut or open', () => {
    const plain = layerWallBands(layerOf(), undefined);
    for (const state of ['closed', 'open']) {
      const door = { id: 'door', childType: 'door', visible: true, position: [0, 2], width: 1, state } as unknown as DungeonLayer['children'][number];
      expect(layerWallBands(layerOf({ children: [door] }), undefined)).toEqual(plain);
    }
  });

  const prop = (extra: Partial<AssetChild> = {}): AssetChild =>
    ({ id: 'throne', childType: 'asset', visible: true, position: { x: 11, y: 2.5 }, width: 2, height: 1, scale: 1, rotation: 0, ...extra }) as AssetChild;

  it('adds a prop that blocks light and sight as its filled ring, reached from the cells under it and round them, and nothing for one that does not', () => {
    const none = { mergedFloor: [], style: { wallTextureSetId: '', wallWidth: 0.5 } as DungeonLayer['style'] };
    expect(layerWallBands(layerOf({ ...none, children: [prop()] }), undefined)).toEqual([]);
    const throne = prop({ blocksLight: true });
    const [band, ...rest] = layerWallBands(layerOf({ ...none, children: [throne] }), undefined);
    expect(rest).toEqual([]);
    expect(band).toMatchObject({ points: propEdges(throne).map((e) => [e.x1, e.y1]), closed: true, filled: true });
    // Under its box: cells (10, 2) and (11, 2); the reach is those and the eight round each.
    const reach = new Set(band!.reach!.map(([c, r]) => `${c},${r}`));
    const expected = new Set<string>();
    for (let c = 9; c <= 12; c++) for (let r = 1; r <= 3; r++) expected.add(`${c},${r}`);
    expect(reach).toEqual(expected);
  });

  it('reaches a blocking prop from its own side of the level’s walls only', () => {
    // A cupboard against the room's top wall (y = 0): the row of cells above it is the next room's,
    // and ground cleared there is no sight of the cupboard.
    const cupboard = prop({ blocksLight: true, position: { x: 3, y: 0.5 } });
    const { bands } = levelWallBands([layerOf({ children: [cupboard] })], []);
    const reach = bands.find((b) => b.filled)!.reach!.map(([c, r]) => `${c},${r}`).sort();
    const expected: string[] = [];
    for (let c = 1; c <= 4; c++) for (let r = 0; r <= 1; r++) expected.push(`${c},${r}`);
    expect(reach).toEqual(expected.sort());
    // The layer's own bands still carry the whole ring: the walls of every layer of the level decide.
    expect(layerWallBands(layerOf({ children: [cupboard] }), undefined).find((b) => b.filled)!.reach).toHaveLength(12);
  });

  it('picks a blocking prop up as it arrives, moves or is switched to block, and nothing else in the children', () => {
    const layer = layerOf({ children: [] });
    const first = levelWallBands([layer], []);
    const plain = levelWallBands([{ ...layer, children: [prop()] }], []);
    expect(plain).toBe(first);
    const blocking = levelWallBands([{ ...layer, children: [prop({ blocksLight: true })] }], []);
    expect(blocking.key).not.toBe(first.key);
    expect(blocking.bands.filter((b) => b.filled)).toHaveLength(1);
    const moved = levelWallBands([{ ...layer, children: [prop({ blocksLight: true, position: { x: 13, y: 2.5 } })] }], []);
    expect(moved.key).not.toBe(blocking.key);
  });

  it('is worked out once and kept, until what it is read from is replaced', () => {
    const layer = layerOf();
    const first = levelWallBands([layer], []);
    expect(first.bands).toHaveLength(1);
    expect(levelWallBands([layer], [])).toBe(first);
    // A carried torch rewriting the children is no new wall.
    expect(levelWallBands([{ ...layer, children: [] }], [])).toBe(first);
    const moved = levelWallBands([{ ...layer, mergedFloor: [SQUARE.map(([x, y]): [number, number] => [x + 1, y])] }], []);
    expect(moved).not.toBe(first);
    expect(moved.key).not.toBe(first.key);
    // Serialised as its key alone, which is what the mask is rebuilt on.
    expect(JSON.stringify({ walls: moved })).toBe(`{"walls":${moved.key}}`);
    expect(levelWallBands([], [])).toBe(NO_WALLS);
  });

  describe('when its layer is replaced', () => {
    const rockLine = (half: number, x = 0): RockLine => ({ edge: [[0, 0], [6, 0]], closed: false, runs: [[[x, -0.2], [6, -0.2]]], half });
    // One band of every kind: rock, the outline's other edges, a drawn wall, a blocking prop.
    const full = (): DungeonLayer =>
      layerOf({
        rockLines: [rockLine(0.5)],
        standaloneWalls: [wall([[10, 0], [10, 5]], { width: 1 })],
        children: [prop({ blocksLight: true })],
      });

    it('keeps the bands, the object and the key for an equal copy, and for a copy of that', () => {
      const layer = full();
      const bands = layerWallBands(layer, undefined);
      const walls = levelWallBands([layer], []);
      expect(bands).toHaveLength(4);
      for (const copy of [structuredClone(layer), structuredClone(layer)]) {
        expect(layerWallBands(copy, undefined)).toBe(bands);
        const again = levelWallBands([copy], []);
        expect(again).toBe(walls);
        expect(again.key).toBe(walls.key);
      }
    });

    const changes: [string, (layer: DungeonLayer) => Partial<DungeonLayer>][] = [
      ['a wall moved', (l) => ({ standaloneWalls: [{ ...l.standaloneWalls[0]!, points: [[10, 0], [10, 5.001]] }] })],
      ['a wall longer by a point', (l) => ({ standaloneWalls: [{ ...l.standaloneWalls[0]!, points: [[10, 0], [10, 5], [12, 5]] }] })],
      ['a wall added', (l) => ({ standaloneWalls: [...l.standaloneWalls, wall([[12, 0], [12, 5]])] })],
      ['a wall removed', () => ({ standaloneWalls: [] })],
      ['a wall’s width changed', (l) => ({ standaloneWalls: [{ ...l.standaloneWalls[0]!, width: 1.2 }] })],
      ['rock relaid along another line', () => ({ rockLines: [rockLine(0.5, 0.1)] })],
      ['rock relaid at another half width', () => ({ rockLines: [rockLine(0.6)] })],
      ['a prop no longer blocking', () => ({ children: [prop()] })],
      ['the layer hidden', () => ({ visible: false })],
    ];
    it.each(changes)('gives a new key for %s', (_what, change) => {
      const layer = full();
      const before = levelWallBands([layer], []);
      const copy = structuredClone(layer);
      const after = levelWallBands([{ ...copy, ...change(copy) }], []);
      expect(after).not.toBe(before);
      expect(after.key).not.toBe(before.key);
    });
  });
});
