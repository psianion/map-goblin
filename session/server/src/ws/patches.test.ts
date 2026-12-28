// A move sends only what changed, to the seats that asked for patches, and a drag's streamed
// steps are held back from the database until it ends. The guard tests count what goes out on
// the wire and what goes into SQLite.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ServerMessage } from '@dnd/core/src/shared/protocol'
import type { Viewer } from '@dnd/mechanics/contract'
import { applyForward, type JournalChange } from '@dnd/mechanics/record'
import { tokensModule, type TokensState } from '@dnd/mechanics/tokens'
import { openDb } from '../db/db'
import { createStores, HOLD_MS } from '../db/stores'
import { forwardChanges } from '../modules/journal'
import { ModuleRegistry, type DispatchContext } from '../modules/registry'
import { Broadcaster, type Redactor } from './Broadcaster'
import { ClientConnection, type Identity } from './ClientConnection'

const SCENE = 'scene-1'

/** A connection whose socket only records what it is sent. */
function connection(role: 'dm' | 'player', patches: boolean): { conn: ClientConnection; frames: () => Record<string, unknown>[]; raw: string[] } {
  const raw: string[] = []
  const socket = { readyState: 1, send: (s: string) => raw.push(s), on: () => {} }
  const identity: Identity = { identityId: `${role}-1`, name: role, role, sessionId: 's1', campaignId: 'c1' }
  const conn = new ClientConnection(socket as never, identity)
  conn.patches = patches
  return { conn, raw, frames: () => raw.map((s) => JSON.parse(s) as Record<string, unknown>) }
}

interface Tok {
  id: string
  x: number
  y: number
  hidden?: boolean
  notes?: string
}
type State = { byScene: Record<string, Record<string, Tok>> }

/** Tokens t000…, each at its own cell. */
function tokens(n: number): State {
  const scene: Record<string, Tok> = {}
  for (let i = 0; i < n; i++) {
    const id = `t${String(i).padStart(3, '0')}`
    scene[id] = { id, x: i, y: 0 }
  }
  return { byScene: { [SCENE]: scene } }
}

/** One token moved, every other one kept as the very object it was (as the handlers do). */
const moved = (state: State, id: string, x: number, y: number): State => ({
  byScene: { [SCENE]: { ...state.byScene[SCENE], [id]: { ...state.byScene[SCENE]![id]!, x, y } } },
})

/** A player sees no hidden token and no token's notes; the DM sees everything. */
const redact: Redactor = (msg, viewer: Viewer) => {
  if (msg.type !== 'state-update' || viewer.role === 'dm') return msg
  const scene = (msg.state as State).byScene[SCENE] ?? {}
  const shown: Record<string, Tok> = {}
  for (const [id, tok] of Object.entries(scene)) {
    if (tok.hidden) continue
    const rest = { ...tok }
    delete rest.notes
    shown[id] = rest
  }
  return { ...msg, state: { byScene: { [SCENE]: shown } } }
}

const update = (state: State): ServerMessage => ({ type: 'state-update', module: 'tokens', state })

describe('patches on the wire', () => {
  it('sends a one-token move as a patch that does not grow with the number of tokens', () => {
    const sizes: number[] = []
    for (const n of [10, 400]) {
      const { conn, raw, frames } = connection('dm', true)
      const broadcaster = new Broadcaster(() => [conn], redact)
      const before = tokens(n)
      broadcaster.sendTo(conn, update(before))
      broadcaster.sendTo(conn, update(moved(before, 't005', 50, 7)))
      const last = frames().at(-1)!
      expect(last.type).toBe('state-patch')
      expect(last.seq).toBe(2)
      sizes.push(raw.at(-1)!.length)
    }
    expect(sizes[1]).toBe(sizes[0])
  })

  it('sends the whole update, unnumbered, to a connection that did not ask for patches', () => {
    const { conn, frames } = connection('dm', false)
    const broadcaster = new Broadcaster(() => [conn], redact)
    const before = tokens(20)
    const after = moved(before, 't005', 50, 7)
    broadcaster.sendTo(conn, update(before))
    broadcaster.sendTo(conn, update(after))
    expect(frames()).toEqual([
      { type: 'state-update', module: 'tokens', state: before },
      { type: 'state-update', module: 'tokens', state: after },
    ])
  })

  it('never puts in a patch what the seat’s redacted update hides', () => {
    const { conn, raw, frames } = connection('player', true)
    const broadcaster = new Broadcaster(() => [conn], redact)
    let state = tokens(5)
    state = {
      byScene: {
        [SCENE]: {
          ...state.byScene[SCENE],
          t001: { ...state.byScene[SCENE]!.t001!, notes: 'the-secret-door' },
          t002: { ...state.byScene[SCENE]!.t002!, hidden: true },
        },
      },
    }
    broadcaster.sendTo(conn, update(state))
    const sent = raw.length
    // The hidden token moves and the DM's notes change: nothing this seat can see changed.
    state = moved(state, 't002', 40, 40)
    state = { byScene: { [SCENE]: { ...state.byScene[SCENE], t001: { ...state.byScene[SCENE]!.t001!, notes: 'the-trap' } } } }
    broadcaster.sendTo(conn, update(state))
    expect(raw.length).toBe(sent)
    // A token it can see moves, beside more hidden changes.
    state = moved(moved(state, 't003', 9, 9), 't002', 41, 41)
    broadcaster.sendTo(conn, update(state))
    const patch = frames().at(-1)!
    expect(patch.type).toBe('state-patch')
    const text = raw.at(-1)!
    expect(text).not.toMatch(/t002|the-trap|the-secret-door|notes|hidden/)
    // …and what it does carry lands the seat exactly on its whole redacted update.
    const held = JSON.parse(raw[0]!).state
    const whole = (redact(update(state), conn.identity) as { state: unknown }).state
    expect(applyForward(held, patch.changes as JournalChange[])).toEqual(JSON.parse(JSON.stringify(whole)))
  })

  it('numbers from the snapshot a patching seat joined with', () => {
    const { conn, frames } = connection('dm', true)
    const broadcaster = new Broadcaster(() => [conn], redact)
    const state = tokens(3)
    broadcaster.sendTo(conn, {
      type: 'session-state',
      state: { protocolVersion: 7, sessionId: 's1', campaignId: 'c1', activeSceneId: SCENE, scenes: [], players: [], modules: { tokens: state } },
      you: { identityId: 'dm-1', name: 'dm', role: 'dm', connected: true },
    })
    broadcaster.sendTo(conn, update(moved(state, 't001', 8, 8)))
    expect(frames().at(-1)).toMatchObject({ type: 'state-patch', module: 'tokens', seq: 1 })
  })
})

/** What the store hands back for the next command: the same state read out of its row, every object and array a new one. */
const reread = <T>(state: T): T => JSON.parse(JSON.stringify(state)) as T

describe('a state read again from its row', () => {
  const patching = () => {
    const seat = connection('dm', true)
    const broadcaster = new Broadcaster(() => [seat.conn], (msg) => msg)
    return { ...seat, say: (module: string, state: unknown, sceneId?: string) => broadcaster.sendTo(seat.conn, { type: 'state-update', module, state, ...(sceneId ? { sceneId } : {}) } as ServerMessage) }
  }
  const line = (i: number, more: object = {}) => ({ id: `line-${i}`, sceneId: SCENE, action: 'opened', at: 1000 + i, ...more })
  const log = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => line(from + i))

  it('sends no frame when nothing in it changed', () => {
    const { say, raw } = patching()
    const doors = { byScene: { [SCENE]: { d1: { open: false } } }, log: log(0, 150) }
    say('doors', doors)
    say('doors', reread(doors), SCENE)
    expect(raw).toHaveLength(1)
  })

  it('sends a step as the moved token’s own fields, under 300 bytes, whatever lists the others carry', () => {
    const { say, raw, frames } = patching()
    const id = (i: number) => `tok_my4l1rhk6a9${10 + i}`
    const sceneId = '7b1c9a52-6f3e-4d80-b1a7-5c2e8d9f0a31'
    const sheet = { classes: [{ name: 'Paladin', level: 1 }], stats: { spellcasting: [{ name: 'Paladin', dc: 9, attack: 1 }] } }
    const scene = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [id(i), { id: id(i), x: 10.5, y: 10.5, sheet, conditions: ['prone'] }]))
    const state = { library: { pc: { sheet } }, byScene: { [sceneId]: scene } }
    say('tokens', state)
    const next = reread(state)
    Object.assign(next.byScene[sceneId]![id(3)]!, { x: 11.5, y: 11.5 })
    say('tokens', next, sceneId)
    expect(frames().at(-1)).toEqual({
      type: 'state-patch',
      module: 'tokens',
      seq: 2,
      changes: [
        { path: ['byScene', sceneId, id(3), 'x'], after: 11.5 },
        { path: ['byScene', sceneId, id(3), 'y'], after: 11.5 },
      ],
    })
    // Room for what grows over a night: the two frame numbers and the coordinates.
    expect(Buffer.byteLength(raw.at(-1)!)).toBeLessThan(270)
  })

  it('sends the lines a log gained, not the log: on its own, at its cap, and written with a field left undefined', () => {
    const { say, frames } = patching()
    say('rolls', { log: log(0, 150) })
    say('rolls', { log: [...log(0, 150), line(150, { text: undefined })] })
    expect(frames().at(-1)).toMatchObject({ type: 'state-patch', changes: [{ path: ['log'], drop: 0, add: [line(150)] }] })
    say('rolls', { log: [...log(1, 151), line(151)] })
    expect(frames().at(-1)).toMatchObject({ type: 'state-patch', changes: [{ path: ['log'], drop: 1, add: [line(151)] }] })
    const held = frames().slice(1).reduce((state: unknown, f) => applyForward(state, f.changes as JournalChange[]), frames()[0]!.state)
    expect(held).toEqual({ log: log(1, 152) })
  })

  it('still sends a list one of whose items changed', () => {
    const { say, frames } = patching()
    const entries = [{ key: 'a', hp: 4 }, { key: 'b', hp: 9 }]
    say('initiative', { entries, name: 'x'.repeat(200) })
    say('initiative', { entries: [entries[0], { key: 'b', hp: 3 }], name: 'x'.repeat(200) })
    expect(frames().at(-1)).toMatchObject({ changes: [{ path: ['entries'], after: [{ key: 'a', hp: 4 }, { key: 'b', hp: 3 }] }] })
  })

  it('leaves the session record’s own diff as it was: lists by identity', () => {
    const state = { log: log(0, 3) }
    expect(forwardChanges(state, reread(state))).toEqual([{ path: ['log'], after: state.log }])
    expect(forwardChanges(state, { log: [...state.log, line(3)] })).toEqual([{ path: ['log'], drop: 0, add: [line(3)] }])
  })
})

describe('saving a drag', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function table() {
    const db = openDb(':memory:')
    const stores = createStores(db)
    const campaign = stores.campaigns.create('Camp')
    const registry = new ModuleRegistry(stores.moduleState)
    registry.register(tokensModule())
    const ctx = (over: Partial<DispatchContext> = {}): DispatchContext => ({
      campaignId: campaign.id,
      sessionId: 's1',
      activeSceneId: SCENE,
      sender: { role: 'dm', identityId: 'dm-1' },
      players: [],
      broadcast: () => {},
      ...over,
    })
    const saves = (): number => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n
    /** The tokens row as it is on disk, not as anything holds it in memory. */
    const onDisk = (): TokensState =>
      JSON.parse((db.prepare("SELECT state FROM module_state WHERE campaign_id = ? AND module = 'tokens'").get(campaign.id) as { state: string }).state)
    return { registry, stores, ctx, saves, onDisk, campaignId: campaign.id }
  }

  it('saves ten streamed moves at most twice, and the final position when the drag ends', () => {
    vi.useFakeTimers()
    const t = table()
    expect(t.registry.dispatch('tokens', 'place', { sceneId: SCENE, name: 'Rat', x: 0.5, y: 0.5 }, t.ctx())).toBeNull()
    const id = Object.keys(t.onDisk().byScene[SCENE]!)[0]!
    const before = t.saves()
    for (let i = 1; i <= 10; i++) {
      expect(t.registry.dispatch('tokens', 'move', { sceneId: SCENE, id, x: i + 0.5, y: 0.5 }, t.ctx({ streamed: true }))).toBeNull()
      // Read back at once, held or not: the next command sees where the token is.
      expect((t.stores.moduleState.get(t.campaignId, 'tokens') as TokensState).byScene[SCENE]![id]!.x).toBe(i + 0.5)
      vi.advanceTimersByTime(100)
    }
    // The drop, on the cell the last step reached.
    expect(t.registry.dispatch('tokens', 'move', { sceneId: SCENE, id, x: 10.5, y: 0.5 }, t.ctx())).toBeNull()
    expect(t.saves() - before).toBeLessThanOrEqual(2)
    expect(t.onDisk().byScene[SCENE]![id]).toMatchObject({ x: 10.5, y: 0.5 })
  })

  it('writes a held step within a second, and at once when the table goes quiet', () => {
    vi.useFakeTimers()
    const t = table()
    t.registry.dispatch('tokens', 'place', { sceneId: SCENE, name: 'Rat', x: 0.5, y: 0.5 }, t.ctx())
    const id = Object.keys(t.onDisk().byScene[SCENE]!)[0]!
    t.registry.dispatch('tokens', 'move', { sceneId: SCENE, id, x: 3.5, y: 0.5 }, t.ctx({ streamed: true }))
    expect(t.onDisk().byScene[SCENE]![id]!.x).toBe(0.5)
    vi.advanceTimersByTime(HOLD_MS)
    expect(t.onDisk().byScene[SCENE]![id]!.x).toBe(3.5)
    t.registry.dispatch('tokens', 'move', { sceneId: SCENE, id, x: 4.5, y: 0.5 }, t.ctx({ streamed: true }))
    t.registry.flushSaves(t.campaignId)
    expect(t.onDisk().byScene[SCENE]![id]!.x).toBe(4.5)
  })

  it('saves every move that is not streamed at once, as before', () => {
    const t = table()
    t.registry.dispatch('tokens', 'place', { sceneId: SCENE, name: 'Rat', x: 0.5, y: 0.5 }, t.ctx())
    const id = Object.keys(t.onDisk().byScene[SCENE]!)[0]!
    t.registry.dispatch('tokens', 'move', { sceneId: SCENE, id, x: 2.5, y: 0.5 }, t.ctx())
    expect(t.onDisk().byScene[SCENE]![id]!.x).toBe(2.5)
  })
})
