// A pure dice roller (M4 mechanics lane). Rolls a sum of dice terms and whole numbers
// (`2d6+1d4+3`, `1d20-1`) and draws from an injectable `rng`, so callers own randomness — real
// play uses `Math.random`, tests pin a stub and get an exact total back.
//
// The grammar/bounds live in @dnd/core/src/shared/dice-format so canvas's trap-damage field
// can validate a draft without rolling it — one parser, shared, so the two can never drift.

import { hasSingleD20, isValidFormula, parseDiceTerms } from '@dnd/core/src/shared/dice-format'

export { isValidFormula }

export interface RollResult {
  formula: string
  /** Every die kept, in the order the terms list them. */
  rolls: number[]
  /** The whole numbers, summed with their signs. */
  modifier: number
  total: number
  /** "9 + 3 + 3": each term's dice and each number, with its sign. */
  breakdown: string
  /** The d20 advantage or disadvantage did not keep. */
  dropped?: number
  /** The formula's one d20 came up 20 or 1. */
  nat?: 20 | 1
}

/**
 * `mode` acts on the formula's one d20 only: it is rolled twice and the higher ('adv') or lower
 * ('dis') face is kept, the other reported as `dropped`. A formula without exactly one d20
 * rolls normally.
 */
export function roll(formula: string, rng: () => number = Math.random, mode?: 'adv' | 'dis'): RollResult {
  const terms = parseDiceTerms(formula)
  if (!terms) throw new Error(`malformed dice formula '${formula}'`)
  // Whitespace is tolerated anywhere, so strip it all before echoing it back rather than
  // trying to thread optional \s* through every gap in the pattern.
  const normalized = formula.replace(/\s+/g, '')
  const single = hasSingleD20(terms)
  const face = (sides: number): number => 1 + Math.floor(rng() * sides)

  const rolls: number[] = []
  const parts: string[] = []
  let modifier = 0
  let total = 0
  let dropped: number | undefined
  let nat: 20 | 1 | undefined
  for (const t of terms) {
    let shown: string
    if ('value' in t) {
      modifier += t.sign * t.value
      total += t.sign * t.value
      shown = String(t.value)
    } else {
      let faces = Array.from({ length: t.count }, () => face(t.sides))
      if (t.sides === 20 && single) {
        if (mode) {
          const second = face(20)
          const keep = mode === 'adv' ? Math.max(faces[0], second) : Math.min(faces[0], second)
          dropped = keep === faces[0] ? second : faces[0]
          faces = [keep]
        }
        if (faces[0] === 20 || faces[0] === 1) nat = faces[0]
      }
      rolls.push(...faces)
      total += t.sign * faces.reduce((a, b) => a + b, 0)
      shown = faces.join(t.sign < 0 ? ' - ' : ' + ')
    }
    parts.push(parts.length === 0 ? `${t.sign < 0 ? '-' : ''}${shown}` : `${t.sign < 0 ? ' - ' : ' + '}${shown}`)
  }
  return {
    formula: normalized,
    rolls,
    modifier,
    total,
    breakdown: parts.join(''),
    ...(dropped !== undefined ? { dropped } : {}),
    ...(nat !== undefined ? { nat } : {}),
  }
}
