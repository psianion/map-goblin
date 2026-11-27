// The wall card's Flip faces: shown for a faced set's wall only, and one undo step.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@/store/store';
import { undoManager } from '@/store/undoManager';
import { createDungeonLayer } from '@/store/factories';
import type { DungeonLayer, WallSegment } from '@/store/types';
import type { CardFieldDef } from '@/editor/registry/types';
import type { ManifestEntry } from '@dnd/core/src/engine/packManifest';
import { resetAssetPackManager, seedPack } from '@dnd/core/src/testing/seedCatalog';
import { wallCard } from './wallCard';

const straight = (set: string, tags: string[]): Record<string, ManifestEntry> => ({
  [`${set}_Straight_1x1`]: {
    type: 'wall',
    material: `${set}_Straight`,
    gridSize: '1x1',
    pieceType: 'straight',
    variant: 'A',
    frame: { x: 0, y: 0, w: 200, h: 200 },
    contentRect: { x: 0, y: 66, w: 200, h: 68 },
    set,
    tags,
  },
});

const st = () => useStore.getState();
const wallOf = () => (st().layers[0] as DungeonLayer).standaloneWalls[0];
const flip = wallCard.fields.find((f) => f.id === 'card.wall.flipFaces') as unknown as CardFieldDef<'wall', number>;

function seed(textureSetId: string): void {
  const wall: WallSegment = {
    id: 'w1',
    points: [[0, 0], [4, 0], [4, 3]],
    wallType: 'normal',
    direction: 'left',
    color: '#000000',
    roughness: 0,
    textureSetId,
  };
  const layer = { ...createDungeonLayer('Walls', st().ui.activeLevelId), id: 'l1', standaloneWalls: [wall] };
  useStore.setState((s) => {
    s.layers = [layer];
    s.ui.activeLayerId = 'l1';
    s.selection.selectedIds = ['w1'];
  });
}

beforeEach(() => {
  undoManager.clear();
  st().resetToDefault();
  seedPack('test-faced', { ...straight('Test_Faced', ['faced']), ...straight('Test_Plain', []) });
});
afterEach(() => resetAssetPackManager());

describe('the wall card’s Flip faces', () => {
  it('shows only on a wall of a faced set', () => {
    seed('Test_Plain');
    expect(flip.visibleWhen!(wallOf())).toBe(false);
    seed('Test_Faced');
    expect(flip.visibleWhen!(wallOf())).toBe(true);
    expect(flip.control).toBe('button');
  });

  it('runs the wall the other way in one undo step', () => {
    seed('Test_Faced');
    flip.write(useStore, ['w1'], 0);
    expect(wallOf().points).toEqual([[4, 3], [4, 0], [0, 0]]);
    expect(wallOf().direction).toBe('right');
    undoManager.undo();
    expect(wallOf().points).toEqual([[0, 0], [4, 0], [4, 3]]);
    expect(wallOf().direction).toBe('left');
  });

  it('leaves a wall of a set that is not faced alone', () => {
    seed('Test_Plain');
    flip.write(useStore, ['w1'], 0);
    expect(wallOf().points).toEqual([[0, 0], [4, 0], [4, 3]]);
    expect(undoManager.canUndo()).toBe(false);
  });
});
