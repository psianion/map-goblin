import { describe, expect, it } from 'vitest';
import { ROLL_KINDS } from '@dnd/mechanics/rolls';
import { KIND_MARK, cleanFacts, damageWord, isTempHp, readSheetRoll, rollLabel, spellLevel } from './rollKinds';

describe('readSheetRoll', () => {
  it('reads a row saved before kinds as nothing at all', () => {
    expect(readSheetRoll({ id: 'r1', at: 1, playerName: 'Aino', visibility: 'public', title: 'Stealth', total: 17 })).toBeUndefined();
    expect(readSheetRoll(undefined)).toBeUndefined();
    expect(readSheetRoll('text')).toBeUndefined();
    expect(readSheetRoll({ kind: 'from-a-newer-build' })).toBeUndefined();
  });

  it('reads what the kind carries, and drops what is malformed', () => {
    const roll = readSheetRoll({
      kind: 'attack',
      subject: 'Longsword',
      characterName: 'Fenwick',
      playerName: 'Ravi',
      nat: 20,
      toHit: 25,
      damage: [{ amount: 9, type: 'slashing' }, { amount: 'many' }, { amount: 4, type: 'slashing', crit: true }, null],
      spell: { castAt: '3rd', concentration: true, range: 7 },
      visibility: 'public',
    });
    expect(roll).toEqual({
      kind: 'attack',
      subject: 'Longsword',
      character: 'Fenwick',
      player: 'Ravi',
      nat: 20,
      toHit: 25,
      damage: [
        { amount: 9, type: 'slashing' },
        { amount: 4, type: 'slashing', crit: true },
      ],
      spell: { castAt: '3rd', concentration: true },
      mode: 'public',
    });
  });

  it('reads who may see it from the mode, or from the visibility of a row that has none', () => {
    expect(readSheetRoll({ kind: 'skill', visibility: 'private' })?.mode).toBe('dm');
    expect(readSheetRoll({ kind: 'skill', visibility: 'private', mode: 'gmonly' })?.mode).toBe('gmonly');
    expect(readSheetRoll({ kind: 'skill', visibility: 'public' })?.mode).toBe('public');
  });

  it('keeps a card only on a shown roll, and its picture only from D&D Beyond', () => {
    const card = { what: 'portrait', name: 'Willow', facts: ['Elf', 7], image: 'https://www.dndbeyond.com/a.png' };
    expect(readSheetRoll({ kind: 'shown', card })?.card).toEqual({ what: 'portrait', name: 'Willow', facts: ['Elf'], image: 'https://www.dndbeyond.com/a.png' });
    expect(readSheetRoll({ kind: 'shown', card: { ...card, image: 'https://evil.example/a.png' } })?.card).not.toHaveProperty('image');
    expect(readSheetRoll({ kind: 'attack', card })).not.toHaveProperty('card');
    expect(readSheetRoll({ kind: 'shown', card: { what: 'other', name: 'x', facts: [] } })).not.toHaveProperty('card');
  });
});

describe('cleanFacts', () => {
  it('drops blanks and repeats whatever their case, and starts each fact with a capital', () => {
    expect(cleanFacts(['action', 'action'])).toEqual(['Action']);
    expect(cleanFacts([' ', '', 'Rogue 1', 'class', 'CLASS', 'consumable, heal'])).toEqual(['Rogue 1', 'Class', 'Consumable, heal']);
    expect(cleanFacts([])).toEqual([]);
  });

  it('reads a card saved with the repeats as one fact', () => {
    const card = { what: 'trait', name: 'Breath Weapon', facts: ['action', 'action'] };
    expect(readSheetRoll({ kind: 'shown', card })?.card?.facts).toEqual(['Action']);
  });
});

describe('words', () => {
  it('gives every kind a mark and words', () => {
    for (const kind of ROLL_KINDS) expect(KIND_MARK[kind].words).toBeTruthy();
  });

  it('labels a check or a save by what it checks, and a spell by the level it was cast at', () => {
    expect(rollLabel({ kind: 'skill', subject: 'Stealth' })).toBe('Stealth');
    expect(rollLabel({ kind: 'ability', subject: 'Strength' })).toBe('Strength check');
    expect(rollLabel({ kind: 'save', subject: 'Wisdom' })).toBe('Wisdom save');
    expect(rollLabel({ kind: 'initiative' })).toBe('Initiative');
    expect(rollLabel({ kind: 'attack' })).toBeUndefined();
    expect(spellLevel({ castAt: '3rd', levelSchool: '1st Level Evocation' })).toBe('3rd level');
    expect(spellLevel({ levelSchool: '1st Level Evocation' })).toBe('1st level');
    expect(spellLevel({ levelSchool: 'Evocation Cantrip' })).toBeUndefined();
    expect(spellLevel(undefined)).toBeUndefined();
  });

  it('names a damage entry, and tells temporary hit points from a heal', () => {
    expect(damageWord({ amount: 4, type: 'cold' })).toBe('cold');
    expect(damageWord({ amount: 4, type: 'cold', crit: true })).toBe('critical cold');
    expect(damageWord({ amount: 4, healing: true })).toBe('healing');
    expect(isTempHp({ amount: 5, type: 'temp hp', healing: true })).toBe(true);
    expect(isTempHp({ amount: 5, healing: true })).toBe(false);
    expect(isTempHp({ amount: 5, type: 'temp hp' })).toBe(false);
  });
});
