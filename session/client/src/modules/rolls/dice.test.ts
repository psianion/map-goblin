import { describe, expect, it } from 'vitest';
import type { RollRequest, RollsState } from '@dnd/mechanics/rolls';
import type { TokenDef } from '@dnd/mechanics/tokens';
import type { TriggerPrompt, TriggersState } from '@dnd/mechanics/triggers';
import { advantageFits, bonusFor, promptAnsweredBy, readsAs, requestAnsweredBy } from './dice';

const ME = 'p-bram';
const ask = (over: Partial<RollRequest> = {}): RollRequest => ({
  id: 'q1',
  at: 0,
  label: 'Perception check',
  ability: 'perception',
  dc: 14,
  targets: [ME],
  results: [],
  shared: false,
  ...over,
});
const state = (...requests: RollRequest[]): RollsState => ({ log: [], requests });

describe('the request a sheet roll answers', () => {
  it('is the open request for the check that was rolled', () => {
    expect(requestAnsweredBy(state(ask()), ME, { kind: 'skill', subject: 'Perception', total: 16 })?.id).toBe('q1');
    expect(requestAnsweredBy(state(ask({ label: 'Sleight of Hand check', ability: 'sleight-of-hand' })), ME, { kind: 'skill', subject: 'Sleight of Hand', total: 9 })?.id).toBe('q1');
    expect(requestAnsweredBy(state(ask({ label: 'Strength check', ability: 'strength' })), ME, { kind: 'ability', subject: 'Strength', total: 9 })?.id).toBe('q1');
  });

  it('is nothing for another check, another kind of roll, no total, or no subject', () => {
    const open = state(ask());
    expect(requestAnsweredBy(open, ME, { kind: 'skill', subject: 'Stealth', total: 16 })).toBeUndefined();
    expect(requestAnsweredBy(open, ME, { kind: 'attack', subject: 'Perception', total: 16 })).toBeUndefined();
    expect(requestAnsweredBy(open, ME, { kind: 'skill', subject: 'Perception' })).toBeUndefined();
    expect(requestAnsweredBy(open, ME, { kind: 'skill', total: 16 })).toBeUndefined();
    expect(requestAnsweredBy(open, ME, { total: 16, subject: 'Perception' })).toBeUndefined();
    expect(requestAnsweredBy(undefined, ME, { kind: 'skill', subject: 'Perception', total: 16 })).toBeUndefined();
  });

  it('is nothing once this seat answered, for a request that is not for it, or for another seat', () => {
    const roll = { kind: 'skill', subject: 'Perception', total: 16 } as const;
    expect(requestAnsweredBy(state(ask({ results: [{ identityId: ME, playerName: 'Sam', total: 12, at: 1 }] })), ME, roll)).toBeUndefined();
    expect(requestAnsweredBy(state(ask({ targets: ['someone-else'] })), ME, roll)).toBeUndefined();
    expect(requestAnsweredBy(state(ask()), undefined, roll)).toBeUndefined();
  });

  it('keeps a save for a save and a check for a check', () => {
    const save = ask({ label: 'Wisdom save', ability: 'wisdom' });
    expect(requestAnsweredBy(state(save), ME, { kind: 'save', subject: 'Wisdom', total: 11 })?.id).toBe('q1');
    expect(requestAnsweredBy(state(save), ME, { kind: 'ability', subject: 'Wisdom', total: 11 })).toBeUndefined();
    const check = ask({ label: 'Wisdom check', ability: 'wisdom' });
    expect(requestAnsweredBy(state(check), ME, { kind: 'save', subject: 'Wisdom', total: 11 })).toBeUndefined();
  });

  it('answers the newest of two requests for the same check', () => {
    expect(requestAnsweredBy(state(ask({ id: 'old' }), ask({ id: 'new' })), ME, { kind: 'skill', subject: 'Perception', total: 16 })?.id).toBe('new');
  });

  it('reads the request\'s kind over its label (D4)', () => {
    const save = ask({ label: 'Wisdom', ability: 'wisdom', kind: 'save' });
    expect(requestAnsweredBy(state(save), ME, { kind: 'save', subject: 'Wisdom', total: 11 })?.id).toBe('q1');
    expect(requestAnsweredBy(state(save), ME, { kind: 'ability', subject: 'Wisdom', total: 11 })).toBeUndefined();
  });
});

describe('a typed bonus and one seen on the sheet', () => {
  const stats = { abilities: { dex: { score: 14, mod: 2 }, str: { score: 8, mod: -1 } }, seen: { skills: { 'sleight of hand': 7 }, proficiencies: { 'sleight of hand': 'Expertise' }, checks: { str: 1 }, saves: { dex: 6 } } };
  const who = (bonuses?: Record<string, number>, sheet = true) => ({ ...(sheet ? { sheet: { name: 'Nettle', id: 'k1', stats } } : {}), ...(bonuses ? { bonuses } : {}) });

  it('the typed one, kept only while it is the newer, comes first, with a sheet or without', () => {
    expect(bonusFor(who({ 'skill:sleightofhand': 9 }), 'sleight-of-hand', 'check')).toEqual({ bonus: 9, from: 'typed' });
    expect(bonusFor(who({ 'save:dex': 0 }), 'dexterity', 'save')).toEqual({ bonus: 0, from: 'typed' });
    expect(bonusFor(who({ 'check:dex': 3 }), 'dexterity', 'save')).toEqual({ bonus: 6, from: 'seen' });
    expect(bonusFor(who({ initiative: 5 }, false), 'initiative', 'initiative')).toEqual({ bonus: 5, from: 'typed' });
  });

  it('an ability check seen on the sheet counts, and a skill says how the sheet called its proficiency', () => {
    expect(bonusFor(who(), 'strength', 'check')).toEqual({ bonus: 1, from: 'seen' });
    expect(bonusFor(who(), 'sleight-of-hand', 'check')).toEqual({ bonus: 7, from: 'seen', proficiency: 'Expertise' });
  });
});

describe('the trap or room check a sheet roll answers (D2)', () => {
  const prompt = (over: Partial<TriggerPrompt> = {}): TriggerPrompt => ({ id: 'p1', triggerId: 't', kind: 'trap', targetIdentityId: ME, text: 'Pit', ability: 'dex', dc: 13, at: 1, ...over });
  const triggers = (...prompts: TriggerPrompt[]): TriggersState => ({ byScene: { s1: { fired: {}, armed: {}, disabled: {}, lightOverrides: {}, lightEdits: {}, prompts, log: [] } } });

  it('a save answers a trap of its ability; an ability check answers a room check of its ability', () => {
    expect(promptAnsweredBy(triggers(prompt()), 's1', ME, { kind: 'save', subject: 'Dexterity', total: 12 })?.id).toBe('p1');
    expect(promptAnsweredBy(triggers(prompt({ kind: 'ability-check', ability: 'wis' })), 's1', ME, { kind: 'ability', subject: 'Wisdom', total: 12 })?.id).toBe('p1');
  });

  it('nothing else answers: a check for a trap, another ability, a skill, someone else\'s prompt, another scene', () => {
    expect(promptAnsweredBy(triggers(prompt()), 's1', ME, { kind: 'ability', subject: 'Dexterity', total: 12 })).toBeUndefined();
    expect(promptAnsweredBy(triggers(prompt()), 's1', ME, { kind: 'save', subject: 'Wisdom', total: 12 })).toBeUndefined();
    expect(promptAnsweredBy(triggers(prompt({ kind: 'ability-check', ability: 'wis' })), 's1', ME, { kind: 'skill', subject: 'Wisdom', total: 12 })).toBeUndefined();
    expect(promptAnsweredBy(triggers(prompt({ targetIdentityId: 'p-other' })), 's1', ME, { kind: 'save', subject: 'Dexterity', total: 12 })).toBeUndefined();
    expect(promptAnsweredBy(triggers(prompt()), 's2', ME, { kind: 'save', subject: 'Dexterity', total: 12 })).toBeUndefined();
  });
});

describe('the bonus a seat rolls with (C2)', () => {
  const sheet = (stats: NonNullable<NonNullable<TokenDef['sheet']>['stats']>): Pick<TokenDef, 'sheet'> => ({ sheet: { name: 'Nettle', stats } });
  const stats = { abilities: { wis: { score: 14, mod: 2 }, dex: { score: 18, mod: 4 }, str: { score: 8, mod: -1 } }, seen: { skills: { 'sleight of hand': 9, perception: 7 }, saves: { dex: 6 }, initiative: 5 } };

  it('is the bonus the sheet showed for the same roll', () => {
    expect(bonusFor(sheet(stats), 'perception', 'check')).toEqual({ bonus: 7, from: 'seen' });
    expect(bonusFor(sheet(stats), 'sleight-of-hand', 'check')).toEqual({ bonus: 9, from: 'seen' });
    expect(bonusFor(sheet(stats), 'dexterity', 'save')).toEqual({ bonus: 6, from: 'seen' });
    expect(bonusFor(sheet(stats), 'dex', 'save')).toEqual({ bonus: 6, from: 'seen' });
    expect(bonusFor(sheet(stats), 'initiative', 'initiative')).toEqual({ bonus: 5, from: 'seen' });
  });

  it('else the ability modifier, else nothing', () => {
    expect(bonusFor(sheet(stats), 'insight', 'check')).toEqual({ bonus: 2, from: 'ability' });
    expect(bonusFor(sheet(stats), 'strength', 'check')).toEqual({ bonus: -1, from: 'ability' });
    expect(bonusFor(sheet(stats), 'wis', 'save')).toEqual({ bonus: 2, from: 'ability' });
    expect(bonusFor(sheet({ abilities: { dex: { score: 14, mod: 2 } } }), 'initiative', 'initiative')).toEqual({ bonus: 2, from: 'ability' });
    expect(bonusFor(sheet(stats), 'charisma', 'save')).toEqual({ bonus: 0, from: 'none' });
    expect(bonusFor(undefined, 'perception', 'check')).toEqual({ bonus: 0, from: 'none' });
  });

  describe('a save the starting class is proficient in', () => {
    const druid = (over: Partial<NonNullable<TokenDef['sheet']>> = {}, extra: Partial<NonNullable<NonNullable<TokenDef['sheet']>['stats']>> = {}): Pick<TokenDef, 'sheet'> => ({
      sheet: { name: 'Rowan', classes: [{ name: 'Druid', level: 5 }], stats: { abilities: { wis: { score: 20, mod: 5 }, dex: { score: 14, mod: 2 }, str: { score: 10, mod: 0 } }, proficiency: 3, ...extra }, ...over },
    });

    it('adds the proficiency bonus to the ability modifier, and only for that class\'s saves', () => {
      expect(bonusFor(druid(), 'wis', 'save')).toEqual({ bonus: 8, from: 'class' });
      expect(bonusFor(druid(), 'wisdom', 'save')).toEqual({ bonus: 8, from: 'class' });
      expect(bonusFor(druid(), 'dex', 'save')).toEqual({ bonus: 2, from: 'ability' });
      expect(bonusFor(druid({ classes: [{ name: '  druid ', level: 5 }] }), 'wis', 'save')).toEqual({ bonus: 8, from: 'class' });
    });

    it('a save seen in a roll still wins', () => {
      expect(bonusFor(druid({}, { seen: { saves: { wis: 9 } } }), 'wis', 'save')).toEqual({ bonus: 9, from: 'seen' });
    });

    it('a later class adds no saves', () => {
      const multi = druid({ classes: [{ name: 'Druid', level: 3 }, { name: 'Fighter', level: 2 }] });
      expect(bonusFor(multi, 'str', 'save')).toEqual({ bonus: 0, from: 'ability' });
      expect(bonusFor(multi, 'wis', 'save')).toEqual({ bonus: 8, from: 'class' });
    });

    it('an unknown class, no class or no proficiency bonus falls back to the ability modifier', () => {
      expect(bonusFor(druid({ classes: [{ name: 'Gunslinger', level: 5 }] }), 'wis', 'save')).toEqual({ bonus: 5, from: 'ability' });
      expect(bonusFor(druid({ classes: [{ name: 'constructor', level: 5 }] }), 'wis', 'save')).toEqual({ bonus: 5, from: 'ability' });
      expect(bonusFor(druid({ classes: undefined }), 'wis', 'save')).toEqual({ bonus: 5, from: 'ability' });
      expect(bonusFor(druid({}, { proficiency: undefined }), 'wis', 'save')).toEqual({ bonus: 5, from: 'ability' });
    });

    it('checks and initiative do not change', () => {
      expect(bonusFor(druid(), 'wisdom', 'check')).toEqual({ bonus: 5, from: 'ability' });
      expect(bonusFor(druid(), 'initiative', 'initiative')).toEqual({ bonus: 2, from: 'ability' });
    });
  });
});

describe('formula helpers', () => {
  it('advantage fits an empty field or exactly one d20', () => {
    expect(advantageFits('')).toBe(true);
    expect(advantageFits('1d20+1d4+3')).toBe(true);
    expect(advantageFits('2d20')).toBe(false);
    expect(advantageFits('2d6')).toBe(false);
    expect(advantageFits('nonsense')).toBe(false);
  });

  it('reads a formula back, or says it is not a roll yet', () => {
    expect(readsAs('1d20+1d4+3')).toEqual({ text: 'Reads as 1d20 + 1d4 + 3', bad: false });
    expect(readsAs('1d20+')).toEqual({ text: 'Not a roll yet', bad: true });
    expect(readsAs(' ')).toEqual({ text: '', bad: false });
  });
});
