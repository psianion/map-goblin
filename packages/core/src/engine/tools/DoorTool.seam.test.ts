// A door placed in the opening where a brush cave runs out of a stone room: it stands between the
// two ends of the room's wall, its leaf along the wall's line, not along the tunnel.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { Container } from 'pixi.js';
import { DoorTool } from './DoorTool';
import { useStore } from '../../store/store';
import { undoManager } from '../../store/undoManager';
import { setClipperModule } from '../../geometry/Clipper2Engine';
import { computeMergedFloor } from '../mergedFloor';
import { doorGaps } from '../doorGaps';
import { resolveDoors, resolveWalls } from '../../shared/wallResolve';
import type { DoorChild, ShapeChild } from '../../shared/types';
import type { DungeonLayer } from '../../store/types';

beforeAll(async () => {
  const { readFileSync } = await import('node:fs' as string);
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = readFileSync(createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  setClipperModule(await mod.default({ wasmBinary }));
}, 30_000);

const layer = (): DungeonLayer => useStore.getState().layers.find((x): x is DungeonLayer => x.type === 'dungeon')!;
const doors = (): DoorChild[] => layer().children.filter((c): c is DoorChild => c.childType === 'door');

function floor(id: string, contour: [number, number][], extra: Partial<ShapeChild>): ShapeChild {
  return { id, name: id, childType: 'shape', visible: true, shapeType: 'polygon', contours: [contour], textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff', ...extra };
}

function click(tool: DoorTool, x: number, y: number): void {
  tool.onPointerMove({ x, y });
  tool.onPointerDown({ x, y });
  tool.onPointerUp({ x, y });
}

describe('a door in the opening where a cave runs out of a room', () => {
  beforeEach(() => {
    undoManager.clear();
    useStore.getState().resetToDefault();
    useStore.setState((s) => {
      s.grid.snapEnabled = false;
    });
    const id = layer().id;
    useStore.getState().addChild(id, floor('room', [[0, 0], [10, 0], [10, 8], [0, 8]], { styleOverrides: { wallTextureSetId: 'GG_Fieldstone' } }));
    useStore.getState().addChild(id, floor('tunnel', [[8, 3], [16, 3], [16, 5], [8, 5]], { edgeMaterial: 'GG_Cave_Ink', styleOverrides: { wallTextureSetId: '' } }));
    useStore.getState().updateLayer(id, { mergedFloor: computeMergedFloor(layer()) } as Partial<DungeonLayer>);
    useStore.getState().updateToolSettings({ doorStyle: 'single', doorWidth: 1, doorAngle: 0 });
  });

  it('stands between the two ends of the room’s wall, its leaf along the wall', () => {
    click(new DoorTool(new Container()), 10, 4);
    expect(doors()).toHaveLength(1);
    const [door] = doors();
    expect(door.position[0]).toBeCloseTo(10, 6);
    expect(door.position[1]).toBeCloseTo(4, 6);
    expect(Math.abs(Math.cos(door.angle))).toBeLessThan(1e-6);
    // The opening's width, from one wall end to the other (and the hair the seam reaches past each).
    expect(door.width).toBeGreaterThanOrEqual(2);
    expect(door.width).toBeLessThanOrEqual(2.1 + 1e-6);
  });

  it('spans a ragged cave end as one opening, along the wall line', () => {
    useStore.getState().resetToDefault();
    useStore.setState((s) => {
      s.grid.snapEnabled = false;
    });
    const id = layer().id;
    const end: [number, number][] = [[24.85, 38.45], [25.12, 38.55], [25.12, 38.73], [25, 39.45], [25, 40.5], [24.84, 40.54], [25.18, 41.33], [24.73, 41.43]];
    useStore.getState().addChild(id, floor('hall', [[25, 35], [39, 35], [39, 43], [25, 43]], { styleOverrides: { wallTextureSetId: 'GG_Fieldstone' } }));
    useStore.getState().addChild(id, floor('cave', [...end, [18, 41.43], [18, 38.45]], { edgeMaterial: 'GG_Cave_Ink', styleOverrides: { wallTextureSetId: '' } }));
    useStore.getState().updateLayer(id, { mergedFloor: computeMergedFloor(layer()) } as Partial<DungeonLayer>);
    useStore.getState().updateToolSettings({ doorStyle: 'single', doorWidth: 1, doorAngle: 0 });
    const floorGaps = () => {
      const walls = resolveWalls(layer());
      return doorGaps(layer(), resolveDoors(layer(), walls), walls).filter((g) => g.wallId.startsWith('floor:'));
    };
    const wallsBefore = layer().standaloneWalls.length;
    expect(floorGaps()).toEqual([]);
    click(new DoorTool(new Container()), 25, 39.9);
    const [door] = doors();
    // Saved on the floor outline, across the opening; no wall piece of its own.
    expect(door.wallId).toBe('');
    expect(layer().standaloneWalls).toHaveLength(wallsBefore);
    // The room's stone either side is cut nowhere.
    expect(floorGaps()).toEqual([]);
    // It reaches exactly from one wall end to the other: past the dent, not stopping at it, and no further.
    const walls = resolveWalls(layer());
    const floorEnds = walls.filter((w) => w.kind === 'floor').flatMap((w) => [w.points[0], w.points[w.points.length - 1]]);
    const resolved = resolveDoors(layer(), walls)[0];
    expect(resolved.detached).toBe(false);
    const [ux, uy] = [Math.cos(resolved.angle), Math.sin(resolved.angle)];
    const h = resolved.door.width / 2;
    for (const end of [[resolved.position[0] - ux * h, resolved.position[1] - uy * h], [resolved.position[0] + ux * h, resolved.position[1] + uy * h]]) {
      expect(floorEnds.some((q) => Math.hypot(q[0] - end[0], q[1] - end[1]) < 1e-9)).toBe(true);
    }
    expect(Math.abs(Math.cos(resolved.angle))).toBeLessThan(1e-6);
  });

  it('does so for a click near one end of the opening too, not along the tunnel', () => {
    click(new DoorTool(new Container()), 9.8, 3.4);
    const [door] = doors();
    expect(door.position[0]).toBeCloseTo(10, 6);
    expect(door.position[1]).toBeCloseTo(4, 6);
    expect(Math.abs(Math.cos(door.angle))).toBeLessThan(1e-6);
  });
});
