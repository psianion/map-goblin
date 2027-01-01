import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { clearEngineSingleton, setEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { useStore } from '@dnd/core/src/store/store';
import { SOUND_INITIAL, type SoundState } from '@dnd/mechanics/sound';
import { TABLE_INITIAL } from '@dnd/mechanics/table';
import { useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { useTableShell } from '../../shell/tableShell';
import { useAsPlayers } from '../fog/asPlayers';
import { resetCatalogue, type SoundEntry } from './catalogue';
import { openPendingCard, placeSoundAt, usePendingSound, watchRefusedPlace } from './place';
import { setSoundSettings } from './settings';
import { SoundLayer } from './SoundLayer';
import { SoundBody } from './SoundTab';

const { frameWorldPoint } = vi.hoisted(() => ({ frameWorldPoint: vi.fn() }));
vi.mock('../../renderer/camera', async (real) => ({ ...(await real<object>()), frameWorldPoint }));

const entry = (id: string, title: string, kind: SoundEntry['kind']): SoundEntry => ({
  id,
  title,
  kind,
  file: `${id}-00000000.mp3`,
  seconds: 60,
  author: 'a',
  licence: 'CC0',
  source: 's',
});

const PACK = [entry('forest-exploration', 'Forest Exploration', 'music'), entry('battle-theme-a', 'Battle Theme A', 'music'), entry('fireplace', 'Fireplace', 'loop'), entry('woman-scream', 'Scream', 'once'), entry('ghost-whispers', 'Whispers', 'loop')];

describe('Sound tab', () => {
  let sent: [string, string, unknown][];
  beforeEach(() => {
    sent = [];
    resetCatalogue(PACK);
    useSessionStore.setState({
      you: { identityId: 'dm', role: 'dm', name: 'DM' },
      session: { activeSceneId: 'sc1', scenes: [], players: [], modules: { sound: { ...SOUND_INITIAL } } },
      sendCommand: vi.fn((m: string, a: string, p: unknown) => sent.push([m, a, p])),
    } as never);
  });
  afterEach(() => {
    cleanup();
    resetCatalogue();
    useActiveTool.getState().setActiveTool(null);
    useAsPlayers.setState({ on: false });
    useTableShell.setState({ dockTab: null, card: null });
    useStore.setState({ levels: [{ id: 'lv1', name: 'Ground' }] });
  });

  /** The table with these sounds, started or in the lobby. */
  const table = (over: Partial<SoundState>, { started = true, fight = false } = {}) =>
    useSessionStore.setState({
      loadedScene: { sceneId: 'sc1', mapId: 'm1' },
      session: {
        activeSceneId: 'sc1',
        scenes: [{ id: 'sc1', mapId: 'm1', name: 'Crypt' }],
        players: [],
        modules: {
          table: { ...TABLE_INITIAL, started },
          sound: { ...SOUND_INITIAL, ...over },
          ...(fight ? { initiative: { status: 'running', sceneId: 'sc1', entries: [], round: 1, turn: 0 } } : {}),
        },
      },
    } as never);
  const pressed = (testId: string) => screen.getByTestId(testId).getAttribute('aria-pressed');

  it('shows the music slot playing now, None first and its track marked, until the DM picks another', async () => {
    table({}, { started: false });
    render(<SoundBody />);
    await screen.findByTestId('sound-music-lobby-forest-exploration');
    act(() => table({}));
    expect(pressed('sound-music-table-forest-exploration')).toBe('true');
    act(() => table({}, { fight: true }));
    expect(pressed('sound-music-combat-battle-theme-a')).toBe('true');
    fireEvent.click(screen.getByTestId('sound-slot-table'));
    fireEvent.click(screen.getByTestId('sound-music-table-battle-theme-a'));
    fireEvent.click(screen.getByTestId('sound-slot-lobby'));
    act(() => table({}));
    fireEvent.click(screen.getByTestId('sound-music-lobby-none'));
    expect(sent).toEqual([
      ['sound', 'set-music', { slot: 'table', soundId: 'battle-theme-a' }],
      ['sound', 'set-music', { slot: 'lobby', soundId: null }],
    ]);
    expect(screen.getAllByRole('button', { name: 'Preview Battle Theme A, only you hear it' })).toHaveLength(1);
  });

  it('switches table sound and arms the Sound tool from Place a sound', () => {
    render(<SoundBody />);
    fireEvent.click(screen.getByRole('switch', { name: 'Sound' }));
    expect(sent).toEqual([['sound', 'set-on', { on: false }]]);
    fireEvent.click(screen.getByTestId('sound-place'));
    expect(useActiveTool.getState().activeTool).toBe('sound');
  });

  it('starts and stops a loop, and fires a one-shot, with one press each', () => {
    render(<SoundBody />);
    expect(within(screen.getByTestId('sound-board')).getAllByRole('button').map((b) => b.getAttribute('aria-label')).filter(Boolean)).toEqual([
      'Preview Fireplace, only you hear it',
      'Preview Whispers, only you hear it',
      'Preview Scream, only you hear it',
    ]);
    expect(pressed('sound-board-ghost-whispers')).toBe('false');
    fireEvent.click(screen.getByTestId('sound-board-ghost-whispers'));
    fireEvent.click(screen.getByTestId('sound-board-woman-scream'));
    act(() => table({ loops: [{ id: 'w', soundId: 'ghost-whispers', volume: 0.5 }] }));
    expect(pressed('sound-board-ghost-whispers')).toBe('true');
    expect(pressed('sound-board-woman-scream')).toBeNull();
    fireEvent.click(screen.getByTestId('sound-board-ghost-whispers'));
    expect(sent).toEqual([
      ['sound', 'loop-add', { soundId: 'ghost-whispers' }],
      ['sound', 'play', { soundId: 'woman-scream' }],
      ['sound', 'loop-stop', { id: 'w' }],
    ]);
  });

  it('lists what is playing with a stop for each, and says when nothing is', () => {
    table({ loops: [{ id: 'w', soundId: 'ghost-whispers', volume: 0.5 }] });
    render(<SoundBody />);
    expect(within(screen.getByTestId('sound-playing')).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Forest Exploration10%', 'Whispers50%']);
    fireEvent.click(screen.getByRole('button', { name: 'Stop Forest Exploration' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop Whispers' }));
    expect(sent).toEqual([
      ['sound', 'set-music', { slot: 'table', soundId: null }],
      ['sound', 'loop-stop', { id: 'w' }],
    ]);
    act(() => table({ music: { ...SOUND_INITIAL.music, table: null } }));
    expect(screen.getByTestId('sound-playing-none').textContent).toBe('Nothing.');
  });

  it('sends a loop’s volume once the slider settles', async () => {
    table({ loops: [{ id: 'w', soundId: 'ghost-whispers', volume: 0.5 }] });
    render(<SoundBody />);
    fireEvent.click(screen.getByRole('button', { name: 'Whispers volume, 50%' }));
    const slider = await screen.findByRole('slider', { name: 'Volume' });
    vi.useFakeTimers();
    try {
      fireEvent.change(slider, { target: { value: '60' } });
      fireEvent.change(slider, { target: { value: '70' } });
      expect(screen.getByTestId('sound-playing').textContent).toContain('70%');
      expect(sent).toEqual([]);
      act(() => void vi.advanceTimersByTime(300));
      expect(sent).toEqual([['sound', 'loop-update', { id: 'w', volume: 0.7 }]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('names an icon-only control on keyboard focus', async () => {
    table({ loops: [{ id: 'w', soundId: 'ghost-whispers', volume: 0.5 }] });
    render(<SoundBody />);
    for (const [name, words] of [
      ['Stop Whispers', 'Stop Whispers'],
      ['Whispers volume, 50%', 'Whispers volume'],
      ['Preview Whispers, only you hear it', 'Preview, only you hear it'],
    ] as const) {
      act(() => screen.getByRole('button', { name }).focus());
      expect(await screen.findByText(words)).toBeTruthy();
    }
    act(() => screen.getByText('10%').focus());
    expect(await screen.findByText('Your own Music level. Each player sets theirs.')).toBeTruthy();
  });

  it('plays loops and one-shots for the table before Start as after it', () => {
    table({}, { started: false });
    render(<SoundBody />);
    expect(screen.getByText('One press, and everyone hears it.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sound-board-woman-scream'));
    fireEvent.click(screen.getByTestId('sound-board-fireplace'));
    expect(sent).toEqual([
      ['sound', 'play', { soundId: 'woman-scream' }],
      ['sound', 'loop-add', { soundId: 'fireplace' }],
    ]);
  });

  it('says a volume under 5% is nearly silent, for a loop and for the DM’s own music', () => {
    setSoundSettings({ music: 0.04 });
    try {
      table({ loops: [{ id: 'w', soundId: 'ghost-whispers', volume: 0.049 }, { id: 'f', soundId: 'fireplace', volume: 0.05 }] });
      render(<SoundBody />);
      expect(within(screen.getByTestId('sound-playing')).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
        'Forest Explorationnearly silent',
        'Whispersnearly silent',
        'Fireplace5%',
      ]);
    } finally {
      setSoundSettings({ music: 0.1 });
    }
  });

  it('stops every loop and one-shot from the Board, and only when there are any', () => {
    render(<SoundBody />);
    const stopAll = () => screen.getByRole('button', { name: 'Stop all' });
    expect(screen.getByRole('region', { name: 'Board' }).contains(stopAll())).toBe(true);
    expect(off(stopAll())).toBe(true);
    act(() => table({ shots: [{ id: 'a', soundId: 'woman-scream', volume: 0.8, at: 0 }] }));
    fireEvent.click(stopAll());
    expect(sent).toEqual([['sound', 'stop-all', {}]]);
  });

  const fire = { id: 's1', soundId: 'fireplace', x: 4.5, y: 2.5, volume: 0.8, range: 6, throughWalls: false, on: true };
  const withSounds = (sounds: object[], over: object = {}) =>
    useSessionStore.setState({ session: { activeSceneId: 'sc1', scenes: [], players: [], modules: { sound: { ...SOUND_INITIAL, ...over, byScene: { sc1: sounds } } } } } as never);
  const off = (el: HTMLElement) => (el as HTMLButtonElement).disabled;

  it('reads a card’s range in cells and its level, and a click takes the DM to it and opens its card', () => {
    useStore.setState({ levels: [{ id: 'lv1', name: 'Ground' }, { id: 'lv2', name: 'Cellar' }] });
    useStore.getState().setActiveLevelId('lv1');
    withSounds([fire, { ...fire, id: 's2', range: 1, levelId: 'lv2' }]);
    render(<SoundBody />);
    const rows = within(screen.getByTestId('sound-list')).getAllByRole('button');
    expect(rows[0]!.getAttribute('aria-label')).toBe('Fireplace 1, Ground · range 6 cells');
    expect(rows[1]!.getAttribute('aria-label')).toBe('Fireplace 2, Cellar · range 1 cell');
    expect(screen.getByText('Cellar · range 1 cell')).toBeTruthy();
    fireEvent.click(rows[1]!);
    expect(useTableShell.getState().card).toBe('sound:s2');
    expect(frameWorldPoint).toHaveBeenLastCalledWith(4.5, 2.5);
    expect(sent).toEqual([['triggers', 'set-dm-level', { levelId: 'lv2' }]]);
  });

  it('switches Place and the cards off while looking as the players, and says why', () => {
    withSounds([fire]);
    useAsPlayers.setState({ on: true });
    render(<SoundBody />);
    expect(off(screen.getByTestId('sound-place'))).toBe(true);
    expect(off(within(screen.getByTestId('sound-list')).getByRole('button'))).toBe(true);
    expect(screen.getByTestId('sound-blocked').textContent).toContain('As players see it');
  });

  it('switches everything under Table sound off with it', () => {
    withSounds([fire], { on: false });
    render(<SoundBody />);
    expect(off(screen.getByTestId('sound-place'))).toBe(true);
    expect(screen.getByTestId('sound-list-on').getAttribute('aria-disabled')).toBe('true');
    expect(off(screen.getByTestId('sound-music-table-battle-theme-a'))).toBe(true);
    expect(screen.getByTestId('sound-blocked').textContent).toContain('Table sound is off');
    expect(screen.getByTestId('sound-board-ghost-whispers').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByTestId('sound-board-ghost-whispers'));
    expect(sent).toEqual([]);
    expect(within(screen.getByTestId('sound-playing')).getAllByRole('img', { name: 'Muted, table sound is off' })).toHaveLength(1);
    expect(screen.getByRole('switch', { name: 'Sound' }).getAttribute('aria-disabled')).not.toBe('true');
  });

  it('says in the Table sound zone that it is off, and turns it on from there', () => {
    render(<SoundBody />);
    expect(screen.queryByTestId('sound-off-line')).toBeNull();
    act(() => table({ on: false }));
    const line = screen.getByTestId('sound-off-line');
    expect(line.textContent).toContain('Table sound is off. Nobody hears anything.');
    // A row of the zone's own, laid over nothing.
    expect(screen.getByRole('region', { name: 'Table sound' }).contains(line)).toBe(true);
    expect(line.className).not.toContain('absolute');
    fireEvent.click(screen.getByRole('button', { name: 'Turn it on' }));
    expect(sent).toEqual([['sound', 'set-on', { on: true }]]);
    act(() => table({}));
    expect(screen.queryByRole('img', { name: 'Muted, table sound is off' })).toBeNull();
  });

  it('puts an armed Sound tool down when sounds can no longer be placed', () => {
    render(<SoundLayer />);
    act(() => useActiveTool.getState().setActiveTool('sound'));
    act(() => useAsPlayers.setState({ on: true }));
    expect(useActiveTool.getState().activeTool).toBeNull();
  });

  it('shows the marker to come on the cell under the pointer while the tool is armed, the dock open or folded', () => {
    const canvas = document.body.appendChild(document.createElement('canvas'));
    setEngineSingleton(
      { canvas: () => canvas, screenToWorld: (x: number, y: number) => ({ x, y }), stage: () => ({ position: { x: 0, y: 0 }, scale: { x: 1, y: 1 } }) } as unknown as RenderEngine,
      {} as never,
    );
    render(<SoundLayer />);
    const point = (x: number, y: number, over: Element = canvas) => act(() => void over.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true })));
    const ghost = () => screen.queryByTestId('sound-ghost');
    point(4.2, 2.9);
    expect(ghost()).toBeNull();
    for (const dockTab of ['sound', null] as const) {
      act(() => {
        useTableShell.setState({ dockTab });
        useActiveTool.getState().setActiveTool('sound');
      });
      point(4.2, 2.9);
      expect(ghost()?.style.transform).toBe('translate(4.5px, 2.5px)');
      expect(screen.queryAllByTestId('sound-marker')).toHaveLength(0);
      point(4.2, 2.9, document.body);
      expect(ghost()).toBeNull();
      point(7.9, 2.9);
      expect(ghost()?.style.transform).toBe('translate(7.5px, 2.5px)');
      act(() => useActiveTool.getState().setActiveTool(null));
      expect(ghost()).toBeNull();
    }
    clearEngineSingleton();
    canvas.remove();
  });

  it('says a failed list load, and fetches it again', async () => {
    resetCatalogue();
    const get = vi.fn().mockResolvedValueOnce({ ok: false, status: 502 }).mockResolvedValueOnce({ ok: true, json: async () => ({ sounds: PACK }) });
    vi.stubGlobal('fetch', get);
    render(<SoundBody />);
    expect(await screen.findByText('Could not load the sounds.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sound-list-retry'));
    expect(await screen.findByTestId('sound-music-table-battle-theme-a')).toBeTruthy();
    expect(screen.queryByTestId('sound-list-failed')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('forgets where a refused sound was going', () => {
    const down = watchRefusedPlace();
    placeSoundAt(4.2, 2.9);
    expect(usePendingSound.getState().at).toEqual({ x: 4.5, y: 2.5 });
    useSessionStore.setState({ lastError: { code: 'invalid-command', message: 'a scene holds at most 40 sounds', at: 1 } });
    expect(usePendingSound.getState().at).toBeNull();
    down();
  });

  it('opens a new sound’s card only while the Sound tab is there to draw it', () => {
    for (const [dockTab, card] of [['sound', 'sound:s1'], [null, null]] as const) {
      useTableShell.setState({ dockTab, card: null });
      usePendingSound.setState({ at: { x: 4.5, y: 2.5 } });
      openPendingCard([fire]);
      expect(useTableShell.getState().card).toBe(card);
      expect(usePendingSound.getState().at).toBeNull();
    }
  });
});
