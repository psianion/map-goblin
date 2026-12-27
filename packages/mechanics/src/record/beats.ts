// A session record read as the moments of the night: who walked, what opened, what was found, who
// fought and what they rolled. The replay's chapters, captions and end card are made from these.
// Pure: what the map knows (rooms, doors, levels) comes in through `geo`.
//
// Every moment is read by comparing the state before a row with the state after it. A first write
// and a filtered list arrive as whole values, and logs are capped and carry earlier sessions, so
// neither the changes themselves nor the final state would do.

import type { MarkEvent, PlayerInfo } from '@dnd/core/src/shared/protocol'
import type { DoorsState } from '../doors/types'
import type { FogState, SceneFog } from '../fog/types'
import type { InitiativeEntry, InitiativeState } from '../initiative/types'
import type { RollEvent, RollRequest, RollsState } from '../rolls/types'
import type { StoryState } from '../story/module'
import type { TableState } from '../table/module'
import type { Token, TokensState } from '../tokens/types'
import type { JournalEntry, JournalKicker, TriggersState } from '../triggers/types'
import { applyForward, type OpenBody, type SceneBody, type SeatBody, type WriteBody } from './record'

/** A record row, its body parsed. */
export interface BeatRow {
  seq: number
  at: number
  kind: string
  seat: string | null
  sceneId: string | null
  body: unknown
}

/** Cells. */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface GeoRoom {
  name: string
  number?: number
  bounds: Rect
  levelId: string
}

/** What the map a row was played on knows. Every answer may be null: the map may be gone. */
export interface BeatGeo {
  /** The rooms the party holds with this fog. */
  roomsHeld(mapId: string, fog: SceneFog): readonly string[]
  room(mapId: string, roomId: string): GeoRoom | null
  roomAt(mapId: string, levelId: string | undefined, x: number, y: number): string | null
  /** `secret` and `startsOpen` are how the map draws it, for a door nothing has touched yet. */
  door(mapId: string, doorId: string): { name: string; x: number; y: number; levelId?: string; secret: boolean; startsOpen: boolean } | null
  /** No id is the level a token without one stands on. A higher `order` is a higher floor. */
  level(mapId: string, levelId: string | undefined): { id: string; name: string; order: number } | null
}

/** A room as a sentence and the Chapters list name it: `name` when it has one, else a code. */
export interface RoomRef {
  id: string
  name?: string
  code?: string
}

export interface RollLine {
  /** Which row it landed on. */
  seq: number
  title?: string
  total: number
  formula?: string
  /** "17 + 4". */
  dice?: string
}

export interface RollFacts extends RollLine {
  who: string
  /** The roller's character, for the portrait. */
  token?: string
  nat?: 20 | 1
  /** The players did not see it. */
  dmOnly?: true
  damage: RollLine[]
}

export interface CallResult extends RollLine {
  who: string
  token?: string
  nat?: 20 | 1
}

export interface BeatFacts {
  sitting: Record<string, never>
  scene: { name: string }
  walk: { room?: RoomRef }
  door: { door?: string; rooms: RoomRef[] }
  'secret-door': { door?: string }
  reveal: { rooms: RoomRef[] }
  handout: { title: string }
  title: Record<string, never>
  'read-aloud': { title: string; body: string; kicker: JournalKicker; room?: RoomRef }
  trigger: Record<string, never>
  'fight-start': Record<string, never>
  round: { round: number }
  turn: { round: number; name: string }
  'fight-end': { rounds: number }
  roll: RollFacts
  'roll-call': { subject: string; dc?: number; results: CallResult[] }
  /** `owned`: a player's character, not one of the DM's. */
  down: { name: string; owned: boolean }
  up: { name: string }
  level: { name?: string }
  ping: Record<string, never>
  /** The DM's own words, added to the replay afterwards (`edits.ts`); no row says it. */
  card: Record<string, never>
}

export type BeatKind = keyof BeatFacts

interface BeatBase {
  /** The seq of its first row, so it stays the same on every reading; `.2` for a second one from that row. */
  id: string
  /** First and last row. */
  seq: [number, number]
  /** Wall clock, ms. */
  at: [number, number]
  sceneId: string | null
  levelId?: string
  tokens: string[]
  /** Who did it. */
  seat?: string
  /** Where to look. */
  focus?: Rect
  /** A walk's route, simplified, per token. */
  paths?: Record<string, [number, number][]>
  /** 3 is a chapter, 2 a smaller moment, 1 plays without a word of its own. */
  weight: 1 | 2 | 3
  /** The players did not see it. */
  secret?: true
  /** One sentence, third person, past tense; '' when it has none. */
  text: string
  /** The DM's name for the chapter that begins here (`edits.ts`). */
  chapter?: string
  /** `text` is the DM's, not the record's (`edits.ts`). */
  written?: true
}

export type BeatOf<K extends BeatKind> = BeatBase & { kind: K; facts: BeatFacts[K] }
export type Beat = { [K in BeatKind]: BeatOf<K> }[BeatKind]

/** A gap longer than this between two rows starts a new sitting. */
export const SITTING_GAP_MS = 30 * 60_000
/** Moves of one token closer together than this are one walk. */
const WALK_GAP_MS = 3000
/** A damage roll this soon after the same roller's d20 belongs to it. */
const DAMAGE_MS = 20_000
/** How far a walk's route may stray from the steps taken, cells. */
const PATH_SLACK = 0.3
/** More rooms than this in one go are counted, not named. */
const ROOMS_NAMED = 3

/** The names the editor gives a door until somebody renames it. */
const DEFAULT_DOOR = /^(Single|Double|Portcullis|Archway|Portal|Opening) \d+$/
/** The same for a room. */
const DEFAULT_ROOM = /^Room (\d+)$/

/** The server's own writes that set the table back; what they change is no moment of the night. */
const RESETS: ReadonlySet<string> = new Set(['scenes.reset', 'scenes.forget', 'sessions.reset'])

type Modules = Record<string, unknown>
type Drafted = Beat & {
  /** What an undo compares: the value this beat changed, before and after it. */
  key?: { of: string; read: (m: Modules) => string; before: string; after: string }
  undone?: boolean
}

interface Step {
  seq: number
  at: number
  x: number
  y: number
}
interface Walk {
  draft: BeatOf<'walk'> & Drafted
  tokenId: string
  owned: boolean
  hidden: boolean
  name: string
  mapId: string | undefined
  steps: Step[]
  /** The last step still standing; an undo moves it back. */
  end: number
}

const list = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

const lowerArticle = (name: string): string => name.replace(/^(The|An|A) /, (article) => article.toLowerCase())
/** "the Main Hall", "the Old Mill" for "The Old Mill", "a cell" for "A cell". */
const the = (name: string): string => (/^(the|an|a) /i.test(name) ? lowerArticle(name) : `the ${name}`)

const roomPhrase = (rooms: readonly RoomRef[]): string => {
  const named = rooms.filter((r) => r.name !== undefined).map((r) => the(r.name!))
  const unnamed = rooms.length - named.length
  if (rooms.length > ROOMS_NAMED) return `${rooms.length} new rooms`
  return list([...named, ...(unnamed === 0 ? [] : [unnamed === 1 ? 'a new room' : `${unnamed} new rooms`])])
}

const boxOf = (points: readonly { x: number; y: number }[]): Rect | undefined => {
  if (points.length === 0) return undefined
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const [x, y] = [Math.min(...xs), Math.min(...ys)]
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
}

const cornersOf = (r: Rect) => [
  { x: r.x, y: r.y },
  { x: r.x + r.w, y: r.y + r.h },
]

/** The route with the steps that lie along it dropped. */
function simplified(points: readonly Step[]): [number, number][] {
  const keep = new Set([0, points.length - 1])
  const split = (from: number, to: number): void => {
    const [a, b] = [points[from]!, points[to]!]
    const len = Math.hypot(b.x - a.x, b.y - a.y)
    let far = 0
    let at = -1
    for (let i = from + 1; i < to; i++) {
      const p = points[i]!
      const off = len < 1e-6 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len
      if (off > far) [far, at] = [off, i]
    }
    if (far <= PATH_SLACK) return
    keep.add(at)
    split(from, at)
    split(at, to)
  }
  split(0, points.length - 1)
  return [...keep].sort((a, b) => a - b).map((i) => [points[i]!.x, points[i]!.y])
}

/**
 * Per row, whether the table was in play after it: started and not paused. A record made before
 * the lobby or the pause was always in play, and every row before the first `table.sync` takes
 * the state that write says, since the open row holds what the last session left.
 */
export function playingOf(rows: readonly BeatRow[]): boolean[] {
  let table: unknown
  let sync = -1
  const playing = rows.map((row, i) => {
    if (row.kind === 'open' || row.kind === 'sync') table = (row.body as OpenBody).modules.table
    else if (row.kind === 'write') {
      const body = row.body as WriteBody
      if (body.changes.table) table = applyForward(table, body.changes.table)
      if (sync < 0 && body.module === 'table' && body.action === 'sync') sync = i
    }
    const flags = table as Partial<TableState> | undefined
    return flags?.started !== false && flags?.paused !== true
  })
  for (let i = 0; i < sync; i++) playing[i] = playing[sync]!
  return playing
}

/** The moments of a record, in the order they began. */
export function beatsOf(rows: readonly BeatRow[], geo: BeatGeo): Beat[] {
  const playing = playingOf(rows)
  const drafts: Drafted[] = []
  let modules: Modules = {}
  const mapOf = new Map<string, string>()
  const sceneNames = new Map<string, string>()
  const seats = new Map<string, { name: string; dm: boolean }>()
  let scene: string | null = null

  /** Rooms found so far, by scene and map. */
  const found = new Map<string, Set<string>>()
  const walks: Walk[] = []
  const walking = new Map<string, Walk>()
  const calls = new Map<string, BeatOf<'roll-call'> & Drafted>()
  const attacks = new Map<string, BeatOf<'roll'> & Drafted>()
  const seenRolls = new Set<string>()
  const seenCards = new Set<string>()
  const seenLines = new Set<string>()
  let partyLevel: string | undefined
  /** Handouts and title cards shown while the table was out of play, waiting for the next row in it. */
  const waiting: ((row: BeatRow) => void)[] = []

  const tokensIn = (m: Modules, s: string | null): Record<string, Token> =>
    (s === null ? undefined : (m.tokens as TokensState | undefined)?.byScene?.[s]) ?? {}
  const fogIn = (m: Modules, s: string): SceneFog => (m.fog as FogState | undefined)?.byScene?.[s] ?? {}
  const fight = (m: Modules) => m.initiative as InitiativeState | undefined

  const add = <K extends BeatKind>(
    row: BeatRow,
    kind: K,
    weight: 1 | 2 | 3,
    text: string,
    facts: BeatFacts[K],
    more: Partial<BeatBase> & Pick<Drafted, 'key'> = {},
  ): BeatOf<K> & Drafted => {
    const draft = {
      id: '',
      kind,
      seq: [row.seq, row.seq],
      at: [row.at, row.at],
      sceneId: scene,
      tokens: [],
      ...(row.seat ? { seat: row.seat } : {}),
      weight,
      text,
      facts,
      ...more,
    } as unknown as BeatOf<K> & Drafted
    drafts.push(draft)
    return draft
  }
  const stretch = (draft: Drafted, row: BeatRow): void => {
    draft.seq[1] = Math.max(draft.seq[1], row.seq)
    draft.at[1] = Math.max(draft.at[1], row.at)
  }

  /** The character a seat plays in the scene on show. */
  const characterOf = (seat: string): Token | undefined => {
    const own = Object.values(tokensIn(modules, scene)).filter((t) => t.ownerId === seat)
    return own.find((t) => t.kind === 'pc') ?? own[0]
  }
  const actor = (seat: string | null, fallback = 'Someone'): string => {
    if (seat === null) return fallback
    if (seats.get(seat)?.dm) return 'The DM'
    return characterOf(seat)?.name ?? seats.get(seat)?.name ?? fallback
  }
  const roomRef = (mapId: string, id: string): RoomRef => {
    const room = geo.room(mapId, id)
    const name = room?.name.trim() ?? ''
    if (/^\d/.test(name)) return { id, code: name }
    const code = DEFAULT_ROOM.exec(name)?.[1] ?? (name === '' && room?.number !== undefined ? String(room.number) : undefined)
    return name === '' || code !== undefined ? { id, ...(code !== undefined ? { code } : {}) } : { id, name }
  }
  const levelOf = (mapId: string | undefined, t: { levelId?: string }): string | undefined =>
    (mapId === undefined ? undefined : geo.level(mapId, t.levelId)?.id) ?? t.levelId

  /** The level most player characters stand on; a tie keeps the one it was. */
  const levelNow = (m: Modules, was: string | undefined): string | undefined => {
    const mapId = scene === null ? undefined : mapOf.get(scene)
    const count = new Map<string, number>()
    for (const t of Object.values(tokensIn(m, scene))) {
      const level = t.ownerId ? levelOf(mapId, t) : undefined
      if (level !== undefined) count.set(level, (count.get(level) ?? 0) + 1)
    }
    const most = Math.max(0, ...count.values())
    if (most === 0 || (was !== undefined && count.get(was) === most)) return was
    return [...count].find(([, n]) => n === most)![0]
  }

  /** Takes a state as it stands: whatever it already holds is no moment of this record. */
  const settle = (m: Modules): void => {
    for (const line of (m.rolls as RollsState | undefined)?.log ?? []) seenRolls.add(line.id)
    for (const card of (m.triggers as TriggersState | undefined)?.journal ?? []) seenCards.add(card.id)
    for (const s of Object.values((m.triggers as TriggersState | undefined)?.byScene ?? {})) for (const line of s.log ?? []) seenLines.add(line.id)
    if (scene !== null) hold(scene, fogIn(m, scene))
    partyLevel = levelNow(m, undefined)
    walking.clear()
  }
  const foundIn = (s: string): Set<string> => {
    const key = `${s} ${mapOf.get(s)}`
    let set = found.get(key)
    if (!set) found.set(key, (set = new Set()))
    return set
  }
  /**
   * The rooms this fog holds count as found from here; answers the ones that were not. Asked only
   * of the scene on show, so a map nobody played on is never read.
   */
  const hold = (s: string, fog: SceneFog): string[] => {
    const mapId = mapOf.get(s)
    if (mapId === undefined || !fog.cleared) return []
    const known = foundIn(s)
    const fresh = geo.roomsHeld(mapId, fog).filter((id) => !known.has(id))
    for (const id of fresh) known.add(id)
    return fresh
  }

  const readStory = (row: BeatRow, before: Modules, after: Modules, live: boolean): void => {
    const [was, now] = [before.story as StoryState | undefined, after.story as StoryState | undefined]
    if (was === now || !now) return
    const show = (make: (at: BeatRow) => void): void => void (live ? make(row) : waiting.push(make))
    for (const which of ['titleCard', 'shown'] as const) {
      const at = now[which]?.shownAt
      if (at === undefined || at === was?.[which]?.shownAt) continue
      const key = {
        of: which,
        read: (m: Modules) => String((m.story as StoryState | undefined)?.[which]?.shownAt ?? ''),
        before: String(was?.[which]?.shownAt ?? ''),
        after: String(at),
      }
      if (which === 'titleCard') {
        const { text } = now.titleCard!
        show((r) => void add(r, 'title', 3, text, {}, { key, ...(row.seat ? { seat: row.seat } : {}) }))
      } else {
        const title = now.handouts.find((h) => h.id === now.shown!.handoutId)?.caption ?? 'a handout'
        show((r) => void add(r, 'handout', 3, `The DM handed over ${lowerArticle(title)}.`, { title }, { key, ...(row.seat ? { seat: row.seat } : {}) }))
      }
    }
  }

  const readWalks = (row: BeatRow, before: Modules): void => {
    const [was, now] = [tokensIn(before, scene), tokensIn(modules, scene)]
    if (was === now) return
    const mapId = scene === null ? undefined : mapOf.get(scene)
    for (const [id, t] of Object.entries(now)) {
      const from = was[id]
      if (!from || from === t || (from.x === t.x && from.y === t.y)) continue
      const step = { seq: row.seq, at: row.at, x: t.x, y: t.y }
      const level = levelOf(mapId, t)
      const open = walking.get(id)
      if (open && open.end === open.steps.length - 1 && row.at - open.steps[open.end]!.at < WALK_GAP_MS && open.draft.levelId === level) {
        open.steps.push(step)
        open.end++
        continue
      }
      const draft = add(row, 'walk', 1, '', {}, { tokens: [id], ...(level !== undefined ? { levelId: level } : {}) })
      const walk: Walk = {
        draft,
        tokenId: id,
        owned: t.ownerId !== null && t.ownerId !== undefined,
        hidden: t.hidden === true,
        name: t.name,
        mapId,
        steps: [{ seq: row.seq, at: row.at, x: from.x, y: from.y }, step],
        end: 1,
      }
      walks.push(walk)
      walking.set(id, walk)
    }
  }

  const readDoorsAndRooms = (row: BeatRow, before: Modules): void => {
    const opened: (BeatOf<'door'> & Drafted)[] = []
    const mapId = scene === null ? undefined : mapOf.get(scene)
    const [was, now] = [before.doors as DoorsState | undefined, modules.doors as DoorsState | undefined]
    if (scene !== null && was !== now) {
      const s = scene
      for (const [id, door] of Object.entries(now?.byScene?.[s] ?? {})) {
        const old = was?.byScene?.[s]?.[id]
        if (old === door) continue
        const drawn = mapId === undefined ? null : geo.door(mapId, id)
        const wasOpen = old?.open ?? drawn?.startsOpen ?? false
        const wasRevealed = old?.revealed ?? !drawn?.secret
        const name = drawn && drawn.name.trim() !== '' && !DEFAULT_DOOR.test(drawn.name.trim()) ? drawn.name.trim() : undefined
        const place = drawn
          ? { focus: { x: drawn.x - 0.5, y: drawn.y - 0.5, w: 1, h: 1 }, ...(drawn.levelId !== undefined ? { levelId: drawn.levelId } : {}) }
          : {}
        const who = row.seat && !seats.get(row.seat)?.dm ? characterOf(row.seat)?.id : undefined
        const flag = (field: 'open' | 'revealed') => ({
          key: { of: `door ${id} ${field}`, read: (m: Modules) => String((m.doors as DoorsState | undefined)?.byScene?.[s]?.[id]?.[field] ?? false), before: 'false', after: 'true' },
          tokens: who ? [who] : [],
        })
        if (door.revealed && !wasRevealed) {
          add(row, 'secret-door', 3, `${actor(row.seat)} found a hidden door.`, name ? { door: name } : {}, { ...place, ...flag('revealed') })
        }
        if (door.open && !wasOpen) {
          opened.push(
            add(row, 'door', 2, `${actor(row.seat)} opened ${name ? the(name) : 'a door'}.`, { ...(name ? { door: name } : {}), rooms: [] }, {
              ...place,
              ...flag('open'),
              ...(drawn?.secret && !door.revealed ? { secret: true } : {}),
            }),
          )
        }
      }
    }

    if (scene === null || mapId === undefined) return
    const s = scene
    const fog = fogIn(modules, s)
    if (fog.cleared === fogIn(before, s).cleared) return
    const fresh = hold(s, fog)
    if (fresh.length === 0) return
    const rooms = fresh.map((id) => roomRef(mapId, id))
    const door = opened[0]
    if (door) {
      door.weight = 3
      door.facts.rooms = rooms
      door.text = door.text.replace(/\.$/, ` and found ${roomPhrase(rooms)}.`)
      return
    }
    const drawn = fresh.flatMap((id) => geo.room(mapId, id) ?? [])
    const focus = boxOf(drawn.flatMap((r) => cornersOf(r.bounds)))
    const held = (m: Modules): string => {
      const inFog = new Set(geo.roomsHeld(mapId, fogIn(m, s)))
      return String(fresh.some((id) => inFog.has(id)))
    }
    add(row, 'reveal', 3, `The party found ${roomPhrase(rooms)}.`, { rooms }, {
      ...(drawn[0] ? { levelId: drawn[0].levelId } : {}),
      ...(focus ? { focus } : {}),
      key: { of: `rooms ${fresh.join()}`, read: held, before: 'false', after: 'true' },
    })
  }

  const readTriggers = (row: BeatRow, before: Modules): void => {
    const [was, now] = [before.triggers as TriggersState | undefined, modules.triggers as TriggersState | undefined]
    if (was === now || !now) return
    let shared = false
    if (now.journal !== was?.journal) {
      for (const card of now.journal ?? []) {
        if (seenCards.has(card.id)) continue
        seenCards.add(card.id)
        shared = true
        readAloud(row, card)
      }
    }
    for (const [s, slice] of Object.entries(now.byScene ?? {})) {
      if (slice.log === was?.byScene?.[s]?.log) continue
      for (const line of slice.log ?? []) {
        if (seenLines.has(line.id)) continue
        seenLines.add(line.id)
        // A shared card narrates its own arrival: that line is the read-aloud's, not a moment more.
        if (shared || s !== scene || !(line.toPlayers || line.forIdentityId)) continue
        add(row, 'trigger', 2, line.text, {}, line.toPlayers ? {} : { secret: true })
      }
    }
  }
  const readAloud = (row: BeatRow, card: JournalEntry): void => {
    const mapId = mapOf.get(card.sceneId)
    const room = card.sourceRoomId && mapId !== undefined ? roomRef(mapId, card.sourceRoomId) : undefined
    const held = (m: Modules) => String(((m.triggers as TriggersState | undefined)?.journal ?? []).some((j) => j.id === card.id))
    add(row, 'read-aloud', 3, 'The DM read aloud.', { title: card.title, body: card.body, kicker: card.kicker, ...(room ? { room } : {}) }, {
      key: { of: `card ${card.id}`, read: held, before: 'false', after: 'true' },
    })
  }

  const turnKey = (f: InitiativeState | undefined): string =>
    f?.status === 'running' ? `${f.round} ${f.entries[f.turn]?.key ?? ''}` : ''
  const readFight = (row: BeatRow, before: Modules): void => {
    const [was, now] = [fight(before), fight(modules)]
    if (was === now || !now) return
    const idle = !was || was.status === 'idle'
    const tokens = tokensIn(modules, scene)
    const at = (entries: readonly InitiativeEntry[]) => entries.flatMap((e) => (e.tokenId && tokens[e.tokenId] ? [tokens[e.tokenId]!] : []))
    const place = (standing: readonly Token[]): Partial<BeatBase> => {
      const focus = boxOf(standing)
      const level = standing[0] && levelOf(scene === null ? undefined : mapOf.get(scene), standing[0])
      return { tokens: standing.map((t) => t.id), ...(focus ? { focus } : {}), ...(level !== undefined ? { levelId: level } : {}) }
    }
    const status = { of: 'fight', read: (m: Modules) => String((fight(m)?.status ?? 'idle') !== 'idle') }
    if (idle && now.status !== 'idle') {
      // A combatant the players cannot see is not named in a sentence they are shown.
      const names = now.entries.filter((e) => !(e.tokenId && tokens[e.tokenId]?.hidden)).map((e) => e.name)
      add(row, 'fight-start', 3, names.length > 0 ? `A fight broke out: ${list(names)}.` : 'A fight broke out.', {}, {
        ...place(at(now.entries)),
        key: { ...status, before: 'false', after: 'true' },
      })
    }
    if (now.status === 'running') {
      const round = { of: 'round', read: (m: Modules) => String(fight(m)?.round ?? 0), before: String(was?.round ?? 0), after: String(now.round) }
      if (now.round > (was?.round ?? 0) && now.round > 1) add(row, 'round', 2, `Round ${now.round}.`, { round: now.round }, { key: round })
      const entry = now.entries[now.turn]
      if (entry && turnKey(now) !== turnKey(was)) {
        const standing = at([entry])
        add(row, 'turn', 1, `${entry.name}'s turn.`, { round: now.round, name: entry.name }, {
          ...place(standing),
          ...(standing[0]?.hidden ? { secret: true } : {}),
          key: { of: 'turn', read: (m: Modules) => turnKey(fight(m)), before: turnKey(was), after: turnKey(now) },
        })
      }
    }
    if (!idle && now.status === 'idle') {
      const rounds = was!.round
      const text = rounds > 0 ? `The fight ended after ${rounds} ${rounds === 1 ? 'round' : 'rounds'}.` : 'The fight ended.'
      add(row, 'fight-end', 3, text, { rounds }, { ...place(at(was!.entries)), key: { ...status, before: 'true', after: 'false' } })
    }
  }

  const lineOf = (row: BeatRow, r: { total?: number; formula?: string; breakdown?: string }): RollLine => ({
    seq: row.seq,
    total: r.total!,
    ...(r.formula ? { formula: r.formula } : {}),
    ...(r.breakdown ? { dice: r.breakdown } : {}),
  })
  /** A roll carries its roller, not their token: the character they play here, else their name. */
  const roller = (identityId: string, playerName: string): { who: string; token?: string } => {
    if (seats.get(identityId)?.dm) return { who: 'The DM' }
    const own = characterOf(identityId)
    return own ? { who: own.name, token: own.id } : { who: playerName }
  }
  const readRolls = (row: BeatRow, before: Modules): void => {
    const [was, now] = [before.rolls as RollsState | undefined, modules.rolls as RollsState | undefined]
    if (was === now || !now) return
    const fresh = (now.log ?? []).filter((line) => !seenRolls.has(line.id))
    for (const line of fresh) seenRolls.add(line.id)
    if (now.requests !== was?.requests) {
      const old = new Map((was?.requests ?? []).map((r) => [r.id, r]))
      for (const req of now.requests ?? []) readCall(row, req, old.get(req.id), fresh)
    }
    for (const line of fresh) if (line.requestId === undefined && line.total !== undefined) readRoll(row, line)
  }
  const readCall = (row: BeatRow, req: RollRequest, old: RollRequest | undefined, lines: readonly RollEvent[]): void => {
    const added = req.results.filter((r) => !old?.results.some((o) => o.identityId === r.identityId))
    const known = calls.get(req.id)
    if (!known && old && added.length === 0) return
    const call =
      known ??
      add(row, 'roll-call', 2, '', { subject: req.label.replace(/ check$/i, ''), ...(req.dc !== undefined ? { dc: req.dc } : {}), results: [] }, { secret: true })
    calls.set(req.id, call)
    for (const result of added) {
      const nat = lines.find((l) => l.requestId === req.id && l.identityId === result.identityId)?.nat
      const by = roller(result.identityId, result.playerName)
      call.facts.results.push({ ...lineOf(row, result), ...by, ...(nat ? { nat } : {}) })
      if (by.token) call.tokens.push(by.token)
      stretch(call, row)
    }
    if (req.shared) delete call.secret
    const { subject, results } = call.facts
    call.text = results.length > 0 ? `${subject}: ${results.map((r) => `${r.who} ${r.total}`).join(', ')}.` : `The DM asked for ${subject}.`
  }
  const readRoll = (row: BeatRow, line: RollEvent): void => {
    const shown = (line.mode ?? (line.visibility === 'public' ? 'public' : 'dm')) === 'public'
    const by = roller(line.identityId, line.playerName)
    const title = line.title?.trim()
    const facts = { ...lineOf(row, line), ...(title ? { title } : {}) }
    const d20 = line.formula === undefined || /d20(?!\d)/i.test(line.formula)
    const attack = attacks.get(line.identityId)
    if (!d20 && attack && row.at - attack.at[0] <= DAMAGE_MS && !attack.secret === shown) {
      attack.facts.damage.push(facts)
      attack.text = attack.text.replace(/\.$/, `, ${line.total} damage.`)
      return stretch(attack, row)
    }
    const text = title ? `${by.who} rolled ${title}: ${line.total}.` : `${by.who} rolled ${line.total}.`
    const roll = add(row, 'roll', line.nat ? 3 : 2, text, { ...facts, ...by, ...(line.nat ? { nat: line.nat } : {}), ...(shown ? {} : { dmOnly: true }), damage: [] }, {
      seat: line.identityId,
      tokens: by.token ? [by.token] : [],
      ...(shown ? {} : { secret: true }),
    })
    if (d20) attacks.set(line.identityId, roll)
  }

  const readHp = (row: BeatRow, before: Modules): void => {
    const [was, now] = [tokensIn(before, scene), tokensIn(modules, scene)]
    if (was === now) return
    const s = scene!
    for (const [id, t] of Object.entries(now)) {
      const [from, to] = [was[id]?.hp?.current, t.hp?.current]
      if (from === undefined || to === undefined || from === to || (from > 0) === (to > 0)) continue
      const level = levelOf(mapOf.get(s), t)
      const more = {
        tokens: [id],
        focus: { x: t.x, y: t.y, w: 0, h: 0 },
        ...(level !== undefined ? { levelId: level } : {}),
        ...(t.hidden ? { secret: true as const } : {}),
        key: { of: `hp ${id}`, read: (m: Modules) => String(tokensIn(m, s)[id]?.hp?.current), before: String(from), after: String(to) },
      }
      if (to <= 0) add(row, 'down', 3, `${t.name} went down.`, { name: t.name, owned: !!t.ownerId }, more)
      else add(row, 'up', 2, `${t.name} was back up.`, { name: t.name }, more)
    }
  }

  const readLevel = (row: BeatRow, before: Modules): void => {
    if (tokensIn(before, scene) === tokensIn(modules, scene)) return
    const was = partyLevel
    partyLevel = levelNow(modules, was)
    if (was === undefined || partyLevel === undefined || partyLevel === was) return
    const mapId = mapOf.get(scene!)
    const [from, to] = mapId === undefined ? [null, null] : [geo.level(mapId, was), geo.level(mapId, partyLevel)]
    const text = from && to ? `The party went ${to.order > from.order ? 'up' : 'down'} to ${the(to.name)}.` : 'The party changed floors.'
    const party = Object.values(tokensIn(modules, scene)).filter((t) => t.ownerId && levelOf(mapId, t) === partyLevel)
    const focus = boxOf(party)
    add(row, 'level', 2, text, to ? { name: to.name } : {}, {
      levelId: partyLevel,
      tokens: party.map((t) => t.id),
      ...(focus ? { focus } : {}),
      key: { of: 'level', read: () => partyLevel ?? '', before: was, after: partyLevel },
    })
  }

  /** An undo takes back the beats whose value it put back; a redo brings them again. */
  const readHistory = (op: 'undo' | 'redo', before: Modules): void => {
    const levelWas = partyLevel
    // Fog put back uncovers its rooms for a second finding; fog a redo clears again is found.
    const mapId = scene === null ? undefined : mapOf.get(scene)
    if (scene !== null && mapId !== undefined) {
      const [was, now] = [fogIn(before, scene), fogIn(modules, scene)]
      const held = new Set(geo.roomsHeld(mapId, now))
      const known = foundIn(scene)
      for (const id of geo.roomsHeld(mapId, was)) if (!held.has(id)) known.delete(id)
      hold(scene, now)
    }
    const read = (key: NonNullable<Drafted['key']>, m: Modules, level: string | undefined): string => {
      const now = partyLevel
      partyLevel = level
      const value = key.read(m)
      partyLevel = now
      return value
    }
    const levelIs = levelNow(modules, levelWas)
    const done = new Set<string>()
    const order = op === 'undo' ? [...drafts].reverse() : drafts
    for (const draft of order) {
      const { key } = draft
      if (!key || !!draft.undone !== (op === 'redo')) continue
      const [was, now] = [read(key, before, levelWas), read(key, modules, levelIs)]
      if (was === now) continue
      const [from, to] = op === 'undo' ? [key.after, key.before] : [key.before, key.after]
      if (was !== from || now !== to) continue
      // One beat per value: a door opened twice loses its second opening, not both.
      if (done.has(key.of)) continue
      done.add(key.of)
      draft.undone = op === 'undo'
    }
    partyLevel = levelIs
    const [was, now] = [tokensIn(before, scene), tokensIn(modules, scene)]
    for (const [id, t] of Object.entries(now)) {
      if (!was[id] || (was[id].x === t.x && was[id].y === t.y)) continue
      const walk = [...walks].reverse().find((w) => w.tokenId === id && w.steps.some((p) => p.x === t.x && p.y === t.y))
      if (walk) {
        const here = walk.steps.map((p) => p.x === t.x && p.y === t.y)
        walk.end = op === 'undo' ? here.indexOf(true) : here.lastIndexOf(true)
      }
      walking.delete(id)
    }
  }

  rows.forEach((row, i) => {
    if (i === 0 || row.at - rows[i - 1]!.at > SITTING_GAP_MS) {
      add(row, 'sitting', 3, '', {})
      walking.clear()
    }
    const live = playing[i]! && (i === 0 || playing[i - 1]!)
    const before = modules
    switch (row.kind) {
      case 'open':
      case 'sync': {
        const body = row.body as OpenBody
        modules = { ...body.modules }
        for (const s of body.scenes) {
          mapOf.set(s.id, s.mapId)
          sceneNames.set(s.id, s.name)
        }
        for (const p of body.players) seats.set(p.identityId, { name: p.name, dm: (p as PlayerInfo).role === 'dm' })
        scene = body.activeSceneId
        settle(modules)
        break
      }
      case 'seat': {
        const seat = row.body as SeatBody
        seats.set(seat.identityId, { name: seat.name, dm: seat.role === 'dm' })
        break
      }
      case 'scene': {
        const body = row.body as SceneBody
        const moved = body.sceneId !== scene
        mapOf.set(body.sceneId, body.mapId)
        scene = body.sceneId
        // What the new map shows as it comes on is where the party starts on it.
        hold(scene, fogIn(modules, scene))
        walking.clear()
        partyLevel = levelNow(modules, undefined)
        const name = sceneNames.get(scene) ?? ''
        if (moved && live) add(row, 'scene', 3, name ? `The story moved to ${name}.` : 'The story moved on.', { name })
        break
      }
      case 'mark': {
        const { mark } = row.body as MarkEvent
        if (live && mark.kind === 'ping') add(row, 'ping', 1, '', {}, { focus: { x: mark.x, y: mark.y, w: 0, h: 0 } })
        break
      }
      case 'write': {
        const body = row.body as WriteBody
        modules = { ...before }
        for (const [name, changes] of Object.entries(body.changes)) modules[name] = applyForward(modules[name], changes)
        // The DM may be known by the role of a row before any seat row names them.
        if (body.role === 'dm' && row.seat && !seats.has(row.seat)) seats.set(row.seat, { name: 'DM', dm: true })
        if (body.action === 'undo' || body.action === 'redo') {
          readHistory(body.action, before)
          settleLogs()
          break
        }
        if (RESETS.has(`${body.module}.${body.action}`) || !live) {
          if (!RESETS.has(`${body.module}.${body.action}`)) readStory(row, before, modules, false)
          settle(modules)
          break
        }
        if (body.module === 'tokens' && body.action === 'move') readWalks(row, before)
        readStory(row, before, modules, true)
        readDoorsAndRooms(row, before)
        readTriggers(row, before)
        readRolls(row, before)
        readFight(row, before)
        readHp(row, before)
        readLevel(row, before)
        break
      }
    }
    if (playing[i]) for (const make of waiting.splice(0)) make(row)
  })

  /** Lines an undo put back are not new. */
  function settleLogs(): void {
    for (const card of (modules.triggers as TriggersState | undefined)?.journal ?? []) seenCards.add(card.id)
  }

  for (const walk of walks) finishWalk(walk, geo, roomRef)
  const kept = joinWalks(
    drafts.filter((d) => !d.undone),
    walks,
  )
  const order = new Map(kept.map((d, i) => [d, i]))
  kept.sort((a, b) => a.seq[0] - b.seq[0] || order.get(a)! - order.get(b)!)
  const ids = new Map<number, number>()
  return kept.map(({ key: _key, undone: _undone, ...beat }) => {
    const n = (ids.get(beat.seq[0]) ?? 0) + 1
    ids.set(beat.seq[0], n)
    return { ...beat, id: n === 1 ? String(beat.seq[0]) : `${beat.seq[0]}.${n}` } as Beat
  })
}

/** A walk's route, reach and sentence, once its last step is known; one that went nowhere is dropped. */
function finishWalk(walk: Walk, geo: BeatGeo, roomRef: (mapId: string, id: string) => RoomRef): void {
  const { draft, mapId } = walk
  const steps = walk.steps.slice(0, walk.end + 1)
  const [from, to] = [steps[0]!, steps.at(-1)!]
  if (Math.hypot(to.x - from.x, to.y - from.y) < 0.01) {
    draft.undone = true
    return
  }
  draft.seq[1] = to.seq
  draft.at[1] = to.at
  draft.paths = { [walk.tokenId]: simplified(steps) }
  draft.focus = boxOf(steps)!
  if (walk.hidden) draft.secret = true
  if (mapId === undefined) return
  const end = geo.roomAt(mapId, draft.levelId, to.x, to.y)
  if (end === null || end === geo.roomAt(mapId, draft.levelId, from.x, from.y)) return
  const room = roomRef(mapId, end)
  draft.facts.room = room
  if (room.name !== undefined) draft.text = `${walk.name} made for ${the(room.name)}.`
}

/** Characters who walked at the same time, on one floor, walked together. */
function joinWalks(drafts: Drafted[], walks: readonly Walk[]): Drafted[] {
  const names = new Map<Drafted, string[]>()
  const gone = new Set<Drafted>()
  let party: Walk['draft'] | null = null
  for (const { draft, owned, hidden, name } of [...walks].sort((a, b) => a.draft.seq[0] - b.draft.seq[0])) {
    if (draft.undone || !owned || hidden) continue
    const lead = party
    if (!lead || draft.at[0] > lead.at[1] || draft.sceneId !== lead.sceneId || draft.levelId !== lead.levelId) {
      party = draft
      names.set(draft, [name])
      continue
    }
    gone.add(draft)
    if (!lead.tokens.includes(draft.tokens[0]!)) {
      lead.tokens.push(...draft.tokens)
      names.get(lead)!.push(name)
    }
    for (const [id, path] of Object.entries(draft.paths!)) lead.paths![id] = [...(lead.paths![id] ?? []), ...path]
    lead.focus = boxOf([...cornersOf(lead.focus!), ...cornersOf(draft.focus!)])!
    lead.seq[1] = Math.max(lead.seq[1], draft.seq[1])
    lead.at[1] = Math.max(lead.at[1], draft.at[1])
    // One sentence for them all only when they were all going to the same place.
    const room = lead.facts.room
    if (room && room.id === draft.facts.room?.id) lead.text = room.name === undefined ? '' : `${list(names.get(lead)!)} made for ${the(room.name)}.`
    else {
      lead.text = ''
      delete lead.facts.room
    }
  }
  return drafts.filter((d) => !gone.has(d))
}

/** A name and how many times, in the order they first came up. */
export interface Tally {
  name: string
  /** The token to draw beside it. */
  token?: string
  count: number
}

export interface NightStats {
  rooms: number
  doors: number
  walks: number
  fights: number
  rounds: number
  /** Every logged roll with a total: damage and the answers to a call too. */
  rolls: number
  nat20: Tally[]
  nat1: Tally[]
  down: Tally[]
  healed: Tally[]
  /** Nobody's character, down and never back up. */
  died: Tally[]
}

/** The night in numbers, for the end card. */
export function nightStats(beats: readonly Beat[]): NightStats {
  const stats: NightStats = { rooms: 0, doors: 0, walks: 0, fights: 0, rounds: 0, rolls: 0, nat20: [], nat1: [], down: [], healed: [], died: [] }
  const tally = (into: Tally[], name: string, token?: string): void => {
    const known = into.find((t) => t.name === name && t.token === token)
    if (known) known.count++
    else into.push({ name, ...(token ? { token } : {}), count: 1 })
  }
  const natural = (r: { nat?: 20 | 1; who: string; token?: string }): void => {
    if (r.nat) tally(r.nat === 20 ? stats.nat20 : stats.nat1, r.who, r.token)
  }
  const dead = new Map<string, string>()
  let round = 0
  const endFight = (): void => {
    stats.rounds += round
    round = 0
  }
  for (const beat of beats) {
    switch (beat.kind) {
      case 'walk':
        stats.walks++
        break
      case 'door':
        stats.doors++
        stats.rooms += beat.facts.rooms.length
        break
      case 'reveal':
        stats.rooms += beat.facts.rooms.length
        break
      case 'fight-start':
        endFight()
        stats.fights++
        break
      case 'round':
      case 'turn':
        round = Math.max(round, beat.facts.round)
        break
      case 'fight-end':
        round = beat.facts.rounds
        endFight()
        break
      case 'roll':
        stats.rolls += 1 + beat.facts.damage.length
        natural(beat.facts)
        break
      case 'roll-call':
        stats.rolls += beat.facts.results.length
        beat.facts.results.forEach(natural)
        break
      case 'down':
        if (beat.facts.owned) tally(stats.down, beat.facts.name, beat.tokens[0])
        else dead.set(beat.tokens[0]!, beat.facts.name)
        break
      case 'up':
        dead.delete(beat.tokens[0]!)
        tally(stats.healed, beat.facts.name, beat.tokens[0])
        break
    }
  }
  endFight()
  for (const [token, name] of dead) tally(stats.died, name, token)
  return stats
}
