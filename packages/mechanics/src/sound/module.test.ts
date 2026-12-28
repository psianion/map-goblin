import { describe, expect, it } from 'vitest'
import type { ModuleContext, Viewer } from '../contract'
import { SOUND_INITIAL, soundModule, soundOf, type SoundState } from './module'

const DM: Viewer = { role: 'dm', identityId: 'dm' }
const P1: Viewer = { role: 'player', identityId: 'p1' }

function runner(initial: SoundState) {
  let current = initial
  const run = (who: Viewer, action: string, payload: unknown) => {
    if (!soundModule.commands[action]?.includes(who.role)) return { code: 'unauthorized' }
    return soundModule.handler(action, payload, {
      campaignId: 'c1',
      sessionId: 's1',
      activeSceneId: 'scene-1',
      sender: who,
      players: [],
      state: current,
      setState: (next) => {
        current = next
      },
      broadcast: () => {},
    } as ModuleContext<SoundState>)
  }
  return { run, state: () => current }
}

describe('sound', () => {
  it('starts on with the default music in every slot', () => {
    expect(soundModule.initialState).toEqual({
      on: true,
      music: { lobby: 'forest-exploration', table: 'forest-exploration', combat: 'battle-theme-a' },
      byScene: {},
      loops: [],
      shots: [],
    })
  })

  it('the DM switches table sound and sets or clears a music slot', () => {
    const t = runner(SOUND_INITIAL)
    expect(t.run(DM, 'set-on', { on: false })).toBeUndefined()
    expect(t.state().on).toBe(false)
    t.run(DM, 'set-music', { slot: 'combat', soundId: null })
    t.run(DM, 'set-music', { slot: 'lobby', soundId: 'battle-theme-a' })
    expect(t.state().music).toEqual({ lobby: 'battle-theme-a', table: 'forest-exploration', combat: null })
    expect(t.run(DM, 'set-music', { slot: 'dungeon', soundId: 'x' })).toMatchObject({ code: 'invalid-command' })
  })

  it('places a sound with the defaults, updates it and removes it', () => {
    const t = runner(SOUND_INITIAL)
    expect(t.run(DM, 'place', { sceneId: 'scene-2', soundId: 'fireplace', x: 4, y: 5, levelId: 'l2' })).toBeUndefined()
    const [s] = t.state().byScene['scene-2']
    expect(s).toMatchObject({ soundId: 'fireplace', x: 4, y: 5, levelId: 'l2', volume: 0.8, range: 6, throughWalls: false, on: true })
    t.run(DM, 'update', { sceneId: 'scene-2', id: s.id, patch: { x: 7, volume: 0.5, range: 12, throughWalls: true, on: false } })
    expect(t.state().byScene['scene-2'][0]).toMatchObject({ x: 7, y: 5, volume: 0.5, range: 12, throughWalls: true, on: false })
    t.run(DM, 'remove', { sceneId: 'scene-2', id: s.id })
    expect(t.state().byScene['scene-2']).toEqual([])
  })

  it('places on the active scene when no scene is named', () => {
    const t = runner(SOUND_INITIAL)
    t.run(DM, 'place', { soundId: 'fireplace', x: 1, y: 1 })
    expect(t.state().byScene['scene-1']).toHaveLength(1)
  })

  it('refuses players, bad volumes and ranges, unknown ids and a 41st sound', () => {
    const t = runner(SOUND_INITIAL)
    for (const action of ['set-on', 'set-music', 'loop-add', 'loop-update', 'loop-stop', 'stop-all', 'play', 'place', 'update', 'remove']) {
      expect(t.run(P1, action, {})).toMatchObject({ code: 'unauthorized' })
    }
    t.run(DM, 'place', { soundId: 'fireplace', x: 1, y: 1 })
    const id = t.state().byScene['scene-1'][0].id
    expect(t.run(DM, 'update', { id, patch: { volume: 1.5 } })).toMatchObject({ code: 'invalid-command' })
    expect(t.run(DM, 'update', { id, patch: { range: 0 } })).toMatchObject({ code: 'invalid-command' })
    expect(t.run(DM, 'update', { id, patch: { range: 61 } })).toMatchObject({ code: 'invalid-command' })
    expect(t.run(DM, 'remove', { id: 'nope' })).toMatchObject({ code: 'invalid-command' })
    for (let i = 1; i < 40; i++) t.run(DM, 'place', { soundId: 'fireplace', x: i, y: 1 })
    expect(t.state().byScene['scene-1']).toHaveLength(40)
    expect(t.run(DM, 'place', { soundId: 'fireplace', x: 0, y: 0 })).toMatchObject({ code: 'invalid-command' })
  })

  it('forgetScene drops the scene and keeps the rest', () => {
    const state: SoundState = { ...SOUND_INITIAL, byScene: { a: [], b: [] } }
    expect(soundModule.forgetScene!(state, 'a')).toEqual({ ...SOUND_INITIAL, byScene: { b: [] } })
  })

  it('starts a loop for the whole table, sets its volume alone and stops it', () => {
    const t = runner(SOUND_INITIAL)
    expect(t.run(DM, 'loop-add', { soundId: 'ghost-whispers' })).toBeUndefined()
    t.run(DM, 'loop-add', { soundId: 'creaking-floor', volume: 0.2 })
    const [whispers, creaking] = t.state().loops
    expect(whispers).toEqual({ id: expect.any(String), soundId: 'ghost-whispers', volume: 0.5 })
    expect(creaking).toMatchObject({ soundId: 'creaking-floor', volume: 0.2 })
    t.run(DM, 'loop-update', { id: whispers!.id, volume: 0.9, soundId: 'fireplace' })
    expect(t.state().loops).toEqual([{ ...whispers, volume: 0.9 }, creaking])
    expect(t.run(DM, 'loop-update', { id: whispers!.id, volume: 2 })).toMatchObject({ code: 'invalid-command' })
    t.run(DM, 'loop-stop', { id: whispers!.id })
    expect(t.state().loops).toEqual([creaking])
    expect(t.run(DM, 'loop-stop', { id: whispers!.id })).toMatchObject({ message: 'no such loop' })
  })

  it('refuses a loop already playing and a ninth one', () => {
    const t = runner(SOUND_INITIAL)
    for (let i = 0; i < 8; i++) expect(t.run(DM, 'loop-add', { soundId: `loop-${i}` })).toBeUndefined()
    expect(t.run(DM, 'loop-add', { soundId: 'loop-3' })).toMatchObject({ message: 'that loop is already playing' })
    expect(t.run(DM, 'loop-add', { soundId: 'loop-8' })).toMatchObject({ message: 'a table plays at most 8 loops' })
    expect(t.state().loops).toHaveLength(8)
  })

  it('stops every loop and one-shot at once, and leaves the music and the placed sounds', () => {
    const t = runner(SOUND_INITIAL)
    t.run(DM, 'place', { soundId: 'fireplace', x: 1, y: 1 })
    const before = t.state()
    expect(t.run(DM, 'stop-all', {})).toBeUndefined()
    expect(t.state()).toBe(before)
    t.run(DM, 'loop-add', { soundId: 'ghost-whispers' })
    t.run(DM, 'loop-add', { soundId: 'creaking-floor' })
    t.run(DM, 'play', { soundId: 'woman-scream' })
    expect(t.run(DM, 'stop-all', {})).toBeUndefined()
    expect(t.state()).toEqual(before)
  })

  it('fires a one-shot, the same one again too, and keeps the last eight', () => {
    const t = runner(SOUND_INITIAL)
    t.run(DM, 'play', { soundId: 'woman-scream' })
    expect(t.state().shots).toEqual([{ id: expect.any(String), soundId: 'woman-scream', volume: 0.8, at: expect.any(Number) }])
    const first = t.state().shots[0]!.id
    for (let i = 0; i < 8; i++) t.run(DM, 'play', { soundId: 'woman-scream', volume: 0.3 })
    const ids = t.state().shots.map((s) => s.id)
    expect(ids).toHaveLength(8)
    expect(new Set(ids).size).toBe(8)
    expect(ids).not.toContain(first)
    expect(t.state().shots.at(-1)).toMatchObject({ volume: 0.3 })
  })

  it('runs on a table stored before loops and shots were, writing only the list it is about', () => {
    const { on, music, byScene } = SOUND_INITIAL
    const old = { on, music, byScene }
    expect(soundOf(old)).toEqual(SOUND_INITIAL)
    expect(soundOf(undefined)).toEqual(SOUND_INITIAL)
    const added = runner(old as SoundState)
    expect(added.run(DM, 'loop-add', { soundId: 'ghost-whispers' })).toBeUndefined()
    expect(added.state().loops).toHaveLength(1)
    const fired = runner(old as SoundState)
    expect(fired.run(DM, 'play', { soundId: 'woman-scream' })).toBeUndefined()
    expect(fired.state().shots).toHaveLength(1)
    expect('loops' in fired.state()).toBe(false)
    expect(soundModule.closeTable!(old as SoundState)).toBe(old)
  })

  it('a closing table loses its loops and shots, and keeps the music and the placed sounds', () => {
    const t = runner(SOUND_INITIAL)
    t.run(DM, 'place', { soundId: 'fireplace', x: 1, y: 1 })
    t.run(DM, 'set-music', { slot: 'table', soundId: 'vampires-piano' })
    const kept = t.state()
    t.run(DM, 'loop-add', { soundId: 'ghost-whispers' })
    t.run(DM, 'play', { soundId: 'woman-scream' })
    expect(soundModule.closeTable!(t.state())).toEqual(kept)
    expect(soundModule.closeTable!(kept)).toBe(kept)
  })

  it('sends every placed sound to players as is', () => {
    expect(soundModule.redact).toBeUndefined()
  })
})
