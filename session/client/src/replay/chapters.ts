// The night's moments as the scrubber marks them and the Chapters sheet lists them.

import type { Beat } from '@dnd/mechanics/record/beats';
import { sittingDate } from './sittings';
import type { Timeline } from './timeline';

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
    .map(({ beat, land }) => ({ beat, t: land, text: beat.kind === 'sitting' ? sittingDate(beat.at[0]) : beat.text }))
    .sort((a, b) => a.t - b.t);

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
