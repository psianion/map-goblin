// A death save rolled from the pill, through the registry the way production wires it.

import { describe, expect, it } from 'vitest'
import type { Viewer } from '@dnd/mechanics/contract'
import { createRollsModule } from '@dnd/mechanics/rolls'
import { tokensModule, type TokensState } from '@dnd/mechanics/tokens'
import { openDb } from '../db/db'
import { createStores } from '../db/stores'
import { deathSaves } from './deathSaves'
import { ModuleRegistry, type DispatchContext } from './registry'

const DM: Viewer = { role: 'dm', identityId: 'dm-1' }
const BRAM: Viewer = { role: 'player', identityId: 'p-1' }
const SCENE = 'scene-1'

/** A table with Bob's Bram at 0 of 12, whose d20s come up `faces`. */
function table(...faces: number[]) {
  const stores = createStores(openDb(':memory:'))
  const campaign = stores.campaigns.create('Camp')
  const registry = new ModuleRegistry(stores.moduleState, deathSaves)
  registry.register(createRollsModule({ rng: () => (faces.shift()! - 1) / 20 }))
  registry.register(tokensModule())
  const ctx = (sender: Viewer): DispatchContext => ({
    campaignId: campaign.id,
    sessionId: 'sess-1',
    activeSceneId: SCENE,
    sender,
    players: [{ identityId: 'p-1', name: 'Bob', role: 'player', connected: true }],
    broadcast: () => {},
  })
  const run = (module: string, action: string, payload: unknown, sender = DM) =>
    expect(registry.dispatchRecorded(module, action, payload, ctx(sender))).toBeNull()
  const bram = () => Object.values((registry.readState(campaign.id, 'tokens') as TokensState).byScene[SCENE]!)[0]!
  run('tokens', 'place', { sceneId: SCENE, name: 'Bram', kind: 'pc', x: 1.5, y: 1.5, hp: { current: 0, max: 12 } })
  run('tokens', 'assign', { sceneId: SCENE, id: bram().id, identityId: 'p-1' })
  const save = (over: object = {}, sender = BRAM) => run('rolls', 'roll', { formula: '1d20', mode: 'public', title: 'Death save', kind: 'death-save', ...over }, sender)
  return { bram, save }
}

describe('a death save the table rolled', () => {
  it('is counted as it lands: a pass, a fail, and two for a natural 1', () => {
    const t = table(10, 9, 1)
    t.save()
    expect(t.bram().deathSaves).toEqual({ passed: 1, failed: 0 })
    t.save()
    expect(t.bram().deathSaves).toEqual({ passed: 1, failed: 1 })
    t.save()
    expect(t.bram().deathSaves).toEqual({ passed: 1, failed: 3 })
  })

  it('a natural 20 puts a character with no sheet back up at 1', () => {
    const t = table(4, 20)
    t.save()
    t.save()
    expect(t.bram().hp).toEqual({ current: 1, max: 12 })
    expect(t.bram().deathSaves).toBeUndefined()
  })

  it('counts only the player’s own plain d20 called a death save', () => {
    const t = table(15, 15, 15)
    t.save({ formula: '1d20+9' })
    t.save({ kind: undefined })
    t.save({}, DM)
    expect(t.bram().deathSaves).toBeUndefined()
  })
})
