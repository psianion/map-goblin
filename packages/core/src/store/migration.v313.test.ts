// 3.12 → 3.13: additive. A floor piece may carry clear water and step rings. A 3.12 map loads
// as it was; a 3.13 map round-trips both through migrateToLatest (the table's parser too), and a
// hand-edited number out of range is kept to range on load. A duplicate and an undone edit keep them.

import { beforeEach, describe, expect, it } from 'vitest';
import { CURRENT_VERSION, SUPPORTED_VERSIONS, clampPoolPieces, migrateToLatest } from './migration';
import { useStore } from './store';
import { undoManager } from './undoManager';
import { UpdateChildCommand } from './commands';
import { createDuplicateSelectionCommand } from './duplicateSelection';
import type { DungeonLayer, SerializedMapData, ShapeChild } from './types';

beforeEach(() => {
  useStore.getState().resetToDefault();
  undoManager.clear();
});

const dungeon = (data: { layers: SerializedMapData['layers'] }) => data.layers.find((l) => l.type === 'dungeon') as unknown as DungeonLayer;

const pool = (extra: Partial<ShapeChild> = {}): ShapeChild => ({
  id: 'pool', name: 'Water 1', childType: 'shape', visible: true, shapeType: 'polygon',
  contours: [[[0, 0], [13, 0], [13, 13], [0, 13]]],
  textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff',
  ground: true,
  ...extra,
});

/** The default map with `child` on its dungeon layer, as a saved file. */
function saved(child: ShapeChild): SerializedMapData {
  useStore.setState((s) => {
    (s.layers.find((x) => x.type === 'dungeon') as DungeonLayer).children.push(child);
  });
  return JSON.parse(JSON.stringify(useStore.getState().getSerializableState())) as SerializedMapData;
}

const loaded = (data: SerializedMapData) => {
  useStore.getState().resetToDefault();
  useStore.getState().loadFromFile(migrateToLatest(data));
  return dungeon(useStore.getState().getSerializableState()).children.find((c) => c.id === 'pool') as ShapeChild;
};

const WATER = { tint: '#2a7fb8', depth: 0.8, rimShade: 0.4, rimWidth: 1, lines: 0.3, lineSize: 2.5, lineSoftness: 0.7, lineSeed: 12 };
const STEPS = { count: 3, width: 0.75, line: 0.6, shade: 0.4, lift: 0.2 };

describe('map format 3.13', () => {
  it('is the version saved, and 3.12 is still read', () => {
    expect(CURRENT_VERSION).toBe('3.13');
    expect(SUPPORTED_VERSIONS).toContain('3.12');
    expect(useStore.getState().getSerializableState().version).toBe('3.13');
  });

  it('loads a 3.12 map unchanged', () => {
    const old = { ...saved(pool({ textureId: 'gg-forge:wild_water_8x8_floor_A' })), version: '3.12' } as SerializedMapData;
    expect(loaded(old)).toEqual(pool({ textureId: 'gg-forge:wild_water_8x8_floor_A' }));
    expect(migrateToLatest(old).layers).toBe(clampPoolPieces(migrateToLatest(old).layers));
  });

  it('round-trips clear water and step rings', () => {
    const data = saved(pool({ clearWater: WATER, steps: STEPS }));
    expect(data.version).toBe('3.13');
    expect(loaded(data)).toEqual(pool({ clearWater: WATER, steps: STEPS }));
  });

  it('keeps numbers out of range to their range on load, and a broken tint takes the default', () => {
    const data = saved(
      pool({
        clearWater: { tint: 'blue', depth: 3, rimShade: -1, rimWidth: 40, lines: 2, lineSize: 0.01, lineSoftness: -0.5, lineSeed: 4.6 },
        steps: { count: 40, width: 9, line: 5, shade: -2, lift: 1.5 },
      }),
    );
    const got = loaded(data);
    expect(got.clearWater).toEqual({ tint: '#4DBDFF', depth: 1, rimShade: 0, rimWidth: 3, lines: 1, lineSize: 0.5, lineSoftness: 0, lineSeed: 5 });
    expect(got.steps).toEqual({ count: 12, width: 2, line: 1, shade: 0, lift: 1 });
    // A second load changes nothing.
    const layers = migrateToLatest(useStore.getState().getSerializableState()).layers;
    expect(clampPoolPieces(layers)).toBe(layers);
  });

  it('keeps both on a duplicate, and through an undone edit', () => {
    useStore.getState().addChild(dungeon(useStore.getState()).id, pool({ clearWater: WATER, steps: STEPS }));
    const layerId = dungeon(useStore.getState()).id;
    const dup = createDuplicateSelectionCommand(useStore.getState().layers, ['pool']);
    undoManager.execute(dup.command!);
    const copy = dungeon(useStore.getState()).children.find((c) => c.id === dup.newIds[0]) as ShapeChild;
    expect(copy.clearWater).toEqual(WATER);
    expect(copy.steps).toEqual(STEPS);

    undoManager.execute(new UpdateChildCommand('Water', layerId, 'pool', { clearWater: WATER }, { clearWater: { ...WATER, depth: 0.2 } }));
    undoManager.undo();
    const back = dungeon(useStore.getState()).children.find((c) => c.id === 'pool') as ShapeChild;
    expect(back.clearWater).toEqual(WATER);
  });
});
