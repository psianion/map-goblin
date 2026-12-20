import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from './store';
import { undoManager } from './undoManager';
import { createDungeonLayer } from './factories';
import { RemoveChildCommand, TransformChildrenCommand, UpdateChildCommand } from './commands';
import { RemoveLevelCascadeCommand, CloneLevelCommand } from './layerCommands';
import { SetLevelHeightCommand } from './roomCommands';
import { createDuplicateCommand } from './propEdits';
import { levelToward, stairwayLevelCommand } from './stairwayCommands';
import { snapshotChild, transformChild } from '../engine/tools/childTransform';
import { spiralNodes } from '../shared/flights';
import type { DungeonLayer, StairwayChild } from './types';

const state = () => useStore.getState();
const dl = (id: string): DungeonLayer => state().layers.find((l) => l.id === id) as DungeonLayer;
const stairways = (): StairwayChild[] => state().layers.flatMap((l) => (l.type === 'dungeon' ? l.children.filter((c): c is StairwayChild => c.childType === 'stairway') : []));
const find = (id: string): StairwayChild | undefined => stairways().find((c) => c.id === id);

let home: DungeonLayer;
let upper: DungeonLayer;

const way = (id: string): StairwayChild => ({ id, name: 'Stairs', childType: 'stairway', visible: true, contours: [[[0, 0], [0, 4]]], width: 2, curve: false });

/** The stairs `id` on the home layer led to the level above, one undo step. */
function link(id = 'w'): StairwayChild {
  const cmd = stairwayLevelCommand(state(), home.id, id, 'upper');
  expect(cmd).not.toBeNull();
  undoManager.execute(cmd!);
  return find(find(id)!.twinId!)!;
}

beforeEach(() => {
  undoManager.clear();
  state().resetToDefault();
  home = state().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
  // The new level goes above the one there: first in the list, and higher.
  state().addLevel({ id: 'upper', name: 'First floor', height: 3 }, 0);
  state().addLayer(createDungeonLayer('Upper', 'upper'));
  upper = state().layers.find((l): l is DungeonLayer => l.type === 'dungeon' && l.levelId === 'upper')!;
  state().addChild(home.id, way('w'));
});

describe('stairs between two levels', () => {
  it('leading up makes the twin on the level above, holding the same line, each naming the other', () => {
    expect(levelToward(state(), home.levelId, 'above')?.id).toBe('upper');
    expect(levelToward(state(), home.levelId, 'below')).toBeNull();
    const twin = link();
    expect(dl(upper.id).children.some((c) => c.id === twin.id)).toBe(true);
    expect(twin.twinId).toBe('w');
    expect(twin.toLevelId).toBe(home.levelId);
    expect(find('w')!.toLevelId).toBe('upper');
    expect(twin.contours).toEqual(find('w')!.contours);
  });

  it('keeps the twin in step: a move, a node, a dial', () => {
    const twin = link();
    undoManager.execute(new UpdateChildCommand('Stairs width', home.id, 'w', { width: 2 }, { width: 3, shade: 0.5 }));
    expect(find(twin.id)!.width).toBe(3);
    expect(find(twin.id)!.shade).toBe(0.5);
    const before = structuredClone(find('w')!);
    undoManager.execute(new TransformChildrenCommand('Move', [{ layerId: home.id, childId: 'w', before, after: { ...before, contours: [[[2, 0], [2, 4]]] } }]));
    expect(find(twin.id)!.contours).toEqual([[[2, 0], [2, 4]]]);
    // A change on the upper end comes back down too.
    undoManager.execute(new UpdateChildCommand('Stairs step', upper.id, twin.id, {}, { step: 0.4 }));
    expect(find('w')!.step).toBe(0.4);
    // Its name and lock are its own.
    undoManager.execute(new UpdateChildCommand('Rename', upper.id, twin.id, { name: 'Stairs' }, { name: 'Up' }));
    expect(find('w')!.name).toBe('Stairs');
  });

  it('undoes a change to both ends as one step, and the link itself as one', () => {
    const twin = link();
    undoManager.execute(new UpdateChildCommand('Stairs width', home.id, 'w', { width: 2 }, { width: 3 }));
    undoManager.undo();
    expect(find(twin.id)!.width).toBe(2);
    expect(find('w')!.width).toBe(2);
    undoManager.undo();
    expect(find(twin.id)).toBeUndefined();
    expect(find('w')!.toLevelId).toBeUndefined();
    undoManager.redo();
    expect(find(twin.id)).toBeDefined();
  });

  it('deletes both ends together and puts both back on undo', () => {
    const twin = link();
    undoManager.execute(new RemoveChildCommand('Delete', upper.id, twin.id));
    expect(stairways()).toHaveLength(0);
    undoManager.undo();
    expect(find('w')!.twinId).toBe(twin.id);
    expect(find(twin.id)!.twinId).toBe('w');
  });

  it('back to its own level takes the twin away', () => {
    const twin = link();
    undoManager.execute(stairwayLevelCommand(state(), home.id, 'w', null)!);
    expect(find(twin.id)).toBeUndefined();
    expect(find('w')!.toLevelId).toBeUndefined();
    expect(find('w')!.twinId).toBeUndefined();
    undoManager.undo();
    expect(find(twin.id)!.twinId).toBe('w');
  });

  it('unlinks the end left when a level is deleted, and links again on undo', () => {
    link();
    undoManager.execute(new RemoveLevelCascadeCommand('upper', null));
    expect(stairways()).toHaveLength(1);
    expect(find('w')!.toLevelId).toBeUndefined();
    expect(find('w')!.twinId).toBeUndefined();
    undoManager.undo();
    expect(stairways()).toHaveLength(2);
    expect(find('w')!.toLevelId).toBe('upper');
  });

  it('copies stairs and cloned levels unlinked', () => {
    link();
    const { command, newIds } = createDuplicateCommand(state().layers, ['w']);
    undoManager.execute(command!);
    expect(find(newIds[0])!.toLevelId).toBeUndefined();
    expect(find(newIds[0])!.twinId).toBeUndefined();
    undoManager.execute(new CloneLevelCommand('upper'));
    const clones = stairways().filter((c) => c.id !== 'w' && !c.twinId && c.id !== newIds[0]);
    expect(clones).toHaveLength(1);
    expect(clones[0].toLevelId).toBeUndefined();
  });

  it('sets a level’s height as one undo step; 0 takes it off', () => {
    undoManager.execute(new SetLevelHeightCommand(home.levelId, -3));
    expect(state().levels.find((l) => l.id === home.levelId)!.height).toBe(-3);
    undoManager.execute(new SetLevelHeightCommand(home.levelId, 0));
    expect('height' in state().levels.find((l) => l.id === home.levelId)!).toBe(false);
    undoManager.undo();
    expect(state().levels.find((l) => l.id === home.levelId)!.height).toBe(-3);
  });
});

describe('spirals and steps set by hand, through the store', () => {
  const spiral = { cx: 4, cy: 4, inner: 1, start: 0, sweep: 300 };
  const turn = (t: Partial<import('../engine/tools/childTransform').WorldTransform>) => {
    const before = structuredClone(find('w')!);
    const after = { ...before, ...transformChild(snapshotChild(before), { translateX: 0, translateY: 0, scaleX: 1, scaleY: 1, rotation: 0, anchorX: 4, anchorY: 4, ...t }) } as StairwayChild;
    undoManager.execute(new TransformChildrenCommand('Transform', [{ layerId: home.id, childId: 'w', before, after }]));
  };

  beforeEach(() => {
    state().updateChild(home.id, 'w', { spiral, width: 2, curve: true, contours: [spiralNodes(spiral, 2)] });
  });

  it('moves a spiral’s centre, scales it evenly, and turns its start; its nodes follow its settings', () => {
    turn({ translateX: 2, translateY: -1 });
    expect(find('w')!.spiral).toEqual({ ...spiral, cx: 6, cy: 3 });
    turn({ scaleX: 1.5, anchorX: 6, anchorY: 3 });
    expect(find('w')!.spiral!.inner).toBeCloseTo(1.5);
    expect(find('w')!.width).toBeCloseTo(3);
    turn({ rotation: Math.PI / 2, anchorX: 6, anchorY: 3 });
    expect(find('w')!.spiral!.start).toBeCloseTo(90);
    expect(find('w')!.contours).toEqual([spiralNodes(find('w')!.spiral!, find('w')!.width)]);
    undoManager.undo();
    undoManager.undo();
    undoManager.undo();
    expect(find('w')!.spiral).toEqual(spiral);
  });

  it('keeps the twin’s spiral, step shadow and hand-set steps in step', () => {
    const twin = link();
    undoManager.execute(new UpdateChildCommand('Steps', home.id, 'w', {}, { stepEdges: [0.3], stepWidths: [0, 3], stepShadow: 0.4 }));
    expect(find(twin.id)).toMatchObject({ stepEdges: [0.3], stepWidths: [0, 3], stepShadow: 0.4, spiral });
    turn({ translateX: 1 });
    expect(find(twin.id)!.spiral!.cx).toBe(5);
    // Reset steps: both cleared, on both ends.
    undoManager.execute(new UpdateChildCommand('Reset steps', home.id, 'w', { stepEdges: [0.3], stepWidths: [0, 3] }, { stepEdges: undefined, stepWidths: undefined }));
    expect(find(twin.id)!.stepEdges).toBeUndefined();
    expect(find(twin.id)!.stepWidths).toBeUndefined();
  });

  it('gives the twin the same railings and floor blend, and takes them off both ends as one', () => {
    const twin = link();
    undoManager.execute(new UpdateChildCommand('Rails', home.id, 'w', { rails: undefined, blend: undefined }, { rails: { left: true }, blend: 2 }));
    expect(find(twin.id)).toMatchObject({ rails: { left: true }, blend: 2 });
    undoManager.undo();
    expect(find(twin.id)!.rails).toBeUndefined();
    expect(find(twin.id)!.blend).toBeUndefined();
  });
});
