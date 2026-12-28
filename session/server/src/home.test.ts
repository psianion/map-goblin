// Table home: `POST /api/home` over a real server. Each token is checked the way the socket
// checks it, a refused one says nothing but `expired`, and the call is held to the invite budget.

import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { HomeResponse } from '@dnd/core/src/shared/home'
import type { ServerMessage } from '@dnd/core/src/shared/protocol'
import { createAdminPass, issueToken } from './auth'
import { PROTOCOL_VERSION } from './config'
import { startServer, type RunningServer, type StartOptions } from './index'

beforeAll(() => {
  process.env.GAME_SERVER_DATA = mkdtempSync(join(tmpdir(), 'game-server-home-'))
})

interface Fixture {
  server: RunningServer
  base: string
  adminPass: string
}

async function withServer(body: (fixture: Fixture) => Promise<void>, options: StartOptions = {}): Promise<void> {
  const server = await startServer({ port: 0, trustedPort: 0, heartbeatMs: 60_000, dbPath: ':memory:', ...options })
  try {
    await body({ server, base: `http://127.0.0.1:${server.port}`, adminPass: createAdminPass(server.stores.passes) })
  } finally {
    await server.close()
  }
}

async function api(
  base: string,
  method: string,
  path: string,
  { token, body }: { token?: string; body?: unknown } = {},
): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, text, body: text.startsWith('{') ? (JSON.parse(text) as Record<string, unknown>) : {} }
}

const home = (base: string, body: unknown) => api(base, 'POST', '/api/home', { body })

async function campaign(base: string, adminPass: string, name: string): Promise<{ campaignId: string; dmToken: string }> {
  const made = await api(base, 'POST', '/api/campaigns', { token: adminPass, body: { name, dmName: 'Mira' } })
  return { campaignId: made.body.campaignId as string, dmToken: made.body.token as string }
}

async function open(base: string, campaignId: string, dmToken: string): Promise<{ sessionId: string; inviteCode: string }> {
  const started = await api(base, 'POST', '/api/sessions', { token: dmToken, body: { campaignId } })
  return { sessionId: started.body.sessionId as string, inviteCode: started.body.inviteCode as string }
}

async function seat(base: string, inviteCode: string, name: string): Promise<{ identityId: string; token: string }> {
  const joined = await api(base, 'POST', '/api/join', { body: { code: inviteCode, name } })
  return { identityId: joined.body.identityId as string, token: joined.body.token as string }
}

async function connect(port: number, token: string): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`)
  await once(socket, 'open')
  const state = new Promise<void>((resolve) => {
    socket.on('message', (raw: Buffer) => {
      if ((JSON.parse(raw.toString()) as ServerMessage).type === 'session-state') resolve()
    })
  })
  socket.send(JSON.stringify({ type: 'join', protocolVersion: PROTOCOL_VERSION }))
  await state
  return socket
}

/** A scene from a minimal valid map, the way the canvas publishes one. */
async function addScene(base: string, campaignId: string, dmToken: string, name: string): Promise<{ mapId: string }> {
  const map = {
    version: '3.0',
    mapSettings: { name, cellScale: { value: 5, unit: 'ft' }, ambientLight: '#101018' },
    grid: { visible: true, snapDivision: 1, style: 'clean' },
    layers: [{ id: 'layer-1', name: 'Dungeon', type: 'dungeon', visible: true, locked: false, opacity: 1 }],
    customImages: {},
  }
  const response = await fetch(`${base}/api/campaigns/${campaignId}/maps`, {
    method: 'POST',
    headers: { authorization: `Bearer ${dmToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(map),
  })
  const uploaded = (await response.json()) as { mapId: string }
  return { mapId: uploaded.mapId }
}

describe('POST /api/home', () => {
  it('answers good tokens and calls every bad one expired, and nothing more', async () => {
    await withServer(async ({ server, base, adminPass }) => {
      const cragmaw = await campaign(base, adminPass, 'Cragmaw')
      const quiet = await campaign(base, adminPass, 'Quiet Hollow')
      const { mapId } = await addScene(base, cragmaw.campaignId, cragmaw.dmToken, 'Hideout')
      const table = await open(base, cragmaw.campaignId, cragmaw.dmToken)
      const bob = await seat(base, table.inviteCode, 'Bob')
      const socket = await connect(server.port, bob.token)
      const secret = server.config.secrets.hmacSecret
      try {
        const answer = await home(base, {
          dm: [
            { campaignId: cragmaw.campaignId, token: cragmaw.dmToken },
            { campaignId: quiet.campaignId, token: quiet.dmToken },
            // Not a token at all; a good token sent under another campaign; a player's token as a DM.
            { campaignId: 'nowhere', token: 'not-a-token' },
            { campaignId: 'nowhere', token: cragmaw.dmToken },
            { campaignId: cragmaw.campaignId, token: bob.token },
          ],
          seats: [
            { campaignId: cragmaw.campaignId, token: bob.token },
            // Signed by this server but run out; and one for a seat that never existed.
            { campaignId: cragmaw.campaignId, token: issueToken(secret, bob.identityId, cragmaw.campaignId, 'player', table.sessionId, -1) },
            { campaignId: cragmaw.campaignId, token: issueToken(secret, 'ghost', cragmaw.campaignId, 'player', table.sessionId) },
          ],
        })
        expect(answer.status).toBe(200)
        const body = answer.body as unknown as HomeResponse
        expect(body.dm[0]).toMatchObject({
          campaignId: cragmaw.campaignId,
          state: 'live',
          campaignName: 'Cragmaw',
          sessionId: table.sessionId,
          inviteCode: table.inviteCode,
          started: false,
          sceneName: 'Hideout',
          mapId,
          atTable: ['Bob'],
        })
        expect(body.dm.slice(1)).toEqual([
          { campaignId: quiet.campaignId, state: 'idle', campaignName: 'Quiet Hollow', lastPlayedAt: null, seats: [] },
          { campaignId: 'nowhere', state: 'expired' },
          { campaignId: 'nowhere', state: 'expired' },
          { campaignId: cragmaw.campaignId, state: 'expired' },
        ])
        expect(body.seats).toEqual([
          {
            campaignId: cragmaw.campaignId,
            state: 'live',
            campaignName: 'Cragmaw',
            dmName: 'Mira',
            sessionId: table.sessionId,
            inviteCode: table.inviteCode,
            started: false,
            sceneName: 'Hideout',
            mapId,
          },
          { campaignId: cragmaw.campaignId, state: 'expired' },
          { campaignId: cragmaw.campaignId, state: 'expired' },
        ])
        // No token comes back, good or bad.
        expect(answer.text).not.toContain(cragmaw.dmToken)
        expect(answer.text).not.toContain(bob.token)
      } finally {
        socket.close()
      }
    })
  })

  it('says when a campaign was last played, and names and pictures the character a seat holds', async () => {
    await withServer(async ({ server, base, adminPass }) => {
      const { campaignId, dmToken } = await campaign(base, adminPass, 'Cragmaw')
      const table = await open(base, campaignId, dmToken)
      const bob = await seat(base, table.inviteCode, 'Bob')
      const ann = await seat(base, table.inviteCode, 'Ann')
      const tokens = (server.stores.moduleState.get(campaignId, 'tokens') ?? { byScene: {}, library: {} }) as {
        library: Record<string, unknown>
      }
      server.stores.moduleState.put(campaignId, 'tokens', {
        ...tokens,
        library: {
          ...tokens.library,
          pc1: { id: 'pc1', name: 'Rook', kind: 'pc', ownerIdentityId: bob.identityId, imageAssetId: 'asset-rook', ring: '#aa3311' },
          pc2: { id: 'pc2', name: 'Wren', kind: 'pc', ownerIdentityId: ann.identityId, imageAssetId: 'asset-wren' },
        },
      })
      await api(base, 'POST', `/api/sessions/${table.sessionId}/end`, { token: dmToken })
      // Later than anything the table itself wrote, so it is the one the answer must name.
      const last = Date.now() + 60_000
      const seq = server.stores.journal.nextSeq(table.sessionId)
      server.stores.journal.appendMany([
        { session_id: table.sessionId, seq, at: last - 1_000, kind: 'open', seat: null, scene_id: null, body: '{}' },
        { session_id: table.sessionId, seq: seq + 1, at: last, kind: 'sync', seat: null, scene_id: null, body: '{}' },
      ])

      const answer = (await home(base, { dm: [{ campaignId, token: dmToken }], seats: [{ campaignId, token: bob.token }] }))
        .body as unknown as HomeResponse
      expect(answer.dm).toEqual([
        {
          campaignId,
          state: 'idle',
          campaignName: 'Cragmaw',
          lastPlayedAt: last,
          // No table running: nobody is at it. Each seat carries its id, for the DM to remove it by.
          seats: [
            { id: bob.identityId, name: 'Bob', characterName: 'Rook', atTable: false },
            { id: ann.identityId, name: 'Ann', characterName: 'Wren', atTable: false },
          ],
        },
      ])
      expect(answer.seats[0]).toMatchObject({ state: 'ended', characterName: 'Rook', characterAssetId: 'asset-rook', characterRing: '#aa3311' })

      // Each seat learns its own character only; a refused token learns nothing.
      const both = await home(base, {
        seats: [
          { campaignId, token: ann.token },
          { campaignId, token: 'nope' },
        ],
      })
      expect((both.body as unknown as HomeResponse).seats).toEqual([
        { campaignId, state: 'ended', campaignName: 'Cragmaw', dmName: 'Mira', characterName: 'Wren', characterAssetId: 'asset-wren' },
        { campaignId, state: 'expired' },
      ])
      expect(both.text).not.toContain('asset-rook')
    })
  })

  it('calls a seat ended with no table running, and live with the new code once the DM hosts again', async () => {
    await withServer(async ({ base, adminPass }) => {
      const { campaignId, dmToken } = await campaign(base, adminPass, 'Cragmaw')
      await addScene(base, campaignId, dmToken, 'Hideout')
      const first = await open(base, campaignId, dmToken)
      const bob = await seat(base, first.inviteCode, 'Bob')
      await api(base, 'POST', `/api/sessions/${first.sessionId}/end`, { token: dmToken })

      const ended = (await home(base, { seats: [{ campaignId, token: bob.token }] })).body as unknown as HomeResponse
      // The campaign and its DM are still named; no code, no scene, nothing of a live table.
      expect(ended.seats).toEqual([{ campaignId, state: 'ended', campaignName: 'Cragmaw', dmName: 'Mira' }])
      expect(ended.dm).toEqual([])

      // A later hosting under a new code: the seat could sit down there by name, so it is told.
      const second = await open(base, campaignId, dmToken)
      expect(second.inviteCode).not.toBe(first.inviteCode)
      const again = (await home(base, { seats: [{ campaignId, token: bob.token }] })).body as unknown as HomeResponse
      expect(again.seats).toEqual([
        {
          campaignId,
          state: 'live',
          campaignName: 'Cragmaw',
          dmName: 'Mira',
          sessionId: second.sessionId,
          inviteCode: second.inviteCode,
          started: false,
          sceneName: 'Hideout',
          mapId: expect.any(String),
        },
      ])
    })
  })

  it('names the cover to the DM and to every seat, idle, live or ended, only once one is set', async () => {
    await withServer(async ({ server, base, adminPass }) => {
      const { campaignId, dmToken } = await campaign(base, adminPass, 'Cragmaw')
      const table = await open(base, campaignId, dmToken)
      const bob = await seat(base, table.inviteCode, 'Bob')
      const ask = { dm: [{ campaignId, token: dmToken }], seats: [{ campaignId, token: bob.token }] }

      const bare = (await home(base, ask)).body as unknown as HomeResponse
      expect(bare.dm[0]).toMatchObject({ state: 'live' })
      expect(bare.dm[0]).not.toHaveProperty('coverAssetId')
      expect(bare.seats[0]).toMatchObject({ state: 'live' })
      expect(bare.seats[0]).not.toHaveProperty('coverAssetId')

      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
      server.stores.assets.insert('cover-1', campaignId, 'image/png', png)
      server.stores.campaigns.setCover(campaignId, 'cover-1')
      const live = (await home(base, ask)).body as unknown as HomeResponse
      expect(live.dm[0]).toMatchObject({ state: 'live', coverAssetId: 'cover-1' })
      expect(live.seats[0]).toMatchObject({ state: 'live', coverAssetId: 'cover-1' })

      await api(base, 'POST', `/api/sessions/${table.sessionId}/end`, { token: dmToken })
      const over = (await home(base, ask)).body as unknown as HomeResponse
      expect(over.dm[0]).toMatchObject({ state: 'idle', coverAssetId: 'cover-1' })
      expect(over.seats[0]).toMatchObject({ state: 'ended', coverAssetId: 'cover-1' })
    })
  })

  it('keeps a guest seat ended, with no code, when the later table asks for Discord; a Discord seat is told', async () => {
    process.env.PUBLIC_TABLE_URL = 'http://table.test'
    process.env.DISCORD_CLIENT_ID = 'client-1'
    process.env.DISCORD_CLIENT_SECRET = 'secret-1'
    const discord = {
      exchangeCode: async () => 'token',
      user: async () => ({ id: 'd1', name: 'Aino' }),
      member: async () => null,
    }
    try {
      await withServer(
        async ({ server, base, adminPass }) => {
          const { campaignId, dmToken } = await campaign(base, adminPass, 'Cragmaw')
          const first = await open(base, campaignId, dmToken)
          const guest = await seat(base, first.inviteCode, 'Bob')
          const member = await seat(base, first.inviteCode, 'Aino')
          server.stores.identities.setDiscord(member.identityId, { discordId: 'd1', name: 'Aino', avatar: null })
          await api(base, 'POST', `/api/sessions/${first.sessionId}/end`, { token: dmToken })
          server.stores.campaignDiscord.put(campaignId, { guildId: 'g1', guildName: 'The Warren', dmDiscordId: 'd0' })
          server.stores.campaignDiscord.setAllowGuests(campaignId, false)
          const second = await open(base, campaignId, dmToken)

          const answer = await home(base, {
            seats: [
              { campaignId, token: guest.token },
              { campaignId, token: member.token },
            ],
          })
          const seats = (answer.body as unknown as HomeResponse).seats
          expect(seats[0]).toEqual({ campaignId, state: 'ended', campaignName: 'Cragmaw', dmName: 'Mira' })
          expect(seats[1]).toMatchObject({ state: 'live', inviteCode: second.inviteCode })
          // Exactly once: the Discord seat's answer, never the guest's.
          expect(answer.text.split(second.inviteCode)).toHaveLength(2)

          // Guests let in again: the guest seat is told too.
          server.stores.campaignDiscord.setAllowGuests(campaignId, true)
          const opened = (await home(base, { seats: [{ campaignId, token: guest.token }] })).body as unknown as HomeResponse
          expect(opened.seats[0]).toMatchObject({ state: 'live', inviteCode: second.inviteCode })
        },
        { discord },
      )
    } finally {
      delete process.env.PUBLIC_TABLE_URL
      delete process.env.DISCORD_CLIENT_ID
      delete process.env.DISCORD_CLIENT_SECRET
    }
  })

  it('keeps a banned seat refused, even with a later table running', async () => {
    await withServer(async ({ base, adminPass }) => {
      const { campaignId, dmToken } = await campaign(base, adminPass, 'Cragmaw')
      const first = await open(base, campaignId, dmToken)
      const rex = await seat(base, first.inviteCode, 'Rex')
      await api(base, 'POST', `/api/identities/${rex.identityId}/ban`, { token: dmToken })
      await api(base, 'POST', `/api/sessions/${first.sessionId}/end`, { token: dmToken })
      const second = await open(base, campaignId, dmToken)
      const answer = await home(base, { seats: [{ campaignId, token: rex.token }] })
      expect((answer.body as unknown as HomeResponse).seats).toEqual([{ campaignId, state: 'expired' }])
      expect(answer.text).not.toContain(second.inviteCode)
    })
  })

  it('names the scene to a seat only once the table has started or its lobby shows it', async () => {
    await withServer(async ({ server, base, adminPass }) => {
      const { campaignId, dmToken } = await campaign(base, adminPass, 'Cragmaw')
      const { mapId } = await addScene(base, campaignId, dmToken, 'Hideout')
      const table = await open(base, campaignId, dmToken)
      const bob = await seat(base, table.inviteCode, 'Bob')
      const flags = (started: boolean, lobbyShowsScene: boolean) =>
        server.stores.sessions.setTableFlags(table.sessionId, {
          paused: false,
          movementLocked: false,
          started,
          playersMakePcs: true,
          lobbyShowsScene,
          speedLimit: false,
        })
      const ask = async () =>
        ((await home(base, { dm: [{ campaignId, token: dmToken }], seats: [{ campaignId, token: bob.token }] })).body as unknown as HomeResponse)

      flags(false, false)
      const hidden = await ask()
      expect(hidden.seats[0]).toEqual({
        campaignId,
        state: 'live',
        campaignName: 'Cragmaw',
        dmName: 'Mira',
        sessionId: table.sessionId,
        inviteCode: table.inviteCode,
        started: false,
      })
      // The DM always sees their own scene.
      expect(hidden.dm[0]).toMatchObject({ state: 'live', sceneName: 'Hideout', mapId })

      flags(false, true)
      expect((await ask()).seats[0]).toMatchObject({ started: false, sceneName: 'Hideout', mapId })

      flags(true, false)
      expect((await ask()).seats[0]).toMatchObject({ started: true, sceneName: 'Hideout', mapId })
    })
  })

  it("lists a campaign's saved player seats to its DM, without the bot or a banned seat", async () => {
    await withServer(async ({ server, base, adminPass }) => {
      const { campaignId, dmToken } = await campaign(base, adminPass, 'Cragmaw')
      const table = await open(base, campaignId, dmToken)
      const bob = await seat(base, table.inviteCode, 'Bob')
      const cal = await seat(base, table.inviteCode, 'Cal')
      const rex = await seat(base, table.inviteCode, 'Rex')
      await api(base, 'POST', `/api/identities/${rex.identityId}/ban`, { token: dmToken })
      const bot = await api(base, 'POST', `/api/campaigns/${campaignId}/service-token`, { token: adminPass, body: { role: 'player' } })
      expect(bot.status).toBe(200)
      const socket = await connect(server.port, bob.token)
      try {
        const answer = await home(base, {
          dm: [
            { campaignId, token: dmToken },
            { campaignId, token: 'nope' },
          ],
        })
        const body = answer.body as unknown as HomeResponse
        const live = body.dm[0]!
        expect(live).toMatchObject({ state: 'live', atTable: ['Bob'] })
        expect('seats' in live && [...live.seats].sort((a, b) => a.name.localeCompare(b.name))).toEqual([
          { id: bob.identityId, name: 'Bob', atTable: true },
          { id: cal.identityId, name: 'Cal', atTable: false },
        ])
        // A refused token is still answered with nothing but `expired`.
        expect(body.dm[1]).toEqual({ campaignId, state: 'expired' })
      } finally {
        socket.close()
      }
    })
  })

  it('takes at most 20 of each', async () => {
    await withServer(async ({ base, adminPass }) => {
      const { campaignId, dmToken } = await campaign(base, adminPass, 'Cragmaw')
      const entries = (n: number) => Array.from({ length: n }, () => ({ campaignId, token: dmToken }))
      expect((await home(base, { dm: entries(20), seats: entries(20) })).status).toBe(200)
      expect((await home(base, { dm: entries(21) })).status).toBe(400)
      expect((await home(base, { seats: entries(21) })).status).toBe(400)
      expect((await home(base, { dm: 'all of them' })).status).toBe(400)
      expect((await home(base, { seats: [{ campaignId }] })).status).toBe(400)
    })
  })

  it('spends the invite budget on calls with a refused token, never on good ones', async () => {
    await withServer(async ({ base, adminPass }) => {
      const { campaignId, dmToken } = await campaign(base, adminPass, 'Cragmaw')
      const good = { dm: [{ campaignId, token: dmToken }] }
      for (let i = 0; i < 12; i++) expect((await home(base, good)).status).toBe(200)

      const bad = { dm: [{ campaignId, token: dmToken }], seats: [{ campaignId, token: 'nope' }, { campaignId, token: 'nor-this' }] }
      for (let i = 0; i < 10; i++) expect((await home(base, bad)).status).toBe(200)
      const refused = await home(base, good)
      expect(refused.status).toBe(429)
      // The same budget as the invite code: guessing here stops guessing there.
      expect((await api(base, 'GET', '/api/resolve/ABCDEF')).status).toBe(429)
    })
  })
})
