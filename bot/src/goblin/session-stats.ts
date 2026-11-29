// The recap accumulator (plan §4): one state machine fed the observer's event stream, read
// two ways — `live()` drives the session embed, `recap()` is what the session-end post and
// the sessions row are built from. Pure and synchronous; the only clock it sees is the one
// passed in.
//
// The split that matters is live vs cumulative. A reconnect delivers a fresh `session-state`
// snapshot, and that snapshot *replaces* the live view (who is here, which scene) because
// the events that changed it were missed. Cumulative counters are never replaced — the
// recap of a table that dropped once is still the recap of the whole table.

import type { MapToken, RegionMask } from '../render/map-svg'
import type {
  DoorFlags,
  DoorsState,
  FogState,
  GoblinEvent,
  InitiativeState,
  PlayerInfo,
  SessionState,
  TokensState,
  WireInitiativeEntry,
  WireToken,
} from './observer'

/** The PC a seat plays, read off the token it owns — the table's live state, not a profile. */
export interface SeatCharacter {
  name: string
  /** Present only when the token shows its hit points to everyone. */
  hp?: { current: number; max: number }
  conditions: string[]
  /** The linked sheet's picture, when it is a real image address. */
  avatar?: string
  /** The linked sheet's classes, "Fighter 3 / Wizard 2". */
  classes?: string
  /** The linked sheet's total level, when it names no class. */
  level?: number
}

/** One player seat at the table, here or stepped away. */
export interface SeatView {
  identityId: string
  /** The roster's name for the seat. */
  name: string
  /** Absent for a guest. */
  discord?: { id: string; name: string; avatar?: string }
  connected: boolean
  /** When the bot saw the seat leave; absent when it is here, or left before the bot looked. */
  awaySince?: number
  character?: SeatCharacter
}

/** A running encounter. `entries` is the turn order and `turn` indexes into it. */
export interface FightView {
  round: number
  turn: number
  /** When the bot first saw it running. */
  startedAt: number
  entries: WireInitiativeEntry[]
}

export interface LiveView {
  /** Every player seat of this session, in join order. The DM is not one of them. */
  players: SeatView[]
  sceneName: string | null
  /** The scene the recap snapshot defaults to (plan §7). */
  sceneId: string | null
  dmConnected: boolean
  /** Null outside a running fight. */
  fight: FightView | null
}

export interface RecapStats {
  scenes: string[]
  doorsOpened: number
  durationMs: number
  players: string[]
  peakPlayers: number
}

export interface SessionStats {
  apply: (event: GoblinEvent) => void
  live: () => LiveView
  recap: (endedAt: number) => RecapStats
  /** The last known token positions for a scene — the map snapshot's overlay. Empty until
   * the `tokens` module has said something about that scene. */
  tokens: (sceneId: string) => MapToken[]
  /** The last known door flags for a scene, keyed by door id — the map snapshot's door
   * state. Empty until the `doors` module has said something about that scene. */
  doors: (sceneId: string) => Record<string, DoorFlags>
  /** The party's swept ground on that scene — what cuts a player's base image (map-svg.ts).
   * Undefined until the `fog` module has carried a region for it. */
  region: (sceneId: string) => RegionMask | undefined
}

/** SIZE_CELLS on the game side. Re-declared, like every other wire constant here. */
const SIZE_CELLS: Record<string, number> = {
  tiny: 0.5,
  small: 1,
  medium: 1,
  large: 2,
  huge: 3,
  gargantuan: 4,
}

const DISPOSITIONS = new Set(['friendly', 'neutral', 'hostile'])

/**
 * The bot's own seats. The server names every one of them from this stem
 * (`SERVICE_IDENTITY_NAME` in session/server/src/http.ts). None of them is a person at the
 * table, so none belongs in the roster, the peak count or the recap — and a DM-role one
 * would otherwise report the DM as connected for as long as the bot itself was.
 */
const BOT_SEAT_NAME = 'Goblin Bot'

/** Prefix, not equality: any seat the server names after the stem is the bot's. */
export const isBotSeat = (name: string): boolean => name.startsWith(BOT_SEAT_NAME)

/** An image address Discord can fetch — anything else is dropped rather than sent. */
const imageUrl = (value: unknown): string | undefined =>
  typeof value === 'string' && /^https?:\/\//.test(value) ? value : undefined

/** The PC token a seat owns among one scene's tokens. */
export function pcTokenOf(tokens: Iterable<WireToken> | undefined, identityId: string): WireToken | undefined {
  for (const token of tokens ?? []) if (token.kind === 'pc' && token.ownerId === identityId) return token
  return undefined
}

/** "Fighter 3 / Wizard 2" from the sheet's classes; an entry that is not a name and a level is skipped. */
function classesOf(value: unknown): string | undefined {
  const parts = (Array.isArray(value) ? value : []).flatMap((c: { name?: unknown; level?: unknown } | null) =>
    c && typeof c.name === 'string' && c.name.trim() && Number.isFinite(c.level) ? [`${c.name.trim()} ${c.level}`] : [],
  )
  return parts.length ? parts.join(' / ') : undefined
}

const levelOf = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined

/** A token, read for the board. Hit points ride along only when everyone may see them. */
function characterOf(token: WireToken): SeatCharacter {
  const hp = token.hp
  const shown = token.showHp === 'all' && hp && Number.isFinite(hp.current) && Number.isFinite(hp.max) && hp.max > 0
  const avatar = imageUrl(token.sheet?.avatar)
  const classes = classesOf(token.sheet?.classes)
  const level = levelOf(token.sheet?.level)
  return {
    name: String(token.name ?? ''),
    ...(shown ? { hp: { current: hp.current, max: hp.max } } : {}),
    conditions: Array.isArray(token.conditions) ? token.conditions.filter((c) => typeof c === 'string') : [],
    ...(avatar ? { avatar } : {}),
    ...(classes ? { classes } : {}),
    ...(level ? { level } : {}),
  }
}

/** Wire token → what the schematic draws. Hidden tokens are *kept*: the bot watches with the
 * DM's seat, and the renderer is what drops them from a player-facing sheet (map-svg.ts). */
function toMapTokens(scene: Record<string, WireToken>): MapToken[] {
  return Object.values(scene ?? {}).map((token) => ({
    id: String(token.id),
    name: String(token.name ?? ''),
    x: Number(token.x) || 0,
    y: Number(token.y) || 0,
    cells: SIZE_CELLS[token.size] ?? 1,
    disposition: (DISPOSITIONS.has(token.disposition) ? token.disposition : 'neutral') as MapToken['disposition'],
    hidden: token.hidden === true,
  }))
}

/** What a restarted bot carries back in: the cumulative half of a recap, stored on the
 * sessions row. Structurally the store's `SessionCounters`. */
export type StatsSeed = Omit<RecapStats, 'durationMs'>

/**
 * `seed` resumes an evening the bot was watching before it restarted. Only the cumulative
 * counters seed — who is here now and which scene is live are replaced by the next
 * `session-state` snapshot, exactly as a reconnect already does. `now` dates the two things
 * the wire does not: when a seat stepped away and when a fight was first seen running.
 */
export function createSessionStats(startedAt: number, seed?: StatsSeed, now: () => number = Date.now): SessionStats {
  const sceneNames = new Map<string, string>()
  // Insertion-ordered sets: a recap reads as the evening did, not alphabetically.
  const scenesVisited = new Set<string>(seed?.scenes)
  const everPresent = new Set<string>(seed?.players)
  /** Player seats by identity, in join order — the board's roster. */
  let seats = new Map<string, { player: PlayerInfo; awaySince?: number }>()
  let peakPlayers = seed?.peakPlayers ?? 0
  /** Latest whole tokens per scene, for the board: the PC each seat owns. */
  const rawTokensByScene = new Map<string, WireToken[]>()
  let fight: FightView | null = null
  let doorsOpened = seed?.doorsOpened ?? 0
  let sceneName: string | null = null
  let sceneId: string | null = null
  let dmConnected = false
  /** Latest positions per scene. Replaced wholesale — the module sends its whole state. */
  const tokensByScene = new Map<string, MapToken[]>()
  /** Latest door flags per scene, the same way: the module sends its whole state. */
  let doorsByScene: DoorsState['byScene'] = {}
  /** Latest party region per scene. Same "latest wins" rule as positions. */
  const regionsByScene = new Map<string, RegionMask>()
  /** Null means "no baseline" — the next doors state is recorded, not counted. */
  let openDoors: Record<string, Record<string, boolean>> | null = null

  function visit(id: string | null): void {
    if (!id) return
    sceneId = id
    sceneName = sceneNames.get(id) ?? id
    scenesVisited.add(sceneName)
  }

  function ingestTokens(state: TokensState | undefined): void {
    for (const [scene, tokens] of Object.entries(state?.byScene ?? {})) {
      tokensByScene.set(scene, toMapTokens(tokens))
      rawTokensByScene.set(scene, Object.values(tokens ?? {}))
    }
  }

  /** Only a running encounter is a fight; its start is the first state the bot saw running. */
  function ingestInitiative(state: InitiativeState | undefined): void {
    if (state?.status !== 'running') {
      fight = null
      return
    }
    fight = {
      round: Number(state.round) || 0,
      turn: Number(state.turn) || 0,
      startedAt: fight?.startedAt ?? now(),
      entries: Array.isArray(state.entries) ? state.entries : [],
    }
  }

  function seatView(seat: { player: PlayerInfo; awaySince?: number }): SeatView {
    const { identityId, name, connected, discord } = seat.player
    const token = pcTokenOf(sceneId ? rawTokensByScene.get(sceneId) : undefined, identityId)
    return {
      identityId,
      name,
      ...(discord ? { discord } : {}),
      connected,
      ...(!connected && seat.awaySince !== undefined ? { awaySince: seat.awaySince } : {}),
      ...(token ? { character: characterOf(token) } : {}),
    }
  }

  const connectedCount = (): number => [...seats.values()].filter((s) => s.player.connected).length

  /** A scene whose entry has stopped carrying a region *loses* the one it had: a stale mask
   * is the one way this record could show a player ground the table no longer counts seen. */
  function ingestFog(state: FogState | undefined): void {
    for (const [scene, entry] of Object.entries(state?.byScene ?? {})) {
      if (entry?.region) regionsByScene.set(scene, entry.region)
      else regionsByScene.delete(scene)
    }
  }

  function join(player: PlayerInfo): void {
    seats.set(player.identityId, { player: { ...player, connected: true } })
    everPresent.add(player.name)
    peakPlayers = Math.max(peakPlayers, connectedCount())
  }

  function leave(player: PlayerInfo): void {
    seats.set(player.identityId, { player: { ...player, connected: false }, awaySince: now() })
  }

  function resync(state: SessionState): void {
    for (const scene of state.scenes ?? []) sceneNames.set(scene.id, scene.name)
    const before = seats
    seats = new Map()
    dmConnected = false
    for (const player of state.players ?? []) {
      if (isBotSeat(player.name)) continue
      if (player.role === 'dm') {
        dmConnected ||= player.connected
        continue
      }
      if (player.connected) join(player)
      // Still away: keep the time the bot saw them go, if it did.
      else seats.set(player.identityId, { player, awaySince: before.get(player.identityId)?.awaySince })
    }
    visit(state.activeSceneId)
    // Whatever doors did while the socket was down is unknowable, so the snapshot's door
    // state (or the next update, if it carries none) becomes the new baseline. Better to
    // miss opens than to count a whole scene's worth of them at once.
    openDoors = hasByScene(state.modules?.doors) ? snapshotOf(state.modules!.doors as DoorsState) : null
    if (hasByScene(state.modules?.doors)) doorsByScene = (state.modules!.doors as DoorsState).byScene ?? {}
    // Positions, unlike door counts, are pure "latest wins" — a snapshot is simply the truth.
    if (hasByScene(state.modules?.tokens)) ingestTokens(state.modules!.tokens as TokensState)
    if (hasByScene(state.modules?.fog)) ingestFog(state.modules!.fog as FogState)
    if (state.modules && 'initiative' in state.modules) ingestInitiative(state.modules.initiative as InitiativeState)
  }

  function countOpens(state: DoorsState): void {
    const next = snapshotOf(state)
    if (openDoors !== null) {
      for (const [sceneId, doors] of Object.entries(next)) {
        for (const [doorId, open] of Object.entries(doors)) {
          // Only a proven closed → open transition counts. A door first seen already open
          // was opened before the bot could watch it.
          if (open && openDoors[sceneId]?.[doorId] === false) doorsOpened += 1
        }
      }
    }
    openDoors = next
  }

  return {
    apply: (event) => {
      switch (event.type) {
        case 'session-state':
          resync(event.state)
          return
        case 'player-joined':
          if (isBotSeat(event.player.name)) return
          if (event.player.role === 'dm') dmConnected = true
          else join(event.player)
          return
        case 'player-left':
          if (isBotSeat(event.player.name)) return
          if (event.player.role === 'dm') dmConnected = false
          else leave(event.player)
          return
        case 'initiative':
          ingestInitiative(event.state)
          return
        case 'scene-changed':
          visit(event.sceneId)
          return
        case 'doors':
          countOpens(event.state)
          doorsByScene = event.state.byScene ?? {}
          return
        case 'tokens':
          ingestTokens(event.state)
          return
        case 'fog':
          ingestFog(event.state)
          return
        case 'dm-disconnected':
          dmConnected = false
          return
        case 'dm-reconnected':
          dmConnected = true
          return
        default:
          return
      }
    },

    live: () => ({ players: [...seats.values()].map(seatView), sceneName, sceneId, dmConnected, fight }),

    tokens: (scene) => tokensByScene.get(scene) ?? [],

    doors: (scene) => doorsByScene[scene] ?? {},

    region: (scene) => regionsByScene.get(scene),

    recap: (endedAt) => ({
      scenes: [...scenesVisited],
      doorsOpened,
      durationMs: Math.max(0, endedAt - startedAt),
      players: [...everPresent],
      peakPlayers,
    }),
  }
}

/** Both module states are keyed the same way; this is the "is that module's state" check. */
function hasByScene(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'byScene' in value
}

/** Door flags flattened to the one bit the recap counts. */
function snapshotOf(state: DoorsState): Record<string, Record<string, boolean>> {
  const out: Record<string, Record<string, boolean>> = {}
  for (const [sceneId, doors] of Object.entries(state.byScene ?? {})) {
    out[sceneId] = Object.fromEntries(
      Object.entries(doors as Record<string, DoorFlags>).map(([id, flags]) => [id, flags.open === true]),
    )
  }
  return out
}
