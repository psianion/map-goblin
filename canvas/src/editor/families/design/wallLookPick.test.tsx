// A wall set or tint picked in the dock's Look strip or the asset browser goes to the wall or
// floor edge in node mode, else the picked walls and floors, as their own; the layer and every
// other wall stay. Under the Wall tool with nothing picked it is the next wall's. Otherwise it
// goes on the layer, and what has a look of its own keeps it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { useStore } from '@/store/store';
import { undoManager } from '@/store/undoManager';
import { createDungeonLayer } from '@/store/factories';
import type { DungeonLayer, ShapeChild, WallSegment } from '@/store/types';
import type { ManifestEntry } from '@dnd/core/src/engine/packManifest';
import { WallTool } from '@dnd/core/src/engine/tools/WallTool';
import { resetAssetPackManager, seedCaveBandPack, seedPack } from '@dnd/core/src/testing/seedCatalog';
import { pickAssetForTool } from '@/editor/models/assetStrip';
import {
  cornerStyleValue,
  lookFloors,
  lookPickLook,
  lookWalls,
  nextWallLook,
  nextWallTintGesture,
  setCornerStyle,
  setWallWidth,
  setWallsSet,
  wallTintGesture,
  wallWidthValue,
} from './wallLook';

vi.mock('@/editor/PackThumbnailCanvas', () => ({ PackThumbnailCanvas: () => <canvas /> }));

import { WallLook } from './LookColumn';

const straight = (set: string): Record<string, ManifestEntry> => ({
  [`${set}_Straight_1x1`]: {
    type: 'wall',
    material: `${set}_Straight`,
    gridSize: '1x1',
    pieceType: 'straight',
    variant: 'A',
    frame: { x: 0, y: 0, w: 200, h: 200 },
    contentRect: { x: 0, y: 66, w: 200, h: 68 },
    set,
    tags: [],
  },
});

const st = () => useStore.getState();
const layer = () => st().layers.find((l) => l.id === 'l1') as DungeonLayer;
const wallOf = (id: string) => layer().standaloneWalls.find((w) => w.id === id)!;

function wall(id: string, y: number, pins: Partial<WallSegment> = {}): WallSegment {
  return { id, points: [[0, y], [4, y]], wallType: 'normal', direction: 'left', color: '#000000', roughness: 0, ...pins };
}

/** A layer on Set_A at width 0.5, w1 following it, w2 pinned to Set_B and a tint of its own. */
function seed(): void {
  const base = createDungeonLayer('Walls', st().ui.activeLevelId);
  const l = {
    ...base,
    id: 'l1',
    style: { ...base.style, wallTextureSetId: 'Set_A', wallTextureTint: '#aaaaaa', wallWidth: 0.5 },
    standaloneWalls: [wall('w1', 0), wall('w2', 3, { textureSetId: 'Set_B', textureTint: '#123456' })],
  };
  useStore.setState((s) => {
    s.layers = [l];
    s.ui.activeLayerId = 'l1';
    s.selection.selectedIds = [];
    s.tools.nodeEditWallId = null;
    s.assets.recentlyUsed = [];
  });
}

/** Everything a pick must leave alone: the layer's style and the other wall. */
const untouched = () => ({ style: structuredClone(layer().style), w2: structuredClone(wallOf('w2')) });

const tile = (name: string, view: ReturnType<typeof render>) => view.getByRole('button', { name }) as HTMLButtonElement;
const tintShown = (view: ReturnType<typeof render>) =>
  (view.getByTestId('design-wall-tint').querySelector('[data-slot="tile-thumb"]') as HTMLElement).style.backgroundColor;

beforeEach(() => {
  undoManager.clear();
  st().resetToDefault();
  seedPack('test-walls', { ...straight('Set_A'), ...straight('Set_B'), ...straight('Set_C') });
  seed();
});
afterEach(() => resetAssetPackManager());

describe('which walls a wall look goes to', () => {
  it('is the drawn wall in node mode, a spine: id naming it as its line', () => {
    st().setNodeEditWall('w1');
    expect(lookWalls(st()).map((w) => w.id)).toEqual(['w1']);
    st().setNodeEditWall('spine:w2');
    expect(lookWalls(st()).map((w) => w.id)).toEqual(['w2']);
  });

  it('is never a floor edge in node mode, nor anything with neither', () => {
    st().setNodeEditWall('floor:0');
    expect(lookWalls(st())).toEqual([]);
    st().setNodeEditWall(null);
    expect(lookWalls(st())).toEqual([]);
  });

  it('is the picked walls without node mode', () => {
    st().setSelectedIds(['w1', 'w2']);
    expect(lookWalls(st()).map((w) => w.id)).toEqual(['w1', 'w2']);
  });
});

describe('a wall set pinned on walls', () => {
  it('changes only those walls, as their own, in one undo step', () => {
    const before = untouched();
    setWallsSet([wallOf('w1')], 'Set_C');
    expect(wallOf('w1').textureSetId).toBe('Set_C');
    // Its width still follows the layer: Set_C is fine at 0.5.
    expect(wallOf('w1').width).toBeUndefined();
    expect(untouched()).toEqual(before);
    undoManager.undo();
    expect(wallOf('w1').textureSetId).toBeUndefined();
    expect(undoManager.canUndo()).toBe(false);
  });

  it('raises the width only to what the set needs', () => {
    seedCaveBandPack('test-cave', { set: 'GG_Cave_Ink', tags: ['cave'] });
    st().updateWall('l1', 'w1', { width: 0.1 });
    st().updateWall('l1', 'w2', { width: 0.8 });
    setWallsSet([wallOf('w1'), wallOf('w2')], 'GG_Cave_Ink');
    expect(wallOf('w1').width).toBe(0.15);
    expect(wallOf('w2').width).toBe(0.8);
    expect(layer().style.wallTextureSetId).toBe('Set_A');
  });
});

describe('node mode after a set pick', () => {
  beforeEach(() => seedCaveBandPack('test-cave', { set: 'GG_Cave_Ink', tags: ['cave'] }));

  it('edits a stone wall turned cave kit as its line, and back again', () => {
    st().setNodeEditWall('w1');
    setWallsSet([wallOf('w1')], 'GG_Cave_Ink');
    expect(st().tools.nodeEditWallId).toBe('spine:w1');
    setWallsSet([wallOf('w1')], 'Set_C');
    expect(st().tools.nodeEditWallId).toBe('w1');
  });

  it('is left alone for picked walls and a floor edge', () => {
    st().setSelectedIds(['w1']);
    setWallsSet([wallOf('w1')], 'GG_Cave_Ink');
    expect(st().tools.nodeEditWallId).toBeNull();
    st().setNodeEditWall('floor:0');
    setWallsSet([wallOf('w2')], 'GG_Cave_Ink');
    expect(st().tools.nodeEditWallId).toBe('floor:0');
  });
});

describe('Width and Corner style in node mode', () => {
  beforeEach(() => {
    st().setActiveTool('select');
    st().updateWall('l1', 'w2', { width: 0.8, cornerStyle: 'rounded' });
  });

  it('show and write the wall in node mode alone, in one undo step each', () => {
    st().setNodeEditWall('w2');
    expect(wallWidthValue(st())).toBe(0.8);
    expect(cornerStyleValue(st())).toBe('rounded');
    const before = { style: structuredClone(layer().style), w1: structuredClone(wallOf('w1')) };
    setWallWidth(useStore, 0.3);
    setCornerStyle(st(), 'sharp');
    expect(wallOf('w2').width).toBe(0.3);
    expect(wallOf('w2').cornerStyle).toBe('sharp');
    expect({ style: layer().style, w1: wallOf('w1') }).toEqual(before);
    undoManager.undo();
    expect(wallOf('w2').cornerStyle).toBe('rounded');
    undoManager.undo();
    expect(wallOf('w2').width).toBe(0.8);
  });

  it('still show and write the layer with a floor edge in node mode that names no floor', () => {
    st().setNodeEditWall('floor:0');
    expect(wallWidthValue(st())).toBe(0.5);
    setWallWidth(useStore, 0.3);
    expect(layer().style.wallWidth).toBe(0.3);
  });
});

describe('the wall tint gesture', () => {
  it('previews on the walls alone and lands one undo step on close', () => {
    const before = untouched();
    const g = wallTintGesture(['w1']);
    g.preview('#ff0000');
    g.preview('#00ff00');
    expect(wallOf('w1').textureTint).toBe('#00ff00');
    g.commit();
    expect(wallOf('w1').textureTint).toBe('#00ff00');
    expect(untouched()).toEqual(before);
    undoManager.undo();
    expect(wallOf('w1').textureTint).toBeUndefined();
    expect(undoManager.canUndo()).toBe(false);
  });
});

describe('a wall piece from the asset browser', () => {
  it('goes on the wall in node mode alone, and node mode stays on', () => {
    st().setActiveTool('select');
    st().setNodeEditWall('w1');
    const before = untouched();
    pickAssetForTool('test-walls:Set_C_Straight_1x1');
    expect(wallOf('w1').textureSetId).toBe('Set_C');
    expect(untouched()).toEqual(before);
    expect(st().tools.nodeEditWallId).toBe('w1');
  });

  it('goes on the picked walls', () => {
    st().setActiveTool('select');
    st().setSelectedIds(['w1', 'w2']);
    pickAssetForTool('test-walls:Set_C_Straight_1x1');
    expect(wallOf('w1').textureSetId).toBe('Set_C');
    expect(wallOf('w2').textureSetId).toBe('Set_C');
    expect(layer().style.wallTextureSetId).toBe('Set_A');
  });

  it('with a floor edge in node mode that names no floor, under the Wall tool, is the next wall’s set', () => {
    st().setActiveTool('wall');
    st().setNodeEditWall('floor:0');
    pickAssetForTool('test-walls:Set_C_Straight_1x1');
    expect(st().tools.settings.wallSet).toBe('Set_C');
    expect(layer().style.wallTextureSetId).toBe('Set_A');
  });
});

describe('the Look strip', () => {
  it('shows the layer’s set and tint with nothing picked', () => {
    const view = render(<WallLook />);
    expect(tile('Set A', view).getAttribute('aria-pressed')).toBe('true');
    expect(tile('Set B', view).getAttribute('aria-pressed')).toBe('false');
    expect(tintShown(view)).toBe('rgb(170, 170, 170)');
    view.unmount();
  });

  it('shows the picked wall’s own set and tint', () => {
    st().setSelectedIds(['w2']);
    const view = render(<WallLook />);
    expect(tile('Set B', view).getAttribute('aria-pressed')).toBe('true');
    expect(tile('Set A', view).getAttribute('aria-pressed')).toBe('false');
    expect(tintShown(view)).toBe('rgb(18, 52, 86)');
    view.unmount();
  });

  it('shows the edited wall’s own set and tint, and a pick goes on it alone', () => {
    st().setNodeEditWall('spine:w2');
    const view = render(<WallLook />);
    expect(tile('Set B', view).getAttribute('aria-pressed')).toBe('true');
    expect(tile('Set A', view).getAttribute('aria-pressed')).toBe('false');
    expect(tintShown(view)).toBe('rgb(18, 52, 86)');

    const before = { style: structuredClone(layer().style), w1: structuredClone(wallOf('w1')) };
    act(() => tile('Set C', view).click());
    expect(wallOf('w2').textureSetId).toBe('Set_C');
    expect({ style: layer().style, w1: wallOf('w1') }).toEqual(before);
    // Set_C is a stone set: node mode now edits the wall stone by stone.
    expect(st().tools.nodeEditWallId).toBe('w2');
    expect(tile('Set C', view).getAttribute('aria-pressed')).toBe('true');
    view.unmount();
  });

  it('with nothing picked still writes the layer, and a wall with its own set keeps it', () => {
    const view = render(<WallLook />);
    act(() => tile('Set C', view).click());
    expect(layer().style.wallTextureSetId).toBe('Set_C');
    expect([wallOf('w2').textureSetId, wallOf('w2').textureTint]).toEqual(['Set_B', '#123456']);
    view.unmount();
  });
});

function floor(id: string, x: number, styleOverrides?: Record<string, unknown>): ShapeChild {
  return {
    id,
    name: id,
    childType: 'shape',
    visible: true,
    shapeType: 'rectangle',
    contours: [[[x, 10], [x + 4, 10], [x + 4, 14], [x, 14]]],
    textureScale: 1,
    textureOffsetX: 0,
    textureOffsetY: 0,
    textureFillRotation: 0,
    textureTint: '#ffffff',
    ...(styleOverrides ? { styleOverrides } : {}),
  };
}

const floorOf = (id: string) => layer().children.find((c) => c.id === id) as ShapeChild;
const F2_PINS = { wallTextureSetId: 'Set_B', wallTextureTint: '#123456', wallWidth: 0.8 };

describe('picked floors', () => {
  beforeEach(() => {
    st().setActiveTool('select');
    useStore.setState((s) => {
      const l = s.layers[0] as DungeonLayer;
      l.children.push(floor('f1', 0), floor('f2', 10, F2_PINS));
      l.mergedFloor = [floor('f1', 0).contours[0], floor('f2', 10).contours[0]];
    });
  });

  /** What a pick on f1 must leave alone: the layer's style, the other floor and the drawn walls. */
  const others = () => ({
    style: structuredClone(layer().style),
    f2: structuredClone(floorOf('f2')),
    w1: structuredClone(wallOf('w1')),
    w2: structuredClone(wallOf('w2')),
  });

  it('take the dock’s wall set as their own, alone, in one undo step', () => {
    st().setSelectedIds(['f1']);
    const before = others();
    const view = render(<WallLook />);
    expect(tile('Set A', view).getAttribute('aria-pressed')).toBe('true');
    act(() => tile('Set C', view).click());
    expect(floorOf('f1').styleOverrides?.wallTextureSetId).toBe('Set_C');
    expect(others()).toEqual(before);
    expect(tile('Set C', view).getAttribute('aria-pressed')).toBe('true');
    undoManager.undo();
    expect(floorOf('f1').styleOverrides).toBeUndefined();
    expect(undoManager.canUndo()).toBe(false);
    view.unmount();
  });

  it('show the picked floor’s own set and tint', () => {
    st().setSelectedIds(['f2']);
    const view = render(<WallLook />);
    expect(tile('Set B', view).getAttribute('aria-pressed')).toBe('true');
    expect(tile('Set A', view).getAttribute('aria-pressed')).toBe('false');
    expect(tintShown(view)).toBe('rgb(18, 52, 86)');
    expect(wallWidthValue(st())).toBe(0.8);
    view.unmount();
  });

  it('take Tint and Width as their own, one undo step each, and show them', () => {
    st().setSelectedIds(['f1']);
    const before = others();
    const g = wallTintGesture([], ['f1']);
    g.preview('#ff0000');
    g.preview('#00ff00');
    expect(floorOf('f1').styleOverrides?.wallTextureTint).toBe('#00ff00');
    g.commit();
    setWallWidth(useStore, 0.3);
    expect(floorOf('f1').styleOverrides).toEqual({ wallTextureTint: '#00ff00', wallWidth: 0.3 });
    expect(lookPickLook(st())?.tint).toBe('#00ff00');
    expect(wallWidthValue(st())).toBe(0.3);
    expect(others()).toEqual(before);
    undoManager.undo();
    expect(floorOf('f1').styleOverrides).toEqual({ wallTextureTint: '#00ff00' });
    undoManager.undo();
    expect(floorOf('f1').styleOverrides).toBeUndefined();
    expect(undoManager.canUndo()).toBe(false);
  });

  it('with a drawn wall picked too, each takes the set in one undo step', () => {
    st().setSelectedIds(['f1', 'w1']);
    const view = render(<WallLook />);
    act(() => tile('Set C', view).click());
    expect(floorOf('f1').styleOverrides?.wallTextureSetId).toBe('Set_C');
    expect(wallOf('w1').textureSetId).toBe('Set_C');
    expect(layer().style.wallTextureSetId).toBe('Set_A');
    undoManager.undo();
    expect(floorOf('f1').styleOverrides).toBeUndefined();
    expect(wallOf('w1').textureSetId).toBeUndefined();
    expect(undoManager.canUndo()).toBe(false);
    view.unmount();
  });

  it('a floor edge in node mode is that floor picked, from the asset browser too', () => {
    st().setNodeEditWall('floor:1');
    expect(lookFloors(st()).map((f) => f.id)).toEqual(['f2']);
    expect(wallWidthValue(st())).toBe(0.8);
    pickAssetForTool('test-walls:Set_C_Straight_1x1');
    expect(floorOf('f2').styleOverrides?.wallTextureSetId).toBe('Set_C');
    expect(floorOf('f1').styleOverrides).toBeUndefined();
    expect(layer().style.wallTextureSetId).toBe('Set_A');
  });

  it('with nothing picked, a layer change keeps every floor’s and wall’s own look', () => {
    const view = render(<WallLook />);
    act(() => tile('Set C', view).click());
    expect(layer().style.wallTextureSetId).toBe('Set_C');
    expect(floorOf('f2').styleOverrides).toEqual(F2_PINS);
    expect(floorOf('f1').styleOverrides).toBeUndefined();
    expect([wallOf('w2').textureSetId, wallOf('w2').textureTint]).toEqual(['Set_B', '#123456']);
    view.unmount();
  });
});

describe('under the Wall tool with nothing picked', () => {
  beforeEach(() => st().setActiveTool('wall'));

  it('the Look set and tint are the next wall’s, which the Wall tool pins on it; nothing placed changes', () => {
    const before = { style: structuredClone(layer().style), w1: structuredClone(wallOf('w1')), w2: structuredClone(wallOf('w2')) };
    const view = render(<WallLook />);
    expect(tile('Set A', view).getAttribute('aria-pressed')).toBe('true');
    act(() => tile('Set C', view).click());
    act(() => nextWallTintGesture().preview('#00ff00'));
    expect(st().tools.settings.wallSet).toBe('Set_C');
    expect(nextWallLook(st())).toEqual({ setId: 'Set_C', tint: '#00ff00' });
    expect(tile('Set C', view).getAttribute('aria-pressed')).toBe('true');
    expect(tintShown(view)).toBe('rgb(0, 255, 0)');
    expect({ style: layer().style, w1: wallOf('w1'), w2: wallOf('w2') }).toEqual(before);
    expect(undoManager.canUndo()).toBe(false);
    view.unmount();

    const tool = new WallTool();
    tool.onPointerDown({ x: 0, y: 6 });
    tool.onPointerDown({ x: 5, y: 6 });
    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
    const drawn = layer().standaloneWalls.find((w) => w.id !== 'w1' && w.id !== 'w2');
    expect([drawn?.textureSetId, drawn?.textureTint]).toEqual(['Set_C', '#00ff00']);
  });
});
