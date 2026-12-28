// Story time: when each row of a night happens in its replay. Not by the table's clock but by
// moment: a walk plays faster than it was walked, a chapter holds long enough to be read, and
// what belongs to no moment takes no time at all. Pure.

import type { Beat } from '@dnd/mechanics/record/beats';
import type { RecordRow } from './timeline';

/** Every number of the pacing, in ms. */
export const PACE = {
  /** A walk plays this many times faster than it was walked, within these ends. */
  walkSpeed: 4,
  walkMin: 1200,
  walkMax: 4000,
  /** How long the picture holds after a moment, by its weight. */
  chapter: 2500,
  smaller: 1500,
  turn: 800,
  /** Words to read hold for as long as reading them takes. */
  word: 300,
  readMin: 4000,
  readMax: 15_000,
  /** A card in the DM's own words: time to read it twice. */
  cardWord: 500,
  cardMin: 5000,
  /** Between two moments, and between the parts of one: an attack and its damage, the answers to a call. */
  gap: 400,
  /** Before a walk or a roll the camera has to travel to. */
  lead: 500,
};

/** A moment's place in the replay. */
export interface Span {
  beat: Beat;
  from: number;
  /** The time just before `from` in which the camera gets there; 0 when it already looks that way. */
  lead: number;
  /** Where a click on it lands: its last row, or for a walk and a roll call its first. */
  land: number;
  to: number;
}

/** What the caption line and the roll card show: the moment last reached, for as long as it holds. */
export interface Cue {
  beat: Beat;
  /** The row this part landed on. */
  seq: number;
  at: number;
  until: number;
}

export interface StoryTimes {
  /** Per row. */
  t: number[];
  duration: number;
  spans: Span[];
  cues: Cue[];
}

const clamp = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), max);
const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;
const reading = (text: string): number => clamp(words(text) * PACE.word, PACE.readMin, PACE.readMax);

/** How long a card in the DM's own words is on screen. */
export const cardHold = (text: string): number => clamp(words(text) * PACE.cardWord, PACE.cardMin, PACE.readMax);

/** A caption the DM wrote stays for as long as reading it takes, whatever its moment would get. */
const holdOf = (beat: Beat): number => (beat.written ? Math.max(momentHold(beat), Math.min(words(beat.text) * PACE.word, PACE.readMax)) : momentHold(beat));

function momentHold(beat: Beat): number {
  switch (beat.kind) {
    case 'card':
      return cardHold(beat.text);
    case 'read-aloud':
      return reading(beat.facts.body);
    case 'handout':
      return reading(beat.facts.title);
    case 'title':
      return reading(beat.text);
    case 'turn':
      return PACE.turn;
    case 'walk':
      // A walk of one step has no rows to spread its time over.
      return beat.at[1] > beat.at[0] ? 0 : PACE.walkMin;
    default:
      return beat.weight === 3 ? PACE.chapter : beat.weight === 2 ? PACE.smaller : 0;
  }
}

/** The rows a moment lands on, in order: every part of a roll, else its first and its last. */
function partsOf(beat: Beat): number[] {
  const seqs =
    beat.kind === 'roll'
      ? [beat.seq[0], ...beat.facts.damage.map((d) => d.seq)]
      : beat.kind === 'roll-call'
        ? [beat.seq[0], ...beat.facts.results.map((r) => r.seq)]
        : [];
  return [...new Set([...seqs, ...beat.seq])].sort((a, b) => a - b);
}

/**
 * `playing`: which rows are in play; a moment on one that is not waits for the next that is.
 * `far`: the moments the camera has to travel to (`travels`), which get a lead.
 */
export function storyTimes(rows: readonly RecordRow[], beats: readonly Beat[], playing: readonly boolean[], far: ReadonlySet<Beat> = new Set()): StoryTimes {
  const t: number[] = [];
  const spans: Span[] = [];
  const cues: Cue[] = [];
  const rowOf = new Map(rows.map((row, i) => [row.seq, i]));
  /** The parts landing on each row, in the beats' order. */
  const landing = new Map<number, { span: Span; seq: number; first: boolean; last: boolean }[]>();
  const walks: { from: number; to: number; pace: number }[] = [];
  for (const beat of beats) {
    const placed = partsOf(beat).flatMap((seq) => {
      let i = rowOf.get(seq) ?? -1;
      while (i >= 0 && i < rows.length && !playing[i]) i++;
      return i >= 0 && i < rows.length ? [{ seq, i }] : [];
    });
    if (placed.length === 0) continue;
    const span: Span = { beat, from: 0, lead: far.has(beat) ? PACE.lead : 0, land: 0, to: 0 };
    spans.push(span);
    placed.forEach(({ seq, i }, k) => {
      const at = landing.get(i) ?? [];
      at.push({ span, seq, first: k === 0, last: k === placed.length - 1 });
      landing.set(i, at);
    });
    const real = beat.at[1] - beat.at[0];
    if (beat.kind === 'walk' && real > 0) {
      walks.push({ from: placed[0]!.i, to: placed.at(-1)!.i, pace: clamp(real / PACE.walkSpeed, PACE.walkMin, PACE.walkMax) / real });
    }
  }

  /** When the last hold is over: nothing else happens before it. */
  let ready = 0;
  let begun = false;
  const lastCue = new Map<Span, Cue>();
  for (let i = 0; i < rows.length; i++) {
    const here = landing.get(i) ?? [];
    const pace = Math.max(0, ...walks.filter((w) => w.from < i && i <= w.to).map((w) => w.pace));
    let at = Math.max((t[i - 1] ?? 0) + (i > 0 ? Math.max(rows[i]!.at - rows[i - 1]!.at, 0) * pace : 0), ready);
    for (const { span } of here) {
      const before = lastCue.get(span);
      if (before && (span.beat.kind === 'roll' || span.beat.kind === 'roll-call')) at = Math.max(at, before.at + PACE.gap);
    }
    // Two walks at once are one stretch of film, with no gap between them.
    const opening = here.find((p) => p.first)?.span;
    if (opening) {
      if (begun && pace === 0) at += PACE.gap;
      begun = true;
      // The row itself waits out the lead: a walk's first step is on it.
      at += opening.lead;
    }
    t.push(at);
    // Several moments of one row are told one after the other.
    let cursor = at;
    for (const { span, seq, first, last } of here) {
      if (first) {
        if (span !== opening) cursor += span.lead;
        span.from = cursor;
      }
      const before = lastCue.get(span);
      if (before) before.until = cursor;
      const cue: Cue = { beat: span.beat, seq, at: cursor, until: cursor };
      lastCue.set(span, cue);
      if ((span.beat.kind !== 'walk' && span.beat.kind !== 'ping') || span.beat.written) cues.push(cue);
      if (!last) continue;
      span.land = span.beat.kind === 'walk' || span.beat.kind === 'roll-call' ? span.from : cursor;
      const hold = holdOf(span.beat);
      span.to = cue.until = cursor + hold;
      ready = Math.max(ready, span.to);
      if (hold > 0) cursor = span.to + PACE.gap;
    }
  }
  return { t, duration: Math.max(ready, t.at(-1) ?? 0), spans, cues };
}

/** The part on screen at `t`: the last one reached, while it holds. */
export function cueAt(cues: readonly Cue[], t: number): Cue | null {
  let found: Cue | null = null;
  for (const cue of cues) if (cue.at <= t && (!found || cue.at >= found.at)) found = cue;
  return found && t < found.until ? found : null;
}
