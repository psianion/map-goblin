// A blocking prop with a painted outline stops walking along it: a cell is closed when its
// centre is inside the outline or within a quarter cell of its edge, and the steps across the
// outline are stopped. A blocking prop with neither an outline nor a round footprint stops
// nothing.
import { describe, expect, it } from 'vitest'
import type { AssetChild } from '@dnd/core/src/shared/types'
import type { DungeonLayer, MapSettings } from '@dnd/core/src/store/types'
import { sceneCrossings } from '../crossings/module'
import { SOLID, STANDABLE } from './walk'
import { levelWalkGrid } from './levelGrid'

const square = (half: number): [number, number][] => [
  [-half, -half],
  [half, -half],
  [half, half],
  [-half, half],
]

const prop = (extra: Partial<AssetChild>): AssetChild =>
  ({ id: 'p', name: 'p', childType: 'asset', visible: true, objectType: 'asset', assetId: 'x', position: { x: 5, y: 5 }, rotation: 0, scale: 1, width: 1, height: 1, tint: '#fff', flipX: false, flipY: false, blocksLight: true, ...extra }) as AssetChild

/** A 10 by 10 frame walkable everywhere, holding `children`. */
function gridWith(children: AssetChild[]) {
  const layer = { id: 'l', name: 'l', type: 'dungeon', visible: true, children, standaloneWalls: [], style: { wallWidth: 0.5 }, mergedFloor: [] } as unknown as DungeonLayer
  return levelWalkGrid({
    frame: { minX: 0, minY: 0, maxX: 10, maxY: 10 },
    settings: {} as MapSettings,
    level: null,
    layers: [layer],
    hiddenGround: false,
    crossings: sceneCrossings(undefined, null),
  })
}

const cellOf = (grid: ReturnType<typeof gridWith>, x: number, y: number) => grid.cell[Math.floor(y) * grid.cols + Math.floor(x)]
/** The diagonal step from the cell holding (4.5, 4.5) down-right, through (5, 5). */
const diagonalOpen = (grid: ReturnType<typeof gridWith>) => grid.edge[(4 * grid.cols + 4) * 4 + 3] === 0

describe('a blocking prop with a painted outline', () => {
  it('covering the middle of four cells without reaching their centres closes none, but stops the step through it', () => {
    const grid = gridWith([prop({ footprintPoly: square(0.3) })])
    for (const [x, y] of [[4.5, 4.5], [5.5, 4.5], [4.5, 5.5], [5.5, 5.5]]) expect(cellOf(grid, x, y)).toBe(STANDABLE)
    expect(diagonalOpen(grid)).toBe(false)
  })

  it('closes the cells whose centre is inside it or within a quarter cell of its edge', () => {
    // A 3 by 3 table centred on (5.5, 5.5), its outline drawn 1.6 cells across: 4.7 to 6.3.
    const grid = gridWith([prop({ position: { x: 5.5, y: 5.5 }, width: 3, height: 3, footprintPoly: square(0.8 / 3) })])
    // The middle cell, inside and 0.8 from every edge.
    expect(cellOf(grid, 5.5, 5.5)).toBe(SOLID)
    // The cells round it, their centres 0.2 outside the edge.
    for (const [x, y] of [[4.5, 5.5], [6.5, 5.5], [5.5, 4.5], [5.5, 6.5]]) expect(cellOf(grid, x, y)).toBe(SOLID)
    // A cell whose centre is 1.2 outside it stands.
    expect(cellOf(grid, 3.5, 5.5)).toBe(STANDABLE)
  })

  it('stops nothing while it does not block, and a blocking prop with neither outline nor radius stops nothing', () => {
    for (const p of [prop({ footprintPoly: square(0.3), blocksLight: false }), prop({})]) {
      const grid = gridWith([p])
      expect(diagonalOpen(grid)).toBe(true)
      expect(grid.cell.every((c) => c === STANDABLE)).toBe(true)
    }
  })
})
