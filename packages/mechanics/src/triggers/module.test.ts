import { describe, expect, it } from 'vitest'

import type { PlayerInfo } from '@dnd/core/src/shared/protocol'
import type { RoomKey, TriggerDef } from '@dnd/core/src/shared/prep'
import { shownLight } from '@dnd/core/src/shared/lightEmbers'
import type { GameModule, Viewer } from '../contract'
import type { RollResult } from '../dice/roll'
import {
  effectiveLight,
  journalOf,
  roomEditsOf,
  roomShareKey,
  roomSpawnKey,
  sceneTriggersOf,
  shareReceiptsOf,
  triggersModule,
  viewedLevel,
  worldOf,
  type EncounterEffects,
  type ResolvedRoomKey,
  type ResolvedTrigger,
  type TriggerDeps,
  type TriggersState,
} from './module'

const DM: Viewer = { role: 'dm', identityId: 'dm-1' }
const P1: Viewer = { role: 'player', identityId: 'p-1' }
const P2: Viewer = { role: 'player', identityId: 'p-2' }
const SCENE = 'scene-1'
const ROSTER: PlayerInfo[] = [
  { identityId: 'dm-1', name: 'Ilsa', role: 'dm', connected: true },
  { identityId: 'p-1', name: 'Borin', role: 'player', connected: true },
  { identityId: 'p-2', name: 'Elowen', role: 'player', connected: true },
]

const empty: TriggersState = { byScene: {} }

/** A resolved trigger with sane defaults — one field to override per test. */
function trigger(over: Partial<TriggerDef> & Pick<TriggerDef, 'id' | 'when' | 'actions'>, extra: Partial<ResolvedTrigger> = {}): ResolvedTrigger {
  const def: TriggerDef = { name: over.id, once: false, enabled: true, ...over }
  return { def, ...extra }
}

function makeDeps(over: Partial<TriggerDeps> = {}): TriggerDeps {
  return {
    prepOf: () => null,
    tokensOf: () => ({}),
    exploredOf: () => [],
    now: () => 1000,
    ...over,
  }
}

/** Mirrors ModuleRegistry.dispatch: `commands` gates the role before the handler runs. This
 *  is the only path a network client can reach — `event` is never dispatched through it. */
function run(
  mod: GameModule<TriggersState>,
  state: TriggersState,
  sender: Viewer,
  action: string,
  payload: unknown,
  players: PlayerInfo[] = ROSTER,
) {
  const roles = mod.commands[action]
  if (!roles) return { error: { code: 'invalid-command', message: '' }, next: state }
  if (!roles.includes(sender.role)) return { error: { code: 'unauthorized', message: '' }, next: state }
  let next = state
  const error = mod.handler(action, payload, {
    campaignId: 'c-1',
    sessionId: 's-1',
    activeSceneId: SCENE,
    sender,
    players,
    state,
    setState: (s) => {
      next = s
    },
    broadcast: () => {},
  })
  return { error: error ?? null, next }
}

/** The server's own call site — direct handler invocation, no role gate at all. Only this
 *  path can ever run `event`. */
function fireEvent(mod: GameModule<TriggersState>, state: TriggersState, payload: unknown): TriggersState {
  let next = state
  mod.handler('event', payload, {
    campaignId: 'c-1',
    sessionId: 's-1',
    activeSceneId: SCENE,
    sender: DM,
    players: ROSTER,
    state,
    setState: (s) => {
      next = s
    },
    broadcast: () => {},
  })
  return next
}

const sceneOf = (state: TriggersState) => state.byScene[SCENE]

describe('authz matrix', () => {
  const mod = triggersModule(makeDeps())
  const dmOnly = [
    ['set-darkness', { value: 0.5 }],
    ['fire', { triggerId: 'x' }],
    ['rearm', { triggerId: 'x' }],
    ['set-enabled', { triggerId: 'x', enabled: false }],
    ['dismiss-prompt', { promptId: 'x' }],
    ['set-light', { lightId: 'l1', patch: { visible: true } }],
    ['reset-light', { lightId: 'l1' }],
    ['share-note', { noteId: 'x' }],
    ['share-card', { title: 'x', body: 'y' }],
    ['share-card', { roomId: 'r1' }],
    ['spawn-encounter', { roomId: 'r1' }],
  ] as const

  it.each(dmOnly)('%s is dm-only', (action, payload) => {
    expect(run(mod, empty, P1, action, payload).error).toMatchObject({ code: 'unauthorized' })
    expect(run(mod, empty, DM, action, payload).error?.code).not.toBe('unauthorized')
  })

  it('roll-prompt is open to any role (ownership is checked inside)', () => {
    expect(run(mod, empty, P1, 'roll-prompt', { promptId: 'x' }).error?.code).not.toBe('unauthorized')
  })

  it('has no wire entry for `event` — the role gate refuses it for every role', () => {
    for (const sender of [DM, P1]) {
      expect(run(mod, empty, sender, 'event', { sceneId: SCENE, source: { module: 'tokens', action: 'move' } }).error).toMatchObject(
        { code: 'invalid-command' },
      )
    }
  })

  it('rejects an unknown action', () => {
    expect(run(mod, empty, DM, 'nope', {}).error?.code).toBe('invalid-command')
  })
})

describe('enter-region / within-radius arming', () => {
  const circle = trigger(
    { id: 'er1', when: { kind: 'enter-region', zoneId: 'z1' }, actions: [{ kind: 'show-text', text: 'stepped in', toPlayers: true }] },
    { shape: { kind: 'circle', x: 0, y: 0, radius: 5 } },
  )
  const tok = (x: number) => ({ tok1: { id: 'tok1', x, y: 0, ownerId: null } })
  const deps = makeDeps({ prepOf: () => ({ triggers: [circle], notes: [] }), tokensOf: () => tok(currentX) })
  const mod = triggersModule(deps)
  let currentX = 100 // outside

  it('fires on the rising edge, not while already armed, then re-arms on leaving', () => {
    currentX = 100
    let state = fireEvent(mod, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    // Nothing to arm or fire — a no-op cascade skips setState entirely (every token drag
    // step lands here; writing identical state would double the table's broadcast traffic).
    expect(state).toBe(empty)

    currentX = 0 // inside
    state = fireEvent(mod, state, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    expect(sceneOf(state).fired.er1).toBe(1000)
    expect(sceneOf(state).armed.er1).toBe(true)
    expect(sceneOf(state).log).toHaveLength(1)

    // still inside — no refire, latch holds, and the no-op skips setState
    const held = fireEvent(mod, state, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    expect(held).toBe(state)

    currentX = 100 // leaves
    state = fireEvent(mod, state, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    expect(sceneOf(state).armed.er1).toBe(false)

    currentX = 0 // re-enters
    state = fireEvent(mod, state, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    expect(sceneOf(state).log).toHaveLength(2)
  })

  it('`once` never refires after the first leave/re-enter', () => {
    const once = trigger(
      { id: 'once1', when: { kind: 'within-radius', zoneId: 'z2' }, once: true, actions: [{ kind: 'show-text', text: 'once', toPlayers: true }] },
      { shape: { kind: 'circle', x: 0, y: 0, radius: 5 } },
    )
    let x = 0
    const d = makeDeps({ prepOf: () => ({ triggers: [once], notes: [] }), tokensOf: () => tok(x) })
    const m = triggersModule(d)
    let state = fireEvent(m, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    expect(sceneOf(state).log).toHaveLength(1)
    x = 100
    state = fireEvent(m, state, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    x = 0
    state = fireEvent(m, state, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    expect(sceneOf(state).log).toHaveLength(1) // no second fire
  })

  it('a hidden token does not arm anything', () => {
    const d = makeDeps({
      prepOf: () => ({ triggers: [circle], notes: [] }),
      tokensOf: () => ({ tok1: { id: 'tok1', x: 0, y: 0, ownerId: null, hidden: true } }),
    })
    const m = triggersModule(d)
    const state = fireEvent(m, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    // Hidden tokens change nothing, so the whole event is a skipped no-op.
    expect(state).toBe(empty)
  })
})

describe('fog.fog-all re-arms room-revealed only', () => {
  const roomRevealed = trigger(
    { id: 'rr1', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [{ kind: 'show-text', text: 'lit', toPlayers: true }] },
    { roomId: 'room-1' },
  )
  const region = trigger(
    { id: 'er1', when: { kind: 'enter-region', zoneId: 'z2' }, actions: [{ kind: 'show-text', text: 'sprung', toPlayers: true }] },
    { shape: { kind: 'rect', x: 0, y: 0, width: 10, height: 10 } },
  )

  it('clears the room-revealed latch but leaves a sprung trap fired', () => {
    let explored: readonly string[] = ['room-1']
    const deps = makeDeps({
      prepOf: () => ({ triggers: [roomRevealed, region], notes: [] }),
      tokensOf: () => ({ t: { id: 't', x: 5, y: 5, ownerId: null } }),
      exploredOf: () => explored,
    })
    const mod = triggersModule(deps)

    let state = fireEvent(mod, empty, { sceneId: SCENE, source: { module: 'fog', action: 'region-set' } })
    expect(sceneOf(state).fired.rr1).toBe(1000)
    expect(sceneOf(state).fired.er1).toBe(1000) // the token was already standing in the region

    explored = [] // Fog all itself clears the fog's cleared ground
    state = fireEvent(mod, state, { sceneId: SCENE, source: { module: 'fog', action: 'fog-all' } })
    expect(sceneOf(state).fired.rr1).toBeUndefined()
    expect(sceneOf(state).fired.er1).toBe(1000) // untouched — sprung traps stay sprung
  })
})

describe('trap and ability-check prompts', () => {
  const trap = trigger(
    {
      id: 'trap1',
      when: { kind: 'enter-region', zoneId: 'z1' },
      actions: [{ kind: 'trap', text: 'Spikes!', save: { ability: 'dex', dc: 13 }, damage: '2d6' }],
    },
    { shape: { kind: 'circle', x: 0, y: 0, radius: 5 } },
  )
  const abilityCheck = trigger(
    { id: 'ac1', when: { kind: 'enter-region', zoneId: 'z2' }, actions: [{ kind: 'ability-check', ability: 'wis', dc: 10, text: 'Notice the runes' }] },
    { shape: { kind: 'circle', x: 100, y: 100, radius: 5 } },
  )

  function rollQueue(results: RollResult[]) {
    let i = 0
    return (formula: string) => results[i++] ?? { formula, rolls: [0], modifier: 0, total: 0, breakdown: '0' }
  }

  it('an owned token creates a prompt targeting its owner; success needs no damage roll', () => {
    const deps = makeDeps({
      prepOf: () => ({ triggers: [trap], notes: [] }),
      tokensOf: () => ({ tok1: { id: 'tok1', x: 0, y: 0, ownerId: 'p-1' } }),
      rollFn: rollQueue([{ formula: '1d20', rolls: [14], modifier: 0, total: 14, breakdown: '14' }]),
    })
    const mod = triggersModule(deps)
    let state = fireEvent(mod, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    const prompt = sceneOf(state).prompts[0]
    expect(prompt).toMatchObject({ kind: 'trap', targetIdentityId: 'p-1', tokenId: 'tok1', ability: 'dex', dc: 13, damage: '2d6' })

    const { next, error } = run(mod, state, P1, 'roll-prompt', { promptId: prompt.id })
    expect(error).toBeNull()
    expect(sceneOf(next).prompts).toHaveLength(0)
    const line = sceneOf(next).log.at(-1)!
    expect(line.forIdentityId).toBe('p-1')
    expect(line.toPlayers).toBe(false)
    expect(line.text).toBe("Borin's DEX save: 14 vs DC 13, success (1d20: 14)")
    expect(line.detail).toEqual({ save: { formula: '1d20', rolls: [14], modifier: 0, total: 14, breakdown: '14' }, success: true, dc: 13, prompt: 'trap', ability: 'dex' })
  })

  /** The trap fired at p-1's token, with the real roller behind it. */
  function trapFor(rollFn?: TriggerDeps['rollFn']) {
    const mod = triggersModule(
      makeDeps({
        prepOf: () => ({ triggers: [trap], notes: [] }),
        tokensOf: () => ({ tok1: { id: 'tok1', x: 0, y: 0, ownerId: 'p-1' } }),
        ...(rollFn ? { rollFn } : {}),
      }),
    )
    const state = fireEvent(mod, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    return { mod, state, prompt: sceneOf(state).prompts[0] }
  }

  it('rolls the save with the seat\'s bonus and advantage (D3)', () => {
    const asked: [string, unknown][] = []
    const { mod, state, prompt } = trapFor((formula, _rng, mode) => {
      asked.push([formula, mode])
      return { formula, rolls: [12], modifier: 3, total: 15, breakdown: '12 + 3', dropped: 4 }
    })
    const { next, error } = run(mod, state, P1, 'roll-prompt', { promptId: prompt.id, modifier: 3, adv: 'adv' })
    expect(error).toBeNull()
    expect(asked).toEqual([['1d20+3', 'adv']])
    const line = sceneOf(next).log.at(-1)!
    expect(line.text).toBe("Borin's DEX save: 15 vs DC 13, success (1d20+3: 12 + 3)")
    expect(line.detail).toMatchObject({ save: { total: 15, dropped: 4 }, success: true })
  })

  it('takes a finished total from the sheet, and still rolls trap damage on a fail (D3)', () => {
    const { mod, state, prompt } = trapFor((formula) => ({ formula, rolls: [3, 4], modifier: 0, total: 7, breakdown: '3 + 4' }))
    const { next, error } = run(mod, state, P1, 'roll-prompt', { promptId: prompt.id, total: 9, formula: '1d20+2', breakdown: 'd20 7 +2' })
    expect(error).toBeNull()
    const line = sceneOf(next).log.at(-1)!
    expect(line.text).toBe("Borin's DEX save: 9 vs DC 13, failure (1d20+2: d20 7 +2)")
    expect(line.detail).toMatchObject({ save: { total: 9 }, success: false, damage: { total: 7 } })
  })

  it('refuses a bonus or a total out of range, and a bad advantage', () => {
    const { mod, state, prompt } = trapFor()
    expect(run(mod, state, P1, 'roll-prompt', { promptId: prompt.id, modifier: 99 }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(mod, state, P1, 'roll-prompt', { promptId: prompt.id, modifier: 1.5 }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(mod, state, P1, 'roll-prompt', { promptId: prompt.id, total: 5000 }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(mod, state, P1, 'roll-prompt', { promptId: prompt.id, adv: 'lucky' }).error).toMatchObject({ code: 'invalid-command' })
  })

  it('failure also rolls the trap damage and logs it', () => {
    const deps = makeDeps({
      prepOf: () => ({ triggers: [trap], notes: [] }),
      tokensOf: () => ({ tok1: { id: 'tok1', x: 0, y: 0, ownerId: 'p-1' } }),
      rollFn: rollQueue([
        { formula: '1d20', rolls: [5], modifier: 0, total: 5, breakdown: '5' },
        { formula: '2d6', rolls: [3, 4], modifier: 0, total: 7, breakdown: '7' },
      ]),
    })
    const mod = triggersModule(deps)
    let state = fireEvent(mod, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    const prompt = sceneOf(state).prompts[0]
    const { next } = run(mod, state, P1, 'roll-prompt', { promptId: prompt.id })
    const line = sceneOf(next).log.at(-1)!
    expect(line.detail).toMatchObject({ success: false, damage: { total: 7 } })
    expect(line.text).toContain('failure')
  })

  it('an unclaimed token targets nobody, and the DM may roll it', () => {
    const deps = makeDeps({
      prepOf: () => ({ triggers: [abilityCheck], notes: [] }),
      tokensOf: () => ({ tok1: { id: 'tok1', x: 100, y: 100, ownerId: null } }),
      rollFn: rollQueue([{ formula: '1d20', rolls: [12], modifier: 0, total: 12, breakdown: '12' }]),
    })
    const mod = triggersModule(deps)
    let state = fireEvent(mod, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    const prompt = sceneOf(state).prompts[0]
    expect(prompt.targetIdentityId).toBeNull()

    // a player may not answer an unclaimed prompt
    expect(run(mod, state, P1, 'roll-prompt', { promptId: prompt.id }).error).toMatchObject({ code: 'unauthorized' })

    const { next, error } = run(mod, state, DM, 'roll-prompt', { promptId: prompt.id })
    expect(error).toBeNull()
    expect(sceneOf(next).log.at(-1)?.text).toContain('The DM')
  })

  it('a player cannot roll someone else\'s prompt', () => {
    const deps = makeDeps({
      prepOf: () => ({ triggers: [trap], notes: [] }),
      tokensOf: () => ({ tok1: { id: 'tok1', x: 0, y: 0, ownerId: 'p-1' } }),
      rollFn: rollQueue([{ formula: '1d20', rolls: [14], modifier: 0, total: 14, breakdown: '14' }]),
    })
    const mod = triggersModule(deps)
    const state = fireEvent(mod, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    const prompt = sceneOf(state).prompts[0]
    expect(run(mod, state, P2, 'roll-prompt', { promptId: prompt.id }).error).toMatchObject({ code: 'unauthorized' })
  })
})

describe('a malformed damage formula never crashes the module (F1)', () => {
  it('failed-save damage: the save outcome still lands, damage is skipped, DM sees why', () => {
    const badTrap = trigger(
      {
        id: 'trap-bad',
        when: { kind: 'enter-region', zoneId: 'z1' },
        actions: [{ kind: 'trap', text: 'Spikes!', save: { ability: 'dex', dc: 13 }, damage: 'nope' }],
      },
      { shape: { kind: 'circle', x: 0, y: 0, radius: 5 } },
    )
    const deps = makeDeps({
      prepOf: () => ({ triggers: [badTrap], notes: [] }),
      tokensOf: () => ({ tok1: { id: 'tok1', x: 0, y: 0, ownerId: 'p-1' } }),
      rollFn: (formula: string) => {
        if (formula === 'nope') throw new Error('malformed dice formula')
        return { formula, rolls: [5], modifier: 0, total: 5, breakdown: '5' } // fails DC 13
      },
    })
    const mod = triggersModule(deps)
    const state = fireEvent(mod, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    const prompt = sceneOf(state).prompts[0]

    const { next, error } = run(mod, state, P1, 'roll-prompt', { promptId: prompt.id })
    expect(error).toBeNull()
    const lines = sceneOf(next).log
    const outcome = lines.find((l) => l.kind === 'roll-outcome')!
    expect(outcome.detail).toMatchObject({ success: false })
    expect(outcome.detail).not.toHaveProperty('damage')
    const err = lines.find((l) => l.kind === 'error')!
    expect(err.toPlayers).toBe(false)
    expect(err.text).toContain('nope')
  })

  it('no-save immediate trap: still fires, damage is skipped, DM sees why', () => {
    const badTrap = trigger(
      { id: 'x', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [{ kind: 'trap', text: 'Boom', damage: 'nope' }] },
      { roomId: 'r1' },
    )
    const mod = triggersModule(
      makeDeps({
        prepOf: () => ({ triggers: [badTrap], notes: [] }),
        rollFn: (formula: string) => {
          if (formula === 'nope') throw new Error('malformed dice formula')
          return { formula, rolls: [1], modifier: 0, total: 1, breakdown: '1' }
        },
      }),
    )
    const { next, error } = run(mod, empty, DM, 'fire', { triggerId: 'x' })
    expect(error).toBeNull()
    expect(sceneOf(next).fired.x).toBe(1000)
    const err = sceneOf(next).log.find((l) => l.kind === 'error')!
    expect(err.toPlayers).toBe(false)
    expect(err.text).toContain('nope')
  })
})

describe('light fire-action (M5)', () => {
  it('names the light and narrates on/off, player-visible', () => {
    const t = trigger(
      { id: 'x', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [{ kind: 'light', lightId: 'l1', on: true }] },
      { roomId: 'r1', lightNames: { l1: 'Brazier' } },
    )
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    const { next, error } = run(mod, empty, DM, 'fire', { triggerId: 'x' })
    expect(error).toBeNull()
    const line = sceneOf(next).log.at(-1)!
    expect(line).toMatchObject({ text: 'Brazier lights', toPlayers: true })
    // M2 — the fire-action writes lightEdits now; lightOverrides is read-compat only.
    expect(sceneOf(next).lightEdits).toEqual({ l1: { visible: true } })
    expect(sceneOf(next).lightOverrides).toEqual({})
  })

  it('narrates turning a named light off', () => {
    const t = trigger(
      { id: 'x', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [{ kind: 'light', lightId: 'l1', on: false }] },
      { roomId: 'r1', lightNames: { l1: 'Brazier' } },
    )
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    const { next } = run(mod, empty, DM, 'fire', { triggerId: 'x' })
    expect(sceneOf(next).log.at(-1)).toMatchObject({ text: 'Brazier goes dark', toPlayers: true })
  })

  it('falls back to the nameless wording for a default auto-name (F1) — never a raw id', () => {
    // lightNames always resolves an entry for a light action against an existing light
    // (N1) — the resolver-impossible fixture here used to be `{ roomId: 'r1' }` with no
    // lightNames at all. A never-renamed light's real authored name is its auto-name,
    // 'Light 3', which is not authorship either, so it narrates nameless too.
    const t = trigger(
      { id: 'x', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [{ kind: 'light', lightId: 'l1', on: true }] },
      { roomId: 'r1', lightNames: { l1: 'Light 3' } },
    )
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    const { next } = run(mod, empty, DM, 'fire', { triggerId: 'x' })
    const line = sceneOf(next).log.at(-1)!
    expect(line.text).toBe('A light kindles')
    expect(line.text).not.toContain('l1')
    expect(line.text).not.toContain('Light 3')

    const off = trigger(
      { id: 'y', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [{ kind: 'light', lightId: 'l1', on: false }] },
      { roomId: 'r1', lightNames: { l1: 'Light 3' } },
    )
    const m2 = triggersModule(makeDeps({ prepOf: () => ({ triggers: [off], notes: [] }) }))
    const offResult = run(m2, empty, DM, 'fire', { triggerId: 'y' })
    expect(offResult.next.byScene[SCENE].log.at(-1)?.text).toBe('A light goes dark')
  })

  it('honours toPlayers on the light action (O1) — default on, explicit off keeps it DM-only', () => {
    const t = trigger(
      { id: 'x', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [{ kind: 'light', lightId: 'l1', on: true, toPlayers: false }] },
      { roomId: 'r1', lightNames: { l1: 'Brazier' } },
    )
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    const { next } = run(mod, empty, DM, 'fire', { triggerId: 'x' })
    // The DM-only line is followed by F28's 'Fired' line, since the DM's table toasts neither.
    expect(sceneOf(next).log.find((l) => l.kind === 'light')).toMatchObject({ text: 'Brazier lights', toPlayers: false })
  })
})

describe('inert and disabled triggers never fire', () => {
  const shape = { kind: 'circle' as const, x: 0, y: 0, radius: 5 }
  const tokens = () => ({ tok1: { id: 'tok1', x: 0, y: 0, ownerId: null } })

  it('an inert trigger is skipped', () => {
    const t = trigger({ id: 'x', when: { kind: 'enter-region', zoneId: 'z1' }, actions: [{ kind: 'show-text', text: 'x', toPlayers: true }] }, { shape, inert: 'zone missing' })
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }), tokensOf: tokens }))
    const state = fireEvent(mod, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    expect(sceneOf(state)?.fired.x).toBeUndefined()
  })

  it('def.enabled=false is skipped', () => {
    const t = trigger({ id: 'x', when: { kind: 'enter-region', zoneId: 'z1' }, enabled: false, actions: [{ kind: 'show-text', text: 'x', toPlayers: true }] }, { shape })
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }), tokensOf: tokens }))
    const state = fireEvent(mod, empty, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    expect(sceneOf(state)?.fired.x).toBeUndefined()
  })

  it('a runtime set-enabled(false) blocks it, and re-enabling lets it fire on the next edge', () => {
    const t = trigger({ id: 'x', when: { kind: 'enter-region', zoneId: 'z1' }, actions: [{ kind: 'show-text', text: 'x', toPlayers: true }] }, { shape })
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }), tokensOf: tokens }))

    let { next: state } = run(mod, empty, DM, 'set-enabled', { triggerId: 'x', enabled: false })
    state = fireEvent(mod, state, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    expect(sceneOf(state).fired.x).toBeUndefined()

    state = run(mod, state, DM, 'set-enabled', { triggerId: 'x', enabled: true }).next
    state = fireEvent(mod, state, { sceneId: SCENE, source: { module: 'tokens', action: 'move' } })
    expect(sceneOf(state).fired.x).toBe(1000)
  })
})

describe('redact', () => {
  const state: TriggersState = {
    byScene: {
      [SCENE]: {
        fired: { t1: 1 },
        armed: { t1: true },
        disabled: { t2: true },
        lightOverrides: { l1: true },
        lightEdits: { l1: { visible: true } },
        darkness: 0.4,
        prompts: [
          { id: 'pr1', triggerId: 't1', kind: 'trap', targetIdentityId: 'p-1', text: 'a', at: 1 },
          { id: 'pr2', triggerId: 't1', kind: 'trap', targetIdentityId: 'p-2', text: 'b', at: 1 },
        ],
        log: [
          { id: 'l1', at: 1, kind: 'environment', text: 'Dusk settles.', toPlayers: true },
          { id: 'l2', at: 2, kind: 'trap', text: 'p1 outcome', toPlayers: false, forIdentityId: 'p-1' },
          { id: 'l3', at: 3, kind: 'trap', text: 'dm only', toPlayers: false },
        ],
      },
    },
  }
  const mod = triggersModule(makeDeps())
  const redact = mod.redact!

  it('leaves the DM view untouched, object identity included', () => {
    expect(redact(state, DM)).toBe(state)
  })

  it('gives a player only their own prompts and log lines, keeping shared world state', () => {
    const seen = redact(state, P1).byScene[SCENE]
    expect(seen.prompts.map((p) => p.id)).toEqual(['pr1'])
    // The time-of-day line, stored before lines could be sent, is held.
    expect(seen.log.map((l) => l.id)).toEqual(['l2'])
    expect(seen.fired).toEqual({})
    expect(seen.armed).toEqual({})
    expect(seen.disabled).toEqual({})
    expect(seen.lightOverrides).toEqual({ l1: true })
    expect(seen.lightEdits).toEqual({ l1: { visible: true } })
    expect(seen.darkness).toBe(0.4)
  })

  it('gives the players a held line once the DM sends it, at the time it was sent', () => {
    expect(run(mod, state, P1, 'share-line', { lineId: 'l1' }).error?.code).toBe('unauthorized')
    expect(run(mod, state, DM, 'share-line', { lineId: 'nope' }).error?.code).toBe('invalid-command')
    // Any other line goes to whom it is for as it is written: there is nothing to send.
    expect(run(mod, state, DM, 'share-line', { lineId: 'l3' }).error?.code).toBe('invalid-command')
    const { next } = run(mod, state, DM, 'share-line', { sceneId: SCENE, lineId: 'l1' })
    const at = sceneOf(next).log[0].sharedAt!
    expect(sceneOf(next).log[0]).toMatchObject({ id: 'l1', at: 1 })
    const seen = redact(next, P1)
    expect(seen.byScene[SCENE].log.map((l) => [l.id, l.at])).toEqual([['l1', at], ['l2', 2]])
    expect(redact(seen, P1)).toEqual(seen)
  })

  it('is idempotent', () => {
    const once = redact(state, P1)
    expect(redact(once, P1)).toEqual(once)
  })

  // The function rebuilds its answer key by key, so a field that is not copied is a field
  // players never receive — and the time of day is what the whole table is looking at.
  it('passes the world through to players — the time of day is not the DM’s secret', () => {
    const world = { time: 'dusk' as const }
    expect(redact({ ...state, world }, P1).world).toEqual(world)
  })
})

describe('set-world', () => {
  it('is dm-only, and needs a time', () => {
    const mod = triggersModule(makeDeps())
    expect(run(mod, empty, P1, 'set-world', { time: 'dusk' }).error?.code).toBe('unauthorized')
    expect(run(mod, empty, DM, 'set-world', {}).error?.code).toBe('invalid-command')
  })

  it('reads day until a DM says otherwise', () => {
    expect(worldOf(empty)).toEqual({ time: 'day' })
  })

  it('refuses a time outside the vocabulary', () => {
    const mod = triggersModule(makeDeps())
    expect(run(mod, empty, DM, 'set-world', { time: 'noon' }).error?.code).toBe('invalid-command')
  })

  it('narrates the time only when it changes', () => {
    const mod = triggersModule(makeDeps())
    let state = run(mod, empty, DM, 'set-world', { time: 'day' }).next
    expect(sceneOf(state)).toBeUndefined()
    state = run(mod, state, DM, 'set-world', { time: 'night' }).next
    expect(sceneOf(state).log.at(-1)).toMatchObject({ text: 'Night falls.', toPlayers: true })
    expect(worldOf(state).time).toBe('night')
  })
})

describe('set-darkness', () => {
  it('is dm-only, and needs a value', () => {
    const mod = triggersModule(makeDeps())
    expect(run(mod, empty, P1, 'set-darkness', { value: 0.5 }).error?.code).toBe('unauthorized')
    expect(run(mod, empty, DM, 'set-darkness', {}).error?.code).toBe('invalid-command')
  })

  it('refuses a value outside 0..1 or not a number', () => {
    const mod = triggersModule(makeDeps())
    expect(run(mod, empty, DM, 'set-darkness', { value: 1.5 }).error?.code).toBe('invalid-command')
    expect(run(mod, empty, DM, 'set-darkness', { value: -0.1 }).error?.code).toBe('invalid-command')
    expect(run(mod, empty, DM, 'set-darkness', { value: 'dark' }).error?.code).toBe('invalid-command')
  })

  it('sets the slider on the named scene and leaves the campaign time alone', () => {
    const mod = triggersModule(makeDeps())
    const { next } = run(mod, empty, DM, 'set-darkness', { sceneId: 'scene-2', value: 0.8 })
    expect(next.byScene['scene-2'].darkness).toBe(0.8)
    expect(next.byScene[SCENE]).toBeUndefined()
    expect(next.world).toBeUndefined()
  })

  it('writes to the active scene when no scene is named', () => {
    const mod = triggersModule(makeDeps())
    const { next } = run(mod, empty, DM, 'set-darkness', { value: 0.3 })
    expect(sceneOf(next).darkness).toBe(0.3)
  })

  it('hands the scene back to Auto on null', () => {
    const mod = triggersModule(makeDeps())
    let state = run(mod, empty, DM, 'set-darkness', { value: 0.9 }).next
    state = run(mod, state, DM, 'set-darkness', { value: null }).next
    expect(sceneOf(state).darkness).toBeUndefined()
    expect('darkness' in sceneOf(state)).toBe(false)
  })

  it('narrates a change to players, and only when it changes', () => {
    const mod = triggersModule(makeDeps())
    let state = run(mod, empty, DM, 'set-darkness', { value: 0.9 }).next
    expect(sceneOf(state).log).toHaveLength(1)
    expect(sceneOf(state).log[0]).toMatchObject({ kind: 'environment', toPlayers: true })
    state = run(mod, state, DM, 'set-darkness', { value: 0.9 }).next
    expect(sceneOf(state).log).toHaveLength(1)
  })

  it('ships the scene darkness to players', () => {
    const mod = triggersModule(makeDeps())
    const { next } = run(mod, empty, DM, 'set-darkness', { value: 0.6 })
    expect(mod.redact!(next, P1).byScene[SCENE].darkness).toBe(0.6)
  })
})

describe('set-environment is gone', () => {
  it('is not a command for any role', () => {
    const mod = triggersModule(makeDeps())
    expect(mod.commands['set-environment']).toBeUndefined()
    expect(run(mod, empty, DM, 'set-environment', { weather: 'storm' }).error?.code).toBe('invalid-command')
    expect(run(mod, empty, P1, 'set-environment', { weather: 'storm' }).error?.code).toBe('invalid-command')
  })
})

describe('old saved state is read as the new model', () => {
  it('reads a saved clock as the time of day it falls in', () => {
    const at = (clock: number) => worldOf({ byScene: {}, world: { clock } } as unknown as TriggersState).time
    expect(at(1050)).toBe('dusk')
    expect(at(920)).toBe('day')
    expect(at(720)).toBe('day')
    expect(at(60)).toBe('night')
  })

  it('prefers a stored time over a stored clock', () => {
    const state = { byScene: {}, world: { time: 'dawn', clock: 720 } } as unknown as TriggersState
    expect(worldOf(state)).toEqual({ time: 'dawn' })
  })

  it('ignores a saved night sky, clock speed, weather and campaign-wide darkness', () => {
    const state = {
      byScene: { [SCENE]: sceneTriggersOf(empty, SCENE) },
      world: { clock: 1050, nightSky: 'new-moon', timeSpeed: 'fast', weather: 'storm', darkness: 0.9 },
    } as unknown as TriggersState
    const world = worldOf(state)
    expect(world).toEqual({ time: 'dusk' })
    expect(sceneTriggersOf(state, SCENE).darkness).toBeUndefined()
  })

  it('reads a saved room mood as a place: lit outdoor, dim indoor, dark underground', () => {
    const scene = {
      ...sceneTriggersOf(empty, SCENE),
      roomEdits: { a: { mood: 'lit' }, b: { mood: 'dim' }, c: { mood: 'dark' }, d: { mood: 'dim', place: 'outdoor' } },
    } as unknown as ReturnType<typeof sceneTriggersOf>
    expect(roomEditsOf(scene)).toEqual({
      a: { place: 'outdoor' },
      b: { place: 'indoor' },
      c: { place: 'underground' },
      d: { place: 'outdoor' },
    })
  })
})

describe('caps', () => {
  it('caps the log at 200 entries, dropping the oldest', () => {
    const t = trigger({ id: 'x', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [{ kind: 'show-text', text: 'x', toPlayers: true }] }, { roomId: 'r1' })
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    let state = empty
    for (let i = 0; i < 250; i++) {
      state = run(mod, state, DM, 'fire', { triggerId: 'x' }).next
    }
    expect(sceneOf(state).log).toHaveLength(200)
  })

  it('caps open prompts at 20, dropping the oldest', () => {
    const t = trigger({
      id: 'x',
      when: { kind: 'room-revealed', zoneId: 'z1' },
      actions: [{ kind: 'ability-check', ability: 'wis', dc: 10, text: 'check' }],
    })
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    let state = empty
    for (let i = 0; i < 25; i++) {
      state = run(mod, state, DM, 'fire', { triggerId: 'x' }).next
    }
    expect(sceneOf(state).prompts).toHaveLength(20)
  })
})

describe('manual fire', () => {
  it('refuses an unknown trigger id and an inert one', () => {
    const t = trigger({ id: 'x', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [] }, { inert: 'broken' })
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    expect(run(mod, empty, DM, 'fire', { triggerId: 'x' }).error?.code).toBe('invalid-command')
    expect(run(mod, empty, DM, 'fire', { triggerId: 'nope' }).error?.code).toBe('invalid-command')
  })

  it('ignores enabled/disabled and once/fired — the override is unconditional', () => {
    const t = trigger(
      { id: 'x', when: { kind: 'room-revealed', zoneId: 'z1' }, once: true, enabled: false, actions: [{ kind: 'show-text', text: 'x', toPlayers: true }] },
    )
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    let state = run(mod, empty, DM, 'set-enabled', { triggerId: 'x', enabled: false }).next
    state = run(mod, state, DM, 'fire', { triggerId: 'x' }).next
    expect(sceneOf(state).log).toHaveLength(1)
    state = run(mod, state, DM, 'fire', { triggerId: 'x' }).next
    expect(sceneOf(state).log).toHaveLength(2) // once + already-fired do not block a manual fire
  })
})

describe('sound action', () => {
  const action = { kind: 'sound' as const, soundId: 'click', volume: 0.6, range: 8, throughWalls: true }

  it('writes one player-visible line carrying the cue at the trigger spot', () => {
    const t = trigger({ id: 's', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [action] }, { soundAt: { x: 4.5, y: 6.5, levelId: 'l2' } })
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    const state = run(mod, empty, DM, 'fire', { triggerId: 's' }).next
    const lines = sceneOf(state).log.filter((l) => l.kind === 'sound')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      triggerId: 's',
      text: '',
      toPlayers: true,
      sound: { soundId: 'click', volume: 0.6, x: 4.5, y: 6.5, levelId: 'l2', range: 8, throughWalls: true },
    })
    expect(mod.redact!(state, P1).byScene[SCENE].log.find((l) => l.kind === 'sound')?.sound).toEqual(lines[0].sound)
  })

  it('with no spot the cue is heard by the whole table', () => {
    const t = trigger({ id: 's', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [action] })
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    const state = run(mod, empty, DM, 'fire', { triggerId: 's' }).next
    expect(sceneOf(state).log.find((l) => l.kind === 'sound')?.sound).toEqual({ soundId: 'click', volume: 0.6 })
  })
})

describe('rearm', () => {
  it('refuses an unknown trigger id, and is a quiet no-op on one not fired', () => {
    const t = trigger({ id: 'x', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [] })
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    expect(run(mod, empty, DM, 'rearm', { triggerId: 'nope' }).error?.code).toBe('invalid-command')
    const quiet = run(mod, empty, DM, 'rearm', { triggerId: 'x' })
    expect(quiet.error).toBeNull()
    expect(quiet.next).toBe(empty)
  })

  it('lets a `once` trigger fire again on its condition, with the current action text', () => {
    let text = 'first'
    let x = 100 // outside
    const deps = makeDeps({
      prepOf: () => ({
        triggers: [
          trigger(
            { id: 'o1', when: { kind: 'enter-region', zoneId: 'z1' }, once: true, actions: [{ kind: 'show-text', text, toPlayers: true }] },
            { shape: { kind: 'circle', x: 0, y: 0, radius: 5 } },
          ),
        ],
        notes: [],
      }),
      tokensOf: () => ({ tok1: { id: 'tok1', x, y: 0, ownerId: null } }),
    })
    const mod = triggersModule(deps)
    const move = { sceneId: SCENE, source: { module: 'tokens', action: 'move' } }

    let state = run(mod, empty, DM, 'fire', { triggerId: 'o1' }).next
    expect(sceneOf(state).fired.o1).toBe(1000)
    x = 0
    state = fireEvent(mod, state, move)
    expect(sceneOf(state).log).toHaveLength(1) // `once` and fired: entering does nothing

    state = run(mod, state, DM, 'rearm', { triggerId: 'o1' }).next
    expect(sceneOf(state).fired.o1).toBeUndefined()

    text = 'republished' // the map changed under the scene
    x = 100
    state = fireEvent(mod, state, move)
    x = 0
    state = fireEvent(mod, state, move)
    expect(sceneOf(state).log.map((e) => e.text)).toEqual(['first', 'republished'])
    expect(sceneOf(state).fired.o1).toBe(1000)
  })
})

describe('set-light / reset-light (M2)', () => {
  it('shallow-merges a patch onto whatever the light already had', () => {
    const mod = triggersModule(makeDeps())
    let state = run(mod, empty, DM, 'set-light', { lightId: 'l1', patch: { radius: 6, color: '#ff0000' } }).next
    expect(sceneOf(state).lightEdits).toEqual({ l1: { radius: 6, color: '#ff0000' } })

    state = run(mod, state, DM, 'set-light', { lightId: 'l1', patch: { intensity: 0.5 } }).next
    expect(sceneOf(state).lightEdits).toEqual({ l1: { radius: 6, color: '#ff0000', intensity: 0.5 } })

    state = run(mod, state, DM, 'set-light', { lightId: 'l1', patch: { falloff: 'linear' } }).next
    expect(sceneOf(state).lightEdits.l1).toEqual({
      radius: 6,
      color: '#ff0000',
      intensity: 0.5,
      falloff: 'linear',
    })
  })

  it('reset-light drops the whole edit, not one field', () => {
    const mod = triggersModule(makeDeps())
    let state = run(mod, empty, DM, 'set-light', { lightId: 'l1', patch: { radius: 6, color: '#ff0000' } }).next
    state = run(mod, state, DM, 'reset-light', { lightId: 'l1' }).next
    expect(sceneOf(state).lightEdits).toEqual({})
  })

  it('reset-light on an id with no edit is a quiet no-op', () => {
    const mod = triggersModule(makeDeps())
    const { next, error } = run(mod, empty, DM, 'reset-light', { lightId: 'nope' })
    expect(error).toBeNull()
    expect(next).toBe(empty)
  })

  it('rejects a patch with no fields', () => {
    const mod = triggersModule(makeDeps())
    expect(run(mod, empty, DM, 'set-light', { lightId: 'l1', patch: {} }).error?.code).toBe('invalid-command')
  })

  it.each([
    ['radius <= 0', { radius: 0 }],
    ['negative radius', { radius: -1 }],
    ['non-finite radius', { radius: 'five' }],
    ['negative featherRadius', { featherRadius: -1 }],
    ['intensity below 0', { intensity: -0.1 }],
    ['intensity above 1', { intensity: 1.1 }],
    ['non-hex color word', { color: 'red' }],
    ['short hex color', { color: '#fff' }],
    ['a falloff curve nothing renders', { falloff: 'exponential' }],
    ['non-numeric position', { position: { x: 'nope', y: 0 } }],
  ] as const)('rejects %s', (_label, patch) => {
    const mod = triggersModule(makeDeps())
    expect(run(mod, empty, DM, 'set-light', { lightId: 'l1', patch }).error?.code).toBe('invalid-command')
  })

  it('accepts every field at once, all valid', () => {
    const mod = triggersModule(makeDeps())
    const patch = {
      visible: false,
      radius: 8,
      featherRadius: 3,
      intensity: 0.8,
      color: '#A0C4FF',
      falloff: 'quadratic',
      position: { x: 1, y: 2 },
    }
    const { next, error } = run(mod, empty, DM, 'set-light', { lightId: 'l1', patch })
    expect(error).toBeNull()
    expect(sceneOf(next).lightEdits.l1).toEqual(patch)
  })

  it('checks featherRadius <= radius against the merged edit, not just the one payload', () => {
    const mod = triggersModule(makeDeps())
    const state = run(mod, empty, DM, 'set-light', { lightId: 'l1', patch: { radius: 5 } }).next
    // featherRadius alone, compared against the radius a separate earlier patch set.
    expect(
      run(mod, state, DM, 'set-light', { lightId: 'l1', patch: { featherRadius: 6 } }).error?.code,
    ).toBe('invalid-command')
    expect(
      run(mod, state, DM, 'set-light', { lightId: 'l1', patch: { featherRadius: 5 } }).error,
    ).toBeNull()
  })
})

describe('lightEdits / lightOverrides read-compat (M2)', () => {
  const legacyScene = (over: Partial<TriggersState['byScene'][string]>) => ({
    byScene: {
      [SCENE]: {
        fired: {},
        armed: {},
        disabled: {},
        lightOverrides: {},
        lightEdits: {},
        prompts: [],
        log: [],
        ...over,
      },
    },
  })

  it('folds a pre-M2 lightOverrides row into lightEdits.visible on read', () => {
    const state = legacyScene({ lightOverrides: { l1: false, l2: true } })
    expect(sceneTriggersOf(state, SCENE).lightEdits).toEqual({
      l1: { visible: false },
      l2: { visible: true },
    })
  })

  it('a real lightEdits.visible wins over the stale override for the same id', () => {
    const state = legacyScene({
      lightOverrides: { l1: false },
      lightEdits: { l1: { visible: true, radius: 4 } },
    })
    expect(sceneTriggersOf(state, SCENE).lightEdits).toEqual({ l1: { visible: true, radius: 4 } })
  })

  it('an untouched scene has both, empty', () => {
    expect(sceneTriggersOf(empty, SCENE).lightEdits).toEqual({})
    expect(sceneTriggersOf(empty, SCENE).lightOverrides).toEqual({})
  })
})

describe('effectiveLight (M2)', () => {
  const light = {
    visible: true,
    radius: 5,
    featherRadius: 1,
    intensity: 1,
    color: '#fff',
    falloff: 'quadratic' as const,
    position: { x: 0, y: 0 },
  }

  it('returns the light untouched with no edit', () => {
    expect(effectiveLight(light, undefined)).toBe(light)
  })

  it('overlays only the fields the edit touches', () => {
    expect(effectiveLight(light, { radius: 9 })).toEqual({ ...light, radius: 9 })
    expect(effectiveLight(light, { falloff: 'linear' })).toEqual({ ...light, falloff: 'linear' })
  })

  it('overlays every field at once', () => {
    const edit = {
      visible: false,
      radius: 2,
      featherRadius: 1,
      intensity: 0.4,
      color: '#000',
      falloff: 'linear' as const,
      position: { x: 3, y: 3 },
    }
    expect(effectiveLight(light, edit)).toEqual(edit)
  })
})

describe('encounter action (prep v2)', () => {
  const rollTen = (formula: string): RollResult => ({ formula, rolls: [10], modifier: 0, total: 10, breakdown: '10' })

  const encTrigger = (
    action: Partial<Extract<TriggerDef['actions'][number], { kind: 'encounter' }>> = {},
    extra: Partial<ResolvedTrigger> = { spawnAt: { x: 10, y: 10 } },
  ) =>
    trigger(
      {
        id: 'enc1',
        when: { kind: 'enter-region', zoneId: 'z1' },
        actions: [
          {
            kind: 'encounter',
            name: 'Goblin ambush',
            spawn: true,
            seedInitiative: true,
            monsters: [
              { id: 'm1', name: 'Goblin', count: 3, hp: '2d6' },
              { id: 'm2', name: 'Warg', count: 1, size: 'large' },
            ],
            ...action,
          },
        ],
      },
      { shape: { kind: 'circle', x: 10, y: 10, radius: 5 }, ...extra },
    )

  it('manual fire hands applyEncounter a rolled, positioned roster and seeds with token ids', () => {
    const calls: EncounterEffects[] = []
    const deps = makeDeps({
      prepOf: () => ({ triggers: [encTrigger()], notes: [] }),
      rollFn: rollTen,
      applyEncounter: (e) => calls.push(e),
    })
    const mod = triggersModule(deps)
    const { next, error } = run(mod, empty, DM, 'fire', { triggerId: 'enc1' })

    expect(error).toBeNull()
    expect(calls).toHaveLength(1)
    const e = calls[0]
    expect(e.sceneId).toBe(SCENE)
    expect(e.name).toBe('Goblin ambush')
    expect(e.spawn.map((s) => s.name)).toEqual(['Goblin 1', 'Goblin 2', 'Goblin 3', 'Warg'])
    expect(e.spawn[0]).toMatchObject({ x: 10, y: 10, size: 'medium' })
    expect(e.spawn[3].size).toBe('large')
    // Fan-out: four distinct cells around the anchor.
    expect(new Set(e.spawn.map((s) => `${s.x},${s.y}`)).size).toBe(4)
    // HP rolled per monster; the Warg authored none.
    expect(e.seed.map((s) => s.hp)).toEqual([10, 10, 10, undefined])
    // Table v2: the spawned token carries the same rolled pool, so it lands with `hp.max`.
    expect(e.spawn.map((s) => s.hp)).toEqual([10, 10, 10, undefined])
    // Every seed row names the token it walked in with.
    expect(e.seed.map((s) => s.tokenId)).toEqual(e.spawn.map((s) => s.id))
    // The log line is the DM's alone.
    const log = sceneOf(next)!.log
    const entry = log.find((l) => l.kind === 'encounter')
    expect(entry).toMatchObject({ toPlayers: false })
    expect(entry!.text).toContain('Goblin ambush')
  })

  it('spawn off seeds without token ids; a missing anchor places nothing', () => {
    const calls: EncounterEffects[] = []
    const deps = makeDeps({
      prepOf: () => ({ triggers: [encTrigger({ spawn: false })], notes: [] }),
      rollFn: rollTen,
      applyEncounter: (e) => calls.push(e),
    })
    run(triggersModule(deps), empty, DM, 'fire', { triggerId: 'enc1' })
    expect(calls[0].spawn).toEqual([])
    expect(calls[0].seed.every((s) => s.tokenId === undefined)).toBe(true)

    const noAnchor: EncounterEffects[] = []
    const deps2 = makeDeps({
      prepOf: () => ({ triggers: [encTrigger({}, { spawnAt: undefined })], notes: [] }),
      rollFn: rollTen,
      applyEncounter: (e) => noAnchor.push(e),
    })
    run(triggersModule(deps2), empty, DM, 'fire', { triggerId: 'enc1' })
    expect(noAnchor[0].spawn).toEqual([])
    expect(noAnchor[0].seed.length).toBe(4)
  })

  it('fires without an applyEncounter impl — the log line still lands', () => {
    const deps = makeDeps({
      prepOf: () => ({ triggers: [encTrigger()], notes: [] }),
      rollFn: rollTen,
    })
    const { next, error } = run(triggersModule(deps), empty, DM, 'fire', { triggerId: 'enc1' })
    expect(error).toBeNull()
    expect(sceneOf(next)!.log.some((l) => l.kind === 'encounter')).toBe(true)
  })
})

describe('reveal notes (prep v2)', () => {
  const NOTE = {
    id: 'n1',
    zoneId: 'z1',
    title: 'Kitchens',
    body: 'Smells of cabbage; the cook is a spy.',
    imageKeys: [],
    showOnReveal: true,
  }
  const move = { sceneId: SCENE, source: { module: 'tokens', action: 'move' } }

  it('pops once as a DM-only log line when the room reveals, and never twice', () => {
    const deps = makeDeps({
      prepOf: () => ({ triggers: [], notes: [{ note: NOTE, roomId: 'room-1' }] }),
      exploredOf: () => ['room-1'],
    })
    const mod = triggersModule(deps)
    const s1 = fireEvent(mod, empty, move)
    const log = sceneOf(s1)!.log
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ kind: 'note', toPlayers: false })
    expect(log[0].text).toContain('Kitchens')
    expect(log[0].text).toContain('cabbage')

    const s2 = fireEvent(mod, s1, move)
    expect(sceneOf(s2)!.log).toHaveLength(1)
  })

  it('fog.fog-all re-arms a popped note', () => {
    const deps = makeDeps({
      prepOf: () => ({ triggers: [], notes: [{ note: NOTE, roomId: 'room-1' }] }),
      exploredOf: () => ['room-1'],
    })
    const mod = triggersModule(deps)
    const popped = fireEvent(mod, empty, move)
    const reset = fireEvent(mod, popped, { sceneId: SCENE, source: { module: 'fog', action: 'fog-all' } })
    // The Fog all event both re-arms and (explored still lists the room) immediately re-pops.
    expect(sceneOf(reset)!.log.filter((l) => l.kind === 'note')).toHaveLength(2)
  })

  it('browse-only and inert notes never pop', () => {
    const deps = makeDeps({
      prepOf: () => ({
        triggers: [],
        notes: [
          { note: { ...NOTE, id: 'n2', showOnReveal: false } },
          { note: { ...NOTE, id: 'n3' }, inert: 'zone was deleted' },
        ],
      }),
      exploredOf: () => ['room-1'],
    })
    const state = fireEvent(triggersModule(deps), empty, move)
    expect(sceneOf(state)).toBeUndefined()
  })
})

describe('journal: share-note (snapshot semantics)', () => {
  let noteBody = 'The cook is a spy.'
  const NOTE = {
    id: 'n1',
    zoneId: 'z1',
    title: 'Kitchens',
    body: 'placeholder',
    imageKeys: ['img1'],
    showOnReveal: false,
  }
  // `prepOf` is a live closure over `noteBody` — the same shape the real server's resolver
  // has (fresh read every call, N1 in prepResolver.ts) — so a share that instead stored a
  // reference back to prep, rather than copying fields, would leak a later edit here too.
  const deps = () =>
    makeDeps({ prepOf: () => ({ triggers: [], notes: [{ note: { ...NOTE, body: noteBody } }] }) })

  it('snapshots title/body/imageKeys — a later note edit never rewrites the published entry', () => {
    const mod = triggersModule(deps())
    const { next, error } = run(mod, empty, DM, 'share-note', { sceneId: SCENE, noteId: 'n1' })
    expect(error).toBeNull()
    const entry = journalOf(next)[0]!
    expect(entry).toMatchObject({ title: 'Kitchens', body: 'The cook is a spy.', sourceNoteId: 'n1', sceneId: SCENE })
    expect(entry.imageKeys).toEqual(['img1'])
    expect(entry.imageKeys).not.toBe(NOTE.imageKeys) // copied, not aliased

    noteBody = 'Edited after sharing — the cook fled.'
    // No re-share happened: the published entry is untouched even though `prepOf` (the same
    // live-read seam the server itself uses) would now answer differently.
    expect(journalOf(next)[0]!.body).toBe('The cook is a spy.')
  })

  it('defaults kicker to lore, and records a DM-only share receipt', () => {
    const mod = triggersModule(deps())
    const { next } = run(mod, empty, DM, 'share-note', { sceneId: SCENE, noteId: 'n1' })
    const entry = journalOf(next)[0]!
    expect(entry.kicker).toBe('lore')
    expect(shareReceiptsOf(next)['n1']).toEqual({ at: 1000, journalEntryId: entry.id })
  })

  it('accepts an explicit kicker and rejects one outside the vocabulary', () => {
    const mod = triggersModule(deps())
    const ok = run(mod, empty, DM, 'share-note', { sceneId: SCENE, noteId: 'n1', kicker: 'person' })
    expect(journalOf(ok.next)[0]!.kicker).toBe('person')
    expect(run(mod, empty, DM, 'share-note', { sceneId: SCENE, noteId: 'n1', kicker: 'nope' }).error?.code).toBe(
      'invalid-command',
    )
  })

  it('refuses an unknown note id, and never touches the journal', () => {
    const mod = triggersModule(deps())
    const { next, error } = run(mod, empty, DM, 'share-note', { sceneId: SCENE, noteId: 'nope' })
    expect(error?.code).toBe('invalid-command')
    expect(next).toBe(empty)
  })
})

describe('journal: share-card', () => {
  it('publishes an on-the-fly text card, no images, defaulting kicker to lore', () => {
    const mod = triggersModule(makeDeps({ now: () => 42 }))
    const { next } = run(mod, empty, DM, 'share-card', { sceneId: SCENE, title: 'A Warning', body: 'The bridge is out.' })
    const entry = journalOf(next)[0]!
    expect(entry).toMatchObject({
      kicker: 'lore',
      title: 'A Warning',
      body: 'The bridge is out.',
      sceneId: SCENE,
      at: 42,
    })
    expect(entry.imageKeys).toBeUndefined()
    expect(entry.sourceNoteId).toBeUndefined()
  })

  it('accepts an explicit kicker', () => {
    const mod = triggersModule(makeDeps())
    const { next } = run(mod, empty, DM, 'share-card', { kicker: 'missive', title: 'T', body: 'B' })
    expect(journalOf(next)[0]!.kicker).toBe('missive')
  })

  it('rejects a blank title/body and a payload over the length cap', () => {
    const mod = triggersModule(makeDeps())
    expect(run(mod, empty, DM, 'share-card', { title: '', body: 'B' }).error?.code).toBe('invalid-command')
    expect(run(mod, empty, DM, 'share-card', { title: 'T', body: '' }).error?.code).toBe('invalid-command')
    expect(run(mod, empty, DM, 'share-card', { title: 'x'.repeat(121), body: 'B' }).error?.code).toBe(
      'invalid-command',
    )
    expect(run(mod, empty, DM, 'share-card', { title: 'T', body: 'x'.repeat(4001) }).error?.code).toBe(
      'invalid-command',
    )
  })
})

describe('journal: narration, scope and redaction', () => {
  it('narrates the share as player-visible show-text on the target scene log (toast-picker kind)', () => {
    const mod = triggersModule(makeDeps())
    const { next } = run(mod, empty, DM, 'share-card', { sceneId: SCENE, title: 'A Warning', body: 'x' })
    const line = sceneOf(next)!.log.find((l) => l.kind === 'show-text')
    expect(line).toBeDefined()
    expect(line!.toPlayers).toBe(true)
  })

  it('lives beside `world`, not inside byScene — a card is session state, not per-scene', () => {
    const mod = triggersModule(makeDeps())
    const { next } = run(mod, empty, DM, 'share-card', { sceneId: SCENE, title: 'A', body: 'B' })
    expect(next.journal).toHaveLength(1)
    const { next: onOtherScene } = run(mod, next, DM, 'share-card', { sceneId: 'scene-2', title: 'C', body: 'D' })
    // Both cards land in the one shared feed regardless of which scene published them.
    expect(journalOf(onOtherScene)).toHaveLength(2)
  })

  it('gives a player the journal but never the share receipts or the raw note', () => {
    const NOTE = { id: 'n1', zoneId: 'z1', title: 'Kitchens', body: 'A spy.', imageKeys: [], showOnReveal: false }
    const deps = makeDeps({ prepOf: () => ({ triggers: [], notes: [{ note: NOTE }] }) })
    const mod = triggersModule(deps)
    const shared = run(mod, empty, DM, 'share-note', { sceneId: SCENE, noteId: 'n1' }).next
    const seen = mod.redact!(shared, P1)
    expect(seen.journal).toEqual(shared.journal)
    expect(seen.shareReceipts).toBeUndefined()
  })

  it('caps the journal at 500 entries, dropping the oldest', () => {
    const mod = triggersModule(makeDeps())
    let state = empty
    for (let i = 0; i < 505; i++) {
      state = run(mod, state, DM, 'share-card', { sceneId: SCENE, title: `T${i}`, body: 'B' }).next
    }
    expect(journalOf(state)).toHaveLength(500)
    expect(journalOf(state)[0]!.title).toBe('T5')
  })
})

describe('room keys (prep v3)', () => {
  const KEY: RoomKey = {
    roomId: 'room-1',
    readAloud: 'Smoke hangs under a low ceiling.\nBones crunch underfoot.',
    notes: 'The chief hides behind the curtain.',
    treasure: '40 gp',
    traps: [],
    checks: [],
    encounter: { name: 'Hall guards', monsters: [{ id: 'm1', name: 'Goblin', count: 2, hp: '2d6' }] },
  }
  // A 4x3 room from (10,10) to (14,13): twelve cells, anchored by its west wall.
  const FACE: [number, number][] = [
    [10, 10],
    [14, 10],
    [14, 13],
    [10, 13],
  ]
  const resolvedKey = (over: Partial<ResolvedRoomKey> = {}): ResolvedRoomKey => ({
    key: KEY,
    label: '3 · Warren Hall',
    spawnAt: { x: 10.5, y: 11.5 },
    region: FACE,
    ...over,
  })
  const prepWith =
    (...rooms: ResolvedRoomKey[]) =>
    () => ({ triggers: [], notes: [], rooms })
  const rollTen = (formula: string): RollResult => ({ formula, rolls: [10], modifier: 0, total: 10, breakdown: '10' })
  const move = { sceneId: SCENE, source: { module: 'tokens', action: 'move' } }

  describe('share-card { roomId }', () => {
    it('snapshots the read-aloud under the room label, as a place card, with a receipt', () => {
      const mod = triggersModule(makeDeps({ prepOf: prepWith(resolvedKey()), now: () => 77 }))
      const { next, error } = run(mod, empty, DM, 'share-card', { sceneId: SCENE, roomId: 'room-1' })
      expect(error).toBeNull()
      const entry = journalOf(next)[0]!
      expect(entry).toMatchObject({
        kicker: 'place',
        title: '3 · Warren Hall',
        body: KEY.readAloud,
        sceneId: SCENE,
        sourceRoomId: 'room-1',
        at: 77,
      })
      expect(shareReceiptsOf(next)[roomShareKey('room-1')]).toEqual({ at: 77, journalEntryId: entry.id })
    })

    it('never carries the DM notes, treasure or encounter to a player', () => {
      const mod = triggersModule(makeDeps({ prepOf: prepWith(resolvedKey()) }))
      const { next } = run(mod, empty, DM, 'share-card', { roomId: 'room-1' })
      const wire = JSON.stringify(mod.redact!(next, P1))
      expect(wire).toContain('Smoke hangs')
      expect(wire).not.toContain('curtain')
      expect(wire).not.toContain('40 gp')
      expect(wire).not.toContain('Hall guards')
    })

    it('refuses a room with no key, or a key with no read-aloud', () => {
      const none = triggersModule(makeDeps({ prepOf: prepWith() }))
      expect(run(none, empty, DM, 'share-card', { roomId: 'room-1' }).error?.code).toBe('invalid-command')
      const silent = triggersModule(
        makeDeps({ prepOf: prepWith(resolvedKey({ key: { ...KEY, readAloud: '  ' } })) }),
      )
      expect(run(silent, empty, DM, 'share-card', { roomId: 'room-1' }).error?.code).toBe('invalid-command')
    })
  })

  describe('spawn-encounter { roomId }', () => {
    it('runs the key encounter through the encounter runner, every token inside the room face', () => {
      const calls: EncounterEffects[] = []
      const mod = triggersModule(
        makeDeps({ prepOf: prepWith(resolvedKey()), rollFn: rollTen, applyEncounter: (e) => calls.push(e) }),
      )
      const { next, error } = run(mod, empty, DM, 'spawn-encounter', { sceneId: SCENE, roomId: 'room-1' })
      expect(error).toBeNull()
      expect(calls).toHaveLength(1)
      const e = calls[0]
      expect(e.name).toBe('Hall guards')
      expect(e.spawn.map((s) => s.name)).toEqual(['Goblin 1', 'Goblin 2'])
      expect(e.spawn.map((s) => s.base)).toEqual(['Goblin', 'Goblin'])
      expect(e.spawn[0]).toMatchObject({ x: 10.5, y: 11.5 })
      for (const s of e.spawn) {
        expect(s.x).toBeGreaterThan(10)
        expect(s.x).toBeLessThan(14)
        expect(s.y).toBeGreaterThan(10)
        expect(s.y).toBeLessThan(13)
      }
      expect(new Set(e.spawn.map((s) => `${s.x},${s.y}`)).size).toBe(2)
      expect(e.seed.map((s) => s.tokenId)).toEqual(e.spawn.map((s) => s.id))
      expect(e.seed.map((s) => s.hp)).toEqual([10, 10])
      const scene = sceneOf(next)!
      expect(scene.fired[roomSpawnKey('room-1')]).toBe(1000)
      expect(scene.log.find((l) => l.kind === 'encounter')).toMatchObject({
        toPlayers: false,
        detail: { roomId: 'room-1', spawned: 2 },
      })
    })

    it('spawns on the level of the room, and names none when the room has none', () => {
      const calls: EncounterEffects[] = []
      const upstairs = triggersModule(
        makeDeps({
          prepOf: prepWith(resolvedKey({ spawnAt: { x: 10.5, y: 11.5, levelId: 'second-floor' } })),
          applyEncounter: (e) => calls.push(e),
        }),
      )
      run(upstairs, empty, DM, 'spawn-encounter', { roomId: 'room-1' })
      expect(calls[0].levelId).toBe('second-floor')
      const plain = triggersModule(makeDeps({ prepOf: prepWith(resolvedKey()), applyEncounter: (e) => calls.push(e) }))
      run(plain, empty, DM, 'spawn-encounter', { roomId: 'room-1' })
      expect('levelId' in calls[1]).toBe(false)
    })

    it('numbers on from the tokens on the scene, hidden ones too, and the turn order carries the same names', () => {
      const calls: EncounterEffects[] = []
      const there = (...names: string[]) => () =>
        Object.fromEntries(names.map((name, i) => [`t${i}`, { id: `t${i}`, name, x: 0, y: 0, ownerId: null, hidden: i === 0 }]))
      const spawnWith = (count: number, tokensOf: TriggerDeps['tokensOf']) => {
        const key: RoomKey = { ...KEY, encounter: { name: '', monsters: [{ id: 'm1', name: 'Goblin', count }] } }
        const mod = triggersModule(makeDeps({ prepOf: prepWith(resolvedKey({ key })), tokensOf, applyEncounter: (e) => calls.push(e) }))
        run(mod, empty, DM, 'spawn-encounter', { roomId: 'room-1' })
        return calls.at(-1)!
      }
      const second = spawnWith(3, there('Goblin 3', 'Goblin 1', 'Warg'))
      expect(second.spawn.map((s) => s.name)).toEqual(['Goblin 4', 'Goblin 5', 'Goblin 6'])
      expect(second.seed.map((s) => s.name)).toEqual(['Goblin 4', 'Goblin 5', 'Goblin 6'])
      expect(spawnWith(1, there()).spawn.map((s) => s.name)).toEqual(['Goblin'])
      expect(spawnWith(1, there('Goblin')).spawn.map((s) => s.name)).toEqual(['Goblin 2'])
    })

    it('names a monster row the DM left blank, so every spawned token has a name', () => {
      const calls: EncounterEffects[] = []
      const blank = { ...KEY, encounter: { name: '', monsters: [{ id: 'm', name: '  ', count: 2 }, { id: 'n', name: '', count: 1 }] } }
      const mod = triggersModule(
        makeDeps({ prepOf: prepWith(resolvedKey({ key: blank })), applyEncounter: (e) => calls.push(e) }),
      )
      expect(run(mod, empty, DM, 'spawn-encounter', { roomId: 'room-1' }).error).toBeNull()
      expect(calls[0].spawn.map((s) => s.name)).toEqual(['Monster 1', 'Monster 2', 'Monster 3'])
    })

    it('never places a token outside a narrow room', () => {
      const calls: EncounterEffects[] = []
      const corridor: [number, number][] = [
        [0, 0],
        [8, 0],
        [8, 1],
        [0, 1],
      ]
      const swarm = { ...KEY, encounter: { name: 'Swarm', monsters: [{ id: 'm', name: 'Rat', count: 6 }] } }
      const mod = triggersModule(
        makeDeps({
          prepOf: prepWith(resolvedKey({ key: swarm, spawnAt: { x: 0.5, y: 0.5 }, region: corridor })),
          applyEncounter: (e) => calls.push(e),
        }),
      )
      run(mod, empty, DM, 'spawn-encounter', { roomId: 'room-1', seedInitiative: false })
      expect(calls[0].spawn).toHaveLength(6)
      expect(calls[0].spawn.every((s) => s.y === 0.5 && s.x > 0 && s.x < 8)).toBe(true)
      expect(new Set(calls[0].spawn.map((s) => s.x)).size).toBe(6)
      expect(calls[0].seed).toEqual([])
    })

    it('refuses a key with no encounter, an inert key, and an inert encounter', () => {
      const plain = triggersModule(
        makeDeps({ prepOf: prepWith(resolvedKey({ key: { ...KEY, encounter: undefined } })) }),
      )
      expect(run(plain, empty, DM, 'spawn-encounter', { roomId: 'room-1' }).error?.code).toBe('invalid-command')
      const gone = triggersModule(makeDeps({ prepOf: prepWith(resolvedKey({ inert: 'room was deleted' })) }))
      expect(run(gone, empty, DM, 'spawn-encounter', { roomId: 'room-1' }).error?.message).toContain(
        'room was deleted',
      )
      const broken = triggersModule(
        makeDeps({ prepOf: prepWith(resolvedKey({ encounterInert: 'malformed monster HP formula' })) }),
      )
      expect(run(broken, empty, DM, 'spawn-encounter', { roomId: 'room-1' }).error?.message).toContain('HP formula')
    })
  })

  describe('reveal pop', () => {
    it('pops once as a DM-only room-key line with a read-aloud preview, and never twice', () => {
      const mod = triggersModule(makeDeps({ prepOf: prepWith(resolvedKey()), exploredOf: () => ['room-1'] }))
      const s1 = fireEvent(mod, empty, move)
      const log = sceneOf(s1)!.log
      expect(log).toHaveLength(1)
      expect(log[0]).toMatchObject({ kind: 'room-key', toPlayers: false, detail: { roomId: 'room-1' } })
      expect(log[0].text).toBe('3 · Warren Hall — Smoke hangs under a low ceiling. Bones crunch underfoot.')
      expect(sceneOf(fireEvent(mod, s1, move))!.log).toHaveLength(1)
      // DM-only: a player's copy never holds the line.
      expect(mod.redact!(s1, P1).byScene[SCENE]!.log).toEqual([])
    })

    it('stays quiet for an unexplored room, a key without read-aloud, and an inert key', () => {
      const dark = triggersModule(makeDeps({ prepOf: prepWith(resolvedKey()), exploredOf: () => [] }))
      expect(sceneOf(fireEvent(dark, empty, move))).toBeUndefined()
      const silent = triggersModule(
        makeDeps({ prepOf: prepWith(resolvedKey({ key: { ...KEY, readAloud: '' } })), exploredOf: () => ['room-1'] }),
      )
      expect(sceneOf(fireEvent(silent, empty, move))).toBeUndefined()
      const inert = triggersModule(
        makeDeps({ prepOf: prepWith(resolvedKey({ inert: 'room was deleted' })), exploredOf: () => ['room-1'] }),
      )
      expect(sceneOf(fireEvent(inert, empty, move))).toBeUndefined()
    })

    it('fog.fog-all re-arms the pop', () => {
      const mod = triggersModule(makeDeps({ prepOf: prepWith(resolvedKey()), exploredOf: () => ['room-1'] }))
      const popped = fireEvent(mod, empty, move)
      const reset = fireEvent(mod, popped, { sceneId: SCENE, source: { module: 'fog', action: 'fog-all' } })
      expect(sceneOf(reset)!.log.filter((l) => l.kind === 'room-key')).toHaveLength(2)
    })

    it('trims a long read-aloud to a preview', () => {
      const long = { ...KEY, readAloud: 'word '.repeat(80) }
      const mod = triggersModule(
        makeDeps({ prepOf: prepWith(resolvedKey({ key: long })), exploredOf: () => ['room-1'] }),
      )
      const text = sceneOf(fireEvent(mod, empty, move))!.log[0].text
      expect(text.endsWith('…')).toBe(true)
      expect(text.length).toBeLessThan(200)
    })
  })
})

// ── The Lighting pass ────────────────────────────────────────────────────────

describe('set-lights-all', () => {
  const deps = makeDeps({ lightIdsOf: () => ['a', 'b'] })

  it('is dm-only', () => {
    expect(run(triggersModule(deps), empty, P1, 'set-lights-all', { on: false }).error).toMatchObject({
      code: 'unauthorized',
    })
  })

  it('writes visible into every placed light edit, keeping each edit’s other fields', () => {
    const mod = triggersModule(deps)
    let state = run(mod, empty, DM, 'set-light', { lightId: 'a', patch: { radius: 3 } }).next
    state = run(mod, state, DM, 'set-lights-all', { on: false }).next
    expect(sceneOf(state).lightEdits).toEqual({ a: { radius: 3, visible: false }, b: { visible: false } })
    state = run(mod, state, DM, 'set-lights-all', { on: true }).next
    expect(sceneOf(state).lightEdits.b).toEqual({ visible: true })
  })

  it('needs a boolean', () => {
    expect(run(triggersModule(deps), empty, DM, 'set-lights-all', { on: 'yes' }).error?.code).toBe('invalid-command')
  })
})

describe('set-lights', () => {
  const deps = makeDeps({ lightIdsOf: () => ['a', 'b', 'c'] })

  it('is dm-only', () => {
    expect(run(triggersModule(deps), empty, P1, 'set-lights', { ids: ['a'], on: false }).error).toMatchObject({
      code: 'unauthorized',
    })
  })

  it('switches the named lights only, keeping each edit’s other fields', () => {
    const mod = triggersModule(deps)
    let state = run(mod, empty, DM, 'set-light', { lightId: 'a', patch: { radius: 3 } }).next
    state = run(mod, state, DM, 'set-lights', { ids: ['a', 'b'], on: false }).next
    expect(sceneOf(state).lightEdits).toEqual({ a: { radius: 3, visible: false }, b: { visible: false } })
  })

  it('carries embers, and false puts a light back to full fire', () => {
    const mod = triggersModule(deps)
    let state = run(mod, empty, DM, 'set-lights', { ids: ['c'], on: true, embers: true }).next
    expect(sceneOf(state).lightEdits.c).toEqual({ visible: true, embers: true })
    // Off keeps the embers flag, so switching back on restores it.
    state = run(mod, state, DM, 'set-lights', { ids: ['c'], on: false }).next
    expect(sceneOf(state).lightEdits.c).toEqual({ visible: false, embers: true })
    state = run(mod, state, DM, 'set-lights', { ids: ['c'], on: true, embers: false }).next
    expect(sceneOf(state).lightEdits.c).toEqual({ visible: true, embers: false })
  })

  it('refuses the whole command for an id that is not a light of the scene', () => {
    const { error, next } = run(triggersModule(deps), empty, DM, 'set-lights', { ids: ['a', 'ghost'], on: false })
    expect(error?.code).toBe('invalid-command')
    expect(next).toBe(empty)
  })

  it('fails closed without the map`s light list: only lights that already carry an edit', () => {
    const mod = triggersModule(makeDeps())
    expect(run(mod, empty, DM, 'set-lights', { ids: ['a'], on: false }).error?.code).toBe('invalid-command')
    const state = run(mod, empty, DM, 'set-light', { lightId: 'a', patch: { radius: 3 } }).next
    expect(sceneOf(run(mod, state, DM, 'set-lights', { ids: ['a'], on: false }).next).lightEdits.a).toEqual({ radius: 3, visible: false })
  })

  it('needs a list of ids and a boolean', () => {
    const mod = triggersModule(deps)
    expect(run(mod, empty, DM, 'set-lights', { ids: 'a', on: false }).error?.code).toBe('invalid-command')
    expect(run(mod, empty, DM, 'set-lights', { ids: [], on: false }).error?.code).toBe('invalid-command')
    expect(run(mod, empty, DM, 'set-lights', { ids: ['a'], on: 'yes' }).error?.code).toBe('invalid-command')
  })
})

describe('effectiveLight with embers', () => {
  it('carries the embers flag over the authored light, and core’s shownLight draws it low', () => {
    const authored = { visible: true, radius: 9, featherRadius: 6, intensity: 1, color: '#ff8e3c', position: { x: 0, y: 0 } }
    const live = effectiveLight(authored, { embers: true })
    // The fields stay as authored: the child keeps them and the card reads them.
    expect(live).toMatchObject({ radius: 9, featherRadius: 6, intensity: 1, color: '#ff8e3c', embers: true })
    expect(shownLight(live)).toMatchObject({ radius: 3, featherRadius: 2, intensity: 0.6, color: '#d0451b' })
    expect(shownLight(effectiveLight(authored, { embers: true, visible: false }))).toMatchObject({ radius: 9 })
  })
})

describe('set-room', () => {
  it('pins a room’s place for the scene', () => {
    const mod = triggersModule(makeDeps())
    const { next } = run(mod, empty, DM, 'set-room', { roomId: 'r1', patch: { place: 'underground' } })
    expect(roomEditsOf(sceneOf(next))).toEqual({ r1: { place: 'underground' } })
  })

  it('hands it back to the map on null, leaving no empty edit behind', () => {
    const mod = triggersModule(makeDeps())
    let state = run(mod, empty, DM, 'set-room', { roomId: 'r1', patch: { place: 'indoor' } }).next
    state = run(mod, state, DM, 'set-room', { roomId: 'r1', patch: { place: null } }).next
    expect(roomEditsOf(sceneOf(state))).toEqual({})
  })

  it('refuses a place outside the vocabulary, and players', () => {
    const mod = triggersModule(makeDeps())
    expect(run(mod, empty, DM, 'set-room', { roomId: 'r1', patch: { place: 'gloomy' } }).error?.code).toBe(
      'invalid-command',
    )
    expect(run(mod, empty, P1, 'set-room', { roomId: 'r1', patch: { place: 'underground' } }).error?.code).toBe(
      'unauthorized',
    )
  })
})

describe('levels: the viewed level per seat', () => {
  const tokens = [{ ownerId: 'p-1', levelId: 'L2' }, { ownerId: 'p-2' }]

  it('a seat sees its token’s level, the DM their own pick, a pin beats the token', () => {
    const mod = triggersModule(makeDeps())
    let state = run(mod, empty, DM, 'set-dm-level', { levelId: 'L2' }).next
    expect(viewedLevel(sceneTriggersOf(state, SCENE), tokens, P1, 'L1')).toBe('L2')
    expect(viewedLevel(sceneTriggersOf(state, SCENE), tokens, P2, 'L1')).toBe('L1')
    expect(viewedLevel(sceneTriggersOf(state, SCENE), tokens, DM, 'L1')).toBe('L2')
    state = run(mod, state, DM, 'set-seat-level', { identity: 'p-2', levelId: 'L2' }).next
    expect(viewedLevel(sceneTriggersOf(state, SCENE), tokens, P2, 'L1')).toBe('L2')
  })

  it('unpins a seat on null, and keeps the DM’s own pick off the players’ wire', () => {
    const mod = triggersModule(makeDeps())
    let state = run(mod, empty, DM, 'set-seat-level', { identity: 'p-1', levelId: 'L3' }).next
    state = run(mod, state, DM, 'set-dm-level', { levelId: 'L2' }).next
    const wire = mod.redact!(state, P1).byScene[SCENE]
    expect(wire.seatLevel).toEqual({ 'p-1': 'L3' })
    expect(wire.dmLevelId).toBeUndefined()
    state = run(mod, state, DM, 'set-seat-level', { identity: 'p-1', levelId: null }).next
    expect(sceneTriggersOf(state, SCENE).seatLevel).toEqual({})
  })

  it('set-start-level records the level, DM only, and ships it to players', () => {
    const mod = triggersModule(makeDeps())
    const state = run(mod, empty, DM, 'set-start-level', { levelId: 'L2' }).next
    expect(sceneTriggersOf(state, SCENE).startLevelId).toBe('L2')
    expect(mod.redact!(state, P1).byScene[SCENE].startLevelId).toBe('L2')
    expect(run(mod, empty, P1, 'set-start-level', { levelId: 'L2' }).error?.code).toBe('unauthorized')
    expect(run(mod, empty, DM, 'set-start-level', {}).error?.code).toBe('invalid-command')
  })

  it('every seat without a pick of its own looks at the start level', () => {
    const mod = triggersModule(makeDeps())
    let state = run(mod, empty, DM, 'set-start-level', { levelId: 'L2' }).next
    const seen = (viewer: typeof DM) => viewedLevel(sceneTriggersOf(state, SCENE), tokens, viewer, 'L1')
    expect(seen(DM)).toBe('L2')
    expect(seen(P2)).toBe('L1') // owns a token with no level: it stands on Level 1, and so looks there
    expect(viewedLevel(sceneTriggersOf(state, SCENE), [], P1, 'L1')).toBe('L2') // owns nothing
    expect(seen(P1)).toBe('L2') // the token's own level
    state = run(mod, state, DM, 'set-dm-level', { levelId: 'L3' }).next
    expect(seen(DM)).toBe('L3')
    state = run(mod, state, DM, 'set-seat-level', { identity: 'p-2', levelId: 'L1' }).next
    expect(seen(P2)).toBe('L1')
  })
})

describe('redact: light edits for unexplored lights stay home', () => {
  const state: TriggersState = {
    byScene: {
      [SCENE]: {
        ...sceneTriggersOf(empty, SCENE),
        lightEdits: { seen: { visible: false }, unseen: { color: '#ff0000' } },
        roomEdits: { r1: { place: 'underground' } },
      },
    },
  }

  it('drops the edits of lights a player’s map does not hold, and ships room places whole', () => {
    const mod = triggersModule(makeDeps({ keptLightsOf: () => new Set(['seen']) }))
    const wire = mod.redact!(state, P1).byScene[SCENE]
    expect(wire.lightEdits).toEqual({ seen: { visible: false } })
    expect(wire.roomEdits).toEqual({ r1: { place: 'underground' } })
  })

  it('ships every edit when the server keeps every light (null), and the DM always gets all', () => {
    const mod = triggersModule(makeDeps({ keptLightsOf: () => null }))
    expect(Object.keys(mod.redact!(state, P1).byScene[SCENE].lightEdits)).toEqual(['seen', 'unseen'])
    const strict = triggersModule(makeDeps({ keptLightsOf: () => new Set() }))
    expect(strict.redact!(state, DM)).toBe(state)
  })
})

describe('set-light: the Lighting pass fields', () => {
  it('takes cone, animation, through walls, night only and darkness, validated', () => {
    const mod = triggersModule(makeDeps())
    const patch = {
      cone: { angle: 90, direction: 45 },
      animation: { kind: 'flicker', speed: 2 },
      throughWalls: true,
      nightOnly: { min: 0.5, max: 1 },
      darkness: true,
      darkvisionSees: true,
    }
    const { next, error } = run(mod, empty, DM, 'set-light', { lightId: 'l1', patch })
    expect(error).toBeNull()
    expect(sceneOf(next).lightEdits.l1).toEqual(patch)
    for (const wrong of [
      { cone: { angle: 5, direction: 0 } },
      { animation: { kind: 'strobe', speed: 1 } },
      { nightOnly: { min: 0.8, max: 0.2 } },
    ]) {
      expect(run(mod, empty, DM, 'set-light', { lightId: 'l1', patch: wrong }).error?.code).toBe('invalid-command')
    }
  })

  it('a light authored off at the table starts off, and a live toggle still turns it on', () => {
    const light = {
      visible: true,
      radius: 4,
      featherRadius: 2,
      intensity: 1,
      color: '#ffffff',
      position: { x: 0, y: 0 },
      tableOn: false,
    }
    expect(effectiveLight(light, undefined).visible).toBe(false)
    expect(effectiveLight(light, { visible: true }).visible).toBe(true)
  })
})

describe('set-lights-all leaves darkness sources alone', () => {
  it('does not switch a light the table made a darkness source', () => {
    const mod = triggersModule(makeDeps({ lightIdsOf: () => ['a', 'void'] }))
    let state = run(mod, empty, DM, 'set-light', { lightId: 'void', patch: { darkness: true, visible: false } }).next
    state = run(mod, state, DM, 'set-lights-all', { on: true }).next
    expect(sceneOf(state).lightEdits.void).toEqual({ darkness: true, visible: false })
    expect(sceneOf(state).lightEdits.a).toEqual({ visible: true })
  })
})

// Table fix pass F28, reproduced first: a trigger whose actions say nothing the DM's table
// toasts (no text, or player-hidden narration) fired with no sign at all.
describe('a trigger that fires with nothing to say (F28)', () => {
  it('leaves the DM a "Fired: name" line', () => {
    const t = trigger(
      { id: 'x', name: 'Lever', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [{ kind: 'show-text', text: '', toPlayers: false }] },
      { roomId: 'r1' },
    )
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    const { next, error } = run(mod, empty, DM, 'fire', { triggerId: 'x' })
    expect(error).toBeNull()
    expect(sceneOf(next).log.at(-1)).toMatchObject({ kind: 'fired', text: 'Fired: Lever', toPlayers: false })
  })

  it('stays quiet when the fire already narrates', () => {
    const t = trigger(
      { id: 'x', when: { kind: 'room-revealed', zoneId: 'z1' }, actions: [{ kind: 'show-text', text: 'The floor shakes', toPlayers: true }] },
      { roomId: 'r1' },
    )
    const mod = triggersModule(makeDeps({ prepOf: () => ({ triggers: [t], notes: [] }) }))
    const { next } = run(mod, empty, DM, 'fire', { triggerId: 'x' })
    expect(sceneOf(next).log.some((l) => l.kind === 'fired')).toBe(false)
  })
})
