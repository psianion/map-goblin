import { describe, it, expect, beforeEach } from 'vitest';
import { useStore } from './store';
import { undoManager } from './undoManager';
import { doorwayEditCommand, ownPieceMoveCommand, revertDoorwayLive, writeDoorwayLive } from './doorwayCommands';
import { doorStanding } from '../shared/freestandingDoor';
import { isOwnPiece } from '../shared/doorwaySeal';
import { createChildRemovalCommand } from './commands';
import type { DoorChild, WallSegment } from '../shared/types';
import type { DungeonLayer } from './types';

const wall = (id: string, a: [number, number], b: [number, number]): WallSegment => ({
  id, points: [a, b], wallType: 'normal', direction: 'both', color: '#000', width: 0.5, roughness: 0,
});

const door: DoorChild = {
  id: 'd1', name: 'Door', childType: 'door', visible: true, wallId: 'gap', position: [9, 0], angle: 0,
  width: 2, style: 'single', state: 'closed', isSecret: false,
};

const live = () => useStore.getState().layers.find((l) => l.type === 'dungeon') as DungeonLayer;
const pointsOf = (id: string) => live().standaloneWalls.find((w) => w.id === id)!.points;
const doorNow = () => live().children.find((c) => c.id === 'd1') as DoorChild;

describe('doorway edits', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
    undoManager.clear();
    useStore.setState((s) => {
      const l = s.layers.find((x) => x.type === 'dungeon') as DungeonLayer;
      l.standaloneWalls = [wall('left', [0, 0], [8, 0]), wall('gap', [8, 0], [10, 0]), wall('right', [10, 0], [16, 0])];
      l.children = [structuredClone(door)];
    });
  });

  it('a width change moves the door and both neighbours in one undo step', () => {
    undoManager.execute(doorwayEditCommand('Door width', live(), 'd1', {}, {}, { width: 1 })!);
    expect(doorNow().width).toBe(1);
    expect(pointsOf('left')).toEqual([[0, 0], [8.5, 0]]);
    expect(pointsOf('right')).toEqual([[9.5, 0], [16, 0]]);
    undoManager.undo();
    expect(undoManager.canUndo()).toBe(false);
    expect(doorNow().width).toBe(2);
    expect(pointsOf('left')).toEqual([[0, 0], [8, 0]]);
    expect(pointsOf('gap')).toEqual([[8, 0], [10, 0]]);
  });

  it('carries the caller’s own fields (a style change) in the same step', () => {
    undoManager.execute(doorwayEditCommand('Door style', live(), 'd1', { style: 'single' }, { style: 'double' }, { width: 3 })!);
    expect([doorNow().style, doorNow().width]).toEqual(['double', 3]);
    expect(pointsOf('right')).toEqual([[10.5, 0], [16, 0]]);
    undoManager.undo();
    expect([doorNow().style, doorNow().width]).toEqual(['single', 2]);
    expect(pointsOf('right')).toEqual([[10, 0], [16, 0]]);
  });

  it('writes nothing when nothing changes, and the door alone off a doorway', () => {
    expect(doorwayEditCommand('Door width', live(), 'd1', {}, {}, { width: 2 })).toBeNull();
    useStore.setState((s) => {
      (s.layers.find((x) => x.type === 'dungeon') as DungeonLayer).standaloneWalls = [wall('gap', [0, 0], [20, 0])];
    });
    undoManager.execute(doorwayEditCommand('Door width', live(), 'd1', {}, {}, { width: 3 })!);
    expect(doorNow().width).toBe(3);
    expect(pointsOf('gap')).toEqual([[0, 0], [20, 0]]);
  });

  it('a live gesture is computed from where it started, and reverts with nothing to undo', () => {
    const from = live();
    for (const w of [1.5, 3, 1]) writeDoorwayLive(from, 'd1', {}, { width: w });
    expect(doorNow().width).toBe(1);
    expect(pointsOf('left')).toEqual([[0, 0], [8.5, 0]]);
    revertDoorwayLive(from, 'd1');
    expect(doorNow().width).toBe(2);
    expect(pointsOf('left')).toEqual([[0, 0], [8, 0]]);
    expect(undoManager.canUndo()).toBe(false);
  });
});

describe('a width edit on a door that stands on its own piece', () => {
  const seed = (walls: WallSegment[], over: Partial<DoorChild>) => {
    useStore.getState().resetToDefault();
    undoManager.clear();
    useStore.setState((s) => {
      const l = s.layers.find((x) => x.type === 'dungeon') as DungeonLayer;
      l.standaloneWalls = walls;
      l.children = [{ ...structuredClone(door), wallId: 'piece', freestanding: true, ...over }];
    });
  };
  const near = (pts: [number, number][], want: [number, number][]) =>
    pts.forEach((p, i) => {
      expect(p[0]).toBeCloseTo(want[i][0], 9);
      expect(p[1]).toBeCloseTo(want[i][1], 9);
    });

  it('resizes the piece about the door’s centre, in the same undo step', () => {
    seed([wall('piece', [8, 0], [9, 0])], { position: [8.5, 0], width: 1 });
    undoManager.execute(doorwayEditCommand('Door width', live(), 'd1', {}, {}, { width: 2 })!);
    expect(doorNow().width).toBe(2);
    near([doorNow().position], [[8.5, 0]]);
    near(pointsOf('piece'), [[7.5, 0], [9.5, 0]]);
    undoManager.undo();
    expect(undoManager.canUndo()).toBe(false);
    expect(doorNow().width).toBe(1);
    expect(pointsOf('piece')).toEqual([[8, 0], [9, 0]]);
  });

  it('after a width edit the door still owns its piece: no stub is left, and Delete takes the piece with it', () => {
    seed([wall('piece', [8, 0], [9.4, 0])], { position: [8.7, 0], width: 1.4 });
    undoManager.execute(doorwayEditCommand('Door width', live(), 'd1', {}, {}, { width: 0.8 })!);
    near(pointsOf('piece'), [[8.3, 0], [9.1, 0]]);
    expect(isOwnPiece(live(), 'd1')?.id).toBe('piece');
    undoManager.execute(createChildRemovalCommand(live().id, 'd1'));
    expect(live().standaloneWalls).toEqual([]);
  });

  it('narrows a door stored wider than its piece about where it is drawn', () => {
    // Double 2 to 6: width 2 on a 0.9 piece, drawn centred on it.
    seed([wall('piece', [8, 0], [8.9, 0])], { position: [8.45, 0], width: 2 });
    undoManager.execute(doorwayEditCommand('Door width', live(), 'd1', {}, {}, { width: 0.5 })!);
    expect(doorNow().width).toBe(0.5);
    near(pointsOf('piece'), [[8.2, 0], [8.7, 0]]);
  });

  it('a door across a passage is never wider than the passage, wall line to wall line', () => {
    const corridor = [wall('n', [0, 6], [20, 6]), wall('s', [0, 8], [20, 8])];
    seed([...corridor, wall('piece', [10, 6.52], [10, 7.47])], { position: [10, 6.995], angle: Math.PI / 2, width: 0.95 });
    undoManager.execute(doorwayEditCommand('Door width', live(), 'd1', {}, {}, { width: 5 })!);
    expect(doorNow().width).toBeCloseTo(2, 9);
    near([doorNow().position], [[10, 7]]);
    near(pointsOf('piece'), [[10, 6], [10, 8]]);
    expect(pointsOf('n')).toEqual([[0, 6], [20, 6]]);
    undoManager.undo();
    expect(pointsOf('piece')).toEqual([[10, 6.52], [10, 7.47]]);
  });

  it('a door widened to its passage stays across it, and widening it again changes nothing', () => {
    const corridor = [wall('n', [0, 6], [20, 6]), wall('s', [0, 8], [20, 8])];
    seed([...corridor, wall('piece', [10, 6.52], [10, 7.47])], { position: [10, 6.995], angle: Math.PI / 2, width: 0.95 });
    undoManager.execute(doorwayEditCommand('Door width', live(), 'd1', {}, {}, { width: 5 })!);
    expect(doorStanding(live(), doorNow())).toBe('passage');
    const again = doorwayEditCommand('Door width', live(), 'd1', {}, {}, { width: 5 });
    if (again) undoManager.execute(again);
    expect(doorNow().width).toBeCloseTo(2, 9);
    near(pointsOf('piece'), [[10, 6], [10, 8]]);
    expect(doorStanding(live(), doorNow())).toBe('passage');
  });
});

describe('a flagged door on a long wall', () => {
  it('moves alone: there is no piece to move with it', () => {
    useStore.getState().resetToDefault();
    useStore.setState((s) => {
      const l = s.layers.find((x) => x.type === 'dungeon') as DungeonLayer;
      l.standaloneWalls = [wall('long', [0, 0], [10, 0])];
      l.children = [{ ...structuredClone(door), wallId: 'long', position: [3, 0], width: 1, freestanding: true }];
    });
    expect(ownPieceMoveCommand('Move door', live(), 'd1', [1, 1])).toBeNull();
  });
});
