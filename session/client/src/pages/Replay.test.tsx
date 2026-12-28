// Session replay §5.4: the page says why it cannot play, and otherwise puts the recorded table up
// paused on its first moment, with the strip under it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { prefetchSceneMap } from '../session/loadSceneMap';
import { saveDmToken } from '../session/dmTokens';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { beatAt } from '../replay/beatFixtures';
import { useDirector } from '../replay/director';
import { useSessionStore } from '../session/store';
import { usePlayer } from '../replay/player';
import { useReplayJump } from '../replay/replaying';
import { openSheetNow } from '../shell/sheets/registry';
import { matchRoute } from '../router';
import Replay from './Replay';

// The renderer is the one part a DOM without WebGL cannot mount; the chrome around it is the test.
vi.mock('../renderer/GameRenderer', () => ({ GameRenderer: () => null }));
vi.mock('../session/loadSceneMap', async (original) => ({
  ...(await original<typeof import('../session/loadSceneMap')>()),
  prefetchSceneMap: vi.fn(),
  swapSceneMap: vi.fn().mockResolvedValue(undefined),
}));

const DAY = 24 * 60 * 60 * 1000;
const dmPass = `${btoa(JSON.stringify({ campaignId: 'c1', role: 'dm', exp: Date.now() + 30 * DAY })).replace(/=+$/, '')}.sig`;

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
  beats: [beatAt('door', 0, 3)],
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
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, dmPass);
    vi.stubGlobal('fetch', answer({ error: 'no record for this session' }, 404));
    render(<Replay sessionId="sess" />);
    const state = await screen.findByTestId('replay-state');
    expect(state.getAttribute('data-state')).toBe('no-record');
    expect(state.textContent).toContain('Nothing was recorded at this table');
  });

  it('says when the map would not load, and offers to try again', async () => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, dmPass);
    vi.stubGlobal('fetch', answer(RECORD));
    vi.mocked(prefetchSceneMap).mockRejectedValue(new Error('Map fetch failed: 404'));
    render(<Replay sessionId="sess" />);
    const state = await screen.findByTestId('replay-state');
    expect(state.getAttribute('data-state')).toBe('map-failed');
    expect(screen.getByText('Try again')).toBeTruthy();
  });

  it('puts the recorded table up, paused at the start, under its scene name', async () => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, dmPass);
    vi.stubGlobal('fetch', answer(RECORD));
    render(<Replay sessionId="sess" />);
    expect((await screen.findByTestId('replay-scene')).textContent).toBe('Web Gallery');
    expect(prefetchSceneMap).toHaveBeenCalledWith('s1', 'm1', dmPass);
    expect(screen.getByTestId('replay-play').getAttribute('aria-label')).toBe('Play');
    expect(screen.getByTestId('replay-time').textContent).toBe('0:00 / 0:02');
    expect(screen.getByTestId('replay-scrubber')).toBeTruthy();
  });

  it("dates the recording by its first row, not by the day the table's session began", async () => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, dmPass);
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
      beat([6, 6], 2, 'round', 'Round 2.'),
    ],
    sittings: [
      { n: 1, firstSeq: 0, lastSeq: 4, firstAt: 1_000, lastAt: 5_000, playedMs: 4_000 },
      { n: 2, firstSeq: 5, lastSeq: 6, firstAt: 90_000_000, lastAt: 90_001_000, playedMs: 1_000 },
    ],
  };
  const open = async (sitting?: number) => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, dmPass);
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

describe('a run of repeated rolls in the Chapters list', () => {
  const T0 = 1_000_000;
  const night = (rolls: { s: number; title: string; total: number; formula: string; nat?: 20 | 1; more?: object }[]) => ({
    ...RECORD,
    rows: [
      RECORD.rows[0],
      ...rolls.map(({ s }, i) => ({ seq: i + 1, at: T0 + s * 1000, kind: 'write', seat: null, sceneId: 's1', body: { module: 'rolls', action: 'post', role: 'player', changes: {} } })),
    ],
    beats: rolls.map(({ s, title, total, formula, nat, more }, i) =>
      beatAt('roll', i + 1, nat ? 3 : 2, { at: [T0 + s * 1000, T0 + s * 1000], seat: 'p1', text: `Fern rolled ${title}: ${total}.`, facts: { who: 'Fern', title, total, formula, ...(nat ? { nat } : {}) }, ...more }),
    ),
  });
  const open = async (record: object) => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, dmPass);
    vi.stubGlobal('fetch', answer(record));
    render(<Replay sessionId="sess" />);
    await screen.findByTestId('replay-scene');
    fireEvent.click(screen.getByTestId('replay-chapters'));
  };

  it('30 Hit Dice rolls, some on a lowest or highest face, are the first line and one ×29', async () => {
    let s = 0;
    await open(
      night(
        Array.from({ length: 30 }, (_, i) => {
          s += 0.5 + (i % 6) * 0.5;
          const face = ((i * 5) % 8) + 1;
          return { s, title: 'Hit Dice', total: face + 2, formula: '1d8 + 2', ...(face === 1 ? { nat: 1 as const } : face === 8 ? { nat: 20 as const } : {}) };
        }),
      ),
    );
    expect(screen.getAllByTestId('chapter')).toHaveLength(1);
    const fold = screen.getByTestId('chapter-repeats');
    expect(fold.textContent).toContain('Fern rolled Hit Dice ×29, last 4');
    fireEvent.click(fold);
    const lines = screen.getAllByTestId('chapter');
    expect(lines).toHaveLength(30);
    // Opened, each still goes to its own moment.
    fireEvent.click(lines[7]!);
    expect(usePlayer.getState().index).toBe(8);
    expect(screen.getAllByTestId('chapter')[7]!.getAttribute('aria-current')).toBe('true');
    fireEvent.click(fold);
    expect(screen.getByTestId('chapter-repeats').getAttribute('aria-current')).toBe('true');
  });

  it('keeps a natural 20 on a d20 and a line in the DM\'s own words as lines of their own', async () => {
    const roll = (i: number, over: object = {}) => ({ s: i * 5, title: 'Stealth', total: 10 + i, formula: '1d20 + 4', ...over });
    await open(night([roll(0), roll(1), roll(2, { nat: 20 }), roll(3, { more: { written: true, text: 'Fern tried again.' } }), roll(4)]));
    expect(screen.getAllByTestId('chapter').map((l) => l.textContent)).toEqual([
      expect.stringContaining('Stealth: 10.'),
      expect.stringContaining('Stealth: 12.'),
      expect.stringContaining('Fern tried again.'),
    ]);
    expect(screen.getByTestId('chapter-repeats').textContent).toContain('×2, last 14');
  });
});

describe('Edit', () => {
  const row = (seq: number, changes: object = {}) => ({ seq, at: 1_000 + seq * 1_000, kind: 'write', seat: null, sceneId: 's1', body: { module: 'tokens', action: 'x', role: 'dm', changes } });
  const token = (name: string) => ({ id: name, name, ownerId: 'p1', x: 1, y: 1, size: 'medium', kind: 'pc' });
  const first = RECORD.rows[0]!;
  const night = {
    ...RECORD,
    rows: [
      { ...first, body: { ...first.body, modules: { tokens: { library: {}, byScene: { s1: { t: token('Thistle') } } }, story: { handouts: [], shown: null, titleCard: null, journal: [] } } } },
      row(1, { story: [{ path: ['titleCard'], after: { text: 'The house on the hill', mode: 'over', shownAt: 5_000, dismissed: [] } }] }),
      ...[2, 3, 4, 5, 6].map((seq) => row(seq)),
    ],
    beats: [
      beatAt('sitting', 0, 3, { text: '', at: [1_000, 1_000] }),
      beatAt('title', 1, 3, { text: 'The house on the hill' }),
      beatAt('door', 2, 3, { text: 'Fenwick opened a door.', facts: { rooms: [{ id: 'r', code: '2A' }] } }),
      beatAt('walk', 3, 1, { text: '', tokens: ['t'] }),
      beatAt('walk', 4, 1, { text: '', tokens: ['t'] }),
      beatAt('roll', 5, 2, { text: 'The DM rolled behind the screen: 23.', secret: true }),
      beatAt('round', 6, 2, { text: 'Round 2.' }),
    ],
    sittings: [{ n: 1, firstSeq: 0, lastSeq: 6, firstAt: 1_000, lastAt: 7_000, playedMs: 6_000 }],
  };
  const open = async (edits?: object) => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, dmPass);
    vi.stubGlobal('fetch', answer({ ...night, ...(edits ? { edits: { 0: edits } } : {}) }));
    render(<Replay sessionId="sess" />);
    await screen.findByTestId('replay-scene');
    fireEvent.click(screen.getByTestId('replay-chapters'));
    fireEvent.click(screen.getByTestId('edit-switch'));
  };
  const lines = () => screen.getAllByTestId('edit-line').map((l) => l.textContent);
  const pick = (words: string) => fireEvent.click(screen.getAllByTestId('edit-pick').find((l) => l.textContent!.includes(words))!);
  const type = (id: string, words: string) => fireEvent.change(screen.getByTestId(id), { target: { value: words } });
  const edits = () => usePlayer.getState().edits;
  const foot = () => screen.getByTestId('edit-foot').textContent;

  it('turns the sheet into every moment of the sitting, in place, and back', async () => {
    await open();
    expect(lines()).toHaveLength(6);
    expect(lines().filter((l) => l!.includes('Thistle walks'))).toHaveLength(2);
    expect(lines()[4]).toContain('DM only');
    expect(screen.getByTestId('edit-open')).toBeTruthy();
    expect(foot()).toContain('0 edits to this night');
    fireEvent.click(screen.getByTestId('edit-switch'));
    expect(screen.queryByTestId('edit-line')).toBeNull();
    expect(screen.getAllByTestId('chapter').length).toBeGreaterThan(0);
  });

  it('names the night, and a moment picked is rewritten on the map as it is typed, named and restored', async () => {
    await open();
    type('edit-title', 'Into the Durst house');
    expect(screen.getByTestId('replay-scene').textContent).toBe('Into the Durst house');
    pick('Fenwick opened');
    expect(usePlayer.getState().index).toBe(2);
    type('edit-words', 'Fenwick shoulders the doors open.');
    expect(screen.getByTestId('replay-caption').textContent).toBe('Fenwick shoulders the doors open.');
    type('edit-chapter', 'The great hall');
    expect(screen.getAllByTestId('replay-mark').some((m) => m.getAttribute('aria-label')!.startsWith('The great hall'))).toBe(true);
    expect(foot()).toContain('3 edits to this night');
    fireEvent.click(screen.getByTestId('edit-restore'));
    expect((screen.getByTestId('edit-words') as HTMLTextAreaElement).value).toBe('Fenwick opened a door.');
    expect(edits()).toEqual({ title: 'Into the Durst house', beats: { '2': { chapter: 'The great hall' } }, cards: [] });
    // Emptied, the caption is the record's again.
    type('edit-words', '');
    expect(edits().beats['2']).toEqual({ chapter: 'The great hall' });
  });

  it('hides a moment, and with Shift every one up to it', async () => {
    await open();
    const eyes = () => screen.getAllByTestId('edit-hide');
    // The open line is the first; the others follow in the night's order.
    fireEvent.click(eyes()[3]!);
    expect(edits().beats).toEqual({ '3': { hidden: true } });
    fireEvent.click(eyes()[5]!, { shiftKey: true });
    expect(Object.keys(edits().beats)).toEqual(['3', '4', '5']);
    expect(eyes()[4]!.getAttribute('aria-label')).toBe('Show this moment');
    fireEvent.click(eyes()[3]!, { shiftKey: true });
    expect(edits().beats).toEqual({});
  });

  it('adds a card under the picked line and drops one nobody wrote on', async () => {
    await open();
    pick('Fenwick opened');
    fireEvent.click(screen.getByTestId('edit-add'));
    expect(document.activeElement).toBe(screen.getByTestId('edit-words'));
    type('edit-words', 'Nobody has lived here for years. The fire is still warm.');
    expect(screen.getByTestId('edit-hold').textContent).toBe('6 s on screen');
    expect(screen.getByTestId('replay-caption').textContent).toContain('Nobody has lived here');
    expect(edits().cards).toMatchObject([{ afterSeq: 2, after: '2' }]);
    fireEvent.click(screen.getByTestId('edit-add'));
    expect(edits().cards).toHaveLength(2);
    pick('Round 2');
    expect(edits().cards).toHaveLength(1);
    fireEvent.click(screen.getByTestId('edit-remove-card'));
    expect(edits().cards).toHaveLength(0);
  });

  it('cuts the ends off and says where, and takes the cut back', async () => {
    await open();
    pick('Fenwick opened');
    fireEvent.click(screen.getByTestId('edit-start'));
    expect(screen.getByTestId('edit-cut').textContent).toBe('The night starts here');
    expect(screen.getAllByTestId('edit-line').filter((l) => l.dataset.cut).map((l) => l.textContent)).toEqual(['0:00The house on the hill']);
    expect(screen.getByTestId('edit-start').getAttribute('aria-pressed')).toBe('true');
    pick('Round 2');
    fireEvent.click(screen.getByTestId('edit-end'));
    expect(edits().trim).toEqual({ firstSeq: 2, lastSeq: 6 });
    fireEvent.click(screen.getByTestId('edit-end'));
    expect(edits().trim).toEqual({ firstSeq: 2 });
  });

  it('keeps an edit whose moment is gone in sight, and Reset all asks once', async () => {
    await open({ beats: { '9': { text: 'Orla listens at the nursery door.', chapter: 'The locked room' } }, cards: [] });
    const gone = screen.getByTestId('edit-orphans');
    expect(gone.textContent).toContain('No longer matches, 2');
    expect(gone.textContent).toContain('Orla listens at the nursery door.');
    expect(foot()).toContain('2 edits');
    fireEvent.click(screen.getByTestId('edit-reset'));
    expect(edits().beats).not.toEqual({});
    fireEvent.click(screen.getByTestId('edit-reset'));
    expect(edits()).toEqual({ beats: {}, cards: [] });
    expect(screen.queryByTestId('edit-orphans')).toBeNull();
  });

  it("a hidden title keeps the table's own card off the screen, and a rewritten one changes it", async () => {
    await open();
    pick('The house on the hill');
    expect(screen.getByTestId('story-title-card').textContent).toBe('The house on the hill');
    type('edit-words', 'Death House');
    expect(screen.getByTestId('story-title-card').textContent).toBe('Death House');
    fireEvent.click(screen.getAllByTestId('edit-hide')[1]!);
    expect(screen.queryByTestId('story-title-card')).toBeNull();
  });
});

describe('Share', () => {
  const night = { ...RECORD, sittings: [{ n: 1, firstSeq: 0, lastSeq: 1, firstAt: 1_000, lastAt: 61_000, playedMs: 60_000 }] };
  const share = { key: 'k7Qm2xVt9bPz', url: 'https://table.example/watch/k7Qm2xVt9bPz', createdAt: 1, updatedAt: 1, edits: { beats: {}, cards: [] }, unmatched: 0, lastSeq: 1 };
  const cut = { replay: { campaign: 'Keep', title: 'Their night', rows: RECORD.rows, beats: [beatAt('door', 0, 3, { text: 'What they saw.' })] }, maps: { m1: { layers: [] } } };
  const calls: string[] = [];
  const open = async (more: object = {}) => {
    calls.length = 0;
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, dmPass);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        if (!url.includes('/record/share/')) return new Response(JSON.stringify({ ...night, ...more }));
        calls.push(`${method} ${new URL(url).pathname}`);
        return new Response(JSON.stringify(method === 'GET' ? cut : { ...share, updatedAt: method === 'PUT' ? 5 : 1, edits: usePlayer.getState().edits }), { status: method === 'POST' ? 201 : 200 });
      }),
    );
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:map', revokeObjectURL: () => {} }));
    render(<Replay sessionId="sess" />);
    await screen.findByTestId('replay-scene');
    fireEvent.click(screen.getByTestId('replay-share'));
  };

  it('says what players will and will not see, makes the link, and stops it once asked twice', async () => {
    await open();
    const panel = screen.getByTestId('share-sheet');
    expect(panel.textContent).toContain('Anyone who has it can watch, without signing in.');
    expect(panel.textContent).toContain('Hit points and armour class the table never showed');
    fireEvent.click(screen.getByTestId('share-night'));
    expect(((await screen.findByTestId('share-link')) as HTMLInputElement).value).toBe('table.example/watch/k7Qm2xVt9bPz');
    expect(calls).toEqual(['POST /api/sessions/sess/record/share/1']);
    expect(screen.queryByTestId('share-update')).toBeNull();
    fireEvent.click(screen.getByTestId('share-stop'));
    expect(calls).toHaveLength(1);
    fireEvent.click(screen.getByTestId('share-stop'));
    await screen.findByTestId('share-night');
    expect(calls.at(-1)).toBe('DELETE /api/sessions/sess/record/share/1');
  });

  it('counts the edits made since, and what the cut has no moment for, and updates the link', async () => {
    await open({ shares: { 0: { ...share, unmatched: 2 } } });
    expect(screen.getByTestId('share-unmatched').textContent).toContain("2 edits do not apply to the players' cut");
    act(() => usePlayer.getState().edit({ title: 'New', beats: { '0': { hidden: true } }, cards: [] }));
    expect(screen.getByTestId('share-changed').textContent).toBe('2 edits since you shared');
    fireEvent.click(screen.getByTestId('share-update'));
    await waitFor(() => expect(screen.queryByTestId('share-update')).toBeNull());
    expect(calls).toContain('PUT /api/sessions/sess/record/share/1');
    expect(screen.getByTestId('share-sheet').textContent).toContain('Updated');
  });

  it("plays the players' cut on the page and the night again, with the view switch out of use meanwhile", async () => {
    await open();
    fireEvent.click(screen.getByTestId('share-cut'));
    await waitFor(() => expect(usePlayer.getState().cut).toBe('on'));
    expect(screen.getByTestId('replay-caption').textContent).toBe('What they saw.');
    expect((screen.getByTestId('replay-view-dm') as HTMLButtonElement).disabled).toBe(true);
    expect(useAsPlayers.getState().on).toBe(true);
    fireEvent.click(screen.getByTestId('replay-chapters'));
    expect(screen.queryByTestId('edit-switch')).toBeNull();
    fireEvent.click(screen.getByTestId('replay-share'));
    fireEvent.click(screen.getByTestId('share-cut'));
    expect(screen.getByTestId('replay-caption').textContent).toBe('door 0');
    expect((screen.getByTestId('replay-view-dm') as HTMLButtonElement).disabled).toBe(false);
  });

  it('says so when the cut could not be made', async () => {
    await open();
    vi.stubGlobal('fetch', answer({ error: 'x' }, 500));
    fireEvent.click(screen.getByTestId('share-cut'));
    await waitFor(() => expect(screen.getByTestId('share-cut-words').textContent).toContain('Try again'));
    expect(usePlayer.getState().cut).toBe('failed');
  });
});

describe('a shared night', () => {
  const night = { campaign: 'Testing 02', title: 'Into the Durst house', rows: RECORD.rows, beats: RECORD.beats };

  it("opens with no pass and has none of the DM's controls", async () => {
    // Another campaign this browser hosts: nothing of it is asked for or named.
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, dmPass);
    const fetched = answer(night);
    vi.stubGlobal('fetch', fetched);
    render(<Replay shareKey="k7Qm2xVt9bPz" />);
    expect((await screen.findByTestId('replay-scene')).textContent).toBe('Into the Durst house');
    expect((fetched.mock.calls as unknown[][]).map(([url]) => new URL(url as string).pathname)).toEqual(['/api/watch/k7Qm2xVt9bPz']);
    expect(prefetchSceneMap).toHaveBeenCalledWith('s1', 'm1', 'watch.k7Qm2xVt9bPz');
    for (const id of ['replay-view-players', 'replay-log', 'replay-share']) expect(screen.queryByTestId(id)).toBeNull();
    fireEvent.click(screen.getByTestId('replay-chapters'));
    expect(screen.getAllByTestId('chapter')).toHaveLength(1);
    expect(screen.queryByTestId('edit-switch')).toBeNull();
    act(() => usePlayer.setState({ ended: true }));
    const end = screen.getByTestId('replay-end');
    expect(end.textContent).toContain('Into the Durst house');
    expect(end.textContent).toContain('Testing 02');
    expect(end.textContent).not.toContain('Host page');
  });

  it('says when the link opens nothing, and offers no way to the host page', async () => {
    vi.stubGlobal('fetch', answer({ error: 'no such link' }, 404));
    render(<Replay shareKey="gone" />);
    const state = await screen.findByTestId('replay-state');
    expect(state.getAttribute('data-state')).toBe('gone');
    expect(state.textContent).toContain('Ask your DM for a new one.');
    expect(state.textContent).not.toContain('Host page');
  });

  it('is at /watch/<key>', () => {
    expect(matchRoute('/watch/k7Qm2xVt9bPz')).toEqual({ name: 'watch', shareKey: 'k7Qm2xVt9bPz' });
  });
});

describe('the story', () => {
  const token = (name: string, ownerId: string | null) => ({ id: name, name, ownerId, x: 1, y: 1, size: 'medium', kind: 'pc' });
  const first = RECORD.rows[0]!;
  const opened = {
    ...first,
    body: { ...first.body, modules: { tokens: { library: {}, byScene: { s1: { orla: token('Orla', 'p1'), kit: token('Kit', 'p2'), broom: token('Broom', null) } } } } },
  };
  const note = (seq: number) => ({ seq, at: 1_000 + seq * 1_000, kind: 'write', seat: null, sceneId: 's1', body: { module: 'tokens', action: 'x', role: 'dm', changes: {} } });
  const play = async (beats: ReturnType<typeof beatAt>[]) => {
    saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, dmPass);
    vi.stubGlobal('fetch', answer({ ...RECORD, rows: [opened, note(1), note(2), note(3), note(4)], beats }));
    render(<Replay sessionId="sess" />);
    await screen.findByTestId('replay-scene');
  };
  const goTo = (kind: string, late = 0) => act(() => usePlayer.getState().seek(usePlayer.getState().timeline!.spans.find((s) => s.beat.kind === kind)!.land + late));

  it('says each moment in a line, a turn smaller, and a read-aloud with its card', async () => {
    await play([beatAt('door', 0, 3, { text: 'Orla opened a door.' }), beatAt('walk', 1, 1), beatAt('turn', 2, 1, { text: "Kit's turn." }), beatAt('read-aloud', 3, 3, { text: 'The DM read aloud.' })]);
    expect(screen.getByTestId('replay-caption').textContent).toBe('Orla opened a door.');
    expect(screen.getByTestId('replay-caption').className).toContain('text-lg');
    goTo('walk');
    expect(screen.queryByTestId('replay-caption')).toBeNull();
    goTo('turn');
    expect(screen.getByTestId('replay-caption').className).toContain('text-[13px]');
    goTo('read-aloud');
    expect(screen.getByTestId('replay-caption').textContent).toBe('The DM read aloud.');
    expect(screen.getByTestId('replay-read-aloud').textContent).toContain('A gate.');
  });

  it('gives a roll its card and no caption; the damage joins as it lands', async () => {
    const roll = beatAt('roll', [1, 2], 3, { facts: { seq: 1, who: 'Orla', token: 'orla', title: 'Staff', total: 24, nat: 20, formula: '1d20+4', dice: '20 + 4', damage: [{ seq: 2, title: 'Staff damage', total: 6, formula: '1d8+2' }] } });
    await play([beatAt('round', 0, 2), roll]);
    act(() => usePlayer.getState().seek(usePlayer.getState().timeline!.spans[1]!.from));
    const card = screen.getByTestId('replay-roll');
    expect(card.textContent).toContain('OrlaStaff24');
    expect(card.textContent).toContain('Natural 20');
    expect(screen.getByRole('img', { name: 'Natural 20 24' })).toBeTruthy();
    expect(screen.queryByTestId('replay-damage')).toBeNull();
    expect(screen.queryByTestId('replay-caption')).toBeNull();
    goTo('roll');
    expect(screen.getByTestId('replay-damage').textContent).toContain('6');
  });

  it("shows a hidden roll only through the DM's eyes, marked so", async () => {
    await play([beatAt('round', 0, 2), beatAt('roll', 1, 2, { secret: true, facts: { who: 'The DM', dmOnly: true } })]);
    expect(usePlayer.getState().timeline!.spans).toHaveLength(1);
    act(() => useAsPlayers.getState().set(false));
    goTo('roll');
    expect(screen.getByTestId('replay-roll').textContent).toContain('DM only');
  });

  it("adds a call's answers one by one", async () => {
    await play([beatAt('roll-call', [0, 2], 2, { facts: { subject: 'Perception', dc: 13, results: [{ seq: 1, who: 'Orla', total: 9 }, { seq: 2, who: 'Kit', total: 17 }] } })]);
    expect(screen.getByTestId('replay-roll-call').textContent).toContain('DC 13');
    expect(screen.queryAllByTestId('replay-answer')).toHaveLength(0);
    act(() => usePlayer.getState().seek(usePlayer.getState().timeline!.frames[1]!.t));
    expect(screen.getAllByTestId('replay-answer')).toHaveLength(1);
    act(() => usePlayer.getState().seek(usePlayer.getState().timeline!.frames[2]!.t));
    expect(screen.getAllByTestId('replay-answer')).toHaveLength(2);
  });

  it('ends on the night in numbers, which any jump puts away', async () => {
    await play([
      beatAt('door', 0, 3, { facts: { rooms: [{ id: 'r1' }] } }),
      beatAt('walk', 1, 1, { tokens: ['orla'] }),
      beatAt('down', 2, 3, { tokens: ['kit'], facts: { name: 'Kit', owned: true } }),
      beatAt('down', 3, 3, { tokens: ['broom'], facts: { name: 'Broom', owned: false } }),
      beatAt('roll', 4, 2),
    ]);
    act(() => usePlayer.getState().seek(usePlayer.getState().timeline!.duration));
    expect(screen.queryByTestId('replay-end')).toBeNull();
    act(() => usePlayer.setState({ ended: true }));
    const end = screen.getByTestId('replay-end');
    expect(end.textContent).toContain('Web Gallery');
    expect(end.textContent).toContain('Keep');
    expect(screen.getAllByTestId('end-number').map((n) => n.textContent)).toEqual(['Room1', 'Door1', 'Walk1', 'Fights0', 'Rounds0', 'Roll1']);
    expect(screen.getAllByTestId('end-who').map((n) => n.textContent)).toEqual(['Went downKIKit', 'DiedBRBroom']);
    fireEvent.click(screen.getByTestId('end-again'));
    expect(screen.queryByTestId('replay-end')).toBeNull();
    expect(usePlayer.getState()).toMatchObject({ playing: true });
  });

  it('says so when nothing happened, with nothing to play', async () => {
    await play([beatAt('sitting', 0, 3)]);
    expect(screen.getByTestId('replay-caption').textContent).toBe('Nothing happened in this sitting.');
    expect((screen.getByTestId('replay-play') as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the page's controls over a full-screen card of the night", async () => {
    await play([beatAt('door', 0, 3)]);
    const session = useSessionStore.getState().session!;
    act(() =>
      useSessionStore.setState({
        session: { ...session, modules: { ...session.modules, story: { handouts: [], shown: null, titleCard: { text: 'The end', mode: 'full', shownAt: Date.now(), dismissed: [] } } } },
      } as never),
    );
    const layer = (id: string) => Number(/(?:^|\s)z-\[?(\d+)/.exec(screen.getByTestId(id).className)?.[1]);
    const card = layer('story-title-card');
    expect(card).toBe(40);
    for (const id of ['replay-title', 'replay-bar', 'replay-sheets', 'replay-strip']) expect(layer(id)).toBeGreaterThan(card);
  });

  it("draws each character's way in the colour of their ring", async () => {
    await play([
      beatAt('door', 0, 3),
      beatAt('walk', 1, 1, { tokens: ['orla'], paths: { orla: [[1, 1], [4, 1]] } }),
      beatAt('walk', 2, 1, { tokens: ['kit'], paths: { kit: [[1, 2], [4, 2]] } }),
    ]);
    const session = useSessionStore.getState().session!;
    const tokens = { orla: { ...token('Orla', 'p1'), id: 'orla', ring: '#c2410c' }, kit: { ...token('Kit', 'p2'), id: 'kit', disposition: 'friendly' } };
    act(() => {
      useSessionStore.setState({ session: { ...session, modules: { ...session.modules, tokens: { library: {}, byScene: { s1: tokens } } } } } as never);
      usePlayer.setState({ ended: true });
    });
    expect(screen.getAllByTestId('replay-route-line').map((l) => l.style.stroke)).toEqual(['rgb(194, 65, 12)', 'rgb(74, 222, 128)']);
  });

  it('offers Follow only while the watcher has the camera, and Mute keeps the setting', async () => {
    await play([beatAt('door', 0, 3)]);
    expect(screen.queryByTestId('replay-follow')).toBeNull();
    act(() => useDirector.setState({ following: false }));
    fireEvent.click(screen.getByTestId('replay-follow'));
    expect(useDirector.getState().following).toBe(true);
    fireEvent.click(screen.getByTestId('replay-mute'));
    expect(screen.getByTestId('replay-mute').getAttribute('aria-label')).toBe('Unmute');
    expect(JSON.parse(localStorage.getItem('gg.table.sound')!)).toMatchObject({ muted: true });
    fireEvent.click(screen.getByTestId('replay-mute'));
  });
});
