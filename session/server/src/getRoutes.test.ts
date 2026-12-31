// Opening a link never changes anything: every GET route is called with full rights and the
// database is compared, table by table, before and after. And no route takes a credential from
// the address, where it would end up in logs, histories and link previews.
//
// The one place that does is the WebSocket upgrade's `?token=` (index.ts): a browser cannot set
// a header on a socket. It is not an HTTP route and is left out here.

import { once } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Sqlite from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { SerializedMapData } from '@dnd/core/src/store/types'
import { SCENE, firstHalf, recordMap, startTable, type Table } from '../scripts/record-script'
import { createAdminPass } from './auth'
import { PROTOCOL_VERSION } from './config'
import { startServer, type RunningServer } from './index'

interface Call {
  /** Real addresses for the route, each answered with `status`. */
  paths: string[]
  /** The credential it asks for, sent as a header; absent on a public route. */
  credential?: string
  /** 200 unless said. */
  status?: number
}

/** GET routes that do write, each with why. Nothing else may. */
const WRITES: Record<string, string> = {
  '/api/auth/discord/callback': 'Discord sends the browser back here with a GET; it finds or makes the seat of who signed in',
}

/** Every GET route the dispatch in http.ts has, as `/api/campaigns/:id/scenes`. */
function dispatchedGets(): string[] {
  const source = readFileSync(join(import.meta.dirname, 'http.ts'), 'utf8')
  const dispatch = source.slice(source.indexOf('async function route('), source.indexOf('// ─── Routes'))
  const routes: string[] = []
  let block = ''
  for (const line of dispatch.split(/\r?\n/)) {
    if (/^ {2}if \(.*\{$/.test(line)) block = line
    if (!line.includes("method === 'GET'")) continue
    // A bare `if (method === 'GET')` takes its address from the block it sits in.
    const condition = line.includes('resource ===') ? line : block
    const parts = ['resource', 'id', 'sub', 'sub2', 'sub3', 'sub4', 'sub5'].flatMap((name) => {
      const literal = new RegExp(`\\b${name} === '([^']+)'`).exec(condition)
      if (literal) return [literal[1]!]
      return new RegExp(`&& ${name}\\b(?! ===)`).test(condition) ? [`:${name}`] : []
    })
    routes.push(`/api/${parts.join('/')}`)
  }
  return routes
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==',
  'base64',
)
/** A picture key the players' cut always keeps. */
const PICTURE = '__terrain-splat-0__'

let server: RunningServer
let db: Sqlite.Database
let t: Table
let screen: WebSocket
/** The routes a live table answers, then the one only a closed table does. */
let live: Record<string, Call>
let closed: Record<string, Call>

const send = (method: string, path: string, credential?: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    redirect: 'manual',
    headers: credential ? { authorization: `Bearer ${credential}` } : {},
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
  })

async function sent(method: string, path: string, credential?: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await send(method, path, credential, body)
  const answer = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${answer}`)
  return answer.startsWith('{') ? (JSON.parse(answer) as Record<string, unknown>) : {}
}

/** Every row of every table, as text. */
function dump(): Map<string, string> {
  const tables = db.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").all()
  return new Map(tables.map(({ name }) => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all())]))
}

const changed = (before: Map<string, string>, after: Map<string, string>): string[] =>
  [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name))

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'game-server-gets-'))
  process.env.GAME_SERVER_DATA = dir
  process.env.PUBLIC_TABLE_URL = 'https://table.example'
  process.env.DISCORD_CLIENT_ID = 'client-1'
  process.env.DISCORD_CLIENT_SECRET = 'secret-1'
  const noDiscord = () => Promise.reject(new Error('not in this test'))
  const dbPath = join(dir, 'gets.db')
  server = await startServer({
    port: 0,
    trustedPort: 0,
    heartbeatMs: 60_000,
    dbPath,
    mirrorRoot: null,
    discord: { exchangeCode: noDiscord, user: noDiscord, member: noDiscord },
  })
  db = new Sqlite(dbPath, { readonly: true })
  const admin = createAdminPass(server.stores.passes)
  t = await startTable(server)
  const { campaignId, sessionId, inviteCode, dmToken } = t

  // A map with a picture in it, played on and shared.
  const drawn = JSON.parse(recordMap()) as SerializedMapData
  drawn.customImages = { [PICTURE]: `data:image/png;base64,${PNG.toString('base64')}` }
  await sent('PUT', `/api/scenes/${SCENE}/publish`, dmToken, drawn)
  const mapId = server.stores.scenes.get(SCENE)!.map_id
  await firstHalf(server, t)
  await sent('PUT', `/api/campaigns/${campaignId}/cover`, dmToken, PNG)
  await sent('PUT', `/api/maps/${mapId}/thumbnail`, dmToken, PNG)
  await sent('PUT', `/api/maps/${mapId}/backdrop`, dmToken, PNG)
  const assetId = server.stores.assets.insert('bram', campaignId, 'image/png', PNG).id
  server.stores.campaignDiscord.put(campaignId, { guildId: '1', guildName: 'The Warren', dmDiscordId: '2' })
  const { key } = await sent('POST', `/api/sessions/${sessionId}/record/share/1`, dmToken)

  // The DM's open table, drawing the players' view whenever it is asked to.
  await t.dm.close()
  let viewToken = ''
  screen = new WebSocket(`ws://127.0.0.1:${server.port}/?token=${dmToken}`)
  screen.on('message', (raw: Buffer) => {
    const asked = JSON.parse(raw.toString()) as { type: string; requestId: string; viewToken: string }
    if (asked.type !== 'view-request') return
    viewToken = asked.viewToken
    void send('PUT', `/api/sessions/${sessionId}/view/${asked.requestId}`, dmToken, PNG)
  })
  await once(screen, 'open')
  const seated = once(screen, 'message')
  screen.send(JSON.stringify({ type: 'join', protocolVersion: PROTOCOL_VERSION }))
  await seated
  const bot = (await sent('POST', `/api/campaigns/${campaignId}/service-token`, admin, { role: 'dm' })).token as string
  await sent('POST', `/api/sessions/${sessionId}/view`, bot)

  live = {
    '/api/health': { paths: ['/api/health'] },
    '/api/auth/discord': { paths: ['/api/auth/discord'] },
    '/api/auth/discord/start': { paths: [`/api/auth/discord/start?code=${inviteCode}`, '/api/auth/discord/start?as=dm'], status: 302 },
    '/api/campaigns': { paths: ['/api/campaigns'], credential: admin },
    '/api/campaigns/:id/discord': { paths: [`/api/campaigns/${campaignId}/discord`], credential: dmToken },
    '/api/campaigns/:id/story/handouts': { paths: [`/api/campaigns/${campaignId}/story/handouts`], credential: dmToken },
    '/api/campaigns/:id/export': { paths: [`/api/campaigns/${campaignId}/export`], credential: dmToken },
    '/api/campaigns/:id/scenes': { paths: [`/api/campaigns/${campaignId}/scenes`], credential: dmToken },
    '/api/campaigns/:id/session': { paths: [`/api/campaigns/${campaignId}/session`], credential: dmToken },
    '/api/campaigns/:id/cover': { paths: [`/api/campaigns/${campaignId}/cover`], credential: dmToken },
    '/api/campaigns/:id/records': { paths: [`/api/campaigns/${campaignId}/records`], credential: dmToken },
    '/api/maps/:id': { paths: [`/api/maps/${SCENE}`, `/api/maps/${SCENE}?images=external&rooms=derived`], credential: dmToken },
    '/api/maps/:id/images/:sub2': { paths: [`/api/maps/${SCENE}/images/${PICTURE}`], credential: dmToken },
    '/api/maps/:id/thumbnail': { paths: [`/api/maps/${mapId}/thumbnail`], credential: dmToken },
    '/api/maps/:id/backdrop': { paths: [`/api/maps/${mapId}/backdrop`], credential: dmToken },
    '/api/assets/:id': { paths: [`/api/assets/${assetId}`], credential: dmToken },
    '/api/resolve/:id': { paths: [`/api/resolve/${inviteCode}`] },
    '/api/resolve/:id/cover': { paths: [`/api/resolve/${inviteCode}/cover`] },
    '/api/resolve/:id/card': { paths: [`/api/resolve/${inviteCode}/card`] },
    '/api/sessions/:id/record': { paths: [`/api/sessions/${sessionId}/record`], credential: dmToken },
    '/api/sessions/:id/record/maps/:sub3': { paths: [`/api/sessions/${sessionId}/record/maps/${mapId}`], credential: dmToken },
    '/api/sessions/:id/record/maps/:sub3/images/:sub5': {
      paths: [`/api/sessions/${sessionId}/record/maps/${mapId}/images/${PICTURE}`],
      credential: dmToken,
    },
    '/api/sessions/:id/record/share/:sub3': { paths: [`/api/sessions/${sessionId}/record/share/1`], credential: dmToken },
    '/api/sessions/:id/view-state': { paths: [`/api/sessions/${sessionId}/view-state`], credential: viewToken },
    '/api/watch/:id': {
      paths: [`/api/watch/${key}`, `/api/watch/${key}/maps/${mapId}`, `/api/watch/${key}/maps/${mapId}/images/${PICTURE}`],
    },
    '/api/scenes/:id/prep': { paths: [`/api/scenes/${SCENE}/prep`], credential: dmToken },
    '/api/scenes/:id/player-children': { paths: [`/api/scenes/${SCENE}/player-children`], credential: dmToken },
  }
  closed = {
    '/api/sessions/:id/closing-picture': { paths: [`/api/sessions/${sessionId}/closing-picture`], credential: dmToken },
  }
}, 60_000)

afterAll(async () => {
  delete process.env.PUBLIC_TABLE_URL
  delete process.env.DISCORD_CLIENT_ID
  delete process.env.DISCORD_CLIENT_SECRET
  screen?.terminate()
  await t?.player.close()
  db?.close()
  await server?.close()
})

/** Calls each route and names every table that is not as it was. */
async function readAll(calls: Record<string, Call>): Promise<void> {
  // Play not saved yet is saved first: the record routes save what is waiting before they read
  // it, which would have been written a moment later without them.
  server.journal.flush()
  const start = dump()
  for (const [route, { paths, credential, status = 200 }] of Object.entries(calls)) {
    for (const path of paths) {
      const before = dump()
      const res = await send('GET', path, credential)
      await res.arrayBuffer()
      expect(res.status, path).toBe(status)
      expect(changed(before, dump()), `${route} wrote to`).toEqual([])
    }
  }
  server.journal.flush()
  expect(changed(start, dump()), 'written after the answers').toEqual([])
}

/** The credential in the address and no header: refused, whatever the parameter is called. */
async function refuseFromAddress(calls: Record<string, Call>): Promise<void> {
  for (const { paths, credential } of Object.values(calls)) {
    if (!credential) continue
    for (const path of paths) {
      for (const name of ['token', 'access_token', 'pass']) {
        const res = await send('GET', `${path}${path.includes('?') ? '&' : '?'}${name}=${encodeURIComponent(credential)}`)
        await res.arrayBuffer()
        expect([401, 403], `${path} with ?${name}=`).toContain(res.status)
      }
    }
  }
}

describe('GET routes', () => {
  it('are all listed here', () => {
    expect([...Object.keys(live), ...Object.keys(closed), ...Object.keys(WRITES)].sort()).toEqual(dispatchedGets().sort())
  })

  it('leave the database exactly as it was', async () => {
    await readAll(live)
  }, 60_000)

  it('take no credential from the address', async () => {
    await refuseFromAddress(live)
  }, 60_000)

  it("hold for a closed table's picture too", async () => {
    await sent('DELETE', `/api/sessions/${t.sessionId}`, t.dmToken)
    await readAll(closed)
    await refuseFromAddress(closed)
  }, 60_000)
})
