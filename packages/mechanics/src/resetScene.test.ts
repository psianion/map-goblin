// Table reset: each module's `resetScene` clears one scene's play and keeps its setup, and
// leaves every other scene as it was.

import { describe, expect, it } from 'vitest'
import { crossingsModule, type CrossingsState } from './crossings/module'
import { doorsModule, type DoorsState } from './doors/module'
import { fogModule, type FogState, type RegionMask } from './fog/module'
import { INITIAL_STATE, initiativeModule, type InitiativeState } from './initiative/module'
import { pinsModule, type PinsState } from './pins/module'
import { soundModule } from './sound/module'
import { tokensModule, type Token, type TokensState } from './tokens/module'
import { triggersModule, type SceneTriggers, type TriggersState } from './triggers/module'

const mask = { minX: 0, minY: 0, cols: 1, rows: 1, bits: 'AQ==' } as unknown as RegionMask

const playedTriggers = (): SceneTriggers => ({
  fired: { trap: 1 },
  armed: { trap: true },
  disabled: { other: true },
  lightOverrides: { lamp: false },
  lightEdits: { lamp: { visible: false } },
  roomEdits: { hall: { place: 'outdoor' } },
  seatLevel: { 'p-1': 'level-2' },
  dmLevelId: 'level-2',
  startLevelId: 'level-1',
  darkness: 0.5,
  prompts: [{ id: 'p', triggerId: 'trap', kind: 'trap', targetIdentityId: 'p-1', text: 'Darts', at: 1 }],
  log: [{ id: 'l', at: 1, kind: 'trap', text: 'Darts', toPlayers: false }],
})

const token = (id: string, kind: Token['kind']): Token =>
  ({ id, name: id, kind, defId: null, x: 1, y: 1, elevation: 0, z: 0, hidden: false, ownerId: null }) as Token

describe('resetScene', () => {
  it('fog: explored ground goes; the switch, the look and auto-explore stay', () => {
    const fog = fogModule()
    const state: FogState = {
      byScene: {
        a: { on: true, autoExplore: false, look: { wind: 2 }, cleared: { l1: mask } },
        b: { on: true, cleared: { l1: mask } },
      },
    }
    const next = fog.resetScene!(state, 'a')
    expect(next.byScene.a).toEqual({ on: true, autoExplore: false, look: { wind: 2 } })
    expect(next.byScene.b).toBe(state.byScene.b)
    // Nothing explored: nothing to clear.
    expect(fog.resetScene!(next, 'a')).toBe(next)
  })

  it('doors: the scene’s whole overlay goes; "Players open doors" stays', () => {
    const doors = doorsModule(() => [])
    const state: DoorsState = {
      byScene: { a: { d1: { open: true, locked: false, revealed: true } }, b: { d2: { open: true, locked: false, revealed: true } } },
      playersOpen: false,
    }
    const next = doors.resetScene!(state, 'a')
    expect(next.byScene).toEqual({ b: state.byScene.b })
    expect(next.playersOpen).toBe(false)
  })

  it('triggers: play and the whole Journal go; the darkness, the levels and the time of day stay', () => {
    const triggers = triggersModule({ prepOf: () => null, tokensOf: () => ({}), exploredOf: () => [] })
    const state: TriggersState = {
      byScene: { a: playedTriggers(), b: playedTriggers() },
      world: { time: 'night' },
      journal: [{ id: 'j', at: 1, kicker: 'lore', title: 'T', body: 'B', sceneId: 'b' }],
      shareReceipts: { n1: { at: 1, journalEntryId: 'j' } },
    }
    const next = triggers.resetScene!(state, 'a')
    expect(next.byScene.a).toEqual({
      fired: {},
      armed: {},
      disabled: {},
      lightOverrides: {},
      lightEdits: {},
      prompts: [],
      log: [],
      dmLevelId: 'level-2',
      startLevelId: 'level-1',
      darkness: 0.5,
    })
    expect(next.byScene.b).toBe(state.byScene.b)
    expect(next.world).toEqual({ time: 'night' })
    expect(next.journal).toBeUndefined()
    expect(next.shareReceipts).toBeUndefined()
  })

  it('tokens: every token on the scene goes, PCs included; the library and the party start area stay', () => {
    const tokens = tokensModule()
    const state: TokensState = {
      library: { pc: { id: 'pc', name: 'Bram', imageAssetId: null, size: 'medium', disposition: 'friendly', sight: null, light: null, kind: 'pc' } },
      byScene: { a: { t1: token('t1', 'pc'), t2: token('t2', 'monster') }, b: { t3: token('t3', 'npc') } },
      partyStart: { a: { x0: 0, y0: 0, x1: 2, y1: 2 } },
    }
    const next = tokens.resetScene!(state, 'a')
    expect(next.byScene).toEqual({ b: state.byScene.b })
    expect(next.library).toBe(state.library)
    expect(next.partyStart).toBe(state.partyStart)
  })

  it('pins: shared pins go; DM-only pins stay', () => {
    const state: PinsState = {
      byScene: {
        a: [
          { id: 'shared', x: 1, y: 1, text: 'Here', dmOnly: false },
          { id: 'mine', x: 2, y: 2, text: 'Secret', dmOnly: true },
        ],
        b: [{ id: 'other', x: 1, y: 1, text: '', dmOnly: false }],
      },
    }
    const next = pinsModule.resetScene!(state, 'a')
    expect(next.byScene.a.map((p) => p.id)).toEqual(['mine'])
    expect(next.byScene.b).toBe(state.byScene.b)
    expect(pinsModule.resetScene!(next, 'a')).toBe(next)
  })

  it('crossings: the scene’s overrides go', () => {
    const state: CrossingsState = { byScene: { a: { edges: { p1: 'climb' }, blocks: {} }, b: { edges: {}, blocks: { climb: true } } } }
    expect(crossingsModule.resetScene!(state, 'a')).toEqual({ byScene: { b: state.byScene.b } })
  })

  it('sound: placed sounds are setup, so nothing is reset', () => {
    expect(soundModule.resetScene).toBeUndefined()
  })

  it('initiative: a fight on the scene ends; one on another scene carries on', () => {
    const fight: InitiativeState = {
      status: 'running',
      sceneId: 'a',
      round: 2,
      turn: 0,
      entries: [{ key: 'e1', name: 'Goblin', kind: 'npc', initiative: 12 }],
      log: [],
    }
    expect(initiativeModule.resetScene!(fight, 'a')).toEqual(INITIAL_STATE)
    expect(initiativeModule.resetScene!(fight, 'b')).toBe(fight)
  })
})
