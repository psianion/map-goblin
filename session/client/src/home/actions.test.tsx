// A seat's Rejoin on the home page sits down the way the join page's "Continue as" does: its own
// table on a fresh token, a later hosting by name on that table's code, and the join page for
// the code when the server will not take it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { rememberSeat, rememberedSeat, type RememberedSeat } from '../session/seatMemory';
import { useSessionStore } from '../session/store';
import { SeatRows } from './HomeLists';
import type { SeatRow } from './useHomeStatus';

vi.mock('../session/auth', async (original) => ({
  ...(await original<typeof import('../session/auth')>()),
  joinAsPlayer: vi.fn(),
  renewSeat: vi.fn(),
  startDiscordSignIn: vi.fn(),
}));
const auth = await import('../session/auth');
vi.mock('../session/prepareTableForJoin', () => ({ prepareTableForJoin: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../pages/routeChunks', () => ({ warmTable: vi.fn(), loadJoinPrep: () => import('../session/prepareTableForJoin') }));

const SERVER = 'http://game.example';
const connect = vi.fn();

const SEAT: RememberedSeat = { name: 'Pim', identityId: 'p-1', token: 'old-token', sessionId: 's1', code: 'OLD234', server: SERVER, lastOpenedAt: 7 };

/** A seat whose own table ended, with the campaign hosted again under a new code. */
const laterHosting = (seat: RememberedSeat = SEAT): SeatRow => ({
  campaignId: 'c1',
  seat,
  server: SERVER,
  lastOpenedAt: 7,
  status: { kind: 'live', started: true, atTable: [] },
  campaignName: 'Cragmaw',
  sessionId: 's2',
  inviteCode: 'NEW234',
});

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.mocked(auth.joinAsPlayer).mockReset();
  vi.mocked(auth.renewSeat).mockReset();
  connect.mockReset();
  useSessionStore.setState({ connect });
});
afterEach(() => cleanup());

describe('Rejoin on a seat', () => {
  it('sits down at a later hosting by the remembered name, on its new code, and remembers the new seat', async () => {
    rememberSeat('c1', SEAT);
    vi.mocked(auth.joinAsPlayer).mockResolvedValue({ identityId: 'p-2', campaignId: 'c1', sessionId: 's2', token: 'new-token' });
    render(<SeatRows rows={[laterHosting()]} manyServers={false} />);
    fireEvent.click(screen.getByTestId('seat-rejoin'));
    await waitFor(() => expect(window.location.pathname).toBe('/table'));
    expect(auth.joinAsPlayer).toHaveBeenCalledWith('NEW234', 'Pim');
    expect(auth.renewSeat).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledWith('new-token');
    expect(rememberedSeat('c1')).toEqual({
      ...SEAT,
      identityId: 'p-2',
      token: 'new-token',
      sessionId: 's2',
      code: 'NEW234',
      campaignName: 'Cragmaw',
    });
  });

  it('goes to the join page for the new code when the server will not take the name', async () => {
    vi.mocked(auth.joinAsPlayer).mockRejectedValue(new Error(auth.DISCORD_REQUIRED));
    render(<SeatRows rows={[laterHosting()]} manyServers={false} />);
    fireEvent.click(screen.getByTestId('seat-rejoin'));
    await waitFor(() => expect(window.location.pathname).toBe('/join/NEW234'));
    expect(connect).not.toHaveBeenCalled();
  });

  it('sends a Discord seat to the join page for the new code, never in by name', async () => {
    render(<SeatRows rows={[laterHosting({ ...SEAT, discord: { name: 'Pim' } })]} manyServers={false} />);
    fireEvent.click(screen.getByTestId('seat-rejoin'));
    await waitFor(() => expect(window.location.pathname).toBe('/join/NEW234'));
    expect(auth.joinAsPlayer).not.toHaveBeenCalled();
  });

  it('says so, and stays, when the server does not answer', async () => {
    vi.mocked(auth.joinAsPlayer).mockRejectedValue(new Error(auth.UNREACHABLE));
    render(<SeatRows rows={[laterHosting()]} manyServers={false} />);
    fireEvent.click(screen.getByTestId('seat-rejoin'));
    await screen.findByRole('alert');
    expect(window.location.pathname).toBe('/');
  });

  it('takes its own table back on a fresh token', async () => {
    rememberSeat('c1', SEAT);
    vi.mocked(auth.renewSeat).mockResolvedValue({ token: 'fresh-token', exp: 1 });
    render(<SeatRows rows={[{ ...laterHosting(), sessionId: 's1', inviteCode: 'OLD234' }]} manyServers={false} />);
    fireEvent.click(screen.getByTestId('seat-rejoin'));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('fresh-token'));
    expect(auth.joinAsPlayer).not.toHaveBeenCalled();
    expect(rememberedSeat('c1')?.token).toBe('fresh-token');
  });
});
