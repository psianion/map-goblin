import { describe, expect, it } from 'vitest'
import {
  BY_DOOR,
  BY_WALL,
  NO_GROUND,
  SOLID,
  STANDABLE,
  buildWalkGrid,
  cellAt,
  firstDoorOn,
  floodPath,
  floodReach,
  walkAreas,
  walkRefusal,
  type WalkBlocker,
  type WalkGrid,
  type WalkView,
} from './walk'

const frame = (w: number, h: number) => ({ minX: 0, minY: 0, maxX: w, maxY: h })
const all = () => true

function view(blockers: WalkBlocker[], w = 10, h = 10, ground: (x: number, y: number) => boolean = all): WalkView {
  return {
    grid: buildWalkGrid(frame(w, h), ground, blockers),
    known: () => true,
    heldDoor: () => true,
    doorLocked: () => false,
  }
}

describe('the walk grid', () => {
  it('marks ground, and a cell solid only when a wall comes within its reach of the centre', () => {
    const grid = buildWalkGrid(frame(4, 1), (x) => x < 3, [{ x1: 1, y1: 0, x2: 1, y2: 1, reach: 0.25 }])
    expect([...grid.cell]).toEqual([STANDABLE, STANDABLE, STANDABLE, NO_GROUND])
    const thick = buildWalkGrid(frame(4, 1), all, [{ x1: 1, y1: 0, x2: 1, y2: 1, reach: 0.6 }])
    expect([...thick.cell]).toEqual([SOLID, SOLID, STANDABLE, STANDABLE])
  })

  it('reaches further on a rock’s outer side', () => {
    const outside = (x: number) => x < 1
    const grid = buildWalkGrid(frame(3, 1), all, [{ x1: 1, y1: 0, x2: 1, y2: 1, reach: 0.25, outerReach: 0.6, outside }])
    expect([...grid.cell]).toEqual([SOLID, STANDABLE, STANDABLE])
  })

  describe('floor under a cave’s rock (T12)', () => {
    // A speck of rock beside the middle cell's centre: inside its reach, cutting no step.
    const rock = (over: Partial<WalkBlocker>): WalkBlocker[] => [
      { x1: 1.4, y1: 0.3, x2: 1.6, y2: 0.3, reach: 0.45, outerReach: 0.45, outside: () => false, open: () => false, ...over },
    ]

    it('stays solid where the floor goes round it', () => {
      const grid = buildWalkGrid(frame(3, 2), all, rock({}))
      expect([...grid.cell]).toEqual([STANDABLE, SOLID, STANDABLE, STANDABLE, STANDABLE, STANDABLE])
    })

    it('stands where it is the only way between two stretches of floor', () => {
      const grid = buildWalkGrid(frame(3, 1), all, rock({}))
      expect([...grid.cell]).toEqual([STANDABLE, STANDABLE, STANDABLE])
    })

    it('stands where the tunnel is too narrow for the grid (`open`)', () => {
      const grid = buildWalkGrid(frame(3, 2), all, rock({ open: () => true }))
      expect([...grid.cell]).toEqual([STANDABLE, STANDABLE, STANDABLE, STANDABLE, STANDABLE, STANDABLE])
    })

    it('gives way on the rock’s outer side where free floor past the rock is the only link', () => {
      // The speck leaves the bottom of the middle square clear, past its outer reach.
      const grid = buildWalkGrid(frame(3, 1), all, rock({ outside: () => true, open: () => true }))
      expect([...grid.cell]).toEqual([STANDABLE, STANDABLE, STANDABLE])
      expect([...grid.offCentre]).toEqual([0, 1, 0])
    })

    it('stays solid on the rock’s outer side where no free floor links the squares beside it', () => {
      // An outer reach past the whole middle square: no part of it is clear.
      const grid = buildWalkGrid(frame(3, 1), all, rock({ outside: () => true, open: () => true, outerReach: 0.75 }))
      expect([...grid.cell]).toEqual([STANDABLE, SOLID, STANDABLE])
    })
  })

  it('stops a step that touches a wall, diagonals at a corner included', () => {
    const wall: WalkBlocker[] = [
      { x1: 2, y1: 0, x2: 2, y2: 2, reach: 0.25 },
      { x1: 2, y1: 2, x2: 4, y2: 2, reach: 0.25 },
    ]
    const v = view(wall, 4, 4)
    // The pocket the two walls close off with the frame is not reached; round the corner is, the long way.
    expect(floodPath(v.grid, cellAt(v.grid, 1.5, 0.5), cellAt(v.grid, 2.5, 0.5), v.known)).toBeNull()
    expect(floodPath(v.grid, cellAt(v.grid, 1.5, 1.5), cellAt(v.grid, 2.5, 2.5), v.known)!.length).toBeGreaterThan(1)
  })

  it('names the shut door on the way, and a refusing crossing when no door opens it', () => {
    const door: WalkBlocker[] = [
      { x1: 2, y1: 0, x2: 2, y2: 2, reach: 0.25 },
      { x1: 2, y1: 2, x2: 2, y2: 3, doorId: 'd1' },
      { x1: 2, y1: 3, x2: 2, y2: 5, reach: 0.25 },
    ]
    expect(walkRefusal(view(door, 5, 5), { x: 0.5, y: 0.5 }, { x: 4.5, y: 0.5 }, 1)).toBe(
      'door-closed d1: that space cannot be occupied',
    )
    const cliff: WalkBlocker[] = [{ x1: 2, y1: 0, x2: 2, y2: 5, crossing: 'CROSSING_BLOCKED impassable: Impassable' }]
    expect(walkRefusal(view(cliff, 5, 5), { x: 0.5, y: 0.5 }, { x: 4.5, y: 0.5 }, 1)).toBe(
      'CROSSING_BLOCKED impassable: Impassable',
    )
    expect(walkRefusal(view(cliff, 5, 5), { x: 0.5, y: 0.5 }, { x: 1.5, y: 4.5 }, 1)).toBeNull()
  })

  it('names a held door on the way to unknown ground, else calls it unexplored', () => {
    const door: WalkBlocker[] = [
      { x1: 2, y1: 0, x2: 2, y2: 2, reach: 0.25 },
      { x1: 2, y1: 2, x2: 2, y2: 3, doorId: 'd1' },
      { x1: 2, y1: 3, x2: 2, y2: 5, reach: 0.25 },
    ]
    // Only the near side of the wall is known.
    const v: WalkView = { ...view(door, 5, 5), known: (i) => i % 5 < 2 }
    expect(walkRefusal(v, { x: 0.5, y: 0.5 }, { x: 4.5, y: 0.5 }, 1)).toBe('door-closed d1: that space cannot be occupied')
    expect(walkRefusal({ ...v, doorLocked: () => true }, { x: 0.5, y: 0.5 }, { x: 4.5, y: 0.5 }, 1)).toMatch(/^door-locked d1/)
    // A door the seat does not hold is not named, and no start means no way to look for one.
    expect(walkRefusal({ ...v, heldDoor: () => false }, { x: 0.5, y: 0.5 }, { x: 4.5, y: 0.5 }, 1)).toMatch(/^room-unexplored/)
    expect(walkRefusal(v, null, { x: 4.5, y: 0.5 }, 1)).toMatch(/^room-unexplored/)
    // Unknown ground with no door on the way is unexplored.
    const open: WalkView = { ...view([], 5, 5), known: (i) => i % 5 < 2 }
    expect(walkRefusal(open, { x: 0.5, y: 0.5 }, { x: 4.5, y: 0.5 }, 1)).toMatch(/^room-unexplored/)
  })

  it('lets a token caught in rock walk out', () => {
    const v = view([{ x1: 2, y1: 0, x2: 2, y2: 3, reach: 0.6 }], 4, 3)
    expect(v.grid.cell[cellAt(v.grid, 1.5, 1.5)]).toBe(SOLID)
    expect(walkRefusal(v, { x: 0.5, y: 1.5 }, { x: 1.5, y: 1.5 }, 1)).toMatch(/^solid-ground/)
    expect(walkRefusal(v, { x: 1.5, y: 1.5 }, { x: 0.5, y: 0.5 }, 1)).toBeNull()
  })

  it('asks every covered cell of an even-sized token', () => {
    const v = view([{ x1: 0, y1: 2, x2: 4, y2: 2.2, reach: 0.45 }], 4, 4)
    // A large token at the intersection (2, 2) covers the four cells around it, two of them solid.
    expect(walkRefusal(v, null, { x: 2, y: 2 }, 2)).toMatch(/^solid-ground/)
    expect(walkRefusal(v, null, { x: 2, y: 4 }, 2)).toMatch(/^outside-map/)
  })

  it('floods a 512 by 512 map in well under a second', () => {
    const walls: WalkBlocker[] = []
    // A maze of long walls with one gap each, alternating ends, so the flood walks the whole map.
    for (let x = 16; x < 512; x += 16) {
      const gapAtTop = (x / 16) % 2 === 0
      walls.push(gapAtTop ? { x1: x, y1: 2, x2: x, y2: 512, reach: 0.25 } : { x1: x, y1: 0, x2: x, y2: 510, reach: 0.25 })
    }
    const built = Date.now()
    const v = view(walls, 512, 512)
    const flooded = Date.now()
    const path = floodPath(v.grid, cellAt(v.grid, 0.5, 0.5), cellAt(v.grid, 511.5, 511.5), v.known)
    const done = Date.now()
    expect(path).not.toBeNull()
    expect(flooded - built).toBeLessThan(1000)
    expect(done - flooded).toBeLessThan(500)
  })
})

/** The step between the cells holding `a` and `b`, as its `BY_*` bits, and the door named on it. */
function step(grid: WalkGrid, a: [number, number], b: [number, number]): { bits: number; door: string | undefined } {
  const [ia, ib] = [cellAt(grid, ...a), cellAt(grid, ...b)]
  const [dx, dy] = [Math.floor(b[0]) - Math.floor(a[0]), Math.floor(b[1]) - Math.floor(a[1])]
  const forward = [[1, 0], [-1, 1], [0, 1], [1, 1]]
  let k = forward.findIndex(([x, y]) => x === dx && y === dy)
  let from = ia
  if (k < 0) {
    k = forward.findIndex(([x, y]) => x === -dx && y === -dy)
    from = ib
  }
  return { bits: grid.edge[from * 4 + k], door: grid.doors.get(from * 4 + k) }
}

const inRect = (x0: number, y0: number, x1: number, y1: number) => (x: number, y: number) => x > x0 && x < x1 && y > y0 && y < y1

describe('a square at least half clear of the walls', () => {
  // Two rooms, x 0 to 2 and 5 to 7, joined by a corridor y 1.5 to 2.5 lying across the grid
  // line y = 2: each of its squares is half floor, and no centre in it is on the floor.
  const corridor = inRect(2, 1.5, 5, 2.5)
  const rooms = (x: number, y: number) => inRect(0, 0, 2, 4)(x, y) || inRect(5, 0, 7, 4)(x, y) || corridor(x, y)
  const rock = (y: number): WalkBlocker => ({
    x1: 2,
    y1: y,
    x2: 5,
    y2: y,
    reach: 0.25,
    outerReach: 0.25,
    outside: (px, py) => !corridor(px, py),
    open: () => false,
  })

  it('walks a corridor of half squares end to end, with and without rock along its sides', () => {
    for (const blockers of [[], [rock(1.5), rock(2.5)]]) {
      const grid = buildWalkGrid(frame(7, 4), rooms, blockers)
      expect(floodPath(grid, cellAt(grid, 1.5, 2), cellAt(grid, 5.5, 2), all)).not.toBeNull()
      expect([2.5, 3.5, 4.5].every((x) => [1.5, 2.5].some((y) => grid.offCentre[cellAt(grid, x, y)] === 1))).toBe(true)
      // Each stands at a spot on the corridor's floor, inside its own square.
      for (let i = 0; i < grid.cell.length; i++) {
        if (!grid.offCentre[i]) continue
        const at = grid.spots.get(i)!
        expect(corridor(at.x, at.y)).toBe(true)
        expect(cellAt(grid, at.x, at.y)).toBe(i)
      }
    }
    // No rock: each square is half floor, so both rows stand.
    const bare = buildWalkGrid(frame(7, 4), rooms, [])
    for (const [x, y] of [[2.5, 1.5], [2.5, 2.5], [4.5, 1.5], [4.5, 2.5]]) expect(bare.cell[cellAt(bare, x, y)]).toBe(STANDABLE)
  })

  it('keeps two rooms apart across a wall through the middle of squares, no step crossing it', () => {
    for (const x of [2.5, 2.7]) {
      const grid = buildWalkGrid(frame(4, 4), all, [{ x1: x, y1: 0, x2: x, y2: 4, reach: 0.25 }])
      const areas = walkAreas(grid)
      expect(areas[cellAt(grid, 0.5, 0.5)]).not.toBe(areas[cellAt(grid, 3.5, 0.5)])
      expect(new Set([...areas].filter((a) => a >= 0)).size).toBe(2)
      for (let row = 0; row < 4; row++) {
        for (const [a, b] of [[[2.5, row + 0.5], [3.5, row + 0.5]], [[2.5, row + 0.5], [3.5, row + 1.5]], [[2.5, row + 1.5], [3.5, row + 0.5]]] as [number, number][][]) {
          if (Math.max(a[1], b[1]) > 4) continue
          expect(step(grid, a, b).bits & BY_WALL).toBe(BY_WALL)
        }
      }
    }
    // 0.2 off the middle the wall's reach covers more than half of each square it cuts: solid.
    const off = buildWalkGrid(frame(4, 4), all, [{ x1: 2.7, y1: 0, x2: 2.7, y2: 4, reach: 0.25 }])
    expect(off.cell[cellAt(off, 2.5, 1.5)]).toBe(SOLID)
    expect(off.offCentre[cellAt(off, 2.5, 1.5)]).toBe(0)
  })

  it('names a shut door across the way, and opens the way without it', () => {
    // A door in a wall through the middle of squares, x 2.5, y 1 to 3.
    const wall = (door: boolean): WalkBlocker[] => [
      { x1: 2.5, y1: 0, x2: 2.5, y2: 1, reach: 0.25 },
      ...(door ? [{ x1: 2.5, y1: 1, x2: 2.5, y2: 3, doorId: 'd1' }] : []),
      { x1: 2.5, y1: 3, x2: 2.5, y2: 4, reach: 0.25 },
    ]
    const shut = buildWalkGrid(frame(5, 4), all, wall(true))
    expect(step(shut, [1.5, 1.5], [2.5, 1.5])).toEqual({ bits: BY_DOOR, door: 'd1' })
    expect(step(buildWalkGrid(frame(5, 4), all, wall(false)), [1.5, 1.5], [2.5, 1.5]).bits).toBe(0)
    // A door across the corridor of half squares, on x 3.
    const door: WalkBlocker = { x1: 3, y1: 1.5, x2: 3, y2: 2.5, doorId: 'd2' }
    const across = buildWalkGrid(frame(7, 4), rooms, [rock(1.5), rock(2.5), door])
    const areas = walkAreas(across)
    expect(areas[cellAt(across, 1.5, 2)]).not.toBe(areas[cellAt(across, 5.5, 2)])
    const path = floodPath(across, cellAt(across, 1.5, 2), cellAt(across, 5.5, 2), all, { doors: true })
    expect(path).not.toBeNull()
    expect(firstDoorOn(across, path!, () => true)).toBe('d2')
    const without = buildWalkGrid(frame(7, 4), rooms, [rock(1.5), rock(2.5)])
    const free = walkAreas(without)
    expect(free[cellAt(without, 1.5, 2)]).toBe(free[cellAt(without, 5.5, 2)])
  })

  it('keeps a square more than half rock solid until it is the only way between two areas', () => {
    // A speck of wall near the top of the middle square: about a third of it is clear, below.
    const speck: WalkBlocker[] = [{ x1: 1.5, y1: 0.2, x2: 1.5, y2: 0.3, reach: 0.45 }]
    const round = buildWalkGrid(frame(3, 2), all, speck)
    expect(round.cell[cellAt(round, 1.5, 0.5)]).toBe(SOLID)
    const only = buildWalkGrid(frame(3, 1), all, speck)
    expect([...only.cell]).toEqual([STANDABLE, STANDABLE, STANDABLE])
    expect([...only.offCentre]).toEqual([0, 1, 0])
  })

  it('never counts the inside of a blocking prop as free floor', () => {
    // A speck of wall at the middle square's centre: nearly all of it is clear…
    const speck: WalkBlocker[] = [{ x1: 1.45, y1: 0.5, x2: 1.55, y2: 0.5, reach: 0.1 }]
    expect(buildWalkGrid(frame(3, 2), all, speck).cell[1]).toBe(STANDABLE)
    // …unless a prop stands over most of it.
    const prop = inRect(1.2, 0, 2, 1)
    expect(buildWalkGrid(frame(3, 2), all, speck, prop).cell[1]).toBe(SOLID)
  })

  it('asks the ground once per cell of a frame with no walls and ground everywhere', () => {
    let asked = 0
    const grid = buildWalkGrid(frame(6, 5), () => (asked++, true), [], () => {
      throw new Error('no sample is read')
    })
    expect(asked).toBe(30)
    expect(grid.offCentre.every((v) => v === 0)).toBe(true)
  })
})

describe('one step of the walk keys', () => {
  const go = (v: WalkView, from: [number, number], to: [number, number], step = true, cells = 1) =>
    walkRefusal(v, { x: from[0], y: from[1] }, { x: to[0], y: to[1] }, cells, step)
  // A wall down x = 2 from the top to y = 2, with open floor under it.
  const wall = view([{ x1: 2, y1: 0, x2: 2, y2: 2, reach: 0.25 }], 5, 5)
  const door = view(
    [
      { x1: 2, y1: 0, x2: 2, y2: 2, reach: 0.25 },
      { x1: 2, y1: 2, x2: 2, y2: 3, doorId: 'd1' },
    ],
    5,
    5,
  )

  it('refuses the far side of a wall, either way, though a way round exists', () => {
    expect(go(wall, [1.5, 0.5], [2.5, 0.5])).toBe('move-blocked: that space cannot be occupied')
    expect(go(wall, [2.5, 0.5], [1.5, 0.5])).toMatch(/^move-blocked/)
    expect(go(wall, [1.5, 0.5], [2.5, 0.5], false)).toBeNull()
    expect(go(wall, [1.5, 0.5], [1.5, 1.5])).toBeNull()
    expect(go(wall, [1.5, 2.5], [2.5, 2.5])).toBeNull()
  })

  it('takes a diagonal past the wall’s end only where the grid does', () => {
    expect(go(wall, [1.5, 1.5], [2.5, 2.5])).toMatch(/^move-blocked/)
    expect(go(wall, [2.5, 1.5], [1.5, 2.5])).toMatch(/^move-blocked/)
    expect(go(wall, [1.5, 2.5], [2.5, 3.5])).toBeNull()
    expect(go(wall, [2.5, 2.5], [1.5, 3.5])).toBeNull()
  })

  it('names the shut or locked door it meets, and never one the seat does not hold', () => {
    expect(go(door, [1.5, 2.5], [2.5, 2.5])).toBe('door-closed d1: that space cannot be occupied')
    expect(go({ ...door, doorLocked: () => true }, [1.5, 2.5], [2.5, 2.5])).toBe('door-locked d1: that space cannot be occupied')
    expect(go({ ...door, heldDoor: () => false }, [1.5, 2.5], [2.5, 2.5])).toBe('move-blocked: that space cannot be occupied')
  })

  it('gives a refusing crossing its own words', () => {
    const cliff = view([{ x1: 2, y1: 0, x2: 2, y2: 3, crossing: 'CROSSING_BLOCKED impassable: Impassable' }], 5, 5)
    expect(go(cliff, [1.5, 0.5], [2.5, 0.5])).toBe('CROSSING_BLOCKED impassable: Impassable')
  })

  it('refuses no ground, solid ground and unknown ground as a move does', () => {
    expect(go(view([], 5, 5, (x) => x < 2), [1.5, 0.5], [2.5, 0.5])).toMatch(/^outside-map/)
    expect(go(wall, [0.5, 0.5], [-0.5, 0.5])).toMatch(/^outside-map/)
    const rock = view([{ x1: 2, y1: 0, x2: 2, y2: 5, reach: 0.6 }], 5, 5)
    expect(go(rock, [0.5, 0.5], [1.5, 0.5])).toMatch(/^solid-ground/)
    const near = (i: number): boolean => i % 5 < 2
    expect(go({ ...view([], 5, 5), known: near }, [1.5, 2.5], [2.5, 2.5])).toMatch(/^room-unexplored/)
    expect(go({ ...door, known: near }, [1.5, 2.5], [2.5, 2.5])).toMatch(/^door-closed d1/)
  })

  it('steps a large token from its own anchor square', () => {
    expect(go(view([], 5, 5), [2, 2], [3, 3], true, 2)).toBeNull()
    expect(go(view([], 5, 5), [4, 2], [5, 2], true, 2)).toMatch(/^outside-map/)
  })
})

describe('floodReach (the speed limit)', () => {
  // A room 6 wide with a wall down x = 3, a shut door in it at y 2..3.
  const room: WalkBlocker[] = [
    { x1: 3, y1: 0, x2: 3, y2: 2, reach: 0.25 },
    { x1: 3, y1: 2, x2: 3, y2: 3, doorId: 'd1' },
    { x1: 3, y1: 3, x2: 3, y2: 5, reach: 0.25 },
  ]

  it('gives every cell floodPath reaches within the steps, at the same count', () => {
    const { grid, known } = view([{ x1: 4, y1: 0, x2: 4, y2: 7, reach: 0.25 }], 9, 9)
    const start = cellAt(grid, 2.5, 2.5)
    const reach = floodReach(grid, start, 6, known)
    for (let i = 0; i < grid.cell.length; i++) {
      const steps = floodPath(grid, start, i, known)?.length
      expect(reach.get(i)).toBe(steps !== undefined && steps <= 6 ? steps : undefined)
    }
    expect(reach.get(cellAt(grid, 3.5, 3.5))).toBe(1)
    expect(reach.size).toBeLessThan(81)
  })

  it('says which cell each one is reached from: one step nearer, across an open edge', () => {
    const { grid, known } = view([{ x1: 4, y1: 0, x2: 4, y2: 7, reach: 0.25 }], 9, 9)
    const start = cellAt(grid, 2.5, 2.5)
    const from = new Map<number, number>()
    const reach = floodReach(grid, start, 6, known, { from })
    expect(from.has(start)).toBe(false)
    expect(from.size).toBe(reach.size - 1)
    for (const [cell, before] of from) {
      expect(reach.get(before)).toBe(reach.get(cell)! - 1)
      expect(floodPath(grid, before, cell, known)).toHaveLength(1)
    }
  })

  it('walks no farther out of its way than it must, and turns as little as it can', () => {
    const { grid, known } = view([], 11, 11)
    const start = cellAt(grid, 5.5, 5.5)
    const from = new Map<number, number>()
    floodReach(grid, start, 5, known, { from })
    const walk = (x: number, y: number) => {
      const cells = [cellAt(grid, x + 0.5, y + 0.5)]
      while (cells[0] !== start) cells.unshift(from.get(cells[0])!)
      return cells.map((i) => [i % 11, Math.floor(i / 11)])
    }
    expect(walk(5, 0)).toEqual([5, 4, 3, 2, 1, 0].map((y) => [5, y]))
    expect(walk(10, 10)).toEqual([5, 6, 7, 8, 9, 10].map((n) => [n, n]))
    for (const [x, y] of [[6, 10], [0, 4], [2, 9], [8, 0]]) {
      const cells = walk(x, y)
      const turns = cells.slice(2).filter(([cx, cy], i) => {
        const [bx, by] = cells[i + 1]
        const [ax, ay] = cells[i]
        return cx - bx !== bx - ax || cy - by !== by - ay
      })
      expect(turns.length).toBeLessThanOrEqual(1)
    }
  })

  it('stops at a wall and a shut door, and goes through an open one', () => {
    const { grid, known } = view(room, 6, 5)
    const start = cellAt(grid, 1.5, 2.5)
    const past = cellAt(grid, 4.5, 2.5)
    expect(floodReach(grid, start, 20, known).has(past)).toBe(false)
    expect(floodReach(grid, start, 20, known, { doors: true }).get(past)).toBe(3)
  })

  it('stops at ground the players do not have', () => {
    const { grid } = view([], 8, 1)
    const reach = floodReach(grid, 0, 7, (i) => i < 4)
    expect([...reach.keys()]).toEqual([0, 1, 2, 3])
  })

  it('leaves out a cell the token’s own width does not fit', () => {
    // A corridor two wide that narrows to one from x = 4.
    const { grid, known } = view([], 8, 2, (x, y) => x < 4 || y < 1)
    const start = cellAt(grid, 0.5, 0.5)
    const large = floodReach(grid, start, 7, known, { cells: 2 })
    expect(large.has(cellAt(grid, 2.5, 0.5))).toBe(true)
    expect(large.has(cellAt(grid, 3.5, 0.5))).toBe(false)
    expect(floodReach(grid, start, 7, known).get(cellAt(grid, 6.5, 0.5))).toBe(6)
  })
})
