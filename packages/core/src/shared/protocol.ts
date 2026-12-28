// src/shared/protocol.ts
// Session wire protocol — shared by @dnd/server and @dnd/session-client.
// Pure types + two constants; no runtime deps.

import type { AnyChild, Room, WallSegment } from './types';

export const PROTOCOL_VERSION = 7;

/**
 * The close code of a socket whose seat was taken by a newer socket on the same identity (a
 * second tab or device). The client must not reconnect on it: that would take the seat back
 * and close the other one, which reconnects in turn, for ever.
 */
export const SEAT_TAKEN_CLOSE_CODE = 4001;
// v7 (table lobby pass) — the `table` slice says whether the table has started, so a client
// from before it would mount the map in a lobby and have every move refused. A command may
// carry a `group` (steps the DM's undo merges into one); new `history` frames both ways.
// v6 (table v2) — `modules` gains { story, pins, table }; tokens carry kind, hp, ac, speed,
// nameplate, showHp, conditions, effects and a PC's owner (hp/ac redacted by `showHp`); rolls
// carry a `mode` (public / dm / gmonly / blind, redacted per viewer), roll requests, rollable
// tables and saved rolls. New frames: `mark` both ways (pings, rulers, templates, drawings:
// ephemeral, never module state), `roll-requested` to the seats a request names, and
// `effects-ended` to the DM when a round runs a timer out.
// `modules` gains { fog: FogState, doors: DoorsState } in snapshots, redacted per viewer.
// A fog `state-update` may carry a `mapDelta` field: the map slices of the rooms that
// change just made available to that viewer (S3 D5).
// v4 (M4) — `modules` gains { triggers: TriggersState }, redacted per viewer: a player's
// slice holds only prompts/log lines addressed to them, never a trigger definition or which
// ones have fired.
// v5 — `modules` gains { initiative: InitiativeState }, unredacted: the tracker is the one
// thing every seat at the table has to read the same way. A client that does not know the
// slice would sit through a whole fight with no tracker and no way to say it was missing
// one, which is what the version gate is for.

export type Role = 'dm' | 'player';

export interface PlayerInfo {
  identityId: string;
  name: string;
  role: Role;
  connected: boolean;
  /** The Discord account this seat signed in with; absent for a guest. Additive: absent from a server before it. */
  discord?: { id: string; name: string; avatar?: string };
  /** The Discord bot's service seat, not a person. Additive: absent from a server before it. */
  service?: true;
}

export interface SessionState {
  protocolVersion: number;
  sessionId: string;
  campaignId: string;
  /** The campaign's own name, for the lobby header. Additive: absent from a server before it. */
  campaignName?: string;
  /** The campaign's cover picture, for `GET /api/assets/:id`; absent when it has none. Additive. */
  coverAssetId?: string;
  activeSceneId: string | null;
  /** Metadata only — map data fetched via HTTP. `mapId` changes when a scene is republished. */
  scenes: { id: string; name: string; mapId: string }[];
  players: PlayerInfo[];
  /** Per-module slices, redacted for the viewer receiving them (S2, D4). */
  modules: Record<string, unknown>;
}

/** One layer's worth of newly available geometry, shaped to be merged by layer id. */
export interface MapDeltaLayer {
  id: string;
  rooms: Room[];
  children: AnyChild[];
  standaloneWalls: WallSegment[];
  /**
   * The layer's rock lines (`DungeonLayer.rockLines`) for every room the seat now holds; absent
   * on a layer with none. Spelled out as `lockMask` is, to keep clear of the store's module.
   */
  rockLines?: { kind?: 'cliff'; edge: [number, number][]; closed: boolean; runs: [number, number][][]; half?: number }[];
}

/**
 * §2.1/D5 — rides on the `fog` state-update that reveals the rooms it carries, so a client
 * never knows a room is revealed before it has the geometry to draw. Placement JSON only:
 * textures shipped with the asset packs at join. Written by the server's redactor
 * (`session/server/src/fog/redactMap.ts`), merged by the client's `mergeMapDelta`.
 */
export interface MapDelta {
  sceneId: string;
  layers: MapDeltaLayer[];
  /** `SerializedMapData.openGround`, when this mutation first hands the seat outdoor ground. */
  openGround?: { levelId: string; rings: [number, number][][] }[];
}

/** A world-space point (1 unit = 1 grid cell). */
export interface MarkPoint {
  x: number;
  y: number;
}

/**
 * v6 — what a pointer tool draws for everyone, for a moment. Ephemeral by design: the server
 * validates and relays a mark, never stores it, so a reconnect sees none (plan 4.3).
 * `pull` (a ping that recentres every player camera), `template` and `draw` are the DM's.
 */
export type Mark =
  | { kind: 'ping'; x: number; y: number; pull?: boolean }
  | { kind: 'ruler'; from: MarkPoint; to: MarkPoint }
  /** `toward` aims a cone or a line. */
  /**
   * `toward` aims a cone or a line. A template stands until its author or the DM clears it by
   * the id it was relayed with (`MarkEvent.id`), and a seat that joins later is sent it.
   */
  | { kind: 'template'; shape: 'circle' | 'cone' | 'square' | 'line'; origin: MarkPoint; size: number; toward?: MarkPoint }
  /** `ttl` in ms, clamped by the server. */
  | { kind: 'draw'; points: [number, number][]; ttl: number }
  /** Removes a standing template, named by the `MarkEvent.id` it was relayed with. */
  | { kind: 'clear'; id: string };

/** A mark as relayed: stamped by the server with who, when, where and how long it lives. */
export interface MarkEvent {
  id: string;
  from: string;
  at: number;
  sceneId: string | null;
  /** The client drops the mark this long after `at`; 0 = it stands until a `clear` names it. */
  ttlMs: number;
  mark: Mark;
}

/** v6 — a DM's roll request as its target seats see it arrive (board 20). */
export interface RollRequestNotice {
  requestId: string;
  label: string;
  ability?: string;
  dc?: number;
  /** null = every player. */
  targets: string[] | null;
}

/** v7 — one entry of the DM's undo or redo list, named for the button's tooltip. */
export interface HistoryStep {
  module: string;
  action: string;
}

/**
 * One changed leaf of a module's state, as `state-patch` carries it: the value now at `path`,
 * or no `after` at all where the key went away. The session record's own change shape.
 */
export type StatePatchChange = { path: readonly string[]; after?: unknown } | { path: readonly string[]; drop: number; add: unknown[] };

export type ClientMessage =
  // Token already presented at WS upgrade. `patches`: this client takes `state-patch` frames in
  // place of whole `state-update`s. Additive, so no version bump: a client that leaves it out
  // (the bot, the scripts) keeps getting every update whole. `acks` (with `patches`): this client
  // answers numbered frames with `ack`, so the server knows when it is behind, and takes a `kept`
  // session-state. `full`: on a socket already joined, send every module whole again. Both additive.
  | { type: 'join'; protocolVersion: number; patches?: true; acks?: true; full?: true }
  // The `n` of the last frame this client has applied, a few times a second at most.
  | { type: 'ack'; n: number }
  // v7 — `group`: steps with the same group from the same seat undo as one (a drag, a stroke).
  // `streamed`: one step of a move still in progress (a drag); the move that ends it is sent
  // without it. The server may hold a streamed step back from its database for a moment.
  | { type: 'command'; module: string; action: string; payload: unknown; seq: number; group?: string; streamed?: true }
  // For the server's net log, all optional (the bot sends none): the last round trip this client
  // measured (ms), whether its tab is hidden, and the longest its page stood still since the ping
  // before (ms; left out while hidden).
  | { type: 'ping'; t: number; rtt?: number; hidden?: boolean; stall?: number }
  // v6 — relayed to the session, never persisted.
  | { type: 'mark'; mark: Mark }
  // v7 — DM only.
  | { type: 'history'; op: 'undo' | 'redo' }
  // A patching client that lost its place in a module's patches asks for it whole again.
  | { type: 'resync'; module: string };

export type ServerMessage =
  // Full snapshot (join/reconnect). `catchUp`: sent instead of the updates a seat too slow for them
  // was not given, map geometry among them. `kept`, only to a client that joined with `acks` and
  // holds the modules already: `state.modules` is empty and what the client holds stands; whatever
  // changed in it follows as ordinary updates. `n`, here and below, only to such a client: the
  // frame's number on this socket, for its `ack`.
  | { type: 'session-state'; state: SessionState; you: PlayerInfo; catchUp?: true; kept?: true; n?: number }
  // `seq` only to a client that joined with `patches`: the count its patches follow on from.
  | { type: 'state-update'; module: string; state: unknown; seq?: number; n?: number }
  // Only to a client that joined with `patches`: what changed in a module since the frame
  // numbered `seq - 1`, redacted for that seat like a whole update.
  | { type: 'state-patch'; module: string; seq: number; changes: StatePatchChange[]; n?: number }
  // `mapId` lets a client key its map cache on (sceneId, mapId): a republish of the
  // active scene re-broadcasts the same sceneId with a new mapId. `hidden`: the scene is marked
  // hidden from players, and they see it now that it is live (the DM's table says so).
  | { type: 'scene-changed'; sceneId: string; mapId: string; hidden?: true }
  // DM seats only: a scene's prep was rewritten (`PUT /scenes/:id/prep`, or a republish
  // whose file carries prep), so the Prep panel refetches. It drops no map. Additive, so no version
  // bump: a client that does not know it ignores it and keeps the prep it already had.
  | { type: 'prep-changed'; sceneId: string }
  | { type: 'player-joined' | 'player-left'; player: PlayerInfo }
  | { type: 'dm-disconnected' }
  | { type: 'dm-reconnected' }
  // `next`: the session a table reset opened in place of this one. DM seats only (the bot's DM
  // socket is one), so the old group never sees the new link. Additive, like `prep-changed`.
  | { type: 'session-ended'; next?: { sessionId: string; inviteCode: string } }
  | {
      type: 'error';
      code: 'protocol-mismatch' | 'unauthorized' | 'invalid-command' | 'banned';
      message: string;
    }
  | { type: 'pong'; t: number }
  // v6 — a relayed mark, to every seat on the session.
  | { type: 'mark'; event: MarkEvent }
  // v6 — to the seats a roll request names (and the DM); the request itself is rolls state.
  | { type: 'roll-requested'; request: RollRequestNotice }
  // v6 — DM seats only: timers that ran out when the round turned.
  | { type: 'effects-ended'; sceneId: string; ended: { tokenId: string; tokenName: string; name: string }[] }
  // v7 — DM seats only: the next step each way, after every change to the lists.
  | { type: 'history'; undo: HistoryStep | null; redo: HistoryStep | null }
  // One human DM seat only: draw the players' view of `sceneId` and upload it under `requestId`
  // (`PUT /api/sessions/:id/view/:requestId`). `viewToken` is a short player pass the drawing
  // loads the table with. Additive, so no version bump: a client that does not know it ignores it.
  | { type: 'view-request'; requestId: string; sceneId: string; viewToken: string };
