import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RollCard } from '@dnd/mechanics/rolls';
import { useSessionStore } from '../../session/store';
import { DM, seat, sent } from '../tokens/playTestSeat';
import { handoutOf, handoutText, pinCard } from './pinHandout';

const copy = vi.hoisted(() => vi.fn());
vi.mock('./sheetLink', () => ({ copySheetPortrait: copy }));

beforeEach(() => copy.mockReset());

describe('a handout from a card', () => {
  it('reads the facts as sentences with the description under them, within the handout’s limit', () => {
    expect(handoutText({ facts: ['2nd Level Conjuration', '60 feet'] }, 'Webbing fills a cube.')).toBe('2nd Level Conjuration. 60 feet.\n\nWebbing fills a cube.');
    expect(handoutText({ facts: [] }, undefined)).toBe('');
    expect(handoutText({ facts: [] }, 'x'.repeat(3000))).toHaveLength(2000);
  });

  it('says each fact once, with a capital, and nothing at all when there are none', () => {
    expect(handoutText({ facts: ['action', 'action'] }, 'You exhale fire.')).toBe('Action.\n\nYou exhale fire.');
    expect(handoutText({ facts: ['', ' '] }, 'You exhale fire.')).toBe('You exhale fire.');
    expect(handoutText({ facts: ['action', 'Action'] }, undefined)).toBe('Action.');
  });

  it('names the sheet it came from, and fits the story module’s limits', () => {
    expect(handoutOf({ what: 'spell', name: 'Web', facts: [] }, 'd', 'Willow')).toEqual({ caption: 'Web', text: 'd', from: "From Willow's sheet" });
    expect(handoutOf({ what: 'trait', name: 'N'.repeat(200), facts: [] }, 'd', 'W'.repeat(100))).toMatchObject({ caption: 'N'.repeat(80), from: expect.stringMatching(/^From W+/) });
    expect(handoutOf({ what: 'trait', name: 'T', facts: [] }, 'd', 'W'.repeat(100)).from).toHaveLength(60);
    expect(handoutOf({ what: 'item', name: 'Potion', facts: [] }, 'd', undefined).from).toBe('From a D&D Beyond sheet');
  });
});

/** The table's answer: the story module now holds the handout and shows it. */
const tableShows = (id: unknown) =>
  useSessionStore.setState((s) => ({
    session: {
      ...s.session!,
      modules: {
        ...s.session!.modules,
        story: { handouts: [{ id, caption: 'x' }], shown: { handoutId: id, audience: 'all', mode: 'card', shownAt: 1, dismissed: [] }, titleCard: null, journal: [] },
      },
    },
  }));

/** Pins a card and plays the table's answer once both commands are out. */
async function pinAnd(answer: (id: unknown) => void, ...args: Parameters<typeof pinCard>) {
  const spy = seat({}, DM);
  const result = pinCard(...args);
  await vi.waitFor(() => expect(sent(spy)).toHaveLength(2));
  answer((sent(spy)[0][2] as Record<string, unknown>).id);
  return { spy, result: await result };
}

describe('pinning a card', () => {
  it('makes the handout and shows it to everyone, and says so once the table shows it', async () => {
    const { spy, result } = await pinAnd(tableShows, { what: 'item', name: 'Potion of Healing', facts: ['Potion'] }, 'You regain 2d4 + 2 hit points.', 'Nettle');
    expect(result).toBe('pinned');
    const [[, a1, upsert], [, a2, show]] = sent(spy) as [string, string, Record<string, unknown>][];
    expect([a1, a2]).toEqual(['handout-upsert', 'show']);
    expect(upsert).toMatchObject({ caption: 'Potion of Healing', text: 'Potion.\n\nYou regain 2d4 + 2 hit points.', from: "From Nettle's sheet" });
    expect(show).toEqual({ handoutId: upsert.id, audience: 'all', mode: 'card' });
    expect(copy).not.toHaveBeenCalled();
  });

  it('copies a portrait once, and makes the handout from the copy', async () => {
    copy.mockResolvedValue('asset-9');
    const card: RollCard = { what: 'portrait', name: 'Willow', facts: [], image: 'https://www.dndbeyond.com/a.png' };
    const { spy, result } = await pinAnd(tableShows, card, undefined, 'Willow');
    expect(result).toBe('pinned');
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy).toHaveBeenCalledWith('https://www.dndbeyond.com/a.png');
    const [[, , upsert]] = sent(spy) as [string, string, Record<string, unknown>][];
    expect(upsert).toMatchObject({ caption: 'Willow', assetId: 'asset-9', from: "From Willow's sheet" });
    expect(upsert).not.toHaveProperty('text');
  });

  it('makes nothing when the portrait cannot be copied, and does not try twice', async () => {
    copy.mockResolvedValue(null);
    const spy = seat({}, DM);
    expect(await pinCard({ what: 'portrait', name: 'Willow', facts: [], image: 'https://www.dndbeyond.com/a.png' }, undefined, 'Willow')).toBe('picture');
    expect(copy).toHaveBeenCalledTimes(1);
    expect(spy).not.toHaveBeenCalled();
  });

  it('gives a portrait with no picture its name as words, since a handout needs something', async () => {
    const { spy } = await pinAnd(tableShows, { what: 'portrait', name: 'Willow', facts: [] }, undefined, 'Willow');
    expect((sent(spy)[0][2] as Record<string, unknown>).text).toBe('Willow');
  });

  it('says refused, not pinned, when the table turns a command down', async () => {
    const { result } = await pinAnd(
      () => useSessionStore.setState({ lastError: { code: 'invalid-command', message: 'a handout needs an image or some text', at: Date.now() } }),
      { what: 'item', name: 'Potion', facts: [] },
      'Heals.',
      'Nettle',
    );
    expect(result).toBe('refused');
  });

  it('says refused when the table never answers', async () => {
    vi.useFakeTimers();
    try {
      seat({}, DM);
      const result = pinCard({ what: 'item', name: 'Potion', facts: [] }, 'Heals.', 'Nettle');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await result).toBe('refused');
    } finally {
      vi.useRealTimers();
    }
  });
});
