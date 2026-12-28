// One connected socket: identity, the raw write, validated receive.
// Nothing above this file touches the raw `ws` socket.

import { WebSocket, type RawData } from 'ws'
import type { ClientMessage, PlayerInfo, Role, ServerMessage } from '@dnd/core/src/shared/protocol'

/** Who is on the other end. In S1 this comes from the upgrade stub; A4 signs it. */
export interface Identity {
  identityId: string
  name: string
  role: Role
  sessionId: string
  campaignId: string
  /** The identity row's Discord account, when the seat signed in with one. */
  discord?: PlayerInfo['discord']
  /** One of the bot's own seats (the identity row's service mark). */
  service?: true
}

/** A module's state as this connection last got it, and the number of that frame. */
export interface SentState {
  state: unknown
  seq: number
  /** The length of the last whole frame for it, which a patch is measured against. */
  size: number
}

/**
 * Unsent bytes past which a seat is behind and its updates stop queueing. A snapshot is roughly
 * 130 KB on a real table, so past this much one snapshot is the cheaper send; and a busy table
 * writes a few KB a second to a seat, so a megabyte would be minutes of backlog.
 */
export const BEHIND_BYTES = 256 * 1024
/** With this little left to write a seat that was behind has drained, and is sent its snapshot. */
const DRAINED_BYTES = 64 * 1024

/** A frame a seat has not acknowledged for this long puts it behind: it is sent the latest, not every step. */
export const BEHIND_ACK_MS = 1500
/** The least time between two rounds of updates to a seat that is behind and has not caught up. */
export const CATCH_UP_EVERY_MS = 1000

/** What put a seat behind: bytes its socket has not taken, or frames it has not acknowledged. */
export type BehindRule = 'bytes' | 'ack'

type StateUpdate = Extract<ServerMessage, { type: 'state-update' }>

export class ClientConnection {
  /** Reset by every pong; SessionManager's heartbeat drops the socket at the limit. */
  missedPongs = 0
  /** The client joined with `patches`: module changes reach it as `state-patch` frames. */
  patches = false
  /** By module, what this connection holds now; the Broadcaster patches against it. */
  readonly sent = new Map<string, SentState>()
  /** The seat could not keep up: it is sent no module state until the snapshot that follows the drain. */
  behind = false
  /** The client joined with `acks`: its frames are numbered, and it says which it has applied. */
  acks = false
  /** The number of the last numbered frame. */
  private lastNumber = 0
  /** Numbered frames not acknowledged yet, oldest first, and when each was sent. */
  private readonly unread: { n: number; at: number }[] = []
  /** The acknowledgements lag (`BEHIND_ACK_MS`) and have not caught up since. */
  private lagging = false
  /** The newest update of each module held back while they do. */
  private readonly held = new Map<string, StateUpdate>()
  private heldTimer: NodeJS.Timeout | null = null
  /** Bytes of the last snapshot sent, allowed on top of the limit: a big one alone puts no seat behind. */
  snapshotBytes = 0
  /** When the last message arrived (the upgrade, before any): how long the seat has been silent. */
  lastMessageAt = Date.now()
  private fellBehind: (rule: BehindRule) => void = () => {}
  private drained: () => void = () => {}
  private heldDue: () => void = () => {}
  private caughtUp: () => void = () => {}
  /** Runs as each write leaves the process; the last of a backlog finds the socket drained. */
  private readonly written = (err?: Error | null): void => {
    if (!err && this.behind && this.socket.bufferedAmount <= DRAINED_BYTES) {
      this.behind = false
      this.drained()
    }
  }

  constructor(
    private readonly socket: WebSocket,
    readonly identity: Identity,
  ) {
    socket.on('pong', () => {
      this.missedPongs = 0
    })
    // `ws` reports a protocol violation — a frame over `maxPayload`, a bad opcode — by
    // closing the socket and *then* emitting 'error'. An 'error' with no listener is one
    // Node throws, so without this line a single oversized frame is not a dropped client
    // but a dead server. `ws` has already started the close; there is nothing left to do.
    socket.on('error', () => {})
  }

  /**
   * The raw write. Takes a serialized frame, not a ServerMessage, so it cannot be used
   * without having gone through redaction first: Broadcaster is its only caller (D5).
   */
  deliver(payload: string): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(payload, this.written)
  }

  /** Whether this seat is behind, marking it so when what it has not taken yet passed the limit. */
  fallsBehind(): boolean {
    if (!this.behind && this.socket.bufferedAmount > BEHIND_BYTES + this.snapshotBytes) {
      this.behind = true
      this.fellBehind('bytes')
    }
    return this.behind
  }

  /** The number the next numbered frame goes out under; undefined for a seat that acknowledges none. */
  get nextNumber(): number | undefined {
    return this.acks ? this.lastNumber + 1 : undefined
  }

  /** The frame about to be written carries `nextNumber`: it waits for its acknowledgement from now. */
  numbered(): void {
    if (this.acks) this.unread.push({ n: ++this.lastNumber, at: Date.now() })
  }

  /** Whether the acknowledgements lag, marking the seat so when the oldest one owed is too old. */
  lags(): boolean {
    const oldest = this.unread[0]
    if (!this.lagging && oldest && Date.now() - oldest.at > BEHIND_ACK_MS) {
      this.lagging = true
      this.fellBehind('ack')
    }
    return this.lagging
  }

  /** The client applied every frame up to `n`. With none owed, a seat that lagged has caught up. */
  acknowledge(n: number): void {
    while (this.unread[0] && this.unread[0].n <= n) this.unread.shift()
    if (this.lagging && this.unread.length === 0) {
      this.lagging = false
      this.caughtUp()
    }
  }

  /** Keep an update for later in place of any older one of its module; `onHeldDue` runs within a second. */
  hold(msg: StateUpdate): void {
    this.held.set(msg.module, msg)
    this.heldTimer ??= setTimeout(() => {
      this.heldTimer = null
      this.heldDue()
    }, CATCH_UP_EVERY_MS).unref()
  }

  /** A newer update of the module is on its way out: the one held is out of date. */
  forget(module: string): void {
    this.held.delete(module)
  }

  /** The updates held back, which are no longer held after this. */
  takeHeld(): StateUpdate[] {
    if (this.heldTimer) clearTimeout(this.heldTimer)
    this.heldTimer = null
    const held = [...this.held.values()]
    this.held.clear()
    return held
  }

  /** Bytes handed to the socket and not yet written out. */
  get bufferedAmount(): number {
    return this.socket.bufferedAmount
  }

  onBehind(handler: (rule: BehindRule) => void): void {
    this.fellBehind = handler
  }

  /** `handler` sends what was held back, to a seat that still lags. */
  onHeldDue(handler: () => void): void {
    this.heldDue = handler
  }

  /** `handler` sends what was held back, to a seat that has just acknowledged everything it was sent. */
  onCaughtUp(handler: () => void): void {
    this.caughtUp = handler
  }

  /** `handler` sends the snapshot that replaces everything the seat was not sent while behind. */
  onDrained(handler: () => void): void {
    this.drained = handler
  }

  /**
   * Well-formed frames go to `handler`, garbage to `onInvalid` with a reason — this file
   * answers neither, because every outbound frame leaves through the Broadcaster (D5).
   */
  onMessage(handler: (msg: ClientMessage) => void, onInvalid: (reason: string) => void): void {
    this.socket.on('message', (raw: RawData) => {
      this.lastMessageAt = Date.now()
      let parsed: unknown
      try {
        parsed = JSON.parse(raw.toString())
      } catch {
        onInvalid('malformed JSON')
        return
      }
      const msg = asClientMessage(parsed)
      if (!msg) {
        onInvalid('unrecognized message')
        return
      }
      handler(msg)
    })
  }

  onClose(handler: (code: number) => void): void {
    this.socket.on('close', (code: number) => {
      this.takeHeld()
      handler(code)
    })
  }

  /** Counts as unanswered until a pong arrives. */
  ping(): void {
    this.missedPongs++
    this.socket.ping()
  }

  close(code?: number, reason?: string): void {
    this.socket.close(code, reason)
  }

  terminate(): void {
    this.socket.terminate()
  }
}

/** Wire input is untrusted: every field a handler reads is checked here. */
function asClientMessage(value: unknown): ClientMessage | null {
  if (typeof value !== 'object' || value === null) return null
  const msg = value as Record<string, unknown>
  switch (msg.type) {
    case 'join':
      return typeof msg.protocolVersion === 'number' ? (msg as unknown as ClientMessage) : null
    case 'command':
      return typeof msg.module === 'string' &&
        typeof msg.action === 'string' &&
        typeof msg.seq === 'number' &&
        (msg.group === undefined || typeof msg.group === 'string')
        ? (msg as unknown as ClientMessage)
        : null
    case 'ack':
      return typeof msg.n === 'number' ? (msg as unknown as ClientMessage) : null
    case 'resync':
      return typeof msg.module === 'string' ? (msg as unknown as ClientMessage) : null
    case 'ping':
      return typeof msg.t === 'number' &&
        (msg.rtt === undefined || typeof msg.rtt === 'number') &&
        (msg.hidden === undefined || typeof msg.hidden === 'boolean') &&
        (msg.stall === undefined || typeof msg.stall === 'number')
        ? (msg as unknown as ClientMessage)
        : null
    // The mark itself is rebuilt field by field in ws/marks.ts; this only checks the envelope.
    case 'mark':
      return typeof msg.mark === 'object' && msg.mark !== null ? (msg as unknown as ClientMessage) : null
    case 'history':
      return msg.op === 'undo' || msg.op === 'redo' ? (msg as unknown as ClientMessage) : null
    default:
      return null
  }
}
