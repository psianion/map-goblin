// The party rail's entries (plan 6.1) and what each portrait says without opening anything
// (6.2), as plain data: one entry per player seat with its character and that character's token
// on the live scene, then the PC tokens no seat holds. No React, no Pixi, so it tests as data.

import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { RollEvent } from '@dnd/mechanics/rolls';
import type { AbilityKey, Token, TokenDef, TokensState } from '@dnd/mechanics/tokens';
import { withoutSupersededSeats } from '../../shell/top/roster';
import type { CombatBar, CombatChip } from '../initiative/useCombatBar';
import { KIND_LABEL, hpFraction, kindOf, sceneTokens } from './play';
import { agoWords, badgeKeys, classLevel, type BadgeKey } from './tokenMarks';

/** "Rogue 3 / Fighter 1" off a linked sheet, else what kind of token it is. */
export function classLine(t: Pick<TokenDef, 'kind' | 'sheet'>): string {
  return (t.sheet && classLevel(t.sheet)) || KIND_LABEL[kindOf(t)];
}

export interface RailEntry {
  /** The seat's identity id, or `token:<id>` for a PC token no seat holds. */
  key: string;
  seat: PlayerInfo | null;
  /** The seat's character (the PC def it owns). */
  def: TokenDef | undefined;
  /** That character's token on the live scene. */
  token: Token | undefined;
  /** This seat's own entry. */
  mine: boolean;
}

/** Where an entry's numbers come from: the token when it is on the scene, else the character. */
export const railSubject = (e: RailEntry): TokenDef | Token | undefined => e.token ?? e.def;

/** The rail, in roster order; a player's own entry first. */
export function railEntries(
  players: readonly PlayerInfo[],
  tokens: TokensState | undefined,
  sceneId: string | null | undefined,
  me?: string,
): RailEntry[] {
  const seats = withoutSupersededSeats(players).filter((p) => p.role === 'player');
  const pcTokens = sceneTokens(tokens, sceneId).filter((t) => kindOf(t) === 'pc');
  const library = Object.values(tokens?.library ?? {});
  const used = new Set<string>();
  const entries: RailEntry[] = seats.map((seat) => {
    const def = library.find((d) => d.kind === 'pc' && d.ownerIdentityId === seat.identityId);
    const token =
      (def && pcTokens.find((t) => t.defId === def.id && !used.has(t.id))) ??
      pcTokens.find((t) => t.ownerId === seat.identityId && !used.has(t.id));
    if (token) used.add(token.id);
    return { key: seat.identityId, seat, def, token, mine: seat.identityId === me };
  });
  const seatIds = new Set(seats.map((s) => s.identityId));
  const loose = pcTokens
    .filter((t) => !used.has(t.id) && !(t.ownerId && seatIds.has(t.ownerId)))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((token): RailEntry => ({ key: `token:${token.id}`, seat: null, def: undefined, token, mine: false }));
  const all = [...entries, ...loose];
  const own = all.findIndex((e) => e.mine);
  return own > 0 ? [all[own]!, ...all.slice(0, own), ...all.slice(own + 1)] : all;
}

/** The rail key of a PC token: its seat's entry when a seat holds it, else its own. */
export function railKeyOf(entries: readonly RailEntry[], tokenId: string): string | undefined {
  return entries.find((e) => e.token?.id === tokenId)?.key;
}

/** A fighter on the rail during a fight (turn-rail plan 2). */
export interface FightSeat {
  /** The rail entry's key when the fighter is one, else `fight:<entry key>`. */
  key: string;
  chip: CombatChip;
  /** The rail entry this fighter is, when it is one: it keeps that entry's disc, pills and card. */
  entry: RailEntry | undefined;
  /** Its turn now, as far as this seat is told. */
  current: boolean;
}

/**
 * The rail during a fight: the fighters with the current turn first and the order after it,
 * wrapping, then the rail entries not in the fight in their usual order. While initiative is
 * rolled, the stored order. While a combatant this seat is not sent acts (`current` -1), the
 * rotation it last saw (`remembered`: the entry key that last had the turn), with no current.
 * Null outside a fight.
 */
export function fightRail(
  entries: readonly RailEntry[],
  bar: Pick<CombatBar, 'active' | 'gathering' | 'order' | 'current'>,
  remembered: string | null,
): { fighters: FightSeat[]; rest: RailEntry[] } | null {
  if (!bar.active) return null;
  const used = new Set<RailEntry>();
  const seats = bar.order.map((chip): FightSeat => {
    const entry = entries.find(
      (e) => !used.has(e) && (chip.tokenId ? e.token?.id === chip.tokenId : chip.kind === 'pc' && !!chip.identityId && e.seat?.identityId === chip.identityId),
    );
    if (entry) used.add(entry);
    return { key: entry?.key ?? `fight:${chip.key}`, chip, entry, current: !bar.gathering && chip.current };
  });
  const lead = bar.gathering ? -1 : bar.current >= 0 ? bar.current : seats.findIndex((s) => s.chip.key === remembered);
  return { fighters: lead > 0 ? [...seats.slice(lead), ...seats.slice(0, lead)] : seats, rest: entries.filter((e) => !used.has(e)) };
}

/** Up to two condition or concentration marks, and how many more there are (the mock's `marks`). */
export function railMarks(t: Parameters<typeof badgeKeys>[0]): { shown: BadgeKey[]; more: BadgeKey[] } {
  const keys = badgeKeys(t);
  return { shown: keys.slice(0, 2), more: keys.slice(2) };
}

const RING_R = 24.5;
const TEMP_R = 29;
const C = 2 * Math.PI * RING_R;
const CT = 2 * Math.PI * TEMP_R;

/** The hit point arc and the temporary arc around a portrait, as SVG dash arrays; null without a pool. */
export function ringArcs(t: Pick<TokenDef, 'hp'>): { arc: string; temp: string | null; danger: boolean; empty: boolean } | null {
  const f = hpFraction(t);
  if (f === null || !t.hp) return null;
  const temp = t.hp.temp ? Math.min(1, t.hp.temp / t.hp.max) : 0;
  return {
    arc: `${(f * C).toFixed(1)} ${C.toFixed(1)}`,
    temp: temp > 0 ? `${(temp * CT).toFixed(1)} ${CT.toFixed(1)}` : null,
    danger: f <= 1 / 3,
    empty: f === 0,
  };
}

export const ABILITY_ORDER: readonly AbilityKey[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

/** "+3", "-1", "+0". */
export const signedText = (n: number): string => (n >= 0 ? `+${n}` : `${n}`);

/** "2 minutes ago", from a time in ms since the epoch. */
export const since = (at: number, now = Date.now()): string => agoWords(Math.max(0, now - at));

/** A seat's last rolls in the log, newest first: what, the total, when. Sheet notes are not rolls. */
export function seatRolls(log: readonly RollEvent[] | undefined, identityId: string, n = 3): { id: string; what: string; total: number; at: number }[] {
  const out: { id: string; what: string; total: number; at: number }[] = [];
  for (let i = (log?.length ?? 0) - 1; i >= 0 && out.length < n; i--) {
    const e = log![i]!;
    if (e.identityId !== identityId || e.kind === 'sheet-hp' || e.total === undefined) continue;
    out.push({ id: e.id, what: e.subject ?? e.title ?? e.formula ?? 'Roll', total: e.total, at: e.at });
  }
  return out;
}

/** The bonuses seen in rolls, in words: "Stealth +7, Dex save +4, Initiative +3". */
export function seenWords(seen: NonNullable<NonNullable<TokenDef['sheet']>['stats']>['seen']): string[] {
  if (!seen) return [];
  const title = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase()).replace(/ Of /g, ' of ');
  return [
    ...Object.entries(seen.skills ?? {}).map(([name, bonus]) => `${title(name)} ${signedText(bonus)}`),
    ...ABILITY_ORDER.flatMap((a) => (seen.saves?.[a] !== undefined ? [`${title(a)} save ${signedText(seen.saves[a]!)}`] : [])),
    ...(seen.initiative !== undefined ? [`Initiative ${signedText(seen.initiative)}`] : []),
  ];
}
