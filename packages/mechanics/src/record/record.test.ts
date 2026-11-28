// The record's walk: a write row's changes land on the state they were taken from, a capped
// log keeps only its new lines, and an open or sync row starts the modules over.
import { describe, expect, it } from 'vitest'
import { applyForward, getIn, replayModules, setIn, type OpenBody, type WriteBody } from './record'

const open = (modules: Record<string, unknown>, kind = 'open') => ({
  kind,
  body: JSON.stringify({ campaignId: 'c', modules, scenes: [], activeSceneId: null, players: [] } satisfies OpenBody),
})
const write = (changes: WriteBody['changes']) => ({
  kind: 'write',
  body: JSON.stringify({ module: 'tokens', action: 'move', role: 'dm', changes } satisfies WriteBody),
})

describe('getIn and setIn', () => {
  it('reads a path and writes one, copying only the objects on the way', () => {
    const keep = { a: 1 }
    const root = { keep, t: { x: 1 } }
    const next = setIn(root, ['t', 'x'], 5) as typeof root
    expect(next).toEqual({ keep, t: { x: 5 } })
    expect(next.keep).toBe(keep)
    expect(getIn(next, ['t', 'x'])).toBe(5)
    expect(getIn(next, ['t', 'y', 'z'])).toBeUndefined()
  })

  it('deletes a key for undefined and keeps the same object when nothing changes', () => {
    const root = { a: 1, b: 2 }
    expect(setIn(root, ['a'], undefined)).toEqual({ b: 2 })
    expect(setIn(root, ['b'], 2)).toBe(root)
  })
})

describe('applyForward', () => {
  it('sets, removes and appends to a capped log', () => {
    const state = { t: { x: 1, gone: true }, log: ['a', 'b', 'c'] }
    const next = applyForward(state, [
      { path: ['t', 'x'], after: 4 },
      { path: ['t', 'gone'] },
      { path: ['log'], drop: 1, add: ['d'] },
    ])
    expect(next).toEqual({ t: { x: 4 }, log: ['b', 'c', 'd'] })
  })
})

describe('replayModules', () => {
  it('starts from the open row, applies the writes, and starts over at a sync row', () => {
    const rows = [open({ tokens: { x: 1 }, fog: { on: false } }), write({ tokens: [{ path: ['x'], after: 2 }] })]
    expect(replayModules(rows)).toEqual({ tokens: { x: 2 }, fog: { on: false } })
    expect(replayModules([...rows, open({ tokens: { x: 9 } }, 'sync')])).toEqual({ tokens: { x: 9 } })
  })

  it('is empty for a record with no snapshot', () => {
    expect(replayModules([write({ tokens: [{ path: ['x'], after: 2 }] })])).toEqual({})
  })
})
