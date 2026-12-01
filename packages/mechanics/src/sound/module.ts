// Table sound: what the DM has playing. The music slots, the master switch, and the sounds
// placed on each scene. Nothing per listener lives here; each browser works out its own mix.
// No redact: every player is sent where each placed sound sits (plan D3).

import { dropScene, type GameModule, type ModuleContext } from '../contract'
import { ID_MAX, Reject, bad, bool, num, obj, oneOf, str } from '../tokens/validate'
import { SOUND_INITIAL, type MusicSlot, type PlacedSound, type SoundState } from './types'

export * from './types'

export const SOUNDS_PER_SCENE_MAX = 40
export const SOUND_RANGE_MIN = 1
export const SOUND_RANGE_MAX = 60
export const MUSIC_SLOTS: readonly MusicSlot[] = ['lobby', 'table', 'combat']

type Ctx = ModuleContext<SoundState>
type Payload = Record<string, unknown>

let minted = 0
const mint = (): string => {
  minted += 1
  return `snd${Date.now().toString(36)}${minted.toString(36)}`
}

export const soundModule: GameModule<SoundState> = {
  name: 'sound',
  commands: { 'set-on': ['dm'], 'set-music': ['dm'], place: ['dm'], update: ['dm'], remove: ['dm'] },
  initialState: SOUND_INITIAL,

  handler(action, payload, ctx) {
    try {
      run(action, obj(payload ?? {}, 'payload'), ctx)
    } catch (err) {
      if (err instanceof Reject) return { code: err.code, message: err.message }
      throw err
    }
  },

  forgetScene: dropScene,
}

function volume(v: unknown): number {
  const n = num(v, 'volume')
  if (n < 0 || n > 1) bad('volume must be between 0 and 1')
  return n
}

function range(v: unknown): number {
  const n = num(v, 'range')
  if (n < SOUND_RANGE_MIN || n > SOUND_RANGE_MAX) bad(`range must be between ${SOUND_RANGE_MIN} and ${SOUND_RANGE_MAX} cells`)
  return n
}

function sceneOf(p: Payload, ctx: Ctx): string {
  const sceneId = p.sceneId === undefined ? ctx.activeSceneId : str(p.sceneId, 'sceneId', ID_MAX)
  if (!sceneId) bad('no sceneId in the payload and no active scene')
  return sceneId
}

function run(action: string, p: Payload, ctx: Ctx): void {
  const state = ctx.state
  switch (action) {
    case 'set-on':
      return ctx.setState({ ...state, on: bool(p.on, 'on') })
    case 'set-music': {
      const slot = oneOf(p.slot, MUSIC_SLOTS, 'slot')
      const soundId = p.soundId === null ? null : str(p.soundId, 'soundId', ID_MAX)
      return ctx.setState({ ...state, music: { ...state.music, [slot]: soundId } })
    }
  }
  const sceneId = sceneOf(p, ctx)
  const sounds = state.byScene[sceneId] ?? []
  const write = (next: PlacedSound[]) => ctx.setState({ ...state, byScene: { ...state.byScene, [sceneId]: next } })
  switch (action) {
    case 'place': {
      if (sounds.length >= SOUNDS_PER_SCENE_MAX) bad(`a scene holds at most ${SOUNDS_PER_SCENE_MAX} sounds`)
      const sound: PlacedSound = {
        id: mint(),
        soundId: str(p.soundId, 'soundId', ID_MAX),
        x: num(p.x, 'x'),
        y: num(p.y, 'y'),
        ...(p.levelId !== undefined ? { levelId: str(p.levelId, 'levelId', ID_MAX) } : {}),
        volume: 0.8,
        range: 6,
        throughWalls: false,
        on: true,
      }
      return write([...sounds, sound])
    }
    case 'update': {
      const id = str(p.id, 'id', ID_MAX)
      const sound = sounds.find((s) => s.id === id) ?? bad('no such sound')
      const patch = obj(p.patch, 'patch')
      const next: PlacedSound = {
        ...sound,
        ...(patch.soundId !== undefined ? { soundId: str(patch.soundId, 'soundId', ID_MAX) } : {}),
        ...(patch.x !== undefined ? { x: num(patch.x, 'x') } : {}),
        ...(patch.y !== undefined ? { y: num(patch.y, 'y') } : {}),
        ...(patch.levelId !== undefined ? { levelId: str(patch.levelId, 'levelId', ID_MAX) } : {}),
        ...(patch.volume !== undefined ? { volume: volume(patch.volume) } : {}),
        ...(patch.range !== undefined ? { range: range(patch.range) } : {}),
        ...(patch.throughWalls !== undefined ? { throughWalls: bool(patch.throughWalls, 'throughWalls') } : {}),
        ...(patch.on !== undefined ? { on: bool(patch.on, 'on') } : {}),
      }
      return write(sounds.map((s) => (s.id === id ? next : s)))
    }
    case 'remove': {
      const id = str(p.id, 'id', ID_MAX)
      if (!sounds.some((s) => s.id === id)) bad('no such sound')
      return write(sounds.filter((s) => s.id !== id))
    }
    default:
      bad(`sound has no action '${action}'`)
  }
}
