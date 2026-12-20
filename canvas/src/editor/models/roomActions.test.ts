import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@dnd/ui/toast', () => ({ notify: { info: vi.fn(), warning: vi.fn(), subtle: vi.fn(), success: vi.fn(), error: vi.fn() } }));

import { useStore } from '@/store/store';
import { undoManager } from '@/store/undoManager';
import { createDungeonLayer } from '@/store/factories';
import type { DungeonLayer } from '@/store/types';
import { addLevelWithLayer, deleteRooms, mergePair, mergeRooms } from './roomActions';
import { levelLabel } from '@/editor/surfaces/model';
import { notify } from '@dnd/ui/toast';

const st = () => useStore.getState();
const sq = (x0: number, x1: number): [number, number][] => [[x0, 0], [x1, 0], [x1, 4], [x0, 4]];
const rooms = () => [
  { id: 'r1', name: 'Hall', number: 2, anchor: [2, 2] as [number, number], face: sq(0, 4) },
  { id: 'r2', name: 'Store', number: 1, anchor: [6, 2] as [number, number], face: sq(4, 8) },
  { id: 'r3', name: 'Cell', number: 3, anchor: [10, 2] as [number, number], face: sq(8, 12) },
];
function layer(): DungeonLayer {
  const l = st().layers.find((x): x is DungeonLayer => x.type === 'dungeon');
  if (!l) throw new Error('default state has no dungeon layer');
  return l;
}
const ids = () => (layer().rooms ?? []).map((r) => r.id);

beforeEach(() => {
  undoManager.clear();
  st().resetToDefault();
  st().setRooms(layer().id, rooms());
});

describe('mergePair', () => {
  it('is null with one room or three rooms selected', () => {
    st().setSelectedIds(['r1']);
    expect(mergePair()).toBeNull();
    st().setSelectedIds(['r1', 'r2', 'r3']);
    expect(mergePair()).toBeNull();
  });

  it('is null when the two rooms are on different layers', () => {
    const second = { ...createDungeonLayer('Second', st().ui.activeLevelId), id: 'd2' };
    useStore.setState((s) => {
      s.layers.push(second);
    });
    st().setRooms('d2', [{ id: 'o1', name: 'Yard', number: 1, anchor: [2, 2], face: sq(0, 4) }]);
    st().setSelectedIds(['r1', 'o1']);
    expect(mergePair()).toBeNull();
  });

  it('keeps the room that comes first by number', () => {
    st().setSelectedIds(['r1', 'r2']);
    const pair = mergePair();
    expect(pair?.layerId).toBe(layer().id);
    expect(pair?.keep.id).toBe('r2');
    expect(pair?.drop.id).toBe('r1');
  });
});

describe('mergeRooms', () => {
  it('leaves one room, selects the keeper, and one undo brings both back', () => {
    st().setSelectedIds(['r1', 'r2']);
    mergeRooms(layer().id, 'r2', 'r1');
    expect(ids()).toEqual(['r2', 'r3']);
    expect(st().selection.selectedIds).toEqual(['r2']);
    undoManager.undo();
    expect(ids().sort()).toEqual(['r1', 'r2', 'r3']);
  });
});

describe('mergeRooms, when the two spaces stay apart', () => {
  it('says the folded side has no room now, and says nothing when they share a space', () => {
    vi.mocked(notify.info).mockClear();
    mergeRooms(layer().id, 'r2', 'r1');
    expect(vi.mocked(notify.info).mock.calls[0][0]).toContain("Hall's space is still walled off from Store");

    vi.mocked(notify.info).mockClear();
    st().setRooms(layer().id, [
      { id: 'a', name: 'Passage', number: 1, anchor: [1, 2], face: sq(0, 4) },
      { id: 'b', name: 'Twin', number: 2, anchor: [3, 2], face: sq(0, 4) },
    ]);
    mergeRooms(layer().id, 'a', 'b');
    expect(ids()).toEqual(['a']);
    expect(notify.info).not.toHaveBeenCalled();
  });
});

describe('deleteRooms', () => {
  it('deletes one room and drops it from the selection, keeping the other ids', () => {
    st().setSelectedIds(['r1', 'something-else']);
    deleteRooms(['r1']);
    expect(ids()).toEqual(['r2', 'r3']);
    expect(st().selection.selectedIds).toEqual(['something-else']);
  });

  it('deletes several rooms as one undo step', () => {
    st().setSelectedIds(['r1', 'r3']);
    deleteRooms(['r1', 'r3']);
    expect(ids()).toEqual(['r2']);
    expect(st().selection.selectedIds).toEqual([]);
    undoManager.undo();
    expect(ids().sort()).toEqual(['r1', 'r2', 'r3']);
  });

  it('does nothing when no id is a room', () => {
    st().setSelectedIds(['nope']);
    deleteRooms(['nope']);
    expect(ids()).toEqual(['r1', 'r2', 'r3']);
    expect(undoManager.canUndo()).toBe(false);
  });
});

describe('a new level', () => {
  it('goes on top of the list, as high as the level under it plus 2, numbered from the ground up', () => {
    const ground = st().levels[0];
    addLevelWithLayer();
    addLevelWithLayer();
    const levels = st().levels;
    expect(levels.map((l) => l.height ?? 0)).toEqual([4, 2, 0]);
    expect(levels[2].id).toBe(ground.id);
    expect(levels.map((l, i) => levelLabel(i, levels.length, l.name, l.height))).toEqual(['L3 Level 3 +4', 'L2 Level 2 +2', `L1 ${ground.name}`]);
    undoManager.undo();
    expect(st().levels.map((l) => l.height ?? 0)).toEqual([2, 0]);
  });
});
