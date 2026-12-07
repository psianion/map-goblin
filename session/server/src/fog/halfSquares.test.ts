// A square partly clear of the walls stands on its free side, its centre past the wall line.
// Sight clears such a square where it stands (its spot), not at its centre, and a token on one
// looks from there: a player may step onto it once seen, a corridor of them clears along its
// seen length, and nothing behind the wall its centre lies past is cleared from it.
import { beforeAll, describe, expect, it } from 'vitest'
import { rebaseRegion, setCells, type FogState, type SceneFog } from '@dnd/mechanics/fog'
import type { Token, TokensState } from '@dnd/mechanics/tokens'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { ensureClipperReady } from './clipperBoot'
import { createVision } from './vision'
import { createWalkGrids } from './walk'

beforeAll(async () => {
  expect(await ensureClipperReady()).toBe(true)
}, 30_000)

const SCENE = 'scene-half'
const PLAYER = { role: 'player' as const, identityId: 'p-1' }

const rect = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
const floor = (id: string, ring: [number, number][]) => ({
  id,
  name: id,
  childType: 'shape',
  visible: true,
  shapeType: 'polygon',
  contours: [ring],
  textureScale: 1,
  textureOffsetX: 0,
  textureOffsetY: 0,
  textureFillRotation: 0,
  textureTint: '#ffffff',
})

/** A map of floors on one level, `height` cells tall and 8 wide. */
const mapOf = (height: number, floors: ReturnType<typeof floor>[]) =>
  JSON.stringify({
    version: '3.11',
    mapSettings: { name: 'Half squares', fixedSize: { width: 8, height, locked: true } },
    grid: { visible: true, snapDivision: 1 },
    customImages: {},
    levels: [{ id: 'lvl-1', name: 'Level 1' }],
    layers: [
      {
        id: 'layer-d',
        name: 'Dungeon',
        type: 'dungeon',
        levelId: 'lvl-1',
        visible: true,
        locked: false,
        opacity: 1,
        standaloneWalls: [],
        style: { wallWidth: 0.5 },
        rooms: [],
        children: floors,
      },
    ],
  })

/**
 * Room A (x 2 to 6, y 0 to 3) and room B (y 4 to 7) joined by a corridor x 3.55 to 4.45 that
 * lies across the grid line x = 4: square (4, 3), its west fifth corridor, stands as the way
 * through, its centre (4.5, 3.5) behind the corridor's east wall. Room D (x 4.75 to 8, y 3.1
 * to 3.9) lies east of that wall.
 */
const SHORT = mapOf(8, [
  floor('a', rect(2, 0, 6, 3)),
  floor('corridor', rect(3.55, 3, 4.45, 4)),
  floor('b', rect(2, 4, 6, 7)),
  floor('d', rect(4.75, 3.1, 8, 3.9)),
])

/** The same rooms five squares apart (B y 8 to 11): the corridor between is half squares only. */
const LONG = mapOf(12, [floor('a', rect(2, 0, 6, 3)), floor('corridor', rect(3.55, 3, 4.45, 8)), floor('b', rect(2, 8, 6, 11))])

function table(map: string, at: { x: number; y: number }) {
  const stores = createStores(openDb(':memory:'))
  const campaign = stores.campaigns.create('Half')
  stores.maps.insert(SCENE, campaign.id, 'Half squares', map)
  stores.scenes.create(SCENE, campaign.id, SCENE, 'Half squares')
  const put = (fog: SceneFog) => stores.moduleState.put(campaign.id, 'fog', { byScene: { [SCENE]: fog } } satisfies FogState)
  put({ on: true })
  const pc = {
    id: 'pc',
    name: 'Bram',
    size: 'medium',
    ...at,
    ownerId: 'p-1',
    hidden: false,
    sight: { range: 12, angle: 360, visionMode: 'normal' },
  } as Token
  stores.moduleState.put(campaign.id, 'tokens', { library: {}, byScene: { [SCENE]: { pc } } } satisfies TokensState)
  const vision = createVision(stores)
  const frame = vision.frameOf(campaign.id, SCENE)!
  const grid = createWalkGrids().gridFor(vision.sceneMapOf(SCENE)!, {}, undefined, SCENE, 'lvl-1')!
  const swept = (): [number, number][] => vision.autoExplorePatch(SCENE)?.byLevel['lvl-1'] ?? []
  const walk = (from: { x: number; y: number }, to: { x: number; y: number }) =>
    vision.visionOf(SCENE, PLAYER)!.walkRefusal!({ ...pc, ...from }, to, from)
  return { frame, grid, put, swept, walk }
}

const has = (cells: [number, number][], col: number, row: number) => cells.some(([c, r]) => c === col && r === row)
/** The column of the corridor square on `row` that stands on its free side. */
const halfOn = (grid: ReturnType<typeof table>['grid'], row: number) => [3, 4].find((col) => grid.offCentre[row * grid.cols + col] === 1)!

describe('a half square and the sight that clears it', () => {
  it('clears where it stands, and a player may then step onto it', () => {
    const { frame, grid, put, swept, walk } = table(SHORT, { x: 4.5, y: 2.5 })
    expect(grid.offCentre[3 * grid.cols + 4]).toBe(1)
    const cells = swept()
    expect(has(cells, 4, 2)).toBe(true)
    expect(has(cells, 4, 3)).toBe(true)
    // Before the record holds it the square is unknown; after, the step is allowed.
    expect(walk({ x: 4.5, y: 2.5 }, { x: 4.5, y: 3.5 })).toMatch(/^room-unexplored/)
    put({ on: true, cleared: { 'lvl-1': setCells(rebaseRegion(undefined, frame)!, cells) } })
    expect(walk({ x: 4.5, y: 2.5 }, { x: 4.5, y: 3.5 })).toBeNull()
  })

  it('is not cleared from the far side of the wall its centre lies past', () => {
    const cells = table(SHORT, { x: 6.5, y: 3.5 }).swept()
    expect(has(cells, 5, 3)).toBe(true)
    expect(has(cells, 4, 3)).toBe(false)
  })

  it('clears a corridor of half squares along its seen length', () => {
    const { grid, swept } = table(LONG, { x: 3.5, y: 1.5 })
    const cells = swept()
    for (let row = 3; row < 8; row++) expect(has(cells, halfOn(grid, row), row)).toBe(true)
  })

  it('looks from where a token on one stands: the corridor ahead clears, nothing behind the wall', () => {
    const probe = table(LONG, { x: 0.5, y: 0.5 }).grid
    const col = halfOn(probe, 5)
    // The side of the corridor its centre lies on, past the wall line.
    const behind = col === 3 ? 2 : 5
    const { grid, swept } = table(LONG, { x: col + 0.5, y: 5.5 })
    const cells = swept()
    for (const row of [4, 5, 6]) expect(has(cells, behind, row)).toBe(false)
    for (const row of [6, 7]) expect(has(cells, halfOn(grid, row), row)).toBe(true)
    expect(has(cells, col, 8)).toBe(true)
  })
})
