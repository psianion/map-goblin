import { describe, expect, it } from 'vitest'
import type { SessionState, TokensState, WireToken } from '../goblin/observer'
import { createCast } from './cast'

const token = (over: Partial<WireToken>): WireToken => ({
  id: 't',
  name: 'x',
  x: 0,
  y: 0,
  size: 'medium',
  disposition: 'ally',
  hidden: false,
  ...over,
})

const tokens: TokensState = {
  library: { d1: { name: 'Fenwick Tallow', kind: 'pc', ownerIdentityId: 'seat-bram' } },
  byScene: {
    s1: {
      a: token({ name: 'Nettle', kind: 'pc', ownerId: 'seat-aino' }),
      b: token({ name: 'Ireena Kolyana', kind: 'npc', hidden: true }),
      c: token({ name: 'Swarm of Bats', kind: 'monster' }),
    },
  },
}

const state = (): SessionState => ({
  protocolVersion: 7,
  sessionId: 'sess-1',
  campaignId: 'camp-1',
  activeSceneId: 's1',
  scenes: [{ id: 's1', name: 'Death House', mapId: null }],
  players: [
    { identityId: 'seat-aino', name: 'Aino', role: 'player', connected: true, discord: { id: '11', name: 'aino' } },
    { identityId: 'seat-guest', name: 'Guest', role: 'player', connected: true },
  ],
  modules: { tokens },
})

describe('createCast', () => {
  it("finds a Discord account's character: on the map, or picked and not placed yet", () => {
    const cast = createCast()
    cast.apply({ type: 'session-state', state: state() })
    cast.apply({
      type: 'player-joined',
      player: { identityId: 'seat-bram', name: 'Bram', role: 'player', connected: true, discord: { id: '22', name: 'bram' } },
    })
    expect(cast.characterOf('11')).toBe('Nettle')
    expect(cast.characterOf('22')).toBe('Fenwick Tallow')
    expect(cast.characterOf('33')).toBeUndefined()
  })

  it('lists characters, NPCs and scenes, and no monsters', () => {
    const cast = createCast()
    cast.apply({ type: 'session-state', state: state() })
    expect(cast.names()).toEqual(['Nettle', 'Ireena', 'Kolyana', 'Fenwick', 'Tallow', 'Death House'])
  })
})
