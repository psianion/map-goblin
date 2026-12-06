// A measured kit's rock line at the table: it goes to a player with the rooms it edges, and the
// DM's copy, the file, keeps every one.

import { describe, expect, it } from 'vitest'
import { fogOnWith } from './fogOn.fixture'
import type { Room } from '@dnd/core/src/shared/types'
import type { DungeonLayer, RockLine, SerializedMapData } from '@dnd/core/src/store/types'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { mapDeltaFor, redactMapForViewer } from './redactMap'
import { createSceneMaps } from './sceneMap'

const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
]

const room = (id: string, x0: number, y0: number, x1: number, y1: number): Room => ({
  id,
  name: id,
  anchor: [(x0 + x1) / 2, (y0 + y1) / 2],
  boundary: rect(x0, y0, x1, y1),
  centroid: [(x0 + x1) / 2, (y0 + y1) / 2],
  area: (x1 - x0) * (y1 - y0),
  isPathway: false,
})

const line = (x0: number, x1: number): RockLine => ({
  edge: rect(x0, 0, x1, 10),
  closed: true,
  runs: [[[x0, 0.2], [x1, -0.2], [x1, 10], [x0, 10], [x0, 0.2]]],
})

const SCENE = 'scene-rock'

function scene(rockLines: RockLine[] = [line(0, 10), line(30, 40)]) {
  const layer = {
    id: 'layer-1',
    name: 'Caves',
    type: 'dungeon',
    levelId: 'level-1',
    visible: true,
    locked: false,
    opacity: 1,
    children: [],
    standaloneWalls: [],
    mergedFloor: [rect(0, 0, 10, 10), rect(30, 0, 40, 10)],
    style: {},
    sublayerVisibility: { floor: true, grid: true, walls: true },
    rooms: [room('hall', 0, 0, 10, 10), room('vault', 30, 0, 40, 10)],
    rockLines,
  } as unknown as DungeonLayer
  const data: SerializedMapData = {
    version: '3.1',
    mapSettings: { name: 'Caves' } as SerializedMapData['mapSettings'],
    grid: { visible: true, snapDivision: 1, style: 'clean' } as SerializedMapData['grid'],
    layers: [layer],
    customImages: {},
  }
  const stores = createStores(openDb(':memory:'))
  const campaign = stores.campaigns.create('Caves')
  stores.maps.insert(SCENE, campaign.id, 'Caves', JSON.stringify(data))
  stores.scenes.create(SCENE, campaign.id, SCENE, 'Caves')
  return createSceneMaps(stores).sceneMapOf(SCENE)!
}


describe('rock lines on the player’s copy of the map', () => {
  it('sends a player only the line of the room they hold, and keeps both on the DM’s', () => {
    const s = scene()
    const player = redactMapForViewer(s, fogOnWith(s, ['hall']), {}).layers[0] as DungeonLayer
    expect(player.rockLines).toEqual([line(0, 10)])
    expect((s.data.layers[0] as DungeonLayer).rockLines).toEqual([line(0, 10), line(30, 40)])
  })

  it('hands a reveal the lines of every room the seat now holds', () => {
    const delta = mapDeltaFor(scene(), SCENE, ['vault'], {}, new Set(['hall', 'vault']))
    expect(delta.layers[0].rockLines).toEqual([line(0, 10), line(30, 40)])
  })

  it('sends the open line of one stretch of a ring drawn edge by edge by the same rule: with the room it edges, never to a seat without it', () => {
    const stretch: RockLine = { edge: [[0, 10], [10, 10]], closed: false, runs: [[[0, 10.2], [10, 10.2]]] }
    const s = scene([stretch, line(30, 40)])
    expect((redactMapForViewer(s, fogOnWith(s, ['hall']), {}).layers[0] as DungeonLayer).rockLines).toEqual([stretch])
    expect((redactMapForViewer(s, fogOnWith(s, ['vault']), {}).layers[0] as DungeonLayer).rockLines).toEqual([line(30, 40)])
  })
})
