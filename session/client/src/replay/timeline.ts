// Session replay (plan §5.1): a recorded session as frames, one per row, and the server frames
// the live table would have been sent for each. Pure: the player (`player.ts`) times them and
// hands them to the session store, the same door the live socket uses. Everything is recorded;
// the DM's setup, the lobby and every pause are left out here, as rows that take no time.

import { PROTOCOL_VERSION } from '@dnd/core/src/shared/protocol';
import type { MarkEvent, PlayerInfo, ServerMessage, SessionState } from '@dnd/core/src/shared/protocol';
import { applyForward, type OpenBody, type SceneBody, type SeatBody, type WriteBody } from '@dnd/mechanics/record';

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
  /** Playback ms, counted in play only, from the first row in play. */
  t: number;
  modules: Record<string, unknown>;
  scenes: SessionState['scenes'];
  activeSceneId: string | null;
  players: PlayerInfo[];
}

/** A quiet stretch in play longer than this plays as this long. */
export const IDLE_CAP_MS = 2000;

/** The seat a replay is watched from: a DM's, so every module arrives as the DM saw it. */
export const REPLAY_SEAT: PlayerInfo = { identityId: 'replay', name: 'Replay', role: 'dm', connected: true };

export interface Timeline {
  rows: readonly RecordRow[];
  frames: readonly Frame[];
  /** Per frame: whether the table was in play after that row (see {@link inPlay}). */
  playing: readonly boolean[];
  /** The last frame's `t`: played time only. */
  duration: number;
  /** What the live table was sent for row `i`. */
  step(i: number): ServerMessage[];
  /** One `session-state` holding frame `i` whole. */
  snapshot(i: number): ServerMessage;
  /** The templates standing after row `i`, as the marks that put them there. */
  standing(i: number): ServerMessage[];
  /** The last row at or before playback time `t`. */
  indexAt(t: number): number;
}

const EMPTY: Frame = { t: 0, modules: {}, scenes: [], activeSceneId: null, players: [] };

function next(prev: Frame, row: RecordRow, t: number): Frame {
  switch (row.kind) {
    case 'open':
    case 'sync': {
      const body = row.body as OpenBody;
      return { t, modules: { ...body.modules }, scenes: body.scenes, activeSceneId: body.activeSceneId, players: [...body.players] };
    }
    case 'write': {
      const modules = { ...prev.modules };
      for (const [name, changes] of Object.entries((row.body as WriteBody).changes)) {
        modules[name] = applyForward(modules[name], changes);
      }
      return { ...prev, t, modules };
    }
    case 'scene': {
      const { sceneId, mapId } = row.body as SceneBody;
      const known = prev.scenes.some((s) => s.id === sceneId);
      // A scene made after the record began has no name in it.
      const scenes = known
        ? prev.scenes.map((s) => (s.id === sceneId ? { ...s, mapId } : s))
        : [...prev.scenes, { id: sceneId, name: '', mapId }];
      return { ...prev, t, scenes, activeSceneId: sceneId };
    }
    case 'seat': {
      const player = seatPlayer(row.body as SeatBody);
      const known = prev.players.some((p) => p.identityId === player.identityId);
      const players = known ? prev.players.map((p) => (p.identityId === player.identityId ? player : p)) : [...prev.players, player];
      return { ...prev, t, players };
    }
    default:
      return { ...prev, t };
  }
}

const seatPlayer = (body: SeatBody): PlayerInfo => ({
  identityId: body.identityId,
  name: body.name,
  role: body.role === 'dm' ? 'dm' : 'player',
  connected: body.event === 'join',
});

type Showing = { shownAt?: number } | null | undefined;
const shownAt = (modules: Record<string, unknown>, key: 'shown' | 'titleCard'): number | null =>
  ((modules.story as Record<string, Showing> | undefined)?.[key]?.shownAt ?? null);
const fighting = (modules: Record<string, unknown>): boolean => {
  const status = (modules.initiative as { status?: string } | undefined)?.status;
  return status !== undefined && status !== 'idle';
};

/**
 * The rows the scrubber marks taller: a scene change, a handout or title card shown, a fight
 * starting or ending. Only rows in play, each against the last row in play before it, so a
 * scene switched while paused is marked where play resumes and the lobby marks nothing.
 */
export function landmarks(timeline: Timeline): number[] {
  const out: number[] = [];
  let was: Frame | null = null;
  timeline.frames.forEach((f, i) => {
    if (!timeline.playing[i]) return;
    const before = was;
    was = f;
    if (!before) return;
    const shown = (key: 'shown' | 'titleCard') => {
      const at = shownAt(f.modules, key);
      return at !== null && at !== shownAt(before.modules, key);
    };
    const moved = timeline.rows[i]!.kind === 'scene' || f.activeSceneId !== before.activeSceneId;
    if (moved || shown('shown') || shown('titleCard') || fighting(f.modules) !== fighting(before.modules)) out.push(i);
  });
  return out;
}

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
function playingOf(rows: readonly RecordRow[], frames: readonly Frame[]): boolean[] {
  const playing = frames.map((f) => tableInPlay(f.modules));
  const sync = rows.findIndex((r) => r.kind === 'write' && (r.body as WriteBody).module === 'table' && (r.body as WriteBody).action === 'sync');
  for (let i = 0; i < sync; i++) playing[i] = playing[sync]!;
  return playing;
}

/** Whether frame `i` is played: rows out of play take no time and are never stopped on. */
export const inPlay = (timeline: Timeline, i: number): boolean => timeline.playing[i] ?? false;

export function buildTimeline(sessionId: string, campaignId: string, rows: readonly RecordRow[]): Timeline {
  const frames: Frame[] = [];
  let prev = EMPTY;
  for (let i = 0; i < rows.length; i++) {
    prev = next(prev, rows[i]!, 0);
    frames.push(prev);
  }
  // Playback time counts only the stretches in play: a row after one out of play (the lobby, a
  // pause) comes at once, so the setup, the lobby and every pause take no time, and the first
  // row in play is time 0. Each row made its own frame object, so `t` is set on it in place.
  const playing = playingOf(rows, frames);
  let t = 0;
  for (let i = 1; i < frames.length; i++) {
    if (playing[i - 1]) t += Math.min(Math.max(rows[i]!.at - rows[i - 1]!.at, 0), IDLE_CAP_MS);
    frames[i]!.t = t;
  }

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

  const indexAt = (t: number): number => {
    let lo = 0;
    let hi = frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (frames[mid]!.t <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  return { rows, frames, playing, duration: frames.at(-1)?.t ?? 0, step, snapshot, standing, indexAt };
}
