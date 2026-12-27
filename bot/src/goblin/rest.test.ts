import { describe, expect, it } from 'vitest'
import { createGoblinRest, isNoAnswer } from './rest'
import { BotError } from '../lib/errors'

interface Call {
  url: string
  init: RequestInit
}

/** A `fetch` that records what it was asked and answers with what the test wants. */
function fakeFetch(reply: (call: Call) => Response | Promise<Response>): {
  fetch: typeof globalThis.fetch
  calls: Call[]
} {
  const calls: Call[] = []
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init })
    return reply({ url, init })
  }) as unknown as typeof globalThis.fetch
  return { fetch: fetchImpl, calls }
}

const ok = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

const fail = (status: number, error: string): Response =>
  new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } })

const headerOf = (call: Call, name: string): string =>
  ((call.init.headers ?? {}) as Record<string, string>)[name]

describe('goblin rest client', () => {
  it('bearers the credential it was handed, per call', async () => {
    const { fetch, calls } = fakeFetch(() => ok({ scenes: [] }))
    const rest = createGoblinRest({ baseUrl: 'http://localhost:5600/', fetch })

    await rest.getScenes('dm-token', 'camp-1')
    expect(calls[0].url).toBe('http://localhost:5600/api/campaigns/camp-1/scenes')
    expect(headerOf(calls[0], 'authorization')).toBe('Bearer dm-token')

    // The admin pass rides the same header — it is the credential the mint route wants.
    await rest.mintServiceToken('admin-pass', 'camp-1', 'player').catch(() => {})
    expect(headerOf(calls[1], 'authorization')).toBe('Bearer admin-pass')
  })

  it('unwraps the collections the server nests', async () => {
    const scene = { id: 's1', name: 'Hideout', sortIndex: 0, visibleToPlayers: true, mapId: 'm1', updatedAt: 1 }
    const { fetch } = fakeFetch(() => ok({ scenes: [scene] }))
    const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch })
    expect(await rest.getScenes('t', 'camp-1')).toEqual([scene])
  })

  it('sends the scene only when one was picked', async () => {
    const { fetch, calls } = fakeFetch(() => ok({ sessionId: 's', campaignId: 'c', inviteCode: 'ABC123' }))
    const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch })

    await rest.openSession('t', 'camp-1')
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ campaignId: 'camp-1' })

    await rest.openSession('t', 'camp-1', 'scene-9')
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ campaignId: 'camp-1', sceneId: 'scene-9' })
  })

  it('maps the server error codes onto the bot taxonomy', async () => {
    const cases: [number, string, string][] = [
      [400, 'campaignId is required', 'user_input'],
      [404, 'no such campaign', 'not_found'],
      [429, 'too many attempts', 'user_input'],
      [500, 'internal error', 'internal'],
    ]
    for (const [status, message, code] of cases) {
      const { fetch } = fakeFetch(() => fail(status, message))
      const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch })
      const error = await rest.getScenes('t', 'camp-1').catch((e: unknown) => e)
      expect(error).toBeInstanceOf(BotError)
      expect((error as BotError).code).toBe(code)
    }
  })

  it('never repeats a rejected credential back to the user', async () => {
    for (const status of [401, 403]) {
      const { fetch } = fakeFetch(() => fail(status, 'invalid admin pass'))
      const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch })
      const error = (await rest.getScenes('t', 'camp-1').catch((e: unknown) => e)) as BotError
      expect(error.code).toBe('internal')
      expect(error.userMessage).not.toMatch(/admin pass/)
    }
  })

  it('turns an unreachable server into one internal error, not a raw fetch failure', async () => {
    const fetchImpl = (() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof globalThis.fetch
    const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch: fetchImpl })
    const error = (await rest.getScenes('t', 'camp-1').catch((e: unknown) => e)) as BotError
    expect(error.code).toBe('internal')
    expect(error.userMessage).toMatch(/not answering/)
  })

  it('lists and creates campaigns with the admin pass', async () => {
    const { fetch, calls } = fakeFetch((call) =>
      call.init.method === 'GET'
        ? ok({ campaigns: [{ id: 'c1', name: 'Emberhold', createdAt: 1, updatedAt: 2 }] })
        : new Response(JSON.stringify({ campaignId: 'c2', identityId: 'i', token: 't' }), { status: 201 }),
    )
    const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch })

    expect(await rest.listCampaigns('admin-pass')).toEqual([{ id: 'c1', name: 'Emberhold', createdAt: 1, updatedAt: 2 }])
    expect(calls[0]).toMatchObject({ url: 'http://localhost:5600/api/campaigns', init: { method: 'GET' } })
    expect(headerOf(calls[0], 'authorization')).toBe('Bearer admin-pass')
    // The form must open inside Discord's three seconds, so the list gives up before that.
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal)

    expect(await rest.createCampaign('admin-pass', 'Testing 01')).toEqual({ campaignId: 'c2' })
    expect(calls[1]).toMatchObject({ url: 'http://localhost:5600/api/campaigns', init: { method: 'POST' } })
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ name: 'Testing 01' })
  })

  it('links a campaign to its Discord server and asks for the DM’s way in, with the DM seat', async () => {
    const { fetch, calls } = fakeFetch((call) =>
      call.url.endsWith('/dm-link')
        ? ok({ url: 'https://table.example/host?signin=abc' })
        : ok({ guildName: 'Good Goblin', dmDiscordId: 'dm-1', allowGuests: false }),
    )
    const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch })

    expect(await rest.linkDiscord('dm-token', 'camp-1', { guildId: 'g1', guildName: 'Good Goblin', dmDiscordId: 'dm-1' })).toEqual({
      guildName: 'Good Goblin',
      dmDiscordId: 'dm-1',
      allowGuests: false,
    })
    expect(calls[0]).toMatchObject({ url: 'http://localhost:5600/api/campaigns/camp-1/discord', init: { method: 'PUT' } })
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ guildId: 'g1', guildName: 'Good Goblin', dmDiscordId: 'dm-1' })
    expect(headerOf(calls[0], 'authorization')).toBe('Bearer dm-token')

    expect(await rest.dmLink('dm-token', 'camp-1', 'dm-1')).toBe('https://table.example/host?signin=abc')
    expect(calls[1]).toMatchObject({ url: 'http://localhost:5600/api/campaigns/camp-1/discord/dm-link', init: { method: 'POST' } })
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ discordId: 'dm-1' })

    // With the member's name and picture, both ride along for the DM seat.
    await rest.dmLink('dm-token', 'camp-1', 'dm-1', { name: 'Mikko', avatar: 'https://cdn.discordapp.com/avatars/dm-1/a.png' })
    expect(JSON.parse(calls[2].init.body as string)).toEqual({
      discordId: 'dm-1',
      name: 'Mikko',
      avatar: 'https://cdn.discordapp.com/avatars/dm-1/a.png',
    })
  })

  it('calls the table healthy only when the health route says so', async () => {
    const healthy = fakeFetch(() => ok({ ok: true }))
    expect(await createGoblinRest({ baseUrl: 'http://localhost:5600', fetch: healthy.fetch }).health()).toEqual(expect.any(Number))
    expect(healthy.calls[0].url).toBe('http://localhost:5600/api/health')

    // Something answering is not the table answering: a proxy's 502, or a page that is not ours.
    for (const reply of [() => fail(502, 'bad gateway'), () => ok({ status: 'fine' })]) {
      const { fetch } = fakeFetch(reply)
      expect(await createGoblinRest({ baseUrl: 'http://localhost:5600', fetch }).health()).toBeNull()
    }
    const down = (() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof globalThis.fetch
    expect(await createGoblinRest({ baseUrl: 'http://localhost:5600', fetch: down }).health()).toBeNull()
  })

  it('asks for the players view with the DM token and reads the picture and scene off the answer', async () => {
    const bytes = Buffer.from([1, 2, 3])
    const { fetch, calls } = fakeFetch(
      () => new Response(bytes, { status: 200, headers: { 'content-type': 'image/webp', 'x-scene-id': 'scene-9' } }),
    )
    const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch })
    const view = await rest.requestView('dm-token', 'sess-1')
    expect(calls[0].url).toBe('http://localhost:5600/api/sessions/sess-1/view')
    expect(calls[0].init.method).toBe('POST')
    expect(headerOf(calls[0], 'authorization')).toBe('Bearer dm-token')
    expect(view).toEqual({ bytes, mime: 'image/webp', sceneId: 'scene-9' })
  })

  it('reads a 503 from the view route as not available and any other failure as an error', async () => {
    const unavailable = fakeFetch(() => fail(503, 'not available'))
    expect(await createGoblinRest({ baseUrl: 'http://x', fetch: unavailable.fetch }).requestView('t', 's')).toBe('not-available')
    const broken = fakeFetch(() => fail(500, 'boom'))
    await expect(createGoblinRest({ baseUrl: 'http://x', fetch: broken.fetch }).requestView('t', 's')).rejects.toBeInstanceOf(BotError)
  })

  it('reads the picture a table closed with, null when it closed without one, and any other failure as an error', async () => {
    const bytes = Buffer.from([1, 2, 3])
    const { fetch, calls } = fakeFetch(
      () => new Response(bytes, { status: 200, headers: { 'content-type': 'image/webp', 'x-scene-id': 'scene-9' } }),
    )
    const view = await createGoblinRest({ baseUrl: 'http://localhost:5600', fetch }).closingPicture('dm-token', 'sess-1')
    expect(calls[0].url).toBe('http://localhost:5600/api/sessions/sess-1/closing-picture')
    expect(calls[0].init.method).toBe('GET')
    expect(headerOf(calls[0], 'authorization')).toBe('Bearer dm-token')
    expect(view).toEqual({ bytes, mime: 'image/webp', sceneId: 'scene-9' })
    const none = fakeFetch(() => fail(404, 'no picture'))
    expect(await createGoblinRest({ baseUrl: 'http://x', fetch: none.fetch }).closingPicture('t', 's')).toBeNull()
    const broken = fakeFetch(() => fail(500, 'boom'))
    await expect(createGoblinRest({ baseUrl: 'http://x', fetch: broken.fetch }).closingPicture('t', 's')).rejects.toBeInstanceOf(BotError)
  })

  it('hands back asset bytes with the mime the server declared', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const { fetch } = fakeFetch(
      () => new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } }),
    )
    const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch })
    const asset = await rest.getAsset('t', 'asset-1')
    expect(asset.mime).toBe('image/png')
    expect([...asset.bytes]).toEqual([...bytes])
  })

  it('reads the campaign cover with the seat it was handed', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const { fetch, calls } = fakeFetch(() => new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } }))
    const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch })
    const cover = await rest.getCover('dm-token', 'camp-1')
    expect(calls[0].url).toBe('http://localhost:5600/api/campaigns/camp-1/cover')
    expect(calls[0].init.method).toBe('GET')
    expect(headerOf(calls[0], 'authorization')).toBe('Bearer dm-token')
    expect(cover?.mime).toBe('image/png')
    expect([...cover!.bytes]).toEqual([...bytes])
  })

  it('reads a 404 from the cover route as no cover, and any other failure as an error', async () => {
    const none = fakeFetch(() => fail(404, 'no cover'))
    expect(await createGoblinRest({ baseUrl: 'http://x', fetch: none.fetch }).getCover('t', 'camp-1')).toBeNull()
    const broken = fakeFetch(() => fail(500, 'boom'))
    await expect(createGoblinRest({ baseUrl: 'http://x', fetch: broken.fetch }).getCover('t', 'camp-1')).rejects.toBeInstanceOf(
      BotError,
    )
  })

  it('sends a new cover as the raw picture bytes, with the DM seat', async () => {
    const { fetch, calls } = fakeFetch(() => ok({ coverAssetId: 'asset-1' }))
    const rest = createGoblinRest({ baseUrl: 'http://localhost:5600', fetch })
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
    expect(await rest.setCover('dm-token', 'camp-1', bytes)).toBe('saved')
    expect(calls[0]).toMatchObject({ url: 'http://localhost:5600/api/campaigns/camp-1/cover', init: { method: 'PUT' } })
    expect(headerOf(calls[0], 'authorization')).toBe('Bearer dm-token')
    expect([...(calls[0].init.body as Uint8Array)]).toEqual([...bytes])
  })

  it('reads a refused cover as refused, an unreachable server as no answer, and anything else as an error', async () => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
    for (const [status, error] of [
      [400, 'expected a png, jpeg or webp image'],
      [413, 'too large'],
    ] as const) {
      const { fetch } = fakeFetch(() => fail(status, error))
      expect(await createGoblinRest({ baseUrl: 'http://x', fetch }).setCover('t', 'camp-1', bytes)).toBe('refused')
    }

    const down = (() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof globalThis.fetch
    const unreachable = await createGoblinRest({ baseUrl: 'http://x', fetch: down })
      .setCover('t', 'camp-1', bytes)
      .catch((e: unknown) => e)
    expect(isNoAnswer(unreachable)).toBe(true)

    const broken = fakeFetch(() => fail(500, 'boom'))
    const failed = await createGoblinRest({ baseUrl: 'http://x', fetch: broken.fetch })
      .setCover('t', 'camp-1', bytes)
      .catch((e: unknown) => e)
    expect(failed).toBeInstanceOf(BotError)
    expect(isNoAnswer(failed)).toBe(false)
  })
})
