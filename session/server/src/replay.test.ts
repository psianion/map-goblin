// Session replay (session-replay plan §4): the record, the maps it names and the list of
// recorded sessions, each for the campaign's DM only.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { SerializedMapData } from '@dnd/core/src/store/types'
import type { Beat } from '@dnd/mechanics/record/beats'
import { SCENE, firstHalf, recordMap, startTable, type Table } from '../scripts/record-script'
import { issueToken } from './auth'
import { startServer, type RunningServer } from './index'
import { playedMs, sittingsOf, type Sitting } from './modules/journal'

let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'game-server-replay-'))
  process.env.GAME_SERVER_DATA = dir
})

const boot = (file: string) =>
  startServer({ port: 0, trustedPort: 0, heartbeatMs: 60_000, dbPath: join(dir, file), mirrorRoot: null })

const get = (server: RunningServer, path: string, token: string) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { authorization: `Bearer ${token}` } })

/** Another campaign with its own DM, and a session of its own that has no record. */
function otherCampaign(server: RunningServer) {
  const campaignId = server.stores.campaigns.create('Other').id
  server.stores.identities.mint('other-dm', campaignId, 'Oda', 'dm')
  const token = issueToken(server.config.secrets.hmacSecret, 'other-dm', campaignId, 'dm')
  const sessionId = server.stores.sessions.createSession(campaignId, 'OTHER1').id
  return { campaignId, token, sessionId }
}

interface RecordAnswer {
  session: { id: string; campaignId: string; createdAt: number; active: boolean }
  rows: { seq: number; at: number; kind: string; seat: string | null; sceneId: string | null; body: unknown }[]
  beats: Beat[]
  sittings: Sitting[]
}

describe('the record route (§4.1) and the list (§4.3)', () => {
  it('gives the DM every row, the ones still waiting included; refuses a player, another campaign and an empty session', async () => {
    const server = await boot('record.db')
    let t: Table | undefined
    try {
      t = await startTable(server)
      await firstHalf(server, t)
      const flush = vi.spyOn(server.journal, 'flush')
      // The last thing done before the replay is asked for.
      t.dm.command('tokens', 'move', { sceneId: SCENE, id: t.rat, x: 6.5, y: 2.5 })
      await t.dm.sync()

      const res = await get(server, `/api/sessions/${t.sessionId}/record`, t.dmToken)
      expect(res.status).toBe(200)
      const answer = (await res.json()) as RecordAnswer
      expect(flush).toHaveBeenCalled()
      const saved = server.stores.journal.rows(t.sessionId)
      expect(answer.session).toMatchObject({ id: t.sessionId, campaignId: t.campaignId, active: true })
      expect(answer.rows.map((r) => r.seq)).toEqual(saved.map((r) => r.seq))
      expect(answer.rows.map((r) => r.body)).toEqual(saved.map((r) => JSON.parse(r.body) as unknown))
      expect(answer.rows[0]!.kind).toBe('open')
      const last = answer.rows.at(-1)!
      expect(last.kind).toBe('write')
      expect(JSON.stringify(last.body)).toContain('6.5')

      expect((await get(server, `/api/sessions/${t.sessionId}/record`, t.playerToken)).status).toBe(403)
      const other = otherCampaign(server)
      expect((await get(server, `/api/sessions/${t.sessionId}/record`, other.token)).status).toBe(404)
      expect((await get(server, `/api/sessions/${other.sessionId}/record`, other.token)).status).toBe(404)
      expect((await get(server, '/api/sessions/no-such-session/record', t.dmToken)).status).toBe(404)

      const list = await get(server, `/api/campaigns/${t.campaignId}/records`, t.dmToken)
      expect(list.status).toBe(200)
      const rows = server.stores.journal.rows(t.sessionId)
      expect(await list.json()).toEqual([
        {
          sessionId: t.sessionId,
          createdAt: server.stores.sessions.get(t.sessionId)!.created_at,
          active: true,
          rows: rows.length,
          firstAt: rows[0]!.at,
          lastAt: rows.at(-1)!.at,
          playedMs: playedMs(rows),
          sittings: sittingsOf(rows),
        },
      ])
      expect(await (await get(server, `/api/campaigns/${other.campaignId}/records`, other.token)).json()).toEqual([])
      expect((await get(server, `/api/campaigns/${t.campaignId}/records`, t.playerToken)).status).toBe(403)
    } finally {
      await t?.dm.close()
      await t?.player.close()
      await server.close()
    }
  }, 60_000)
})

describe('the beats and the sittings of a record', () => {
  it('come with the record and are worked out once, and a map that is gone only costs them its names', async () => {
    const server = await boot('record-beats.db')
    let t: Table | undefined
    try {
      t = await startTable(server)
      await firstHalf(server, t)
      const read = async () => (await (await get(server, `/api/sessions/${t!.sessionId}/record`, t!.dmToken)).json()) as RecordAnswer
      const maps = vi.spyOn(server.stores.maps, 'get').mockReturnValue(undefined)
      const bare = await read()
      expect(bare.beats[0]).toMatchObject({ id: '0', kind: 'sitting', weight: 3 })
      expect(bare.beats.some((b) => b.kind === 'door' && b.facts.door === undefined)).toBe(true)
      expect(bare.beats.some((b) => b.kind === 'reveal')).toBe(false)
      const asked = maps.mock.calls.length
      expect((await read()).beats).toEqual(bare.beats)
      expect(maps.mock.calls.length).toBe(asked)
      maps.mockRestore()

      // One more row, so the beats are read again, now with the map.
      t.dm.command('tokens', 'move', { sceneId: SCENE, id: t.rat, x: 6.5, y: 2.5 })
      await t.dm.sync()
      const answer = await read()
      expect(answer.beats.some((b) => b.kind === 'walk' && b.levelId !== undefined)).toBe(true)
      expect(answer.beats.some((b) => (b.kind === 'door' && b.facts.rooms.length > 0) || b.kind === 'reveal')).toBe(true)
      const [first, last] = [answer.rows[0]!, answer.rows.at(-1)!]
      expect(answer.sittings).toEqual([
        { n: 1, firstSeq: first.seq, lastSeq: last.seq, firstAt: first.at, lastAt: last.at, playedMs: playedMs(server.stores.journal.rows(t.sessionId)) },
      ])
    } finally {
      await t?.dm.close()
      await t?.player.close()
      await server.close()
    }
  }, 60_000)

  it('part at a gap over thirty minutes, and one where nothing happened is left out', () => {
    const MIN = 60_000
    const write = (seq: number, at: number, module: string, action = 'x') => ({ seq, at, kind: 'write', body: JSON.stringify({ module, action, role: null, changes: {} }) })
    const rows = [
      write(0, 0, 'tokens', 'move'),
      write(1, 30 * MIN, 'fog'),
      write(2, 61 * MIN, 'tokens', 'rejoin'),
      write(3, 62 * MIN, 'fog'),
      write(4, 100 * MIN, 'story', 'show'),
      write(5, 101 * MIN, 'table'),
    ]
    expect(sittingsOf(rows)).toEqual([
      { n: 1, firstSeq: 0, lastSeq: 1, firstAt: 0, lastAt: 30 * MIN, playedMs: 30 * MIN },
      { n: 2, firstSeq: 4, lastSeq: 5, firstAt: 100 * MIN, lastAt: 101 * MIN, playedMs: MIN },
    ])
  })
})

describe("the DM's edits of a sitting", () => {
  const put = (server: RunningServer, path: string, token: string | null, body: unknown) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'PUT', headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) })

  it("are kept beside the record and come with it, for the campaign's DM alone", async () => {
    const server = await boot('edits.db')
    let t: Table | undefined
    try {
      t = await startTable(server)
      await firstHalf(server, t)
      const path = `/api/sessions/${t.sessionId}/record/edits/1`
      const record = async () => (await (await get(server, `/api/sessions/${t!.sessionId}/record`, t!.dmToken)).json()) as RecordAnswer & { edits: Record<string, unknown> }
      const before = await record()
      expect(before.edits).toEqual({})
      const edits = { title: 'Into the Durst house', beats: { '3': { hidden: true } }, cards: [{ id: 'card-a', afterSeq: 3, text: 'Dust.' }] }

      expect((await put(server, path, null, edits)).status).toBe(401)
      expect((await put(server, path, t.playerToken, edits)).status).toBe(403)
      const other = otherCampaign(server)
      expect((await put(server, path, other.token, edits)).status).toBe(404)
      expect((await put(server, path.replace(/1$/, '9'), t.dmToken, edits)).status).toBe(404)
      expect((await put(server, path, t.dmToken, { title: 'x' })).status).toBe(400)
      expect((await record()).edits).toEqual({})

      expect((await put(server, path, t.dmToken, edits)).status).toBe(200)
      const after = await record()
      expect(after.edits).toEqual({ [before.sittings[0]!.firstSeq]: edits })
      expect(after.rows).toEqual(before.rows)
      expect((await put(server, path, t.dmToken, { beats: {}, cards: [] })).status).toBe(200)
      expect((await record()).edits).toEqual({})
    } finally {
      await t?.dm.close()
      await t?.player.close()
      await server.close()
    }
  }, 60_000)
})

describe("the players' link", () => {
  const send = (server: RunningServer, method: string, path: string, token: string | null, body?: unknown) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  type Share = { key: string; url?: string; unmatched: number; edits: unknown; lastSeq: number }

  it("is the DM's to make, opens a frozen copy for anybody, and dies when it is stopped", async () => {
    process.env.PUBLIC_TABLE_URL = 'https://table.example/'
    const server = await boot('share.db')
    let t: Table | undefined
    try {
      t = await startTable(server)
      await firstHalf(server, t)
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64')
      const [shown, unshown] = ['bram', 'other'].map((name) => server.stores.assets.insert(name, t!.campaignId, 'image/png', png).id)
      t.dm.command('tokens', 'update', { sceneId: SCENE, id: t.pc, imageAssetId: shown })
      t.dm.command('tokens', 'move', { sceneId: SCENE, id: t.pc, x: 3.5, y: 5.5 })
      await t.dm.sync()
      const path = `/api/sessions/${t.sessionId}/record/share/1`
      const other = otherCampaign(server)

      for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
        expect((await send(server, method, path, null)).status).toBe(401)
        expect((await send(server, method, path, t.playerToken)).status).toBe(403)
        expect((await send(server, method, path, other.token)).status).toBe(404)
      }
      expect((await send(server, 'GET', path.replace(/1$/, '9'), t.dmToken)).status).toBe(404)
      expect((await send(server, 'PUT', path, t.dmToken)).status).toBe(404)
      const preview = (await (await send(server, 'GET', path, t.dmToken)).json()) as { replay: { rows: unknown[] }; maps: object }
      expect(server.stores.sessionShares.live(t.sessionId)).toEqual([])

      const made = await send(server, 'POST', path, t.dmToken)
      expect(made.status).toBe(201)
      const share = (await made.json()) as Share
      expect(share.key).toMatch(/^[A-Za-z0-9]{12}$/)
      expect(share.url).toBe(`https://table.example/watch/${share.key}`)
      expect((await send(server, 'POST', path, t.dmToken)).status).toBe(409)
      const record = (await (await get(server, `/api/sessions/${t.sessionId}/record`, t.dmToken)).json()) as { shares: Record<string, Share>; sittings: Sitting[] }
      expect(record.shares[record.sittings[0]!.firstSeq]).toEqual(share)

      // Nobody's browser: no token at all.
      const watch = `/api/watch/${share.key}`
      const night = (await (await send(server, 'GET', watch, null)).json()) as { campaign: string; title?: string; rows: unknown[] }
      expect(night).toEqual(preview.replay)
      expect(night.campaign).toBe('Record')
      const [mapId] = Object.keys(preview.maps)
      expect((await send(server, 'GET', `${watch}/maps/${mapId}`, null)).status).toBe(200)
      expect((await send(server, 'GET', `${watch}/maps/rec-scene-2`, null)).status).toBe(404)
      expect((await send(server, 'GET', `${watch}/maps/constructor`, null)).status).toBe(404)
      expect((await send(server, 'GET', `${watch}/maps/${mapId}/images/pic`, null)).status).toBe(404)
      const pass = `watch.${share.key}`
      const picture = await get(server, `/api/assets/${shown}`, pass)
      expect(Buffer.from(await picture.arrayBuffer())).toEqual(png)
      expect((await get(server, `/api/assets/${unshown}`, pass)).status).toBe(404)
      // The key is a pass to nothing else.
      expect((await get(server, `/api/maps/${SCENE}`, pass)).status).toBe(401)
      expect((await get(server, `/api/sessions/${t.sessionId}/record`, pass)).status).toBe(401)

      // Later edits reach the link when the DM says so.
      await send(server, 'PUT', `/api/sessions/${t.sessionId}/record/edits/1`, t.dmToken, { title: 'Into the vault', beats: {}, cards: [] })
      expect(((await (await send(server, 'GET', watch, null)).json()) as { title?: string }).title).toBeUndefined()
      const again = (await (await send(server, 'PUT', path, t.dmToken)).json()) as Share
      expect(again).toMatchObject({ key: share.key, edits: { title: 'Into the vault' } })
      expect(((await (await send(server, 'GET', watch, null)).json()) as { title?: string }).title).toBe('Into the vault')

      expect((await send(server, 'DELETE', path, t.dmToken)).status).toBe(200)
      for (const gone of [watch, `${watch}/maps/${mapId}`]) expect((await send(server, 'GET', gone, null)).status).toBe(404)
      expect((await get(server, `/api/assets/${shown}`, pass)).status).toBe(404)
      const next = (await (await send(server, 'POST', path, t.dmToken)).json()) as Share
      expect(next.key).not.toBe(share.key)
      // Guessing is slow: ten misses a minute, the three above among them, and then a right key waits too.
      for (let i = 0; i < 7; i++) expect((await send(server, 'GET', '/api/watch/nosuchkey', null)).status).toBe(404)
      expect((await send(server, 'GET', `/api/watch/${next.key}`, null)).status).toBe(429)
    } finally {
      delete process.env.PUBLIC_TABLE_URL
      await t?.dm.close()
      await t?.player.close()
      await server.close()
    }
  }, 60_000)
})

describe('the record map routes (§4.2)', () => {
  it('serves the map the record saw after a republish replaced it, with the keys a live fetch has', async () => {
    const server = await boot('record-maps.db')
    let t: Table | undefined
    try {
      t = await startTable(server)
      const live = (await (await get(server, `/api/maps/${SCENE}?images=external&rooms=derived`, t.dmToken)).json()) as SerializedMapData

      // A redrawn map with a picture in it, published over the live scene.
      const redrawn = JSON.parse(recordMap()) as SerializedMapData
      redrawn.mapSettings = { ...redrawn.mapSettings, name: 'Two Rooms, redrawn' }
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg=='
      redrawn.customImages = { pic: `data:image/png;base64,${png}` }
      const published = await fetch(`http://127.0.0.1:${server.port}/api/scenes/${SCENE}/publish`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${t.dmToken}` },
        body: JSON.stringify(redrawn),
      })
      expect(published.status).toBe(200)
      const newMap = server.stores.scenes.get(SCENE)!.map_id
      expect(newMap).not.toBe(SCENE)

      const before = await get(server, `/api/sessions/${t.sessionId}/record/maps/${SCENE}`, t.dmToken)
      expect(before.status).toBe(200)
      const pinned = (await before.json()) as SerializedMapData
      expect(Object.keys(pinned).sort()).toEqual(Object.keys(live).sort())
      expect(pinned.imageKeys).toEqual(live.imageKeys)
      expect(pinned.mapSettings.name).toBe(live.mapSettings.name)
      expect(pinned).toEqual(live)

      const after = (await (await get(server, `/api/sessions/${t.sessionId}/record/maps/${newMap}`, t.dmToken)).json()) as SerializedMapData
      expect(after.mapSettings.name).toBe('Two Rooms, redrawn')
      expect(after.imageKeys).toEqual(['pic'])
      expect(after.customImages).toEqual({})
      const image = await get(server, `/api/sessions/${t.sessionId}/record/maps/${newMap}/images/pic`, t.dmToken)
      expect(image.status).toBe(200)
      expect(image.headers.get('content-type')).toBe('image/png')
      expect(Buffer.from(await image.arrayBuffer())).toEqual(Buffer.from(png, 'base64'))

      // A scene uploaded after the record began, never played: its map is not the record's.
      const upload = await fetch(`http://127.0.0.1:${server.port}/api/campaigns/${t.campaignId}/maps`, {
        method: 'POST',
        headers: { authorization: `Bearer ${t.dmToken}` },
        body: recordMap(),
      })
      const lateMap = server.stores.scenes.get(((await upload.json()) as { sceneId: string }).sceneId)!.map_id
      expect((await get(server, `/api/sessions/${t.sessionId}/record/maps/${lateMap}`, t.dmToken)).status).toBe(404)
      expect((await get(server, `/api/sessions/${t.sessionId}/record/maps/${lateMap}/images/pic`, t.dmToken)).status).toBe(404)
      expect((await get(server, `/api/sessions/${t.sessionId}/record/maps/${SCENE}`, t.playerToken)).status).toBe(403)
    } finally {
      await t?.dm.close()
      await t?.player.close()
      await server.close()
    }
  }, 60_000)
})
