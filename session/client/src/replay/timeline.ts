// Session replay (plan §5.1): a recorded session as frames, one per row, and the server frames
// the live table would have been sent for each. Pure: the player (`player.ts`) times them and
// hands them to the session store, the same door the live socket uses. Everything is recorded;
// the DM's setup, the lobby and every pause are left out here, as rows that take no time.

import { PROTOCOL_VERSION } from '@dnd/core/src/shared/protocol';
import type { MarkEvent, PlayerInfo, ServerMessage, SessionState } from '@dnd/core/src/shared/protocol';
import { applyForward, type OpenBody, type SceneBody, type SeatBody, type WriteBody } from '@dnd/mechanics/record';
import type { Beat } from '@dnd/mechanics/record/beats';
import { travels } from './shot';
import { storyTimes, type Cue, type Span } from './storyTime';

/** One row of `GET /api/sessions/:id/record`, its body parsed. */
export interface RecordRow {
  seq: number;
  at: number;
  kind: string;
  seat: string | null;
  sceneId: string | null;
  body: unknown;
}

/** The table after one row. Module states share structure with the frame before. */
export interface Frame {
  /** Playback ms, by the story's own time (`storyTime.ts`), from the first row in play. */
  t: number;
  modules: Record<string, unknown>;
  scenes: SessionState['scenes'];
  activeSceneId: string | null;
  players: PlayerInfo[];
}

/** The seat a replay is watched from: a DM's, so every module arrives as the DM saw it. */
export const REPLAY_SEAT: PlayerInfo = { identityId: 'replay', name: 'Replay', role: 'dm', connected: true };

export interface Timeline {
  rows: readonly RecordRow[];
  /** The sitting's first row; the ones before it take no time. */
  first: number;
  frames: readonly Frame[];
  /** Per frame: whether the table was in play after that row (see {@link inPlay}). */
  playing: readonly boolean[];
  /** Up to the end of the last hold. */
  duration: number;
  /** The moments being told, and when. */
  spans: readonly Span[];
  /** What the caption line and the roll card show, and when. */
  cues: readonly Cue[];
  /** The same night, telling these moments. */
  retold(beats: readonly Beat[]): Timeline;
  /** What the live table was sent for row `i`. */
  step(i: number): ServerMessage[];
  /** One `session-state` holding frame `i` whole. */
  snapshot(i: number): ServerMessage;
  /** The templates standing after row `i`, as the marks that put them there. */
  standing(i: number): ServerMessage[];
  /** The last row at or before playback time `t`. */
  indexAt(t: number): number;
}

/** A frame before it has its time. */
type Table = Omit<Frame, 't'>;

const EMPTY: Table = { modules: {}, scenes: [], activeSceneId: null, players: [] };

function next(prev: Table, row: RecordRow): Table {
  switch (row.kind) {
    case 'open':
    case 'sync': {
      const body = row.body as OpenBody;
      return { modules: { ...body.modules }, scenes: body.scenes, activeSceneId: body.activeSceneId, players: [...body.players] };
    }
    case 'write': {
      const modules = { ...prev.modules };
      for (const [name, changes] of Object.entries((row.body as WriteBody).changes)) {
        modules[name] = applyForward(modules[name], changes);
      }
      return { ...prev, modules };
    }
    case 'scene': {
      const { sceneId, mapId } = row.body as SceneBody;
      const known = prev.scenes.some((s) => s.id === sceneId);
      // A scene made after the record began has no name in it.
      const scenes = known
        ? prev.scenes.map((s) => (s.id === sceneId ? { ...s, mapId } : s))
        : [...prev.scenes, { id: sceneId, name: '', mapId }];
      return { ...prev, scenes, activeSceneId: sceneId };
    }
    case 'seat': {
      const player = seatPlayer(row.body as SeatBody);
      const known = prev.players.some((p) => p.identityId === player.identityId);
      const players = known ? prev.players.map((p) => (p.identityId === player.identityId ? player : p)) : [...prev.players, player];
      return { ...prev, players };
    }
    default:
      return { ...prev };
  }
}

const seatPlayer = (body: SeatBody): PlayerInfo => ({
  identityId: body.identityId,
  name: body.name,
  role: body.role === 'dm' ? 'dm' : 'player',
  connected: body.event === 'join',
});

type TableSlice = { started?: boolean; paused?: boolean } | undefined;

/**
 * Whether the table is in play: started (out of the lobby) and not paused. A record made before
 * the lobby or the pause existed has no such field, and was always in play.
 */
const tableInPlay = (modules: Record<string, unknown>): boolean => {
  const table = modules.table as TableSlice;
  return table?.started !== false && table?.paused !== true;
};

/**
 * Per frame, in play or not. The open row carries the table slice as the last session left it:
 * the server sets it from the session's own row (`table.sync`) only when the session loads, a
 * moment later. So every frame before the record's first `table.sync` takes the state that sync
 * says, which is what the session's row held all along.
 */
function playingOf(rows: readonly RecordRow[], frames: readonly Table[]): boolean[] {
  const playing = frames.map((f) => tableInPlay(f.modules));
  const sync = rows.findIndex((r) => r.kind === 'write' && (r.body as WriteBody).module === 'table' && (r.body as WriteBody).action === 'sync');
  for (let i = 0; i < sync; i++) playing[i] = playing[sync]!;
  return playing;
}

/** Whether frame `i` is played: rows out of play take no time and are never stopped on. */
export const inPlay = (timeline: Timeline, i: number): boolean => timeline.playing[i] ?? false;

/**
 * `beats` are the moments to tell: every row's time comes from them, and without any the night
 * takes no time. `sitting` is the evening to play, the whole record without one: the rows before it are the
 * table as it stood when the evening began, and the rows after it are left out.
 */
export function buildTimeline(
  sessionId: string,
  campaignId: string,
  record: readonly RecordRow[],
  beats: readonly Beat[] = [],
  sitting?: { firstSeq: number; lastSeq: number },
): Timeline {
  const rows = sitting ? record.filter((r) => r.seq <= sitting.lastSeq) : record;
  const first = sitting ? Math.max(rows.findIndex((r) => r.seq >= sitting.firstSeq), 0) : 0;
  const frames: Table[] = [];
  let prev = EMPTY;
  for (let i = 0; i < rows.length; i++) {
    prev = next(prev, rows[i]!);
    frames.push(prev);
  }
  // Playback time counts only the moments in play: the setup, the lobby and every pause take no
  // time, and the first row in play is time 0.
  const playing = playingOf(rows, frames).map((on, i) => on && i >= first);

  const snapshot = (i: number): ServerMessage => {
    const f = frames[i]!;
    const state: SessionState = {
      protocolVersion: PROTOCOL_VERSION,
      sessionId,
      campaignId,
      activeSceneId: f.activeSceneId,
      scenes: f.scenes,
      players: f.players,
      modules: f.modules,
    };
    return { type: 'session-state', state, you: REPLAY_SEAT };
  };

  const step = (i: number): ServerMessage[] => {
    const row = rows[i]!;
    const f = frames[i]!;
    switch (row.kind) {
      case 'open':
      case 'sync':
        return [snapshot(i)];
      case 'write':
        // Tagged with the scene the write was on, as the registry tags a live frame.
        return Object.keys((row.body as WriteBody).changes).map(
          (module) =>
            ({ type: 'state-update', module, state: f.modules[module], ...(row.sceneId ? { sceneId: row.sceneId } : {}) }) as ServerMessage,
        );
      case 'scene': {
        const { sceneId, mapId } = row.body as SceneBody;
        // A scene the table did not know yet came with a fresh scene list, which is a snapshot.
        if (!frames[i - 1]?.scenes.some((s) => s.id === sceneId)) return [snapshot(i)];
        return [{ type: 'scene-changed', sceneId, mapId }];
      }
      case 'seat': {
        const player = seatPlayer(row.body as SeatBody);
        return [{ type: player.connected ? 'player-joined' : 'player-left', player }];
      }
      case 'mark':
        return [{ type: 'mark', event: row.body as MarkEvent }];
      default:
        return [];
    }
  };

  const standing = (i: number): ServerMessage[] => {
    const up = new Map<string, MarkEvent>();
    for (let j = 0; j <= i; j++) {
      if (rows[j]!.kind !== 'mark') continue;
      const event = rows[j]!.body as MarkEvent;
      if (event.mark.kind === 'template') up.set(event.id, event);
      else if (event.mark.kind === 'clear') {
        // `CLEAR_TEMPLATES` (shell/marks/marks.ts) takes every template away.
        if (event.mark.id === '*templates') up.clear();
        else up.delete(event.mark.id);
      }
    }
    return [...up.values()].map((event) => ({ type: 'mark', event }));
  };

  const rowOf = new Map(rows.map((row, i) => [row.seq, i]));
  const told = (moments: readonly Beat[]): Timeline => {
    const far = travels(moments, (seq) => frames[rowOf.get(seq) ?? -1]);
    const { t: times, duration, spans, cues } = storyTimes(rows, moments, playing, far);
    const indexAt = (t: number): number => {
      let lo = 0;
      let hi = times.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (times[mid]! <= t) lo = mid;
        else hi = mid - 1;
      }
      return Math.max(lo, 0);
    };
    return { rows, first, frames: frames.map((f, i) => ({ ...f, t: times[i]! })), playing, duration, spans, cues, retold: told, step, snapshot, standing, indexAt };
  };
  return told(beats);
}
