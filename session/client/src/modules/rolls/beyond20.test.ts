import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RollCard } from '@dnd/mechanics/rolls';
import type { TokenDef } from '@dnd/mechanics/tokens';
import { useDetectedSheet } from '../../session/detectedSheet';
import { useSessionStore } from '../../session/store';
import { BRAM, DM, SCENE, def, seat, sent, token, tokensState } from '../tokens/playTestSeat';
import { translateRenderedRoll } from './beyond20';
import { useUnsent } from './unsent';
import {
  ABILITY_ROLL,
  ATTACK_ROLL,
  CHAT_MESSAGE,
  DAGGER_ATTACK,
  DAGGER_DAMAGE,
  DAMAGE_ROLL,
  DEATH_SAVE_ROLL,
  HIDDEN_NAMES_EMPTY_ROLL,
  HIDDEN_NAMES_ROLL,
  HIT_DICE_ROLL,
  INITIATIVE_ROLL,
  MALFORMED,
  NAT1_ATTACK,
  NAT20_ROLL,
  NAT20_SPELL_ATTACK,
  OBJECT_CHARACTER_ROLL,
  OVERLONG_ROLL,
  SAVE_ROLL,
  SHEET_CHARACTER,
  SHEET_CHARACTER_STATS,
  SHORTSWORD_ATTACK,
  SHOWN_ACTION,
  SHOWN_ITEM,
  SHOWN_PORTRAIT,
  SHOWN_SPELL,
  SHOWN_TRAIT,
  SKILL_CHECK_ADVANTAGE,
  SKILL_ROLL,
  TABLE_ROLL,
  UPDATE_CONDITIONS_DETAIL,
  UPDATE_HP_DETAIL,
  WHISPER_ROLL,
  sheetConditionsDetail,
  sheetHpDetail,
  sheetRoll,
} from './beyond20.fixtures';

/** The same roll with no `type`: one the table has no kind for, which keeps the line it always had. */
const untyped = (detail: { request: object }[]) => detail.map((r) => ({ ...r, request: { ...r.request, type: undefined } }));

const resetSheetStore = () =>
  useDetectedSheet.setState({ sheet: null, dismissed: new Set(), connected: false, character: null, heardAt: null });

describe('Beyond20 → rolls:post translation', () => {
  it('reads an attack roll', () => {
    expect(translateRenderedRoll(ATTACK_ROLL)).toEqual({
      source: 'dndbeyond',
      characterName: 'Thalia Brightwood',
      title: 'Longsword: Attack',
      formula: '1d20 + 7',
      breakdown: 'd20 17 +7',
      total: 24,
      visibility: 'public',
      kind: 'attack',
      subject: 'Longsword',
      toHit: 24,
      damage: [{ amount: 9, type: 'slashing' }],
    });
  });

  it('marks a natural 20 or 1 on a d20 only: the sheet flags the top and bottom face of any die', () => {
    const hitDie = (face: number, over: object = {}) =>
      sheetRoll({ type: 'hit-dice', name: 'd8' }, {
        title: 'Hit Dice',
        attack_rolls: [{ formula: '1d8 + 2', total: face + 2, discarded: false, 'critical-success': face === 8, 'critical-failure': face === 1, parts: [{ formula: '1d8', amount: 1, faces: 8, total: face, rolls: [{ roll: face }] }, '+', 2], ...over }],
      });
    for (const face of [1, 8]) {
      expect(translateRenderedRoll(hitDie(face)), String(face)).toMatchObject({ kind: 'hit-dice', total: face + 2 });
      expect(translateRenderedRoll(hitDie(face))?.nat).toBeUndefined();
      expect(translateRenderedRoll(hitDie(face, { parts: undefined }))?.nat).toBeUndefined();
    }
    // A d20 that lists no dice is still taken at the sheet's word.
    expect(translateRenderedRoll(NAT20_ROLL)?.nat).toBe(20);
  });

  it('takes the kept d20 on an advantage roll, not the discarded one, and marks the formula', () => {
    const post = translateRenderedRoll(untyped(SKILL_CHECK_ADVANTAGE));
    expect(post).toMatchObject({
      total: 27,
      title: 'Stealth Check',
      formula: '1d20 + 9 (adv)',
      breakdown: '12 ✗ / 27',
    });
  });

  it('writes the dice of a kept roll and the one it dropped, so the line shows both', () => {
    const die = (face: number, discarded: boolean) => ({
      formula: '1d20 + 9',
      total: face + 9,
      discarded,
      parts: [{ formula: '1d20', total: face, faces: 20, rolls: [{ roll: face }] }, '+', 9],
    });
    const adv = sheetRoll({ type: 'skill', name: 'Stealth', advantage: 3 }, { title: 'Stealth Check', attack_rolls: [die(6, true), die(18, false)] });
    expect(translateRenderedRoll(adv)).toMatchObject({ total: 27, breakdown: 'd20 18 ✗6 +9' });
    const both = sheetRoll({ type: 'skill', name: 'Stealth', advantage: 1 }, { title: 'Stealth Check', attack_rolls: [die(6, false), die(18, false)] });
    expect(translateRenderedRoll(both)?.breakdown).toBe('d20 6 +9 / d20 18 +9');
  });

  it('marks a whispered roll private', () => {
    expect(translateRenderedRoll(WHISPER_ROLL)).toMatchObject({ visibility: 'private', total: 4 });
  });

  it('treats hide-names (whisper 3) as public', () => {
    expect(translateRenderedRoll(HIDDEN_NAMES_ROLL)).toMatchObject({ visibility: 'public' });
  });

  it('never leaks the real name past an empty hide-names replacement (HIGH)', () => {
    // `hidden-monster-replacement` can be set to "" — cap() treats that as absent, so a
    // naive fallback would read the uncensored `request.name` / `request.character` instead.
    const post = translateRenderedRoll(HIDDEN_NAMES_EMPTY_ROLL);
    expect(post?.title).toBeUndefined();
    expect(post?.characterName).toBeUndefined();
  });

  it('falls back to the damage roll when there is no attack roll, and leaves roll_info out of the result', () => {
    expect(translateRenderedRoll(untyped(DAMAGE_ROLL))).toMatchObject({
      formula: '8d6',
      total: 31,
      breakdown: 'Damage 31, Critical Damage 58',
    });
  });

  it('caps every string before it leaves the tab', () => {
    const post = translateRenderedRoll(OVERLONG_ROLL);
    expect(post?.characterName).toHaveLength(60);
    expect(post?.title).toHaveLength(100);
    expect(post?.formula).toHaveLength(100);
    expect(post?.breakdown?.length).toBeLessThanOrEqual(200);
    expect(post?.description).toHaveLength(2000);
  });

  it('drops malformed detail silently', () => {
    for (const detail of MALFORMED) expect(translateRenderedRoll(detail)).toBeNull();
  });

  it('omits a non-numeric total instead of sending it', () => {
    const post = translateRenderedRoll([
      { title: 'Description only', attack_rolls: [{ formula: '1d20', total: 'seventeen' }] },
    ]);
    expect(post).toMatchObject({ title: 'Description only' });
    expect(post?.total).toBeUndefined();
  });

  it('accepts character as a string (the live shape)', () => {
    expect(translateRenderedRoll(ATTACK_ROLL)?.characterName).toBe('Thalia Brightwood');
  });

  it('accepts character as an object (the docs shape)', () => {
    expect(translateRenderedRoll(OBJECT_CHARACTER_ROLL)?.characterName).toBe('Grum the Unwise');
  });

  it('falls back to request.character.name when the top-level character is missing', () => {
    const post = translateRenderedRoll([
      {
        title: 'Perception',
        request: { character: { name: 'Fallback Name' } },
        attack_rolls: [{ formula: '1d20 + 3', total: 14, discarded: false }],
      },
    ]);
    expect(post?.characterName).toBe('Fallback Name');
  });

  it('reads total_damages Roll objects into the breakdown (regression: bug 2)', () => {
    // total_damages values are rolled Roll JSON objects, not strings — this is the fixture
    // that would have produced an empty breakdown before the fix.
    expect(translateRenderedRoll(untyped(ATTACK_ROLL))?.breakdown).toBe('Damage 9');
  });

  it('marks a natural 20 in the breakdown', () => {
    expect(translateRenderedRoll(untyped(NAT20_ROLL))?.breakdown).toBe('nat 20!');
  });

  it('suppresses total for a DOUBLE roll (two non-discarded d20s, no single "kept" one)', () => {
    const post = translateRenderedRoll([
      {
        title: 'Double Stealth Check',
        attack_rolls: [
          { formula: '1d20 + 9', total: 15, discarded: false },
          { formula: '1d20 + 9', total: 21, discarded: false },
        ],
      },
    ]);
    expect(post?.total).toBeUndefined();
    expect(post?.breakdown).toBe('15 / 21');
  });

  it('reads a bare numeric total_damages value', () => {
    const post = translateRenderedRoll([{ title: 'Numeric damage', total_damages: { Damage: 12 } }]);
    expect(post?.breakdown).toBe('Damage 12');
  });

  it('produces text (and posts, not null) for a chat-message roll', () => {
    const post = translateRenderedRoll(CHAT_MESSAGE);
    expect(post).not.toBeNull();
    expect(post?.text).toBe('The goblin flees!');
  });

  it('caps an overlong chat-message text instead of sending it uncapped', () => {
    const post = translateRenderedRoll([
      { request: { action: 'roll', type: 'chat-message', name: '', message: 'M'.repeat(400) } },
    ]);
    expect(post?.text).toHaveLength(200);
  });

  it('assembles description from source, attributes and description, newline-joined', () => {
    const post = translateRenderedRoll([
      {
        title: 'Fireball',
        source: 'Evocation Cantrip (Cast at 3rd Level)',
        attributes: { Range: '150 feet', 'Area of Effect': '20-foot radius' },
        description: 'A bright streak flashes...',
        attack_rolls: [{ formula: '1d20', total: 10, discarded: false }],
      },
    ]);
    expect(post?.description).toBe(
      'Evocation Cantrip (Cast at 3rd Level)\nRange: 150 feet\nArea of Effect: 20-foot radius\nA bright streak flashes...',
    );
  });
});

describe('Beyond20 listener', () => {
  it('sends rolls:post for an event dispatched on document', () => {
    const sendCommand = seat({}, BRAM);

    // Beyond20's own dispatch: `document`, non-bubbling. The listener is capture-phase.
    document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail: ATTACK_ROLL }));
    expect(sendCommand).toHaveBeenCalledWith(
      'rolls',
      'post',
      expect.objectContaining({ source: 'dndbeyond', total: 24 }),
    );

    // Junk on the same bus never reaches the wire.
    sendCommand.mockClear();
    document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail: [null] }));
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('posts nothing for a sheet that is not linked: not on a load, not on a reload, not for conditions', () => {
    const sendCommand = vi.fn();
    useSessionStore.setState({ sendCommand });
    document.dispatchEvent(new CustomEvent('Beyond20_UpdateHP', { detail: UPDATE_HP_DETAIL }));
    document.dispatchEvent(new CustomEvent('Beyond20_UpdateConditions', { detail: UPDATE_CONDITIONS_DETAIL }));
    const load = (hp: number) =>
      document.dispatchEvent(new CustomEvent('Beyond20_UpdateHP', { detail: [{ character: { ...SHEET_CHARACTER, id: 'k-reload' } }, 'Nettle', hp, 23, 0] }));
    load(23);
    load(23);
    load(15);
    document.dispatchEvent(
      new CustomEvent('Beyond20_UpdateConditions', { detail: [{ character: { ...SHEET_CHARACTER, id: 'k-cond' } }, 'Nettle', ['Poisoned'], 0] }),
    );
    expect(sendCommand).not.toHaveBeenCalled();
  });
});

describe('Beyond20 sheet detection (link-a-character-sheet)', () => {
  beforeEach(() => {
    useDetectedSheet.setState({ sheet: null, dismissed: new Set() });
    useSessionStore.setState({ sendCommand: vi.fn() });
  });

  it('stashes a Character-type payload off a rendered-roll (request.character)', () => {
    document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail: ATTACK_ROLL }));
    expect(useDetectedSheet.getState().sheet).toEqual({
      name: 'Thalia Brightwood',
      id: '12345',
      url: 'https://…',
    });
  });

  it('never stashes a Monster-type character — the DM rolling a stat block must not be offered a bind', () => {
    document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail: HIDDEN_NAMES_ROLL }));
    expect(useDetectedSheet.getState().sheet).toBeNull();
  });

  it('stashes a Character-type payload off Beyond20_UpdateHP (detail[0].character)', () => {
    document.dispatchEvent(
      new CustomEvent('Beyond20_UpdateHP', {
        detail: [
          {
            character: {
              name: 'Thalia Brightwood',
              type: 'Character',
              id: 'ddb-1',
              url: 'https://www.dndbeyond.com/characters/1',
            },
          },
          'Thalia Brightwood',
          24,
          38,
          5,
        ],
      }),
    );
    expect(useDetectedSheet.getState().sheet).toEqual({
      name: 'Thalia Brightwood',
      id: 'ddb-1',
      url: 'https://www.dndbeyond.com/characters/1',
    });
  });

  it('never stashes a Monster-type character off Beyond20_UpdateHP', () => {
    document.dispatchEvent(
      new CustomEvent('Beyond20_UpdateHP', {
        detail: [{ character: { name: 'Owlbear', type: 'Monster' } }, 'Owlbear', 40, 40, 0],
      }),
    );
    expect(useDetectedSheet.getState().sheet).toBeNull();
  });

  it('stashes off Beyond20_UpdateConditions the same way', () => {
    document.dispatchEvent(
      new CustomEvent('Beyond20_UpdateConditions', {
        detail: [
          { character: { name: 'Thalia Brightwood', type: 'Character' } },
          'Thalia Brightwood',
          ['Poisoned'],
          0,
        ],
      }),
    );
    expect(useDetectedSheet.getState().sheet).toEqual({ name: 'Thalia Brightwood' });
  });

  it('the latest detection wins — a second sheet replaces the first', () => {
    document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail: ATTACK_ROLL }));
    document.dispatchEvent(
      new CustomEvent('Beyond20_UpdateHP', {
        detail: [{ character: { name: 'Grum the Unwise', type: 'Character' } }, 'Grum', 10, 10, 0],
      }),
    );
    expect(useDetectedSheet.getState().sheet?.name).toBe('Grum the Unwise');
  });

  it('does not stash off a hide-names (whisper 3) roll, even for a PC character', () => {
    // request.character is the uncensored object (§6/§13) — a hidden roll must not let that
    // leak into shared state through "Link", so this checks the whisper===3 guard on its own,
    // separately from the Monster-type guard above.
    document.dispatchEvent(
      new CustomEvent('Beyond20_RenderedRoll', {
        detail: [
          {
            action: 'rendered-roll',
            request: {
              action: 'roll',
              type: 'attack',
              character: { name: 'Thalia Brightwood', type: 'Character', id: '12345' },
            },
            title: '???',
            character: '???',
            whisper: 3,
            attack_rolls: [{ formula: '1d20 + 7', total: 24, discarded: false }],
            total_damages: {},
          },
        ],
      }),
    );
    expect(useDetectedSheet.getState().sheet).toBeNull();
  });

  it('neither stashes nor throws on a junk character value (string, null, array)', () => {
    for (const junk of ['nope', null, ['nope']]) {
      expect(() =>
        document.dispatchEvent(
          new CustomEvent('Beyond20_UpdateHP', { detail: [{ character: junk }, 'Someone', 10, 10, 0] }),
        ),
      ).not.toThrow();
      expect(useDetectedSheet.getState().sheet).toBeNull();
    }
  });
});

describe('Beyond20 roll kinds and what rides with them', () => {
  it.each([
    [SKILL_ROLL, { kind: 'skill', subject: 'Perception', total: 17 }],
    [ABILITY_ROLL, { kind: 'ability', subject: 'Strength', total: 9 }],
    [SAVE_ROLL, { kind: 'save', subject: 'Wisdom', total: 9 }],
    [INITIATIVE_ROLL, { kind: 'initiative', total: 17 }],
    [DEATH_SAVE_ROLL(11), { kind: 'death-save', total: 11 }],
    [TABLE_ROLL, { kind: 'table', subject: 'Treasure Chest' }],
    [CHAT_MESSAGE, { kind: 'chat' }],
  ])('names the kind and the subject of %#', (detail, expected) => {
    expect(translateRenderedRoll(detail)).toMatchObject(expected);
  });

  it('leaves a plain roll type with no kind at all', () => {
    const custom = sheetRoll({ type: 'custom' }, { title: '2d6', attack_rolls: [{ formula: '2d6', total: 7, discarded: false }] });
    expect(translateRenderedRoll(custom)?.kind).toBeUndefined();
    expect(translateRenderedRoll(OVERLONG_ROLL)?.kind).toBeUndefined();
  });

  it('reads hit dice as healing', () => {
    expect(translateRenderedRoll(HIT_DICE_ROLL)).toMatchObject({ kind: 'hit-dice', damage: [{ amount: 6, healing: true }] });
  });

  it('puts the to-hit, the damage by type and a critical on an attack', () => {
    expect(translateRenderedRoll(SHORTSWORD_ATTACK)).toMatchObject({
      kind: 'attack',
      subject: 'Shortsword',
      toHit: 22,
      total: 22,
      damage: [{ amount: 7, type: 'piercing' }, { amount: 4, type: 'piercing', crit: true }],
    });
  });

  it('puts a spell attack’s facts, its natural 20 and its damage on the line', () => {
    expect(translateRenderedRoll(NAT20_SPELL_ATTACK)).toMatchObject({
      kind: 'spell',
      subject: 'Guiding Bolt',
      nat: 20,
      toHit: 26,
      damage: [{ amount: 14, type: 'radiant' }],
      spell: { levelSchool: '1st Level Evocation', castAt: '3rd', range: '120 feet', duration: '1 round', concentration: true },
    });
    expect(translateRenderedRoll(NAT20_SPELL_ATTACK)?.spell).not.toHaveProperty('ritual');
  });

  it('marks a natural 1, and trusts the die over the flag when the die is known', () => {
    expect(translateRenderedRoll(NAT1_ATTACK)).toMatchObject({ nat: 1 });
    // A crit range of 19 flags a 19 as a critical success; it is not a natural 20.
    const nineteen = sheetRoll(
      { type: 'attack', name: 'Shortsword' },
      { title: 'Shortsword: Attack', attack_rolls: [{ ...(SHORTSWORD_ATTACK[0].attack_rolls[0] as object), parts: [{ amount: 1, faces: 20, total: 19, rolls: [{ roll: 19 }] }], 'critical-success': true }] },
    );
    expect(translateRenderedRoll(nineteen)?.nat).toBeUndefined();
    // No die to read: the flag decides, as the breakdown marker always did.
    expect(translateRenderedRoll(NAT20_ROLL)?.nat).toBe(20);
  });

  it('turns Display to VTT into a shown card, one kind of card per type', () => {
    expect(translateRenderedRoll(SHOWN_SPELL)).toMatchObject({
      kind: 'shown',
      subject: 'Bless',
      card: {
        what: 'spell',
        name: 'Bless',
        facts: ['1st Level Enchantment', '1 action', '30 feet', 'Concentration, up to 1 minute', 'V, S, M (a sprinkling of holy water)'],
      },
      description: 'You bless up to three creatures of your choice within range.',
    });
    expect(translateRenderedRoll(SHOWN_ITEM)).toMatchObject({ kind: 'shown', card: { what: 'item', name: 'Potion of Healing', facts: ['Potion', 'Quantity 2', 'Consumable, heal'] } });
    expect(translateRenderedRoll(SHOWN_TRAIT)).toMatchObject({ kind: 'shown', card: { what: 'trait', name: 'Sneak Attack', facts: ['Rogue 1', 'Class'] } });
    expect(translateRenderedRoll(SHOWN_PORTRAIT)).toMatchObject({
      kind: 'shown',
      card: { what: 'portrait', name: 'Nettle', facts: [], image: 'https://www.dndbeyond.com/avatars/1/2/nettle.jpeg' },
    });
  });

  it('reads a real weapon attack as its dice, with neither roll_info nor the rules text on the line', () => {
    const post = translateRenderedRoll(DAGGER_ATTACK);
    expect(post).toMatchObject({ kind: 'attack', subject: 'Dagger', toHit: 19, formula: '1d20 + 4', breakdown: 'd20 15 +4' });
    expect(post?.breakdown).not.toContain('Mastery');
    expect(post).not.toHaveProperty('description');
  });

  it('reads a real damage-only roll as the damage by type and its dice', () => {
    const post = translateRenderedRoll(DAGGER_DAMAGE);
    expect(post).toMatchObject({ kind: 'attack', total: 4, damage: [{ amount: 4, type: 'piercing' }], breakdown: '1d4 2 +2' });
    expect(post).not.toHaveProperty('description');
  });

  it('writes the dice of an attack and its damage together, and drops a zero bonus', () => {
    const both = sheetRoll(
      { type: 'attack', name: 'Dagger' },
      {
        title: 'Dagger',
        attack_rolls: [{ formula: '1d20 + 0', total: 9, discarded: false, parts: [{ formula: '1d20', total: 9, faces: 20, rolls: [{ roll: 9 }] }, '+', 0] }],
        damage_rolls: [['Fire Damage', { formula: '2d6 - 1', total: 6, parts: [{ formula: '2d6', total: 7, faces: 6, rolls: [{ roll: 3 }, { roll: 4 }] }, '-', 1] }, 0]],
      },
    );
    expect(translateRenderedRoll(both)).toMatchObject({ breakdown: 'd20 9, 2d6 3,4 -1', damage: [{ amount: 6, type: 'fire' }] });
  });

  it('keeps the description only on a shown card, and drops it from every other kind', () => {
    expect(translateRenderedRoll(SHOWN_SPELL)?.description).toBe('You bless up to three creatures of your choice within range.');
    const spellWithRules = sheetRoll(
      { type: 'spell-attack', name: 'Fire Bolt' },
      { title: 'Fire Bolt', description: 'A mote of fire.', attack_rolls: [{ total: 14, discarded: false }] },
    );
    expect(translateRenderedRoll(spellWithRules)).toMatchObject({ kind: 'spell' });
    expect(translateRenderedRoll(spellWithRules)).not.toHaveProperty('description');
    // A roll with no kind is a plain line, and keeps what it had.
    expect(translateRenderedRoll(untyped(sheetRoll({}, { title: 'Fire Bolt', description: 'A mote of fire.' })))?.description).toBe('A mote of fire.');
  });

  it('gives a shown action one fact, worded for a reader, and does not say it twice in the description', () => {
    const post = translateRenderedRoll(SHOWN_ACTION);
    expect(post?.card).toEqual({ what: 'trait', name: 'Breath Weapon', facts: ['Action'] });
    expect(post?.description).toBe('You exhale destructive energy in a 15-foot cone.');
  });

  it('gives a shown card no facts when there is nothing to say', () => {
    const bare = sheetRoll({ type: 'trait', name: 'Darkvision', 'source-type': ' ' }, { title: 'Darkvision', source: '', description: 'See in the dark.' });
    expect(translateRenderedRoll(bare)?.card).toEqual({ what: 'trait', name: 'Darkvision', facts: [] });
  });

  it('sends a picture only from D&D Beyond, and a spell with rolls as a spell, not a card', () => {
    const elsewhere = sheetRoll(
      { type: 'avatar', name: 'Nettle', character: { ...SHEET_CHARACTER, avatar: 'https://dndbeyond.com.evil.test/a.png' } },
      { title: 'Nettle' },
    );
    expect(translateRenderedRoll(elsewhere)?.card).toEqual({ what: 'portrait', name: 'Nettle', facts: [] });
    const withRolls = sheetRoll(
      { type: 'spell-card', name: 'Fire Bolt' },
      { title: 'Fire Bolt', damage_rolls: [['Fire', { total: 5 }, {}]] },
    );
    expect(translateRenderedRoll(withRolls)).toMatchObject({ kind: 'spell', damage: [{ amount: 5, type: 'fire' }] });
    expect(translateRenderedRoll(withRolls)?.card).toBeUndefined();
  });

  it('keeps the kind and the numbers of a hide-names roll but never the names it hides', () => {
    const hidden = sheetRoll(
      { type: 'spell-attack', name: 'Bandit Captain’s Curse', 'level-school': 'Necromancy Cantrip', concentration: true },
      { title: '???', character: '???', whisper: 3, attack_rolls: [{ total: 18, discarded: false, parts: [] }], damage_rolls: [['Necrotic', { total: 6 }, {}]] },
    );
    const post = translateRenderedRoll(hidden);
    expect(post).toMatchObject({ kind: 'spell', toHit: 18, damage: [{ amount: 6, type: 'necrotic' }] });
    expect(post).not.toHaveProperty('subject');
    expect(post).not.toHaveProperty('spell');
    const shown = translateRenderedRoll(sheetRoll({ type: 'item', name: 'Secret Key' }, { title: '???', whisper: 3 }));
    expect(shown?.kind).toBeUndefined();
    expect(shown).not.toHaveProperty('card');
  });

  it('cuts every new field to the length the server accepts', () => {
    const long = sheetRoll(
      { type: 'spell-card', name: 'N'.repeat(300), 'level-school': 'L'.repeat(300), tags: ['t'] },
      { title: 'T', damage_rolls: Array.from({ length: 12 }, () => ['X'.repeat(90), { total: 3 }, {}]) },
    );
    const post = translateRenderedRoll(long);
    expect(post?.subject).toHaveLength(40);
    expect(post?.spell?.levelSchool).toHaveLength(40);
    expect(post?.damage).toHaveLength(8);
    expect(post?.damage?.[0].type).toHaveLength(20);
    const card = translateRenderedRoll(sheetRoll({ type: 'item', name: 'N'.repeat(300), 'item-type': 'I'.repeat(300) }, { title: 'T' }))?.card as RollCard;
    expect(card.name).toHaveLength(100);
    expect(card.facts[0]).toHaveLength(60);
  });

  it('drops a damage line that is not a whole number the server accepts', () => {
    const odd = sheetRoll(
      { type: 'attack', name: 'Odd' },
      { title: 'Odd', damage_rolls: [['Fire', { total: 4.5 }, {}], ['Cold', { total: -1 }, {}], ['Acid', { total: 99999 }, {}], ['Force', { total: 3 }, {}]] },
    );
    expect(translateRenderedRoll(odd)?.damage).toEqual([{ amount: 3, type: 'force' }]);
  });

  it('adds nothing for a roll with no type: the line is what it always was', () => {
    const post = translateRenderedRoll(HIDDEN_NAMES_ROLL.map((r) => ({ ...r, request: { ...r.request, type: undefined } })));
    expect(post).not.toHaveProperty('kind');
    expect(post).not.toHaveProperty('damage');
  });
});

describe('Beyond20 is optional', () => {
  beforeEach(() => resetSheetStore());

  it('hears nothing, sends nothing and leaves the sheet store untouched until Beyond20 says something', () => {
    const spy = seat({ tokens: tokensState([], []) }, BRAM);
    const { connected, character, heardAt, sheet } = useDetectedSheet.getState();
    expect({ connected, character, heardAt, sheet }).toEqual({ connected: false, character: null, heardAt: null, sheet: null });
    expect(spy).not.toHaveBeenCalled();
  });

  it.each(['Beyond20_Loaded', 'Beyond20_NewSettings'])('%s says it is connected, and sends nothing', (name) => {
    const spy = seat({ tokens: tokensState([], []) }, BRAM);
    document.dispatchEvent(new CustomEvent(name, { detail: [{}] }));
    expect(useDetectedSheet.getState().connected).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it('keeps the whole character of a sheet update for the lobby', () => {
    seat({ tokens: tokensState([], []) }, BRAM);
    document.dispatchEvent(new CustomEvent('Beyond20_UpdateHP', { detail: sheetHpDetail({ id: 'k-hear' }) }));
    const { connected, character, heardAt } = useDetectedSheet.getState();
    expect(connected).toBe(true);
    expect(heardAt).not.toBeNull();
    expect(character).toMatchObject({
      sheet: { name: 'Nettle', id: 'k-hear', race: 'Halfling', classes: [{ name: 'Rogue', level: 3 }], level: 3 },
      hp: { current: 22, max: 22 },
      ac: 15,
      speed: 25,
    });
  });
});

describe('a sheet roll that answers the DM’s request', () => {
  const ask = (over: Record<string, unknown> = {}) => ({
    log: [],
    requests: [{ id: 'q1', at: 0, label: 'Perception check', ability: 'perception', dc: 14, targets: [BRAM.identityId], results: [], shared: false, ...over }],
  });
  const fire = (detail: unknown) => document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail }));
  const d20 = (face: number, bonus: number) => ({
    formula: `1d20 + ${bonus}`,
    total: face + bonus,
    discarded: false,
    parts: [{ formula: '1d20', amount: 1, faces: 20, total: face, rolls: [{ roll: face }] }, '+', bonus],
  });
  const answers = (spy: ReturnType<typeof seat>) => sent(spy).filter(([m, a]) => m === 'rolls' && a === 'roll-result');
  const posts = (spy: ReturnType<typeof seat>) => sent(spy).filter(([m, a]) => m === 'rolls' && a === 'post');

  beforeEach(() => {
    resetSheetStore();
  });

  it('answers with the rolled total instead of posting a second line', () => {
    const spy = seat({ rolls: ask() }, BRAM);
    fire(SKILL_ROLL);
    expect(answers(spy)).toEqual([['rolls', 'roll-result', { requestId: 'q1', total: 17, formula: '1d20 + 5', breakdown: 'd20 12 +5' }]]);
    expect(posts(spy)).toEqual([]);
  });

  it('answers an ability check and a save the same way, each for its own kind', () => {
    let spy = seat({ rolls: ask({ id: 'q2', label: 'Strength check', ability: 'strength' }) }, BRAM);
    fire(ABILITY_ROLL);
    expect(answers(spy)).toEqual([['rolls', 'roll-result', expect.objectContaining({ requestId: 'q2', total: 9 })]]);
    spy = seat({ rolls: ask({ id: 'q3', label: 'Wisdom save', ability: 'wisdom' }) }, BRAM);
    fire(sheetRoll({ type: 'saving-throw', name: 'Wisdom Saving Throw', ability: 'WIS' }, { title: 'Wisdom Save', attack_rolls: [d20(8, 2)] }));
    expect(answers(spy)).toEqual([['rolls', 'roll-result', expect.objectContaining({ requestId: 'q3', total: 10 })]]);
    // A check asked for as a save is not answered by an ability check of the same name.
    spy = seat({ rolls: ask({ id: 'q4', label: 'Wisdom save', ability: 'wisdom' }) }, BRAM);
    fire(sheetRoll({ type: 'ability', name: 'Wisdom Check', ability: 'WIS' }, { title: 'Wisdom Check', attack_rolls: [d20(8, 2)] }));
    expect(answers(spy)).toEqual([]);
    expect(posts(spy)).toHaveLength(1);
  });

  it('posts as usual a roll of another check, another kind, or a double roll with no single total', () => {
    const spy = seat({ rolls: ask() }, BRAM);
    fire(sheetRoll({ type: 'skill', name: 'Stealth', skill: 'Stealth', ability: 'DEX' }, { title: 'Stealth Check', attack_rolls: [d20(12, 5)] }));
    fire(sheetRoll({ type: 'skill', name: 'Perception', skill: 'Perception', ability: 'WIS' }, { title: 'Perception Check', attack_rolls: [d20(3, 5), d20(18, 5)] }));
    fire(sheetRoll({ type: 'attack', name: 'Perception' }, { title: 'Perception', attack_rolls: [d20(12, 5)] }));
    expect(answers(spy)).toEqual([]);
    expect(posts(spy)).toHaveLength(3);
  });

  it('posts as usual when the request is already answered, is for someone else, or the roll hides names', () => {
    let spy = seat({ rolls: ask({ results: [{ identityId: BRAM.identityId, playerName: 'Sam', total: 12, at: 1 }] }) }, BRAM);
    fire(SKILL_ROLL);
    expect(answers(spy)).toEqual([]);
    expect(posts(spy)).toHaveLength(1);
    spy = seat({ rolls: ask({ targets: ['p-yara'] }) }, BRAM);
    fire(SKILL_ROLL);
    expect(answers(spy)).toEqual([]);
    spy = seat({ rolls: ask() }, BRAM);
    fire(SKILL_ROLL.map((r) => ({ ...r, whisper: 3 })));
    expect(answers(spy)).toEqual([]);
    expect(posts(spy)).toHaveLength(1);
  });

  it('is only for a player: the DM rolling a check is never answering', () => {
    const spy = seat({ rolls: ask({ targets: null }) }, DM);
    fire(SKILL_ROLL);
    expect(answers(spy)).toEqual([]);
    expect(posts(spy)).toHaveLength(1);
  });

  it('changes nothing about a roll when no request is open', () => {
    const spy = seat({ rolls: { log: [] } }, BRAM);
    fire(SKILL_ROLL);
    expect(posts(spy)).toHaveLength(1);
    expect(posts(spy)[0][2]).toMatchObject({ kind: 'skill', subject: 'Perception', total: 17 });
  });

  it('reads a request\'s kind, not its label, to tell a save from a check (D4)', () => {
    const save = sheetRoll({ type: 'saving-throw', name: 'Wisdom Saving Throw', ability: 'WIS' }, { title: 'Wisdom Save', attack_rolls: [d20(8, 2)] });
    let spy = seat({ rolls: ask({ id: 'q5', label: 'Wisdom', ability: 'wisdom', kind: 'save' }) }, BRAM);
    fire(save);
    expect(answers(spy)).toEqual([['rolls', 'roll-result', expect.objectContaining({ requestId: 'q5', total: 10 })]]);
    spy = seat({ rolls: ask({ id: 'q6', label: 'Wisdom', ability: 'wisdom', kind: 'check' }) }, BRAM);
    fire(save);
    expect(answers(spy)).toEqual([]);
    expect(posts(spy)).toHaveLength(1);
  });
});

describe('a sheet roll that answers a trap or a room check (D2)', () => {
  const fire = (detail: unknown) => document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail }));
  const d20 = (face: number, bonus: number) => ({
    formula: `1d20 + ${bonus}`,
    total: face + bonus,
    discarded: false,
    parts: [{ formula: '1d20', amount: 1, faces: 20, total: face, rolls: [{ roll: face }] }, '+', bonus],
  });
  const prompt = (over: Record<string, unknown> = {}) => ({
    id: 'p1',
    triggerId: 't1',
    kind: 'trap',
    targetIdentityId: BRAM.identityId,
    text: 'Pit trap',
    ability: 'dex',
    dc: 13,
    at: 1,
    ...over,
  });
  const triggers = (...prompts: unknown[]) => ({ byScene: { [SCENE]: { fired: {}, armed: {}, disabled: {}, lightOverrides: {}, lightEdits: {}, prompts, log: [] } } });
  const answered = (spy: ReturnType<typeof seat>) => sent(spy).filter(([m, a]) => m === 'triggers' && a === 'roll-prompt');
  const posts = (spy: ReturnType<typeof seat>) => sent(spy).filter(([m, a]) => m === 'rolls' && a === 'post');
  const dexSave = sheetRoll({ type: 'saving-throw', name: 'Dexterity Saving Throw', ability: 'DEX' }, { title: 'Dexterity Save', attack_rolls: [d20(9, 3)] });
  const wisCheck = sheetRoll({ type: 'ability', name: 'Wisdom Check', ability: 'WIS' }, { title: 'Wisdom Check', attack_rolls: [d20(11, 1)] });

  beforeEach(() => resetSheetStore());

  it('a save answers the trap with the sheet\'s total, and is not posted again', () => {
    const spy = seat({ rolls: { log: [] }, triggers: triggers(prompt()) }, BRAM);
    fire(dexSave);
    expect(answered(spy)).toEqual([['triggers', 'roll-prompt', { sceneId: SCENE, promptId: 'p1', total: 12, formula: '1d20 + 3', breakdown: 'd20 9 +3' }]]);
    expect(posts(spy)).toEqual([]);
  });

  it('an ability check answers a room check of that ability', () => {
    const spy = seat({ rolls: { log: [] }, triggers: triggers(prompt({ kind: 'ability-check', ability: 'wis', dc: 10 })) }, BRAM);
    fire(wisCheck);
    expect(answered(spy)).toEqual([['triggers', 'roll-prompt', expect.objectContaining({ promptId: 'p1', total: 12 })]]);
  });

  it('a wrong roll posts as usual and leaves the prompt open', () => {
    // A check does not answer a trap's save, a save of another ability does not either, and a skill never does.
    for (const roll of [wisCheck, sheetRoll({ type: 'saving-throw', name: 'Wisdom Saving Throw', ability: 'WIS' }, { title: 'Wisdom Save', attack_rolls: [d20(9, 3)] }), SKILL_ROLL]) {
      const spy = seat({ rolls: { log: [] }, triggers: triggers(prompt()) }, BRAM);
      fire(roll);
      expect(answered(spy)).toEqual([]);
      expect(posts(spy)).toHaveLength(1);
    }
  });

  it('a request comes before a trap when both would take the roll', () => {
    const rolls = { log: [], requests: [{ id: 'q1', at: 0, label: 'Dexterity save', ability: 'dexterity', kind: 'save', targets: [BRAM.identityId], results: [], shared: false }] };
    const spy = seat({ rolls, triggers: triggers(prompt()) }, BRAM);
    fire(dexSave);
    expect(sent(spy).filter(([, a]) => a === 'roll-result')).toHaveLength(1);
    expect(answered(spy)).toEqual([]);
  });

  it('initiative from the sheet still fills the tracker', () => {
    const initiative = { status: 'gathering', sceneId: SCENE, round: 0, turn: 0, log: [], entries: [{ key: 'e1', name: 'Nettle', kind: 'pc', identityId: BRAM.identityId, initiative: null }] };
    const spy = seat({ rolls: { log: [] }, triggers: triggers(prompt()), initiative }, BRAM);
    fire(INITIATIVE_ROLL);
    expect(sent(spy).filter(([m, a]) => m === 'initiative' && a === 'set')).toEqual([['initiative', 'set', { key: 'e1', value: 17 }]]);
    expect(answered(spy)).toEqual([]);
  });
});

describe('a character that follows a sheet', () => {
  const linked = (id: string, over: Partial<TokenDef> = {}) =>
    def({
      id: 'd-nettle',
      name: 'Nettle',
      kind: 'pc',
      ownerIdentityId: BRAM.identityId,
      sheet: { name: 'Nettle', id },
      hp: { current: 22, max: 22 },
      ...over,
    });
  const hp = (id: string, current: number, extra: Record<string, unknown> = {}) =>
    document.dispatchEvent(new CustomEvent('Beyond20_UpdateHP', { detail: sheetHpDetail({ id, hp: current, ...extra }) }));
  const syncs = (spy: ReturnType<typeof seat>) => sent(spy).filter(([, action]) => action === 'pc-sync-sheet');
  const lines = (spy: ReturnType<typeof seat>) => sent(spy).filter(([m, a]) => m === 'rolls' && a === 'post');

  beforeEach(() => resetSheetStore());

  it('syncs what the sheet says, and nothing it did not say', () => {
    const spy = seat({ tokens: tokensState([], [linked('k-sync')]) }, BRAM);
    hp('k-sync', 22, { conditions: ['Poisoned', 'Homebrewed'], exhaustion: 2, speed: 30 });
    expect(syncs(spy)).toEqual([
      [
        'tokens',
        'pc-sync-sheet',
        {
          sheetId: 'k-sync',
          hp: { max: 22, current: 22 },
          ac: 15,
          speed: 30,
          conditions: ['poisoned', 'exhaustion'],
          exhaustion: 2,
          classes: [{ name: 'Rogue', level: 3 }],
          level: 3,
        },
      ],
    ]);
    // The old private "HP 22/22" line is the unlinked sheet's; a linked one does not repeat itself.
    expect(lines(spy)).toEqual([]);
  });

  /** The table shows the character with these hit points, as the server's echo of a sync would. */
  const tableShows = (id: string, current: number) =>
    useSessionStore.setState((s) => ({
      session: { ...s.session!, modules: { ...s.session!.modules, tokens: tokensState([], [linked(id, { hp: { current, max: 22 } })]) } },
    }));
  const conditions = (id: string, current: number) =>
    document.dispatchEvent(new CustomEvent('Beyond20_UpdateConditions', { detail: sheetConditionsDetail({ id, hp: current }) }));

  it('posts one DM-only line when the hit points moved, and none when they did not', () => {
    const spy = seat({ tokens: tokensState([], [linked('k-line')]) }, BRAM);
    hp('k-line', 22);
    expect(lines(spy)).toEqual([]);
    hp('k-line', 14);
    expect(lines(spy)).toEqual([
      ['rolls', 'post', { source: 'dndbeyond', characterName: 'Nettle', kind: 'sheet-hp', text: "Nettle's sheet now reads 14/22, down 8", mode: 'gmonly' }],
    ]);
    // The conditions event of the same load carries the same character: no second line.
    conditions('k-line', 14);
    expect(lines(spy)).toHaveLength(1);
    // The table takes the sync, and the sheet moves again.
    tableShows('k-line', 14);
    hp('k-line', 17);
    expect(lines(spy)[1][2]).toMatchObject({ text: "Nettle's sheet now reads 17/22, up 3" });
    expect(syncs(spy)).toHaveLength(4);
  });

  it('tells the DM once when the sheet adds or removes a condition, and says nothing when it did not change', () => {
    const spy = seat({ tokens: tokensState([], [linked('k-cond', { sheet: { name: 'Nettle', id: 'k-cond', conditions: ['poisoned'] } })]) }, BRAM);
    hp('k-cond', 22, { conditions: ['Poisoned'] });
    expect(lines(spy)).toEqual([]);
    hp('k-cond', 22, { conditions: ['Blinded'] });
    // The same load's conditions event carries the same set: no second line.
    document.dispatchEvent(new CustomEvent('Beyond20_UpdateConditions', { detail: sheetConditionsDetail({ id: 'k-cond', conditions: ['Blinded'] }) }));
    expect(lines(spy).map((l) => (l[2] as { text: string }).text)).toEqual(['Nettle is now Blinded', 'Nettle is no longer Poisoned']);
    expect(lines(spy)[0][2]).toMatchObject({ source: 'dndbeyond', characterName: 'Nettle', kind: 'sheet-hp', mode: 'gmonly' });
  });

  it('compares the first reading with what the table holds, so a reset of the DM’s change is told', () => {
    const spy = seat({ tokens: tokensState([], [linked('k-first', { hp: { current: 9, max: 22 } })]) }, BRAM);
    hp('k-first', 22);
    expect(lines(spy)[0][2]).toMatchObject({ text: "Nettle's sheet now reads 22/22, up 13" });
  });

  it('tells the DM when a reload of the sheet undoes what the DM did at the table', () => {
    // Sheet and table both at 22; the DM applies 8 at the table; the player reloads the sheet.
    const spy = seat({ tokens: tokensState([], [linked('k-undo')]) }, BRAM);
    hp('k-undo', 22);
    tableShows('k-undo', 14);
    hp('k-undo', 22);
    expect(lines(spy)).toEqual([
      ['rolls', 'post', { source: 'dndbeyond', characterName: 'Nettle', kind: 'sheet-hp', text: "Nettle's sheet now reads 22/22, up 8", mode: 'gmonly' }],
    ]);
    // The same load's second event, before the table shows the sync: still one line.
    conditions('k-undo', 22);
    expect(lines(spy)).toHaveLength(1);
    // The table now shows it; a later reload of the same value says nothing.
    tableShows('k-undo', 22);
    hp('k-undo', 22);
    expect(lines(spy)).toHaveLength(1);
    // The DM applies damage again, and a reload undoes it again: told again.
    tableShows('k-undo', 14);
    hp('k-undo', 22);
    expect(lines(spy)).toHaveLength(2);
  });

  it('tells again when the table moved on while a sync was still on its way', () => {
    const spy = seat({ tokens: tokensState([], [linked('k-stale', { hp: { current: 14, max: 22 } })]) }, BRAM);
    hp('k-stale', 22);
    tableShows('k-stale', 10);
    hp('k-stale', 22);
    expect(lines(spy)).toHaveLength(2);
    expect(lines(spy)[1][2]).toMatchObject({ text: "Nettle's sheet now reads 22/22, up 12" });
  });

  it('leaves a sheet the character does not follow alone: no sync, no line', () => {
    const spy = seat({ tokens: tokensState([], [linked('somebody-else')]) }, BRAM);
    hp('k-other', 22);
    expect(syncs(spy)).toEqual([]);
    expect(lines(spy)).toEqual([]);
  });

  it('never syncs a monster, or a seat with no character', () => {
    const spy = seat({ tokens: tokensState([], [linked('k-mon')]) }, BRAM);
    document.dispatchEvent(
      new CustomEvent('Beyond20_UpdateHP', { detail: [{ character: { ...SHEET_CHARACTER, type: 'Monster', id: 'k-mon' } }, 'Owlbear', 40, 40, 0] }),
    );
    expect(syncs(spy)).toEqual([]);
    const none = seat({ tokens: tokensState([], []) }, BRAM);
    hp('k-mon', 10);
    expect(syncs(none)).toEqual([]);
  });

  it('counts death saves at 0 hit points: a pass from 10, a fail under it, a natural 1 twice, three at most', () => {
    const roll = (spy: ReturnType<typeof seat>, face: number, id: string) => {
      document.dispatchEvent(
        new CustomEvent('Beyond20_RenderedRoll', {
          detail: DEATH_SAVE_ROLL(face).map((r) => ({ ...r, request: { ...r.request, character: { ...SHEET_CHARACTER, id } } })),
        }),
      );
      return syncs(spy).at(-1)?.[2];
    };
    const down = (id: string, over: Partial<TokenDef> = {}) => linked(id, { hp: { current: 0, max: 22 }, ...over });
    let spy = seat({ tokens: tokensState([], [down('k-ds1')]) }, BRAM);
    expect(roll(spy, 10, 'k-ds1')).toEqual({ sheetId: 'k-ds1', deathSaves: { passed: 1, failed: 0 } });
    // The next roll lands before the table has echoed the first: it adds to what was just counted.
    expect(roll(spy, 4, 'k-ds1')).toEqual({ sheetId: 'k-ds1', deathSaves: { passed: 1, failed: 1 } });
    expect(roll(spy, 1, 'k-ds1')).toEqual({ sheetId: 'k-ds1', deathSaves: { passed: 1, failed: 3 } });
    expect(roll(spy, 2, 'k-ds1')).toEqual({ sheetId: 'k-ds1', deathSaves: { passed: 1, failed: 3 } });
    // From what the table holds.
    spy = seat({ tokens: tokensState([], [down('k-ds2', { deathSaves: { passed: 2, failed: 1 } })]) }, BRAM);
    expect(roll(spy, 15, 'k-ds2')).toEqual({ sheetId: 'k-ds2', deathSaves: { passed: 3, failed: 1 } });
  });

  it('ignores a death save above 0 hit points, from another sheet, or under hide-names', () => {
    const fire = (detail: unknown) => document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail }));
    let spy = seat({ tokens: tokensState([], [linked('k-ds3')]) }, BRAM);
    fire(DEATH_SAVE_ROLL(3).map((r) => ({ ...r, request: { ...r.request, character: { ...SHEET_CHARACTER, id: 'k-ds3' } } })));
    expect(syncs(spy)).toEqual([]);
    spy = seat({ tokens: tokensState([], [linked('k-ds4', { hp: { current: 0, max: 22 } })]) }, BRAM);
    fire(DEATH_SAVE_ROLL(3));
    fire(DEATH_SAVE_ROLL(3).map((r) => ({ ...r, whisper: 3, request: { ...r.request, character: { ...SHEET_CHARACTER, id: 'k-ds4' } } })));
    expect(syncs(spy)).toEqual([]);
  });

  it('judges a death save by its total, with a natural 1 still counting twice', () => {
    const save = (face: number, bonus: number, id: string, discarded = false) =>
      document.dispatchEvent(
        new CustomEvent('Beyond20_RenderedRoll', {
          detail: sheetRoll(
            { type: 'death-save', character: { ...SHEET_CHARACTER, id } },
            {
              title: 'Death Saving Throw',
              attack_rolls: [
                {
                  formula: `1d20 + ${bonus}`,
                  total: face + bonus,
                  discarded,
                  parts: [{ formula: '1d20', amount: 1, faces: 20, total: face, rolls: [{ roll: face }] }, '+', bonus],
                },
              ],
            },
          ),
        }),
      );
    const down = (id: string, over: Partial<TokenDef> = {}) => linked(id, { hp: { current: 0, max: 22 }, ...over });
    // A natural 9 with +1 totals 10: a pass.
    let spy = seat({ tokens: tokensState([], [down('k-tot1')]) }, BRAM);
    save(9, 1, 'k-tot1');
    expect(syncs(spy).at(-1)?.[2]).toEqual({ sheetId: 'k-tot1', deathSaves: { passed: 1, failed: 0 } });
    // A natural 12 with -4 totals 8: a fail.
    spy = seat({ tokens: tokensState([], [down('k-tot2')]) }, BRAM);
    save(12, -4, 'k-tot2');
    expect(syncs(spy).at(-1)?.[2]).toEqual({ sheetId: 'k-tot2', deathSaves: { passed: 0, failed: 1 } });
    // A natural 1 counts as two fails whatever the bonus makes of the total.
    spy = seat({ tokens: tokensState([], [down('k-tot3')]) }, BRAM);
    save(1, 12, 'k-tot3');
    expect(syncs(spy).at(-1)?.[2]).toEqual({ sheetId: 'k-tot3', deathSaves: { passed: 0, failed: 2 } });
  });

  it('sets nothing public from a roll whispered to the DM', () => {
    const whispered = (detail: typeof NAT20_SPELL_ATTACK, id: string, whisper: number) =>
      document.dispatchEvent(
        new CustomEvent('Beyond20_RenderedRoll', {
          detail: detail.map((r) => ({ ...r, whisper, request: { ...r.request, whisper, character: { ...SHEET_CHARACTER, id } } })),
        }),
      );
    // A concentration spell whispered to the DM does not put its name on the token.
    const spy = seat({ tokens: tokensState([], [linked('k-priv1')]) }, BRAM);
    whispered(NAT20_SPELL_ATTACK, 'k-priv1', 1);
    expect(syncs(spy)).toEqual([]);
    // The same spell rolled in the open does.
    whispered(NAT20_SPELL_ATTACK, 'k-priv1', 0);
    expect(syncs(spy)).toEqual([['tokens', 'pc-sync-sheet', { sheetId: 'k-priv1', concentration: 'Guiding Bolt' }]]);
  });

  it('counts a death save whispered to the DM like an open one, and a natural 20 ends the count', () => {
    const save = (face: number, id: string, whisper: number) =>
      document.dispatchEvent(
        new CustomEvent('Beyond20_RenderedRoll', {
          detail: DEATH_SAVE_ROLL(face).map((r) => ({ ...r, whisper, request: { ...r.request, whisper, character: { ...SHEET_CHARACTER, id } } })),
        }),
      );
    const spy = seat({ tokens: tokensState([], [linked('k-priv2', { hp: { current: 0, max: 22 }, deathSaves: { passed: 1, failed: 1 } })]) }, BRAM);
    save(3, 'k-priv2', 1);
    expect(syncs(spy).at(-1)).toEqual(['tokens', 'pc-sync-sheet', { sheetId: 'k-priv2', deathSaves: { passed: 1, failed: 2 } }]);
    save(20, 'k-priv2', 0);
    expect(syncs(spy).at(-1)).toEqual(['tokens', 'pc-sync-sheet', { sheetId: 'k-priv2', deathSaves: { passed: 0, failed: 0 } }]);
  });

  it('counts by the token on the map, which the DM may have brought to 0 alone', () => {
    const def0 = linked('k-map', { hp: { current: 9, max: 22 } });
    const down = token({ id: 't-n', name: 'Nettle', kind: 'pc', defId: def0.id, ownerId: BRAM.identityId, hp: { current: 0, max: 22 }, deathSaves: { passed: 1, failed: 0 } });
    const spy = seat({ tokens: tokensState([down], [def0]) }, BRAM);
    document.dispatchEvent(
      new CustomEvent('Beyond20_RenderedRoll', { detail: DEATH_SAVE_ROLL(14).map((r) => ({ ...r, request: { ...r.request, character: { ...SHEET_CHARACTER, id: 'k-map' } } })) }),
    );
    expect(syncs(spy).at(-1)?.[2]).toEqual({ sheetId: 'k-map', deathSaves: { passed: 2, failed: 0 } });
  });

  it('names the spell it concentrates on when a concentration spell is rolled, and only then', () => {
    const fire = (detail: unknown) => document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail }));
    const from = (detail: typeof NAT20_SPELL_ATTACK, id: string) =>
      detail.map((r) => ({ ...r, request: { ...r.request, character: { ...SHEET_CHARACTER, id } } }));
    const spy = seat({ tokens: tokensState([], [linked('k-con')]) }, BRAM);
    fire(from(NAT20_SPELL_ATTACK, 'k-con'));
    expect(syncs(spy)).toEqual([['tokens', 'pc-sync-sheet', { sheetId: 'k-con', concentration: 'Guiding Bolt' }]]);
    // A spell with no concentration, a spell only shown, and a roll from another sheet name nothing.
    fire(from(sheetRoll({ type: 'spell-attack', name: 'Fire Bolt' }, { title: 'Fire Bolt', attack_rolls: [{ total: 9, discarded: false }] }) as typeof NAT20_SPELL_ATTACK, 'k-con'));
    fire(from(SHOWN_SPELL as typeof NAT20_SPELL_ATTACK, 'k-con'));
    fire(NAT20_SPELL_ATTACK);
    expect(syncs(spy)).toHaveLength(1);
  });

  it('syncs the sheet’s abilities, proficiency and spell numbers with the rest', () => {
    const spy = seat({ tokens: tokensState([], [linked('k-stats')]) }, BRAM);
    document.dispatchEvent(new CustomEvent('Beyond20_UpdateHP', { detail: [{ action: 'hp-update', character: { ...SHEET_CHARACTER_STATS, id: 'k-stats' } }, 'Nettle', 22, 22, 0] }));
    expect(syncs(spy)[0][2]).toMatchObject({
      sheetId: 'k-stats',
      stats: { proficiency: 2, spellcasting: [{ name: 'Wizard', dc: 11, attack: 3 }], abilities: { dex: { score: 18, mod: 4 } } },
    });
  });

  it('keeps the bonus a skill, check, save or initiative roll showed, whispered too, from the linked sheet only', () => {
    const fire = (request: Record<string, unknown>, id: string, whisper = 0) =>
      document.dispatchEvent(
        new CustomEvent('Beyond20_RenderedRoll', {
          detail: sheetRoll({ ...request, whisper, character: { ...SHEET_CHARACTER, id } }, { whisper, attack_rolls: [{ total: 12, discarded: false }] }),
        }),
      );
    const spy = seat({ tokens: tokensState([], [linked('k-seen')]) }, BRAM);
    fire({ type: 'skill', skill: 'Sleight of Hand', ability: 'DEX', modifier: '+7' }, 'k-seen');
    fire({ type: 'saving-throw', name: 'Dexterity Saving Throw', ability: 'DEX', modifier: '+6' }, 'k-seen', 1);
    fire({ type: 'initiative', initiative: 4 }, 'k-seen', 3);
    fire({ type: 'ability', name: 'Strength Check', ability: 'STR', modifier: '+1' }, 'k-seen');
    fire({ type: 'skill', skill: 'Stealth', modifier: '+5+3', proficiency: 'Expertise' }, 'k-seen');
    // No modifier, dice in the modifier, a roll of another kind, and another sheet keep nothing.
    fire({ type: 'skill', skill: 'Stealth' }, 'k-seen');
    fire({ type: 'skill', skill: 'Stealth', modifier: '+3+1d4' }, 'k-seen');
    fire({ type: 'attack', name: 'Dagger', modifier: '+4' }, 'k-seen');
    fire({ type: 'skill', skill: 'Stealth', modifier: '+7' }, 'k-other');
    expect(syncs(spy).map((s) => s[2])).toEqual([
      { sheetId: 'k-seen', seen: { skill: { name: 'sleight of hand', bonus: 7 } } },
      { sheetId: 'k-seen', seen: { save: { ability: 'dex', bonus: 6 } } },
      { sheetId: 'k-seen', seen: { initiative: 4 } },
      { sheetId: 'k-seen', seen: { check: { ability: 'str', bonus: 1 } } },
      { sheetId: 'k-seen', seen: { skill: { name: 'stealth', bonus: 8, proficiency: 'Expertise' } } },
    ]);
  });

  it('fills the initiative tracker by the roll kind, whatever the roll was titled', () => {
    const initiative = { status: 'gathering', sceneId: 's', round: 0, turn: 0, entries: [{ key: 'e1', name: 'Nettle', kind: 'pc', initiative: null, identityId: BRAM.identityId }], log: [] };
    const spy = seat({ tokens: tokensState([], []), initiative }, BRAM);
    document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail: sheetRoll({ type: 'initiative' }, { title: 'Dexterity', attack_rolls: [{ total: 15, discarded: false }] }) }));
    expect(sent(spy)).toContainEqual(['initiative', 'set', { key: 'e1', value: 15 }]);
  });
});

describe('one roll, heard by every table tab in the browser (live walk, Testing 02)', () => {
  // Beyond20 hands each roll to every table tab open; four player tabs posted Mikko S's one
  // Athletics roll four times, each as its own seat.
  const MOSS = { identityId: 'p-moss', name: 'Moss (tester)', role: 'player', connected: true } as const;
  const FERN = { identityId: 'p-fern', name: 'Fern (tester)', role: 'player', connected: true } as const;
  const ROOK = { identityId: 'p-rook', name: 'Rook (tester)', role: 'player', connected: true } as const;
  const SAGE = { identityId: 'p-sage', name: 'Sage (tester)', role: 'player', connected: true } as const;
  const TABLE = [DM, MOSS, FERN, ROOK, SAGE];
  const pc = (id: string, sheetId: string, owner: string | null) =>
    def({ id, name: id, kind: 'pc', ownerIdentityId: owner ?? undefined, sheet: { name: id, id: sheetId }, hp: { current: 0, max: 22 } });
  /** Mikko S follows the rolled sheet ('4711', SHEET_CHARACTER's); Dunn and Beirul follow their own. */
  const library = [pc('Mikko S', '4711', MOSS.identityId), pc('Dunn', '169536954', FERN.identityId), pc('Beirul', '163500423', ROOK.identityId)];
  const fire = (detail: unknown) => document.dispatchEvent(new CustomEvent('Beyond20_RenderedRoll', { detail }));
  const posts = (spy: ReturnType<typeof seat>) => sent(spy).filter(([m, a]) => m === 'rolls' && a === 'post');
  const ask = { log: [], requests: [{ id: 'q1', at: 0, label: 'Perception check', ability: 'perception', dc: 14, targets: null, results: [], shared: false }] };

  /** Each tab in turn hears the same roll, the way one browser's tabs all do. */
  function everyTab(detail: unknown, lib = library, rolls: unknown = { log: [] }) {
    return TABLE.map((you) => {
      const spy = seat({ tokens: tokensState([], lib), rolls }, you, TABLE);
      fire(detail);
      return { you: you.name, spy };
    });
  }

  beforeEach(() => {
    resetSheetStore();
  });

  it('is posted exactly once, by the seat whose character follows the sheet', () => {
    const tabs = everyTab(SKILL_ROLL);
    expect(tabs.map((t) => [t.you, posts(t.spy).length])).toEqual([
      ['Deb', 0],
      ['Moss (tester)', 1],
      ['Fern (tester)', 0],
      ['Rook (tester)', 0],
      ['Sage (tester)', 0],
    ]);
  });

  it('still leaves every tab the sheet it heard, for that tab’s own first link', () => {
    everyTab(SKILL_ROLL);
    expect(useDetectedSheet.getState().sheet).toMatchObject({ name: 'Nettle', id: '4711' });
  });

  it('from a sheet no held character follows: every tab posts it, as before', () => {
    const unheld = [pc('Mikko S', '4711', null), library[1]!, library[2]!];
    for (const lib of [library.slice(1), unheld]) {
      expect(everyTab(SKILL_ROLL, lib).map((t) => posts(t.spy).length)).toEqual([1, 1, 1, 1, 1]);
    }
  });

  it('the DM’s tab never posts a player’s sheet roll, but still posts its own monster’s', () => {
    expect(posts(seat({ tokens: tokensState([], library) }, DM, TABLE))).toEqual([]);
    const spy = seat({ tokens: tokensState([], library) }, DM, TABLE);
    fire(SKILL_ROLL);
    expect(posts(spy)).toEqual([]);
    fire(ATTACK_ROLL);
    expect(posts(spy)).toHaveLength(1);
  });

  it('answers the DM’s request only from the owner’s tab', () => {
    const tabs = everyTab(SKILL_ROLL, library, ask);
    const answers = tabs.map((t) => sent(t.spy).filter(([m, a]) => m === 'rolls' && a === 'roll-result').length);
    expect(answers).toEqual([0, 1, 0, 0, 0]);
    expect(tabs.flatMap((t) => posts(t.spy))).toEqual([]);
  });

  it('a death save counts on the owner’s character only, once', () => {
    const tabs = everyTab(DEATH_SAVE_ROLL(14));
    const saves = tabs.map((t) => sent(t.spy).filter(([m, a, p]) => m === 'tokens' && a === 'pc-sync-sheet' && 'deathSaves' in (p as object)));
    expect(saves.map((s) => s.length)).toEqual([0, 1, 0, 0, 0]);
    expect(saves[1]![0]![2]).toEqual({ sheetId: '4711', deathSaves: { passed: 1, failed: 0 } });
  });

  it('is kept whole while the link is down, and its save counts once it went', () => {
    const spy = seat({ tokens: tokensState([], library), rolls: { log: [], requests: [] } }, TABLE[1], TABLE);
    const { client } = useSessionStore.getState();
    const send = vi.spyOn(client!, 'send').mockReturnValue(false);
    useSessionStore.setState({ connection: 'reconnecting' });
    fire(DEATH_SAVE_ROLL(14));
    expect(sent(spy)).toEqual([]);
    expect(useUnsent.getState().kept.map((k) => k.label)).toEqual(['Death save']);
    send.mockRestore();
    useSessionStore.setState((s) => ({ connection: 'open', reconnects: s.reconnects + 1 }));
    expect(sent(spy).map(([m, a]) => [m, a])).toEqual([['rolls', 'post'], ['tokens', 'pc-sync-sheet']]);
    expect(useUnsent.getState().kept).toEqual([]);
  });
});
