// A roll from an unlinked sheet reaches every table tab of the browser; the one used last posts it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '../../session/store';
import { BRAM, seat } from '../tokens/playTestSeat';
import { inOneTab } from './oneTab';

/** The browser's locks, shared by its tabs; `others` are the ones other tabs hold. */
let held: Set<string>;
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  held = new Set();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (name: string, run: () => Promise<void>) => {
        held.add(name);
        await run();
        held.delete(name);
      },
      query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }),
    },
  });
  seat({}, BRAM);
  useSessionStore.setState({ connection: 'open' });
});
afterEach(() => {
  useSessionStore.setState({ connection: 'closed' });
  Reflect.deleteProperty(navigator, 'locks');
  vi.useRealTimers();
});

const posts = async () => {
  const post = vi.fn();
  inOneTab(post);
  await settle();
  return post.mock.calls.length;
};
const used = (at: number, tab: string) => `gg-table-used:${String(at).padStart(15, '0')}:${tab}`;

describe('one tab for a roll', () => {
  it('is this one when it is the only table tab', async () => {
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(await posts()).toBe(1);
  });

  it('is the tab used last: another one used since then takes it, and coming back here takes it back', async () => {
    window.dispatchEvent(new Event('focus'));
    await settle();
    held.add(used(1_000_500, 'other'));
    expect(await posts()).toBe(0);
    vi.setSystemTime(1_001_000);
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(await posts()).toBe(1);
    // A tab says so once: the old mark is gone.
    expect(held.size).toBe(2);
  });

  it('is this one again when the other tab closed', async () => {
    window.dispatchEvent(new Event('focus'));
    await settle();
    const other = used(1_000_500, 'other');
    held.add(other);
    held.delete(other);
    expect(await posts()).toBe(1);
  });

  it('a tab whose table has ended is no table tab', async () => {
    window.dispatchEvent(new Event('focus'));
    await settle();
    useSessionStore.setState({ connection: 'closed' });
    await settle();
    expect(held.size).toBe(0);
  });

  it('posts at once where the browser has no locks', () => {
    Reflect.deleteProperty(navigator, 'locks');
    const post = vi.fn();
    inOneTab(post);
    expect(post).toHaveBeenCalledTimes(1);
  });
});
