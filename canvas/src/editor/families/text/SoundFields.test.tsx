import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SoundFields } from './SoundFields';

const INDEX = {
  version: 1,
  sounds: [
    { id: 'forest-exploration', title: 'Forest Exploration', kind: 'music', file: 'forest-exploration-00000000.mp3' },
    { id: 'fireplace', title: 'Fireplace', kind: 'loop', file: 'fireplace-11111111.mp3' },
    { id: 'click', title: 'Click', kind: 'once', file: 'click-22222222.mp3' },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Play a sound', () => {
  it('shows the sounds as tiles with a play button each, no music, and picks one on a click', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(INDEX))));
    const play = vi.fn(() => Promise.resolve());
    vi.stubGlobal('Audio', vi.fn(function Audio(this: { play: typeof play }) { this.play = play; }));
    const patch = vi.fn();
    render(<SoundFields action={{ kind: 'sound', soundId: 'click', volume: 0.8, range: 6, throughWalls: false }} patch={patch} />);

    expect((await screen.findByRole('button', { name: 'Click' })).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Forest Exploration' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Fireplace' }));
    expect(patch).toHaveBeenCalledWith({ soundId: 'fireplace' });

    const preview = screen.getByRole('button', { name: 'Play Fireplace' });
    expect(preview.getAttribute('data-tip')).toBe('Play Fireplace');
    fireEvent.click(preview);
    expect(Audio).toHaveBeenCalledWith('/sounds/fireplace-11111111.mp3');
    expect(play).toHaveBeenCalled();
    expect(patch).toHaveBeenCalledTimes(1);
  });
});
