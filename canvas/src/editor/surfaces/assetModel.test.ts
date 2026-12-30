import { afterEach, describe, expect, it } from 'vitest';
import { resetAssetPackManager, seedPack } from '@dnd/core/src/testing/seedCatalog';
import type { ManifestEntry } from '@dnd/core/src/engine/packManifest';
import type { Layer } from '@/store/types';
import { nameUnder, shownMember } from '@/editor/models/styleGroups';
import { assetSections, assetTiles, assetViews, chipFor, usedIds, viewTiles, type AssetChip } from './assetModel';

afterEach(() => resetAssetPackManager());

/** A stampable prop; its id is `p:<material>`. */
const prop = (material: string, set: string, over: Partial<ManifestEntry> = {}): Record<string, ManifestEntry> => ({
  [material]: { type: 'object', material, gridSize: '1x1', pieceType: 'object', variant: 'A', set, tags: [], ...over } as ManifestEntry,
});
const COLOURS = ['Ashen', 'Dark', 'Light'];
/** One door design in three colours. */
const door = (design: string): Record<string, ManifestEntry> =>
  Object.assign({}, ...COLOURS.map((colour) => prop(`${design}_${colour.toLowerCase()}_a`, 'FA_Doors', { design, colour, tags: ['door', 'group-ways'] })));

const sectionsOf = (chip: AssetChip, query = '') => assetSections(chip, assetTiles(chip, query), assetTiles(chip, ''));
/** Shelf / heading: the captions under it, with a design's members counted. */
const outline = (chip: AssetChip, query = '') =>
  sectionsOf(chip, query).map((s) => [
    `${s.shelf} / ${s.heading}`,
    s.cells.map((c) => (c.kind === 'one' ? nameUnder(c.item.name, s.heading) : `${nameUnder(c.style, s.heading)} x${c.members.length}`)),
  ]);
const membersOf = (chip: AssetChip, query = '') =>
  sectionsOf(chip, query).flatMap((s) => s.cells.flatMap((c) => (c.kind === 'style' ? [c.members.map((m) => m.colour)] : [])));

describe('asset model', () => {
  it('opens each trigger on its kind of art', () => {
    expect(chipFor('floor')).toBe('textures');
    expect(chipFor('object')).toBe('props');
    expect(chipFor('scatter')).toBe('props');
    expect(chipFor('wall')).toBe('walls');
    expect(chipFor('path')).toBe('paths');
    expect(chipFor(undefined)).toBe('textures');
  });

  it('puts tiles in no set under their pack', () => {
    const t = (id: string, packId: string) => ({ key: id, id, name: id, packId });
    const tiles = [t('a', 'p1'), t('b', 'p2'), t('c', 'p1')];
    const one = (x: ReturnType<typeof t>) => ({ kind: 'one', item: x });
    expect(assetSections('props', tiles, tiles)).toEqual([
      { key: 'Other/pack:p1', heading: undefined, shelf: 'Other', packId: 'p1', cells: [one(tiles[0]), one(tiles[2])] },
      { key: 'Other/pack:p2', heading: undefined, shelf: 'Other', packId: 'p2', cells: [one(tiles[1])] },
    ]);
  });

  it('counts placed props and floor textures as used', () => {
    const layers = [
      {
        type: 'dungeon',
        children: [
          { childType: 'asset', objectType: 'asset', assetId: 'pack:barrel' },
          { childType: 'shape', textureId: 'pack:flagstone' },
          { childType: 'shape' },
        ],
      },
      { type: 'background', children: [] },
    ] as unknown as Layer[];
    expect([...usedIds(layers)].sort()).toEqual(['pack:barrel', 'pack:flagstone']);
  });

  it('has no light art to list with no pack', () => {
    expect(assetTiles('lights', '')).toEqual([]);
  });
});

describe('a prop design is one place', () => {
  it('holds every colour of a design, named by it, in catalogue order', () => {
    seedPack('p', { ...door('wood_door'), ...door('wood_door_frame'), ...prop('gate_iron_a', 'FA_Doors', { tags: ['group-ways'] }) });
    expect(outline('props')).toEqual([['Doors and stairs / Doors', ['Wood door x3', 'Wood door frame x3', 'Gate iron A']]]);
    expect(membersOf('props')).toEqual([COLOURS, COLOURS]);
    const [first] = assetTiles('props', '');
    expect([first.name, first.title]).toEqual(['Wood door', 'Wood door, Ashen']);
  });

  it('falls back to the family, then to the entry itself, and names a member with no colour by its label', () => {
    seedPack('p', {
      ...prop('rug_fur_a_01', 'FA_Rugs', { family: 'rug_fur' }),
      ...prop('rug_fur_a_02', 'FA_Rugs', { family: 'rug_fur' }),
      ...prop('rug_bear_b2', 'FA_Rugs', { family: 'rug_bear_b' }),
      ...prop('door_mat', 'FA_Rugs'),
    });
    expect(outline('props')).toEqual([['Other / Rugs', ['Rug fur x2', 'Rug bear B', 'Door mat']]]);
    expect(membersOf('props')).toEqual([['Rug fur a 01', 'Rug fur a 02']]);
    expect(assetTiles('props', '')[2].title).toBe('Rug bear b2');
  });

  it('keeps the letter that names a design, in capitals, and leaves a size off', () => {
    seedPack('p', {
      ...prop('fir_log_ashen_a2', 'FA_Trees', { family: 'fir_log_a' }),
      ...prop('fir_log_ashen_e2', 'FA_Trees', { family: 'fir_log_e' }),
      ...prop('pillar_a1', 'FA_Trees'),
      ...prop('stump_2x2', 'FA_Trees'),
    });
    expect(outline('props')[0][1]).toEqual(['Fir log A', 'Fir log E', 'Pillar A1', 'Stump']);
  });

  it('keeps the same design name in two sets or two packs apart', () => {
    seedPack('p', { ...prop('rock_1', 'FA_Yard', { design: 'rock' }), ...prop('rock_2', 'FA_Trees', { design: 'rock' }) });
    seedPack('q', prop('rock_3', 'FA_Yard', { design: 'rock' }));
    expect(sectionsOf('props').flatMap((s) => s.cells).map((c) => c.kind)).toEqual(['one', 'one', 'one']);
  });

  it('tells members of one colour apart by what their names do not share, then by size, then by number', () => {
    const chair = (m: string, colour: string, gridSize = '1x1') => prop(m, 'FA_Seating', { design: 'chair', colour, gridSize });
    seedPack('p', {
      ...chair('chair_wood_ashen_a1', 'Ashen'),
      ...chair('chair_wood_ashen_a2_open', 'Ashen'),
      ...chair('chair_wood_dark_a1', 'Dark'),
      ...{ big: Object.values(chair('chair_wood_red_a', 'Red', '2x1'))[0], small: Object.values(chair('chair_wood_red_a', 'Red'))[0] },
    });
    expect(membersOf('props')).toEqual([['Ashen A1', 'Ashen A2 open', 'Dark', 'Red, 2 × 1', 'Red, 1 × 1']]);
  });

  it('gives each of 52 members a name of its own', () => {
    const many = Object.assign({}, ...Array.from({ length: 52 }, (_, i) => prop(`wall_light_${i % 2 ? 'gold' : 'black'}_${i}`, 'FA_Lights', { design: 'wall_light', colour: i % 2 ? 'Gold' : 'Black' })));
    seedPack('p', many);
    const [names] = membersOf('props');
    expect(new Set(names).size).toBe(52);
  });
});

describe('shelves', () => {
  const sets = (set: string, n: number, tags: string[]) => Object.assign({}, ...Array.from({ length: n }, (_, i) => prop(`${set}_${['x', 'y', 'z'][i]}ish`, set, { tags })));

  it('orders sets by shelf, then A to Z, untagged sets last under Other', () => {
    seedPack('p', {
      ...sets('FA_Bones', 3, ['group-grim']),
      ...sets('FA_Loose', 3, []),
      ...sets('FA_Tables', 3, ['group-furniture']),
      ...sets('FA_Pillars', 3, ['group-cave']),
      ...sets('FA_Bath', 3, ['group-furniture']),
      ...sets('FA_Trees', 3, ['group-outdoors']),
      ...sets('FA_Doors', 3, ['group-ways']),
      ...sets('FA_Camp', 3, ['group-light']),
    });
    expect(sectionsOf('props').map((s) => `${s.shelf} / ${s.heading}`)).toEqual([
      'Furniture / Bath',
      'Furniture / Tables',
      'Light and fire / Camp',
      'Doors and stairs / Doors',
      'Cave and pillars / Pillars',
      'Outdoors / Trees',
      'Grim / Bones',
      'Other / Loose',
    ]);
  });

  it('puts two or more small sets of a shelf together, last under Other; a lone one keeps its name', () => {
    seedPack('p', {
      ...sets('FA_Arms', 1, ['group-grim']),
      ...sets('FA_Traps', 2, ['group-grim']),
      ...sets('FA_Tomb', 3, ['group-grim']),
      ...sets('FA_Rubble', 2, ['group-outdoors']),
    });
    const heads = (q: string) => sectionsOf('props', q).map((s) => `${s.shelf} / ${s.heading} ${s.cells.length}`);
    expect(heads('')).toEqual(['Outdoors / Rubble 2', 'Grim / Tomb 3', 'Grim / Other 3']);
    // A search that leaves one of Tomb's props does not make a small set of it, nor move Arms out.
    expect(heads('tomb xish')).toEqual(['Grim / Tomb 1']);
    expect(heads('arms')).toEqual(['Grim / Other 1']);
  });
});

describe('search and views over places', () => {
  it('lists a search best match first, whatever the shelf, small sets still together', () => {
    seedPack('p', {
      ...prop('mat_by_the_door_red', 'FA_Rugs', { tags: ['group-furniture'] }),
      ...prop('rug_one', 'FA_Rugs', { tags: ['group-furniture'] }),
      ...prop('rug_two', 'FA_Rugs', { tags: ['group-furniture'] }),
      ...prop('trap_door_bone', 'FA_Traps', { tags: ['group-grim'] }),
      ...prop('longsword', 'FA_Arms', { tags: ['group-grim'] }),
      ...door('door'),
    });
    const [found, all] = [assetTiles('props', 'door'), assetTiles('props', '')];
    const heads = (ranked: boolean) => assetSections('props', found, all, ranked).map((s) => s.heading);
    expect(found[0].id).toBe('p:door_dark_a');
    expect(heads(true)).toEqual(['Doors', 'Other', 'Rugs']);
    expect(heads(false)).toEqual(['Rugs', 'Doors', 'Other']);
  });

  it('finds a design by one member, which its tile then shows, with every member still to pick from', () => {
    seedPack('p', door('wood_door'));
    const found = assetTiles('props', 'light');
    expect(found.map((t) => t.id)).toEqual(['p:wood_door_light_a']);
    const [cell] = assetSections('props', found, assetTiles('props', ''))[0].cells;
    if (cell.kind !== 'style') throw new Error('one place with its colours');
    expect(cell.members).toHaveLength(3);
    expect(shownMember(cell.members, (t) => t.id, undefined, 'Dark', (t) => found.some((f) => f.key === t.key)).item.id).toBe('p:wood_door_light_a');
  });

  it('keeps a place in Used, Recent and Favourites for any of its members', () => {
    seedPack('p', { ...door('wood_door'), ...prop('gate', 'FA_Doors') });
    const all = assetTiles('props', '');
    for (const view of ['used', 'recent', 'favourites'] as const) {
      const tiles = viewTiles('props', view, all, ['p:wood_door_dark_a', 'p:gone']);
      expect(tiles.map((t) => t.id), view).toEqual(['p:wood_door_dark_a']);
      expect(assetSections('props', tiles, all).flatMap((s) => s.cells)).toHaveLength(1);
    }
    expect(viewTiles('props', 'all', all, [])).toBe(all);
  });

  it('reads a star on a whole family as a star on each of its members', () => {
    seedPack('p', { ...prop('rug_1', 'FA_Rugs', { family: 'rug' }), ...prop('rug_2', 'FA_Rugs', { family: 'rug' }), ...prop('mat', 'FA_Rugs') });
    expect(viewTiles('props', 'favourites', assetTiles('props', ''), ['p:FA_Rugs:rug']).map((t) => t.id)).toEqual(['p:rug_1', 'p:rug_2']);
  });

  it('lists the wall sets picked lately by any of their pieces, never for a path unit', () => {
    const piece = (set: string, pieceType: string) => ({ [`${set}_${pieceType}`]: { type: 'wall', material: `${set}_${pieceType}`, gridSize: '1x1', pieceType, variant: 'A', set, tags: [] } as unknown as ManifestEntry });
    seedPack('p', { ...piece('Oak', 'straight'), ...piece('Oak', 'corner'), ...piece('Slate', 'straight'), ...piece('Slate', 'path') });
    const recent = ['p:Oak_corner', 'p:Slate_path'];
    expect(viewTiles('walls', 'recent', assetTiles('walls', ''), recent).map((t) => t.name)).toEqual(['Oak']);
    expect(viewTiles('paths', 'recent', assetTiles('paths', ''), recent).map((t) => t.id)).toEqual(['p:Slate_path']);
  });

  it('offers Favourites for props and lights only', () => {
    expect(assetViews('props').map((v) => v.label)).toEqual(['All', 'Favourites', 'Recent', 'Used']);
    expect(assetViews('lights')).toEqual(assetViews('props'));
  });

  it('offers Used only where the map’s use is known: not for walls or paths', () => {
    expect(assetViews('textures').map((v) => v.label)).toEqual(['All', 'Recent', 'Used']);
    for (const chip of ['walls', 'paths'] as const) expect(assetViews(chip).map((v) => v.label)).toEqual(['All', 'Recent']);
  });
});

describe('the Lights kind', () => {
  it('lists the props that bring a light, a lit design before its unlit one', () => {
    const light = { preset: 'candle' as const, states: { on: 'sconce_lit_a', off: 'sconce_a' } };
    seedPack('p', {
      ...prop('sconce_b', 'FA_Lights', { design: 'sconce', light: { preset: 'candle' } }),
      ...prop('sconce_a', 'FA_Lights', { design: 'sconce', light }),
      ...prop('torch', 'FA_Lights', { light: { preset: 'torch' } }),
      ...prop('sconce_lit_a', 'FA_Lights', { design: 'sconce_lit', light }),
      ...prop('snuffer', 'FA_Lights'),
    });
    expect(outline('lights')).toEqual([['Other / Lights', ['Torch', 'Sconce lit', 'Sconce x2']]]);
  });
});
