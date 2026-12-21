// Single steps in node mode: a step's front edge dragged along the flight, its side across it,
// each one undo step; a double-click on stairs opening their node mode; a spiral's nodes left alone.
import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../store/store';
import { undoManager } from '../store/undoManager';
import type { DungeonLayer, StairwayChild } from '../store/types';
import { editedPath, endPathDrag, enterStairsNodeModeAt, movePathDrag, pressPath } from './pathNodeEdit';
import { stairwayFlightOn } from './stairs/resolvedFlight';

const ZOOM = 50;
const layer = () => useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
const way = () => layer().children.find((c) => c.id === 'w') as StairwayChild;

function drag(from: [number, number], to: [number, number]): boolean {
  const took = pressPath({ x: from[0], y: from[1] }, ZOOM);
  movePathDrag({ x: (from[0] + to[0]) / 2, y: (from[1] + to[1]) / 2 });
  movePathDrag({ x: to[0], y: to[1] });
  endPathDrag();
  return took;
}

beforeEach(() => {
  undoManager.clear();
  useStore.getState().resetToDefault();
  useStore.setState((s) => {
    s.grid.snapEnabled = false;
  });
  useStore.getState().setActiveTool('select');
  // Four steps a cell deep, two cells wide, north to south.
  const child: StairwayChild = { id: 'w', name: 'Stairs', childType: 'stairway', visible: true, contours: [[[0, 0], [0, 4]]], width: 2, curve: false, step: 1 };
  useStore.getState().addChild(layer().id, child);
});

describe('stairs in node mode', () => {
  it('opens on a double-click on the steps, whatever is under them', () => {
    expect(enterStairsNodeModeAt({ x: 0.5, y: 2.5 })).toBe(true);
    expect(useStore.getState().selection.selectedIds).toEqual(['w']);
    expect(editedPath()?.path.id).toBe('w');
    expect(enterStairsNodeModeAt({ x: 5, y: 5 })).toBe(false);
  });

  it('drags a step’s front edge along the flight: that step grows, the next shrinks, one undo step', () => {
    enterStairsNodeModeAt({ x: 0.5, y: 2.5 });
    // The first step's front edge, at the middle of its width: (0, 1).
    expect(drag([0, 1], [0, 1.6])).toBe(true);
    expect(way().stepEdges!.map((v) => +v.toFixed(6))).toEqual([0.4, 0.5, 0.75]);
    const f = stairwayFlightOn(layer(), way())!;
    expect(f.treads.map((t) => +(t.to - t.from).toFixed(6))).toEqual([1.6, 0.4, 1, 1]);
    undoManager.undo();
    expect(way().stepEdges).toBeUndefined();
  });

  it('widens one step about its line by its side handle', () => {
    enterStairsNodeModeAt({ x: 0.5, y: 2.5 });
    // The second step's left side, at its middle: left of travel south is east, (1, 1.5).
    expect(drag([1, 1.5], [2, 1.5])).toBe(true);
    expect(way().stepWidths).toEqual([0, 4, 0, 0]);
    const f = stairwayFlightOn(layer(), way())!;
    const [hl, hr] = f.treads[1].corners;
    expect(Math.hypot(hl[0] - hr[0], hl[1] - hr[1])).toBeCloseTo(4);
  });

  it('shows a spiral’s steps, not its nodes: its settings stay where they are', () => {
    useStore.getState().updateChild(layer().id, 'w', { spiral: { cx: 10, cy: 10, inner: 1, start: 0, sweep: 180 }, curve: true, contours: [[[12, 10], [8, 10]]] });
    enterStairsNodeModeAt({ x: 10, y: 12 });
    expect(editedPath()?.path.id).toBe('w');
    // Where a node would be: nothing to drag.
    expect(pressPath({ x: 12, y: 10 }, ZOOM)).toBe(false);
  });

  describe('on the middle floor of a stairwell, cut in half', () => {
    beforeEach(() => {
      useStore.getState().addLevel({ id: 'upper', name: 'First floor', height: 3 }, 0);
      useStore.getState().addLevel({ id: 'lower', name: 'Cellar', height: -3 });
      useStore.getState().updateChild(layer().id, 'w', { toLevelId: 'lower' });
      const up: StairwayChild = { id: 'u', name: 'Stairs 2', childType: 'stairway', visible: true, contours: [[[0, 0], [0, 4]]], width: 2, curve: false, step: 1, toLevelId: 'upper' };
      useStore.getState().addChild(layer().id, up);
    });
    const up = () => layer().children.find((c) => c.id === 'u') as StairwayChild;

    it('opens node mode on the flight that shows where the double-click lands', () => {
      expect(enterStairsNodeModeAt({ x: 0.5, y: 0.5 })).toBe(true);
      expect(editedPath()?.path.id).toBe('w');
      expect(enterStairsNodeModeAt({ x: 0.5, y: 3.5 })).toBe(true);
      expect(editedPath()?.path.id).toBe('u');
    });

    it('gives handles only to the steps it shows, numbered along the whole flight', () => {
      enterStairsNodeModeAt({ x: 0.5, y: 0.5 });
      // The arriving flight shows its top two steps: no handle on its hidden steps' edges.
      expect(drag([0, 3], [0, 3.4])).toBe(false);
      expect(way().stepEdges).toBeUndefined();
      enterStairsNodeModeAt({ x: 0.5, y: 3.5 });
      // The flight going up shows its foot: its third edge, the third in the whole flight.
      expect(drag([0, 3], [0, 3.4])).toBe(true);
      expect(up().stepEdges!.map((v) => +v.toFixed(6))).toEqual([0.25, 0.5, 0.85]);
      // Its last step's side: the fourth width.
      expect(drag([1, 3.7], [2, 3.7])).toBe(true);
      expect(up().stepWidths).toEqual([0, 0, 0, 4]);
    });
  });

  it('widens one step of a spiral by its side handle, both turns', () => {
    for (const sweep of [180, -180]) {
      useStore.getState().updateChild(layer().id, 'w', { spiral: { cx: 10, cy: 10, inner: 1, start: 0, sweep }, curve: true, contours: [[[12, 10], [8, 10]]], stepWidths: undefined, stepEdges: undefined });
      enterStairsNodeModeAt({ x: 10, y: sweep > 0 ? 12 : 8 });
      const t = stairwayFlightOn(layer(), way())!.treads[2];
      const mid: [number, number] = [(t.corners[0][0] + t.corners[1][0] + t.corners[2][0] + t.corners[3][0]) / 4, (t.corners[0][1] + t.corners[1][1] + t.corners[2][1] + t.corners[3][1]) / 4];
      // The handle is on the outer rim whichever way the spiral turns; pulled half a cell further out.
      const out = Math.hypot(mid[0] - 10, mid[1] - 10);
      const at: [number, number] = [10 + ((mid[0] - 10) / out) * 3, 10 + ((mid[1] - 10) / out) * 3];
      const d = Math.hypot(at[0] - mid[0], at[1] - mid[1]);
      const to: [number, number] = [at[0] + ((at[0] - mid[0]) / d) * 0.5, at[1] + ((at[1] - mid[1]) / d) * 0.5];
      expect(drag(at, to)).toBe(true);
      expect(way().stepWidths![2]).toBeGreaterThan(2.5);
      const [hl, hr] = stairwayFlightOn(layer(), way())!.treads[2].corners;
      expect(Math.hypot(hl[0] - hr[0], hl[1] - hr[1])).toBeGreaterThan(2.5);
    }
  });
});
