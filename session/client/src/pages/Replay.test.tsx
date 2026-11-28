// Session replay §5.4: the page says why it cannot play, and otherwise puts the recorded table up
// paused on its first moment, with the strip under it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { prefetchSceneMap } from '../session/loadSceneMap';
import { saveDmToken } from '../session/dmTokens';
import { usePlayer } from '../replay/player';
import Replay from './Replay';

// The renderer is the one part a DOM without WebGL cannot mount; the chrome around it is the test.
vi.mock('../renderer/GameRenderer', () => ({ GameRenderer: () => null }));
vi.mock('../session/loadSceneMap', async (original) => ({
  ...(await original<typeof import('../session/loadSceneMap')>()),
  prefetchSceneMap: vi.fn(),
}));

const DAY = 24 * 60 * 60 * 1000;
const token = `${btoa(JSON.stringify({ campaignId: 'c1', role: 'dm', exp: Date.now() + 30 * DAY })).replace(/=+$/, '')}.sig`;

const RECORD = {
  session: { id: 'sess', campaignId: 'c1', createdAt: Date.UTC(2026, 10, 20), active: false },
  rows: [
    {
      seq: 0,
      at: 1_000,
      kind: 'open',
      seat: null,
      sceneId: 's1',
      body: { campaignId: 'c1', modules: {}, scenes: [{ id: 's1', name: 'Web Gallery', mapId: 'm1' }], activeSceneId: 's1', players: [] },
    },
    { seq: 1, at: 61_000, kind: 'close', seat: null, sceneId: null, body: {} },
  ],
};

const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(prefetchSceneMap).mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  usePlayer.getState().unload();
  vi.unstubAllGlobals();
});

describe('the replay page', () => {
  it('without a DM pass for the recording, sends the DM to the host page', async () => {
    vi.stubGlobal('fetch', answer({ error: 'no such session' }, 404));
    render(<Replay sessionId="sess" />);
    const state = await screen.findByTestId('replay-state');
    expect(state.getAttribute('data-state')).toBe('not-yours');
    expect(state.textContent).toContain('Open the host page as the DM first');
  });

  it('says when the session recorded nothing', async () => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, token);
    vi.stubGlobal('fetch', answer({ error: 'no record for this session' }, 404));
    render(<Replay sessionId="sess" />);
    const state = await screen.findByTestId('replay-state');
    expect(state.getAttribute('data-state')).toBe('no-record');
    expect(state.textContent).toContain('Nothing was recorded at this table');
  });

  it('says when the map would not load, and offers to try again', async () => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, token);
    vi.stubGlobal('fetch', answer(RECORD));
    vi.mocked(prefetchSceneMap).mockRejectedValue(new Error('Map fetch failed: 404'));
    render(<Replay sessionId="sess" />);
    const state = await screen.findByTestId('replay-state');
    expect(state.getAttribute('data-state')).toBe('map-failed');
    expect(screen.getByText('Try again')).toBeTruthy();
  });

  it('puts the recorded table up, paused at the start, under its scene name', async () => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, token);
    vi.stubGlobal('fetch', answer(RECORD));
    render(<Replay sessionId="sess" />);
    expect((await screen.findByTestId('replay-scene')).textContent).toBe('Web Gallery');
    expect(prefetchSceneMap).toHaveBeenCalledWith('s1', 'm1', token);
    expect(screen.getByTestId('replay-play').getAttribute('aria-label')).toBe('Play');
    expect(screen.getByTestId('replay-time').textContent).toBe('0:00 / 0:02');
    expect(screen.getByTestId('replay-scrubber')).toBeTruthy();
  });

  it("dates the recording by its first row, not by the day the table's session began", async () => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, token);
    const first = Date.UTC(2026, 10, 28, 12);
    const rows = RECORD.rows.map((r) => ({ ...r, at: first + r.at }));
    vi.stubGlobal('fetch', answer({ session: { ...RECORD.session, createdAt: Date.UTC(2026, 10, 17, 12) }, rows }));
    render(<Replay sessionId="sess" />);
    const date = await screen.findByTestId('replay-date');
    expect(date.textContent).toBe(new Date(first).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }));
    expect(date.textContent).toContain('28');
  });
});
