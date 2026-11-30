// The session record (session-record plan §3.4 and §5): one saved timeline per session, from
// which the night's every module state can be rebuilt.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { Viewer } from '@dnd/mechanics/contract'
import { tokensModule, type TokensState } from '@dnd/mechanics/tokens'
import { DRAG, SCENE, firstHalf, recordMap, reseat, secondHalf, startTable, type Table } from '../scripts/record-script'
import { openDb } from './db/db'
import { createStores, type JournalRow, type Stores } from './db/stores'
import { startServer, type RunningServer } from './index'
import { replayModules, type OpenBody, type WriteBody } from '@dnd/mechanics/record'
import { Journal, playedMs } from './modules/journal'
import { ModuleRegistry } from './modules/registry'

let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'game-server-journal-'))
  process.env.GAME_SERVER_DATA = dir
})

const boot = (file: string) =>
  startServer({ port: 0, trustedPort: 0, heartbeatMs: 60_000, dbPath: join(dir, file), mirrorRoot: null })

/**
 * Every module the record rebuilds equals what the store holds now; a module the store has no
 * row for is as the last snapshot row (`open` or `sync`) had it.
 */
function expectRoundTrip(stores: Stores, campaignId: string, rows: readonly JournalRow[]): void {
  const snapshot = JSON.parse([...rows].reverse().find((r) => r.kind === 'open' || r.kind === 'sync')!.body) as OpenBody
  const rebuilt = replayModules(rows)
  expect(Object.keys(rebuilt).sort()).toEqual(Object.keys(snapshot.modules).sort())
  for (const [name, state] of Object.entries(rebuilt)) {
    const stored = stores.moduleState.get(campaignId, name)
    expect({ name, state }).toEqual({ name, state: stored === undefined ? snapshot.modules[name] : stored })
  }
}

/** One record, `seq` unbroken, opened once, picked up `syncs` times. */
function expectSeqs(rows: readonly JournalRow[], syncs: number): void {
  expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i))
  expect(rows[0]!.kind).toBe('open')
  expect(rows.filter((r) => r.kind === 'open')).toHaveLength(1)
  expect(rows.filter((r) => r.kind === 'sync')).toHaveLength(syncs)
}

function expectOneRecord(rows: readonly JournalRow[], syncs = 0): void {
  expectSeqs(rows, syncs)
  expect(rows.at(-1)!.kind).toBe('close')
}

const writes = (rows: readonly JournalRow[]) =>
  rows.filter((r) => r.kind === 'write').map((r) => JSON.parse(r.body) as WriteBody)

describe('the session record (§3.4)', () => {
  it('1: rebuilds every module of a played session from the open snapshot and the writes', async () => {
    const server = await boot('round-trip.db')
    let t: Table | undefined
    try {
      t = await startTable(server)
      await firstHalf(server, t)
      await secondHalf(server, t)
      expect([...t.dm.errors, ...t.player.errors]).toEqual([])

      const rows = server.stores.journal.rows(t.sessionId)
      expectOneRecord(rows)
      expectRoundTrip(server.stores, t.campaignId, rows)

      const kinds = new Set(rows.map((r) => r.kind))
      expect([...kinds].sort()).toEqual(['close', 'mark', 'open', 'scene', 'seat', 'write'])
      // Pings, the template and its clear; rulers and drawings are not recorded.
      expect(rows.filter((r) => r.kind === 'mark').map((r) => (JSON.parse(r.body) as { mark: { kind: string } }).mark.kind)).toEqual([
        'ping',
        'ping',
        'template',
        'clear',
      ])
      const seats = rows.filter((r) => r.kind === 'seat').map((r) => (JSON.parse(r.body) as { event: string }).event)
      expect(seats).toContain('join')
      expect(seats).toContain('leave')
      expect(rows.some((r) => r.kind === 'scene' && r.scene_id === 'rec-scene-2')).toBe(true)

      const all = writes(rows)
      // A player's drag is one row a step; the trap it walks into rides the move, and the ground
      // Auto-explore clears through the opened door rides the door's row.
      // One more: the returning player's move in `secondHalf`.
      expect(all.filter((w) => w.module === 'tokens' && w.action === 'move' && w.role === 'player')).toHaveLength(DRAG.length + 1)
      expect(all.some((w) => w.action === 'move' && w.changes.triggers)).toBe(true)
      expect(all.some((w) => w.module === 'doors' && w.action === 'toggle' && w.changes.fog)).toBe(true)
      expect(all.some((w) => w.action === 'undo')).toBe(true)
      expect(all.some((w) => w.action === 'redo')).toBe(true)
      expect(all.some((w) => w.action === 'forget')).toBe(true)
      // Past the cap a roll is one line dropped and one added, never the whole log again.
      const capped = all.filter((w) => w.module === 'rolls').at(-1)!.changes.rolls!
      expect(capped).toEqual([{ path: ['log'], drop: 1, add: [expect.objectContaining({ total: 5 })] }])
    } finally {
      await t?.dm.close()
      await server.close()
    }
  }, 60_000)

  it('2: carries on in the same record across a restart', async () => {
    let server: RunningServer = await boot('restart.db')
    let t: Table | undefined
    try {
      t = await startTable(server)
      await firstHalf(server, t)
      server.journal.flush()
      const before = server.stores.journal.rows(t.sessionId).length
      await server.close()

      server = await boot('restart.db')
      await reseat(server, t)
      await secondHalf(server, t)
      expect([...t.dm.errors, ...t.player.errors]).toEqual([])

      const rows = server.stores.journal.rows(t.sessionId)
      expect(rows.length).toBeGreaterThan(before)
      expectOneRecord(rows, 1)
      expectRoundTrip(server.stores, t.campaignId, rows)
    } finally {
      await t?.dm.close()
      await server.close()
    }
  }, 60_000)

  it('3: keeps the map rows a session saw through a republish and a restart; a map no session saw still goes', async () => {
    let server: RunningServer = await boot('pinned.db')
    try {
      const t = await startTable(server)
      const publish = (sceneId: string) =>
        fetch(`http://127.0.0.1:${server.port}/api/scenes/${sceneId}/publish`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${t.dmToken}` },
          body: recordMap(),
        })
      // The live scene's map, named in the open row.
      expect((await publish(SCENE)).status).toBe(200)
      const republished = server.stores.scenes.get(SCENE)!.map_id
      expect(republished).not.toBe(SCENE)
      expect(server.stores.maps.get(SCENE)).toBeDefined()

      // A scene uploaded after the session opened, never played: its old map goes on republish.
      const upload = await fetch(`http://127.0.0.1:${server.port}/api/campaigns/${t.campaignId}/maps`, {
        method: 'POST',
        headers: { authorization: `Bearer ${t.dmToken}` },
        body: recordMap(),
      })
      const lateScene = ((await upload.json()) as { sceneId: string }).sceneId
      const lateMap = server.stores.scenes.get(lateScene)!.map_id
      expect((await publish(lateScene)).status).toBe(200)
      expect(server.stores.maps.get(lateMap)).toBeUndefined()

      await t.dm.close()
      await t.player.close()
      await server.close()
      server = await boot('pinned.db')
      expect(server.stores.maps.get(SCENE)).toBeDefined()
      expect(server.stores.maps.get(republished)).toBeDefined()
    } finally {
      await server.close()
    }
  }, 60_000)
})

const DM: Viewer = { role: 'dm', identityId: 'dm-1' }
const PLAYER: Viewer = { role: 'player', identityId: 'p-1' }
const PLAYERS = [
  { identityId: 'dm-1', name: 'Ann', role: 'dm' as const, connected: true },
  { identityId: 'p-1', name: 'Pim', role: 'player' as const, connected: true },
]

/**
 * A registry with the tokens module and a journal over its own stores. `on` builds a second
 * registry and journal over another's stores, campaign and session, the way a new process would.
 */
function recorded(journalStores?: Stores, on?: { stores: Stores; campaignId: string; sessionId: string }) {
  const stores = on?.stores ?? createStores(openDb(':memory:'))
  const campaignId = on?.campaignId ?? stores.campaigns.create('C').id
  const sessionId = on?.sessionId ?? stores.sessions.createSession(campaignId, 'CODE01').id
  const journal = new Journal({ stores: journalStores ?? stores, statesOf: (id) => registry.readAll(id) })
  const registry: ModuleRegistry = new ModuleRegistry(stores.moduleState, undefined, undefined, journal.written)
  registry.register(tokensModule())
  const run = (module: string, action: string, payload: object, sender: Viewer = DM) =>
    registry.dispatch(module, action, { sceneId: SCENE, ...payload }, {
      campaignId,
      sessionId,
      activeSceneId: SCENE,
      sender,
      players: PLAYERS,
      broadcast: () => {},
    })
  const tokens = () => (stores.moduleState.get(campaignId, 'tokens') as TokensState).byScene[SCENE]!
  return { stores, campaignId, sessionId, journal, registry, run, tokens }
}

describe('a record failure (§3.4 row 4)', () => {
  it('never fails the command that caused it, and the next row opens the record again', () => {
    const broken = createStores(openDb(':memory:'))
    const t = recorded(broken)
    const appendMany = broken.journal.appendMany
    broken.journal.appendMany = () => {
      throw new Error('disk full')
    }
    expect(t.run('tokens', 'place', { name: 'Rat', x: 1.5, y: 1.5 })).toBeNull()
    expect(Object.keys(t.tokens())).toHaveLength(1)
    expect(() => t.journal.flush()).not.toThrow()
    expect(broken.journal.rows(t.sessionId)).toEqual([])

    broken.journal.appendMany = appendMany
    expect(t.run('tokens', 'place', { name: 'Bat', x: 2.5, y: 1.5 })).toBeNull()
    t.journal.flush()
    const rows = broken.journal.rows(t.sessionId)
    expectSeqs(rows, 0)
    expectRoundTrip(t.stores, t.campaignId, rows)
  })

  it('a hook that throws leaves the dispatch alone', () => {
    const stores = createStores(openDb(':memory:'))
    const campaignId = stores.campaigns.create('C').id
    const registry = new ModuleRegistry(stores.moduleState, undefined, undefined, () => {
      throw new Error('boom')
    })
    registry.register(tokensModule())
    const ctx = { campaignId, sessionId: 's', activeSceneId: SCENE, sender: DM, players: PLAYERS, broadcast: () => {} }
    expect(registry.dispatch('tokens', 'place', { sceneId: SCENE, name: 'Rat', x: 1.5, y: 1.5 }, ctx)).toBeNull()
    expect(Object.keys((stores.moduleState.get(campaignId, 'tokens') as TokensState).byScene[SCENE]!)).toHaveLength(1)
  })
})

describe('rows saved after the command (§4.3, §4.4)', () => {
  it('a tail lost with its process leaves a record a new process picks up with a sync row', () => {
    vi.useFakeTimers()
    try {
      const a = recorded()
      a.run('tokens', 'place', { name: 'Rat', x: 1.5, y: 1.5 })
      a.run('tokens', 'place', { name: 'Bat', x: 2.5, y: 1.5 })
      a.journal.flush()
      const rat = Object.values(a.tokens()).find((tk) => tk.name === 'Rat')!.id
      // Never saved: the first journal's timer never fires, and nothing flushes it.
      a.run('tokens', 'move', { id: rat, x: 3.5, y: 1.5 })
      a.run('tokens', 'place', { name: 'Cat', x: 4.5, y: 1.5 })

      const b = recorded(undefined, a)
      b.run('tokens', 'move', { id: rat, x: 5.5, y: 1.5 })
      b.run('tokens', 'place', { name: 'Dog', x: 6.5, y: 1.5 })
      b.journal.flush()

      const rows = a.stores.journal.rows(a.sessionId)
      expectSeqs(rows, 1)
      expect(rows.map((r) => r.kind)).toEqual(['open', 'write', 'write', 'sync', 'write', 'write'])
      expectRoundTrip(a.stores, a.campaignId, rows)
    } finally {
      vi.useRealTimers()
    }
  })

  it('saves a row 100 ms after its command, not inside it', () => {
    vi.useFakeTimers()
    try {
      const t = recorded()
      t.run('tokens', 'place', { name: 'Rat', x: 1.5, y: 1.5 })
      expect(t.stores.journal.rows(t.sessionId)).toEqual([])
      vi.advanceTimersByTime(99)
      expect(t.stores.journal.rows(t.sessionId)).toEqual([])
      vi.advanceTimersByTime(1)
      expect(t.stores.journal.rows(t.sessionId).map((r) => r.kind)).toEqual(['open', 'write'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('saves at once when 256 rows are waiting', () => {
    vi.useFakeTimers()
    try {
      const t = recorded()
      const place = (i: number) => t.run('tokens', 'place', { name: `Rat ${i}`, x: (i % 20) + 0.5, y: Math.floor(i / 20) + 0.5 })
      // The open row and 254 writes are waiting.
      for (let i = 0; i < 254; i++) place(i)
      expect(t.stores.journal.rows(t.sessionId)).toEqual([])
      place(254)
      expect(t.stores.journal.rows(t.sessionId)).toHaveLength(256)
      place(255)
      expect(t.stores.journal.rows(t.sessionId)).toHaveLength(256)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the guard on a token move (§5)', () => {
  it('walks only the scene’s keys more on 400 tokens than on 200, and writes one row a move', () => {
    const t = recorded()
    const fill = (from: number, to: number) => {
      for (let i = from; i < to; i++) t.run('tokens', 'place', { name: `Rat ${i}`, x: (i % 20) + 0.5, y: Math.floor(i / 20) + 0.5 })
    }
    fill(0, 199)
    t.run('tokens', 'place', { name: 'Bram', kind: 'pc', x: 30.5, y: 30.5 })
    const pc = Object.values(t.tokens()).find((tk) => tk.name === 'Bram')!.id
    t.run('tokens', 'assign', { id: pc, identityId: 'p-1' })
    const move = (x: number) => {
      t.journal.flush()
      const rows = t.stores.journal.rows(t.sessionId).length
      t.journal.stats.visited = 0
      expect(t.run('tokens', 'move', { id: pc, x, y: 30.5 }, PLAYER)).toBeNull()
      t.journal.flush()
      const added = t.stores.journal.rows(t.sessionId).slice(rows)
      expect(added.map((r) => r.kind)).toEqual(['write'])
      return t.journal.stats.visited
    }
    const on200 = move(31.5)
    fill(199, 399)
    expect(Object.keys(t.tokens())).toHaveLength(400)
    const on400 = move(32.5)
    expect(on400 - on200).toBeLessThanOrEqual(200)
    expect(on200).toBeLessThan(1000)
  })
})

describe('played time (walk findings R1, R3)', () => {
  const MIN = 60_000
  const TABLE = { paused: false, movementLocked: false, started: true, playersMakePcs: true, lobbyShowsScene: false, ready: {} }
  const row = (at: number, kind: string, body: unknown): Pick<JournalRow, 'at' | 'kind' | 'body'> => ({ at, kind, body: JSON.stringify(body) })
  const open = (at: number, table?: object) => row(at, 'open', { campaignId: 'c1', modules: table ? { table } : {}, scenes: [], activeSceneId: null, players: [] })
  const table = (at: number, action: string, change: Record<string, boolean>) =>
    row(at, 'write', { module: 'table', action, role: null, changes: { table: Object.entries(change).map(([k, v]) => ({ path: [k], after: v })) } })
  const move = (at: number) => row(at, 'write', { module: 'tokens', action: 'move', role: 'dm', changes: { tokens: [{ path: ['x'], after: at }] } })

  it('counts the table in play only: not the setup, the lobby or a pause', () => {
    const night = [
      // The open row holds the last session's slice; the session's own row says lobby.
      open(0, TABLE),
      move(1_000),
      table(7_000, 'sync', { started: false }),
      move(10 * MIN),
      table(30 * MIN, 'start', { started: true }),
      move(40 * MIN),
      table(50 * MIN, 'pause', { paused: true }),
      move(55 * MIN),
      table(70 * MIN, 'pause', { paused: false }),
      table(80 * MIN, 'start', { started: false }),
      table(90 * MIN, 'start', { started: true }),
      row(95 * MIN, 'close', {}),
    ]
    // 30→50, 70→80 and 90→95.
    expect(playedMs(night)).toBe(35 * MIN)
  })

  it('counts every minute of a record made before the lobby, and none of one that never started', () => {
    expect(playedMs([open(0), move(5 * MIN), row(9 * MIN, 'close', {})])).toBe(9 * MIN)
    expect(playedMs([open(0, { paused: false }), move(5 * MIN)])).toBe(5 * MIN)
    expect(playedMs([open(0, TABLE), table(1_000, 'sync', { started: false }), move(9 * MIN)])).toBe(0)
  })
})
