// The fog rework on real maps: the cleared record per level, the brush's floor rule, and (as
// the rules move over) sight, what a player is sent and where they may move.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Viewer } from '@dnd/mechanics/contract'
import { doorsModule } from '@dnd/mechanics/doors'
import { fogModule, getCell, type FogState, type SceneFog } from '@dnd/mechanics/fog'
import { tokensModule, type Token, type TokensState } from '@dnd/mechanics/tokens'
import { triggersModule } from '@dnd/mechanics/triggers'
import type { AnyChild } from '@dnd/core/src/shared/types'
import type { DungeonLayer, SerializedMapData } from '@dnd/core/src/store/types'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { ModuleRegistry } from '../modules/registry'
import { createTriggerDeps } from '../triggers/prepResolver'
import { autoExplore } from './autoExplore'
import { roomCells } from './fogOn.fixture'
import { ensureClipperReady } from './clipperBoot'
import { createVision } from './vision'
import { blockersOn } from './redactMap'

beforeAll(async () => {
  expect(await ensureClipperReady()).toBe(true)
}, 30_000)

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '../../../testdata', name), 'utf8')
const TWO_LEVELS = fixture('two-levels.ggvtt')
const TWO_ROOMS = fixture('vision-two-rooms.mapbuilder')
const OUTDOOR_CAVE = fixture('outdoor-cave.ggvtt')

/** A map with extra children on its first dungeon layer. */
function withChildren(map: string, children: AnyChild[]): string {
  const data = JSON.parse(map) as SerializedMapData
  const layer = data.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!
  layer.children = [...(layer.children ?? []), ...children]
  return JSON.stringify(data)
}

const DM: Viewer = { role: 'dm', identityId: 'dm-1' }
const ROSTER = [
  { identityId: 'dm-1', name: 'Ayla', role: 'dm' as const, connected: true },
  { identityId: 'p-1', name: 'Pim', role: 'player' as const, connected: true },
]

/** A table on one map, wired the way index.ts wires the fog, tokens and doors modules. */
function table(map: string, scene = 'scene-1') {
  const stores = createStores(openDb(':memory:'))
  const campaign = stores.campaigns.create('Fog')
  stores.maps.insert(scene, campaign.id, 'Map', map)
  stores.scenes.create(scene, campaign.id, scene, 'Map')
  const vision = createVision(stores)
  const registry = new ModuleRegistry(stores.moduleState, autoExplore(vision))
  registry.register(tokensModule(vision.visionOf, vision.levelFilterOf))
  registry.register(fogModule(vision.frameOf, vision.levelsOf, vision.floorOnOf))
  registry.register(doorsModule(vision.doorsOf, vision.playerDoors))
  registry.register(triggersModule(createTriggerDeps(stores, vision.sceneMapOf)))
  const run = (module: string, action: string, payload: object, sender: Viewer = DM) =>
    registry.dispatch(module, action, { sceneId: scene, ...payload }, {
      campaignId: campaign.id,
      sessionId: 's-1',
      activeSceneId: scene,
      sender,
      players: ROSTER,
      broadcast: () => {},
    })
  const fog = (): SceneFog => (stores.moduleState.get(campaign.id, 'fog') as FogState | undefined)?.byScene[scene] ?? {}
  const tokens = (): Token[] => Object.values((stores.moduleState.get(campaign.id, 'tokens') as TokensState | undefined)?.byScene[scene] ?? {})
  const cleared = (levelId: string, x: number, y: number): boolean => {
    const mask = fog().cleared?.[levelId]
    return !!mask && getCell(mask, Math.floor(x - mask.minX), Math.floor(y - mask.minY))
  }
  return { stores, campaign, vision, registry, run, fog, tokens, cleared, scene }
}

describe('the brush on the two-level map', () => {
  it('clears the named level only, over ground both levels share (row 3)', () => {
    const t = table(TWO_LEVELS)
    // (9, 6) is inside both the cellar and the loft.
    expect(t.run('fog', 'region-set', { levelId: 'lvl-low', op: 'clear', cells: [[9, 6], [4, 6]] })).toBeNull()
    expect(t.cleared('lvl-low', 9.5, 6.5)).toBe(true)
    expect(t.cleared('lvl-low', 4.5, 6.5)).toBe(true)
    expect(t.fog().cleared?.['lvl-high']).toBeUndefined()
  })

  it('opens only the floor of the level it paints, plus the band beside it (row 4)', () => {
    const t = table(TWO_LEVELS)
    // x 14 is loft floor only; x 12 is the cellar's one-cell band; x 18 is nobody's floor.
    expect(t.run('fog', 'region-set', { levelId: 'lvl-low', op: 'clear', cells: [[14, 6], [12, 6], [18, 6]] })).toBeNull()
    expect(t.cleared('lvl-low', 14.5, 6.5)).toBe(false)
    expect(t.cleared('lvl-low', 12.5, 6.5)).toBe(true)
    expect(t.cleared('lvl-low', 18.5, 6.5)).toBe(false)
    expect(t.run('fog', 'region-set', { levelId: 'lvl-high', op: 'clear', cells: [[14, 6]] })).toBeNull()
    expect(t.cleared('lvl-high', 14.5, 6.5)).toBe(true)
  })

  it('knows the map’s levels', () => {
    const t = table(TWO_LEVELS)
    expect(t.vision.levelsOf(t.campaign.id, t.scene)).toEqual(['lvl-low', 'lvl-high'])
    expect(t.run('fog', 'region-set', { levelId: 'lvl-attic', op: 'clear', cells: [] })).toMatchObject({ code: 'invalid-command' })
  })

  it('names the one level of a map stored before levels the same way on every read', () => {
    const t = table(TWO_ROOMS)
    expect(t.vision.levelsOf(t.campaign.id, t.scene)).toEqual(['level-1'])
    t.vision.invalidateScene(t.scene)
    expect(t.vision.levelsOf(t.campaign.id, t.scene)).toEqual(['level-1'])
    expect(t.vision.sceneMapOf(t.scene)!.data.layers.every((l) => l.levelId === 'level-1')).toBe(true)
  })
})

/** The DM places a PC (an eye whether or not anyone claims it) and returns its id. */
function placePc(t: ReturnType<typeof table>, x: number, y: number, over: Partial<Token> = {}): string {
  const before = new Set(t.tokens().map((tk) => tk.id))
  expect(t.run('tokens', 'place', { name: 'Bram', kind: 'pc', x, y, ...over })).toBeNull()
  return t.tokens().find((tk) => !before.has(tk.id))!.id
}

/** The one level of a single-level map. */
const onlyLevel = (t: ReturnType<typeof table>): string => t.vision.levelsOf(t.campaign.id, t.scene)[0]

describe('Auto-explore (rows 7, 8, 10, 16)', () => {
  it('7: a moved PC clears what it sees; the wall and a closed door block; opening the door clears beyond it', () => {
    const t = table(TWO_ROOMS)
    const level = onlyLevel(t)
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    const id = placePc(t, 2.5, 5.5)
    expect(t.cleared(level, 2.5, 5.5)).toBe(true)
    expect(t.run('tokens', 'move', { id, x: 5.5, y: 5.5 })).toBeNull()
    expect(t.cleared(level, 9.5, 8.5)).toBe(true)
    // East of the wall, through the shut door: nothing.
    expect(t.cleared(level, 14.5, 5.5)).toBe(false)
    expect(t.cleared(level, 14.5, 1.5)).toBe(false)
    expect(t.run('doors', 'toggle', { id: 'door-mid' })).toBeNull()
    expect(t.cleared(level, 14.5, 5.5)).toBe(true)
    // …and it stays cleared once the door shuts again.
    expect(t.run('doors', 'toggle', { id: 'door-mid' })).toBeNull()
    expect(t.cleared(level, 14.5, 5.5)).toBe(true)
  })

  it('8: a token with range 6 clears to 6 cells and no further; an unset range clears to 12', () => {
    const six = table(OUTDOOR_CAVE)
    expect(six.run('fog', 'set-on', { on: true })).toBeNull()
    placePc(six, 5.5, 16.5, { sight: { range: 6, angle: 360, visionMode: 'normal' } })
    expect(six.cleared('lvl-1', 10.5, 16.5)).toBe(true)
    expect(six.cleared('lvl-1', 12.5, 16.5)).toBe(false)

    const twelve = table(OUTDOOR_CAVE)
    expect(twelve.run('fog', 'set-on', { on: true })).toBeNull()
    placePc(twelve, 5.5, 16.5)
    expect(twelve.cleared('lvl-1', 16.5, 16.5)).toBe(true)
    expect(twelve.cleared('lvl-1', 18.5, 16.5)).toBe(false)
  })

  it('8: a carried torch does not carry sight past the token’s own range', () => {
    const t = table(OUTDOOR_CAVE)
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    placePc(t, 5.5, 16.5, {
      sight: { range: 2, angle: 360, visionMode: 'normal' },
      light: { dim: 8, bright: 4, color: '#ffbb66', angle: 360 } as Token['light'],
    })
    expect(t.cleared('lvl-1', 6.5, 16.5)).toBe(true)
    expect(t.cleared('lvl-1', 9.5, 16.5)).toBe(false)
  })

  it('10: with Auto-explore off, or fog off, moving a PC clears nothing', () => {
    const off = table(TWO_ROOMS)
    expect(off.run('fog', 'set-on', { on: true })).toBeNull()
    expect(off.run('fog', 'set-auto-explore', { autoExplore: false })).toBeNull()
    const id = placePc(off, 5.5, 5.5)
    expect(off.run('tokens', 'move', { id, x: 6.5, y: 5.5 })).toBeNull()
    expect(off.fog().cleared).toBeUndefined()
    // Switching it back on clears what the party sees now, with no step needed.
    expect(off.run('fog', 'set-auto-explore', { autoExplore: true })).toBeNull()
    expect(off.cleared(onlyLevel(off), 6.5, 5.5)).toBe(true)

    const unfogged = table(TWO_ROOMS)
    placePc(unfogged, 5.5, 5.5)
    expect(unfogged.fog().cleared).toBeUndefined()
  })

  it('16: never clears an explore-lock zone, which the brush still can', () => {
    const zone = {
      id: 'zone-lock',
      name: 'Sealed alcove',
      childType: 'zone',
      visible: true,
      shape: { kind: 'rect', x: 7, y: 7, width: 3, height: 3 },
      blocksAutoExplore: true,
    } as AnyChild
    const t = table(withChildren(TWO_ROOMS, [zone]))
    const level = onlyLevel(t)
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    placePc(t, 3.5, 3.5)
    expect(t.cleared(level, 5.5, 5.5)).toBe(true)
    expect(t.cleared(level, 8.5, 8.5)).toBe(false)
    const frame = t.vision.frameOf(t.campaign.id, t.scene)!
    const cell = [Math.floor(8.5 - frame.minX), Math.floor(8.5 - frame.minY)]
    expect(t.run('fog', 'region-set', { levelId: level, op: 'clear', cells: [cell] })).toBeNull()
    expect(t.cleared(level, 8.5, 8.5)).toBe(true)
  })

  it('writes nothing when a step earns nothing new', () => {
    const t = table(TWO_ROOMS)
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    const id = placePc(t, 5.5, 5.5)
    const settled = t.fog()
    expect(t.vision.autoExplorePatch(t.scene)).toBeNull()
    expect(t.run('tokens', 'move', { id, x: 5.5, y: 5.5 })).toBeNull()
    expect(t.fog()).toEqual(settled)
  })

  it('clears each level from the eyes standing on it', () => {
    const t = table(TWO_LEVELS)
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    const id = placePc(t, 9.5, 6.5, { levelId: 'lvl-low' })
    expect(t.run('tokens', 'set-token-level', { id, levelId: 'lvl-high' })).toBeNull()
    expect(t.cleared('lvl-high', 14.5, 6.5)).toBe(true)
    // The cellar keeps only what the PC saw before it climbed.
    expect(t.cleared('lvl-low', 14.5, 6.5)).toBe(false)
  })

  it('clears a level from the PC brought to its spot', () => {
    const t = table(TWO_LEVELS)
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    placePc(t, 9.5, 6.5, { levelId: 'lvl-low' })
    expect(t.run('tokens', 'set-level-spot', { levelId: 'lvl-high', rect: { x0: 9, y0: 6, x1: 9, y1: 6 } })).toBeNull()
    expect(t.run('tokens', 'bring', { levelId: 'lvl-high' })).toBeNull()
    expect(t.tokens()[0]).toMatchObject({ x: 9.5, y: 6.5, levelId: 'lvl-high' })
    expect(t.cleared('lvl-high', 14.5, 6.5)).toBe(true)
  })
})

const P1: Viewer = { role: 'player', identityId: 'p-1' }

describe('what a player is sent and may do (rows 1, 2, 5, 11, 12)', () => {
  /** The two-room map with a trap zone and a DM-only label in the west room. */
  const dressed = () =>
    withChildren(TWO_ROOMS, [
      { id: 'zone-trap', name: 'Trap', childType: 'zone', visible: true, shape: { kind: 'rect', x: 2, y: 2, width: 2, height: 2 } } as AnyChild,
      { id: 'gm-note', name: 'gm-note', childType: 'text', visible: true, text: 'Trap here', position: { x: 3, y: 7 } } as unknown as AnyChild,
    ])
  const idsOf = (t: ReturnType<typeof table>): string[] => {
    const doc = t.vision.playerMap(t.scene)!
    return doc.layers.flatMap((l) => (l.type === 'dungeon' ? [...(l.rooms ?? []).filter((r) => !r.standIn).map((r) => r.id), ...(l.children ?? []).map((c) => c.id)] : []))
  }
  const tokensFor = (t: ReturnType<typeof table>, viewer: Viewer): string[] =>
    Object.values(
      (t.registry.redactModule('tokens', t.stores.moduleState.get(t.campaign.id, 'tokens'), viewer) as TokensState).byScene[t.scene] ?? {},
    )
      .map((tk) => tk.name)
      .sort()
  const westCells = (t: ReturnType<typeof table>) => roomCells(t.vision.sceneMapOf(t.scene)!, 'west')
  const place = (t: ReturnType<typeof table>, name: string, x: number, y: number, over: object = {}) => {
    expect(t.run('tokens', 'place', { name, x, y, ...over })).toBeNull()
    return t.tokens().find((tk) => tk.name === name)!.id
  }

  it('1: fog off sends the whole map and every unhidden token, and still withholds prep, zones, unmarked labels and unfound secret doors', () => {
    const t = table(dressed())
    place(t, 'Goblin', 15.5, 5.5)
    place(t, 'Lurker', 16.5, 5.5, { hidden: true })
    const ids = idsOf(t)
    expect(ids).toEqual(expect.arrayContaining(['west', 'east', 'floor-west', 'floor-east', 'door-mid']))
    expect(ids).not.toContain('zone-trap')
    expect(ids).not.toContain('gm-note')
    expect(ids).not.toContain('door-secret-east')
    expect(JSON.stringify(t.vision.playerMap(t.scene))).not.toContain('"prep"')
    expect(tokensFor(t, P1)).toEqual(['Goblin'])
  })

  it('2: fog on with nothing cleared sends no room and no token but the player’s own', () => {
    const t = table(dressed())
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    expect(t.run('fog', 'set-auto-explore', { autoExplore: false })).toBeNull()
    const mine = place(t, 'Bram', 5.5, 5.5)
    expect(t.run('tokens', 'assign', { id: mine, identityId: 'p-1' })).toBeNull()
    place(t, 'Goblin', 7.5, 5.5)
    expect(idsOf(t).filter((id) => id === 'west' || id === 'east')).toEqual([])
    expect(tokensFor(t, P1)).toEqual(['Bram'])
  })

  it('5: fogging a room’s last cleared cell stops it shipping', () => {
    const t = table(TWO_ROOMS)
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    const level = onlyLevel(t)
    expect(t.run('fog', 'region-set', { levelId: level, op: 'clear', cells: westCells(t) })).toBeNull()
    expect(idsOf(t)).toContain('west')
    expect(t.vision.keptRoomsOf(t.scene)).toEqual(new Set(['west']))
    const [last, ...rest] = westCells(t)
    expect(t.run('fog', 'region-set', { levelId: level, op: 'fog', cells: rest })).toBeNull()
    expect(idsOf(t)).toContain('west')
    expect(t.run('fog', 'region-set', { levelId: level, op: 'fog', cells: [last] })).toBeNull()
    expect(idsOf(t)).not.toContain('west')
    expect(t.vision.keptRoomsOf(t.scene)).toEqual(new Set())
  })

  it('11: a player moves onto cleared ground and not onto fogged ground; with fog off, anywhere walkable', () => {
    const t = table(TWO_ROOMS)
    const mine = place(t, 'Bram', 1.5, 5.5)
    expect(t.run('tokens', 'assign', { id: mine, identityId: 'p-1' })).toBeNull()
    // Fog off: across the room, no clearing needed.
    expect(t.run('tokens', 'move', { id: mine, x: 8.5, y: 8.5 }, P1)).toBeNull()

    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    expect(t.run('fog', 'set-auto-explore', { autoExplore: false })).toBeNull()
    const frame = t.vision.frameOf(t.campaign.id, t.scene)!
    const at = (x: number, y: number): [number, number] => [Math.floor(x - frame.minX), Math.floor(y - frame.minY)]
    expect(t.run('fog', 'region-set', { levelId: onlyLevel(t), op: 'clear', cells: [at(8.5, 8.5), at(8.5, 7.5), at(8.5, 6.5)] })).toBeNull()
    expect(t.run('tokens', 'move', { id: mine, x: 8.5, y: 6.5 }, P1)).toBeNull()
    expect(t.run('tokens', 'move', { id: mine, x: 2.5, y: 2.5 }, P1)).toMatchObject({ message: expect.stringMatching(/^room-unexplored/) })
    // The DM is fenced by none of it.
    expect(t.run('tokens', 'move', { id: mine, x: 2.5, y: 2.5 })).toBeNull()
  })

  it('12: a monster on a fogged cell is not sent, is sent once the cell is cleared, and stays sent after the party leaves', () => {
    const t = table(TWO_ROOMS)
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    const mine = place(t, 'Bram', 5.5, 5.5)
    expect(t.run('tokens', 'assign', { id: mine, identityId: 'p-1' })).toBeNull()
    place(t, 'Goblin', 15.5, 5.5)
    // Behind the shut door: nothing the party sees.
    expect(tokensFor(t, P1)).toEqual(['Bram'])
    expect(t.run('doors', 'toggle', { id: 'door-mid' })).toBeNull()
    expect(tokensFor(t, P1)).toEqual(['Bram', 'Goblin'])
    // The party steps back and the door shuts: the cleared ground stays the players'.
    expect(t.run('tokens', 'move', { id: mine, x: 1.5, y: 1.5 })).toBeNull()
    expect(t.run('doors', 'toggle', { id: 'door-mid' })).toBeNull()
    expect(tokensFor(t, P1)).toEqual(['Bram', 'Goblin'])
  })
})

describe('Auto-explore in the dark (pass 2, rows 1 to 5)', () => {
  /** Fog on and the scene at full darkness, with no light anywhere on the map. */
  const dark = (map: string = TWO_ROOMS) => {
    const t = table(map)
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    expect(t.run('triggers', 'set-darkness', { value: 1 })).toBeNull()
    return t
  }
  const sight = (range: number, visionMode: 'normal' | 'darkvision' = 'normal') => ({ sight: { range, angle: 360, visionMode } })

  it('1: a moved PC clears the ground in its line of sight out to its sight distance', () => {
    const t = dark()
    const level = onlyLevel(t)
    const id = placePc(t, 2.5, 5.5, sight(3))
    expect(t.run('tokens', 'move', { id, x: 4.5, y: 5.5 })).toBeNull()
    expect(t.cleared(level, 6.5, 5.5)).toBe(true)
    expect(t.cleared(level, 4.5, 3.5)).toBe(true)
    expect(t.cleared(level, 8.5, 5.5)).toBe(false)
  })

  it('2: a wall and a closed door still block what clears; opening the door clears beyond it', () => {
    const t = dark()
    const level = onlyLevel(t)
    placePc(t, 5.5, 5.5)
    expect(t.cleared(level, 9.5, 8.5)).toBe(true)
    expect(t.cleared(level, 14.5, 5.5)).toBe(false)
    expect(t.cleared(level, 14.5, 1.5)).toBe(false)
    expect(t.run('doors', 'toggle', { id: 'door-mid' })).toBeNull()
    expect(t.cleared(level, 14.5, 5.5)).toBe(true)
  })

  it('3: a token with normal vision and one with darkvision clear the same cells', () => {
    const normal = dark()
    placePc(normal, 5.5, 5.5, sight(4))
    const darkvision = dark()
    placePc(darkvision, 5.5, 5.5, sight(4, 'darkvision'))
    expect(normal.fog().cleared).toBeDefined()
    expect(darkvision.fog().cleared).toEqual(normal.fog().cleared)
  })

  it('4: an explore-lock zone is still never cleared by sight', () => {
    const zone = {
      id: 'zone-lock',
      name: 'Sealed alcove',
      childType: 'zone',
      visible: true,
      shape: { kind: 'rect', x: 7, y: 7, width: 3, height: 3 },
      blocksAutoExplore: true,
    } as AnyChild
    const t = dark(withChildren(TWO_ROOMS, [zone]))
    const level = onlyLevel(t)
    placePc(t, 3.5, 3.5)
    expect(t.cleared(level, 5.5, 5.5)).toBe(true)
    expect(t.cleared(level, 8.5, 8.5)).toBe(false)
  })

  it('5: a player’s move onto fogged ground is still refused; after a step the next cleared ground can be entered', () => {
    const refused = { message: expect.stringMatching(/^room-unexplored/) }
    const t = dark()
    const mine = placePc(t, 1.5, 5.5, sight(3))
    expect(t.run('tokens', 'assign', { id: mine, identityId: 'p-1' })).toBeNull()
    // Four cells off, past a sight of three: still fogged, so not yet a place to go.
    expect(t.run('tokens', 'move', { id: mine, x: 5.5, y: 5.5 }, P1)).toMatchObject(refused)
    expect(t.run('tokens', 'move', { id: mine, x: 3.5, y: 5.5 }, P1)).toBeNull()
    // The step cleared it in the dark: now it can be entered.
    expect(t.run('tokens', 'move', { id: mine, x: 5.5, y: 5.5 }, P1)).toBeNull()

    // With Auto-explore off nothing clears by sight, and the player is held where they stand.
    const off = dark()
    expect(off.run('fog', 'set-auto-explore', { autoExplore: false })).toBeNull()
    const held = placePc(off, 1.5, 5.5, sight(3))
    expect(off.run('tokens', 'assign', { id: held, identityId: 'p-1' })).toBeNull()
    expect(off.run('tokens', 'move', { id: held, x: 3.5, y: 5.5 }, P1)).toMatchObject(refused)
  })
})

describe('the ground under a prop that blocks light and sight', () => {
  /** A prop `width` by `height` about its centre, blocking or not. */
  const prop = (id: string, x: number, y: number, blocksLight: boolean, width = 1, height = 1): AnyChild =>
    ({
      id,
      name: id,
      childType: 'asset',
      visible: true,
      objectType: 'asset',
      assetId: `gg-demo:${id}`,
      position: { x, y },
      rotation: 0,
      scale: 1,
      width,
      height,
      tint: '#ffffff',
      flipX: false,
      flipY: false,
      ...(blocksLight ? { blocksLight: true } : {}),
    }) as AnyChild
  /** A couch over cells (4, 5) and (5, 5), in the middle of the west room. */
  const couch = (blocksLight: boolean) => prop('couch', 5, 5.5, blocksLight, 2, 1)
  const fogged = (map: string) => {
    const t = table(map)
    expect(t.run('fog', 'set-on', { on: true })).toBeNull()
    return t
  }
  const childIds = (t: ReturnType<typeof table>): string[] =>
    t.vision.playerMap(t.scene)!.layers.flatMap((l) => (l.type === 'dungeon' ? (l.children ?? []).map((c) => c.id) : []))

  it('clears every cell under it once sight shows it, and they stay cleared', () => {
    const t = fogged(withChildren(TWO_ROOMS, [couch(true)]))
    const level = onlyLevel(t)
    const id = placePc(t, 2.5, 5.5)
    expect(t.cleared(level, 4.5, 5.5)).toBe(true)
    expect(t.cleared(level, 5.5, 5.5)).toBe(true)
    expect(childIds(t)).toContain('couch')
    expect(t.run('tokens', 'move', { id, x: 1.5, y: 1.5 })).toBeNull()
    expect(t.cleared(level, 4.5, 5.5)).toBe(true)
    expect(t.cleared(level, 5.5, 5.5)).toBe(true)
  })

  it('leaves the ground behind it that sight does not reach', () => {
    const t = fogged(withChildren(TWO_ROOMS, [couch(true)]))
    const level = onlyLevel(t)
    placePc(t, 2.5, 5.5)
    // In the couch's shadow from the PC, one of them in the ring round it.
    expect(t.cleared(level, 6.5, 5.5)).toBe(false)
    expect(t.cleared(level, 7.5, 5.5)).toBe(false)
    // Beside the shadow, in plain sight.
    expect(t.cleared(level, 6.5, 2.5)).toBe(true)
  })

  it('does not uncover one sight never reaches, behind a wall and a shut door', () => {
    const t = fogged(withChildren(TWO_ROOMS, [prop('wardrobe', 16, 5.5, true, 2, 1)]))
    const level = onlyLevel(t)
    placePc(t, 5.5, 5.5)
    expect(t.cleared(level, 15.5, 5.5)).toBe(false)
    expect(t.cleared(level, 16.5, 5.5)).toBe(false)
    expect(childIds(t)).not.toContain('wardrobe')
  })

  it('does not open a shut room from a cell round it past the wall', () => {
    // Pinned just inside the east room, its box poking back over the walls to x 10.9: its ring
    // reaches the west room's column 9, which the PC sees.
    const t = fogged(withChildren(TWO_ROOMS, [prop('cabinet', 12.4, 3.5, true, 3, 1), prop('east-chest', 16.5, 2.5, false)]))
    const level = onlyLevel(t)
    placePc(t, 8.5, 3.5)
    expect(t.cleared(level, 9.5, 3.5)).toBe(true)
    for (const x of [10.5, 11.5, 12.5, 13.5]) expect(t.cleared(level, x, 3.5)).toBe(false)
    expect(t.vision.keptRoomsOf(t.scene)?.has('east')).toBe(false)
    expect(childIds(t)).not.toContain('cabinet')
    expect(childIds(t)).not.toContain('east-chest')
  })

  it('clears under one on open ground outside every room, and not the ground behind it', () => {
    // A boulder on the grass patch, over cells (8, 16) and (9, 16), in no room or walled floor.
    const t = fogged(withChildren(OUTDOOR_CAVE, [prop('boulder', 9, 16.5, true, 2, 1)]))
    placePc(t, 5.5, 16.5)
    // A cell of its ring, in plain sight.
    expect(t.cleared('lvl-1', 7.5, 16.5)).toBe(true)
    expect(t.cleared('lvl-1', 8.5, 16.5)).toBe(true)
    expect(t.cleared('lvl-1', 9.5, 16.5)).toBe(true)
    // In its shadow from the PC.
    expect(t.cleared('lvl-1', 11.5, 16.5)).toBe(false)
    expect(t.cleared('lvl-1', 12.5, 16.5)).toBe(false)
  })

  it('changes nothing for a prop that does not block, or a map with no props', () => {
    const bare = fogged(TWO_ROOMS)
    const plain = fogged(withChildren(TWO_ROOMS, [couch(false)]))
    placePc(bare, 2.5, 5.5)
    placePc(plain, 2.5, 5.5)
    for (const t of [bare, plain]) expect(blockersOn(t.vision.sceneMapOf(t.scene)!, onlyLevel(t))).toEqual([])
    expect(plain.fog().cleared).toEqual(bare.fog().cleared)
    // Sight passes over a prop that does not block.
    expect(plain.cleared(onlyLevel(plain), 7.5, 5.5)).toBe(true)
  })
})
