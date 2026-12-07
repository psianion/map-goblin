// Fog walls and prop shapes, Pass A — furniture (a prop standing in a room, or deep inside a
// walled floor) reaches a player only once a cleared cell lies under it. One cell of a room seen
// through its doorway no longer hands over everything standing in it. Stamped wall pieces and
// lights keep the room rules, and a prop no cell of which sight can ever clear keeps them too.

import { describe, expect, it } from 'vitest'
import { rebaseRegion, setCells, type SceneFog } from '@dnd/mechanics/fog'
import type { AnyChild, Room } from '@dnd/core/src/shared/types'
import type { DungeonLayer, SerializedMapData } from '@dnd/core/src/store/types'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { keptChildIds, redactMapForViewer } from './redactMap'
import { createSceneMaps, type SceneMap } from './sceneMap'

type Ring = [number, number][]

const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
]

/** The hall: a 10 by 10 floor, its room's face inset by half a wall band. */
const hall: Room = {
  id: 'hall',
  name: 'Hall',
  anchor: [5, 5],
  boundary: rect(0.25, 0.25, 9.75, 9.75),
  centroid: [5, 5],
  area: 90.25,
  isPathway: false,
}

const prop = (id: string, x: number, y: number, width = 1, height = 1, rotation = 0): AnyChild =>
  ({
    id,
    name: id,
    childType: 'asset',
    visible: true,
    objectType: 'asset',
    assetId: `gg-demo:${id}`,
    position: { x, y },
    rotation,
    scale: 1,
    width,
    height,
    tint: '#ffffff',
    flipX: false,
    flipY: false,
  }) as AnyChild

/** A lamp's light, glued to the chest. */
const lamp = {
  id: 'chest-lamp',
  name: 'Lamp',
  childType: 'light',
  visible: true,
  color: '#ffb561',
  radius: 4,
  featherRadius: 2,
  intensity: 0.9,
  falloff: 'quadratic',
  position: { x: 7.5, y: 7.5 },
  attachedTo: 'chest',
} as AnyChild

const SCENE = 'scene-furniture'

function sceneOf(floor: Ring[], children: AnyChild[]): SceneMap {
  const layer = {
    id: 'layer-1',
    name: 'Hall',
    type: 'dungeon',
    levelId: 'level-1',
    visible: true,
    locked: false,
    opacity: 1,
    children,
    standaloneWalls: [],
    mergedFloor: floor,
    style: { wallWidth: 0.5 },
    sublayerVisibility: { floor: true, grid: true, walls: true },
    rooms: [hall],
  } as unknown as DungeonLayer
  const data: SerializedMapData = {
    version: '3.1',
    mapSettings: { name: 'Hall' } as SerializedMapData['mapSettings'],
    grid: { visible: true, snapDivision: 1, style: 'clean' } as SerializedMapData['grid'],
    layers: [layer],
    customImages: {},
  }
  const stores = createStores(openDb(':memory:'))
  const campaign = stores.campaigns.create('Hall')
  stores.maps.insert(SCENE, campaign.id, 'Hall', JSON.stringify(data))
  stores.scenes.create(SCENE, campaign.id, SCENE, 'Hall')
  return createSceneMaps(stores).sceneMapOf(SCENE)!
}

/** Fog on with these world cells (`[x, y]` of their top-left corner) cleared on the hall's level. */
function cleared(scene: SceneMap, ...cells: [number, number][]): SceneFog {
  const frame = scene.frame!
  const levelId = scene.roomLevels.get('hall')!
  const region = setCells(rebaseRegion(undefined, frame)!, cells.map(([x, y]): [number, number] => [x - frame.minX, y - frame.minY]))
  return { on: true, cleared: { [levelId]: region } }
}

function sent(scene: SceneMap, fog: SceneFog): { rooms: string[]; children: string[] } {
  const layer = redactMapForViewer(scene, fog, {}).layers[0] as DungeonLayer
  const children = layer.children.map((c) => c.id)
  // The document cut and the delta lane ask the one predicate.
  expect([...keptChildIds(scene, fog, {})].sort()).toEqual([...children].sort())
  return { rooms: (layer.rooms ?? []).map((r) => r.id), children }
}

describe('furniture on the player’s copy of the map', () => {
  const children = [
    prop('chest', 7.5, 7.5),
    // Centred on a cell corner: it stands over cells (2, 2) to (3, 3).
    prop('table', 3, 3, 2, 2),
    // A stamped wall piece, pinned on the hall's west wall outside its room's face.
    prop('wall-piece', 0.1, 5, 0.5, 4),
    lamp,
  ]
  const scene = () => sceneOf([rect(0, 0, 10, 10)], children)

  it('is withheld in a held room while its own cells are fogged', () => {
    // One cell of the hall cleared, under none of its furniture: the hall is the party's.
    const out = sent(scene(), cleared(scene(), [5, 5]))
    expect(out.rooms).toEqual(['hall'])
    expect(out.children).not.toContain('chest')
    expect(out.children).not.toContain('table')
  })

  it('is sent once one of its cells clears', () => {
    expect(sent(scene(), cleared(scene(), [5, 5], [7, 7])).children).toContain('chest')
  })

  it('a two-by-two prop is sent on one cleared cell under it, and not on the cell beside it', () => {
    const s = scene()
    expect(sent(s, cleared(s, [2, 3])).children).toContain('table')
    // Cell (4, 3) only touches the table's edge.
    expect(sent(s, cleared(s, [5, 5], [4, 3])).children).not.toContain('table')
  })

  it('leaves a stamped wall piece and a prop’s light to the room rules', () => {
    const s = scene()
    const held = sent(s, cleared(s, [5, 5]))
    expect(held.children).toContain('wall-piece')
    expect(held.children).toContain('chest-lamp')
    expect(held.children).not.toContain('chest')
    const none = sent(s, { on: true })
    expect(none.children).not.toContain('wall-piece')
    expect(none.children).not.toContain('chest-lamp')
  })

  it('a prop that blocks sight is sent once a cell beside it clears, as a wall is seen from outside', () => {
    // A throne that blocks light and sight over cell (2, 7), and a plain chest over cell (4, 7):
    // cell (3, 7) lies between them, under neither.
    const throne = { ...prop('throne', 2.5, 7.5), blocksLight: true } as AnyChild
    const s = sceneOf([rect(0, 0, 10, 10)], [throne, prop('side-chest', 4.5, 7.5)])
    const before = sent(s, cleared(s, [5, 5]))
    expect(before.rooms).toEqual(['hall'])
    expect(before.children).not.toContain('throne')
    const after = sent(s, cleared(s, [5, 5], [3, 7]))
    expect(after.children).toContain('throne')
    expect(after.children).not.toContain('side-chest')
  })

  it('keeps the room rules for a prop no cell of which sight can ever clear', () => {
    // A pillar of rock in the middle of the hall: its floor has a hole from (3, 3) to (7, 7), and
    // the statue standing on it is more than a cell from any floor.
    const s = sceneOf([rect(0, 0, 10, 10), rect(3, 3, 7, 7)], [prop('statue', 5, 5), prop('chest', 1.5, 1.5)])
    const out = sent(s, cleared(s, [8, 8]))
    expect(out.children).toContain('statue')
    expect(out.children).not.toContain('chest')
    expect(sent(s, { on: true }).children).not.toContain('statue')
  })
})
