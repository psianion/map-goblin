// The speed limit through the registry the way production wires it: the start square follows the
// turn, in the step that passed it on, and undo puts both back.

import { describe, expect, it } from 'vitest'
import type { ServerMessage } from '@dnd/core/src/shared/protocol'
import type { Viewer } from '@dnd/mechanics/contract'
import { initiativeModule } from '@dnd/mechanics/initiative'
import { tokensModule, type TokensState } from '@dnd/mechanics/tokens'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { afterWrites } from './effectsTick'
import { ModuleRegistry, type DispatchContext } from './registry'
import { runningFight, turnStarts } from './speedLimit'

const DM: Viewer = { role: 'dm', identityId: 'dm-1' }
const BRAM: Viewer = { role: 'player', identityId: 'p-1' }
const SCENE = 'scene-1'

function table() {
  const stores = createStores(openDb(':memory:'))
  const campaign = stores.campaigns.create('Camp')
  const registry = new ModuleRegistry(stores.moduleState, afterWrites(turnStarts))
  registry.register(tokensModule())
  registry.register(initiativeModule)
  const sent: ServerMessage[] = []
  const ctx = (sender: Viewer): DispatchContext => ({
    campaignId: campaign.id,
    sessionId: 'sess-1',
    // The table is looking elsewhere: the start belongs to the fight's own scene.
    activeSceneId: 'scene-2',
    sender,
    players: [{ identityId: 'p-1', name: 'Bob', role: 'player', connected: true }],
    broadcast: (msg) => sent.push(msg),
  })
  const run = (module: string, action: string, payload: unknown = {}, sender = DM) => {
    expect(registry.dispatchRecorded(module, action, payload, ctx(sender))).toBeNull()
  }
  const tokens = () => registry.readState(campaign.id, 'tokens') as TokensState
  const start = () => tokens().turnStart?.[SCENE]
  run('tokens', 'place', { sceneId: SCENE, name: 'Bram', x: 1.5, y: 1.5 })
  run('tokens', 'place', { sceneId: SCENE, name: 'Ogre', x: 8.5, y: 8.5 })
  const [bram, ogre] = Object.values(tokens().byScene[SCENE])
  run('tokens', 'assign', { sceneId: SCENE, id: bram.id, identityId: 'p-1' })
  run('initiative', 'start', {
    sceneId: SCENE,
    entries: [
      { name: 'Bram', kind: 'pc', tokenId: bram.id, identityId: 'p-1', initiative: 15 },
      { name: 'Ogre', kind: 'npc', tokenId: ogre.id, initiative: 8 },
    ],
  })
  const fightOf = runningFight(stores.moduleState, () => campaign.id)
  return { run, registry, ctx, start, sent, fightOf, bram, ogre }
}

describe('the turn’s start square', () => {
  it('is set as each turn begins, by whoever passes it on, and cleared when the fight ends', () => {
    const t = table()
    expect(t.start()).toBeUndefined()
    t.run('initiative', 'begin')
    expect(t.start()).toEqual({ tokenId: t.bram.id, x: 1.5, y: 1.5, spent: 0 })
    expect(t.registry.dispatch('initiative', 'end-turn', {}, t.ctx(BRAM))).toBeNull()
    expect(t.start()).toEqual({ tokenId: t.ogre.id, x: 8.5, y: 8.5, spent: 0 })
    t.run('initiative', 'previous')
    expect(t.start()?.tokenId).toBe(t.bram.id)
    t.run('initiative', 'end')
    expect(t.start()).toBeUndefined()
  })

  it('goes back with the turn on undo, in the one step', () => {
    const t = table()
    t.run('initiative', 'begin')
    t.run('tokens', 'move', { sceneId: SCENE, id: t.bram.id, x: 3.5, y: 1.5 })
    const before = t.start()
    t.run('initiative', 'next')
    t.registry.stepHistory('undo', t.ctx(DM))
    expect(t.start()).toEqual(before)
    expect(t.fightOf(SCENE)?.turnTokenId).toBe(t.bram.id)
  })

  it('an undone drag leaves alone the turn a player has passed on since', () => {
    const t = table()
    t.run('initiative', 'begin')
    t.run('tokens', 'move', { sceneId: SCENE, id: t.bram.id, x: 3.5, y: 1.5 })
    expect(t.registry.dispatch('initiative', 'end-turn', {}, t.ctx(BRAM))).toBeNull()
    t.registry.stepHistory('undo', t.ctx(DM))
    expect(t.start()).toEqual({ tokenId: t.ogre.id, x: 8.5, y: 8.5, spent: 0 })
  })

  it('a wire command cannot reach turn-start', () => {
    const t = table()
    expect(t.registry.dispatch('tokens', 'turn-start', { sceneId: SCENE, tokenId: t.bram.id }, t.ctx(DM))).toMatchObject({ code: 'invalid-command' })
  })

  it('sends the tokens again when the order changes around the turn, and not for its bookkeeping', () => {
    const t = table()
    t.run('initiative', 'begin')
    const frames = (action: string, payload: unknown) => {
      t.sent.length = 0
      t.run('initiative', action, payload)
      return t.sent.filter((m) => m.type === 'state-update' && m.module === 'tokens').length
    }
    expect(frames('add', { name: 'Wolf', kind: 'npc', initiative: 1 })).toBe(1)
    const [key] = (t.registry.readState(t.ctx(DM).campaignId, 'initiative') as { entries: { key: string }[] }).entries.map((e) => e.key)
    expect(frames('condition', { key, name: 'prone', on: true })).toBe(0)
  })
})

describe('the fight running on a scene', () => {
  it('is null while initiative is rolled, on another scene and once it ends', () => {
    const t = table()
    expect(t.fightOf(SCENE)).toBeNull()
    t.run('initiative', 'begin')
    expect(t.fightOf(SCENE)).toEqual({ turnTokenId: t.bram.id, tokenIds: new Set([t.bram.id, t.ogre.id]) })
    expect(t.fightOf('scene-2')).toBeNull()
    t.run('initiative', 'end')
    expect(t.fightOf(SCENE)).toBeNull()
  })
})
