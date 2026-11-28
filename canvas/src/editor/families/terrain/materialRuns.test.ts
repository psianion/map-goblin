// The brush's material tiles in runs by set: no-set tiles first and bare, then each set where its
// first tile falls, under its name in plain words.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@dnd/core/src/assets/packCatalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd/core/src/assets/packCatalog')>();
  // Two wooden floors, a water texture and a grass, each of its set; `p:loose` is in none.
  const sets: Record<string, string> = { 'p:oak': 'FA_Wooden_Floors', 'p:pine': 'FA_Wooden_Floors', 'p:pond': 'FA_Water', 'p:grass': 'GG_Wild_Ground' };
  return {
    ...actual,
    getCatalogEntry: (id: string) => (sets[id] ? ({ id, set: sets[id], tags: [] } as never) : actual.getCatalogEntry(id)),
  };
});

import { materialRuns } from './materialRuns';

describe('the brush’s material tiles', () => {
  it('stand in runs by set where each set’s first tile falls, the tiles of no set first with no heading', () => {
    expect(materialRuns(['p:pond', 'p:oak', 'GG_Cave_Ink', 'p:grass', 'p:loose', 'p:pine'])).toEqual([
      { group: '', ids: ['p:loose'] },
      { group: 'Water', ids: ['p:pond'] },
      { group: 'Wooden floors', ids: ['p:oak', 'p:pine'] },
      { group: 'Cave ink', ids: ['GG_Cave_Ink'] },
      { group: 'Wild ground', ids: ['p:grass'] },
    ]);
  });

  it('keep the order they were given in where no tile names a set', () => {
    expect(materialRuns(['p:loose', 'p:other'])).toEqual([{ group: '', ids: ['p:loose', 'p:other'] }]);
    expect(materialRuns([])).toEqual([]);
  });
});
