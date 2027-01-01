import { describe, expect, it, vi } from 'vitest'

// D10's fog seam: the stub is mocked so the tests can pin *that it is called* on every
// place and move, which is the contract S3 will tighten. Everything else in validate.ts
// stays real. It is `occupyRefusal` rather than `canOccupy` because the refusal carries
// the cause now — `canOccupy` is a thin boolean over the same call.
const { canOccupySpy } = vi.hoisted(() => ({
  canOccupySpy: vi.fn(
    (_token: unknown, _pos: { x: number; y: number }, _state: unknown): string | null => null,
  ),
}))
vi.mock('./validate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./validate')>()),
  occupyRefusal: canOccupySpy,
}))

import { groundLevelId, onLevel } from '@dnd/core/src/shared/visionGate'
import type { Viewer } from '../contract'
import { viewedLevel, type SceneTriggers } from '../triggers/types'
import { tokensModule as buildTokens } from './module'
import { COPY_RINGS } from './names'
import { LEVEL_SPOT_FULL, NOT_YOUR_TURN, NO_LEVEL_SPOT, SOLID_GROUND, TOO_FAR } from './types'
import type { SceneVision, TableFlags, Token, TokenDef, TokensState } from './types'
import { buildWalkGrid, type WalkBlocker } from './walk'

const DM: Viewer = { role: 'dm', identityId: 'dm-1' }
const P1: Viewer = { role: 'player', identityId: 'p-1' }
const P2: Viewer = { role: 'player', identityId: 'p-2' }
const SCENE = 'scene-a'

/** The seats `assign` validates its identity against; every other row is indifferent to it. */
const ROSTER = [
  { identityId: 'dm-1', name: 'Ayla', role: 'dm' as const, connected: true },
  { identityId: 'p-1', name: 'Borin', role: 'player' as const, connected: true },
  { identityId: 'p-2', name: 'Cass', role: 'player' as const, connected: true },
]

/** No vision lookup wired: an unzoned map has no fog, which is every test but the last. */
const tokensModule = buildTokens()

const token = (over: Partial<Token> = {}): Token => ({
  id: 't1',
  name: 'Goblin',
  imageAssetId: null,
  size: 'medium',
  disposition: 'hostile',
  sight: null,
  light: null,
  defId: null,
  x: 1.5,
  y: 2.5,
  elevation: 0,
  z: 0,
  hidden: false,
  ownerId: null,
  ...over,
})

const stateWith = (...tokens: Token[]): TokensState => ({
  library: {},
  byScene: { [SCENE]: Object.fromEntries(tokens.map((t) => [t.id, t])) },
})

/** Mirrors ModuleRegistry.dispatch: `commands` gates the role before the handler runs. */
function run(
  state: TokensState,
  sender: Viewer,
  action: string,
  payload: unknown,
  activeSceneId: string | null = SCENE,
) {
  const roles = tokensModule.commands[action]
  if (!roles) return { error: { code: 'invalid-command' }, next: state }
  if (!roles.includes(sender.role)) return { error: { code: 'unauthorized' }, next: state }
  let next = state
  const error = tokensModule.handler(action, payload, {
    campaignId: 'c-1',
    sessionId: 's-1',
    activeSceneId,
    sender,
    players: ROSTER,
    state,
    setState: (s) => {
      next = s
    },
    broadcast: () => {},
  })
  return { error: error ?? null, next }
}

const only = (s: TokensState): Token => Object.values(s.byScene[SCENE])[0]

describe('authz matrix', () => {
  const dmOnly = [
    ['library-upsert', { name: 'Orc' }],
    ['library-delete', { id: 'd1' }],
    ['place', { name: 'Orc', x: 1, y: 1 }],
    ['hide', { id: 't1' }],
    ['delete', { id: 't1' }],
  ] as const

  it.each(dmOnly)('%s is dm-only', (action, payload) => {
    expect(run(stateWith(token()), P1, action, payload).error).toMatchObject({
      code: 'unauthorized',
    })
    // …and reaches the handler for a DM (may still fail validation, never authz)
    expect(run(stateWith(token()), DM, action, payload).error?.code).not.toBe('unauthorized')
  })

  it('claim is player-only — a DM cannot claim', () => {
    expect(run(stateWith(token()), DM, 'claim', { id: 't1' }).error).toMatchObject({
      code: 'unauthorized',
    })
  })

  it.each(['move', 'update'])('%s is open to both roles at the table', (action) => {
    expect(tokensModule.commands[action]).toEqual(['dm', 'player'])
  })

  it('rejects an unknown action and a non-object payload', () => {
    const state = stateWith(token())
    expect(tokensModule.handler('nope', {}, ctxOf(state))).toMatchObject({
      code: 'invalid-command',
    })
    expect(tokensModule.handler('move', 'not-an-object', ctxOf(state))).toMatchObject({
      code: 'invalid-command',
    })
  })

  function ctxOf(state: TokensState) {
    return {
      campaignId: 'c-1',
      sessionId: 's-1',
      activeSceneId: SCENE,
      sender: DM,
      players: [],
      state,
      setState: () => {},
      broadcast: () => {},
    }
  }
})

describe('grid snap (D13)', () => {
  // odd widths (1, 3) land on cell centres, even widths (2, 4) on intersections,
  // tiny renders at 0.5 but snaps like a 1×1.
  const cases: Array<[Token['size'], number, number]> = [
    ['tiny', 3.2, 3.5],
    ['small', 3.2, 3.5],
    ['medium', 3.9, 3.5],
    ['huge', 3.2, 3.5],
    ['large', 3.2, 3],
    ['large', 3.7, 4],
    ['gargantuan', 3.2, 3],
    ['medium', -0.2, -0.5],
    ['large', -0.4, -0],
  ]

  it.each(cases)('places a %s at %f on %f', (size, input, expected) => {
    const { next } = run({ library: {}, byScene: {} }, DM, 'place', {
      name: 'X',
      size,
      x: input,
      y: input,
    })
    expect(only(next).x).toBe(expected)
    expect(only(next).y).toBe(expected)
  })

  it('re-snaps when a size change flips parity', () => {
    const { next } = run(stateWith(token({ x: 1.5, y: 2.5 })), DM, 'update', {
      id: 't1',
      size: 'large',
    })
    expect(only(next)).toMatchObject({ size: 'large', x: 2, y: 3 })
  })
})

describe('place', () => {
  it('copies the def and records provenance', () => {
    const state: TokensState = {
      library: {
        d1: {
          id: 'd1',
          name: 'Orc',
          imageAssetId: 'a1',
          size: 'large',
          disposition: 'hostile',
          sight: null,
          light: null,
        },
      },
      byScene: {},
    }
    const { next } = run(state, DM, 'place', { defId: 'd1', x: 4.4, y: 4.4 })
    expect(only(next)).toMatchObject({
      defId: 'd1',
      name: 'Orc',
      imageAssetId: 'a1',
      size: 'large',
      x: 4,
      y: 4,
      hidden: false,
      ownerId: null,
    })
  })

  it('numbers a second and third token placed from the library, on from the highest on that scene', () => {
    const lib: TokensState = {
      library: { g: { id: 'g', name: 'Goblin', imageAssetId: null, size: 'medium', disposition: 'hostile', sight: null, light: null, kind: 'monster' } },
      byScene: {},
    }
    let state = lib
    for (const x of [1, 3, 5]) state = run(state, DM, 'place', { defId: 'g', x, y: 1 }).next
    const names = () => Object.values(state.byScene[SCENE]!).map((t) => t.name)
    expect(names()).toEqual(['Goblin', 'Goblin 2', 'Goblin 3'])
    state = { ...lib, byScene: { [SCENE]: { t1: token({ id: 't1', name: 'Goblin 6' }) } } }
    state = run(state, DM, 'place', { defId: 'g', x: 3, y: 1 }).next
    expect(names()).toEqual(['Goblin 6', 'Goblin 7'])
    // Another scene counts for itself.
    expect(Object.values(run(state, DM, 'place', { defId: 'g', sceneId: 'scene-b', x: 1, y: 1 }).next.byScene['scene-b']!)[0]!.name).toBe('Goblin')
  })

  it('rings each copy of a type in its own colour: the first keeps the type’s, a character its own', () => {
    const type = { imageAssetId: null, size: 'medium', sight: null, light: null, ring: '#aa0000' } as const
    let state: TokensState = {
      library: {
        g: { ...type, id: 'g', name: 'Goblin', disposition: 'hostile', kind: 'monster' },
        b: { ...type, id: 'b', name: 'Bram', disposition: 'friendly', kind: 'pc' },
      },
      byScene: { [SCENE]: { t1: token({ id: 't1', name: 'Bram' }) } },
    }
    for (const defId of ['g', 'g', 'g', 'b']) state = run(state, DM, 'place', { defId, x: 1, y: 1 }).next
    expect(Object.values(state.byScene[SCENE]!).slice(1).map((t) => t.ring)).toEqual(['#aa0000', COPY_RINGS[0], COPY_RINGS[1], '#aa0000'])
  })

  it('puts a character on a scene once, saying why not again, and never numbers it', () => {
    const lib: TokensState = {
      library: { b: { id: 'b', name: 'Bram', imageAssetId: null, size: 'medium', disposition: 'friendly', sight: null, light: null, kind: 'pc' } },
      byScene: { [SCENE]: { t1: token({ id: 't1', name: 'Bram' }) } },
    }
    const once = run(lib, DM, 'place', { defId: 'b', x: 3, y: 1 }).next
    expect(Object.values(once.byScene[SCENE]!).map((t) => t.name)).toEqual(['Bram', 'Bram'])
    const again = run(once, DM, 'place', { defId: 'b', x: 5, y: 1 })
    expect(again.error).toEqual({ code: 'invalid-command', message: 'Bram is already on the map' })
    expect(again.next).toBe(once)
    expect(run(once, DM, 'place', { defId: 'b', sceneId: 'scene-b', x: 5, y: 1 }).error).toBeNull()
  })

  it('accepts inline fields with no def', () => {
    const { next } = run({ library: {}, byScene: {} }, DM, 'place', {
      name: 'Wolf',
      disposition: 'neutral',
      x: 0,
      y: 0,
    })
    expect(only(next)).toMatchObject({ name: 'Wolf', defId: null, disposition: 'neutral' })
  })

  it('keeps the level the DM placed it on', () => {
    const { next } = run({ library: {}, byScene: {} }, DM, 'place', { name: 'Gob', x: 0, y: 0, levelId: 'upstairs' })
    expect(only(next).levelId).toBe('upstairs')
  })

  it('rejects an unknown defId, a nameless inline token, and non-finite coords', () => {
    const empty: TokensState = { library: {}, byScene: {} }
    expect(run(empty, DM, 'place', { defId: 'nope', x: 1, y: 1 }).error?.code).toBe('invalid-command')
    expect(run(empty, DM, 'place', { x: 1, y: 1 }).error?.code).toBe('invalid-command')
    expect(run(empty, DM, 'place', { name: 'X', x: Number.NaN, y: 1 }).error?.code).toBe(
      'invalid-command',
    )
    expect(run(empty, DM, 'place', { name: 'X'.repeat(61), x: 1, y: 1 }).error?.code).toBe(
      'invalid-command',
    )
  })

  it('falls back to the active scene, and refuses when there is neither', () => {
    const empty: TokensState = { library: {}, byScene: {} }
    expect(run(empty, DM, 'place', { name: 'X', x: 1, y: 1 }).next.byScene[SCENE]).toBeDefined()
    expect(
      run(empty, DM, 'place', { name: 'X', sceneId: 'scene-b', x: 1, y: 1 }).next.byScene['scene-b'],
    ).toBeDefined()
    expect(run(empty, DM, 'place', { name: 'X', x: 1, y: 1 }, null).error?.code).toBe(
      'invalid-command',
    )
  })
})

describe('move', () => {
  it('lets the owner move, and nobody else', () => {
    const mine = stateWith(token({ ownerId: 'p-1' }))
    expect(run(mine, P1, 'move', { id: 't1', x: 7.2, y: 7.2 }).error).toBeNull()
    expect(only(run(mine, P1, 'move', { id: 't1', x: 7.2, y: 7.2 }).next)).toMatchObject({
      x: 7.5,
      y: 7.5,
    })
    expect(run(mine, P2, 'move', { id: 't1', x: 7, y: 7 }).error).toMatchObject({
      code: 'unauthorized',
    })
    expect(run(stateWith(token()), P1, 'move', { id: 't1', x: 7, y: 7 }).error).toMatchObject({
      code: 'unauthorized',
    })
  })

  it('lets the DM move anything, including a claimed token', () => {
    expect(
      run(stateWith(token({ ownerId: 'p-1' })), DM, 'move', { id: 't1', x: 1, y: 1 }).error,
    ).toBeNull()
  })

  it('rejects unknown tokens, unknown scenes and non-finite coords', () => {
    const state = stateWith(token({ ownerId: 'p-1' }))
    expect(run(state, DM, 'move', { id: 'ghost', x: 1, y: 1 }).error?.code).toBe('invalid-command')
    expect(run(state, DM, 'move', { id: 't1', sceneId: 'nope', x: 1, y: 1 }).error?.code).toBe(
      'invalid-command',
    )
    expect(run(state, DM, 'move', { id: 't1', x: Number.POSITIVE_INFINITY, y: 1 }).error?.code).toBe(
      'invalid-command',
    )
    expect(run(state, DM, 'move', { id: 't1', x: '3', y: 1 }).error?.code).toBe('invalid-command')
  })
})

describe('move by one step (the walk keys)', () => {
  const mine = stateWith(token({ ownerId: 'p-1' }))

  it('goes one square on from where the token stands, each step from the last', () => {
    const one = run(mine, P1, 'move', { id: 't1', step: [1, -1] })
    expect(one.error).toBeNull()
    expect(only(one.next)).toMatchObject({ x: 2.5, y: 1.5 })
    expect(only(run(one.next, P1, 'move', { id: 't1', step: [1, 0] }).next)).toMatchObject({ x: 3.5, y: 1.5 })
  })

  it('says it is a step, which a plain move is not', () => {
    canOccupySpy.mockClear()
    run(mine, P1, 'move', { id: 't1', step: [0, 1] })
    run(mine, P1, 'move', { id: 't1', x: 1.5, y: 3.5 })
    expect(canOccupySpy.mock.calls.map((c: unknown[]) => [c[1], c[5]])).toEqual([
      [{ x: 1.5, y: 3.5 }, true],
      [{ x: 1.5, y: 3.5 }, false],
    ])
  })

  it('refuses a step of no squares or more than one, and another seat’s token', () => {
    for (const step of [[0, 0], [2, 0], [1], 'right', null]) {
      const { error, next } = run(mine, P1, 'move', { id: 't1', step })
      expect(error?.code).toBe('invalid-command')
      expect(next).toBe(mine)
    }
    expect(run(mine, P2, 'move', { id: 't1', step: [1, 0] }).error?.code).toBe('unauthorized')
  })
})

describe('canOccupy seam (D10)', () => {
  it('is consulted on every move', () => {
    canOccupySpy.mockClear()
    run(stateWith(token({ ownerId: 'p-1' })), P1, 'move', { id: 't1', x: 5.2, y: 6.2 })
    expect(canOccupySpy).toHaveBeenCalledTimes(1)
    // the snapped destination, not the raw pointer position
    expect(canOccupySpy.mock.calls[0][1]).toEqual({ x: 5.5, y: 6.5 })
  })

  it('is consulted on every place', () => {
    canOccupySpy.mockClear()
    run({ library: {}, byScene: {} }, DM, 'place', { name: 'X', x: 1, y: 1 })
    expect(canOccupySpy).toHaveBeenCalledTimes(1)
  })

  it('a refusal stops the move and leaves state alone', () => {
    canOccupySpy.mockReturnValueOnce('move-blocked: that space cannot be occupied')
    const state = stateWith(token({ ownerId: 'p-1' }))
    const { error, next } = run(state, P1, 'move', { id: 't1', x: 9, y: 9 })
    expect(error?.code).toBe('invalid-command')
    expect(next).toBe(state)
  })
})

describe('update', () => {
  it('lets the DM change any field', () => {
    const { next, error } = run(stateWith(token()), DM, 'update', {
      id: 't1',
      name: 'Boss',
      disposition: 'friendly',
      elevation: 10,
      z: 3,
    })
    expect(error).toBeNull()
    expect(only(next)).toMatchObject({ name: 'Boss', disposition: 'friendly', elevation: 10, z: 3 })
  })

  it('lets an owner rename their own token and nothing else', () => {
    const mine = stateWith(token({ ownerId: 'p-1' }))
    expect(only(run(mine, P1, 'update', { id: 't1', name: 'Rex' }).next).name).toBe('Rex')
    expect(run(mine, P1, 'update', { id: 't1', size: 'huge' }).error).toMatchObject({
      code: 'unauthorized',
    })
    expect(run(mine, P1, 'update', { id: 't1', name: 'Rex', z: 9 }).error).toMatchObject({
      code: 'unauthorized',
    })
    expect(run(mine, P2, 'update', { id: 't1', name: 'Rex' }).error).toMatchObject({
      code: 'unauthorized',
    })
  })

  it('caps the name and rejects an empty update', () => {
    const state = stateWith(token())
    expect(run(state, DM, 'update', { id: 't1', name: 'x'.repeat(61) }).error?.code).toBe(
      'invalid-command',
    )
    expect(run(state, DM, 'update', { id: 't1' }).error?.code).toBe('invalid-command')
  })

  // ── P4 §3 — sight and light on a placed instance ──────────────────────────

  const SIGHT = { range: 8, angle: 360, visionMode: 'darkvision' }
  const LIGHT = { dim: 4, bright: 2, color: '#ffbb66', angle: 360 }

  it('round-trips sight and light, and clears them with null', () => {
    const lit = run(stateWith(token()), DM, 'update', { id: 't1', sight: SIGHT, light: LIGHT })
    expect(lit.error).toBeNull()
    expect(only(lit.next)).toMatchObject({ sight: SIGHT, light: LIGHT })

    const blind = run(lit.next, DM, 'update', { id: 't1', sight: null, light: null })
    expect(blind.error).toBeNull()
    expect(only(blind.next)).toMatchObject({ sight: null, light: null })
  })

  it('runs the same validators `place` does — a bad payload is refused, not stored', () => {
    const state = stateWith(token())
    for (const payload of [
      { sight: { range: 8, angle: 360, visionMode: 'x-ray' } },
      { sight: { range: 'far', angle: 360, visionMode: 'normal' } },
      { light: { dim: 4, bright: 2, color: 'c'.repeat(33), angle: 360 } },
      { light: { dim: 4, bright: 2, angle: 360 } },
    ]) {
      const { error, next } = run(state, DM, 'update', { id: 't1', ...payload })
      expect(error, JSON.stringify(payload)).toMatchObject({ code: 'invalid-command' })
      expect(only(next).sight).toBeNull()
      expect(only(next).light).toBeNull()
    }
  })

  it('refuses a player sight or light EVEN ON THEIR OWN token (the whole access control)', () => {
    const mine = stateWith(token({ ownerId: 'p-1' }))
    expect(run(mine, P1, 'update', { id: 't1', sight: SIGHT }).error).toMatchObject({
      code: 'unauthorized',
    })
    expect(run(mine, P1, 'update', { id: 't1', light: LIGHT }).error).toMatchObject({
      code: 'unauthorized',
    })
    // …including the clearing form, which is a change to the field like any other.
    expect(run(mine, P1, 'update', { id: 't1', name: 'Rex', sight: null }).error).toMatchObject({
      code: 'unauthorized',
    })
    // …and nothing was written on the way to the refusal.
    expect(only(mine).sight).toBeNull()
  })

  // ── The Beyond20 sheet link ──────────────────────────────────────────────

  describe('sheet link', () => {
    const SHEET = {
      name: 'Thalia Brightwood',
      id: 'ddb-1',
      url: 'https://www.dndbeyond.com/characters/1',
      avatar: 'https://www.dndbeyond.com/avatar.png',
    }

    it('lets an owner set the sheet on their own token', () => {
      const mine = stateWith(token({ ownerId: 'p-1' }))
      const { next, error } = run(mine, P1, 'update', { id: 't1', sheet: SHEET })
      expect(error).toBeNull()
      expect(only(next).sheet).toEqual(SHEET)
    })

    it('refuses a player setting sheet on someone else’s token', () => {
      expect(
        run(stateWith(token()), P1, 'update', { id: 't1', sheet: SHEET }).error,
      ).toMatchObject({ code: 'unauthorized' })
    })

    it('drops junk optional fields but keeps a valid name', () => {
      const mine = stateWith(token({ ownerId: 'p-1' }))
      const { next, error } = run(mine, P1, 'update', {
        id: 't1',
        sheet: { name: 'Thalia', id: 'x'.repeat(41), url: 'http://insecure', avatar: 42 },
      })
      expect(error).toBeNull()
      expect(only(next).sheet).toEqual({ name: 'Thalia' })
    })

    it('host-locks url to dndbeyond.com — a link rendered under someone else’s name must not go anywhere else', () => {
      const mine = stateWith(token({ ownerId: 'p-1' }))
      for (const url of [
        'https://evil.example.com/characters/1',
        'https://dndbeyond.com.evil.example.com/x',
        'javascript:alert(1)',
        ' https://www.dndbeyond.com/x', // leading space — not the exact scheme prefix
      ]) {
        const { next, error } = run(mine, P1, 'update', { id: 't1', sheet: { name: 'Thalia', url } })
        expect(error, url).toBeNull()
        expect(only(next).sheet, url).toEqual({ name: 'Thalia' })
      }
      // Both the bare domain and the www. subdomain are accepted.
      for (const url of ['https://dndbeyond.com/characters/1', 'https://www.dndbeyond.com/characters/1']) {
        const { next, error } = run(mine, P1, 'update', { id: 't1', sheet: { name: 'Thalia', url } })
        expect(error, url).toBeNull()
        expect(only(next).sheet, url).toEqual({ name: 'Thalia', url })
      }
    })

    it('avatar stays on the plain-https check — it is stored, never rendered', () => {
      const mine = stateWith(token({ ownerId: 'p-1' }))
      const { next, error } = run(mine, P1, 'update', {
        id: 't1',
        sheet: { name: 'Thalia', avatar: 'https://media.dndbeyond.com/avatar.png' },
      })
      expect(error).toBeNull()
      expect(only(next).sheet).toEqual({ name: 'Thalia', avatar: 'https://media.dndbeyond.com/avatar.png' })
      // …but still needs an actual https:// scheme.
      const insecure = run(mine, P1, 'update', {
        id: 't1',
        sheet: { name: 'Thalia', avatar: 'javascript:alert(1)' },
      })
      expect(insecure.error).toBeNull()
      expect(only(insecure.next).sheet).toEqual({ name: 'Thalia' })
    })

    it('rejects a sheet with no usable name instead of storing a partial one', () => {
      const mine = stateWith(token({ ownerId: 'p-1' }))
      for (const sheet of ['not an object', { id: 'x' }, { name: '' }, { name: 'x'.repeat(61) }]) {
        expect(run(mine, P1, 'update', { id: 't1', sheet }).error?.code).toBe('invalid-command')
      }
      // …and nothing was written on the way to any of those refusals.
      expect(only(mine).sheet).toBeUndefined()
    })

    it('clears the binding with sheet: null, for the owner or the DM', () => {
      const linked = stateWith(token({ ownerId: 'p-1', sheet: SHEET }))
      expect(only(run(linked, P1, 'update', { id: 't1', sheet: null }).next).sheet).toBeUndefined()
      expect(only(run(linked, DM, 'update', { id: 't1', sheet: null }).next).sheet).toBeUndefined()
    })

    it('lets the DM set or clear the sheet on any token, owned or not', () => {
      const { next, error } = run(stateWith(token()), DM, 'update', { id: 't1', sheet: SHEET })
      expect(error).toBeNull()
      expect(only(next).sheet).toEqual(SHEET)
    })

    it('does not enforce first-sheet-sticks server-side — an owner may overwrite an existing link', () => {
      const linked = stateWith(token({ ownerId: 'p-1', sheet: SHEET }))
      const other = { name: 'Someone Else' }
      const { next, error } = run(linked, P1, 'update', { id: 't1', sheet: other })
      expect(error).toBeNull()
      expect(only(next).sheet).toEqual(other)
    })
  })
})

// ── P4 §4 — sight links ────────────────────────────────────────────────────

describe('set-sight-link', () => {
  const pair = () => stateWith(token({ id: 't1' }), token({ id: 't2' }), token({ id: 't3' }))
  const linksOf = (s: TokensState, id: string) => s.byScene[SCENE][id].sharesSightWith

  it('writes both ends of the edge in one state', () => {
    const { error, next } = run(pair(), DM, 'set-sight-link', {
      id: 't1',
      otherId: 't2',
      linked: true,
    })
    expect(error).toBeNull()
    expect(linksOf(next, 't1')).toEqual(['t2'])
    expect(linksOf(next, 't2')).toEqual(['t1'])
    // The third token is untouched: a link is an edge, not a group.
    expect(linksOf(next, 't3')).toBeUndefined()
  })

  it('unlinks both ends and leaves no empty array behind (absent ≡ no links)', () => {
    const linked = run(pair(), DM, 'set-sight-link', { id: 't1', otherId: 't2', linked: true }).next
    // Unlinked from the OTHER end, which only symmetric storage can answer.
    const { next } = run(linked, DM, 'set-sight-link', { id: 't2', otherId: 't1', linked: false })
    expect(linksOf(next, 't1')).toBeUndefined()
    expect(linksOf(next, 't2')).toBeUndefined()
  })

  it('is idempotent — linking twice is one edge', () => {
    const once = run(pair(), DM, 'set-sight-link', { id: 't1', otherId: 't2', linked: true }).next
    const twice = run(once, DM, 'set-sight-link', { id: 't1', otherId: 't2', linked: true }).next
    expect(linksOf(twice, 't1')).toEqual(['t2'])
  })

  it('refuses a self-link, an unknown other, and a missing subject', () => {
    for (const payload of [
      { id: 't1', otherId: 't1', linked: true },
      { id: 't1', otherId: 'nope', linked: true },
      { id: 'nope', otherId: 't1', linked: true },
      { id: 't1', otherId: 't2' },
    ]) {
      expect(run(pair(), DM, 'set-sight-link', payload).error, JSON.stringify(payload)).toMatchObject(
        { code: 'invalid-command' },
      )
    }
  })

  it('unlinks an id that is no longer on the scene — the ghost is the thing to clean up', () => {
    // Pre-existing data written before `delete` pruned its edges. Refusing this would leave a
    // dangling link with no way out of it; linking *to* a ghost is still nonsense.
    const haunted = stateWith(token({ id: 't1', sharesSightWith: ['gone'] }), token({ id: 't2' }))
    const { error, next } = run(haunted, DM, 'set-sight-link', {
      id: 't1',
      otherId: 'gone',
      linked: false,
    })
    expect(error).toBeNull()
    expect(linksOf(next, 't1')).toBeUndefined()
    expect(next.byScene[SCENE].gone).toBeUndefined()

    expect(
      run(haunted, DM, 'set-sight-link', { id: 't1', otherId: 'gone', linked: true }).error,
    ).toMatchObject({ code: 'invalid-command' })
  })

  it('is dm-only', () => {
    expect(
      run(pair(), P1, 'set-sight-link', { id: 't1', otherId: 't2', linked: true }).error,
    ).toMatchObject({ code: 'unauthorized' })
  })
})

describe('hide and delete', () => {
  it('hides and unhides explicitly', () => {
    const state = stateWith(token())
    expect(only(run(state, DM, 'hide', { id: 't1' }).next).hidden).toBe(true)
    expect(only(run(stateWith(token({ hidden: true })), DM, 'hide', { id: 't1', hidden: false }).next).hidden).toBe(false)
  })

  it('deletes the instance only', () => {
    const { next } = run(stateWith(token(), token({ id: 't2' })), DM, 'delete', { id: 't1' })
    expect(Object.keys(next.byScene[SCENE])).toEqual(['t2'])
  })

  it('takes its half of every sight link with it — no edge is left pointing at a ghost', () => {
    const state = stateWith(
      token({ id: 't1', sharesSightWith: ['t2', 't3'] }),
      token({ id: 't2', sharesSightWith: ['t1'] }),
      token({ id: 't3', sharesSightWith: ['t1', 't2'] }),
    )
    const { next } = run(state, DM, 'delete', { id: 't1' })
    const scene = next.byScene[SCENE]
    expect(Object.keys(scene).sort()).toEqual(['t2', 't3'])
    // The only edge t2 had was to the deleted token, so the key goes with it (absent ≡ none).
    expect(scene.t2.sharesSightWith).toBeUndefined()
    // …while an edge between two survivors is untouched.
    expect(scene.t3.sharesSightWith).toEqual(['t2'])
    expect(JSON.stringify(next)).not.toContain('t1')
  })
})

describe('claim', () => {
  it('claims an unowned, visible token', () => {
    const { next, error } = run(stateWith(token()), P1, 'claim', { id: 't1' })
    expect(error).toBeNull()
    expect(only(next).ownerId).toBe('p-1')
  })

  it('refuses a token that is already owned or hidden', () => {
    expect(run(stateWith(token({ ownerId: 'p-2' })), P1, 'claim', { id: 't1' }).error).toMatchObject(
      { code: 'unauthorized' },
    )
    // Hidden answers as nonexistent, not as unauthorized — no id confirmation.
    expect(run(stateWith(token({ hidden: true })), P1, 'claim', { id: 't1' }).error).toMatchObject({
      code: 'invalid-command',
    })
  })
})

describe('assign (the DM hands a token over)', () => {
  it('sets an owner, reassigns it, and clears it again', () => {
    const first = run(stateWith(token()), DM, 'assign', { id: 't1', identityId: 'p-1' })
    expect(first.error).toBeNull()
    expect(only(first.next).ownerId).toBe('p-1')

    // Reassignment is the DM overriding an existing owner — `claim` refuses this on purpose.
    const second = run(first.next, DM, 'assign', { id: 't1', identityId: 'p-2' })
    expect(second.error).toBeNull()
    expect(only(second.next).ownerId).toBe('p-2')

    const cleared = run(second.next, DM, 'assign', { id: 't1', identityId: null })
    expect(cleared.error).toBeNull()
    expect(only(cleared.next).ownerId).toBeNull()
  })

  it('is the DM’s alone — a player cannot hand themselves a token', () => {
    expect(run(stateWith(token()), P1, 'assign', { id: 't1', identityId: 'p-1' }).error).toMatchObject(
      { code: 'unauthorized' },
    )
  })

  it('refuses an identity nobody at this table holds, and a token that is not there', () => {
    for (const payload of [
      { id: 't1', identityId: 'p-9' },
      { id: 't1' },
      { id: 't-nope', identityId: 'p-1' },
    ]) {
      expect(run(stateWith(token()), DM, 'assign', payload).error).toMatchObject({
        code: 'invalid-command',
      })
    }
  })

  it('assigns a hidden token, which its new owner still does not receive', () => {
    const { next, error } = run(stateWith(token({ hidden: true })), DM, 'assign', {
      id: 't1',
      identityId: 'p-1',
    })
    expect(error).toBeNull()
    expect(only(next).ownerId).toBe('p-1')
    // Unchanged semantic: hidden beats own-token in `redact`, exactly as it does for a token
    // claimed and then hidden. Revealing it is the DM's second act.
    expect(tokensModule.redact!(next, P1).byScene[SCENE]).toEqual({})
  })
})

describe('hidden tokens and the command layer', () => {
  // The redactor already drops hidden tokens from player state; these pin that the command
  // layer agrees — a player who claimed a token before the DM hid it loses control of it.
  const hiddenOwned = () => stateWith(token({ hidden: true, ownerId: 'p-1' }))

  it('treats a hidden token as nonexistent for players, even its owner', () => {
    for (const [action, payload] of [
      ['move', { id: 't1', x: 3.5, y: 3.5 }],
      ['update', { id: 't1', name: 'Renamed' }],
    ] as const) {
      const { next, error } = run(hiddenOwned(), P1, action, payload)
      expect(error).toMatchObject({ code: 'invalid-command' })
      expect(next).toEqual(hiddenOwned())
    }
  })

  it('leaves the DM in full control of a hidden token', () => {
    expect(run(hiddenOwned(), DM, 'move', { id: 't1', x: 3.5, y: 3.5 }).error).toBeNull()
    expect(run(hiddenOwned(), DM, 'update', { id: 't1', name: 'Renamed' }).error).toBeNull()
  })
})

describe('library', () => {
  const upsert = (state: TokensState, payload: Record<string, unknown>) =>
    run(state, DM, 'library-upsert', payload).next

  it('mints an id on create and patches in place on re-upsert', () => {
    const created = upsert({ library: {}, byScene: {} }, { name: 'Orc', size: 'large' })
    const [id, def] = Object.entries(created.library)[0]
    expect(def).toMatchObject({ id, name: 'Orc', size: 'large', disposition: 'neutral' })

    const patched = upsert(created, { id, disposition: 'hostile' })
    expect(patched.library[id]).toMatchObject({ name: 'Orc', size: 'large', disposition: 'hostile' })
    expect(Object.keys(patched.library)).toHaveLength(1)
  })

  it('caps the name and validates the S3 schema fields', () => {
    const empty: TokensState = { library: {}, byScene: {} }
    expect(run(empty, DM, 'library-upsert', { name: 'x'.repeat(61) }).error?.code).toBe(
      'invalid-command',
    )
    expect(run(empty, DM, 'library-upsert', { name: 'x', sight: { range: 30 } }).error?.code).toBe(
      'invalid-command',
    )
    expect(
      run(empty, DM, 'library-upsert', {
        name: 'x',
        sight: { range: 30, angle: 360, visionMode: 'darkvision' },
      }).error,
    ).toBeNull()
  })

  it('deleting a def leaves placed instances intact', () => {
    const state: TokensState = {
      library: {
        d1: {
          id: 'd1',
          name: 'Orc',
          imageAssetId: null,
          size: 'medium',
          disposition: 'hostile',
          sight: null,
          light: null,
        },
      },
      byScene: { [SCENE]: { t1: token({ defId: 'd1' }) } },
    }
    const { next, error } = run(state, DM, 'library-delete', { id: 'd1' })
    expect(error).toBeNull()
    expect(next.library).toEqual({})
    expect(only(next)).toMatchObject({ id: 't1', defId: 'd1', name: 'Goblin' })
    expect(run(state, DM, 'library-delete', { id: 'ghost' }).error?.code).toBe('invalid-command')
  })
})

describe('library edits propagate to placed tokens (issue #94 finding 4)', () => {
  const baseState: TokensState = {
    library: {
      d1: { id: 'd1', name: 'Orc', imageAssetId: null, size: 'medium', disposition: 'hostile', sight: null, light: null },
      d2: { id: 'd2', name: 'Wolf', imageAssetId: null, size: 'medium', disposition: 'hostile', sight: null, light: null },
    },
    byScene: {
      [SCENE]: {
        t1: token({ id: 't1', defId: 'd1', name: 'Orc grunt', x: 3.5, y: 3.5, ownerId: 'p-1' }),
        t2: token({ id: 't2', defId: 'd2', name: 'Lone wolf', x: 5.5, y: 5.5 }),
      },
      'scene-b': {
        t3: token({ id: 't3', defId: 'd1', name: 'Orc scout', x: 1.5, y: 1.5, sharesSightWith: ['t4'] }),
      },
    },
  }

  it('carries a sight edit onto every placed instance, across scenes', () => {
    const { next, error } = run(baseState, DM, 'library-upsert', {
      id: 'd1',
      sight: { range: 60, angle: 360, visionMode: 'darkvision' },
    })
    expect(error).toBeNull()
    const want = { range: 60, angle: 360, visionMode: 'darkvision' as const }
    expect(next.byScene[SCENE].t1.sight).toEqual(want)
    expect(next.byScene['scene-b'].t3.sight).toEqual(want)
    // Instance-only fields — position, owner, its own name, its sight links — are untouched.
    expect(next.byScene[SCENE].t1).toMatchObject({ x: 3.5, y: 3.5, ownerId: 'p-1', name: 'Orc grunt' })
    expect(next.byScene['scene-b'].t3.sharesSightWith).toEqual(['t4'])
  })

  it('carries only what the edit changed: what was set on one token stays set', () => {
    const own: Partial<Token> = {
      size: 'large',
      nameplate: 'always',
      showHp: 'all',
      ring: '#00ff00',
      imageAssetId: 'mine',
      light: { dim: 4, bright: 2, color: '#ffffff', angle: 360 },
    }
    const state: TokensState = { ...baseState, byScene: { [SCENE]: { t1: token({ id: 't1', defId: 'd1', ...own }) } } }
    // The form sends every field; only the armour class is new. The stored row predates `nameplate` and `showHp`.
    const { next } = run(state, DM, 'library-upsert', {
      id: 'd1',
      name: 'Orc',
      kind: 'npc',
      size: 'medium',
      imageAssetId: null,
      sight: null,
      light: null,
      nameplate: 'hover',
      showHp: 'dm',
      ac: 13,
    })
    expect(next.byScene[SCENE].t1).toMatchObject({ ...own, ac: 13 })
    const resized = run(next, DM, 'library-upsert', { id: 'd1', size: 'huge' }).next
    expect(resized.byScene[SCENE].t1).toMatchObject({ ...own, size: 'huge' })
  })

  it('leaves a token placed from a different def untouched', () => {
    const { next } = run(baseState, DM, 'library-upsert', { id: 'd1', size: 'large' })
    expect(next.byScene[SCENE].t2).toEqual(baseState.byScene[SCENE].t2)
  })

  it('a def created fresh (no base) touches nothing', () => {
    const { next } = run(baseState, DM, 'library-upsert', { name: 'Bandit' })
    expect(next.byScene).toBe(baseState.byScene)
  })

  it('an edit that drops pack art drops it from the placed copies too', () => {
    const withArt: TokensState = {
      library: {
        d3: {
          id: 'd3',
          name: 'Warg',
          imageAssetId: null,
          size: 'large',
          disposition: 'hostile',
          sight: null,
          light: null,
          packAsset: { packId: 'gg-monsters', assetId: 'warg' },
        },
      },
      byScene: {
        [SCENE]: {
          t4: token({ id: 't4', defId: 'd3', packAsset: { packId: 'gg-monsters', assetId: 'warg' } }),
        },
      },
    }
    // `packAsset: null` is parseDefFields' explicit-clear (omitting the field means "keep").
    const { next } = run(withArt, DM, 'library-upsert', { id: 'd3', name: 'Warg', packAsset: null })
    expect('packAsset' in next.byScene[SCENE].t4).toBe(false)
  })
})

describe('redact (D4)', () => {
  const state: TokensState = {
    library: { d1: { id: 'd1', name: 'Orc', imageAssetId: null, size: 'medium', disposition: 'hostile', sight: null, light: null } },
    byScene: {
      [SCENE]: { t1: token(), t2: token({ id: 't2', hidden: true, x: 99, y: 99 }) },
      'scene-b': { t3: token({ id: 't3', hidden: true }) },
    },
  }
  const redact = tokensModule.redact!

  it('leaves the DM view untouched, object identity included', () => {
    expect(redact(state, DM)).toBe(state)
  })

  it('drops hidden tokens whole for players, in every scene', () => {
    const seen = redact(state, P1)
    expect(Object.keys(seen.byScene[SCENE])).toEqual(['t1'])
    expect(Object.keys(seen.byScene['scene-b'])).toEqual([])
    // the position of a hidden token must not survive anywhere in the payload
    expect(JSON.stringify(seen)).not.toContain('99')
    expect(seen.library).toEqual(state.library)
  })

  it('is idempotent and does not mutate the source', () => {
    const once = redact(state, P1)
    expect(redact(once, P1)).toEqual(once)
    expect(Object.keys(state.byScene[SCENE])).toEqual(['t1', 't2'])
  })
})

describe('redact under fog (S3 D7)', () => {
  // Two rooms side by side; the lit one is known ground, the dark one is not.
  const vision: SceneVision = {
    roomAt: (x) => (x < 10 ? 'lit' : x < 20 ? 'dark' : null),
    known: (_levelId, x) => x < 10,
  }
  const fogged = buildTokens((sceneId) => (sceneId === SCENE ? vision : null))
  const redact = fogged.redact!

  const inLit = token({ id: 'lit1', x: 1.5, y: 1.5 })
  const inDark = token({ id: 'dark1', x: 15.5, y: 1.5 })
  const outside = token({ id: 'out1', x: 25.5, y: 1.5 })
  const mine = token({ id: 'mine1', x: 15.5, y: 9.5, ownerId: 'p-1' })
  const theirs = token({ id: 'theirs1', x: 15.5, y: 8.5, ownerId: 'p-2' })
  const state: TokensState = {
    library: {},
    byScene: {
      [SCENE]: Object.fromEntries(
        [inLit, inDark, outside, mine, theirs].map((t) => [t.id, t]),
      ),
      // A scene the lookup knows nothing about is a scene with no fog.
      'scene-b': { b1: token({ id: 'b1', x: 15.5, y: 1.5 }) },
    },
  }

  it('drops tokens on ground the party does not have, and unzoned ones with them', () => {
    const seen = redact(state, P1)
    expect(Object.keys(seen.byScene[SCENE]).sort()).toEqual(['lit1', 'mine1'])
    expect(Object.keys(seen.byScene['scene-b'])).toEqual(['b1'])
  })

  it('keeps your own claimed token in the dark (D7) but not another player\'s', () => {
    expect(Object.keys(redact(state, P1).byScene[SCENE])).toContain('mine1')
    expect(Object.keys(redact(state, P2).byScene[SCENE])).toContain('theirs1')
    expect(Object.keys(redact(state, P2).byScene[SCENE])).not.toContain('mine1')
  })

  it('still drops a hidden token standing in a visible room', () => {
    const withHidden: TokensState = {
      library: {},
      byScene: { [SCENE]: { h1: token({ id: 'h1', x: 1.5, y: 1.5, hidden: true, ownerId: 'p-1' }) } },
    }
    expect(redact(withHidden, P1).byScene[SCENE]).toEqual({})
  })

  it('leaves the DM view untouched, object identity included', () => {
    expect(redact(state, DM)).toBe(state)
  })
})

// The question is asked of the point a token stands on, so a room is no licence to see
// everything in it.

describe('redact by the point a token stands on', () => {
  /** A 10×10 box of known ground in the middle of one big room — everything else is that room too. */
  const inSweep = (x: number, y: number) => x >= 10 && x <= 20 && y >= 0 && y <= 10
  const vision: SceneVision = {
    roomAt: () => 'hall',
    known: (_levelId, x, y) => inSweep(x, y),
  }
  const seen = buildTokens((sceneId) => (sceneId === SCENE ? vision : null))
  const redact = seen.redact!

  const lit = token({ id: 'lit1', x: 15.5, y: 5.5 })
  const dark = token({ id: 'dark1', x: 1.5, y: 5.5 })
  const mine = token({ id: 'mine1', x: 1.5, y: 1.5, ownerId: 'p-1' })
  const hidden = token({ id: 'hid1', x: 15.5, y: 5.5, hidden: true })
  const state: TokensState = {
    library: {},
    byScene: { [SCENE]: Object.fromEntries([lit, dark, mine, hidden].map((t) => [t.id, t])) },
  }

  it('keeps a token on known ground and drops one off it, same room or not', () => {
    const view = redact(state, P1).byScene[SCENE]
    expect(Object.keys(view).sort()).toEqual(['lit1', 'mine1'])
    expect(JSON.stringify(redact(state, P1))).not.toContain('dark1')
  })

  it('keeps your own claimed token wherever it stands (D7)', () => {
    expect(vision.known(undefined, mine.x, mine.y)).toBe(false)
    expect(Object.keys(redact(state, P1).byScene[SCENE])).toContain('mine1')
    // …and only for its owner.
    expect(Object.keys(redact(state, P2).byScene[SCENE])).not.toContain('mine1')
  })

  it('still drops a hidden token standing in plain sight', () => {
    expect(Object.keys(redact(state, P1).byScene[SCENE])).not.toContain('hid1')
  })

  it('never names a dropped token through the surviving end of a sight link', () => {
    // The leak the token drop is for, one field over: `sharesSightWith` is a list of token
    // *ids*, so a party token linked to the hidden ambusher would carry its id — and its
    // count — into every frame the player receives.
    const linked: TokensState = {
      library: {},
      byScene: {
        [SCENE]: {
          mine1: { ...mine, sharesSightWith: ['hid1', 'lit1'] },
          lit1: { ...lit, sharesSightWith: ['mine1'] },
          hid1: { ...hidden, sharesSightWith: ['mine1'] },
          dark1: { ...dark, sharesSightWith: ['dark2'] },
          dark2: token({ id: 'dark2', x: 1.5, y: 6.5, sharesSightWith: ['dark1'] }),
        },
      },
    }
    const view = redact(linked, P1)
    expect(JSON.stringify(view)).not.toContain('hid1')
    expect(JSON.stringify(view)).not.toContain('dark2')
    // The link to a token that did survive is still there — this trims, it does not erase.
    expect(view.byScene[SCENE].mine1.sharesSightWith).toEqual(['lit1'])
    // Trimmed to nothing drops the key rather than shipping an empty array.
    expect('sharesSightWith' in view.byScene[SCENE].lit1).toBe(true)
    expect(redact(linked, P2).byScene[SCENE].lit1.sharesSightWith).toBeUndefined()
    // The DM's own view keeps every edge, and the source is untouched.
    expect(redact(linked, DM)).toBe(linked)
    expect(linked.byScene[SCENE].mine1.sharesSightWith).toEqual(['hid1', 'lit1'])
  })

  it('leaves the DM view untouched, object identity included', () => {
    expect(redact(state, DM)).toBe(state)
  })

})

describe('spawn (internal, prep v2 encounters)', () => {
  /** The server's own call site — direct handler invocation, the way dispatchInternal runs it. */
  const spawnInternal = (state: TokensState, payload: unknown) => internal(state, 'spawn', payload)
  function internal(state: TokensState, action: string, payload: unknown) {
    let next = state
    const error = tokensModule.handler(action, payload, {
      campaignId: 'c-1',
      sessionId: 's-1',
      activeSceneId: SCENE,
      sender: P1, // the cascade runs under whoever moved the token — must not matter
      players: ROSTER,
      state,
      setState: (s) => {
        next = s
      },
      broadcast: () => {},
    })
    return { error: error ?? null, next }
  }

  it('is not a wire command for any role', () => {
    for (const sender of [DM, P1]) {
      for (const action of ['spawn', 'reveal']) {
        expect(run(stateWith(), sender, action, { tokens: [] }).error).toMatchObject({ code: 'invalid-command' })
      }
    }
  })

  it('materializes hostile, unowned, hidden tokens with the caller-minted ids', () => {
    const { error, next } = spawnInternal(stateWith(), {
      sceneId: SCENE,
      tokens: [
        { id: 'etok1', name: 'Goblin 1', x: 3.2, y: 4.1 },
        { id: 'etok2', name: 'Warg', x: 5, y: 5, size: 'large', packAsset: { packId: 'gg-monsters', assetId: 'warg' } },
      ],
    })
    expect(error).toBeNull()
    const placed = next.byScene[SCENE]
    expect(Object.keys(placed)).toEqual(['etok1', 'etok2'])
    expect(placed.etok1).toMatchObject({
      name: 'Goblin 1',
      disposition: 'hostile',
      kind: 'monster',
      hidden: true,
      ownerId: null,
      defId: null,
      size: 'medium',
      // medium snaps to the cell centre
      x: 3.5,
      y: 4.5,
    })
    expect(placed.etok2.packAsset).toEqual({ packId: 'gg-monsters', assetId: 'warg' })
  })

  it('stands every token on the level it is given, and on none without one', () => {
    const tokens = [{ id: 'etok1', name: 'Goblin', x: 0, y: 0 }]
    const onLevel = spawnInternal(stateWith(), { sceneId: SCENE, levelId: 'upstairs', tokens })
    expect(onLevel.error).toBeNull()
    expect(onLevel.next.byScene[SCENE].etok1.levelId).toBe('upstairs')
    const bare = spawnInternal(stateWith(), { sceneId: SCENE, tokens })
    expect('levelId' in bare.next.byScene[SCENE].etok1).toBe(false)
  })

  it('clamps at the scene cap instead of refusing the cascade', () => {
    const full = stateWith(
      ...Array.from({ length: 500 }, (_, i) => token({ id: `t${i}`, x: i, y: 0 })),
    )
    const { error, next } = spawnInternal(full, {
      sceneId: SCENE,
      tokens: [{ id: 'etok1', name: 'Goblin', x: 0, y: 0 }],
    })
    expect(error).toBeNull()
    expect(next.byScene[SCENE].etok1).toBeUndefined()
  })

  const def = (over: Partial<TokenDef>): TokenDef => ({
    id: 'def', name: 'Ghoul', imageAssetId: 'pic', size: 'large', disposition: 'neutral', sight: null, light: null, kind: 'monster', ...over,
  })
  const withLibrary = (...defs: TokenDef[]): TokensState => ({ ...stateWith(), library: Object.fromEntries(defs.map((d) => [d.id, d])) })
  const ghoul = (over: object = {}) => ({ id: 'etok1', name: 'Ghoul 2', base: 'Ghoul', x: 4, y: 4, size: 'medium', ...over })

  it('a monster whose name is a type’s, in any case, is placed from it and stays the encounter’s', () => {
    const type = def({
      name: ' ghoul ', kind: 'npc', hp: { current: 3, max: 22 }, ac: 12, speed: 30, passive: 10, ring: '#aa0000',
      light: { dim: 4, bright: 2, color: '#ffffff', angle: 360 }, sight: { range: 12, angle: 360, visionMode: 'darkvision' },
      nameplate: 'always', showHp: 'all', ownerIdentityId: 'p-1', ownerName: 'Borin',
    })
    const { error, next } = spawnInternal(withLibrary(type), { sceneId: SCENE, tokens: [ghoul()] })
    expect(error).toBeNull()
    const placed = next.byScene[SCENE].etok1
    expect(placed).toMatchObject({
      name: 'Ghoul 2', defId: 'def', imageAssetId: 'pic', size: 'large', disposition: 'hostile', kind: 'monster', hidden: true, ownerId: null,
      // The whole pool, not what is left of the type's.
      hp: { current: 22, max: 22 },
      // The second of its name: that copy's ring, over the type's own.
      ac: 12, speed: 30, passive: 10, ring: COPY_RINGS[0], light: type.light, sight: type.sight, nameplate: 'always', showHp: 'all',
      // A large token snaps to a crossing.
      x: 4, y: 4,
    })
    expect('ownerIdentityId' in placed || 'ownerName' in placed).toBe(false)
  })

  it('rings numbered monsters as copies placed by hand are, and a lone one not at all', () => {
    const tokens = [1, 2, 3].map((n) => ghoul({ id: `etok${n}`, name: `Ghoul ${n}` }))
    const rings = (state: TokensState, spawned: object[]) =>
      Object.values(spawnInternal(state, { sceneId: SCENE, tokens: spawned }).next.byScene[SCENE]).map((t) => t.ring)
    expect(rings(withLibrary(def({ ring: '#aa0000' })), tokens)).toEqual(['#aa0000', COPY_RINGS[0], COPY_RINGS[1]])
    expect(rings(stateWith(), [...tokens, { id: 'warg', name: 'Warg', base: 'Warg', x: 1, y: 1 }])).toEqual([undefined, COPY_RINGS[0], COPY_RINGS[1], undefined])
  })

  it('the key’s own art and HP come before the type’s; the size is the type’s', () => {
    const { next } = spawnInternal(withLibrary(def({ hp: { current: 22, max: 22 }, packAsset: { packId: 'p', assetId: 'type' } })), {
      sceneId: SCENE,
      tokens: [ghoul({ hp: 9, packAsset: { packId: 'p', assetId: 'key' } }), ghoul({ id: 'etok2' })],
    })
    expect(next.byScene[SCENE].etok1).toMatchObject({ hp: { current: 9, max: 9 }, packAsset: { packId: 'p', assetId: 'key' }, imageAssetId: null, size: 'large' })
    expect(next.byScene[SCENE].etok2).toMatchObject({ hp: { current: 22, max: 22 }, packAsset: { packId: 'p', assetId: 'type' }, imageAssetId: 'pic' })
  })

  it('prefers a monster of the name, never takes a character, and is as before with no match', () => {
    const pc = def({ id: 'pc', kind: 'pc' })
    const both = spawnInternal(withLibrary(pc, def({ id: 'npc', kind: 'npc' }), def({ id: 'mon' })), { sceneId: SCENE, tokens: [ghoul()] })
    expect(both.next.byScene[SCENE].etok1.defId).toBe('mon')
    const none = spawnInternal(withLibrary(pc, def({ id: 'x', name: 'Ghoul King' })), { sceneId: SCENE, tokens: [ghoul()] })
    expect(none.next.byScene[SCENE].etok1).toMatchObject({ defId: null, imageAssetId: null, size: 'medium' })
    expect(none.next.byScene[SCENE].etok1.hp).toBeUndefined()
  })

  it('reveal shows the marked tokens it names and takes the mark off; the DM’s own Hide or Show takes it off too', () => {
    const spawned = spawnInternal(stateWith(token({ id: 'lurker', hidden: true })), {
      sceneId: SCENE,
      revealOnBegin: true,
      tokens: [ghoul(), ghoul({ id: 'etok2' }), ghoul({ id: 'etok3' })],
    }).next
    expect(spawned.byScene[SCENE].etok1).toMatchObject({ hidden: true, revealOnBegin: true })

    const byHand = run(spawned, DM, 'hide', { id: 'etok3', hidden: true }).next
    expect('revealOnBegin' in byHand.byScene[SCENE].etok3).toBe(false)
    const shown = internal(byHand, 'reveal', { ids: ['etok1', 'etok3', 'lurker'] }).next.byScene[SCENE]
    expect(Object.fromEntries(Object.values(shown).map((t) => [t.id, t.hidden]))).toEqual({ lurker: true, etok1: false, etok2: true, etok3: true })
    expect('revealOnBegin' in shown.etok1).toBe(false)
    expect(shown.etok2.revealOnBegin).toBe(true)
    // Nothing marked: nothing written.
    expect(internal(byHand, 'reveal', { ids: ['lurker'] }).next).toBe(byHand)
  })
})

describe('update: a picture over pack art', () => {
  it('a picture chosen for a token replaces its pack art; clearing or not naming one leaves it', () => {
    const state = stateWith(token({ packAsset: { packId: 'p', assetId: 'a' } }))
    const set = run(state, DM, 'update', { id: 't1', imageAssetId: 'pic' }).next.byScene[SCENE].t1
    expect(set.imageAssetId).toBe('pic')
    expect('packAsset' in set).toBe(false)
    expect(run(state, DM, 'update', { id: 't1', imageAssetId: null, ring: 'none' }).next.byScene[SCENE].t1.packAsset).toEqual({ packId: 'p', assetId: 'a' })
  })
})

// ── Levels (the Lighting pass) ───────────────────────────────────────────────

describe('bring', () => {
  const AREA = { x0: 4, y0: 4, x1: 6, y1: 6, levelId: 'L2' }
  /** The table on a map whose Level 1 is L1, with ground where `ground` says. */
  const bringOn = (state: TokensState, payload: unknown, ground: (x: number, y: number) => boolean = () => true) => {
    const module = buildTokens(() => ({
      roomAt: () => null,
      known: () => true,
      levelOf: (levelId) => (levelId === 'L2' ? 'L2' : 'L1'),
      walkRefusal: (_t, to) => (ground(to.x, to.y) ? null : `${SOLID_GROUND}: that space cannot be occupied`),
    }))
    const setState = vi.fn()
    const error =
      module.handler('bring', payload, {
        campaignId: 'c-1',
        sessionId: 's-1',
        activeSceneId: SCENE,
        sender: DM,
        players: ROSTER,
        state,
        setState,
        broadcast: () => {},
      }) ?? null
    expect(setState.mock.calls.length).toBe(error ? 0 : 1)
    const next = (setState.mock.calls[0]?.[0] ?? state) as TokensState
    return { error, at: (id: string) => next.byScene[SCENE][id] }
  }
  const spotted = (...tokens: Token[]): TokensState => ({ ...stateWith(...tokens), levelSpots: { [SCENE]: { L2: AREA } } })
  const pc = (id: string, over: Partial<Token> = {}) => token({ id, kind: 'pc', ...over })

  it('is dm-only', () => {
    expect(run(spotted(pc('a')), P1, 'bring', { levelId: 'L2' }).error).toMatchObject({ code: 'unauthorized' })
  })

  it('takes every PC with no targets, in one write, and leaves the monsters', () => {
    const { error, at } = bringOn(spotted(pc('a'), pc('b', { levelId: 'L1' }), token({ id: 'gob' })), { levelId: 'L2' })
    expect(error).toBeNull()
    expect(at('a')).toMatchObject({ x: 5.5, y: 5.5, levelId: 'L2' })
    expect(at('b')).toMatchObject({ levelId: 'L2' })
    expect([at('b').x, at('b').y]).not.toEqual([5.5, 5.5])
    expect(at('gob')).toEqual(token({ id: 'gob' }))
  })

  it('takes only the tokens named', () => {
    const { at } = bringOn(spotted(pc('a'), token({ id: 'gob' })), { levelId: 'L2', targets: ['gob'] })
    expect(at('gob')).toMatchObject({ x: 5.5, y: 5.5, levelId: 'L2' })
    expect(at('a').levelId).toBeUndefined()
    expect(bringOn(spotted(pc('a')), { levelId: 'L2', targets: ['nobody'] }).error).toMatchObject({ code: 'invalid-command' })
  })

  it('leaves one already standing in the spot where it is, and gives its cell to nobody', () => {
    const { at } = bringOn(spotted(pc('a'), pc('b', { x: 5.5, y: 5.5, levelId: 'L2' })), { levelId: 'L2' })
    expect(at('b')).toMatchObject({ x: 5.5, y: 5.5, levelId: 'L2' })
    expect([at('a').x, at('a').y]).not.toEqual([5.5, 5.5])
    // The same cell on another level is not the spot: it comes over.
    expect(bringOn(spotted(pc('c', { x: 4.5, y: 4.5 })), { levelId: 'L2' }).at('c')).toMatchObject({ x: 5.5, y: 5.5, levelId: 'L2' })
  })

  it('skips a cell taken on that level, never one taken on another; no level is Level 1', () => {
    const over = token({ id: 'gob', x: 5.5, y: 5.5 })
    expect(bringOn(spotted(pc('a'), over), { levelId: 'L2' }).at('a')).toMatchObject({ x: 5.5, y: 5.5 })
    const beside = bringOn(spotted(pc('a'), { ...over, levelId: 'L2' }), { levelId: 'L2' }).at('a')
    expect([beside.x, beside.y]).not.toEqual([5.5, 5.5])
    // Brought to Level 1, the token with no level is in the way.
    const low: TokensState = { ...stateWith(pc('a', { levelId: 'L2' }), over), partyStart: { [SCENE]: { ...AREA, levelId: 'L1' } } }
    const down = bringOn(low, { levelId: 'L1' }).at('a')
    expect(down.levelId).toBe('L1')
    expect([down.x, down.y]).not.toEqual([5.5, 5.5])
  })

  it('keeps every cell under a large token clear', () => {
    const { at } = bringOn(spotted(pc('big', { size: 'large' }), pc('a')), { levelId: 'L2' })
    expect(at('big')).toMatchObject({ x: 6, y: 6 })
    expect([5, 6]).not.toContain(at('a').y - 0.5)
  })

  it('refuses in plain words, changing nothing: no spot, not enough ground, nobody to bring', () => {
    expect(bringOn(stateWith(pc('a')), { levelId: 'L2' }).error?.message).toBe(
      `${NO_LEVEL_SPOT} L2: That level has no spot yet. Draw the level's spot first.`,
    )
    const one = bringOn(spotted(pc('a'), pc('b')), { levelId: 'L2' }, (x, y) => x === 4.5 && y === 4.5)
    expect(one.error?.message).toBe(`${LEVEL_SPOT_FULL} L2: There is not enough free ground on that level's spot.`)
    expect(bringOn(spotted(token()), { levelId: 'L2' }).error?.message).toBe('There is no character on this map to bring.')
  })
})

describe('set-token-level', () => {
  it('is dm-only, moves a token to a level and back to Level 1 (no level of its own) on null', () => {
    const state = stateWith(token())
    expect(run(state, P1, 'set-token-level', { tokenId: 't1', levelId: 'L2' }).error).toMatchObject({
      code: 'unauthorized',
    })
    const moved = run(state, DM, 'set-token-level', { tokenId: 't1', levelId: 'L2' })
    expect(moved.error).toBeNull()
    expect(only(moved.next).levelId).toBe('L2')
    const back = run(moved.next, DM, 'set-token-level', { tokenId: 't1', levelId: null })
    expect('levelId' in only(back.next)).toBe(false)
  })

  it('a seat is sent only the tokens on the level it is looking at, its own included', () => {
    const module = buildTokens(
      () => null,
      (_scene, viewer) => (viewer.identityId === 'p-1' ? (levelId) => (levelId ?? 'L1') === 'L2' : null),
    )
    const state = stateWith(
      token({ id: 'mine', ownerId: 'p-1', levelId: 'L2' }),
      token({ id: 'up', levelId: 'L2' }),
      token({ id: 'down' }),
    )
    expect(Object.keys(module.redact!(state, P1).byScene[SCENE]).sort()).toEqual(['mine', 'up'])
    // A seat with no level cut (one level, or the DM) is sent every token it may see.
    expect(Object.keys(module.redact!(state, P2).byScene[SCENE]).sort()).toEqual(['down', 'mine', 'up'])
  })

  it('counts a token with no level on Level 1, the last stored level, where a seat with no pick looks', () => {
    // The server's own level cut (`levelFilterOf`): levels stored top floor first.
    const map = { levels: [{ id: 'second-floor' }, { id: 'first-floor' }] }
    const state = stateWith(
      token({ id: 'pc', ownerId: 'p-1', kind: 'pc', levelId: 'first-floor' }),
      token({ id: 'gob' }),
      token({ id: 'upstairs', levelId: 'second-floor' }),
      token({ id: 'gone', levelId: 'demolished' }),
    )
    const module = buildTokens(
      () => null,
      (_scene, viewer) => {
        const viewed = viewedLevel({} as SceneTriggers, Object.values(state.byScene[SCENE]), viewer, groundLevelId(map))
        return (levelId) => onLevel(map, { levelId }, viewed)
      },
    )
    expect(Object.keys(module.redact!(state, P1).byScene[SCENE]).sort()).toEqual(['gob', 'gone', 'pc'])
    // A seat that owns nothing and has no pick looks at Level 1 as well.
    expect(Object.keys(module.redact!(state, P2).byScene[SCENE]).sort()).toEqual(['gob', 'gone', 'pc'])
  })
})

describe('redact on known ground (fog rework)', () => {
  // Cleared west of x = 10 on Level 1 (a token with no level), and everywhere on 'loft'.
  const vision: SceneVision = {
    roomAt: () => 'room',
    known: (levelId, x) => levelId === 'loft' || x < 10,
  }
  const redact = buildTokens((sceneId) => (sceneId === SCENE ? vision : null)).redact!
  const state: TokensState = {
    library: {},
    byScene: {
      [SCENE]: Object.fromEntries(
        [
          token({ id: 'cleared', x: 1.5, y: 1.5 }),
          token({ id: 'fogged', x: 15.5, y: 1.5 }),
          token({ id: 'upstairs', x: 15.5, y: 1.5, levelId: 'loft' }),
          token({ id: 'mine', x: 15.5, y: 9.5, ownerId: 'p-1' }),
          token({ id: 'hidden', x: 1.5, y: 2.5, hidden: true }),
        ].map((t) => [t.id, t]),
      ),
    },
  }

  it('sends a token on known ground of its own level, and a seat’s own token anywhere', () => {
    expect(Object.keys(redact(state, P1).byScene[SCENE]).sort()).toEqual(['cleared', 'mine', 'upstairs'])
  })
})

describe('the speed limit', () => {
  // Speed 10 at 5 ft a cell: two cells, four with a Dash. The scene is one open field.
  const mine = token({ id: 'mine', name: 'Bram', ownerId: 'p-1', x: 5.5, y: 5.5, speed: 10 })
  const ogre = token({ id: 'ogre', name: 'Ogre', x: 9.5, y: 9.5 })
  const begun = (over: Partial<Token> = {}): TokensState => ({
    ...stateWith({ ...mine, ...over }, ogre),
    turnStart: { [SCENE]: { tokenId: 'mine', x: 5.5, y: 5.5, spent: 0 } },
  })

  function limited({ on = true, turn = 'mine' as string | null, fight = true, order = ['mine', 'ogre'], blockers = [] as WalkBlocker[], known = (_i: number): boolean => true, walk = true } = {}) {
    const flags: TableFlags = { paused: false, movementLocked: false, started: true, playersMakePcs: true, lobbyShowsScene: false, speedLimit: on }
    const grid = buildWalkGrid({ minX: 0, minY: 0, maxX: 20, maxY: 20 }, () => true, blockers)
    const scene: SceneVision = {
      roomAt: () => null,
      known: () => true,
      ...(walk ? { walkGround: () => ({ grid, known, knownKey: 'k', cellFeet: 5 }) } : {}),
    }
    const module = buildTokens(() => scene, undefined, undefined, () => flags, () => (fight ? { turnTokenId: turn, tokenIds: new Set(order) } : null))
    const go = (state: TokensState, sender: Viewer, action: string, payload: unknown) => {
      let next = state
      const error = module.handler(action, payload, {
        campaignId: 'c-1', sessionId: 's-1', activeSceneId: SCENE, sender, players: ROSTER, state, broadcast: () => {},
        setState: (s) => void (next = s),
      })
      return { message: error?.message ?? null, next }
    }
    const step = (state: TokensState, x: number, y = 5.5, sender: Viewer = P1) => go(state, sender, 'move', { id: 'mine', x, y })
    return { go, step, redact: (state: TokensState, viewer: Viewer) => module.redact!(state, viewer) }
  }

  it('refuses a move off the token’s turn, and one past a Dash counted from the turn’s start', () => {
    expect(limited({ turn: 'ogre' }).step(begun(), 6.5).message).toBe(`${NOT_YOUR_TURN}: It is not Bram's turn.`)
    const t = limited()
    const four = t.step(begun(), 9.5)
    expect(four.message).toBeNull()
    expect(t.step(four.next, 10.5).message).toBe(`${TOO_FAR}: That is farther than Bram can move this turn.`)
    // Back past the start and out the other way: the steps already walked are not held against it.
    expect(t.step(four.next, 1.5).message).toBeNull()
    expect(t.step(begun({ speedOverride: 5 }), 8.5).message).toContain(TOO_FAR)
  })

  it('holds a walk key’s step to the turn and to the Dash', () => {
    const key = { id: 'mine', step: [1, 0] }
    expect(limited({ turn: 'ogre' }).go(begun(), P1, 'move', key).message).toBe(`${NOT_YOUR_TURN}: It is not Bram's turn.`)
    const t = limited()
    let state = begun()
    for (let i = 0; i < 4; i++) state = t.go(state, P1, 'move', key).next
    expect(state.byScene[SCENE].mine.x).toBe(9.5)
    expect(t.go(state, P1, 'move', key).message).toBe(`${TOO_FAR}: That is farther than Bram can move this turn.`)
  })

  it('lets a player go outside a fight, off the turn order, with the switch off, and where there is no walk grid', () => {
    for (const t of [limited({ fight: false }), limited({ order: ['ogre'], turn: 'ogre' }), limited({ on: false, turn: 'ogre' }), limited({ turn: 'ogre', walk: false })]) {
      expect(t.step(begun(), 19.5).message).toBeNull()
    }
  })

  it('never refuses the DM', () => {
    expect(limited({ turn: 'ogre' }).step(begun(), 19.5, 5.5, DM).message).toBeNull()
    expect(limited().step(begun(), 19.5, 5.5, DM).message).toBeNull()
  })

  it('a DM’s drag in the middle of a turn neither uses the movement nor gives any back', () => {
    const t = limited()
    const walked = t.step(begun(), 8.5).next // three of four spent
    // The drag arrives in steps, as a real one does.
    const dragged = t.step(t.step(walked, 12.5, 12.5, DM).next, 15.5, 15.5, DM).next
    expect(dragged.turnStart).toEqual({ [SCENE]: { tokenId: 'mine', x: 15.5, y: 15.5, spent: 3 } })
    expect(t.step(dragged, 16.5, 15.5).message).toBeNull()
    expect(t.step(dragged, 17.5, 15.5).message).toContain(TOO_FAR)
    // Another token's drag, and one that lands where it stood, leave the count alone.
    expect(t.go(walked, DM, 'move', { id: 'ogre', x: 1.5, y: 1.5 }).next.turnStart).toEqual(walked.turnStart)
    expect(t.go(walked, DM, 'gather', { targets: ['mine'], x: 12.5, y: 12.5 }).next.turnStart![SCENE].spent).toBe(3)
  })

  it('counts on from where the token stands when a door shuts behind it', () => {
    const wall: WalkBlocker[] = [
      { x1: 7, y1: 0, x2: 7, y2: 5, reach: 0.25 },
      { x1: 7, y1: 5, x2: 7, y2: 6, doorId: 'd1' },
      { x1: 7, y1: 6, x2: 7, y2: 20, reach: 0.25 },
    ]
    const t = limited({ blockers: wall })
    const through = begun({ x: 7.5 }) // two steps from its start, past the shut door
    expect(t.step(through, 9.5).message).toBeNull()
    expect(t.step(through, 10.5).message).toContain(TOO_FAR)
    expect(t.redact(through, P1).reach!.mine.near).toEqual([7, 5])
  })

  it('sends a player the reach of its own token and the DM that of the token whose turn it is', () => {
    const cells = (list: number[]) => list.length / 2
    const t = limited()
    const own = t.redact(begun(), P1)
    // Two steps each way is 5 by 5, a Dash 9 by 9 without them; the start is in the near zone.
    expect([cells(own.reach!.mine.near), cells(own.reach!.mine.far)]).toEqual([25, 81 - 25])
    expect(own.turnStart).toBeUndefined()
    expect(t.redact(begun(), P2).reach).toBeUndefined()
    expect(Object.keys(t.redact(begun(), DM).reach!)).toEqual(['mine'])

    // What is left shrinks only with a drag's `spent`; a walk keeps the same zones, the very same lists.
    const walked = t.redact(t.step(begun(), 7.5).next, P1).reach!.mine
    expect(walked.near).toBe(own.reach!.mine.near)

    // Off turn a look ahead from where it stands; the DM has the ogre's, which has no start kept.
    const off = limited({ turn: 'ogre' })
    expect(cells(off.redact(begun({ x: 6.5 }), P1).reach!.mine.near)).toBe(25)
    expect(off.redact(begun(), DM).reach).toBeUndefined()
    for (const none of [limited({ fight: false }), limited({ order: ['ogre'] }), limited({ walk: false })]) {
      expect(none.redact(begun(), P1).reach).toBeUndefined()
    }
  })

  it('keeps a player’s reach to ground the party has, and the DM’s to none of it', () => {
    const t = limited({ known: (i) => i % 20 < 7 })
    const xs = (list: number[]) => list.filter((_, i) => i % 2 === 0)
    expect(Math.max(...xs(t.redact(begun(), P1).reach!.mine.far), ...xs(t.redact(begun(), P1).reach!.mine.near))).toBe(6)
    expect(Math.max(...xs(t.redact(begun(), DM).reach!.mine.far))).toBe(9)
  })

  describe('what a path needs', () => {
    type Reach = NonNullable<TokensState['reach']>[string]
    const squares = (r: Reach): number[][] => {
      const flat = r.at ?? [...r.near, ...r.far]
      return Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]])
    }

    it('gives each square its feet from the turn’s start and the square it is reached from', () => {
      const reach = limited().redact(begun({ x: 7.5 }), P1).reach!.mine
      const at = squares(reach)
      expect([reach.speed, reach.cellFeet, reach.at]).toEqual([10, 5, undefined])
      expect([at.length, reach.feet.length, reach.from.length]).toEqual([81, 81, 81])
      // The first is the start, reached from itself; every other one a square, and its feet, nearer.
      expect([at[0], reach.feet[0], reach.from[0]]).toEqual([[5, 5], 0, 0])
      for (let i = 1; i < at.length; i++) {
        const j = reach.from[i]
        expect(reach.feet[i] - reach.feet[j]).toBe(5)
        expect(Math.max(Math.abs(at[i][0] - at[j][0]), Math.abs(at[i][1] - at[j][1]))).toBe(1)
        expect(reach.feet[i] <= 10).toBe(i < reach.near.length / 2)
      }
    })

    it('counts what was spent before the DM moved the token, and the scene’s own cell size', () => {
      const state = { ...begun(), turnStart: { [SCENE]: { tokenId: 'mine', x: 5.5, y: 5.5, spent: 3 } } }
      const { near, far, feet } = limited().redact(state, P1).reach!.mine
      expect([near.length, far.length / 2, feet[0], Math.max(...feet)]).toEqual([0, 9, 15, 20])
    })

    it('goes round a wall, never through it', () => {
      const wall: WalkBlocker[] = [{ x1: 7, y1: 0, x2: 7, y2: 7, reach: 0.25 }]
      const reach = limited({ blockers: wall }).redact(begun(), P1).reach!.mine
      const at = squares(reach)
      let i = at.findIndex(([x, y]) => x === 7 && y === 6)
      expect(reach.feet[i]).toBe(20)
      const walk = [at[i]]
      while (reach.from[i] !== i) walk.unshift(at[(i = reach.from[i])])
      expect(walk[0]).toEqual([5, 5])
      expect(walk.findIndex(([x]) => x === 7)).toBeGreaterThan(walk.findIndex(([, y]) => y === 7))
    })

    it('lists a large token’s own squares apart from the ground it covers, with the narrow ones it only passes', () => {
      const big = { size: 'large' as const, x: 6, y: 6 }
      const state = { ...begun(big), turnStart: { [SCENE]: { tokenId: 'mine', x: 6, y: 6, spent: 0 } } }
      const open = limited().redact(state, P1).reach!.mine
      expect([open.at!.length / 2, open.stands, squares(open)[0]]).toEqual([81, 81, [5, 5]])
      expect((open.near.length + open.far.length) / 2).toBe(100)

      // A gap one cell wide at y 5..6: the walk passes it, the token cannot stop in it.
      const gap: WalkBlocker[] = [
        { x1: 7, y1: 0, x2: 7, y2: 5, reach: 0.25 },
        { x1: 7, y1: 6, x2: 7, y2: 20, reach: 0.25 },
      ]
      const tight = limited({ blockers: gap }).redact({ ...begun({ ...big, speed: 20 }), turnStart: state.turnStart }, P1).reach!.mine
      const at = squares(tight)
      expect([tight.feet.length, tight.from.length]).toEqual([at.length, at.length])
      for (let i = 1; i < at.length; i++) expect(tight.feet[i] - tight.feet[tight.from[i]]).toBe(5)
    })

    it('names no square the seat has not explored', () => {
      const reach = limited({ known: (i) => i % 20 < 7 }).redact(begun(), P1).reach!.mine
      expect(Math.max(...squares(reach).map(([x]) => x))).toBe(6)
      expect(reach.feet.length).toBe(squares(reach).length)
    })

    it('marks a count that goes on from where the token stands, shut off from its start', () => {
      const wall: WalkBlocker[] = [
        { x1: 7, y1: 0, x2: 7, y2: 5, reach: 0.25 },
        { x1: 7, y1: 5, x2: 7, y2: 6, doorId: 'd1' },
        { x1: 7, y1: 6, x2: 7, y2: 20, reach: 0.25 },
      ]
      const t = limited({ blockers: wall })
      const reach = t.redact(begun({ x: 7.5 }), P1).reach!.mine
      expect([reach.cutOff, squares(reach)[0], reach.feet[0]]).toEqual([true, [7, 5], 10])
      expect(t.redact(begun(), P1).reach!.mine.cutOff).toBeUndefined()
    })
  })

  describe('the DM moving a token no player owns, on its turn', () => {
    const beast = () => begun({ ownerId: null })

    it('is its walk: the start stays, and the DM is never refused', () => {
      const t = limited()
      const moved = t.step(t.step(beast(), 7.5, 5.5, DM).next, 8.5, 5.5, DM)
      expect(moved.message).toBeNull()
      expect(moved.next.turnStart).toEqual(beast().turnStart)
      expect(t.redact(moved.next, DM).reach!.mine.feet[0]).toBe(0)
      expect(t.step(moved.next, 19.5, 5.5, DM).message).toBeNull()
    })

    it('Gather, and a change of floor, still carry the start along and spend nothing', () => {
      const t = limited()
      const walked = t.step(beast(), 8.5, 5.5, DM).next
      const gathered = t.go(walked, DM, 'gather', { targets: ['mine'], x: 12.5, y: 12.5 }).next
      expect(gathered.turnStart![SCENE]).toMatchObject({ x: gathered.byScene[SCENE].mine.x, y: gathered.byScene[SCENE].mine.y, spent: 3 })
      const floor = t.go(walked, DM, 'set-token-level', { id: 'mine', levelId: 'upper' })
      expect(floor.message).toBeNull()
      expect(floor.next.turnStart![SCENE]).toEqual({ tokenId: 'mine', x: 8.5, y: 5.5, spent: 3 })
    })

    it('Bring still carries the start along and spends nothing', () => {
      const t = limited()
      const walked: TokensState = {
        ...t.step(beast(), 8.5, 5.5, DM).next,
        levelSpots: { [SCENE]: { upper: { x0: 1, y0: 1, x1: 4, y1: 4, levelId: 'upper' } } },
      }
      const { message, next } = t.go(walked, DM, 'bring', { targets: ['mine'], levelId: 'upper' })
      expect(message).toBeNull()
      const { x, y } = next.byScene[SCENE].mine
      expect(next.turnStart![SCENE]).toEqual({ tokenId: 'mine', x, y, spent: 3 })
    })
  })

  it('a reset or a deleted scene takes the turn’s start with it', () => {
    const module = buildTokens()
    expect(module.resetScene!(begun(), SCENE).turnStart).toEqual({})
    expect(module.forgetScene!(begun(), SCENE).turnStart).toEqual({})
  })
})
