// The players' cut (replay-editor plan §4.5): a night that holds one of every secret, each with a
// marker word of its own, cut for the link. No marker may be anywhere in it, and played to its end
// it stands on the table a player with no token would have.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DungeonLayer, SerializedMapData } from '@dnd/core/src/store/types'
import type { DoorsState } from '@dnd/mechanics/doors'
import type { FogState } from '@dnd/mechanics/fog'
import type { InitiativeState } from '@dnd/mechanics/initiative'
import type { PinsState } from '@dnd/mechanics/pins'
import { replayModules, type OpenBody } from '@dnd/mechanics/record'
import type { Beat, BeatRow } from '@dnd/mechanics/record/beats'
import { NO_EDITS, type SittingEdits } from '@dnd/mechanics/record/edits'
import type { SoundState } from '@dnd/mechanics/sound'
import type { StoryState } from '@dnd/mechanics/story'
import type { TokensState } from '@dnd/mechanics/tokens'
import type { TriggersState } from '@dnd/mechanics/triggers'
import { SCENE, SCENE_2, connect, recordMap, startTable, type Seat, type Table } from '../scripts/record-script'
import { startServer, type RunningServer } from './index'
import { playersCut, type PlayersCut } from './modules/playersCut'
import { recordBeats } from './modules/recordBeats'

/** Everything the night hides, by the word that would give it away. */
const SECRETS = {
  'a room nobody entered': 'zqroom',
  'a prop in it': 'zqprop',
  'a layer and a group name': 'zqlayer',
  "the DM's note on the map": 'zqnote',
  'the trap zone': 'zqzone',
  'the trap itself': 'zqtrap',
  'a secret door nobody found': 'zqdoor',
  'a hidden token': 'zqhidden',
  'a token under fog': 'zqfogged',
  'a type in the library': 'zqtype',
  "a monster's hit points": '7313',
  "a monster's armour class": '"ac":',
  'a roll behind the screen': 'zqscreen',
  "a player's roll to the DM": 'zqwhisper',
  'a call one player was asked': 'zqcall',
  "the DM's roll table": 'zqtable',
  "the DM's pin": 'zqpin',
  'a handout never sent': 'zqunsent',
  'a handout the DM keeps': 'zqkept',
  'its back': 'zqback',
  'a handout for one player': 'zqforone',
  'a scene never opened': SCENE_2,
  'a token on it': 'zqthere',
  'a roll of an earlier night': 'zqearlier',
  "a player's own name": 'Pim',
  "another player's": 'Quill',
  "the DM's own name": 'Ann',
}

/** The two rooms with the map's own secrets in them. The party starts in the west one. */
function secretMap(): string {
  const map = JSON.parse(recordMap().replaceAll('East Vault', 'zqroom')) as SerializedMapData
  const layer = map.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!
  const all = layer as unknown as { name: string; groups: unknown[]; children: Record<string, unknown>[] }
  all.name = 'zqlayer'
  all.groups = [{ id: 'g', name: 'zqlayer pieces' }]

  for (const child of all.children) {
    if (child.id === 'zone-trap') child.name = 'zqzone'
    if (child.id === 'door-secret-east') child.name = 'zqdoor'
  }
  const secret = all.children.find((c) => c.id === 'door-secret-east')!
  const at = (x: number, y: number) => ({ visible: true, position: { x, y }, rotation: 0, scale: 1 })
  all.children.push(
    { ...secret, id: 'door-found', name: 'Behind the bookcase', position: [11, 1.5], state: 'closed' },
    { id: 'note', name: 'zqnote', childType: 'text', text: 'zqnote: the floor gives way', fontSize: 1, ...at(3, 3) },
    { id: 'prop', name: 'zqprop', childType: 'asset', assetId: 'zqprop', ...at(18, 5) },
  )
  ;(map as { prep?: unknown }).prep = {
    version: 2,
    triggers: [
      {
        id: 'zqtrap',
        name: 'zqtrap',
        when: { kind: 'enter-region', zoneId: 'zone-trap' },
        actions: [{ kind: 'show-text', text: 'zqtrap goes off', toPlayers: false }, { kind: 'show-text', text: 'The floor creaks.', toPlayers: true }],
        once: false,
        enabled: true,
      },
    ],
    notes: [],
  }
  return JSON.stringify(map)
}

const tokens = (server: RunningServer, t: Table, scene = SCENE) => Object.values((server.stores.moduleState.get(t.campaignId, 'tokens') as TokensState).byScene[scene] ?? {})
const idOf = (server: RunningServer, t: Table, name: string) => tokens(server, t).find((x) => x.name === name)!.id

let server: RunningServer
let t: Table
/** A second player at the table, so what one of them was sent is not what everyone was. */
let other: Seat
let rows: BeatRow[]
let beats: Beat[]
let sitting: { firstSeq: number; lastSeq: number }
let whole: PlayersCut
const cutWith = async (edits: SittingEdits) => (await playersCut({ stores: server.stores, campaignId: t.campaignId, rows, beats, sitting, edits }))!
const beatOf = (kind: Beat['kind'], text = '') => beats.find((b) => b.kind === kind && b.seq[0] >= sitting.firstSeq && b.text.includes(text))!

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'game-server-cut-'))
  process.env.GAME_SERVER_DATA = dir
  server = await startServer({ port: 0, trustedPort: 0, heartbeatMs: 60_000, dbPath: join(dir, 'cut.db'), mirrorRoot: null })
  t = await startTable(server)
  const { dm, player } = t
  const pim = server.sessions.seatsOf(t.sessionId).find((p) => p.name === 'Pim')!.identityId
  const api = (method: string, path: string, body: string) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { authorization: `Bearer ${t.dmToken}` }, body })
  const joined = (await (await api('POST', '/api/join', JSON.stringify({ code: t.inviteCode, name: 'Quill' }))).json()) as { token: string }
  other = await connect(server.port, joined.token)

  // ── The night before, and the DM's setup back in the lobby.
  dm.command('rolls', 'post', { source: 'manual', mode: 'public', title: 'zqearlier', formula: '1d20', total: 3 })
  dm.command('table', 'start', { on: false })
  await dm.sync()
  expect((await api('PUT', `/api/scenes/${SCENE}/publish`, secretMap())).status).toBe(200)

  dm.command('fog', 'set-on', { sceneId: SCENE, on: true })
  dm.command('fog', 'set-auto-explore', { sceneId: SCENE, autoExplore: true })
  dm.command('tokens', 'library-upsert', { name: 'zqtype', kind: 'monster' })
  dm.command('tokens', 'place', { sceneId: SCENE, name: 'zqhidden', kind: 'monster', x: 5.5, y: 2.5, hidden: true })
  dm.command('tokens', 'place', { sceneId: SCENE, name: 'zqfogged', kind: 'monster', x: 18.5, y: 5.5 })
  dm.command('tokens', 'place', { sceneId: SCENE, name: 'Mimic', kind: 'monster', x: 8.5, y: 2.5, hp: { max: 7313 }, ac: 17 })
  dm.command('tokens', 'place', { sceneId: SCENE_2, name: 'zqthere', x: 2.5, y: 2.5 })
  dm.command('pins', 'add', { sceneId: SCENE, x: 2, y: 2, text: 'zqpin', dmOnly: true })
  dm.command('pins', 'add', { sceneId: SCENE, x: 3, y: 2, text: 'Camp here', dmOnly: false })
  dm.command('story', 'handout-upsert', { id: 'h-unsent', caption: 'zqunsent', text: 'zqunsent' })
  dm.command('story', 'handout-upsert', { id: 'h-kept', caption: 'zqkept', text: 'zqkept', gmOnly: true })
  dm.command('story', 'handout-upsert', { id: 'h-one', caption: 'zqforone', text: 'zqforone' })
  dm.command('story', 'handout-upsert', { id: 'h-all', caption: 'The torn letter', text: 'Come at once.', assetId: 'letter', back: { assetId: 'zqback', gmOnly: true } })
  dm.command('rolls', 'table-upsert', { name: 'zqtable', die: '1d4', rows: [{ range: [1, 4], text: 'zqtable' }] })
  dm.command('sound', 'place', { sceneId: SCENE, soundId: 'cave-drip', x: 18, y: 5, volume: 1, range: 6, throughWalls: false })
  await dm.sync()
  server.journal.flush()
  const firstSeq = server.stores.journal.nextSeq(t.sessionId)

  // ── The night.
  dm.command('table', 'start', { on: true })
  dm.command('tokens', 'move', { sceneId: SCENE, id: t.pc, x: 2.5, y: 5.5 })
  await dm.sync()
  for (const x of [3.5, 4.5, 5.5]) player.command('tokens', 'move', { sceneId: SCENE, id: t.pc, x, y: 5.5 })
  // Into the trap and out of it.
  player.command('tokens', 'move', { sceneId: SCENE, id: t.pc, x: 6.5, y: 6.5 })
  player.command('tokens', 'move', { sceneId: SCENE, id: t.pc, x: 5.5, y: 5.5 })
  await player.sync()
  for (const name of ['zqhidden', 'zqfogged', 'Mimic']) {
    const token = tokens(server, t).find((x) => x.name === name)!
    dm.command('tokens', 'move', { sceneId: SCENE, id: token.id, x: token.x, y: token.y + 1 })
  }
  dm.command('tokens', 'damage', { sceneId: SCENE, target: idOf(server, t, 'Mimic'), amount: 3 })
  dm.command('rolls', 'post', { source: 'manual', mode: 'gmonly', title: 'zqscreen', formula: '1d20', total: 17 })
  player.command('rolls', 'post', { source: 'manual', mode: 'dm', title: 'zqwhisper', formula: '1d20', total: 4 })
  await player.sync()
  // The night can start on this one: its line is told from the rows before it by its time.
  await new Promise((done) => setTimeout(done, 5))
  player.command('rolls', 'post', { source: 'manual', mode: 'public', title: 'Stealth', formula: '1d20', total: 12 })
  await player.sync()
  const call = async (label: string, targets: 'all' | string[], shared: boolean) => {
    dm.command('rolls', 'request', { label, targets })
    await dm.sync()
    const req = (server.stores.moduleState.get(t.campaignId, 'rolls') as { requests: { id: string; label: string }[] }).requests.find((r) => r.label === label)!
    player.command('rolls', 'roll-result', { requestId: req.id, total: 21, formula: '1d20+3' })
    await player.sync()
    if (shared) dm.command('rolls', 'share-request', { requestId: req.id })
    await dm.sync()
  }
  await call('Perception check', 'all', true)
  await call('zqcall', [pim], false)
  dm.command('doors', 'reveal-secret', { sceneId: SCENE, id: 'door-found' })
  dm.command('story', 'show', { handoutId: 'h-one', audience: [pim] })
  dm.command('story', 'show', { handoutId: 'h-all' })
  dm.mark({ kind: 'ping', x: 3, y: 3 })
  dm.command('initiative', 'start', {
    sceneId: SCENE,
    entries: [
      { name: 'Bram', kind: 'pc', tokenId: t.pc, initiative: 15 },
      { name: 'zqhidden', kind: 'npc', tokenId: idOf(server, t, 'zqhidden'), initiative: 12 },
      { name: 'Mimic', kind: 'npc', tokenId: idOf(server, t, 'Mimic'), initiative: 9, hp: { current: 7313, max: 7313 } },
    ],
  })
  await dm.sync()
  expect([...dm.errors, ...player.errors]).toEqual([])

  server.journal.flush()
  rows = server.stores.journal.rows(t.sessionId).map((r) => ({ seq: r.seq, at: r.at, kind: r.kind, seat: r.seat, sceneId: r.scene_id, body: JSON.parse(r.body) as unknown }))
  beats = recordBeats(server.stores, t.sessionId, rows)
  sitting = { firstSeq, lastSeq: rows.at(-1)!.seq }
  whole = await cutWith(NO_EDITS)
}, 60_000)

afterAll(async () => {
  await t?.dm.close()
  await t?.player.close()
  await other?.close()
  await server?.close()
})

describe('the leak test', () => {
  it.each(Object.entries(SECRETS))('the record holds %s and the cut does not', (_what, word) => {
    const record = JSON.stringify(rows) + server.stores.maps.get(server.stores.scenes.get(SCENE)!.map_id)!.data
    expect(record).toContain(word)
    expect(JSON.stringify(whole)).not.toContain(word)
  })

  it('names nobody: no identity of the record is in it', () => {
    const text = JSON.stringify(whole)
    const ids = [...server.sessions.seatsOf(t.sessionId).map((p) => p.identityId), t.campaignId, t.sessionId]
    for (const id of ids) expect(text).not.toContain(id)
  })

  it('calls a player by their character', () => {
    const { players } = whole.replay.rows[0]!.body as OpenBody
    expect(players.map((p) => p.name).sort()).toEqual(['A player', 'Bram', 'The DM'])
  })

  it('still tells what everybody was sent', () => {
    const text = whole.replay.beats.map((b) => b.text)
    expect(text).toContain('Bram rolled Stealth: 12.')
    expect(text).toContain('Perception: Bram 21.')
    expect(text).toContain('The DM handed over the torn letter.')
    expect(text).toContain('The DM found a hidden door.')
    expect(text).toContain('The floor creaks.')
    expect(text).toContain('A fight broke out: Bram and Mimic.')
    expect(whole.replay.beats.some((b) => b.secret)).toBe(false)
    expect(whole.replay.beats.filter((b) => b.kind === 'walk').length).toBeGreaterThanOrEqual(2)
    const [map] = Object.values(whole.maps)
    expect(Object.keys(whole.maps)).toHaveLength(1)
    const layer = map!.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!
    expect(layer.rooms!.filter((r) => !r.standIn).map((r) => r.name)).toEqual(['West Hall'])
    expect(layer.children.map((c) => c.id)).toContain('door-found')
  })
})

describe('the table at the end of the cut', () => {
  it('is the one a player with no token has', () => {
    const modules = replayModules(whole.replay.rows.map((r) => ({ kind: r.kind, body: JSON.stringify(r.body) })))
    const live = server.sessions.viewSnapshot(t.sessionId, { role: 'player', identityId: 'nobody' })!.modules
    const of = <S>(from: Record<string, unknown>, name: string) => from[name] as S
    const places = (s: TokensState) => Object.values(s.byScene[SCENE]!).map((x) => [x.id, x.name, x.x, x.y, x.hp]).sort()
    expect(places(of(modules, 'tokens'))).toEqual(places(of(live, 'tokens')))
    expect(places(of(modules, 'tokens')).length).toBe(3)
    expect(of<DoorsState>(modules, 'doors').byScene[SCENE]).toEqual(of<DoorsState>(live, 'doors').byScene[SCENE])
    const fog = (from: Record<string, unknown>) => of<FogState>(from, 'fog').byScene[SCENE]!
    expect(fog(modules).cleared).toEqual(fog(live).cleared)
    expect(fog(modules).on).toBe(true)
    expect(of<PinsState>(modules, 'pins').byScene[SCENE]).toEqual(of<PinsState>(live, 'pins').byScene[SCENE])
    const order = (from: Record<string, unknown>) => {
      const { status, round, turn, entries } = of<InitiativeState>(from, 'initiative')
      return { status, round, turn, entries: entries.map((e) => [e.key, e.name, e.tokenId]) }
    }
    expect(order(modules)).toEqual(order(live))
    const shown = (from: Record<string, unknown>) => of<StoryState>(from, 'story').shown
    expect(shown(modules)).toEqual(shown(live))
    const lights = (from: Record<string, unknown>) => of<TriggersState>(from, 'triggers').byScene[SCENE]!.lightEdits
    expect(lights(modules)).toEqual(lights(live))
    // Every player is sent where a placed sound sits; the link leaves out one on ground they never had.
    expect(of<SoundState>(live, 'sound').byScene[SCENE]).toHaveLength(1)
    expect(of<SoundState>(modules, 'sound').byScene[SCENE]).toEqual([])
    expect(Object.keys(modules).sort()).toEqual(['doors', 'fog', 'initiative', 'pins', 'sound', 'story', 'table', 'tokens', 'triggers'])
  })
})

describe("the DM's edits on the cut", () => {
  it('go to the same moments, count the words that have none, and take hidden cards and pings out of it', async () => {
    const walk = beatOf('walk')
    const secret = beatOf('roll', 'zqscreen')
    const { replay, unmatched } = await cutWith({
      title: 'Into the vault',
      beats: {
        [walk.id]: { text: 'Bram creeps along the wall.' },
        [secret.id]: { text: 'zqwritten', chapter: 'zqwritten' },
        [beatOf('handout', 'letter').id]: { hidden: true },
        [beatOf('ping').id]: { hidden: true },
      },
      cards: [{ id: 'card-a', afterSeq: secret.seq[1], after: secret.id, text: 'Nobody has lived here for years.' }],
    })
    expect(replay.title).toBe('Into the vault')
    expect(unmatched).toBe(2)
    const text = JSON.stringify(replay)
    expect(text).not.toContain('zqwritten')
    expect(text).not.toContain('Come at once.')
    expect(text).toContain('Bram creeps along the wall.')
    expect(replay.rows.some((r) => r.kind === 'mark')).toBe(false)
    const card = replay.beats.find((b) => b.kind === 'card')!
    expect(replay.rows.map((r) => r.seq)).toContain(card.seq[0])
  })

  it('cut the ends off for good: what was before the new start is not in it', async () => {
    const start = beatOf('roll', 'Stealth').seq[0]
    const { replay } = await cutWith({ ...NO_EDITS, trim: { firstSeq: start } })
    expect(replay.rows[0]).toMatchObject({ seq: start - 1, kind: 'open' })
    expect(replay.beats.slice(0, 2)).toMatchObject([{ kind: 'sitting' }, { text: 'Bram rolled Stealth: 12.' }])
    expect(JSON.stringify(replay)).not.toContain('The floor creaks.')
    expect(replay.beats.map((b) => b.text)).toContain('Perception: Bram 21.')
  })
})
