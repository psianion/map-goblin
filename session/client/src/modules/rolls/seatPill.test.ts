// The seat's own pill while a roll waits for the link, and whose dice sound louder.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { RollEvent } from '@dnd/mechanics/rolls';
import { useSessionStore } from '../../session/store';
import { mixer } from '../sound/mixer';
import { BRAM, DM, YARA, seat } from '../tokens/playTestSeat';
import { resetArrivals, useSeatPill, type PillSeat } from './rollPills';
import { sendOrKeep, useUnsent } from './unsent';

const BRAM_SEAT: PillSeat = { ids: [BRAM.identityId], dm: false };
const DM_SEAT: PillSeat = { ids: [DM.identityId], dm: true };
const land = (identityId: string) =>
  act(() =>
    useSessionStore.setState((s) => {
      const event = { id: identityId, at: 1, identityId, playerName: 'x', source: 'server', visibility: 'public', title: 'Stealth', total: 12 } as RollEvent;
      return { session: { ...s.session!, modules: { ...s.session!.modules, rolls: { log: [event] } } } };
    }),
  );

beforeEach(() => {
  resetArrivals();
  useUnsent.setState({ kept: [] });
});
afterEach(() => {
  cleanup();
  useUnsent.setState({ kept: [] });
  vi.restoreAllMocks();
});

describe('a roll that waits for the link', () => {
  const keep = (label: string) => act(() => void sendOrKeep({ label, send: () => false }));

  it('is on the roller’s own pill, and more than one are counted', () => {
    seat({ rolls: { log: [] } }, BRAM);
    useSessionStore.setState({ connection: 'reconnecting' });
    const own = renderHook(() => useSeatPill(BRAM_SEAT));
    const other = renderHook(() => useSeatPill({ ids: [YARA.identityId], dm: false }));
    keep('Stealth');
    expect(own.result.current.pill).toEqual({ st: 'unsent', label: 'Stealth' });
    keep('1d6');
    expect(own.result.current.pill).toEqual({ st: 'unsent', label: '2 rolls' });
    expect(other.result.current.pill).toBeNull();
  });
});

describe('the dice sound', () => {
  it('is louder for the seat’s own roll, the DM’s too, and softer for someone else’s', () => {
    const dice = vi.spyOn(mixer, 'dice').mockImplementation(() => {});
    for (const [you, whose, soft] of [
      [BRAM, BRAM_SEAT, false],
      [DM, DM_SEAT, false],
      [DM, BRAM_SEAT, true],
    ] as const) {
      dice.mockClear();
      resetArrivals();
      seat({ rolls: { log: [] } }, you);
      const { unmount } = renderHook(() => useSeatPill(whose));
      land(whose.ids[0]!);
      expect(dice).toHaveBeenCalledWith('rattle', soft);
      unmount();
    }
  });
});
