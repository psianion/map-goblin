import { describe, expect, it } from 'vitest';
import type { Layer } from '@/store/types';
import { assetSections, assetTiles, chipFor, usedIds } from './assetModel';

describe('asset model', () => {
  it('opens each trigger on its kind of art', () => {
    expect(chipFor('floor')).toBe('textures');
    expect(chipFor('object')).toBe('props');
    expect(chipFor('scatter')).toBe('props');
    expect(chipFor('wall')).toBe('walls');
    expect(chipFor('path')).toBe('paths');
    expect(chipFor(undefined)).toBe('textures');
  });

  it('puts tiles in no set under their pack, in first-seen order', () => {
    const t = (id: string, packId: string) => ({ key: id, id, name: id, packId });
    const tiles = [t('a', 'p1'), t('b', 'p2'), t('c', 'p1')];
    const one = (x: ReturnType<typeof t>) => ({ kind: 'one', item: x });
    expect(assetSections('props', tiles, tiles)).toEqual([
      { key: 'pack:p1', heading: undefined, packId: 'p1', cells: [one(tiles[0]), one(tiles[2])] },
      { key: 'pack:p2', heading: undefined, packId: 'p2', cells: [one(tiles[1])] },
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

  it('has no light art to list yet', () => {
    expect(assetTiles('lights', '')).toEqual([]);
  });
});
