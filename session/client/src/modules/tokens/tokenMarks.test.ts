import { describe, expect, it } from 'vitest';
import {
  agoWords,
  badgeKeys,
  badgeSlots,
  badgeTip,
  classLevel,
  deathSavesOf,
  deathSaveTip,
  linkTip,
  markTips,
  overflowTip,
  tempShare,
  tempTip,
} from './tokenMarks';

const sheet = { name: 'Nettle', id: '1' };

describe('badge order', () => {
  it('puts what ends a turn first, then concentration, then movement, then the rest, then exhaustion', () => {
    const keys = badgeKeys({
      conditions: ['exhaustion', 'poisoned', 'prone', 'restrained', 'stunned', 'invisible', 'grappled', 'blinded'],
      concentration: 'Bless',
    });
    expect(keys).toEqual(['stunned', 'concentrating', 'restrained', 'grappled', 'prone', 'blinded', 'poisoned', 'invisible', 'exhaustion']);
  });

  it('shows Down in place of Unconscious at 0 hit points, and Unconscious above it', () => {
    expect(badgeKeys({ hp: { current: 0, max: 10 }, conditions: ['unconscious', 'prone'] })).toEqual(['down', 'prone']);
    expect(badgeKeys({ hp: { current: 3, max: 10 }, conditions: ['unconscious'] })).toEqual(['unconscious']);
    // A seat that cannot see the pool has no hit points to be down at.
    expect(badgeKeys({ conditions: ['unconscious'] })).toEqual(['unconscious']);
  });

  it('wears nothing with no conditions, no concentration and hit points left', () => {
    expect(badgeKeys({ hp: { current: 5, max: 5 } })).toEqual([]);
    expect(badgeKeys({})).toEqual([]);
  });

  it('gives three slots, and past three the third is the count of the rest', () => {
    expect(badgeSlots(['prone', 'poisoned', 'charmed'])).toEqual({ shown: ['prone', 'poisoned', 'charmed'], hidden: [] });
    expect(badgeSlots(['concentrating', 'restrained', 'blinded', 'poisoned', 'exhaustion'])).toEqual({
      shown: ['concentrating', 'restrained'],
      hidden: ['blinded', 'poisoned', 'exhaustion'],
    });
  });
});

describe('the words each mark is named by', () => {
  it('says where a condition came from', () => {
    expect(badgeTip('poisoned', { sheet })).toBe("Poisoned · from Nettle's sheet");
    expect(badgeTip('poisoned', {})).toBe('Poisoned · set by the DM');
    expect(badgeTip('down', { sheet })).toBe('Down');
  });

  it('tells a condition the sheet said from one the DM set, once the sheet has said what it holds', () => {
    const said = { ...sheet, conditions: ['poisoned'] };
    expect(badgeTip('poisoned', { sheet: said })).toBe("Poisoned · from Nettle's sheet");
    expect(badgeTip('prone', { sheet: said })).toBe('Prone · set by the DM');
    // The sheet said none: everything on the token is the DM's.
    expect(badgeTip('poisoned', { sheet: { ...sheet, conditions: [] } })).toBe('Poisoned · set by the DM');
    // A link made before the sheet's conditions were kept reads as it always did.
    expect(badgeTip('prone', { sheet })).toBe("Prone · from Nettle's sheet");
    expect(badgeTip('concentrating', { concentration: 'Bless', sheet: said })).toBe('Concentrating on Bless');
  });

  it('names the spell concentrated on, and the exhaustion level the sheet gave', () => {
    expect(badgeTip('concentrating', { concentration: 'Bless' })).toBe('Concentrating on Bless');
    expect(badgeTip('exhaustion', { sheet: { ...sheet, exhaustion: 2 } })).toBe("Exhaustion 2 · from Nettle's sheet");
  });

  it('names what the "+N" hides', () => {
    expect(overflowTip(['blinded', 'poisoned', 'exhaustion'], { sheet: { ...sheet, exhaustion: 1 } })).toBe('Blinded, Poisoned, Exhaustion 1');
  });

  it('words temporary hit points, death saves and the link', () => {
    expect(tempTip(5)).toBe('5 temporary hit points');
    expect(tempTip(1)).toBe('1 temporary hit point');
    expect(deathSaveTip({ passed: 1, failed: 1 })).toBe('Death saves: 1 passed, 1 failed');
    expect(linkTip(sheet)).toBe("Follows Nettle's D&D Beyond sheet");
    // The age reads off when the table last wrote from the sheet.
    expect(linkTip({ ...sheet, syncedAt: 1_000_000 }, 1_000_000 + 120_000)).toBe("Follows Nettle's D&D Beyond sheet · updated 2 minutes ago");
    expect(linkTip({ ...sheet, syncedAt: 1_000_000 }, 1_000_000 + 10_000)).toBe("Follows Nettle's D&D Beyond sheet · updated just now");
    expect(linkTip({ ...sheet, syncedAt: 1_000_000 }, 1_000_000 - 5_000)).toBe("Follows Nettle's D&D Beyond sheet · updated just now");
    expect(agoWords(10_000)).toBe('just now');
    expect(agoWords(3_600_000)).toBe('1 hour ago');
  });

  it('reads the temporary strip as a share of the maximum, and none without it', () => {
    expect(tempShare({ hp: { current: 22, max: 22, temp: 5 } })).toBeCloseTo(5 / 22);
    expect(tempShare({ hp: { current: 22, max: 22, temp: 90 } })).toBe(1);
    expect(tempShare({ hp: { current: 22, max: 22 } })).toBe(0);
    expect(tempShare({})).toBe(0);
  });

  it('shows death saves only on a downed token that has some', () => {
    expect(deathSavesOf({ hp: { current: 0, max: 17 }, deathSaves: { passed: 1, failed: 1 } })).toEqual({ passed: 1, failed: 1 });
    expect(deathSavesOf({ hp: { current: 3, max: 17 }, deathSaves: { passed: 1, failed: 1 } })).toBeNull();
    expect(deathSavesOf({ hp: { current: 0, max: 17 } })).toBeNull();
  });

  it('says the class and level the way a sheet gives them', () => {
    expect(classLevel({ classes: [{ name: 'Rogue', level: 3 }] })).toBe('Rogue 3');
    expect(classLevel({ classes: [{ name: 'Fighter', level: 3 }, { name: 'Wizard', level: 2 }] })).toBe('Fighter 3 / Wizard 2');
    expect(classLevel({ level: 4 })).toBe('Level 4');
    expect(classLevel({})).toBe('');
  });

  it('lists every mark of a token for the map’s hover, and nothing for a bare one', () => {
    expect(
      markTips({ hp: { current: 0, max: 17, temp: 3 }, conditions: ['prone'], deathSaves: { passed: 1, failed: 0 }, sheet }),
    ).toEqual([
      'Down',
      "Prone · from Nettle's sheet",
      '3 temporary hit points',
      'Death saves: 1 passed, 0 failed',
      "Follows Nettle's D&D Beyond sheet",
    ]);
    expect(markTips({})).toEqual([]);
  });

  it('reads a character saved before the sheet link without error', () => {
    // No sheet, no concentration, no death saves, no temporary hit points: every field optional.
    expect(() => markTips({ hp: { current: 4, max: 9 }, conditions: ['poisoned'] })).not.toThrow();
    expect(markTips({ hp: { current: 4, max: 9 }, conditions: ['poisoned'] })).toEqual(['Poisoned · set by the DM']);
  });
});
