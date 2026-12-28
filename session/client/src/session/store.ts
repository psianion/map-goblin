import { create } from 'zustand';
import { notify } from '@dnd/ui/toast';
import type { Polygon } from '@dnd/core/src/geometry/GeometryEngine';
import type {
  ClientMessage,
  HistoryStep,
  Mark,
  MapDelta,
  PlayerInfo,
  RollRequestNotice,
  Role,
  ServerMessage,
  SessionState,
} from '@dnd/core/src/shared/protocol';
import { adoptOwnTemplate, receiveMark, useMarks } from '../shell/marks/marks';
import type { SerializedMapData } from '@dnd/core/src/store/types';
import { fogOn, toBytes, type FogState, type RegionMask } from '@dnd/mechanics/fog';
import { applyForward, type JournalChange } from '@dnd/mechanics/record';
import { heldSceneSwap, mergeMapDelta, invalidateSceneDocs } from './sceneDocs';
import { renewSeat } from './auth';
import { showToast } from './toasts';
import { tokenSeat } from './dmTokens';
import { decodePaintedArea } from './paintedArea';
import { JOIN, WebSocketClient } from './WebSocketClient';
import type { ConnectionStatus } from './WebSocketClient';

// --- SyncMiddleware (§2.6) --------------------------------------------------
// ponytail: the whole middleware in S1 is a counter and a flag, because `ping`
// is the only module. Outbound commands get a monotonic `seq` so the server can
// order/ack them; inbound server messages raise `applyingRemote` for the length
// of the store mutation so anything reacting to that change knows it was
// server-driven and must not echo it back as a fresh command. S2 grows a
// per-module command map on top of this — not a different pattern.
let seq = 0;
let applyingRemote = false;

/**
 * The client joins with `patches`, so a module's changes arrive as `state-patch` frames: what
 * changed since the frame before. Per module, the number of the last frame folded in, and the
 * modules asked for whole again after a patch that did not follow on.
 */
const moduleSeqs = new Map<string, number>();
const resyncing = new Set<string>();

/**
 * A module's state after one frame. A whole update replaces it; a patch is laid onto it,
 * copying only the objects on the changed paths, so every token (and everything else) the
 * patch did not touch stays the very object it was and nothing keyed on it re-renders. A patch
 * that does not follow the last frame is not applied: the module is asked for whole, once.
 */
function moduleStateOf(
  msg: Extract<ServerMessage, { type: 'state-update' | 'state-patch' }>,
  held: unknown,
  client: WebSocketClient | null,
): unknown {
  if (msg.type === 'state-update') {
    // Numbered only for a patching client; a whole update without one (the replay) leaves no
    // count to follow on from, so the next patch asks for the module whole.
    if (msg.seq === undefined) moduleSeqs.delete(msg.module);
    else moduleSeqs.set(msg.module, msg.seq);
    resyncing.delete(msg.module);
    return msg.state;
  }
  const last = moduleSeqs.get(msg.module);
  if (last === undefined || msg.seq !== last + 1) {
    moduleSeqs.delete(msg.module);
    if (!resyncing.has(msg.module)) {
      resyncing.add(msg.module);
      client?.send({ type: 'resync', module: msg.module });
    }
    return held;
  }
  moduleSeqs.set(msg.module, msg.seq);
  return applyForward(held, msg.changes as JournalChange[]);
}

/** True while a ServerMessage is being folded into the store. */
export const isApplyingRemote = (): boolean => applyingRemote;

/** What a seat is told when something it did could not go out. */
export const NOT_SENT = 'Not sent. Reconnecting…';

/**
 * The one way out for what a person did: a command, a mark, an undo. Says whether it went; a drop
 * is never silent. With no link being tried (`closed`: the table ended, the seat was refused or
 * taken) the connection notice is already on screen saying why, so no toast claims a reconnect.
 */
function transmit(msg: ClientMessage): boolean {
  const { client, connection } = useSessionStore.getState();
  const went = client?.send(msg) ?? false;
  if (!went && client && connection !== 'closed') showToast({ message: NOT_SENT });
  return went;
}

/**
 * `sendCommand`, saying whether it went out. False: the link is down and the person has been told
 * ("Not sent. Reconnecting…"); nothing is kept, so a caller that wants it to go later holds it
 * itself and sends it from `onReconnected`. Also false, with nothing said, while a server message
 * is being applied: an inbound change never round-trips back.
 */
export function trySendCommand(module: string, action: string, payload: unknown, group?: string, streamed?: boolean): boolean {
  if (applyingRemote) return false;
  seq += 1;
  return transmit({
    type: 'command',
    module,
    action,
    payload,
    seq,
    ...(group ? { group } : {}),
    ...(streamed ? { streamed: true as const } : {}),
  });
}

/** Round trips over this, two in a row, and the seat is told it is behind; over the second it catches up by itself. */
export const BEHIND_MS = 2000;
export const CATCH_UP_MS = 8000;
/** The least time between two catch-ups nobody asked for, so a page that stays slow is not rebuilt over and over. */
export const CATCH_UP_EVERY_MS = 30_000;

/** The round trip before this one, when both belong to the same stretch (none since a join or a catch-up). */
let lastTrip = 0;
/** When this page last asked to catch up, and when it last did so by itself. */
let caughtUpAt = 0;
let caughtUpAloneAt = -Infinity;

/** One ping answered after `ms`: how far behind the seat is, from two in a row. */
function noteRoundTrip(ms: number): void {
  // Sent before the catch-up: it waited behind the very updates that were skipped.
  if (Date.now() - ms < caughtUpAt) return;
  const { behindMs, catchingUp } = useSessionStore.getState();
  if (catchingUp) return;
  const behind = Math.min(lastTrip, ms) > BEHIND_MS ? ms : null;
  lastTrip = ms;
  if (behind !== behindMs) useSessionStore.setState({ behindMs: behind });
  if (behind !== null && behind > CATCH_UP_MS && Date.now() - caughtUpAloneAt >= CATCH_UP_EVERY_MS) {
    caughtUpAloneAt = Date.now();
    useSessionStore.getState().catchUp();
  }
}

/** This client's socket opened again after it had been open before; its snapshot has not landed yet. */
let reopened = false;

/**
 * Calls `then` each time a dropped link is back and its fresh snapshot is in the store: what could
 * not be sent can be sent from inside it. Never for the first join, nor for a snapshot refreshed on
 * the same socket. In a component, `useSessionStore((s) => s.reconnects)` is the same signal.
 */
export const onReconnected = (then: () => void): (() => void) =>
  useSessionStore.subscribe((s, prev) => {
    if (s.reconnects > prev.reconnects) then();
  });

/**
 * The last refusal the server sent. Kept as data rather than turned into UI here: the
 * shell has no idea what `door-locked` means, and the module that issued the command
 * does. `at` makes a repeat of the same refusal a new object, so a module watching this
 * sees the second locked door too.
 */
export interface ServerError {
  code: 'protocol-mismatch' | 'unauthorized' | 'invalid-command' | 'banned';
  message: string;
  at: number;
}

/** A join/leave line for GameLog — derived here, never sent by the server. */
export interface PresenceEvent {
  id: string;
  at: number;
  name: string;
  kind: 'joined' | 'left';
}

export interface SessionStore {
  connection: ConnectionStatus;
  /**
   * The DM ended the table. Terminal: the socket will not come back, so this is what
   * tells "the session is over" apart from `connection: 'closed'` after a transient drop.
   * ponytail: a flag beside `connection`, not a fifth `ConnectionStatus` — the status
   * union is the transport's, and `session-ended` is not a transport event.
   */
  sessionEnded: boolean;
  /**
   * The server will never take this seat again (expired, banned, or its table ended while the
   * tab was away). Terminal like `sessionEnded`, and a flag beside `connection` for the same
   * reason: a refused seat is not a transport state.
   */
  seatRefused: boolean;
  /**
   * This seat was opened in another tab or device, which now holds it. Not terminal: the seat
   * stays saved, and `takeSeatBack` reconnects here (and so closes the other one).
   */
  seatTaken: boolean;
  /**
   * The server answered `join` with `protocol-mismatch`: it was updated past this page. Terminal
   * until a reload, which fetches the new client; the seat stays saved so the reload takes it back.
   */
  tableUpdated: boolean;
  you: PlayerInfo | null;
  session: SessionState | null;
  /** Whole snapshots taken in so far: one more is a join, a reconnect or a replay's jump, and all it holds is history. */
  snapshots: number;
  /** Times this seat's link came back after a drop, each counted once its snapshot landed (`onReconnected`). */
  reconnects: number;
  /** Roster changes seen this tab's lifetime, oldest first, capped. */
  presence: PresenceEvent[];
  mapData: unknown | null;
  /**
   * The document the engine holds: GameRenderer sets it once the core store has taken `mapData`,
   * by a load or by a reveal folded into the open map. A load also says so through core's
   * `terrainSplats.rev`; a reveal touches nothing else that would.
   */
  docShown: unknown | null;
  /**
   * Which scene (and which published map of it) `mapData` actually belongs to. The active
   * scene can run ahead of this — `scene-changed` flips `activeSceneId` immediately, the
   * document follows once `swapSceneMap` lands it — so anything folding geometry into
   * `mapData` must key on this, never on `activeSceneId` (the F2 race).
   */
  loadedScene: { sceneId: string; mapId: string } | null;
  /**
   * Splat PNG blobs fetched over the binary image endpoint alongside `mapData`
   * — the document itself no longer carries them as base64. Handed to core's
   * `loadFromFile` with the document so they land in the same store pass.
   */
  splatPngs: [Blob | null, Blob | null, Blob | null];
  /**
   * Where those splats actually carry paint, decoded once per map load (`decodePaintedArea`)
   * — the ground a player's mask may open onto beside the rooms they hold. Null until the
   * decode lands, which the fog reads as no painted ground at all: a mask that has not been
   * told where the paint is fails dark, for the one load it takes.
   */
  paintedArea: Polygon[] | null;
  /** Most recent server refusal; modules interpret it (see `useDoorFeedback`). */
  lastError: ServerError | null;
  /** Bumped by each `prep-changed` for the active scene — the Prep panel refetches on it. */
  prepRevision: number;
  latencyMs: number | null;
  /** How far this seat runs behind the table, once two pings in a row said so; null while it keeps up. */
  behindMs: number | null;
  /** A catch-up was asked for and its snapshot is on the way: updates arriving before it are skipped. */
  catchingUp: boolean;
  client: WebSocketClient | null;
  /** Session token, kept so REST calls (GET /api/maps/:id) can authorize. */
  token: string | null;
  /** Set by HostSetup (C2); GameTable shows it to the DM. */
  inviteCode: string | null;
  /**
   * v6 — the last roll request addressed to this seat (`roll-requested`), stamped on arrival.
   * The request itself lives in the rolls slice; this is the nudge that opens the prompt card.
   */
  rollRequested: (RollRequestNotice & { at: number }) | null;
  /** v6, DM seats — the timers the last turned round ran out (`effects-ended`), for a toast. */
  effectsEnded: {
    sceneId: string;
    ended: { tokenId: string; tokenName: string; name: string }[];
    at: number;
  } | null;
  /** v6, players — where the DM last pulled every camera (Shift+Alt+click ping). */
  cameraPull: { x: number; y: number; at: number } | null;
  /** v7, DM seats — the step each of Undo and Redo would take now, as the server last said. */
  history: { undo: HistoryStep | null; redo: HistoryStep | null };

  connect: (token: string, url?: string) => void;
  /** After `seatTaken`: reconnect this tab, which takes the seat back from the other. */
  takeSeatBack: () => void;
  /** Skip what is still waiting to be read and take one fresh snapshot instead. */
  catchUp: () => void;
  disconnect: () => void;
  setMapData: (
    data: unknown,
    splatPngs?: [Blob | null, Blob | null, Blob | null],
    loadedScene?: { sceneId: string; mapId: string },
  ) => void;
  setInviteCode: (code: string | null) => void;
  applyServerMessage: (msg: ServerMessage) => void;
  /**
   * `group`: commands of one gesture (a drag, a stroke) that the DM's undo takes back as one.
   * `streamed`: a step of a move still in progress; the one that ends it leaves this off.
   * A drop is said on screen; a caller that has to know whether it went uses `trySendCommand`.
   */
  sendCommand: (module: string, action: string, payload: unknown, group?: string, streamed?: boolean) => void;
  /** v6 — a ping, ruler, template or drawing for every seat; relayed, never stored. */
  sendMark: (mark: Mark) => void;
  /** v7, DM — undo or redo the table's last step. */
  sendHistory: (op: 'undo' | 'redo') => void;
}

// The seat survives a refresh: per-tab (sessionStorage dies with the tab, so two
// tabs stay two identities), cleared on explicit disconnect, on session-ended and on a refused seat.
const SEAT_KEY = 'mg-seat';
interface SavedSeat {
  token: string;
  url?: string;
  inviteCode: string | null;
}
function saveSeat(seat: SavedSeat): void {
  try {
    sessionStorage.setItem(SEAT_KEY, JSON.stringify(seat));
  } catch {
    /* storage unavailable — the seat just won't survive a refresh */
  }
}
function clearSeat(): void {
  try {
    sessionStorage.removeItem(SEAT_KEY);
  } catch {
    /* ditto */
  }
}

/**
 * 4.3 Republish notice: the live scene stayed the same and its map changed under it, so the
 * canvas published over it. Said to the DM alone, once per (scene, map), whichever message
 * carries it first.
 */
let announcedMap: string | null = null;
function announceRepublish(prev: SessionState | null, sceneId: string, mapId: string): void {
  if (!prev || prev.activeSceneId !== sceneId || useSessionStore.getState().you?.role !== 'dm') return;
  const before = prev.scenes.find((s) => s.id === sceneId)?.mapId;
  if (!before || before === mapId || announcedMap === `${sceneId}:${mapId}`) return;
  announcedMap = `${sceneId}:${mapId}`;
  notify.info('Map updated from the canvas');
}

/** Whether `next` lost any cell `prev` had set: a fog stroke, Fog all, or an undo. */
function lostCells(prev: RegionMask | undefined, next: RegionMask | undefined): boolean {
  if (!prev) return false;
  const before = toBytes(prev.bits);
  if (!before.some((b) => b !== 0)) return false;
  if (!next) return true;
  // A record on another grid is a republish, which refetches on its own; read it as a loss.
  if (prev.minX !== next.minX || prev.minY !== next.minY || prev.cols !== next.cols || prev.rows !== next.rows) return true;
  const after = toBytes(next.bits);
  return before.some((b, i) => (b & ~(after[i] ?? 0)) !== 0);
}

/**
 * The scenes whose player cut changed under a fog write, so a seat holding one re-fetches it.
 * Fog switched either way changes what the referee sends (the whole map, or cleared ground
 * only); and a level that lost cleared cells can stop a room shipping, which a held copy that
 * only grows by delta never hears of.
 */
export function fogRecuts(prev: unknown, next: unknown): string[] {
  const before = (prev as FogState | undefined)?.byScene ?? {};
  const after = (next as FogState | undefined)?.byScene;
  if (!after) return [];
  return Object.keys(after).filter((sceneId) => {
    const was = before[sceneId];
    const now = after[sceneId]!;
    if ((was ? fogOn(was) : false) !== fogOn(now)) return true;
    return Object.entries(was?.cleared ?? {}).some(([levelId, mask]) => lostCells(mask, now.cleared?.[levelId]));
  });
}

/**
 * The scenes whose fog or doors differ between the state a seat held and a fresh snapshot: the
 * two things that decide what geometry it is sent. Geometry travels only with live updates, so
 * whatever a change made while the seat was away brought with it never reached this copy.
 */
export function missedScenes(prev: SessionState | null, next: SessionState): string[] {
  if (!prev) return [];
  const sliceOf = (state: SessionState, module: string, sceneId: string): string =>
    JSON.stringify((state.modules[module] as { byScene?: Record<string, unknown> } | undefined)?.byScene?.[sceneId] ?? null);
  return next.scenes
    .map((s) => s.id)
    .filter((id) => ['fog', 'doors'].some((module) => sliceOf(prev, module, id) !== sliceOf(next, module, id)));
}

/** Drop the cached copies of these scenes, and fetch the one in hand again as the server cuts it now. */
function recutScenes(sceneIds: readonly string[]): void {
  const { loadedScene, token } = useSessionStore.getState();
  for (const sceneId of sceneIds) {
    // Any cached copy of that scene was cut under the old fog, whether or not this
    // seat happens to be looking at it now.
    invalidateSceneDocs(sceneId);
    if (!token || loadedScene?.sceneId !== sceneId) continue;
    // The loader comes with the table (it reaches the renderer). A scene in hand was put
    // there by it, so it has already handed over its swap, and the re-cut starts now.
    const swap = heldSceneSwap();
    const recut = swap
      ? swap(sceneId, loadedScene.mapId, token, true)
      : import('./loadSceneMap').then((m) => m.swapSceneMap(sceneId, loadedScene.mapId, token, true));
    void recut.catch((err: unknown) => {
      // The seat keeps the document it has — stale fog beats no map.
      console.warn('[store] re-cut after a fog change failed:', err);
    });
  }
}

// ponytail: plain zustand — no immer/devtools/subscribeWithSelector like the
// editor store. Session state arrives as whole snapshots (§2.5), so there is
// nothing to draft-mutate and no deep selector traffic to memoize.
export const useSessionStore = create<SessionStore>()((set, get) => ({
  connection: 'closed',
  sessionEnded: false,
  seatRefused: false,
  seatTaken: false,
  tableUpdated: false,
  you: null,
  session: null,
  snapshots: 0,
  reconnects: 0,
  presence: [],
  mapData: null,
  docShown: null,
  loadedScene: null,
  splatPngs: [null, null, null],
  paintedArea: null,
  lastError: null,
  prepRevision: 0,
  latencyMs: null,
  behindMs: null,
  catchingUp: false,
  client: null,
  token: null,
  inviteCode: null,
  rollRequested: null,
  effectsEnded: null,
  cameraPull: null,
  history: { undo: null, redo: null },

  connect: (token, url) => {
    get().client?.close();
    reopened = false;
    let opened = false;
    const client = new WebSocketClient({
      token,
      url,
      onStatus: (connection) => {
        if (connection === 'open') {
          reopened = opened;
          opened = true;
        }
        // Whatever the link did, the next word on it is a snapshot: nothing measured before holds.
        lastTrip = 0;
        set({ connection, behindMs: null, catchingUp: false });
      },
      onMessage: (msg) => get().applyServerMessage(msg),
      onLatency: (latencyMs) => {
        set({ latencyMs });
        noteRoundTrip(latencyMs);
      },
      // Only a refusal stops the client; a fresh token or no answer leaves it retrying.
      isRefused: async () => (await renewSeat(token)) === 'refused',
      onRefused: () => {
        clearSeat();
        set({ client: null, seatRefused: true, connection: 'closed' });
      },
      // The client stays, stopped, so "Use it here" can reopen it; the seat stays saved.
      onSeatTaken: () => set({ seatTaken: true, connection: 'closed' }),
    });
    set({ client, token, connection: 'connecting', sessionEnded: false, seatRefused: false, seatTaken: false });
    saveSeat({ token, url, inviteCode: get().inviteCode });
    client.connect();
  },

  takeSeatBack: () => {
    set({ seatTaken: false });
    get().client?.connect();
  },

  // `full`: a `join` on an open socket brings only what changed, and this wants everything whole.
  // The backlog sits in the page as often as on the way to it, and the snapshot queues up behind
  // it: so what is waiting is not applied.
  catchUp: () => {
    if (!get().client?.send({ ...JOIN, full: true })) return;
    lastTrip = 0;
    caughtUpAt = Date.now();
    set({ behindMs: null, catchingUp: true });
  },

  disconnect: () => {
    get().client?.close();
    clearSeat();
    set({ client: null, token: null, connection: 'closed', seatTaken: false });
  },

  setMapData: (mapData, splatPngs, loadedScene) => {
    set({
      mapData,
      ...(splatPngs ? { splatPngs, paintedArea: null } : {}),
      ...(loadedScene ? { loadedScene } : {}),
    });
    // New bitmaps, new paint. Off the critical path on purpose — the document is already on
    // screen — and it lands as a store write, which is a mask input like any other, so the
    // fog rebuilds on it (`subscribeFogScene`). A swap that supersedes this one wins: the
    // splats it installed are the ones this answer has to be about.
    if (!splatPngs) return;
    const terrain = (mapData as SerializedMapData | null)?.mapSettings?.terrain;
    void decodePaintedArea(splatPngs, terrain).then((paintedArea) => {
      if (get().splatPngs === splatPngs) set({ paintedArea });
    });
  },

  setInviteCode: (inviteCode) => set({ inviteCode }),

  applyServerMessage: (msg) => {
    applyingRemote = true;
    try {
      switch (msg.type) {
        case 'session-state': {
          // §2.5: the snapshot replaces client state wholesale. No deltas, ever: a player back from
          // a dropped connection fetches the map again if its fog or doors moved meanwhile.
          const live = msg.state.scenes.find((s) => s.id === msg.state.activeSceneId);
          if (live) announceRepublish(get().session, live.id, live.mapId);
          // The scenes, the roster and the campaign said again; the modules held stand, and what
          // changed in them follows as patches. A catch-up still waits for its whole snapshot.
          if (msg.kept) {
            const held = get().session;
            if (held) set({ session: { ...msg.state, modules: held.modules }, you: msg.you });
            break;
          }
          // Every module whole: the server's patches for each follow on from frame 0.
          moduleSeqs.clear();
          resyncing.clear();
          for (const module of Object.keys(msg.state.modules)) moduleSeqs.set(module, 0);
          // After a catch-up the map geometry the skipped updates carried is gone with them, whether
          // or not fog or doors ended up different: every held cut goes, and the shown one is fetched.
          const caughtUp = msg.catchUp === true || get().catchingUp;
          const missed =
            msg.you.role === 'dm' ? [] : caughtUp ? msg.state.scenes.map((s) => s.id) : missedScenes(get().session, msg.state);
          set({ session: msg.state, you: msg.you, snapshots: get().snapshots + 1, catchingUp: false });
          recutScenes(missed);
          break;
        }

        case 'state-update':
        case 'state-patch': {
          const session = get().session;
          if (!session) break; // update before the snapshot — the snapshot wins
          if (get().catchingUp) break; // …and so does the one a catch-up asked for
          const state = moduleStateOf(msg, session.modules[msg.module], get().client);
          // D5: a fog update that reveals rooms carries their geometry in the same message,
          // so there is no frame in which this client knows a room is revealed and has
          // nothing to draw for it. One `set`, because that atomicity *is* the guarantee.
          //
          // Keyed on `loadedScene`, not `activeSceneId`: during a scene switch the active id
          // has already flipped while the *outgoing* document is still in hand, and a delta
          // for the incoming scene must not merge into it (F2). The dropped delta costs
          // nothing — the swap's fetch answers with the post-reveal document anyway. It does
          // make any *cached* copy of that scene stale, so the cache entry goes too.
          const delta = (msg as { mapDelta?: MapDelta }).mapDelta;
          const loadedSceneId = get().loadedScene?.sceneId ?? null;
          if (delta && delta.sceneId !== loadedSceneId) invalidateSceneDocs(delta.sceneId);
          const mapData = delta
            ? mergeMapDelta(
                get().mapData as SerializedMapData | null,
                delta,
                get().you?.role,
                loadedSceneId,
              )
            : get().mapData;
          set({
            session: {
              ...session,
              modules: { ...session.modules, [msg.module]: state },
            },
            mapData,
          });
          // Fog switched on or off, or a level losing cleared cells, changes the player's cut,
          // and geometry arriving comes as a delta but geometry leaving never does. So the
          // client treats those writes as a document event and re-fetches its own cut, the
          // same path a reload takes. A stroke that only clears, the common case, does not:
          // its new ground arrives as a delta with it. The DM is skipped — their copy is the
          // file, untouched, whatever the fog does.
          if (msg.module === 'fog' && get().you?.role !== 'dm') recutScenes(fogRecuts(session.modules.fog, state));
          break;
        }

        case 'scene-changed': {
          const session = get().session;
          if (!session) break;
          // The held document stays: GameRenderer sees active ≠ loaded and swaps to the new
          // scene's document without ever rendering nothing (F1). `mapId` keeps the scene
          // list honest when the change is a republish of the scene being played.
          announceRepublish(session, msg.sceneId, msg.mapId);
          // F19: the live scene reaches players even when it is marked hidden; the DM is warned.
          if (msg.hidden && get().you?.role === 'dm') notify.warning('This scene was hidden; players see it now');
          const scenes = session.scenes.map((s) =>
            s.id === msg.sceneId ? { ...s, mapId: msg.mapId } : s,
          );
          set({ session: { ...session, activeSceneId: msg.sceneId, scenes } });
          break;
        }

        case 'prep-changed':
          // Prep only: the map stays as it is. Another scene's prep is fetched when it is opened.
          if (msg.sceneId === get().session?.activeSceneId) set({ prepRevision: get().prepRevision + 1 });
          break;

        case 'player-joined':
        case 'player-left': {
          const session = get().session;
          if (!session) break;
          // Identity is retained on leave (§2.5) — replace in place, never remove.
          const known = session.players.find((p) => p.identityId === msg.player.identityId);
          const players = known
            ? session.players.map((p) =>
                p.identityId === msg.player.identityId ? msg.player : p,
              )
            : [...session.players, msg.player];
          // §2.4.3 — a log line only when presence actually changed. A re-`join`
          // (SessionControls' snapshot refetch) re-announces someone already
          // connected; that is not an arrival and must not read as one.
          const changed = known?.connected !== msg.player.connected;
          const presence = changed
            ? [
                ...get().presence,
                {
                  id: `${msg.player.identityId}:${Date.now()}`,
                  at: Date.now(),
                  name: msg.player.name,
                  kind: msg.player.connected ? ('joined' as const) : ('left' as const),
                },
              ].slice(-100)
            : get().presence;
          set({ session: { ...session, players }, presence });
          break;
        }

        case 'session-ended':
          // Table reset: a DM seat is told the session that replaces this one, and follows it.
          if (msg.next && followNewSession(msg.next.inviteCode)) break;
          // Terminal. Retrying is pointless — the session is gone, so the upgrade
          // would 401 forever and the UI would sit on "reconnecting" for good.
          get().client?.close();
          clearSeat();
          set({ client: null, sessionEnded: true, connection: 'closed' });
          break;

        case 'error':
          // A server on a newer protocol will refuse every reconnect the same way: stop here
          // rather than retry for ever, and let the page offer the reload (12.2).
          if (msg.code === 'protocol-mismatch') {
            get().client?.close();
            set({ client: null, tableUpdated: true, connection: 'closed' });
          }
          // Recorded, never rendered from here — the module whose command was refused owns
          // the wording. A locked door is the DM's drama, not a stack trace.
          set({ lastError: { code: msg.code, message: msg.message, at: Date.now() } });
          break;

        case 'mark': {
          // This seat drew its own marks as it made them (`placeMark`); the echo is skipped.
          const { event } = msg;
          const me = get().you;
          // Table fix pass, decision d: a clear takes a standing template off every seat,
          // the DM's own included.
          if (event.mark.kind === 'clear') {
            useMarks.getState().drop(event.mark.id);
            break;
          }
          if (event.from === me?.identityId) {
            // …and this seat's own template is re-keyed to the id that clear will name.
            if (event.mark.kind === 'template') adoptOwnTemplate(event.mark, event.from, event.id, event.sceneId);
            break;
          }
          receiveMark(event.mark, event.from, Date.now(), { id: event.id, ttlMs: event.ttlMs, sceneId: event.sceneId });
          // The DM's pull recentres every player camera on the ping (plan 4.3).
          if (event.mark.kind === 'ping' && event.mark.pull && me?.role !== 'dm') {
            const { x, y } = event.mark;
            set({ cameraPull: { x, y, at: Date.now() } });
            // Lazy: the camera reaches into the engine, which the store has no other use for.
            void import('../renderer/camera')
              .then(({ frameWorldPoint }) => frameWorldPoint(x, y))
              .catch(() => {
                /* no renderer mounted (tests, the lobby): the pull has nothing to move */
              });
          }
          break;
        }

        case 'roll-requested':
          set({ rollRequested: { ...msg.request, at: Date.now() } });
          break;

        case 'effects-ended':
          set({ effectsEnded: { sceneId: msg.sceneId, ended: msg.ended, at: Date.now() } });
          break;

        case 'history':
          set({ history: { undo: msg.undo, redo: msg.redo } });
          break;

        case 'view-request': {
          // Bot step B: the players' view, drawn by a hidden page of its own and uploaded. Nothing
          // here is read by it or changed for it. Loaded on the first ask, so a table never asked
          // pays nothing.
          const { you, session, token } = get();
          if (you?.role !== 'dm' || !session || !token) break;
          const { requestId, sceneId, viewToken } = msg;
          void import('../view/frameHost').then(({ answerViewRequest }) =>
            answerViewRequest({ requestId, sceneId, viewToken }, { sessionId: session.sessionId, dmToken: token }),
          );
          break;
        }

        default:
          // ponytail: dm-* and pong land here. Nothing reads them from the store —
          // components that care add their cases.
          break;
      }
    } finally {
      applyingRemote = false;
    }
    // After the flag is down, so what waited for the link can be sent from the listener.
    if (reopened && msg.type === 'session-state') {
      reopened = false;
      set({ reconnects: get().reconnects + 1 });
    }
  },

  sendCommand: (module, action, payload, group, streamed) => {
    trySendCommand(module, action, payload, group, streamed);
  },

  sendMark: (mark) => {
    if (applyingRemote) return;
    transmit({ type: 'mark', mark });
  },

  sendHistory: (op) => {
    transmit({ type: 'history', op });
  },
}));

// --- Selectors (D8) ---------------------------------------------------------
// The two hooks module UI is allowed to know about. Everything a rolls/tokens
// panel needs — "who am I" and "what is my module's state" — comes from here, so
// modules never reach into the store shape and the shape stays free to change.

/** Your role at this table; `undefined` until the join snapshot lands. */
export const useRole = (): Role | undefined => useSessionStore((s) => s.you?.role);

/**
 * The scene whose map is on screen. Through a scene switch the outgoing map stays up until the
 * new one lands (`loadedScene`), and what is drawn on a map belongs to that map's scene: a layer
 * keyed on `activeSceneId` would put the next scene's tokens, lights and pins on the old map.
 * Usable as a selector too.
 */
export const shownSceneId = (s: Pick<SessionStore, 'loadedScene' | 'session'> = useSessionStore.getState()): string | null =>
  s.loadedScene?.sceneId ?? s.session?.activeSceneId ?? null;

/**
 * This tab's role, known before the join snapshot names it: the seat's own pass carries it (the
 * server signs the role into the token), whether it is in hand or still saved for a refresh to
 * take back. A refreshed table draws its first frame before `resumeSeat` has reconnected, so
 * the saved seat is the one thing that can say "player" by then. Undefined when nothing says.
 * Usable as a selector too.
 */
export function seatRole(s: Pick<SessionStore, 'you' | 'token'> = useSessionStore.getState()): Role | undefined {
  if (s.you) return s.you.role;
  let token = s.token;
  if (!token) {
    try {
      token = (JSON.parse(sessionStorage.getItem(SEAT_KEY) ?? 'null') as Partial<SavedSeat> | null)?.token ?? null;
    } catch {
      token = null;
    }
  }
  const role = typeof token === 'string' ? tokenSeat(token)?.role : undefined;
  return role === 'dm' || role === 'player' ? role : undefined;
}

/**
 * A module's slice of the session snapshot, already redacted for you by the
 * server (D4). `undefined` before the snapshot arrives or if the module is not
 * registered server-side — callers render an empty state, they never assume.
 */
export const useModuleState = <T,>(moduleName: string): T | undefined =>
  useSessionStore((s) => s.session?.modules[moduleName] as T | undefined);

/**
 * Resolves with the first `session-state` snapshot (immediately if one already landed),
 * or `null` if none arrives within `timeoutMs`. `connect()` only opens the socket — the
 * snapshot (§2.5, `activeSceneId` + `scenes` included) follows async over the wire — so
 * JoinSession's prefetch has to wait for it before it knows what to warm.
 */
export function waitForSessionSnapshot(timeoutMs = 5000): Promise<SessionState | null> {
  const existing = useSessionStore.getState().session;
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      unsub();
      resolve(null);
    }, timeoutMs);
    const unsub = useSessionStore.subscribe((state) => {
      if (state.session) {
        clearTimeout(timer);
        unsub();
        resolve(state.session);
      }
    });
  });
}

/**
 * Reconnect with the seat a refresh threw away. No-op when already connected,
 * after session-ended or a refused seat, or with nothing saved. A seat whose
 * session ended (or whose token ran out) while the tab was away fails its first
 * reopen; the client then asks the server whether the seat still stands, and a
 * refused one stops with `seatRefused` instead of reconnecting for good.
 */
export function resumeSeat(): void {
  const store = useSessionStore.getState();
  if (store.client || store.sessionEnded || store.seatRefused || store.tableUpdated) return;
  try {
    const raw = sessionStorage.getItem(SEAT_KEY);
    if (!raw) return;
    const seat = JSON.parse(raw) as SavedSeat;
    if (typeof seat.token !== 'string') return;
    if (seat.inviteCode) store.setInviteCode(seat.inviteCode);
    store.connect(seat.token, seat.url);
  } catch {
    /* corrupted or unavailable seat: land on the lobby instead of crashing */
  }
}

/**
 * Table reset: the DM's seat moves to the session that replaced this one, on the same server.
 * A DM token names the campaign, not the session, so the same token opens the new table, and
 * the new code is the one the Invite card shows. Whichever arrives first moves the seat (the
 * reset's own answer or `session-ended` with `next`); the other then finds it already there.
 * False when this seat has no token to move with.
 */
export function followNewSession(inviteCode: string): boolean {
  const store = useSessionStore.getState();
  if (!store.token) return false;
  if (store.client && store.inviteCode === inviteCode) return true;
  let url: string | undefined;
  try {
    const raw = sessionStorage.getItem(SEAT_KEY);
    url = raw ? (JSON.parse(raw) as SavedSeat).url : undefined;
  } catch {
    /* no saved seat: the default server, as the first connect had */
  }
  store.setInviteCode(inviteCode);
  store.connect(store.token, url);
  return true;
}
