// The seat's own roll in the tab title for six seconds after it lands.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { RollEvent } from '@dnd/mechanics/rolls';
import { useSessionStore } from '../../session/store';
import { BRAM, DM, seat } from '../tokens/playTestSeat';
import { resetArrivals } from './rollPills';
import { useRollInTitle } from './rollInTitle';

const row = (id: string, over: Partial<RollEvent> = {}): RollEvent => ({ id, at: 1, identityId: BRAM.identityId, playerName: 'Sam', source: 'dndbeyond', visibility: 'public', kind: 'skill', subject: 'Stealth', total: 17, ...over });
const land = (event: RollEvent) =>
  act(() =>
    useSessionStore.setState((s) => {
      const rolls = s.session!.modules.rolls as { log: RollEvent[] };
      return { session: { ...s.session!, modules: { ...s.session!.modules, rolls: { log: [...rolls.log, event] } } } };
    }),
  );
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  resetArrivals();
  document.title = 'Good Goblin table';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a roll in the tab title', () => {
  it('stands for six seconds, and never for a roll that was there before', () => {
    seat({ rolls: { log: [row('old')] } }, BRAM);
    renderHook(() => useRollInTitle());
    expect(document.title).toBe('Good Goblin table');
    land(row('a'));
    expect(document.title).toBe('17 Stealth · Good Goblin');
    pass(5900);
    expect(document.title).toBe('17 Stealth · Good Goblin');
    pass(200);
    expect(document.title).toBe('Good Goblin table');
  });

  it('a newer roll takes its place for its own six seconds', () => {
    seat({ rolls: { log: [] } }, BRAM);
    renderHook(() => useRollInTitle());
    land(row('a'));
    pass(4000);
    land(row('b', { total: 9 }));
    expect(document.title).toBe('9 Stealth · Good Goblin');
    pass(4000);
    expect(document.title).toBe('9 Stealth · Good Goblin');
    pass(2100);
    expect(document.title).toBe('Good Goblin table');
  });

  it('is the seat’s own: nobody else’s, the DM’s for the DM', () => {
    seat({ rolls: { log: [] } }, DM);
    renderHook(() => useRollInTitle());
    land(row('a'));
    expect(document.title).toBe('Good Goblin table');
    land(row('b', { identityId: DM.identityId, kind: undefined, subject: undefined, title: 'Goblin attack', total: 21 }));
    expect(document.title).toBe('21 Goblin attack · Good Goblin');
  });

  it('gives no number of a blind roll away', () => {
    seat({ rolls: { log: [] } }, BRAM);
    renderHook(() => useRollInTitle());
    land(row('a', { blind: true, mode: 'blind', visibility: 'private', total: undefined }));
    expect(document.title).toBe('Stealth rolled · Good Goblin');
  });
});
