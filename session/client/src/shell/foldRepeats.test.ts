import { describe, expect, it } from 'vitest';
import { foldRepeats, type Repeat } from './foldRepeats';

interface Roll extends Repeat {
  id: string;
}
const T0 = 1_700_000_000_000;
const roll = (id: string, s: number, over: Partial<Roll> = {}): Roll => ({ id, by: 'nettle', what: 'Stealth', at: T0 + s * 1000, ...over });
/** "a", or "a ×2(b,c)" for a line with repeats folded under it. */
const read = (items: (Roll | { id: string; note: true })[]) =>
  foldRepeats(items, (i) => ('note' in i ? null : i)).map(({ item, repeats }) => item.id + (repeats.length ? ` ×${repeats.length}(${repeats.map((r) => r.id).join(',')})` : ''));

describe('folding repeated rolls', () => {
  it('leaves the first roll and a single repeat as lines of their own, and folds from two repeats on', () => {
    expect(read([roll('a', 0)])).toEqual(['a']);
    expect(read([roll('a', 0), roll('b', 3)])).toEqual(['a', 'b']);
    expect(read([roll('a', 0), roll('b', 3), roll('c', 6)])).toEqual(['a ×2(b,c)']);
  });

  it('counts the window between neighbours, not from the first roll', () => {
    expect(read([roll('a', 0), roll('b', 30), roll('c', 60), roll('d', 90)])).toEqual(['a ×3(b,c,d)']);
    expect(read([roll('a', 0), roll('b', 5), roll('c', 10), roll('d', 40.001), roll('e', 45)])).toEqual(['a ×2(b,c)', 'd', 'e']);
  });

  it('is ended by a different roll of the same player', () => {
    expect(read([roll('a', 0), roll('b', 2), roll('x', 4, { what: 'Perception' }), roll('c', 6), roll('d', 8)])).toEqual(['a', 'b', 'x', 'c', 'd']);
    expect(read([roll('a', 0), roll('b', 2), roll('x', 4, { what: null }), roll('c', 6)])).toEqual(['a', 'b', 'x', 'c']);
  });

  it('is not ended by other players or by lines that are not rolls', () => {
    const items = [roll('a', 0), roll('o1', 1, { by: 'bram' }), roll('b', 2), { id: 'door', note: true as const }, roll('o2', 3, { by: 'bram' }), roll('c', 4), roll('o3', 5, { by: 'bram' })];
    expect(read(items)).toEqual(['a ×2(b,c)', 'o1 ×2(o2,o3)', 'door']);
  });

  it('never folds two rolls of nothing in particular', () => {
    expect(read([roll('a', 0, { what: null }), roll('b', 1, { what: null }), roll('c', 2, { what: null })])).toEqual(['a', 'b', 'c']);
  });

  it('keeps a roll marked to stand alone on its own line, without ending the run', () => {
    expect(read([roll('a', 0), roll('b', 25), roll('n', 50, { alone: true }), roll('c', 75), roll('d', 80)])).toEqual(['a ×3(b,c,d)', 'n']);
  });

  it('keeps every roll it was given', () => {
    const items = Array.from({ length: 40 }, (_, i) => roll(`r${i}`, i * 7, { by: `p${i % 3}`, what: i % 5 === 0 ? 'x' : 'y' }));
    const kept = foldRepeats(items, (i) => i).flatMap(({ item, repeats }) => [item, ...repeats]);
    expect(kept.map((r) => r.id).sort()).toEqual(items.map((r) => r.id).sort());
  });
});
