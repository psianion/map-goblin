// The night's moments as the scrubber marks them and the Chapters sheet lists them.

import type { Beat } from '@dnd/mechanics/record/beats';
import { sittingDate } from './sittings';
import type { Timeline } from './timeline';

export interface Moment {
  beat: Beat;
  /** The row a click lands on. */
  index: number;
  /** That row's playback ms. */
  t: number;
  text: string;
}

/** A walk and a roll call are watched from their start; any other moment is there on its last row. */
const landing = (beat: Beat): number => (beat.kind === 'walk' || beat.kind === 'roll-call' ? beat.seq[0] : beat.seq[1]);

/** The chapters and the smaller moments, in playing order. A secret one is for the DM's eyes only. */
export function momentsOf(timeline: Timeline, beats: readonly Beat[], asPlayers: boolean): Moment[] {
  const rowOf = new Map(timeline.rows.map((row, i) => [row.seq, i]));
  return beats
    .filter((beat) => beat.weight > 1 && !(beat.secret && asPlayers) && rowOf.has(landing(beat)))
    .map((beat) => {
      const index = rowOf.get(landing(beat))!;
      return { beat, index, t: timeline.frames[index]!.t, text: beat.kind === 'sitting' ? sittingDate(beat.at[0]) : beat.text };
    })
    .sort((a, b) => a.index - b.index);
}

/** The moment row `index` belongs to: the last one reached. */
export const momentAt = (moments: readonly Moment[], index: number): Moment | null => {
  let found: Moment | null = null;
  for (const m of moments) if (m.index <= index) found = m;
  return found;
};

/** The chapter before or after the one row `index` belongs to; the first one stays itself. */
export function chapterFrom(moments: readonly Moment[], index: number, by: 1 | -1): Moment | null {
  const chapters = moments.filter((m) => m.beat.weight === 3);
  if (by > 0) return chapters.find((m) => m.index > index) ?? null;
  const reached = chapters.filter((m) => m.index <= index);
  return reached.at(-2) ?? reached[0] ?? null;
}
