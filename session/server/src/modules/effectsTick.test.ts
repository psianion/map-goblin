// Table v2 — effect timers tick when Next turns the round, through the registry the way
// production wires it, and the DM hears which ended.

import { describe, expect, it } from 'vitest'
import type { ServerMessage } from '@dnd/core/src/shared/protocol'
import type { Viewer } from '@dnd/mechanics/contract'
import { createInitiativeModule, initiativeModule } from '@dnd/mechanics/initiative'
import { tokensModule, type TokensState } from '@dnd/mechanics/tokens'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { afterWrites, effectsClear, effectsTick, hiddenCombatants } from './effectsTick'
import { ModuleRegistry, type DispatchContext } from './registry'

const DM: Viewer = { role: 'dm', identityId: 'dm-1' }
const SCENE = 'scene-1'

function table() {
  const stores = createStores(openDb(':memory:'))
  const campaign = stores.campaigns.create('Camp')
  const registry = new ModuleRegistry(stores.moduleState, afterWrites(effectsTick))
  registry.register(tokensModule())
  registry.register(initiativeModule)
  const sent: ServerMessage[] = []
  const ctx: DispatchContext = {
    campaignId: campaign.id,
    sessionId: 'sess-1',
    activeSceneId: SCENE,
    sender: DM,
    players: [],
    broadcast: (msg) => sent.push(msg),
  }
  const run = (module: string, action: string, payload: unknown) => registry.dispatch(module, action, payload, ctx)
  const tokens = () => (registry.readState(campaign.id, 'tokens') as TokensState).byScene[SCENE]
  return { run, tokens, sent }
}

describe('effect timers tick on Next', () => {
  it('ticks once per round, not per turn, and names the timer that ran out to the DM', () => {
    const t = table()
    expect(t.run('tokens', 'place', { name: 'Bram', x: 1, y: 1 })).toBeNull()
    expect(t.run('tokens', 'place', { name: 'Ogre', x: 3, y: 3 })).toBeNull()
    const [bram, ogre] = Object.values(t.tokens())
    expect(t.run('tokens', 'set-effect', { target: bram.id, name: 'Bless', rounds: 2 })).toBeNull()
    expect(
      t.run('initiative', 'start', {
        entries: [
          { name: 'Bram', kind: 'pc', tokenId: bram.id, initiative: 15 },
          { name: 'Ogre', kind: 'npc', tokenId: ogre.id, initiative: 8 },
        ],
      }),
    ).toBeNull()
    expect(t.run('initiative', 'begin', {})).toBeNull()

    // Round 1 → Ogre's turn: no tick yet.
    t.run('initiative', 'next', {})
    expect(t.tokens()[bram.id].effects).toEqual([{ name: 'Bless', roundsLeft: 2 }])
    // Round 2 begins: one tick.
    t.run('initiative', 'next', {})
    expect(t.tokens()[bram.id].effects).toEqual([{ name: 'Bless', roundsLeft: 1 }])
    t.run('initiative', 'next', {})
    t.run('initiative', 'next', {})
    expect(t.tokens()[bram.id].effects).toEqual([])
    expect(t.sent.filter((m) => m.type === 'effects-ended')).toEqual([
      { type: 'effects-ended', sceneId: SCENE, ended: [{ tokenId: bram.id, tokenName: 'Bram', name: 'Bless' }] },
    ])
  })

  it('a wire command cannot reach tick-effects', () => {
    const t = table()
    expect(t.run('tokens', 'tick-effects', { sceneId: SCENE })).toMatchObject({ code: 'invalid-command' })
  })
})

describe('a player’s End turn turns the round too', () => {
  it('ticks when the last combatant ends their turn', () => {
    const stores = createStores(openDb(':memory:'))
    const campaign = stores.campaigns.create('Camp')
    const registry = new ModuleRegistry(stores.moduleState, afterWrites(effectsTick))
    registry.register(tokensModule())
    registry.register(initiativeModule)
    const ctx = (sender: Viewer): DispatchContext => ({
      campaignId: campaign.id,
      sessionId: 'sess-1',
      activeSceneId: SCENE,
      sender,
      players: [],
      broadcast: () => {},
    })
    const PLAYER: Viewer = { role: 'player', identityId: 'p-1' }
    registry.dispatch('tokens', 'place', { name: 'Bram', x: 1, y: 1 }, ctx(DM))
    const [bram] = Object.values((registry.readState(campaign.id, 'tokens') as TokensState).byScene[SCENE])
    registry.dispatch('tokens', 'set-effect', { target: bram.id, name: 'Bless', rounds: 3 }, ctx(DM))
    registry.dispatch('initiative', 'start', { entries: [{ name: 'Bram', kind: 'pc', tokenId: bram.id, identityId: 'p-1', initiative: 10 }] }, ctx(DM))
    registry.dispatch('initiative', 'begin', {}, ctx(DM))
    expect(registry.dispatch('initiative', 'end-turn', {}, ctx(PLAYER))).toBeNull()
    const after = (registry.readState(campaign.id, 'tokens') as TokensState).byScene[SCENE][bram.id]
    expect(after.effects).toEqual([{ name: 'Bless', roundsLeft: 2 }])
  })
})

// A player's turn order follows the tokens they are sent, and a drag never pays for it per step.
describe('the turn order is re-sent when what a player is sent can change', () => {
  it('re-sends on those writes in a fight, never for a drag’s streamed steps nor with no fight on', () => {
    const stores = createStores(openDb(':memory:'))
    const campaign = stores.campaigns.create('Camp')
    const registry = new ModuleRegistry(stores.moduleState, afterWrites(hiddenCombatants))
    registry.register(tokensModule())
    registry.register(initiativeModule)
    const sent: ServerMessage[] = []
    const ctx: DispatchContext = {
      campaignId: campaign.id,
      sessionId: 's',
      activeSceneId: SCENE,
      sender: DM,
      players: [],
      broadcast: (msg) => sent.push(msg),
    }
    const streamed: DispatchContext = { ...ctx, streamed: true }
    const run = (module: string, action: string, payload: unknown, at = ctx) => registry.dispatch(module, action, payload, at)
    const orders = () => sent.filter((m) => m.type === 'state-update' && m.module === 'initiative').length
    const rule = (module: string, action: string, at = ctx) => hiddenCombatants({ module, action, sceneId: SCENE }, at, registry)

    // No fight on: nothing is re-sent.
    run('tokens', 'place', { name: 'Gob 1', x: 1, y: 1 })
    const [gob] = Object.values((registry.readState(campaign.id, 'tokens') as TokensState).byScene[SCENE])
    run('tokens', 'move', { id: gob.id, x: 3, y: 1 })
    run('tokens', 'set-token-level', { tokenId: gob.id, levelId: 'upstairs' })
    rule('fog', 'region-set')
    expect(orders()).toBe(0)

    run('initiative', 'start', { entries: [{ name: 'Gob 1', kind: 'npc', tokenId: gob.id, initiative: 12 }] })
    sent.length = 0
    // A drag: twenty streamed steps and the fog they clear re-send nothing; the drop does.
    for (let x = 4; x < 24; x++) {
      run('tokens', 'move', { id: gob.id, x, y: 1 }, streamed)
      rule('fog', 'auto-explore', streamed)
    }
    expect(orders()).toBe(0)
    run('tokens', 'move', { id: gob.id, x: 24, y: 1 })
    expect(orders()).toBe(1)
    run('tokens', 'set-token-level', { tokenId: gob.id, levelId: null })
    run('tokens', 'place', { name: 'Gob 2', x: 5, y: 5 })
    expect(orders()).toBe(3)
    run('tokens', 'set-level-spot', { levelId: 'upstairs', rect: { x0: 0, y0: 0, x1: 2, y1: 2 } })
    expect(orders()).toBe(3)
    run('tokens', 'bring', { levelId: 'upstairs', targets: [gob.id] })
    expect(orders()).toBe(4)
    for (const [module, action] of [
      ['fog', 'region-set'],
      ['doors', 'toggle'],
      ['triggers', 'set-seat-level'],
      ['triggers', 'set-dm-level'],
      ['tokens', 'spawn'],
    ]) {
      rule(module!, action!)
    }
    expect(orders()).toBe(9)
    // A write that cannot change what a player is sent re-sends nothing.
    run('tokens', 'set-effect', { target: gob.id, name: 'Bless', rounds: 2 })
    expect(orders()).toBe(9)
  })

  it('asks who no player is sent only for the DM’s copy of those re-sends, never per streamed step', () => {
    const stores = createStores(openDb(':memory:'))
    const campaign = stores.campaigns.create('Camp')
    const registry = new ModuleRegistry(stores.moduleState, afterWrites(hiddenCombatants))
    registry.register(tokensModule())
    let asked = 0
    registry.register(createInitiativeModule({ tokensUnseenOf: () => (asked++, new Set<string>()) }))
    // As the Broadcaster does: each initiative frame redacted for the DM's socket.
    const ctx: DispatchContext = {
      campaignId: campaign.id,
      sessionId: 's',
      activeSceneId: SCENE,
      sender: DM,
      players: [],
      broadcast: (msg) => {
        if (msg.type === 'state-update' && msg.module === 'initiative') registry.redactModule('initiative', msg.state, DM)
      },
    }
    const streamed: DispatchContext = { ...ctx, streamed: true }
    const run = (module: string, action: string, payload: unknown, at = ctx) => registry.dispatch(module, action, payload, at)

    run('tokens', 'place', { name: 'Gob', x: 1, y: 1 })
    const [gob] = Object.values((registry.readState(campaign.id, 'tokens') as TokensState).byScene[SCENE])
    run('tokens', 'hide', { id: gob.id, hidden: true })
    expect(asked).toBe(0)
    run('initiative', 'start', { entries: [{ name: 'Gob', kind: 'npc', tokenId: gob.id, initiative: 12 }] })
    asked = 0
    for (let x = 2; x < 22; x++) {
      run('tokens', 'move', { id: gob.id, x, y: 1 }, streamed)
      hiddenCombatants({ module: 'fog', action: 'auto-explore', sceneId: SCENE }, streamed, registry)
    }
    expect(asked).toBe(0)
    run('tokens', 'move', { id: gob.id, x: 22, y: 1 })
    expect(asked).toBe(1)
  })
})

// Table fix pass F24: an effect timer outlived the encounter it was set in.
describe('ending an encounter', () => {
  it('clears every effect timer on the scene', () => {
    const stores = createStores(openDb(':memory:'))
    const campaign = stores.campaigns.create('Camp')
    const registry = new ModuleRegistry(stores.moduleState, afterWrites(effectsTick, effectsClear))
    registry.register(tokensModule())
    registry.register(initiativeModule)
    const ctx: DispatchContext = { campaignId: campaign.id, sessionId: 's', activeSceneId: SCENE, sender: DM, players: [], broadcast: () => {} }
    const run = (module: string, action: string, payload: unknown) => registry.dispatch(module, action, payload, ctx)
    run('tokens', 'place', { name: 'Bram', x: 1, y: 1 })
    const [bram] = Object.values((registry.readState(campaign.id, 'tokens') as TokensState).byScene[SCENE])
    run('tokens', 'set-effect', { target: bram.id, name: 'Bless', rounds: 5 })
    run('initiative', 'start', { entries: [{ name: 'Bram', kind: 'pc', tokenId: bram.id, initiative: 15 }] })
    expect(run('initiative', 'end', {})).toBeNull()
    expect((registry.readState(campaign.id, 'tokens') as TokensState).byScene[SCENE][bram.id].effects).toEqual([])
    // A wire command cannot reach it.
    expect(run('tokens', 'clear-effects', { sceneId: SCENE })).toMatchObject({ code: 'invalid-command' })
  })
})
