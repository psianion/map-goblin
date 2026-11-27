// The session record (session-record plan §3): one timeline per session, from which a later pass
// replays the night. An `open` row holds every module's state as the record began, a `sync` row
// the same wherever a new process picked the record up; each `write`
// row holds what one command (or an undo, or a deleted scene) changed, forward only; `scene`,
// `seat`, `mark` and `close` rows say where the table was looking, who sat at it, what was pointed
// at and when it ended.
//
// The forward diff is its own small walk rather than the undo diff: the record keeps the logs the
// undo diff skips, needs no merge rule (each row lands on exactly the state it was taken from), and
// stores a log that only grew at the end and lost lines at the front as just those lines.

import type { MarkEvent, PlayerInfo } from '@dnd/core/src/shared/protocol'
import type { JournalRow, Stores } from '../db/stores'
import { getIn, setIn, type Path } from './history'
import type { AfterWrite, OnWritten, Written } from './registry'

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

/** Pings, templates and their clears; rulers and drawings are not recorded in this pass. */
const RECORDED_MARKS: ReadonlySet<string> = new Set(['ping', 'template', 'clear'])

function isPlain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const has = (o: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key)

/** The nodes the forward diff visits, for the guard test that keeps a token move cheap. */
export interface WalkStats {
  visited: number
}

/** What changed from `before` to `now`, forward only. Unchanged subtrees are skipped by reference. */
export function forwardChanges(before: unknown, now: unknown, stats?: WalkStats): JournalChange[] {
  const out: JournalChange[] = []
  walk(before, now, [], out, stats)
  return out
}

function walk(a: unknown, b: unknown, path: string[], out: JournalChange[], stats?: WalkStats): void {
  if (stats) stats.visited++
  if (a === b) return
  if (isPlain(a) && isPlain(b)) {
    for (const key of Object.keys(a)) {
      path.push(key)
      walk(a[key], b[key], path, out, stats)
      path.pop()
    }
    for (const key of Object.keys(b)) {
      if (has(a, key)) continue
      path.push(key)
      walk(undefined, b[key], path, out, stats)
      path.pop()
    }
    return
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    // A copied array holding the very same items is no change.
    if (a.length === b.length && a.every((item, i) => item === b[i])) return
    const tail = appended(a, b)
    if (tail) {
      out.push({ path: [...path], ...tail })
      return
    }
  }
  out.push(b === undefined ? { path: [...path] } : { path: [...path], after: b })
}

/**
 * `b` as `a` with `drop` items gone from the front and `add` appended, items compared by
 * reference; null when it is not. A capped log that took one line is one line, not 200.
 */
function appended(a: readonly unknown[], b: readonly unknown[]): { drop: number; add: unknown[] } | null {
  if (a.length === 0 || b.length === 0) return null
  const drop = a.indexOf(b[0])
  if (drop < 0) return null
  const kept = a.length - drop
  if (kept > b.length) return null
  for (let i = 1; i < kept; i++) if (a[drop + i] !== b[i]) return null
  return { drop, add: b.slice(kept) }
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
export function replayModules(rows: readonly Pick<JournalRow, 'kind' | 'body'>[]): Record<string, unknown> {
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

export interface JournalDeps {
  stores: Pick<Stores, 'journal' | 'scenes' | 'sessions'>
  /** Every module's raw state for a campaign, for the open row. */
  statesOf: (campaignId: string) => Record<string, unknown>
  /** The seats of a live table, for the open row. */
  playersOf?: (sessionId: string) => readonly PlayerInfo[]
}

interface Live {
  next: number
  /** The scene and map the record last named, so a refresh that changed neither adds no row. */
  scene: string | null
}

const sceneKey = (sceneId: string, mapId: string): string => `${sceneId} ${mapId}`

/** Rows wait this long after the command before they are saved, or until this many are waiting. */
const FLUSH_MS = 100
const FLUSH_ROWS = 256

/**
 * Writes the record. Every entry point swallows its own failure with a warning: a record that
 * could not be written never fails the command, the join or the mark that caused it. Rows are
 * finished at once and saved a moment later, in one commit per batch.
 */
export class Journal {
  readonly stats: WalkStats = { visited: 0 }
  private readonly live = new Map<string, Live>()
  private queue: JournalRow[] = []
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: JournalDeps) {}

  /** The registry's hook: one `write` row per top-level dispatch that changed anything. */
  readonly written: OnWritten = (name, at, written) => {
    this.guard(`${name.module}.${name.action}`, () => {
      const sessionId = at.sessionId ?? this.deps.stores.sessions.getActiveByCampaign(at.campaignId)?.id
      if (!sessionId) return
      const changes: Record<string, JournalChange[]> = {}
      let changed = false
      for (const [module, { before, now }] of written) {
        const list = forwardChanges(before, now, this.stats)
        if (list.length === 0) continue
        changes[module] = list
        changed = true
      }
      if (!changed) return
      const body: WriteBody = { module: name.module, action: name.action, role: at.sender?.role ?? null, changes }
      this.append(sessionId, at.campaignId, 'write', body, at.sender?.identityId ?? null, name.sceneId, written)
    })
  }

  /**
   * An after-write rule: the DM's scene switch. First in the chain on purpose, so nothing else
   * the switch causes has been written yet if this row is the record's first.
   */
  readonly afterWrite: AfterWrite = ({ module, action, sceneId }, ctx) => {
    if (module === 'scenes' && action === 'activate') this.scene(ctx.sessionId, ctx.campaignId, sceneId, ctx.sender.identityId)
  }

  /** The table is now on `sceneId`, on its current map; nothing when the record already says so. */
  scene(sessionId: string, campaignId: string, sceneId: string | null, seat: string | null = null): void {
    this.guard('scene', () => {
      if (!sceneId) return
      const mapId = this.deps.stores.scenes.get(sceneId)?.map_id
      if (!mapId) return
      const live = this.liveOf(sessionId, campaignId)
      const key = sceneKey(sceneId, mapId)
      if (live.scene === key) return
      this.deps.stores.journal.pin(sessionId, mapId)
      const body: SceneBody = { sceneId, mapId }
      this.append(sessionId, campaignId, 'scene', body, seat, sceneId)
      live.scene = key
    })
  }

  seat(sessionId: string, campaignId: string, player: PlayerInfo, event: SeatBody['event']): void {
    this.guard('seat', () => {
      const body: SeatBody = { identityId: player.identityId, name: player.name, role: player.role, event }
      this.append(sessionId, campaignId, 'seat', body, player.identityId, null)
    })
  }

  mark(sessionId: string, campaignId: string, event: MarkEvent): void {
    if (!RECORDED_MARKS.has(event.mark.kind)) return
    this.guard('mark', () => this.append(sessionId, campaignId, 'mark', event, event.from, event.sceneId))
  }

  close(sessionId: string, campaignId?: string): void {
    this.guard('close', () => {
      const campaign = campaignId ?? this.deps.stores.sessions.get(sessionId)?.campaign_id
      if (!campaign) return
      this.append(sessionId, campaign, 'close', {}, null, null)
      this.flush()
      this.live.delete(sessionId)
    })
  }

  /**
   * Saves every waiting row now, in one commit. A batch that fails is logged and dropped, and
   * every session that had a row in it reads its place again on its next row, which starts with
   * a snapshot (`liveOf`).
   */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.queue.length === 0) return
    const batch = this.queue
    this.queue = []
    try {
      this.deps.stores.journal.appendMany(batch)
    } catch (err) {
      console.warn(`[journal] ${batch.length} rows were not recorded`, err)
      for (const row of batch) this.live.delete(row.session_id)
    }
  }

  private append(
    sessionId: string,
    campaignId: string,
    kind: string,
    body: unknown,
    seat: string | null,
    sceneId: string | null,
    written?: ReadonlyMap<string, Written>,
  ): void {
    const live = this.liveOf(sessionId, campaignId, written)
    this.push(sessionId, live, kind, seat, sceneId, body)
    if (this.queue.length >= FLUSH_ROWS) this.flush()
    else this.timer ??= setTimeout(() => this.flush(), FLUSH_MS).unref()
  }

  /**
   * The row is finished now: its body is read off the state it points into before anyone can
   * change that state. It is saved with the next flush.
   */
  private push(sessionId: string, live: Live, kind: string, seat: string | null, sceneId: string | null, body: unknown): void {
    const text = JSON.stringify(body)
    this.queue.push({ session_id: sessionId, seq: live.next, at: Date.now(), kind, seat, scene_id: sceneId, body: text })
    live.next++
  }

  /**
   * The session's place in its record, read once per process. A session with no record opens it;
   * one whose record already has rows starts again from a `sync` snapshot, so rows lost in a crash
   * or a dropped batch never break it.
   */
  private liveOf(sessionId: string, campaignId: string, written?: ReadonlyMap<string, Written>): Live {
    const known = this.live.get(sessionId)
    if (known) return known
    const live: Live = { next: this.deps.stores.journal.nextSeq(sessionId), scene: null }
    this.snapshot(live.next === 0 ? 'open' : 'sync', sessionId, campaignId, live, written)
    this.live.set(sessionId, live)
    return live
  }

  /**
   * The open or sync row: every module as it stood before the write that is about to be recorded
   * (the modules that write wrote are put back to their state before it), the scenes with the
   * maps they show, which one is live, and who is seated. Every map named is kept.
   */
  private snapshot(
    kind: 'open' | 'sync',
    sessionId: string,
    campaignId: string,
    live: Live,
    written?: ReadonlyMap<string, Written>,
  ): void {
    const { stores } = this.deps
    const modules = this.deps.statesOf(campaignId)
    for (const [name, { before }] of written ?? []) modules[name] = before
    const scenes = stores.scenes.listByCampaign(campaignId).map((s) => ({ id: s.id, name: s.name, mapId: s.map_id }))
    const activeSceneId = stores.sessions.get(sessionId)?.active_scene_id ?? scenes[0]?.id ?? null
    for (const scene of scenes) stores.journal.pin(sessionId, scene.mapId)
    const body: OpenBody = { campaignId, modules, scenes, activeSceneId, players: this.deps.playersOf?.(sessionId) ?? [] }
    this.push(sessionId, live, kind, null, activeSceneId, body)
    const active = scenes.find((s) => s.id === activeSceneId)
    live.scene = active ? sceneKey(active.id, active.mapId) : null
  }

  private guard(what: string, write: () => void): void {
    try {
      write()
    } catch (err) {
      console.warn(`[journal] ${what} was not recorded`, err)
    }
  }
}
