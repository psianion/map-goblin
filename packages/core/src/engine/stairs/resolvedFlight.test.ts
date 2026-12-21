// A flight between floors as its level shows it: cut by a partner on any layer of the level, not
// by a hidden one; the Shown dial by hand, partner or none; picked where it shows.
import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../../store/store';
import { undoManager } from '../../store/undoManager';
import { createDungeonLayer } from '../../store/factories';
import type { DungeonLayer, StairwayChild } from '../../store/types';
import { getChildFootprint, hitTestChildren } from '../hitTest';
import { cutWork } from '../../shared/stairCuts';
import { stairCutsKey, stairwayFlightOn } from './resolvedFlight';

const state = () => useStore.getState();
const dl = (id: string): DungeonLayer => state().layers.find((l) => l.id === id) as DungeonLayer;
const way = (id: string, toLevelId: string, extra: Partial<StairwayChild> = {}): StairwayChild => ({ id, name: 'Stairs', childType: 'stairway', visible: true, contours: [[[0, 0], [0, 4]]], width: 2, curve: false, step: 1, toLevelId, ...extra });
const child = (layerId: string, id: string) => dl(layerId).children.find((c) => c.id === id) as StairwayChild;
const shownOf = (layerId: string, id: string) => stairwayFlightOn(dl(layerId), child(layerId, id))!.shown;

let home: DungeonLayer;
let second: DungeonLayer;

beforeEach(() => {
  undoManager.clear();
  state().resetToDefault();
  home = state().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
  state().addLevel({ id: 'upper', name: 'First floor', height: 3 }, 0);
  state().addLevel({ id: 'lower', name: 'Cellar', height: -3 });
  state().addLayer(createDungeonLayer('Stairs', home.levelId));
  second = state().layers.find((l): l is DungeonLayer => l.type === 'dungeon' && l.levelId === home.levelId && l.id !== home.id)!;
  state().addChild(home.id, way('down', 'lower'));
});

describe('the cut on a level', () => {
  it('cuts a pair whose partner stands on another layer of the level, and redraws it when the partner moves', () => {
    expect(shownOf(home.id, 'down')).toBeUndefined();
    const before = stairCutsKey(dl(home.id));
    state().addChild(second.id, way('up', 'upper'));
    expect(shownOf(home.id, 'down')).toEqual({ from: 0, to: 2 });
    expect(shownOf(second.id, 'up')).toEqual({ from: 2, to: 4 });
    const cut = stairCutsKey(dl(home.id));
    expect(cut).not.toBe(before);
    // The partner moved half its length along: the cut follows, on the home layer too.
    state().updateChild(second.id, 'up', { contours: [[[0, 2], [0, 6]]] });
    expect(stairCutsKey(dl(home.id))).not.toBe(cut);
    expect(shownOf(home.id, 'down')).toEqual({ from: 0, to: 3 });
  });

  it('cuts nothing with a hidden partner, or one on a hidden layer', () => {
    state().addChild(second.id, way('up', 'upper', { visible: false }));
    expect(shownOf(home.id, 'down')).toBeUndefined();
    state().updateChild(second.id, 'up', { visible: true });
    expect(shownOf(home.id, 'down')).toBeDefined();
    useStore.setState((s) => {
      (s.layers.find((l) => l.id === second.id) as DungeonLayer).visible = false;
    });
    expect(shownOf(home.id, 'down')).toBeUndefined();
  });

  it('works the cut out again only when the level’s stairs change', () => {
    state().addChild(second.id, way('up', 'upper'));
    stairwayFlightOn(dl(home.id), child(home.id, 'down'));
    const searches = cutWork.searches;
    stairwayFlightOn(dl(second.id), child(second.id, 'up'));
    // Something else on the level changes (stairs on their own level): the same cut is read back.
    state().addChild(home.id, { ...way('own', 'upper'), toLevelId: undefined, contours: [[[10, 10], [10, 12]]] });
    expect(shownOf(home.id, 'down')).toEqual({ from: 0, to: 2 });
    expect(cutWork.searches).toBe(searches);
    state().updateChild(second.id, 'up', { width: 3 });
    expect(shownOf(home.id, 'down')).toEqual({ from: 0, to: 2 });
    expect(cutWork.searches).toBe(searches + 1);
  });
});

describe('the Shown dial', () => {
  it('sets the part by hand with no partner', () => {
    state().updateChild(home.id, 'down', { shown: 0.25 });
    expect(shownOf(home.id, 'down')).toEqual({ from: 0, to: 1 });
  });

  it('sets the part by hand over the cut a partner makes', () => {
    state().addChild(second.id, way('up', 'upper', { shown: 0.75 }));
    expect(shownOf(second.id, 'up')).toEqual({ from: 1, to: 4 });
    // Its partner keeps its own cut.
    expect(shownOf(home.id, 'down')).toEqual({ from: 0, to: 2 });
  });
});

describe('picking a cut flight', () => {
  it('takes the flight that shows on each half, by click and by marquee', () => {
    state().addChild(home.id, way('up', 'upper'));
    const layer = dl(home.id);
    expect(hitTestChildren(layer.children, [0, 0.5], layer)?.id).toBe('down');
    expect(hitTestChildren(layer.children, [0, 3.5], layer)?.id).toBe('up');
    // Boxed by the part it shows given its layer, whole without.
    expect(getChildFootprint(child(home.id, 'up'), layer)).toEqual({ x: -1, y: 2, width: 2, height: 2 });
    expect(getChildFootprint(child(home.id, 'up'))).toEqual({ x: -1, y: 0, width: 2, height: 4 });
  });
});
