// Node and stone edits on floors that touch: only the edited floor changes. The union is
// the real one (Clipper2 loaded from its wasm), so the merged ring the stones stand on is
// the ring the editor sees.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import type { MainModule } from 'clipper2-wasm/dist/clipper2z';
import { setClipperModule } from '../geometry/Clipper2Engine';
import { useStore } from '../store/store';
import { undoManager } from '../store/undoManager';
import type { DungeonLayer, ShapeChild } from '../store/types';
import type { Polygon } from '../types/geometry';
import { computeMergedFloor } from './mergedFloor';
import {
  beginGroupOutlineDrag,
  beginOutlineDrag,
  editedRing,
  endOutlineDrag,
  resolveOutline,
  resolveRingOutline,
  updateOutlineDrag,
} from './shapeNodeEdit';
import { planRingDrag } from './ringDragPlan';

beforeAll(async () => {
  const fs = (await import('node:fs' as string)) as { readFileSync(p: string): Uint8Array };
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = fs.readFileSync(createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  const clipper: MainModule = await mod.default({ wasmBinary });
  setClipperModule(clipper);
}, 30_000);

const ROOM: Polygon = [[0, 0], [10, 0], [10, 10], [0, 10]];
/** A passage poking out of the room's east side, its far end bowed outward. */
const PASSAGE: Polygon = [[8, 3], [16, 3], [16, 7], [8, 7]];
const PASSAGE_CURVE: ShapeChild['tangents'] = [[null, { tout: [18, 4] }, { tin: [18, 6] }, null]];

function floor(id: string, contours: Polygon[], extra: Partial<ShapeChild>): ShapeChild {
  return {
    id,
    name: id,
    childType: 'shape',
    visible: true,
    shapeType: 'polygon',
    contours: contours.map((r) => r.map(([x, y]): [number, number] => [x, y])),
    textureScale: 1,
    textureOffsetX: 0,
    textureOffsetY: 0,
    textureFillRotation: 0,
    textureTint: '#ffffff',
    ...extra,
  } as ShapeChild;
}

function layer(): DungeonLayer {
  const l = useStore.getState().layers.find((x): x is DungeonLayer => x.type === 'dungeon');
  if (!l) throw new Error('default state has no dungeon layer');
  return l;
}

const shapes = (): ShapeChild[] => layer().children.filter((c): c is ShapeChild => c.childType === 'shape');
const byId = (id: string): ShapeChild => shapes().find((s) => s.id === id)!;
/** Everything about a floor but where its outline runs. */
const lookOf = (s: ShapeChild): Partial<ShapeChild> =>
  Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'contours' && k !== 'tangents' && k !== 'transform'));

function seed(): { room: ShapeChild; passage: ShapeChild } {
  const room = floor('room', [ROOM], { textureId: 'tex-flagstone', textureTint: '#c08040', styleOverrides: { wallTextureSetId: 'GG_Brick' } });
  const passage = floor('passage', [PASSAGE], { tangents: PASSAGE_CURVE, textureId: 'tex-dirt', styleOverrides: { wallTextureSetId: 'GG_Fieldstone' } });
  const id = layer().id;
  useStore.getState().addChild(id, room);
  useStore.getState().addChild(id, passage);
  useStore.getState().updateLayer(id, { mergedFloor: computeMergedFloor(layer()) } as Partial<DungeonLayer>);
  return { room: byId('room'), passage: byId('passage') };
}

beforeEach(() => {
  useStore.getState().resetToDefault();
  undoManager.clear();
  useStore.setState((s) => {
    s.grid.snapEnabled = false;
  });
});

describe('node mode on a floor that touches another', () => {
  it('shows the selected floor’s own nodes, not the joined outline', () => {
    seed();
    expect(layer().mergedFloor?.[0].length).toBeGreaterThan(4);
    expect(resolveOutline('room')?.outline).toEqual(ROOM);
    expect(resolveOutline('passage')?.outline).toEqual(PASSAGE);
    expect(resolveOutline('passage')?.tangents).toEqual(PASSAGE_CURVE![0]);
  });

  it('a node drag moves only that floor: both floors stay, with their ids, looks, order and curves, and one undo puts it back', () => {
    const before = seed();
    useStore.getState().setShapeNodeEdit('room');
    expect(beginOutlineDrag('vertex', 0)).toBe(true);
    updateOutlineDrag({ x: -2, y: -1 }, { x: -2, y: -1 });
    endOutlineDrag();

    expect(shapes().map((s) => s.id)).toEqual(['room', 'passage']);
    expect(byId('room').contours).toEqual([[[-2, -1], [10, 0], [10, 10], [0, 10]]]);
    expect(lookOf(byId('room'))).toEqual(lookOf(before.room));
    expect(byId('passage')).toEqual(before.passage);
    expect(useStore.getState().tools.shapeNodeEditId).toBe('room');

    expect(undoManager.size()).toBe(1);
    undoManager.undo();
    expect(byId('room')).toEqual(before.room);
    expect(byId('passage')).toEqual(before.passage);
  });

  it('a node drag on the curved floor keeps its curve and leaves the room alone', () => {
    const before = seed();
    useStore.getState().setShapeNodeEdit('passage');
    expect(beginOutlineDrag('vertex', 0)).toBe(true);
    updateOutlineDrag({ x: 7, y: 2 }, { x: -1, y: -1 });
    endOutlineDrag();
    expect(byId('passage').contours[0][0]).toEqual([7, 2]);
    expect(byId('passage').tangents).toEqual(PASSAGE_CURVE);
    expect(byId('room')).toEqual(before.room);
  });
});

describe('a stone drag on a joined outline', () => {
  const ring = (): number => (layer().mergedFloor ?? []).findIndex((r) => r.length >= 3);

  it('moves only the floor whose own outline the stones stand on, and one undo puts it back', () => {
    const before = seed();
    const stones = [{ x: 5, y: 0, halfLength: 0.5 }];
    const target = resolveRingOutline(layer(), ring(), stones);
    expect(target?.contributors().map((s) => s.id)).toEqual(['room']);
    const plan = planRingDrag(editedRing(target!), stones)!;
    expect(beginGroupOutlineDrag(target!, plan.outline, plan.indices)).toBe(true);
    updateOutlineDrag({ x: 0, y: 0 }, { x: 0, y: -1 });
    endOutlineDrag();

    expect(shapes().map((s) => s.id)).toEqual(['room', 'passage']);
    expect(byId('room').contours[0].some(([, y]) => y === -1)).toBe(true);
    expect(byId('room').textureId).toBe('tex-flagstone');
    expect(byId('room').styleOverrides).toEqual(before.room.styleOverrides);
    expect(byId('passage')).toEqual(before.passage);

    expect(undoManager.size()).toBe(1);
    undoManager.undo();
    expect(byId('room')).toEqual(before.room);
  });

  it('takes the passage’s stretch for a stone on the passage', () => {
    seed();
    expect(resolveRingOutline(layer(), ring(), [{ x: 13, y: 3 }])?.contributors().map((s) => s.id)).toEqual(['passage']);
  });

  it('does not start on a stone standing where the two outlines cross', () => {
    seed();
    expect(resolveRingOutline(layer(), ring(), [{ x: 10, y: 3 }])).toBeNull();
    expect(resolveRingOutline(layer(), ring(), [{ x: 10, y: 7 }])).toBeNull();
  });

  it('does not start when the stones stand on two floors’ stretches', () => {
    seed();
    expect(resolveRingOutline(layer(), ring(), [{ x: 5, y: 0 }, { x: 13, y: 3 }])).toBeNull();
  });
});
