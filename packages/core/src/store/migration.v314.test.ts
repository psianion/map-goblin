// 3.13 → 3.14: additive. Clear water may carry its Clarity and its level. A 3.13 map loads as it
// was (its clear water gains no shore); a 3.14 map round-trips both, and a hand-edited Clarity or
// level out of range is kept to range on load, a broken level going back to automatic.

import { beforeEach, describe, expect, it } from 'vitest';
import { CURRENT_VERSION, SUPPORTED_VERSIONS, clampPoolPieces, migrateToLatest } from './migration';
import { useStore } from './store';
import type { DungeonLayer, SerializedMapData, ShapeChild } from './types';

beforeEach(() => useStore.getState().resetToDefault());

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

describe('map format 3.14', () => {
  it('is the version saved, and 3.13 is still read', () => {
    expect(CURRENT_VERSION).toBe('3.14');
    expect(SUPPORTED_VERSIONS).toContain('3.13');
    expect(useStore.getState().getSerializableState().version).toBe('3.14');
  });

  it('loads a 3.13 map’s clear water unchanged: no shore, no Clarity, no level', () => {
    const old = { ...saved(pool({ clearWater: { tint: '#4DBDFF', lines: 0.3 } })), version: '3.13' } as SerializedMapData;
    expect(loaded(old)).toEqual(pool({ clearWater: { tint: '#4DBDFF', lines: 0.3 } }));
    expect(migrateToLatest(old).layers).toBe(clampPoolPieces(migrateToLatest(old).layers));
  });

  it('round-trips Clarity, level and a default shore', () => {
    const water = pool({ clearWater: { tint: '#A8F0FF', clarity: 0.6, level: -0.5 }, shore: 'default' });
    expect(loaded(saved(water))).toEqual(water);
  });

  it('keeps Clarity and level to their ranges on load, and a broken level goes back to automatic', () => {
    expect(loaded(saved(pool({ clearWater: { tint: '#4DBDFF', clarity: 4, level: -30 } }))).clearWater).toEqual({ tint: '#4DBDFF', clarity: 1, level: -10 });
    useStore.getState().resetToDefault();
    const broken = saved(pool({ clearWater: { tint: '#4DBDFF', clarity: -1 } }));
    (dungeon(broken).children.find((c) => c.id === 'pool') as ShapeChild).clearWater!.level = 'high' as unknown as number;
    expect(loaded(broken).clearWater).toEqual({ tint: '#4DBDFF', clarity: 0 });
  });
});
