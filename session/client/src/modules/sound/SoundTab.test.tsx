import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SOUND_INITIAL } from '@dnd/mechanics/sound';
import { useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { resetCatalogue, type SoundEntry } from './catalogue';
import { SoundBody, SoundStrip } from './SoundTab';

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
  });

  it('shows each music slot as tiles with None first, the slot track marked, and a picked tile sets it', async () => {
    render(<SoundStrip />);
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
    fireEvent.click(screen.getByRole('switch', { name: 'Table sound' }));
    expect(sent).toEqual([['sound', 'set-on', { on: false }]]);
    fireEvent.click(screen.getByTestId('sound-place'));
    expect(useActiveTool.getState().activeTool).toBe('sound');
  });
});
