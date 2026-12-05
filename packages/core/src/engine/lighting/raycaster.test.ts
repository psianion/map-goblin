import { describe, it, expect } from 'vitest'
import { extractMoveSegments, extractWallSegments, layerBlockingLines } from './raycaster'
import { resolveDoors, resolveWalls } from '../../shared/wallResolve'
import type { DungeonLayer } from '../../store/types'

describe('extractWallSegments', () => {
  it('extracts segments from standalone walls with normal wallType', () => {
    const layer = {
      type: 'dungeon' as const,
      children: [],
      standaloneWalls: [
        { id: 'w1', points: [[0, 0], [100, 0]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', width: 2, roughness: 0 },
      ],
      mergedFloor: null,
    } as unknown as DungeonLayer

    const segs = extractWallSegments([layer])
    expect(segs).toHaveLength(1)
  })

  it('skips walls with terrain wallType', () => {
    const layer = {
      type: 'dungeon' as const,
      children: [],
      standaloneWalls: [
        { id: 'w1', points: [[0, 0], [100, 0]] as [number, number][], wallType: 'terrain', direction: 'both', color: '#000', width: 2, roughness: 0 },
      ],
      mergedFloor: null,
    } as unknown as DungeonLayer

    const segs = extractWallSegments([layer])
    expect(segs).toHaveLength(0)
  })

  it('open door creates gap — light passes through', () => {
    const layer = {
      type: 'dungeon' as const,
      children: [
        { id: 'd1', childType: 'door', visible: true, wallId: 'w1', position: [50, 0] as [number, number], angle: 0, width: 20, style: 'single', state: 'open', isSecret: false, name: 'Door 1' },
      ],
      standaloneWalls: [
        { id: 'w1', points: [[0, 0], [100, 0]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', width: 2, roughness: 0 },
      ],
      mergedFloor: null,
    } as unknown as DungeonLayer

    const segs = extractWallSegments([layer])
    // Wall split into 2 sub-segments (before and after door gap)
    // Open door segment is NOT included (blocksLight = false)
    expect(segs).toHaveLength(2)
    // Total wall length should be less than 100 (gap removed)
    const totalLen = segs.reduce((sum, s) => sum + Math.abs(s.x2 - s.x1) + Math.abs(s.y2 - s.y1), 0)
    expect(totalLen).toBeLessThan(100)
  })

  it('closed door blocks light — no gap', () => {
    const layer = {
      type: 'dungeon' as const,
      children: [
        { id: 'd1', childType: 'door', visible: true, wallId: 'w1', position: [50, 0] as [number, number], angle: 0, width: 20, style: 'single', state: 'closed', isSecret: false, name: 'Door 1' },
      ],
      standaloneWalls: [
        { id: 'w1', points: [[0, 0], [100, 0]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', width: 2, roughness: 0 },
      ],
      mergedFloor: null,
    } as unknown as DungeonLayer

    const segs = extractWallSegments([layer])
    // 2 wall sub-segments + 1 closed door segment (all block light) = 3
    expect(segs).toHaveLength(3)
  })

  it('blocks light along every floor-ring edge', () => {
    const layer = {
      id: 'floor-only',
      type: 'dungeon' as const,
      children: [],
      standaloneWalls: [],
      mergedFloor: [[[0, 0], [100, 0], [100, 100], [0, 100]] as [number, number][]],
    } as unknown as DungeonLayer

    expect(extractWallSegments([layer])).toHaveLength(4)
  })

  it('open door on a floor-ring edge passes light', () => {
    const layer = {
      id: 'floor-door',
      type: 'dungeon' as const,
      children: [
        { id: 'd1', childType: 'door', visible: true, wallId: '', position: [50, 0] as [number, number], angle: 0, width: 20, style: 'single', state: 'open', isSecret: false, name: 'Door 1' },
      ],
      standaloneWalls: [],
      mergedFloor: [[[0, 0], [100, 0], [100, 100], [0, 100]] as [number, number][]],
    } as unknown as DungeonLayer

    // 3 intact edges + 2 stubs either side of the gap; the open door blocks nothing.
    expect(extractWallSegments([layer])).toHaveLength(5)
  })

  describe('door mid-hallway (corridor edge produced by the union)', () => {
    // Two rooms joined by a corridor, unioned into one ring — the shared edges
    // between the touching shapes are gone, so the corridor's long side is a
    // single ring edge with no standalone wall anywhere near it. That edge is
    // what a hallway door has to anchor to.
    //          (0,0)──────(40,0)      (100,0)──────(140,0)
    //            │           │           │            │
    //            │        (40,40)────(100,40)         │   ← corridor top edge
    //            │                                    │
    //          (0,80)────(40,80)   (100,80)────(140,80)   ← corridor bottom edge
    const hallwayRing: [number, number][] = [
      [0, 0], [40, 0], [40, 40], [100, 40], [100, 0], [140, 0],
      [140, 80], [100, 80], [100, 60], [40, 60], [40, 80], [0, 80],
    ]

    function layerWithDoor(state: string | null) {
      return {
        id: 'hallway',
        type: 'dungeon' as const,
        children: state
          ? [{ id: 'd1', childType: 'door', visible: true, wallId: '', position: [70, 40] as [number, number], angle: 0, width: 20, style: 'single', state, isSecret: false, name: 'Hall door' }]
          : [],
        standaloneWalls: [],
        mergedFloor: [hallwayRing],
      } as unknown as DungeonLayer
    }

    it('closed door on the corridor edge occludes', () => {
      const bare = extractWallSegments([layerWithDoor(null)]).length
      // Corridor edge split into 2 stubs + the closed door itself.
      expect(extractWallSegments([layerWithDoor('closed')])).toHaveLength(bare + 2)
    })

    it('open door on the corridor edge passes light', () => {
      const bare = extractWallSegments([layerWithDoor(null)]).length
      const open = extractWallSegments([layerWithDoor('open')])
      // 2 stubs replace 1 edge, and the doorway contributes nothing.
      expect(open).toHaveLength(bare + 1)

      const length = (segs: typeof open) =>
        segs.reduce((sum, s) => sum + Math.hypot(s.x2 - s.x1, s.y2 - s.y1), 0)
      const bareLength = length(extractWallSegments([layerWithDoor(null)]))
      expect(length(open)).toBeCloseTo(bareLength - 20, 5)
    })
  })

  describe('a doorway is the door span, not every wall standing near it', () => {
    // Wall, the short wall the door fills, wall — the way a map is drawn. The
    // jambs start at exactly `width / 2` from the door centre, inside the
    // perpendicular reach the aperture rule searches with. One cell in front of
    // the whole run is a `mergedFloor` ring edge spanning the doorway.
    const layerWithDoor = (state: string) =>
      ({
        id: `jamb-${state}`,
        type: 'dungeon' as const,
        children: [
          { id: 'd1', childType: 'door', visible: true, wallId: 'doorway', position: [50, 0] as [number, number], angle: 0, width: 20, style: 'single', state, isSecret: false, name: 'Door 1' },
        ],
        standaloneWalls: [
          { id: 'left', points: [[0, 0], [40, 0]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', width: 2, roughness: 0 },
          { id: 'doorway', points: [[40, 0], [60, 0]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', width: 2, roughness: 0 },
          { id: 'right', points: [[60, 0], [100, 0]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', width: 2, roughness: 0 },
        ],
        mergedFloor: [[[0, 10], [100, 10], [100, 110], [0, 110]] as [number, number][]],
      }) as unknown as DungeonLayer

    /** Does any light-blocking segment stand between these two points? */
    const blocked = (segs: ReturnType<typeof extractWallSegments>, from: [number, number], to: [number, number]) =>
      segs.some((s) => {
        const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx
        const d1x = to[0] - from[0], d1y = to[1] - from[1]
        const d2x = s.x2 - s.x1, d2y = s.y2 - s.y1
        const denom = cross(d1x, d1y, d2x, d2y)
        if (Math.abs(denom) < 1e-9) return false
        const t = cross(s.x1 - from[0], s.y1 - from[1], d2x, d2y) / denom
        const u = cross(s.x1 - from[0], s.y1 - from[1], d1x, d1y) / denom
        return t > 0 && t < 1 && u > 0 && u < 1
      })

    it('a ray through the jamb is blocked with the door open', () => {
      const segs = extractWallSegments([layerWithDoor('open')])
      // x=35 is off the door's span (40..60) but within `width / 2` of its centre.
      expect(blocked(segs, [35, -20], [35, 5])).toBe(true)
      // The ring edge one cell in front is holed only across the same span.
      expect(blocked(segs, [35, 5], [35, 30])).toBe(true)
    })

    it('a ray through the door span passes with the door open', () => {
      const segs = extractWallSegments([layerWithDoor('open')])
      expect(blocked(segs, [50, -20], [50, 30])).toBe(false)
    })

    it('every ray is blocked with the door closed', () => {
      const segs = extractWallSegments([layerWithDoor('closed')])
      expect(blocked(segs, [50, -20], [50, 30])).toBe(true)
      expect(blocked(segs, [30, -20], [30, 30])).toBe(true)
    })
  })
})

describe('a door on its own piece across a corridor', () => {
  // A corridor two cells wide, walls on y = 6 and y = 8; the door's piece stops short of both.
  const corridor = (door: Record<string, unknown>) =>
    ({
      id: 'corridor',
      type: 'dungeon' as const,
      children: [
        { id: 'd1', childType: 'door', visible: true, wallId: 'piece', position: [10, 7] as [number, number], angle: Math.PI / 2, width: 0.95, style: 'double', state: 'closed', isSecret: false, freestanding: true, name: 'Door 1', ...door },
      ],
      standaloneWalls: [
        { id: 'n', points: [[0, 6], [20, 6]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 },
        { id: 's', points: [[0, 8], [20, 8]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 },
        { id: 'piece', points: [[10, 6.52], [10, 7.47]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 },
      ],
      mergedFloor: null,
    }) as unknown as DungeonLayer

  /** The stretch of x = 10 the segments cover, as [from, to] runs in y, merged. */
  const across = (segs: { x1: number; y1: number; x2: number; y2: number }[]) => {
    const runs = segs
      .filter((s) => Math.abs(s.x1 - 10) < 1e-9 && Math.abs(s.x2 - 10) < 1e-9)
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

  it('shut: the door blocks walking from wall line to wall line', () => {
    const move = extractMoveSegments([corridor({})]).filter((s) => s.doorId === 'd1')
    const runs = across(move)
    expect(runs).toHaveLength(1)
    expect(runs[0][0]).toBeCloseTo(6, 9)
    expect(runs[0][1]).toBeCloseTo(8, 9)
  })

  it('open: nothing at the door blocks walking, and its two joins still block sight', () => {
    const layer = corridor({ state: 'open' })
    expect(across(extractMoveSegments([layer]))).toEqual([])
    const sight = across(extractWallSegments([layer], 'sight'))
    expect(sight).toHaveLength(2)
    expect(sight[0][0]).toBeCloseTo(6, 9)
    expect(sight[0][1]).toBeCloseTo(6.52, 9)
    expect(sight[1][0]).toBeCloseTo(7.47, 9)
    expect(sight[1][1]).toBeCloseTo(8, 9)
  })

  it('an archway is walked through as an open door is', () => {
    const layer = corridor({ style: 'archway' })
    expect(across(extractMoveSegments([layer]))).toEqual([])
    expect(across(extractWallSegments([layer], 'sight'))).toHaveLength(2)
  })

  it('a door stored wider than its piece is as wide as its piece', () => {
    // Double 2 to 6 on "Rooms repro": width 2 on a piece of about 0.9, in a corridor's mouth.
    const mouth = ({
      id: 'mouth',
      type: 'dungeon' as const,
      children: [
        { id: 'd1', childType: 'door', visible: true, wallId: 'piece', position: [10.16, 7.05] as [number, number], angle: Math.PI / 2, width: 2, style: 'double', state: 'closed', isSecret: false, freestanding: true, name: 'Double 2' },
      ],
      standaloneWalls: [
        // The room's wall the corridor leaves from, on x = 10, and the corridor's two walls.
        { id: 'up', points: [[10, 0], [10, 6]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 },
        { id: 'down', points: [[10, 8], [10, 14]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 },
        { id: 'n', points: [[10, 6], [20, 6]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 },
        { id: 's', points: [[10, 8], [20, 8]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 },
        { id: 'piece', points: [[10.16, 6.6], [10.16, 7.5]] as [number, number][], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 },
      ],
      mergedFloor: null,
    }) as unknown as DungeonLayer
    const at = (x: number, segs: { x1: number; y1: number; x2: number; y2: number }[]) =>
      across(segs.map((s) => ({ ...s, x1: s.x1 - x + 10, x2: s.x2 - x + 10 })))

    expect(resolveDoors(mouth, resolveWalls(mouth))[0].door.width).toBeCloseTo(0.9, 9)

    // The door's own line is the piece, 0.9; its joins carry the shut door on to both walls.
    const doorLines = layerBlockingLines(mouth).filter((s) => s.sourceId === 'd1')
    const own = at(10.16, doorLines.map((s) => ({ x1: s.points[0][0], y1: s.points[0][1], x2: s.points[1][0], y2: s.points[1][1] })))
    expect(own).toHaveLength(1)
    expect(own[0][0]).toBeCloseTo(6.6, 9)
    expect(own[0][1]).toBeCloseTo(7.5, 9)
    const shut = at(10.16, extractMoveSegments([mouth]).filter((s) => s.doorId === 'd1'))
    expect(shut).toHaveLength(1)
    expect(shut[0][0]).toBeCloseTo(6, 9)
    expect(shut[0][1]).toBeCloseTo(8, 9)

    // The room's wall beside the mouth is not cut by it, shut or open.
    for (const state of ['closed', 'open']) {
      const layer = { ...mouth, id: `mouth-${state}`, children: [{ ...mouth.children[0], state }] } as DungeonLayer
      const room = extractMoveSegments([layer]).filter((s) => Math.abs(s.x1 - 10) < 1e-9 && Math.abs(s.x2 - 10) < 1e-9)
      expect(room.every((s) => s.doorId === undefined)).toBe(true)
      expect(across(room)).toEqual([[0, 6], [8, 14]])
      expect(across(extractWallSegments([layer], 'sight'))).toEqual([[0, 6], [8, 14]])
    }
  })

  it('a door not shown leaves plain wall across the whole doorway', () => {
    const move = extractMoveSegments([corridor({ visible: false })]).filter((s) => Math.abs(s.x1 - 10) < 1e-9 && Math.abs(s.x2 - 10) < 1e-9)
    expect(move.every((s) => s.doorId === undefined)).toBe(true)
    const runs = across(move)
    expect(runs).toHaveLength(1)
    expect(runs[0][0]).toBeCloseTo(6, 9)
    expect(runs[0][1]).toBeCloseTo(8, 9)
  })
})
