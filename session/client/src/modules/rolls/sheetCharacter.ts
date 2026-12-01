/**
 * The whole character a Beyond20 sheet update carries (`request.character`, §Beyond20
 * Character Format), read into what `pc-link-sheet` and `pc-sync-sheet` take. Display data
 * only: nothing here is recomputed, every part that is not usable is left out on its own, and
 * every length is capped before it leaves the tab because the server refuses an over-long
 * value instead of trimming it.
 */

import { CONDITIONS } from '@dnd/mechanics/initiative';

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
