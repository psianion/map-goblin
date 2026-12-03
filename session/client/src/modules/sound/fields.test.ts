import { describe, expect, it } from 'vitest';
import { useStore } from '@dnd/core/src/store/store';
import type { DungeonLayer, Layer, WallSegment } from '@dnd/core/src/store/types';
import { HearingMap } from './fields';

const dungeon = (): DungeonLayer => useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;

/** One wall, always the same id and point count, standing at x. */
const wall = (x: number): WallSegment => ({
  id: 'w1',
  points: [
    [x, 0],
    [x, 10],
  ],
  wallType: 'normal',
  direction: 'both',
  color: '#888888',
  width: 0.4,
  roughness: 0,
});

/** A fresh layers array each call, as a store update hands over. */
const mapWithWallAt = (x: number): Layer[] => [{ ...dungeon(), mergedFloor: null, children: [], standaloneWalls: [wall(x)] }];

const fireplace = { id: 'fire', x: 2.5, y: 5.5, range: 6 };

describe('HearingMap', () => {
  it('keeps a level’s segments, and the reach fields worked out on them, while its walls stay put', () => {
    const hearing = new HearingMap();
    const level = dungeon().levelId;
    hearing.setLayers(mapWithWallAt(5));
    const segments = hearing.segmentsOf(level);
    const field = hearing.fieldOf(fireplace, level);
    expect(segments.length).toBeGreaterThan(0);

    hearing.setLayers(mapWithWallAt(5));
    expect(hearing.segmentsOf(level)).toBe(segments);
    expect(hearing.fieldOf(fireplace, level)).toBe(field);
  });

  it('works hearing out again when a wall moves, even with the same id and point count', () => {
    const hearing = new HearingMap();
    const level = dungeon().levelId;
    hearing.setLayers(mapWithWallAt(5));
    const before = hearing.fieldOf(fireplace, level);

    hearing.setLayers(mapWithWallAt(7));
    const after = hearing.fieldOf(fireplace, level);
    expect(after).not.toBe(before);
    // The wall at x = 5 stopped the sound short of cell 6; at x = 7 it reaches cell 6.
    const at = (f: typeof before, x: number, y: number) => f.dist[(Math.floor(y) - f.y0) * f.size + (Math.floor(x) - f.x0)];
    expect(at(before, 6.5, 5.5)).toBe(Infinity);
    expect(at(after, 6.5, 5.5)).toBeLessThan(Infinity);
  });
});
