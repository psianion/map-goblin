import { describe, expect, it } from 'vitest';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { RollEvent } from '@dnd/mechanics/rolls';
import type { CombatChip } from '../initiative/useCombatBar';
import { fightRail, railEntries, railKeyOf, railMarks, ringArcs, seatRolls, seenWords, since } from './railData';
import { BRAM, DM, SCENE, YARA, def, token, tokensState } from './playTestSeat';

const CASS: PlayerInfo = { identityId: 'p-cass', name: 'Cass', role: 'player', connected: true };
const bramDef = def({ id: 'd-bram', name: 'Bram', kind: 'pc', ownerIdentityId: BRAM.identityId });
const yaraDef = def({ id: 'd-yara', name: 'Yara', kind: 'pc', ownerIdentityId: YARA.identityId });
const bramToken = token({ id: 't-bram', name: 'Bram', kind: 'pc', defId: 'd-bram', ownerId: BRAM.identityId });
const loose = [token({ id: 't-zed', name: 'Zed', kind: 'pc' }), token({ id: 't-ash', name: 'Ash', kind: 'pc' })];
const goblin = token({ id: 't-gob', name: 'Goblin' });

describe('the rail’s entries (plan 6.1)', () => {
  const players = [DM, BRAM, YARA, CASS];
  const state = tokensState([goblin, bramToken, ...loose], [bramDef, yaraDef]);

  it('one per player seat in roster order, with its character and its token, then the PC tokens no seat holds, by name', () => {
    const entries = railEntries(players, state, SCENE, DM.identityId);
    expect(entries.map((e) => e.key)).toEqual([BRAM.identityId, YARA.identityId, CASS.identityId, 'token:t-ash', 'token:t-zed']);
    expect(entries[0]).toMatchObject({ def: bramDef, token: { id: 't-bram' }, mine: false });
    // Yara's character is not on the map; Cass has none.
    expect(entries[1]!.def).toBe(yaraDef);
    expect(entries[1]!.token).toBeUndefined();
    expect(entries[2]!.def).toBeUndefined();
  });

  it('puts a player’s own entry first, marked as theirs', () => {
    const entries = railEntries(players, state, SCENE, YARA.identityId);
    expect(entries.map((e) => e.key).slice(0, 2)).toEqual([YARA.identityId, BRAM.identityId]);
    expect(entries[0]!.mine).toBe(true);
  });

  it('leaves out a seat a player left behind on their way back in', () => {
    const twin: PlayerInfo = { identityId: 'p-bram-old', name: BRAM.name, role: 'player', connected: false };
    expect(railEntries([DM, twin, BRAM], state, SCENE).map((e) => e.key)).not.toContain('p-bram-old');
  });

  it('finds the rail key of a PC token', () => {
    const entries = railEntries(players, state, SCENE);
    expect(railKeyOf(entries, 't-bram')).toBe(BRAM.identityId);
    expect(railKeyOf(entries, 't-zed')).toBe('token:t-zed');
    expect(railKeyOf(entries, 't-gob')).toBeUndefined();
  });
});

describe('what a portrait says (plan 6.2)', () => {
  it('draws the hit point arc, the danger hue at a third or less, and temporary hit points', () => {
    expect(ringArcs({})).toBeNull();
    const full = ringArcs({ hp: { current: 30, max: 30 } })!;
    expect(full).toMatchObject({ danger: false, temp: null, empty: false });
    expect(ringArcs({ hp: { current: 10, max: 30 } })!.danger).toBe(true);
    expect(ringArcs({ hp: { current: 0, max: 30 } })!.empty).toBe(true);
    expect(ringArcs({ hp: { current: 20, max: 30, temp: 6 } })!.temp).not.toBeNull();
  });

  it('shows two marks, then how many more', () => {
    expect(railMarks({ conditions: ['poisoned', 'prone', 'frightened'], concentration: 'Bless' })).toEqual({
      shown: ['concentrating', 'prone'],
      more: ['frightened', 'poisoned'],
    });
    // Down takes Unconscious's place.
    expect(railMarks({ hp: { current: 0, max: 9 }, conditions: ['unconscious'] }).shown).toEqual(['down']);
  });
});

describe('the card’s rolls and bonuses seen (plan 6.3)', () => {
  const roll = (over: Partial<RollEvent>): RollEvent => ({
    id: String(Math.random()),
    at: 1_000,
    identityId: BRAM.identityId,
    playerName: 'Sam',
    source: 'dndbeyond',
    visibility: 'public',
    ...over,
  });

  it('keeps a seat’s last three rolls with a total, newest first, and no sheet notes', () => {
    const log = [
      roll({ subject: 'Stealth', total: 14 }),
      roll({ title: 'Longsword: Attack', total: 19 }),
      roll({ kind: 'sheet-hp', text: 'note' }),
      roll({ identityId: YARA.identityId, subject: 'Arcana', total: 7 }),
      roll({ subject: 'Perception', total: 12 }),
      roll({ formula: '1d6', total: 4 }),
    ];
    expect(seatRolls(log, BRAM.identityId).map((r) => [r.what, r.total])).toEqual([
      ['1d6', 4],
      ['Perception', 12],
      ['Longsword: Attack', 19],
    ]);
    expect(seatRolls(undefined, BRAM.identityId)).toEqual([]);
  });

  it('names the bonuses seen in words', () => {
    expect(seenWords({ skills: { 'sleight of hand': 7 }, saves: { dex: 4, wis: -1 }, initiative: 3 })).toEqual([
      'Sleight of Hand +7',
      'Dex save +4',
      'Wis save -1',
      'Initiative +3',
    ]);
    expect(seenWords(undefined)).toEqual([]);
  });

  it('says how long ago', () => {
    expect(since(0, 120_000)).toBe('2 minutes ago');
  });
});

describe('the rail in a fight (turn-rail plan 2)', () => {
  const players = [DM, BRAM, YARA, CASS];
  const entries = railEntries(players, tokensState([goblin, bramToken, ...loose], [bramDef, yaraDef]), SCENE, DM.identityId);
  const chip = (key: string, over: Partial<CombatChip> = {}): CombatChip => ({
    key,
    name: key,
    kind: 'npc',
    initiative: 10,
    identityId: null,
    tokenId: null,
    imageAssetId: null,
    hp: null,
    down: false,
    current: false,
    floor: null,
    unseen: false,
    ...over,
  });
  // Bram by his token, Yara (not on the map) by her seat, a goblin token and a hand-typed row.
  const order = [
    chip('e-gob', { tokenId: 't-gob' }),
    chip('e-bram', { kind: 'pc', tokenId: 't-bram', identityId: BRAM.identityId }),
    chip('e-yara', { kind: 'pc', identityId: YARA.identityId }),
    chip('e-wolf'),
  ];
  const running = (turn: number) => ({ active: true, gathering: false, current: turn, order: order.map((c, i) => ({ ...c, current: i === turn })) });
  const keys = (r: ReturnType<typeof fightRail>) => r?.fighters.map((f) => f.key);

  it('is nothing outside a fight', () => {
    expect(fightRail(entries, { active: false, gathering: false, current: -1, order: [] }, null)).toBeNull();
  });

  it('matches fighters to rail entries by token, or by seat for a PC row with no token; the rest get fight keys', () => {
    const r = fightRail(entries, running(0), null)!;
    expect(keys(r)).toEqual(['fight:e-gob', BRAM.identityId, YARA.identityId, 'fight:e-wolf']);
    expect(r.fighters[1]!.entry?.token?.id).toBe('t-bram');
    expect(r.fighters[0]!.entry).toBeUndefined();
    // Not in the fight, in their usual order.
    expect(r.rest.map((e) => e.key)).toEqual([CASS.identityId, 'token:t-ash', 'token:t-zed']);
  });

  it('puts the current turn first, then the order after it, wrapping', () => {
    const r = fightRail(entries, running(2), null)!;
    expect(keys(r)).toEqual([YARA.identityId, 'fight:e-wolf', 'fight:e-gob', BRAM.identityId]);
    expect(r.fighters.map((f) => f.current)).toEqual([true, false, false, false]);
    expect(keys(fightRail(entries, running(3), null))).toEqual(['fight:e-wolf', 'fight:e-gob', BRAM.identityId, YARA.identityId]);
  });

  it('keeps the stored order with no current while initiative is rolled', () => {
    const r = fightRail(entries, { active: true, gathering: true, current: -1, order }, 'e-yara')!;
    expect(keys(r)).toEqual(['fight:e-gob', BRAM.identityId, YARA.identityId, 'fight:e-wolf']);
    expect(r.fighters.some((f) => f.current)).toBe(false);
  });

  it('during a turn this seat is not sent, keeps the rotation it last saw with no ring; the stored order when that one has gone or was never seen', () => {
    const hidden = { active: true, gathering: false, current: -1, order };
    const r = fightRail(entries, hidden, 'e-yara')!;
    expect(keys(r)).toEqual([YARA.identityId, 'fight:e-wolf', 'fight:e-gob', BRAM.identityId]);
    expect(r.fighters.some((f) => f.current)).toBe(false);
    expect(keys(fightRail(entries, hidden, 'e-gone'))).toEqual(['fight:e-gob', BRAM.identityId, YARA.identityId, 'fight:e-wolf']);
    expect(keys(fightRail(entries, hidden, null))).toEqual(['fight:e-gob', BRAM.identityId, YARA.identityId, 'fight:e-wolf']);
  });

  it('uses each rail entry at most once', () => {
    const twice = [chip('e-1', { kind: 'pc', tokenId: 't-bram' }), chip('e-2', { kind: 'pc', tokenId: 't-bram' }), chip('e-3', { kind: 'pc', identityId: YARA.identityId }), chip('e-4', { kind: 'pc', identityId: YARA.identityId })];
    const r = fightRail(entries, { active: true, gathering: false, current: 0, order: twice }, null)!;
    expect(keys(r)).toEqual([BRAM.identityId, 'fight:e-2', YARA.identityId, 'fight:e-4']);
  });
});
