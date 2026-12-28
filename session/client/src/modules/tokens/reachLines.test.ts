import { describe, expect, it } from 'vitest';
import { bendLine, cutLine, dashes, dashLabelSpot, glowStrip, walkTo } from './reachLines';
import { zoneOutline } from './ReachLayer';

const block = (x0: number, y0: number, w: number, h: number): number[] =>
  Array.from({ length: w * h }, (_, i) => [x0 + (i % w), y0 + Math.floor(i / w)]).flat();
const points = (line: readonly number[]): [number, number][] =>
  Array.from({ length: line.length / 2 }, (_, i) => [line[2 * i], line[2 * i + 1]]);
const length = (line: readonly number[]): number =>
  points(line).reduce((sum, [x, y], i, all) => (i ? sum + Math.hypot(x - all[i - 1][0], y - all[i - 1][1]) : 0), 0);

describe('the reach outline', () => {
  const [square] = zoneOutline(block(0, 0, 4, 4));

  it('turns its corners round, and never leaves the ground it goes round', () => {
    const round = points(bendLine(square, 0.45, true));
    for (const corner of [[0, 0], [4, 0], [4, 4], [0, 4]]) {
      const nearest = Math.min(...round.map(([x, y]) => Math.hypot(x - corner[0], y - corner[1])));
      expect(nearest).toBeGreaterThan(0.1);
    }
    expect(round.every(([x, y]) => x >= 0 && x <= 4 && y >= 0 && y <= 4)).toBe(true);
    // Many small turns, none sharp.
    const turn = round.map(([x, y], i) => {
      const [ax, ay] = round[(i + round.length - 1) % round.length];
      const [bx, by] = round[(i + 1) % round.length];
      const d = Math.atan2(by - y, bx - x) - Math.atan2(y - ay, x - ax);
      return Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
    });
    expect(Math.max(...turn)).toBeLessThan(0.35);
  });

  it('glows as one strip, its middle on the line and its two edges alike', () => {
    const line = bendLine(square, 0.45, true);
    const { positions, uvs, indices } = glowStrip(line, 0.2);
    expect(positions).toHaveLength((line.length + 2) * 2);
    expect(indices).toHaveLength((line.length / 2) * 6);
    for (let i = 0; i < line.length / 2; i++) {
      const [ax, ay, bx, by] = positions.slice(4 * i, 4 * i + 4);
      expect((ax + bx) / 2).toBeCloseTo(line[2 * i], 4);
      expect((ay + by) / 2).toBeCloseTo(line[2 * i + 1], 4);
      expect(Math.hypot(ax - bx, ay - by)).toBeCloseTo(0.4, 4);
      expect([uvs[4 * i + 1], uvs[4 * i + 3]]).toEqual([0, 1]);
    }
  });

  it('breaks a line into dashes, round its corners too', () => {
    const cut = dashes([0, 0, 2, 0, 2, 2], false, 0.6, 0.4);
    expect(cut).toHaveLength(4);
    for (const dash of cut) expect(length(dash)).toBeCloseTo(0.6, 5);
    expect(length(dashes([0, 0, 1, 0, 1, 1, 0, 1], true, 0.5, 0.5).flat())).toBeGreaterThan(0);
  });

  it('puts the Dash label on the dashed line where the two lines part', () => {
    const near = block(4, 4, 3, 3);
    const all = block(0, 4, 11, 7);
    const far = points(all).filter(([x, y]) => !points(near).some(([a, b]) => a === x && b === y)).flat();
    const spot = dashLabelSpot(zoneOutline([...near, ...far]), near)!;
    // The top runs along y = 4 with the near ground in its middle: a stretch beside it, or the foot.
    expect(spot.y === 4 ? spot.x < 4 || spot.x > 7 : spot.y === 11 || spot.x === 0 || spot.x === 11).toBe(true);
    expect(dashLabelSpot(zoneOutline(near), near)).toBeNull();
  });
});

describe('the arrowhead', () => {
  it('has its tip on the rim and all of it outside, for a short walk and a far zoom too', () => {
    for (const zoom of [50, 28, 14]) {
      const { points, arrow } = walkTo([[20.5, 20.5], [21.5, 20.5]], 0, 0.61, 1 / zoom);
      const xs = arrow.filter((_, i) => i % 2 === 0);
      expect(Math.max(...xs)).toBeCloseTo(21.5 - 0.61, 5);
      expect(points.at(-1)![0]).toBeGreaterThan(20.5);
      expect(points.at(-1)![0]).toBeLessThan(21.5 - 0.61);
    }
  });

  it('is not drawn where the whole walk is under the token', () => {
    expect(walkTo([[20, 20], [21, 20]], 0, 1.25, 1 / 50).arrow).toEqual([]);
  });
});

describe('cutting a walk short at its ends', () => {
  it('takes the length off, whole squares with it', () => {
    expect(cutLine([[0, 0], [1, 0], [2, 0], [3, 0]], 0.5, 1.25)).toEqual({ points: [[0.5, 0], [1, 0], [1.75, 0]], dropped: 0 });
    const { points: left, dropped } = cutLine([[0, 0], [1, 0], [2, 0], [3, 0]], 1.5, 0);
    expect([left[0], dropped]).toEqual([[1.5, 0], 1]);
  });
});
