// A room key's encounter on a real server: its monsters are hidden until the fight begins, take the
// library type of their name, and only the party on the room's floor is asked for initiative.

import { once } from 'node:events'
import { describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { ScenePrep } from '@dnd/core/src/shared/prep'
import type { DungeonLayer, SerializedMapData } from '@dnd/core/src/store/types'
import type { InitiativeState } from '@dnd/mechanics/initiative'
import type { Token, TokensState } from '@dnd/mechanics/tokens'
import { issueToken } from './auth'
import { PROTOCOL_VERSION } from './config'
import { startServer, type RunningServer } from './index'

const SCENE = 'scene-1'
const SQUARE: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]]

const layer = (levelId: string, roomId: string): DungeonLayer => ({
  id: `layer-${levelId}`,
  name: levelId,
  type: 'dungeon',
  levelId,
  visible: true,
  locked: false,
  opacity: 1,
  children: [],
  standaloneWalls: [],
  mergedFloor: [SQUARE],
  style: {} as DungeonLayer['style'],
  sublayerVisibility: { floor: true, grid: true, walls: true },
  rooms: [{ id: roomId, name: roomId, anchor: [10, 10], boundary: SQUARE, centroid: [10, 10], area: 400, isPathway: false }],
})

/** Two floors, the top one stored first, each with one room and an encounter keyed to it. */
const MAP: SerializedMapData = {
  version: '3.0',
  mapSettings: { name: 'House' } as SerializedMapData['mapSettings'],
  grid: { visible: true, snapDivision: 1, style: 'clean' } as SerializedMapData['grid'],
  levels: [{ id: 'up', name: 'Third Floor' }, { id: 'ground', name: 'Level 1' }],
  layers: [layer('up', 'armory'), layer('ground', 'hall')],
  customImages: {},
}

const key = (roomId: string, monsters: { id: string; name: string; count: number; hp?: string }[]) => ({
  roomId, readAloud: '', notes: '', treasure: '', traps: [], checks: [], encounter: { name: roomId, monsters },
})
const PREP: ScenePrep = {
  version: 3,
  triggers: [],
  notes: [],
  rooms: [
    key('armory', [{ id: 'm1', name: 'Animated Armor', count: 2 }]),
    key('hall', [{ id: 'm2', name: 'Rat', count: 1, hp: '2d4+4' }]),
  ],
}

type Frame = Record<string, unknown>

async function seat(port: number, token: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`)
  const frames: Frame[] = []
  socket.on('message', (raw: Buffer) => frames.push(JSON.parse(raw.toString()) as Frame))
  await once(socket, 'open')
  socket.send(JSON.stringify({ type: 'join', protocolVersion: PROTOCOL_VERSION }))
  const until = async (done: () => boolean, ms = 3000): Promise<void> => {
    const end = Date.now() + ms
    while (!done()) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 10))
    }
  }
  await until(() => frames.some((m) => m.type === 'session-state'))
  const command = (module: string, action: string, payload: unknown) =>
    socket.send(JSON.stringify({ type: 'command', module, action, payload, seq: 1 }))
  const initiative = () => frames.filter((m) => m.type === 'state-update' && m.module === 'initiative').map((m) => m.state as InitiativeState)
  return { socket, frames, until, command, initiative }
}

/** The DM, the bot's DM seat and two players, one with a token upstairs and one with a token that names no level. */
async function withHouse(body: (t: Awaited<ReturnType<typeof house>>) => Promise<void>): Promise<void> {
  const server = await startServer({ port: 0, heartbeatMs: 60_000, dbPath: ':memory:' })
  try {
    const t = await house(server)
    await body(t)
    for (const s of t.seats) s.socket.close()
  } finally {
    await server.close()
  }
}

async function house(server: RunningServer) {
  const { id: campaignId } = server.stores.campaigns.create('House')
  const pass = (id: string, name: string, role: 'dm' | 'player', service = false): string => {
    server.stores.identities.mint(id, campaignId, name, role, service)
    return issueToken(server.config.secrets.hmacSecret, id, campaignId, role)
  }
  server.stores.maps.insert(SCENE, campaignId, 'House', JSON.stringify(MAP))
  server.stores.scenes.create(SCENE, campaignId, SCENE, 'House', JSON.stringify(PREP))
  const dmToken = pass('dm-1', 'Ann', 'dm')
  const opened = await fetch(`http://127.0.0.1:${server.port}/api/sessions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${dmToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ campaignId, sceneId: SCENE }),
  })
  expect(opened.status).toBe(201)
  const dm = await seat(server.port, dmToken)
  const bot = await seat(server.port, pass('bot-dm', 'Goblin Bot', 'dm', true))
  const upstairs = await seat(server.port, pass('p-up', 'Uma', 'player'))
  const downstairs = await seat(server.port, pass('p-down', 'Dov', 'player'))
  const state = <S>(module: string): S => server.stores.moduleState.get(campaignId, module) as S
  const tokens = (): Token[] => Object.values(state<TokensState>('tokens')?.byScene[SCENE] ?? {})
  const named = (name: string): Token | undefined => tokens().find((t) => t.name === name)
  const fight = () => state<InitiativeState | undefined>('initiative')

  dm.command('table', 'start', { on: true })
  dm.command('tokens', 'library-upsert', {
    id: 'armor', name: 'animated armor', kind: 'monster', size: 'large', imageAssetId: 'armor-pic', hp: { current: 12, max: 33 }, ac: 18,
  })
  dm.command('tokens', 'place', { name: 'Uma', kind: 'pc', x: 3, y: 3, levelId: 'up' })
  dm.command('tokens', 'place', { name: 'Dov', kind: 'pc', x: 3, y: 3 })
  await dm.until(() => tokens().length === 2)
  dm.command('tokens', 'assign', { id: named('Uma')!.id, identityId: 'p-up' })
  dm.command('tokens', 'assign', { id: named('Dov')!.id, identityId: 'p-down' })
  await dm.until(() => tokens().every((t) => t.ownerId))
  const spawn = async (roomId: string) => {
    const before = tokens().length
    dm.command('triggers', 'spawn-encounter', { sceneId: SCENE, roomId })
    await dm.until(() => tokens().length > before && (fight()?.status ?? 'idle') !== 'idle')
  }
  return { server, dm, bot, upstairs, downstairs, seats: [dm, bot, upstairs, downstairs], state, tokens, named, fight, spawn }
}

describe('a room key’s encounter', () => {
  it('dresses its monsters from the type of their name, and its order carries the same hit points', async () => {
    await withHouse(async (t) => {
      await t.spawn('armory')
      expect(t.named('Animated Armor 1')).toMatchObject({
        defId: 'armor', imageAssetId: 'armor-pic', size: 'large', ac: 18, hp: { current: 33, max: 33 }, levelId: 'up', hidden: true, revealOnBegin: true,
      })
      expect(t.fight()!.entries.filter((e) => e.kind === 'npc').map((e) => e.hp)).toEqual([{ current: 33, max: 33 }, { current: 33, max: 33 }])
    })
  })

  it('asks for initiative only the party on its floor; a token naming no level is on Level 1', async () => {
    await withHouse(async (t) => {
      await t.spawn('armory')
      expect(t.fight()!.entries.filter((e) => e.kind === 'pc').map((e) => e.name)).toEqual(['Uma'])
      t.dm.command('initiative', 'end', {})
      await t.dm.until(() => t.fight()!.status === 'idle')
      await t.spawn('hall')
      expect(t.fight()!.entries.filter((e) => e.kind === 'pc').map((e) => e.name)).toEqual(['Dov'])
    })
  })

  it('shows its monsters with the first running order anyone is sent, and one undo hides them again', async () => {
    await withHouse(async (t) => {
      await t.spawn('armory')
      const both = ['Animated Armor 1', 'Animated Armor 2']
      const npcs = (s: InitiativeState) => s.entries.filter((e) => e.kind === 'npc' && !e.unseen).map((e) => e.name)
      // While initiative is rolled, no player is sent them and the bot's copy marks them.
      await t.upstairs.until(() => t.upstairs.initiative().length > 0)
      expect(t.upstairs.initiative().flatMap(npcs)).toEqual([])
      await t.bot.until(() => t.bot.initiative().length > 0)
      expect(npcs(t.bot.initiative().at(-1)!)).toEqual([])

      t.dm.command('initiative', 'begin', {})
      for (const s of [t.upstairs, t.bot]) {
        await s.until(() => s.initiative().some((i) => i.status === 'running'))
        const first = s.initiative().find((i) => i.status === 'running')!
        expect(npcs(first).sort()).toEqual(both)
        expect(first.log.at(-1)).not.toHaveProperty('unseen')
        expect(first.log.at(-1)!.text).toContain('Animated Armor 1')
      }
      for (const name of both) {
        expect(t.named(name)!.hidden).toBe(false)
        expect(t.named(name)).not.toHaveProperty('revealOnBegin')
      }

      t.dm.socket.send(JSON.stringify({ type: 'history', op: 'undo' }))
      await t.dm.until(() => t.fight()!.status === 'gathering')
      for (const name of both) expect(t.named(name)).toMatchObject({ hidden: true, revealOnBegin: true })
      t.dm.socket.send(JSON.stringify({ type: 'history', op: 'redo' }))
      await t.dm.until(() => t.fight()!.status === 'running')
      expect(t.named(both[0]!)!.hidden).toBe(false)
    })
  })

  it('a wave into a fight under way, or with no fight, stays hidden and unmarked', async () => {
    await withHouse(async (t) => {
      t.dm.command('triggers', 'spawn-encounter', { sceneId: SCENE, roomId: 'hall', seedInitiative: false })
      await t.dm.until(() => !!t.named('Rat'))
      expect(t.named('Rat')).toMatchObject({ hidden: true, defId: null })
      // The key's own roll.
      expect(t.named('Rat')!.hp!.max).toBeGreaterThanOrEqual(6)
      expect(t.named('Rat')).not.toHaveProperty('revealOnBegin')

      await t.spawn('armory')
      t.dm.command('initiative', 'begin', {})
      await t.dm.until(() => t.fight()!.status === 'running')
      expect(t.named('Rat')!.hidden).toBe(true)
      await t.spawn('hall')
      expect(t.named('Rat 2')).toMatchObject({ hidden: true })
      expect(t.named('Rat 2')).not.toHaveProperty('revealOnBegin')
    })
  })

  it('a monster the DM hid again by hand stays hidden at begin', async () => {
    await withHouse(async (t) => {
      await t.spawn('armory')
      const held = t.named('Animated Armor 2')!
      t.dm.command('tokens', 'hide', { id: held.id, hidden: true })
      await t.dm.until(() => !t.named('Animated Armor 2')!.revealOnBegin)
      t.dm.command('initiative', 'begin', {})
      await t.dm.until(() => t.fight()!.status === 'running')
      expect(t.named('Animated Armor 1')!.hidden).toBe(false)
      expect(t.named('Animated Armor 2')!.hidden).toBe(true)
    })
  })
})
