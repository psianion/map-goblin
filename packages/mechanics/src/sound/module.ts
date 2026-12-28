// Table sound: what the DM has playing. The music slots, the master switch, the loops and
// one-shots the whole table hears, and the sounds placed on each scene. Nothing per listener
// lives here; each browser works out its own mix.
// No redact: every player is sent where each placed sound sits (plan D3).

import { dropScene, type GameModule, type ModuleContext } from '../contract'
import { ID_MAX, Reject, bad, bool, num, obj, oneOf, str } from '../tokens/validate'
import { SOUND_INITIAL, soundOf, withoutTableSounds, type MusicSlot, type PlacedSound, type SoundState, type TableLoop } from './types'

export * from './types'

export const SOUNDS_PER_SCENE_MAX = 40
export const TABLE_LOOPS_MAX = 8
export const TABLE_SHOTS_KEPT = 8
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
  commands: {
    'set-on': ['dm'],
    'set-music': ['dm'],
    'loop-add': ['dm'],
    'loop-update': ['dm'],
    'loop-stop': ['dm'],
    'stop-all': ['dm'],
    play: ['dm'],
    place: ['dm'],
    update: ['dm'],
    remove: ['dm'],
  },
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
  closeTable: withoutTableSounds,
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
  // Only the list a command is about is written: on a table stored before these lists were, one
  // more field filled in would make a fired shot a step to undo.
  const { loops, shots } = soundOf(state)
  const writeLoops = (next: TableLoop[]) => ctx.setState({ ...state, loops: next })
  const loopNamed = (): TableLoop => {
    const id = str(p.id, 'id', ID_MAX)
    return loops.find((l) => l.id === id) ?? bad('no such loop')
  }
  switch (action) {
    case 'loop-add': {
      const soundId = str(p.soundId, 'soundId', ID_MAX)
      if (loops.some((l) => l.soundId === soundId)) bad('that loop is already playing')
      if (loops.length >= TABLE_LOOPS_MAX) bad(`a table plays at most ${TABLE_LOOPS_MAX} loops`)
      return writeLoops([...loops, { id: mint(), soundId, volume: p.volume === undefined ? 0.5 : volume(p.volume) }])
    }
    case 'loop-update': {
      const loop = loopNamed()
      const next = { ...loop, volume: volume(p.volume) }
      return writeLoops(loops.map((l) => (l === loop ? next : l)))
    }
    case 'loop-stop': {
      const loop = loopNamed()
      return writeLoops(loops.filter((l) => l !== loop))
    }
    // An emptied `shots` is what tells every seat to cut the ones still sounding.
    case 'stop-all':
      if (loops.length === 0 && shots.length === 0) return
      return ctx.setState({ ...state, loops: [], shots: [] })
    case 'play': {
      const shot = { id: mint(), soundId: str(p.soundId, 'soundId', ID_MAX), volume: p.volume === undefined ? 0.8 : volume(p.volume), at: Date.now() }
      return ctx.setState({ ...state, shots: [...shots, shot].slice(-TABLE_SHOTS_KEPT) })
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
