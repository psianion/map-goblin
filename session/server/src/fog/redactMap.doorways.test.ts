// A door across a passage, on its own piece, on the player's copy of the map: the light their
// screen draws stops along the same joins as the referee's, whether the door, or the walls it
// stands between, were sent to them or not.

import { describe, expect, it } from 'vitest'
import type { Room } from '@dnd/core/src/shared/types'
import type { DungeonLayer, SerializedMapData } from '@dnd/core/src/store/types'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: the client's own light pass
import { extractWallSegments, layerJoins } from '@dnd/core/src/engine/lighting/raycaster'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { fogOnWith } from './fogOn.fixture'
import { redactMapForViewer } from './redactMap'
import { createSceneMaps } from './sceneMap'

const SCENE = 'scene-doorway'

const wall = (id: string, a: [number, number], b: [number, number]) => ({ id, points: [a, b], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 })

// Double 5 on "Rooms repro": a corridor x 5 to 17 between the walls y = 6 and y = 8, the door's
// piece stopping 0.53 and 0.52 short of them.
function scene() {
  const corr: Room = { id: 'corr', name: 'Corridor', anchor: [11, 7], boundary: [[5, 6], [17, 6], [17, 8], [5, 8]], centroid: [11, 7], area: 24, isPathway: true }
  const layer = {
    id: 'layer-1',
    name: 'Dungeon',
    type: 'dungeon',
    levelId: 'level-1',
    visible: true,
    locked: false,
    opacity: 1,
    children: [
      {
        id: 'double-5', name: 'Double 5', childType: 'door', visible: true, wallId: 'piece', position: [11.16, 7], angle: Math.PI / 2,
        width: 2, style: 'double', state: 'closed', isSecret: true, freestanding: true, roomA: 'corr', roomB: 'corr',
      },
    ],
    standaloneWalls: [wall('n', [5, 6], [17, 6]), wall('s', [5, 8], [17, 8]), wall('w', [5, 6], [5, 8]), wall('e', [17, 6], [17, 8]), wall('piece', [11.16, 6.53], [11.16, 7.48])],
    mergedFloor: null,
    style: {},
    sublayerVisibility: { floor: true, grid: true, walls: true },
    rooms: [corr],
  } as unknown as DungeonLayer
  const data: SerializedMapData = {
    version: '3.1',
    mapSettings: { name: 'Doorway', fixedSize: { width: 20, height: 14, locked: true } } as SerializedMapData['mapSettings'],
    grid: { visible: true, snapDivision: 1, style: 'clean' } as SerializedMapData['grid'],
    layers: [layer],
    customImages: {},
  }
  const stores = createStores(openDb(':memory:'))
  const campaign = stores.campaigns.create('Doorway')
  stores.maps.insert(SCENE, campaign.id, 'Doorway', JSON.stringify(data))
  stores.scenes.create(SCENE, campaign.id, SCENE, 'Doorway')
  return createSceneMaps(stores).sceneMapOf(SCENE)!
}

/** The stretch of the line `x` the segments cover, as [from, to] runs in y, merged. */
function across(segs: { x1: number; y1: number; x2: number; y2: number }[], x = 11.16): number[][] {
  const runs = segs
    .filter((s) => Math.abs(s.x1 - x) < 1e-9 && Math.abs(s.x2 - x) < 1e-9)
    .map((s) => [Math.min(s.y1, s.y2), Math.max(s.y1, s.y2)])
    .sort((a, b) => a[0] - b[0])
  const out: number[][] = []
  for (const r of runs) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1] + 1e-9) last[1] = Math.max(last[1], r[1])
    else out.push([...r])
  }
  return out
}

// Case B: a hall x 0 to 5 (held) opening into the corridor x 5 to 17 (not held); the door hangs
// 0.3 inside the corridor's mouth, bound to both rooms. The door and its piece go with the hall;
// the corridor's walls touch only the corridor, so they stay behind.
function mouthScene(state: 'closed' | 'open' = 'closed') {
  const s = scene()
  const data = JSON.parse(JSON.stringify(s.data)) as SerializedMapData
  const layer = data.layers[0] as DungeonLayer
  const hall: Room = { id: 'hall', name: 'Hall', anchor: [2.5, 7], boundary: [[0, 0], [5, 0], [5, 14], [0, 14]], centroid: [2.5, 7], area: 70, isPathway: false }
  layer.rooms = [hall, ...(layer.rooms ?? [])]
  layer.standaloneWalls = [
    ...layer.standaloneWalls.filter((w) => w.id !== 'w' && w.id !== 'piece'),
    wall('hall-e1', [5, 0], [5, 6]) as never,
    wall('hall-e2', [5, 8], [5, 14]) as never,
    wall('piece', [5.3, 6.53], [5.3, 7.48]) as never,
  ]
  Object.assign(layer.children[0], { position: [5.3, 7], isSecret: false, roomA: 'hall', roomB: 'corr', state })
  const stores = createStores(openDb(':memory:'))
  const campaign = stores.campaigns.create('Mouth')
  stores.maps.insert('scene-mouth', campaign.id, 'Mouth', JSON.stringify(data))
  stores.scenes.create('scene-mouth', campaign.id, 'scene-mouth', 'Mouth')
  return createSceneMaps(stores).sceneMapOf('scene-mouth')!
}

describe('case B: a door held with its piece, the corridor wall it joins not held', () => {
  const copyOf = (state: 'closed' | 'open') => {
    const s = mouthScene(state)
    const player = redactMapForViewer(s, fogOnWith(s, ['hall']), {})
    return { full: s.data.layers[0] as DungeonLayer, layer: player.layers.find((l): l is DungeonLayer => l.type === 'dungeon')! }
  }

  it('sends a stub across each wall line the joins meet, never a wall along the door’s line', () => {
    const { layer } = copyOf('closed')
    expect(layer.children.some((c) => c.id === 'double-5')).toBe(true)
    // The corridor's walls stay behind; a hidden stub of each travels where the join meets it.
    expect(layer.standaloneWalls.filter((w) => w.visible !== false).map((w) => w.id).sort()).toEqual(['hall-e1', 'hall-e2', 'piece'])
    const stubs = layer.standaloneWalls.filter((w) => w.visible === false)
    expect(stubs.map((w) => w.id).sort()).toEqual(['piece~join-0', 'piece~join-1'])
    for (const { points: [a, b] } of stubs) {
      expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(0.1, 9)
      expect(b[0] - a[0]).not.toBeCloseTo(0, 6)
      expect(b[1] - a[1]).toBeCloseTo(0, 9)
    }
  })

  it('works out the same joins on the player’s copy as on the full map', () => {
    const { full, layer } = copyOf('closed')
    const want = layerJoins({ ...full, children: full.children ?? [], standaloneWalls: full.standaloneWalls ?? [] })[0].ends
    const got = layerJoins(layer)[0].ends
    for (let i = 0; i < 2; i++) {
      for (let k = 0; k < 2; k++) for (let c = 0; c < 2; c++) expect(Math.abs(got[i]!.stretch[k][c] - want[i]!.stretch[k][c])).toBeLessThan(1e-6)
    }
  })

  it('shut: blocks light from wall line to wall line on the player’s copy', () => {
    const runs = across(extractWallSegments([copyOf('closed').layer], 'light'), 5.3)
    expect(runs).toHaveLength(1)
    expect(runs[0][0]).toBeCloseTo(6, 9)
    expect(runs[0][1]).toBeCloseTo(8, 9)
  })

  it('open: both joins still block light, the leaf’s span does not', () => {
    const runs = across(extractWallSegments([copyOf('open').layer], 'light'), 5.3)
    expect(runs).toHaveLength(2)
    expect(runs[0][0]).toBeCloseTo(6, 9)
    expect(runs[0][1]).toBeCloseTo(6.53, 9)
    expect(runs[1][0]).toBeCloseTo(7.48, 9)
    expect(runs[1][1]).toBeCloseTo(8, 9)
  })
})

describe('a map with no door on its own piece', () => {
  it('gets no added wall on the player’s copy', () => {
    // The same corridor, its door hung on the long north wall instead of a piece of its own.
    const zoned = scene()
    const layer = zoned.data.layers[0] as DungeonLayer
    Object.assign(layer.children[0], { wallId: 'n', position: [11, 6], angle: 0, isSecret: false })
    layer.standaloneWalls = layer.standaloneWalls.filter((w) => w.id !== 'piece')
    for (const fog of [fogOnWith(zoned, ['corr']), { on: false }]) {
      const player = redactMapForViewer(zoned, fog, {}).layers[0] as DungeonLayer
      expect(player.standaloneWalls.map((w) => w.id)).toEqual(layer.standaloneWalls.map((w) => w.id))
    }
    // Unzoned, fog off: the layer goes over as the very object it is.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructured away on purpose
    const { rooms: _rooms, ...bare } = layer
    const unzoned = { ...zoned, data: { ...zoned.data, layers: [bare as DungeonLayer] } }
    expect(redactMapForViewer(unzoned, { on: false }, {}).layers[0]).toBe(unzoned.data.layers[0])
  })
})

describe('an unfound secret door on its own piece, on the player’s copy', () => {
  for (const fog of ['on', 'off'] as const) {
    it(`blocks light and sight from wall line to wall line, fog ${fog}`, () => {
      const s = scene()
      const player = redactMapForViewer(s, fog === 'on' ? fogOnWith(s, ['corr']) : { on: false }, {})
      const layers = player.layers.filter((l): l is DungeonLayer => l.type === 'dungeon')
      expect(layers[0].children.some((c) => c.id === 'double-5')).toBe(false)
      expect(layers[0].standaloneWalls.filter((w) => w.id.startsWith('piece~join-')).every((w) => w.visible === false)).toBe(true)
      // The DM's copy, the file, gains nothing.
      expect((s.data.layers[0] as DungeonLayer).standaloneWalls.map((w) => w.id)).toEqual(['n', 's', 'w', 'e', 'piece'])
      for (const kind of ['light', 'sight'] as const) {
        const runs = across(extractWallSegments(layers, kind))
        expect(runs).toHaveLength(1)
        expect(runs[0][0]).toBeCloseTo(6, 9)
        expect(runs[0][1]).toBeCloseTo(8, 9)
      }
    })
  }
})
