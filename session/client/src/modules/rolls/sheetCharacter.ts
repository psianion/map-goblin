/**
 * The whole character a Beyond20 sheet update carries (`request.character`, §Beyond20
 * Character Format), read into what `pc-link-sheet` and `pc-sync-sheet` take. Display data
 * only: nothing here is recomputed, every part that is not usable is left out on its own, and
 * every length is capped before it leaves the tab because the server refuses an over-long
 * value instead of trimming it.
 */

import { CONDITIONS } from '@dnd/mechanics/initiative';
import type { AbilityKey, SheetStats } from '@dnd/mechanics/tokens';

export interface SheetClass {
  name: string;
  level: number;
}

/** What `pc-link-sheet` takes as `sheet` (the server drops what it does not like). */
export interface SheetIdentity {
  name: string;
  id: string;
  url?: string;
  avatar?: string;
  classes?: SheetClass[];
  level?: number;
  race?: string;
  exhaustion?: number;
}

export interface SheetCharacter {
  sheet: SheetIdentity;
  hp?: { max: number; current: number; temp?: number };
  ac?: number;
  speed?: number;
  /** The sheet's set, lower-cased and kept to the table's own names; `exhaustion` is in it
   *  while the level is above 0. */
  conditions: string[];
  /** Abilities, proficiency and spell numbers, as `pc-link-sheet` (inside `sheet`) and `pc-sync-sheet` take them. */
  stats?: Omit<SheetStats, 'seen'>;
}

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;

/** Kept whole, or dropped: a sliced address is a broken link that still looks valid. */
const address = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;

/** Beyond20 sends some numbers as strings ("15"); only a plain whole number counts. */
function whole(value: unknown, min: number, max: number): number | undefined {
  const n = typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : undefined;
}

/** `{Rogue: "3"}` → `[{name: 'Rogue', level: 3}]`; an entry that is not a class and a level is left out. */
function classesOf(value: unknown): SheetClass[] | undefined {
  const out: SheetClass[] = [];
  for (const [rawName, rawLevel] of Object.entries(obj(value))) {
    const name = text(rawName, 40);
    const level = whole(rawLevel, 1, 20);
    if (name && level !== undefined) out.push({ name, level });
  }
  return out.length > 0 && out.length <= 6 ? out : undefined;
}

const known: readonly string[] = CONDITIONS;

/** "+3", "-1", "3", 3, or a sum like "+5 + 3" (8); anything else, or outside `min..max`, is undefined. */
export function signed(value: unknown, min: number, max: number): number | undefined {
  const text = typeof value === 'string' ? value.replace(/\s+/g, '') : '';
  const n = /^[+-]?\d+([+-]\d+)*$/.test(text) ? text.match(/[+-]?\d+/g)!.reduce((sum, part) => sum + Number(part), 0) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : undefined;
}

export const ABILITY_KEYS: readonly AbilityKey[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

/** "STR", "Strength" or "str" → `str`. */
export function abilityKey(value: unknown): AbilityKey | undefined {
  const key = typeof value === 'string' ? value.trim().slice(0, 3).toLowerCase() : '';
  return (ABILITY_KEYS as readonly string[]).includes(key) ? (key as AbilityKey) : undefined;
}

/** `[["Strength", "STR", "10", "+0"], …]` → `{str: {score: 10, mod: 0}}`; a row that does not fit is left out. */
function abilitiesOf(value: unknown): SheetStats['abilities'] {
  if (!Array.isArray(value)) return undefined;
  const out: NonNullable<SheetStats['abilities']> = {};
  for (const row of value) {
    if (!Array.isArray(row)) continue;
    const key = abilityKey(row[1]) ?? abilityKey(row[0]);
    const score = signed(row[2], 1, 30);
    const mod = signed(row[3], -5, 10);
    if (key && score !== undefined && mod !== undefined) out[key] = { score, mod };
  }
  return Object.keys(out).length ? out : undefined;
}

/** `spell_saves` and `spell_attacks`, each keyed by class name, → one entry per class that has either. */
function spellcastingOf(c: Record<string, unknown>): SheetStats['spellcasting'] {
  const saves = obj(c.spell_saves);
  const attacks = obj(c.spell_attacks);
  const out: NonNullable<SheetStats['spellcasting']> = [];
  for (const raw of new Set([...Object.keys(saves), ...Object.keys(attacks)])) {
    const name = text(raw, 40);
    const dc = signed(saves[raw], 1, 40);
    const attack = signed(attacks[raw], -10, 30);
    if (!name || (dc === undefined && attack === undefined)) continue;
    out.push({ name, ...(dc !== undefined ? { dc } : {}), ...(attack !== undefined ? { attack } : {}) });
  }
  return out.length ? out.slice(0, 6) : undefined;
}

/** The sheet's own numbers; each part left out on its own when it does not fit. */
function statsOf(c: Record<string, unknown>): SheetCharacter['stats'] {
  const abilities = abilitiesOf(c.abilities);
  const proficiency = signed(c.proficiency, 2, 6);
  const spellcasting = spellcastingOf(c);
  const out = {
    ...(abilities ? { abilities } : {}),
    ...(proficiency !== undefined ? { proficiency } : {}),
    ...(spellcasting ? { spellcasting } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/** A PC's sheet, or undefined for anything else: a monster stat block must never reach a seat's character. */
export function parseSheetCharacter(value: unknown): SheetCharacter | undefined {
  const c = obj(value);
  if (c.type !== 'Character') return undefined;
  const name = text(c.name, 60);
  const id = typeof c.id === 'number' && Number.isInteger(c.id) ? String(c.id) : address(c.id, 40);
  if (!name || !id) return undefined;

  const classes = classesOf(c.classes);
  const level = whole(c.level, 1, 20) ?? (classes ? Math.min(20, classes.reduce((sum, k) => sum + k.level, 0)) : undefined);
  const race = text(c.race, 40);
  const exhaustion = whole(c.exhaustion, 0, 10);
  const url = address(c.url, 300);
  const avatar = address(c.avatar, 300);

  const max = whole(c['max-hp'], 1, 9999);
  const current = whole(c.hp, -9999, 9999);
  const temp = whole(c['temp-hp'], 0, 9999);
  const hp =
    max !== undefined && current !== undefined
      ? { max, current: Math.max(0, Math.min(max, current)), ...(temp ? { temp } : {}) }
      : undefined;

  const names = Array.isArray(c.conditions) ? c.conditions : [];
  const conditions = [
    ...new Set(
      names.flatMap((n) => (typeof n === 'string' && known.includes(n.trim().toLowerCase()) ? [n.trim().toLowerCase()] : [])),
    ),
  ];
  if (exhaustion && !conditions.includes('exhaustion')) conditions.push('exhaustion');

  const ac = whole(c.ac, 0, 99);
  const speed = whole(c.speed, 0, 999);
  const stats = statsOf(c);
  return {
    sheet: {
      name,
      id,
      ...(url ? { url } : {}),
      ...(avatar ? { avatar } : {}),
      ...(classes ? { classes } : {}),
      ...(level !== undefined ? { level } : {}),
      ...(race ? { race } : {}),
      ...(exhaustion !== undefined ? { exhaustion } : {}),
    },
    ...(hp ? { hp } : {}),
    ...(ac !== undefined ? { ac } : {}),
    ...(speed !== undefined ? { speed } : {}),
    conditions,
    ...(stats ? { stats } : {}),
  };
}

/** "Halfling Rogue 3" / "Fighter 3 / Wizard 2": what the card says under the name. */
export function sheetSummary(sheet: Pick<SheetIdentity, 'race' | 'classes' | 'level'>): string {
  const classes = sheet.classes?.length
    ? sheet.classes.map((k) => `${k.name} ${k.level}`).join(' / ')
    : sheet.level !== undefined
      ? `Level ${sheet.level}`
      : '';
  return [sheet.race, classes].filter(Boolean).join(' ');
}
