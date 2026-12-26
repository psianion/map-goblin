// The bot as a persistent table-watcher (plan §4). One socket per live session, holding the
// campaign's own service token, consuming the same stream a player's client does.
//
// No discord.js and no `ws` type in the signatures: the socket constructor is injected, so
// every reconnect, heartbeat and resync path in here is exercised against a fake in tests.
// The wire types are re-declared rather than imported from the game server — the bot depends
// on the protocol, not on the server package.

import { log as defaultLog } from '../lib/log'

/** Must match the server's PROTOCOL_VERSION, or the join frame is refused outright. */
export const PROTOCOL_VERSION = 7

export interface PlayerInfo {
  identityId: string
  name: string
  role: 'dm' | 'player'
  connected: boolean
  /** The Discord account this seat signed in with; absent for a guest (protocol.ts). */
  discord?: { id: string; name: string; avatar?: string }
}

export interface SceneRef {
  id: string
  name: string
  mapId: string | null
}

export interface SessionState {
  protocolVersion: number
  sessionId: string
  campaignId: string
  activeSceneId: string | null
  scenes: SceneRef[]
  players: PlayerInfo[]
  modules?: Record<string, unknown>
}

export interface DoorFlags {
  open: boolean
  locked: boolean
  revealed: boolean
}

/** One table-log line, as doors and fog carry them: an id, a verb and a target id — the
 * words are the reader's side (session-log.ts, same split as the table client). */
export interface WireLogEntry {
  id: string
  at: number
  /** Server-stamped roster name of the seat that acted. */
  actor: string
  action: string
  sceneId: string
  targetId?: string
}

/** The `doors` module's whole state, as it arrives on every state-update. */
export interface DoorsState {
  byScene: Record<string, Record<string, DoorFlags>>
  log?: WireLogEntry[]
}

/** One dice roll (or typed post) off the `rolls` module's log. Every string was capped and
 * stamped server-side; the bot only prints them. */
export interface WireRollEvent {
  id: string
  at: number
  /** The seat that rolled, stamped server-side. */
  identityId?: string
  playerName?: string
  characterName?: string
  title?: string
  formula?: string
  breakdown?: string
  description?: string
  text?: string
  total?: number
  visibility?: string
  /** What the roll was, when the sheet link said (`ROLL_KINDS` on the game side). Absent on
   * rows written before it. */
  kind?: string
  /** What was rolled — "Perception", "Longsword". */
  subject?: string
}

export interface RollsState {
  log?: WireRollEvent[]
}

/** Fog carries the same log shape as doors. Room ids stay nobody's business here — the
 * server's redactor already decides which rooms reach a player document. */
export interface FogState {
  log?: WireLogEntry[]
}

/** A trigger's log line arrives with its sentence already written server-side. */
export interface WireTriggerEntry {
  id: string
  at: number
  text: string
}

/** A card the DM shared with the whole table (`share-note` / `share-card`). Session-scoped,
 * not per scene, and already redacted to what every role may read. */
export interface WireJournalEntry {
  id: string
  at: number
  kicker: 'place' | 'person' | 'missive' | 'lore'
  title: string
  body: string
  imageKeys?: string[]
  sceneId?: string
}

export interface StoryWire {
  handouts?: { id: string; assetId?: string; text?: string; caption?: string }[]
  shown?: { handoutId: string; audience: 'all' | string[]; shownAt: number } | null
}

export interface TriggersState {
  byScene?: Record<string, { log?: WireTriggerEntry[] }>
  journal?: WireJournalEntry[]
}

/** A combatant: what `/initiative` finds the right one by, and what the board lists. */
export interface WireInitiativeEntry {
  key: string
  name: string
  /** `pc` belongs to a seat; `npc` to the DM. */
  kind?: 'pc' | 'npc'
  /** The table seat that owns it, when a linked player claimed the token. */
  identityId?: string
  /** The table token the turn ring is drawn on. */
  tokenId?: string
  initiative: number | null
  /** No seated player is sent this combatant (hidden, in fog, on another floor): Discord is not told of it. */
  unseen?: true
}

/**
 * The initiative tracker as it arrives: the sentences the thread mirrors, the roster
 * `/initiative` resolves a Discord member against, and the round and turn the board shows.
 * Once running, `entries` *is* the turn order and `turn` indexes into it.
 */
export interface InitiativeState {
  status?: 'idle' | 'gathering' | 'running'
  /** 0 while gathering; 1 on the first locked round. */
  round?: number
  turn?: number
  entries?: WireInitiativeEntry[]
  /** `unseen`: the line names a combatant no seated player is sent, so the thread leaves it out. */
  log?: (WireTriggerEntry & { unseen?: true })[]
}

/** A placed token: what the map snapshot draws, plus what the board reads off a PC. */
export interface WireToken {
  id: string
  name: string
  /** Centre, in grid cells. */
  x: number
  y: number
  size: string
  disposition: string
  /** DM-only. The bot's observer holds the DM's seat, so these do arrive here. */
  hidden: boolean
  /** `pc` belongs to a seat. Absent reads as `npc`. */
  kind?: 'pc' | 'npc' | 'monster'
  /** identityId of the seat that owns it. */
  ownerId?: string | null
  hp?: { current: number; max: number }
  /** Who may see the hit points: the DM, the owner too, or everyone. */
  showHp?: 'dm' | 'owner' | 'all'
  conditions?: string[]
  /** The linked D&D Beyond sheet — display data only. */
  sheet?: {
    name: string
    id?: string
    url?: string
    avatar?: string
    classes?: { name: string; level: number }[]
    level?: number
  }
}

/** A character as the campaign keeps it, placed or not: what the board reads off a PC nobody has put on the map. */
export type WireTokenDef = Pick<WireToken, 'name' | 'kind' | 'hp' | 'showHp' | 'conditions' | 'sheet'> & {
  /** identityId of the seat that picked it. */
  ownerIdentityId?: string
}

/** The `tokens` module's whole state: placed tokens keyed scene → token id, and the campaign's characters. */
export interface TokensState {
  library?: Record<string, WireTokenDef>
  byScene: Record<string, Record<string, WireToken>>
}

export type GoblinEvent =
  | { type: 'session-state'; state: SessionState }
  | { type: 'player-joined'; player: PlayerInfo }
  | { type: 'player-left'; player: PlayerInfo }
  | { type: 'scene-changed'; sceneId: string }
  /** `next`: the DM reset the table, and this session is the one that replaces it. */
  | { type: 'session-ended'; next?: { sessionId: string; inviteCode: string } }
  | { type: 'dm-disconnected' }
  | { type: 'dm-reconnected' }
  | { type: 'doors'; state: DoorsState }
  /** Where everyone is standing — the overlay the recap snapshot draws (§5). */
  | { type: 'tokens'; state: TokensState }
  /** The session thread's feed (session-log.ts): dice, fog lines, trigger text. */
  | { type: 'rolls'; state: RollsState }
  | { type: 'fog'; state: FogState }
  | { type: 'triggers'; state: TriggersState }
  | { type: 'initiative'; state: InitiativeState }
  /** The DM's handouts and what is on show.  is 'all' or the seats it is for. */
  | { type: 'story'; state: StoryWire }
  /** The table left or re-entered its lobby. */
  | { type: 'table'; state: { started?: boolean } }
  /** The socket went away. `fatal` means it is not coming back — a version the bot cannot
   *  speak — so the caller should surface it rather than wait for a reconnect. */
  | { type: 'closed'; fatal: boolean }

export interface SocketLike {
  on: (event: string, listener: (...args: unknown[]) => void) => unknown
  send: (data: string) => void
  close: () => void
  /** ws's readyState (1 = OPEN). Absent on a fake counts as open. */
  readyState?: number
}

const SOCKET_OPEN = 1

export type SocketFactory = (url: string) => SocketLike

export interface ObserverOptions {
  /** GOBLIN_SERVER_URL — the http(s) origin; the ws scheme is derived from it. */
  baseUrl: string
  token: string
  createSocket: SocketFactory
  /** Ping interval; a heartbeat that finds the previous pong still missing hangs up. */
  heartbeatMs?: number
  maxBackoffMs?: number
  logger?: Pick<typeof defaultLog, 'warn' | 'info'>
}

export interface Observer {
  /** Returns the unsubscribe. */
  subscribe: (listener: (event: GoblinEvent) => void) => () => void
  /**
   * Run a command on the table over the seat this observer already holds.
   *
   * The bot was receive-only until initiative gave it something to say. It does not need a
   * second credential or an HTTP route to say it: the socket is open, authenticated with the
   * campaign's service token, and its seat carries the DM role — so a Discord player's
   * initiative arrives by exactly the frame the DM's own client would have sent.
   *
   * False means there was no live seat to say it through (mid-reconnect, or the table closed);
   * the caller should tell the person in Discord rather than assume it landed. Delivery past
   * that point is the socket's business — the server answers a refusal with an `error` frame,
   * which nothing here is waiting on.
   */
  command: (module: string, action: string, payload: unknown) => boolean
  /** Health: joined on an open socket, and how many reconnects the current outage has cost. */
  state: () => { connected: boolean; attempts: number }
  stop: () => void
}

const HEARTBEAT_MS = 30_000
const MAX_BACKOFF_MS = 30_000
const FIRST_BACKOFF_MS = 1_000

/** `http://host` → `ws://host/ws?token=…`. The server reads only the query param, but the
 * path is the one the client uses and a proxy in front of it may care. */
export function socketUrl(baseUrl: string, token: string): string {
  const url = new URL(baseUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = '/ws'
  url.search = `?token=${encodeURIComponent(token)}`
  return url.toString()
}

export function createObserver(options: ObserverOptions): Observer {
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS
  const maxBackoffMs = options.maxBackoffMs ?? MAX_BACKOFF_MS
  const logger = options.logger ?? defaultLog

  const listeners = new Set<(event: GoblinEvent) => void>()
  let socket: SocketLike | null = null
  let heartbeat: ReturnType<typeof setInterval> | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let attempts = 0
  let stopped = false
  /** A ping is outstanding. A second heartbeat finding it still true means nobody is home. */
  let awaitingPong = false
  /** The server has answered the join frame; only then will it accept a command. */
  let joined = false
  let seq = 0

  function emit(event: GoblinEvent): void {
    for (const listener of listeners) listener(event)
  }

  function teardown(): void {
    if (heartbeat) clearInterval(heartbeat)
    heartbeat = null
    socket = null
    awaitingPong = false
    joined = false
  }

  function reconnect(fatal: boolean): void {
    teardown()
    emit({ type: 'closed', fatal })
    if (stopped || fatal) return
    attempts += 1
    const delay = Math.min(maxBackoffMs, FIRST_BACKOFF_MS * 2 ** (attempts - 1))
    logger.info('goblin observer reconnect attempt', { attempt: attempts, delayMs: delay })
    retry = setTimeout(connect, delay)
  }

  function connect(): void {
    if (stopped) return
    retry = null
    // One `settled` per socket: a failing connection fires 'error' *and* 'close', and two
    // reconnects from one death is how a backoff turns into a storm.
    let settled = false
    const die = (fatal: boolean): void => {
      if (settled) return
      settled = true
      reconnect(fatal)
    }

    const current = options.createSocket(socketUrl(options.baseUrl, options.token))
    socket = current

    current.on('open', () => {
      // The join frame has to be first or the server refuses everything after it.
      current.send(JSON.stringify({ type: 'join', protocolVersion: PROTOCOL_VERSION }))
      logger.info('goblin observer connected', { attempt: attempts })
      awaitingPong = false
      heartbeat = setInterval(() => {
        if (awaitingPong) {
          logger.warn('goblin observer heartbeat missed', {})
          // die() first: closing the socket fires its own 'close', and whichever call gets
          // there first is the one whose `fatal` flag the subscribers see.
          die(false)
          current.close()
          return
        }
        awaitingPong = true
        current.send(JSON.stringify({ type: 'ping', t: Date.now() }))
      }, heartbeatMs)
    })

    current.on('message', (raw: unknown) => {
      const message = parse(raw)
      if (!message) return
      if (message.type === 'pong') {
        awaitingPong = false
        return
      }
      if (message.type === 'error') {
        // A protocol mismatch is a build problem, not a network one — retrying it forever
        // just hides the fact that the bot and the server disagree.
        const fatal = (message as { code?: unknown }).code === 'protocol-mismatch'
        if (fatal) logger.warn('goblin observer refused', { code: 'protocol-mismatch' })
        die(fatal)
        current.close()
        return
      }
      const event = toEvent(message)
      if (!event) return
      // A snapshot means the socket is healthy — the next drop starts its backoff over.
      if (event.type === 'session-state') {
        attempts = 0
        joined = true
      }
      emit(event)
    })

    current.on('close', () => die(false))
    current.on('error', () => die(false))
  }

  connect()

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    state: () => ({
      connected: !!socket && joined && (socket.readyState ?? SOCKET_OPEN) === SOCKET_OPEN,
      attempts,
    }),
    command: (module, action, payload) => {
      // `joined`, not merely "the socket object exists": the server refuses everything sent
      // before the join frame is answered, so a command posted into that window is dropped
      // silently — worse than reporting it never went.
      const live = socket
      // A socket that is closing still accepts `send` without throwing and drops the frame;
      // seen live once when the observer reconnected mid-command. Report it as not sent.
      if (!live || !joined || (live.readyState ?? SOCKET_OPEN) !== SOCKET_OPEN) return false
      seq += 1
      try {
        live.send(JSON.stringify({ type: 'command', module, action, payload, seq }))
        return true
      } catch {
        return false
      }
    },
    stop: () => {
      stopped = true
      if (retry) clearTimeout(retry)
      retry = null
      const current = socket
      teardown()
      current?.close()
      listeners.clear()
    },
  }
}

function parse(raw: unknown): Record<string, unknown> | null {
  try {
    const text = typeof raw === 'string' ? raw : String(raw)
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

/** The subset of the server's messages the bot acts on. Everything else is somebody's
 * business, not the bot's, and is dropped rather than typed. */
function toEvent(message: Record<string, unknown>): GoblinEvent | null {
  switch (message.type) {
    case 'session-state':
      return { type: 'session-state', state: message.state as SessionState }
    case 'player-joined':
      return { type: 'player-joined', player: message.player as PlayerInfo }
    case 'player-left':
      return { type: 'player-left', player: message.player as PlayerInfo }
    case 'scene-changed':
      return { type: 'scene-changed', sceneId: String(message.sceneId) }
    case 'session-ended': {
      // A table reset names the session that replaces this one (DM seats only, the bot's included).
      const next = message.next as { sessionId?: unknown; inviteCode?: unknown } | undefined
      return typeof next?.sessionId === 'string' && typeof next.inviteCode === 'string'
        ? { type: 'session-ended', next: { sessionId: next.sessionId, inviteCode: next.inviteCode } }
        : { type: 'session-ended' }
    }
    case 'dm-disconnected':
      return { type: 'dm-disconnected' }
    case 'dm-reconnected':
      return { type: 'dm-reconnected' }
    case 'state-update':
      if (message.module === 'doors') return { type: 'doors', state: message.state as DoorsState }
      if (message.module === 'tokens') return { type: 'tokens', state: message.state as TokensState }
      if (message.module === 'rolls') return { type: 'rolls', state: message.state as RollsState }
      if (message.module === 'fog') return { type: 'fog', state: message.state as FogState }
      if (message.module === 'triggers')
        return { type: 'triggers', state: message.state as TriggersState }
      if (message.module === 'story') return { type: 'story', state: message.state as StoryWire }
      if (message.module === 'table') return { type: 'table', state: message.state as { started?: boolean } }
      if (message.module === 'initiative')
        return { type: 'initiative', state: message.state as InitiativeState }
      return null
    default:
      return null
  }
}
