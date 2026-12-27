// Bot step B — the players' view picture. The desk's own clock (fake timers), then the routes on
// a real server: what the drawing is handed (nothing a player may not see), who is asked, and who
// may answer.

import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { DoorChild } from '@dnd/core/src/shared/types'
import type { DungeonLayer, SerializedMapData } from '@dnd/core/src/store/types'
import type { Token, TokensState } from '@dnd/mechanics/tokens'
import { createAdminPass, verifyToken } from './auth'
import { PROTOCOL_VERSION } from './config'
import { MAX_THUMBNAIL_BYTES } from './db/stores'
import { startServer, type RunningServer } from './index'
import { CLOSING_PICTURE_MS, VIEW_TOKEN_TTL_MS, VIEW_WAIT_MS, createViewDesk, partyView } from './view'
import type { ViewPicture } from './ws/SessionManager'

const picture = (sceneId = 's1'): ViewPicture => ({ bytes: Buffer.from('x'), mime: 'image/png', sceneId, at: 1 })

describe('the view desk', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('answers null when nobody can be asked, without waiting', async () => {
    const desk = createViewDesk()
    expect(await desk.ask('sess', 'table', () => null)).toBeNull()
  })

  it('answers null after 10 s with no upload, and forgets the request', async () => {
    vi.useFakeTimers()
    const desk = createViewDesk()
    let id = ''
    const asked = desk.ask('sess', 'table', (requestId) => {
      id = requestId
      return { dmIdentityId: 'dm', sceneId: 's1' }
    })
    let settled: ViewPicture | null | undefined
    void asked.then((p) => (settled = p))
    await vi.advanceTimersByTimeAsync(VIEW_WAIT_MS - 1)
    expect(settled).toBeUndefined()
    expect(desk.pending(id)).toEqual({ sessionId: 'sess', dmIdentityId: 'dm', sceneId: 's1' })
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBeNull()
    expect(desk.pending(id)).toBeNull()
    expect(desk.answer(id, picture())).toBe(false)
  })

  it('answers the upload, and a second ask while one is out shares it', async () => {
    const desk = createViewDesk()
    let sends = 0
    let id = ''
    const send = (requestId: string) => {
      sends++
      id = requestId
      return { dmIdentityId: 'dm', sceneId: 's1' }
    }
    const first = desk.ask('sess', 'table', send)
    const second = desk.ask('sess', 'table', send)
    expect(sends).toBe(1)
    expect(desk.answer(id, picture())).toBe(true)
    expect(await first).toEqual(picture())
    expect(await second).toEqual(picture())
    // Settled: the next ask is a new request.
    void desk.ask('sess', 'table', send)
    expect(sends).toBe(2)
  })

  it('never answers an ask for the party with the whole map, or the other way round', async () => {
    const desk = createViewDesk()
    const ids: string[] = []
    const send = (requestId: string) => {
      ids.push(requestId)
      return { dmIdentityId: 'dm', sceneId: 's1' }
    }
    const table = desk.ask('sess', 'table', send)
    const party = desk.ask('sess', 'party', send)
    expect(ids).toHaveLength(2)
    desk.answer(ids[1]!, picture('party'))
    desk.answer(ids[0]!, picture('table'))
    expect((await table)?.sceneId).toBe('table')
    expect((await party)?.sceneId).toBe('party')
  })

  it('keeps a closing picture for ten minutes after it was drawn', () => {
    let now = 1
    const desk = createViewDesk(VIEW_WAIT_MS, () => now)
    expect(desk.kept('sess')).toBeNull()
    desk.keep('sess', picture())
    now = CLOSING_PICTURE_MS
    expect(desk.kept('sess')).toEqual(picture())
    expect(desk.kept('other')).toBeNull()
    now = CLOSING_PICTURE_MS + 1
    expect(desk.kept('sess')).toBeNull()
  })

  it('holds a pass for its own session and scene until it runs out', () => {
    let now = 1000
    const desk = createViewDesk(VIEW_WAIT_MS, () => now)
    desk.issue('pass', 'sess', 's1', 'party', 2000)
    expect(desk.pass('pass', 'sess')).toEqual({ sceneId: 's1', kind: 'party' })
    expect(desk.pass('pass', 'other')).toBeNull()
    expect(desk.pass('other-pass', 'sess')).toBeNull()
    now = 2000
    expect(desk.pass('pass', 'sess')).toBeNull()
  })
})

describe('partyView', () => {
  const LEVELS = [{ id: 'top' }, { id: 'mid' }, { id: 'low' }]
  const at = (x: number, y: number, levelId?: string, over: Partial<Token> = {}): Token =>
    ({ id: `${x},${y},${levelId}`, kind: 'pc', hidden: false, size: 'medium', x, y, ...(levelId ? { levelId } : {}), ...over }) as Token

  it('frames the characters with four cells on every side', () => {
    expect(partyView(LEVELS, [at(10.5, 5.5, 'mid'), at(14.5, 8.5, 'mid')], 'low')).toEqual({
      levelId: 'mid',
      frame: { x: 6, y: 1, w: 13, h: 12 },
    })
    // A bigger token is framed whole.
    expect(partyView([], [at(10, 10, undefined, { size: 'large' })], '')!.frame).toEqual({ x: 5, y: 5, w: 10, h: 10 })
  })

  it('takes the level most of them are on, a token naming none being on Level 1', () => {
    expect(partyView(LEVELS, [at(1.5, 1.5, 'top'), at(2.5, 2.5), at(3.5, 3.5, 'gone')], 'top')).toMatchObject({ levelId: 'low', frame: { x: -2, w: 10 } })
  })

  it('a tie goes to the level the DM is looking at when it is one of them, else to the lowest', () => {
    const split = [at(1.5, 1.5, 'mid'), at(2.5, 2.5, 'top')]
    expect(partyView(LEVELS, split, 'top')!.levelId).toBe('top')
    expect(partyView(LEVELS, split, 'low')!.levelId).toBe('mid')
  })

  it('counts neither monsters nor hidden characters, and is null with no character', () => {
    const others = [at(1.5, 1.5, 'top', { kind: 'monster' }), at(2.5, 2.5, 'top', { hidden: true }), at(3.5, 3.5, 'top', { kind: 'npc', ownerId: 'p' })]
    expect(partyView(LEVELS, others, 'top')).toBeNull()
    expect(partyView(LEVELS, [...others, at(4.5, 4.5, 'low')], 'top')!.levelId).toBe('low')
  })
})

// ── On a real server ─────────────────────────────────────────────────────────

type Body = Record<string, unknown>
type Msg = Record<string, unknown>

/** The dressed crypt the fog rows use: it has a secret door. */
const CRYPT = JSON.parse(readFileSync(join(import.meta.dirname, '../../testdata/emberhold-crypt.mapbuilder'), 'utf8')) as SerializedMapData
const cryptLayer = CRYPT.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!
const SECRET = cryptLayer.children.find((c): c is DoorChild => c.childType === 'door' && !!c.isSecret)!
/** Two rooms' middles, open floor a token may stand on. */
const [ROOM_A, ROOM_B] = (cryptLayer.rooms ?? [])
  .filter((room) => !room.isPathway && room.centroid)
  .map((room) => ({ x: Math.floor(room.centroid![0]) + 0.5, y: Math.floor(room.centroid![1]) + 0.5 }))
/** Words that must never reach the drawing. */
const HIDDEN_NAME = 'Lurking Canary'
const GM_NOTE = 'GM note canary: the vault key is under the altar'

const label = (id: string, text: string, players?: true) => ({
  id,
  name: id,
  childType: 'text',
  visible: true,
  text,
  position: { ...SECRET.position },
  rotation: 0,
  scale: 1,
  fontSize: 0.8,
  color: '#1b1b1b',
  width: 3,
  height: 1,
  ...(players ? { players } : {}),
})

/** The crypt with a DM-only note and a label for players, both by the secret door. */
const MAP: SerializedMapData = {
  ...CRYPT,
  layers: CRYPT.layers.map((layer) =>
    layer === cryptLayer
      ? ({ ...cryptLayer, children: [...cryptLayer.children, label('gm-note', GM_NOTE), label('hall-sign', 'Hall', true)] } as DungeonLayer)
      : layer,
  ),
}

/** Smallest thing the server reads as a png. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('picture of the players view')])

async function api(base: string, method: string, path: string, token?: string, body?: unknown) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
  })
  const bytes = Buffer.from(await response.arrayBuffer())
  const text = bytes.toString('utf8')
  return { status: response.status, headers: response.headers, bytes, text, body: (text.startsWith('{') ? JSON.parse(text) : {}) as Body }
}

async function seat(port: number, token: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`)
  const frames: Msg[] = []
  socket.on('message', (raw: Buffer) => frames.push(JSON.parse(raw.toString()) as Msg))
  await once(socket, 'open')
  socket.send(JSON.stringify({ type: 'join', protocolVersion: PROTOCOL_VERSION }))
  const until = async (match: (m: Msg) => boolean, ms = 3000): Promise<Msg> => {
    const end = Date.now() + ms
    for (;;) {
      const hit = frames.find(match)
      if (hit) return hit
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  const command = (module: string, action: string, payload: unknown) =>
    socket.send(JSON.stringify({ type: 'command', module, action, payload, seq: 1 }))
  await until((m) => m.type === 'session-state')
  return { socket, frames, until, command }
}

interface Table {
  server: RunningServer
  base: string
  campaignId: string
  sceneId: string
  sessionId: string
  dmToken: string
  botToken: string
  botPlayerToken: string
  playerToken: string
}

/**
 * A crypt table with a bot (DM and player passes) and one player who has joined, not yet started.
 * `beforeBot` runs once the table is open and before the bot's seats exist.
 */
async function withTable(
  body: (t: Table) => Promise<void>,
  beforeBot?: (t: { server: RunningServer; base: string; campaignId: string; inviteCode: string }) => Promise<void>,
  { map = MAP, ...options }: { map?: SerializedMapData; viewWaitMs?: number } = {},
) {
  const server = await startServer({ port: 0, trustedPort: 0, heartbeatMs: 60_000, dbPath: ':memory:', ...options })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const adminPass = createAdminPass(server.stores.passes)
    const campaign = await api(base, 'POST', '/api/campaigns', adminPass, {})
    const campaignId = campaign.body.campaignId as string
    const dmToken = campaign.body.token as string
    const sceneId = (await api(base, 'POST', `/api/campaigns/${campaignId}/maps`, dmToken, map)).body.sceneId as string
    const opened = await api(base, 'POST', '/api/sessions', dmToken, { campaignId, sceneId })
    const joined = await api(base, 'POST', '/api/join', undefined, { code: opened.body.inviteCode, name: 'Pim' })
    await beforeBot?.({ server, base, campaignId, inviteCode: opened.body.inviteCode as string })
    const service = (role: string) =>
      api(base, 'POST', `/api/campaigns/${campaignId}/service-token`, adminPass, { role }).then((r) => r.body.token as string)
    await body({
      server,
      base,
      campaignId,
      sceneId,
      sessionId: opened.body.sessionId as string,
      dmToken,
      botToken: await service('dm'),
      botPlayerToken: await service('player'),
      playerToken: joined.body.token as string,
    })
  } finally {
    await server.close()
  }
}

const tokensOf = (server: RunningServer, campaignId: string, sceneId: string): Token[] =>
  Object.values((server.stores.moduleState.get(campaignId, 'tokens') as TokensState | undefined)?.byScene[sceneId] ?? {})

/** The DM's table open and started, with a hidden token and a shown one on the crypt. */
async function startedTable(t: Table) {
  const dm = await seat(t.server.port, t.dmToken)
  const bot = await seat(t.server.port, t.botToken)
  dm.command('table', 'start', { on: true })
  await dm.until(() => t.server.stores.sessions.get(t.sessionId)?.started === 1)
  dm.command('tokens', 'place', { name: HIDDEN_NAME, ...ROOM_A!, disposition: 'hostile', hidden: true })
  dm.command('tokens', 'place', { name: 'Goblin Guard', ...ROOM_B!, disposition: 'hostile' })
  await dm.until(() => tokensOf(t.server, t.campaignId, t.sceneId).length === 2)
  return { dm, bot }
}

/** The bot's ask, and the `view-request` the DM's socket gets for it. */
async function ask(t: Table, dm: Awaited<ReturnType<typeof seat>>) {
  dm.frames.length = 0
  const answer = api(t.base, 'POST', `/api/sessions/${t.sessionId}/view`, t.botToken)
  const request = (await dm.until((m) => m.type === 'view-request')) as { requestId: string; sceneId: string; viewToken: string }
  return { answer, request }
}

describe('POST /api/sessions/:id/view', () => {
  it('hands the drawing a player cut: no hidden token, unfound secret door or DM-only note', async () => {
    await withTable(async (t) => {
      const { dm, bot } = await startedTable(t)
      const { answer, request } = await ask(t, dm)
      expect(request.sceneId).toBe(t.sceneId)
      // The bot's own DM socket is never the one asked.
      expect(bot.frames.some((m) => m.type === 'view-request')).toBe(false)

      const state = await api(t.base, 'GET', `/api/sessions/${t.sessionId}/view-state`, request.viewToken)
      expect(state.status).toBe(200)
      expect(state.body.you).toMatchObject({ role: 'player', name: 'Goblin Bot', service: true })
      expect(state.text).not.toContain(HIDDEN_NAME)
      expect(state.text).toContain('Goblin Guard')

      const map = await api(t.base, 'GET', `/api/maps/${t.sceneId}?images=external&rooms=derived`, request.viewToken)
      expect(map.status).toBe(200)
      const ids = new Set((map.body as unknown as SerializedMapData).layers.flatMap((l) => ('children' in l ? l.children.map((c) => c.id) : [])))
      expect(ids.has(SECRET.id)).toBe(false)
      expect(ids.has('gm-note')).toBe(false)
      expect(map.text).not.toContain(GM_NOTE)
      // The same map as the DM holds it has all three, so the absences above are the cut's.
      const whole = await api(t.base, 'GET', `/api/maps/${t.sceneId}`, t.dmToken)
      expect(whole.text).toContain(SECRET.id)
      expect(whole.text).toContain(GM_NOTE)

      const put = await api(t.base, 'PUT', `/api/sessions/${t.sessionId}/view/${request.requestId}`, t.dmToken, PNG)
      expect(put.status).toBe(204)
      const got = await answer
      expect(got.status).toBe(200)
      expect(got.headers.get('content-type')).toBe('image/png')
      expect(got.headers.get('x-scene-id')).toBe(t.sceneId)
      expect(got.bytes.equals(PNG)).toBe(true)
      dm.socket.close()
      bot.socket.close()
    })
  })

  it('takes the drawing pass and no other for view-state', async () => {
    await withTable(async (t) => {
      const { dm, bot } = await startedTable(t)
      const { answer, request } = await ask(t, dm)
      const path = `/api/sessions/${t.sessionId}/view-state`
      for (const token of [t.botPlayerToken, t.playerToken, t.dmToken, t.botToken, undefined]) {
        expect((await api(t.base, 'GET', path, token)).status).toBe(401)
      }
      await api(t.base, 'PUT', `/api/sessions/${t.sessionId}/view/${request.requestId}`, t.dmToken, PNG)
      await answer
      dm.socket.close()
      bot.socket.close()
    })
  })

  it("mints the pass for the bot's own seat, not a person who took its name first", async () => {
    let guest = ''
    let namesake = ''
    await withTable(
      async (t) => {
        const { dm, bot } = await startedTable(t)
        const { answer, request } = await ask(t, dm)
        const secret = t.server.config.secrets.hmacSecret
        const botSeat = verifyToken(secret, t.botPlayerToken)!.identityId
        expect([guest, namesake]).not.toContain(botSeat)
        expect(verifyToken(secret, request.viewToken)?.identityId).toBe(botSeat)

        const state = await api(t.base, 'GET', `/api/sessions/${t.sessionId}/view-state`, request.viewToken)
        expect(state.status).toBe(200)
        expect(state.body.you).toMatchObject({ identityId: botSeat, service: true })
        await api(t.base, 'PUT', `/api/sessions/${t.sessionId}/view/${request.requestId}`, t.dmToken, PNG)
        await answer
        dm.socket.close()
        bot.socket.close()
      },
      async ({ server, base, campaignId, inviteCode }) => {
        // A guest who types the bot's name gets it with " (player)" after it.
        const joined = await api(base, 'POST', '/api/join', undefined, { code: inviteCode, name: 'Goblin Bot' })
        guest = joined.body.identityId as string
        expect(server.stores.identities.get(guest)?.name).toBe('Goblin Bot (player)')
        // …and a seat from before that rule, with the bare name.
        namesake = server.stores.identities.mint('namesake', campaignId, 'Goblin Bot', 'player').id
      },
    )
  })

  it('refuses a drawing pass that has run out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await withTable(async (t) => {
        const { dm, bot } = await startedTable(t)
        const { answer, request } = await ask(t, dm)
        const path = `/api/sessions/${t.sessionId}/view-state`
        expect((await api(t.base, 'GET', path, request.viewToken)).status).toBe(200)
        vi.setSystemTime(Date.now() + VIEW_TOKEN_TTL_MS)
        expect((await api(t.base, 'GET', path, request.viewToken)).status).toBe(401)
        await api(t.base, 'PUT', `/api/sessions/${t.sessionId}/view/${request.requestId}`, t.dmToken, PNG)
        await answer
        dm.socket.close()
        bot.socket.close()
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses the drawing while the live scene is not the one asked for', async () => {
    await withTable(async (t) => {
      const other = (await api(t.base, 'POST', `/api/campaigns/${t.campaignId}/maps`, t.dmToken, MAP)).body.sceneId as string
      const { dm, bot } = await startedTable(t)
      const { answer, request } = await ask(t, dm)
      const path = `/api/sessions/${t.sessionId}/view-state`
      const liveScene = (sceneId: string) => () => t.server.stores.sessions.get(t.sessionId)?.active_scene_id === sceneId

      dm.command('scenes', 'activate', { sceneId: other })
      await dm.until(liveScene(other))
      const refused = await api(t.base, 'GET', path, request.viewToken)
      expect(refused.status).toBe(409)
      expect(refused.body).toEqual({ error: 'the scene changed' })

      // Back on the scene asked for, the same pass reads the table again.
      dm.command('scenes', 'activate', { sceneId: t.sceneId })
      await dm.until(liveScene(t.sceneId))
      expect((await api(t.base, 'GET', path, request.viewToken)).status).toBe(200)
      await api(t.base, 'PUT', `/api/sessions/${t.sessionId}/view/${request.requestId}`, t.dmToken, PNG)
      await answer
      dm.socket.close()
      bot.socket.close()
    })
  })

  it('draws the first scene when the DM never picked one, as the table shows it', async () => {
    await withTable(async (t) => {
      const { dm, bot } = await startedTable(t)
      // A session opened without a pick plays the campaign's first scene; nothing is saved for it.
      t.server.stores.sessions.setActiveScene(t.sessionId, null)
      const { answer, request } = await ask(t, dm)
      expect(request.sceneId).toBe(t.sceneId)
      expect((await api(t.base, 'GET', `/api/sessions/${t.sessionId}/view-state`, request.viewToken)).status).toBe(200)
      await api(t.base, 'PUT', `/api/sessions/${t.sessionId}/view/${request.requestId}`, t.dmToken, PNG)
      expect((await answer).headers.get('x-scene-id')).toBe(t.sceneId)
      dm.socket.close()
      bot.socket.close()
    })
  })

  it('is "not available" at once when only the bot is connected', async () => {
    await withTable(async (t) => {
      const { dm, bot } = await startedTable(t)
      dm.socket.close()
      await bot.until((m) => m.type === 'player-left')
      const started = Date.now()
      const answer = await api(t.base, 'POST', `/api/sessions/${t.sessionId}/view`, t.botToken)
      expect(answer.status).toBe(503)
      expect(answer.body).toEqual({ error: 'not available' })
      expect(Date.now() - started).toBeLessThan(2000)
      bot.socket.close()
    })
  })

  it('is "not available" at once while the table is in the lobby, and asks nobody', async () => {
    await withTable(async (t) => {
      const dm = await seat(t.server.port, t.dmToken)
      const answer = await api(t.base, 'POST', `/api/sessions/${t.sessionId}/view`, t.botToken)
      expect(answer.status).toBe(503)
      expect(answer.body).toEqual({ error: 'not available' })
      expect(dm.frames.some((m) => m.type === 'view-request')).toBe(false)
      dm.socket.close()
    })
  })

  it('is the bot\'s to ask: the DM and a player are refused', async () => {
    await withTable(async (t) => {
      const path = `/api/sessions/${t.sessionId}/view`
      expect((await api(t.base, 'POST', path, t.dmToken)).status).toBe(403)
      expect((await api(t.base, 'POST', path, t.playerToken)).status).toBe(403)
      expect((await api(t.base, 'POST', path)).status).toBe(401)
    })
  })
})

describe('PUT /api/sessions/:id/view/:requestId', () => {
  it('takes the upload from the DM seat that was asked, and refuses the rest', async () => {
    await withTable(async (t) => {
      const { dm, bot } = await startedTable(t)
      const { answer, request } = await ask(t, dm)
      const path = `/api/sessions/${t.sessionId}/view/${request.requestId}`

      // Another campaign's DM, at a table of their own.
      const other = await api(t.base, 'POST', '/api/campaigns', createAdminPass(t.server.stores.passes), {})
      const otherScene = (await api(t.base, 'POST', `/api/campaigns/${other.body.campaignId as string}/maps`, other.body.token as string, MAP)).body.sceneId
      const otherSession = await api(t.base, 'POST', '/api/sessions', other.body.token as string, { campaignId: other.body.campaignId, sceneId: otherScene })
      expect((await api(t.base, 'PUT', path, other.body.token as string, PNG)).status).toBe(404)
      // The right DM, the wrong session.
      expect((await api(t.base, 'PUT', `/api/sessions/${otherSession.body.sessionId as string}/view/${request.requestId}`, t.dmToken, PNG)).status).toBe(404)
      expect((await api(t.base, 'PUT', path, t.playerToken, PNG)).status).toBe(403)
      expect((await api(t.base, 'PUT', path, t.botToken, PNG)).status).toBe(403)
      expect((await api(t.base, 'PUT', path, request.viewToken, PNG)).status).toBe(403)
      expect((await api(t.base, 'PUT', `/api/sessions/${t.sessionId}/view/not-a-request`, t.dmToken, PNG)).status).toBe(404)
      expect((await api(t.base, 'PUT', path, t.dmToken, Buffer.from('not a picture'))).status).toBe(400)
      const tooBig = Buffer.concat([PNG, Buffer.alloc(MAX_THUMBNAIL_BYTES)])
      expect((await api(t.base, 'PUT', path, t.dmToken, tooBig)).status).toBe(413)

      // None of those answered the ask; the DM's own upload does.
      expect((await api(t.base, 'PUT', path, t.dmToken, PNG)).status).toBe(204)
      expect((await answer).status).toBe(200)
      // Answered once: the request is gone.
      expect((await api(t.base, 'PUT', path, t.dmToken, PNG)).status).toBe(404)
      dm.socket.close()
      bot.socket.close()
    })
  })
})

describe('the closing picture', () => {
  const UP = 'floor-up'
  /** The crypt with a second floor over it: the same floor, nothing on it. */
  const HOUSE: SerializedMapData = {
    ...MAP,
    levels: [{ id: UP, name: 'Upper floor' }, { id: cryptLayer.levelId, name: 'Level 1' }],
    layers: [...MAP.layers, { ...cryptLayer, id: 'upper', levelId: UP, children: [], rooms: [], standaloneWalls: [] } as DungeonLayer],
  }
  const close = (t: Table, path = '/end') => api(t.base, 'POST', `/api/sessions/${t.sessionId}${path}`, t.dmToken)
  const closing = (t: Table, token = t.botToken, sessionId = t.sessionId) =>
    api(t.base, 'GET', `/api/sessions/${sessionId}/closing-picture`, token)
  const active = (t: Table) => t.server.stores.sessions.get(t.sessionId)?.active
  type Dm = Awaited<ReturnType<typeof seat>>
  const requests = (dm: Dm) => dm.frames.filter((m) => m.type === 'view-request') as { requestId: string; viewToken: string }[]
  const request = async (dm: Dm, n = 1) => {
    await dm.until(() => requests(dm).length >= n)
    return requests(dm)[n - 1]!
  }
  const upload = (t: Table, requestId: string, bytes = PNG) => api(t.base, 'PUT', `/api/sessions/${t.sessionId}/view/${requestId}`, t.dmToken, bytes)

  for (const path of ['/end', '/reset']) {
    it(`${path}: the party's floor and cells are drawn before the table ends, and the bot fetches it after`, async () => {
      await withTable(
        async (t) => {
          const { dm, bot } = await startedTable(t)
          dm.command('tokens', 'place', { name: 'Marra', kind: 'pc', ...ROOM_A!, levelId: UP })
          dm.command('tokens', 'place', { name: 'Tomen', kind: 'pc', ...ROOM_B!, levelId: UP })
          dm.command('tokens', 'place', { name: 'Straggler', kind: 'pc', ...ROOM_A! })
          await dm.until(() => tokensOf(t.server, t.campaignId, t.sceneId).length === 5)

          const closed = close(t, path)
          const asked = await request(dm)
          expect(active(t)).toBe(1)
          const seen = await api(t.base, 'GET', `/api/sessions/${t.sessionId}/view-state`, asked.viewToken)
          const [x, y] = [Math.min(ROOM_A!.x, ROOM_B!.x) - 4.5, Math.min(ROOM_A!.y, ROOM_B!.y) - 4.5]
          expect(seen.body.view).toEqual({
            levelId: UP,
            frame: { x, y, w: Math.abs(ROOM_A!.x - ROOM_B!.x) + 9, h: Math.abs(ROOM_A!.y - ROOM_B!.y) + 9 },
          })
          // The tokens of that floor, as a player on it is sent them.
          const drawn = (seen.body.state as { modules: { tokens: TokensState } }).modules.tokens.byScene[t.sceneId]!
          expect(Object.values(drawn).map((token) => token.name).sort()).toEqual(['Marra', 'Tomen'])

          expect((await upload(t, asked.requestId)).status).toBe(204)
          const answer = await closed
          expect(answer.status).toBe(200)
          expect(active(t)).toBe(0)
          await bot.until((m) => m.type === 'session-ended')
          const got = await closing(t)
          expect(got.status).toBe(200)
          expect(got.bytes.equals(PNG)).toBe(true)
          expect(got.headers.get('content-type')).toBe('image/png')
          expect(got.headers.get('x-scene-id')).toBe(t.sceneId)
          // The session a reset opened has none of its own.
          if (path === '/reset') expect((await closing(t, t.botToken, answer.body.sessionId as string)).status).toBe(404)
          expect((await closing(t, t.botPlayerToken)).status).toBe(403)
          expect((await closing(t, '')).status).toBe(401)
        },
        undefined,
        { map: HOUSE },
      )
    })
  }

  it('an ask for the whole map at the same time is its own drawing, with no party view', async () => {
    await withTable(async (t) => {
      const { dm } = await startedTable(t)
      dm.command('tokens', 'place', { name: 'Marra', kind: 'pc', ...ROOM_A! })
      await dm.until(() => tokensOf(t.server, t.campaignId, t.sceneId).length === 3)
      const { answer: board, request: whole } = await ask(t, dm)
      const closed = close(t)
      const party = await request(dm, 2)
      const state = (token: string) => api(t.base, 'GET', `/api/sessions/${t.sessionId}/view-state`, token)
      expect((await state(whole.viewToken)).body.view).toBeUndefined()
      expect((await state(party.viewToken)).body.view).toBeDefined()
      const other = Buffer.concat([PNG, Buffer.from('board')])
      await upload(t, whole.requestId, other)
      await upload(t, party.requestId)
      expect((await board).bytes.equals(other)).toBe(true)
      await closed
      expect((await closing(t)).bytes.equals(PNG)).toBe(true)
    })
  })

  it('with no character on the map it is the whole map', async () => {
    await withTable(async (t) => {
      const { dm } = await startedTable(t)
      const closed = close(t)
      const asked = await request(dm)
      const seen = await api(t.base, 'GET', `/api/sessions/${t.sessionId}/view-state`, asked.viewToken)
      expect(seen.status).toBe(200)
      expect(seen.body.view).toBeUndefined()
      await upload(t, asked.requestId)
      expect((await closed).status).toBe(200)
    })
  })

  it('a tab that never answers holds the close for the wait and no longer', async () => {
    await withTable(
      async (t) => {
        const { dm } = await startedTable(t)
        const closed = close(t)
        await request(dm)
        expect(active(t)).toBe(1)
        expect((await closed).status).toBe(200)
        expect(active(t)).toBe(0)
        expect((await closing(t)).status).toBe(404)
      },
      undefined,
      { viewWaitMs: 200 },
    )
  })

  it('closes at once in the lobby and with no DM tab open', async () => {
    await withTable(async (t) => {
      const dm = await seat(t.server.port, t.dmToken)
      expect((await close(t)).status).toBe(200)
      expect(requests(dm)).toEqual([])
      expect((await closing(t)).status).toBe(404)
    })
    await withTable(async (t) => {
      const { dm, bot } = await startedTable(t)
      dm.socket.close()
      await bot.until((m) => m.type === 'player-left')
      const started = Date.now()
      expect((await close(t)).status).toBe(200)
      expect(Date.now() - started).toBeLessThan(2000)
      expect((await closing(t)).status).toBe(404)
    })
  })

  it('two closes at once share one drawing, and a reset that finds the table closed is refused', async () => {
    await withTable(async (t) => {
      const { dm, bot } = await startedTable(t)
      const first = close(t)
      const second = close(t)
      const reset = close(t, '/reset')
      const asked = await request(dm)
      await new Promise((r) => setTimeout(r, 100))
      expect(requests(dm)).toHaveLength(1)
      await upload(t, asked.requestId)
      const [a, b, c] = await Promise.all([first, second, reset])
      // Whichever came back first ended it, once.
      expect(active(t)).toBe(0)
      expect([a.status, b.status]).toEqual([200, 200])
      const live = t.server.stores.sessions.getActiveByCampaign(t.campaignId)
      expect(c.status).toBe(live ? 200 : 404)
      await bot.until((m) => m.type === 'session-ended')
      await new Promise((r) => setTimeout(r, 50))
      expect(bot.frames.filter((m) => m.type === 'session-ended')).toHaveLength(1)
    })
  })
})
