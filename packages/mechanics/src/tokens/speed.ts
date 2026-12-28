// The speed limit: how far a token may walk in one turn of a fight, counted in cells from the
// square its turn began on (`TokensState.turnStart`). One speed is the near zone and two, a Dash,
// is the far one. The walk itself is the walk grid's flood (`walk.ts`).

import { SIZE_CELLS, type Token, type TokenReach, type TurnStart, type WalkGround } from './types'
import { anchorCell, floodPath, floodReach, footprint, type WalkGrid } from './walk'

/** What a token with no speed of its own walks, in feet. */
const DEFAULT_SPEED = 30

/** A token's speed in feet: the DM's table speed, else its sheet's or type's, else 30. */
export const speedOf = (token: Pick<Token, 'speed' | 'speedOverride'>): number =>
  token.speedOverride ?? token.speed ?? DEFAULT_SPEED

/** The sentence after each refusal's code; the client shows it as it is. */
export const notYourTurn = (name: string): string => `It is not ${name}'s turn.`
export const tooFar = (name: string): string => `That is farther than ${name} can move this turn.`

/** Whole cells in `times` a token's speed. The nudge keeps 30 ft at 5 ft a cell at six. */
const speedCells = (token: Token, ground: WalkGround, times: 1 | 2): number =>
  Math.floor((speedOf(token) * times) / ground.cellFeet + 1e-9)

const widthOf = (token: Token): number => SIZE_CELLS[token.size] ?? 1
const anchorOf = (grid: WalkGrid, at: { x: number; y: number }, token: Token): number => anchorCell(grid, at.x, at.y, widthOf(token))
const everywhere = (): boolean => true

/** Steps walked from the turn's start to where the token stands, past a door or edge shut behind it since. */
function stepsSince(ground: WalkGround, start: TurnStart, token: Token): number {
  const { grid, known } = ground
  const [from, to] = [anchorOf(grid, start, token), anchorOf(grid, token, token)]
  const path = floodPath(grid, from, to, known) ?? floodPath(grid, from, to, everywhere, { doors: true, crossings: true })
  return path?.length ?? 0
}

/** The DM moved the token whose turn it is: what it had walked stays spent, and the count goes on from `now`. */
export function carriedStart(start: TurnStart, stood: Token, now: Token, ground: WalkGround | null): TurnStart {
  return { tokenId: now.id, x: now.x, y: now.y, spent: start.spent + (ground ? stepsSince(ground, start, stood) : 0) }
}

/**
 * Whether a token on its turn may end at `to`, a spot the walk rule has already let it walk to:
 * no farther than a Dash from the turn's start, by the shortest walk. When a door has shut between
 * it and its start, the count goes on from where it stands.
 */
export function withinTurn(ground: WalkGround, start: TurnStart, token: Token, to: { x: number; y: number }): boolean {
  const { grid, known } = ground
  const here = anchorOf(grid, token, token)
  // Left outside the frame by the DM: nothing to walk from, as the walk rule has it.
  if (here < 0) return true
  const target = anchorOf(grid, to, token)
  let steps = floodPath(grid, anchorOf(grid, start, token), target, known)?.length
  if (steps === undefined) {
    const on = floodPath(grid, here, target, known)
    steps = on ? stepsSince(ground, start, token) + on.length : Infinity
  }
  return start.spent + steps <= speedCells(token, ground, 2)
}

interface Flooded {
  inputs: string
  steps: Map<number, number>
  reach: TokenReach
}

/**
 * The cells a token can reach, for the highlight: from its turn's start with what is left of its
 * movement, or with no `start` a look ahead from where it stands. `all` counts every cell as
 * known (the DM). The last answer per token is kept while its inputs stand, so a move that
 * changes none of them floods nothing and hands back the same lists.
 */
export function createReach(): (ground: WalkGround, token: Token, start: TurnStart | null, all: boolean) => TokenReach {
  const cache = new WeakMap<WalkGrid, Map<string, Flooded>>()

  const flooded = (slot: string, ground: WalkGround, token: Token, from: number, spent: number, all: boolean, cutOff = false): Flooded => {
    const { grid } = ground
    const near = speedCells(token, ground, 1) - spent
    const far = speedCells(token, ground, 2) - spent
    const width = widthOf(token)
    const speed = speedOf(token)
    const inputs = `${from}|${near}|${far}|${speed}|${ground.cellFeet}|${width}|${all ? '' : ground.knownKey}`
    let slots = cache.get(grid)
    if (!slots) cache.set(grid, (slots = new Map()))
    const hit = slots.get(slot)
    if (hit?.inputs === inputs) return hit
    const via = new Map<number, number>()
    const steps = floodReach(grid, from, far, all ? everywhere : ground.known, { cells: width, from: via })
    const zones = { near: new Set<number>(), far: new Set<number>() }
    for (const [cell, n] of steps) for (const under of footprint(grid, cell, width)) zones[n <= near ? 'near' : 'far'].add(under)
    for (const cell of zones.near) zones.far.delete(cell)
    const next: Flooded = {
      inputs,
      steps,
      reach: {
        tokenId: token.id,
        near: corners(grid, zones.near),
        far: corners(grid, zones.far),
        speed,
        cellFeet: ground.cellFeet,
        ...walks(grid, steps, via, width, (n) => Math.round((n + spent) * ground.cellFeet * 100) / 100),
        ...(cutOff ? { cutOff } : {}),
      },
    }
    slots.set(slot, next)
    return next
  }

  return (ground, token, start, all) => {
    const { grid } = ground
    const here = anchorOf(grid, token, token)
    const slot = `${token.id}|${all}`
    if (!start) return flooded(slot, ground, token, here, 0, all).reach
    const from = anchorOf(grid, start, token)
    const own = flooded(slot, ground, token, from, start.spent, all)
    if (own.steps.has(here) || floodPath(grid, from, here, all ? everywhere : ground.known)) return own.reach
    // Shut off from its start: on from where it stands, as `withinTurn` counts it.
    return flooded(`${slot}|on`, ground, token, here, start.spent + stepsSince(ground, start, token), all, true).reach
  }
}

/**
 * The walk to each square (`TokenReach.feet`, `from`). The flood lists its cells nearest first, so
 * for a token one cell wide they stand in the order of `near` then `far`. A wider one gets its own
 * list, with the cells it walks through but does not fit at the end.
 */
function walks(
  grid: WalkGrid,
  steps: ReadonlyMap<number, number>,
  via: ReadonlyMap<number, number>,
  width: number,
  feetAt: (steps: number) => number,
): Pick<TokenReach, 'feet' | 'from' | 'at' | 'stands'> {
  const place = new Map<number, number>()
  const count: number[] = []
  for (const [cell, n] of steps) {
    place.set(cell, count.length)
    count.push(n)
  }
  const stands = count.length
  if (width > 1) {
    // Grows as it goes: a cell walked through is itself reached from one.
    for (const [cell, i] of place) {
      const before = via.get(cell)
      if (before === undefined || place.has(before)) continue
      place.set(before, count.length)
      count.push(count[i] - 1)
    }
  }
  const from = [...place].map(([cell, i]) => place.get(via.get(cell) ?? cell) ?? i)
  return { feet: count.map(feetAt), from, ...(width > 1 ? { at: corners(grid, place.keys()), stands } : {}) }
}

/** Each cell's low corner in world units, x and y in turn. */
const corners = (grid: WalkGrid, cells: Iterable<number>): number[] =>
  [...cells].filter((i) => i >= 0).flatMap((i) => [grid.minX + (i % grid.cols), grid.minY + Math.floor(i / grid.cols)])
