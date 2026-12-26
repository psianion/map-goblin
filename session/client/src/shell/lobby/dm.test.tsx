import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import { useStore } from '@dnd/core/src/store/store';
import { TABLE_INITIAL } from '@dnd/mechanics/table';
import { useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { BRAM, DM, SCENE, def, seat, sent, token, tokensState } from '../../modules/tokens/playTestSeat';
import { useTableShell } from '../tableShell';
import { SessionMenu } from '../top/SessionMenu';
import { cellRect, handCharacter } from './lobbyState';
import { LobbyStrip } from './LobbyStrip';
import { PartyStartLayer } from './PartyStartLayer';
import { SeatRoster } from './SeatRoster';

const KIT: PlayerInfo = { identityId: 'p-kit', name: 'Kit', role: 'player', connected: true };
const players = [DM, BRAM, KIT];
const notStarted = { ...TABLE_INITIAL, started: false, ready: { [BRAM.identityId]: `${SCENE}:m`, [KIT.identityId]: `${SCENE}:old` } };
const bram = def({ id: 'd-bram', name: 'Bram', kind: 'pc' });
const yara = def({ id: 'd-yara', name: 'Yara', kind: 'pc', ownerIdentityId: KIT.identityId, ownerName: KIT.name });

beforeEach(() => useActiveTool.getState().setActiveTool(null));
afterEach(cleanup);

describe('the DM lobby strip', () => {
  it('reads the ready count as text and opens the seats and switches from a control named Lobby settings', () => {
    seat({ table: notStarted }, DM, players);
    render(<LobbyStrip />);
    const opener = screen.getByRole('button', { name: 'Lobby settings' });
    expect(opener).toBe(screen.getByTestId('lobby-ready-count'));
    expect(opener.textContent).toBe('Lobby settings');
    expect(opener.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByTestId('lobby-ready').textContent).toBe('1 of 2 ready');
    expect(screen.getByTestId('lobby-ready').closest('button')).toBeNull();
    // Its words also show as a tooltip on keyboard focus.
    fireEvent.focus(opener);
    expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe('Lobby settings');
    cleanup();
    seat({ table: notStarted }, DM, [DM]);
    render(<LobbyStrip />);
    expect(screen.getByTestId('lobby-ready').textContent).toBe('No players yet');
  });

  it('says the table is not started, counts the seats ready for the live scene, and starts it', () => {
    const spy = seat({ table: notStarted, tokens: tokensState([], [bram]) }, DM, players);
    render(<LobbyStrip />);
    expect(screen.getByTestId('lobby-strip').textContent).toContain('Not started');
    expect(screen.getByTestId('lobby-ready').textContent).toBe('1 of 2 ready');
    fireEvent.click(screen.getByTestId('lobby-start'));
    expect(sent(spy)).toEqual([['table', 'start', { on: true }]]);
  });

  it('is gone once the table has started, and never shows on a player seat', () => {
    seat({ table: { ...TABLE_INITIAL } }, DM, players);
    render(<LobbyStrip />);
    expect(screen.queryByTestId('lobby-strip')).toBeNull();
    cleanup();
    seat({ table: notStarted }, BRAM, players);
    render(<LobbyStrip />);
    expect(screen.queryByTestId('lobby-strip')).toBeNull();
  });

  it('draws nothing, and does not loop, while the session is still on its way', () => {
    seat({ table: notStarted }, DM, players);
    useSessionStore.setState({ session: null });
    render(<LobbyStrip />);
    expect(screen.queryByTestId('lobby-strip')).toBeNull();
  });

  it('opens the roster: a character per seat as a picture, the switches and the party start tool', async () => {
    const spy = seat({ table: notStarted, tokens: tokensState([], [bram, yara]) }, DM, players);
    render(<LobbyStrip />);
    fireEvent.click(screen.getByTestId('lobby-ready-count'));
    await screen.findByTestId('lobby-roster');
    const seats = screen.getAllByTestId('roster-seat');
    expect(seats[0].textContent).toContain('No character');
    expect(seats[1].textContent).toContain('Yara');
    expect(screen.getByTestId(`roster-where-${KIT.identityId}`).textContent).toBe('Appears on the map at Start');
    fireEvent.click(screen.getByTestId(`roster-pc-${BRAM.identityId}`));
    const picker = screen.getByTestId(`roster-picker-${BRAM.identityId}`);
    const tiles = Array.from(picker.querySelectorAll('[data-testid="roster-pick"]'));
    expect(tiles.map((t) => [t.textContent, t.getAttribute('data-state'), (t as HTMLButtonElement).disabled])).toEqual([
      ['BRBramFree', 'free', false],
      ['YAYaraTaken by Kit', 'taken', true],
    ]);
    fireEvent.click(tiles[0]!);
    expect(sent(spy)).toContainEqual(['tokens', 'library-upsert', { id: 'd-bram', ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }]);
    expect(screen.queryByTestId(`roster-picker-${BRAM.identityId}`)).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Players can make their own character' }));
    expect(sent(spy)).toContainEqual(['table', 'set-lobby', { playersMakePcs: false }]);
    fireEvent.click(screen.getByTestId('lobby-party-start'));
    expect(useActiveTool.getState().activeTool).toBe('party-start');
  });

  it('W4: holds the Session menu’s Allow guests without Discord switch on a linked campaign, saved the same way', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
      Response.json({ guildName: 'Good Goblin', dmDiscordId: '1', allowGuests: init?.method === 'PATCH' }),
    );
    vi.stubGlobal('fetch', fetch);
    try {
      seat({ table: notStarted }, DM, players);
      render(<LobbyStrip />);
      fireEvent.click(screen.getByTestId('lobby-ready-count'));
      const toggle = await screen.findByRole('switch', { name: 'Allow guests without Discord' });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      expect(fetch.mock.calls[0]![0]).toMatch(/\/api\/campaigns\/c\/discord$/);
      fireEvent.click(toggle);
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
      expect(fetch.mock.calls[1]![1]!.method).toBe('PATCH');
      expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body))).toEqual({ allowGuests: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows no guests switch in the lobby settings of a campaign with no Discord server', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'not-linked' }, { status: 404 })));
    try {
      seat({ table: notStarted }, DM, players);
      render(<LobbyStrip />);
      fireEvent.click(screen.getByTestId('lobby-ready-count'));
      await screen.findByTestId('lobby-roster');
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.queryByTestId('allow-guests')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('takes a character back with No character, and Esc closes the picker', async () => {
    const spy = seat({ table: notStarted, tokens: tokensState([], [bram, yara]) }, DM, players);
    render(<LobbyStrip />);
    fireEvent.click(screen.getByTestId('lobby-ready-count'));
    await screen.findByTestId('lobby-roster');
    fireEvent.click(screen.getByTestId(`roster-pc-${KIT.identityId}`));
    const picker = screen.getByTestId(`roster-picker-${KIT.identityId}`);
    expect(picker.querySelector('[data-state="mine"]')?.textContent).toContain("This seat's");
    fireEvent.keyDown(picker, { key: 'Escape' });
    expect(screen.queryByTestId(`roster-picker-${KIT.identityId}`)).toBeNull();
    fireEvent.click(screen.getByTestId(`roster-pc-${KIT.identityId}`));
    fireEvent.click(screen.getByTestId('roster-pick-none'));
    expect(sent(spy)).toContainEqual(['tokens', 'library-upsert', { id: 'd-yara', ownerIdentityId: null, ownerName: null }]);
  });
});

describe('the seats on a started table', () => {
  it('say which character is on the map and put one that is not there with Put on the map', () => {
    const onMap = token({ id: 't-yara', defId: 'd-yara', kind: 'pc', ownerId: KIT.identityId });
    const spy = seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([onMap], [{ ...bram, ownerIdentityId: BRAM.identityId }, yara]) }, DM, players);
    render(<SeatRoster />);
    expect(screen.getByTestId(`roster-where-${KIT.identityId}`).textContent).toBe('On the map');
    fireEvent.click(screen.getByTestId(`roster-place-${BRAM.identityId}`));
    expect(sent(spy)).toEqual([['tokens', 'place-pc', { defId: 'd-bram' }]]);
  });
});

describe('handing a seat a character', () => {
  it('gives the old one back to the pool and the new one to the seat, with its token on the map', () => {
    const spy = seat({ tokens: tokensState([token({ id: 't-bram', defId: 'd-bram', kind: 'pc' })], [bram, yara]) }, DM, players);
    handCharacter(KIT, 'd-bram', tokensState([token({ id: 't-bram', defId: 'd-bram', kind: 'pc' })], [bram, yara]), SCENE);
    expect(sent(spy)).toEqual([
      ['tokens', 'library-upsert', { id: 'd-yara', ownerIdentityId: null, ownerName: null }],
      ['tokens', 'library-upsert', { id: 'd-bram', ownerIdentityId: KIT.identityId, ownerName: KIT.name }],
      ['tokens', 'assign', { id: 't-bram', identityId: KIT.identityId }],
    ]);
  });
});

describe('the party start area', () => {
  it('is a rectangle of cells whichever way the drag went', () => {
    expect(cellRect({ x: 5, y: 2 }, { x: 3, y: 4 })).toEqual({ x0: 3, y0: 2, x1: 5, y1: 4 });
  });

  it('shows on the DM map while not started or while the tool is armed', () => {
    const area = { partyStart: { [SCENE]: { x0: 1, y0: 1, x1: 3, y1: 3 } } };
    seat({ table: notStarted, tokens: { ...tokensState([]), ...area } }, DM, players);
    render(<PartyStartLayer />);
    expect(screen.getByTestId('party-start-outline').textContent).toBe('Party start');
    cleanup();
    seat({ table: { ...TABLE_INITIAL }, tokens: { ...tokensState([]), ...area } }, DM, players);
    const { rerender } = render(<PartyStartLayer />);
    expect(screen.queryByTestId('party-start-outline')).toBeNull();
    useActiveTool.getState().setActiveTool('party-start');
    rerender(<PartyStartLayer />);
    expect(screen.getByTestId('party-start-outline')).toBeTruthy();
  });
});

describe('a level’s spot on a map with several levels', () => {
  const start = { x0: 1, y0: 1, x1: 3, y1: 3, levelId: 'lv1' };
  const spots = { partyStart: { [SCENE]: start }, levelSpots: { [SCENE]: { lv2: { x0: 5, y0: 5, x1: 6, y1: 6, levelId: 'lv2' } } } };
  const levels = useStore.getState().levels;
  const at = (levelId: string, started: boolean, tokens: object = spots) => {
    cleanup();
    useStore.getState().setActiveLevelId(levelId);
    seat({ table: started ? { ...TABLE_INITIAL } : notStarted, tokens: { ...tokensState([]), ...tokens } }, DM, players);
    render(<PartyStartLayer />);
    return [screen.queryByTestId('party-start-outline')?.textContent, screen.queryByTestId('level-spot-outline')?.textContent];
  };
  beforeEach(() => {
    useStore.setState({ levels: ['lv1', 'lv2', 'lv3'].map((id) => ({ id, name: id })) as never });
    useTableShell.setState({ dockTab: null });
  });
  afterEach(() => {
    useStore.setState({ levels });
    useTableShell.setState({ dockTab: null });
  });

  it('is outlined on its own level only: Party start on that one, Arrival on the others', () => {
    expect(at('lv1', false)).toEqual(['Party start', undefined]);
    expect(at('lv2', false)).toEqual([undefined, 'Arrival']);
    expect(at('lv3', false)).toEqual([undefined, undefined]);
  });

  it('after Start shows with the dock on the Map tab or a spot tool armed, and not otherwise', () => {
    expect(at('lv2', true)).toEqual([undefined, undefined]);
    useTableShell.setState({ dockTab: 'tokens' });
    expect(at('lv2', true)).toEqual([undefined, undefined]);
    useTableShell.setState({ dockTab: 'map' });
    expect(at('lv2', true)).toEqual([undefined, 'Arrival']);
    expect(at('lv1', true)).toEqual(['Party start', undefined]);
    useTableShell.setState({ dockTab: null });
    for (const tool of ['party-start', 'level-spot'] as const) {
      // The layer puts an armed spot down as it goes.
      cleanup();
      useActiveTool.getState().setActiveTool(tool);
      expect(at('lv2', true)).toEqual([undefined, 'Arrival']);
      useActiveTool.getState().setActiveTool(null);
    }
  });

  it('a party start with no level shows as on a one-level map: on whatever is shown, and not for the Map tab', () => {
    const bare = { partyStart: { [SCENE]: { x0: 1, y0: 1, x1: 3, y1: 3 } } };
    expect(at('lv2', false, bare)).toEqual(['Party start', undefined]);
    useTableShell.setState({ dockTab: 'map' });
    expect(at('lv2', true, bare)).toEqual([undefined, undefined]);
    useStore.setState({ levels: [{ id: 'lv1', name: 'lv1' }] as never });
    expect(at('lv1', true)).toEqual([undefined, undefined]);
    expect(at('lv1', false)).toEqual(['Party start', undefined]);
  });
});

describe('Back to lobby', () => {
  it('asks first, then sends the players back', async () => {
    const spy = seat({ table: { ...TABLE_INITIAL } }, DM, players);
    render(<SessionMenu />);
    fireEvent.click(screen.getByTestId('session-menu'));
    fireEvent.click(await screen.findByTestId('back-to-lobby'));
    expect(screen.getByTestId('session-popover').textContent).toContain('Players go back to the lobby. Tokens stay where they are.');
    expect(sent(spy)).toEqual([]);
    fireEvent.click(screen.getByTestId('back-to-lobby-confirm'));
    expect(sent(spy)).toEqual([['table', 'start', { on: false }]]);
  });
});

describe('the DM’s roster, for a seat whose character follows a sheet', () => {
  const nettle = def({
    id: 'd-nettle',
    name: 'Nettle',
    kind: 'pc',
    ownerIdentityId: BRAM.identityId,
    ownerName: BRAM.name,
    sheet: { name: 'Nettle', id: '4711', classes: [{ name: 'Rogue', level: 3 }] },
  });

  it('marks it with its class and level and the link, and says nothing new of a seat without one', () => {
    seat({ table: notStarted, tokens: tokensState([], [nettle, yara]) }, DM, players);
    render(<SeatRoster />);
    const linked = screen.getByTestId(`roster-pc-${BRAM.identityId}`);
    expect(linked.textContent).toContain('Rogue 3 · Change character');
    // The seat's button is one control: the mark in it is no tab stop, and its words are in the button's name.
    expect(linked.querySelector('[role="img"], [tabindex]')).toBeNull();
    expect(linked.querySelector('[data-mark]')!.getAttribute('data-mark')).toBe("Follows Nettle's D&D Beyond sheet");
    expect(linked.getAttribute('aria-label')).toBe("Character for Sam: Nettle, Follows Nettle's D&D Beyond sheet");
    const plain = screen.getByTestId(`roster-pc-${KIT.identityId}`);
    expect(plain.textContent).toBe('YAYaraChange character');
    expect(plain.querySelector('[role="img"]')).toBeNull();
  });
});
