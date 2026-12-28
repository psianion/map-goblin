// What the server writes down about a slow or dropped seat, and that writing it can never hurt play.

import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { ANY_ROLE, type GameModule } from '@dnd/mechanics/contract'
import type { TableFlags } from '@dnd/mechanics/tokens'
import { issueToken, startSession } from '../auth'
import { PROTOCOL_VERSION } from '../config'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { startServer } from '../index'
import { ModuleRegistry } from '../modules/registry'
import { BEHIND_BYTES, ClientConnection, type Identity } from './ClientConnection'
import { NetLog } from './netLog'
import { SessionManager } from './SessionManager'

const NAME = 'Ireena Kolyana'
const DM_ID = 'dm-identity-0123456789'
const FLAGS: TableFlags = { paused: false, movementLocked: false, started: true, playersMakePcs: true, lobbyShowsScene: false, speedLimit: false }

const notes: GameModule<{ text: string }> = {
  name: 'notes',
  initialState: { text: '' },
  commands: { write: ANY_ROLE },
  handler: (_action, payload, ctx) => ctx.setState({ text: String(Math.random()).padEnd((payload as { size: number }).size, 'x') }),
}

let dir: string
let log: NetLog
let manager: SessionManager
let slowQueue: { size: number; written: () => void }[]

function table(netLog: NetLog, options: { heartbeatMs?: number; started?: boolean } = {}): void {
  const registry = new ModuleRegistry(createStores(openDb(':memory:')).moduleState)
  registry.register(notes)
  manager = new SessionManager(registry, {
    heartbeatMs: options.heartbeatMs ?? 1_000_000,
    tableFlags: () => ({ ...FLAGS, started: options.started ?? true }),
    netLog,
  })
}

/** A seat on a fake socket; a slow one holds what it is sent in `slowQueue`. */
function seat({ role = 'dm' as Identity['role'], id = DM_ID, slow = false, service = false, join: joins = true } = {}) {
  const frames: { type: string }[] = []
  let onMessage: (raw: string) => void = () => {}
  let onClose: (code: number) => void = () => {}
  const socket = {
    readyState: 1,
    get bufferedAmount() {
      return slow ? slowQueue.reduce((sum, f) => sum + f.size, 0) : 0
    },
    send(raw: string, written: () => void) {
      frames.push(JSON.parse(raw) as { type: string })
      if (slow) slowQueue.push({ size: raw.length, written })
      else written()
    },
    on(event: string, fn: never) {
      if (event === 'message') onMessage = fn
      if (event === 'close') onClose = fn
    },
    ping() {},
    close() {},
    terminate: () => onClose(1006),
  }
  const identity: Identity = { identityId: id, name: NAME, role, sessionId: 's1', campaignId: 'c1', ...(service ? { service: true as const } : {}) }
  manager.accept(new ClientConnection(socket as never, identity))
  const say = (msg: unknown): void => onMessage(JSON.stringify(msg))
  const joinTable = (more: object = {}): void => say({ type: 'join', protocolVersion: PROTOCOL_VERSION, ...more })
  if (joins) joinTable()
  return { frames, say, joinTable, close: (code: number) => onClose(code) }
}

const path = (): string => join(dir, 'net-log.jsonl')
type Line = Record<string, unknown> & { event: string }
async function lines(event?: string): Promise<Line[]> {
  await log.flush()
  if (!existsSync(path())) return []
  const all = readFileSync(path(), 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as Line)
  return event ? all.filter((l) => l.event === event) : all
}
/** What every line carries. */
const FROM_DM = { at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) as string, session: 's1', role: 'dm', seat: 'dm-ident', bufferedAmount: 0 }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'net-log-test-'))
  log = new NetLog(path())
  slowQueue = []
})
afterEach(async () => {
  manager?.close()
  await log.flush()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe('the net log', () => {
  it('writes a lag line at two seconds of round trip or of stall, and none under', async () => {
    table(log)
    const dm = seat()
    dm.say({ type: 'ping', t: 1 })
    dm.say({ type: 'ping', t: 2, rtt: 1999, hidden: false, stall: 1999 })
    expect(await lines('lag')).toEqual([])
    dm.say({ type: 'ping', t: 3, rtt: 2000, hidden: false, stall: 12 })
    dm.say({ type: 'ping', t: 4, rtt: 40, hidden: false, stall: 2000 })
    expect(await lines('lag')).toEqual([
      { ...FROM_DM, event: 'lag', roundTripMs: 2000, hidden: false, stallMs: 12 },
      { ...FROM_DM, event: 'lag', roundTripMs: 40, hidden: false, stallMs: 2000 },
    ])
    expect(dm.frames.filter((f) => f.type === 'pong')).toHaveLength(4)
  })

  it('refuses ping fields of the wrong type, so nothing of a client’s own words is written', async () => {
    table(log)
    const dm = seat()
    dm.say({ type: 'ping', t: 1, rtt: NAME })
    dm.say({ type: 'ping', t: 1, rtt: 5000, stall: NAME })
    dm.say({ type: 'ping', t: 1, rtt: 5000, hidden: NAME })
    expect((await lines()).map((l) => l.event)).toEqual(['join'])
    expect(dm.frames.filter((f) => f.type === 'error')).toHaveLength(3)
  })

  it('writes a hidden line when the flag changes, a new socket on the same seat included', async () => {
    table(log)
    const dm = seat()
    for (const hidden of [false, true, true]) dm.say({ type: 'ping', t: 1, hidden })
    const again = seat()
    for (const hidden of [true, false, false]) again.say({ type: 'ping', t: 1, hidden })
    expect(await lines('hidden')).toEqual([
      { ...FROM_DM, event: 'hidden', hidden: true },
      { ...FROM_DM, event: 'hidden', hidden: false },
    ])
  })

  it('writes the first join of a socket with whether the table had started, and a later one only as the catch-up it asks for', async () => {
    table(log, { started: false })
    const dm = seat()
    // The refresh after a map upload: not a catch-up.
    dm.joinTable()
    dm.joinTable({ full: true })
    seat({ role: 'player', id: 'short' })
    seat({ id: 'bot', service: true })
    expect(await lines()).toEqual([
      { ...FROM_DM, event: 'join', started: false },
      { ...FROM_DM, event: 'catch-up-asked' },
      { ...FROM_DM, event: 'join', role: 'player', seat: 'short', started: false },
      { ...FROM_DM, event: 'join', role: 'service', seat: 'bot', started: false },
    ])
  })

  it('writes every close with its code and how long the seat had been silent', async () => {
    const clock = vi.spyOn(Date, 'now')
    const start = Date.now()
    table(log)
    const dm = seat()
    clock.mockReturnValue(start + 60_000)
    dm.say({ type: 'ping', t: 1 })
    clock.mockReturnValue(start + 72_300)
    dm.close(1001)
    // Never joined: its close is written all the same.
    seat({ join: false, id: 'idle' }).close(1000)
    expect(await lines('drop')).toEqual([
      { ...FROM_DM, event: 'drop', reason: 'closed', code: 1001, silentS: 12.3 },
      { ...FROM_DM, event: 'drop', seat: 'idle', reason: 'closed', code: 1000, silentS: 0 },
    ])
  })

  it('writes the server dropping a seat for missed pongs, then that socket’s close', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    table(log, { heartbeatMs: 15_000 })
    seat()
    vi.advanceTimersByTime(45_000)
    expect(await lines('drop')).toEqual([
      { ...FROM_DM, event: 'drop', reason: 'missed-pongs', silentS: 45 },
      { ...FROM_DM, event: 'drop', reason: 'closed', code: 1006, silentS: 45 },
    ])
  })

  it('writes a seat falling behind once, and its catch-up snapshot', async () => {
    table(log)
    const player = seat({ role: 'player', id: 'player-identity' })
    seat({ slow: true })
    for (let i = 0; i < 8; i++) player.say({ type: 'command', module: 'notes', action: 'write', payload: { size: BEHIND_BYTES / 2 }, seq: i })
    const behind = await lines('behind')
    expect(behind).toEqual([{ ...FROM_DM, event: 'behind', rule: 'bytes', bufferedAmount: expect.any(Number) as number }])
    expect(behind[0]!.bufferedAmount).toBeGreaterThan(BEHIND_BYTES)
    expect(await lines('caught-up')).toEqual([])
    while (slowQueue.length) slowQueue.shift()!.written()
    expect((await lines('caught-up')).map((l) => l.rule)).toEqual(['bytes'])
    expect(await lines('behind')).toHaveLength(1)
    expect(readFileSync(path(), 'utf8')).not.toContain(NAME)
  })
})

describe('the file', () => {
  it('is set aside once full, replacing the one set aside before, and started fresh', async () => {
    log = new NetLog(path(), 100)
    const old = join(dir, 'net-log.1.jsonl')
    writeFileSync(old, 'older\n')
    writeFileSync(path(), 'x'.repeat(90) + '\n')
    log.write({ event: 'first' })
    await log.flush()
    expect(readFileSync(old, 'utf8')).toBe('x'.repeat(90) + '\n')
    expect(await lines()).toEqual([{ event: 'first' }])
    for (let i = 0; i < 20; i++) log.write({ event: 'more', i })
    await log.flush()
    expect(statSync(path()).size).toBeLessThanOrEqual(100)
    expect(statSync(old).size).toBeLessThanOrEqual(100)
    expect((await lines()).at(-1)).toEqual({ event: 'more', i: 19 })
  })

  it('is counted, not thrown, when it cannot be written, and the table plays on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mkdirSync(path()) // a folder where the file should be
    table(log)
    const dm = seat()
    dm.say({ type: 'ping', t: 1, rtt: 9000 })
    dm.say({ type: 'command', module: 'notes', action: 'write', payload: { size: 5 }, seq: 1 })
    expect(dm.frames.map((f) => f.type)).toEqual(expect.arrayContaining(['session-state', 'pong', 'state-update']))
    await log.flush()
    expect(log.errors).toBe(2)
    expect(warn.mock.calls.filter(([said]) => String(said).startsWith('[net-log]'))).toHaveLength(1)
  })

  it('sits beside the database of a running server, with no name, token or address in it', async () => {
    vi.stubEnv('GAME_SERVER_DATA', dir)
    const server = await startServer({ port: 0, dbPath: join(dir, 'game.db') })
    let token: string
    try {
      const session = startSession(server.stores.sessions, server.stores.campaigns.create('Barovia').id)
      server.stores.identities.mint(DM_ID, session.campaign_id, NAME, 'dm')
      token = issueToken(server.config.secrets.hmacSecret, DM_ID, session.campaign_id, 'dm')
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${encodeURIComponent(token)}`)
      await once(socket, 'open')
      socket.send(JSON.stringify({ type: 'join', protocolVersion: PROTOCOL_VERSION }))
      socket.send(JSON.stringify({ type: 'ping', t: 1, rtt: 7000, hidden: true }))
      await vi.waitFor(async () => expect(await lines('lag')).toHaveLength(1))
      socket.close(1000)
      await vi.waitFor(async () => expect(await lines('drop')).toHaveLength(1))
    } finally {
      await server.close()
      vi.unstubAllEnvs()
    }
    expect((await lines()).map((l) => l.event)).toEqual(['join', 'hidden', 'lag', 'drop'])
    const text = readFileSync(path(), 'utf8')
    for (const secret of [NAME, 'Barovia', token, '127.0.0.1']) expect(text).not.toContain(secret)
  })
})
