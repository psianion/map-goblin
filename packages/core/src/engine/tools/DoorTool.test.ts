import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

/**
 * PixiJS stubs. The tool owns a real display object now — the placement ghost —
 * and the rows below read what landed in it, so the stubs only have to record
 * parentage and swallow every draw call.
 */
vi.mock('pixi.js', () => {
  class MockContainer {
    label = '';
    alpha = 1;
    tint = 0xffffff;
    children: MockContainer[] = [];
    destroyed = false;
    addChild(child: MockContainer) { this.children.push(child); return child; }
    removeChildren() { const out = this.children; this.children = []; return out; }
    destroy() { this.destroyed = true; }
  }
  class MockGraphics extends MockContainer {
    // The blob ghost paints its state as a colour rather than a container tint,
    // so the rows that read it need the paints kept.
    fills: { color?: number }[] = [];
    // How many lines were started: the preview's marks are counted by it.
    runs = 0;
    moveTo() { this.runs++; return this; }
    lineTo() { return this; }
    arc() { return this; }
    circle() { return this; }
    poly() { return this; }
    closePath() { return this; }
    clear() { this.fills = []; return this; }
    stroke() { return this; }
    fill(style?: { color?: number }) { if (style) this.fills.push(style); return this; }
  }
  class MockSprite extends MockContainer {
    anchor = { set: vi.fn() };
    position = { set: vi.fn() };
    scale = { set: vi.fn() };
    rotation = 0;
  }
  // A flight's ghost is drawn as a mesh over its step art (stairRenderer.ts).
  class MockMeshGeometry {
    addAttribute() {}
    destroy() {}
  }
  class MockMesh extends MockContainer {
    shader: unknown = null;
    visible = true;
    once() { return this; }
  }
  const MockTexture = { EMPTY: { width: 1 }, WHITE: { width: 1, frame: { x: 0, y: 0, width: 1, height: 1 }, source: { width: 1, height: 1 } } };
  const MockShader = { from: () => ({}) };
  return { Container: MockContainer, Graphics: MockGraphics, Sprite: MockSprite, Mesh: MockMesh, MeshGeometry: MockMeshGeometry, Texture: MockTexture, Shader: MockShader };
});

// No pack art in a unit run: every door falls back to its vector glyph.
const MANAGER = vi.hoisted(() => ({ getTextureOrNull: () => null, getInstalledPacks: () => [], getPackManifests: () => [], catalogVersion: 0 }));
vi.mock('../assetPackInstance', () => ({
  getAssetPackManager: () => MANAGER,
}));
vi.mock('../../assets/textureLoader', () => ({ resolveTexture: () => ({ width: 0 }) }));

import { Container } from 'pixi.js';
import { DoorTool, clampDoorWidth, doorHoverLine } from './DoorTool';
import { useStore } from '../../store/store';
import { undoManager } from '../../store/undoManager';
import { createWallRemovalCommand } from '../../store/commands';
import { createDungeonLayer } from '../../store/factories';
import { setNotify } from '../../store/notify';
import { setClipperModule } from '../../geometry/Clipper2Engine';
import type { DoorChild, StairwayChild, WallSegment } from '../../shared/types';
import type { DungeonLayer } from '../../store/types';

/**
 * Same wasm hand-off as roomSync.test.ts — jsdom can't fetch the .wasm, and
 * the blob ghost's room bind is a Clipper2 boolean.
 */
beforeAll(async () => {
  const { readFileSync } = await import('node:fs' as string);
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = readFileSync(
    createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'),
  );
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  setClipperModule(await mod.default({ wasmBinary }));
}, 30_000);

const WALL: WallSegment = {
  id: 'w1',
  points: [[0, 5], [10, 5]],
  wallType: 'normal',
  direction: 'both',
  color: '#333333',
  width: 0.4,
  roughness: 0,
};

function layer(): DungeonLayer {
  const l = useStore.getState().layers.find((x): x is DungeonLayer => x.type === 'dungeon');
  if (!l) throw new Error('default state has no dungeon layer');
  return l;
}

function doors(): DoorChild[] {
  return layer().children.filter((c): c is DoorChild => c.childType === 'door');
}

/** The app always moves before it clicks; the tool relies on that ordering. */
function click(tool: DoorTool, x: number, y: number): void {
  tool.onPointerMove({ x, y });
  tool.onPointerDown({ x, y });
  tool.onPointerUp({ x, y });
}

/** Two clicks inside the shared double-click window — what cycles a door's state. */
function doubleClick(tool: DoorTool, x: number, y: number): void {
  click(tool, x, y);
  click(tool, x, y);
}

/** Press, move in steps past the drag slop, release. */
function drag(tool: DoorTool, from: [number, number], to: [number, number]): void {
  tool.onPointerMove({ x: from[0], y: from[1] });
  tool.onPointerDown({ x: from[0], y: from[1] });
  tool.onPointerMove({ x: (from[0] + to[0]) / 2, y: (from[1] + to[1]) / 2 });
  tool.onPointerMove({ x: to[0], y: to[1] });
  tool.onPointerUp({ x: to[0], y: to[1] });
}

function selectedIds(): string[] {
  return useStore.getState().selection.selectedIds;
}

/** A standalone wall of `length` cells along y = `y`, starting at x = 0. */
function addWall(id: string, length: number, y: number): void {
  useStore.getState().addWall(layer().id, {
    ...structuredClone(WALL),
    id,
    points: [[0, y], [length, y]],
  });
}

/** The tool's ghost container — the one thing it adds to the preview layer. */
interface Ghost {
  children: unknown[];
  tint: number;
  alpha: number;
}

describe('DoorTool', () => {
  let tool: DoorTool;
  let ghost: Ghost;

  beforeEach(() => {
    undoManager.clear();
    useStore.getState().resetToDefault();
    useStore.getState().addWall(layer().id, structuredClone(WALL));
    const preview = new Container();
    tool = new DoorTool(preview);
    ghost = preview.children[0] as unknown as Ghost;
  });

  it('places a closed single door snapped to the wall', () => {
    click(tool, 5, 5.1);
    expect(doors()).toHaveLength(1);
    expect(doors()[0].wallId).toBe('w1');
    expect(doors()[0].state).toBe('closed');
    expect(doors()[0].position[1]).toBeCloseTo(5);
  });

  it('hangs no door on a wall when the click is out of snap range: it stands free on its own piece', () => {
    click(tool, 5, 50);
    expect(doors()).toHaveLength(1);
    expect(doors()[0].wallId).not.toBe('w1');
    expect(layer().standaloneWalls.find((w) => w.id === doors()[0].wallId)).toBeDefined();
  });

  describe('free-standing doors (open floor)', () => {
    const piece = () => layer().standaloneWalls.find((w) => w.id === doors()[0]?.wallId);

    it('a click on open floor makes a piece the door’s width, centred on the click, and the door on it, as one undo step', () => {
      click(tool, 5, 50);
      expect(doors()).toHaveLength(1);
      const p = piece()!;
      expect(p.points).toEqual([[4.5, 50], [5.5, 50]]);
      expect(p.width).toBeUndefined();
      expect(p.color).toBe(layer().style.wallColor);
      expect(doors()[0].position).toEqual([5, 50]);
      expect(doors()[0].angle).toBe(0);
      expect(selectedIds()).toEqual([doors()[0].id]);
      expect(layer().standaloneWalls).toHaveLength(2);
      undoManager.undo();
      expect(doors()).toHaveLength(0);
      expect(layer().standaloneWalls.map((w) => w.id)).toEqual(['w1']);
      undoManager.redo();
      expect(doors()).toHaveLength(1);
      expect(piece()).toBeDefined();
    });

    it('at the tool’s angle 90 the piece stands vertical, as wide as the door', () => {
      useStore.getState().updateToolSettings({ doorAngle: 90, doorWidth: 2 });
      click(tool, 5, 50);
      const [a, b] = piece()!.points;
      expect(a[0]).toBeCloseTo(5);
      expect(b[0]).toBeCloseTo(5);
      expect(Math.abs(b[1] - a[1])).toBeCloseTo(2);
      expect(doors()[0].width).toBe(2);
      expect(doors()[0].angle).toBeCloseTo(Math.PI / 2);
    });

    it('is flagged freestanding, and with the panel’s Freestanding on a click by a wall stands free too', () => {
      click(tool, 5, 50);
      expect(doors()[0].freestanding).toBe(true);
      useStore.getState().updateToolSettings({ doorFreestanding: true, doorAngle: 35 });
      click(tool, 5, 5.1);
      expect(doors()).toHaveLength(2);
      expect(doors()[1].wallId).not.toBe('w1');
      expect(doors()[1].freestanding).toBe(true);
      expect(doors()[1].position).toEqual([5, 5.1]);
      expect(doors()[1].angle).toBeCloseTo((35 * Math.PI) / 180);
    });

    it('over a wall in range placement is unchanged, whatever the tool’s angle', () => {
      useStore.getState().updateToolSettings({ doorAngle: 90 });
      click(tool, 5, 5.1);
      expect(doors()[0].wallId).toBe('w1');
      expect(doors()[0].angle).toBeCloseTo(0);
      expect(layer().standaloneWalls).toHaveLength(1);
    });

    it('a floor edge takes the door only from close by; further in, the door stands free', () => {
      useStore.getState().updateLayer(layer().id, { mergedFloor: [[[20, 20], [30, 20], [30, 30], [20, 30]]] });
      click(tool, 25, 20.3);
      expect(doors()[0].wallId).toBe('');
      click(tool, 25, 21.2);
      expect(doors()).toHaveLength(2);
      expect(doors()[1].wallId).not.toBe('');
      expect(layer().standaloneWalls.some((w) => w.id === doors()[1].wallId)).toBe(true);
    });

    it('the ghost shows the free door at the pointer', () => {
      tool.onPointerMove({ x: 5, y: 50 });
      expect(ghost.children.length).toBeGreaterThan(0);
      expect(ghost.tint).toBe(0xffffff);
    });

    it('Delete on a free door takes its piece too, one undo step; undo brings both back', () => {
      click(tool, 5, 50);
      const id = doors()[0].id;
      tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Delete' }));
      expect(doors()).toHaveLength(0);
      expect(layer().standaloneWalls.map((w) => w.id)).toEqual(['w1']);
      undoManager.undo();
      expect(doors()[0].id).toBe(id);
      expect(piece()).toBeDefined();
    });

    it('a drag moves the door with its piece, one undo step, keeping its angle and width', () => {
      click(tool, 5, 50);
      const id = doors()[0].id;
      const pieceId = doors()[0].wallId;
      drag(tool, [5, 50], [8, 52]);
      expect(doors()[0]).toMatchObject({ id, wallId: pieceId, position: [8, 52], angle: 0, width: 1, freestanding: true });
      expect(piece()!.points).toEqual([[7.5, 52], [8.5, 52]]);
      undoManager.undo();
      expect(doors()[0].position).toEqual([5, 50]);
      expect(piece()!.points).toEqual([[4.5, 50], [5.5, 50]]);
    });

    it('dragged onto another wall it stays on its own piece: no hop, no stray piece', () => {
      click(tool, 5, 50);
      const pieceId = doors()[0].wallId;
      drag(tool, [5, 50], [5, 5.2]);
      expect(doors()[0]).toMatchObject({ wallId: pieceId, angle: 0 });
      expect(doors()[0].position[1]).toBeCloseTo(5.2, 9);
      expect(piece()!.points.map((p) => p[1])).toEqual([doors()[0].position[1], doors()[0].position[1]]);
      expect(layer().standaloneWalls).toHaveLength(2);
      expect(layer().children.filter((c) => c.childType === 'door' && c.wallId === 'w1')).toHaveLength(0);
    });

    it('Escape mid-drag puts the door and its piece back', () => {
      click(tool, 5, 50);
      tool.onPointerMove({ x: 5, y: 50 });
      tool.onPointerDown({ x: 5, y: 50 });
      tool.onPointerMove({ x: 7, y: 51 });
      expect(piece()!.points).toEqual([[6.5, 51], [7.5, 51]]);
      tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(doors()[0].position).toEqual([5, 50]);
      expect(piece()!.points).toEqual([[4.5, 50], [5.5, 50]]);
      expect(undoManager.size()).toBe(1);
    });

    it('Delete on a door on a long wall leaves the wall', () => {
      click(tool, 5, 5.1);
      tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Delete' }));
      expect(doors()).toHaveLength(0);
      expect(layer().standaloneWalls.map((w) => w.id)).toEqual(['w1']);
    });
  });

  describe('between two walls', () => {
    /** A second wall along y = `y`, as long as w1. */
    const facing = (y: number) => useStore.getState().addWall(layer().id, { ...structuredClone(WALL), id: 'w2', points: [[0, y], [10, y]] });

    it('in a corridor’s middle the door spans it, as wide as the gap between the faces', () => {
      facing(7.5);
      useStore.getState().updateWall(layer().id, 'w1', { textureSetId: 'GG_Stone', textureTint: '#aabbcc' });
      tool.onPointerMove({ x: 5, y: 6.25 });
      expect(ghost.children.length).toBeGreaterThan(0);
      expect(ghost.tint).toBe(0xffffff);
      click(tool, 5, 6.25);
      const [d] = doors();
      expect(d.freestanding).toBe(true);
      // 2.5 between the walls' lines, less half of each 0.4 wall.
      expect(d.width).toBeCloseTo(2.1);
      expect(d.position[0]).toBeCloseTo(5);
      expect(d.position[1]).toBeCloseTo(6.25);
      expect(Math.abs(Math.sin(d.angle))).toBeCloseTo(1);
      const piece = layer().standaloneWalls.find((w) => w.id === d.wallId)!;
      expect(piece).toMatchObject({ textureSetId: 'GG_Stone', textureTint: '#aabbcc' });
      expect(Math.abs(piece.points[1][1] - piece.points[0][1])).toBeCloseTo(2.1);
    });

    it('over an erased mouth the door stands across it, edge to edge, in the ring’s wall set', () => {
      // A room 10 by 8 at (20, 20) with a mouth two cells wide erased half a cell into its left wall.
      useStore.getState().updateLayer(layer().id, {
        mergedFloor: [[[20, 20], [30, 20], [30, 28], [20, 28], [20, 25], [20.5, 25], [20.5, 23], [20, 23]]],
        caveOpenings: [[[19, 23], [20.5, 23], [20.5, 25], [19, 25]]],
        style: { ...layer().style, wallTextureSetId: 'GG_Cave_Test' },
      });
      // On the mouth's open edge, and just outside it.
      for (const x of [20.5, 19.6]) {
        click(tool, x, 24.2);
        const d = doors()[doors().length - 1];
        expect(d.freestanding).toBe(true);
        expect(d.width).toBeCloseTo(2);
        expect(d.position[0]).toBeCloseTo(20);
        expect(d.position[1]).toBeCloseTo(24);
        expect(Math.abs(Math.sin(d.angle))).toBeCloseTo(1);
        expect(layer().standaloneWalls.find((w) => w.id === d.wallId)?.textureSetId).toBe('GG_Cave_Test');
      }
    });

    it('with the pointer on one of the walls it hangs along that wall', () => {
      facing(7.5);
      click(tool, 5, 5.2);
      expect(doors()[0].wallId).toBe('w1');
      expect(doors()[0].angle).toBeCloseTo(0);
    });

    it('on a curved floor ring’s short edge, too short for a door, it spans the gap instead', () => {
      // A corridor 2 deep whose top is laid in half-cell edges, as a smoothed ring is.
      const top: [number, number][] = Array.from({ length: 21 }, (_, i) => [i * 0.5, 30]);
      useStore.getState().updateLayer(layer().id, { mergedFloor: [[...top, [10, 32], [0, 32]]] });
      click(tool, 5, 30.1);
      const [d] = doors();
      expect(d.freestanding).toBe(true);
      expect(d.width).toBeCloseTo(2);
      expect(Math.abs(Math.sin(d.angle))).toBeCloseTo(1);
    });

    it('across a gap wider than it may span it hangs along the drawn wall in reach', () => {
      facing(10);
      click(tool, 5, 6);
      expect(doors()[0].wallId).toBe('w1');
      expect(doors()[0].freestanding).toBeUndefined();
    });
  });

  it('places a door on a press with no hover before it', () => {
    // Every helper above hovers first, which is why this went unseen. Activating
    // the tool clears the snap and opens the tool popover over the canvas, so
    // the press that dismisses the popover is routinely the first pointer event
    // the tool sees — and a press that waited for a hover placed nothing and
    // said nothing, so one door took two identical clicks. Touch never hovers.
    tool.onPointerDown({ x: 5, y: 5.1 });
    tool.onPointerUp({ x: 5, y: 5.1 });
    expect(doors()).toHaveLength(1);
    expect(doors()[0].wallId).toBe('w1');
  });

  it('still hangs nothing on a wall from an unhovered press out of snap range', () => {
    tool.onPointerDown({ x: 5, y: 50 });
    tool.onPointerUp({ x: 5, y: 50 });
    expect(doors()).toHaveLength(1);
    expect(doors()[0].wallId).not.toBe('w1');
  });

  it('selects a placed door on a single click without changing it', () => {
    click(tool, 5, 5.1);
    const placed = doors()[0];

    click(tool, 5, 5.1);
    expect(selectedIds()).toEqual([placed.id]);
    // DR10: inspecting must not mutate. Same state, same door, no second door.
    expect(doors()).toHaveLength(1);
    expect(doors()[0].state).toBe('closed');
  });

  it('clears the selection when the click misses every door', () => {
    click(tool, 5, 5.1);
    const placed = doors()[0];
    click(tool, 5, 5.1);
    expect(selectedIds()).toEqual([placed.id]);

    // A click on open floor misses every door: the old one is let go and a
    // free-standing door is placed there, which arrives selected in its stead.
    click(tool, 5, 50);
    expect(selectedIds()).not.toContain(placed.id);
    expect(doors()).toHaveLength(2);
    expect(selectedIds()).toEqual([doors()[1].id]);
  });

  it('opens and shuts on double-click, and never locks', () => {
    click(tool, 5, 5.1);
    expect(doors()[0].state).toBe('closed');

    doubleClick(tool, 5, 5.1);
    expect(doors()[0].state).toBe('open');

    doubleClick(tool, 5, 5.1);
    expect(doors()[0].state).toBe('closed');

    doubleClick(tool, 5, 5.1);
    expect(doors()[0].state).toBe('open');
    expect(doors()).toHaveLength(1);
  });

  it('finds an off-grid door under the pointer itself, not under its grid-snapped point', () => {
    click(tool, 5.3, 5.1);
    const placed = doors()[0];
    useStore.getState().setSelectedIds([]);

    // The pointer is on the door; the grid point it snaps to is past the door's end.
    tool.onPointerMove({ x: 6, y: 5 }, undefined, { x: 5.4, y: 5.1 });
    expect(tool.hoveredDoorId).toBe(placed.id);
    tool.onPointerDown({ x: 6, y: 5 }, undefined, { x: 5.4, y: 5.1 });
    tool.onPointerUp({ x: 6, y: 5 });
    expect(selectedIds()).toEqual([placed.id]);
    expect(doors()).toHaveLength(1);
  });

  it('builds new single and double doors from the kit picked in the dock, and gives an archway none', () => {
    useStore.getState().updateToolSettings({ doorKit: 'wood' });
    click(tool, 5, 5.1);
    expect(doors()[0].kit).toBe('wood');
    useStore.getState().updateToolSettings({ doorStyle: 'archway' });
    click(tool, 8, 5.1);
    expect(doors()[1]).not.toHaveProperty('kit');
  });

  it('places a plain opening when the style is Opening: an archway flagged bare, named Opening', () => {
    useStore.getState().updateToolSettings({ doorStyle: 'archway', doorBare: true });
    click(tool, 5, 5.1);
    expect(doors()[0]).toMatchObject({ style: 'archway', bare: true, name: 'Opening 1' });
    useStore.getState().updateToolSettings({ doorStyle: 'single', doorBare: false });
    click(tool, 8, 5.1);
    expect(doors()[1]).not.toHaveProperty('bare');
  });

  it('leaves a locked door locked on double-click and says where to unlock it', () => {
    const info = vi.fn<(msg: string) => void>();
    setNotify({ warning: vi.fn(), error: vi.fn(), success: vi.fn(), info });
    click(tool, 5, 5.1);
    useStore.getState().updateChild(layer().id, doors()[0].id, { state: 'locked' });
    undoManager.clear();

    doubleClick(tool, 5, 5.1);
    expect(doors()[0].state).toBe('locked');
    expect(undoManager.canUndo()).toBe(false);
    expect(info).toHaveBeenCalledWith('Locked — unlock it in the door card');
  });

  it('leaves a wall archway alone on double-click — an arch has no shut state', () => {
    useStore.getState().updateToolSettings({ doorStyle: 'archway' });
    click(tool, 5, 5.1);
    expect(doors()[0].style).toBe('archway');
    const before = doors()[0].state;

    // L8: occlusion treats an archway as permanently open and the panel hides
    // its state row, so a cycle could only write a value nothing can see — the
    // double-click is a no-op with no undo entry, same as an archway blob.
    doubleClick(tool, 5, 5.1);
    expect(doors()[0].state).toBe(before);
    expect(doors()).toHaveLength(1);
    undoManager.undo();
    expect(doors()).toHaveLength(0);
  });

  it('undoes a cycle back to the previous state', () => {
    click(tool, 5, 5.1);
    doubleClick(tool, 5, 5.1);
    expect(doors()[0].state).toBe('open');
    undoManager.undo();
    expect(doors()[0].state).toBe('closed');
  });

  it('hit-tests where the door resolves, not where it was authored', () => {
    click(tool, 5, 5.1);
    const placed = doors()[0];

    // Node-edit the wall out from under the door: it now draws at y=7, and that
    // is where it has to be clickable — the authored position still says y=5.
    useStore.getState().updateWall(layer().id, 'w1', { points: [[0, 7], [10, 7]] });
    expect(doors()[0].position[1]).toBeCloseTo(5);

    click(tool, 5, 7);
    expect(doors()).toHaveLength(1);
    expect(selectedIds()).toEqual([placed.id]);
  });

  it('slides a door along its wall on drag, clamped to the wall ends', () => {
    click(tool, 5, 5.1);
    drag(tool, [5, 5], [8, 5.1]);
    expect(doors()[0].position[0]).toBeCloseTo(8);
    expect(doors()[0].position[1]).toBeCloseTo(5);

    // The wall runs x 0→10; a door of width 1 stops half a width short of the end.
    drag(tool, [8, 5], [10.8, 5]);
    expect(doors()[0].position[0]).toBeCloseTo(9.5);
    expect(doors()[0].wallId).toBe('w1');
  });

  describe('in a doorway piece between collinear walls', () => {
    const piece = (id: string, a: number, b: number) =>
      useStore.getState().addWall(layer().id, { ...structuredClone(WALL), id, points: [[a, 20], [b, 20]] });
    const pts = (id: string) => layer().standaloneWalls.find((w) => w.id === id)!.points;
    beforeEach(() => {
      piece('L', 0, 8);
      piece('G', 8, 10);
      piece('R', 10, 16);
      useStore.getState().addChild(layer().id, {
        id: 'dw', name: 'Doorway', childType: 'door', visible: true, wallId: 'G', position: [9, 20], angle: 0,
        width: 2, style: 'single', state: 'closed', isSecret: false,
      } as DoorChild);
      undoManager.clear();
    });
    const dw = () => doors().find((d) => d.id === 'dw')!;

    it('slides with the walls following, one undo step for door and walls', () => {
      drag(tool, [9, 20], [12, 20.1]);
      expect(dw().position[0]).toBeCloseTo(12);
      expect(pts('G')).toEqual([[11, 20], [13, 20]]);
      expect(pts('L')).toEqual([[0, 20], [11, 20]]);
      expect(pts('R')).toEqual([[13, 20], [16, 20]]);
      undoManager.undo();
      expect(undoManager.canUndo()).toBe(false);
      expect(dw().position[0]).toBeCloseTo(9);
      expect(pts('L')).toEqual([[0, 20], [8, 20]]);
      expect(pts('R')).toEqual([[10, 20], [16, 20]]);
    });

    it('Escape mid-slide puts the door and the walls back', () => {
      tool.onPointerMove({ x: 9, y: 20 });
      tool.onPointerDown({ x: 9, y: 20 });
      tool.onPointerMove({ x: 11, y: 20 });
      expect(pts('L')).toEqual([[0, 20], [10, 20]]);
      tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(dw().position[0]).toBeCloseTo(9);
      expect(pts('L')).toEqual([[0, 20], [8, 20]]);
      expect(pts('G')).toEqual([[8, 20], [10, 20]]);
      expect(undoManager.canUndo()).toBe(false);
    });

    it('dragged off its run onto another wall, it re-anchors and the walls go back', () => {
      drag(tool, [9, 20], [5, 5.1]);
      expect(dw().wallId).toBe('w1');
      expect(pts('L')).toEqual([[0, 20], [8, 20]]);
      expect(pts('R')).toEqual([[10, 20], [16, 20]]);
    });
  });

  it('leaves the door where it was when the drag leaves every wall', () => {
    click(tool, 5, 5.1);
    drag(tool, [5, 5], [5, 40]);
    expect(doors()[0].position[0]).toBeCloseTo(5);
    expect(doors()[0].position[1]).toBeCloseTo(5);
  });

  it('re-anchors to another wall when the drag crosses to it', () => {
    useStore.getState().addWall(layer().id, {
      ...structuredClone(WALL),
      id: 'w2',
      points: [[0, 9], [10, 9]],
    });
    click(tool, 5, 5.1);
    expect(doors()[0].wallId).toBe('w1');

    drag(tool, [5, 5], [5, 8.9]);
    expect(doors()[0].wallId).toBe('w2');
    expect(doors()[0].position[1]).toBeCloseTo(9);
  });

  it('undoes a whole drag in one step', () => {
    click(tool, 5, 5.1);
    drag(tool, [5, 5], [8, 5.1]);
    expect(doors()[0].position[0]).toBeCloseTo(8);

    undoManager.undo();
    expect(doors()[0].position[0]).toBeCloseTo(5);
  });

  it('puts the door back when Escape interrupts a drag', () => {
    click(tool, 5, 5.1);
    tool.onPointerMove({ x: 5, y: 5 });
    tool.onPointerDown({ x: 5, y: 5 });
    tool.onPointerMove({ x: 8, y: 5.1 });
    expect(doors()[0].position[0]).toBeCloseTo(8);

    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(doors()[0].position[0]).toBeCloseTo(5);
    // The abandoned slide never reaches the undo stack.
    expect(undoManager.canUndo()).toBe(true);
    undoManager.undo();
    expect(doors()).toHaveLength(0);
  });

  it('treats a press that never passes the slop as a click, not a drag', () => {
    click(tool, 5, 5.1);
    const before = doors()[0].position[0];

    tool.onPointerMove({ x: 5, y: 5 });
    tool.onPointerDown({ x: 5, y: 5 });
    tool.onPointerMove({ x: 5.05, y: 5 });
    tool.onPointerUp({ x: 5.05, y: 5 });

    expect(doors()[0].position[0]).toBeCloseTo(before);
    expect(selectedIds()).toEqual([doors()[0].id]);
  });

  it('deletes the selected door and clears the selection', () => {
    click(tool, 5, 5.1);
    click(tool, 5, 5.1);
    expect(selectedIds()).toHaveLength(1);

    // Cursor parked away from the door: only the selection can be the target.
    tool.onPointerMove({ x: 5, y: 50 });
    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(doors()).toHaveLength(0);
    expect(selectedIds()).toEqual([]);

    undoManager.undo();
    expect(doors()).toHaveLength(1);
  });

  it('falls back to the hovered door on Delete when nothing is selected', () => {
    click(tool, 5, 5.1);
    useStore.getState().setSelectedIds([]);

    tool.onPointerMove({ x: 5, y: 5.1 });
    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(doors()).toHaveLength(0);

    undoManager.undo();
    expect(doors()).toHaveLength(1);
  });

  it('deletes nothing with no selection and no door under the cursor', () => {
    click(tool, 5, 5.1);
    useStore.getState().setSelectedIds([]);

    tool.onPointerMove({ x: 5, y: 50 });
    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(doors()).toHaveLength(1);
  });

  it('suppresses the placement ghost while hovering a placed door', () => {
    click(tool, 5, 5.1);
    tool.onPointerMove({ x: 5, y: 5.1 });
    expect(ghost.children).toHaveLength(0);

    tool.onPointerMove({ x: 9, y: 5.1 });
    expect(ghost.children.length).toBeGreaterThan(0);
  });

  // ── Placement ghost ──────────────────────────────────────────────────────

  it('ghosts the door a click would place between its marks, the art at 0.85, untinted', () => {
    tool.onPointerMove({ x: 5, y: 5.1 });
    // The line under the art, the art, then the end dots over it.
    expect(ghost.children).toHaveLength(3);
    expect(ghost.alpha).toBe(1);
    expect((ghost.children[1] as { alpha: number }).alpha).toBe(0.85);
    expect((ghost.children[2] as unknown as { fills: { color?: number }[] }).fills).toEqual([{ color: 0xffffff }, { color: 0xffffff }]);
    expect(ghost.tint).toBe(0xffffff);
    // Nothing was committed by hovering.
    expect(doors()).toHaveLength(0);
  });

  it('draws a passage door’s joins and joined ends over its art, so no leaf or jamb hides them', () => {
    useStore.getState().addWall(layer().id, { ...structuredClone(WALL), id: 'w2', points: [[0, 7.5], [10, 7.5]] });
    tool.onPointerMove({ x: 5, y: 6.25 });
    expect(ghost.children).toHaveLength(3);
    const [under, art, over] = ghost.children as unknown as { alpha: number; runs: number; fills: { color?: number }[] }[];
    expect(art.alpha).toBe(0.85);
    // Under the art: the line alone, casing and core.
    expect(under.runs).toBe(2);
    expect(under.fills).toEqual([]);
    // Over it: both joins, casing and core each, and a white dot at each end.
    expect(over.runs).toBe(4);
    expect(over.fills).toEqual([{ color: 0xffffff }, { color: 0xffffff }]);
  });

  it('says on the status bar what kind of door the click would place, and nothing once the ghost goes', () => {
    tool.onPointerMove({ x: 5, y: 5.1 });
    expect(doorHoverLine()).toBe('Door on this wall');
    tool.onPointerMove({ x: 5, y: 50 });
    expect(doorHoverLine()).toBe('Free-standing door, no wall within a cell');
    click(tool, 5, 5.1);
    tool.onPointerMove({ x: 5.6, y: 5.1 });
    expect(doorHoverLine()).toBe('Overlaps another door');
    tool.cancel();
    expect(doorHoverLine()).toBeNull();
  });

  it('across a corridor the status bar says the door joins both walls', () => {
    useStore.getState().addWall(layer().id, { ...structuredClone(WALL), id: 'w2', points: [[0, 7.5], [10, 7.5]] });
    tool.onPointerMove({ x: 5, y: 6.25 });
    expect(doorHoverLine()).toBe('Door across this passage, joined to both walls');
  });

  it('with no wall in snap range the ghost is the free-standing door, not the wall’s', () => {
    tool.onPointerMove({ x: 5, y: 5.1 });
    const onWall = ghost.children[0];
    expect(ghost.children.length).toBeGreaterThan(0);

    tool.onPointerMove({ x: 5, y: 50 });
    expect(ghost.children.length).toBeGreaterThan(0);
    expect(ghost.children[0]).not.toBe(onWall);
  });

  it('drops the ghost once the door it was showing is placed', () => {
    click(tool, 5, 5.1);
    expect(doors()).toHaveLength(1);
    expect(ghost.children).toHaveLength(0);
  });

  it('drops the ghost when the tool is cancelled', () => {
    tool.onPointerMove({ x: 5, y: 5.1 });
    tool.cancel();
    expect(ghost.children).toHaveLength(0);
  });

  it('reds the ghost where the click would overlap a placed door', () => {
    click(tool, 5, 5.1);
    // Outside the door's hit radius (0.5) but inside the overlap span (1.0):
    // the click would be silently refused, so the ghost has to say so.
    tool.onPointerMove({ x: 5.6, y: 5.1 });
    expect(ghost.children.length).toBeGreaterThan(0);
    expect(ghost.tint).toBe(0xcc3344);

    tool.onPointerDown({ x: 5.6, y: 5.1 });
    expect(doors()).toHaveLength(1);
  });

  it('fits a door wider than its wall to the wall instead of redding the ghost', () => {
    // The width setting overhangs the wall it is aimed at.
    addWall('long', 7, 20);
    useStore.getState().updateToolSettings({ doorWidth: 8 });

    tool.onPointerMove({ x: 3, y: 20.1 });
    expect(ghost.children.length).toBeGreaterThan(0);
    expect(ghost.tint).toBe(0xffffff);

    tool.onPointerDown({ x: 3, y: 20.1 });
    tool.onPointerUp({ x: 3, y: 20.1 });
    expect(doors()).toHaveLength(1);
    expect(doors()[0].wallId).toBe('long');
    expect(doors()[0].width).toBeCloseTo(7);
  });

  // ── The chosen width, fitted to the wall ─────────────────────────────────
  // A door used to swell to fill any wall of six cells or less, so the width in
  // the panel was a suggestion the tool ignored on exactly the short walls a DM
  // is most likely to be aiming at. It is the width, never more; only a wall
  // shorter than it takes it down to the wall's own length.

  it('keeps the chosen width on a short wall instead of filling it', () => {
    addWall('stub', 3, 20);
    click(tool, 0.5, 20.1);

    expect(doors()[0].width).toBe(1);
    expect(doors()[0].position[1]).toBeCloseTo(20);
  });

  it('keeps the chosen width on a floor-ring edge too', () => {
    useStore.getState().updateLayer(layer().id, {
      mergedFloor: [[[0, 30], [4, 30], [4, 34], [0, 34]]],
    });
    click(tool, 1, 30.1);

    const placed = doors()[0];
    expect(placed.wallId).toBe(''); // FLOOR_ANCHORED — the ring has no stable id
    expect(placed.width).toBe(1);
    expect(placed.position[0]).toBeCloseTo(1);
  });

  // ── The raw pointer over a thick wall off the snap grid ──────────────────
  // A wall on a half-cell line is half a cell from every whole-cell snapped point, so the
  // snapped point alone missed it; the raw pointer over the wall's drawn body is on it.

  /** Hover then press and release with the snapped point and the raw pointer apart. */
  function clickRaw(t: DoorTool, snapped: [number, number], raw?: [number, number]): void {
    const p = { x: snapped[0], y: snapped[1] };
    const r = raw && { x: raw[0], y: raw[1] };
    t.onPointerMove(p, undefined, r);
    t.onPointerDown(p, undefined, r);
    t.onPointerUp(p);
  }

  describe('a thick floor-ring edge on a half-cell line', () => {
    beforeEach(() => {
      useStore.getState().updateLayer(layer().id, {
        style: { ...layer().style, wallWidth: 0.8 },
        mergedFloor: [[[0, 20.5], [10, 20.5], [10, 30.5], [0, 30.5]]],
      } as Partial<DungeonLayer>);
    });

    it('hangs the door on the edge when the raw pointer is over it, at the snapped point along it', () => {
      clickRaw(tool, [5, 20], [5.2, 20.2]);
      expect(doors()).toHaveLength(1);
      const placed = doors()[0];
      expect(placed.wallId).toBe(''); // FLOOR_ANCHORED — the ring has no stable id
      expect(placed.freestanding).toBeFalsy();
      expect(placed.position[0]).toBeCloseTo(5);
      expect(placed.position[1]).toBeCloseTo(20.5);
    });

    it('places as before when the raw pointer is off the wall, or absent', () => {
      clickRaw(tool, [5, 20], [5, 19.8]);
      clickRaw(tool, [2, 20]);
      expect(doors()).toHaveLength(2);
      // Half a cell out with nothing nearer, the door stands free, as it did.
      expect(doors()[0].freestanding).toBe(true);
      expect(doors()[1].freestanding).toBe(true);
    });
  });

  it('hangs the door on a thick drawn wall on a half-cell line when the raw pointer is over it', () => {
    useStore.getState().addWall(layer().id, { ...structuredClone(WALL), id: 'thick', points: [[0, 20.5], [10, 20.5]], width: 0.8 });
    clickRaw(tool, [5, 20], [5.2, 20.2]);
    expect(doors()).toHaveLength(1);
    expect(doors()[0].wallId).toBe('thick');
    expect(doors()[0].position[0]).toBeCloseTo(5);
    expect(doors()[0].position[1]).toBeCloseTo(20.5);
  });

  it('keeps the width setting on a long wall', () => {
    click(tool, 5, 5.1);
    expect(doors()[0].width).toBe(1);
    expect(doors()[0].position[0]).toBeCloseTo(5);
  });

  it('accepts a door exactly as wide as its wall', () => {
    // The too-wide rule has to be `>` past an epsilon, or a door sized to the
    // wall it is aimed at would be refused on float noise alone.
    addWall('stub', 2, 20);
    useStore.getState().updateToolSettings({ doorWidth: 2 });
    click(tool, 1, 20.1);
    expect(doors()).toHaveLength(1);
    expect(doors()[0].width).toBeCloseTo(2);
  });

  it('fits a door to a wall shorter than the width asked for', () => {
    addWall('stub', 1.5, 20);
    useStore.getState().updateToolSettings({ doorWidth: 3 });

    tool.onPointerMove({ x: 0.75, y: 20.1 });
    expect(ghost.tint).toBe(0xffffff);
    tool.onPointerDown({ x: 0.75, y: 20.1 });
    tool.onPointerUp({ x: 0.75, y: 20.1 });
    expect(doors()).toHaveLength(1);
    expect(doors()[0].wallId).toBe('stub');
    expect(doors()[0].width).toBeCloseTo(1.5);
    expect(doors()[0].position[0]).toBeCloseTo(0.75);
  });

  // ── Per-style minimum widths ─────────────────────────────────────────────
  // A double door is two leaves, a portcullis a row of bars, an archway a jamb
  // either side: none of them survive being squeezed into a single cell.

  it('widens a narrow setting up to the style minimum', () => {
    // The setting would otherwise stand at 1.
    useStore.getState().updateToolSettings({ doorStyle: 'double', doorWidth: 1 });
    click(tool, 5, 5.1);
    expect(doors()[0].width).toBe(2);
  });

  it('leaves a single door on the width it was given', () => {
    useStore.getState().updateToolSettings({ doorStyle: 'single', doorWidth: 1 });
    click(tool, 5, 5.1);
    expect(doors()[0].width).toBe(1);
  });

  it('passes over a wall too short for the style: the door stands free instead of a red ghost', () => {
    // A double needs 2 cells and the wall has 1.5, so it cannot hang there; red is
    // left for an overlap with another door.
    addWall('stub', 1.5, 20);
    useStore.getState().updateToolSettings({ doorStyle: 'double' });

    tool.onPointerMove({ x: 0.75, y: 20.1 });
    expect(ghost.tint).toBe(0xffffff);
    tool.onPointerDown({ x: 0.75, y: 20.1 });
    tool.onPointerUp({ x: 0.75, y: 20.1 });
    expect(doors()).toHaveLength(1);
    expect(doors()[0].wallId).not.toBe('stub');
    expect(doors()[0].freestanding).toBe(true);
  });

  it('removing a wall cascades to the doors attached to it', () => {
    click(tool, 5, 5.1);
    expect(doors()).toHaveLength(1);

    undoManager.execute(createWallRemovalCommand(layer().id, 'w1'));
    expect(doors()).toHaveLength(0);
    expect(layer().standaloneWalls).toHaveLength(0);

    undoManager.undo();
    expect(doors()).toHaveLength(1);
    expect(layer().standaloneWalls).toHaveLength(1);
  });
});

describe('DoorTool — locked layer (DR10 carve-out, F4/F2)', () => {
  let tool: DoorTool;
  let warning: ReturnType<typeof vi.fn<(msg: string) => void>>;

  beforeEach(() => {
    undoManager.clear();
    useStore.getState().resetToDefault();
    useStore.getState().addWall(layer().id, structuredClone(WALL));
    const preview = new Container();
    tool = new DoorTool(preview);
    warning = vi.fn();
    setNotify({ warning, error: vi.fn(), success: vi.fn(), info: vi.fn() });
  });

  it('still selects a door for inspection on a locked layer (DR10)', () => {
    click(tool, 5, 5.1);
    const placed = doors()[0];
    useStore.getState().updateLayer(layer().id, { locked: true });

    click(tool, 5, 5.1);
    expect(selectedIds()).toEqual([placed.id]);
    expect(doors()[0].state).toBe('closed');
    expect(warning).not.toHaveBeenCalled();
  });

  it('blocks cycling a door on a locked layer', () => {
    click(tool, 5, 5.1);
    useStore.getState().updateLayer(layer().id, { locked: true });

    doubleClick(tool, 5, 5.1);
    expect(doors()[0].state).toBe('closed');
    expect(warning).toHaveBeenCalledWith('Layer is locked');
  });

  it('blocks placing a new door on a locked layer', () => {
    useStore.getState().updateLayer(layer().id, { locked: true });
    click(tool, 8, 5.1);
    expect(doors()).toHaveLength(0);
    expect(warning).toHaveBeenCalledWith('Layer is locked');
  });

  it('blocks dragging a selected door on a locked layer, warning once the drag starts', () => {
    click(tool, 5, 5.1);
    useStore.getState().updateLayer(layer().id, { locked: true });
    // The press itself is a select (allowed); crossing DRAG_SLOP is what a
    // locked layer refuses.
    drag(tool, [5, 5], [8, 5.1]);
    expect(doors()[0].position[0]).toBeCloseTo(5);
    expect(warning).toHaveBeenCalledWith('Layer is locked');
  });

  it('refuses placement and selection on a hidden layer', () => {
    click(tool, 5, 5.1);
    const before = doors()[0];
    useStore.getState().setSelectedIds([]);
    useStore.getState().updateLayer(layer().id, { visible: false });

    click(tool, 5, 5.1);
    // Nothing to inspect if the layer isn't even drawn — selection is refused too.
    expect(selectedIds()).toEqual([]);
    expect(doors()).toEqual([before]);
    expect(warning).toHaveBeenCalledWith('Layer is hidden');
  });

  it('blocks deleting the selected door on a locked layer (F2)', () => {
    click(tool, 5, 5.1);
    click(tool, 5, 5.1); // select
    useStore.getState().updateLayer(layer().id, { locked: true });

    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(doors()).toHaveLength(1);
    expect(warning).toHaveBeenCalledWith('Layer is locked');
  });

  it('blocks deleting the hovered door on a hidden layer (F2)', () => {
    click(tool, 5, 5.1);
    useStore.getState().setSelectedIds([]);
    tool.onPointerMove({ x: 5, y: 5.1 });
    useStore.getState().updateLayer(layer().id, { visible: false });

    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(doors()).toHaveLength(1);
    expect(warning).toHaveBeenCalledWith('Layer is hidden');
  });
});

describe('DoorTool — effective visibility under solo (F1)', () => {
  let tool: DoorTool;
  let warning: ReturnType<typeof vi.fn<(msg: string) => void>>;

  beforeEach(() => {
    undoManager.clear();
    useStore.getState().resetToDefault();
    useStore.getState().addWall(layer().id, structuredClone(WALL));
    const preview = new Container();
    tool = new DoorTool(preview);
    warning = vi.fn();
    setNotify({ warning, error: vi.fn(), success: vi.fn(), info: vi.fn() });
  });

  // The gate used to read the raw `visible` flag, which solo never touches —
  // soloing a different layer left the active-but-unsoloed one editable even
  // though the panel and canvas both show it hidden.
  it('blocks placing a new door once another layer is soloed', () => {
    const other = createDungeonLayer('Layer 2');
    useStore.getState().addLayer(other);
    useStore.getState().toggleSoloLayer(other.id); // active layer is now effectively hidden

    click(tool, 8, 5.1);
    expect(doors()).toHaveLength(0);
    expect(warning).toHaveBeenCalledWith('Layer is hidden');
  });

  it('blocks cycling a door once another layer is soloed', () => {
    click(tool, 5, 5.1);
    const other = createDungeonLayer('Layer 2');
    useStore.getState().addLayer(other);
    useStore.getState().toggleSoloLayer(other.id);

    doubleClick(tool, 5, 5.1);
    expect(doors()[0].state).toBe('closed');
    expect(warning).toHaveBeenCalledWith('Layer is hidden');
  });
});


describe('clampDoorWidth', () => {
  // Single→double bumps up; the reverse used to leave the bumped width behind,
  // which on a 1-cell wall is the overhang the placement tool draws in red.
  it('clamps down to the host wall when the style no longer needs the width', () => {
    expect(clampDoorWidth(2, 'single', 1)).toBe(1);
  });

  it('leaves a wide single alone on a wall long enough to hold it', () => {
    expect(clampDoorWidth(2, 'single', 6)).toBe(2);
  });

  it('still raises a narrow door to its style minimum', () => {
    expect(clampDoorWidth(1, 'double', 6)).toBe(2);
  });

  it('keeps the style minimum when the wall is too short for any legal width', () => {
    // Nothing fits, so narrowing further would only swap one invalid door for another.
    expect(clampDoorWidth(2, 'double', 1)).toBe(2);
  });

  it('does not clamp a detached door, which has no opening to fit', () => {
    expect(clampDoorWidth(3, 'single', Infinity)).toBe(3);
  });

  it('agrees with the placement rule the ghost turns red on', () => {
    const wallLength = 1.5;
    for (const width of [0.5, 1, 2, 3, 4]) {
      expect(clampDoorWidth(width, 'single', wallLength)).toBeLessThanOrEqual(wallLength);
    }
  });

  it('lets an Opening be one cell, and every other wide style still two', () => {
    expect(clampDoorWidth(1, 'archway', 6, true)).toBe(1);
    expect(clampDoorWidth(1, 'archway', 6)).toBe(2);
    expect(clampDoorWidth(1, 'double', 6, true)).toBe(2);
    expect(clampDoorWidth(1, 'portcullis', 6, true)).toBe(2);
    expect(clampDoorWidth(1, 'single', 6)).toBe(1);
  });
});

describe('DoorTool, Stairs style', () => {
  let tool: DoorTool;
  let ghost: Ghost;
  // A +2 cliff, 10..14 square; its outline starts at (10, 10) and runs east along y 10.
  const PLATEAU = { id: 'p1', name: 'Plateau 1', childType: 'plateau', visible: true, contours: [[[10, 10], [14, 10], [14, 14], [10, 14]]], height: 2, edge: 'cliff' };
  const plateau = () => layer().children.find((c) => c.id === 'p1') as unknown as { stairs?: { id: string; ring: number; from: number; to: number; kit?: string }[] };
  const spans = () => (plateau().stairs ?? []).map(({ ring, from, to }) => ({ ring, from, to }));

  beforeEach(() => {
    undoManager.clear();
    useStore.getState().resetToDefault();
    useStore.setState((s) => {
      (s.layers.find((l) => l.type === 'dungeon') as DungeonLayer).children.push(structuredClone(PLATEAU) as never);
    });
    useStore.getState().updateToolSettings({ doorStairs: true, doorWidth: 2 });
    const preview = new Container();
    tool = new DoorTool(preview);
    ghost = preview.children[0] as unknown as Ghost;
  });

  it('shows the flight on a plateau edge, and nothing off every edge', () => {
    tool.onPointerMove({ x: 12.3, y: 9.8 });
    expect(ghost.children.length).toBeGreaterThan(0);
    expect(ghost.tint).toBe(0xffffff);
    tool.onPointerMove({ x: 12, y: 12 });
    expect(ghost.children).toHaveLength(0);
  });

  it('lays a flight Width cells wide on the edge, picked, in one undo step', () => {
    click(tool, 12.3, 9.8);
    expect(spans()).toEqual([{ ring: 0, from: 1, to: 3 }]);
    expect(selectedIds()).toEqual([`stairs:p1:${plateau().stairs![0].id}`]);
    expect(doors()).toHaveLength(0);
    undoManager.undo();
    expect(spans()).toEqual([]);
  });

  it('picks stairs on a click without changing them, and lays none over them', () => {
    click(tool, 12.3, 9.8);
    const id = selectedIds()[0];
    useStore.getState().setSelectedIds([]);
    click(tool, 12, 9);
    expect(selectedIds()).toEqual([id]);
    expect(spans()).toEqual([{ ring: 0, from: 1, to: 3 }]);
  });

  it('slides picked stairs along the edge in one undo step, keeping their width', () => {
    click(tool, 12.3, 9.8);
    drag(tool, [12, 9.5], [10.6, 9.5]);
    expect(spans()).toEqual([{ ring: 0, from: 0, to: 2 }]);
    undoManager.undo();
    expect(spans()).toEqual([{ ring: 0, from: 1, to: 3 }]);
  });

  it('picks stairs with any style, and never lays a door on them', () => {
    click(tool, 12.3, 9.8);
    const id = selectedIds()[0];
    useStore.getState().setSelectedIds([]);
    for (const doorStyle of ['single', 'double', 'archway'] as const) {
      useStore.getState().updateToolSettings({ doorStairs: false, doorStyle, doorFreestanding: true });
      tool.onPointerMove({ x: 12, y: 9.5 });
      expect(ghost.children).toHaveLength(0);
      click(tool, 12, 9.5);
      expect(selectedIds()).toEqual([id]);
      expect(doors()).toHaveLength(0);
      useStore.getState().setSelectedIds([]);
    }
  });

  it('says why it lays no flight round a sharp corner of a brushed outline', () => {
    const corners: [number, number][] = [[10, 10], [14, 10], [14, 14], [10, 14]];
    const fine = corners.flatMap((a, k) => {
      const b = corners[(k + 1) % 4];
      return Array.from({ length: 8 }, (_, j): [number, number] => [a[0] + ((b[0] - a[0]) * j) / 8, a[1] + ((b[1] - a[1]) * j) / 8]);
    });
    useStore.setState((s) => {
      const p = (s.layers.find((l) => l.type === 'dungeon') as DungeonLayer).children.find((c) => c.id === 'p1') as unknown as { contours: [number, number][][] };
      p.contours = [fine];
    });
    useStore.getState().updateToolSettings({ doorWidth: 1 });
    const warning = vi.fn();
    setNotify({ warning, error: vi.fn(), success: vi.fn(), info: vi.fn() });
    click(tool, 13.95, 9.9);
    expect(spans()).toEqual([]);
    expect(warning).toHaveBeenCalledWith(expect.stringMatching(/corner/i));
  });

  it('deletes the picked stairs, the cliff whole again', () => {
    click(tool, 12.3, 9.8);
    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(plateau().stairs).toBeUndefined();
    expect(selectedIds()).toEqual([]);
  });

  it('gives new stairs the dock’s step and shade', () => {
    useStore.getState().updateToolSettings({ stairStep: 0.5, stairShade: 0.4 });
    click(tool, 12.3, 9.8);
    expect(plateau().stairs![0]).toMatchObject({ step: 0.5, shade: 0.4 });
  });

  it('drags the picked flight’s length by the handle at its foot, one undo step', () => {
    click(tool, 12.3, 9.8);
    // The flight runs north off the edge at y 10, two cells: its foot at (12, 8).
    drag(tool, [12, 8], [12, 6.5]);
    expect((plateau().stairs![0] as { length?: number }).length).toBe(3.5);
    undoManager.undo();
    expect((plateau().stairs![0] as { length?: number }).length).toBeUndefined();
  });

  const stairways = () => layer().children.filter((c): c is StairwayChild => c.childType === 'stairway');

  it('draws stairs as a line with the Line shape: clicked nodes, Enter ends them, one undo step', () => {
    useStore.getState().updateToolSettings({ stairShape: 'line' });
    click(tool, 2, 2);
    click(tool, 2, 6);
    click(tool, 5, 6);
    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(stairways()).toHaveLength(1);
    expect(stairways()[0]).toMatchObject({ width: 2, curve: false, contours: [[[2, 2], [2, 6], [5, 6]]] });
    expect(selectedIds()).toEqual([stairways()[0].id]);
    undoManager.undo();
    expect(stairways()).toHaveLength(0);
  });

  it('makes a straight flight of a double-click with the Line shape', () => {
    useStore.getState().updateToolSettings({ stairShape: 'line' });
    doubleClick(tool, 2, 2);
    expect(stairways()[0].contours).toEqual([[[2, 2], [2, 4]]]);
  });

  it('drags a spiral out from its centre with the Spiral shape: a curved flight about 300 degrees round', () => {
    useStore.getState().updateToolSettings({ stairShape: 'spiral' });
    drag(tool, [4, 4], [7, 4]);
    expect(stairways()).toHaveLength(1);
    const [way] = stairways();
    expect(way.curve).toBe(true);
    const nodes = way.contours[0];
    expect(nodes).toHaveLength(7);
    // On a circle round the centre, its line half the width in from the drag's reach.
    for (const [x, y] of nodes) expect(Math.hypot(x - 4, y - 4)).toBeCloseTo(2);
    const turn = Math.atan2(nodes[6][1] - 4, nodes[6][0] - 4) - Math.atan2(nodes[0][1] - 4, nodes[0][0] - 4);
    expect(((turn + 2 * Math.PI) % (2 * Math.PI)) * (180 / Math.PI)).toBeCloseTo(300);
  });

  it('saves a spiral’s own settings: its width the drag’s reach less its inner radius, whatever the dock’s Width', () => {
    useStore.getState().updateToolSettings({ stairShape: 'spiral', doorWidth: 1 });
    drag(tool, [4, 4], [10, 4]);
    expect(stairways()[0]).toMatchObject({ spiral: { cx: 4, cy: 4, inner: 2, start: 0, sweep: 300 }, width: 4 });
  });

  it('starts the next flight on Same level after one is led to another', () => {
    useStore.getState().addLevel({ id: 'upper', name: 'Upper' }, 0);
    useStore.getState().addLayer({ ...layer(), id: 'upper-layer', name: 'Upper', levelId: 'upper', children: [] });
    useStore.getState().updateToolSettings({ stairShape: 'line', stairLeadsTo: 'above' });
    doubleClick(tool, 2, 2);
    expect(stairways()[0].toLevelId).toBe('upper');
    expect(useStore.getState().tools.settings.stairLeadsTo).toBeUndefined();
  });

  it('picks a stairway on a click and deletes it with Delete', () => {
    useStore.getState().updateToolSettings({ stairShape: 'line' });
    doubleClick(tool, 2, 2);
    useStore.getState().setSelectedIds([]);
    click(tool, 2, 3);
    expect(selectedIds()).toEqual([stairways()[0].id]);
    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(stairways()).toHaveLength(0);
  });
});

describe('DoorTool, a cave mouth with the Opening style', () => {
  let tool: DoorTool;
  let ghost: Ghost;
  // The same +2 cliff, 10..14 square, its kit with no entrance pieces: a mouth is a plain gap.
  const PLATEAU = { id: 'p1', name: 'Plateau 1', childType: 'plateau', visible: true, contours: [[[10, 10], [14, 10], [14, 14], [10, 14]]], height: 2, edge: 'cliff' };
  type Mouth = { id: string; ring: number; from: number; to: number; mouth?: [number, number] };
  const plateau = () => layer().children.find((c) => c.id === 'p1') as unknown as { entrances?: Mouth[]; stairs?: unknown[] };
  const spans = () => (plateau().entrances ?? []).map(({ ring, from, to, mouth }) => ({ ring, from, to, mouth }));

  beforeEach(() => {
    undoManager.clear();
    useStore.getState().resetToDefault();
    useStore.setState((s) => {
      (s.layers.find((l) => l.type === 'dungeon') as DungeonLayer).children.push(structuredClone(PLATEAU) as never);
    });
    useStore.getState().updateToolSettings({ doorStairs: false, doorStyle: 'archway', doorBare: true, doorWidth: 2 });
    const preview = new Container();
    tool = new DoorTool(preview);
    ghost = preview.children[0] as unknown as Ghost;
  });

  it('shows the mouth on a cliff edge', () => {
    tool.onPointerMove({ x: 12.3, y: 9.8 });
    expect(ghost.children.length).toBeGreaterThan(0);
    expect(ghost.tint).toBe(0xffffff);
  });

  it('makes a mouth Width cells wide on the edge, its gap the whole span, picked, in one undo step, and no wall Opening', () => {
    click(tool, 12.3, 9.8);
    expect(spans()).toEqual([{ ring: 0, from: 1, to: 3, mouth: [1, 3] }]);
    expect(selectedIds()).toEqual([`entrance:p1:${plateau().entrances![0].id}`]);
    expect(doors()).toHaveLength(0);
    undoManager.undo();
    expect(spans()).toEqual([]);
  });

  it('picks a mouth on a click whatever the style, and lays nothing over it', () => {
    click(tool, 12.3, 9.8);
    const id = selectedIds()[0];
    for (const settings of [{ doorStairs: true }, { doorStairs: false, doorStyle: 'single' as const, doorBare: false, doorFreestanding: true }]) {
      useStore.getState().setSelectedIds([]);
      useStore.getState().updateToolSettings(settings);
      click(tool, 12, 9.6);
      expect(selectedIds()).toEqual([id]);
      expect(doors()).toHaveLength(0);
      expect(plateau().stairs).toBeUndefined();
      expect(spans()).toHaveLength(1);
    }
  });

  it('slides a picked mouth along the edge in one undo step, keeping its width', () => {
    click(tool, 12.3, 9.8);
    drag(tool, [12, 9.6], [10.6, 9.6]);
    expect(spans()).toEqual([{ ring: 0, from: 0, to: 2, mouth: [0, 2] }]);
    undoManager.undo();
    expect(spans()).toEqual([{ ring: 0, from: 1, to: 3, mouth: [1, 3] }]);
  });

  it('deletes the picked mouth, the cliff whole again', () => {
    click(tool, 12.3, 9.8);
    tool.onKeyDown(new KeyboardEvent('keydown', { key: 'Delete' }));
    expect(plateau().entrances).toBeUndefined();
    expect(selectedIds()).toEqual([]);
  });
});
