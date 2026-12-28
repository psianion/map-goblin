import { describe, expect, it } from 'vitest'

import type { DoorChild } from '@dnd/core/src/shared/types'
import type { PlayerInfo } from '@dnd/core/src/shared/protocol'
import type { Viewer } from '../contract'
import { MAX_LOG_ENTRIES } from '../log'
import { doorsModule } from './module'
import {
  DOOR_LOCKED,
  UNKNOWN_DOOR,
  refusalSubject,
  type AuthoredDoor,
  type DoorsState,
} from './types'

const DM: Viewer = { role: 'dm', identityId: 'dm-1' }
const P1: Viewer = { role: 'player', identityId: 'p-1' }
const SCENE = 'map-1'

// §4 risk 1: a map's door child *is* the authored input, read as-is. Typing the fixture as
// the editor's DoorChild and feeding it in as an AuthoredDoor stops compiling if the map
// schema drifts.
const MAP_DOOR: DoorChild = {
  id: 'oak',
  name: 'Oak Door',
  childType: 'door',
  visible: true,
  wallId: 'w-1',
  position: [4, 7],
  angle: 0,
  width: 1,
  style: 'single',
  state: 'closed',
  isSecret: false,
  roomA: 'hall',
  roomB: 'crypt',
}

const AUTHORED: AuthoredDoor[] = [
  MAP_DOOR,
  { id: 'iron', state: 'locked', isSecret: false, roomA: 'hall', roomB: 'vault' },
  { id: 'bookcase', state: 'open', isSecret: true, roomA: 'crypt', roomB: 'vault' },
  // Authored shut on purpose — an archway has no leaf, so the map's state means nothing.
  { id: 'arch', state: 'closed', isSecret: false, style: 'archway', roomA: 'hall', roomB: 'crypt' },
]

// Table fix pass, decision b: p-1 stands beside every door, nobody else beside any.
const doors = doorsModule(() => AUTHORED, () => null, (_c, _s, identityId) => identityId === 'p-1')
const empty: DoorsState = { byScene: {} }

/** Mirrors ModuleRegistry.dispatch: `commands` gates the role before the handler runs. */
function run(
  state: DoorsState,
  sender: Viewer,
  action: string,
  payload: unknown,
  activeSceneId: string | null = SCENE,
) {
  const roles = doors.commands[action]
  if (!roles) return { error: { code: 'invalid-command', message: '' }, next: state }
  if (!roles.includes(sender.role)) return { error: { code: 'unauthorized', message: '' }, next: state }
  return handled(state, sender, action, payload, activeSceneId)
}

/** `run` without the role gate — for the seat-blind rules the handler keeps on its own. */
function handled(
  state: DoorsState,
  sender: Viewer,
  action: string,
  payload: unknown,
  activeSceneId: string | null = SCENE,
) {
  let next = state
  const error = doors.handler(action, payload, {
    campaignId: 'c-1',
    sessionId: 's-1',
    activeSceneId,
    sender,
    players: [],
    state,
    setState: (s) => {
      next = s
    },
    broadcast: () => {},
  })
  return { error: error ?? null, next }
}

const scene = (state: DoorsState) => state.byScene[SCENE]

describe('authz matrix', () => {
  const dmOnly = [
    ['lock', { id: 'oak' }],
    ['unlock', { id: 'oak' }],
    ['reveal-secret', { id: 'bookcase' }],
    ['set-players-open', { open: false }],
  ] as const

  it.each(dmOnly)('%s is dm-only', (action, payload) => {
    expect(run(empty, P1, action, payload).error).toMatchObject({ code: 'unauthorized' })
    expect(run(empty, DM, action, payload).error?.code).not.toBe('unauthorized')
  })

  // Table fix pass, decision b: a player may open a door they stand beside, nothing else.
  it('leaves a player the toggle and no other door command', () => {
    expect(doors.commands.toggle).toEqual(['dm', 'player'])
    const others = Object.entries(doors.commands).filter(([action]) => action !== 'toggle')
    expect(others.every(([, roles]) => !roles.includes('player'))).toBe(true)
  })

  it('rejects an unknown action and a non-object payload', () => {
    const ctx = {
      campaignId: 'c-1',
      sessionId: 's-1',
      activeSceneId: SCENE,
      sender: DM,
      players: [],
      state: empty,
      setState: () => {},
      broadcast: () => {},
    }
    expect(doors.handler('nope', { id: 'oak' }, ctx)).toMatchObject({ code: 'invalid-command' })
    expect(doors.handler('toggle', 'not-an-object', ctx)).toMatchObject({ code: 'invalid-command' })
  })
})

describe('lazy seeding (D2)', () => {
  it('seeds the whole scene from the map on the first command that touches it', () => {
    const { next } = run(empty, DM, 'toggle', { id: 'oak' })
    expect(scene(next)).toEqual({
      oak: { open: true, locked: false, revealed: true },
      iron: { open: false, locked: true, revealed: true },
      bookcase: { open: true, locked: false, revealed: false },
      // the map says `closed`; an archway is a hole in a wall and seeds open regardless
      arch: { open: true, locked: false, revealed: true },
    })
  })

  it('keeps live state and adds doors the map has grown since', () => {
    const played: DoorsState = { byScene: { [SCENE]: { oak: { open: true, locked: false, revealed: true } } } }
    const { next } = run(played, DM, 'lock', { id: 'iron' })
    expect(scene(next).oak.open).toBe(true)
    expect(scene(next).bookcase).toEqual({ open: true, locked: false, revealed: false })
  })

  it('falls back to the active scene, and refuses when there is neither', () => {
    expect(run(empty, DM, 'lock', { id: 'oak', sceneId: 'map-2' }).next.byScene['map-2']).toBeDefined()
    expect(run(empty, DM, 'lock', { id: 'oak' }, null).error?.code).toBe('invalid-command')
  })
})

describe('toggle', () => {
  it('opens and closes for the DM', () => {
    const opened = run(empty, DM, 'toggle', { id: 'oak' }).next
    expect(scene(opened).oak.open).toBe(true)
    expect(scene(run(opened, DM, 'toggle', { id: 'oak' }).next).oak.open).toBe(false)
  })

  it('refuses a locked door, names which one, and leaves it shut', () => {
    const { error, next } = run(empty, DM, 'toggle', { id: 'iron' })
    expect(error?.code).toBe('invalid-command')
    expect(error?.message).toContain(DOOR_LOCKED)
    // The id, not the name: the client turns it into the name that seat is allowed to
    // read, so "The door is locked." can become "Reliquary Door is locked."
    expect(refusalSubject(error!.message)).toBe('iron')
    expect(next).toBe(empty)
  })

  it('refuses the DM on a locked door too — unlock first', () => {
    expect(run(empty, DM, 'toggle', { id: 'iron' }).error?.message).toContain(DOOR_LOCKED)
  })

  // Dispatch refuses a player's toggle before the handler runs, so this probe is unreachable
  // from a seat today — the equal refusal stays pinned at the handler, where the next
  // player-facing door command would land on it.
  it('answers a player on an unrevealed secret door exactly as it answers a made-up id', () => {
    const secret = handled(empty, P1, 'toggle', { id: 'bookcase' })
    const ghost = handled(empty, P1, 'toggle', { id: 'no-such-door' })
    expect(secret.error).toEqual(ghost.error)
    expect(secret.error?.message).toContain(UNKNOWN_DOOR)
    // nothing is written either — a probe cannot even be timed off a state change
    expect(secret.next).toBe(empty)
  })

  it('lets the DM work a secret door before anyone knows it is there', () => {
    const { error, next } = run(empty, DM, 'toggle', { id: 'bookcase' })
    expect(error).toBeNull()
    expect(scene(next).bookcase).toEqual({ open: false, locked: false, revealed: false })
  })

  it('reveals a secret door the DM opens, and it stays revealed once shut again', () => {
    // Authored open, so the first swing shuts it, still unfound.
    const shut = run(empty, DM, 'toggle', { id: 'bookcase' }).next
    const opened = run(shut, DM, 'toggle', { id: 'bookcase' })
    expect(opened.error).toBeNull()
    expect(scene(opened.next).bookcase).toEqual({ open: true, locked: false, revealed: true })
    // The table now sees a door where the wall was.
    expect(Object.keys(doors.redact!(opened.next, P1).byScene[SCENE])).toContain('bookcase')
    const closed = run(opened.next, DM, 'toggle', { id: 'bookcase' }).next
    expect(scene(closed).bookcase).toEqual({ open: false, locked: false, revealed: true })
    expect(Object.keys(doors.redact!(closed, P1).byScene[SCENE])).toContain('bookcase')
  })

  it('reveals nothing when a locked secret door refuses, nor on lock or unlock', () => {
    const locked = run(empty, DM, 'lock', { id: 'bookcase' }).next
    expect(scene(locked).bookcase).toEqual({ open: false, locked: true, revealed: false })
    const refused = run(locked, DM, 'toggle', { id: 'bookcase' })
    expect(refused.error?.message).toContain(DOOR_LOCKED)
    expect(refused.next).toBe(locked)
    expect(scene(run(locked, DM, 'unlock', { id: 'bookcase' }).next).bookcase.revealed).toBe(false)
  })

  it('swings a plain door without touching anything else', () => {
    const opened = run(empty, DM, 'toggle', { id: 'oak' }).next
    expect(scene(opened).oak).toEqual({ open: true, locked: false, revealed: true })
    expect(scene(run(opened, DM, 'toggle', { id: 'oak' }).next).oak).toEqual({
      open: false,
      locked: false,
      revealed: true,
    })
  })
})

describe('lock, unlock and reveal-secret', () => {
  it('locks and unlocks without touching whether the door is open', () => {
    const locked = run(empty, DM, 'lock', { id: 'oak' }).next
    expect(scene(locked).oak).toEqual({ open: false, locked: true, revealed: true })
    expect(run(locked, DM, 'toggle', { id: 'oak' }).error?.message).toContain(DOOR_LOCKED)
    const unlocked = run(locked, DM, 'unlock', { id: 'oak' }).next
    expect(scene(unlocked).oak.locked).toBe(false)
    expect(run(unlocked, DM, 'toggle', { id: 'oak' }).error).toBeNull()
  })

  it('reveals a secret door, and only a door the map authored secret', () => {
    expect(run(empty, DM, 'reveal-secret', { id: 'oak' }).error?.code).toBe('invalid-command')
    const revealed = run(empty, DM, 'reveal-secret', { id: 'bookcase' }).next
    expect(scene(revealed).bookcase.revealed).toBe(true)
    // and now it is a door like any other — the table can see it, the DM swings it
    expect(run(revealed, DM, 'toggle', { id: 'bookcase' }).error).toBeNull()
  })

  it('refuses an unknown door on every command', () => {
    for (const action of ['toggle', 'lock', 'unlock', 'reveal-secret']) {
      const { error } = run(empty, DM, action, { id: 'ghost' })
      expect(error?.message).toContain(UNKNOWN_DOOR)
    }
    expect(run(empty, DM, 'lock', {}).error?.code).toBe('invalid-command')
  })
})

describe('archways', () => {
  it('refuses to open or close one, for the DM as well as the table', () => {
    // Handler-level, both seats: dispatch already stops a player, and the archway rule is
    // the DM's refusal too.
    for (const sender of [P1, DM]) {
      const { error, next } = handled(empty, sender, 'toggle', { id: 'arch' })
      expect(error?.code).toBe('invalid-command')
      // deliberately none of the prefixes the client toasts — the refusal is silent
      expect(error?.message).not.toContain(DOOR_LOCKED)
      expect(error?.message).not.toContain(UNKNOWN_DOOR)
      expect(next).toBe(empty)
    }
  })

  it('refuses to lock or unlock one — there is no leaf to bar', () => {
    for (const action of ['lock', 'unlock']) {
      const { error, next } = run(empty, DM, action, { id: 'arch' })
      expect(error?.code).toBe('invalid-command')
      expect(next).toBe(empty)
    }
  })

  it('still hides a secret one from a player probing ids', () => {
    const hidden = doorsModule(() => [
      { id: 'veil', state: 'open', isSecret: true, style: 'archway', roomA: 'hall', roomB: 'crypt' },
    ])
    const error = hidden.handler(
      'toggle',
      { id: 'veil' },
      {
        campaignId: 'c-1',
        sessionId: 's-1',
        activeSceneId: SCENE,
        sender: P1,
        players: [],
        state: empty,
        setState: () => {},
        broadcast: () => {},
      },
    )
    // the archway refusal must not fire first and admit the door is there
    expect(error?.message).toContain(UNKNOWN_DOOR)
  })
})

describe('redact (D4)', () => {
  const state: DoorsState = {
    byScene: {
      [SCENE]: {
        oak: { open: true, locked: false, revealed: true },
        bookcase: { open: false, locked: false, revealed: false },
      },
      'map-2': { bookcase: { open: false, locked: false, revealed: false } },
    },
  }
  const redact = doors.redact!

  it('leaves the DM view untouched, object identity included', () => {
    expect(redact(state, DM)).toBe(state)
  })

  it('strips an unrevealed secret door whole, in every scene', () => {
    const seen = redact(state, P1)
    expect(Object.keys(seen.byScene[SCENE])).toEqual(['oak'])
    expect(Object.keys(seen.byScene['map-2'])).toEqual([])
    // the id of a door nobody has found appears nowhere in a player-bound frame
    expect(JSON.stringify(seen)).not.toContain('bookcase')
  })

  it('keeps a secret door once it is revealed', () => {
    const found: DoorsState = {
      byScene: { [SCENE]: { bookcase: { open: false, locked: false, revealed: true } } },
    }
    expect(Object.keys(redact(found, P1).byScene[SCENE])).toEqual(['bookcase'])
  })

  it('is idempotent and does not mutate the source', () => {
    const once = redact(state, P1)
    expect(redact(once, P1)).toEqual(once)
    expect(Object.keys(state.byScene[SCENE])).toEqual(['oak', 'bookcase'])
  })

  describe('and the doors the fog has handed over', () => {
    const played: DoorsState = {
      byScene: {
        [SCENE]: {
          oak: { open: true, locked: false, revealed: true },
          iron: { open: false, locked: true, revealed: true },
          arch: { open: true, locked: false, revealed: true },
        },
      },
    }
    const fogged = (...ids: string[]) => doorsModule(() => AUTHORED, () => new Set(ids)).redact!

    it('sends a player nothing at all before they have explored anything', () => {
      expect(fogged()(played, P1).byScene[SCENE]).toEqual({})
      // not one id of the structure they have not walked into
      expect(JSON.stringify(fogged()(played, P1))).not.toContain('iron')
    })

    it('sends the doors of the rooms they have, and only those', () => {
      expect(Object.keys(fogged('oak', 'arch')(played, P1).byScene[SCENE]).sort()).toEqual([
        'arch',
        'oak',
      ])
    })

    it('still strips a secret door standing in an explored room', () => {
      const secret: DoorsState = {
        byScene: { [SCENE]: { bookcase: { open: true, locked: false, revealed: false } } },
      }
      expect(fogged('bookcase')(secret, P1).byScene[SCENE]).toEqual({})
    })

    it('leaves the DM the whole scene and stays idempotent for a player', () => {
      expect(fogged('oak')(played, DM)).toBe(played)
      const once = fogged('oak')(played, P1)
      expect(fogged('oak')(once, P1)).toEqual(once)
    })
  })
})

describe('the table log (§2.4.3)', () => {
  const ROSTER: PlayerInfo[] = [
    { identityId: 'dm-1', name: 'Ilsa', role: 'dm', connected: true },
    { identityId: 'p-1', name: 'Borin', role: 'player', connected: true },
  ]

  /** `run`, but with a roster — the actor is stamped from it and never from the payload. */
  function fire(state: DoorsState, sender: Viewer, action: string, payload: unknown) {
    let next = state
    doors.handler(action, payload, {
      campaignId: 'c-1',
      sessionId: 's-1',
      activeSceneId: SCENE,
      sender,
      players: ROSTER,
      state,
      setState: (s) => {
        next = s
      },
      broadcast: () => {},
    })
    return next
  }

  const line = (state: DoorsState) => state.log?.[state.log.length - 1]

  it('records who did what to which door, by id', () => {
    const opened = fire(empty, DM, 'toggle', { id: 'oak' })
    expect(line(opened)).toMatchObject({
      actor: 'Ilsa',
      action: 'opened',
      sceneId: SCENE,
      targetId: 'oak',
    })
    expect(line(fire(opened, P1, 'toggle', { id: 'oak' }))).toMatchObject({
      actor: 'Borin',
      action: 'closed',
    })
  })

  it('records the DM-only moves under their own verbs', () => {
    expect(line(fire(empty, DM, 'lock', { id: 'oak' }))?.action).toBe('locked')
    expect(line(fire(empty, DM, 'unlock', { id: 'iron' }))?.action).toBe('unlocked')
    expect(line(fire(empty, DM, 'reveal-secret', { id: 'bookcase' }))?.action).toBe(
      'revealed-secret',
    )
  })

  it('logs the DM opening a secret door as one open, with no separate reveal', () => {
    const shut = fire(empty, DM, 'toggle', { id: 'bookcase' })
    const opened = fire(shut, DM, 'toggle', { id: 'bookcase' })
    expect(opened.log?.slice(shut.log!.length)).toEqual([
      expect.objectContaining({ action: 'opened', targetId: 'bookcase' }),
    ])
  })

  it('never puts an authored name on the wire', () => {
    expect(JSON.stringify(fire(empty, DM, 'toggle', { id: 'oak' }).log)).not.toContain('Oak Door')
  })

  it('refuses to grow without bound', () => {
    let state = empty
    for (let i = 0; i < MAX_LOG_ENTRIES + 10; i++) state = fire(state, DM, 'toggle', { id: 'oak' })
    expect(state.log).toHaveLength(MAX_LOG_ENTRIES)
  })

  describe('per-seat cut', () => {
    const fogged = (...ids: string[]) => doorsModule(() => AUTHORED, () => new Set(ids)).redact!

    /** Every line of the log, sent to the players. */
    const sendAll = (state: DoorsState) =>
      state.log!.reduce((s, e) => fire(s, DM, 'share-line', { lineId: e.id }), state)

    it('holds every line back from the players, the DM’s and their own, until the DM sends it', () => {
      const state = fire(fire(empty, DM, 'toggle', { id: 'oak' }), P1, 'toggle', { id: 'oak' })
      const redact = fogged('oak')
      expect(redact(state, P1).log).toEqual([])
      expect(redact(state, DM).log).toHaveLength(2)
      const [opened, closed] = state.log!
      const sent = fire({ ...state, log: [{ ...opened!, at: 5 }, closed!] }, DM, 'share-line', { lineId: opened!.id })
      // The players read it at the time it was sent; the DM keeps the time it happened.
      const at = sent.log![0]!.sharedAt!
      expect(at).toBeGreaterThan(5)
      expect(sent.log![0]!.at).toBe(5)
      expect(redact(sent, P1).log).toEqual([{ ...opened, at, sharedAt: at }])
      // The same line objects every time, so an unchanged log is not sent again.
      expect(redact(sent, P1).log![0]).toBe(redact(sent, P1).log![0])
      expect(fire(sent, DM, 'share-line', { lineId: opened!.id }).log![0]!.sharedAt).toBe(at)
    })

    it('is the DM’s to send, and refuses a line the log does not hold', () => {
      expect(run(empty, P1, 'share-line', { lineId: 'x' }).error?.code).toBe('unauthorized')
      expect(run(empty, DM, 'share-line', { lineId: 'x' }).error?.code).toBe('invalid-command')
    })

    it('keeps a sent line only for a seat that holds the door it names', () => {
      const state = sendAll(fire(fire(empty, DM, 'toggle', { id: 'oak' }), DM, 'lock', { id: 'iron' }))
      expect(fogged('oak')(state, P1).log?.map((e) => e.targetId)).toEqual(['oak'])
      expect(fogged()(state, P1).log).toEqual([])
      expect(fogged('oak')(state, DM).log).toHaveLength(2)
    })

    it('withholds a secret reveal until the seat holds the door', () => {
      const state = sendAll(fire(empty, DM, 'reveal-secret', { id: 'bookcase' }))
      // The room is unexplored: the reveal is not merely nameless, it is absent.
      expect(fogged()(state, P1).log).toEqual([])
      expect(fogged('bookcase')(state, P1).log?.[0]).toMatchObject({ action: 'revealed-secret' })
    })

    it('stays idempotent', () => {
      const state = sendAll(fire(empty, DM, 'toggle', { id: 'oak' }))
      const once = fogged('oak')(state, P1)
      expect(once.log).toHaveLength(1)
      expect(fogged('oak')(once, P1)).toEqual(once)
    })
  })
})

// Table fix pass, decision b and F14 (tests 6.1 rows 14 and 15).
describe('players at the door', () => {
  const P2: Viewer = { role: 'player', identityId: 'p-2' }

  it('14: a player opens a door in reach; out of reach, locked or switched off is refused', () => {
    const opened = run(empty, P1, 'toggle', { id: 'oak' })
    expect(opened.error).toBeNull()
    expect(scene(opened.next).oak.open).toBe(true)
    expect(run(empty, P2, 'toggle', { id: 'oak' }).error?.message).toMatch(/^door-out-of-reach oak:/)
    expect(run(empty, P1, 'toggle', { id: 'iron' }).error?.message).toMatch(/^door-locked iron:/)
    const off = run(empty, DM, 'set-players-open', { open: false }).next
    expect(off.playersOpen).toBe(false)
    expect(run(off, P1, 'toggle', { id: 'oak' }).error).toMatchObject({ code: 'unauthorized' })
  })

  it('refuses a door the seat does not hold as if it did not exist', () => {
    const held = doorsModule(() => AUTHORED, () => new Set(['iron']), () => true)
    const error = held.handler('toggle', { id: 'oak' }, {
      campaignId: 'c-1',
      sessionId: 's-1',
      activeSceneId: SCENE,
      sender: P1,
      players: [],
      state: empty,
      setState: () => {},
      broadcast: () => {},
    })
    expect(error?.message).toMatch(/^unknown-door/)
  })

  it('15: lock closes an open door', () => {
    const opened = run(empty, DM, 'toggle', { id: 'oak' }).next
    expect(scene(opened).oak.open).toBe(true)
    const locked = run(opened, DM, 'lock', { id: 'oak' }).next
    expect(scene(locked).oak).toMatchObject({ open: false, locked: true })
  })
})

describe('reauthoredDoors (S2)', () => {
  const authored = (id: string, state: 'closed' | 'open' | 'locked', isSecret = false) => ({ id, state, isSecret })

  it('names the doors whose authored state changed, and only those both maps hold', async () => {
    const { reauthoredDoors } = await import('./types')
    const before = [authored('same', 'closed'), authored('locked-now', 'closed'), authored('hidden-now', 'open'), authored('gone', 'open')]
    const after = [authored('same', 'closed'), authored('locked-now', 'locked'), authored('hidden-now', 'open', true), authored('new', 'locked')]
    expect(reauthoredDoors(before, after)).toEqual(['locked-now', 'hidden-now'])
  })
})
