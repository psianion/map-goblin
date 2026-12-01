// Session replay (plan §5.2): load a record, then play it into the session store at 1×, 2× or
// 4×, or jump to any moment of it. Playing applies each row's frames as its time passes; a jump
// applies the whole table at that row. Both go through `applyServerMessage`, as the socket does.

import { create } from 'zustand';
import type { ServerMessage } from '@dnd/core/src/shared/protocol';
import type { SeatBody } from '@dnd/mechanics/record';
import { endpoints, setServerUrl } from '../endpoints';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { freshDmToken, storedCampaigns } from '../session/dmTokens';
import { prefetchSceneMap, setSceneUrls, type SceneUrls } from '../session/loadSceneMap';
import { useSessionStore, type PresenceEvent } from '../session/store';
import { useMarks } from '../shell/marks/marks';
import { setReplaying } from './replaying';
import { buildTimeline, type RecordRow, type Timeline } from './timeline';

export type ReplaySpeed = 1 | 2 | 4;

export type ReplayStatus = 'idle' | 'loading' | 'ready' | 'no-record' | 'not-yours' | 'unreachable' | 'map-failed';

/** `GET /api/sessions/:id/record`. */
interface RecordAnswer {
  session: { id: string; campaignId: string; createdAt: number; active: boolean };
  rows: RecordRow[];
}

/** What the record route says to a DM of the right campaign when the session has no rows. */
const NO_RECORD = 'no record for this session';

interface PlayerStore {
  status: ReplayStatus;
  session: RecordAnswer['session'] | null;
  timeline: Timeline | null;
  /** The last row applied. */
  index: number;
  /** Playback ms. */
  t: number;
  playing: boolean;
  speed: ReplaySpeed;
  load: (sessionId: string) => Promise<void>;
  play: () => void;
  pause: () => void;
  setSpeed: (speed: ReplaySpeed) => void;
  seek: (t: number) => void;
  /** Leaving the page: the store, the map source and the switches go back to the live table's. */
  unload: () => void;
}

/** The record's own map routes, for the scene a frame names on the map the record saw. */
const recordUrls =
  (sessionId: string): SceneUrls =>
  (_sceneId, mapId) => {
    const base = `${endpoints.httpBase}/api/sessions/${encodeURIComponent(sessionId)}/record/maps/${encodeURIComponent(mapId)}`;
    return { doc: base, image: (key) => `${base}/images/${encodeURIComponent(key)}` };
  };

type Found = { answer: RecordAnswer; token: string } | Exclude<ReplayStatus, 'idle' | 'loading' | 'ready' | 'map-failed'>;

/** Each DM token this browser holds, against the record route, until one is let in. */
async function findRecord(sessionId: string): Promise<Found> {
  let reached = false;
  for (const campaign of storedCampaigns()) {
    try {
      setServerUrl(campaign.server);
      const token = await freshDmToken(campaign.campaignId);
      if (!token) continue;
      const res = await fetch(`${endpoints.httpBase}/api/sessions/${encodeURIComponent(sessionId)}/record`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      reached = true;
      if (res.ok) return { answer: (await res.json()) as RecordAnswer, token };
      if (res.status === 404 && ((await res.json().catch(() => ({}))) as { error?: string }).error === NO_RECORD) return 'no-record';
    } catch {
      /* that server is not answering; the next token may be on another */
    }
  }
  return reached || storedCampaigns().length === 0 ? 'not-yours' : 'unreachable';
}

let frame = 0;
let last = 0;
/** Bumped by every load and unload, so a load that lands late does nothing. */
let generation = 0;

const apply = (msgs: readonly ServerMessage[]): void => {
  const { applyServerMessage } = useSessionStore.getState();
  for (const msg of msgs) applyServerMessage(msg);
};

/**
 * The Log's seat lines up to row `index`, each at its row's time. The store stamps a live
 * join with the clock, which in a replay is the moment it was watched, so the player writes
 * the list itself. A line only where the seat's presence changed, as the store does.
 */
function presenceAt(timeline: Timeline, index: number): PresenceEvent[] {
  const out: PresenceEvent[] = [];
  for (let i = 0; i <= index; i++) {
    const row = timeline.rows[i]!;
    if (row.kind !== 'seat') continue;
    const { identityId } = row.body as SeatBody;
    const was = timeline.frames[i - 1]?.players.find((p) => p.identityId === identityId);
    const now = timeline.frames[i]!.players.find((p) => p.identityId === identityId);
    if (!now || was?.connected === now.connected) continue;
    out.push({ id: `${identityId}:${row.seq}`, at: row.at, name: now.name, kind: now.connected ? 'joined' : 'left' });
  }
  return out.slice(-100);
}

export const usePlayer = create<PlayerStore>()((set, get) => {
  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  const tick = () => {
    const { timeline, t, speed, index } = get();
    if (!timeline) return;
    const now = performance.now();
    const at = Math.min(t + (now - last) * speed, timeline.duration);
    last = now;
    let i = index;
    let seated = false;
    while (i + 1 < timeline.frames.length && timeline.frames[i + 1]!.t <= at) {
      i++;
      apply(timeline.step(i));
      if (timeline.rows[i]!.kind === 'seat') seated = true;
    }
    if (seated) useSessionStore.setState({ presence: presenceAt(timeline, i) });
    const ended = at >= timeline.duration;
    set({ t: at, index: i, playing: !ended });
    frame = ended ? 0 : requestAnimationFrame(tick);
  };

  return {
    status: 'idle',
    session: null,
    timeline: null,
    index: 0,
    t: 0,
    playing: false,
    speed: 1,

    load: async (sessionId) => {
      const gen = ++generation;
      stop();
      setReplaying(true);
      set({ status: 'loading', session: null, timeline: null, index: 0, t: 0, playing: false });
      const found = await findRecord(sessionId);
      if (gen !== generation) return;
      if (typeof found === 'string') return set({ status: found });

      const { answer, token } = found;
      // A live socket left open in this tab would write over the replay. Its seat stays saved,
      // so the table page takes it back.
      const { client } = useSessionStore.getState();
      if (client) {
        client.close();
        useSessionStore.setState({ client: null, connection: 'closed' });
      }
      const timeline = buildTimeline(answer.session.id, answer.session.campaignId, answer.rows);
      setReplaying(true, answer.rows[0]?.at ?? null);
      setSceneUrls(recordUrls(answer.session.id));
      useAsPlayers.getState().set(true);
      useSessionStore.setState({ token });
      useMarks.setState({ marks: [] });
      // Time 0 is the table's start: the DM's setup before it is already on the table.
      const start = timeline.indexAt(0);
      apply([timeline.snapshot(start), ...timeline.standing(start)]);
      useSessionStore.setState({ presence: presenceAt(timeline, start) });
      set({ session: answer.session, timeline, index: start });
      const first = timeline.frames[start]!;
      const scene = first.scenes.find((s) => s.id === first.activeSceneId);
      try {
        if (scene) await prefetchSceneMap(scene.id, scene.mapId, token);
      } catch {
        if (gen === generation) set({ status: 'map-failed' });
        return;
      }
      if (gen === generation) set({ status: 'ready' });
    },

    play: () => {
      const { timeline, playing, t } = get();
      if (!timeline || playing || timeline.frames.length < 2) return;
      // Play at the end starts the night over.
      if (t >= timeline.duration) get().seek(0);
      last = performance.now();
      set({ playing: true });
      frame = requestAnimationFrame(tick);
    },

    pause: () => {
      stop();
      set({ playing: false });
    },

    setSpeed: (speed) => set({ speed }),

    seek: (target) => {
      const { timeline } = get();
      if (!timeline) return;
      const t = Math.min(Math.max(target, 0), timeline.duration);
      const index = timeline.indexAt(t);
      useMarks.setState({ marks: [] });
      apply([timeline.snapshot(index), ...timeline.standing(index)]);
      useSessionStore.setState({ presence: presenceAt(timeline, index) });
      last = performance.now();
      set({ t, index });
    },

    unload: () => {
      generation++;
      stop();
      setReplaying(false);
      setSceneUrls(null);
      useAsPlayers.getState().set(false);
      useMarks.setState({ marks: [] });
      useSessionStore.setState({ session: null, you: null, token: null, mapData: null, loadedScene: null, presence: [] });
      set({ status: 'idle', session: null, timeline: null, index: 0, t: 0, playing: false });
    },
  };
});
