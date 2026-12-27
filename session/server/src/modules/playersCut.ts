// The players' cut of one sitting (replay-editor plan §4.2): the record played again row by row
// for somebody who owns no token, each module cut by its own `redact` over the recorded state, and
// what changed between one cut state and the next written down as the cut's rows. So it holds what
// every player was sent, and nothing else.
//
// The redactions are the live table's own, over a stand-in for the stores that answers with the
// recorded state (`stageOf`). What comes out of them is then copied field by field (`shown`): the
// link is read by anybody, so a field nobody listed here does not travel, and neither does a module.

import type { MarkEvent, PlayerInfo } from '@dnd/core/src/shared/protocol'
import type { Layer, SerializedMapData } from '@dnd/core/src/store/types'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: the level rules every reader shares
import { tokenLevelId } from '@dnd/core/src/shared/visionGate'
import type { GameModule, Viewer } from '@dnd/mechanics/contract'
import { doorsModule, type DoorLiveState, type DoorsState } from '@dnd/mechanics/doors'
import { fogModule, fogOn, rebaseRegion, toBase64, toBytes, type FogState, type RegionMask, type SceneFog } from '@dnd/mechanics/fog'
import { createInitiativeModule, type InitiativeState } from '@dnd/mechanics/initiative'
import { pinsModule, type Pin, type PinsState } from '@dnd/mechanics/pins'
import { applyForward, type JournalChange, type OpenBody, type SceneBody, type SeatBody, type WriteBody } from '@dnd/mechanics/record'
import { beatsOf, playingOf, type Beat, type BeatRow } from '@dnd/mechanics/record/beats'
import { applyEdits, type BeatEdit, type SittingEdits } from '@dnd/mechanics/record/edits'
import { rollsModule, type RollEvent, type RollRequest, type RollsState } from '@dnd/mechanics/rolls'
import { soundOf, type PlacedSound, type SoundState } from '@dnd/mechanics/sound'
import { storyModule, type Handout, type StoryState } from '@dnd/mechanics/story'
import { TABLE_INITIAL, type TableState } from '@dnd/mechanics/table'
import { tokensModule, type SceneVision, type Token, type TokensState } from '@dnd/mechanics/tokens'
import { triggersModule, type JournalEntry, type SceneTriggers, type TriggerLogEntry, type TriggersState } from '@dnd/mechanics/triggers'
import type { Stores } from '../db/stores'
import { sceneMapOfRow, type SceneMap } from '../fog/sceneMap'
import { createVision, type Vision } from '../fog/vision'
import { forwardChanges } from './journal'
import { geoOf } from './recordBeats'

type Modules = Record<string, unknown>

/** What the link plays: the replay page's own shapes, with everything in them cut. */
export interface CutReplay {
  campaign: string
  /** The night's name, when the DM gave it one. */
  title?: string
  rows: BeatRow[]
  beats: Beat[]
}

export interface PlayersCut {
  replay: CutReplay
  /** By map id: the map as far as the party explored it, its pictures left out and named in `imageKeys`. */
  maps: Record<string, SerializedMapData>
  /** The uploaded pictures it shows. */
  assets: string[]
  /** Captions and chapter names of moments the players never saw. */
  unmatched: number
}

export interface CutInput {
  stores: Stores
  campaignId: string
  /** The whole record, bodies parsed, and its beats as the DM reads them. */
  rows: readonly BeatRow[]
  beats: readonly Beat[]
  sitting: { firstSeq: number; lastSeq: number }
  edits: SittingEdits
}

/** Owns no token and is no seat of any table, so nothing addressed to one person reaches them. */
const WATCHER = 'watcher'
/** What a person is called where a name would be: a roster name may be somebody's Discord name. */
const SOMEBODY = 'A player'

/** A record's server-side work must not hold up a table that is live meanwhile. */
const SLICE_MS = 15
const breath = (): Promise<void> => new Promise((done) => setImmediate(done))

/** Row names the beats read something from; every other one is only "a write". */
const NAMED: ReadonlySet<string> = new Set(['tokens.move', 'scenes.reset', 'scenes.forget', 'sessions.reset'])

const byScene = <T>(state: unknown, scenes: ReadonlySet<string>): Record<string, T> =>
  Object.fromEntries(Object.entries((state as { byScene?: Record<string, T> } | undefined)?.byScene ?? {}).filter(([id]) => scenes.has(id)))

/** Only these fields of an object, and only those it has. */
function pick<T extends object, K extends keyof T>(from: T, ...keys: K[]): Pick<T, K> {
  const out = {} as Pick<T, K>
  for (const key of keys) if (from[key] !== undefined) out[key] = from[key]
  return out
}

/** One copy per thing copied, so a list that only grew is written down as what was added to it. */
function once<A extends object, B>(make: (from: A) => B): (from: A) => B {
  const made = new WeakMap<A, B>()
  return (from) => {
    let out = made.get(from)
    if (out === undefined) made.set(from, (out = make(from)))
    return out
  }
}

/**
 * Ids for the people of the record: nothing in the cut says who they are. Each keeps the colour
 * the table draws a person in (`seatColour` in the client: this sum, over eight colours).
 */
function standIns(): (id: string) => string {
  const colour = (id: string): number => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % 8
  const known = new Map<string, string>()
  return (id) => {
    let own = known.get(id)
    if (own === undefined) {
      let n = 0
      do own = `p${known.size + 1}-${n++}`
      while (colour(own) !== colour(id))
      known.set(id, own)
    }
    return own
  }
}

/** One scene as the fog rules see it, over recorded state: the live rules, kept warm between rows. */
interface Stage {
  vision: Vision
  /** The level most of the party stands on, by the rule the story's own level beats use. */
  level: string | undefined
  mapId: string
  revision: number
  /** What the last revision was of. */
  slices: readonly unknown[]
}

/** Null when nothing was played in what the edits leave of the sitting. */
export async function playersCut({ stores, campaignId, rows, beats, sitting, edits }: CutInput): Promise<PlayersCut | null> {
  const firstSeq = Math.max(sitting.firstSeq, edits.trim?.firstSeq ?? 0)
  const lastSeq = Math.min(sitting.lastSeq, edits.trim?.lastSeq ?? Infinity)
  const inside = rows.filter((r) => r.seq >= firstSeq && r.seq <= lastSeq)
  if (inside.length === 0) return null
  // The cut opens on the table as it stood before its first row, so that row is still a moment of it.
  const opening = rows[rows.indexOf(inside[0]!) - 1]
  /** What was logged up to then is an earlier night's, or was cut off. */
  const since = opening?.at ?? -Infinity
  const playing = new Map(playingOf(rows).map((on, i) => [rows[i]!.seq, on]))
  const who = standIns()

  // ── What has to be known before the first row: the scenes the party was on, who sat at the
  // table, and what the DM's edits take off the screen itself.
  const visited = new Set<string>()
  const seats = new Map<string, PlayerInfo['role']>()
  /** The recorded moments the DM edited, by the row they begin on. */
  const edited = new Map<number, { beat: Beat; edit: BeatEdit }[]>()
  for (const beat of beats) {
    const edit = edits.beats[beat.id]
    if (edit) edited.set(beat.seq[0], [...(edited.get(beat.seq[0]) ?? []), { beat, edit }])
  }
  const hides = (seq: number, kind: Beat['kind']): boolean => edited.get(seq)?.some(({ beat, edit }) => beat.kind === kind && edit.hidden) === true
  /** By `shownAt`: null for a card whose showing is hidden, else a title's new words. */
  const cards = new Map<number, string | null>()
  let startScene: string | null = null
  {
    let active: string | null = null
    let story: unknown
    for (const row of rows) {
      if (row.seq > lastSeq) break
      if (row.kind === 'open' || row.kind === 'sync') {
        const body = row.body as OpenBody
        active = body.activeSceneId
        story = body.modules.story
        for (const p of body.players) if (!p.service) seats.set(p.identityId, p.role)
      } else if (row.kind === 'scene') active = (row.body as SceneBody).sceneId
      else if (row.kind === 'seat') {
        const seat = row.body as SeatBody
        if (!seats.has(seat.identityId)) seats.set(seat.identityId, seat.role === 'dm' ? 'dm' : 'player')
      } else if (row.kind === 'write') {
        const { changes } = row.body as WriteBody
        if (changes.story) story = applyForward(story, changes.story)
      }
      if (row.seq < firstSeq) continue
      if (playing.get(row.seq) && active !== null) {
        startScene ??= active
        visited.add(active)
      }
      for (const { beat, edit } of edited.get(row.seq) ?? []) {
        if (beat.kind !== 'title' && beat.kind !== 'handout') continue
        const { titleCard, shown } = (story ?? {}) as Partial<StoryState>
        const card = beat.kind === 'title' ? titleCard : shown
        if (card && edit.hidden) cards.set(card.shownAt, null)
        else if (card && beat.kind === 'title' && edit.text !== undefined) cards.set(card.shownAt, edit.text)
      }
    }
  }
  if (startScene === null) return null
  /** The players at the table as of the row being read; a call or a handout for all of them was for everyone. */
  const roster = new Set<string>()
  const everyone = (ids: readonly string[]): boolean => roster.size > 0 && [...roster].every((id) => ids.includes(id))
  const players: PlayerInfo[] = [...seats].map(([id, role]) => ({ identityId: who(id), name: role === 'dm' ? 'The DM' : SOMEBODY, role, connected: true }))

  // ── The recorded table, and the live rules standing on it.
  let modules: Modules = {}
  const scenes = new Map<string, { name: string; mapId: string }>()
  let active: string | null = null
  const stages = new Map<string, Stage>()
  const stageOf = (sceneId: string): Stage => {
    let stage = stages.get(sceneId)
    if (stage) return stage
    const made: Omit<Stage, 'vision'> = { level: undefined, mapId: scenes.get(sceneId)?.mapId ?? '', revision: 0, slices: [] }
    // All of the stores that the fog rules read.
    const over = {
      moduleState: { get: (_campaign: string, name: string) => modules[name], get revision() { return stage!.revision } },
      scenes: { get: (id: string) => (id === sceneId ? { map_id: stage!.mapId } : undefined) },
      maps: stores.maps,
    }
    stage = Object.assign(made, { vision: createVision(over as unknown as Stores) })
    stages.set(sceneId, stage)
    return stage
  }
  const tokensOn = (sceneId: string): Record<string, Token> => (modules.tokens as TokensState | undefined)?.byScene?.[sceneId] ?? {}
  /** The level most player characters stand on; a tie keeps the one it was. */
  const partyLevel = (sceneId: string, was: string | undefined): string | undefined => {
    const data = stageOf(sceneId).vision.sceneMapOf(sceneId)?.data
    const count = new Map<string, number>()
    for (const t of Object.values(tokensOn(sceneId))) {
      if (!t.ownerId || !data) continue
      const level = tokenLevelId(data, t.levelId)
      count.set(level, (count.get(level) ?? 0) + 1)
    }
    const most = Math.max(0, ...count.values())
    if (most === 0 || (was !== undefined && count.get(was) === most)) return was
    return [...count].find(([, n]) => n === most)![0]
  }
  /** Brings every scene up to the recorded state; the rules answer afresh only for one that moved. */
  const restage = (): void => {
    for (const sceneId of visited) {
      const mapId = scenes.get(sceneId)?.mapId
      if (mapId === undefined) continue
      const stage = stageOf(sceneId)
      const slices = ['fog', 'doors', 'triggers', 'crossings'].map((name) => (modules[name] as { byScene?: Modules } | undefined)?.byScene?.[sceneId])
      if (stage.mapId !== mapId) {
        stage.mapId = mapId
        stage.vision.invalidateScene(sceneId)
        stage.revision++
      }
      if (slices.some((s, i) => s !== stage.slices[i])) stage.revision++
      stage.slices = slices
      stage.level = partyLevel(sceneId, stage.level)
    }
  }
  const viewer: Viewer = { role: 'player', identityId: WATCHER }
  /** With no map to judge by, the live rules hide nothing; here nothing is known instead. */
  const visionOf = (sceneId: string): SceneVision => stageOf(sceneId).vision.visionOf(sceneId, viewer) ?? { roomAt: () => null, known: () => false }

  const tokens = tokensModule(
    visionOf,
    (sceneId) => {
      const { vision, level } = stageOf(sceneId)
      return vision.levelFilterOf(sceneId, { ...viewer, ...(level === undefined ? {} : { viewLevelId: level }) })
    },
  )
  const doors = doorsModule(() => [], (sceneId) => stageOf(sceneId).vision.playerDoors(sceneId))
  const fog = fogModule(() => null, () => [], () => false)
  const story = storyModule()
  const triggers = triggersModule({
    prepOf: () => null,
    tokensOf: () => ({}),
    exploredOf: () => [],
    keptLightsOf: (sceneId) => stageOf(sceneId).vision.keptLightsOf(sceneId) ?? new Set(),
    keptRoomsOf: (sceneId) => stageOf(sceneId).vision.keptRoomsOf(sceneId) ?? new Set(),
  })
  /** The tokens as the watcher holds them at this row: whose combatants they are sent goes by it. */
  let held: TokensState = { library: {}, byScene: {} }
  const initiative = createInitiativeModule({
    tokensWithheldOf: (sceneId) => new Set(Object.keys(tokensOn(sceneId)).filter((id) => !held.byScene[sceneId]?.[id])),
  })
  const cut = <S>(module: GameModule<S>, state: S): S => module.redact!(state, viewer)

  // ── What of a cut state the page shows, field by field.
  const assets = new Set<string>()
  const picture = (id: string | null | undefined): string | null => {
    if (id) assets.add(id)
    return id ?? null
  }
  /** A person goes by the character they play, once the players have been sent it. */
  const named = (t: Token): void => {
    const player = t.ownerId && t.kind === 'pc' ? players.find((p) => p.identityId === who(t.ownerId!)) : undefined
    if (player?.name === SOMEBODY) player.name = t.name
  }
  const shownToken = (t: Token): Token => ({
    ...pick(t, 'id', 'name', 'x', 'y', 'elevation', 'z', 'size', 'disposition', 'kind', 'packAsset', 'ring', 'nameplate', 'levelId', 'light', 'conditions', 'effects', 'concentration', 'hp', 'deathSaves', 'showHp'),
    imageAssetId: picture(t.imageAssetId),
    ownerId: t.ownerId ? who(t.ownerId) : null,
    hidden: false,
    defId: null,
    sight: null,
    light: t.light ?? null,
  })
  const shownHandout = (h: Handout): Handout => {
    picture(h.assetId)
    picture(h.back?.assetId)
    return pick(h, 'id', 'assetId', 'text', 'caption', 'from', 'back')
  }
  const toldRoll = once((r: RollEvent) => ({
    ...pick(r, 'id', 'at', 'source', 'title', 'formula', 'breakdown', 'total', 'nat', 'requestId'),
    identityId: who(r.identityId),
    playerName: r.characterName ?? SOMEBODY,
    visibility: 'public' as const,
    mode: 'public' as const,
  }))
  /** A call every player was asked is theirs from the asking; its answers once the DM shared them, as the shared line says them. */
  const asked = new Map<string, boolean>()
  /** 'All' is stored as whoever sat there when it was asked, so it is read against them then. */
  const askedAll = (r: RollRequest): boolean => {
    if (!asked.has(r.id)) asked.set(r.id, r.targets === null || everyone(r.targets))
    return asked.get(r.id)!
  }
  const toldCall = once((r: RollRequest): RollRequest => ({
    ...pick(r, 'id', 'at', 'label', 'dc'),
    targets: null,
    shared: r.shared,
    results: r.shared ? r.results.map((x) => ({ identityId: who(x.identityId), playerName: SOMEBODY, total: x.total, at: x.at })) : [],
  }))
  const toldCard = once((j: JournalEntry) => pick(j, 'id', 'at', 'kicker', 'title', 'body', 'sceneId', 'sourceRoomId'))
  const toldLine = once((l: TriggerLogEntry) => ({ ...pick(l, 'id', 'at', 'text'), kind: 'line', toPlayers: true }))
  /** Lines whose moment is hidden: they make no sound either. */
  const hushed = new Set<string>()
  const cueOf = once((l: TriggerLogEntry) => ({ ...pick(l, 'id', 'at', 'sound'), kind: 'line', text: '', toPlayers: true }))

  const shownStory = (state: StoryState): StoryState => {
    const to = state.shown?.audience
    const { shown, titleCard, handouts } = cut(story, state.shown && Array.isArray(to) && everyone(to) ? { ...state, shown: { ...state.shown, audience: 'all' } } : state)
    const words = titleCard ? cards.get(titleCard.shownAt) : undefined
    const card = shown && cards.get(shown.shownAt) !== null ? shown : null
    return {
      handouts: handouts.filter((h) => h.id === card?.handoutId).map(shownHandout),
      shown: card && { ...pick(card, 'handoutId', 'mode', 'shownAt'), audience: 'all', dismissed: [] },
      titleCard: titleCard && words !== null ? { ...pick(titleCard, 'mode', 'shownAt'), text: words ?? titleCard.text, dismissed: [] } : null,
      journal: [],
    }
  }
  const shownFight = (state: InitiativeState): InitiativeState => {
    const now = cut(initiative, state)
    // A fight none of whose combatants the players were sent is no fight to them.
    if (!now.sceneId || !visited.has(now.sceneId) || now.entries.length === 0) return { status: 'idle', sceneId: null, round: 0, turn: 0, entries: [], log: [] }
    return {
      ...pick(now, 'status', 'sceneId', 'round', 'turn'),
      entries: now.entries.map((e) => ({
        ...pick(e, 'key', 'name', 'kind', 'tokenId', 'initiative', 'conditions'),
        ...(e.identityId ? { identityId: who(e.identityId) } : {}),
        // The order says who is down; how many hit points anyone has is the token's to show.
        ...(e.hp?.current === 0 ? { hp: { current: 0, max: 0 } } : {}),
      })),
      log: [],
    }
  }
  const shownScene = (s: SceneTriggers): SceneTriggers => ({
    fired: {},
    armed: {},
    disabled: {},
    prompts: [],
    ...pick(s, 'lightOverrides', 'lightEdits', 'roomEdits', 'startLevelId', 'darkness'),
    log: [],
  })
  const tonight = <T extends { at: number }>(list: readonly T[] | undefined): T[] => (list ?? []).filter((x) => x.at > since)

  /** The last answer per module and what it was made from. */
  const last = new Map<string, { from: readonly unknown[]; told: unknown; page: unknown }>()
  const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b)
  /**
   * One module as the players hold it: `told` is what the moments are read from, `page` what the
   * link plays. Both keep their object while they say the same.
   */
  const module = (name: string, from: readonly unknown[], make: () => { told: unknown; page?: unknown }): void => {
    const known = last.get(name)
    if (known && known.from.every((v, i) => v === from[i])) return
    const { told, page = told } = make()
    last.set(name, { from, told: known && same(known.told, told) ? known.told : told, page: known && same(known.page, page) ? known.page : page })
  }

  const look = (inPlay: boolean): { told: Modules; page: Modules } => {
    restage()
    const views = [...visited].flatMap((id) => [stages.get(id)?.revision, stages.get(id)?.level])
    const of = <S>(name: string): S | undefined => modules[name] as S | undefined
    module('table', [inPlay], () => ({ told: { ...TABLE_INITIAL, paused: !inPlay } satisfies TableState }))
    const told = of<StoryState>('story')
    if (told) module('story', [told], () => ({ told: shownStory(told) }))
    const pieces = of<TokensState>('tokens')
    if (pieces) {
      module('tokens', [pieces, ...views], () => {
        held = cut(tokens, { library: {}, byScene: byScene<Record<string, Token>>(pieces, visited) })
        return { told: { library: {}, byScene: Object.fromEntries(Object.entries(held.byScene).map(([id, all]) => [id, Object.fromEntries(Object.entries(all).map(([key, t]) => (named(t), [key, shownToken(t)])))])) } }
      })
    }
    const fogs = of<FogState>('fog')
    if (fogs) module('fog', [fogs], () => ({ told: { byScene: Object.fromEntries(Object.entries(byScene<SceneFog>(cut(fog, fogs), visited)).map(([id, f]) => [id, pick(f, 'on', 'cleared', 'look')])) } }))
    const swings = of<DoorsState>('doors')
    if (swings) module('doors', [swings, ...views], () => ({ told: { byScene: cut(doors, { byScene: byScene<Record<string, DoorLiveState>>(swings, visited) }).byScene } }))
    const fight = of<InitiativeState>('initiative')
    if (fight) module('initiative', [fight, held], () => ({ told: shownFight(fight) }))
    const world = of<TriggersState>('triggers')
    if (world) {
      module('triggers', [world, hushed.size, ...views], () => {
        const now = cut(triggers, { ...world, byScene: byScene<SceneTriggers>(world, visited) })
        const scenesWith = (log: (lines: TriggerLogEntry[]) => TriggerLogEntry[]) =>
          Object.fromEntries(Object.entries(now.byScene).map(([id, s]) => [id, { ...shownScene(s), log: log(tonight(s.log)) }]))
        return {
          told: { byScene: scenesWith((lines) => lines.map(toldLine)), journal: tonight(now.journal).map(toldCard) },
          page: { byScene: scenesWith((lines) => lines.filter((l) => l.sound && !hushed.has(l.id)).map(cueOf)), ...(now.world ? { world: now.world } : {}) },
        }
      })
    }
    const rolls = of<RollsState>('rolls')
    if (rolls) {
      module('rolls', [rolls], () => ({
        told: {
          log: tonight(cut(rollsModule, rolls).log).map(toldRoll),
          requests: tonight(rolls.requests).filter((r) => askedAll(r) || r.shared).map(toldCall),
        },
        page: null,
      }))
    }
    const pins = of<PinsState>('pins')
    if (pins) {
      module('pins', [pins], () => ({
        told: null,
        page: { byScene: Object.fromEntries(Object.entries(cut(pinsModule, { byScene: byScene<Pin[]>(pins, visited) }).byScene).map(([id, list]) => [id, list.map((p) => pick(p, 'id', 'x', 'y', 'text', 'dmOnly'))])) },
      }))
    }
    // No redaction of its own: every player is sent where each placed sound sits, whatever they
    // have explored. The link names only the ones on ground they had.
    const sound = of<SoundState>('sound')
    if (sound) {
      module('sound', [sound, ...views], () => ({
        told: null,
        page: {
          ...pick(soundOf(sound), 'on', 'music', 'loops', 'shots'),
          byScene: Object.fromEntries(Object.entries(byScene<PlacedSound[]>(sound, visited)).map(([id, list]) => [id, list.filter((s) => visionOf(id).known(s.levelId, s.x, s.y))])),
        },
      }))
    }
    const side = (which: 'told' | 'page'): Modules => Object.fromEntries([...last].flatMap(([name, v]) => (v[which] === null ? [] : [[name, v[which]]])))
    return { told: side('told'), page: side('page') }
  }

  // ── The sweep.
  const told: BeatRow[] = []
  const page: BeatRow[] = []
  let was: { told: Modules; page: Modules } = { told: {}, page: {} }
  let ran = false
  /** Everything cleared for the players while they played, per scene and level, and whether the fog was off when they last did: the map ships as far as this. */
  const cleared = new Map<string, { off: boolean; levels: Record<string, RegionMask>; seen: unknown }>()
  const found = new Map<string, Set<string>>()
  const maps: Record<string, SerializedMapData> = {}

  /** What the players had of the scene on show, noted while they were playing on it. */
  const note = (sceneId: string): void => {
    const now = (modules.fog as FogState | undefined)?.byScene?.[sceneId]
    let all = cleared.get(sceneId)
    if (!all) cleared.set(sceneId, (all = { off: false, levels: {}, seen: null }))
    if (all.seen !== now) {
      all.seen = now
      all.off = !now || !fogOn(now)
      const frame = stageOf(sceneId).vision.frameOf(campaignId, sceneId)
      for (const [level, mask] of Object.entries((now && fogOn(now) && now.cleared) || {})) all.levels[level] = union(all.levels[level], mask, frame)
    }
    const revealed = found.get(sceneId) ?? new Set()
    for (const [id, door] of Object.entries((modules.doors as DoorsState | undefined)?.byScene?.[sceneId] ?? {})) if (door.revealed) revealed.add(id)
    found.set(sceneId, revealed)
  }
  /** The map of a scene as far as the players got on it, under the id the record knows it by. */
  const keepMap = (sceneId: string): void => {
    const all = cleared.get(sceneId)
    const stage = stages.get(sceneId)
    if (!all || !stage) return
    const real = modules
    const live = (real.doors as DoorsState | undefined)?.byScene?.[sceneId] ?? {}
    modules = {
      ...real,
      fog: { byScene: { [sceneId]: { on: !all.off, cleared: all.levels } } },
      doors: { byScene: { [sceneId]: Object.fromEntries(Object.entries(live).map(([id, d]) => [id, found.get(sceneId)?.has(id) ? { ...d, revealed: true } : d])) } },
    }
    stage.revision++
    const doc = stage.vision.playerMap(sceneId)
    if (doc) maps[stage.mapId] = playersDoc(doc, all.off ? null : all.levels)
    modules = real
    stage.revision++
  }

  let began = performance.now()
  for (const row of rows) {
    if (row.seq > lastSeq) break
    if (performance.now() - began > SLICE_MS) {
      await breath()
      began = performance.now()
    }
    const within = row.seq >= firstSeq
    const opens = row === opening
    const before = modules
    let changes: Record<string, JournalChange[]> = {}
    if (row.kind === 'open' || row.kind === 'sync') {
      const body = row.body as OpenBody
      modules = { ...body.modules }
      for (const s of body.scenes) scenes.set(s.id, { name: s.name, mapId: s.mapId })
      for (const p of body.players) if (p.role === 'player' && !p.service) roster.add(p.identityId)
      active = body.activeSceneId
    } else if (row.kind === 'seat') {
      const seat = row.body as SeatBody
      if (seat.role === 'player') roster.add(seat.identityId)
    } else if (row.kind === 'scene') {
      const { sceneId, mapId } = row.body as SceneBody
      // A map published over the one being played: the old one stops here.
      if (within && scenes.get(sceneId)?.mapId !== mapId && stages.has(sceneId)) {
        keepMap(sceneId)
        cleared.delete(sceneId)
      }
      scenes.set(sceneId, { name: scenes.get(sceneId)?.name ?? '', mapId })
      active = sceneId
    } else if (row.kind === 'write') {
      ;({ changes } = row.body as WriteBody)
      modules = { ...before }
      for (const [name, list] of Object.entries(changes)) modules[name] = applyForward(modules[name], list)
    }
    if (!within && !opens) continue

    if (within && hides(row.seq, 'trigger')) {
      const lines = (m: Modules): string[] => Object.values((m.triggers as TriggersState | undefined)?.byScene ?? {}).flatMap((s) => (s.log ?? []).map((l) => l.id))
      const old = new Set(lines(before))
      for (const id of lines(modules)) if (!old.has(id)) hushed.add(id)
    }
    const inPlay = playing.get(row.seq) === true
    const now = look(inPlay)
    if (within && inPlay && active !== null) note(active)
    // The opening row belongs to the night it opens, not to the one before a break.
    const at = { seq: row.seq, at: opens ? inside[0]!.at : row.at, seat: row.seat ? who(row.seat) : null, sceneId: row.sceneId && visited.has(row.sceneId) ? row.sceneId : null }
    const put = (kind: string, body: (side: 'told' | 'page') => unknown): void => {
      told.push({ ...at, kind, body: body('told') })
      page.push({ ...at, kind, body: body('page') })
    }

    // Out of play the players saw no more than the DM's cards: the rest is written down whole on
    // the row that plays on, as the record itself does after a restart.
    const partly = (m: Modules): Modules => pick(m, 'table', 'story')
    const whole = told.length === 0 || (inPlay && !ran) || (inPlay && row.kind === 'sync')
    if (whole) {
      const next = inPlay ? now : { told: partly(now.told), page: partly(now.page) }
      const shown = inPlay && active !== null && visited.has(active) ? active : startScene
      put(told.length === 0 ? 'open' : 'sync', (side) => ({
        campaignId: '',
        modules: next[side],
        scenes: [...visited].map((id) => ({ id, name: scenes.get(id)?.name ?? '', mapId: scenes.get(id)?.mapId ?? id })),
        activeSceneId: shown,
        players,
      }) satisfies OpenBody)
      was = next
    } else if (row.kind === 'scene') {
      if (inPlay) put('scene', () => pick(row.body as SceneBody, 'sceneId', 'mapId'))
    } else if (row.kind === 'mark') {
      const event = row.body as MarkEvent
      if (inPlay && !hides(row.seq, 'ping')) put('mark', () => ({ ...pick(event, 'id', 'at', 'sceneId', 'ttlMs', 'mark'), from: who(event.from) }))
    }
    if (!whole) {
      const next = inPlay ? now : { told: { ...was.told, ...partly(now.told) }, page: { ...was.page, ...partly(now.page) } }
      const diff = (side: 'told' | 'page') =>
        Object.fromEntries(
          Object.keys(next[side]).flatMap((name) => {
            const list = forwardChanges(was[side][name], next[side][name])
            return list.length > 0 ? [[name, list]] : []
          }),
        )
      const [forBeats, forPage] = [diff('told'), diff('page')]
      if (Object.keys(forBeats).length + Object.keys(forPage).length > 0) {
        const { module: name, action } = row.kind === 'write' ? (row.body as WriteBody) : { module: '', action: '' }
        const plain = action === 'undo' || action === 'redo' ? { module: 'table', action } : NAMED.has(`${name}.${action}`) ? { module: name, action } : { module: 'table', action: 'write' }
        const written = { ...plain, role: null }
        // A scene row carries the new scene; what the table cut differently on it follows with the next write.
        if (row.kind === 'write') put('write', (side) => ({ ...written, changes: side === 'told' ? forBeats : forPage }) satisfies WriteBody)
        if (row.kind === 'write') was = next
      }
    }
    ran = inPlay
  }
  for (const sceneId of visited) keepMap(sceneId)

  // ── The moments, read out of the cut itself, with the DM's edits on them.
  const parsed = new Map<string, SceneMap | null>()
  const geo = geoOf((mapId) => {
    if (!parsed.has(mapId)) {
      const map = stores.maps.get(mapId)
      parsed.set(mapId, map ? sceneMapOfRow(map) : null)
    }
    return parsed.get(mapId)!
  })
  const seen = beatsOf(told, geo).filter((b) => !b.secret)
  const { edits: fitting, unmatched } = fitted(edits, beats, seen, told, { firstSeq, lastSeq })
  return {
    replay: {
      campaign: stores.campaigns.get(campaignId)?.name ?? '',
      ...(edits.title ? { title: edits.title } : {}),
      rows: page,
      beats: applyEdits(seen, fitting).beats,
    },
    maps,
    assets: [...assets].filter((id) => stores.assets.get(id)?.campaign_id === campaignId),
    unmatched,
  }
}

/** Two cell records of one level as one: whatever either has cleared. */
function union(a: RegionMask | undefined, b: RegionMask, frame: SceneMap['frame']): RegionMask {
  const now = (frame && rebaseRegion(b, frame)) || b
  const old = a && ((frame && rebaseRegion(a, frame)) || a)
  if (!old || old.cols !== now.cols || old.rows !== now.rows) return now
  const [x, y] = [toBytes(old.bits), toBytes(now.bits)]
  return { ...now, bits: toBase64(y.map((byte, i) => byte | (x[i] ?? 0))) }
}

/**
 * The redacted map as the link serves it: no pictures in it (their keys, and only of those it
 * draws), no names the DM gave to layers, groups and props, and no name of a floor nobody was on.
 */
function playersDoc(doc: SerializedMapData, levels: Record<string, RegionMask> | null): SerializedMapData {
  const { customImages, ...rest } = doc
  const been = (id: string): boolean => levels === null || (levels[id] !== undefined && toBytes(levels[id].bits).some((b) => b !== 0))
  const out: SerializedMapData = {
    ...rest,
    customImages: {},
    ...(doc.levels ? { levels: doc.levels.map((l) => (been(l.id) ? l : { ...l, name: '' })) } : {}),
    layers: doc.layers.flatMap((layer): Layer[] => {
      if (layer.type === 'image') return []
      if (layer.type !== 'dungeon') return [{ ...layer, name: '' }]
      // A door the players found is a door like any other to them.
      return [{ ...layer, groups: undefined, name: '', children: layer.children.map((c) => ({ ...c, name: '', ...(c.childType === 'door' ? { isSecret: false } : {}) }) as typeof c) }]
    }),
  }
  const text = JSON.stringify(out)
  out.imageKeys = Object.keys(customImages ?? {}).filter((key) => key.startsWith('__terrain-splat') || text.includes(JSON.stringify(key).slice(1, -1)))
  return out
}

/** The DM's edits put onto the cut's own moments, and how many words had no moment to go to. */
function fitted(
  edits: SittingEdits,
  recorded: readonly Beat[],
  seen: readonly Beat[],
  rows: readonly BeatRow[],
  range: { firstSeq: number; lastSeq: number },
): { edits: SittingEdits; unmatched: number } {
  const ids = new Map<string, string>()
  const out: SittingEdits = { beats: {}, cards: [] }
  let unmatched = 0
  const raw = new Map(recorded.map((b) => [b.id, b]))
  // Several moments may begin on one row, some of which the players never saw: the same row alone
  // is not the same moment, and the DM's words for a secret must not land on its neighbour.
  const counterpart = (b: Beat): Beat | undefined => {
    if (b.kind === 'sitting') return seen.find((s) => s.kind === 'sitting')
    if (b.secret) return undefined
    return seen.find((s) => s.kind === b.kind && s.seq[0] === b.seq[0] && (b.tokens.length === 0 || s.tokens.length === 0 || s.tokens.some((t) => b.tokens.includes(t))))
  }
  for (const beat of recorded) {
    const own = counterpart(beat)
    if (own) ids.set(beat.id, own.id)
  }
  for (const [id, edit] of Object.entries(edits.beats)) {
    const beat = raw.get(id)
    if (!beat || (beat.kind !== 'sitting' && (beat.seq[0] < range.firstSeq || beat.seq[0] > range.lastSeq))) continue
    const own = ids.get(id)
    if (own !== undefined) out.beats[own] = edit
    else unmatched += (edit.text === undefined ? 0 : 1) + (edit.chapter === undefined ? 0 : 1)
  }
  for (const card of edits.cards) {
    if (card.afterSeq < range.firstSeq || card.afterSeq > range.lastSeq) continue
    // The row it stood on may have held nothing the players saw: the last one before it that did.
    const afterSeq = rows.reduce((at, r) => (r.seq <= card.afterSeq ? r.seq : at), rows[0]!.seq)
    const after = card.after === undefined ? undefined : (ids.get(card.after) ?? card.after)
    out.cards.push({ ...pick(card, 'id', 'text', 'chapter'), afterSeq, ...(after === undefined ? {} : { after }) })
  }
  return { edits: out, unmatched }
}
