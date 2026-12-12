// How the art pickers group their swatches: wall sets by their pack's group tag, in a fixed
// order after the ungrouped ones, floors (pickers and the library alike) by the set they come in.
import { afterEach, describe, expect, it } from 'vitest';
import { resetAssetPackManager, seedCaveBandPack, seedPack } from '@dnd/core/src/testing/seedCatalog';
import type { ManifestEntry } from '@dnd/core/src/engine/packManifest';
import { floorSetGroup, groupedWallSets, installedWallSets, setHeading, textureStyle, wallSetGroup } from './assetStrip';
import { shownMember } from './styleGroups';
import { assetSections, assetTiles } from '@/editor/surfaces/assetModel';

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
    expect(wallSetGroup('Test_Cave')).toBe('Cave and cliff');
  });

  it('puts the cave and cliff kits last, under their own heading', () => {
    seedPack('walls', { ...straight('Test_Oak', ['group-wood']), ...straight('Test_Plain', []) });
    seedCaveBandPack('ink', { set: 'Test_Cave', tags: ['cave'] });
    expect(groupedWallSets(['Test_Cave', 'Test_Oak', 'Test_Plain'])).toEqual(['Test_Plain', 'Test_Oak', 'Test_Cave']);
  });

  it('orders the ungrouped sets first, then Stone, Wood, Plaster and wood, each keeping its own order', () => {
    seedPack('walls', {
      ...straight('Test_Plaster', ['group-plaster']),
      ...straight('Test_Plain', []),
      ...straight('Test_Oak', ['group-wood']),
      ...straight('Test_Granite', ['group-stone']),
      ...straight('Test_Pine', ['group-wood']),
    });
    const ids = ['Test_Plaster', 'Test_Plain', 'Test_Oak', 'Test_Granite', 'Test_Pine'];
    expect(groupedWallSets(ids)).toEqual(['Test_Plain', 'Test_Granite', 'Test_Oak', 'Test_Pine', 'Test_Plaster']);
    expect(installedWallSets()).toEqual(expect.arrayContaining(ids));
  });

  it('orders a group’s pack sets by style, then colour', () => {
    seedPack('walls', {
      ...straight('FA_Wall_Wood_Walnut_B', ['group-wood']),
      ...straight('FA_Wall_Wood_Light_F', ['group-wood']),
      ...straight('FA_Wall_Wood_Dark_B', ['group-wood']),
      ...straight('FA_Wall_PlasterWood_Light_C1', ['group-plaster']),
      ...straight('FA_Wall_PlasterWood_Ashen_A2', ['group-plaster']),
      ...straight('FA_Wall_PlasterWood_Dark_A1', ['group-plaster']),
    });
    const ids = ['FA_Wall_Wood_Walnut_B', 'FA_Wall_PlasterWood_Light_C1', 'FA_Wall_Wood_Light_F', 'FA_Wall_PlasterWood_Ashen_A2', 'FA_Wall_Wood_Dark_B', 'FA_Wall_PlasterWood_Dark_A1'];
    expect(groupedWallSets(ids)).toEqual([
      'FA_Wall_Wood_Dark_B',
      'FA_Wall_Wood_Walnut_B',
      'FA_Wall_Wood_Light_F',
      'FA_Wall_PlasterWood_Dark_A1',
      'FA_Wall_PlasterWood_Ashen_A2',
      'FA_Wall_PlasterWood_Light_C1',
    ]);
  });

  it('names and finds a pack set in the library by its friendly name, and still by its id', () => {
    seedPack('walls', { ...straight('FA_Wall_PlasterWood_Ashen_A1', ['group-plaster']), ...straight('FA_Wall_Wood_Light_B', ['group-wood']) });
    const names = (q: string) => assetTiles('walls', q).map((t) => t.name);
    expect(names('')).toEqual(expect.arrayContaining(['Plaster and wood A1, Ashen', 'Wood B, Light']));
    expect(names('Wood B')).toEqual(['Wood B, Light']);
    expect(names('plaster and wood')).toEqual(['Plaster and wood A1, Ashen']);
    expect(names('Wall Wood Light B')).toEqual(['Wood B, Light']);
  });

  it('leaves the order alone where no set is grouped', () => {
    seedPack('walls', { ...straight('Test_B', []), ...straight('Test_A', []) });
    expect(groupedWallSets(['Test_B', 'Test_A'])).toEqual(['Test_B', 'Test_A']);
  });
});

describe('floor groups', () => {
  it('names a floor’s group after its set, in plain words', () => {
    seedPack('floors', { ...floor('Oak_A', 'FA_Wooden_Floors'), ...floor('Moss_A', 'GG_Outdoor') });
    expect(floorSetGroup('floors:Oak_A')).toBe('Wooden floors');
    expect(floorSetGroup('floors:Moss_A')).toBe('Outdoor');
    expect(floorSetGroup('floors:missing')).toBeUndefined();
    expect(setHeading('FA_Wood')).toBe('Wood');
    expect(setHeading('FA_Water')).toBe('Water');
    expect(setHeading('door-props')).toBe('Door props');
    expect(setHeading('gg-forge')).toBe('Gg forge');
  });

  it('lists every floor a picker or the library offers under its set', () => {
    seedPack('floors', {
      ...floor('Oak_A', 'FA_Wooden_Floors'),
      ...floor('Moss_A', 'GG_Outdoor'),
      ...floor('Oak_B', 'FA_Wooden_Floors'),
    });
    const all = assetTiles('textures', '');
    const groups = assetSections('textures', all, all);
    expect(groups.map((g) => g.heading)).toEqual(['Wooden floors', 'Outdoor']);
    expect(groups[0].cells.map((c) => (c.kind === 'one' ? c.item.id : c.key))).toEqual(['floors:Oak_A', 'floors:Oak_B']);
  });
});

describe('styles in the library', () => {
  const colours = ['Ashen', 'Dark', 'Light'];

  it('shows a wall style once under its heading, its colours inside, and a set named any other way alone', () => {
    seedPack('walls', {
      ...Object.assign({}, ...colours.map((c) => straight(`FA_Wall_Wood_${c}_B`, ['group-wood']))),
      ...straight('FA_Wall_Plaster_White_A', ['group-plaster']),
      ...straight('GG_Fieldstone', []),
    });
    const all = assetTiles('walls', '');
    const sections = assetSections('walls', all, all);
    expect(sections.map((s) => s.heading)).toEqual([undefined, 'Wood', 'Plaster and wood']);
    const wood = sections[1].cells;
    expect(wood).toHaveLength(1);
    expect(wood[0].kind === 'style' && wood[0].style).toBe('Wood B');
    expect(wood[0].kind === 'style' && wood[0].members.map((m) => m.colour)).toEqual(colours);
    // A style in one colour only is a tile of its own.
    expect(sections[2].cells.map((c) => c.kind)).toEqual(['one']);
  });

  it('finds a style by a colour word in any order, and keeps all of its colours to pick from', () => {
    seedPack('walls', { ...Object.assign({}, ...colours.map((c) => straight(`FA_Wall_Wood_${c}_B`, ['group-wood']))) });
    const all = assetTiles('walls', '');
    const found = assetTiles('walls', 'dark wood');
    expect(found.map((t) => t.name)).toEqual(['Wood B, Dark']);
    const [section] = assetSections('walls', found, all);
    const [cell] = section.cells;
    expect(cell.kind).toBe('style');
    if (cell.kind !== 'style') return;
    expect(cell.members).toHaveLength(3);
    // The tile shows the colour searched for.
    const keys = new Set(found.map((t) => t.key));
    expect(shownMember(cell.members, (t) => t.id, undefined, 'Light', (t) => keys.has(t.key)).colour).toBe('Dark');
  });

  it('shows the wooden floors of one style as one tile, and a numbered texture as its own', () => {
    seedPack('floors', {
      ...floor('FA_Wooden_Flooring_A_Ashen', 'FA_Wooden_Floors'),
      ...floor('FA_Wooden_Flooring_A_Walnut_5x5', 'FA_Wooden_Floors'),
      ...floor('FA_Wooden_Flooring_B_Ashen', 'FA_Wooden_Floors'),
      ...floor('FA_Wooden_Flooring_B_Dark', 'FA_Wooden_Floors'),
      ...floor('FA_Grass_A_01', 'FA_Grass'),
    });
    const all = assetTiles('textures', '');
    const sections = assetSections('textures', all, all);
    expect(sections.map((s) => [s.heading, s.cells.map((c) => (c.kind === 'style' ? c.style : 'one'))])).toEqual([
      ['Wooden floors', ['Wooden flooring A', 'Wooden flooring B']],
      ['Grass', ['one']],
    ]);
    expect(textureStyle('floors:FA_Wooden_Flooring_A_Walnut_5x5')).toEqual({ key: 'floor:Wooden flooring A', style: 'Wooden flooring A', colour: 'Walnut' });
  });
});
