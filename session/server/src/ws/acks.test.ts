// A seat whose acknowledgements lag is not sent every step: once the oldest frame it has not said it
// applied is a second and a half old it gets the latest state of what changed, at most once a second,
// and at once when it has caught up. `prompt: false` is a page (or a link) that has stopped reading.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MapDelta, ServerMessage } from '@dnd/core/src/shared/protocol'
import { ANY_ROLE, type GameModule } from '@dnd/mechanics/contract'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { ModuleRegistry } from '../modules/registry'
import type { Redactor } from './Broadcaster'
import { BEHIND_ACK_MS, BEHIND_BYTES, CATCH_UP_EVERY_MS } from './ClientConnection'
import type { NetLog } from './netLog'
import { foldingSeat, type SeatOptions } from './seat.fixture'
import { SessionManager } from './SessionManager'

interface Board {
  x: number
  log: { id: string }[]
  /** So that a difference is the shorter way to say a change, as it is on a real table. */
  rest: string
}
const board = (name: string): GameModule<Board> => ({
  name,
  initialState: { x: 0, log: [], rest: '-'.repeat(1000) },
  commands: { step: ANY_ROLE, note: ANY_ROLE },
  handler: (action, payload, ctx) =>
    ctx.setState(
      action === 'step'
        ? { ...ctx.state, x: (payload as { x: number }).x }
        : { ...ctx.state, log: [...ctx.state.log, { id: (payload as { id: string }).id }] },
    ),
})

let manager: SessionManager
let lines: Record<string, unknown>[]
function table(redact?: Redactor): void {
  const registry = new ModuleRegistry(createStores(openDb(':memory:')).moduleState)
  for (const name of ['tokens', 'fog', 'rolls']) registry.register(board(name))
  const netLog: Pick<NetLog, 'write'> = { write: (line) => void lines.push(line) }
  manager = new SessionManager(registry, { heartbeatMs: 1_000_000, netLog, ...(redact ? { redact } : {}) })
}
const seat = (name: string, options?: SeatOptions) =>
  foldingSeat(manager, { identityId: name, name, role: name === 'dm' ? 'dm' : 'player', sessionId: 's1', campaignId: 'c1' }, options)
type Seat = ReturnType<typeof seat>
const states = (s: Seat) => s.frames.filter((f) => f.type === 'state-patch' || f.type === 'state-update')
const rules = (event: string) => lines.filter((l) => l.event === event).map((l) => l.rule)
/** `ms` of a drag: a step every 100 ms, sent by `from`. */
let x = 0
function drag(from: Seat, ms: number): void {
  for (let t = 0; t < ms; t += 100) {
    from.command('tokens', 'step', { x: ++x }, true)
    vi.advanceTimersByTime(100)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  lines = []
  x = 0
})
afterEach(() => {
  manager.close()
  vi.useRealTimers()
})

describe('a seat that acknowledges what it applied', () => {
  it('is sent every step while it keeps up, its frames numbered one after another', () => {
    table()
    const dm = seat('dm')
    const player = seat('player')
    drag(player, 10_000)
    expect(states(dm)).toHaveLength(100)
    expect(dm.frames.flatMap((f) => (f.n === undefined ? [] : [f.n]))).toEqual(Array.from({ length: 101 }, (_, i) => i + 1))
    expect(rules('behind')).toEqual([])
  })

  it('is held back past a second and a half, gets one difference a second, and the latest at once when it reads again', () => {
    table()
    const dm = seat('dm', { prompt: false })
    const player = seat('player')
    dm.read()
    drag(player, BEHIND_ACK_MS)
    const streamed = states(dm).length
    expect(streamed).toBeLessThanOrEqual(BEHIND_ACK_MS / 100 + 1)
    drag(player, 10_000)
    const late = states(dm).slice(streamed)
    expect(late.length).toBeGreaterThanOrEqual(9)
    expect(late.length).toBeLessThanOrEqual(10_000 / CATCH_UP_EVERY_MS + 1)
    expect(rules('behind')).toEqual(['ack'])
    expect(rules('caught-up')).toEqual([])

    drag(player, 300)
    const before = states(dm).length
    dm.read()
    // Everything it had not been sent, as one frame, without waiting for the second to pass.
    expect(states(dm)).toHaveLength(before + 1)
    expect(states(dm).at(-1)).toMatchObject({ type: 'state-patch', changes: [{ path: ['x'], after: x }] })
    expect(rules('caught-up')).toEqual(['ack'])
    dm.read()
    expect(dm.held()).toEqual(dm.view())
    // Streaming again.
    drag(player, 500)
    expect(states(dm)).toHaveLength(before + 6)
  })

  it('gets one frame per changed module, with every line a log gained meanwhile', () => {
    table()
    const dm = seat('dm', { prompt: false })
    const player = seat('player')
    dm.read()
    player.command('rolls', 'note', { id: 'r0' })
    dm.read()
    player.command('tokens', 'step', { x: 1 })
    vi.advanceTimersByTime(BEHIND_ACK_MS + 1)
    const from = states(dm).length
    for (let i = 1; i <= 5; i++) player.command('rolls', 'note', { id: `r${i}` })
    for (let i = 2; i <= 5; i++) player.command('tokens', 'step', { x: i })
    expect(states(dm)).toHaveLength(from)
    vi.advanceTimersByTime(CATCH_UP_EVERY_MS)
    const sent = states(dm).slice(from) as { module: string; changes: unknown[] }[]
    expect(sent.map((f) => f.module).sort()).toEqual(['rolls', 'tokens'])
    expect(sent.find((f) => f.module === 'rolls')!.changes).toEqual([{ path: ['log'], drop: 0, add: [1, 2, 3, 4, 5].map((i) => ({ id: `r${i}` })) }])
    // Nothing more changed: nothing more is sent.
    vi.advanceTimersByTime(10 * CATCH_UP_EVERY_MS)
    expect(states(dm)).toHaveLength(from + 2)
  })

  it('is not sent what was held once a whole snapshot has gone out, and is after a kept one', () => {
    table()
    const dm = seat('dm', { prompt: false })
    const player = seat('player')
    dm.read()
    drag(player, 3000)
    dm.join({ full: true })
    const from = states(dm).length
    vi.advanceTimersByTime(5000)
    expect(states(dm)).toHaveLength(from)
    drag(player, 200)
    dm.join()
    expect(dm.frames.filter((f) => f.type === 'session-state').at(-1)).toMatchObject({ kept: true })
    dm.read()
    dm.read()
    expect(dm.held()).toEqual(dm.view())
  })

  it('is sent a frame that brings new map geometry even while behind: it cannot be skipped', () => {
    const mapDelta: MapDelta = { sceneId: 's', layers: [] }
    table((msg): ServerMessage => (msg.type === 'state-update' && msg.module === 'fog' ? ({ ...msg, mapDelta } as ServerMessage) : msg))
    const dm = seat('dm')
    const player = seat('player', { prompt: false })
    player.read()
    drag(dm, 3000)
    const from = states(player).length
    dm.command('fog', 'step', { x: 1 })
    dm.command('fog', 'step', { x: 2 })
    expect(states(player).slice(from)).toMatchObject([{ module: 'fog', mapDelta }, { module: 'fog', mapDelta }])
  })

  it('stays quiet under the byte rule, which ends in a snapshot', () => {
    table()
    const dm = seat('dm', { prompt: false })
    const player = seat('player')
    dm.read()
    drag(player, 3000)
    dm.socket.bufferedAmount = BEHIND_BYTES * 2
    drag(player, 200)
    const from = dm.frames.length
    drag(player, 5000)
    expect(dm.frames).toHaveLength(from)
    expect(rules('behind')).toEqual(['ack', 'bytes'])
  })

  it('leaves nothing running for a seat that is gone', () => {
    table()
    const dm = seat('dm', { prompt: false })
    const player = seat('player')
    dm.read()
    drag(player, 3000)
    drag(player, 100)
    dm.leave()
    const from = dm.frames.length
    vi.advanceTimersByTime(10_000)
    expect(dm.frames).toHaveLength(from)
  })
})

describe('a seat that sends no acknowledgements', () => {
  it('is never behind by them: every step, unnumbered', () => {
    table()
    const old = seat('dm', { acks: false, prompt: false })
    const player = seat('player')
    drag(player, 10_000)
    expect(states(old)).toHaveLength(100)
    expect(old.frames.some((f) => f.n !== undefined)).toBe(false)
    expect(rules('behind')).toEqual([])
  })
})
