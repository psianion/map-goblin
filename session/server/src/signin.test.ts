// Discord sign-in over a real server, with Discord itself faked: start sends the browser to
// Discord, the callback checks who came back, and the table redeems a single-use code for a seat.

import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { checkSeat, createAdminPass, verifyToken } from './auth'
import { PROTOCOL_VERSION, loadConfig } from './config'
import type { DiscordApi } from './discord'
import { startServer, type RunningServer } from './index'
import { signState } from './signin'

const TABLE = 'https://table.example.com'
const GUILD = '900000000000000001'
const DM_DISCORD = '100000000000000001'

beforeAll(() => {
  process.env.GAME_SERVER_DATA = mkdtempSync(join(tmpdir(), 'game-server-signin-'))
})

afterEach(() => {
  delete process.env.PUBLIC_TABLE_URL
  delete process.env.DISCORD_CLIENT_ID
  delete process.env.DISCORD_CLIENT_SECRET
})

function signInOn(): void {
  process.env.PUBLIC_TABLE_URL = TABLE
  process.env.DISCORD_CLIENT_ID = 'client-1'
  process.env.DISCORD_CLIENT_SECRET = 'secret-1'
}

interface Person {
  id: string
  name: string
  avatar?: string
  nick?: string
  member: boolean
}

/** Discord's authorization code is the person's key here; `down` is a Discord that does not answer. */
const PEOPLE: Record<string, Person> = {
  dm: { id: DM_DISCORD, name: 'Morgan', avatar: 'https://cdn.discordapp.com/avatars/1/m.png', member: true },
  alice: { id: '200000000000000002', name: 'Alice', avatar: 'https://cdn.discordapp.com/avatars/2/a.png', nick: 'Brakka', member: true },
  bob: { id: '300000000000000003', name: 'Bob', member: true },
  stranger: { id: '400000000000000004', name: 'Stranger', member: false },
}

function fakeDiscord(): DiscordApi {
  const person = (token: string): Person => {
    const found = PEOPLE[token.replace(/^token-/, '')]
    if (!found) throw new Error('unknown token')
    return found
  }
  return {
    async exchangeCode(code) {
      if (code === 'down') throw new Error('Discord did not answer')
      return `token-${code}`
    },
    async user(accessToken) {
      const { id, name, avatar } = person(accessToken)
      return { id, name, ...(avatar ? { avatar } : {}) }
    },
    async member(accessToken, guildId) {
      const found = person(accessToken)
      if (!found.member || guildId !== GUILD) return null
      return found.nick ? { nick: found.nick } : {}
    },
  }
}

type Body = Record<string, unknown>

interface Table {
  server: RunningServer
  base: string
  secret: string
  adminPass: string
  campaignId: string
  dmToken: string
  inviteCode: string
  sessionId: string
}

async function withTable(body: (t: Table) => Promise<void>, { link = true } = {}): Promise<void> {
  const server = await startServer({ port: 0, trustedPort: 0, heartbeatMs: 60_000, dbPath: ':memory:', discord: fakeDiscord() })
  try {
    const base = `http://127.0.0.1:${server.port}`
    const adminPass = createAdminPass(server.stores.passes)
    const created = await call(base, 'POST', '/api/campaigns', { token: adminPass, body: { name: 'Emberhold' } })
    const campaignId = created.body.campaignId as string
    const dmToken = created.body.token as string
    if (link) {
      const linked = await call(base, 'PUT', `/api/campaigns/${campaignId}/discord`, {
        token: dmToken,
        body: { guildId: GUILD, guildName: 'The Warren', dmDiscordId: DM_DISCORD },
      })
      expect(linked.status).toBe(200)
    }
    const opened = await call(base, 'POST', '/api/sessions', { token: dmToken, body: { campaignId } })
    await body({
      server,
      base,
      secret: server.config.secrets.hmacSecret,
      adminPass,
      campaignId,
      dmToken,
      inviteCode: opened.body.inviteCode as string,
      sessionId: opened.body.sessionId as string,
    })
  } finally {
    await server.close()
  }
}

async function call(
  base: string,
  method: string,
  path: string,
  { token, body }: { token?: string; body?: unknown } = {},
): Promise<{ status: number; body: Body }> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, body: text.startsWith('{') ? (JSON.parse(text) as Body) : {} }
}

/** The start route: where it sends the browser, and the nonce cookie it set. */
async function start(base: string, query: string): Promise<{ status: number; location: URL | null; cookie: string | null }> {
  const response = await fetch(`${base}/api/auth/discord/start?${query}`, { redirect: 'manual' })
  const location = response.headers.get('location')
  const cookie = response.headers.getSetCookie().find((c) => c.startsWith('signin_nonce=')) ?? null
  return { status: response.status, location: location ? new URL(location) : null, cookie }
}

/** Discord sends the browser back; the answer is where the table sends it next. */
async function callback(base: string, query: string, cookie: string | null): Promise<{ status: number; location: URL | null }> {
  const response = await fetch(`${base}/api/auth/discord/callback?${query}`, {
    redirect: 'manual',
    headers: cookie ? { cookie: cookie.split(';')[0]! } : {},
  })
  const location = response.headers.get('location')
  return { status: response.status, location: location ? new URL(location) : null }
}

/** Start, then come back from Discord as `who`. */
async function signIn(base: string, query: string, who: string): Promise<URL> {
  const started = await start(base, query)
  const state = started.location!.searchParams.get('state')!
  const back = await callback(base, `code=${who}&state=${encodeURIComponent(state)}`, started.cookie)
  expect(back.status).toBe(302)
  return back.location!
}

const identitiesOf = (t: Table) => t.server.stores.identities.listByCampaign(t.campaignId)

/** A DM redeem's answer: every campaign the code signs the DM in to. */
const campaignsOf = (body: Body) => body.campaigns as { campaignId: string; campaignName: string; token: string }[]

async function seat(port: number, token: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`)
  const frames: Body[] = []
  socket.on('message', (raw: Buffer) => frames.push(JSON.parse(raw.toString()) as Body))
  await once(socket, 'open')
  socket.send(JSON.stringify({ type: 'join', protocolVersion: PROTOCOL_VERSION }))
  const end = Date.now() + 3000
  for (;;) {
    const state = frames.find((m) => m.type === 'session-state')
    if (state) return { socket, state }
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('configuration', () => {
  it('refuses to start with a Discord client id and no secret, and says which is missing', () => {
    // Clear of whatever the shell set, and put back after.
    const shell = { id: process.env.DISCORD_CLIENT_ID, secret: process.env.DISCORD_CLIENT_SECRET }
    try {
      delete process.env.DISCORD_CLIENT_SECRET
      process.env.DISCORD_CLIENT_ID = 'client-1'
      expect(() => loadConfig()).toThrow(/DISCORD_CLIENT_SECRET/)
      delete process.env.DISCORD_CLIENT_ID
      process.env.DISCORD_CLIENT_SECRET = 'secret-1'
      expect(() => loadConfig()).toThrow(/DISCORD_CLIENT_ID/)
    } finally {
      if (shell.id === undefined) delete process.env.DISCORD_CLIENT_ID
      else process.env.DISCORD_CLIENT_ID = shell.id
      if (shell.secret === undefined) delete process.env.DISCORD_CLIENT_SECRET
      else process.env.DISCORD_CLIENT_SECRET = shell.secret
    }
  })

  it('reads both, or neither', () => {
    expect(loadConfig().discord).toBeNull()
    signInOn()
    expect(loadConfig().discord).toEqual({ clientId: 'client-1', clientSecret: 'secret-1' })
  })
})

describe('with sign-in off', () => {
  it('answers 404 on every sign-in route, and a linked campaign still joins by name', async () => {
    process.env.PUBLIC_TABLE_URL = TABLE
    await withTable(async ({ base, campaignId, inviteCode, server }) => {
      // The one sign-in route that answers while sign-in is off: it says so.
      expect(await call(base, 'GET', '/api/auth/discord')).toEqual({ status: 200, body: { enabled: false } })
      expect((await start(base, `code=${inviteCode}`)).status).toBe(404)
      expect((await start(base, `campaign=${campaignId}&as=dm`)).status).toBe(404)
      expect((await start(base, 'as=dm')).status).toBe(404)
      expect((await callback(base, 'code=alice&state=x', null)).status).toBe(404)
      expect((await call(base, 'POST', '/api/auth/discord/redeem', { body: { code: 'x' } })).status).toBe(404)
      const service = await call(base, 'POST', `/api/campaigns/${campaignId}/service-token`, {
        token: createAdminPass(server.stores.passes),
        body: { role: 'dm' },
      })
      expect(
        (await call(base, 'POST', `/api/campaigns/${campaignId}/discord/dm-link`, { token: service.body.token as string, body: { discordId: DM_DISCORD } })).status,
      ).toBe(404)

      const resolved = await call(base, 'GET', `/api/resolve/${inviteCode}`)
      expect(resolved.body.signIn).toBe('none')
      expect(resolved.body.guildName).toBeUndefined()
      const joined = await call(base, 'POST', '/api/join', { body: { code: inviteCode, name: 'Pip' } })
      expect(joined.status).toBe(200)
    })
  })

  it('is off without a table address even with a Discord application', async () => {
    process.env.DISCORD_CLIENT_ID = 'client-1'
    process.env.DISCORD_CLIENT_SECRET = 'secret-1'
    await withTable(async ({ base, inviteCode }) => {
      expect((await call(base, 'GET', '/api/auth/discord')).body).toEqual({ enabled: false })
      expect((await start(base, `code=${inviteCode}`)).status).toBe(404)
      expect((await call(base, 'POST', '/api/join', { body: { code: inviteCode, name: 'Pip' } })).status).toBe(200)
    })
  })

  it('says it is on once the application and the table address are both set', async () => {
    signInOn()
    await withTable(async ({ base }) => {
      expect(await call(base, 'GET', '/api/auth/discord')).toEqual({ status: 200, body: { enabled: true } })
    })
  })
})

describe('linking a campaign to a Discord server', () => {
  it('stores, reads and switches guests, for the DM only', async () => {
    signInOn()
    await withTable(
      async ({ base, campaignId, dmToken, inviteCode }) => {
        const path = `/api/campaigns/${campaignId}/discord`
        expect((await call(base, 'GET', path, { token: dmToken })).status).toBe(404)
        expect((await call(base, 'PATCH', path, { token: dmToken, body: { allowGuests: true } })).status).toBe(404)
        expect((await call(base, 'PUT', path, { token: dmToken, body: { guildId: GUILD } })).status).toBe(400)

        const body = { guildId: GUILD, guildName: 'The Warren', dmDiscordId: DM_DISCORD }
        expect((await call(base, 'PUT', path, { body })).status).toBe(401)
        const player = await call(base, 'POST', '/api/join', { body: { code: inviteCode, name: 'Pip' } })
        expect((await call(base, 'PUT', path, { token: player.body.token as string, body })).status).toBe(403)

        const put = await call(base, 'PUT', path, { token: dmToken, body })
        expect(put.status).toBe(200)
        expect(put.body).toEqual({ guildName: 'The Warren', dmDiscordId: DM_DISCORD, allowGuests: false })

        const patched = await call(base, 'PATCH', path, { token: dmToken, body: { allowGuests: true } })
        expect(patched.status).toBe(200)
        expect(patched.body).toEqual({ guildName: 'The Warren', dmDiscordId: DM_DISCORD, allowGuests: true })
        expect((await call(base, 'PATCH', path, { token: dmToken, body: { allowGuests: 'yes' } })).status).toBe(400)

        // A relink keeps the guest switch as it was.
        await call(base, 'PUT', path, { token: dmToken, body: { ...body, guildName: 'The New Warren' } })
        const read = await call(base, 'GET', path, { token: dmToken })
        expect(read.body).toEqual({ guildName: 'The New Warren', dmDiscordId: DM_DISCORD, allowGuests: true })
      },
      { link: false },
    )
  })
})

describe('what the join page learns from a code', () => {
  it('says how to sign in, and names the campaign and the Discord server', async () => {
    signInOn()
    await withTable(async ({ base, campaignId, dmToken, inviteCode }) => {
      const resolved = await call(base, 'GET', `/api/resolve/${inviteCode}`)
      expect(resolved.status).toBe(200)
      expect(resolved.body).toMatchObject({ signIn: 'discord', campaignName: 'Emberhold', guildName: 'The Warren' })
      expect(resolved.body.dmDiscordId).toBeUndefined()
      expect(resolved.body.sceneName).toBeUndefined()

      await call(base, 'PATCH', `/api/campaigns/${campaignId}/discord`, { token: dmToken, body: { allowGuests: true } })
      expect((await call(base, 'GET', `/api/resolve/${inviteCode}`)).body.signIn).toBe('optional')
    })
  })

  it('says none for a campaign with no link', async () => {
    signInOn()
    await withTable(
      async ({ base, inviteCode }) => {
        const resolved = await call(base, 'GET', `/api/resolve/${inviteCode}`)
        expect(resolved.body).toMatchObject({ signIn: 'none', campaignName: 'Emberhold' })
        expect(resolved.body.guildName).toBeUndefined()
      },
      { link: false },
    )
  })
})

describe('a player signing in', () => {
  it('goes to Discord with the right request and a nonce cookie', async () => {
    signInOn()
    await withTable(async ({ base, inviteCode }) => {
      const started = await start(base, `code=${inviteCode.toLowerCase()}`)
      expect(started.status).toBe(302)
      expect(started.location!.origin + started.location!.pathname).toBe('https://discord.com/oauth2/authorize')
      const params = started.location!.searchParams
      expect(params.get('response_type')).toBe('code')
      expect(params.get('client_id')).toBe('client-1')
      expect(params.get('scope')).toBe('identify guilds.members.read')
      expect(params.get('redirect_uri')).toBe(`${TABLE}/api/auth/discord/callback`)
      expect(params.get('state')).toBeTruthy()
      // Someone who has approved before is not shown Discord's approval screen again.
      expect(params.get('prompt')).toBe('none')
      expect(started.cookie).toMatch(/HttpOnly/i)
      expect(started.cookie).toMatch(/SameSite=Lax/i)
      expect(started.cookie).toMatch(/Path=\/api\/auth/)
    })
  })

  it('shows Discord’s approval screen again when the person asks to switch account', async () => {
    signInOn()
    await withTable(async ({ base, campaignId, inviteCode }) => {
      for (const query of [`code=${inviteCode}&switch=1`, `campaign=${campaignId}&as=dm&switch=1`, 'as=dm&switch=1']) {
        const started = await start(base, query)
        expect(started.status).toBe(302)
        expect(started.location!.searchParams.get('prompt')).toBe('consent')
      }
      expect((await start(base, 'as=dm')).location!.searchParams.get('prompt')).toBe('none')
    })
  })

  it('refuses to start for a code that names no table', async () => {
    signInOn()
    await withTable(async ({ base }) => {
      expect((await start(base, 'code=ZZZZZZ')).status).toBe(404)
      expect((await start(base, 'campaign=nope&as=dm')).status).toBe(404)
      expect((await start(base, '')).status).toBe(400)
    })
  })

  it('refuses to start for a campaign with no link', async () => {
    signInOn()
    await withTable(
      async ({ base, campaignId, inviteCode }) => {
        expect((await start(base, `code=${inviteCode}`)).status).toBe(404)
        expect((await start(base, `campaign=${campaignId}&as=dm`)).status).toBe(404)
      },
      { link: false },
    )
  })

  it('lands a member at the join page with a code that seats them, as the same identity every time', async () => {
    signInOn()
    await withTable(async (t) => {
      const back = await signIn(t.base, `code=${t.inviteCode}`, 'alice')
      expect(back.origin + back.pathname).toBe(`${TABLE}/join/${t.inviteCode}`)
      const code = back.searchParams.get('signin')!
      expect(code).toBeTruthy()

      const redeemed = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code } })
      expect(redeemed.status).toBe(200)
      expect(redeemed.body).toMatchObject({
        campaignId: t.campaignId,
        sessionId: t.sessionId,
        name: 'Alice',
        avatar: PEOPLE.alice!.avatar,
      })
      const seated = checkSeat(t.secret, t.server.stores, redeemed.body.token as string)!
      expect(seated.identity.id).toBe(redeemed.body.identityId)
      expect(seated.claims).toMatchObject({ role: 'player', sessionId: t.sessionId })
      // The token carries the server nickname; Discord's own name rides beside it.
      expect(seated.identity).toMatchObject({ name: 'Brakka', discord_id: PEOPLE.alice!.id, discord_name: 'Alice' })

      // Their character, which a second sign-in must leave theirs.
      t.server.stores.moduleState.put(t.campaignId, 'tokens', {
        library: {},
        byScene: { s: { pc: { id: 'pc', ownerId: seated.identity.id, kind: 'pc', name: 'Brakka' } } },
      })
      const again = await signIn(t.base, `code=${t.inviteCode}`, 'alice')
      const second = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code: again.searchParams.get('signin') } })
      expect(second.body.identityId).toBe(seated.identity.id)
      expect(identitiesOf(t).filter((i) => i.role === 'player')).toHaveLength(1)
      const tokens = t.server.stores.moduleState.get(t.campaignId, 'tokens') as { byScene: Record<string, Record<string, { ownerId: string }>> }
      expect(tokens.byScene.s!.pc!.ownerId).toBe(seated.identity.id)
    })
  })

  it('uses the Discord name when there is no server nickname, and keeps no avatar it was not given', async () => {
    signInOn()
    await withTable(async (t) => {
      const back = await signIn(t.base, `code=${t.inviteCode}`, 'bob')
      const redeemed = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code: back.searchParams.get('signin') } })
      expect(redeemed.body.name).toBe('Bob')
      expect(redeemed.body.avatar).toBeUndefined()
      const identity = t.server.stores.identities.get(redeemed.body.identityId as string)!
      expect(identity).toMatchObject({ name: 'Bob', discord_name: 'Bob', discord_avatar: null })
    })
  })

  it('shows the Discord account on the roster', async () => {
    signInOn()
    await withTable(async (t) => {
      const back = await signIn(t.base, `code=${t.inviteCode}`, 'alice')
      const redeemed = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code: back.searchParams.get('signin') } })
      const { socket, state } = await seat(t.server.port, redeemed.body.token as string)
      try {
        const discord = { id: PEOPLE.alice!.id, name: 'Alice', avatar: PEOPLE.alice!.avatar }
        expect((state.you as Body).discord).toEqual(discord)
        expect(((state.state as Body).players as Body[]).find((p) => p.identityId === redeemed.body.identityId)?.discord).toEqual(discord)
      } finally {
        socket.close()
      }
    })
  })
})

describe('refusals', () => {
  it('turns away someone who is not in the Discord server, and mints nothing', async () => {
    signInOn()
    await withTable(async (t) => {
      const before = identitiesOf(t).length
      const back = await signIn(t.base, `code=${t.inviteCode}`, 'stranger')
      expect(back.origin + back.pathname).toBe(`${TABLE}/join/${t.inviteCode}`)
      expect(back.searchParams.get('signin_error')).toBe('not-member')
      expect(back.searchParams.get('who')).toBe('Stranger')
      expect(back.searchParams.get('signin')).toBeNull()
      expect(identitiesOf(t)).toHaveLength(before)
    })
  })

  it('turns away a banned player, and mints nothing', async () => {
    signInOn()
    await withTable(async (t) => {
      const first = await signIn(t.base, `code=${t.inviteCode}`, 'alice')
      const redeemed = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code: first.searchParams.get('signin') } })
      t.server.stores.identities.ban(redeemed.body.identityId as string)
      const before = identitiesOf(t).length

      const back = await signIn(t.base, `code=${t.inviteCode}`, 'alice')
      expect(back.searchParams.get('signin_error')).toBe('banned')
      expect(back.searchParams.get('who')).toBe('Alice')
      expect(identitiesOf(t)).toHaveLength(before)
    })
  })

  it('refuses a forged state', async () => {
    signInOn()
    await withTable(async (t) => {
      const before = identitiesOf(t).length
      const started = await start(t.base, `code=${t.inviteCode}`)
      const state = started.location!.searchParams.get('state')!
      const [payload] = state.split('.')
      const forged = await callback(t.base, `code=alice&state=${payload}.AAAA`, started.cookie)
      expect(forged.status).toBe(400)
      const rewritten = signState('not-the-secret', { target: t.inviteCode, role: 'player', nonce: 'n', exp: Date.now() + 60_000 })
      expect((await callback(t.base, `code=alice&state=${rewritten}`, 'signin_nonce=n')).status).toBe(400)
      expect(identitiesOf(t)).toHaveLength(before)
    })
  })

  it('refuses a callback without the cookie the start set', async () => {
    signInOn()
    await withTable(async (t) => {
      const before = identitiesOf(t).length
      const started = await start(t.base, `code=${t.inviteCode}`)
      const state = encodeURIComponent(started.location!.searchParams.get('state')!)
      const missing = await callback(t.base, `code=alice&state=${state}`, null)
      expect(missing.location!.searchParams.get('signin_error')).toBe('expired')
      const wrong = await callback(t.base, `code=alice&state=${state}`, 'signin_nonce=someone-else')
      expect(wrong.location!.searchParams.get('signin_error')).toBe('expired')
      expect(identitiesOf(t)).toHaveLength(before)
    })
  })

  it('refuses a state past its ten minutes', async () => {
    signInOn()
    await withTable(async (t) => {
      const before = identitiesOf(t).length
      const state = signState(t.secret, { target: t.inviteCode, role: 'player', nonce: 'n', exp: Date.now() - 1 })
      const back = await callback(t.base, `code=alice&state=${encodeURIComponent(state)}`, 'signin_nonce=n')
      expect(back.location!.origin + back.location!.pathname).toBe(`${TABLE}/join/${t.inviteCode}`)
      expect(back.location!.searchParams.get('signin_error')).toBe('expired')
      expect(identitiesOf(t)).toHaveLength(before)
    })
  })

  it('says denied when the person pressed Cancel, and unavailable when Discord did not answer', async () => {
    signInOn()
    await withTable(async (t) => {
      const before = identitiesOf(t).length
      const started = await start(t.base, `code=${t.inviteCode}`)
      const state = encodeURIComponent(started.location!.searchParams.get('state')!)
      const denied = await callback(t.base, `error=access_denied&state=${state}`, started.cookie)
      expect(denied.location!.searchParams.get('signin_error')).toBe('denied')
      const down = await callback(t.base, `code=down&state=${state}`, started.cookie)
      expect(down.location!.searchParams.get('signin_error')).toBe('unavailable')
      expect(identitiesOf(t)).toHaveLength(before)
    })
  })

  it('answers a sign-in code once, and charges wrong ones', async () => {
    signInOn()
    await withTable(async (t) => {
      const back = await signIn(t.base, `code=${t.inviteCode}`, 'alice')
      const code = back.searchParams.get('signin')
      expect((await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code } })).status).toBe(200)
      const reused = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code } })
      expect(reused.status).toBe(404)
      expect(reused.body.error).toBe('expired')
      expect((await call(t.base, 'POST', '/api/auth/discord/redeem', { body: {} })).status).toBe(400)

      const statuses: number[] = []
      for (let i = 0; i < 10; i++) {
        statuses.push((await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code: `guess-${i}` } })).status)
      }
      expect(statuses.at(-1)).toBe(429)
    })
  })
})

describe('the DM signing in', () => {
  it('lands the campaign DM at the host page as the campaign’s own DM identity', async () => {
    signInOn()
    await withTable(async (t) => {
      const dmIdentity = verifyToken(t.secret, t.dmToken)!.identityId
      const back = await signIn(t.base, `campaign=${t.campaignId}&as=dm`, 'dm')
      expect(back.origin + back.pathname).toBe(`${TABLE}/host`)
      const redeemed = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code: back.searchParams.get('signin') } })
      expect(redeemed.status).toBe(200)
      // The same list shape every DM code answers with: here, the one campaign it named.
      expect(redeemed.body).toEqual({ campaigns: [{ campaignId: t.campaignId, campaignName: 'Emberhold', token: expect.any(String) }] })
      expect(verifyToken(t.secret, campaignsOf(redeemed.body)[0]!.token)).toMatchObject({ identityId: dmIdentity, role: 'dm', campaignId: t.campaignId })
      expect(t.server.stores.identities.get(dmIdentity)).toMatchObject({ discord_id: DM_DISCORD, discord_name: 'Morgan' })
    })
  })

  it('turns away anyone else, and a DM seat that already belongs to another account', async () => {
    signInOn()
    await withTable(async (t) => {
      const before = identitiesOf(t).length
      const back = await signIn(t.base, `campaign=${t.campaignId}&as=dm`, 'alice')
      expect(back.origin + back.pathname).toBe(`${TABLE}/host`)
      expect(back.searchParams.get('signin_error')).toBe('not-the-dm')
      expect(back.searchParams.get('who')).toBe('Alice')

      const dmIdentity = verifyToken(t.secret, t.dmToken)!.identityId
      t.server.stores.identities.setDiscord(dmIdentity, { discordId: '999', name: 'Old DM', avatar: null })
      const taken = await signIn(t.base, `campaign=${t.campaignId}&as=dm`, 'dm')
      expect(taken.searchParams.get('signin_error')).toBe('not-the-dm')
      expect(identitiesOf(t)).toHaveLength(before)
    })
  })
})

describe('the DM signing in from the table site, without naming a campaign', () => {
  /** A further campaign run by `dmDiscordId` in `guildId`, with its own DM seat. */
  async function campaignFor(t: Table, name: string, { guildId = GUILD, dmDiscordId = DM_DISCORD } = {}) {
    const created = await call(t.base, 'POST', '/api/campaigns', { token: t.adminPass, body: { name } })
    const campaignId = created.body.campaignId as string
    const dmToken = created.body.token as string
    await call(t.base, 'PUT', `/api/campaigns/${campaignId}/discord`, { token: dmToken, body: { guildId, guildName: 'Elsewhere', dmDiscordId } })
    return { campaignId, dmIdentity: verifyToken(t.secret, dmToken)!.identityId }
  }

  it('goes to Discord with no campaign in hand', async () => {
    signInOn()
    await withTable(async (t) => {
      const started = await start(t.base, 'as=dm')
      expect(started.status).toBe(302)
      expect(started.location!.origin + started.location!.pathname).toBe('https://discord.com/oauth2/authorize')
      expect(started.cookie).toBeTruthy()
    })
  })

  it('hands back every campaign this account runs, each on its own DM seat', async () => {
    signInOn()
    await withTable(async (t) => {
      const second = await campaignFor(t, 'Cragmaw')
      // Someone else's campaign, and one in a server this account has left, stay out.
      await campaignFor(t, 'Not theirs', { dmDiscordId: PEOPLE.alice!.id })
      await campaignFor(t, 'Left behind', { guildId: '900000000000000009' })

      const back = await signIn(t.base, 'as=dm', 'dm')
      expect(back.origin + back.pathname).toBe(`${TABLE}/host`)
      const redeemed = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code: back.searchParams.get('signin') } })
      expect(redeemed.status).toBe(200)
      const campaigns = campaignsOf(redeemed.body)
      expect(campaigns.map((c) => c.campaignName).sort()).toEqual(['Cragmaw', 'Emberhold'])
      const first = campaigns.find((c) => c.campaignId === t.campaignId)!
      const other = campaigns.find((c) => c.campaignId === second.campaignId)!
      expect(verifyToken(t.secret, first.token)).toMatchObject({ identityId: verifyToken(t.secret, t.dmToken)!.identityId, role: 'dm', campaignId: t.campaignId })
      expect(verifyToken(t.secret, other.token)).toMatchObject({ identityId: second.dmIdentity, role: 'dm', campaignId: second.campaignId })
      expect(t.server.stores.identities.get(second.dmIdentity)).toMatchObject({ discord_id: DM_DISCORD, discord_name: 'Morgan' })
    })
  })

  it('leaves out a campaign whose DM seat belongs to another account', async () => {
    signInOn()
    await withTable(async (t) => {
      const second = await campaignFor(t, 'Cragmaw')
      t.server.stores.identities.setDiscord(second.dmIdentity, { discordId: '999', name: 'Old DM', avatar: null })
      const back = await signIn(t.base, 'as=dm', 'dm')
      const redeemed = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code: back.searchParams.get('signin') } })
      expect(campaignsOf(redeemed.body).map((c) => c.campaignId)).toEqual([t.campaignId])
      expect(t.server.stores.identities.get(second.dmIdentity)).toMatchObject({ discord_id: '999' })
    })
  })

  it('says not-the-dm to an account that runs no campaign here, or whose every DM seat is taken', async () => {
    signInOn()
    await withTable(async (t) => {
      const before = identitiesOf(t).length
      const stranger = await signIn(t.base, 'as=dm', 'alice')
      expect(stranger.origin + stranger.pathname).toBe(`${TABLE}/host`)
      expect(stranger.searchParams.get('signin_error')).toBe('not-the-dm')
      expect(stranger.searchParams.get('who')).toBe('Alice')
      expect(stranger.searchParams.get('signin')).toBeNull()

      t.server.stores.identities.setDiscord(verifyToken(t.secret, t.dmToken)!.identityId, { discordId: '999', name: 'Old DM', avatar: null })
      const taken = await signIn(t.base, 'as=dm', 'dm')
      expect(taken.searchParams.get('signin_error')).toBe('not-the-dm')
      expect(taken.searchParams.get('signin')).toBeNull()
      expect(identitiesOf(t)).toHaveLength(before)
    })
  })
})

describe('policy for a name-only join', () => {
  it('refuses one on a linked campaign, and takes one with guests allowed, with no Discord on the roster', async () => {
    signInOn()
    await withTable(async (t) => {
      const refused = await call(t.base, 'POST', '/api/join', { body: { code: t.inviteCode, name: 'Pip' } })
      expect(refused.status).toBe(403)
      expect(refused.body.error).toBe('discord-required')

      await call(t.base, 'PATCH', `/api/campaigns/${t.campaignId}/discord`, { token: t.dmToken, body: { allowGuests: true } })
      const joined = await call(t.base, 'POST', '/api/join', { body: { code: t.inviteCode, name: 'Pip' } })
      expect(joined.status).toBe(200)
      expect(t.server.stores.identities.get(joined.body.identityId as string)).toMatchObject({ discord_id: null, discord_name: null, discord_avatar: null })
      const { socket, state } = await seat(t.server.port, joined.body.token as string)
      try {
        expect('discord' in (state.you as Body)).toBe(false)
      } finally {
        socket.close()
      }
    })
  })
})

describe('the DM arriving from Discord', () => {
  it('gets a signed-in table address for the campaign DM only', async () => {
    signInOn()
    await withTable(async (t) => {
      const service = await call(t.base, 'POST', `/api/campaigns/${t.campaignId}/service-token`, { token: t.adminPass, body: { role: 'dm' } })
      const token = service.body.token as string
      const path = `/api/campaigns/${t.campaignId}/discord/dm-link`

      const refused = await call(t.base, 'POST', path, { token, body: { discordId: PEOPLE.alice!.id } })
      expect(refused.status).toBe(403)
      expect(refused.body.error).toBe('not-the-dm')
      expect((await call(t.base, 'POST', path, { body: { discordId: DM_DISCORD } })).status).toBe(401)
      expect((await call(t.base, 'POST', path, { token, body: {} })).status).toBe(400)

      const linked = await call(t.base, 'POST', path, { token, body: { discordId: DM_DISCORD } })
      expect(linked.status).toBe(200)
      const url = new URL(linked.body.url as string)
      expect(url.origin + url.pathname).toBe(`${TABLE}/host`)
      const redeemed = await call(t.base, 'POST', '/api/auth/discord/redeem', { body: { code: url.searchParams.get('signin') } })
      expect(redeemed.status).toBe(200)
      const campaigns = campaignsOf(redeemed.body)
      expect(campaigns).toEqual([{ campaignId: t.campaignId, campaignName: 'Emberhold', token: expect.any(String) }])
      expect(verifyToken(t.secret, campaigns[0]!.token)).toMatchObject({
        identityId: verifyToken(t.secret, t.dmToken)!.identityId,
        role: 'dm',
      })
    })
  })

  it('puts the Discord account on the DM seat, and never over another account', async () => {
    signInOn()
    await withTable(async (t) => {
      const service = await call(t.base, 'POST', `/api/campaigns/${t.campaignId}/service-token`, { token: t.adminPass, body: { role: 'dm' } })
      const token = service.body.token as string
      const path = `/api/campaigns/${t.campaignId}/discord/dm-link`
      const dmSeat = verifyToken(t.secret, t.dmToken)!.identityId
      const avatar = `https://cdn.discordapp.com/avatars/${DM_DISCORD}/abc.png`

      // Only a full https address is taken as a picture.
      for (const bad of ['http://cdn.discordapp.com/a.png', 'javascript:alert(1)', 'not a url', 42]) {
        const refused = await call(t.base, 'POST', path, { token, body: { discordId: DM_DISCORD, name: 'Mikko', avatar: bad } })
        expect(refused.status).toBe(400)
      }
      expect(t.server.stores.identities.get(dmSeat)).toMatchObject({ discord_id: null })

      expect((await call(t.base, 'POST', path, { token, body: { discordId: DM_DISCORD, name: 'Mikko', avatar } })).status).toBe(200)
      expect(t.server.stores.identities.get(dmSeat)).toMatchObject({ discord_id: DM_DISCORD, discord_name: 'Mikko', discord_avatar: avatar })

      // The same account again refreshes its name and keeps the picture it did not resend.
      expect((await call(t.base, 'POST', path, { token, body: { discordId: DM_DISCORD, name: 'Mikko the DM' } })).status).toBe(200)
      expect(t.server.stores.identities.get(dmSeat)).toMatchObject({ discord_name: 'Mikko the DM', discord_avatar: avatar })

      // The seat now belongs to that account: a link naming another DM is refused, nothing written.
      t.server.stores.campaignDiscord.put(t.campaignId, { guildId: GUILD, guildName: 'The Warren', dmDiscordId: PEOPLE.alice!.id })
      const other = await call(t.base, 'POST', path, { token, body: { discordId: PEOPLE.alice!.id, name: 'Alice' } })
      expect(other.status).toBe(403)
      expect(other.body.error).toBe('not-the-dm')
      expect(t.server.stores.identities.get(dmSeat)).toMatchObject({ discord_id: DM_DISCORD, discord_name: 'Mikko the DM' })
    })
  })
})

describe('health', () => {
  it('answers ok to anyone', async () => {
    await withTable(async ({ base }) => {
      expect(await call(base, 'GET', '/api/health')).toEqual({ status: 200, body: { ok: true } })
    })
  })
})
