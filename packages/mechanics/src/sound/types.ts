export type MusicSlot = 'lobby' | 'table' | 'combat'

export interface PlacedSound {
  id: string
  soundId: string
  /** Cells; absent level = first level. */
  x: number
  y: number
  levelId?: string
  /** 0..1 */
  volume: number
  /** Cells, 1..60. */
  range: number
  throughWalls: boolean
  on: boolean
}

/** A repeating sound the whole table hears, on every scene and level. */
export interface TableLoop {
  id: string
  soundId: string
  /** 0..1 */
  volume: number
}

/** A one-shot the DM fired for the whole table. */
export interface TableShot {
  id: string
  soundId: string
  /** 0..1 */
  volume: number
  /** Server time, for information only: a seat plays a shot by its id. */
  at: number
}

export interface SoundState {
  on: boolean
  music: Record<MusicSlot, string | null>
  byScene: Record<string, PlacedSound[]>
  /** No two with the same `soundId`. */
  loops: TableLoop[]
  /** The last few, newest last. */
  shots: TableShot[]
}

/** A one-shot. No x/y = heard by the whole table at `volume`. */
export interface SoundCue {
  soundId: string
  volume: number
  x?: number
  y?: number
  levelId?: string
  range?: number
  throughWalls?: boolean
}

export const SOUND_INITIAL: SoundState = {
  on: true,
  music: { lobby: 'forest-exploration', table: 'forest-exploration', combat: 'battle-theme-a' },
  byScene: {},
  loops: [],
  shots: [],
}

/** The stored state with every field filled: a table kept from before a field was added has none. */
export function soundOf(stored: Partial<SoundState> | undefined): SoundState {
  return { ...SOUND_INITIAL, ...stored, music: { ...SOUND_INITIAL.music, ...stored?.music } }
}

/** The state with the table's loops and shots gone; music and placed sounds stay. The same object back when it has none. */
export function withoutTableSounds(state: SoundState): SoundState {
  const { loops, shots } = soundOf(state)
  return loops.length === 0 && shots.length === 0 ? state : { ...state, loops: [], shots: [] }
}
