import { describe, expect, it } from 'vitest'

import { roll } from './roll'

/** Feeds `values` to `rng()` one draw at a time, so each die's face is pinned exactly. */
function queue(values: number[]): () => number {
  let i = 0
  return () => values[i++]
}

describe('roll', () => {
  it('rolls NdM+K deterministically', () => {
    // sides=6: floor(v*6)+1 → 0→1, 0.5→4, 0.99→6
    expect(roll('3d6+2', queue([0, 0.5, 0.99]))).toEqual({
      formula: '3d6+2',
      rolls: [1, 4, 6],
      modifier: 2,
      total: 13,
      breakdown: '1 + 4 + 6 + 2',
    })
  })

  it('accepts NdM-K', () => {
    expect(roll('1d20-3', queue([0.5]))).toEqual({
      formula: '1d20-3',
      rolls: [11],
      modifier: -3,
      total: 8,
      breakdown: '11 - 3',
    })
  })

  it('rolls a sum of dice terms, each listed in the breakdown with its sign', () => {
    // 1d20 → 9, 1d4 → 3, 1d6 → 2
    const r = roll('1d20+1d4-1d6+3', queue([0.4, 0.5, 0.2]))
    expect(r.rolls).toEqual([9, 3, 2])
    expect(r.total).toBe(9 + 3 - 2 + 3)
    expect(r.breakdown).toBe('9 + 3 - 2 + 3')
  })

  it('accepts bare dM as 1dM', () => {
    expect(roll('d8', queue([0]))).toMatchObject({ formula: 'd8', rolls: [1], modifier: 0, total: 1 })
  })

  it('tolerates whitespace and is case-insensitive on d', () => {
    // Whitespace is stripped; case is accepted but not rewritten — parsing, not formatting.
    expect(roll(' 2D6 + 1 ', queue([0, 0])).formula).toBe('2D6+1')
  })

  it('defaults rng to Math.random when the caller wants real randomness', () => {
    const r = roll('2d6')
    expect(r.rolls).toHaveLength(2)
    expect(r.rolls.every((n) => n >= 1 && n <= 6)).toBe(true)
  })

  it('advantage rolls the one d20 twice, keeps the higher and reports the other as dropped', () => {
    // 1d20 → 1, second d20 → 20, then 1d4 → 3
    expect(roll('1d20+1d4+2', queue([0, 0.99, 0.5]), 'adv')).toEqual({
      formula: '1d20+1d4+2',
      rolls: [20, 3],
      modifier: 2,
      total: 25,
      breakdown: '20 + 3 + 2',
      dropped: 1,
      nat: 20,
    })
  })

  it('disadvantage keeps the lower', () => {
    expect(roll('1d20', queue([0, 0.99]), 'dis')).toMatchObject({ rolls: [1], total: 1, dropped: 20, nat: 1 })
  })

  it('ignores advantage without exactly one d20', () => {
    // Two draws, not four: the pool is rolled once and nothing is dropped.
    const r = roll('2d6', queue([0, 0.99]), 'adv')
    expect(r.rolls).toEqual([1, 6])
    expect(r.dropped).toBeUndefined()
    expect(roll('2d20', queue([0, 0.99]), 'adv').dropped).toBeUndefined()
  })

  it('marks a natural 20 or 1 only on the one d20', () => {
    expect(roll('1d20+5', queue([0.99])).nat).toBe(20)
    expect(roll('1d20+5', queue([0])).nat).toBe(1)
    expect(roll('1d20+5', queue([0.5])).nat).toBeUndefined()
    expect(roll('2d20', queue([0.99, 0.99])).nat).toBeUndefined()
    expect(roll('1d6', queue([0])).nat).toBeUndefined()
  })

  it('throws on what the shared parser refuses', () => {
    for (const bad of ['', 'd', '1d', 'foo', '1d6*2', '0d6', '101d6', '1d1', '1d1001', '1d6+1001']) {
      expect(() => roll(bad)).toThrow()
    }
  })
})
