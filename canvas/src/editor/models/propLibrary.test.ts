import { describe, it, expect } from 'vitest';
import { createDungeonLayer } from '@dnd/core/src/store/factories';
import type { AnyChild, Layer } from '@/store/types';
import {
  categoryLabel,
  familyTiles,
  favouriteTiles,
  fuzzyScore,
  propCategories,
  propPacks,
  searchProps,
  searchText,
  usedOnMap,
  type PropEntryLike,
} from './propLibrary';

/** What a big prop pack holds, by set: each name comes in three finishes of four pictures. */
const LIBRARY: Record<string, string[]> = {
  furniture: ['table', 'table_round', 'chair', 'stool', 'bench', 'bed_large', 'bookshelf', 'cabinet', 'armchair', 'wardrobe', 'desk', 'dresser'],
  storage: ['barrel', 'barrel_stack', 'barrel_broken', 'barrel_open', 'barrel_side', 'crate', 'crate_open', 'chest', 'sack', 'basket', 'urn'],
  gear: ['barrel_rack', 'anvil', 'bellows', 'shield', 'spear', 'armor_rack', 'backpack', 'rope', 'ladder', 'saddle'],
  nature: ['bare_tree_large', 'bare_tree_small', 'tree_large', 'bush', 'boulder', 'fern', 'log', 'stump', 'reeds'],
  clutter: ['bones_skull', 'bones', 'bottle', 'paper', 'plate', 'web', 'rag', 'broom'],
  lighting: ['lamp', 'lantern', 'candle', 'brazier', 'torch', 'chandelier', 'lamp_post'],
  kitchen: ['bread', 'kettle', 'oven', 'pan', 'cutting_board', 'bucket'],
  'door-props': ['door_bar', 'door_frame', 'trapdoor', 'gate', 'portcullis'],
  camp: ['tent', 'bedroll', 'campfire', 'cart'],
};

/** A library of 864 props over nine sets, as catalogue entries. */
function libraryProps(): PropEntryLike[] {
  return Object.entries(LIBRARY).flatMap(([set, names]) =>
    names.flatMap((name) =>
      ['dark', 'pale', 'worn'].flatMap((finish) =>
        [1, 2, 3, 4].map((n) => {
          const material = `${name}_${n}_${finish}`;
          return entry(material, { set: `demo-${set}`, tags: [set], family: `${name}_${finish}` });
        }),
      ),
    ),
  );
}

const entry = (id: string, over: Partial<PropEntryLike> = {}): PropEntryLike => ({
  id: `p:${id}`,
  packId: 'p',
  set: 'demo-storage',
  material: id,
  gridSize: '1x1',
  label: id.replace(/_/g, ' '),
  tags: ['storage'],
  ...over,
});

describe('categories', () => {
  it('names a set the way a DM reads it', () => {
    expect(categoryLabel('demo-door-props')).toBe('Door Props');
    expect(categoryLabel('demo-furniture')).toBe('Furniture');
    expect(categoryLabel('GG_Cave_Ink')).toBe('Cave Ink');
  });

  it('gives a library\'s prop categories with their counts, biggest first', () => {
    const cats = propCategories(libraryProps());
    expect(cats.map((c) => [c.label, c.count])).toEqual([
      ['Furniture', 144],
      ['Storage', 132],
      ['Gear', 120],
      ['Nature', 108],
      ['Clutter', 96],
      ['Lighting', 84],
      ['Kitchen', 72],
      ['Door Props', 60],
      ['Camp', 48],
    ]);
    expect(cats.reduce((n, c) => n + c.count, 0)).toBe(864);
  });

  it('lists each set\'s tags, most used first', () => {
    const cats = propCategories([
      entry('a', { tags: ['wood', 'storage'] }),
      entry('b', { tags: ['storage'] }),
      entry('c', { set: undefined, tags: [] }),
    ]);
    expect(cats[0]).toMatchObject({ label: 'Storage', count: 2, tags: ['storage', 'wood'] });
    expect(cats[1]).toMatchObject({ label: 'Other', count: 1, tags: [] });
  });
});

describe('packs', () => {
  it('gives one row per pack, biggest first, ties by id', () => {
    const packs = propPacks([
      entry('a', { packId: 'b' }),
      entry('b', { packId: 'a' }),
      entry('c', { packId: 'z' }),
      entry('d', { packId: 'z' }),
    ]);
    expect(packs).toEqual([
      { id: 'z', count: 2 },
      { id: 'a', count: 1 },
      { id: 'b', count: 1 },
    ]);
  });
});

describe('family tiles', () => {
  it('folds a family into one tile named after it, in first-seen order, singletons as themselves', () => {
    const tiles = familyTiles([
      entry('barrel_1', { family: 'barrel', gridSize: '2x2' }),
      entry('crate_1'),
      entry('barrel_2', { family: 'barrel', gridSize: '2x2' }),
      entry('storage_barrel_2_dark', { family: 'storage_barrel_dark' }),
    ]);
    expect(tiles.map((t) => [t.label, t.members.length, t.rep.id])).toEqual([
      ['barrel', 2, 'p:barrel_1'],
      ['crate 1', 1, 'p:crate_1'],
      ['storage barrel 2 dark', 1, 'p:storage_barrel_2_dark'],
    ]);
  });

  it('favourites: a starred family is its whole tile, a starred member its own, in starring order', () => {
    const entries = [
      entry('barrel_1', { family: 'barrel' }),
      entry('barrel_2', { family: 'barrel' }),
      entry('barrel_3', { family: 'barrel' }),
      entry('crate_1'),
    ];
    const tiles = favouriteTiles(['p:barrel_2', 'p:demo-storage:barrel', 'p:crate_1', 'p:gone'], entries);
    expect(tiles.map((t) => [t.label, t.members.length, t.rep.id])).toEqual([
      ['barrel 2', 1, 'p:barrel_2'],
      ['barrel', 3, 'p:barrel_1'],
      ['crate 1', 1, 'p:crate_1'],
    ]);
  });

  it('keeps the same family name in two sets apart', () => {
    const tiles = familyTiles([entry('rock_1', { family: 'rock' }), entry('rock_2', { family: 'rock', set: 'demo-nature' })]);
    expect(tiles).toHaveLength(2);
  });
});

describe('used on this map', () => {
  it('counts each placed pack asset over every layer, and leaves imported images out', () => {
    const asset = (id: string, assetId: string, objectType: 'asset' | 'image' = 'asset'): AnyChild =>
      ({
        id,
        name: id,
        childType: 'asset',
        visible: true,
        objectType,
        assetId,
        position: { x: 0, y: 0 },
        rotation: 0,
        scale: 1,
        width: 1,
        height: 1,
        tint: '#ffffff',
        flipX: false,
        flipY: false,
      }) as AnyChild;
    const a = createDungeonLayer('A');
    const b = createDungeonLayer('B');
    a.children.push(asset('1', 'p:rubble'), asset('2', 'p:rubble'), asset('3', 'blob:img', 'image'));
    b.children.push(asset('4', 'p:rubble'), asset('5', 'p:rock'));
    const used = usedOnMap([a, b] as Layer[]);
    expect([...used]).toEqual([
      ['p:rubble', 3],
      ['p:rock', 1],
    ]);
  });
});

describe('fuzzy search', () => {
  it('needs every token in order, and prefers runs and word starts', () => {
    expect(fuzzyScore('brl', 'barrel')).toBeGreaterThan(0);
    expect(fuzzyScore('lrb', 'barrel')).toBe(0);
    expect(fuzzyScore('barrel dark', 'storage barrel 2 dark')).toBeGreaterThan(0);
    expect(fuzzyScore('barrel zzz', 'storage barrel 2 dark')).toBe(0);
    expect(fuzzyScore('barr', 'barrel')).toBeGreaterThan(fuzzyScore('barr', 'bar rack rope'));
  });

  it('ranks barrels first for "barel", "brl" and "barrel dark" over a whole library', () => {
    const props = libraryProps();
    for (const q of ['barel', 'brl']) {
      const top = searchProps(props, q).slice(0, 5);
      expect(top.length).toBe(5);
      for (const e of top) expect(e.label).toMatch(/barrel/);
    }
    const dark = searchProps(props, 'barrel dark').slice(0, 3);
    for (const e of dark) expect(e.label).toMatch(/barrel.*dark/);
  });

  it('leaves out letters strewn far apart, so "barel" finds the barrel families and few others', () => {
    expect(fuzzyScore('barel', 'bare tree large')).toBe(0);
    const families = new Set(searchProps(libraryProps(), 'barel').map((e) => e.family ?? e.id));
    // Six barrels in three finishes, out of 216 families.
    expect(families.size).toBeGreaterThanOrEqual(18);
    expect(families.size).toBeLessThan(30);
  });

  it('goes to the shorter label on a tie, and an empty query keeps everything in order', () => {
    const list = [entry('barrel_stack_big'), entry('barrel')];
    expect(searchProps(list, 'barrel').map((e) => e.id)).toEqual(['p:barrel', 'p:barrel_stack_big']);
    expect(searchProps(list, '  ')).toEqual(list);
  });

  it('finds a prop by its set or tag when its name does not match', () => {
    const list = [entry('crate', { tags: ['wood'] }), entry('anvil', { set: 'demo-gear', tags: ['gear'] })];
    expect(searchProps(list, 'wood').map((e) => e.id)).toEqual(['p:crate']);
  });

  it('searches a whole library in well under the 5 ms keystroke budget', () => {
    const props = libraryProps();
    // Warmed as a session is by the time anyone types: enough searches for the engine to have compiled it.
    for (let i = 0; i < 50; i++) searchProps(props, i % 2 ? 'warm up' : 'barrel dark');
    // The median of several batches, so one pause on a busy machine cannot decide it.
    const batches: number[] = [];
    for (let b = 0; b < 9; b++) {
      const t0 = performance.now();
      for (let i = 0; i < 10; i++) searchProps(props, 'barrel dark');
      batches.push((performance.now() - t0) / 10);
    }
    batches.sort((x, y) => x - y);
    expect(batches[4]).toBeLessThan(5);
  });

  it('finds exactly what the search found before its texts were kept, in the same order', () => {
    const props = libraryProps();
    const queries = ['barrel', 'barrel dark', 'brl', 'barel', 'chest', 'cr', 'wood', 'storage', 'door', 'a', 'zz', 'Table Round', 'bones skull', 'tree large', 'demo', 'x1', '  lamp  '];
    for (const q of queries) expect(searchProps(props, q).map((e) => e.id), q).toEqual(searchBefore(props, q).map((e) => e.id));
    // And a second time, from the kept texts.
    for (const q of queries) expect(searchProps(props, q).map((e) => e.id), q).toEqual(searchBefore(props, q).map((e) => e.id));
  });
});

/** The search as it was written before each entry's texts were kept (propLibrary.ts), for comparison. */
function searchBefore<E extends PropEntryLike>(entries: readonly E[], query: string): E[] {
  const isWordChar = (ch: string) => /[a-z0-9]/.test(ch);
  const tokenScore = (token: string, text: string): number | null => {
    let best: number | null = null;
    for (let start = text.indexOf(token[0]); start !== -1; start = text.indexOf(token[0], start + 1)) {
      let score = start === 0 ? 1 : 0;
      if (start === 0 || !isWordChar(text[start - 1])) score += 2;
      let prev = -1;
      let at = start;
      let ok = true;
      for (let k = 0; k < token.length; k++) {
        const j = k === 0 ? start : text.indexOf(token[k], at);
        if (j === -1) {
          ok = false;
          break;
        }
        score += 1;
        if (k > 0) score += j === prev + 1 ? 3 : -(j - prev - 1);
        prev = j;
        at = j + 1;
      }
      if (!ok || prev - start + 1 > token.length * 2) continue;
      if (prev === text.length - 1 || !isWordChar(text[prev + 1])) score += 3;
      if (best === null || score > best) best = score;
    }
    return best;
  };
  const score = (q: string, text: string, label: string): number => {
    const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return 0;
    let total = 0;
    for (const t of tokens) {
      const inLabel = tokenScore(t, label.toLowerCase());
      const inText = inLabel === null ? tokenScore(t, text.toLowerCase()) : null;
      if (inLabel === null && inText === null) return 0;
      total += inLabel ?? (inText as number) - 3;
    }
    return Math.max(total, 0.01);
  };
  if (!query.trim()) return [...entries];
  return entries
    .map((e) => ({ e, s: score(query, searchText(e), e.label) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.e.label.length - b.e.label.length)
    .map((x) => x.e);
}
