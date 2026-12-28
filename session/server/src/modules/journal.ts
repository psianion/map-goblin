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
import type { JournalChange, OpenBody, SceneBody, SeatBody, WriteBody } from '@dnd/mechanics/record'
import { SITTING_GAP_MS } from '@dnd/mechanics/record/beats'
import type { JournalRow, Stores } from '../db/stores'
import type { AfterWrite, OnWritten, Written } from './registry'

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

/** Whether two items of a list are the same item. */
type Same = (a: unknown, b: unknown) => boolean
const identical: Same = (a, b) => a === b

/**
 * Equal as JSON keeps them: a field left undefined is a field that is not there. For two states
 * read from the store apart, which share no object (the frames the Broadcaster sends).
 */
export const sameValue: Same = (a, b) => {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => sameValue(item, b[i]))
  if (!isPlain(a) || !isPlain(b)) return false
  for (const key of Object.keys(a)) if (!sameValue(a[key], b[key])) return false
  for (const key of Object.keys(b)) if (b[key] !== undefined && !has(a, key)) return false
  return true
}

/**
 * What changed from `before` to `now`, forward only. Unchanged subtrees are skipped by reference;
 * so are a list's items, unless `same` says otherwise.
 */
export function forwardChanges(before: unknown, now: unknown, stats?: WalkStats, same: Same = identical): JournalChange[] {
  const out: JournalChange[] = []
  walk(before, now, [], out, same, stats)
  return out
}

function walk(a: unknown, b: unknown, path: string[], out: JournalChange[], same: Same, stats?: WalkStats): void {
  if (stats) stats.visited++
  if (a === b) return
  if (isPlain(a) && isPlain(b)) {
    for (const key of Object.keys(a)) {
      path.push(key)
      walk(a[key], b[key], path, out, same, stats)
      path.pop()
    }
    for (const key of Object.keys(b)) {
      if (has(a, key)) continue
      path.push(key)
      walk(undefined, b[key], path, out, same, stats)
      path.pop()
    }
    return
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    // A copied array holding the very same items is no change.
    if (a.length === b.length && a.every((item, i) => same(item, b[i]))) return
    const tail = appended(a, b, same)
    if (tail) {
      out.push({ path: [...path], ...tail })
      return
    }
  }
  out.push(b === undefined ? { path: [...path] } : { path: [...path], after: b })
}

/**
 * `b` as `a` with `drop` items gone from the front and `add` appended, items compared by
 * `same`; null when it is not. A capped log that took one line is one line, not 200.
 */
function appended(a: readonly unknown[], b: readonly unknown[], same: Same): { drop: number; add: unknown[] } | null {
  if (a.length === 0 || b.length === 0) return null
  const drop = a.findIndex((item) => same(item, b[0]))
  if (drop < 0) return null
  const kept = a.length - drop
  if (kept > b.length) return null
  for (let i = 1; i < kept; i++) if (!same(a[drop + i], b[i])) return null
  return { drop, add: b.slice(kept) }
}

type TableFlags = { started?: boolean; paused?: boolean }

type StoredRow = Pick<JournalRow, 'at' | 'kind' | 'body'>

/**
 * Per row, whether the table was in play after it: started (out of the lobby) and not paused. The
 * replay's rule (session/client/src/replay/timeline.ts), on stored rows: a record made before the
 * lobby or the pause existed was always in play, and every row before the first `table.sync`
 * write takes the state that write says, since the open row holds the slice the last session
 * left. Only rows that can touch the table are parsed.
 */
function playingRows(rows: readonly StoredRow[]): boolean[] {
  let flags: TableFlags = {}
  const playing: boolean[] = []
  let sync = -1
  rows.forEach((row, i) => {
    if (row.kind === 'open' || row.kind === 'sync') {
      flags = { ...((JSON.parse(row.body) as OpenBody).modules.table as TableFlags | undefined) }
    } else if (row.kind === 'write' && row.body.includes('"table"')) {
      const body = JSON.parse(row.body) as WriteBody
      for (const change of body.changes.table ?? []) {
        const after = 'after' in change ? change.after : undefined
        const [key] = change.path
        if (key === undefined) flags = { ...(after as TableFlags | undefined) }
        else if (key === 'started' || key === 'paused') flags = { ...flags, [key]: after as boolean | undefined }
      }
      if (sync < 0 && body.module === 'table' && body.action === 'sync') sync = i
    }
    playing.push(flags.started !== false && flags.paused !== true)
  })
  for (let i = 0; i < sync; i++) playing[i] = playing[sync]!
  return playing
}

/** How long a record's table was in play, in ms. */
export function playedMs(rows: readonly StoredRow[]): number {
  return playedBetween(rows, playingRows(rows), 0, rows.length - 1)
}

function playedBetween(rows: readonly StoredRow[], playing: readonly boolean[], first: number, last: number): number {
  let ms = 0
  for (let i = first + 1; i <= last; i++) if (playing[i - 1]) ms += Math.max(rows[i]!.at - rows[i - 1]!.at, 0)
  return ms
}

/** One evening of a record. */
export interface Sitting {
  /** Counted from 1 over the sittings where something happened; it never changes. */
  n: number
  firstSeq: number
  lastSeq: number
  firstAt: number
  lastAt: number
  playedMs: number
}

/** The writes that count as something happening on the table. A returning seat's is not one. */
const HAPPENED = /^\{"module":"(?:tokens|doors|rolls|initiative|story)","action":"(?!rejoin")/

/** The record's evenings, oldest first: a gap over 30 minutes parts two. */
export function sittingsOf(rows: readonly (StoredRow & Pick<JournalRow, 'seq'>)[]): Sitting[] {
  const playing = playingRows(rows)
  const out: Sitting[] = []
  let first = 0
  let happened = false
  rows.forEach((row, i) => {
    if (row.kind === 'write' && HAPPENED.test(row.body)) happened = true
    const next = rows[i + 1]
    if (next && next.at - row.at <= SITTING_GAP_MS) return
    if (happened) {
      out.push({
        n: out.length + 1,
        firstSeq: rows[first]!.seq,
        lastSeq: row.seq,
        firstAt: rows[first]!.at,
        lastAt: row.at,
        playedMs: playedBetween(rows, playing, first, i),
      })
    }
    first = i + 1
    happened = false
  })
  return out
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
