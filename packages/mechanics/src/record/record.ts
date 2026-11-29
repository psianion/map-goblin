// The session record's shared shape (session-replay plan §3): the row bodies the server writes
// (session/server/src/modules/journal.ts) and the walk that rebuilds module state from them,
// which the table's replay runs too. Pure: no store, no clock.

import type { PlayerInfo } from '@dnd/core/src/shared/protocol'

export type Path = readonly string[]

/** One changed leaf; `after` absent means the leaf was removed. Or a log's lines dropped and added. */
export type JournalChange = { path: Path; after?: unknown } | { path: Path; drop: number; add: unknown[] }

export interface OpenBody {
  campaignId: string
  /** Every module's raw state, unredacted. */
  modules: Record<string, unknown>
  scenes: { id: string; name: string; mapId: string }[]
  activeSceneId: string | null
  players: readonly PlayerInfo[]
}

export interface WriteBody {
  module: string
  action: string
  role: string | null
  /** By module. */
  changes: Record<string, JournalChange[]>
}

export interface SceneBody {
  sceneId: string
  mapId: string
}

export interface SeatBody {
  identityId: string
  name: string
  role: string
  event: 'join' | 'leave'
}

function isPlain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const has = (o: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key)

/** The value at `path`, or undefined where any step of it is missing. */
export function getIn(root: unknown, path: Path): unknown {
  let node = root
  for (const key of path) {
    if (!isPlain(node)) return undefined
    node = node[key]
  }
  return node
}

/**
 * `root` with `value` at `path`, copying only the objects on the way down. `undefined` deletes
 * the key; a missing or non-object parent becomes an object.
 */
export function setIn(root: unknown, path: Path, value: unknown, i = 0): unknown {
  if (i === path.length) return value
  const node = isPlain(root) ? root : {}
  const key = path[i]
  const next = setIn(node[key], path, value, i + 1)
  if (next === undefined) {
    if (!has(node, key)) return node
    const rest = { ...node }
    delete rest[key]
    return rest
  }
  if (node[key] === next && has(node, key)) return node
  return { ...node, [key]: next }
}

/** One write row's changes put onto the state they were taken from. */
export function applyForward(state: unknown, changes: readonly JournalChange[]): unknown {
  let next = state
  for (const change of changes) {
    if ('drop' in change) {
      const log = getIn(next, change.path) as unknown[]
      next = setIn(next, change.path, [...log.slice(change.drop), ...change.add])
    } else {
      next = setIn(next, change.path, change.after)
    }
  }
  return next
}

/**
 * Every module's state at the end of a record, walking the rows in order: an `open` or a `sync`
 * row replaces every module's state, a `write` row applies its changes.
 */
export function replayModules(rows: readonly { kind: string; body: string }[]): Record<string, unknown> {
  let modules: Record<string, unknown> | null = null
  for (const row of rows) {
    if (row.kind === 'open' || row.kind === 'sync') {
      modules = { ...(JSON.parse(row.body) as OpenBody).modules }
    } else if (row.kind === 'write' && modules) {
      for (const [name, changes] of Object.entries((JSON.parse(row.body) as WriteBody).changes)) {
        modules[name] = applyForward(modules[name], changes)
      }
    }
  }
  return modules ?? {}
}
