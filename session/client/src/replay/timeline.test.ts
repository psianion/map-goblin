// Session replay §5.1: one frame per row, the frames the live table was sent, and playback time.
import { beforeEach, describe, expect, it } from 'vitest';
import type { MarkEvent } from '@dnd/core/src/shared/protocol';
import { replayModules, type OpenBody, type WriteBody } from '@dnd/mechanics/record';
import { useSessionStore } from '../session/store';
import { IDLE_CAP_MS, REPLAY_SEAT, buildTimeline, landmarks, type RecordRow } from './timeline';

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

  it('keeps real gaps and plays a ten-minute one as two seconds', () => {
    const timeline = buildTimeline('sess', 'c1', record());
    const t = timeline.frames.map((f) => f.t);
    expect(t.slice(0, 5)).toEqual([0, 500, 700, 800, 1_000]);
    expect(t[5]! - t[4]!).toBe(IDLE_CAP_MS);
    expect(timeline.duration).toBe(1_000 + IDLE_CAP_MS + 300);
    expect(timeline.indexAt(0)).toBe(0);
    expect(timeline.indexAt(750)).toBe(2);
    expect(timeline.indexAt(timeline.duration + 1)).toBe(timeline.frames.length - 1);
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

  it('marks a scene change, a handout or title card shown, and a fight starting or ending', () => {
    const rows = record();
    rows.splice(
      2,
      0,
      { seq: 0, ...write(1_600, { story: [{ path: ['shown'], after: { handoutId: 'h1', shownAt: 5 } }] }) },
      { seq: 0, ...write(1_650, { initiative: [{ path: ['status'], after: 'running' }] }) },
      { seq: 0, ...write(1_660, { initiative: [{ path: ['round'], after: 2 }] }) },
      { seq: 0, ...write(1_670, { initiative: [{ path: ['status'], after: 'idle' }] }) },
    );
    rows.forEach((row, seq) => (row.seq = seq));
    const timeline = buildTimeline('sess', 'c1', rows);
    expect(landmarks(timeline).map((i) => rows[i]!.at)).toEqual([1_600, 1_650, 1_670, 2_100 + 10 * MIN]);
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
