// Session replay (session-replay plan §4): the record, the maps it names and the list of
// recorded sessions, each for the campaign's DM only.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { SerializedMapData } from '@dnd/core/src/store/types'
import { SCENE, firstHalf, recordMap, startTable, type Table } from '../scripts/record-script'
import { issueToken } from './auth'
import { startServer, type RunningServer } from './index'
import { playedMs } from './modules/journal'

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
