import { Activity } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useStore } from '@dnd/core/src/store/store';
import { closeSheet, openSheetNow } from '../../shell/sheets/registry';
import { useTableShell } from '../../shell/tableShell';
import { useActiveTool } from '../../session/tools';
import { TOKEN_DEF_DRAG, useTokenInteraction } from './drag';
import { TokensTab } from './TokensTab';
import { openTokensTab, showInLibrary, useTokensTab } from './tokensTabState';
import { BRAM, DM, YARA, def, seat, sent, token, tokensState } from './playTestSeat';
import { filterLibrary, placedCounts, tokensContext } from './play';
import { resetScenePrep } from '../triggers/scenePrep';
import { useSessionStore } from '../../session/store';
import { seatColour } from '../../shell/seatColour';

const { prep, frameWorldPoint } = vi.hoisted(() => ({ prep: { answer: (): Promise<unknown> => Promise.reject(new Error('unset')) }, frameWorldPoint: vi.fn() }));
vi.mock('./portrait', () => ({ usePortrait: () => null, uploadArt: vi.fn(async () => 'new-art') }));
vi.mock('../../session/auth', async (real) => ({ ...(await real<object>()), getScenePrep: () => prep.answer() }));
vi.mock('../../renderer/camera', async (real) => ({ ...(await real<object>()), frameWorldPoint }));

beforeEach(() => {
  useTokenInteraction.setState({ selectedId: null, selectedIds: [], placingDefId: null, placeFlipped: false });
  useTokensTab.setState({ view: 'party', seatId: null, seatPanel: null, typeEditor: null, libraryFilter: 'all', librarySearch: '' });
  useTokenInteraction.setState({ pointed: false });
  resetScenePrep();
  prep.answer = () => Promise.resolve({ prep: null, resolved: [], resolvedNotes: [] });
  frameWorldPoint.mockClear();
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
    expect(screen.getByTestId('token-panel').textContent).toContain('Goblin 1');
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

  it('says the character appears at Start only where Start has somewhere to put it', () => {
    const where = () => screen.getByTestId(`party-where-${BRAM.identityId}`).textContent;
    const table = { started: false };
    const partyStart = { 'scene-1': { x0: 0, y0: 0, x1: 2, y1: 2 } };
    seat({ tokens: { ...tokensState([], library), partyStart }, table });
    render(<TokensTab />);
    expect(where()).toBe('Appears on the map at Start');
    // Beside a character already standing there will do.
    const yara = token({ id: 'y', defId: 'yara', name: 'Yara', kind: 'pc' });
    act(() => void seat({ tokens: tokensState([yara], library), table }));
    expect(where()).toBe('Appears on the map at Start');
    act(() => void seat({ tokens: tokensState([], library), table }));
    expect(where()).toBe('No start area here. Place them by hand.');
  });

  it('Gather party is off until there is somewhere to gather, and says where', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    const where = () => screen.getByTestId('tokens-gather-where').textContent;
    const button = () => screen.getByTestId('tokens-gather') as HTMLButtonElement;
    expect(button().disabled).toBe(true);
    expect(where()).toBe('Select a token, or point at the map, to gather there.');
    act(() => useTokenInteraction.setState({ pointed: true }));
    expect(button().disabled).toBe(false);
    expect(where()).toBe('Gathers where the pointer last was on the map.');
    act(() => useTokenInteraction.getState().select('g1'));
    expect(where()).toBe('Gathers around Goblin 1.');
    act(() => void seat({ tokens: tokensState([onMap[0]!], library) }));
    expect(button().disabled).toBe(true);
    expect(where()).toBe('No character on this map to gather.');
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
    expect(screen.getByTestId('party-back').parentElement?.textContent).toBe('SeatsCharacter for Ola');
    const picker = screen.getByTestId(`roster-picker-${YARA.identityId}`);
    const tiles = Array.from(picker.querySelectorAll<HTMLButtonElement>('[data-testid="roster-pick"]'));
    expect(tiles.find((t) => t.dataset.defId === 'bram')?.disabled).toBe(true);
    expect(tiles.find((t) => t.dataset.defId === 'bram')?.textContent).toContain('Taken by Sam');
    fireEvent.click(tiles.find((t) => t.dataset.defId === 'yara')!);
    expect(sent(spy)).toEqual([['tokens', 'library-upsert', { id: 'yara', ownerIdentityId: YARA.identityId, ownerName: YARA.name }]]);
    expect(screen.getAllByTestId('party-seat')).toHaveLength(2);
  });

  it('Seats, or the pressed button again, goes back from the characters, and Cancel from the token settings', () => {
    const spy = seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    fireEvent.click(screen.getByTestId(`party-change-${BRAM.identityId}`));
    expect(screen.getAllByTestId('roster-pick').find((t) => t.dataset.defId === 'bram')?.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('party-back'));
    expect(screen.getAllByTestId('party-seat')).toHaveLength(2);
    fireEvent.click(screen.getByTestId(`party-change-${BRAM.identityId}`));
    fireEvent.click(screen.getByTestId(`party-change-${BRAM.identityId}`));
    expect(screen.getAllByTestId('party-seat')).toHaveLength(2);
    // The settings take the whole body: no view switch, no seat cards.
    expect(screen.getByTestId(`party-edit-${BRAM.identityId}`).textContent).toBe('Token settings');
    fireEvent.click(screen.getByTestId(`party-edit-${BRAM.identityId}`));
    expect(screen.getAllByRole('region').map((z) => z.getAttribute('aria-label'))).toEqual(['Picture', 'Shown to players', 'Bram']);
    expect(screen.queryByTestId('tokens-view-party')).toBeNull();
    fireEvent.click(screen.getByTestId('token-art-cancel'));
    expect(screen.queryByTestId('party-edit-panel')).toBeNull();
    expect(screen.getAllByTestId('party-seat')).toHaveLength(2);
    expect(spy).not.toHaveBeenCalled();
  });

  it('Token settings saves the art, the nameplate and the HP bar in one library-upsert', async () => {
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
    expect(screen.getByTestId('tokens-party-start').textContent).toBe('Mark the party start');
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
    expect(screen.getAllByTestId('token-tile')[1].textContent).toContain('Monster · 2 on map');
    fireEvent.click(screen.getByTestId('tokens-filter-pc'));
    expect(names()).toEqual(['bram', 'yara']);
    fireEvent.change(screen.getByTestId('tokens-search'), { target: { value: 'ya' } });
    expect(names()).toEqual(['yara']);
  });

  it('a tile carries its def for a drop on the map, a click arms placing (Alt: the other way round), and the hint names it', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    const tile = screen.getAllByTestId('token-tile')[0];
    const data = new Map<string, string>();
    fireEvent.dragStart(tile, { dataTransfer: { setData: (k: string, v: string) => data.set(k, v), effectAllowed: '' } });
    expect(data.get(TOKEN_DEF_DRAG)).toBe('bram');
    // The map's preview is told what is dragged, but not of a character already standing there.
    const dragged = () => useTokenInteraction.getState().draggedDefId;
    expect(dragged()).toBeNull();
    const goblin = screen.getAllByTestId('token-tile')[1];
    fireEvent.dragStart(goblin, { dataTransfer: { setData: () => {}, effectAllowed: '' } });
    expect(dragged()).toBe('gob');
    fireEvent.dragEnd(goblin);
    expect(dragged()).toBeNull();
    fireEvent.click(screen.getAllByTestId('token-tile')[1], { altKey: true });
    expect(useTokenInteraction.getState()).toMatchObject({ placingDefId: 'gob', placeFlipped: true });
    expect(screen.getByTestId('tokens-arm-hint').textContent).toBe('Click the map to place Goblin, hidden from the players. Hold Alt to place it shown.');
    fireEvent.click(screen.getAllByTestId('token-tile')[1]);
    expect(useTokenInteraction.getState().placingDefId).toBeNull();
  });

  it('marks a character already on the map, and a click finds its token instead of arming', () => {
    seat({ tokens: tokensState(onMap, library) });
    render(<TokensTab />);
    const [bram, , , yara] = screen.getAllByTestId('token-tile');
    expect(bram.textContent).toContain('PC · on the map');
    expect(yara.textContent).not.toContain('on the map');
    fireEvent.click(bram);
    expect(useTokenInteraction.getState()).toMatchObject({ placingDefId: null, selectedId: 'b' });
    expect(frameWorldPoint).toHaveBeenLastCalledWith(4.5, 4.5);
    fireEvent.click(yara);
    expect(useTokenInteraction.getState().placingDefId).toBe('yara');
  });

  it('keeps the chip and the search while the tab is away', () => {
    seat({ tokens: tokensState(onMap, library) });
    const { unmount } = render(<TokensTab />);
    fireEvent.click(screen.getByTestId('tokens-filter-monster'));
    fireEvent.change(screen.getByTestId('tokens-search'), { target: { value: 'gob' } });
    unmount();
    render(<TokensTab />);
    expect(screen.getByTestId('tokens-filter-monster').getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByTestId('tokens-search') as HTMLInputElement).value).toBe('gob');
  });

  it('a new type clears the chip and the search that would hide it, and only those', () => {
    useTokensTab.setState({ libraryFilter: 'pc', librarySearch: 'og' });
    showInLibrary(def({ id: 'new', name: 'Ogre', kind: 'monster' }));
    expect(useTokensTab.getState()).toMatchObject({ libraryFilter: 'all', librarySearch: 'og' });
    useTokensTab.setState({ libraryFilter: 'monster', librarySearch: 'gob' });
    showInLibrary(def({ id: 'new', name: 'Ogre', kind: 'monster' }));
    expect(useTokensTab.getState()).toMatchObject({ libraryFilter: 'monster', librarySearch: '' });
    useTokensTab.setState({ libraryFilter: 'prepped' });
    showInLibrary(def({ id: 'new', name: 'Ogre', kind: 'monster' }));
    expect(useTokensTab.getState().libraryFilter).toBe('all');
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

const roomKey = (roomId: string, name: string, monster: string) => ({ roomId, readAloud: '', notes: '', treasure: '', traps: [], checks: [], encounter: { name, monsters: [{ id: 'm', name: monster, count: 2 }] } });
const prepared = {
  prep: { triggers: [], notes: [], rooms: [roomKey('r1', 'Hall guards', 'Goblin'), roomKey('r2', 'The den', 'Warg')] },
  resolved: [],
  resolvedNotes: [],
  resolvedRooms: [{ roomId: 'r1' }, { roomId: 'r2', inert: 'room was deleted' }],
};

describe('Prepped encounters in the Library', () => {
  beforeEach(() => useTokensTab.setState({ view: 'library', libraryFilter: 'prepped' }));

  it('says it is loading, that it failed with a way to try again, and none only when there are none', async () => {
    prep.answer = () => Promise.reject(new Error('500'));
    seat({ tokens: tokensState([], library) });
    render(<TokensTab />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    prep.answer = () => Promise.resolve({ prep: null, resolved: [], resolvedNotes: [] });
    fireEvent.click(await screen.findByTestId('prepped-retry'));
    expect(await screen.findByText('No room on this scene has an encounter prepared.')).toBeTruthy();
  });

  it('the search keeps an encounter by its name or its monsters, and a disabled Spawn says why', async () => {
    prep.answer = () => Promise.resolve(prepared);
    seat({ tokens: tokensState([], library) });
    render(<TokensTab />);
    expect(await screen.findAllByTestId('prepped-encounter')).toHaveLength(2);
    fireEvent.change(screen.getByTestId('tokens-search'), { target: { value: 'warg' } });
    const [den] = screen.getAllByTestId('prepped-encounter');
    expect(screen.getAllByTestId('prepped-encounter')).toHaveLength(1);
    expect((within(den).getByTestId('prepped-spawn') as HTMLButtonElement).disabled).toBe(true);
    expect(within(den).getByTestId('prepped-spawn-why').textContent).toBe('Cannot spawn: its room is gone from the map.');
    fireEvent.change(screen.getByTestId('tokens-search'), { target: { value: 'dragon' } });
    expect(screen.getByText('No prepared encounter matches the search.')).toBeTruthy();
  });

  it('says the room and floor each is in, and lists the floor the DM looks at first', async () => {
    const layer = (levelId: string, rooms: object[]) => ({ id: levelId, type: 'dungeon', levelId, children: [], rooms });
    const levels = [{ id: 'up', name: 'Third Floor' }, { id: 'ground', name: 'Level 1' }];
    const before = useStore.getState().layers;
    useStore.setState({ levels, layers: [layer('up', [{ id: 'r2', name: 'Armory', number: 11 }]), layer('ground', [{ id: 'r1', name: 'Hall' }])] } as never);
    prep.answer = () => Promise.resolve({ ...prepared, resolvedRooms: [{ roomId: 'r1' }, { roomId: 'r2' }] });
    const looking = (dmLevelId: string) => ({ tokens: tokensState([], library), triggers: { byScene: { 'scene-1': { dmLevelId, lightEdits: {}, lightOverrides: {}, fired: {} } } } });
    const places = () => screen.getAllByTestId('prepped-encounter-place').map((p) => p.textContent);
    seat(looking('up'));
    render(<TokensTab />);
    await screen.findAllByTestId('prepped-encounter');
    expect(places()).toEqual(['11 · Armory · Third Floor', 'Hall · Level 1']);
    act(() => void seat(looking('ground')));
    expect(places()).toEqual(['Hall · Level 1', '11 · Armory · Third Floor']);
    // One floor: the room alone.
    act(() => useStore.setState({ levels: [levels[1]] } as never));
    expect(places()).toEqual(['Hall', '11 · Armory']);
    act(() => useStore.setState({ levels: [], layers: before } as never));
  });

  it('spawns once per press, and asks before a second wave', async () => {
    prep.answer = () => Promise.resolve(prepared);
    const spy = seat({ tokens: tokensState([], library) });
    render(<TokensTab />);
    const button = () => screen.getAllByTestId('prepped-spawn')[0];
    await screen.findAllByTestId('prepped-encounter');
    fireEvent.click(button());
    fireEvent.click(button());
    const spawn = ['triggers', 'spawn-encounter', { sceneId: 'scene-1', roomId: 'r1' }];
    expect(sent(spy)).toEqual([spawn]);
    // The server's stamp arrives.
    const stamp = (at: number) =>
      act(() =>
        useSessionStore.setState((s) => ({
          session: { ...s.session!, modules: { ...s.session!.modules, triggers: { byScene: { 'scene-1': { fired: { 'spawn:r1': at } } } } } },
        })),
      );
    stamp(1);
    expect(button().textContent).toBe('Spawn again');
    fireEvent.click(button());
    expect(screen.getByTestId('prepped-spawn-ask').textContent).toContain('Already spawned. Spawn another wave?');
    fireEvent.click(screen.getByTestId('prepped-spawn-cancel'));
    expect(sent(spy)).toHaveLength(1);
    fireEvent.click(button());
    fireEvent.click(screen.getByTestId('prepped-spawn-another'));
    expect(sent(spy)).toEqual([spawn, spawn]);
    // Held until its own stamp, or a second: the question answered again sends nothing.
    fireEvent.click(button());
    fireEvent.click(screen.getByTestId('prepped-spawn-another'));
    expect(sent(spy)).toHaveLength(2);
    stamp(2);
    fireEvent.click(screen.getByTestId('prepped-spawn-another'));
    expect(sent(spy)).toHaveLength(3);
  });

  it('takes the second-wave question back when the tab is put out of sight', async () => {
    prep.answer = () => Promise.resolve(prepared);
    seat({ tokens: tokensState([], library), triggers: { byScene: { 'scene-1': { fired: { 'spawn:r1': 1 } } } } });
    const tab = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <TokensTab />
      </Activity>
    );
    const { rerender } = render(tab('visible'));
    fireEvent.click((await screen.findAllByTestId('prepped-spawn'))[0]!);
    expect(screen.getByTestId('prepped-spawn-ask')).toBeTruthy();
    rerender(tab('hidden'));
    rerender(tab('visible'));
    expect(screen.queryByTestId('prepped-spawn-ask')).toBeNull();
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
    const tile = (id: string) => screen.getAllByTestId('map-tile').find((t) => t.getAttribute('data-token') === id)!;
    expect(screen.getByTestId('token-panel').textContent).toContain('Goblin 1');
    expect(tile('g1').getAttribute('aria-pressed')).toBe('true');
    // Every tile stays: another one is a click away, with no way back needed.
    expect(screen.getAllByTestId('map-tile')).toHaveLength(4);
    fireEvent.click(tile('m'));
    expect(useTokenInteraction.getState().selectedId).toBe('m');
    expect(screen.getByTestId('token-panel').textContent).toContain('Mayor Tolm');
    fireEvent.click(tile('m'));
    expect(useTokenInteraction.getState().selectedId).toBeNull();
    expect(screen.queryByTestId('token-panel')).toBeNull();
  });

  it('has a zone only for the kinds that are there, the picked one’s after them, and says what is hidden', () => {
    seat({ tokens: tokensState([onMap[0]!, onMap[1]!, onMap[3]!], library) });
    render(<TokensTab />);
    const zones = () => screen.getAllByRole('region').map((z) => z.getAttribute('aria-label'));
    expect(zones()).toEqual(['Party', 'Monsters']);
    expect(screen.getByText('1 of 2 hidden')).toBeTruthy();
    act(() => useTokenInteraction.getState().select('g1'));
    expect(zones()).toEqual(['Party', 'Monsters', 'Picked', 'Who', 'Shown to players']);
    act(() => void seat({ tokens: tokensState([onMap[0]!], library) }));
    expect(screen.getByText('Nothing is hidden')).toBeTruthy();
    expect((screen.getByTestId('tokens-show-all') as HTMLButtonElement).disabled).toBe(true);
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

  it('Owner offers a player who rejoined once', () => {
    const gone = { ...BRAM, identityId: 'p-old', connected: false };
    seat({ tokens: tokensState(onMap, library) }, undefined, [DM, gone, BRAM, YARA]);
    useTokenInteraction.getState().select('g1');
    render(<TokensTab />);
    fireEvent.click(screen.getByRole('combobox', { name: 'Owner' }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['The DM', 'Sam', 'Ola']);
  });

  it('Edit type opens the type editor, and is off, saying why, for a token whose type is gone or never was', () => {
    seat({ tokens: tokensState([...onMap, token({ id: 'loose', name: 'Rat', defId: null }), token({ id: 'orphan', name: 'Bat', defId: 'deleted' })], library) });
    useTokenInteraction.getState().select('loose');
    render(<TokensTab />);
    expect((screen.getByTestId('token-panel-edit-type') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('token-panel-no-type').textContent).toBe('It has no type.');
    act(() => useTokenInteraction.getState().select('orphan'));
    expect((screen.getByTestId('token-panel-edit-type') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('token-panel-no-type').textContent).toBe('Its type was deleted.');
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

  it('hides every visible monster and NPC, and shows the hidden ones, a character left as it is', () => {
    const spy = seat({ tokens: tokensState([...onMap, token({ id: 'y', defId: 'yara', name: 'Yara', kind: 'pc', hidden: true })], library) });
    render(<TokensTab />);
    expect(screen.getByTestId('tokens-hide-npcs').textContent).toBe('Hide all monsters and NPCs');
    expect(screen.getByTestId('tokens-show-all').textContent).toBe('Show all monsters and NPCs');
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
