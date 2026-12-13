import { describe, expect, it } from 'vitest';
import { SHEET_CHARACTER, SHEET_CHARACTER_STATS } from './beyond20.fixtures';
import { parseSheetCharacter, sheetSummary } from './sheetCharacter';

describe('parseSheetCharacter', () => {
  it('reads the whole character a sheet update carries', () => {
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, 'temp-hp': 4, conditions: ['Poisoned'], exhaustion: 1 })).toEqual({
      sheet: {
        name: 'Nettle',
        id: '4711',
        url: 'https://www.dndbeyond.com/characters/4711',
        avatar: 'https://www.dndbeyond.com/avatars/1/2/nettle.jpeg',
        classes: [{ name: 'Rogue', level: 3 }],
        level: 3,
        race: 'Halfling',
        exhaustion: 1,
      },
      hp: { max: 22, current: 22, temp: 4 },
      ac: 15,
      speed: 25,
      conditions: ['poisoned', 'exhaustion'],
    });
  });

  it('is a PC only: a monster, a vehicle or junk is not a character', () => {
    for (const type of ['Monster', 'Vehicle', 'Creature', 'spell', undefined]) {
      expect(parseSheetCharacter({ ...SHEET_CHARACTER, type })).toBeUndefined();
    }
    for (const junk of [undefined, null, 'x', [], 7]) expect(parseSheetCharacter(junk)).toBeUndefined();
  });

  it('needs a name and an id, since a sync names its sheet by id', () => {
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, id: undefined })).toBeUndefined();
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, id: 'x'.repeat(41) })).toBeUndefined();
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, name: '  ' })).toBeUndefined();
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, id: 4711 })?.sheet.id).toBe('4711');
  });

  it('leaves out what is not usable, each part on its own', () => {
    const c = parseSheetCharacter({
      type: 'Character',
      name: 'Nettle',
      id: '1',
      hp: 'lots',
      'max-hp': 22,
      ac: 'high',
      speed: -5,
      level: 'three',
      classes: { Rogue: 'x', Wizard: '99' },
      conditions: ['Homebrewed', 3, null],
    });
    expect(c).toEqual({ sheet: { name: 'Nettle', id: '1' }, conditions: [] });
  });

  it('keeps hit points inside the pool, and temporary ones only when there are some', () => {
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, hp: -3 })?.hp).toEqual({ max: 22, current: 0 });
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, hp: 40 })?.hp).toEqual({ max: 22, current: 22 });
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, 'max-hp': 0 })?.hp).toBeUndefined();
  });

  it('caps what the server would refuse: six classes at most, a name and a race by length', () => {
    const many = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`C${i}`, '1']));
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, classes: many })?.sheet.classes).toBeUndefined();
    const long = parseSheetCharacter({ ...SHEET_CHARACTER, name: 'N'.repeat(100), race: 'R'.repeat(100) });
    expect(long?.sheet.name).toHaveLength(60);
    expect(long?.sheet.race).toHaveLength(40);
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, url: 'u'.repeat(301) })?.sheet.url).toBeUndefined();
  });

  it('takes the level from the classes when the sheet gives none', () => {
    expect(parseSheetCharacter({ ...SHEET_CHARACTER, level: undefined, classes: { Fighter: '3', Wizard: '2' } })?.sheet.level).toBe(5);
  });

  it('reads abilities, proficiency and spell numbers off the sheet', () => {
    expect(parseSheetCharacter(SHEET_CHARACTER_STATS)?.stats).toEqual({
      abilities: {
        str: { score: 8, mod: -1 },
        dex: { score: 18, mod: 4 },
        con: { score: 14, mod: 2 },
        int: { score: 12, mod: 1 },
        wis: { score: 13, mod: 1 },
        cha: { score: 10, mod: 0 },
      },
      proficiency: 2,
      spellcasting: [{ name: 'Wizard', dc: 11, attack: 3 }],
    });
    expect(parseSheetCharacter(SHEET_CHARACTER)?.stats).toBeUndefined();
  });

  it('leaves out each sheet number that does not fit, and never throws', () => {
    const c = parseSheetCharacter({
      ...SHEET_CHARACTER,
      abilities: [['Strength', 'STR', 'ten', '+0'], ['Luck', 'LCK', '10', '+0'], 'x', ['Wisdom', 'WIS', '13', '+1']],
      proficiency: '+9',
      spell_saves: { Cleric: 'high' },
      spell_attacks: 'x',
    });
    expect(c?.stats).toEqual({ abilities: { wis: { score: 13, mod: 1 } } });
    for (const junk of [null, 7, 'x', {}, [[]]]) {
      expect(parseSheetCharacter({ ...SHEET_CHARACTER, abilities: junk, proficiency: junk, spell_saves: junk })?.stats).toBeUndefined();
    }
  });
});

describe('sheetSummary', () => {
  it('says the race and the classes the way the card does', () => {
    expect(sheetSummary({ race: 'Halfling', classes: [{ name: 'Rogue', level: 3 }] })).toBe('Halfling Rogue 3');
    expect(sheetSummary({ classes: [{ name: 'Fighter', level: 3 }, { name: 'Wizard', level: 2 }] })).toBe('Fighter 3 / Wizard 2');
    expect(sheetSummary({ race: 'Elf', level: 4 })).toBe('Elf Level 4');
    expect(sheetSummary({})).toBe('');
  });
});
