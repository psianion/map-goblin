// The dash pattern along a line, as plain arithmetic: what to draw and what to skip.

type Point = readonly [number, number];

/** One pass along the line: a dash or a gap, cut short where the line turns. */
export interface Pass {
  drawn: boolean;
  from: Point;
  to: Point;
}

/** Less than this share of the shorter of a dash and a gap is rounding, not length. */
const ROUNDING = 1e-6;

/**
 * A polyline as dashes, `on` drawn and `off` skipped along its whole length, corners included.
 * What is left of the current dash or gap is carried along, never worked out again from the
 * distance so far: that lands within rounding of a boundary, where the step to it is too small to
 * move the distance on, and the walk along the line never ends. Here a pass is always longer than
 * the rounding. With no dash or no gap to speak of the line is drawn whole.
 */
export function* dashes(points: readonly Point[], closed: boolean, on: number, off: number): Generator<Pass> {
  const path = closed && points.length > 0 ? [...points, points[0]!] : points;
  const plain = !(on > 0 && off > 0);
  const least = plain ? 0 : Math.min(on, off) * ROUNDING;
  let drawn = true;
  let left = plain ? Infinity : on;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!;
    const [bx, by] = path[i]!;
    const len = Math.hypot(bx - ax, by - ay);
    const at = (t: number): Point => [ax + ((bx - ax) * t) / len, ay + ((by - ay) * t) / len];
    let t = 0;
    while (len - t > least) {
      const step = Math.min(left, len - t);
      yield { drawn, from: at(t), to: at(t + step) };
      t += step;
      left -= step;
      if (left <= least) {
        drawn = !drawn;
        left = drawn ? on : off;
      }
    }
  }
}
