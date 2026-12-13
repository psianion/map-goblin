// What a log line says about a roll that came with a kind (the sheet link): the kind's mark and
// its words, the words of the line, and a safe read of the fields off untrusted wire data. A
// row saved before kinds existed has none of this and never reaches it. No React here.

import {
  BicepsFlexed,
  Dices,
  FileHeart,
  HeartPlus,
  HeartPulse,
  ListOrdered,
  Lock,
  ScrollText,
  Shield,
  Sword,
  Target,
  WandSparkles,
  type LucideIcon,
} from '@dnd/ui/icons';
import { ROLL_KINDS, modeOf, type RollCard, type RollDamage, type RollKind, type RollMode, type RollSpell } from '@dnd/mechanics/rolls';
import { dndBeyondAddress } from '@dnd/mechanics/tokens';

/** The mark at the start of a line, one per kind, and the words it is named by. */
export const KIND_MARK: Record<RollKind, { icon: LucideIcon; words: string }> = {
  skill: { icon: Target, words: 'Skill check' },
  save: { icon: Shield, words: 'Saving throw' },
  ability: { icon: BicepsFlexed, words: 'Ability check' },
  attack: { icon: Sword, words: 'Attack' },
  spell: { icon: WandSparkles, words: 'Spell' },
  initiative: { icon: ListOrdered, words: 'Initiative' },
  'death-save': { icon: HeartPulse, words: 'Death save' },
  'hit-dice': { icon: HeartPlus, words: 'Hit dice' },
  'sheet-hp': { icon: FileHeart, words: 'Sheet hit points' },
  shown: { icon: ScrollText, words: 'Shown card' },
  // Items, traits, roll tables and chat lines are too rare for a mark of their own: the plain
  // roll mark, named for what they are.
  item: { icon: Dices, words: 'Item' },
  trait: { icon: Dices, words: 'Trait' },
  table: { icon: Dices, words: 'Roll table' },
  chat: { icon: Dices, words: 'Chat message' },
};

/** A roll sent only to the DM takes the kind's place with this one. */
export const PRIVATE_MARK = { icon: Lock, words: 'Private roll' } as const;

/** The words of the privacy label that sits beside a private roll. */
export const MODE_TAG: Partial<Record<RollMode, string>> = { dm: 'to DM', gmonly: 'GM only', blind: 'blind' };

/** What a roll with a kind carries, read off a log row. */
export interface SheetRoll {
  kind: RollKind;
  subject?: string;
  /** The sheet's character, when it named one. */
  character?: string;
  /** The seat that rolled, as the server stamped it. */
  player: string;
  nat?: 20 | 1;
  toHit?: number;
  damage: RollDamage[];
  spell?: RollSpell;
  card?: RollCard;
  mode: RollMode;
  /** Rolled on the table's server: the line shows the formula over the dice. */
  server?: true;
  /** The d20 advantage or disadvantage did not keep. */
  dropped?: number;
  /** Answers a request; its title names the request and its DC. */
  asked?: true;
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const whole = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

const CARD_WHATS: readonly RollCard['what'][] = ['spell', 'item', 'trait', 'portrait'];

function readSpell(v: unknown): RollSpell | undefined {
  const o = rec(v);
  const spell: RollSpell = {};
  for (const key of ['levelSchool', 'castAt', 'range', 'duration'] as const) {
    const s = text(o[key]);
    if (s) spell[key] = s;
  }
  if (o.concentration === true) spell.concentration = true;
  if (o.ritual === true) spell.ritual = true;
  return Object.keys(spell).length > 0 ? spell : undefined;
}

/** A card's facts for a reader: no blanks, none said twice (whatever the case), each starting with a capital. */
export function cleanFacts(facts: readonly string[]): string[] {
  const seen = new Set<string>();
  return facts.flatMap((raw) => {
    const fact = raw.trim();
    const key = fact.toLowerCase();
    if (!fact || seen.has(key)) return [];
    seen.add(key);
    return [fact[0].toUpperCase() + fact.slice(1)];
  });
}

function readCard(v: unknown): RollCard | undefined {
  const o = rec(v);
  const name = text(o.name);
  const what = CARD_WHATS.find((w) => w === o.what);
  if (!name || !what) return undefined;
  const facts = cleanFacts((Array.isArray(o.facts) ? o.facts : []).filter((f): f is string => typeof f === 'string'));
  const image = text(o.image);
  return { what, name, facts, ...(image && dndBeyondAddress(image, 300) ? { image } : {}) };
}

/**
 * The kind's fields of one log row, or nothing when the row has no (known) kind: a row saved
 * before kinds, or from a newer build, reads as the plain line it always was. The row is wire
 * data, so every field is checked here and none is computed on.
 */
export function readSheetRoll(row: unknown): SheetRoll | undefined {
  const e = rec(row);
  const kind = ROLL_KINDS.find((k) => k === e.kind);
  if (!kind) return undefined;
  const damage = (Array.isArray(e.damage) ? e.damage : []).flatMap((raw): RollDamage[] => {
    const d = rec(raw);
    const amount = whole(d.amount);
    if (amount === undefined) return [];
    const type = text(d.type);
    return [{ amount, ...(type ? { type } : {}), ...(d.crit === true ? { crit: true } : {}), ...(d.healing === true ? { healing: true } : {}) }];
  });
  const subject = text(e.subject);
  const character = text(e.characterName);
  const toHit = whole(e.toHit);
  const spell = readSpell(e.spell);
  const card = kind === 'shown' ? readCard(e.card) : undefined;
  return {
    kind,
    ...(subject ? { subject } : {}),
    ...(character ? { character } : {}),
    player: text(e.playerName) ?? 'Someone',
    ...(e.nat === 20 || e.nat === 1 ? { nat: e.nat } : {}),
    ...(toHit !== undefined ? { toHit } : {}),
    damage,
    ...(spell ? { spell } : {}),
    ...(card ? { card } : {}),
    ...(e.source === 'server' ? { server: true as const } : {}),
    ...(typeof e.dropped === 'number' ? { dropped: e.dropped } : {}),
    ...(typeof e.requestId === 'string' && e.requestId ? { asked: true as const } : {}),
    mode: modeOf({ mode: ['public', 'dm', 'gmonly', 'blind'].includes(String(e.mode)) ? (e.mode as RollMode) : undefined, visibility: e.visibility === 'public' ? 'public' : 'private' }),
  };
}

/** "Strength check", "Constitution save", "Stealth": the name of what was rolled, when it has one. */
export function rollLabel(r: Pick<SheetRoll, 'kind' | 'subject'>): string | undefined {
  switch (r.kind) {
    case 'ability':
      return r.subject ? `${r.subject} check` : undefined;
    case 'save':
      return r.subject ? `${r.subject} save` : undefined;
    case 'initiative':
      return 'Initiative';
    case 'death-save':
      return 'Death save';
    case 'hit-dice':
      return 'Hit dice';
    default:
      return r.subject;
  }
}

/** "1st level", from the level a spell was cast at or, failing that, the level it is. A cantrip has none. */
export function spellLevel(spell: RollSpell | undefined): string | undefined {
  if (!spell) return undefined;
  const cast = spell.castAt?.trim();
  if (cast && /^\d/.test(cast)) return /level/i.test(cast) ? cast : `${cast} level`;
  const m = /^(\d+(?:st|nd|rd|th))\s+level/i.exec(spell.levelSchool ?? '');
  return m ? `${m[1]} level` : undefined;
}

/** A damage entry's words: the type, with "critical" in front when it was one. "healing" when it healed. */
export function damageWord(d: RollDamage): string {
  const base = d.type ?? (d.healing ? 'healing' : 'damage');
  return d.crit ? `critical ${base}` : base;
}

/** Temporary hit points arrive as a healing entry of type "temp hp"; they are not a heal. */
export const isTempHp = (d: RollDamage): boolean => d.healing === true && /^temp/.test(d.type ?? '');

/** What a shown card is called on its line: "shows a spell", "shows a portrait". */
export const SHOWN_VERB: Record<RollCard['what'], string> = {
  spell: 'shows a spell',
  item: 'shows an item',
  trait: 'shows a trait',
  portrait: 'shows a portrait',
};
