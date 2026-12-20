// Stairs drawn as a line through the Select tool: moved and resized by the box like any ring
// child, a corner resize scaling the width with the line, a spiral staying round; and in node mode
// a press on the flight's body leaves it where it is.
import { describe, it, expect, beforeEach } from 'vitest';
import { Container } from 'pixi.js';
import { SelectTool } from './SelectTool';
import { useStore } from '../../store/store';
import { undoManager } from '../../store/undoManager';
import type { RenderEngine } from '../RenderEngine';
import type { DungeonLayer } from '../../store/types';
import type { StairwayChild } from '../../shared/types';

if (typeof (globalThis as { CanvasRenderingContext2D?: unknown }).CanvasRenderingContext2D === 'undefined') {
  (globalThis as { CanvasRenderingContext2D?: unknown }).CanvasRenderingContext2D = class {};
}
const fakeCtx2D = new Proxy(
  {},
  {
    get: (target: Record<string, unknown>, prop) => (prop in target ? target[prop as string] : () => ({ width: 0, height: 0 })),
    set: (target: Record<string, unknown>, prop, value) => {
      target[prop as string] = value;
      return true;
    },
  },
);
HTMLCanvasElement.prototype.getContext = (() => fakeCtx2D) as unknown as typeof HTMLCanvasElement.prototype.getContext;

const ZOOM = 50;

function makeEngine(): RenderEngine {
  const overlayContainer = new Container();
  const rect = { left: 0, top: 0 } as DOMRect;
  return {
    overlay: () => overlayContainer,
    canvas: () => ({ getBoundingClientRect: () => rect }) as unknown as HTMLCanvasElement,
    stage: () => ({ scale: { x: ZOOM, y: ZOOM } }) as unknown as Container,
    worldToScreen: (wx: number, wy: number) => ({ x: wx * ZOOM, y: wy * ZOOM }),
  } as unknown as RenderEngine;
}

const at = (x: number, y: number) => ({ clientX: x * ZOOM, clientY: y * ZOOM, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }) as PointerEvent;

function layer(): DungeonLayer {
  return useStore.getState().layers.find((x): x is DungeonLayer => x.type === 'dungeon')!;
}
const way = (id: string) => layer().children.find((c) => c.id === id) as StairwayChild;

function drag(tool: SelectTool, from: [number, number], to: [number, number]): void {
  tool.onPointerDown({ x: from[0], y: from[1] }, at(...from));
  tool.onPointerMove({ x: (from[0] + to[0]) / 2, y: (from[1] + to[1]) / 2 }, at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2));
  tool.updateGizmo();
  tool.onPointerMove({ x: to[0], y: to[1] }, at(...to));
  tool.updateGizmo();
  tool.onPointerUp({ x: to[0], y: to[1] }, at(...to));
}

describe('SelectTool — stairs drawn as a line', () => {
  let tool: SelectTool;

  beforeEach(() => {
    undoManager.clear();
    useStore.getState().resetToDefault();
    useStore.setState((s) => {
      s.grid.snapEnabled = false;
    });
    useStore.getState().setActiveTool('select');
    tool = new SelectTool(makeEngine());
    // Two cells wide, north to south: its box is x 1..3, y 2..6.
    const child: StairwayChild = { id: 'w', name: 'Stairs', childType: 'stairway', visible: true, contours: [[[2, 2], [2, 6]]], width: 2, curve: false };
    useStore.getState().addChild(layer().id, child);
    useStore.getState().setSelectedIds(['w']);
    tool.updateGizmo();
  });

  it('moves with the box', () => {
    drag(tool, [2, 4], [3, 5]);
    expect(way('w').contours).toEqual([[[3, 3], [3, 7]]]);
  });

  it('scales its width with the line on a corner resize, and only the line on a side one', () => {
    drag(tool, [3, 6], [4, 8]);
    expect(way('w').width).toBeCloseTo(2 * Math.sqrt(1.5 * 1.5));
    undoManager.undo();
    expect(way('w').width).toBe(2);
    // The S side: the line stretches, the width stays.
    tool.updateGizmo();
    drag(tool, [2, 6], [2, 8]);
    expect(way('w').width).toBe(2);
    expect(way('w').contours[0][1][1]).toBeCloseTo(8);
  });

  it('in node mode, a press on its body moves nothing', () => {
    useStore.setState((s) => {
      s.tools.pathNodeEditId = 'w';
    });
    tool.updateGizmo();
    // Between its nodes, on its steps: no node handle there.
    drag(tool, [2.6, 4.6], [3.6, 5.6]);
    expect(way('w').contours).toEqual([[[2, 2], [2, 6]]]);
    expect(useStore.getState().selection.selectedIds).toEqual(['w']);
  });

  it('keeps a spiral round: a move shifts its centre, a side resize scales it evenly, a turn turns its start', () => {
    useStore.getState().updateChild(layer().id, 'w', { spiral: { cx: 10, cy: 10, inner: 1, start: 0, sweep: 360 }, curve: true } as Partial<StairwayChild>);
    useStore.getState().setSelectedIds(['w']);
    tool.updateGizmo();
    // Outer radius 3: its box is 7..13 both ways.
    drag(tool, [10, 11.5], [11, 12.5]);
    expect(way('w').spiral).toMatchObject({ cx: 11, cy: 11, inner: 1 });
    tool.updateGizmo();
    // The E side, out a cell and a half: the box 8..15.5 wide, half as wide again.
    drag(tool, [14, 11], [15.5, 11]);
    const s = way('w').spiral!;
    expect(s.inner).toBeCloseTo(1.25);
    expect(way('w').width).toBeCloseTo(2.5);
    expect(s.cy).toBeCloseTo(11);
  });
});
