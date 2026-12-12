/**
 * Beyond20 `rendered-roll` requests, shaped to match live source behavior, not just the
 * published DOM/Message API doc (docs/api.md in kakaroto/Beyond20) — see
 * docs/beyond20-vtt-capabilities.md for the two divergences that matter here: `character` is
 * a plain string (the name, pre-censored for hide-names), and `total_damages` values are
 * rolled Roll JSON objects, not strings. `Beyond20_RenderedRoll` is dispatched on `document`
 * with `detail: [request]`; the request carries `title`, `character`, `whisper`
 * (0 no · 1 whisper · 2 query · 3 hide-names), `attack_rolls: Roll[]` and
 * `total_damages: {label: Roll}`.
 *
 * ponytail: hand-built from the spec, not captured off a live sheet — the S2 gate does the
 * real-DDB click with the user driving. If a captured payload disagrees, replace a fixture
 * here and the translation test tells you what moved.
 */

/** Advantage: two d20s, the loser flagged `discarded`. */
export const ATTACK_ROLL = [
  {
    action: 'rendered-roll',
    request: {
      action: 'roll',
      type: 'attack',
      name: 'Longsword',
      advantage: 0,
      whisper: 0,
      // The full character object rides in `request.character` — this exercises that path
      // alongside the top-level string below.
      character: { name: 'Thalia Brightwood', type: 'Character', id: '12345', url: 'https://…' },
    },
    title: 'Longsword: Attack',
    html: '<div class="beyond20-roll">…</div>',
    character: 'Thalia Brightwood',
    whisper: 0,
    play_sound: true,
    // Attacks don't populate `source` on the wire (only traits/items/spells do) — '' is the
    // real shape.
    source: '',
    attributes: {},
    description: 'Melee Weapon Attack',
    attack_rolls: [
      {
        formula: '1d20 + 7',
        total: 24,
        type: 'to-hit',
        discarded: false,
        'critical-success': false,
        'critical-failure': false,
        parts: [{ formula: '1d20', amount: 1, faces: 20, total: 17, rolls: [{ roll: 17 }] }, '+', 7],
      },
    ],
    roll_info: [],
    damage_rolls: [['Slashing', { formula: '1d8 + 4', total: 9, type: 'damage' }, {}]],
    total_damages: { Damage: { formula: '1d8 + 4', total: 9, type: 'damage' } },
  },
]

/** Skill check rolled with advantage (RollType.ADVANTAGE = 3) — the discarded d20 must not
 *  become the total, and the formula picks up the ' (adv)' marker. */
export const SKILL_CHECK_ADVANTAGE = [
  {
    action: 'rendered-roll',
    request: { action: 'roll', type: 'skill', name: 'Stealth', advantage: 3, whisper: 0 },
    title: 'Stealth Check',
    character: 'Thalia Brightwood',
    whisper: 0,
    play_sound: true,
    attack_rolls: [
      { formula: '1d20 + 9', total: 12, type: 'skill', discarded: true },
      { formula: '1d20 + 9', total: 27, type: 'skill', discarded: false },
    ],
    roll_info: [],
    damage_rolls: [],
    total_damages: {},
  },
]

/** `whisper: 1` — the DM asked for it quietly, so it must land as `visibility: 'private'`. */
export const WHISPER_ROLL = [
  {
    action: 'rendered-roll',
    request: { action: 'roll', type: 'saving-throw', name: 'Wisdom', whisper: 1 },
    title: 'Wisdom Saving Throw',
    character: 'Grum the Unwise',
    whisper: 1,
    play_sound: true,
    attack_rolls: [{ formula: '1d20 - 1', total: 4, type: 'saving-throw', discarded: false }],
    roll_info: [],
    damage_rolls: [],
    total_damages: {},
  },
]

/** Damage-only: no `attack_rolls` at all, the numbers live in `total_damages` — and
 *  `roll_info` ("Save DC: 15") asserts that pairs land in the breakdown. */
export const DAMAGE_ROLL = [
  {
    action: 'rendered-roll',
    request: { action: 'roll', type: 'attack', name: 'Fireball', whisper: 0 },
    title: 'Fireball: Damage',
    character: 'Thalia Brightwood',
    whisper: 0,
    play_sound: true,
    attack_rolls: [],
    roll_info: [['Save DC', '15']],
    damage_rolls: [['Fire', { formula: '8d6', total: 31, type: 'damage' }, {}]],
    total_damages: {
      Damage: { formula: '8d6', total: 31 },
      'Critical Damage': { formula: '8d6+8d6', total: 58 },
    },
  },
]

/** `whisper: 3` = "don't whisper, hide the names" — still a public line for us. Hide-names
 *  censors `title` and the top-level `character` string to "???", but never the character
 *  *object* riding in `request.character` (§6/§13 of the capability doc). */
export const HIDDEN_NAMES_ROLL = [
  {
    action: 'rendered-roll',
    request: { action: 'roll', type: 'attack', character: { name: 'Bandit Captain', type: 'Monster' } },
    title: 'Attack',
    character: '???',
    whisper: 3,
    attack_rolls: [{ formula: '1d20 + 5', total: 18, discarded: false }],
    total_damages: {},
  },
]

/** `hidden-monster-replacement` is free text and DMs can set it to "" — `title`/`character`
 *  are then empty, and the real name must NOT leak from `request.name` / `request.character`
 *  (never censored, §6/§13) as a fallback. */
export const HIDDEN_NAMES_EMPTY_ROLL = [
  {
    action: 'rendered-roll',
    request: {
      action: 'roll',
      type: 'attack',
      name: 'Bandit Captain',
      character: { name: 'Bandit Captain' },
    },
    title: '',
    character: '',
    whisper: 3,
    attack_rolls: [{ formula: '1d20 + 5', total: 18, discarded: false }],
    total_damages: {},
  },
]

/** docs/api.md documents `character` as an object at top level — a synthetic sender (or the
 *  e2e roll) may still send that shape, so the bridge has to accept it too. */
export const OBJECT_CHARACTER_ROLL = [
  {
    action: 'rendered-roll',
    request: { action: 'roll', type: 'ability', name: 'Strength Check', whisper: 0 },
    title: 'Strength Check',
    character: { name: 'Grum the Unwise', type: 'Character' },
    whisper: 0,
    attack_rolls: [{ formula: '1d20 + 2', total: 15, type: 'ability-check', discarded: false }],
    roll_info: [],
    damage_rolls: [],
    total_damages: {},
  },
]

/** A natural 20 — the kept roll's `critical-success` flag becomes a breakdown marker. */
export const NAT20_ROLL = [
  {
    action: 'rendered-roll',
    request: { action: 'roll', type: 'attack', name: 'Longsword', advantage: 0, whisper: 0 },
    title: 'Longsword: Attack',
    character: 'Thalia Brightwood',
    whisper: 0,
    attack_rolls: [
      {
        formula: '1d20 + 7',
        total: 27,
        type: 'to-hit',
        discarded: false,
        'critical-success': true,
        'critical-failure': false,
      },
    ],
    roll_info: [],
    damage_rolls: [],
    total_damages: {},
  },
]

/** `type: "chat-message"` — no `attack_rolls`, no total; this is also how notes-to-vtt
 *  [[before]]/[[after]] blocks arrive. `request.message` is the whole payload. */
export const CHAT_MESSAGE = [
  {
    action: 'rendered-roll',
    request: { action: 'roll', type: 'chat-message', name: '', message: 'The goblin flees!' },
    title: '',
    character: 'Thalia Brightwood',
    whisper: 0,
    attack_rolls: [],
    roll_info: [],
    damage_rolls: [],
    total_damages: {},
  },
]

/** Character names — and item descriptions — on DDB can be absurd; the caps are not
 *  optional. */
export const OVERLONG_ROLL = [
  {
    action: 'rendered-roll',
    title: 'T'.repeat(400),
    character: 'N'.repeat(400),
    description: 'D'.repeat(3000),
    whisper: 0,
    attack_rolls: [{ formula: 'F'.repeat(400), total: 3, discarded: false }],
    total_damages: { ['D'.repeat(400)]: 'X'.repeat(400) },
  },
]

/** `Beyond20_UpdateHP` detail: `[request, name, hp, maxHp, tempHp]`. */
export const UPDATE_HP_DETAIL = [{}, 'Thalia Brightwood', 24, 38, 5]

/** `Beyond20_UpdateConditions` detail: `[request, name, conditions, exhaustion]`. */
export const UPDATE_CONDITIONS_DETAIL = [{}, 'Thalia Brightwood', ['Poisoned', 'Prone'], 1]

/** Everything that must be dropped without throwing. */
export const MALFORMED = [
  undefined,
  null,
  [],
  [null],
  ['just a string'],
  [42],
  {},
  [{ action: 'hp-update', hp: 12 }], // right event bus, wrong message
  [{ action: 'rendered-roll' }], // nothing displayable in it
  [{ action: 'rendered-roll', attack_rolls: 'not an array', total_damages: 7 }],
  [{ action: 'rendered-roll', title: 42, character: 'nope' }],
  [{ action: 'rendered-roll', attack_rolls: [{ total: Number.NaN }] }],
]

/** The whole `Character` a sheet update carries (Beyond20's Character Format): `ac` and `level`
 *  are strings, `classes` maps a class to its level, hit points sit in `hp`/`max-hp`/`temp-hp`. */
export const SHEET_CHARACTER = {
  type: 'Character',
  name: 'Nettle',
  id: '4711',
  url: 'https://www.dndbeyond.com/characters/4711',
  avatar: 'https://www.dndbeyond.com/avatars/1/2/nettle.jpeg',
  race: 'Halfling',
  classes: { Rogue: '3' },
  level: '3',
  ac: '15',
  speed: 25,
  hp: 22,
  'max-hp': 22,
  'temp-hp': 0,
  exhaustion: 0,
  conditions: [],
};

/** The parts of a Character the sheet sends besides (shapes as Beyond20 2.21.0's source builds
 *  them, not a captured update): `abilities` rows of `[name, abbreviation, score, modifier]`
 *  with numbers as strings, `proficiency` as a signed string, spell numbers keyed by class. */
export const SHEET_CHARACTER_STATS = {
  ...SHEET_CHARACTER,
  abilities: [
    ['Strength', 'STR', '8', '-1'],
    ['Dexterity', 'DEX', '18', '+4'],
    ['Constitution', 'CON', '14', '+2'],
    ['Intelligence', 'INT', '12', '+1'],
    ['Wisdom', 'WIS', '13', '+1'],
    ['Charisma', 'CHA', '10', '+0'],
  ],
  proficiency: '+2',
  spell_modifiers: { Wizard: '+1' },
  spell_saves: { Wizard: '11' },
  spell_attacks: { Wizard: '+3' },
};

/** `Beyond20_UpdateHP` for that character: `[request, name, hp, maxHp, tempHp]`, the request holding the whole character. */
export const sheetHpDetail = (patch: Record<string, unknown> = {}) => {
  const character = { ...SHEET_CHARACTER, ...patch };
  return [{ action: 'hp-update', character }, character.name, character.hp, character['max-hp'], character['temp-hp']];
};

/** `Beyond20_UpdateConditions`: `[request, name, conditions, exhaustion]`. */
export const sheetConditionsDetail = (patch: Record<string, unknown> = {}) => {
  const character = { ...SHEET_CHARACTER, ...patch };
  return [{ action: 'conditions-update', character }, character.name, character.conditions, character.exhaustion];
};

/** A rendered roll made from that sheet: `type` on the request, the character on the request. */
export const sheetRoll = (request: Record<string, unknown>, rest: Record<string, unknown> = {}) => [
  {
    action: 'rendered-roll',
    request: { action: 'roll', whisper: 0, character: SHEET_CHARACTER, ...request },
    title: 'Roll',
    character: 'Nettle',
    whisper: 0,
    attack_rolls: [],
    roll_info: [],
    damage_rolls: [],
    total_damages: {},
    ...rest,
  },
];

const d20 = (face: number, bonus: number, extra: Record<string, unknown> = {}) => ({
  formula: `1d20 + ${bonus}`,
  total: face + bonus,
  discarded: false,
  parts: [{ formula: '1d20', amount: 1, faces: 20, total: face, rolls: [{ roll: face }] }, '+', bonus],
  ...extra,
});

export const SKILL_ROLL = sheetRoll(
  { type: 'skill', name: 'Perception', skill: 'Perception', ability: 'WIS' },
  { title: 'Perception Check', attack_rolls: [d20(12, 5, { type: 'skill' })] },
);
export const ABILITY_ROLL = sheetRoll(
  { type: 'ability', name: 'Strength Check', ability: 'STR' },
  { title: 'Strength Check', attack_rolls: [d20(9, 0, { type: 'ability-check' })] },
);
export const SAVE_ROLL = sheetRoll(
  { type: 'saving-throw', name: 'Wisdom Saving Throw', ability: 'WIS' },
  { title: 'Wisdom Saving Throw', attack_rolls: [d20(8, 1, { type: 'saving-throw' })] },
);
export const INITIATIVE_ROLL = sheetRoll(
  { type: 'initiative', initiative: 3 },
  { title: 'Roll for Initiative!', attack_rolls: [d20(14, 3, { type: 'initiative' })] },
);
export const DEATH_SAVE_ROLL = (face: number) =>
  sheetRoll({ type: 'death-save' }, { title: 'Death Saving Throw', attack_rolls: [d20(face, 0, { type: 'death-save' })] });
export const HIT_DICE_ROLL = sheetRoll(
  { type: 'hit-dice', name: 'd8' },
  { title: 'Hit Dice', damage_rolls: [['Healing', { formula: '1d8 + 2', total: 6, type: 'damage' }, {}]] },
);
export const SHORTSWORD_ATTACK = sheetRoll(
  { type: 'attack', name: 'Shortsword', 'attack-source': 'item' },
  {
    title: 'Shortsword: Attack',
    attack_rolls: [d20(17, 5, { type: 'to-hit' })],
    damage_rolls: [
      ['Piercing', { formula: '1d6 + 3', total: 7, type: 'damage' }, {}],
      ['Critical Piercing', { formula: '1d6', total: 4, type: 'damage' }, {}],
    ],
  },
);
export const NAT20_SPELL_ATTACK = sheetRoll(
  {
    type: 'spell-attack',
    name: 'Guiding Bolt',
    'level-school': '1st Level Evocation',
    'cast-at': '3rd',
    range: '120 feet',
    duration: '1 round',
    concentration: true,
    ritual: false,
  },
  {
    title: 'Guiding Bolt: Spell Attack',
    attack_rolls: [d20(20, 6, { type: 'to-hit', 'critical-success': true })],
    damage_rolls: [['Radiant', { formula: '4d6', total: 14, type: 'damage' }, {}]],
  },
);
export const NAT1_ATTACK = sheetRoll(
  { type: 'attack', name: 'Shortsword' },
  { title: 'Shortsword: Attack', attack_rolls: [d20(1, 5, { type: 'to-hit', 'critical-failure': true })] },
);
export const TABLE_ROLL = sheetRoll(
  { type: 'roll-table', name: 'Treasure Chest' },
  { title: 'Treasure Chest', attack_rolls: [d20(3, 0)] },
);
export const SHOWN_SPELL = sheetRoll(
  {
    type: 'spell-card',
    name: 'Bless',
    'level-school': '1st Level Enchantment',
    'casting-time': '1 action',
    range: '30 feet',
    duration: 'Concentration, up to 1 minute',
    components: 'V, S, M (a sprinkling of holy water)',
    concentration: true,
  },
  { title: 'Bless', description: 'You bless up to three creatures of your choice within range.' },
);
export const SHOWN_ITEM = sheetRoll(
  { type: 'item', name: 'Potion of Healing', 'item-type': 'Potion', quantity: 2, tags: ['consumable', 'heal'] },
  { title: 'Potion of Healing', description: 'You regain 2d4 + 2 hit points.' },
);
export const SHOWN_TRAIT = sheetRoll(
  { type: 'trait', name: 'Sneak Attack', 'source-type': 'Class' },
  { title: 'Sneak Attack', source: 'Rogue 1', description: 'Once per turn, extra damage.' },
);
export const SHOWN_PORTRAIT = sheetRoll(
  { type: 'avatar', name: 'Nettle' },
  { title: 'Nettle' },
);

/** Shapes captured off a live sheet through the extension, with invented names: a weapon's rules
 *  text rides on both the roll and its request, `roll_info` holds label/value pairs (not a result),
 *  and a damage label reads "Piercing Damage". The dice parts carry no `amount`. */
const DAGGER_RULES =
  'Melee Weapon Attack\n\nYou can use this weapon to make a ranged attack with a range of 20/60 feet.\n\n' +
  'Nick. When you make the extra attack of the Light property, you can make it as part of the Attack action instead of as a Bonus Action.'

const daggerRequest = { type: 'attack', name: 'Dagger', 'attack-source': 'item', description: DAGGER_RULES, mastery: 'Nick (Dagger)' }

export const DAGGER_ATTACK = sheetRoll(
  { ...daggerRequest, rollAttack: true, rollDamage: false },
  {
    title: 'Dagger',
    description: DAGGER_RULES,
    attack_rolls: [
      {
        formula: '1d20 + 4',
        total: 19,
        discarded: false,
        'critical-success': false,
        parts: [{ formula: '1d20', total: 15, faces: 20, rolls: [{ roll: 15 }] }, '+', 4],
      },
    ],
    roll_info: [['Mastery', 'Nick (Dagger)']],
  },
)

export const DAGGER_DAMAGE = sheetRoll(
  { ...daggerRequest, rollAttack: false, rollDamage: true },
  {
    title: 'Dagger',
    description: DAGGER_RULES,
    roll_info: [['Mastery', 'Nick (Dagger)']],
    damage_rolls: [
      [
        'Piercing Damage',
        { formula: '1d4 + 2', total: 4, discarded: false, parts: [{ formula: '1d4', total: 2, faces: 4, rolls: [{ roll: 2 }] }, '+', 2] },
        1,
      ],
    ],
  },
)

/** A racial action sent with "Display in VTT": its source and its source type are both "action". */
export const SHOWN_ACTION = sheetRoll(
  { type: 'trait', name: 'Breath Weapon', 'source-type': 'action' },
  { title: 'Breath Weapon', source: 'action', description: 'You exhale destructive energy in a 15-foot cone.' },
)
