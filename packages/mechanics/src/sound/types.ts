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

export interface SoundState {
  on: boolean
  music: Record<MusicSlot, string | null>
  byScene: Record<string, PlacedSound[]>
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
}
