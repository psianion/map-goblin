import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useStore } from '@dnd/core/src/store/store';
import { closeSheet, openSheetNow } from '../../shell/sheets/registry';
import { useTableShell } from '../../shell/tableShell';
import { useActiveTool } from '../../session/tools';
import { TOKEN_DEF_DRAG, useTokenInteraction } from './drag';
import { TokensTab } from './TokensTab';
import { openTokensTab, useTokensTab } from './tokensTabState';
import { BRAM, YARA, def, seat, sent, token, tokensState } from './playTestSeat';
import { filterLibrary, placedCounts, tokensContext } from './play';
import { seatColour } from '../../shell/seatColour';

vi.mock('./portrait', () => ({ usePortrait: () => null, uploadArt: vi.fn(async () => 'new-art') }));

beforeEach(() => {
  useTokenInteraction.setState({ selectedId: null, selectedIds: [], placingDefId: null, placeHidden: false });
  useTokensTab.setState({ view: 'party', seatId: null, seatPanel: null, typeEditor: null });
  useTableShell.setState({ dockTab: null, lastDockTab: 'fog', card: null });
  useActiveTool.getState().setActiveTool(null);
  useStore.setState({ levels: [] } as never);
  closeSheet();
});
afterEach(cleanup);

const library = [
  def({ id: 'bram', name: 'Bram', kind: 'pc', ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }),
  def({ id: 'yara', name: 'Yara', kind: 'pc' }),
  def({ id: 'mayor', name: 'Mayor Tolm', kind: 'npc' }),
  def({ id: 'gob', name: 'Goblin', kind: 'monster' }),
];
const onMap = [
  token({ id: 'g1', defId: 'gob', name: 'Goblin 1' }),
  token({ id: 'g2', defId: 'gob', name: 'Goblin 2', hidden: true }),
  token({ id: 'm', defId: 'mayor', name: 'Mayor Tolm', kind: 'npc' }),
  token({ id: 'b', defId: 'bram', name: 'Bram', kind: 'pc', ownerId: BRAM.identityId, x: 4.5, y: 4.5 }),
];

/** Picks an option in a SelectRow by its label. */
function choose(label: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  const pick = screen.getByRole('option', { name: option });
  fireEvent.pointerMove(pick);
  fireEvent.mouseMove(pick);
  fireEvent.keyDown(pick, { key: 'Enter' });
  fireEvent.keyUp(pick, { key: 'Enter' });
}

const view = (v: 'party' | 'library' | 'map') => fireEvent.click(screen.getByTestId(`tokens-view-${v}`));

describe('Tokens tab views', () => {
  it('opens on Party and switches between Party, Library and On the map', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    expect(screen.getByTestId('tokens-tab').getAttribute('data-view')).toBe('party');
    expect(screen.getAllByTestId('party-seat')).toHaveLength(2);
    view('library');
    expect(screen.getByTestId('tokens-tab').getAttribute('data-view')).toBe('library');
    expect(screen.getAllByTestId('token-tile')).toHaveLength(4);
    view('map');
    expect(screen.getAllByTestId('map-tile')).toHaveLength(4);
    view('party');
    expect(screen.queryByTestId('map-tile')).toBeNull();
  });

  it('On the map lists every floor’s tokens, each tile naming its floor on a map with several', () => {
    useStore.setState({ levels: [{ id: 'up', name: 'Attic' }, { id: 'ground', name: 'Level 1' }] } as never);
    seat({ tokens: tokensState([onMap[0]!, { ...onMap[2]!, levelId: 'up' }], library) });
    render(<TokensTab />);
    view('map');
    const floors = screen.getAllByTestId('map-tile').map((t) => [t.getAttribute('data-token'), within(t).getByTestId('map-tile-floor').textContent]);
    expect(floors.sort()).toEqual([['g1', 'Level 1'], ['m', 'Attic']]);
  });

  it('openTokensTab opens the dock on Tokens at a view, never folding it, with a seat panel or a token picked', () => {
    seat({ tokens: tokensState(onMap, library) });
    openTokensTab('library');
    expect(useTableShell.getState()).toMatchObject({ dockTab: 'tokens', lastDockTab: 'tokens' });
    expect(useTokensTab.getState().view).toBe('library');
    // Already open: it stays open.
    openTokensTab('party', { seatId: BRAM.identityId, seatPanel: 'edit' });
    expect(useTableShell.getState().dockTab).toBe('tokens');
    expect(useTokensTab.getState()).toMatchObject({ view: 'party', seatId: BRAM.identityId, seatPanel: 'edit' });
    render(<TokensTab />);
    expect(screen.getByTestId('party-edit-panel')).toBeTruthy();
    cleanup();
    openTokensTab('map', { tokenId: 'g1' });
    expect(useTokenInteraction.getState().selectedId).toBe('g1');
    expect(useTokensTab.getState()).toMatchObject({ view: 'map', seatId: null, seatPanel: null });
    render(<TokensTab />);
    expect(screen.getByTestId('token-panel').textContent).toContain('Goblin 1 on the map');
  });

  it('openTokensTab closes an open type editor', () => {
    seat({ tokens: tokensState(onMap, library) });
    useTokensTab.setState({ typeEditor: { defId: 'gob' } });
    openTokensTab('party', { seatId: YARA.identityId, seatPanel: 'pick' });
    render(<TokensTab />);
    expect(screen.queryByTestId('token-type-editor')).toBeNull();
    expect(screen.getByTestId(`roster-picker-${YARA.identityId}`)).toBeTruthy();
  });
});

describe('Party view', () => {
  it('shows a card per seat: who, ready or away, the character and where it stands', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    const [sam, ola] = screen.getAllByTestId('party-seat');
    expect(sam.textContent).toContain('Sam');
    expect(sam.textContent).toContain('Bram');
    expect(within(sam).getByTestId(`party-where-${BRAM.identityId}`).textContent).toBe('On the map');
    expect(ola.textContent).toContain('Ola');
    expect(ola.textContent).toContain('Away');
    expect(ola.textContent).toContain('No character');
    expect(within(ola).getByTestId(`party-change-${YARA.identityId}`).textContent).toBe('Choose a character');
  });

  it('says the character appears at Start before the table starts', () => {
    seat({ tokens: tokensState([], library), table: { started: false } });
    render(<TokensTab />);
    expect(screen.getByTestId(`party-where-${BRAM.identityId}`).textContent).toBe('Appears on the map at Start');
  });

  it('says so when nobody has joined', () => {
    seat({ tokens: tokensState([], library) }, undefined, []);
    render(<TokensTab />);
    expect(screen.getByTestId('party-empty').textContent).toBe('Nobody has joined yet. Players who join wait here.');
  });

  it('Change character opens the picture picker beside the card and hands the seat a character', () => {
    const spy = seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    fireEvent.click(screen.getByTestId(`party-change-${YARA.identityId}`));
    // The picked card stays, the picker opens beside it in place of the other cards.
    expect(screen.getAllByTestId('party-seat')).toHaveLength(1);
    const picker = screen.getByTestId(`roster-picker-${YARA.identityId}`);
    const tiles = Array.from(picker.querySelectorAll<HTMLButtonElement>('[data-testid="roster-pick"]'));
    expect(tiles.find((t) => t.dataset.defId === 'bram')?.disabled).toBe(true);
    expect(tiles.find((t) => t.dataset.defId === 'bram')?.textContent).toContain('Taken by Sam');
    fireEvent.click(tiles.find((t) => t.dataset.defId === 'yara')!);
    expect(sent(spy)).toEqual([['tokens', 'library-upsert', { id: 'yara', ownerIdentityId: YARA.identityId, ownerName: YARA.name }]]);
    expect(screen.getAllByTestId('party-seat')).toHaveLength(2);
  });

  it('Seats goes back, and the pressed button again closes the panel', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    fireEvent.click(screen.getByTestId(`party-change-${BRAM.identityId}`));
    fireEvent.click(screen.getByTestId('party-back'));
    expect(screen.getAllByTestId('party-seat')).toHaveLength(2);
    fireEvent.click(screen.getByTestId(`party-edit-${BRAM.identityId}`));
    expect(screen.getByTestId('party-edit-panel')).toBeTruthy();
    fireEvent.click(screen.getByTestId(`party-edit-${BRAM.identityId}`));
    expect(screen.queryByTestId('party-edit-panel')).toBeNull();
  });

  it('Edit token saves the art, the nameplate and the HP bar in one library-upsert', async () => {
    const spy = seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    fireEvent.click(screen.getByTestId(`party-edit-${BRAM.identityId}`));
    expect(screen.getByTestId('token-art-editor').getAttribute('data-layout')).toBe('row');
    expect(screen.getByTestId(`token-art-ring-${seatColour(BRAM.identityId).slice(1)}`).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('token-art-ring-262626'));
    choose('Nameplate', 'Always');
    choose('HP bar', 'Everyone');
    fireEvent.click(screen.getByTestId('token-art-save'));
    await waitFor(() => expect(sent(spy)).toHaveLength(1));
    expect(sent(spy)[0]).toEqual(['tokens', 'library-upsert', { id: 'bram', imageAssetId: null, ring: '#262626', nameplate: 'always', showHp: 'all' }]);
    await waitFor(() => expect(screen.queryByTestId('party-edit-panel')).toBeNull());
  });

  it('Put on the map places a character that is not on the scene', () => {
    const spy = seat({ tokens: tokensState([], library) });
    render(<TokensTab />);
    fireEvent.click(screen.getByTestId(`party-place-${BRAM.identityId}`));
    expect(sent(spy)).toEqual([['tokens', 'place-pc', { defId: 'bram' }]]);
  });

  it('Gather party sends the PCs to the selected token, Party start arms its tool, Lock movement toggles the lock', () => {
    const spy = seat({ tokens: tokensState(onMap, library), table: { paused: false, movementLocked: true } });
    useTokenInteraction.getState().select('g1');
    render(<TokensTab />);
    fireEvent.click(screen.getByTestId('tokens-gather'));
    fireEvent.click(screen.getByTestId('tokens-party-start'));
    expect(useActiveTool.getState().activeTool).toBe('party-start');
    expect(screen.getByTestId('tokens-lock-movement').textContent).toContain('Movement locked');
    fireEvent.click(screen.getByTestId('tokens-lock-movement'));
    expect(sent(spy)).toEqual([
      ['tokens', 'gather', { targets: ['b'], x: 1.5, y: 1.5 }],
      ['table', 'lock-movement', { on: false }],
    ]);
  });
});

describe('Library view', () => {
  beforeEach(() => useTokensTab.setState({ view: 'library' }));

  it('lists the library with counts placed, and the filter chips and search narrow it', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    const names = () => screen.getAllByTestId('token-tile').map((t) => t.getAttribute('data-def'));
    expect(names()).toEqual(['bram', 'gob', 'mayor', 'yara']);
    expect(screen.getAllByTestId('token-tile')[1].querySelector('[data-testid="token-tile-count"]')?.textContent).toBe('2');
    expect(screen.getAllByTestId('token-tile')[1].textContent).toContain('Monster');
    fireEvent.click(screen.getByTestId('tokens-filter-pc'));
    expect(names()).toEqual(['bram', 'yara']);
    fireEvent.change(screen.getByTestId('tokens-search'), { target: { value: 'ya' } });
    expect(names()).toEqual(['yara']);
  });

  it('a tile carries its def for a drop on the map, a click arms placing (Alt: hidden), and the hint names it', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    const tile = screen.getAllByTestId('token-tile')[0];
    const data = new Map<string, string>();
    fireEvent.dragStart(tile, { dataTransfer: { setData: (k: string, v: string) => data.set(k, v), effectAllowed: '' } });
    expect(data.get(TOKEN_DEF_DRAG)).toBe('bram');
    fireEvent.click(tile, { altKey: true });
    expect(useTokenInteraction.getState()).toMatchObject({ placingDefId: 'bram', placeHidden: true });
    expect(screen.getByTestId('tokens-arm-hint').textContent).toBe('Click the map to place Bram. Hold Alt to place it hidden.');
    fireEvent.click(screen.getAllByTestId('token-tile')[0]);
    expect(useTokenInteraction.getState().placingDefId).toBeNull();
  });

  it('the pencil opens the type editor across the tab without arming, and a double-click does nothing', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    fireEvent.doubleClick(screen.getAllByTestId('token-tile')[1]);
    expect(screen.queryByTestId('token-type-editor')).toBeNull();
    useTokenInteraction.getState().setPlacing(null);
    const pencil = screen.getAllByTestId('token-tile-edit')[1];
    expect(pencil.getAttribute('aria-label')).toBe('Edit token type');
    fireEvent.click(pencil);
    expect(useTokenInteraction.getState().placingDefId).toBeNull();
    expect(useTokensTab.getState().typeEditor).toEqual({ defId: 'gob' });
    expect((screen.getByTestId('token-type-name') as HTMLInputElement).value).toBe('Goblin');
    expect(screen.queryByTestId('tokens-view-party')).toBeNull();
    expect(openSheetNow()).toBeNull();
    fireEvent.click(screen.getByTestId('token-type-back'));
    expect(screen.getAllByTestId('token-tile')).toHaveLength(4);
  });

  it('New token opens a blank type editor in place', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    fireEvent.click(screen.getByTestId('token-new'));
    expect(useTokensTab.getState().typeEditor).toEqual({});
    expect((screen.getByTestId('token-type-name') as HTMLInputElement).value).toBe('');
    expect(screen.queryByTestId('token-type-delete')).toBeNull();
  });
});

describe('On the map view', () => {
  beforeEach(() => useTokensTab.setState({ view: 'map' }));

  it('groups the live tokens into Party, NPCs and Monsters, a hidden one wearing the hidden mark', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    const groups = screen.getAllByTestId('map-group');
    expect(groups.map((g) => g.firstElementChild?.textContent)).toEqual(['Party', 'NPCs', 'Monsters']);
    expect(within(groups[2]).getAllByTestId('map-tile').map((t) => t.getAttribute('data-token'))).toEqual(['g1', 'g2']);
    expect(screen.getAllByLabelText('Hidden from players')).toHaveLength(1);
  });

  it('the picked tile is the selected token, both ways', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    act(() => useTokenInteraction.getState().select('g1'));
    expect(screen.getByTestId('token-panel').textContent).toContain('Goblin 1 on the map');
    expect(screen.getByTestId('map-tile').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('token-panel-back'));
    expect(useTokenInteraction.getState().selectedId).toBeNull();
    fireEvent.click(screen.getAllByTestId('map-tile').find((t) => t.getAttribute('data-token') === 'm')!);
    expect(useTokenInteraction.getState().selectedId).toBe('m');
    fireEvent.click(screen.getByTestId('map-tile'));
    expect(useTokenInteraction.getState().selectedId).toBeNull();
  });

  it('each setting sends what the token card sends', () => {
    useStore.setState({ levels: [{ id: 'ground', name: 'Ground floor' }, { id: 'crypt', name: 'Crypt' }] } as never);
    const spy = seat({ tokens: tokensState(onMap, library) });
    useTokenInteraction.getState().select('g1');
    render(<TokensTab />);
    choose('Owner', 'Sam');
    choose('Nameplate', 'Always');
    choose('HP bar', 'Everyone');
    // A token with no level shows Level 1, the last stored level: the other is a change.
    choose('Level', 'Ground floor');
    fireEvent.click(screen.getByRole('switch', { name: 'Hidden from players' }));
    expect(sent(spy)).toEqual([
      ['tokens', 'assign', { id: 'g1', identityId: BRAM.identityId }],
      ['tokens', 'update', { id: 'g1', nameplate: 'always' }],
      ['tokens', 'update', { id: 'g1', showHp: 'all' }],
      ['tokens', 'set-token-level', { tokenId: 'g1', levelId: 'ground' }],
      ['tokens', 'hide', { id: 'g1', hidden: true }],
    ]);
  });

  it('shows Level only on a map with more than one', () => {
    seat({ tokens: tokensState(onMap, library) });
    useTokenInteraction.getState().select('g1');
    render(<TokensTab />);
    expect(screen.queryByRole('combobox', { name: 'Level' })).toBeNull();
  });

  it('Edit type opens the type editor, and is off for a token with no type', () => {
    seat({ tokens: tokensState([...onMap, token({ id: 'loose', name: 'Rat', defId: null })], library) });
    useTokenInteraction.getState().select('loose');
    render(<TokensTab />);
    expect((screen.getByTestId('token-panel-edit-type') as HTMLButtonElement).disabled).toBe(true);
    act(() => useTokenInteraction.getState().select('g1'));
    fireEvent.click(screen.getByTestId('token-panel-edit-type'));
    expect(useTokensTab.getState().typeEditor).toEqual({ defId: 'gob' });
    expect(screen.getByTestId('token-type-editor')).toBeTruthy();
  });

  it('Take off the map deletes the token and lets go of it', () => {
    const spy = seat({ tokens: tokensState(onMap, library) });
    useTokenInteraction.getState().select('g1');
    render(<TokensTab />);
    fireEvent.click(screen.getByTestId('token-panel-remove'));
    expect(sent(spy)).toEqual([['tokens', 'delete', { id: 'g1' }]]);
    expect(useTokenInteraction.getState().selectedId).toBeNull();
  });

  it('Hide all NPCs hides every visible non-PC token, Show all shows the hidden ones', () => {
    const spy = seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    fireEvent.click(screen.getByTestId('tokens-hide-npcs'));
    expect(sent(spy)).toEqual([
      ['tokens', 'hide', { id: 'g1', hidden: true }],
      ['tokens', 'hide', { id: 'm', hidden: true }],
    ]);
    spy.mockClear();
    fireEvent.click(screen.getByTestId('tokens-show-all'));
    expect(sent(spy)).toEqual([['tokens', 'hide', { id: 'g2', hidden: false }]]);
  });
});

describe('play helpers', () => {
  it('filterLibrary keeps a kind and matches the search; placedCounts counts by def', () => {
    const lib = Object.fromEntries(library.map((d) => [d.id, d]));
    expect(filterLibrary(lib, 'npc', '').map((d) => d.id)).toEqual(['mayor']);
    expect(filterLibrary(lib, 'all', 'gob').map((d) => d.id)).toEqual(['gob']);
    expect(placedCounts(onMap).get('gob')).toBe(2);
  });

  it('tokensContext says how many are on the map and hidden', () => {
    seat({ tokens: tokensState(onMap, library) });
    expect(tokensContext()).toBe('4 on the map, 1 hidden');
  });
});
