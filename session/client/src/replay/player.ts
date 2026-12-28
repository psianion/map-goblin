// Session replay (plan §5.2): load a record, then play it into the session store at 1×, 2× or
// 4× of the story's time, or jump to any moment of it. Playing applies each row's frames as its time passes; a jump
// applies the whole table at that row. Both go through `applyServerMessage`, as the socket does.

import { create } from 'zustand';
import type { ServerMessage } from '@dnd/core/src/shared/protocol';
import type { SeatBody } from '@dnd/mechanics/record';
import type { Beat } from '@dnd/mechanics/record/beats';
import { NO_EDITS, applyEdits, type SittingEdits } from '@dnd/mechanics/record/edits';
import type { StoryState } from '@dnd/mechanics/story';
import { endpoints, setServerUrl } from '../endpoints';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { freshDmToken, storedCampaigns } from '../session/dmTokens';
import type { SerializedMapData } from '@dnd/core/src/store/types';
import { prefetchSceneMap, setSceneUrls, swapSceneMap, type SceneUrls } from '../session/loadSceneMap';
import { mixer } from '../modules/sound/mixer';
import { useCurtain } from '../renderer/curtain/controller';
import { useSessionStore, type PresenceEvent } from '../session/store';
import { useMarks } from '../shell/marks/marks';
import { replaySound, setReplayEdits, setReplaySound, setReplaying } from './replaying';
import { leaveEdits, saveNow, saveSoon } from './saveEdits';
import type { ShareInfo } from './share';
import type { Sitting } from './sittings';
import { cueAt } from './storyTime';
import { buildTimeline, type RecordRow, type Timeline } from './timeline';

export type ReplaySpeed = 1 | 2 | 4;

/** `gone`: a shared link that opens nothing, or no longer does. */
export type ReplayStatus = 'idle' | 'loading' | 'ready' | 'no-record' | 'not-yours' | 'unreachable' | 'map-failed' | 'gone';

/** `GET /api/sessions/:id/record`. */
interface RecordAnswer {
  session: { id: string; campaignId: string; createdAt: number; active: boolean };
  rows: RecordRow[];
  /** Both absent from an older server. */
  beats?: Beat[];
  sittings?: Sitting[];
  /** The DM's edits, by the first seq of the sitting. */
  edits?: Record<number, SittingEdits>;
  /** The live links, the same way. */
  shares?: Record<number, ShareInfo>;
}

/** The players' cut, as `GET /api/watch/:key` answers it and the DM's preview holds it. */
interface CutAnswer {
  campaign: string;
  title?: string;
  rows: RecordRow[];
  beats: Beat[];
}

/** What the record route says to a DM of the right campaign when the session has no rows. */
const NO_RECORD = 'no record for this session';

interface PlayerStore {
  status: ReplayStatus;
  session: RecordAnswer['session'] | null;
  timeline: Timeline | null;
  /** The moments of the sitting being played, with the DM's edits on them. */
  beats: readonly Beat[];
  /** The same as the record has them. */
  recorded: readonly Beat[];
  edits: SittingEdits;
  /** The sitting's live link; null while it is not shared. */
  share: ShareInfo | null;
  /** The DM's page playing the players' cut in place of the night. */
  cut: 'off' | 'loading' | 'on' | 'failed';
  /** This is a shared night, opened by its link: what it says of itself. */
  shared: { campaign: string } | null;
  sittings: readonly Sitting[];
  /** The sitting being played; null when the record names none. */
  sitting: Sitting | null;
  /** The last row applied. */
  index: number;
  /** Playback ms. */
  t: number;
  playing: boolean;
  /** Playback ran out: the end card is up, until any jump. */
  ended: boolean;
  speed: ReplaySpeed;
  /** Without a sitting, the latest. */
  load: (sessionId: string, sitting?: number) => Promise<void>;
  /** A night by its link. */
  loadShared: (key: string) => Promise<void>;
  /** Play the players' cut here, or the night again; the moment on screen stays where it can. */
  showCut: (on: boolean) => Promise<void>;
  play: () => void;
  pause: () => void;
  setSpeed: (speed: ReplaySpeed) => void;
  seek: (t: number) => void;
  /** The sitting's edits, all of them: told at once, saved a moment later. */
  edit: (edits: SittingEdits) => void;
  /** Leaving the page: the store, the map source and the switches go back to the live table's. */
  unload: () => void;
}

/** Whether what plays is what players get: a shared night, or the DM looking at their cut. */
export const theirs = (s: Pick<PlayerStore, 'shared' | 'cut'>): boolean => s.shared !== null || s.cut === 'on';

/** A shared night's map routes. */
const watchUrls =
  (key: string): SceneUrls =>
  (_sceneId, mapId) => {
    const base = `${endpoints.httpBase}/api/watch/${encodeURIComponent(key)}/maps/${encodeURIComponent(mapId)}`;
    return { doc: base, image: (image) => `${base}/images/${encodeURIComponent(image)}` };
  };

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
/** Stops listening for a change of eyes. */
let forgetEyes = (): void => {};
/** Bumped by every load and unload, so a load that lands late does nothing. */
let generation = 0;

const apply = (msgs: readonly ServerMessage[]): void => {
  const { applyServerMessage } = useSessionStore.getState();
  for (const msg of msgs) applyServerMessage(msg);
};

/** Whether a die landed on this row: a roll, its damage, or an answer to a call. */
const rolledOn = (timeline: Timeline, seq: number): boolean =>
  timeline.cues.some(
    ({ beat, seq: on }) => on === seq && (beat.kind === 'roll' || (beat.kind === 'roll-call' && beat.facts.results.some((r) => r.seq === seq))),
  );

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

/**
 * What the edits do beyond the telling: the cards the table showed (`useReplayCards`), the rows
 * whose hidden line would still sound, and those of a hidden ping, which is nothing but its mark.
 */
function onTable(timeline: Timeline, recorded: readonly Beat[], edits: SittingEdits): { cards: Map<number, string | null>; hushed: Set<number>; skipped: Set<number> } {
  const out = { cards: new Map<number, string | null>(), hushed: new Set<number>(), skipped: new Set<number>() };
  for (const beat of recorded) {
    const edit = edits.beats[beat.id];
    if (!edit) continue;
    if (beat.kind === 'handout' || beat.kind === 'title') {
      const story = timeline.frames[timeline.rows.findIndex((r) => r.seq === beat.seq[0])]?.modules.story as StoryState | undefined;
      const card = beat.kind === 'title' ? story?.titleCard : story?.shown;
      if (card && edit.hidden) out.cards.set(card.shownAt, null);
      else if (card && beat.kind === 'title' && edit.text !== undefined) out.cards.set(card.shownAt, edit.text);
    } else if (edit.hidden && beat.kind === 'trigger') out.hushed.add(beat.seq[0]);
    else if (edit.hidden && beat.kind === 'ping') out.skipped.add(beat.seq[0]);
  }
  return out;
}

const NOTHING = {
  session: null,
  timeline: null,
  beats: [],
  recorded: [],
  edits: NO_EDITS,
  share: null,
  cut: 'off' as const,
  shared: null,
  sittings: [],
  sitting: null,
  index: 0,
  t: 0,
  playing: false,
  ended: false,
};

export const usePlayer = create<PlayerStore>()((set, get) => {
  /** Every row of the record, for a sitting cut to another length. */
  let rows: readonly RecordRow[] = [];
  let quiet = { hushed: new Set<number>(), skipped: new Set<number>() };
  /** Puts the DM's own night back after the players' cut. */
  let back: (() => void) | null = null;
  /** The cut's maps, as addresses of this page's own. */
  let docs = new Map<string, string>();
  const dropDocs = () => {
    for (const url of docs.values()) URL.revokeObjectURL(url);
    docs = new Map();
  };

  const seenNow = (beats: readonly Beat[]) => (useAsPlayers.getState().on ? beats.filter((b) => !b.secret) : beats);

  /** The sitting between the ends the edits leave it. */
  const build = (session: RecordAnswer['session'], sitting: Sitting | null, beats: readonly Beat[], { trim }: SittingEdits): Timeline =>
    buildTimeline(
      session.id,
      session.campaignId,
      rows,
      seenNow(beats),
      sitting ? { firstSeq: Math.max(sitting.firstSeq, trim?.firstSeq ?? 0), lastSeq: Math.min(sitting.lastSeq, trim?.lastSeq ?? Infinity) } : undefined,
    );

  /** Tells the page's other parts where the evening starts and what became of its cards. */
  const spread = (timeline: Timeline, recorded: readonly Beat[], edits: SittingEdits) => {
    const { cards, ...rest } = onTable(timeline, recorded, edits);
    quiet = rest;
    setReplayEdits({ since: timeline.rows[timeline.first]?.at ?? null, cards });
  };

  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  /** Tell the sound director how the replay stands. */
  const sound = () => {
    const { playing, speed } = get();
    setReplaySound({ paused: !playing, cues: playing && speed < 4 });
  };

  const tick = () => {
    const { timeline, t, speed, index } = get();
    if (!timeline) return;
    const now = performance.now();
    // Nothing is held behind the scene-change clouds: the story waits for them.
    const clouded = () => useCurtain.getState().phase !== 'idle';
    let at = clouded() ? t : Math.min(t + (now - last) * speed, timeline.duration);
    last = now;
    let i = index;
    let seated = false;
    while (!clouded() && i + 1 < timeline.frames.length && timeline.frames[i + 1]!.t <= at) {
      i++;
      const row = timeline.rows[i]!;
      const hush = quiet.hushed.has(row.seq);
      if (hush) setReplaySound({ cues: false });
      if (!quiet.skipped.has(row.seq)) apply(timeline.step(i));
      if (hush) sound();
      if (row.kind === 'seat') seated = true;
      if (replaySound().cues && rolledOn(timeline, row.seq)) mixer.dice('rattle', true);
      if (clouded()) at = timeline.frames[i]!.t;
    }
    if (seated) useSessionStore.setState({ presence: presenceAt(timeline, i) });
    const ended = at >= timeline.duration;
    set({ t: at, index: i, playing: !ended, ended });
    if (ended) sound();
    frame = ended ? 0 : requestAnimationFrame(tick);
  };

  /** Put the whole table at row `index`, with the playhead on `t`. */
  const land = (timeline: Timeline, index: number, t: number) => {
    useMarks.setState({ marks: [] });
    // Everything the jump brings is history: no cue of it sounds.
    setReplaySound({ cues: false });
    apply([timeline.snapshot(index), ...timeline.standing(index)]);
    useSessionStore.setState({ presence: presenceAt(timeline, index) });
    last = performance.now();
    setReplaySound({ seeks: replaySound().seeks + 1 });
    set({ t, index, ended: false });
    sound();
  };

  /** Changes the timeline under the playhead: the moment on screen stays on screen, wherever it now stands. */
  const retell = (timeline: Timeline, more: Partial<PlayerStore>, anew = false) => {
    const { timeline: was, index, t, ended } = get();
    const cue = cueAt(was!.cues, t);
    const same = cue && timeline.cues.find((c) => c.beat.id === cue.beat.id && c.beat.kind === cue.beat.kind && c.seq === cue.seq);
    const seq = was!.rows[index]!.seq;
    const near = timeline.rows.reduce((at, r, i) => (r.seq <= seq ? i : at), 0);
    const at = ended ? timeline.duration : same ? Math.max(same.at, Math.min(same.at + t - cue.at, same.until - 1)) : timeline.frames[near]!.t;
    const row = timeline.indexAt(at);
    if (row === index && !anew) return set({ ...more, timeline, t: at });
    set({ ...more, timeline });
    land(timeline, row, at);
  };

  /** Everything is in hand: the table goes up at its start, paused, once its first map is there. */
  const raise = async (gen: number, token: string, urls: SceneUrls, night: Pick<PlayerStore, 'session' | 'recorded' | 'edits' | 'sittings' | 'sitting'> & Partial<PlayerStore>) => {
    // A live socket left open in this tab would write over the replay. Its seat stays saved,
    // so the table page takes it back.
    const { client } = useSessionStore.getState();
    if (client) {
      client.close();
      useSessionStore.setState({ client: null, connection: 'closed' });
    }
    const { recorded, edits, sitting } = night;
    const { beats } = applyEdits(recorded, edits);
    useAsPlayers.getState().set(true);
    const timeline = build(night.session!, sitting, beats, edits);
    setReplaying(true, null, jump);
    spread(timeline, recorded, edits);
    setSceneUrls(urls);
    // Other eyes see other moments: the times are told again, from the row on screen.
    forgetEyes();
    forgetEyes = useAsPlayers.subscribe((now, was) => {
      const told = get().timeline;
      if (!told || now.on === was.on) return;
      const next = told.retold(seenNow(get().beats));
      set({ timeline: next, t: get().ended ? next.duration : next.frames[get().index]!.t });
    });
    useSessionStore.setState({ token });
    useMarks.setState({ marks: [] });
    // Time 0 is the table's start: the DM's setup before it is already on the table.
    const start = timeline.indexAt(0);
    apply([timeline.snapshot(start), ...timeline.standing(start)]);
    useSessionStore.setState({ presence: presenceAt(timeline, start) });
    set({ ...night, timeline, beats, index: start });
    const first = timeline.frames[start]!;
    const scene = first.scenes.find((s) => s.id === first.activeSceneId);
    try {
      if (scene) await prefetchSceneMap(scene.id, scene.mapId, token);
    } catch {
      if (gen === generation) set({ status: 'map-failed' });
      return;
    }
    if (gen === generation) set({ status: 'ready' });
  };

  /** The map on screen, fetched again from where maps now come from. */
  const refetchMap = () => {
    const { session, token } = useSessionStore.getState();
    const scene = session?.scenes.find((s) => s.id === session.activeSceneId);
    if (scene && token) void swapSceneMap(scene.id, scene.mapId, token, true).catch((err: unknown) => console.warn('[replay] map fetch failed:', err));
  };

  /** A Log line's moment: the first row of the evening at or after its time. */
  const jump = (at: number) => {
    const { timeline } = get();
    if (!timeline) return;
    const index = timeline.rows.findIndex((row, i) => i >= timeline.first && row.at >= at);
    get().seek(timeline.frames.at(index)!.t);
  };

  return {
    status: 'idle',
    ...NOTHING,
    speed: 1,

    load: async (sessionId, wanted) => {
      const gen = ++generation;
      stop();
      setReplaying(true);
      set({ status: 'loading', ...NOTHING });
      // Edits still on their way to the server are in the record it answers with.
      await leaveEdits();
      if (gen !== generation) return;
      const found = await findRecord(sessionId);
      if (gen !== generation) return;
      if (typeof found === 'string') return set({ status: found });

      const { answer, token } = found;
      const sittings = answer.sittings ?? [];
      const sitting = sittings.find((s) => s.n === wanted) ?? sittings.at(-1) ?? null;
      const all = (answer.beats ?? []).filter((b) => !sitting || (b.seq[0] >= sitting.firstSeq && b.seq[0] <= sitting.lastSeq));
      // A sitting that only began has nothing to tell.
      const recorded = all.some((b) => b.kind !== 'sitting') ? all : [];
      const edits = (sitting && answer.edits?.[sitting.firstSeq]) || NO_EDITS;
      const share = (sitting && answer.shares?.[sitting.firstSeq]) || null;
      rows = answer.rows;
      await raise(gen, token, recordUrls(answer.session.id), { session: answer.session, recorded, edits, share, sittings, sitting });
    },

    loadShared: async (key) => {
      const gen = ++generation;
      stop();
      setReplaying(true);
      set({ status: 'loading', ...NOTHING });
      const res = await fetch(`${endpoints.httpBase}/api/watch/${encodeURIComponent(key)}`).catch(() => null);
      const answer = res?.ok ? ((await res.json().catch(() => null)) as CutAnswer | null) : null;
      if (gen !== generation) return;
      if (!answer) return set({ status: res?.status === 404 ? 'gone' : 'unreachable' });
      rows = answer.rows;
      await raise(gen, `watch.${key}`, watchUrls(key), {
        session: { id: key, campaignId: '', createdAt: 0, active: false },
        recorded: answer.beats,
        edits: { ...NO_EDITS, ...(answer.title ? { title: answer.title } : {}) },
        shared: { campaign: answer.campaign },
        sittings: [],
        sitting: null,
      });
    },

    showCut: async (on) => {
      const { session, sitting, cut } = get();
      if (!session || !sitting || on === (cut === 'on' || cut === 'loading')) return;
      if (!on) {
        // Turned off before it came: the answer finds nobody waiting.
        if (!back) return set({ cut: 'off' });
        return back();
      }
      const gen = generation;
      get().pause();
      set({ cut: 'loading' });
      await saveNow();
      const res = await fetch(`${endpoints.httpBase}/api/sessions/${encodeURIComponent(session.id)}/record/share/${sitting.n}`, {
        headers: { Authorization: `Bearer ${useSessionStore.getState().token}` },
      }).catch(() => null);
      const answer = res?.ok ? ((await res.json().catch(() => null)) as { replay: CutAnswer; maps: Record<string, SerializedMapData> } | null) : null;
      if (gen !== generation || get().cut !== 'loading') return;
      if (!answer) return set({ cut: 'failed' });

      get().pause();
      const eyes = useAsPlayers.getState().on;
      const own = rows;
      docs = new Map(Object.entries(answer.maps).map(([id, doc]) => [id, URL.createObjectURL(new Blob([JSON.stringify(doc)], { type: 'application/json' }))]));
      const pictures = recordUrls(session.id);
      const play = (from: readonly RecordRow[], urls: SceneUrls, told: readonly Beat[], asPlayers: boolean, range: Sitting | null, more: Partial<PlayerStore>) => {
        const { recorded, edits } = get();
        rows = from;
        setSceneUrls(urls);
        useAsPlayers.getState().set(asPlayers);
        const timeline = build(session, range, told, range ? edits : NO_EDITS);
        spread(timeline, recorded, range ? edits : NO_EDITS);
        retell(timeline, { ...more, beats: told }, true);
        refetchMap();
      };
      back = () => {
        back = null;
        get().pause();
        const { recorded, edits } = get();
        play(own, pictures, applyEdits(recorded, edits).beats, eyes, sitting, { cut: 'off' });
        dropDocs();
      };
      // The cut's own maps, with the record's pictures: the DM may see them all.
      play(answer.replay.rows, (sceneId, mapId) => ({ ...pictures(sceneId, mapId), ...(docs.has(mapId) ? { doc: docs.get(mapId)! } : {}) }), answer.replay.beats, true, null, { cut: 'on' });
    },

    play: () => {
      const { timeline, playing, t } = get();
      if (!timeline || playing || timeline.duration === 0) return;
      // Play at the end starts the night over.
      if (t >= timeline.duration) get().seek(0);
      last = performance.now();
      set({ playing: true, ended: false });
      sound();
      frame = requestAnimationFrame(tick);
    },

    pause: () => {
      stop();
      set({ playing: false });
      sound();
    },

    setSpeed: (speed) => {
      set({ speed });
      sound();
    },

    seek: (target) => {
      const { timeline } = get();
      if (!timeline) return;
      const t = Math.min(Math.max(target, 0), timeline.duration);
      land(timeline, timeline.indexAt(t), t);
    },

    edit: (edits) => {
      const { session, sitting, timeline: was, recorded, edits: before, cut: theirCut } = get();
      if (!session || !sitting || !was || theirCut === 'on') return;
      const { beats } = applyEdits(recorded, edits);
      const cut = edits.trim?.firstSeq !== before.trim?.firstSeq || edits.trim?.lastSeq !== before.trim?.lastSeq;
      const timeline = cut ? build(session, sitting, beats, edits) : was.retold(seenNow(beats));
      spread(timeline, recorded, edits);
      retell(timeline, { edits, beats });
      saveSoon(session.id, sitting.n, edits);
    },

    unload: () => {
      generation++;
      stop();
      void leaveEdits();
      rows = [];
      back = null;
      dropDocs();
      forgetEyes();
      setReplaying(false);
      setSceneUrls(null);
      useAsPlayers.getState().set(false);
      useMarks.setState({ marks: [] });
      useSessionStore.setState({ session: null, you: null, token: null, mapData: null, loadedScene: null, presence: [] });
      set({ status: 'idle', ...NOTHING });
    },
  };
});
