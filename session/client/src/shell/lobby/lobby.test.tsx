import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { TABLE_INITIAL } from '@dnd/mechanics/table';
import { useDetectedSheet } from '../../session/detectedSheet';
import { useSessionStore } from '../../session/store';
import { SHEET_CHARACTER } from '../../modules/rolls/beyond20.fixtures';
import { parseSheetCharacter } from '../../modules/rolls/sheetCharacter';
import { BRAM, DM, SCENE, YARA, def, seat, sent, token, tokensState } from '../../modules/tokens/playTestSeat';
import { isFrozen } from '../pause';
import { isInLobby } from './lobbyState';
import { Lobby } from './Lobby';
import { CharacterSheet } from '../../modules/rolls/CharacterSheet';
import { PickCharacterCard } from './PickCharacterCard';
import { usePickCard } from './pickCharacter';
import { useSayReady } from './loading';
import { SeatRoster } from './SeatRoster';

const prefetch = vi.hoisted(() => vi.fn(async () => {}));
const preload = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../session/loadSceneMap', () => ({ prefetchSceneMap: prefetch }));
vi.mock('../../modules/tokens/TokenRenderer', async (original) => ({
  ...(await original<typeof import('../../modules/tokens/TokenRenderer')>()),
  preloadTokenArt: preload,
}));

const lobbyTable = { ...TABLE_INITIAL, started: false };
const bram = def({ id: 'd-bram', name: 'Bram', kind: 'pc' });
const yara = def({ id: 'd-yara', name: 'Yara', kind: 'pc', ownerIdentityId: YARA.identityId, ownerName: YARA.name });
const saved = def({ id: 'd-kell', name: 'Kell', kind: 'pc', ownerName: 'Ola' });

beforeEach(() => {
  prefetch.mockClear();
  preload.mockClear();
});
afterEach(cleanup);

/** The lobby card, and which of its two views it shows. */
const card = () => document.querySelector<HTMLElement>('main[data-view]')!;
const view = () => card().getAttribute('data-view');

/** The server handing this seat a character, as a claim or a make lands. */
const claim = (pc: ReturnType<typeof def>) =>
  act(() => {
    const s = useSessionStore.getState().session!;
    useSessionStore.setState({ session: { ...s, modules: { ...s.modules, tokens: tokensState([], [{ ...pc, ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }]) } } });
  });

describe('the lobby', () => {
  it('is where a player waits while the table is not started; the DM never is', () => {
    seat({ table: lobbyTable }, BRAM);
    expect(isInLobby(useSessionStore.getState())).toBe(true);
    seat({ table: lobbyTable }, DM);
    expect(isInLobby(useSessionStore.getState())).toBe(false);
    seat({ table: { ...TABLE_INITIAL } }, BRAM);
    expect(isInLobby(useSessionStore.getState())).toBe(false);
  });

  it('never freezes a lobby seat when the DM pauses', () => {
    seat({ table: { ...lobbyTable, paused: true } }, BRAM);
    expect(isFrozen(useSessionStore.getState())).toBe(false);
  });

  it('puts your seat first, then the others, then the characters nobody holds, and claims a free one', () => {
    const spy = seat({ table: lobbyTable, tokens: tokensState([], [bram, yara, saved]) }, BRAM, [DM, YARA, BRAM]);
    render(<Lobby />);
    const seats = screen.getAllByTestId('lobby-seat');
    expect(seats.map((s) => s.textContent)).toEqual(['No character yetSam (you)Choosing', 'YAYaraOlaConnecting…']);
    const tiles = screen.getAllByTestId('lobby-pc');
    expect(tiles.map((t) => [t.textContent, t.getAttribute('data-state'), (t as HTMLButtonElement).disabled])).toEqual([
      ['BRBramFreeClick to play', 'free', false],
      ['KEKellSaved for Ola', 'saved', true],
    ]);
    fireEvent.click(tiles[0]);
    expect(sent(spy)).toContainEqual(['tokens', 'pc-claim', { defId: 'd-bram' }]);
  });

  it('claims nothing more once the seat holds a character', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [bram, { ...yara, ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }]) }, BRAM);
    render(<Lobby />);
    const tile = screen.getByTestId('lobby-pc');
    expect(tile.textContent).toBe('BRBramNobody yetFree');
    expect((tile as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('lobby-make-own')).toBeNull();
  });

  it('makes a character of the player’s own when the DM allows it, and not otherwise', () => {
    const spy = seat({ table: lobbyTable, tokens: tokensState([], [bram]) }, BRAM);
    render(<Lobby />);
    fireEvent.click(screen.getByTestId('lobby-make-own'));
    expect(screen.queryByTestId('lobby-make-own')).toBeNull();
    fireEvent.change(screen.getByTestId('lobby-pc-name'), { target: { value: ' Wren ' } });
    fireEvent.click(screen.getByTestId('lobby-pc-create'));
    expect(sent(spy)).toContainEqual(['tokens', 'pc-create', { name: 'Wren' }]);
    cleanup();
    seat({ table: { ...lobbyTable, playersMakePcs: false }, tokens: tokensState([], [bram]) }, BRAM);
    render(<Lobby />);
    expect(screen.queryByTestId('lobby-make-own')).toBeNull();
  });

  it('turns the card into Your seat the moment a character is claimed, and Choose a different character turns it back', () => {
    const spy = seat({ table: lobbyTable, tokens: tokensState([], [bram]) }, BRAM);
    render(<Lobby />);
    expect(view()).toBe('party');
    claim(bram);
    expect(view()).toBe('seat');
    expect(screen.getAllByTestId('lobby-mine').map((m) => m.textContent)).toEqual(['Bram']);
    expect(card().textContent).toContain('Sam, playing Bram');
    expect(screen.getByTestId('token-art-editor')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Your seat' }));
    // One card: no dialog, no second layer, and the party row is gone, not hidden.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('lobby-you')).toBeNull();
    expect(screen.queryByTestId('lobby-seat')).toBeNull();
    fireEvent.click(screen.getByTestId('lobby-change'));
    expect(sent(spy)).toContainEqual(['tokens', 'pc-release', {}]);
    expect(view()).toBe('party');
    expect(document.activeElement).toBe(screen.getByTestId('lobby-you'));
  });

  it('keeps the party view for a seat that already holds a character; its own tile turns the card, Back and Escape turn it back', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [{ ...bram, ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }]) }, BRAM);
    render(<Lobby />);
    expect(view()).toBe('party');
    fireEvent.click(screen.getByTestId('lobby-you'));
    expect(view()).toBe('seat');
    for (const id of ['lobby-character', 'sound-settings', 'seat-theme-dark']) expect(within(card()).getByTestId(id)).toBeTruthy();
    // The header stays; the footer's hint gives way to Back, and Leave table stays.
    expect(screen.getByTestId('lobby-table')).toBeTruthy();
    expect(screen.getByTestId('lobby-leave')).toBeTruthy();
    fireEvent.click(screen.getByTestId('lobby-seat-back'));
    expect(view()).toBe('party');
    expect(screen.queryByTestId('lobby-seat-back')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('lobby-you'));

    fireEvent.click(screen.getByTestId('lobby-you'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(view()).toBe('party');
    expect(document.activeElement).toBe(screen.getByTestId('lobby-you'));
    // Escape in the party view does nothing.
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(view()).toBe('party');
  });

  it('turns to Your seat with only sound and look while the seat has no character, and sets the theme', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [bram]) }, BRAM);
    render(<Lobby />);
    fireEvent.click(screen.getByTestId('lobby-you'));
    expect(card().textContent).toContain('Sam, no character yet');
    expect(screen.getByTestId('sound-settings')).toBeTruthy();
    expect(screen.queryByTestId('lobby-character')).toBeNull();
    expect(screen.queryByTestId('lobby-mine')).toBeNull();
    fireEvent.click(screen.getByTestId('seat-theme-dark'));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    fireEvent.click(screen.getByTestId('seat-theme-light'));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    fireEvent.click(screen.getByTestId('lobby-seat-back'));
    expect(view()).toBe('party');
  });

  it('shows your own download on your tile until the map is in, then Ready', async () => {
    seat({ table: lobbyTable, tokens: tokensState([], [{ ...bram, ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }]) }, BRAM);
    render(<Lobby />);
    const own = screen.getByTestId('lobby-loading');
    expect(own.getAttribute('data-state')).toBe('loading');
    expect(own.textContent).toBe('Getting the map');
    await act(async () => {});
    expect(screen.getByTestId('lobby-loading').textContent).toBe('Ready');
  });

  it('shows the live scene’s backdrop behind the lobby only while the DM lets it, and never asks for the thumbnail', async () => {
    // A plain stand-in: a jsdom Blob inside a Node Response does not read back on every Node.
    const fetchSpy = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) }));
    vi.stubGlobal('fetch', fetchSpy);
    URL.createObjectURL = vi.fn(() => 'blob:backdrop');
    URL.revokeObjectURL = vi.fn();
    try {
      seat({ table: { ...lobbyTable, lobbyShowsScene: true }, tokens: tokensState([], [{ ...bram, ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }]) }, BRAM);
      render(<Lobby />);
      await waitFor(() => expect(screen.getByTestId('lobby-backdrop').getAttribute('data-image')).toBe('true'));
      expect(screen.getByTestId('lobby-backdrop').querySelector('img')?.getAttribute('src')).toBe('blob:backdrop');
      expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('/api/maps/m/backdrop'), { headers: { Authorization: 'Bearer test-token' } });
      expect(fetchSpy.mock.calls.map((c: unknown[]) => String(c[0])).filter((u) => u.includes('/thumbnail'))).toEqual([]);
      expect(screen.getByTestId('lobby-scene').textContent).toContain('Scene');
      cleanup();

      seat({ table: { ...lobbyTable, lobbyShowsScene: false } }, BRAM);
      render(<Lobby />);
      expect(screen.queryByTestId('lobby-backdrop')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the page plain when the scene has no backdrop', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    try {
      seat({ table: { ...lobbyTable, lobbyShowsScene: true } }, BRAM);
      render(<Lobby />);
      await act(async () => {});
      expect(screen.getByTestId('lobby-backdrop').getAttribute('data-image')).toBeNull();
      expect(screen.getByTestId('lobby-backdrop').querySelector('img')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('marks each seat ready for the live scene only', () => {
    seat({ table: { ...lobbyTable, ready: { [BRAM.identityId]: `${SCENE}:m`, [YARA.identityId]: `${SCENE}:old` } } }, BRAM);
    render(<Lobby />);
    const seats = screen.getAllByTestId('lobby-seat');
    expect(seats.map((s) => s.hasAttribute('data-ready'))).toEqual([true, false]);
    expect(seats[1].textContent).toContain('Connecting…');
  });

  it('fetches the scene and its token pictures once per sceneId:mapId, then says it is ready', async () => {
    const spy = seat({ table: lobbyTable, tokens: tokensState([token({ id: 'g', imageAssetId: 'art-g' })]) }, BRAM);
    render(<Lobby />);
    await act(async () => {});
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledWith(SCENE, 'm', 'test-token');
    expect(preload).toHaveBeenCalledWith('art-g');
    expect(sent(spy)).toContainEqual(['table', 'ready', { key: `${SCENE}:m` }]);
    expect(screen.getByTestId('lobby-loading').getAttribute('data-state')).toBe('ready');

    // Other changes to the table do not fetch again.
    await act(async () => {
      const s = useSessionStore.getState().session!;
      useSessionStore.setState({ session: { ...s, modules: { ...s.modules, table: { ...lobbyTable, ready: { [BRAM.identityId]: `${SCENE}:m` } } } } });
    });
    expect(prefetch).toHaveBeenCalledTimes(1);

    // A republish of the live scene does.
    await act(async () => {
      const s = useSessionStore.getState().session!;
      useSessionStore.setState({ session: { ...s, scenes: [{ id: SCENE, name: 'Web Gallery', mapId: 'm2' }] } });
    });
    expect(prefetch).toHaveBeenCalledTimes(2);
    expect(sent(spy)).toContainEqual(['table', 'ready', { key: `${SCENE}:m2` }]);
  });
});

describe('the lobby card turning between its views', () => {
  interface Call {
    el: Element;
    frames: Keyframe[];
    anim: { finished: Promise<void>; cancel: () => void; commitStyles: () => void; finish: () => void };
  }
  let calls: Call[] = [];
  let reduce = false;

  /** A stand-in Web Animations API (jsdom has none): records each animation, finished by hand. */
  beforeEach(() => {
    calls = [];
    reduce = false;
    Element.prototype.animate = vi.fn(function (this: Element, frames: Keyframe[]) {
      let finish!: () => void;
      let fail!: (e: Error) => void;
      const finished = new Promise<void>((res, rej) => {
        finish = res;
        fail = rej;
      });
      finished.catch(() => {});
      const anim = { finished, cancel: vi.fn(() => fail(new Error('cancelled'))), commitStyles: vi.fn(), finish };
      calls.push({ el: this, frames, anim });
      return anim;
    }) as unknown as Element['animate'];
    window.matchMedia = vi.fn(() => ({ matches: reduce })) as unknown as typeof window.matchMedia;
    // Every box 100 wide; a view's height follows how much it holds, so the two views differ.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const h = this.querySelectorAll('*').length;
      return { x: 0, y: 0, left: 0, top: 0, width: 100, height: h, right: 100, bottom: h, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => {
    delete (Element.prototype as { animate?: unknown }).animate;
    delete (window as { matchMedia?: unknown }).matchMedia;
    vi.restoreAllMocks();
  });

  const finishAll = async () => {
    await act(async () => {
      for (const c of calls) c.anim.finish();
    });
  };
  /** The copy of the leaving view, and the flying token: on screen only while the move runs. */
  const extras = () => [...card().querySelectorAll<HTMLElement>('[inert]')];
  const keys = () => new Set(calls.flatMap((c) => c.frames.flatMap((f) => Object.keys(f))));
  /** Every test id on the page matches one element, except the ones that name a row of them. */
  const idsUnique = () => {
    const many = new Set(['lobby-seat', 'lobby-pc']);
    const ids = [...document.querySelectorAll('[data-testid]')].map((el) => el.getAttribute('data-testid')!).filter((id) => !many.has(id));
    expect(ids.length).toBe(new Set(ids).size);
  };

  it('flies your token, fades the views, eases the height, and leaves no copy and no duplicate id behind', async () => {
    seat({ table: lobbyTable, tokens: tokensState([], [{ ...bram, ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }]) }, BRAM);
    render(<Lobby />);
    await act(async () => {});
    calls = [];
    fireEvent.click(screen.getByTestId('lobby-you'));
    expect(view()).toBe('seat');
    // The leaving row is a lifeless copy: no ids, no test ids, inert, out of the accessibility tree.
    const [leaving, ghost] = extras();
    expect(leaving.getAttribute('aria-hidden')).toBe('true');
    expect(leaving.querySelector('[data-testid], [id]')).toBeNull();
    expect(ghost.querySelector('[data-testid], [id]')).toBeNull();
    idsUnique();
    expect(screen.getAllByTestId('lobby-mine')).toHaveLength(1);
    // The token flies by transform alone, from its tile to the seat's token picture, which waits hidden.
    const flight = calls.find((c) => c.el === ghost)!;
    expect(Object.keys(flight.frames[0])).toEqual(['transform']);
    expect(String(flight.frames[0].transform)).toMatch(/^translate\(.+\) scale\(.+\)$/);
    expect(screen.getByTestId('token-art-view').style.visibility).toBe('hidden');
    expect(calls.some((c) => 'height' in c.frames[0])).toBe(true);
    expect(calls.filter((c) => c.el.hasAttribute('data-morph') && String(c.frames[0].transform).includes('translateY'))).not.toHaveLength(0);

    await finishAll();
    expect(extras()).toEqual([]);
    expect(screen.getByTestId('token-art-view').style.visibility).toBe('');
    idsUnique();
  });

  it('when Back lands mid-move, holds the move where it is and goes back from there, leaving nothing stuck', async () => {
    seat({ table: lobbyTable, tokens: tokensState([], [{ ...bram, ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }]) }, BRAM);
    render(<Lobby />);
    fireEvent.click(screen.getByTestId('lobby-you'));
    const first = [...calls];
    fireEvent.click(screen.getByTestId('lobby-seat-back'));
    expect(view()).toBe('party');
    // The first move is held where it is, then let go: the height and the flight alike.
    const held = first.filter((c) => 'height' in c.frames[0] || String(c.frames[0].transform).startsWith('translate('));
    expect(held).toHaveLength(2);
    for (const c of held) {
      expect(c.anim.commitStyles).toHaveBeenCalled();
      expect(c.anim.cancel).toHaveBeenCalled();
    }
    // One copy of the seat view and one flying token, not the earlier ones as well.
    expect(extras()).toHaveLength(2);
    idsUnique();
    expect(document.activeElement).toBe(screen.getByTestId('lobby-you'));
    await finishAll();
    expect(extras()).toEqual([]);
    expect(card().querySelector('[style*="visibility"]')).toBeNull();
  });

  it('under reduced motion is a plain crossfade: no movement, no height', async () => {
    reduce = true;
    seat({ table: lobbyTable, tokens: tokensState([], [{ ...bram, ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }]) }, BRAM);
    render(<Lobby />);
    await act(async () => {});
    calls = [];
    fireEvent.click(screen.getByTestId('lobby-you'));
    expect(view()).toBe('seat');
    expect([...keys()]).toEqual(['opacity']);
    expect(extras()).toHaveLength(1);
    idsUnique();
    await finishAll();
    expect(extras()).toEqual([]);
  });

  it('eases the height between the token editor and the saved summary', async () => {
    seat({ table: lobbyTable, tokens: tokensState([], [{ ...bram, ownerIdentityId: BRAM.identityId, ownerName: BRAM.name }]) }, BRAM);
    render(<Lobby />);
    fireEvent.click(screen.getByTestId('lobby-you'));
    await finishAll();
    calls = [];
    fireEvent.click(screen.getByTestId('token-art-save'));
    await screen.findByTestId('lobby-returning');
    const swap = screen.getByTestId('lobby-returning').parentElement!;
    expect(calls.some((c) => c.el === swap && 'height' in c.frames[0])).toBe(true);
  });

  it('eases a joining seat in and keeps a leaving one only while it eases out, without its test id', async () => {
    seat({ table: lobbyTable }, BRAM, [DM, BRAM]);
    render(<Lobby />);
    expect(screen.getAllByTestId('lobby-seat')).toHaveLength(1);
    const players = (list: (typeof DM)[]) =>
      act(() => {
        const s = useSessionStore.getState().session!;
        useSessionStore.setState({ session: { ...s, players: list } });
      });
    players([DM, BRAM, YARA]);
    const joined = screen.getAllByTestId('lobby-seat')[1];
    expect(calls.some((c) => c.el === joined && String(c.frames[0].transform).includes('scale'))).toBe(true);

    players([DM, BRAM]);
    expect(screen.getAllByTestId('lobby-seat')).toHaveLength(1);
    const leaving = card().querySelector<HTMLElement>('li[inert]')!;
    expect(leaving.textContent).toContain('Ola');
    await finishAll();
    expect(card().querySelector('li[inert]')).toBeNull();
  });
});

describe('the seats, with Discord', () => {
  const AINO = { ...BRAM, name: 'Nettle', discord: { id: '81234567890123456', name: 'Aino', avatar: 'https://cdn.discordapp.com/avatars/8/a.png' } };

  it('in the lobby, list a signed-in seat by its Discord picture and its own name, and one without as a guest', () => {
    seat({ table: lobbyTable }, AINO, [DM, AINO, YARA]);
    const { container } = render(<Lobby />);
    const seats = screen.getAllByTestId('lobby-seat');
    expect(seats[0].querySelector('[data-testid="discord-avatar"]')!.getAttribute('src')).toBe(AINO.discord.avatar);
    // F6: the seat's name (their name in that Discord server), not the Discord account's own.
    expect(seats[0].textContent).toContain('Nettle (you)');
    expect(seats[0].textContent).not.toContain('Aino');
    expect(seats[0].textContent).not.toContain('guest');
    expect(seats[1].textContent).toContain('Ola · guest');
    expect(seats[1].querySelector('[data-testid="discord-avatar"]')).toBeNull();
    expect(container.innerHTML).not.toContain(AINO.discord.id);
  });

  it('in the DM’s roster, the same, and no guest where nobody signed in with Discord', () => {
    seat({ table: lobbyTable }, DM, [DM, AINO, YARA]);
    const { unmount } = render(<SeatRoster />);
    const rows = screen.getAllByTestId('roster-seat');
    expect(rows[0].textContent).toContain('Nettle');
    expect(rows[0].textContent).not.toContain('Aino');
    expect(rows[0].querySelector('img')!.getAttribute('src')).toBe(AINO.discord.avatar);
    expect(rows[1].textContent).toContain('Ola · guest');
    unmount();
    seat({ table: lobbyTable }, DM, [DM, BRAM, YARA]);
    render(<SeatRoster />);
    expect(screen.getAllByTestId('roster-seat').map((r) => r.textContent?.includes('guest'))).toEqual([false, false]);
  });
});

describe('Pick your character', () => {
  it('asks a seat with no character on a started table, and nobody else', () => {
    seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([], [bram]) }, BRAM);
    render(<PickCharacterCard />);
    expect(screen.getByTestId('pick-character').textContent).toContain('Bram');
    cleanup();
    seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([], [{ ...bram, ownerIdentityId: BRAM.identityId }]) }, BRAM);
    render(<PickCharacterCard />);
    expect(screen.queryByTestId('pick-character')).toBeNull();
    cleanup();
    seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([], [bram]) }, DM);
    render(<PickCharacterCard />);
    expect(screen.queryByTestId('pick-character')).toBeNull();
  });

  it('is not asked of a seat the DM already handed a token on the map', () => {
    seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([token({ ownerId: BRAM.identityId })], [bram]) }, BRAM);
    render(<PickCharacterCard />);
    expect(screen.queryByTestId('pick-character')).toBeNull();
  });

  it('W7: a seat still choosing when the DM presses Start gets the card right after, even after an earlier Not now', () => {
    usePickCard.setState({ away: true });
    seat({ table: lobbyTable, tokens: tokensState([], [bram]) }, BRAM);
    // GameTable's switch: the lobby while not started, the table (and its card) after.
    function Table() {
      const lobby = useSessionStore(isInLobby);
      return lobby ? <p data-testid="in-lobby" /> : <PickCharacterCard />;
    }
    render(<Table />);
    expect(screen.getByTestId('in-lobby')).toBeTruthy();
    act(() => {
      const s = useSessionStore.getState().session!;
      useSessionStore.setState({ session: { ...s, modules: { ...s.modules, table: { ...lobbyTable, started: true } } } });
    });
    expect(screen.getByTestId('pick-character').textContent).toContain('Bram');
  });

  it('goes away on Not now, and comes back from the Character sheet', () => {
    seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([], [bram]) }, BRAM);
    render(
      <>
        <PickCharacterCard />
        <CharacterSheet />
      </>,
    );
    fireEvent.click(screen.getByTestId('pick-character-later'));
    expect(screen.queryByTestId('pick-character')).toBeNull();
    fireEvent.click(screen.getByTestId('character-pick'));
    expect(screen.getByTestId('pick-character')).toBeTruthy();
  });
});

describe('the lobby header', () => {
  it('names the campaign and who the table is waiting for', () => {
    seat({ table: lobbyTable }, BRAM, [DM, BRAM]);
    const s = useSessionStore.getState().session!;
    useSessionStore.setState({ session: { ...s, campaignName: 'The Sunless Vault' } });
    render(<Lobby />);
    expect(screen.getByTestId('lobby-table').textContent).toBe('The Sunless Vault');
    expect(screen.getByTestId('lobby-waiting').textContent).toBe(`Waiting for ${DM.name} to start`);
    expect(screen.queryByTestId('lobby-cover')).toBeNull();
  });

  it("shows the campaign's cover beside its name once one is set", async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) }));
    vi.stubGlobal('fetch', fetchSpy);
    seat({ table: lobbyTable }, BRAM, [DM, BRAM]);
    const s = useSessionStore.getState().session!;
    useSessionStore.setState({ session: { ...s, campaignName: 'The Sunless Vault', coverAssetId: 'cover-lobby-1' } });
    render(<Lobby />);
    expect(screen.getByTestId('lobby-table').textContent).toBe('The Sunless Vault');
    expect(screen.getByTestId('lobby-cover')).toBeTruthy();
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('/api/assets/cover-lobby-1'), expect.anything()));
    vi.unstubAllGlobals();
  });

  it('names the human DM, not the bot’s service seat, in either order', () => {
    const bot = { identityId: 'bot', name: 'Goblin Bot', role: 'dm' as const, connected: true, service: true as const };
    for (const players of [[bot, DM, BRAM], [DM, bot, BRAM]]) {
      seat({ table: lobbyTable }, BRAM, players);
      render(<Lobby />);
      expect(screen.getByTestId('lobby-waiting').textContent).toBe(`Waiting for ${DM.name} to start`);
      cleanup();
    }
  });

  it('prefers a connected human DM seat', () => {
    const away = { ...DM, identityId: 'dm-away', name: 'Rhys', connected: false };
    seat({ table: lobbyTable }, BRAM, [away, DM, BRAM]);
    render(<Lobby />);
    expect(screen.getByTestId('lobby-waiting').textContent).toBe(`Waiting for ${DM.name} to start`);
  });

  it('says the DM when only the bot’s service seat holds a DM role', () => {
    const bot = { identityId: 'bot', name: 'Goblin Bot', role: 'dm' as const, connected: true, service: true as const };
    seat({ table: lobbyTable }, BRAM, [bot, BRAM]);
    render(<Lobby />);
    expect(screen.getByTestId('lobby-waiting').textContent).toBe('Waiting for the DM to start');
  });

  it('falls back to the DM’s table on a server that does not send the name', () => {
    seat({ table: lobbyTable }, BRAM, [DM, BRAM]);
    render(<Lobby />);
    expect(screen.getByTestId('lobby-table').textContent).toBe(`${DM.name}'s table`);
  });
});

describe('the D&D Beyond link in the lobby', () => {
  const heard = parseSheetCharacter(SHEET_CHARACTER)!;
  const quiet = () => useDetectedSheet.setState({ connected: false, character: null, heardAt: null, sheet: null });
  const hear = (character = heard) => useDetectedSheet.setState({ connected: true, character, heardAt: Date.now() });
  const followsNettle = def({
    id: 'd-nettle',
    name: 'Nettle',
    kind: 'pc',
    ownerIdentityId: BRAM.identityId,
    ownerName: BRAM.name,
    sheet: { name: 'Nettle', id: '4711', race: 'Halfling', classes: [{ name: 'Rogue', level: 3 }], level: 3 },
  });
  const plain = def({ id: 'd-nettle', name: 'Nettle', kind: 'pc', ownerIdentityId: BRAM.identityId, ownerName: BRAM.name });

  /** The lobby with "Your seat" open, where a seat that holds a character finds its token and sheet. */
  const renderSeat = () => {
    render(<Lobby />);
    fireEvent.click(screen.getByTestId('lobby-you'));
  };

  beforeEach(quiet);
  afterEach(quiet);

  it('with no signal from Beyond20 says how to bring it, and leaves the character picker as it was', () => {
    const spy = seat({ table: lobbyTable, tokens: tokensState([], [bram, saved]) }, BRAM);
    render(<Lobby />);
    expect(screen.getByTestId('lobby-beyond20').textContent).toBe('Beyond20 not found');
    expect(screen.queryByTestId('lobby-beyond20-setup')).toBeNull();
    fireEvent.click(screen.getByTestId('lobby-beyond20-steps'));
    expect(screen.getByTestId('lobby-beyond20-setup').textContent).toContain('Install Beyond20');
    expect(screen.getByTestId('lobby-beyond20-setup').textContent).toContain('Allow it on this site');
    expect(screen.getAllByTestId('lobby-pc').map((t) => t.textContent)).toEqual(['BRBramFreeClick to play', 'KEKellSaved for Ola']);
    expect(screen.getByTestId('lobby-make-own')).toBeTruthy();
    for (const id of ['lobby-sheet-card', 'lobby-sheet-waiting', 'lobby-link-offer', 'lobby-linked', 'lobby-returning']) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(sent(spy)).not.toContainEqual(expect.arrayContaining(['pc-link-sheet']));
  });

  it('tells a new player what Beyond20 needs for this site: the exact line to add, with a button that copies it', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    seat({ table: lobbyTable, tokens: tokensState([], [bram]) }, BRAM);
    render(<Lobby />);
    fireEvent.click(screen.getByTestId('lobby-beyond20-steps'));
    const setup = screen.getByTestId('lobby-beyond20-setup');
    expect(setup.textContent).toContain('Beyond20 Options');
    expect(setup.textContent).toContain('custom domains');
    expect(setup.textContent).toContain('Apply');
    expect(setup.textContent).toContain('reload');
    const line = `${window.location.origin}/*`;
    expect(screen.getByTestId('lobby-beyond20-line').textContent).toBe(line);
    expect(screen.getByTestId('lobby-beyond20-line').className).toContain('font-mono');
    await act(async () => {
      fireEvent.click(screen.getByTestId('lobby-beyond20-copy'));
    });
    expect(writeText).toHaveBeenCalledWith(line);
    expect(screen.getByTestId('lobby-beyond20-copy').textContent).toBe('Copied');
  });

  it('with no signal, a seat that holds a character sees what it saw before, plus the quiet status line', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [plain]) }, BRAM);
    renderSeat();
    expect(screen.getByTestId('lobby-mine').textContent).toBe('Nettle');
    expect(screen.getByTestId('token-art-editor')).toBeTruthy();
    expect(screen.getByTestId('lobby-change').textContent).toBe('Choose a different character');
    // Only the status and the way to its steps: the steps themselves stay folded away.
    expect(screen.getByTestId('lobby-beyond20').textContent).toBe('Beyond20 not found');
    expect(screen.queryByTestId('lobby-beyond20-setup')).toBeNull();
    for (const id of ['lobby-sheet-card', 'lobby-sheet-waiting', 'lobby-link-offer', 'lobby-linked', 'lobby-beyond20-open', 'lobby-beyond20-linked']) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
  });

  it('keeps the Beyond20 line for a seat that holds a character: not found, with the setup steps one press away', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [plain]) }, BRAM);
    renderSeat();
    fireEvent.click(screen.getByTestId('lobby-beyond20-steps'));
    const steps = screen.getByTestId('lobby-beyond20-setup');
    expect(steps.textContent).toContain('Install Beyond20');
    expect(steps.textContent).toContain('Allow it on this site');
    // The way on without the extension speaks to a seat with no character; this one has one.
    expect(steps.textContent).not.toContain('Pick a character below');
    fireEvent.click(screen.getByTestId('lobby-beyond20-steps'));
    expect(screen.queryByTestId('lobby-beyond20-setup')).toBeNull();
  });

  it('keeps the Beyond20 line for a seat that holds a character: connected, no sheet heard yet', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [plain]) }, BRAM);
    useDetectedSheet.setState({ connected: true });
    renderSeat();
    expect(screen.getByTestId('lobby-beyond20').textContent).toBe('Beyond20 connected');
    expect(screen.getByTestId('lobby-beyond20-open').textContent).toBe('Open or refresh your sheet');
    expect(screen.queryByTestId('lobby-beyond20-steps')).toBeNull();
  });

  it('keeps the Beyond20 line for a seat that holds a character: linked to the sheet that is open', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [{ ...followsNettle, imageAssetId: 'art-1' }]) }, BRAM);
    hear();
    renderSeat();
    const line = screen.getByTestId('lobby-beyond20-linked');
    expect(line.textContent).toBe("Linked to Nettle's D&D Beyond sheet");
    expect(line.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe("Follows Nettle's D&D Beyond sheet");
    expect(screen.getByTestId('lobby-change')).toBeTruthy();
  });

  it('keeps the link and switch offers for a seat that holds a character, also once it has saved its token', async () => {
    seat({ table: lobbyTable, tokens: tokensState([], [plain]) }, BRAM);
    hear();
    renderSeat();
    fireEvent.click(screen.getByTestId('token-art-save'));
    await screen.findByTestId('lobby-returning');
    expect(screen.getByTestId('lobby-link-offer')).toBeTruthy();
    cleanup();
    seat({ table: lobbyTable, tokens: tokensState([], [{ ...followsNettle, imageAssetId: 'art-1' }]) }, BRAM);
    hear(parseSheetCharacter({ ...SHEET_CHARACTER, id: '99', name: 'Moss' })!);
    renderSeat();
    expect(screen.getByTestId('lobby-switch-offer')).toBeTruthy();
  });

  it('after Save, a player with a character of their own gets the same summary, without the sheet words', async () => {
    const spy = seat({ table: lobbyTable, tokens: tokensState([], [plain]) }, BRAM);
    renderSeat();
    expect(screen.queryByTestId('lobby-returning')).toBeNull();
    fireEvent.click(screen.getByTestId('token-art-save'));
    const summary = await screen.findByTestId('lobby-returning');
    expect(sent(spy)).toContainEqual(['tokens', 'pc-update', expect.objectContaining({ ring: expect.any(String) })]);
    expect(summary.textContent).toContain("You're Nettle");
    expect(summary.textContent).toContain(`Waiting for ${DM.name} to start.`);
    expect(summary.textContent).not.toContain('Your sheet is linked');
    expect(screen.queryByTestId('token-art-editor')).toBeNull();
    fireEvent.click(screen.getByTestId('lobby-edit-token'));
    expect(screen.getByTestId('token-art-editor')).toBeTruthy();
    fireEvent.click(screen.getByTestId('token-art-save'));
    await screen.findByTestId('lobby-returning');
  });

  it('after Save, a linked player without a picture yet gets the summary with the sheet words', async () => {
    seat({ table: lobbyTable, tokens: tokensState([], [followsNettle]) }, BRAM);
    renderSeat();
    expect(screen.queryByTestId('lobby-returning')).toBeNull();
    fireEvent.click(screen.getByTestId('token-art-save'));
    const summary = await screen.findByTestId('lobby-returning');
    expect(summary.textContent).toContain(`Your sheet is linked. Waiting for ${DM.name} to start.`);
  });

  it('shows the editor, not the summary, to a player who has just picked a character and not saved', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [plain]) }, BRAM);
    renderSeat();
    expect(screen.getByTestId('token-art-editor')).toBeTruthy();
    expect(screen.queryByTestId('lobby-returning')).toBeNull();
  });

  it('on a started table, offers the heard sheet beside the DM’s characters, and “Play as” makes the character', () => {
    const spy = seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([], [bram]) }, BRAM);
    hear();
    render(<PickCharacterCard />);
    const card = within(screen.getByTestId('pick-character')).getByTestId('lobby-sheet-card');
    expect(card.textContent).toContain('Nettle');
    expect(screen.getAllByTestId('lobby-pc')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('lobby-play-as'));
    expect(sent(spy)).toContainEqual(['tokens', 'pc-link-sheet', expect.objectContaining({ sheet: expect.objectContaining({ id: '4711' }) })]);
  });

  it('on a started table, offers “Play as” as soon as a sheet is open, even when only a roll has named it', () => {
    const spy = seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([], [bram]) }, BRAM);
    useDetectedSheet.setState({ connected: true, character: null, sheet: { name: 'Mikko S', id: '8812' } });
    render(<PickCharacterCard />);
    expect(screen.getByTestId('lobby-sheet-card').textContent).toContain('Mikko S');
    fireEvent.click(screen.getByTestId('lobby-play-as'));
    expect(sent(spy)).toContainEqual(['tokens', 'pc-link-sheet', expect.objectContaining({ sheet: expect.objectContaining({ id: '8812', name: 'Mikko S' }) })]);
  });

  it('on a started table, says to open the sheet when Beyond20 is here with none, and says nothing without Beyond20', () => {
    seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([], [bram]) }, BRAM);
    useDetectedSheet.setState({ connected: true, character: null, sheet: null });
    render(<PickCharacterCard />);
    expect(screen.getByTestId('lobby-sheet-waiting')).toBeTruthy();
    expect(screen.queryByTestId('lobby-sheet-card')).toBeNull();
    cleanup();
    quiet();
    render(<PickCharacterCard />);
    expect(screen.queryByTestId('lobby-sheet-waiting')).toBeNull();
    expect(screen.queryByTestId('lobby-sheet-card')).toBeNull();
    expect(screen.getAllByTestId('lobby-pc')).toHaveLength(1);
  });

  it('on a started table, obeys the DM turning off players making their own character', () => {
    const spy = seat({ table: { ...TABLE_INITIAL, playersMakePcs: false }, tokens: tokensState([], [bram]) }, BRAM);
    hear();
    render(<PickCharacterCard />);
    expect(screen.queryByTestId('lobby-play-as')).toBeNull();
    expect(screen.getByTestId('lobby-sheet-closed').textContent).toContain('turned off');
    fireEvent.click(screen.getByTestId('lobby-pc'));
    expect(sent(spy)).toContainEqual(['tokens', 'pc-claim', { defId: 'd-bram' }]);
  });

  it('on a started table with no sheet heard, the picker is exactly what it was', () => {
    seat({ table: { ...TABLE_INITIAL }, tokens: tokensState([], [bram]) }, BRAM);
    render(<PickCharacterCard />);
    for (const id of ['lobby-sheet-card', 'lobby-sheet-waiting', 'lobby-beyond20', 'lobby-beyond20-setup']) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(screen.getAllByTestId('lobby-pc')).toHaveLength(1);
  });

  it('waits for the sheet once Beyond20 is connected and none has loaded', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [bram]) }, BRAM);
    useDetectedSheet.setState({ connected: true });
    render(<Lobby />);
    expect(screen.getByTestId('lobby-beyond20').textContent).toBe('Beyond20 connected');
    expect(screen.getByTestId('lobby-sheet-waiting').textContent).toContain('Open or refresh your D&D Beyond sheet');
    expect(screen.queryByTestId('lobby-beyond20-setup')).toBeNull();
    expect(screen.getAllByTestId('lobby-pc')).toHaveLength(1);
  });

  it('shows the sheet as a card, and "Play as" makes the character from it, portrait address and all', () => {
    const spy = seat({ table: lobbyTable, tokens: tokensState([], [bram]) }, BRAM);
    hear();
    render(<Lobby />);
    const card = screen.getByTestId('lobby-sheet-card');
    expect(card.textContent).toContain('From D&D Beyond');
    expect(card.textContent).toContain('Nettle');
    expect(card.textContent).toContain('Halfling Rogue 3');
    expect(card.textContent).toContain('22 / 22');
    expect(card.textContent).toContain('15');
    expect(card.textContent).toContain('25 ft');
    expect(card.textContent).toContain('never changes it');
    // The DM's characters stay beside it, unchanged.
    expect(screen.getAllByTestId('lobby-pc')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('lobby-play-as'));
    const [, action, payload] = sent(spy).find(([, a]) => a === 'pc-link-sheet')!;
    expect(action).toBe('pc-link-sheet');
    expect(payload).toMatchObject({ sheet: { name: 'Nettle', id: '4711', avatar: SHEET_CHARACTER.avatar }, hp: { max: 22, current: 22 }, ac: 15, speed: 25 });
    expect(payload).not.toHaveProperty('name');
    expect(payload).not.toHaveProperty('replace');
  });

  it('cannot make a character from the sheet when the DM has turned that off, but can still pick one', () => {
    const spy = seat({ table: { ...lobbyTable, playersMakePcs: false }, tokens: tokensState([], [bram]) }, BRAM);
    hear();
    render(<Lobby />);
    expect(screen.queryByTestId('lobby-play-as')).toBeNull();
    expect(screen.getByTestId('lobby-sheet-closed').textContent).toContain('turned off');
    fireEvent.click(screen.getByTestId('lobby-pc'));
    expect(sent(spy)).toContainEqual(['tokens', 'pc-claim', { defId: 'd-bram' }]);
  });

  it('offers to link a character the seat already holds, rather than making a second one', () => {
    const spy = seat({ table: lobbyTable, tokens: tokensState([], [plain]) }, BRAM);
    hear();
    renderSeat();
    expect(screen.queryByTestId('lobby-sheet-card')).toBeNull();
    const offer = screen.getByTestId('lobby-link-offer');
    expect(offer.textContent).toContain('Hit points, armour class, speed and conditions will follow the sheet.');
    fireEvent.click(screen.getByTestId('lobby-link-sheet'));
    expect(screen.getByTestId('lobby-link-sheet').textContent).toBe('Link this sheet to Nettle');
    const [, , payload] = sent(spy).find(([, a]) => a === 'pc-link-sheet')!;
    expect(payload).not.toHaveProperty('name');
    expect(payload).toMatchObject({ sheet: { id: '4711', avatar: SHEET_CHARACTER.avatar } });
    // The picture and ring stay the player's own to set.
    expect(screen.getByTestId('token-art-editor')).toBeTruthy();
  });

  it('says a linked character is linked, and Unlink lets it go', () => {
    const spy = seat({ table: lobbyTable, tokens: tokensState([], [followsNettle]) }, BRAM);
    renderSeat();
    expect(screen.getByTestId('lobby-linked').textContent).toBe('Linked to D&D Beyond');
    expect(screen.getByTestId('lobby-character').textContent).toContain('Halfling Rogue 3');
    expect(screen.getByTestId('token-art-editor')).toBeTruthy();
    fireEvent.click(screen.getByTestId('lobby-unlink'));
    expect(sent(spy)).toContainEqual(['tokens', 'pc-unlink-sheet', {}]);
  });

  it('on a return visit with the same sheet open and a picture set, says who you are and stops', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [{ ...followsNettle, imageAssetId: 'art-1' }]) }, BRAM);
    hear();
    renderSeat();
    expect(screen.getByTestId('lobby-returning').textContent).toContain("You're Nettle");
    expect(screen.getByTestId('lobby-returning').textContent).toContain(`Your sheet is linked. Waiting for ${DM.name} to start.`);
    expect(screen.queryByTestId('token-art-editor')).toBeNull();
    expect(screen.queryByTestId('lobby-link-offer')).toBeNull();
    fireEvent.click(screen.getByTestId('lobby-edit-token'));
    expect(screen.getByTestId('token-art-editor')).toBeTruthy();
  });

  it('offers, and never takes, a different sheet for a character that already follows one', () => {
    const spy = seat({ table: lobbyTable, tokens: tokensState([], [followsNettle]) }, BRAM);
    hear(parseSheetCharacter({ ...SHEET_CHARACTER, id: '99', name: 'Moss' })!);
    renderSeat();
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByTestId('lobby-switch-offer').textContent).toContain('Moss is open');
    fireEvent.click(screen.getByTestId('lobby-switch-sheet'));
    expect(sent(spy)).toContainEqual(['tokens', 'pc-link-sheet', expect.objectContaining({ replace: true, sheet: expect.objectContaining({ id: '99' }) })]);
  });

  it('marks a linked seat with its class and level and the link, and leaves the others as they were', () => {
    seat({ table: lobbyTable, tokens: tokensState([], [{ ...followsNettle, ownerIdentityId: YARA.identityId }, def({ id: 'd-b', name: 'Bram', kind: 'pc', ownerIdentityId: BRAM.identityId })]) }, BRAM);
    render(<Lobby />);
    const seats = screen.getAllByTestId('lobby-seat');
    const yara = seats.find((s) => s.textContent?.includes('Ola'))!;
    expect(yara.textContent).toContain('NettleOla · Rogue 3');
    expect(yara.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe("Follows Nettle's D&D Beyond sheet");
    const bram = seats.find((s) => s.textContent?.includes('Sam'))!;
    expect(bram.textContent).toContain('Bram');
    expect(bram.querySelector('[role="img"]')).toBeNull();
  });
});

// W9: the DM's Party panel waited on a ready mark only the lobby ever sent.
describe('a seat on a started table says it has the scene', () => {
  const key = `${SCENE}:m`;
  function Seat({ on = true }: { on?: boolean }) {
    useSayReady(on);
    return null;
  }

  it('once its map is on screen, and not before', () => {
    const spy = seat({ table: { ...TABLE_INITIAL } }, BRAM);
    useSessionStore.setState({ loadedScene: null });
    render(<Seat />);
    expect(sent(spy)).toEqual([]);
    act(() => useSessionStore.setState({ loadedScene: { sceneId: SCENE, mapId: 'm' } }));
    expect(sent(spy)).toEqual([['table', 'ready', { key }]]);
  });

  it('not again while the table holds it, and again once it does not (a restart, a new scene)', () => {
    const spy = seat({ table: { ...TABLE_INITIAL, ready: { [BRAM.identityId]: key } } }, BRAM);
    useSessionStore.setState({ loadedScene: { sceneId: SCENE, mapId: 'm' } });
    render(<Seat />);
    expect(sent(spy)).toEqual([]);
    act(() => {
      const s = useSessionStore.getState().session!;
      useSessionStore.setState({ session: { ...s, modules: { ...s.modules, table: { ...TABLE_INITIAL, ready: {} } } } });
    });
    expect(sent(spy)).toEqual([['table', 'ready', { key }]]);
  });

  it('says nothing while switched off (the DM seat, the lobby, which says it itself)', () => {
    const spy = seat({ table: { ...TABLE_INITIAL } }, BRAM);
    useSessionStore.setState({ loadedScene: { sceneId: SCENE, mapId: 'm' } });
    render(<Seat on={false} />);
    expect(sent(spy)).toEqual([]);
  });
});
