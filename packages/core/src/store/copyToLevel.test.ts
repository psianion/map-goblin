import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import type { MainModule } from 'clipper2-wasm/dist/clipper2z';
import { setClipperModule } from '../geometry/Clipper2Engine';
import { useStore } from './store';
import { undoManager } from './undoManager';
import { createDungeonLayer } from './factories';
import { refreshRooms } from './roomRefresh';
import { computeMergedFloor } from '../engine/mergedFloor';
import { doorOpeningCuts, resolveDoors, resolveWalls } from '../shared/wallResolve';
import { copyTargetLayer, createCopyToLevelCommand, levelTakesCopy } from './copyToLevel';
import type { AnyChild, DungeonLayer } from './types';
import type { AssetChild, DoorChild, Room, ShapeChild, WallSegment } from '../shared/types';

beforeAll(async () => {
  const { readFileSync } = await import('node:fs' as string);
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = readFileSync(createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  const clipper: MainModule = await mod.default({ wasmBinary });
  setClipperModule(clipper);
}, 30_000);

const state = () => useStore.getState();
const dl = (id: string): DungeonLayer => state().layers.find((l) => l.id === id) as DungeonLayer;
let home: DungeonLayer;
let homeLevel: string;

/** Adds a level with `count` dungeon layers (bottom first); returns the layers. */
function addLevel(id: string, count = 1, locked: boolean[] = []): DungeonLayer[] {
  state().addLevel({ id, name: id });
  return Array.from({ length: count }, (_, i) => {
    const l = { ...createDungeonLayer(`${id}-${i}`, id), locked: locked[i] ?? false };
    state().addLayer(l);
    return dl(l.id);
  });
}

function add<T extends AnyChild>(c: T, layerId = home.id): T {
  state().addChild(layerId, c);
  return c;
}
const asset = (id: string, x: number, y: number, extra: Partial<AssetChild> = {}, layerId?: string) =>
  add({
    id, name: id, childType: 'asset', visible: true, objectType: 'asset', assetId: 'a', position: { x, y }, rotation: 0,
    scale: 1, width: 1, height: 1, tint: '#ffffff', flipX: false, flipY: false, ...extra,
  } as AssetChild, layerId);
const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const floor = (id: string, ring: [number, number][], extra: Partial<ShapeChild> = {}) =>
  add({ id, name: id, childType: 'shape', visible: true, shapeType: 'rectangle', flipX: false, flipY: false, contours: [ring], ...extra } as unknown as ShapeChild);
function wall(id: string, points: [number, number][], extra: Partial<WallSegment> = {}): WallSegment {
  const w = { id, points, wallType: 'normal', direction: 'both', color: '#000', width: 0.5, roughness: 0, ...extra } as WallSegment;
  state().addWall(home.id, w);
  return w;
}
const door = (id: string, wallId: string, at: [number, number]) =>
  add({ id, name: id, childType: 'door', visible: true, wallId, position: at, angle: 0, width: 1, style: 'single', state: 'closed', isSecret: false } as DoorChild);

const copy = (ids: string[], levels: string[]) => createCopyToLevelCommand(state(), ids, levels);
const run = (ids: string[], levels: string[]) => {
  const out = copy(ids, levels);
  expect(out.command).not.toBeNull();
  undoManager.execute(out.command!);
  return out;
};

beforeEach(() => {
  undoManager.clear();
  state().resetToDefault();
  home = state().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
  homeLevel = state().levels[0].id;
});

describe('which layer a copy lands on', () => {
  it('the same place among the level’s layers, else the target’s last', () => {
    const upperHome = { ...createDungeonLayer('Home upper', homeLevel) };
    state().addLayer(upperHome);
    const [a, b] = addLevel('L2', 2);
    const [only] = addLevel('L3', 1);
    expect(copyTargetLayer(state(), home.id, 'L2')!.id).toBe(a.id);
    expect(copyTargetLayer(state(), upperHome.id, 'L2')!.id).toBe(b.id);
    expect(copyTargetLayer(state(), upperHome.id, 'L3')!.id).toBe(only.id);
  });

  it('a locked layer falls to the nearest unlocked one', () => {
    const [a] = addLevel('L2', 3, [false, true, true]);
    const upper = createDungeonLayer('Home 2', homeLevel);
    state().addLayer(upper);
    // Home 2 maps to L2's second layer, locked; the third is locked too, the first is open.
    expect(copyTargetLayer(state(), upper.id, 'L2')!.id).toBe(a.id);
  });

  it('a level with no unlocked layer is refused', () => {
    addLevel('L2', 2, [true, true]);
    asset('p', 1, 1);
    expect(levelTakesCopy(state(), 'L2')).toBe(false);
    const out = copy(['p'], ['L2']);
    expect(out.command).toBeNull();
    expect(out.levelIds).toEqual([]);
  });
});

describe('copying things', () => {
  it('children land on the target at the same place, names kept, unlocked', () => {
    const [up] = addLevel('L2');
    asset('crate', 3, 4, { name: 'Crate', locked: true });
    run(['crate'], ['L2']);
    const c = dl(up.id).children[0] as AssetChild;
    expect(c.id).not.toBe('crate');
    expect(c.name).toBe('Crate');
    expect(c.position).toEqual({ x: 3, y: 4 });
    expect(c.locked).toBeUndefined();
    expect(dl(home.id).children).toHaveLength(1);
  });

  it('a whole group comes with its record, name kept', () => {
    const [up] = addLevel('L2');
    asset('a', 1, 1, { groupId: 'g' });
    asset('b', 2, 1, { groupId: 'g' });
    useStore.setState((s) => {
      (s.layers.find((l) => l.id === home.id) as DungeonLayer).groups = [{ id: 'g', name: 'Table set' }];
    });
    run(['a', 'b'], ['L2']);
    const t = dl(up.id);
    expect(t.groups).toHaveLength(1);
    expect(t.groups![0].name).toBe('Table set');
    expect(t.children.map((c) => c.groupId)).toEqual([t.groups![0].id, t.groups![0].id]);
  });

  it('a wall comes with its door, rebound, names kept', () => {
    const [up] = addLevel('L2');
    wall('w', [[0, 0], [4, 0]]);
    door('d', 'w', [2, 0]);
    run(['w'], ['L2']);
    const t = dl(up.id);
    expect(t.standaloneWalls).toHaveLength(1);
    expect(t.standaloneWalls[0].points).toEqual([[0, 0], [4, 0]]);
    const d = t.children[0] as DoorChild;
    expect(d.name).toBe('d');
    expect(d.wallId).toBe(t.standaloneWalls[0].id);
    expect(d.position).toEqual([2, 0]);
  });

  it('a door without its wall is left out and counted', () => {
    addLevel('L2');
    wall('w', [[0, 0], [4, 0]]);
    door('d', 'w', [2, 0]);
    const out = copy(['d'], ['L2']);
    expect(out.command).toBeNull();
    expect(out.doorsSkipped).toBe(1);
  });

  it('several levels in one undo, and undo takes every copy back', () => {
    const [a] = addLevel('L2');
    const [b] = addLevel('L3');
    asset('p', 1, 1);
    wall('w', [[0, 0], [4, 0]]);
    const out = run(['p', 'w'], ['L2', 'L3']);
    expect(out.levelIds).toEqual(['L2', 'L3']);
    expect(undoManager.canUndo()).toBe(true);
    expect([dl(a.id).children.length, dl(b.id).children.length, dl(a.id).standaloneWalls.length, dl(b.id).standaloneWalls.length]).toEqual([1, 1, 1, 1]);
    undoManager.undo();
    expect([dl(a.id).children.length, dl(b.id).children.length, dl(a.id).standaloneWalls.length, dl(b.id).standaloneWalls.length]).toEqual([0, 0, 0, 0]);
    expect(undoManager.canUndo()).toBe(false);
  });
});

describe('copying a room', () => {
  const setRoom = (room: Partial<Room>, layerId = home.id) =>
    state().setRooms(layerId, [...(dl(layerId).rooms ?? []), { id: 'r', name: 'Hall', number: 1, anchor: [2, 2], face: rect(0, 0, 4, 4), ...room } as Room]);

  it('brings its floor whole, what stands in it, and a room record with the same name, look and anchor', () => {
    const [up] = addLevel('L2');
    state().setRooms(up.id, [{ id: 'old', name: 'Old', number: 5, anchor: [20, 20] }]);
    floor('f', rect(0, 0, 4, 4), { textureId: 'stone' } as Partial<ShapeChild>);
    asset('in', 2, 2);
    asset('out', 6, 2);
    setRoom({ look: { floorTextureId: 'wood' } as Room['look'] });
    run(['r'], ['L2']);
    const t = dl(up.id);
    const floors = t.children.filter((c): c is ShapeChild => c.childType === 'shape');
    expect(floors).toHaveLength(1);
    expect(floors[0].contours).toEqual([rect(0, 0, 4, 4)]);
    expect(floors[0].textureId).toBe('stone');
    expect(t.children.filter((c) => c.childType === 'asset').map((c) => c.name)).toEqual(['in']);
    const room = t.rooms!.find((r) => r.name === 'Hall')!;
    expect(room.anchor).toEqual([2, 2]);
    expect(room.number).toBe(6);
    expect(room.look).toEqual({ floorTextureId: 'wood' });
    expect(room.id).not.toBe('r');
    // The target's rooms sync placed the copy on its floor.
    expect(room.orphaned).toBeFalsy();
    expect(room.face?.length).toBeGreaterThanOrEqual(3);
  });

  it('a floor reaching outside the face is copied cut to the face', () => {
    const [up] = addLevel('L2');
    floor('big', rect(0, 0, 8, 4));
    setRoom({});
    run(['r'], ['L2']);
    const floors = dl(up.id).children.filter((c): c is ShapeChild => c.childType === 'shape');
    expect(floors).toHaveLength(1);
    const xs = floors[0].contours[0].map((p) => p[0]);
    const ys = floors[0].contours[0].map((p) => p[1]);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([0, 4, 0, 4]);
    expect(floors[0].name).toBe('big');
  });

  it('brings walls on its edge: a whole one with its edits, the run of a longer one with the door on it', () => {
    const [up] = addLevel('L2');
    floor('f', rect(0, 0, 4, 4));
    const edits = { nodeEdits: [{ t: 0.5, dx: 0.1, dy: 0 }] } as unknown as Partial<WallSegment>;
    wall('top', [[0, 4], [4, 4]], edits);
    wall('long', [[0, 0], [4, 0], [8, 0]], edits);
    door('dIn', 'long', [2, 0]);
    door('dOut', 'long', [6, 0]);
    wall('far', [[10, 0], [10, 4]]);
    setRoom({});
    run(['r'], ['L2']);
    const t = dl(up.id);
    expect(t.standaloneWalls).toHaveLength(2);
    const top = t.standaloneWalls.find((w) => w.points[0][1] === 4)!;
    expect(top.nodeEdits).toEqual(edits.nodeEdits);
    const part = t.standaloneWalls.find((w) => w.points[0][1] === 0)!;
    expect(part.points).toEqual([[0, 0], [4, 0]]);
    expect(part.nodeEdits).toBeUndefined();
    const doors = t.children.filter((c): c is DoorChild => c.childType === 'door');
    expect(doors.map((d) => d.name)).toEqual(['dIn']);
    expect(doors[0].wallId).toBe(part.id);
  });

  it('brings a divide line inside it', () => {
    const [up] = addLevel('L2');
    floor('f', rect(0, 0, 4, 4));
    useStore.setState((s) => {
      (s.layers.find((l) => l.id === home.id) as DungeonLayer).thresholds = [
        { id: 't-in', points: [[2, 0], [2, 4]] },
        { id: 't-out', points: [[6, 0], [6, 4]] },
      ];
    });
    setRoom({});
    run(['r'], ['L2']);
    expect(dl(up.id).thresholds!.map((t) => t.points)).toEqual([[[2, 0], [2, 4]]]);
  });

  describe('rooms of one floor split by drawn walls', () => {
    const bbox = (ring: [number, number][]) => {
      const xs = ring.map((p) => p[0]);
      const ys = ring.map((p) => p[1]);
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    };
    const floorsOn = (id: string) => dl(id).children.filter((c): c is ShapeChild => c.childType === 'shape');
    const doorsOn = (id: string) => dl(id).children.filter((c): c is DoorChild => c.childType === 'door');
    /** The floor (4.5,6)-(24.5,16) split at x 14.5, a door on the split and one on each room's own bottom wall. */
    function hallAndStore(): void {
      floor('f', rect(4.5, 6, 24.5, 16));
      wall('split', [[14.5, 6], [14.5, 16]]);
      door('dSplit', 'split', [14.5, 11]);
      door('dHall', '', [9, 16]);
      door('dStore', '', [20, 16]);
      state().setRooms(home.id, [
        { id: 'hall', name: 'Hall', number: 1, anchor: [9, 11] },
        { id: 'store', name: 'Store', number: 2, anchor: [20, 11] },
      ]);
      refreshRooms();
    }

    it('one room: the floor is cut on the wall’s centre line, and its floor-wall door comes, the neighbour’s does not', () => {
      const [up] = addLevel('L2');
      hallAndStore();
      // The face stops at the wall's inner side; the copy must not.
      expect(bbox(dl(home.id).rooms!.find((r) => r.id === 'hall')!.face!)[1]).toBeCloseTo(14.25);
      run(['hall'], ['L2']);
      const floors = floorsOn(up.id);
      expect(floors).toHaveLength(1);
      expect(floors[0].contours).toHaveLength(1);
      const [x0, x1, y0, y1] = bbox(floors[0].contours[0]);
      expect([x0, x1, y0, y1].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([4.5, 14.5, 6, 16]);
      const doors = doorsOn(up.id);
      expect(doors.map((d) => d.name).sort()).toEqual(['dHall', 'dSplit']);
      const floorDoor = doors.find((d) => d.name === 'dHall')!;
      expect(floorDoor.wallId).toBe('');
      expect(floorDoor.position).toEqual([9, 16]);
      expect(floorDoor.id).not.toBe('dHall');

      // The cut edge lies on the drawn wall's line, so the door there opens the floor's own wall too.
      useStore.setState((s) => {
        const t = s.layers.find((l) => l.id === up.id) as DungeonLayer;
        t.mergedFloor = computeMergedFloor(t);
      });
      const t = dl(up.id);
      const walls = resolveWalls(t);
      const onSplit = resolveDoors(t, walls).find((d) => d.door.name === 'dSplit')!;
      const cuts = doorOpeningCuts(onSplit, walls);
      expect(cuts.some((c) => c.ring !== undefined)).toBe(true);
    });

    it('both rooms: the parts are one piece, and covering the whole piece it is copied as it is', () => {
      const [up] = addLevel('L2');
      hallAndStore();
      run(['hall', 'store'], ['L2']);
      const floors = floorsOn(up.id);
      expect(floors).toHaveLength(1);
      expect(floors[0].contours).toEqual([rect(4.5, 6, 24.5, 16)]);
      expect(doorsOn(up.id).map((d) => d.name).sort()).toEqual(['dHall', 'dSplit', 'dStore']);
    });

    it('two of three rooms: their parts come as one piece, cut on the far wall’s centre line', () => {
      const [up] = addLevel('L2');
      floor('f', rect(0, 0, 30, 10));
      wall('a', [[10, 0], [10, 10]]);
      wall('b', [[20, 0], [20, 10]]);
      state().setRooms(home.id, [
        { id: 'r1', name: 'One', number: 1, anchor: [5, 5] },
        { id: 'r2', name: 'Two', number: 2, anchor: [15, 5] },
        { id: 'r3', name: 'Three', number: 3, anchor: [25, 5] },
      ]);
      refreshRooms();
      run(['r1', 'r2'], ['L2']);
      const floors = floorsOn(up.id);
      expect(floors).toHaveLength(1);
      expect(floors[0].contours).toHaveLength(1);
      expect(bbox(floors[0].contours[0]).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 20, 0, 10]);
      expect(dl(up.id).standaloneWalls).toHaveLength(2);
    });
  });

  it('a prop selected with the room it stands in is copied once', () => {
    const [up] = addLevel('L2');
    floor('f', rect(0, 0, 4, 4));
    asset('in', 2, 2);
    setRoom({});
    run(['r', 'in'], ['L2']);
    expect(dl(up.id).children.filter((c) => c.childType === 'asset')).toHaveLength(1);
  });
});
