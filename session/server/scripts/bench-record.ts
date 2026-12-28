// What the session record costs a live table (session-record plan §5). Run from session/server:
//
//   pnpm exec tsx scripts/bench-record.ts speed cold    1,000 player moves on a fresh process
//   pnpm exec tsx scripts/bench-record.ts speed warm    the same after a 200-move warm-up
//   pnpm exec tsx scripts/bench-record.ts speed warm fight   on the mover's turn in a running fight
//   pnpm exec tsx scripts/bench-record.ts speed warm limit   the same with the speed limit on
//   pnpm exec tsx scripts/bench-record.ts speed warm none patches   with both seats taking patches, as a table tab does
//   pnpm exec tsx scripts/bench-record.ts size          500 moves with Auto-explore on: rows and bytes per kind
//   pnpm exec tsx scripts/bench-record.ts size script   the same for the record tests' scripted session
//
// A real server on a file database, a scene of 200 tokens, one DM and one player seat. Each move
// goes in through the session manager exactly as a socket frame does, so the time is the whole
// command: routing, the module, the store, the broadcast to both seats, and anything recorded.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

const [mode = 'speed', temperature = 'cold', state = 'none', wire = 'whole'] = process.argv.slice(2)
if (!['none', 'fight', 'limit'].includes(state)) throw new Error(`state is none, fight or limit, not '${state}'`)
const dir = mkdtempSync(join(tmpdir(), 'bench-record-'))
process.env.GAME_SERVER_DATA = dir

const { startServer } = await import('../src/index')
const { PROTOCOL_VERSION } = await import('../src/config')
const { ClientConnection } = await import('../src/ws/ClientConnection')

const SIZE = 64
const SCENE = 'bench-scene'
const square = (x0: number, y0: number, x1: number, y1: number) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
]
const map = {
  version: '3.0',
  mapSettings: { name: 'Bench' },
  grid: { visible: true, snapDivision: 1, style: 'clean' },
  customImages: {},
  layers: [
    {
      id: 'layer-1',
      name: 'Dungeon',
      type: 'dungeon',
      levelId: 'level-1',
      visible: true,
      locked: false,
      opacity: 1,
      children: [],
      standaloneWalls: [],
      mergedFloor: [square(0, 0, SIZE, SIZE)],
      style: {},
      sublayerVisibility: { floor: true, grid: true, walls: true },
      rooms: [
        {
          id: 'hall',
          name: 'Hall',
          anchor: [SIZE / 2, SIZE / 2],
          boundary: square(0, 0, SIZE, SIZE),
          centroid: [SIZE / 2, SIZE / 2],
          area: SIZE * SIZE,
          isPathway: false,
        },
      ],
    },
  ],
}

const server = await startServer({ port: 0, trustedPort: 0, heartbeatMs: 60_000, dbPath: join(dir, 'game.db'), mirrorRoot: null })
const { stores } = server
const campaignId = stores.campaigns.create('Bench').id
stores.identities.mint('dm-1', campaignId, 'Ann', 'dm')
stores.identities.mint('p-1', campaignId, 'Pim', 'player')
stores.maps.insert(SCENE, campaignId, 'Bench', JSON.stringify(map))
stores.scenes.create(SCENE, campaignId, SCENE, 'Bench')
const sessionId = stores.sessions.createSession(campaignId, 'BENCH1').id
stores.sessions.setActiveScene(sessionId, SCENE)
stores.sessions.setTableFlags(sessionId, { paused: false, movementLocked: false, started: true, playersMakePcs: true, lobbyShowsScene: false, speedLimit: state === 'limit' })

let errors = 0
let lastError = ''
/** Run between the timed moves: each seat says which frame it applied last, when its frames are numbered. */
const acks: (() => void)[] = []
function seat(identityId: string, name: string, role: 'dm' | 'player') {
  let hear: (raw: string) => void = () => {}
  let last = ''
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    send(payload: string) {
      last = payload
      if (payload.startsWith('{"type":"error"')) {
        errors++
        lastError = payload
      }
    },
    on(event: string, h: never) {
      if (event === 'message') hear = h
    },
    ping() {},
    close() {},
    terminate() {},
  }
  server.sessions.accept(new ClientConnection(socket as never, { identityId, name, role, sessionId, campaignId }))
  const handler = (msg: unknown) => hear(JSON.stringify(msg))
  handler({ type: 'join', protocolVersion: PROTOCOL_VERSION, ...(wire === 'patches' ? { patches: true, acks: true } : {}) })
  acks.push(() => {
    const { n } = JSON.parse(last) as { n?: number }
    if (n !== undefined) handler({ type: 'ack', n })
  })
  let seq = 0
  return (module: string, action: string, payload: unknown) => handler({ type: 'command', module, action, payload, seq: ++seq })
}

const dm = seat('dm-1', 'Ann', 'dm')
for (let i = 0; i < 199; i++) {
  dm('tokens', 'place', { sceneId: SCENE, name: `Rat ${i}`, x: (i % 20) * 3 + 1.5, y: Math.floor(i / 20) * 3 + 1.5 })
}
const player = seat('p-1', 'Pim', 'player')
dm('tokens', 'place', { sceneId: SCENE, name: 'Bram', kind: 'pc', x: 1.5, y: 40.5 })
type TokensState = { byScene: Record<string, Record<string, { id: string; name: string }>> }
const tokens = (stores.moduleState.get(campaignId, 'tokens') as TokensState).byScene[SCENE]
const pc = Object.values(tokens).find((t) => t.name === 'Bram')!.id
dm('tokens', 'assign', { sceneId: SCENE, id: pc, identityId: 'p-1' })
if (state !== 'none') {
  const rats = Object.values(tokens).filter((t) => t.id !== pc).slice(0, 5)
  dm('initiative', 'start', {
    sceneId: SCENE,
    entries: [
      { name: 'Bram', kind: 'pc', tokenId: pc, identityId: 'p-1', initiative: 20 },
      ...rats.map((t) => ({ name: t.name, kind: 'npc', tokenId: t.id, initiative: 10 })),
    ],
  })
  // Bram rolled highest: it is his turn throughout, and the timed moves stay one step from its start.
  dm('initiative', 'begin', {})
}
// Off on a commit from before the speed limit, whatever was asked for.
const limited = (stores.sessions.get(sessionId) as { speed_limit?: number }).speed_limit === 1
if (Object.keys(tokens).length !== 200 || errors) throw new Error(`setup failed: ${Object.keys(tokens).length} tokens, ${lastError}`)

const tick = () => {
  if (wire === 'patches') for (const ack of acks) ack()
  return new Promise<void>((done) => setImmediate(done))
}
const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!

if (mode === 'speed') {
  // Back and forth between two cells: every move is a real write.
  const move = (i: number) => player('tokens', 'move', { sceneId: SCENE, id: pc, x: i % 2 ? 2.5 : 1.5, y: 40.5 })
  let i = 0
  if (temperature === 'warm') for (; i < 200; i++) move(i), await tick()
  const times: number[] = []
  const wall = performance.now()
  for (let n = 0; n < 1000; n++, i++) {
    const t0 = performance.now()
    move(i)
    times.push(performance.now() - t0)
    await tick()
  }
  const total = performance.now() - wall
  times.sort((a, b) => a - b)
  console.log(
    JSON.stringify({
      mode,
      temperature,
      state,
      wire,
      limited,
      median: +pct(times, 0.5).toFixed(4),
      p95: +pct(times, 0.95).toFixed(4),
      max: +times.at(-1)!.toFixed(4),
      loopMs: +total.toFixed(1),
      errors,
    }),
  )
} else {
  let recorded = sessionId
  if (temperature === 'script') {
    const fixture = await import('./record-script')
    const t = await fixture.startTable(server)
    await fixture.firstHalf(server, t)
    await fixture.secondHalf(server, t)
    errors += t.dm.errors.length + t.player.errors.length
    recorded = t.sessionId
  } else {
    dm('fog', 'set-on', { sceneId: SCENE, on: true })
    dm('fog', 'set-auto-explore', { sceneId: SCENE, autoExplore: true })
    // A walk along the rows, one cell a step, so the party keeps seeing new ground.
    for (let n = 0; n < 500; n++) {
      const row = Math.floor(n / 62)
      const col = row % 2 ? 62 - (n % 62) : 1 + (n % 62)
      player('tokens', 'move', { sceneId: SCENE, id: pc, x: col + 0.5, y: 40.5 + (row % 4) * 4 })
      await tick()
    }
  }
  server.journal.flush()
  const rows = stores.journal.rows(recorded)
  const kinds: Record<string, { rows: number; bytes: number }> = {}
  let fogBytes = 0
  let total = 0
  for (const row of rows) {
    const k = (kinds[row.kind] ??= { rows: 0, bytes: 0 })
    k.rows++
    k.bytes += Buffer.byteLength(row.body)
    total += Buffer.byteLength(row.body)
    if (row.kind === 'write') {
      const fog = (JSON.parse(row.body) as { changes: Record<string, unknown> }).changes.fog
      if (fog) fogBytes += Buffer.byteLength(JSON.stringify(fog))
    }
  }
  const open = rows.find((r) => r.kind === 'open')
  const openFog = open ? Buffer.byteLength(JSON.stringify((JSON.parse(open.body) as { modules: { fog?: unknown } }).modules.fog ?? null)) : 0
  console.log(
    JSON.stringify({
      mode,
      source: temperature === 'script' ? 'script' : '500 moves',
      kinds,
      totalBytes: total,
      fogWriteBytes: fogBytes,
      fogWriteShare: total ? +(fogBytes / total).toFixed(3) : 0,
      fogInOpenBytes: openFog,
      errors,
      lastError,
    }),
  )
}

await server.close()
rmSync(dir, { recursive: true, force: true })
