// Fog walls and prop shapes, Pass A, on the outdoor-cave fixture: a cave with no room in it. A
// prop deep inside the cave is furniture and waits for a cleared cell under it; a prop at the
// cave's edge keeps the ground rule it had.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { rebaseRegion, setCells, type SceneFog } from '@dnd/mechanics/fog'
import type { AnyChild } from '@dnd/core/src/shared/types'
import type { DungeonLayer } from '@dnd/core/src/store/types'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { ensureClipperReady } from './clipperBoot'
import { keptChildIds, redactMapForViewer } from './redactMap'
import { createSceneMaps, type SceneMap } from './sceneMap'

beforeAll(async () => {
  expect(await ensureClipperReady()).toBe(true)
}, 30_000)

const MAP = readFileSync(join(import.meta.dirname, '../../../testdata/outdoor-cave.ggvtt'), 'utf8')
const SCENE = 'scene-cave'

const prop = (id: string, x: number, y: number): AnyChild =>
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
    width: 1,
    height: 1,
    tint: '#ffffff',
    flipX: false,
    flipY: false,
  }) as AnyChild

/** The fixture with a chest deep in the cave (cave floor 18–26 by 4–14) and a rock at its west edge. */
function scene(): SceneMap {
  const map = JSON.parse(MAP)
  const layer = map.layers.find((l: { id: string }) => l.id === 'layer-ground')
  layer.children.push(prop('cave-chest', 22.5, 10.5), prop('cave-rock', 18.4, 6.5))
  const stores = createStores(openDb(':memory:'))
  const campaign = stores.campaigns.create('Cave')
  stores.maps.insert(SCENE, campaign.id, 'Outdoor Cave', JSON.stringify(map))
  stores.scenes.create(SCENE, campaign.id, SCENE, 'Outdoor Cave')
  return createSceneMaps(stores).sceneMapOf(SCENE)!
}

function cleared(s: SceneMap, ...cells: [number, number][]): SceneFog {
  const frame = s.frame!
  const region = setCells(rebaseRegion(undefined, frame)!, cells.map(([x, y]): [number, number] => [x - frame.minX, y - frame.minY]))
  return { on: true, cleared: { 'lvl-1': region } }
}

function sent(s: SceneMap, fog: SceneFog): string[] {
  const layer = redactMapForViewer(s, fog, {}).layers.find((l) => l.id === 'layer-ground') as DungeonLayer
  const ids = layer.children.map((c) => c.id)
  expect([...keptChildIds(s, fog, {})].filter((id) => id.startsWith('cave-')).sort()).toEqual(
    ids.filter((id) => id.startsWith('cave-')).sort(),
  )
  return ids
}

describe('furniture in a cave with no rooms', () => {
  it('is not sent on cleared ground beside it, and is once a cell under it clears', () => {
    const s = scene()
    expect(s.rooms.map((r) => r.id)).toEqual(['room-hall'])
    // Cell (23, 10) is within the band pad of the chest, which shipped it before.
    expect(sent(s, cleared(s, [23, 10]))).not.toContain('cave-chest')
    expect(sent(s, cleared(s, [22, 10]))).toContain('cave-chest')
  })

  it('leaves a prop at the cave’s edge to the ground rule', () => {
    const s = scene()
    expect(sent(s, { on: true })).not.toContain('cave-rock')
    // Cleared ground within the band pad of it, none under it.
    expect(sent(s, cleared(s, [19, 6]))).toContain('cave-rock')
  })
})
