// Story time: how long each moment takes, and what is on screen when.
import { describe, expect, it } from 'vitest';
import { beatAt } from './beatFixtures';
import { PACE, cueAt, storyTimes } from './storyTime';
import type { RecordRow } from './timeline';

/** Rows this many ms apart on the table's clock. */
const rows = (n: number, apart = 100): RecordRow[] =>
  Array.from({ length: n }, (_, seq) => ({ seq, at: seq * apart, kind: 'write', seat: null, sceneId: 's1', body: {} }));
const all = (n: number): boolean[] => Array<boolean>(n).fill(true);
const walk = (from: number, to: number, apart: number) => beatAt('walk', [from, to], 1, { at: [from * apart, to * apart] });

describe('a walk', () => {
  it('plays four times faster than it was walked, spread over its rows', () => {
    const { t, duration } = storyTimes(rows(5, 2000), [walk(0, 4, 2000)], all(5));
    expect(t).toEqual([0, 500, 1000, 1500, 2000]);
    expect(duration).toBe(2000);
  });

  it('is never shorter than 1.2 s or longer than 4 s, a single step included', () => {
    expect(storyTimes(rows(3, 100), [walk(0, 2, 100)], all(3)).duration).toBe(PACE.walkMin);
    expect(storyTimes(rows(3, 60_000), [walk(0, 2, 60_000)], all(3)).duration).toBe(PACE.walkMax);
    expect(storyTimes(rows(1), [walk(0, 0, 100)], all(1)).duration).toBe(PACE.walkMin);
  });

  it('two at once are one stretch, and a door in the middle holds both', () => {
    const { t, spans } = storyTimes(rows(6, 1000), [walk(0, 4, 1000), walk(1, 5, 1000), beatAt('door', 3, 3)], all(6));
    expect(t.slice(0, 3)).toEqual([0, 300, 600]);
    expect(t[4]! - t[3]!).toBe(PACE.chapter);
    expect(spans[0]!.to).toBe(t[4]);
  });
});

describe('a hold', () => {
  it('is by weight, and for words by how long they take to read', () => {
    const hold = (beat: ReturnType<typeof beatAt>) => storyTimes(rows(1), [beat], all(1)).duration;
    expect(hold(beatAt('door', 0, 3))).toBe(2500);
    expect(hold(beatAt('round', 0, 2))).toBe(1500);
    expect(hold(beatAt('turn', 0, 1))).toBe(800);
    const read = (n: number) => hold(beatAt('read-aloud', 0, 3, { facts: { body: Array(n).fill('word').join(' ') } }));
    expect([read(3), read(20), read(200)]).toEqual([4000, 6000, 15_000]);
    expect(hold(beatAt('handout', 0, 3))).toBe(4000);
    expect(hold(beatAt('title', 0, 3))).toBe(4000);
  });

  it('comes after the last row, and the rows of no moment wait it out', () => {
    // The handout is put away on row 1: it stays up for its reading time all the same.
    const { t } = storyTimes(rows(3), [beatAt('handout', 0, 3), beatAt('door', 2, 3)], all(3));
    expect(t).toEqual([0, 4000, 4400]);
  });

  it('of the last moment is not cut off', () => {
    const { t, duration } = storyTimes(rows(2), [beatAt('round', 0, 2), beatAt('door', 1, 3)], all(2));
    expect(duration).toBe(t[1]! + 2500);
  });

  it('two moments of one row are told one after the other', () => {
    const { t, spans, cues } = storyTimes(rows(2), [beatAt('round', 0, 2), beatAt('turn', 0, 1, { id: '0.2' })], all(2));
    expect(spans.map((s) => [s.from, s.to])).toEqual([
      [0, 1500],
      [1900, 2700],
    ]);
    expect(t[1]).toBe(2700);
    expect([100, 1600, 2000, 2700].map((at) => cueAt(cues, at)?.beat.kind)).toEqual(['round', undefined, 'turn', undefined]);
  });
});

describe('a lead', () => {
  it('goes before a walk the camera travels to, and its first step waits for it', () => {
    const far = walk(1, 2, 1000);
    const beats = [beatAt('round', 0, 2), far];
    const without = storyTimes(rows(3, 1000), beats, all(3));
    const led = storyTimes(rows(3, 1000), beats, all(3), new Set([far]));
    expect(without.spans[1]).toMatchObject({ from: 1900, lead: 0 });
    expect(led.spans[1]).toMatchObject({ from: 2400, lead: PACE.lead });
    expect(led.t[1]).toBe(2400);
    expect(led.duration).toBe(without.duration + PACE.lead);
    expect(cueAt(led.cues, 2200)).toBeNull();
  });

  it('goes before the second moment of a row too', () => {
    const roll = beatAt('roll', 0, 2, { id: '0.2' });
    const { spans } = storyTimes(rows(1), [beatAt('round', 0, 2), roll], all(1), new Set([roll]));
    expect(spans[1]).toMatchObject({ from: PACE.smaller + PACE.gap + PACE.lead, lead: PACE.lead });
  });
});

it('a moment on a row out of play waits for the next one in play', () => {
  const { t, spans } = storyTimes(rows(3), [beatAt('sitting', 0, 3)], [false, false, true]);
  expect(t).toEqual([0, 0, 0]);
  expect(spans[0]).toMatchObject({ from: 0, to: 2500 });
});

it('an attack is on screen until its damage lands and holds, and a click on a call lands on its start', () => {
  const roll = beatAt('roll', [0, 1], 2, { facts: { damage: [{ seq: 1, total: 5 }] } });
  const call = beatAt('roll-call', [2, 4], 2, { facts: { results: [{ seq: 3, who: 'Orla', total: 9 }, { seq: 4, who: 'Kit', total: 4 }] } });
  const { t, spans, cues } = storyTimes(rows(5), [roll, call], all(5));
  expect(t).toEqual([0, 400, 2300, 2700, 3100]);
  expect(cueAt(cues, 200)?.beat).toBe(roll);
  expect(cueAt(cues, 1800)?.beat).toBe(roll);
  expect(cueAt(cues, 2000)).toBeNull();
  expect(cueAt(cues, 4000)?.beat).toBe(call);
  expect(spans.map((s) => s.land)).toEqual([400, 2300]);
});

describe("the DM's own words", () => {
  const long = Array(20).fill('word').join(' ');

  it('hold a card for half a second a word, five seconds at least and fifteen at most', () => {
    const hold = (n: number) => storyTimes(rows(1), [beatAt('card', 0, 2, { text: Array(n).fill('word').join(' ') })], all(1)).duration;
    expect([hold(3), hold(20), hold(80)]).toEqual([5000, 10_000, 15_000]);
  });

  it('hold a rewritten caption as long as reading it takes, and give a walk one', () => {
    expect(storyTimes(rows(1), [beatAt('door', 0, 3, { text: long, written: true })], all(1)).duration).toBe(6000);
    expect(storyTimes(rows(5, 2000), [walk(0, 4, 2000)], all(5)).cues).toHaveLength(0);
    const { cues, duration } = storyTimes(rows(5, 2000), [{ ...walk(0, 4, 2000), text: long, written: true }], all(5));
    expect(cueAt(cues, 0)?.beat.text).toBe(long);
    expect(duration).toBe(8000);
  });
});
