// A prop whose pack entry carries its painted outline (`footprint.poly`): with Blocks light and
// sight on it blocks light, sight and movement along that outline, turned, sized, flipped and
// moved with it, not along its whole picture. A prop with neither an outline nor a radius keeps
// its rectangle and does not stop movement.
import { afterEach, describe, expect, it } from 'vitest';
import { propEdges, propOccluderKey, propOutlineRings, propOutlineShares, propSegments, shapedPropSegments } from './propOcclusion';
import type { AssetChild } from './types';
import type { DungeonLayer } from '../store/types';
import { extractMoveSegments } from '../engine/lighting/raycaster';
import { blockingFields } from '../engine/tools/StampScatterTool';
import { footprintPolyOf, withFootprintPolys } from '../assets/propFootprint';
import { resetAssetPackManager, seedPack } from '../testing/seedCatalog';

/** An L, as shares of the prop's size: the left column and the bottom row. */
const L: [number, number][] = [
  [-0.5, -0.5],
  [0, -0.5],
  [0, 0],
  [0.5, 0],
  [0.5, 0.5],
  [-0.5, 0.5],
];

const prop = (extra: Partial<AssetChild>): AssetChild =>
  ({ id: 'p', name: 'p', childType: 'asset', visible: true, objectType: 'asset', assetId: 'x', position: { x: 5, y: 5 }, rotation: 0, scale: 1, width: 2, height: 2, tint: '#fff', flipX: false, flipY: false, ...extra }) as AssetChild;

const layer = (children: AssetChild[]): DungeonLayer =>
  ({ id: 'l', name: 'l', type: 'dungeon', visible: true, children, standaloneWalls: [], style: { wallWidth: 0.5 }, mergedFloor: [] }) as unknown as DungeonLayer;

const starts = (p: AssetChild) => propEdges(p).map((e) => [+e.x1.toFixed(6), +e.y1.toFixed(6)]);

afterEach(() => resetAssetPackManager());

describe('a prop with a painted outline', () => {
  it('blocks along its outline, sized with the prop', () => {
    expect(starts(prop({ footprintPoly: L, scale: 2 }))).toEqual([
      [3, 3],
      [5, 3],
      [5, 5],
      [7, 5],
      [7, 7],
      [3, 7],
    ]);
  });

  it('turns, flips and stretches with the prop', () => {
    // Flipped across, the L's column is on the right.
    expect(starts(prop({ footprintPoly: L, flipX: true }))[0]).toEqual([6, 4]);
    // Flipped down, the column runs up from the bottom.
    expect(starts(prop({ footprintPoly: L, flipY: true }))[0]).toEqual([4, 6]);
    // A quarter turn clockwise on screen takes the top-left corner to the top-right.
    expect(starts(prop({ footprintPoly: L, rotation: Math.PI / 2 }))[0]).toEqual([6, 4]);
    // A resize to 4 by 2 stretches it across only.
    expect(starts(prop({ footprintPoly: L, width: 4 }))[3]).toEqual([7, 5]);
  });

  it('has at most twelve edges, and a round footprint wins over it', () => {
    expect(propEdges(prop({ footprintPoly: L }))).toHaveLength(6);
    for (const e of propEdges(prop({ footprintPoly: L, footprintRadius: 0.5 }))) expect(Math.hypot(e.x1 - 5, e.y1 - 5)).toBeCloseTo(0.5, 6);
  });

  it('stops movement along its outline only while it blocks; a plain blocking prop still does not', () => {
    expect(extractMoveSegments([layer([prop({ blocksLight: true, footprintPoly: L })])])).toHaveLength(6);
    expect(extractMoveSegments([layer([prop({ footprintPoly: L })])])).toHaveLength(0);
    expect(extractMoveSegments([layer([prop({ blocksLight: true })])])).toHaveLength(0);
    expect(shapedPropSegments([prop({ blocksLight: true, footprintPoly: L })])).toHaveLength(6);
    expect(propOutlineRings([prop({ blocksLight: true, footprintPoly: L })])).toHaveLength(1);
    expect(propOutlineRings([prop({ blocksLight: true, footprintPoly: L, footprintRadius: 0.5 })])).toHaveLength(0);
  });

  it('a prop with neither keeps its rectangle for light and sight', () => {
    expect(propSegments([prop({ blocksLight: true })])).toHaveLength(4);
    expect(propOutlineShares(prop({}))).toEqual([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]);
    expect(propOutlineShares(prop({ footprintPoly: L }))).toBe(L);
  });

  it('re-sweeps when its outline changes', () => {
    const base = propOccluderKey([prop({ blocksLight: true, footprintPoly: L })]);
    expect(propOccluderKey([prop({ blocksLight: true })])).not.toBe(base);
    expect(propOccluderKey([prop({ blocksLight: true, footprintPoly: L.slice(0, 5) })])).not.toBe(base);
    expect(propOccluderKey([prop({ blocksLight: true, footprintPoly: [...L] })])).toBe(base);
  });
});

describe('the outline from the catalogue', () => {
  const seed = () =>
    seedPack('test-pack', {
      // A 2x1 table whose outline is the left half, cells from its centre.
      table_2x1_A: { type: 'object', material: 'table', gridSize: '2x1', pieceType: 'object', variant: 'A', frame: { x: 0, y: 0, w: 400, h: 200 }, tags: [], footprint: { poly: [[-1, -0.5], [0, -0.5], [0, 0.5], [-1, 0.5]] } },
      post_1x1_A: { type: 'object', material: 'post', gridSize: '1x1', pieceType: 'object', variant: 'A', frame: { x: 0, y: 0, w: 200, h: 200 }, tags: ['blocking'], footprint: { poly: [[-0.1, -0.4], [0.1, -0.4], [0.1, 0.4], [-0.1, 0.4]] } },
      crate_1x1_A: { type: 'object', material: 'crate', gridSize: '1x1', pieceType: 'object', variant: 'A', tags: [] },
    });

  it('is held as shares of the entry size, and placed with every prop that has one', () => {
    seed();
    expect(footprintPolyOf('test-pack:table_2x1_A')).toEqual([[-0.5, -0.5], [0, -0.5], [0, 0.5], [-0.5, 0.5]]);
    // Not blocking until switched on, but carrying the outline it will block along.
    expect(blockingFields('test-pack:table_2x1_A', 2)).toEqual({ footprintPoly: [[-0.5, -0.5], [0, -0.5], [0, 0.5], [-0.5, 0.5]] });
    // A prop the pack marks blocking is placed blocking, along its outline.
    expect(blockingFields('test-pack:post_1x1_A', 1)).toEqual({ blocksLight: true, footprintPoly: [[-0.1, -0.4], [0.1, -0.4], [0.1, 0.4], [-0.1, 0.4]] });
    expect(blockingFields('test-pack:crate_1x1_A', 1)).toEqual({});
  });

  it('fills the props of a map drawn before outlines, and hands back the same layers when there is nothing to fill', () => {
    seed();
    const old = [layer([prop({ id: 'a', assetId: 'test-pack:table_2x1_A' }), prop({ id: 'b', assetId: 'test-pack:crate_1x1_A' })])];
    const filled = withFootprintPolys(old);
    expect(filled).not.toBe(old);
    const [a, b] = (filled[0] as DungeonLayer).children as AssetChild[];
    expect(a.footprintPoly).toEqual([[-0.5, -0.5], [0, -0.5], [0, 0.5], [-0.5, 0.5]]);
    expect(b).toBe((old[0] as DungeonLayer).children[1]);
    expect(withFootprintPolys(filled)).toBe(filled);
    // An imported picture has no entry to fill from.
    const pictures = [layer([prop({ objectType: 'image', assetId: 'img-1' })])];
    expect(withFootprintPolys(pictures)).toBe(pictures);
  });
});
