// A seat whose socket cannot keep up is not sent a backlog: past the limit its module frames stop,
// and it gets one fresh snapshot once the socket has drained.

import { afterEach, describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '../config'
import { ANY_ROLE, type GameModule } from '@dnd/mechanics/contract'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { ModuleRegistry } from '../modules/registry'
import { BEHIND_BYTES, ClientConnection, type Identity } from './ClientConnection'
import { SessionManager } from './SessionManager'

type Frame = { type: string; module?: string; seq?: number; catchUp?: true; state?: { modules?: { notes?: Notes } } }
interface Notes {
  text: string
  n: number
}

/** A module whose one command writes `size` fresh characters, so each frame's weight is chosen. */
const notes = (): GameModule<Notes> => ({
  name: 'notes',
  initialState: { text: '', n: 0 },
  commands: { write: ANY_ROLE },
  handler: (_action, payload, ctx) => {
    const n = ctx.state.n + 1
    ctx.setState({ text: String(n % 10).repeat((payload as { size: number }).size), n })
  },
})

/** A socket that holds what it is sent until `drain`; a fast one lets everything straight through. */
function seat(manager: SessionManager, name: string, { slow = false, patches = true, acks = false } = {}) {
  const queue: { size: number; written: () => void }[] = []
  const frames: Frame[] = []
  let onMessage: (raw: string) => void = () => {}
  let onClose: () => void = () => {}
  const socket = {
    readyState: 1,
    get bufferedAmount() {
      return queue.reduce((sum, f) => sum + f.size, 0)
    },
    send(raw: string, written: () => void = () => {}) {
      frames.push(JSON.parse(raw) as Frame)
      if (slow) queue.push({ size: raw.length, written })
      else written()
    },
    on(event: string, fn: never) {
      if (event === 'message') onMessage = fn
      if (event === 'close') onClose = fn
    },
    close() {
      onClose()
    },
    terminate() {},
  }
  const identity: Identity = { identityId: name, name, role: name === 'dm' ? 'dm' : 'player', sessionId: 's1', campaignId: 'c1' }
  const conn = new ClientConnection(socket as never, identity)
  manager.accept(conn)
  const say = (msg: unknown) => onMessage(JSON.stringify(msg))
  say({ type: 'join', protocolVersion: PROTOCOL_VERSION, ...(patches ? { patches: true } : {}), ...(acks ? { acks: true } : {}) })
  let seq = 0
  return {
    frames,
    say,
    write: (size: number) => say({ type: 'command', module: 'notes', action: 'write', payload: { size }, seq: (seq += 1) }),
    /** Write out up to `n` queued frames, oldest first. */
    drain(n = Infinity) {
      for (let i = 0; i < n && queue.length; i++) queue.shift()!.written()
    },
    module: () => frames.filter((f) => f.module === 'notes'),
    snapshots: () => frames.filter((f) => f.type === 'session-state'),
  }
}

let manager: SessionManager
function table(): SessionManager {
  const registry = new ModuleRegistry(createStores(openDb(':memory:')).moduleState)
  registry.register(notes())
  manager = new SessionManager(registry, { heartbeatMs: 1_000_000 })
  return manager
}
afterEach(() => manager.close())

const HALF = BEHIND_BYTES / 2

describe('a seat whose socket cannot keep up', () => {
  for (const patches of [true, false]) {
    it(`gets one snapshot and no backlog${patches ? '' : ', patches asked for or not'}`, () => {
      const t = table()
      const dm = seat(t, 'dm')
      const slow = seat(t, 'slow', { slow: true, patches })
      slow.drain()
      for (let i = 0; i < 40; i++) dm.write(HALF)
      // Three halves cross the limit (the snapshot's own bytes are allowed on top); the rest never queue.
      expect(slow.module().length).toBeLessThanOrEqual(3)
      expect(slow.snapshots()).toHaveLength(1)
      expect(dm.module()).toHaveLength(40)

      slow.drain()
      expect(slow.snapshots()).toHaveLength(2)
      const fresh = slow.snapshots()[1]!
      expect(fresh.catchUp).toBe(true)
      expect(fresh.state?.modules?.notes?.n).toBe(40)
      // Nothing more on its own: the snapshot does not lead to another.
      slow.drain()
      expect(slow.snapshots()).toHaveLength(2)

      dm.write(10)
      expect(slow.module().at(-1)).toMatchObject(patches ? { seq: 1 } : { type: 'state-update' })
    })
  }

  it('is not marked behind by the snapshot itself, however big', () => {
    const t = table()
    const dm = seat(t, 'dm')
    dm.write(BEHIND_BYTES * 4)
    const slow = seat(t, 'slow', { slow: true })
    // The join's snapshot is still going out when the table carries on.
    for (let i = 0; i < 5; i++) dm.write(10)
    expect(slow.module()).toHaveLength(5)
    slow.drain()
    expect(slow.snapshots()).toHaveLength(1)
  })

  it('is still allowed a big snapshot on its way out when a kept one follows it', () => {
    const t = table()
    const dm = seat(t, 'dm')
    dm.write(BEHIND_BYTES * 4)
    const slow = seat(t, 'slow', { slow: true, acks: true })
    slow.say({ type: 'join', protocolVersion: PROTOCOL_VERSION, patches: true, acks: true })
    for (let i = 0; i < 5; i++) dm.write(10)
    expect(slow.module()).toHaveLength(5)
  })

  it('still gets the small frames, and a refresh asked for meanwhile is the one the drain brings', () => {
    const t = table()
    const dm = seat(t, 'dm')
    const slow = seat(t, 'slow', { slow: true })
    slow.drain()
    for (let i = 0; i < 6; i++) dm.write(HALF)
    const queued = slow.module().length
    slow.say({ type: 'ping', t: 7 })
    slow.say({ type: 'join', protocolVersion: PROTOCOL_VERSION, patches: true })
    slow.say({ type: 'resync', module: 'notes' })
    expect(slow.frames.some((f) => f.type === 'pong')).toBe(true)
    expect(slow.module()).toHaveLength(queued)
    expect(slow.snapshots()).toHaveLength(1)
    slow.drain()
    expect(slow.snapshots()).toHaveLength(2)
  })
})
