// The cut on the middle floor of a stairwell: a flight leading above and one leading below that
// overlap show a part each, meeting on one step edge; spirals by how far they turn a floor; the
// Shown dial set by hand.
import { describe, expect, it } from 'vitest';
import { stairwayFlight, withShown, type Flight } from './flights';
import { cutPair, dialSpan, levelCuts } from './stairCuts';
import type { Level, StairSpiral, StairwayChild } from './types';

const levels: Level[] = [{ id: 'upper', name: 'First floor', height: 3 }, { id: 'home', name: 'Ground' }, { id: 'lower', name: 'Cellar', height: -3 }];
const ctx = { levels, levelId: 'home' };

const line = (id: string, toLevelId: string, step: number): StairwayChild => ({ id, name: 'Stairs', childType: 'stairway', visible: true, contours: [[[0, 0], [0, 4]]], width: 2, curve: false, step, toLevelId });
const spiral = (id: string, toLevelId: string, s: StairSpiral): StairwayChild => ({ id, name: 'Stairs', childType: 'stairway', visible: true, contours: [[[0, 0], [1, 0]]], width: 2, curve: true, step: 0.5, spiral: s, toLevelId });

const flight = (c: StairwayChild): Flight => stairwayFlight(c, ctx)!;
/** The treads a flight shows, as cut. */
const shownTreads = (f: Flight, span: { from: number; to: number }) => withShown(f, span.from, span.to).treads.filter((t) => t.from >= span.from - 1e-6 && t.to <= span.to + 1e-6);

describe('the cut on the middle floor of a stairwell', () => {
  for (const [step, n] of [[1, 4], [0.8, 5]] as const) {
    it(`cuts two straight flights on one line, ${n} steps, with no gap and no step twice`, () => {
      const up = flight(line('u', 'upper', step));
      const down = flight(line('d', 'lower', step));
      expect([up.toLevel, down.toLevel, up.treads.length]).toEqual(['above', 'below', n]);
      const cuts = levelCuts([{ id: 'u', flight: up }, { id: 'd', flight: down }]);
      const [u, d] = [cuts.get('u')!, cuts.get('d')!];
      // The arriving flight keeps its top, the one going up its foot; they meet on one edge.
      expect(d.from).toBe(0);
      expect(u.to).toBeCloseTo(4);
      expect(d.to).toBeCloseTo(u.from);
      expect(shownTreads(down, d).length + shownTreads(up, u).length).toBe(n);
      // Half and half, to a step.
      expect(Math.abs(d.to - 2)).toBeLessThanOrEqual(step / 2 + 1e-9);
    });
  }

  it('cuts a full-turn spiral half and half, the two edges on one cross-section', () => {
    const down = flight(spiral('d', 'lower', { cx: 0, cy: 0, inner: 1, start: 0, sweep: 360 }));
    const up = flight(spiral('u', 'upper', { cx: 0, cy: 0, inner: 1, start: -360, sweep: 360 }));
    const cut = cutPair(up, down)!;
    expect(cut).not.toBeNull();
    const step = down.length / down.treads.length;
    expect(Math.abs(cut.d - down.length / 2)).toBeLessThanOrEqual(step / 2 + 1e-6);
    const d = { from: 0, to: cut.d };
    const u = { from: cut.u, to: up.length };
    expect(shownTreads(down, d).length + shownTreads(up, u).length).toBe(down.treads.length);
    // Down's last shown edge and up's first lie on the same cross-section.
    const de = shownTreads(down, d).at(-1)!.corners;
    const ue = shownTreads(up, u)[0].corners;
    expect(Math.hypot(de[3][0] - ue[0][0], de[3][1] - ue[0][1])).toBeLessThan(1e-6);
    expect(Math.hypot(de[2][0] - ue[1][0], de[2][1] - ue[1][1])).toBeLessThan(1e-6);
  });

  it('shows 180° of each spiral turning 270° a floor', () => {
    const down = flight(spiral('d', 'lower', { cx: 0, cy: 0, inner: 1, start: 0, sweep: 270 }));
    const up = flight(spiral('u', 'upper', { cx: 0, cy: 0, inner: 1, start: -270, sweep: 270 }));
    const cuts = levelCuts([{ id: 'u', flight: up }, { id: 'd', flight: down }]);
    const r = 2;
    const step = down.length / down.treads.length;
    const [u, d] = [cuts.get('u')!, cuts.get('d')!];
    // To a step: the shared stretches are whole steps, and 90° need not fall on an edge.
    expect(Math.abs(d.to - d.from - Math.PI * r)).toBeLessThanOrEqual(step + 1e-6);
    expect(Math.abs(u.to - u.from - Math.PI * r)).toBeLessThanOrEqual(step + 1e-6);
    expect(d.to).toBeCloseTo(cutPair(up, down)!.d);
  });

  it('leaves spirals turning 180° a floor or less whole: they do not overlap', () => {
    for (const sweep of [180, 120]) {
      const down = flight(spiral('d', 'lower', { cx: 0, cy: 0, inner: 1, start: 0, sweep }));
      const up = flight(spiral('u', 'upper', { cx: 0, cy: 0, inner: 1, start: -sweep, sweep }));
      expect(levelCuts([{ id: 'u', flight: up }, { id: 'd', flight: down }]).size).toBe(0);
    }
  });

  it('cuts nothing with only flights leading one way', () => {
    const a = flight(line('a', 'upper', 1));
    const b = flight(line('b', 'upper', 1));
    expect(levelCuts([{ id: 'a', flight: a }, { id: 'b', flight: b }]).size).toBe(0);
  });
});

describe('the Shown dial', () => {
  it('shows a share of the flight from the end on this level, to a step edge, one step at the least', () => {
    const down = flight(line('d', 'lower', 1));
    const up = flight(line('u', 'upper', 1));
    // Leading below, its top is on this level; leading above, its foot.
    expect(dialSpan(down, 0.5)).toEqual({ from: 0, to: 2 });
    expect(dialSpan(up, 0.25)).toEqual({ from: 3, to: 4 });
    expect(dialSpan(down, 0.6)).toEqual({ from: 0, to: 2 });
    expect(dialSpan(down, 0)).toEqual({ from: 0, to: 1 });
    expect(dialSpan(up, 0)).toEqual({ from: 3, to: 4 });
    expect(dialSpan(down, 1)).toEqual({ from: 0, to: 4 });
    // On its own level it has none.
    expect(dialSpan(stairwayFlight({ ...line('s', 'upper', 1), toLevelId: undefined }, ctx)!, 0.5)).toBeNull();
  });

  it('gives the part its own outline; the whole flight stays whole', () => {
    const down = flight(line('d', 'lower', 1));
    const cut = withShown(down, 0, 2);
    expect(cut.treads).toBe(down.treads);
    expect(cut.footprint).toBe(down.footprint);
    const ys = cut.shownFootprint!.map((p) => p[1]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([0, 2]);
    expect(withShown(down, 0, 4)).toBe(down);
  });
});
