// How the art pickers group their swatches: wall sets by their pack's group tag, in a fixed
// order, floors by the set they come in.
import { afterEach, describe, expect, it } from 'vitest';
import { resetAssetPackManager, seedCaveBandPack, seedPack } from '@dnd/core/src/testing/seedCatalog';
import type { ManifestEntry } from '@dnd/core/src/engine/packManifest';
import { floorSetGroup, groupedWallSets, installedWallSets, togetherByGroup, wallSetGroup } from './assetStrip';

afterEach(() => resetAssetPackManager());

const straight = (set: string, tags: string[]): Record<string, ManifestEntry> => ({
  [`${set}_Straight_1x1`]: {
    type: 'wall',
    material: `${set}_Straight`,
    gridSize: '1x1',
    pieceType: 'straight',
    variant: 'A',
    frame: { x: 0, y: 0, w: 200, h: 200 },
    set,
    tags,
  },
});

const floor = (id: string, set: string): Record<string, ManifestEntry> => ({
  [id]: { type: 'floor', material: id, gridSize: '5x5', pieceType: 'floor', variant: 'A', set, tags: ['wood'] } as ManifestEntry,
});

describe('wall set groups', () => {
  it('reads each set’s heading off its group tag, none for an untagged set or a cave kit', () => {
    seedPack('walls', {
      ...straight('Test_Plaster', ['group-plaster', 'faced']),
      ...straight('Test_Oak', ['group-wood']),
      ...straight('Test_Plain', []),
      ...straight('Test_Granite', ['group-stone']),
    });
    seedCaveBandPack('ink', { set: 'Test_Cave', tags: ['cave'] });
    expect(wallSetGroup('Test_Granite')).toBe('Stone');
    expect(wallSetGroup('Test_Oak')).toBe('Wood');
    expect(wallSetGroup('Test_Plaster')).toBe('Plaster and wood');
    expect(wallSetGroup('Test_Plain')).toBeUndefined();
    expect(wallSetGroup('Test_Cave')).toBeUndefined();
  });

  it('orders Stone, Wood, Plaster and wood, then the rest, each keeping its own order', () => {
    seedPack('walls', {
      ...straight('Test_Plaster', ['group-plaster']),
      ...straight('Test_Plain', []),
      ...straight('Test_Oak', ['group-wood']),
      ...straight('Test_Granite', ['group-stone']),
      ...straight('Test_Pine', ['group-wood']),
    });
    const ids = ['Test_Plaster', 'Test_Plain', 'Test_Oak', 'Test_Granite', 'Test_Pine'];
    expect(groupedWallSets(ids)).toEqual(['Test_Granite', 'Test_Oak', 'Test_Pine', 'Test_Plaster', 'Test_Plain']);
    expect(installedWallSets()).toEqual(expect.arrayContaining(ids));
  });

  it('leaves the order alone where no set is grouped', () => {
    seedPack('walls', { ...straight('Test_B', []), ...straight('Test_A', []) });
    expect(groupedWallSets(['Test_B', 'Test_A'])).toEqual(['Test_B', 'Test_A']);
  });
});

describe('floor groups', () => {
  it('names a floor’s group after its set, and keeps each set’s floors together in first-seen order', () => {
    seedPack('floors', {
      ...floor('Oak_A', 'FA_Wooden_Floors'),
      ...floor('Moss_A', 'GG_Outdoor'),
      ...floor('Oak_B', 'FA_Wooden_Floors'),
    });
    expect(floorSetGroup('floors:Oak_A')).toBe('Wooden Floors');
    expect(floorSetGroup('floors:Moss_A')).toBe('Outdoor');
    expect(floorSetGroup('floors:missing')).toBeUndefined();
    const ids = ['floors:Oak_A', 'floors:Moss_A', 'floors:Oak_B'];
    expect(togetherByGroup(ids, floorSetGroup)).toEqual(['floors:Oak_A', 'floors:Oak_B', 'floors:Moss_A']);
  });
});
