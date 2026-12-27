// Table reset over a real server: Reset map puts the live scene back to its map as published and
// the table back in the lobby; the first Start saves a snapshot that a later Start does not
// replace; Reset session puts every module back to that snapshot without the PCs, ends the
// session and opens a new one under a new code. Removing a saved seat, one at a time or all of
// them by Reset session, frees its character and refuses its token.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { HomeResponse } from '@dnd/core/src/shared/home'
import type { StoredScenePrep as ScenePrep, TriggerDef } from '@dnd/core/src/shared/prep'
import type { AnyChild, DungeonLayer, Room, SerializedMapData } from '@dnd/core/src/store/types'
import type { DoorsState } from '@dnd/mechanics/doors'
import type { FogState } from '@dnd/mechanics/fog'
import { INITIAL_STATE, type InitiativeState } from '@dnd/mechanics/initiative'
import type { PinsState } from '@dnd/mechanics/pins'
import type { SoundState } from '@dnd/mechanics/sound'
import type { StoryState } from '@dnd/mechanics/story'
import type { TableState } from '@dnd/mechanics/table'
import type { TokensState } from '@dnd/mechanics/tokens'
import type { TriggersState } from '@dnd/mechanics/triggers'
import { issueToken } from './auth'
import { PROTOCOL_VERSION } from './config'
import { roomCells } from './fog/fogOn.fixture'
import { ONLY_LEVEL_ID, createSceneMaps } from './fog/sceneMap'
import { startServer, type RunningServer } from './index'

beforeAll(() => {
  process.env.GAME_SERVER_DATA = mkdtempSync(join(tmpdir(), 'game-server-reset-'))
})

// ── one room with a door, a trap zone and an ambush zone ──────────────────────

const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
]

const ROOM: Room = { id: 'room1', name: 'Room 1', anchor: [10, 10], boundary: rect(0, 0, 20, 20), centroid: [10, 10], area: 400, isPathway: false }

const zone = (id: string, x: number, y: number): AnyChild =>
  ({ id, name: id, childType: 'zone', visible: true, shape: { kind: 'rect', x, y, width: 2, height: 2 } }) as AnyChild

const door = (id: string): AnyChild =>
  ({
    id,
    name: 'Door',
    childType: 'door',
    visible: true,
    wallId: 'wall-1',
    position: [20, 10],
    angle: 0,
    width: 2,
    style: 'single',
    state: 'closed',
    isSecret: false,
    roomA: 'room1',
    roomB: null,
  }) as AnyChild

const TRAP: TriggerDef = {
  id: 'trg-trap',
  name: 'Dart trap',
  when: { kind: 'enter-region', zoneId: 'zone-trap' },
  actions: [{ kind: 'trap', text: 'Darts!', save: { ability: 'dex', dc: 12 }, damage: '1d6' }],
  once: false,
  enabled: true,
}

const AMBUSH: TriggerDef = {
  id: 'trg-ambush',
  name: 'Ambush',
  when: { kind: 'enter-region', zoneId: 'zone-ambush' },
  actions: [
    { kind: 'encounter', name: 'Ambush', monsters: [{ id: 'm1', name: 'Goblin', count: 2 }], spawn: true, seedInitiative: true },
  ],
  // Once: the goblins it places stand in its own zone, which would spring it again.
  once: true,
  enabled: true,
}

const PREP: ScenePrep = { version: 2, triggers: [TRAP, AMBUSH], notes: [] }

function mapFile(doorId = 'door-a'): SerializedMapData {
  const layer: DungeonLayer = {
    id: 'layer-1',
    name: 'Dungeon',
    type: 'dungeon',
    levelId: 'level-1',
    visible: true,
    locked: false,
    opacity: 1,
    children: [zone('zone-trap', 12, 12), zone('zone-ambush', 4, 4), door(doorId)],
    standaloneWalls: [],
    mergedFloor: [rect(0, 0, 20, 20)],
    style: {} as DungeonLayer['style'],
    sublayerVisibility: { floor: true, grid: true, walls: true },
    rooms: [ROOM],
  }
  return {
    version: '3.0',
    mapSettings: { name: 'Dungeon' } as SerializedMapData['mapSettings'],
    grid: { visible: true, snapDivision: 1, style: 'clean' } as SerializedMapData['grid'],
    layers: [layer],
    customImages: {},
  }
}

const SCENE = 'scene-1'
const OTHER = 'scene-2'

// ── a real table: HTTP, the DM's seat and one player's ────────────────────────

async function call(
  server: RunningServer,
  method: string,
  path: string,
  { token, body, raw }: { token?: string; body?: unknown; raw?: string } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body))
  const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: payload,
  })
  const text = await response.text()
  return { status: response.status, body: text.startsWith('{') ? (JSON.parse(text) as Record<string, unknown>) : {} }
}

/** A joined socket, its frames, a wait on a condition, and a command sender. */
async function seat(port: number, token: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`)
  const frames: Record<string, unknown>[] = []
  socket.on('message', (raw: Buffer) => frames.push(JSON.parse(raw.toString()) as Record<string, unknown>))
  await once(socket, 'open')
  socket.send(JSON.stringify({ type: 'join', protocolVersion: PROTOCOL_VERSION }))
  const until = async (done: () => boolean, ms = 3000): Promise<void> => {
    const end = Date.now() + ms
    while (!done()) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  await until(() => frames.some((m) => m.type === 'session-state'))
  const command = (module: string, action: string, payload: unknown) =>
    socket.send(JSON.stringify({ type: 'command', module, action, payload, seq: 1 }))
  return { socket, frames, until, command }
}

/** One scene with prep, a second empty one, a table opened on the room, the DM and a player seated. */
async function withTable(
  body: (t: Awaited<ReturnType<typeof table>>) => Promise<void>,
): Promise<void> {
  const server = await startServer({ port: 0, heartbeatMs: 60_000, dbPath: ':memory:' })
  try {
    const t = await table(server)
    await body(t)
    for (const s of [t.dm, t.player]) s.socket.close()
  } finally {
    await server.close()
  }
}

async function table(server: RunningServer) {
  const campaign = server.stores.campaigns.create('Crypt')
  server.stores.identities.mint('dm-1', campaign.id, 'Ann', 'dm')
  for (const [sceneId, prep] of [[SCENE, PREP], [OTHER, null]] as const) {
    server.stores.maps.insert(sceneId, campaign.id, 'Dungeon', JSON.stringify(mapFile()))
    server.stores.scenes.create(sceneId, campaign.id, sceneId, sceneId, prep ? JSON.stringify(prep) : null)
  }
  const campaignId = campaign.id
  const dmToken = issueToken(server.config.secrets.hmacSecret, 'dm-1', campaignId, 'dm')
  const opened = await call(server, 'POST', '/api/sessions', {
    token: dmToken,
    body: { campaignId, sceneId: SCENE, startingRoom: { sceneId: SCENE, roomId: ROOM.id } },
  })
  expect(opened.status).toBe(201)
  const sessionId = opened.body.sessionId as string
  const dm = await seat(server.port, dmToken)
  const joined = await call(server, 'POST', '/api/join', { body: { code: opened.body.inviteCode, name: 'Pim' } })
  const playerToken = joined.body.token as string
  const player = await seat(server.port, playerToken)

  const state = <S>(module: string): S => server.stores.moduleState.get(campaignId, module) as S
  const onScene = (sceneId = SCENE) => Object.values(state<TokensState>('tokens')?.byScene[sceneId] ?? {})
  /** The player makes a character in the lobby and the DM starts the table, which places it. */
  const start = async () => {
    if (!Object.values(state<TokensState>('tokens').library).some((d) => d.kind === 'pc')) {
      player.command('tokens', 'pc-create', { name: 'Pim' })
      await dm.until(() => Object.values(state<TokensState>('tokens').library).some((d) => d.kind === 'pc'))
    }
    dm.command('table', 'start', { on: true })
    await dm.until(() => onScene().some((tok) => tok.kind === 'pc') && server.stores.sessions.get(sessionId)!.started === 1)
  }
  /** The DM's setup, kept by a map reset: fog on, auto-explore off, a DM pin, a placed sound. */
  const setUp = async () => {
    dm.command('fog', 'set-on', { sceneId: SCENE, on: true })
    dm.command('fog', 'set-auto-explore', { sceneId: SCENE, autoExplore: false })
    dm.command('pins', 'add', { sceneId: SCENE, x: 1, y: 1, text: 'Mine', dmOnly: true })
    dm.command('sound', 'place', { sceneId: SCENE, soundId: 'drip', x: 3, y: 3 })
    await dm.until(() => (state<SoundState>('sound')?.byScene[SCENE] ?? []).length === 1)
  }
  /** Play: explore, a door, a light, a trap, an encounter, a shared card and pin, the PC moved. */
  const play = async () => {
    const pc = onScene().find((tok) => tok.kind === 'pc')!
    dm.command('fog', 'region-set', {
      sceneId: SCENE,
      levelId: ONLY_LEVEL_ID,
      op: 'clear',
      cells: roomCells(createSceneMaps(server.stores).sceneMapOf(SCENE)!, ROOM.id),
    })
    dm.command('doors', 'toggle', { sceneId: SCENE, id: 'door-a' })
    dm.command('triggers', 'set-light', { sceneId: SCENE, lightId: 'lamp', patch: { visible: false } })
    dm.command('triggers', 'fire', { sceneId: SCENE, triggerId: TRAP.id })
    dm.command('triggers', 'fire', { sceneId: SCENE, triggerId: AMBUSH.id })
    dm.command('triggers', 'share-card', { sceneId: SCENE, title: 'A Warning', body: 'The bridge is out.' })
    dm.command('pins', 'add', { sceneId: SCENE, x: 2, y: 2, text: 'Here', dmOnly: false })
    dm.command('tokens', 'move', { sceneId: SCENE, id: pc.id, x: 6.5, y: 6.5 })
    await dm.until(() => onScene().find((tok) => tok.id === pc.id)?.x === 6.5)
    expect(state<FogState>('fog').byScene[SCENE]?.cleared).toBeDefined()
    expect(state<DoorsState>('doors').byScene[SCENE]?.['door-a']?.open).toBe(true)
    expect(state<TriggersState>('triggers').byScene[SCENE]?.fired[TRAP.id]).toBeTypeOf('number')
    expect(state<TriggersState>('triggers').journal).toHaveLength(1)
    expect(state<InitiativeState>('initiative')).toMatchObject({ status: 'gathering', sceneId: SCENE })
    expect(onScene().filter((tok) => tok.name.startsWith('Goblin'))).toHaveLength(2)
  }
  /** Two loops over the table and a one-shot fired. */
  const makeNoise = async () => {
    dm.command('sound', 'loop-add', { soundId: 'ghost-whispers' })
    dm.command('sound', 'loop-add', { soundId: 'creaking-floor' })
    dm.command('sound', 'play', { soundId: 'woman-scream' })
    await dm.until(() => (state<SoundState>('sound')?.shots ?? []).length === 1)
    expect(state<SoundState>('sound').loops).toHaveLength(2)
  }
  const writes = (id: string) => {
    server.journal.flush()
    return server.stores.journal
      .rows(id)
      .filter((row) => row.kind === 'write')
      .map((row) => JSON.parse(row.body) as { module: string; action: string })
  }
  const playerId = (player.frames.find((m) => m.type === 'session-state')!.you as { identityId: string }).identityId
  /** What the table home tells the DM about this campaign, and the player's seat as it stands. */
  const home = async () =>
    (await call(server, 'POST', '/api/home', { body: { dm: [{ campaignId, token: dmToken }], seats: [{ campaignId, token: playerToken }] } }))
      .body as unknown as HomeResponse
  return { server, campaignId, dmToken, playerToken, playerId, sessionId, opened, dm, player, state, onScene, start, setUp, play, makeNoise, writes, home }
}

// ── Reset map ──────────────────────────────────────────────────────────────────

describe('Reset map (POST /api/scenes/:id/reset)', () => {
  it('clears the play, keeps the setup, takes the table back to the lobby and empties undo', async () => {
    await withTable(async (t) => {
      await t.setUp()
      await t.start()
      await t.play()
      await t.dm.until(() => t.dm.frames.some((m) => m.type === 'history' && m.undo !== null))
      const area = t.state<TokensState>('tokens').partyStart?.[SCENE]
      expect(area).toBeDefined()

      expect((await call(t.server, 'POST', `/api/scenes/${SCENE}/reset`, { token: t.playerToken })).status).toBe(403)
      const seen = new Map([t.dm, t.player].map((s) => [s, s.frames.length]))
      const reset = await call(t.server, 'POST', `/api/scenes/${SCENE}/reset`, { token: t.dmToken })
      expect(reset).toEqual({ status: 200, body: { sceneId: SCENE } })

      // Play gone, setup kept.
      expect(t.state<FogState>('fog').byScene[SCENE]).toEqual({ on: true, autoExplore: false })
      expect(t.state<DoorsState>('doors').byScene[SCENE]).toBeUndefined()
      const triggers = t.state<TriggersState>('triggers')
      expect(triggers.byScene[SCENE]).toMatchObject({ fired: {}, armed: {}, lightEdits: {}, prompts: [], log: [] })
      expect(triggers.journal).toBeUndefined()
      expect(triggers.shareReceipts).toBeUndefined()
      const tokens = t.state<TokensState>('tokens')
      expect(tokens.byScene[SCENE]).toBeUndefined()
      expect(tokens.partyStart?.[SCENE]).toEqual(area)
      expect(Object.values(tokens.library).some((def) => def.kind === 'pc')).toBe(true)
      expect(t.state<PinsState>('pins').byScene[SCENE]!.map((p) => p.text)).toEqual(['Mine'])
      expect(t.state<SoundState>('sound').byScene[SCENE]).toHaveLength(1)
      expect(t.state<InitiativeState>('initiative')).toMatchObject({ status: 'idle', entries: [] })

      // The lobby, said to every seat; the map stays loaded (no scene change).
      expect(t.server.stores.sessions.get(t.sessionId)!.started).toBe(0)
      expect(t.state<TableState>('table')).toMatchObject({ started: false, startedOnce: true })
      for (const s of [t.dm, t.player]) {
        const after = () => s.frames.slice(seen.get(s))
        await s.until(() => after().some((m) => m.type === 'state-update' && m.module === 'table' && !(m.state as TableState).started))
        await s.until(() =>
          after().some((m) => m.type === 'state-update' && m.module === 'tokens' && !(m.state as TokensState).byScene[SCENE]),
        )
        expect(after().some((m) => m.type === 'scene-changed')).toBe(false)
      }
      // Undo starts over, and the DM's buttons hear it.
      await t.dm.until(() => t.dm.frames.slice(seen.get(t.dm)).some((m) => m.type === 'history' && m.undo === null && m.redo === null))
      // One `scenes.reset` row in the record.
      expect(t.writes(t.sessionId).filter((w) => w.module === 'scenes' && w.action === 'reset')).toHaveLength(1)

      // The next group starts again: the PC is placed afresh in the party start area.
      await t.start()
      expect(t.onScene().filter((tok) => tok.kind === 'pc')).toHaveLength(1)
    })
  })

  it('a fight on another scene carries on, and a scene of another campaign is not found', async () => {
    await withTable(async (t) => {
      await t.start()
      t.dm.command('initiative', 'start', { sceneId: OTHER, entries: [{ name: 'Ogre', kind: 'npc' }] })
      await t.dm.until(() => t.state<InitiativeState | undefined>('initiative')?.status === 'gathering')
      expect((await call(t.server, 'POST', `/api/scenes/${SCENE}/reset`, { token: t.dmToken })).status).toBe(200)
      expect(t.state<InitiativeState>('initiative')).toMatchObject({ status: 'gathering', sceneId: OTHER })

      const elsewhere = t.server.stores.campaigns.create('Elsewhere')
      t.server.stores.maps.insert('far', elsewhere.id, 'Far', JSON.stringify(mapFile()))
      t.server.stores.scenes.create('far', elsewhere.id, 'far', 'Far', null)
      expect((await call(t.server, 'POST', '/api/scenes/far/reset', { token: t.dmToken })).status).toBe(404)
    })
  })
})

// ── the Start snapshot ─────────────────────────────────────────────────────────

describe('the Start snapshot', () => {
  it('is saved by the first Start only; Back to lobby and Start again keeps it', async () => {
    await withTable(async (t) => {
      expect(t.server.stores.sessionStart.has(t.sessionId)).toBe(false)
      expect(t.state<TableState>('table').startedOnce).toBe(false)
      await t.setUp()
      await t.start()
      const first = t.server.stores.sessionStart.get(t.sessionId)!
      expect(first.activeSceneId).toBe(SCENE)
      expect(first.modules.fog).toEqual(t.state('fog'))
      expect(t.state<TableState>('table').startedOnce).toBe(true)

      await t.play()
      t.dm.command('table', 'start', { on: false })
      await t.dm.until(() => t.server.stores.sessions.get(t.sessionId)!.started === 0)
      t.dm.command('table', 'start', { on: true })
      await t.dm.until(() => t.server.stores.sessions.get(t.sessionId)!.started === 1)
      expect(t.server.stores.sessionStart.get(t.sessionId)).toEqual(first)
    })
  })
})

// ── Reset session ──────────────────────────────────────────────────────────────

describe('Reset session (POST /api/sessions/:id/reset)', () => {
  it('is refused before the table has started', async () => {
    await withTable(async (t) => {
      const refused = await call(t.server, 'POST', `/api/sessions/${t.sessionId}/reset`, { token: t.dmToken })
      expect(refused).toEqual({ status: 409, body: { error: 'not started' } })
      expect((await call(t.server, 'POST', `/api/sessions/${t.sessionId}/reset`, { token: t.playerToken })).status).toBe(403)
      expect(t.server.stores.sessions.get(t.sessionId)!.active).toBe(1)
    })
  })

  it('puts every module back to Start without the PCs, and opens a new session in the lobby', async () => {
    await withTable(async (t) => {
      t.dm.command('story', 'title-show', { text: 'Chapter One' })
      await t.setUp()
      await t.start()
      const start = t.server.stores.sessionStart.get(t.sessionId)!
      await t.play()

      const reset = await call(t.server, 'POST', `/api/sessions/${t.sessionId}/reset`, { token: t.dmToken })
      expect(reset.status).toBe(200)
      const { sessionId, inviteCode, previousSessionId } = reset.body as Record<string, string>
      expect(previousSessionId).toBe(t.sessionId)
      expect(sessionId).not.toBe(t.sessionId)
      expect(inviteCode).not.toBe(t.opened.body.inviteCode)

      // Old session over, new one live, in the lobby, on the scene Start was on.
      expect(t.server.stores.sessions.get(t.sessionId)!.active).toBe(0)
      expect(t.server.stores.sessions.get(sessionId)).toMatchObject({ active: 1, started: 0, active_scene_id: SCENE, invite_code: inviteCode })

      // Every module equals the snapshot, but for the PCs, the fight and what is on show.
      for (const [name, was] of Object.entries(start.modules)) {
        if (['table', 'tokens', 'initiative', 'story'].includes(name)) continue
        expect(t.state(name), name).toEqual(was)
      }
      const tokens = t.state<TokensState>('tokens')
      const startTokens = start.modules.tokens as TokensState
      expect(Object.values(startTokens.byScene[SCENE]!).some((tok) => tok.kind === 'pc')).toBe(true)
      expect(tokens.byScene[SCENE]).toEqual(
        Object.fromEntries(Object.entries(startTokens.byScene[SCENE]!).filter(([, tok]) => tok.kind !== 'pc')),
      )
      expect(tokens.partyStart).toEqual(startTokens.partyStart)
      expect(Object.values(tokens.library).some((def) => def.kind === 'pc')).toBe(true)
      expect(t.state('initiative')).toEqual(INITIAL_STATE)
      expect(t.state<StoryState>('story')).toMatchObject({ shown: null, titleCard: null })
      expect((start.modules.story as StoryState).titleCard).not.toBeNull()

      // The DM's seats are told where the table went; the player only that it ended.
      await t.player.until(() => t.player.frames.some((m) => m.type === 'session-ended'))
      expect(t.player.frames.find((m) => m.type === 'session-ended')).toEqual({ type: 'session-ended' })
      await t.dm.until(() => t.dm.frames.some((m) => m.type === 'session-ended'))
      expect(t.dm.frames.find((m) => m.type === 'session-ended')).toEqual({ type: 'session-ended', next: { sessionId, inviteCode } })

      // The DM's next seat is the new table's lobby, which has not started yet.
      const back = await seat(t.server.port, t.dmToken)
      const snapshot = back.frames.find((m) => m.type === 'session-state')!.state as { sessionId: string; modules: { table: TableState } }
      expect(snapshot.sessionId).toBe(sessionId)
      expect(snapshot.modules.table).toMatchObject({ started: false, startedOnce: false })
      back.command('pins', 'add', { sceneId: SCENE, x: 4, y: 4, text: 'New group', dmOnly: true })
      await back.until(() => t.state<PinsState>('pins').byScene[SCENE]!.length === 2)
      back.socket.close()

      // Two separate records: the old one carries the reset and closes, the new one opens on its own.
      t.server.journal.flush()
      const old = t.server.stores.journal.rows(t.sessionId)
      expect(t.writes(t.sessionId).filter((w) => w.module === 'sessions' && w.action === 'reset')).toHaveLength(1)
      expect(old.at(-1)!.kind).toBe('close')
      const fresh = t.server.stores.journal.rows(sessionId)
      expect(fresh[0]!.kind).toBe('open')
      expect(fresh.some((row) => row.kind === 'close')).toBe(false)
    })
  })

  it('brings back no loop or shot, even one playing at Start', async () => {
    await withTable(async (t) => {
      await t.setUp()
      await t.makeNoise()
      await t.start()
      expect((t.server.stores.sessionStart.get(t.sessionId)!.modules.sound as SoundState).loops).toHaveLength(2)
      expect((await call(t.server, 'POST', `/api/sessions/${t.sessionId}/reset`, { token: t.dmToken })).status).toBe(200)
      expect(t.state<SoundState>('sound')).toMatchObject({ loops: [], shots: [] })
      expect(t.state<SoundState>('sound').byScene[SCENE]).toHaveLength(1)
    })
  })

  it('asks for no closing picture in a campaign without the bot, and mints the bot no seat', async () => {
    await withTable(async (t) => {
      await t.start()
      expect((await call(t.server, 'POST', `/api/sessions/${t.sessionId}/reset`, { token: t.dmToken })).status).toBe(200)
      expect(t.dm.frames.some((m) => m.type === 'view-request')).toBe(false)
      expect(t.server.stores.identities.findService(t.campaignId, 'dm')).toBeUndefined()
      expect(t.server.stores.identities.findService(t.campaignId, 'player')).toBeUndefined()
    })
  })

  it('a republished map and a deleted scene come through it', async () => {
    await withTable(async (t) => {
      // State on the second scene before Start, so the snapshot holds it.
      t.dm.command('fog', 'set-on', { sceneId: OTHER, on: true })
      t.dm.command('doors', 'toggle', { sceneId: SCENE, id: 'door-a' })
      await t.dm.until(() => !!t.state<DoorsState>('doors')?.byScene[SCENE]?.['door-a']?.open)
      await t.start()
      expect(t.server.stores.sessionStart.get(t.sessionId)!.modules.fog).toMatchObject({ byScene: { [OTHER]: { on: true } } })

      // The live map is republished with its door renamed, and the second scene is deleted.
      const republished = await call(t.server, 'PUT', `/api/scenes/${SCENE}/publish`, { token: t.dmToken, raw: JSON.stringify(mapFile('door-b')) })
      expect(republished.status).toBe(200)
      expect((await call(t.server, 'DELETE', `/api/scenes/${OTHER}`, { token: t.dmToken })).status).toBe(200)

      const reset = await call(t.server, 'POST', `/api/sessions/${t.sessionId}/reset`, { token: t.dmToken })
      expect(reset.status).toBe(200)
      // Nothing of the deleted scene comes back.
      for (const name of ['fog', 'doors', 'triggers', 'tokens', 'pins', 'sound', 'crossings']) {
        const byScene = (t.state(name) as { byScene?: Record<string, unknown> } | undefined)?.byScene ?? {}
        expect(OTHER in byScene, name).toBe(false)
      }
      expect(t.state<TokensState>('tokens').partyStart?.[OTHER]).toBeUndefined()
      // The old door's state is back but names no door of the new map, which seeds its own.
      expect(t.state<DoorsState>('doors').byScene[SCENE]?.['door-a']?.open).toBe(true)
      const doors = createSceneMaps(t.server.stores).sceneMapOf(SCENE)!.doors.map((d) => d.id)
      expect(doors).toEqual(['door-b'])
      expect(t.server.stores.sessions.get(reset.body.sessionId as string)!.active_scene_id).toBe(SCENE)
    })
  })

  it('clears every saved player seat and frees their characters', async () => {
    await withTable(async (t) => {
      await t.start()
      expect((await t.home()).dm[0]).toMatchObject({ seats: [{ id: t.playerId, name: 'Pim' }] })

      expect((await call(t.server, 'POST', `/api/sessions/${t.sessionId}/reset`, { token: t.dmToken })).status).toBe(200)
      const answer = await t.home()
      expect(answer.dm[0]).toMatchObject({ state: 'live', seats: [] })
      // The old player's token is refused from now on.
      expect(answer.seats).toEqual([{ campaignId: t.campaignId, state: 'expired' }])
      const pcs = Object.values(t.state<TokensState>('tokens').library).filter((def) => def.kind === 'pc')
      expect(pcs).toHaveLength(1)
      expect(pcs[0]!.ownerIdentityId).toBeUndefined()
      expect(pcs[0]!.ownerName).toBeUndefined()
    })
  })
})

// ── Close ──────────────────────────────────────────────────────────────────────

describe('Close (POST /api/sessions/:id/end)', () => {
  it('stops the loops and shots, keeps the placed sounds, and tells the record before it closes', async () => {
    await withTable(async (t) => {
      await t.setUp()
      await t.start()
      await t.makeNoise()
      const { music } = t.state<SoundState>('sound')
      expect((await call(t.server, 'POST', `/api/sessions/${t.sessionId}/end`, { token: t.dmToken })).status).toBe(200)
      expect(t.state<SoundState>('sound')).toMatchObject({ on: true, music, loops: [], shots: [] })
      expect(t.state<SoundState>('sound').byScene[SCENE]).toHaveLength(1)
      expect(t.writes(t.sessionId).at(-1)).toMatchObject({ module: 'sound', action: 'close' })
      expect(t.server.stores.journal.rows(t.sessionId).at(-1)!.kind).toBe('close')
    })
  })

  it('writes nothing when no loop or shot was played', async () => {
    await withTable(async (t) => {
      await t.setUp()
      await t.start()
      const before = t.state<SoundState>('sound')
      expect((await call(t.server, 'POST', `/api/sessions/${t.sessionId}/end`, { token: t.dmToken })).status).toBe(200)
      expect(t.state<SoundState>('sound')).toEqual(before)
      expect(t.writes(t.sessionId).some((w) => w.action === 'close')).toBe(false)
    })
  })
})

// ── Remove a seat ──────────────────────────────────────────────────────────────

describe('Remove a seat (DELETE /api/identities/:id)', () => {
  it("is the DM's, for a player seat only", async () => {
    await withTable(async (t) => {
      expect((await call(t.server, 'DELETE', `/api/identities/${t.playerId}`, { token: t.playerToken })).status).toBe(403)
      expect((await call(t.server, 'DELETE', '/api/identities/nobody', { token: t.dmToken })).status).toBe(404)
      expect((await call(t.server, 'DELETE', '/api/identities/dm-1', { token: t.dmToken })).status).toBe(400)
      expect(t.server.stores.identities.get(t.playerId)).toBeDefined()
    })
  })

  it('removes the character, hangs up on the seat, refuses its token and drops it from the lists', async () => {
    await withTable(async (t) => {
      await t.start()
      const seen = t.dm.frames.length
      const removed = await call(t.server, 'DELETE', `/api/identities/${t.playerId}`, { token: t.dmToken })
      expect(removed).toEqual({ status: 200, body: { identityId: t.playerId, removed: true } })

      // The character leaves the library and the map with it.
      expect(Object.values(t.state<TokensState>('tokens').library).filter((def) => def.kind === 'pc')).toHaveLength(0)
      expect(t.onScene().filter((tok) => tok.kind === 'pc')).toHaveLength(0)

      // The seat is told and hung up on; the DM's roster no longer lists it.
      await t.player.until(() => t.player.frames.some((m) => m.type === 'error' && m.code === 'banned'))
      await t.dm.until(() =>
        t.dm.frames.slice(seen).some(
          (m) =>
            m.type === 'session-state' &&
            !(m.state as { players: { identityId: string }[] }).players.some((p) => p.identityId === t.playerId),
        ),
      )

      // Its token is refused, and the DM's home lists no seats.
      const answer = await t.home()
      expect(answer.seats).toEqual([{ campaignId: t.campaignId, state: 'expired' }])
      expect(answer.dm[0]).toMatchObject({ state: 'live', seats: [] })
    })
  })
})
