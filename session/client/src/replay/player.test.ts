// Session replay §5.2: the player loads a record, plays it at speed into the session store, and
// jumps to any moment of it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TokensState } from '@dnd/mechanics/tokens';
import { saveDmToken } from '../session/dmTokens';
import { useSessionStore } from '../session/store';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { useCurtain } from '../renderer/curtain/controller';
import { beatAt } from './beatFixtures';
import { usePlayer } from './player';
import { isReplaying, replaySound } from './replaying';
import { PACE } from './storyTime';
import type { RecordRow } from './timeline';

vi.mock('../session/loadSceneMap', async (original) => ({
  ...(await original<typeof import('../session/loadSceneMap')>()),
  prefetchSceneMap: vi.fn().mockResolvedValue(undefined),
}));

const DAY = 24 * 60 * 60 * 1000;
const token = `${btoa(JSON.stringify({ campaignId: 'c1', role: 'dm', exp: Date.now() + 30 * DAY })).replace(/=+$/, '')}.sig`;

/** One moment on every row. */
const BEATS = [beatAt('roll', 0, 2), beatAt('roll', 1, 2), beatAt('roll', 2, 2)];
/** From one of them to the next. */
const STEP = PACE.smaller + PACE.gap;
const END = 2 * STEP + PACE.smaller;

/** A token that moves twice. */
function rows(): RecordRow[] {
  const at = (x: number) => ({ tokens: [{ path: ['byScene', 's1', 'a', 'x'], after: x }] });
  return [
    {
      seq: 0,
      at: 10_000,
      kind: 'open',
      seat: null,
      sceneId: 's1',
      body: {
        campaignId: 'c1',
        modules: { tokens: { byScene: { s1: { a: { x: 1 } } } } },
        scenes: [{ id: 's1', name: 'Crypt', mapId: 'm1' }],
        activeSceneId: 's1',
        players: [],
      },
    },
    { seq: 1, at: 10_500, kind: 'write', seat: 'dm-1', sceneId: 's1', body: { module: 'tokens', action: 'move', role: 'dm', changes: at(2) } },
    { seq: 2, at: 11_000, kind: 'write', seat: 'dm-1', sceneId: 's1', body: { module: 'tokens', action: 'move', role: 'dm', changes: at(3) } },
  ];
}

const x = (): number | undefined =>
  (useSessionStore.getState().session?.modules.tokens as TokensState | undefined)?.byScene.s1?.a?.x;

beforeEach(async () => {
  localStorage.clear();
  saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, token);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ session: { id: 'sess', campaignId: 'c1', createdAt: 0, active: false }, rows: rows(), beats: BEATS }))),
  );
  await usePlayer.getState().load('sess');
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
});

afterEach(() => {
  usePlayer.getState().unload();
  usePlayer.getState().setSpeed(1);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the replay player', () => {
  it('loads paused on the first frame, as a DM seat that is replaying', () => {
    expect(usePlayer.getState()).toMatchObject({ status: 'ready', index: 0, t: 0, playing: false });
    expect(usePlayer.getState().timeline!.duration).toBe(END);
    expect(isReplaying()).toBe(true);
    expect(useSessionStore.getState().token).toBe(token);
    expect(useSessionStore.getState().you?.role).toBe('dm');
    expect(x()).toBe(1);
  });

  it('plays each row as its time passes and stops at the end', () => {
    usePlayer.getState().play();
    vi.advanceTimersByTime(STEP + 100);
    expect(usePlayer.getState().index).toBe(1);
    expect(x()).toBe(2);
    vi.advanceTimersByTime(STEP);
    expect(usePlayer.getState()).toMatchObject({ index: 2, playing: true });
    vi.advanceTimersByTime(PACE.smaller);
    expect(usePlayer.getState()).toMatchObject({ index: 2, t: END, playing: false, ended: true });
    expect(x()).toBe(3);
  });

  it('takes half as long at 2×', () => {
    usePlayer.getState().setSpeed(2);
    usePlayer.getState().play();
    vi.advanceTimersByTime(STEP / 2 + 50);
    expect(usePlayer.getState().index).toBe(1);
    vi.advanceTimersByTime(END / 2);
    expect(usePlayer.getState()).toMatchObject({ index: 2, playing: false });
  });

  it('a jump back lands on the earlier frame', () => {
    usePlayer.getState().play();
    vi.advanceTimersByTime(END + 100);
    expect(x()).toBe(3);
    expect(usePlayer.getState().ended).toBe(true);
    usePlayer.getState().seek(STEP + 100);
    expect(usePlayer.getState()).toMatchObject({ index: 1, t: STEP + 100, ended: false });
    expect(x()).toBe(2);
    usePlayer.getState().seek(0);
    expect(x()).toBe(1);
  });

  it("writes a seat's line at its row's time, and a jump back before it takes the line away", async () => {
    const seated = [
      ...rows(),
      { seq: 3, at: 11_500, kind: 'seat', seat: 'p-1', sceneId: null, body: { identityId: 'p-1', name: 'Pia', role: 'player', event: 'join' } },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ session: { id: 'sess', campaignId: 'c1', createdAt: 0, active: false }, rows: seated, beats: BEATS }))),
    );
    await usePlayer.getState().load('sess');
    usePlayer.getState().play();
    vi.advanceTimersByTime(END + 100);
    expect(usePlayer.getState().index).toBe(3);
    expect(useSessionStore.getState().presence).toEqual([{ id: 'p-1:3', at: 11_500, name: 'Pia', kind: 'joined' }]);
    usePlayer.getState().seek(END - 100);
    expect(useSessionStore.getState().presence).toEqual([]);
  });

  it('opens on the table start, and plays across a pause without waiting for it', async () => {
    const table = (seq: number, at: number, action: string, change: Record<string, boolean>) => ({
      seq,
      at,
      kind: 'write',
      seat: null,
      sceneId: 's1',
      body: { module: 'table', action, role: null, changes: { table: Object.entries(change).map(([k, v]) => ({ path: [k], after: v })) } },
    });
    const moveTo = (seq: number, at: number, value: number) => ({ ...rows()[1]!, seq, at, body: { ...(rows()[1]!.body as object), changes: { tokens: [{ path: ['byScene', 's1', 'a', 'x'], after: value }] } } });
    const [first] = rows();
    const body = first!.body as { modules: Record<string, unknown> };
    const night = [
      { ...first!, body: { ...body, modules: { ...body.modules, table: { paused: false, started: true } } } },
      table(1, 10_100, 'sync', { started: false }),
      moveTo(2, 60_000, 7),
      table(3, 600_000, 'start', { started: true }),
      moveTo(4, 600_500, 8),
      table(5, 601_000, 'pause', { paused: true }),
      moveTo(6, 900_000, 9),
      table(7, 1_200_000, 'pause', { paused: false }),
      moveTo(8, 1_200_400, 10),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ session: { id: 'sess', campaignId: 'c1', createdAt: 0, active: false }, rows: night, beats: [beatAt('roll', 3, 2), beatAt('roll', 4, 2), beatAt('roll', 8, 2)] }))),
    );
    await usePlayer.getState().load('sess');
    // The DM's setup is already on the table, and nothing before the start is shown.
    expect(usePlayer.getState()).toMatchObject({ status: 'ready', index: 3, t: 0 });
    expect(x()).toBe(7);
    expect(usePlayer.getState().timeline!.duration).toBe(END);
    usePlayer.getState().play();
    vi.advanceTimersByTime(STEP + PACE.smaller + 50);
    // Past the pause in the same breath: the move made while paused, then the resume.
    expect(usePlayer.getState().index).toBe(7);
    expect(x()).toBe(9);
    vi.advanceTimersByTime(PACE.gap + PACE.smaller);
    expect(usePlayer.getState()).toMatchObject({ index: 8, t: END, playing: false });
    expect(x()).toBe(10);
    // Play at the end starts again from the table start, not from the setup.
    usePlayer.getState().play();
    expect(usePlayer.getState().index).toBe(3);
    expect(x()).toBe(7);
  });

  it('waits for the scene-change clouds before going on', () => {
    usePlayer.getState().play();
    useCurtain.setState({ phase: 'shut' });
    vi.advanceTimersByTime(10_000);
    expect(usePlayer.getState()).toMatchObject({ index: 0, t: 0, playing: true });
    useCurtain.setState({ phase: 'idle' });
    vi.advanceTimersByTime(STEP + 100);
    expect(usePlayer.getState().index).toBe(1);
  });

  it("other eyes tell the night again from the same row: a secret takes time through the DM's only", async () => {
    const secret = [beatAt('roll', 0, 2), beatAt('roll', 1, 2, { secret: true }), beatAt('roll', 2, 2)];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ session: { id: 'sess', campaignId: 'c1', createdAt: 0, active: false }, rows: rows(), beats: secret }))),
    );
    await usePlayer.getState().load('sess');
    expect(usePlayer.getState().timeline!.duration).toBe(STEP + PACE.smaller);
    usePlayer.getState().seek(STEP);
    expect(usePlayer.getState().index).toBe(2);
    useAsPlayers.getState().set(false);
    expect(usePlayer.getState()).toMatchObject({ index: 2, t: 2 * STEP });
    expect(usePlayer.getState().timeline!.duration).toBe(END);
    useAsPlayers.getState().set(true);
    expect(usePlayer.getState().timeline!.duration).toBe(STEP + PACE.smaller);
  });

  it('says to the sound when it stands still, when cues may play, and when it jumped', () => {
    expect(replaySound()).toMatchObject({ on: true, paused: true, cues: false });
    usePlayer.getState().play();
    expect(replaySound()).toMatchObject({ paused: false, cues: true });
    const before = replaySound().seeks;
    usePlayer.getState().seek(STEP);
    expect(replaySound()).toMatchObject({ paused: false, cues: true, seeks: before + 1 });
    usePlayer.getState().setSpeed(4);
    expect(replaySound()).toMatchObject({ paused: false, cues: false });
    usePlayer.getState().pause();
    expect(replaySound().paused).toBe(true);
  });

  it('a sitting with no moment stands as it was, with nothing to play', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ session: { id: 'sess', campaignId: 'c1', createdAt: 0, active: false }, rows: rows(), beats: [beatAt('sitting', 0, 3)] }))),
    );
    await usePlayer.getState().load('sess');
    expect(usePlayer.getState()).toMatchObject({ index: 2, t: 0 });
    usePlayer.getState().play();
    expect(usePlayer.getState()).toMatchObject({ playing: false, ended: false });
  });

  describe("the DM's edits", () => {
    const SITTING = { n: 1, firstSeq: 0, lastSeq: 2, firstAt: 10_000, lastAt: 11_000, playedMs: 1000 };
    const put = vi.fn();
    const open = async (more: object = {}) => {
      put.mockClear();
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
          if (init?.method === 'PUT') put(url, JSON.parse(init.body as string));
          return new Response(JSON.stringify({ session: { id: 'sess', campaignId: 'c1', createdAt: 0, active: false }, rows: rows(), beats: BEATS, sittings: [SITTING], ...more }));
        }),
      );
      await usePlayer.getState().load('sess');
    };
    const spans = () => usePlayer.getState().timeline!.spans.map((s) => s.beat.id);

    it('come with the record: a hidden beat takes no time and is not counted, a card holds', async () => {
      await open({ edits: { 0: { beats: { '1': { hidden: true } }, cards: [{ id: 'card-a', afterSeq: 1, text: 'Dust.' }] } } });
      expect(spans()).toEqual(['0', 'card-a', '2']);
      expect(usePlayer.getState().beats.map((b) => b.id)).toEqual(['0', 'card-a', '2']);
      expect(usePlayer.getState().recorded).toHaveLength(3);
      expect(usePlayer.getState().timeline!.duration).toBe(2 * PACE.smaller + PACE.cardMin + 2 * PACE.gap);
    });

    it('are told at once, keep the moment on screen, and are saved together a moment later', async () => {
      await open();
      usePlayer.getState().seek(STEP);
      expect(x()).toBe(2);
      usePlayer.getState().edit({ beats: { '0': { hidden: true } }, cards: [] });
      expect(usePlayer.getState()).toMatchObject({ index: 1, t: 0 });
      expect(x()).toBe(2);
      vi.useRealTimers();
      usePlayer.getState().edit({ title: 'Into the crypt', beats: { '0': { hidden: true } }, cards: [] });
      expect(put).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1), { timeout: 3000 });
      expect(put.mock.calls[0]).toEqual(['http://localhost:5620/api/sessions/sess/record/edits/1', { title: 'Into the crypt', beats: { '0': { hidden: true } }, cards: [] }]);
    });

    it('cut the ends off: the night starts on the table as it stood there', async () => {
      await open();
      usePlayer.getState().edit({ trim: { firstSeq: 1 }, beats: {}, cards: [] });
      expect(spans()).toEqual(['1', '2']);
      usePlayer.getState().seek(0);
      expect(x()).toBe(2);
      usePlayer.getState().edit({ trim: { firstSeq: 1, lastSeq: 1 }, beats: {}, cards: [] });
      expect(usePlayer.getState().timeline!.rows).toHaveLength(2);
      usePlayer.getState().edit({ beats: {}, cards: [] });
      expect(spans()).toEqual(['0', '1', '2']);
    });
  });

  it('leaving puts the live table back', () => {
    usePlayer.getState().unload();
    expect(isReplaying()).toBe(false);
    expect(useSessionStore.getState().session).toBeNull();
    expect(useSessionStore.getState().token).toBeNull();
  });
});

describe('loading', () => {
  it('says when no DM pass this browser holds is let in, and when the session has no record', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'no such session' }), { status: 404 })));
    await usePlayer.getState().load('other');
    expect(usePlayer.getState().status).toBe('not-yours');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'no record for this session' }), { status: 404 })));
    await usePlayer.getState().load('empty');
    expect(usePlayer.getState().status).toBe('no-record');
  });
});
