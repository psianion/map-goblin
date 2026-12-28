// A seat with no network: a real connection on a fake socket, which folds what it is sent the way
// the table client does (session/client/src/session/store.ts), so a test can hold it against the
// snapshot the server would send that seat now.

import type { ClientMessage, PlayerInfo, ServerMessage, SessionState } from '@dnd/core/src/shared/protocol'
import type { Viewer } from '@dnd/mechanics/contract'
import { applyForward, type JournalChange } from '@dnd/mechanics/record'
import { PROTOCOL_VERSION } from '../config'
import { ClientConnection, type Identity } from './ClientConnection'
import type { SessionManager } from './SessionManager'

export type Sent = ServerMessage & { n?: number; seq?: number }

export interface SeatOptions {
  /** Joins with `acks`: says which frames it applied. Default true. */
  acks?: boolean
  /** Applies and answers a frame as it arrives; false: only when `read` is called. Default true. */
  prompt?: boolean
}

export function foldingSeat(sessions: SessionManager, identity: Identity, { acks = true, prompt = true }: SeatOptions = {}) {
  const frames: Sent[] = []
  const bytes: number[] = []
  const waiting: string[] = []
  const errors: string[] = []
  let hear: (raw: string) => void = () => {}
  let state: SessionState | null = null
  let you: PlayerInfo | null = null
  let read = 0
  const seqs = new Map<string, number>()

  const say = (msg: ClientMessage): void => hear(JSON.stringify(msg))
  const follow = (module: string, seq: number | undefined): void => {
    if (seq !== (seqs.get(module) ?? 0) + 1) throw new Error(`${module} frame ${seq} does not follow ${seqs.get(module)}`)
    seqs.set(module, seq)
  }
  const apply = (msg: Sent): void => {
    switch (msg.type) {
      case 'session-state': {
        you = msg.you
        if ('kept' in msg) {
          state = { ...msg.state, modules: state!.modules }
          break
        }
        state = msg.state
        seqs.clear()
        break
      }
      case 'state-update':
        follow(msg.module, msg.seq)
        state = { ...state!, modules: { ...state!.modules, [msg.module]: msg.state } }
        break
      case 'state-patch':
        follow(msg.module, msg.seq)
        state = { ...state!, modules: { ...state!.modules, [msg.module]: applyForward(state!.modules[msg.module], msg.changes as JournalChange[]) } }
        break
      case 'scene-changed':
        state = {
          ...state!,
          activeSceneId: msg.sceneId,
          scenes: state!.scenes.map((s) => (s.id === msg.sceneId ? { ...s, mapId: msg.mapId } : s)),
        }
        break
      case 'player-joined':
      case 'player-left': {
        const known = state!.players.some((p) => p.identityId === msg.player.identityId)
        state = {
          ...state!,
          players: known ? state!.players.map((p) => (p.identityId === msg.player.identityId ? msg.player : p)) : [...state!.players, msg.player],
        }
        break
      }
      case 'error':
        errors.push(msg.message)
        break
    }
    if (msg.n !== undefined) read = msg.n
  }
  const readAll = (): void => {
    if (!waiting.length) return
    const before = read
    for (const raw of waiting.splice(0)) apply(JSON.parse(raw) as Sent)
    if (acks && read > before) say({ type: 'ack', n: read } as ClientMessage)
  }
  let hangUp: (code: number) => void = () => {}
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    on(event: string, handler: never) {
      if (event === 'message') hear = handler
      if (event === 'close') hangUp = handler
    },
    send(raw: string, written?: () => void) {
      frames.push(JSON.parse(raw) as Sent)
      bytes.push(Buffer.byteLength(raw))
      waiting.push(raw)
      written?.()
      if (prompt) readAll()
    },
    ping() {},
    close() {},
    terminate() {},
  }
  const conn = new ClientConnection(socket as never, identity)
  sessions.accept(conn)
  const join = (more: { full?: true } = {}): void =>
    say({ type: 'join', protocolVersion: PROTOCOL_VERSION, patches: true, ...(acks ? { acks: true } : {}), ...more } as ClientMessage)
  join()
  let seq = 0
  const viewer: Viewer = { role: identity.role, identityId: identity.identityId }
  return {
    viewer,
    frames,
    bytes,
    errors,
    say,
    join,
    read: readAll,
    leave: () => hangUp(1001),
    socket,
    command: (module: string, action: string, payload: unknown, streamed?: true) =>
      say({ type: 'command', module, action, payload, seq: ++seq, ...(streamed ? { streamed } : {}) }),
    history: (op: 'undo' | 'redo') => say({ type: 'history', op }),
    /** What this seat holds, as JSON keeps it. */
    held: () => plain(state) as SessionState,
    /** The snapshot the server would send this seat now, as JSON keeps it. */
    view: () => plain(sessions.viewSnapshot(identity.sessionId, viewer)) as SessionState,
    you: () => you,
  }
}

export type FoldingSeat = ReturnType<typeof foldingSeat>

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null))
