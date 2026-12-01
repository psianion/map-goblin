import { describe, expect, it } from 'vitest';
import { DM, seat, sent, token } from '../tokens/playTestSeat';
import { afterDamage, applyDamage, applyHealing, changed, damageGroups, healingOf } from './applyDamage';

describe('the amounts of a roll', () => {
  it('groups damage by type in the order rolled, a critical entry adding to its type', () => {
    expect(
      damageGroups([
        { amount: 7, type: 'piercing' },
        { amount: 8, type: 'cold' },
        { amount: 4, type: 'piercing', crit: true },
        { amount: 6, healing: true },
        { amount: 3 },
      ]),
    ).toEqual([
      { type: 'piercing', amount: 11 },
      { type: 'cold', amount: 8 },
      { type: 'damage', amount: 3 },
    ]);
  });

  it('halves rounding down, doubles, and leaves the rest alone', () => {
    expect(changed(9, 'half')).toBe(4);
    expect(changed(1, 'half')).toBe(0);
    expect(changed(9, 'double')).toBe(18);
    expect(changed(9, undefined)).toBe(9);
  });

  it('keeps a heal and temporary hit points apart', () => {
    expect(healingOf([{ amount: 6, healing: true }, { amount: 5, type: 'temp hp', healing: true }, { amount: 9, type: 'fire' }])).toEqual({ heal: 6, temp: 5 });
    expect(healingOf([])).toEqual({ heal: 0, temp: 0 });
  });

  it('lets temporary hit points take a hit first, as the table does', () => {
    expect(afterDamage({ current: 10, max: 20, temp: 4 }, 3)).toEqual({ current: 10, temp: 1 });
    expect(afterDamage({ current: 10, max: 20, temp: 4 }, 9)).toEqual({ current: 5, temp: 0 });
    expect(afterDamage({ current: 10, max: 20 }, 99)).toEqual({ current: 0, temp: 0 });
  });
});

describe('applying', () => {
  const goblin = token({ id: 'g', name: 'Goblin', hp: { current: 7, max: 7, temp: 2 } });

  it('sends the total as damage and one DM-only line with the new hit points', () => {
    const spy = seat({}, DM);
    applyDamage([goblin, token({ id: 'statue', name: 'Statue' })], 5, { source: "Willow's Fire Bolt", note: '' });
    expect(sent(spy)).toEqual([
      ['tokens', 'damage', { targets: ['g'], amount: 5 }],
      ['rolls', 'post', { source: 'manual', mode: 'gmonly', text: "Goblin takes 5 from Willow's Fire Bolt (7/7 to 4/7)" }],
    ]);
  });

  it('sends nothing for a total of nothing or for tokens with no hit points', () => {
    const spy = seat({}, DM);
    applyDamage([goblin], 0, { source: 'x', note: '' });
    applyDamage([token({ id: 'statue' })], 5, { source: 'x', note: '' });
    applyHealing([goblin], 0, 0, 'x');
    expect(spy).not.toHaveBeenCalled();
  });

  it('heals and sets temporary hit points together, the update carrying what the heal made', () => {
    const spy = seat({}, DM);
    applyHealing([token({ id: 'g', name: 'Goblin', hp: { current: 3, max: 7 } })], 2, 4, "Moss's Aid");
    expect(sent(spy)).toEqual([
      ['tokens', 'heal', { targets: ['g'], amount: 2 }],
      ['tokens', 'update', { id: 'g', hp: { max: 7, current: 5, temp: 4 } }],
      ['rolls', 'post', { source: 'manual', mode: 'gmonly', text: "Goblin regains 2 and gains 4 temporary hit points from Moss's Aid" }],
    ]);
  });
});
