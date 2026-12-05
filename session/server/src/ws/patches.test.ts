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
