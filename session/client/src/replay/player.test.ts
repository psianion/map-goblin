// Session replay §5.2: the player loads a record, plays it at speed into the session store, and
// jumps to any moment of it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TokensState } from '@dnd/mechanics/tokens';
import { saveDmToken } from '../session/dmTokens';
import { useSessionStore } from '../session/store';
import { usePlayer } from './player';
import { isReplaying } from './replaying';
import type { RecordRow } from './timeline';

vi.mock('../session/loadSceneMap', async (original) => ({
  ...(await original<typeof import('../session/loadSceneMap')>()),
  prefetchSceneMap: vi.fn().mockResolvedValue(undefined),
}));

const DAY = 24 * 60 * 60 * 1000;
const token = `${btoa(JSON.stringify({ campaignId: 'c1', role: 'dm', exp: Date.now() + 30 * DAY })).replace(/=+$/, '')}.sig`;

/** A token that moves at 500 ms and again at 1000 ms. */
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
    vi.fn(async () => new Response(JSON.stringify({ session: { id: 'sess', campaignId: 'c1', createdAt: 0, active: false }, rows: rows() }))),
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
    expect(usePlayer.getState().timeline!.duration).toBe(1000);
    expect(isReplaying()).toBe(true);
    expect(useSessionStore.getState().token).toBe(token);
    expect(useSessionStore.getState().you?.role).toBe('dm');
    expect(x()).toBe(1);
  });

  it('plays each row as its time passes and stops at the end', () => {
    usePlayer.getState().play();
    vi.advanceTimersByTime(600);
    expect(usePlayer.getState().index).toBe(1);
    expect(x()).toBe(2);
    vi.advanceTimersByTime(600);
    expect(usePlayer.getState()).toMatchObject({ index: 2, t: 1000, playing: false });
    expect(x()).toBe(3);
  });

  it('takes half as long at 2×', () => {
    usePlayer.getState().setSpeed(2);
    usePlayer.getState().play();
    vi.advanceTimersByTime(300);
    expect(usePlayer.getState().index).toBe(1);
    vi.advanceTimersByTime(300);
    expect(usePlayer.getState()).toMatchObject({ index: 2, playing: false });
  });

  it('a jump back lands on the earlier frame', () => {
    usePlayer.getState().play();
    vi.advanceTimersByTime(1200);
    expect(x()).toBe(3);
    usePlayer.getState().seek(700);
    expect(usePlayer.getState()).toMatchObject({ index: 1, t: 700 });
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
      vi.fn(async () => new Response(JSON.stringify({ session: { id: 'sess', campaignId: 'c1', createdAt: 0, active: false }, rows: seated }))),
    );
    await usePlayer.getState().load('sess');
    usePlayer.getState().play();
    vi.advanceTimersByTime(1600);
    expect(usePlayer.getState().index).toBe(3);
    expect(useSessionStore.getState().presence).toEqual([{ id: 'p-1:3', at: 11_500, name: 'Pia', kind: 'joined' }]);
    usePlayer.getState().seek(1200);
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
      vi.fn(async () => new Response(JSON.stringify({ session: { id: 'sess', campaignId: 'c1', createdAt: 0, active: false }, rows: night }))),
    );
    await usePlayer.getState().load('sess');
    // The DM's setup is already on the table, and nothing before the start is shown.
    expect(usePlayer.getState()).toMatchObject({ status: 'ready', index: 3, t: 0 });
    expect(x()).toBe(7);
    expect(usePlayer.getState().timeline!.duration).toBe(1_400);
    usePlayer.getState().play();
    vi.advanceTimersByTime(1_050);
    // Past the pause (at 1000) in the same breath: the move made while paused, then the resume.
    expect(usePlayer.getState().index).toBe(7);
    expect(x()).toBe(9);
    vi.advanceTimersByTime(500);
    expect(usePlayer.getState()).toMatchObject({ index: 8, t: 1_400, playing: false });
    expect(x()).toBe(10);
    // Play at the end starts again from the table start, not from the setup.
    usePlayer.getState().play();
    expect(usePlayer.getState().index).toBe(3);
    expect(x()).toBe(7);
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
