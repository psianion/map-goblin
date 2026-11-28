// Session replay (plan §5.1): a recorded session as frames, one per row, and the server frames
// the live table would have been sent for each. Pure: the player (`player.ts`) times them and
// hands them to the session store, the same door the live socket uses.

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
  /** Playback ms from the first row. */
  t: number;
  modules: Record<string, unknown>;
  scenes: SessionState['scenes'];
  activeSceneId: string | null;
  players: PlayerInfo[];
}

/** A quiet stretch longer than this plays as this long. */
export const IDLE_CAP_MS = 2000;

/** The seat a replay is watched from: a DM's, so every module arrives as the DM saw it. */
export const REPLAY_SEAT: PlayerInfo = { identityId: 'replay', name: 'Replay', role: 'dm', connected: true };

export interface Timeline {
  rows: readonly RecordRow[];
  frames: readonly Frame[];
  /** The last frame's `t`. */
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
 * starting or ending.
 */
export function landmarks(timeline: Timeline): number[] {
  const out: number[] = [];
  timeline.frames.forEach((f, i) => {
    if (i === 0) return;
    const was = timeline.frames[i - 1]!.modules;
    const shown = (key: 'shown' | 'titleCard') => {
      const at = shownAt(f.modules, key);
      return at !== null && at !== shownAt(was, key);
    };
    if (timeline.rows[i]!.kind === 'scene' || shown('shown') || shown('titleCard') || fighting(f.modules) !== fighting(was)) out.push(i);
  });
  return out;
}

export function buildTimeline(sessionId: string, campaignId: string, rows: readonly RecordRow[]): Timeline {
  const frames: Frame[] = [];
  let prev = EMPTY;
  for (let i = 0; i < rows.length; i++) {
    const gap = i === 0 ? 0 : Math.min(Math.max(rows[i]!.at - rows[i - 1]!.at, 0), IDLE_CAP_MS);
    prev = next(prev, rows[i]!, prev.t + gap);
    frames.push(prev);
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

  return { rows, frames, duration: frames.at(-1)?.t ?? 0, step, snapshot, standing, indexAt };
}
