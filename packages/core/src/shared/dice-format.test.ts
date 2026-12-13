import { describe, expect, it } from 'vitest';

import { formulaText, hasSingleD20, isValidFormula, parseDiceFormula, parseDiceTerms } from './dice-format';

describe('parseDiceTerms', () => {
  it('reads a sum of dice and whole numbers, each with its sign', () => {
    expect(parseDiceTerms('2d6+1d4+3')).toEqual([
      { sign: 1, count: 2, sides: 6 },
      { sign: 1, count: 1, sides: 4 },
      { sign: 1, value: 3 },
    ]);
    expect(parseDiceTerms('1d20-1')).toEqual([
      { sign: 1, count: 1, sides: 20 },
      { sign: -1, value: 1 },
    ]);
  });

  it('takes bare dM as 1dM, a capital D, a leading sign and whitespace anywhere', () => {
    expect(parseDiceTerms(' D8 - 1d4 ')).toEqual([
      { sign: 1, count: 1, sides: 8 },
      { sign: -1, count: 1, sides: 4 },
    ]);
    expect(parseDiceTerms('-1d4+5')?.[0]).toEqual({ sign: -1, count: 1, sides: 4 });
  });

  it('refuses what is not a roll', () => {
    for (const bad of ['', '   ', 'd', '1d', 'foo', '1d6*2', '1d6++1', '1.5d6', '5', '-4+10', '1d6d6', '2x6', '1d6+']) {
      expect(parseDiceTerms(bad), bad).toBeNull();
    }
  });

  it('holds the bounds: 12 terms, 100 dice in all, sides 2 to 1000, numbers within 1000', () => {
    expect(parseDiceTerms(Array(12).fill('1d6').join('+'))).toHaveLength(12);
    expect(parseDiceTerms(Array(13).fill('1d6').join('+'))).toBeNull();
    expect(parseDiceTerms('60d6+40d4')).not.toBeNull();
    expect(parseDiceTerms('60d6+41d4')).toBeNull();
    expect(parseDiceTerms('101d6')).toBeNull();
    expect(parseDiceTerms('0d6')).toBeNull();
    expect(parseDiceTerms('1d2')).not.toBeNull();
    expect(parseDiceTerms('1d1')).toBeNull();
    expect(parseDiceTerms('1d1000')).not.toBeNull();
    expect(parseDiceTerms('1d1001')).toBeNull();
    expect(parseDiceTerms('1d6+1000')).not.toBeNull();
    expect(parseDiceTerms('1d6+1001')).toBeNull();
    expect(parseDiceTerms('1d6-1001')).toBeNull();
  });
});

describe('parseDiceFormula and isValidFormula', () => {
  it('keep reading a single dice term with its numbers summed', () => {
    expect(parseDiceFormula('3d6+2')).toEqual({ count: 3, sides: 6, modifier: 2 });
    expect(parseDiceFormula('d8')).toEqual({ count: 1, sides: 8, modifier: 0 });
    expect(parseDiceFormula('1d20+3-1')).toEqual({ count: 1, sides: 20, modifier: 2 });
    expect(parseDiceFormula('1d20+1d4')).toBeNull();
  });

  it('isValidFormula takes the wider grammar, so a trap damage field can hold 2d6+1d4', () => {
    for (const good of ['3d6+2', '1d20-3', 'd8', ' 2D6 + 1 ', '2d6+1d4+3']) expect(isValidFormula(good), good).toBe(true);
    for (const bad of ['', '0d6', '101d6', '1d1', '1d1001', '1d6+1001', '7']) expect(isValidFormula(bad), bad).toBe(false);
  });
});

describe('formulaText and hasSingleD20', () => {
  it('reads a formula back spaced out', () => {
    expect(formulaText(parseDiceTerms('1d20+1d4+3')!)).toBe('1d20 + 1d4 + 3');
    expect(formulaText(parseDiceTerms('-d4-2')!)).toBe('-1d4 - 2');
  });

  it('finds exactly one d20', () => {
    expect(hasSingleD20(parseDiceTerms('1d20+1d4+3')!)).toBe(true);
    expect(hasSingleD20(parseDiceTerms('2d20')!)).toBe(false);
    expect(hasSingleD20(parseDiceTerms('1d20+1d20')!)).toBe(false);
    expect(hasSingleD20(parseDiceTerms('2d6')!)).toBe(false);
  });
});
