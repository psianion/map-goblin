// The bot's roller and formatter (plan §11 M3). The formula grammar and its bounds are the
// table's own (@dnd/core's dice-format), so a formula the table refuses, the bot refuses too.
// RNG is injected so tests are deterministic; command-registry.ts wires this to Discord (a
// container reply) and to the rolls store.

import { FORMULA_REFUSED, parseDiceTerms } from '@dnd/core/src/shared/dice-format'
import { userInput } from '../lib/errors'
import { type ContainerSpec } from '../lib/card'

export interface DiceTermResult {
  /** How the term reads back, e.g. "2d6", "d20", "3". Unsigned — sign is separate. */
  label: string
  sign: 1 | -1
  /** Individual die results, in roll order. Empty for a constant term. */
  rolls: number[]
  /** Unsigned magnitude: sum(rolls) for dice, the value itself for a constant. */
  subtotal: number
}

export interface DiceResult {
  expr: string
  terms: DiceTermResult[]
  total: number
  /** Any single-die (1dM) d20 term that rolled a natural 20. */
  isCrit: boolean
  /** Any single-die (1dM) d20 term that rolled a natural 1. */
  isFail: boolean
}

/** Parses with the table's grammar, rolls (via the injected rng), and totals `expr`. Throws
 * BotError(user_input) on anything the table would refuse — never on a valid but unlucky roll. */
export function rollExpression(expr: string, rng: () => number = Math.random): DiceResult {
  const parsed = parseDiceTerms(expr)
  if (!parsed) throw userInput(FORMULA_REFUSED)

  let total = 0
  let isCrit = false
  let isFail = false
  const terms: DiceTermResult[] = parsed.map((term) => {
    if ('sides' in term) {
      const rolls = Array.from({ length: term.count }, () => Math.floor(rng() * term.sides) + 1)
      const subtotal = rolls.reduce((a, b) => a + b, 0)
      total += term.sign * subtotal
      if (term.sides === 20 && term.count === 1) {
        if (rolls[0] === 20) isCrit = true
        if (rolls[0] === 1) isFail = true
      }
      return { label: `${term.count}d${term.sides}`, sign: term.sign, rolls, subtotal }
    }
    total += term.sign * term.value
    return { label: String(term.value), sign: term.sign, rolls: [], subtotal: term.value }
  })

  return { expr, terms, total, isCrit, isFail }
}

/** Short text summary persisted in `rolls.faces` — e.g. "2d6[3,5]+d20[14]-2". */
export function summarizeFaces(result: DiceResult): string {
  return result.terms
    .map((t, i) => {
      const body = t.rolls.length ? `${t.label}[${t.rolls.join(',')}]` : t.label
      const sign = t.sign < 0 ? '-' : i === 0 ? '' : '+'
      return `${sign}${body}`
    })
    .join('')
}

const CRIT_ACCENT = 0xd4af37
const FAIL_ACCENT = 0x8b2c2c

/** The public reply container: expression, per-die breakdown, total, crit/fail flair. */
export function rollReply(rollerLabel: string, result: DiceResult, thumb?: string): ContainerSpec {
  const breakdown = result.terms
    .map((t, i) => {
      const body = t.rolls.length ? `${t.label} [${t.rolls.join(', ')}]` : t.label
      if (i === 0) return t.sign < 0 ? `-${body}` : body
      return t.sign < 0 ? `- ${body}` : `+ ${body}`
    })
    .join(' ')
  const flair = result.isCrit ? '**Natural 20** — a CRITICAL hit!' : result.isFail ? '**Natural 1** — a fumble.' : undefined

  // The total is the headline, as big as Discord draws text; the arithmetic sits under it in
  // code type for anyone who wants to check, beside the die.
  return {
    accent: result.isCrit ? CRIT_ACCENT : result.isFail ? FAIL_ACCENT : undefined,
    eyebrow: `${rollerLabel} rolls ${result.expr}`,
    header: String(result.total),
    big: true,
    subhead: `\`${breakdown}\``,
    ...(thumb ? { thumb, thumbAlt: 'A twenty-sided die' } : {}),
    ...(flair ? { blocks: [flair] } : {}),
  }
}
