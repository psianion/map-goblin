import { describe, expect, it } from 'vitest'
import type { ModuleContext, Viewer } from '../contract'
import { SOUND_INITIAL, soundModule, type SoundState } from './module'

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
    for (const action of ['set-on', 'set-music', 'place', 'update', 'remove']) {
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

  it('sends every placed sound to players as is', () => {
    expect(soundModule.redact).toBeUndefined()
  })
})
