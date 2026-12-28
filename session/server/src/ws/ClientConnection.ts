// One connected socket: identity, the raw write, validated receive.
// Nothing above this file touches the raw `ws` socket.

import { WebSocket, type RawData } from 'ws'
import type { ClientMessage, PlayerInfo, Role } from '@dnd/core/src/shared/protocol'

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

export class ClientConnection {
  /** Reset by every pong; SessionManager's heartbeat drops the socket at the limit. */
  missedPongs = 0
  /** The client joined with `patches`: module changes reach it as `state-patch` frames. */
  patches = false
  /** By module, what this connection holds now; the Broadcaster patches against it. */
  readonly sent = new Map<string, SentState>()
  /** The seat could not keep up: it is sent no module state until the snapshot that follows the drain. */
  behind = false
  /** Bytes of the last snapshot sent, allowed on top of the limit: a big one alone puts no seat behind. */
  snapshotBytes = 0
  /** When the last message arrived (the upgrade, before any): how long the seat has been silent. */
  lastMessageAt = Date.now()
  private fellBehind: () => void = () => {}
  private drained: () => void = () => {}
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
      this.fellBehind()
    }
    return this.behind
  }

  /** Bytes handed to the socket and not yet written out. */
  get bufferedAmount(): number {
    return this.socket.bufferedAmount
  }

  onBehind(handler: () => void): void {
    this.fellBehind = handler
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
    this.socket.on('close', handler)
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
