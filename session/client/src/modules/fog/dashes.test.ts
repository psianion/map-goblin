import { describe, expect, it } from 'vitest';
import { dashes, type Pass } from './dashes';

type Point = [number, number];

const lengthOf = (a: readonly [number, number], b: readonly [number, number]): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** The passes along a line, failing past `cap` of them instead of never coming back. */
function walk(points: readonly Point[], closed: boolean, on: number, off: number, cap: number): Pass[] {
  const passes: Pass[] = [];
  for (const pass of dashes(points, closed, on, off)) {
    passes.push(pass);
    if (passes.length > cap) throw new Error(`more than ${cap} passes for on ${on}, off ${off} along ${JSON.stringify(points)}`);
  }
  return passes;
}

const drawnLength = (passes: readonly Pass[]): number => passes.reduce((sum, p) => sum + (p.drawn ? lengthOf(p.from, p.to) : 0), 0);

/** The same numbers on every run. */
function seeded(seed: number): () => number {
  let n = seed;
  return () => (n = (n * 16807) % 2147483647) / 2147483647;
}

/** Walks one line and holds it to the pattern: how many passes it may take, and how much of it is drawn. */
function check(points: readonly Point[], on: number, off: number): void {
  const corners = [...points, points[0]!];
  const length = corners.slice(1).reduce((sum, p, i) => sum + lengthOf(corners[i]!, p), 0);
  // A dash and a gap per period, and one more pass where each corner cuts one in two.
  const passes = walk(points, true, on, off, 2 * Math.ceil(length / (on + off)) + points.length + 2);
  const whole = Math.floor(length / (on + off));
  const drawn = whole * on + Math.min(length - whole * (on + off), on);
  // A boundary may be off by the rounding a pass leaves behind, no more than that per pass.
  expect(Math.abs(drawnLength(passes) - drawn)).toBeLessThan(passes.length * on * 2e-6 + 1e-9);
}

describe('dashes along a line', () => {
  it('ends, with the pattern’s own length drawn, on thousands of outlines at the overlay’s scales', () => {
    const random = seeded(7);
    // World units per screen pixel, from a map zoomed right in to one fitted small, each a little off.
    for (const scale of [1 / 200, 1 / 60, 1 / 25.93, 1 / 15.53, 1 / 13.93, 1 / 8, 0.2]) {
      for (let k = 0; k < 600; k++) {
        const px = scale * (1 + random() * 0.01);
        const points = Array.from({ length: 3 + Math.floor(random() * 10) }, (): Point => [random() * 12 - 6, random() * 12 - 6]);
        check(points, 4 * px, 3 * px);
      }
    }
  });

  it('ends on the brush’s own outlines: cells on a frame that starts between whole numbers', () => {
    const random = seeded(11);
    for (let k = 0; k < 3000; k++) {
      const px = 0.005 + random() * 0.1;
      const [x, y, size] = [random() * 30 - 15, random() * 30 - 15, 1 + Math.floor(random() * 5)];
      check([[x, y], [x + size, y], [x + size, y + size], [x, y + size]], 4 * px, 3 * px);
    }
  });

  it('carries a dash around a corner, and starts with one', () => {
    const passes = walk([[0, 0], [5, 0], [5, 5]], false, 4, 3, 10);
    expect(passes.map((p) => [p.drawn, ...p.from, ...p.to])).toEqual([
      [true, 0, 0, 4, 0],
      [false, 4, 0, 5, 0],
      [false, 5, 0, 5, 2],
      [true, 5, 2, 5, 5],
    ]);
  });

  it('draws the line whole without a dash or a gap, and nothing along no line', () => {
    for (const [on, off] of [[0, 3], [4, 0], [-1, 3], [NaN, 3]] as const) {
      expect(walk([[0, 0], [5, 0], [5, 5]], true, on, off, 10).map((p) => p.drawn)).toEqual([true, true, true]);
    }
    expect(walk([], true, 4, 3, 1)).toEqual([]);
    expect(walk([[2, 2], [2, 2]], false, 4, 3, 1)).toEqual([]);
  });
});
