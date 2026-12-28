// The scripted session the session record is proven on (session-record plan §3.4): a real
// server, a DM socket and a player socket, and a night's worth of play — a drag, Auto-explore,
// a door, a trigger, rolls past the cap, a handout, a fight, undo and redo, a returning player,
// a scene switch and a scene deleted. Shared by the record's tests and its size bench.

import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import type { Mark, ServerMessage } from '@dnd/core/src/shared/protocol'
import type { StoredScenePrep } from '@dnd/core/src/shared/prep'
import type { AnyChild, DungeonLayer, SerializedMapData } from '@dnd/core/src/store/types'
import type { StoryState } from '@dnd/mechanics/story'
import type { TokensState } from '@dnd/mechanics/tokens'
import { issueToken } from '../src/auth'
import { PROTOCOL_VERSION } from '../src/config'
import type { RunningServer } from '../src/index'

export const SCENE = 'rec-scene-1'
export const SCENE_2 = 'rec-scene-2'
export const SCENE_3 = 'rec-scene-3'

const TWO_ROOMS = readFileSync(join(import.meta.dirname, '../../testdata/vision-two-rooms.mapbuilder'), 'utf8')

/** The two-room map with a trap zone in the west room. */
export function recordMap(): string {
  const data = JSON.parse(TWO_ROOMS) as SerializedMapData
  const layer = data.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!
  const zone = { id: 'zone-trap', name: 'zone-trap', childType: 'zone', visible: true, shape: { kind: 'rect', x: 6, y: 6, width: 3, height: 3 } }
  layer.children = [...(layer.children ?? []), zone as unknown as AnyChild]
  return JSON.stringify(data)
}

export const PREP: StoredScenePrep = {
  version: 2,
  triggers: [
    {
      id: 'trg-trap',
      name: 'Dart trap',
      when: { kind: 'enter-region', zoneId: 'zone-trap' },
      actions: [{ kind: 'show-text', text: 'A dart flies', toPlayers: true }],
      once: false,
      enabled: true,
    },
  ],
  notes: [],
}

export interface Seat {
  command(module: string, action: string, payload: unknown): void
  history(op: 'undo' | 'redo'): void
  mark(mark: Mark): void
  /** Resolves once the server has handled everything this seat sent before it. */
  sync(): Promise<void>
  /** Every error frame this seat was sent. */
  errors: string[]
  close(): Promise<void>
}

export async function connect(port: number, token: string): Promise<Seat> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`)
  const errors: string[] = []
  const waiting = new Map<number, () => void>()
  socket.on('message', (raw: Buffer) => {
    const msg = JSON.parse(raw.toString()) as ServerMessage
    if (msg.type === 'error') errors.push(`${msg.code}: ${msg.message}`)
    if (msg.type === 'pong') waiting.get(msg.t)?.()
  })
  await once(socket, 'open')
  const send = (msg: unknown) => socket.send(JSON.stringify(msg))
  let t = 0
  const seat: Seat = {
    command: (module, action, payload) => send({ type: 'command', module, action, payload, seq: 1 }),
    history: (op) => send({ type: 'history', op }),
    mark: (mark) => send({ type: 'mark', mark }),
    sync: () =>
      new Promise<void>((done) => {
        const id = ++t
        waiting.set(id, () => {
          waiting.delete(id)
          done()
        })
        send({ type: 'ping', t: id })
      }),
    errors,
    close: async () => {
      if (socket.readyState === WebSocket.CLOSED) return
      socket.close()
      await once(socket, 'close')
    },
  }
  send({ type: 'join', protocolVersion: PROTOCOL_VERSION })
  await seat.sync()
  return seat
}

async function api(server: RunningServer, method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

export interface Table {
  campaignId: string
  sessionId: string
  inviteCode: string
  dmToken: string
  playerToken: string
  dm: Seat
  player: Seat
  pc: string
  rat: string
}

const tokensOn = (server: RunningServer, campaignId: string, sceneId: string) =>
  Object.values((server.stores.moduleState.get(campaignId, 'tokens') as TokensState | undefined)?.byScene[sceneId] ?? {})

/** A campaign with three scenes, a table opened on the first, a DM and a player seated, the PC handed over, the table started. */
export async function startTable(server: RunningServer): Promise<Table> {
  const { stores } = server
  const campaignId = stores.campaigns.create('Record').id
  stores.identities.mint('rec-dm', campaignId, 'Ann', 'dm')
  for (const sceneId of [SCENE, SCENE_2, SCENE_3]) {
    stores.maps.insert(sceneId, campaignId, sceneId, recordMap())
    stores.scenes.create(sceneId, campaignId, sceneId, sceneId, JSON.stringify(PREP))
  }
  const dmToken = issueToken(server.config.secrets.hmacSecret, 'rec-dm', campaignId, 'dm')
  const opened = await api(server, 'POST', '/api/sessions', dmToken, { campaignId, sceneId: SCENE })
  if (opened.status !== 201) throw new Error(`open failed: ${JSON.stringify(opened.body)}`)
  const sessionId = opened.body.sessionId as string
  const inviteCode = opened.body.inviteCode as string
  const playerToken = (await api(server, 'POST', '/api/join', undefined, { code: inviteCode, name: 'Pim' })).body.token as string
  const dm = await connect(server.port, dmToken)
  const player = await connect(server.port, playerToken)

  dm.command('tokens', 'place', { sceneId: SCENE, name: 'Bram', kind: 'pc', x: 2.5, y: 5.5 })
  dm.command('tokens', 'place', { sceneId: SCENE, name: 'Rat', kind: 'monster', x: 4.5, y: 2.5, hp: { max: 10 } })
  dm.command('tokens', 'place', { sceneId: SCENE_3, name: 'Ghoul', x: 3.5, y: 3.5 })
  await dm.sync()
  const pc = tokensOn(server, campaignId, SCENE).find((t) => t.name === 'Bram')!.id
  const rat = tokensOn(server, campaignId, SCENE).find((t) => t.name === 'Rat')!.id
  const pim = server.sessions.seatsOf(sessionId).find((p) => p.name === 'Pim')!.identityId
  dm.command('tokens', 'assign', { sceneId: SCENE, id: pc, identityId: pim })
  dm.command('table', 'start', { on: true })
  // Wherever the start put the party, the drag below starts from the west room's door side.
  dm.command('tokens', 'move', { sceneId: SCENE, id: pc, x: 2.5, y: 5.5 })
  await dm.sync()
  return { campaignId, sessionId, inviteCode, dmToken, playerToken, dm, player, pc, rat }
}

/** The seats again after a restart, on the tokens they had. */
export async function reseat(server: RunningServer, t: Table): Promise<void> {
  t.dm = await connect(server.port, t.dmToken)
  t.player = await connect(server.port, t.playerToken)
}

/** The player's drag in `firstHalf`: one step a frame, east along the room, into the trap zone and out again. */
export const DRAG: readonly (readonly [number, number])[] = [
  [3.5, 5.5],
  [4.5, 5.5],
  [5.5, 5.5],
  [6.5, 5.5],
  [7.5, 5.5],
  [7.5, 6.5],
  [7.5, 7.5],
  [7.5, 8.5],
  [6.5, 8.5],
  [5.5, 8.5],
  [5.5, 7.5],
  [5.5, 6.5],
  [5.5, 5.5],
]

/** Fog, a drag through a trap, a door, rolls past the cap, a handout shown and dismissed, marks, undo and redo. */
export async function firstHalf(server: RunningServer, t: Table): Promise<void> {
  const { dm, player } = t
  dm.command('fog', 'set-on', { sceneId: SCENE, on: true })
  // Auto-explore switched on clears what the party sees now: the room the drag walks through.
  dm.command('fog', 'set-auto-explore', { sceneId: SCENE, autoExplore: true })
  await dm.sync()
  for (const [x, y] of DRAG) player.command('tokens', 'move', { sceneId: SCENE, id: t.pc, x, y })
  await player.sync()
  dm.command('doors', 'toggle', { sceneId: SCENE, id: 'door-mid' })
  await dm.sync()
  for (let i = 0; i < 205; i++) player.command('rolls', 'post', { source: 'manual', mode: 'public', characterName: 'Bram', formula: '1d20', total: (i % 20) + 1 })
  await player.sync()
  for (let i = 0; i < 5; i++) dm.command('rolls', 'post', { source: 'manual', mode: 'public', formula: '1d6', total: i + 1 })
  dm.command('story', 'handout-upsert', { id: 'h1', caption: 'Torn map', text: 'X marks the spot' })
  dm.command('story', 'show', { handoutId: 'h1' })
  await dm.sync()
  const shownAt = (server.stores.moduleState.get(t.campaignId, 'story') as StoryState).shown!.shownAt
  player.command('story', 'dismiss', { what: 'handout', shownAt })
  player.mark({ kind: 'ping', x: 5, y: 5 })
  await player.sync()
  dm.mark({ kind: 'ping', x: 3, y: 3 })
  dm.mark({ kind: 'template', shape: 'circle', origin: { x: 6, y: 6 }, size: 4 })
  dm.command('story', 'hide', {})
  dm.history('undo')
  dm.history('redo')
  await dm.sync()
}

/** A fight with damage and a round turn, a returning player, a scene switch, a scene deleted, the table closed. */
export async function secondHalf(server: RunningServer, t: Table): Promise<void> {
  const { dm } = t
  dm.command('initiative', 'start', {
    sceneId: SCENE,
    entries: [
      { name: 'Bram', kind: 'pc', tokenId: t.pc, initiative: 15 },
      { name: 'Rat', kind: 'npc', tokenId: t.rat, initiative: 9 },
    ],
  })
  dm.command('initiative', 'begin', {})
  dm.command('tokens', 'damage', { sceneId: SCENE, target: t.rat, amount: 3 })
  dm.command('initiative', 'next', {})
  dm.command('initiative', 'next', {})
  dm.history('undo')
  dm.history('redo')
  dm.command('initiative', 'end', {})
  await dm.sync()

  // The player drops out and comes back under the same name: their PC and their dismissal follow.
  await t.player.close()
  const back = await api(server, 'POST', '/api/join', undefined, { code: t.inviteCode, name: 'Pim' })
  t.playerToken = back.body.token as string
  t.player = await connect(server.port, t.playerToken)
  t.player.command('tokens', 'move', { sceneId: SCENE, id: t.pc, x: 4.5, y: 5.5 })
  await t.player.sync()

  dm.command('scenes', 'activate', { sceneId: SCENE_2 })
  dm.command('tokens', 'place', { sceneId: SCENE_2, name: 'Bat', x: 2.5, y: 2.5 })
  dm.mark({ kind: 'clear', id: '*templates' })
  await dm.sync()
  const deleted = await api(server, 'DELETE', `/api/scenes/${SCENE_3}`, t.dmToken)
  if (deleted.status !== 200) throw new Error(`delete failed: ${JSON.stringify(deleted.body)}`)
  await t.player.close()
  const closed = await api(server, 'DELETE', `/api/sessions/${t.sessionId}`, t.dmToken)
  if (closed.status !== 200) throw new Error(`close failed: ${JSON.stringify(closed.body)}`)
}
