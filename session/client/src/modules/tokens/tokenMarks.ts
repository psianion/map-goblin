// What a token says about itself beyond its name and hit points, as plain data: which
// condition badges it wears and in what order, the temporary hit points strip, the death save
// dots, the link to a sheet, and the words each of those is named by. The map, the cards, the
// party rows and the character sheet all read this, so they cannot disagree. No React, no Pixi.

import type { TokenDef, TokenSheet } from '@dnd/mechanics/tokens';
import { conditionLabel } from './play';

/** The glyph and the name of every mark a token can wear. */
export type BadgeKey =
  | 'down'
  | 'unconscious'
  | 'paralyzed'
  | 'petrified'
  | 'stunned'
  | 'incapacitated'
  | 'concentrating'
  | 'restrained'
  | 'grappled'
  | 'prone'
  | 'blinded'
  | 'frightened'
  | 'poisoned'
  | 'charmed'
  | 'deafened'
  | 'invisible'
  | 'exhaustion';

/**
 * The order badges are picked in: whatever ends a turn first (down, unconscious, paralyzed,
 * petrified, stunned, incapacitated), then concentration, then what changes rolls and movement
 * (restrained, grappled, prone), then the rest, then exhaustion.
 */
export const BADGE_ORDER: readonly BadgeKey[] = [
  'down',
  'unconscious',
  'paralyzed',
  'petrified',
  'stunned',
  'incapacitated',
  'concentrating',
  'restrained',
  'grappled',
  'prone',
  'blinded',
  'frightened',
  'poisoned',
  'charmed',
  'deafened',
  'invisible',
  'exhaustion',
];

/** Three slots on a token; past three the last slot is the "+N" count. */
export const BADGE_SLOTS = 3;

type Marked = Pick<TokenDef, 'hp' | 'conditions' | 'concentration' | 'sheet' | 'deathSaves'>;

/** At 0 hit points, as far as this seat can see the pool. */
export const isDown = (t: Pick<TokenDef, 'hp'>): boolean => !!t.hp && t.hp.current <= 0;

/** The badges a token wears, in order. Down takes Unconscious's place at 0 hit points. */
export function badgeKeys(t: Marked): BadgeKey[] {
  const down = isDown(t);
  const has = new Set<string>(t.conditions ?? []);
  if (down) has.delete('unconscious');
  if (down) has.add('down');
  if (t.concentration) has.add('concentrating');
  return BADGE_ORDER.filter((key) => has.has(key));
}

/** The badges that get a slot and the ones the "+N" holds. */
export function badgeSlots(keys: readonly BadgeKey[]): { shown: BadgeKey[]; hidden: BadgeKey[] } {
  if (keys.length <= BADGE_SLOTS) return { shown: [...keys], hidden: [] };
  return { shown: keys.slice(0, BADGE_SLOTS - 1), hidden: keys.slice(BADGE_SLOTS - 1) };
}

/** A badge's name, with the exhaustion level when the sheet gave one. */
export function badgeName(key: BadgeKey, t: Pick<TokenDef, 'concentration' | 'sheet'>): string {
  if (key === 'down') return 'Down';
  if (key === 'concentrating') return t.concentration ? `Concentrating on ${t.concentration}` : 'Concentrating';
  if (key === 'exhaustion') return t.sheet?.exhaustion ? `Exhaustion ${t.sheet.exhaustion}` : 'Exhaustion';
  return conditionLabel(key);
}

/**
 * "Poisoned · from Nettle's sheet" or "Poisoned · set by the DM". A linked character whose sheet
 * has said what it holds tells the two apart; a link made before that was kept reads as from the sheet.
 */
export function badgeTip(key: BadgeKey, t: Pick<TokenDef, 'concentration' | 'sheet'>): string {
  const name = badgeName(key, t);
  // Down and Concentrating are the table's own words about the character, not a condition from either place.
  if (key === 'down' || key === 'concentrating') return name;
  const fromSheet = t.sheet && (t.sheet.conditions === undefined || t.sheet.conditions.includes(key));
  return fromSheet && t.sheet ? `${name} · from ${t.sheet.name}'s sheet` : `${name} · set by the DM`;
}

/** What the "+N" names: the badges it hides. */
export const overflowTip = (hidden: readonly BadgeKey[], t: Pick<TokenDef, 'concentration' | 'sheet'>): string =>
  hidden.map((key) => badgeName(key, t)).join(', ');

/** Temporary hit points as a share of the maximum, for the dotted strip on the bar; 0 when none. */
export function tempShare(t: Pick<TokenDef, 'hp'>): number {
  const temp = t.hp?.temp ?? 0;
  return t.hp && t.hp.max > 0 && temp > 0 ? Math.min(1, temp / t.hp.max) : 0;
}

export const tempTip = (temp: number): string => `${temp} temporary hit point${temp === 1 ? '' : 's'}`;

/** "Death saves: 1 passed, 1 failed". */
export const deathSaveTip = (saves: NonNullable<TokenDef['deathSaves']>): string =>
  `Death saves: ${saves.passed} passed, ${saves.failed} failed`;

/** The death saves a downed token shows, or none (not down, or no saves counted yet). */
export function deathSavesOf(t: Pick<TokenDef, 'hp' | 'deathSaves'>): NonNullable<TokenDef['deathSaves']> | null {
  return isDown(t) && t.deathSaves ? t.deathSaves : null;
}

export const followsSheet = (t: Pick<TokenDef, 'sheet'>): TokenSheet | undefined => t.sheet;

/** "Fighter 3", "Fighter 3 / Wizard 2", "Level 4": what a sheet says of the class. */
export function classLevel(sheet: Pick<TokenSheet, 'classes' | 'level'>): string {
  if (sheet.classes?.length) return sheet.classes.map((k) => `${k.name} ${k.level}`).join(' / ');
  return sheet.level !== undefined ? `Level ${sheet.level}` : '';
}

/** "2 minutes ago", for how long since the sheet last spoke; never shown when it is not known. */
export function agoWords(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'} ago`;
}

/** "Follows Nettle's D&D Beyond sheet", with "updated 2 minutes ago" when the table knows when it last wrote from it. */
export function linkTip(sheet: Pick<TokenSheet, 'name' | 'syncedAt'>, now = Date.now()): string {
  const base = `Follows ${sheet.name}'s D&D Beyond sheet`;
  return sheet.syncedAt === undefined ? base : `${base} · updated ${agoWords(Math.max(0, now - sheet.syncedAt))}`;
}

/**
 * Every mark on a token in words, for the map's hover: the canvas draws the marks but has no
 * way to name them, so the table names them beside the token.
 */
export function markTips(t: Marked): string[] {
  const { shown, hidden } = badgeSlots(badgeKeys(t));
  const tips = [...shown, ...hidden].map((key) => badgeTip(key, t));
  if (t.hp?.temp) tips.push(tempTip(t.hp.temp));
  const saves = deathSavesOf(t);
  if (saves) tips.push(deathSaveTip(saves));
  if (t.sheet) tips.push(linkTip(t.sheet));
  return tips;
}
