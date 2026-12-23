// Session replay §5.4: the page says why it cannot play, and otherwise puts the recorded table up
// paused on its first moment, with the strip under it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { prefetchSceneMap } from '../session/loadSceneMap';
import { saveDmToken } from '../session/dmTokens';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { usePlayer } from '../replay/player';
import { useReplayJump } from '../replay/replaying';
import { openSheetNow } from '../shell/sheets/registry';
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

describe('the evening as chapters', () => {
  const note = (seq: number, at: number) => ({ seq, at, kind: 'write', seat: null, sceneId: 's1', body: { module: 'tokens', action: 'x', role: 'dm', changes: {} } });
  const beat = (seq: [number, number], weight: number, kind: string, text: string, more = {}) => ({ id: String(seq[0]), kind, seq, at: [0, 0], sceneId: 's1', tokens: [], weight, text, facts: {}, ...more });
  const evening = {
    ...RECORD,
    rows: [RECORD.rows[0], note(1, 2_000), note(2, 3_000), note(3, 4_000), note(4, 5_000), note(5, 90_000_000), note(6, 90_001_000)],
    beats: [
      beat([0, 0], 3, 'sitting', '', { at: [1_000, 1_000] }),
      beat([1, 2], 3, 'door', 'Orla opened a door.', { facts: { rooms: [{ id: 'r', code: '2A' }] } }),
      beat([2, 2], 2, 'roll', 'The DM rolled 9.', { secret: true, facts: { damage: [] } }),
      beat([3, 4], 2, 'roll-call', 'Perception: Orla 9.', { facts: { results: [] } }),
      beat([4, 4], 3, 'read-aloud', 'The DM read aloud.', { facts: { body: 'A gate.' } }),
      beat([5, 5], 3, 'sitting', '', { at: [90_000_000, 90_000_000] }),
    ],
    sittings: [
      { n: 1, firstSeq: 0, lastSeq: 4, firstAt: 1_000, lastAt: 5_000, playedMs: 4_000 },
      { n: 2, firstSeq: 5, lastSeq: 6, firstAt: 90_000_000, lastAt: 90_001_000, playedMs: 1_000 },
    ],
  };
  const open = async (sitting?: number) => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, token);
    vi.stubGlobal('fetch', answer(evening));
    const page = render(<Replay sessionId="sess" sitting={sitting} />);
    await screen.findByTestId('replay-scene');
    return page;
  };
  const at = () => usePlayer.getState().index;

  it('plays the sitting asked for, or the latest', async () => {
    await open();
    expect(usePlayer.getState().sitting?.n).toBe(2);
    expect(at()).toBe(5);
    cleanup();
    await open(1);
    expect(usePlayer.getState().sitting?.n).toBe(1);
    expect(usePlayer.getState().timeline!.rows).toHaveLength(5);
    expect(screen.getByTestId('replay-date').tagName).toBe('BUTTON');
  });

  it('lists the moments, goes to the one clicked, and closes with the page', async () => {
    const page = await open(1);
    fireEvent.click(screen.getByTestId('replay-chapters'));
    const lines = screen.getAllByTestId('chapter');
    expect(lines).toHaveLength(4);
    expect(lines[1]!.textContent).toBe('0:02Orla opened a door.2A');
    expect(lines[3]!.textContent).toContain('A gate.');
    // A door has opened on its last row; a roll call is watched from its first.
    fireEvent.click(lines[1]!);
    expect(at()).toBe(2);
    expect(screen.getAllByTestId('chapter')[1]!.getAttribute('aria-current')).toBe('true');
    fireEvent.click(lines[2]!);
    expect(at()).toBe(3);
    useAsPlayers.getState().set(false);
    await waitFor(() => expect(screen.getAllByTestId('chapter')).toHaveLength(5));
    page.unmount();
    expect(openSheetNow()).toBeNull();
  });

  it('marks them on the scrubber, chapters taller, and a press on one goes there', async () => {
    await open(1);
    const marks = screen.getAllByTestId('replay-mark');
    expect(marks.map((m) => m.hasAttribute('data-chapter'))).toEqual([true, true, false, true]);
    expect(marks[1]!.getAttribute('aria-label')).toBe('Orla opened a door. 0:02');
    fireEvent.click(marks[1]!);
    expect(at()).toBe(2);
  });

  it('Shift and an arrow go a chapter on and back, and the arrow alone still scrubs', async () => {
    await open(1);
    const strip = screen.getByTestId('replay-scrubber');
    fireEvent.keyDown(strip, { key: 'ArrowRight', shiftKey: true });
    expect(at()).toBe(2);
    fireEvent.keyDown(strip, { key: 'ArrowRight', shiftKey: true });
    expect(at()).toBe(4);
    fireEvent.keyDown(strip, { key: 'ArrowRight', shiftKey: true });
    expect(at()).toBe(4);
    fireEvent.keyDown(strip, { key: 'ArrowLeft', shiftKey: true });
    expect(at()).toBe(2);
    fireEvent.keyDown(strip, { key: 'ArrowLeft' });
    expect(at()).toBe(0);
  });

  it('a Log line goes to the first row at or after its time', async () => {
    await open(1);
    const { result } = renderHook(() => useReplayJump());
    act(() => result.current!(2_500));
    expect(at()).toBe(2);
    act(() => result.current!(99_000));
    expect(at()).toBe(4);
  });
});
