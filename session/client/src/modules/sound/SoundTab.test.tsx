import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useStore } from '@dnd/core/src/store/store';
import { SOUND_INITIAL } from '@dnd/mechanics/sound';
import { useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { useTableShell } from '../../shell/tableShell';
import { useAsPlayers } from '../fog/asPlayers';
import { resetCatalogue, type SoundEntry } from './catalogue';
import { openPendingCard, placeSoundAt, usePendingSound, watchRefusedPlace } from './place';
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

const PACK = [entry('forest-exploration', 'Forest Exploration', 'music'), entry('battle-theme-a', 'Battle Theme A', 'music'), entry('fireplace', 'Fireplace', 'loop')];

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

  it('shows each music slot as tiles with None first, the slot track marked, and a picked tile sets it', async () => {
    render(<SoundBody />);
    const combat = await screen.findByTestId('sound-music-combat-battle-theme-a');
    expect(combat.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('sound-music-lobby-none')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sound-music-table-battle-theme-a'));
    fireEvent.click(screen.getByTestId('sound-music-lobby-none'));
    expect(sent).toEqual([
      ['sound', 'set-music', { slot: 'table', soundId: 'battle-theme-a' }],
      ['sound', 'set-music', { slot: 'lobby', soundId: null }],
    ]);
    expect(screen.getAllByRole('button', { name: 'Play Battle Theme A' })).toHaveLength(3);
  });

  it('switches table sound and arms the Sound tool from Place a sound', () => {
    render(<SoundBody />);
    expect(screen.getByText('Everyone hears it')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sound-on'));
    expect(sent).toEqual([['sound', 'set-on', { on: false }]]);
    fireEvent.click(screen.getByTestId('sound-place'));
    expect(useActiveTool.getState().activeTool).toBe('sound');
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
    expect(off(screen.getByTestId('sound-on'))).toBe(false);
  });

  it('puts an armed Sound tool down when sounds can no longer be placed', () => {
    render(<SoundLayer />);
    act(() => useActiveTool.getState().setActiveTool('sound'));
    act(() => useAsPlayers.setState({ on: true }));
    expect(useActiveTool.getState().activeTool).toBeNull();
  });

  it('says a failed list load, and fetches it again', async () => {
    resetCatalogue();
    const get = vi.fn().mockResolvedValueOnce({ ok: false, status: 502 }).mockResolvedValueOnce({ ok: true, json: async () => ({ sounds: PACK }) });
    vi.stubGlobal('fetch', get);
    render(<SoundBody />);
    expect(await screen.findByText('Could not load the sounds.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sound-list-retry'));
    expect(await screen.findByTestId('sound-music-combat-battle-theme-a')).toBeTruthy();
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
