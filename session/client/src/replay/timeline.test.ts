// Session replay §5.1: one frame per row, the frames the live table was sent, and playback time.
import { beforeEach, describe, expect, it } from 'vitest';
import type { MarkEvent } from '@dnd/core/src/shared/protocol';
import { replayModules, type OpenBody, type WriteBody } from '@dnd/mechanics/record';
import { useSessionStore } from '../session/store';
import { beatAt } from './beatFixtures';
import { PACE } from './storyTime';
import { REPLAY_SEAT, buildTimeline, inPlay, type RecordRow } from './timeline';

const MIN = 60_000;
const ANN = { identityId: 'dm-1', name: 'Ann', role: 'dm' as const, connected: true };
const SCENES = [
  { id: 's1', name: 'Crypt', mapId: 'm1' },
  { id: 's2', name: 'Cave', mapId: 'm2' },
];

const open = (at: number, modules: Record<string, unknown>, kind = 'open'): Omit<RecordRow, 'seq'> => ({
  at,
  kind,
  seat: null,
  sceneId: 's1',
  body: { campaignId: 'c1', modules, scenes: SCENES, activeSceneId: 's1', players: [ANN] } satisfies OpenBody,
});
const write = (at: number, changes: WriteBody['changes']): Omit<RecordRow, 'seq'> => ({
  at,
  kind: 'write',
  seat: 'dm-1',
  sceneId: 's1',
  body: { module: Object.keys(changes)[0]!, action: 'x', role: 'dm', changes } satisfies WriteBody,
});
const template: MarkEvent = { id: 'mk-1', from: 'dm-1', at: 0, sceneId: 's1', ttlMs: 0, mark: { kind: 'template', shape: 'circle', origin: { x: 1, y: 1 }, size: 2 } };

function record(): RecordRow[] {
  const rows: Omit<RecordRow, 'seq'>[] = [
    open(1_000, { tokens: { byScene: { s1: { a: { x: 1 } } } }, fog: { on: false }, rolls: { log: ['r1', 'r2'] } }),
    write(1_500, { tokens: [{ path: ['byScene', 's1', 'a', 'x'], after: 2 }] }),
    write(1_700, { rolls: [{ path: ['log'], drop: 1, add: ['r3'] }] }),
    { at: 1_800, kind: 'seat', seat: 'p-1', sceneId: null, body: { identityId: 'p-1', name: 'Pim', role: 'player', event: 'join' } },
    { at: 2_000, kind: 'mark', seat: 'dm-1', sceneId: 's1', body: template },
    // Ten minutes of nobody doing anything.
    write(2_000 + 10 * MIN, { fog: [{ path: ['on'], after: true }] }),
    { at: 2_100 + 10 * MIN, kind: 'scene', seat: 'dm-1', sceneId: 's2', body: { sceneId: 's2', mapId: 'm2b' } },
    { at: 2_200 + 10 * MIN, kind: 'seat', seat: 'p-1', sceneId: null, body: { identityId: 'p-1', name: 'Pim', role: 'player', event: 'leave' } },
    write(2_300 + 10 * MIN, { tokens: [{ path: ['byScene', 's1', 'a', 'x'], after: 3 }] }),
  ];
  return rows.map((row, seq) => ({ ...row, seq }));
}

const asStored = (rows: RecordRow[]) => rows.map((r) => ({ kind: r.kind, body: JSON.stringify(r.body) }));

/** The table slice a new session's open row carries: the last session's, still started. */
const TABLE = { paused: false, movementLocked: false, started: true, playersMakePcs: true, lobbyShowsScene: false, ready: {} };
const tableWrite = (at: number, action: string, after: { started?: boolean; paused?: boolean }): Omit<RecordRow, 'seq'> => ({
  at,
  kind: 'write',
  seat: action === 'sync' ? null : 'dm-1',
  sceneId: 's1',
  body: {
    module: 'table',
    action,
    role: action === 'sync' ? null : 'dm',
    changes: { table: Object.entries(after).map(([key, value]) => ({ path: [key], after: value })) },
  } satisfies WriteBody,
});
const move = (at: number, x: number) => write(at, { tokens: [{ path: ['byScene', 's1', 'a', 'x'], after: x }] });
const played = (rows: Omit<RecordRow, 'seq'>[]): RecordRow[] => rows.map((row, seq) => ({ ...row, seq }));

/**
 * A night as the live table records it (the real record of 2026-12-01 has this shape): the open
 * row holds the last session's table slice, the DM sets up, the session loads and its row says
 * lobby, the DM sets up more, starts, plays, goes back to the lobby, starts again.
 */
function night(): RecordRow[] {
  return played([
    open(0, { table: TABLE, tokens: { byScene: { s1: { a: { x: 1 } } } } }),
    move(0, 2),
    tableWrite(6_900, 'sync', { started: false }),
    write(22_000, { fog: [{ path: ['byScene'], after: { s1: { on: true } } }] }),
    move(15 * MIN, 3),
    tableWrite(30 * MIN, 'start', { started: true }),
    move(30 * MIN + 1_000, 4),
    tableWrite(30 * MIN + 3_000, 'start', { started: false }),
    move(35 * MIN, 5),
    tableWrite(40 * MIN, 'start', { started: true }),
    move(40 * MIN + 500, 6),
  ]);
}

beforeEach(() => {
  useSessionStore.setState({ session: null, you: null, presence: [] });
});

describe('buildTimeline', () => {
  it('ends on the modules the record rebuilds', () => {
    const rows = record();
    const timeline = buildTimeline('sess', 'c1', rows);
    expect(timeline.frames).toHaveLength(rows.length);
    expect(timeline.frames.at(-1)!.modules).toEqual(replayModules(asStored(rows)));
  });

  it('stepping from the first snapshot lands where the last snapshot alone does', () => {
    const rows = record();
    const timeline = buildTimeline('sess', 'c1', rows);
    const apply = useSessionStore.getState().applyServerMessage;
    apply(timeline.snapshot(0));
    for (let i = 1; i < rows.length; i++) for (const msg of timeline.step(i)) apply(msg);
    const stepped = useSessionStore.getState().session;

    useSessionStore.setState({ session: null, you: null });
    apply(timeline.snapshot(rows.length - 1));
    expect(stepped).toEqual(useSessionStore.getState().session);
    expect(useSessionStore.getState().you).toEqual(REPLAY_SEAT);
    expect(stepped!.activeSceneId).toBe('s2');
    expect(stepped!.scenes.find((s) => s.id === 's2')!.mapId).toBe('m2b');
    expect(stepped!.players.find((p) => p.identityId === 'p-1')!.connected).toBe(false);
  });

  it('gives each row its moment, and a ten-minute wait none', () => {
    // A roll on row 2, a door on row 5; nothing else happened.
    const timeline = buildTimeline('sess', 'c1', record(), [beatAt('roll', 2, 2), beatAt('door', 5, 3)]);
    const { smaller, chapter, gap } = PACE;
    const door = smaller + gap;
    expect(timeline.frames.map((f) => f.t)).toEqual([0, 0, 0, smaller, smaller, door, door + chapter, door + chapter, door + chapter]);
    expect(timeline.duration).toBe(door + chapter);
    expect(timeline.indexAt(0)).toBe(2);
    expect(timeline.indexAt(smaller - 1)).toBe(2);
    expect(timeline.indexAt(timeline.duration + 1)).toBe(timeline.frames.length - 1);
  });

  it('starts at the table start and leaves every minute of lobby out', () => {
    const rows = night();
    const timeline = buildTimeline('sess', 'c1', rows, [beatAt('sitting', 0, 3), beatAt('roll', 6, 2), beatAt('roll', 10, 2)]);
    // Everything up to the start plays in no time, and the playhead's 0 is the start itself.
    expect(timeline.frames.slice(0, 6).map((f) => f.t)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(timeline.indexAt(0)).toBe(5);
    expect(timeline.frames.map((_, i) => (inPlay(timeline, i) ? i : -1)).filter((i) => i >= 0)).toEqual([5, 6, 9, 10]);
    // The evening's opening is held on the start itself; the lobby takes none of the time.
    const { chapter, smaller, gap } = PACE;
    const [first, held] = [chapter + gap, chapter + gap + smaller];
    expect(timeline.frames.slice(5).map((f) => f.t)).toEqual([0, first, held, held, held, held + gap]);
    expect(timeline.indexAt(held)).toBe(9);
    expect(timeline.duration).toBe(held + gap + smaller);
    // What was set up in the lobby is on the table when play starts, and at the end.
    expect(timeline.frames[5]!.modules.fog).toEqual({ byScene: { s1: { on: true } } });
    expect(timeline.frames.at(-1)!.modules).toEqual(replayModules(asStored(rows)));
  });

  it('cuts paused time: no frame and no wait while the table is paused', () => {
    const rows = played([
      open(0, { table: TABLE, tokens: { byScene: { s1: { a: { x: 1 } } } } }),
      move(1_000, 2),
      tableWrite(1_500, 'pause', { paused: true }),
      move(1_600, 3),
      move(20 * MIN, 4),
      tableWrite(25 * MIN, 'pause', { paused: false }),
      move(25 * MIN + 700, 5),
    ]);
    const timeline = buildTimeline('sess', 'c1', rows, [beatAt('roll', 1, 2), beatAt('roll', 6, 2)]);
    const { smaller, gap } = PACE;
    expect(timeline.frames.map((f) => f.t)).toEqual([0, 0, smaller, smaller, smaller, smaller, smaller + gap]);
    expect(timeline.duration).toBe(2 * smaller + gap);
    // A jump to where the pause began lands where it ended, with the moves made during it.
    expect(timeline.indexAt(smaller)).toBe(5);
    expect(timeline.frames[5]!.modules.tokens).toEqual({ byScene: { s1: { a: { x: 4 } } } });
  });

  it('plays every row of a record made before the lobby and the pause were recorded', () => {
    // No table slice at all, and one from before the lobby pass (no `started`).
    for (const modules of [{ tokens: {} }, { tokens: {}, table: { paused: false, movementLocked: false } }]) {
      const rows = played([open(0, modules), move(1_000, 2), move(1_500, 3)]);
      const timeline = buildTimeline('sess', 'c1', rows, [beatAt('roll', 0, 2), beatAt('roll', 1, 2), beatAt('roll', 2, 2)]);
      const step = PACE.smaller + PACE.gap;
      expect(timeline.frames.map((f) => f.t)).toEqual([0, step, 2 * step]);
      expect(timeline.indexAt(0)).toBe(0);
    }
  });

  it('a record that never left the lobby holds still on its last frame', () => {
    const rows = played([open(0, { table: TABLE, tokens: {} }), tableWrite(5_000, 'sync', { started: false }), move(9_000, 2)]);
    const timeline = buildTimeline('sess', 'c1', rows);
    expect(timeline.duration).toBe(0);
    expect(timeline.indexAt(0)).toBe(2);
  });

  it('a sync row mid-record replaces every module and goes out as a snapshot', () => {
    const rows = record();
    rows.splice(3, 0, { seq: 0, ...open(1_750, { tokens: { byScene: {} } }, 'sync') });
    rows.forEach((row, seq) => (row.seq = seq));
    const timeline = buildTimeline('sess', 'c1', rows);
    expect(timeline.frames[3]!.modules).toEqual({ tokens: { byScene: {} } });
    expect(timeline.step(3).map((m) => m.type)).toEqual(['session-state']);
    expect(timeline.frames.at(-1)!.modules).toEqual(replayModules(asStored(rows)));
  });

  it('plays one sitting: the rows before it are already on the table and the ones after are left out', () => {
    const rows = played([open(0, { tokens: { byScene: { s1: { a: { x: 1 } } } } }), move(1_000, 2), move(500 * MIN, 3), move(500 * MIN + 700, 4), move(900 * MIN, 5)]);
    const timeline = buildTimeline('sess', 'c1', rows, [beatAt('sitting', 2, 3), beatAt('roll', 3, 2)], { firstSeq: 2, lastSeq: 3 });
    expect(timeline.rows).toHaveLength(4);
    expect(timeline.first).toBe(2);
    expect(timeline.frames.map((f) => f.t)).toEqual([0, 0, 0, PACE.chapter + PACE.gap]);
    expect(timeline.frames.map((_, i) => inPlay(timeline, i))).toEqual([false, false, true, true]);
    expect(timeline.indexAt(0)).toBe(2);
    expect(timeline.frames[2]!.modules.tokens).toEqual({ byScene: { s1: { a: { x: 3 } } } });
  });

  it('names what each row sent, and the templates still standing', () => {
    const timeline = buildTimeline('sess', 'c1', record());
    expect(timeline.step(1)).toEqual([
      { type: 'state-update', module: 'tokens', state: timeline.frames[1]!.modules.tokens, sceneId: 's1' },
    ]);
    expect(timeline.step(3)[0]!.type).toBe('player-joined');
    expect(timeline.step(4)).toEqual([{ type: 'mark', event: template }]);
    expect(timeline.step(6)).toEqual([{ type: 'scene-changed', sceneId: 's2', mapId: 'm2b' }]);
    expect(timeline.standing(3)).toEqual([]);
    expect(timeline.standing(4)).toEqual([{ type: 'mark', event: template }]);
  });
});
