// Finishing pass 12.4: the table page mounts before its session has arrived (the blank page of
// the first browser run, a store selector that made a fresh empty list on every read). Every
// seat's chrome has to sit through `session: null` and then take the snapshot without looping.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { TABLE_INITIAL } from '@dnd/mechanics/table';
import { useSessionStore } from '../session/store';
import { BRAM, DM, seat, tokensState } from '../modules/tokens/playTestSeat';
import GameTable from './GameTable';

// The renderer is the one part a DOM without WebGL cannot mount; the chrome around it is the test.
const renderer = vi.hoisted(() => vi.fn(() => null));
vi.mock('../renderer/GameRenderer', () => ({ GameRenderer: renderer }));

const LOOP = /getSnapshot should be cached|Maximum update depth|infinite loop/i;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mountBeforeSession(you: typeof DM, table: unknown) {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  // Seated, then the session taken away: the page is up, the snapshot is not.
  seat({ table, tokens: tokensState([]) }, you, [DM, BRAM]);
  const arriving = useSessionStore.getState().session!;
  useSessionStore.setState({ session: null, you: null });
  render(<GameTable />);
  act(() => useSessionStore.setState({ session: arriving, you }));
  const loops = errors.mock.calls.filter((args) => args.some((a) => LOOP.test(String(a))));
  return { loops };
}

describe('the table page before its session arrives', () => {
  it('a DM: blank at first, then the table with the lobby strip, and no render loop', () => {
    const { loops } = mountBeforeSession(DM, { ...TABLE_INITIAL, started: false });
    expect(loops).toEqual([]);
    expect(screen.getByTestId('top-right')).toBeTruthy();
    expect(screen.getByTestId('lobby-strip')).toBeTruthy();
  });

  it('a DM on a started table: the chrome, and no render loop', () => {
    const { loops } = mountBeforeSession(DM, { ...TABLE_INITIAL });
    expect(loops).toEqual([]);
    expect(screen.getByTestId('top-right')).toBeTruthy();
    expect(screen.queryByTestId('lobby-strip')).toBeNull();
  });

  it('a player: the lobby once the snapshot says the table has not started, and no render loop', () => {
    const { loops } = mountBeforeSession(BRAM, { ...TABLE_INITIAL, started: false });
    expect(loops).toEqual([]);
    expect(screen.getByTestId('lobby')).toBeTruthy();
  });

  it('a player on a started table: the chrome, and no render loop', () => {
    const { loops } = mountBeforeSession(BRAM, { ...TABLE_INITIAL });
    expect(loops).toEqual([]);
    expect(screen.getByTestId('top-right')).toBeTruthy();
  });
});

describe('the table page’s own box', () => {
  // A pill sliding in past the window's edge must not widen the document: a scrollbar coming
  // and going resizes the map's canvas, which clears it.
  it('clips whatever pokes out of it', () => {
    seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([]) }, BRAM, [DM, BRAM]);
    const { container } = render(<GameTable />);
    const page = container.querySelector('[data-page="table"]');
    expect(page?.classList.contains('overflow-hidden')).toBe(true);
  });
});

describe('a player’s page before the table slice arrives', () => {
  // A player's pass, readable the way `seatRole` reads one before any snapshot names the seat.
  const PLAYER_PASS = `${btoa(JSON.stringify({ role: 'player', campaignId: 'c1' }))}.sig`;

  it('draws no map until it knows the table has not started, then shows the lobby card', () => {
    renderer.mockClear();
    seat({ table: { ...TABLE_INITIAL, started: false }, tokens: tokensState([]) }, BRAM, [DM, BRAM]);
    const arriving = useSessionStore.getState().session!;
    // A refresh: the pass is in hand, the snapshot is not.
    useSessionStore.setState({ session: null, you: null, token: PLAYER_PASS });
    render(<GameTable />);
    expect(screen.getByTestId('table-waiting')).toBeTruthy();
    expect(screen.queryByTestId('top-right')).toBeNull();
    // A session with no `table` slice yet is no better: TABLE_INITIAL would read it as running.
    act(() => useSessionStore.setState({ session: { ...arriving, modules: { tokens: arriving.modules.tokens } }, you: BRAM }));
    expect(screen.getByTestId('table-waiting')).toBeTruthy();
    act(() => useSessionStore.setState({ session: arriving }));
    expect(screen.getByTestId('lobby')).toBeTruthy();
    expect(screen.queryByTestId('table-waiting')).toBeNull();
    expect(renderer).not.toHaveBeenCalled();
  });

  it('mounts the map at once when the snapshot says the table has started', () => {
    renderer.mockClear();
    seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([]) }, BRAM, [DM, BRAM]);
    const arriving = useSessionStore.getState().session!;
    useSessionStore.setState({ session: null, you: null, token: PLAYER_PASS });
    render(<GameTable />);
    expect(renderer).not.toHaveBeenCalled();
    act(() => useSessionStore.setState({ session: arriving, you: BRAM }));
    expect(screen.queryByTestId('lobby')).toBeNull();
    expect(screen.getByTestId('top-right')).toBeTruthy();
    expect(renderer).toHaveBeenCalled();
  });
});

describe('Start, on a player’s page', () => {
  const start = () =>
    act(() => {
      const s = useSessionStore.getState().session!;
      useSessionStore.setState({ session: { ...s, modules: { ...s.modules, table: { ...TABLE_INITIAL } } } });
    });

  afterEach(() => {
    delete (HTMLElement.prototype as { animate?: unknown }).animate;
  });

  it('mounts the table at once and fades the same lobby out over it in one opacity ramp', () => {
    const ramp = { onfinish: null as null | (() => void), cancel: vi.fn() };
    const animate = vi.fn(() => ramp);
    Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true });
    seat({ table: { ...TABLE_INITIAL, started: false }, tokens: tokensState([]) }, BRAM, [DM, BRAM]);
    render(<GameTable />);
    const lobby = screen.getByTestId('lobby');
    start();
    expect(screen.getByTestId('top-right')).toBeTruthy();
    expect(screen.getByTestId('lobby')).toBe(lobby);
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate).toHaveBeenCalledWith([{ opacity: 1 }, { opacity: 0 }], expect.objectContaining({ duration: 280 }));
    act(() => ramp.onfinish!());
    expect(screen.queryByTestId('lobby')).toBeNull();
    expect(screen.getByTestId('top-right')).toBeTruthy();
  });

  it('swaps at once where the browser cannot animate', () => {
    seat({ table: { ...TABLE_INITIAL, started: false }, tokens: tokensState([]) }, BRAM, [DM, BRAM]);
    render(<GameTable />);
    start();
    expect(screen.queryByTestId('lobby')).toBeNull();
    expect(screen.getByTestId('top-right')).toBeTruthy();
  });
});
