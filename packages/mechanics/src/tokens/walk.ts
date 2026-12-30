// The walk grid (table fix pass §2.1, §2.3): where a player's token may stand and how it gets
// there. The server derives the grid from the map (`session/server/src/fog/walk.ts`); this file
// is the pure half, so the grid, its pass bits and the flood are testable without a map.
//
// One cell per grid square of the scene's frame. A cell is no ground, solid (ground with rock or
// a wall through its centre) or standable. Each cell has a pass bit toward each of its eight
// neighbours: set when the straight step between the two centres touches no blocker. A cell whose
// centre is cut off stands all the same when at least half of it is clear (`halfSquares`). A blocker
// is a wall span, a shut door span (carrying its door id) or a raised edge whose crossing kind
// refuses (carrying its refusal), so a re-flood can open doors or crossings and name what stood
// in the way.

import { DOOR_CLOSED, DOOR_LOCKED, refusal } from '../doors/types'
import { MOVE_BLOCKED, OUTSIDE_MAP, ROOM_UNEXPLORED, SOLID_GROUND } from './types'

/** A line that stops walking. */
export interface WalkBlocker {
  x1: number
  y1: number
  x2: number
  y2: number
  /** A shut door's span: the door's id, so a refusal can name it. */
  doorId?: string
  /** A refusing raised edge: the refusal a move stopped here answers with. */
  crossing?: string
  /**
   * Walls only: how near a cell centre may come before the cell is solid. A door or crossing
   * never makes a cell solid.
   */
  reach?: number
  /** Cave rock only: the reach on the rock's outer side, where `outside(x, y)` holds. */
  outerReach?: number
  outside?: (x: number, y: number) => boolean
  /**
   * Cave rock only: its reach on the floor side gives way to a passage. A floor-side centre
   * inside `reach` stays standable where `open(x, y)` holds (a tunnel too narrow for any centre
   * in it to sit clear of the rock); elsewhere it is solid unless it is the only way between
   * two stretches of standable ground (see `settleRock`).
   */
  open?: (x: number, y: number) => boolean
}

export const NO_GROUND = 0
export const SOLID = 1
export const STANDABLE = 2
/** While building only: floor under a cave's rock, solid unless a passage needs it. */
const UNDER_ROCK = 3

/** Bits of `WalkGrid.edge`: what blocks the step. */
export const BY_WALL = 1
export const BY_DOOR = 2
export const BY_CROSSING = 4

/** The four forward steps; the other four are these read from the neighbour. */
const FORWARD: readonly [number, number][] = [
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
]

export interface WalkGrid {
  minX: number
  minY: number
  cols: number
  rows: number
  /** Per cell: `NO_GROUND`, `SOLID` or `STANDABLE`. */
  cell: Uint8Array
  /** Per cell and forward step (`cell * 4 + k`): what blocks it, as `BY_*` bits; 0 = open. */
  edge: Uint8Array
  /** Edge index → the first door id on it. */
  doors: Map<number, string>
  /** Edge index → the refusal of the first refusing crossing on it. */
  crossings: Map<number, string>
  /**
   * Per cell: 1 where the cell stands on its free side, its centre not on walkable floor (a
   * square at least half clear of the walls, or the free side of one a passage needs).
   */
  offCentre: Uint8Array
  /**
   * Per `offCentre` cell: where it stands, on its free side. A sample of its standing part, the
   * one nearest that part's middle: where sight finds the square, and where a token on it looks
   * from.
   */
  spots: Map<number, { x: number; y: number }>
}

/**
 * Builds a grid over the frame. `ground(x, y)` is asked once per cell centre, and again at the
 * samples of a cell by walls or ground whose centre does not stand (`halfSquares`); `covered(x, y)`,
 * asked only there, holds where a sample is not floor all the same (inside a blocking prop).
 * Blockers are rasterised over their own box, so the cost follows the walls drawn, not the
 * frame's area.
 */
export function buildWalkGrid(
  frame: { minX: number; minY: number; maxX: number; maxY: number },
  ground: (x: number, y: number) => boolean,
  blockers: readonly WalkBlocker[],
  covered?: (x: number, y: number) => boolean,
): WalkGrid {
  const minX = Math.floor(frame.minX)
  const minY = Math.floor(frame.minY)
  const cols = Math.max(0, Math.ceil(frame.maxX) - minX)
  const rows = Math.max(0, Math.ceil(frame.maxY) - minY)
  const cell = new Uint8Array(cols * rows)
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (ground(minX + col + 0.5, minY + row + 0.5)) cell[row * cols + col] = STANDABLE
    }
  }
  const grid: WalkGrid = {
    minX,
    minY,
    cols,
    rows,
    cell,
    edge: new Uint8Array(cols * rows * 4),
    doors: new Map(),
    crossings: new Map(),
    offCentre: new Uint8Array(cols * rows),
    spots: new Map(),
  }
  // Per cell: the blockers whose box (padded as `addBlocker` pads it) covers it, by index.
  const near: (number[] | undefined)[] = new Array(cols * rows)
  blockers.forEach((b, k) => addBlocker(grid, b, k, near))
  const half = halfSquares(grid, ground, blockers, near, covered)
  settleRock(grid)
  for (const i of half.changed) {
    if (cell[i] !== STANDABLE) {
      half.restore(i)
      continue
    }
    grid.offCentre[i] = 1
    grid.spots.set(i, spotOf(grid, i, half.parts.get(i)!))
  }
  return grid
}

/** The sample of a standing part nearest the part's middle. */
function spotOf(grid: WalkGrid, i: number, part: Uint8Array): { x: number; y: number } {
  let [sx, sy, n] = [0, 0, 0]
  for (let s = 0; s < SAMPLES; s++) {
    if (!part[s]) continue
    sx += sampleX(grid, i, s)
    sy += sampleY(grid, i, s)
    n++
  }
  const [mx, my] = [sx / n, sy / n]
  let best = { x: mx, y: my }
  let bestD = Infinity
  for (let s = 0; s < SAMPLES; s++) {
    if (!part[s]) continue
    const [x, y] = [sampleX(grid, i, s), sampleY(grid, i, s)]
    const d = (x - mx) ** 2 + (y - my) ** 2
    if (d < bestD) {
      best = { x, y }
      bestD = d
    }
  }
  return best
}

function addBlocker(grid: WalkGrid, b: WalkBlocker, k: number, near: (number[] | undefined)[]): void {
  const { minX, minY, cols, rows, cell, edge } = grid
  const pad = Math.max(1, b.reach ?? 0, b.outerReach ?? 0) + 0.5
  const c0 = Math.max(0, Math.floor(Math.min(b.x1, b.x2) - pad - minX))
  const c1 = Math.min(cols - 1, Math.floor(Math.max(b.x1, b.x2) + pad - minX))
  const r0 = Math.max(0, Math.floor(Math.min(b.y1, b.y2) - pad - minY))
  const r1 = Math.min(rows - 1, Math.floor(Math.max(b.y1, b.y2) + pad - minY))
  const bit = b.doorId ? BY_DOOR : b.crossing ? BY_CROSSING : BY_WALL
  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      const i = row * cols + col
      const x = minX + col + 0.5
      const y = minY + row + 0.5
      const list = near[i]
      if (list) list.push(k)
      else near[i] = [k]
      if (bit === BY_WALL && (cell[i] === STANDABLE || cell[i] === UNDER_ROCK)) {
        const outer = b.outerReach !== undefined && !!b.outside?.(x, y)
        const reach = (outer ? b.outerReach : b.reach) ?? 0
        if (reach > 0 && distanceToSegment(x, y, b) < reach) {
          if (outer || !b.open) cell[i] = SOLID
          else if (cell[i] === STANDABLE && !b.open(x, y)) cell[i] = UNDER_ROCK
        }
      }
      for (let k = 0; k < 4; k++) {
        const [dx, dy] = FORWARD[k]
        const nc = col + dx
        const nr = row + dy
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
        if (!touches(x, y, x + dx, y + dy, b)) continue
        const e = i * 4 + k
        edge[e] |= bit
        if (bit === BY_DOOR && !grid.doors.has(e)) grid.doors.set(e, b.doorId!)
        if (bit === BY_CROSSING && !grid.crossings.has(e)) grid.crossings.set(e, b.crossing!)
      }
    }
  }
}

/** A cell whose centre does not stand is read again on a SIDE × SIDE lattice of samples. */
const SIDE = 8
const SAMPLES = SIDE * SIDE
/** Half the spacing between samples. */
const HALF_STEP = 0.5 / SIDE
const NONE: readonly number[] = []

/**
 * A square at least half clear of the walls stands, though its centre does not. A cave corridor
 * drawn across a grid line covers half of each square it runs through, and the rock along it
 * reaches every centre in it: read by the centres alone, nobody walks there.
 *
 * Every cell whose centre does not stand (solid, under the rock, or no ground but beside ground,
 * or beside such a square with free floor in it) is read again on a lattice of samples. A sample
 * is free on ground, not `covered`, and out of every wall's reach (read as `addBlocker` reads
 * it, `open` asked once at the cell's centre).
 * Free samples join where the short line between them touches no blocker at all, and the cell's
 * standing part is its largest part. Half the samples or more: the cell stands. An eighth or
 * more: it is floor under the rock, for `settleRock` to open as the only way between two areas.
 * A cell already under the rock that stays short of half is left as it is, steps and all.
 *
 * The steps of each cell changed here are worked out again from the parts (`restep`). Returns
 * the cells changed, and how to put back as it was one that `settleRock` left closed (no ground
 * stays no ground, steps and all).
 */
function halfSquares(
  grid: WalkGrid,
  ground: (x: number, y: number) => boolean,
  blockers: readonly WalkBlocker[],
  near: readonly (number[] | undefined)[],
  covered: ((x: number, y: number) => boolean) | undefined,
): { changed: number[]; parts: ReadonlyMap<number, Uint8Array>; restore: (i: number) => void } {
  const { cols, rows, cell, edge } = grid
  const before = cell.slice()
  const parts = new Map<number, Uint8Array>()
  const looked = new Uint8Array(cols * rows)
  const queue: number[] = []
  for (let i = 0; i < cols * rows; i++) {
    const was = before[i]
    if (was === STANDABLE || (was === NO_GROUND && !groundBeside(grid, before, i))) continue
    looked[i] = 1
    queue.push(i)
  }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]
    const was = before[i]
    const { part, size, free } = standingPart(grid, i, ground, blockers, near[i] ?? NONE, covered)
    // Floor no centre stands on runs on into the squares beside: a corridor drawn across a grid
    // line has no centre on it along its whole length.
    if (free > 0) {
      eachStep(grid, i, (j) => {
        if (looked[j] || before[j] !== NO_GROUND) return
        looked[j] = 1
        queue.push(j)
      })
    }
    if (size * 2 >= SAMPLES) cell[i] = STANDABLE
    else if (size * 8 >= SAMPLES && was !== UNDER_ROCK) cell[i] = UNDER_ROCK
    else continue
    parts.set(i, part)
  }
  if (parts.size === 0) return { changed: [], parts, restore: () => {} }
  const edgeBefore = edge.slice()
  const doorsBefore = new Map(grid.doors)
  const crossingsBefore = new Map(grid.crossings)
  // Floor under the rock whose centre has a clear line to its part: the centre is on the part's
  // side, so the steps its centre had open still lead to the part.
  const kept = new Set<number>()
  for (const [i, part] of parts) {
    if (before[i] !== UNDER_ROCK) continue
    const list = near[i] ?? NONE
    const cx = grid.minX + (i % cols) + 0.5
    const cy = grid.minY + Math.floor(i / cols) + 0.5
    for (let s = 0; s < SAMPLES; s++) {
      if (!part[s]) continue
      const sx = sampleX(grid, i, s)
      const sy = sampleY(grid, i, s)
      if (list.some((n) => touches(cx, cy, sx, sy, blockers[n]))) continue
      kept.add(i)
      break
    }
  }
  for (const [i, part] of parts) restep(grid, i, part, parts, kept, before, ground, blockers, near[i] ?? NONE)
  const restore = (i: number): void => {
    cell[i] = before[i]
    eachStep(grid, i, (_j, e) => {
      edge[e] = edgeBefore[e]
      const door = doorsBefore.get(e)
      if (door === undefined) grid.doors.delete(e)
      else grid.doors.set(e, door)
      const crossing = crossingsBefore.get(e)
      if (crossing === undefined) grid.crossings.delete(e)
      else grid.crossings.set(e, crossing)
    })
  }
  return { changed: [...parts.keys()], parts, restore }
}

/** Whether any of a cell's eight neighbours has ground. */
function groundBeside(grid: WalkGrid, cell: Uint8Array, i: number): boolean {
  const { cols, rows } = grid
  const col = i % cols
  const row = (i - col) / cols
  for (let r = row - 1; r <= row + 1; r++) {
    for (let c = col - 1; c <= col + 1; c++) {
      if (c < 0 || r < 0 || c >= cols || r >= rows || (c === col && r === row)) continue
      if (cell[r * cols + c] !== NO_GROUND) return true
    }
  }
  return false
}

/** Sample `s` of cell `i`. */
const sampleX = (grid: WalkGrid, i: number, s: number): number => grid.minX + (i % grid.cols) + ((s % SIDE) + 0.5) / SIDE
const sampleY = (grid: WalkGrid, i: number, s: number): number => grid.minY + Math.floor(i / grid.cols) + (Math.floor(s / SIDE) + 0.5) / SIDE

/** How many of a cell's samples are free, and, marked in `part`, its largest part (the first on a tie). */
function standingPart(
  grid: WalkGrid,
  i: number,
  ground: (x: number, y: number) => boolean,
  blockers: readonly WalkBlocker[],
  list: readonly number[],
  covered: ((x: number, y: number) => boolean) | undefined,
): { part: Uint8Array; size: number; free: number } {
  const x0 = grid.minX + (i % grid.cols)
  const y0 = grid.minY + Math.floor(i / grid.cols)
  // The lines through the cell, and the walls whose reach comes into it.
  const lines: WalkBlocker[] = []
  const walls: WalkBlocker[] = []
  for (const k of list) {
    const b = blockers[k]
    if (boxMeets(b, x0, y0, 0)) lines.push(b)
    if (b.doorId || b.crossing) continue
    const far = Math.max(b.reach ?? 0, b.outerReach ?? 0)
    if (far > 0 && boxMeets(b, x0, y0, far + HALF_STEP)) walls.push(b)
  }
  const opens = new Map<(x: number, y: number) => boolean, boolean>()
  const openHere = (open: (x: number, y: number) => boolean): boolean => {
    let v = opens.get(open)
    if (v === undefined) opens.set(open, (v = open(x0 + 0.5, y0 + 0.5)))
    return v
  }
  const free = new Uint8Array(SAMPLES)
  let freeCount = 0
  for (let s = 0; s < SAMPLES; s++) {
    const x = sampleX(grid, i, s)
    const y = sampleY(grid, i, s)
    if (inReach(x, y, walls, openHere) || !ground(x, y) || covered?.(x, y)) continue
    free[s] = 1
    freeCount++
  }
  const label = new Int8Array(SAMPLES).fill(-1)
  const stack = new Int32Array(SAMPLES)
  let best = -1
  let bestSize = 0
  let next = 0
  for (let s = 0; s < SAMPLES; s++) {
    if (!free[s] || label[s] !== -1) continue
    const id = next++
    label[s] = id
    let size = 0
    let top = 0
    stack[top++] = s
    while (top > 0) {
      const t = stack[--top]
      size++
      const tc = t % SIDE
      const tr = (t - tc) / SIDE
      for (const [dc, dr] of SIDES) {
        const uc = tc + dc
        const ur = tr + dr
        if (uc < 0 || ur < 0 || uc >= SIDE || ur >= SIDE) continue
        const u = ur * SIDE + uc
        if (!free[u] || label[u] !== -1) continue
        const ax = sampleX(grid, i, t)
        const ay = sampleY(grid, i, t)
        if (lines.some((b) => touches(ax, ay, sampleX(grid, i, u), sampleY(grid, i, u), b))) continue
        label[u] = id
        stack[top++] = u
      }
    }
    if (size > bestSize) {
      best = id
      bestSize = size
    }
  }
  const part = new Uint8Array(SAMPLES)
  if (best >= 0) for (let s = 0; s < SAMPLES; s++) if (label[s] === best) part[s] = 1
  return { part, size: bestSize, free: freeCount }
}

const SIDES: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]

/**
 * Whether a sample lies within a wall's reach, read as `addBlocker` reads a centre. A sample
 * stands for its own small square: it is clear only when that square is, so it must lie half a
 * sample's spacing further off than the reach itself. A square a wall covers more than half of
 * never counts as half free by rounding.
 */
function inReach(
  x: number,
  y: number,
  walls: readonly WalkBlocker[],
  openHere: (open: (x: number, y: number) => boolean) => boolean,
): boolean {
  for (const b of walls) {
    const reach = b.reach ?? 0
    const d = distanceToSegment(x, y, b) - HALF_STEP
    if (d >= Math.max(reach, b.outerReach ?? 0)) continue
    if (b.outerReach !== undefined && b.outside?.(x, y)) {
      if (b.outerReach > 0 && d < b.outerReach) return true
      continue
    }
    if (reach > 0 && d < reach && !(b.open && openHere(b.open))) return true
  }
  return false
}

/** Whether a blocker's box, grown by `pad`, meets the unit cell at (x0, y0). */
function boxMeets(b: WalkBlocker, x0: number, y0: number, pad: number): boolean {
  return (
    Math.max(b.x1, b.x2) + pad >= x0 - EPS &&
    Math.min(b.x1, b.x2) - pad <= x0 + 1 + EPS &&
    Math.max(b.y1, b.y2) + pad >= y0 - EPS &&
    Math.min(b.y1, b.y2) - pad <= y0 + 1 + EPS
  )
}

/**
 * The eight steps of a cell `halfSquares` changed, worked out from the parts: a step is open
 * when a sample of this cell's part and the facing sample of the neighbour's (across the shared
 * side, or the one corner pair for a diagonal) are joined by a line that touches no blocker.
 * Else it is stopped by doors or crossings when some pair is stopped by nothing else (naming
 * them as the centre line would), else by a wall. A neighbour whose centre is floor stands at
 * its centre: its part is the samples on ground its centre has a clear line to. A step that was
 * open between two centres on their parts' side (`kept`, or a neighbour standing at its centre)
 * stays open; a step to a solid or groundless neighbour is left as it is.
 */
function restep(
  grid: WalkGrid,
  i: number,
  part: Uint8Array,
  parts: ReadonlyMap<number, Uint8Array>,
  kept: ReadonlySet<number>,
  before: Uint8Array,
  ground: (x: number, y: number) => boolean,
  blockers: readonly WalkBlocker[],
  list: readonly number[],
): void {
  const { cols, rows, edge } = grid
  const col = i % cols
  const row = (i - col) / cols
  for (let k = 0; k < 8; k++) {
    const forward = k < 4
    const [fx, fy] = forward ? FORWARD[k] : FORWARD[k - 4]
    const dx = forward ? fx : -fx
    const dy = forward ? fy : -fy
    const nc = col + dx
    const nr = row + dy
    if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
    const j = nr * cols + nc
    const other = parts.get(j)
    // Between two changed cells the step is worked out once, from the lower index.
    if (other && j < i) continue
    const centred = before[j] === STANDABLE || before[j] === UNDER_ROCK
    if (!other && !centred) continue
    const e = forward ? i * 4 + k : j * 4 + (k - 4)
    if (edge[e] === 0 && kept.has(i) && (other ? kept.has(j) : centred)) continue
    const jx = grid.minX + nc + 0.5
    const jy = grid.minY + nr + 0.5
    let open = false
    let bits = 0
    let door: string | undefined
    let crossing: string | undefined
    const pairs = dx !== 0 && dy !== 0 ? 1 : SIDE
    for (let p = 0; p < pairs && !open; p++) {
      const a = facing(dy, p) * SIDE + facing(dx, p)
      const b = facing(-dy, p) * SIDE + facing(-dx, p)
      if (!part[a]) continue
      const ax = sampleX(grid, i, a)
      const ay = sampleY(grid, i, a)
      const bx = sampleX(grid, j, b)
      const by = sampleY(grid, j, b)
      if (other ? !other[b] : !ground(bx, by) || list.some((n) => touches(jx, jy, bx, by, blockers[n]))) continue
      let hit = 0
      let pairDoor: string | undefined
      let pairCrossing: string | undefined
      for (const n of list) {
        const bl = blockers[n]
        if (!touches(ax, ay, bx, by, bl)) continue
        const bit = bl.doorId ? BY_DOOR : bl.crossing ? BY_CROSSING : BY_WALL
        hit |= bit
        if (bit === BY_DOOR && pairDoor === undefined) pairDoor = bl.doorId
        if (bit === BY_CROSSING && pairCrossing === undefined) pairCrossing = bl.crossing
      }
      if (hit === 0) open = true
      else if ((hit & BY_WALL) === 0 && (bits === 0 || hit < bits)) {
        bits = hit
        door = pairDoor
        crossing = pairCrossing
      }
    }
    grid.doors.delete(e)
    grid.crossings.delete(e)
    if (open) edge[e] = 0
    else if (bits !== 0) {
      edge[e] = bits
      if (door !== undefined) grid.doors.set(e, door)
      if (crossing !== undefined) grid.crossings.set(e, crossing)
    } else edge[e] = BY_WALL
  }
}

/** The lattice column (or row) of pair `p` on the side a step leaves by: `d` its sign that way. */
const facing = (d: number, p: number): number => (d > 0 ? SIDE - 1 : d < 0 ? 0 : p)

/**
 * Floor under a cave's rock (`UNDER_ROCK`) is solid, except where it is the only way between
 * two stretches of standable ground: where a tunnel leaves a room, its first cells lie within
 * the rock's reach of the room's own wall, and solid they cut the tunnel off though the map
 * draws it open. The grid holds one centre per cell, so it cannot keep both the rock and that
 * passage; it keeps the passage, and only the cells of the shortest way through.
 *
 * Standable ground is cut into areas by walls alone (doors and crossings are passages here,
 * so the answer holds whatever their state). The areas then grow into the floor under the rock
 * together, a step at a time; where two areas' growth meets, the cells each grew through to
 * get there stand, and the two count as one. What is left under the rock is solid.
 */
function settleRock(grid: WalkGrid): void {
  const { cols, rows, cell, edge } = grid
  const n = cols * rows
  if (!cell.includes(UNDER_ROCK)) return
  // Each cell's area (a standable one's) or the area that grew into it (under the rock).
  const area = new Int32Array(n).fill(-1)
  const from = new Int32Array(n).fill(-1)
  const queue = new Int32Array(n)
  const joined: number[] = []
  const root = (a: number): number => (joined[a] === a ? a : (joined[a] = root(joined[a])))
  let tail = 0
  for (let s = 0; s < n; s++) {
    if (cell[s] !== STANDABLE || area[s] !== -1) continue
    const id = joined.push(joined.length) - 1
    area[s] = id
    let head = tail
    queue[tail++] = s
    while (head < tail) {
      eachStep(grid, queue[head++], (j, e) => {
        if (area[j] !== -1 || cell[j] !== STANDABLE || (edge[e] & BY_WALL) !== 0) return
        area[j] = id
        queue[tail++] = j
      })
    }
  }
  // Every standable cell is queued, in area order; the floor under the rock is grown from them.
  for (let head = 0; head < tail; head++) {
    const i = queue[head]
    eachStep(grid, i, (j, e) => {
      if ((edge[e] & BY_WALL) !== 0 || (cell[j] !== STANDABLE && cell[j] !== UNDER_ROCK)) return
      if (area[j] === -1) {
        area[j] = area[i]
        from[j] = i
        queue[tail++] = j
        return
      }
      if (root(area[j]) === root(area[i])) return
      joined[root(area[j])] = root(area[i])
      for (const end of [i, j]) for (let k = end; k !== -1 && cell[k] === UNDER_ROCK; k = from[k]) cell[k] = STANDABLE
    })
  }
  for (let i = 0; i < n; i++) if (cell[i] === UNDER_ROCK) cell[i] = SOLID
}

/** Calls `visit` with each of a cell's eight neighbours on the grid and the edge index between them. */
function eachStep(grid: WalkGrid, i: number, visit: (j: number, e: number) => void): void {
  const { cols, rows } = grid
  const col = i % cols
  const row = (i - col) / cols
  for (let k = 0; k < 8; k++) {
    const forward = k < 4
    const [dx, dy] = forward ? FORWARD[k] : FORWARD[k - 4]
    const nc = forward ? col + dx : col - dx
    const nr = forward ? row + dy : row - dy
    if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
    const j = nr * cols + nc
    visit(j, forward ? i * 4 + k : j * 4 + (k - 4))
  }
}

/** The edge index between two neighbouring cells. */
function edgeBetween(grid: WalkGrid, a: number, b: number): number {
  let between = -1
  eachStep(grid, a, (j, e) => {
    if (j === b) between = e
  })
  return between
}

const EPS = 1e-9

/** Whether segment p→q touches blocker a→b, end points included. */
function touches(px: number, py: number, qx: number, qy: number, b: WalkBlocker): boolean {
  const rx = qx - px
  const ry = qy - py
  const sx = b.x2 - b.x1
  const sy = b.y2 - b.y1
  const den = rx * sy - ry * sx
  const ax = b.x1 - px
  const ay = b.y1 - py
  if (Math.abs(den) < EPS) {
    // Parallel: they touch only when collinear and overlapping.
    if (Math.abs(ax * ry - ay * rx) > EPS) return false
    const len = rx * rx + ry * ry
    const t0 = (ax * rx + ay * ry) / len
    const t1 = ((b.x2 - px) * rx + (b.y2 - py) * ry) / len
    return Math.max(t0, t1) >= -EPS && Math.min(t0, t1) <= 1 + EPS
  }
  const t = (ax * sy - ay * sx) / den
  const u = (ax * ry - ay * rx) / den
  return t >= -EPS && t <= 1 + EPS && u >= -EPS && u <= 1 + EPS
}

function distanceToSegment(x: number, y: number, b: WalkBlocker): number {
  const dx = b.x2 - b.x1
  const dy = b.y2 - b.y1
  const len = dx * dx + dy * dy
  const t = len > 0 ? Math.max(0, Math.min(1, ((x - b.x1) * dx + (y - b.y1) * dy) / len)) : 0
  return Math.hypot(x - (b.x1 + dx * t), y - (b.y1 + dy * t))
}

/** The cell index under a point, or -1 off the grid. */
export function cellAt(grid: WalkGrid, x: number, y: number): number {
  const col = Math.floor(x - grid.minX)
  const row = Math.floor(y - grid.minY)
  if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return -1
  return row * grid.cols + col
}

/** A cell's centre. */
export function cellCentre(grid: WalkGrid, i: number): { x: number; y: number } {
  return { x: grid.minX + (i % grid.cols) + 0.5, y: grid.minY + Math.floor(i / grid.cols) + 0.5 }
}

/**
 * The cells a token covers standing at (x, y): one for odd widths and tiny, every cell of the
 * square for even ones (D13 snaps those to intersections). -1 for a cell off the grid.
 */
export function coveredCells(grid: WalkGrid, x: number, y: number, cells: number): number[] {
  const width = Math.max(1, Math.round(cells))
  if (width === 1) return [cellAt(grid, x, y)]
  const half = width / 2
  const out: number[] = []
  for (let r = 0; r < width; r++) {
    for (let c = 0; c < width; c++) out.push(cellAt(grid, x - half + c + 0.5, y - half + r + 0.5))
  }
  return out
}

/** The cell a token is flooded from: its centre cell, or for an even width the one up-left of it. */
export function anchorCell(grid: WalkGrid, x: number, y: number, cells: number): number {
  const width = Math.max(1, Math.round(cells))
  return width % 2 === 0 ? cellAt(grid, x - 0.5, y - 0.5) : cellAt(grid, x, y)
}

/** The cells under a token `cells` wide whose anchor ({@link anchorCell}) is `anchor`; -1 for one off the grid. */
export function footprint(grid: WalkGrid, anchor: number, cells: number): number[] {
  const { x, y } = cellCentre(grid, anchor)
  const nudge = Math.max(1, Math.round(cells)) % 2 === 0 ? 0.5 : 0
  return coveredCells(grid, x + nudge, y + nudge, cells)
}

export interface FloodOptions {
  /** Shut doors let the flood through. */
  doors?: boolean
  /** Refusing crossings let the flood through. */
  crossings?: boolean
}

/**
 * Breadth-first from `start` over standable cells `known` holds, along pass bits, stopping at
 * `target`. The start cell always counts, so a token caught in rock can walk out. Returns the
 * path of edge indices from start to target (empty when start is the target), or null when the
 * target is not reached.
 */
export function floodPath(
  grid: WalkGrid,
  start: number,
  target: number,
  known: (i: number) => boolean,
  open: FloodOptions = {},
): number[] | null {
  if (start < 0 || target < 0) return null
  if (start === target) return []
  const { cols, rows, cell, edge } = grid
  const allowed = BY_WALL | (open.doors ? 0 : BY_DOOR) | (open.crossings ? 0 : BY_CROSSING)
  const n = cols * rows
  // Per cell: the edge index it was reached across + 1 (0 = not reached).
  const via = new Int32Array(n)
  const from = new Int32Array(n)
  const queue = new Int32Array(n)
  let head = 0
  let tail = 0
  queue[tail++] = start
  via[start] = -1
  const usable = (i: number): boolean => cell[i] === STANDABLE && known(i)
  while (head < tail) {
    const i = queue[head++]
    const col = i % cols
    const row = (i - col) / cols
    for (let k = 0; k < 8; k++) {
      const forward = k < 4
      const [dx, dy] = forward ? FORWARD[k] : FORWARD[k - 4]
      const nc = forward ? col + dx : col - dx
      const nr = forward ? row + dy : row - dy
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
      const j = nr * cols + nc
      if (via[j] !== 0) continue
      const e = forward ? i * 4 + k : j * 4 + (k - 4)
      if ((edge[e] & allowed) !== 0) continue
      if (j !== target && !usable(j)) continue
      if (j === target && cell[j] !== STANDABLE) continue
      via[j] = e + 1
      from[j] = i
      if (j === target) {
        const path: number[] = []
        for (let at = target; at !== start; at = from[at]) path.push(via[at] - 1)
        return path.reverse()
      }
      queue[tail++] = j
    }
  }
  return null
}

/**
 * Every cell a token `cells` wide can stand on within `maxSteps` of `start`, and the steps to it:
 * {@link floodPath}'s walk, stopped at `maxSteps`. The walk may pass a cell the token's own width
 * does not fit; such a cell is left out. The start is always in, however it stands. `from` is
 * filled with the cell each one but the start was reached from, those left out too: of the
 * equally short walks the straightest, so a path drawn from it does not wander.
 */
export function floodReach(
  grid: WalkGrid,
  start: number,
  maxSteps: number,
  known: (i: number) => boolean,
  open: FloodOptions & { cells?: number; from?: Map<number, number> } = {},
): Map<number, number> {
  const out = new Map<number, number>()
  if (start < 0 || maxSteps < 0) return out
  const { cols, rows, cell, edge } = grid
  const allowed = BY_WALL | (open.doors ? 0 : BY_DOOR) | (open.crossings ? 0 : BY_CROSSING)
  const width = Math.max(1, Math.round(open.cells ?? 1))
  const usable = (i: number): boolean => i >= 0 && cell[i] === STANDABLE && known(i)
  const fits = (i: number): boolean => width === 1 || footprint(grid, i, width).every(usable)
  const steps = new Int32Array(cols * rows).fill(-1)
  const queue = [start]
  // Per cell: how far the walk to it is as drawn, a diagonal longer than a side.
  const drawn = open.from ? new Float32Array(cols * rows) : null
  steps[start] = 0
  out.set(start, 0)
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head]
    if (steps[i] >= maxSteps) break
    const col = i % cols
    const row = (i - col) / cols
    for (let k = 0; k < 8; k++) {
      const forward = k < 4
      const [dx, dy] = forward ? FORWARD[k] : FORWARD[k - 4]
      const nc = forward ? col + dx : col - dx
      const nr = forward ? row + dy : row - dy
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
      const j = nr * cols + nc
      const again = steps[j] !== -1
      if (again ? !drawn || steps[j] !== steps[i] + 1 : !usable(j)) continue
      const e = forward ? i * 4 + k : j * 4 + (k - 4)
      if ((edge[e] & allowed) !== 0) continue
      if (drawn) {
        // A hair shorter for going straight on, so equal walks turn as little as they can.
        const straight = i - (open.from!.get(i) ?? i) === j - i
        const to = drawn[i] + (dx !== 0 && dy !== 0 ? Math.SQRT2 : 1) - (straight ? 1e-3 : 0)
        if (again && to >= drawn[j] - 1e-5) continue
        drawn[j] = to
        open.from!.set(j, i)
      }
      if (again) continue
      steps[j] = steps[i] + 1
      queue.push(j)
      if (fits(j)) out.set(j, steps[j])
    }
  }
  return out
}

/** The first door id along a path, among those `held` allows. */
export function firstDoorOn(grid: WalkGrid, path: readonly number[], held: (doorId: string) => boolean): string | null {
  for (const e of path) {
    if ((grid.edge[e] & BY_DOOR) === 0) continue
    const id = grid.doors.get(e)
    if (id && held(id)) return id
  }
  return null
}

/**
 * The first door on the way to an unknown `target`: a flood with shut doors open, over known
 * standable cells until it passes a door and over any standable cell after. Null when the target
 * is reached with no door behind, or not reached.
 */
export function firstDoorToUnknown(grid: WalkGrid, start: number, target: number, known: (i: number) => boolean): string | null {
  if (start < 0 || target < 0 || start === target) return null
  const { cols, rows, cell, edge } = grid
  const n = cols * rows
  // A state is a cell before any door (i) or after one (i + n); `door` holds the first door edge.
  const seen = new Uint8Array(2 * n)
  const door = new Int32Array(2 * n)
  const queue = new Int32Array(2 * n)
  let head = 0
  let tail = 0
  queue[tail++] = start
  seen[start] = 1
  while (head < tail) {
    const s = queue[head++]
    const past = s >= n
    const i = past ? s - n : s
    const col = i % cols
    const row = (i - col) / cols
    for (let k = 0; k < 8; k++) {
      const forward = k < 4
      const [dx, dy] = forward ? FORWARD[k] : FORWARD[k - 4]
      const nc = forward ? col + dx : col - dx
      const nr = forward ? row + dy : row - dy
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
      const j = nr * cols + nc
      const e = forward ? i * 4 + k : j * 4 + (k - 4)
      if ((edge[e] & (BY_WALL | BY_CROSSING)) !== 0 || cell[j] !== STANDABLE) continue
      const first = past ? door[s] : (edge[e] & BY_DOOR) !== 0 ? e : -1
      if (j === target) return first < 0 ? null : (grid.doors.get(first) ?? null)
      if (first < 0 && !known(j)) continue
      const t = first < 0 ? j : j + n
      if (seen[t]) continue
      seen[t] = 1
      door[t] = first
      queue[tail++] = t
    }
  }
  return null
}

/** The refusal of the first refusing crossing along a path. */
export function firstCrossingOn(grid: WalkGrid, path: readonly number[]): string | null {
  for (const e of path) {
    if ((grid.edge[e] & BY_CROSSING) === 0) continue
    const msg = grid.crossings.get(e)
    if (msg) return msg
  }
  return null
}

/** What the server knows about one seat on one level, for {@link walkRefusal}. */
export interface WalkView {
  grid: WalkGrid
  /** Whether the seat (or the party, in party share) knows the ground of a cell (§2.2). */
  known(i: number): boolean
  /** Whether the seat holds this door, so a refusal may name it. */
  heldDoor(doorId: string): boolean
  /** Whether a door is locked right now. */
  doorLocked(doorId: string): boolean
}

const say = (code: string, subjectId: string | null = null): string =>
  refusal(code, subjectId, 'that space cannot be occupied')

/**
 * §2.3 — why a player's token may not stand at `to` (or walk there from `from`), or null.
 * In order: no ground, solid, not known, not reached. An unknown spot names the first door on
 * the way when the seat holds it, else it is unexplored. An unreached spot is flooded again with
 * the doors open, to name the first door on the way the seat holds; then with the crossings
 * open as well, to give the crossing's refusal; else it is plain blocked.
 *
 * `step`: one step to a neighbouring cell, as the walk keys send. It crosses the one edge between
 * the two cells or is refused; a way round does not count.
 */
export function walkRefusal(
  view: WalkView,
  from: { x: number; y: number } | null,
  to: { x: number; y: number },
  cells: number,
  step = false,
): string | null {
  const { grid, known } = view
  const covered = coveredCells(grid, to.x, to.y, cells)
  if (covered.some((i) => i < 0 || grid.cell[i] === NO_GROUND)) return say(OUTSIDE_MAP)
  if (covered.some((i) => grid.cell[i] === SOLID)) return say(SOLID_GROUND)
  const start = from ? anchorCell(grid, from.x, from.y, cells) : -1
  const target = anchorCell(grid, to.x, to.y, cells)
  if (covered.some((i) => !known(i))) {
    // Name only a door the seat already holds, so an unknown room behind it leaks nothing.
    const door = firstDoorToUnknown(grid, start, target, known)
    if (door && view.heldDoor(door)) return say(view.doorLocked(door) ? DOOR_LOCKED : DOOR_CLOSED, door)
    return say(ROOM_UNEXPLORED)
  }
  if (!from) return null
  // Off the grid entirely (a token the DM left outside the frame): nothing to walk from.
  if (start < 0) return null
  if (step) return edgeRefusal(view, edgeBetween(grid, start, target))
  if (floodPath(grid, start, target, known)) return null
  const withDoors = floodPath(grid, start, target, known, { doors: true })
  if (withDoors) {
    const door = firstDoorOn(grid, withDoors, view.heldDoor)
    if (door) return say(view.doorLocked(door) ? DOOR_LOCKED : DOOR_CLOSED, door)
  }
  const withCrossings = floodPath(grid, start, target, known, { doors: true, crossings: true })
  if (withCrossings) {
    const crossing = firstCrossingOn(grid, withCrossings)
    if (crossing) return crossing
  }
  return say(MOVE_BLOCKED)
}

/** Why one edge may not be crossed, or null: a wall, then a shut door (named when the seat holds it), then a refusing crossing. */
function edgeRefusal(view: WalkView, e: number): string | null {
  const { grid } = view
  // Not neighbours: no edge to cross.
  if (e < 0) return say(MOVE_BLOCKED)
  if ((grid.edge[e] & BY_WALL) !== 0) return say(MOVE_BLOCKED)
  if ((grid.edge[e] & BY_DOOR) !== 0) {
    const door = firstDoorOn(grid, [e], view.heldDoor)
    return door ? say(view.doorLocked(door) ? DOOR_LOCKED : DOOR_CLOSED, door) : say(MOVE_BLOCKED)
  }
  if ((grid.edge[e] & BY_CROSSING) !== 0) return firstCrossingOn(grid, [e]) ?? say(MOVE_BLOCKED)
  return null
}

/**
 * §2.6 — the walk grid cut into connected areas: every standable cell labelled with the area it
 * belongs to (-1 for no ground or solid), joined along pass bits with shut doors closed and
 * crossings open, and known ground ignored. What the party can see behind closed doors is the
 * areas its tokens stand in, so a one-sided door, an archway and a cave mouth all count.
 */
export function walkAreas(grid: WalkGrid): Int32Array {
  const { cols, rows, cell, edge } = grid
  const n = cols * rows
  const label = new Int32Array(n).fill(-1)
  const queue = new Int32Array(n)
  const blocking = BY_WALL | BY_DOOR
  let next = 0
  for (let s = 0; s < n; s++) {
    if (label[s] !== -1 || cell[s] !== STANDABLE) continue
    label[s] = next
    let head = 0
    let tail = 0
    queue[tail++] = s
    while (head < tail) {
      const i = queue[head++]
      const col = i % cols
      const row = (i - col) / cols
      for (let k = 0; k < 8; k++) {
        const forward = k < 4
        const [dx, dy] = forward ? FORWARD[k] : FORWARD[k - 4]
        const nc = forward ? col + dx : col - dx
        const nr = forward ? row + dy : row - dy
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue
        const j = nr * cols + nc
        if (label[j] !== -1 || cell[j] !== STANDABLE) continue
        const e = forward ? i * 4 + k : j * 4 + (k - 4)
        if ((edge[e] & blocking) !== 0) continue
        label[j] = next
        queue[tail++] = j
      }
    }
    next++
  }
  return label
}
