// The night's moments as the scrubber marks them and the Chapters sheet lists them.

import type { Beat } from '@dnd/mechanics/record/beats';
import { rollsD20, type Repeat } from '../shell/foldRepeats';
import { sittingDate } from './sittings';
import type { Timeline } from './timeline';

/** The area codes a moment is about, for rooms the map only numbers. */
export const codesOf = (beat: Beat): string[] => {
  const facts = beat.facts as { rooms?: { code?: string }[]; room?: { code?: string } };
  const rooms = facts.rooms ?? (facts.room ? [facts.room] : []);
  return rooms.flatMap((r) => (r.code ? [r.code] : []));
};

/** What a moment says, a sitting its date until the DM writes something else. */
export const wordsOf = (beat: Beat): string => (beat.kind === 'sitting' && !beat.text ? sittingDate(beat.at[0]) : beat.text);

export interface Moment {
  beat: Beat;
  /** Where a click lands, playback ms. */
  t: number;
  text: string;
}

/** The chapters and the smaller moments being told, in playing order. */
export const momentsOf = (timeline: Timeline): Moment[] =>
  timeline.spans
    .filter(({ beat }) => beat.weight > 1)
    .map(({ beat, land }) => ({ beat, t: land, text: beat.chapter ?? wordsOf(beat) }))
    .sort((a, b) => a.t - b.t);

/**
 * What a roll's repeats are told by in the Chapters list; null for every other moment. A natural
 * 20 or 1 and a line in the DM's own words keep their place in the list.
 */
export function repeatOf({ beat }: Moment): Repeat | null {
  if (beat.kind !== 'roll') return null;
  const { who, title, formula, nat, dmOnly } = beat.facts;
  const name = title ?? formula;
  return {
    by: beat.seat ?? who,
    what: name === undefined ? null : JSON.stringify([who, name, dmOnly]),
    at: beat.at[0],
    alone: (nat !== undefined && rollsD20(formula)) || beat.written === true || beat.chapter !== undefined,
  };
}

/** The moment playback time `t` belongs to: the last one reached. */
export const momentAt = (moments: readonly Moment[], t: number): Moment | null => {
  let found: Moment | null = null;
  for (const m of moments) if (m.t <= t) found = m;
  return found;
};

/** The chapter before or after the one `t` belongs to; the first one stays itself. */
export function chapterFrom(moments: readonly Moment[], t: number, by: 1 | -1): Moment | null {
  const chapters = moments.filter((m) => m.beat.weight === 3);
  if (by > 0) return chapters.find((m) => m.t > t) ?? null;
  const reached = chapters.filter((m) => m.t <= t);
  return reached.at(-2) ?? reached[0] ?? null;
}
