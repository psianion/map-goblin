// Part 1 — where each wall and rock band the cloud is cut by comes from: one source a stretch.

import { describe, expect, it } from 'vitest';
import type { AssetChild, DoorChild, DungeonLayer, RockLine, WallSegment } from '@dnd/core/src/store/types';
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

  it('adds a shut door as a doorway along its wall, at the wall’s half width, and nothing for an open door or an archway', () => {
    const drawn = wall([[10, 0], [10, 6]]);
    const door = (extra: Partial<DoorChild> = {}): DoorChild =>
      ({ id: 'd1', childType: 'door', visible: true, wallId: drawn.id, position: [10, 3], angle: Math.PI / 2, width: 1, style: 'single', state: 'closed', isSecret: false, ...extra }) as DoorChild;
    const base = { mergedFloor: [], standaloneWalls: [drawn] };
    const shut = layerWallBands(layerOf({ ...base, children: [door()] }), undefined).filter((b) => b.doorway);
    expect(shut).toHaveLength(1);
    expect(shut[0]).toMatchObject({ closed: false, half: 0.25, doorway: true });
    const ys = shut[0]!.points.map((p) => p[1]).sort((a, b) => a - b);
    expect(shut[0]!.points.every((p) => Math.abs(p[0] - 10) < 1e-9)).toBe(true);
    expect(ys[0]).toBeCloseTo(2.5, 9);
    expect(ys[1]).toBeCloseTo(3.5, 9);
    expect(layerWallBands(layerOf({ ...base, children: [door({ state: 'locked' })] }), undefined).filter((b) => b.doorway)).toHaveLength(1);
    expect(layerWallBands(layerOf({ ...base, children: [door({ state: 'open' })] }), undefined).filter((b) => b.doorway)).toEqual([]);
    expect(layerWallBands(layerOf({ ...base, children: [door({ style: 'archway' })] }), undefined).filter((b) => b.doorway)).toEqual([]);
    // Opening it moves the key; the walls themselves are not worked out again.
    const layer = layerOf({ ...base, children: [door()] });
    const closed = levelWallBands([layer], []);
    const open = levelWallBands([{ ...layer, children: [door({ state: 'open' })] }], []);
    expect(open.key).not.toBe(closed.key);
    expect(open.bands.filter((b) => !b.doorway)[0]).toBe(closed.bands.filter((b) => !b.doorway)[0]);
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
});
