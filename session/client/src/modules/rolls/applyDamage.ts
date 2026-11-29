// "Apply to…" on a log line (DM only): the amounts a roll carried, grouped by type with a half
// or a double each, and the commands that put them on tokens. Damage and healing go through the
// existing `tokens.damage` and `tokens.heal`; temporary hit points, which neither of those
// touches, through the existing `tokens.update` of the token's hit points. Nothing here is a
// new server command.

import type { RollDamage } from '@dnd/mechanics/rolls';
import type { Token } from '@dnd/mechanics/tokens';
import { sendTokens } from '../tokens/play';
import { sendRolls } from './dice';
import { isTempHp } from './rollKinds';

export type Change = 'half' | 'double';

/** One damage type's total from the roll; a critical entry of the same type adds to it. */
export interface DamageGroup {
  type: string;
  amount: number;
}

/** The damage entries (not healing) grouped by type, in the order they were rolled. */
export function damageGroups(damage: readonly RollDamage[]): DamageGroup[] {
  const groups: DamageGroup[] = [];
  for (const d of damage) {
    if (d.healing) continue;
    const type = d.type ?? 'damage';
    const group = groups.find((g) => g.type === type);
    if (group) group.amount += d.amount;
    else groups.push({ type, amount: d.amount });
  }
  return groups;
}

/** A type's amount after its half (rounded down, as the rules do) or its double. */
export const changed = (amount: number, change: Change | undefined): number =>
  change === 'half' ? Math.floor(amount / 2) : change === 'double' ? amount * 2 : amount;

/** Hit points healed and temporary hit points granted by a roll's healing entries. */
export function healingOf(damage: readonly RollDamage[]): { heal: number; temp: number } {
  let heal = 0;
  let temp = 0;
  for (const d of damage) {
    if (!d.healing) continue;
    if (isTempHp(d)) temp += d.amount;
    else heal += d.amount;
  }
  return { heal, temp };
}

/** The pool after damage: temporary hit points take it first, as `tokens.damage` does. */
export function afterDamage(hp: NonNullable<Token['hp']>, amount: number): { current: number; temp: number } {
  const temp = hp.temp ?? 0;
  if (temp > 0) {
    const left = temp - amount;
    return { current: Math.max(0, hp.current + Math.min(0, left)), temp: Math.max(0, left) };
  }
  return { current: Math.max(0, hp.current - amount), temp: 0 };
}

const HP_MAX = 9999;

/** One line in the DM's log of what was applied, as the roll's own words and the new numbers. */
export interface Applied {
  /** "Willow's Ice Knife". */
  source: string;
  /** "cold halved", when a type was changed. */
  note: string;
}

const cap200 = (s: string): string => s.slice(0, 200);

const names = (tokens: readonly Token[]): string => tokens.map((t) => t.name).join(', ');

const poolText = (hp: NonNullable<Token['hp']>, after: { current: number }): string => `${hp.current}/${hp.max} to ${after.current}/${hp.max}`;

/** Sends the damage, then one DM-only line saying what it did. The total is never below 1. */
export function applyDamage(targets: readonly Token[], total: number, applied: Applied): void {
  const pooled = targets.filter((t) => t.hp);
  if (pooled.length === 0 || total < 1) return;
  const amount = Math.min(HP_MAX, total);
  sendTokens('damage', { targets: pooled.map((t) => t.id), amount });
  const trail = pooled.length === 1 && pooled[0].hp ? ` (${poolText(pooled[0].hp, afterDamage(pooled[0].hp, amount))})` : '';
  const verb = pooled.length === 1 ? 'takes' : 'take';
  sendRolls('post', {
    source: 'manual',
    mode: 'gmonly',
    text: cap200(`${names(pooled)} ${verb} ${amount}${pooled.length > 1 ? ' each' : ''} from ${applied.source}${applied.note ? `, ${applied.note}` : ''}${trail}`),
  });
}

/** Sends the healing and the temporary hit points a roll carried, then one DM-only line. */
export function applyHealing(targets: readonly Token[], heal: number, temp: number, source: string): void {
  const pooled = targets.filter((t) => t.hp);
  if (pooled.length === 0 || (heal < 1 && temp < 1)) return;
  if (heal > 0) sendTokens('heal', { targets: pooled.map((t) => t.id), amount: Math.min(HP_MAX, heal) });
  // Temporary hit points do not stack: the higher of what the token has and what is granted.
  // The update names the pool whole, so it carries the hit points the heal just made.
  if (temp > 0) {
    for (const t of pooled) {
      if (!t.hp) continue;
      const current = Math.min(t.hp.max, t.hp.current + Math.max(0, heal));
      sendTokens('update', { id: t.id, hp: { max: t.hp.max, current, temp: Math.min(HP_MAX, Math.max(t.hp.temp ?? 0, temp)) } });
    }
  }
  const one = pooled.length === 1;
  const did = [heal > 0 ? `${one ? 'regains' : 'regain'} ${heal}` : '', temp > 0 ? `${one ? 'gains' : 'gain'} ${temp} temporary hit points` : ''].filter(Boolean).join(' and ');
  sendRolls('post', { source: 'manual', mode: 'gmonly', text: cap200(`${names(pooled)} ${did} from ${source}`) });
}
