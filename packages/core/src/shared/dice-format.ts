// src/shared/dice-format.ts
// The dice formula grammar and bounds — shared by the roller (packages/mechanics's
// dice/roll.ts), the Discord bot's `/roll`, and anything that needs to validate a formula
// without rolling it (canvas's trap-damage field, ZoneProperties.tsx). One grammar, one bounds
// check: a client-side "looks fine" and the server's "will actually roll" must never be free to
// drift apart.
//
// Lives in core rather than mechanics because canvas depends on @dnd/core already and does
// not depend on @dnd/mechanics — this is the shared home neither side has to add an edge to
// reach.

/** One signed term of a formula: dice (`2d6`, bare `d8` = 1d8) or a whole number. */
export type DiceTerm =
  | { sign: 1 | -1; count: number; sides: number }
  | { sign: 1 | -1; value: number };

/** A single-dice formula read as count, sides and the sum of its numbers. */
export interface ParsedDiceFormula {
  count: number;
  sides: number;
  modifier: number;
}

export const TERMS_MAX = 12;
/** Dice in the whole formula, every term added up. */
export const DICE_MAX = 100;
export const SIDES_MIN = 2;
export const SIDES_MAX = 1000;
export const NUMBER_ABS_MAX = 1000;

/** What the table and the bot both say when a formula is refused. */
export const FORMULA_REFUSED = 'That is not a roll. Try 1d20+1d4+3.';

/**
 * A sum of dice terms and whole numbers, `2d6+1d4+3` or `1d20-1`: whitespace anywhere, the `d`
 * either case, at least one dice term. Null on anything the roller would refuse — malformed
 * syntax, more than {@link TERMS_MAX} terms, more than {@link DICE_MAX} dice in all, sides
 * outside {@link SIDES_MIN}..{@link SIDES_MAX}, or a number past ±{@link NUMBER_ABS_MAX}.
 */
export function parseDiceTerms(formula: string): DiceTerm[] | null {
  const s = formula.replace(/\s+/g, '');
  const term = /([+-]?)(?:(\d*)d(\d+)|(\d+))/giy;
  const terms: DiceTerm[] = [];
  let dice = 0;
  while (term.lastIndex < s.length) {
    const m = term.exec(s);
    if (!m) return null;
    const sign = m[1] === '-' ? -1 : 1;
    // Only the first term may go unsigned: "2d63" is not two terms.
    if (!m[1] && terms.length > 0) return null;
    if (m[3] !== undefined) {
      const count = m[2] === '' ? 1 : Number(m[2]);
      const sides = Number(m[3]);
      if (count < 1 || sides < SIDES_MIN || sides > SIDES_MAX) return null;
      dice += count;
      terms.push({ sign, count, sides });
    } else {
      const value = Number(m[4]);
      if (value > NUMBER_ABS_MAX) return null;
      terms.push({ sign, value });
    }
    if (terms.length > TERMS_MAX || dice > DICE_MAX) return null;
  }
  return dice > 0 ? terms : null;
}

/**
 * The older single-term reading: one dice term, its numbers summed into `modifier`. Null for a
 * formula with more than one dice term, or a negative one, as well as for anything refused.
 */
export function parseDiceFormula(formula: string): ParsedDiceFormula | null {
  const terms = parseDiceTerms(formula);
  if (!terms) return null;
  const dice = terms.filter((t) => 'sides' in t);
  if (dice.length !== 1 || dice[0].sign < 0) return null;
  const { count, sides } = dice[0] as { count: number; sides: number };
  const modifier = terms.reduce((sum, t) => ('value' in t ? sum + t.sign * t.value : sum), 0);
  return { count, sides, modifier };
}

/** Full grammar + bounds check, no rolling — what a form field validates a draft against. */
export function isValidFormula(formula: string): boolean {
  return parseDiceTerms(formula) !== null;
}

/** "1d20 + 1d4 + 3": how the table reads a formula back, each term spaced out. */
export function formulaText(terms: readonly DiceTerm[]): string {
  return terms
    .map((t, i) => {
      const body = 'sides' in t ? `${t.count}d${t.sides}` : String(t.value);
      return i === 0 ? `${t.sign < 0 ? '-' : ''}${body}` : `${t.sign < 0 ? ' - ' : ' + '}${body}`;
    })
    .join('');
}

/** True when the formula has exactly one d20 and nothing else rolls a d20: what advantage acts on. */
export function hasSingleD20(terms: readonly DiceTerm[]): boolean {
  const d20s = terms.filter((t) => 'sides' in t && t.sides === 20) as { count: number }[];
  return d20s.length === 1 && d20s[0].count === 1;
}
