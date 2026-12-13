import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DICE_MAX, FORMULA_REFUSED, TERMS_MAX } from '@dnd/core/src/shared/dice-format'
import { rollExpression, rollReply, summarizeFaces } from './dice'
import { cardText } from '../lib/card'

/** Deterministic rng: returns values from a fixed sequence, wrapping if exhausted. */
function sequence(...values: number[]): () => number {
  let i = 0
  return () => values[i++ % values.length]
}

describe('rollExpression', () => {
  it('rolls a number beside the dice', () => {
    const result = rollExpression('1d4+5', sequence(0))
    expect(result).toMatchObject({ total: 6, terms: [{ label: '1d4', sign: 1, rolls: [1], subtotal: 1 }, { label: '5', sign: 1, rolls: [], subtotal: 5 }] })
  })

  it('rolls dM as 1dM', () => {
    // rng() * 20 -> floor + 1; 0.5 -> floor(10)+1 = 11
    const result = rollExpression('d20', sequence(0.5))
    expect(result.terms).toEqual([{ label: '1d20', sign: 1, rolls: [11], subtotal: 11 }])
    expect(result.total).toBe(11)
  })

  it('sums NdM, constants, +/- across whitespace', () => {
    // 2d6 -> rolls 3,5 (rng 0.4166..->3? use exact fractions for faces=6: 2/6=0.333->2,4/6=0.666->5)
    const result = rollExpression(' 2d6 + 3 - 1 ', sequence(2 / 6, 4 / 6))
    expect(result.terms.map((t) => t.label)).toEqual(['2d6', '3', '1'])
    expect(result.terms[0].rolls).toEqual([3, 5])
    expect(result.total).toBe(3 + 5 + 3 - 1)
  })

  it('leading minus negates the first term', () => {
    const result = rollExpression('-1d4+10', sequence(0))
    expect(result.total).toBe(9)
    expect(result.terms[0].sign).toBe(-1)
  })

  it('flags a crit on a single d20 natural 20', () => {
    const result = rollExpression('1d20', sequence(19 / 20)) // floor(19)+1 = 20
    expect(result.isCrit).toBe(true)
    expect(result.isFail).toBe(false)
  })

  it('flags a fail on a single d20 natural 1', () => {
    const result = rollExpression('d20', sequence(0))
    expect(result.isFail).toBe(true)
    expect(result.isCrit).toBe(false)
  })

  it('does not flag crit/fail on a multi-die d20 term', () => {
    const result = rollExpression('2d20', sequence(19 / 20, 19 / 20))
    expect(result.isCrit).toBe(false)
    expect(result.isFail).toBe(false)
  })

  it.each(['', '   ', '5++3', '2d', 'd', '2x6', 'AND', '2d6*3', '5', '1d1'])('refuses %j with the table\'s own words', (expr) => {
    expect(() => rollExpression(expr)).toThrowError(FORMULA_REFUSED)
  })

  // The shared parser's bounds, met and passed by one: what the table takes, the bot takes.
  it('holds the table\'s bounds', () => {
    expect(rollExpression(`${DICE_MAX}d6`, sequence(0)).total).toBe(DICE_MAX)
    expect(() => rollExpression(`${DICE_MAX + 1}d6`)).toThrowError(FORMULA_REFUSED)
    expect(rollExpression(Array(TERMS_MAX).fill('1d4').join('+'), sequence(0)).total).toBe(TERMS_MAX)
    expect(() => rollExpression(Array(TERMS_MAX + 1).fill('1d4').join('+'))).toThrowError(FORMULA_REFUSED)
    expect(rollExpression('1d1000', sequence(0)).total).toBe(1)
    expect(() => rollExpression('1d1001')).toThrowError(FORMULA_REFUSED)
  })

  it('keeps no dice grammar of its own in bot/src', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) files.push(path)
      }
    }
    walk(fileURLToPath(new URL('..', import.meta.url)))
    // A die pattern in a regex: digits, a d, digits.
    const dicePattern = /\\d[*+]?\)?d\(?\\d/
    expect(files.filter((f) => dicePattern.test(readFileSync(f, 'utf8')))).toEqual([])
  })

  it('is case-insensitive on the die marker', () => {
    const result = rollExpression('1D6', sequence(0))
    expect(result.terms[0].label).toBe('1d6')
  })
})

describe('summarizeFaces', () => {
  it('renders a compact per-term summary with signs', () => {
    const result = rollExpression('2d6+3-1d4', sequence(0, 1 / 6, 0.5))
    expect(summarizeFaces(result)).toMatch(/^2d6\[1,2\]\+3-1d4\[3\]$/)
  })
})

describe('rollReply', () => {
  it('adds crit flair', () => {
    const result = rollExpression('d20', sequence(19 / 20))
    const spec = rollReply('Thalor', result)
    expect(cardText(spec)).toMatch(/CRITICAL/)
    expect(spec.eyebrow).toBe('Thalor rolls d20')
    // The total is the headline at h1, the arithmetic rides under it, the flair gets its own line.
    expect(spec.header).toBe('20')
    expect(spec.big).toBe(true)
    expect(spec.subhead).toBe('`1d20 [20]`')
    expect(spec.blocks).toEqual(['**Natural 20** — a CRITICAL hit!'])
  })

  it('adds fumble flair', () => {
    const result = rollExpression('d20', sequence(0))
    const spec = rollReply('Thalor', result)
    expect(cardText(spec)).toMatch(/fumble/)
  })

  it('is plain for a non-d20 roll', () => {
    const result = rollExpression('2d6', sequence(0, 0))
    const spec = rollReply('Thalor', result)
    expect(cardText(spec)).not.toMatch(/CRITICAL|fumble/)
  })
})
