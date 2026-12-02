// A brush cave running out of a stone room: where the cave lies in the room it has no wall, so a
// token walks from the room into the cave without a door.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { setClipperModule } from '@dnd/core/src/geometry/Clipper2Engine'
import { computeMergedFloor } from '@dnd/core/src/engine/mergedFloor'
import type { DungeonLayer, SerializedMapData } from '@dnd/core/src/store/types'
import { sceneCrossings } from '../crossings/module'
import { walkRefusal } from './walk'
import { levelWalkGrid } from './levelGrid'

beforeAll(async () => {
  const require = createRequire(join(import.meta.dirname, '../../../core/package.json'))
  const path = require.resolve('clipper2-wasm/dist/umd/clipper2z.js')
  const factory = require(path) as (opts: { wasmBinary: ArrayBuffer }) => Promise<Parameters<typeof setClipperModule>[0]>
  setClipperModule(await factory({ wasmBinary: new Uint8Array(readFileSync(path.replace(/\.js$/, '.wasm'))).buffer }))
}, 30_000)

const floor = (id: string, contour: [number, number][], extra: object) => ({
  id, name: id, childType: 'shape', visible: true, shapeType: 'polygon', contours: [contour],
  textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff', ...extra,
})

describe('a brush cave crossing a stone room', () => {
  it('lets a token walk from the room into the cave across the junction', () => {
    const children = [
      floor('room', [[0, 0], [10, 0], [10, 8], [0, 8]], { styleOverrides: { wallTextureSetId: 'GG_Fieldstone' } }),
      floor('tunnel', [[8, 2], [18, 2], [18, 6], [8, 6]], { edgeMaterial: 'GG_Cave_Ink', styleOverrides: { wallTextureSetId: '' } }),
    ]
    const raw = { id: 'l', type: 'dungeon', levelId: '', children, standaloneWalls: [], style: { wallWidth: 0.5 }, mergedFloor: null } as unknown as DungeonLayer
    const layer = { ...raw, mergedFloor: computeMergedFloor(raw) }
    const grid = levelWalkGrid({
      frame: { minX: -2, minY: -2, maxX: 20, maxY: 10 },
      settings: { name: 'Joins' } as SerializedMapData['mapSettings'],
      level: null,
      layers: [layer],
      hiddenGround: false,
      crossings: sceneCrossings(undefined, null),
    })
    const view = { grid, known: () => true, heldDoor: () => true, doorLocked: () => false }
    expect(walkRefusal(view, { x: 5.5, y: 4.5 }, { x: 14.5, y: 4.5 }, 1)).toBeNull()
    expect(walkRefusal(view, { x: 14.5, y: 3.5 }, { x: 4.5, y: 3.5 }, 1)).toBeNull()
  })
})
