// Handouts over a real server: the story written over HTTP with and without a table, the hand-over
// into Handouts, and a Discord sign-in that begins and ends there. Discord itself is faked.

import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { StoryState } from '@dnd/mechanics/story'
import { createAdminPass } from './auth'
import { PROTOCOL_VERSION } from './config'
import type { DiscordApi } from './discord'
import { startServer, type RunningServer } from './index'
import { readState, signState } from './signin'

const TABLE = 'https://table.example.com'
const HANDOUTS = 'https://handouts.example.com'
const GUILD = '900000000000000001'
const DM_DISCORD = '100000000000000001'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

beforeAll(() => {
  process.env.GAME_SERVER_DATA = mkdtempSync(join(tmpdir(), 'game-server-handouts-'))
})

afterEach(() => {
  delete process.env.PUBLIC_TABLE_URL
  delete process.env.PUBLIC_HANDOUTS_URL
  delete process.env.DISCORD_CLIENT_ID
  delete process.env.DISCORD_CLIENT_SECRET
})

type Body = Record<string, unknown>

/** Discord's code is `dm` for the campaign's DM; anyone else is a stranger who runs nothing. */
const fakeDiscord: DiscordApi = {
  exchangeCode: async (code) => `token-${code}`,
  user: async (token) => (token === 'token-dm' ? { id: DM_DISCORD, name: 'Morgan' } : { id: '4', name: 'Stranger' }),
  member: async (token) => (token === 'token-dm' ? {} : null),
}

async function call(base: string, method: string, path: string, { token, body }: { token?: string; body?: unknown } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : body instanceof Buffer ? new Uint8Array(body) : JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, body: (text.startsWith('{') ? JSON.parse(text) : {}) as Body }
}

async function withCampaign(run: (t: Fixture) => Promise<void>): Promise<void> {
  const server = await startServer({ port: 0, trustedPort: 0, heartbeatMs: 60_000, dbPath: ':memory:', discord: fakeDiscord })
  try {
    await run(await fixture(server))
  } finally {
    await server.close()
  }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

async function fixture(server: RunningServer) {
  const base = `http://127.0.0.1:${server.port}`
  const created = await call(base, 'POST', '/api/campaigns', { token: createAdminPass(server.stores.passes), body: { name: 'Emberhold' } })
  const campaignId = created.body.campaignId as string
  const dmToken = created.body.token as string
  const send = (action: string, payload: unknown, token: string | undefined = dmToken) =>
    call(base, 'POST', `/api/campaigns/${campaignId}/story`, { token, body: { action, payload } })
  const upload = async () => (await call(base, 'POST', `/api/campaigns/${campaignId}/assets`, { token: dmToken, body: PNG })).body.id as string
  const host = async () => (await call(base, 'POST', '/api/sessions', { token: dmToken, body: { campaignId } })).body as { sessionId: string; inviteCode: string }
  const end = (sessionId: string) => call(base, 'DELETE', `/api/sessions/${sessionId}`, { token: dmToken })
  const joinAs = async (code: string, name: string) => (await call(base, 'POST', '/api/join', { body: { code, name } })).body.token as string
  const story = () => server.stores.moduleState.get(campaignId, 'story') as StoryState
  const held = (assetId: string) => server.stores.assets.get(assetId) !== undefined
  return { server, base, campaignId, dmToken, send, upload, host, end, joinAs, story, held }
}

async function seat(port: number, token: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`)
  const frames: Body[] = []
  socket.on('message', (raw: Buffer) => frames.push(JSON.parse(raw.toString()) as Body))
  await once(socket, 'open')
  /** The first frame past `from` that matches. */
  const until = async (match: (m: Body) => boolean, from = 0): Promise<Body> => {
    const deadline = Date.now() + 3000
    for (;;) {
      const hit = frames.slice(from).find(match)
      if (hit) return hit
      if (Date.now() > deadline) throw new Error('timed out')
      await new Promise((done) => setTimeout(done, 10))
    }
  }
  const say = (message: unknown) => socket.send(JSON.stringify(message))
  say({ type: 'join', protocolVersion: PROTOCOL_VERSION })
  await until((m) => m.type === 'session-state')
  /** Sends, then waits for the DM's undo names, which close every recorded step. */
  const step = async (message: unknown) => {
    const from = frames.length
    say(message)
    return until((m) => m.type === 'history', from)
  }
  return { socket, frames, until, say, step, command: (module: string, action: string, payload: unknown) => step({ type: 'command', module, action, payload, seq: 1 }) }
}

const captions = (story: StoryState): string[] => story.handouts.map((h) => h.caption)

describe('the story route', () => {
  it('refuses no token, a player’s token, and an action outside the four', async () => {
    await withCampaign(async (t) => {
      const payload = { caption: 'Map', text: 'x' }
      expect((await call(t.base, 'POST', `/api/campaigns/${t.campaignId}/story`, { body: { action: 'handout-upsert', payload } })).status).toBe(401)
      expect((await call(t.base, 'GET', `/api/campaigns/${t.campaignId}/story/handouts`)).status).toBe(401)
      const { inviteCode } = await t.host()
      const player = await t.joinAs(inviteCode, 'Pim')
      expect((await t.send('handout-upsert', payload, player)).status).toBe(403)
      expect((await call(t.base, 'GET', `/api/campaigns/${t.campaignId}/story/handouts`, { token: player })).status).toBe(403)
      for (const action of ['title-show', 'share-readaloud', 'dismiss', 'toString']) expect((await t.send(action, {})).status).toBe(400)
    })
  })

  it('writes a handout with no table hosted, and it is there at the next hosting', async () => {
    await withCampaign(async (t) => {
      expect(await t.send('handout-upsert', { id: 'card-1', caption: 'The mill', assetId: 'a', back: { assetId: 'b', gmOnly: true }, card: '1' })).toEqual({ status: 200, body: { ok: true } })
      await t.send('handout-upsert', { id: 'card-2', caption: 'Goblin', assetId: 'c', gmOnly: true, card: '2' })
      expect((await call(t.base, 'GET', `/api/campaigns/${t.campaignId}/story/handouts`, { token: t.dmToken })).body).toEqual({
        handouts: [
          { id: 'card-1', caption: 'The mill', card: '1' },
          { id: 'card-2', caption: 'Goblin', card: '2', gmOnly: true },
        ],
        shownId: null,
      })
      await t.host()
      const dm = await seat(t.server.port, t.dmToken)
      const state = (await dm.until((m) => m.type === 'session-state')).state as { modules: { story: StoryState } }
      expect(captions(state.modules.story)).toEqual(['The mill', 'Goblin'])
      dm.socket.close()
    })
  })

  it('answers a refusal with the module’s own words, and 409 to a show with no table', async () => {
    await withCampaign(async (t) => {
      const refused = await t.send('handout-upsert', { caption: 'Empty' })
      expect(refused.status).toBe(400)
      expect(refused.body.error).toContain('image or some text')
      await t.send('handout-upsert', { id: 'h', caption: 'Map', text: 'x' })
      const show = await t.send('show', { handoutId: 'h' })
      expect(show.status).toBe(409)
      expect(show.body.error).toEqual(expect.any(String))
    })
  })

  it('at a live table reaches the DM whole and a player cut, and can be shown', async () => {
    await withCampaign(async (t) => {
      const { inviteCode } = await t.host()
      const dm = await seat(t.server.port, t.dmToken)
      const player = await seat(t.server.port, await t.joinAs(inviteCode, 'Pim'))
      const card = { id: 'card-1', caption: 'The mill', assetId: 'a', back: { assetId: 'b', gmOnly: true }, card: '1' }
      expect((await t.send('handout-upsert', card)).status).toBe(200)
      expect((await t.send('show', { handoutId: 'card-1', audience: 'all', mode: 'card' })).status).toBe(200)
      const showing = (m: Body) => m.type === 'state-update' && m.module === 'story' && (m.state as StoryState).shown !== null
      expect(((await dm.until(showing)).state as StoryState).handouts).toEqual([card])
      expect(((await player.until(showing)).state as StoryState).handouts).toEqual([{ id: 'card-1', caption: 'The mill', assetId: 'a' }])
      expect((await call(t.base, 'GET', `/api/campaigns/${t.campaignId}/story/handouts`, { token: t.dmToken })).body.shownId).toBe('card-1')
      dm.socket.close()
      player.socket.close()
    })
  })
})

describe('a sent card and the DM’s undo', () => {
  const card = { id: 'card-1', caption: 'Card', text: 'x', card: '1' }
  const own = (id: string) => ({ id, caption: id, text: 'x' })

  it('is a step of its own: undo takes back the card alone, redo returns it', async () => {
    await withCampaign(async (t) => {
      await t.host()
      const dm = await seat(t.server.port, t.dmToken)
      await dm.command('story', 'handout-upsert', own('h0'))
      const from = dm.frames.length
      await t.send('handout-upsert', card)
      expect(await dm.until((m) => m.type === 'history', from)).toEqual({ type: 'history', undo: { module: 'story', action: 'handout-upsert' }, redo: null })
      expect(captions(t.story())).toEqual(['h0', 'Card'])
      await dm.step({ type: 'history', op: 'undo' })
      expect(captions(t.story())).toEqual(['h0'])
      await dm.step({ type: 'history', op: 'redo' })
      expect(captions(t.story())).toEqual(['h0', 'Card'])
      dm.socket.close()
    })
  })

  it('stays when a later step is undone', async () => {
    await withCampaign(async (t) => {
      await t.host()
      const dm = await seat(t.server.port, t.dmToken)
      await t.send('handout-upsert', card)
      // Two steps of one name leave the undo names as they were, so this one is seen by its write.
      await dm.until((m) => m.type === 'history' && m.undo !== null)
      const from = dm.frames.length
      dm.say({ type: 'command', module: 'story', action: 'handout-upsert', payload: own('h1'), seq: 1 })
      await dm.until((m) => m.type === 'state-update' && m.module === 'story' && captions(m.state as StoryState).includes('h1'), from)
      expect(captions(t.story())).toEqual(['Card', 'h1'])
      await dm.step({ type: 'history', op: 'undo' })
      expect(captions(t.story())).toEqual(['Card'])
      dm.socket.close()
    })
  })
})

describe('the pictures of a card written over or removed', () => {
  it('go when it was never shown and no table is live', async () => {
    await withCampaign(async (t) => {
      const [front, back, next] = [await t.upload(), await t.upload(), await t.upload()]
      await t.send('handout-upsert', { id: 'c', caption: 'Mill', assetId: front, back: { assetId: back }, card: '1' })
      // The back is kept as the new front; only the front nothing uses any more goes.
      await t.send('handout-upsert', { id: 'c', caption: 'Mill', assetId: back, back: { assetId: next }, card: '1' })
      expect([front, back, next].map(t.held)).toEqual([false, true, true])
      await t.send('handout-delete', { id: 'c' })
      expect([back, next].map(t.held)).toEqual([false, false])
    })
  })

  it('stay when another handout uses them, or the handout did not come from Handouts', async () => {
    await withCampaign(async (t) => {
      const [shared, own] = [await t.upload(), await t.upload()]
      await t.send('handout-upsert', { id: 'c', caption: 'Mill', assetId: shared, card: '1' })
      await t.send('handout-upsert', { id: 'other', caption: 'Mill again', assetId: own, back: { assetId: shared } })
      await t.send('handout-delete', { id: 'c' })
      await t.send('handout-delete', { id: 'other' })
      expect([shared, own].map(t.held)).toEqual([true, true])
    })
  })

  it('stay when the handout was shown', async () => {
    await withCampaign(async (t) => {
      const front = await t.upload()
      await t.send('handout-upsert', { id: 'c', caption: 'Mill', assetId: front, card: '1' })
      const { sessionId } = await t.host()
      await t.send('show', { handoutId: 'c' })
      await t.end(sessionId)
      await t.send('handout-delete', { id: 'c' })
      expect(t.held(front)).toBe(true)
    })
  })

  it('stay while a table is live', async () => {
    await withCampaign(async (t) => {
      const [front, next] = [await t.upload(), await t.upload()]
      await t.send('handout-upsert', { id: 'c', caption: 'Mill', assetId: front, card: '1' })
      await t.host()
      await t.send('handout-upsert', { id: 'c', caption: 'Mill', assetId: next, card: '1' })
      await t.send('handout-delete', { id: 'c' })
      expect([front, next].map(t.held)).toEqual([true, true])
    })
  })

  it('stay when they are another campaign’s', async () => {
    await withCampaign(async (t) => {
      const other = await fixture(t.server)
      const theirs = await other.upload()
      await t.send('handout-upsert', { id: 'c', caption: 'Mill', assetId: theirs, card: '1' })
      await t.send('handout-delete', { id: 'c' })
      expect(t.held(theirs)).toBe(true)
    })
  })
})

describe('the hand-over to Handouts', () => {
  const handoff = (t: Fixture, body: unknown) => call(t.base, 'POST', `/api/campaigns/${t.campaignId}/handoff`, { token: t.dmToken, body })

  it('answers a Handouts link, with the card when one is named, that redeems like any other', async () => {
    process.env.PUBLIC_HANDOUTS_URL = `${HANDOUTS}/`
    await withCampaign(async (t) => {
      const plain = await handoff(t, { to: 'handouts' })
      expect(plain.body).toEqual({ code: expect.any(String), handoutsUrl: `${HANDOUTS}/#link=${plain.body.code as string}` })
      const named = await handoff(t, { to: 'handouts', card: 'a&b' })
      expect(named.body.handoutsUrl).toBe(`${HANDOUTS}/#link=${named.body.code as string}&card=a%26b`)
      const redeemed = await call(t.base, 'POST', '/api/handoff/redeem', { body: { code: named.body.code } })
      expect(redeemed.body).toEqual({ campaignId: t.campaignId, campaignName: 'Emberhold', token: expect.any(String) })
    })
  })

  it('is 503 with no Handouts address, 400 to anywhere else, and the table’s own without `to`', async () => {
    process.env.PUBLIC_TABLE_URL = TABLE
    await withCampaign(async (t) => {
      expect((await handoff(t, { to: 'handouts' })).status).toBe(503)
      expect((await handoff(t, { to: 'elsewhere' })).status).toBe(400)
      expect((await handoff(t, {})).body.tableUrl).toContain(`${TABLE}/host#handoff=`)
    })
  })
})

describe('a Discord sign-in begun in Handouts', () => {
  const on = ({ handouts = true } = {}) => {
    process.env.PUBLIC_TABLE_URL = TABLE
    process.env.DISCORD_CLIENT_ID = 'client-1'
    process.env.DISCORD_CLIENT_SECRET = 'secret-1'
    if (handouts) process.env.PUBLIC_HANDOUTS_URL = HANDOUTS
  }
  const go = async (base: string, path: string, cookie?: string) => {
    const response = await fetch(`${base}/api/auth/discord/${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {} })
    return { status: response.status, location: response.headers.get('location'), cookies: response.headers.getSetCookie() }
  }
  const link = (t: Fixture) =>
    call(t.base, 'PUT', `/api/campaigns/${t.campaignId}/discord`, { token: t.dmToken, body: { guildId: GUILD, guildName: 'The Warren', dmDiscordId: DM_DISCORD } })
  /** Start at the table's address and come back from Discord as `who`. */
  const comeBack = async (t: Fixture, who: string, between = () => {}) => {
    const started = await go(t.base, 'start?as=dm&to=handouts')
    const state = new URL(started.location!).searchParams.get('state')!
    between()
    const back = await go(t.base, `callback?code=${who}&state=${encodeURIComponent(state)}`, started.cookies[0]!.split(';')[0])
    return new URL(back.location!)
  }

  it('is offered only when sign-in is on and the Handouts address is set', async () => {
    on({ handouts: false })
    await withCampaign(async ({ base }) => {
      expect((await call(base, 'GET', '/api/auth/discord?for=handouts')).body).toEqual({ enabled: false })
      expect((await call(base, 'GET', '/api/auth/discord')).body).toEqual({ enabled: true })
      process.env.PUBLIC_HANDOUTS_URL = HANDOUTS
      expect((await call(base, 'GET', '/api/auth/discord?for=handouts')).body).toEqual({ enabled: true })
      delete process.env.PUBLIC_TABLE_URL
      expect((await call(base, 'GET', '/api/auth/discord?for=handouts')).body).toEqual({ enabled: false })
    })
  })

  it('hops to the table’s address first, setting no cookie', async () => {
    on()
    await withCampaign(async ({ base }) => {
      expect(await go(base, 'start?as=dm&from=handouts')).toEqual({ status: 302, location: `${TABLE}/api/auth/discord/start?as=dm&to=handouts`, cookies: [] })
      expect((await go(base, 'start?as=dm&from=handouts&switch=1')).location).toBe(`${TABLE}/api/auth/discord/start?as=dm&to=handouts&switch=1`)
      delete process.env.PUBLIC_HANDOUTS_URL
      expect((await go(base, 'start?as=dm&from=handouts')).status).toBe(503)
      expect((await go(base, 'start?as=dm&to=handouts')).status).toBe(503)
      delete process.env.PUBLIC_TABLE_URL
      expect((await go(base, 'start?as=dm&from=handouts')).status).toBe(404)
    })
  })

  it('takes `to` from a DM sign-in alone, and only that word', async () => {
    on()
    await withCampaign(async (t) => {
      const { inviteCode } = await t.host()
      expect((await go(t.base, 'start?as=dm&to=https://evil.example')).status).toBe(400)
      expect((await go(t.base, `start?code=${inviteCode}&to=handouts`)).status).toBe(400)
      expect((await go(t.base, 'start?as=dm')).status).toBe(302)
    })
  })

  it('keeps `to` through the signed state, and refuses any other word there', () => {
    const state = { target: '', role: 'dm' as const, nonce: 'n', exp: 1 }
    expect(readState('s', signState('s', { ...state, to: 'handouts' }))).toEqual({ ...state, to: 'handouts' })
    expect(readState('s', signState('s', state))).toEqual(state)
    expect(readState('s', signState('s', { ...state, to: 'elsewhere' as never }))).toBeNull()
  })

  it('returns to Handouts with a code that answers every campaign, or with the reason it was refused', async () => {
    on()
    await withCampaign(async (t) => {
      await link(t)
      const back = await comeBack(t, 'dm')
      expect(back.origin + back.pathname).toBe(`${HANDOUTS}/`)
      const redeemed = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code: back.searchParams.get('signin') } })
      expect(redeemed.body.campaigns).toEqual([{ campaignId: t.campaignId, campaignName: 'Emberhold', token: expect.any(String) }])
      const refused = await comeBack(t, 'stranger')
      expect(refused.origin + refused.pathname).toBe(`${HANDOUTS}/`)
      expect(refused.searchParams.get('signin_error')).toBe('not-the-dm')
      expect(refused.searchParams.get('who')).toBe('Stranger')
    })
  })

  it('returns to the table’s host page when the Handouts address has gone since', async () => {
    on()
    await withCampaign(async (t) => {
      await link(t)
      const back = await comeBack(t, 'dm', () => delete process.env.PUBLIC_HANDOUTS_URL)
      expect(back.origin + back.pathname).toBe(`${TABLE}/host`)
    })
  })
})
