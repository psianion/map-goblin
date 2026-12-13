// A door kit a pack declares: whole leaves in their own frames, the default door of the wall
// sets its pieces name, offered beside the built-in kits.
import { afterEach, describe, expect, it } from 'vitest';
import { doorKitById, doorKitFor, doorKitIds, doorKitOf, doorPostDepth, kitWallSet, leafPoses, packDoorKits, wholeDoorFrame, wholeDoorScale } from './doorKits';
import { isBandSet } from './packCatalog';
import { resetAssetPackManager, seedCaveBandPack, seedPack } from '../testing/seedCatalog';
import type { DoorMeasure, ManifestEntry } from '../engine/packManifest';

const entry = (material: string, gridSize: string, door: DoorMeasure): ManifestEntry => ({ type: 'object', material, gridSize, pieceType: 'object', variant: 'A', set: 'Test_Doors', tags: ['door'], door });

function seedDoors(): void {
  const rock = { kit: 'test_rock', label: 'Rock' };
  seedPack('test-pack', {
    rock_leaf_1x1_A: entry('rock_leaf', '1x1', { ...rock, part: 'leaf', walls: ['Test_Cave', 'Test_Wall_Rock'] }),
    rock_frame_2x1_A: entry('rock_frame', '2x1', { ...rock, part: 'frame', post: [0.49, 0.7] }),
    rock_frame_double_3x1_A: entry('rock_frame_double', '3x1', { ...rock, part: 'frame-double', post: [0.99, 1.2] }),
    // A kit with no leaf is no kit.
    bare_frame_2x1_A: entry('bare_frame', '2x1', { kit: 'test_bare', label: 'Bare', part: 'frame', post: [0.49, 0.7] }),
  });
}

afterEach(() => resetAssetPackManager());

describe('a door kit a pack declares', () => {
  it('is built from its entries, whole, and offered after the built-in kits', () => {
    seedDoors();
    expect(packDoorKits().map((k) => k.id)).toEqual(['test_rock']);
    expect(doorKitIds()).toEqual(['stone', 'wood', 'cave', 'test_rock']);
    const kit = doorKitById('test_rock')!;
    // Nothing measured: the posts painted 0.35 deep, the leaf 0.25 thick.
    expect(kit).toMatchObject({ hang: 'whole', label: 'Rock', jamb: { kind: 'posts' }, thickness: 0.25 });
    expect(kit.whole).toEqual({
      leaf: 'test-pack:rock_leaf_1x1_A',
      frame: { entryId: 'test-pack:rock_frame_2x1_A', post: [0.49, 0.7], depth: 0.35 },
      double: { entryId: 'test-pack:rock_frame_double_3x1_A', post: [0.99, 1.2], depth: 0.35 },
    });
  });

  it('takes its frames’ depth and its leaf’s thickness from their entries where they measure them', () => {
    const stone = { kit: 'test_stone', label: 'Stone' };
    seedPack('test-pack', {
      stone_leaf_1x1_A: entry('stone_leaf', '1x1', { ...stone, part: 'leaf', depth: 0.15 }),
      stone_frame_2x1_A: entry('stone_frame', '2x1', { ...stone, part: 'frame', post: [0.49, 0.7], depth: 0.4 }),
    });
    const kit = doorKitById('test_stone')!;
    expect(kit.thickness).toBe(0.15);
    expect(kit.whole?.frame?.depth).toBe(0.4);
    // In a composed wall 1.0 wide the posts are drawn 1.0 deep: k = 2.5. Along the wall they stay as painted.
    const wall = { width: 1, isBand: () => false };
    expect(wholeDoorScale(kit.whole!.frame, 'Test_Wall', wall)).toBeCloseTo(2.5, 9);
    expect(doorPostDepth({ style: 'single', width: 1, kit: 'test_stone' }, 'Test_Wall')).toBeCloseTo(0.7 - 0.49, 9);
  });

  it('is the door of the wall sets it names, and a door may still pick another kit', () => {
    seedDoors();
    expect(doorKitFor('Test_Cave')?.id).toBe('test_rock');
    expect(doorKitFor('Test_Wall_Rock')?.id).toBe('test_rock');
    expect(kitWallSet(doorKitById('test_rock')!)).toBe('Test_Cave');
    expect(doorKitFor('GG_Fieldstone')?.id).toBe('stone');
    expect(doorKitOf({ style: 'single', kit: 'wood' }, 'Test_Cave')?.id).toBe('wood');
    expect(doorKitOf({ style: 'single' }, 'Test_Cave')?.id).toBe('test_rock');
  });

  it('frames one cell with its single frame and two or three with its double', () => {
    seedDoors();
    const art = doorKitById('test_rock')!.whole!;
    expect(wholeDoorFrame(art, 1)?.entryId).toBe('test-pack:rock_frame_2x1_A');
    expect(wholeDoorFrame(art, 2)?.entryId).toBe('test-pack:rock_frame_double_3x1_A');
    expect(wholeDoorFrame(art, 3)?.entryId).toBe('test-pack:rock_frame_double_3x1_A');
  });

  it('hangs its leaves edge to edge: one leaf a cell long, two across two or three cells', () => {
    seedDoors();
    const kit = doorKitById('test_rock')!;
    const single = leafPoses({ width: 1, style: 'single', state: 'closed' }, [5, 5], 0, kit, 0.5);
    expect(single).toHaveLength(1);
    expect(single[0].origin[0]).toBeCloseTo(4.5, 9);
    expect(single[0].length).toBeCloseTo(0.98, 9);
    const double = leafPoses({ width: 3, style: 'double', state: 'closed' }, [5, 5], 0, kit, 0.5);
    expect(double.map((p) => p.origin[0])).toEqual([3.5, 6.5]);
    expect(double[0].length).toBeCloseTo(1.485, 9);
    // Shut, on the wall's line.
    for (const p of double) expect(p.origin[1]).toBeCloseTo(5, 9);
  });

  it('stands its posts as deep as a composed wall, and at their painted depth in cave rock, free-standing or with no width', () => {
    seedDoors();
    seedCaveBandPack('test-cave', { set: 'Test_Cave', tags: ['cave'] });
    const wall = { width: 0.7, isBand: isBandSet };
    // A frame with no measured depth is taken as painted 0.35 deep.
    const frame = doorKitById('test_rock')!.whole!.frame;
    expect(wholeDoorScale(frame, 'Test_Wall_Rock', wall)).toBeCloseTo(2, 9);
    expect(wholeDoorScale(frame, 'Test_Wall_Rock', wall, true)).toBe(1);
    expect(wholeDoorScale(frame, 'Test_Cave', wall)).toBe(1);
    expect(wholeDoorScale(frame, 'Test_Wall_Rock', undefined)).toBe(1);
    expect(wholeDoorScale(undefined, 'Test_Wall_Rock', wall)).toBe(1);
  });

  it('stands its posts out past the opening by their painted width on every wall', () => {
    seedDoors();
    seedCaveBandPack('test-cave', { set: 'Test_Cave', tags: ['cave'] });
    const door = { style: 'single', width: 1 } as const;
    expect(doorPostDepth(door, 'Test_Wall_Rock')).toBeCloseTo(0.7 - 0.49, 9);
    expect(doorPostDepth(door, 'Test_Cave')).toBeCloseTo(0.7 - 0.49, 9);
    expect(doorPostDepth({ style: 'double', width: 2 }, 'Test_Wall_Rock')).toBeCloseTo(1.2 - 0.99, 9);
    // A built-in kit has no posts.
    expect(doorPostDepth(door, 'GG_Fieldstone')).toBe(0);
  });

  it('builds nothing with no pack', () => {
    expect(packDoorKits()).toEqual([]);
    expect(doorKitById('test_rock')).toBeNull();
  });
});
